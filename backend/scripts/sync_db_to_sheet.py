#!/usr/bin/env python3
"""
backend/scripts/sync_db_to_sheet.py

Syncs PostgreSQL -> Google Sheets (via Apps Script Bridge) for a single user,
updating ONLY the 4 core library tabs in their denormalized format:
  - Books
  - Reading_Logs
  - Wishlist
  - Lending

Configuration via environment variables (no hardcoded user IDs or secrets):
  DATABASE_URL
  GOOGLE_SHEETS_BRIDGE_URL
  BRIDGE_TOKEN
  SYNC_USER_ID (or SYNC_USERNAME)

Usage:
  cd backend && .venv/bin/python -m scripts.sync_db_to_sheet --dry-run
"""
import argparse
import asyncio
import os
import re
import sys
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

SCRIPT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = SCRIPT_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings
from app.core.database import db_manager
from app.features.auth.entity import UserEntity
from app.features.books.entity import BookEntity
from app.features.lending.entity import LendingEntity
from app.features.reading.entity import ReadingLogEntity
from app.features.wishlist.entity import WishlistEntity

UUID_NAMESPACE = uuid.NAMESPACE_DNS
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def to_uuid(user_id: str, prefix: str, raw_id: str) -> str:
    """Deterministic UUIDv5 matching scripts/sync_sheet_to_db.py."""
    clean_id = (raw_id or "").strip()
    return str(uuid.uuid5(UUID_NAMESPACE, f"molat:{user_id}:{prefix}:{clean_id}"))


def sanitize_cell(header: str, val: Any) -> Any:
    """Apply secure-sheets-engineering sanitization before writing to Google Sheets."""
    if val is None:
        return ""
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val

    s = str(val)
    if header in ("isbn_10", "isbn_13") and s:
        clean = s.lstrip("'").strip()
        return f"'{clean}" if clean else ""
    if s.startswith(FORMULA_PREFIXES):
        return f"'{s}"
    return s


def sanitize_record(record: Dict[str, Any]) -> Dict[str, Any]:
    return {k: sanitize_cell(k, v) for k, v in record.items()}


def _norm_str(val: Any) -> str:
    return str(val or "").strip()


def _norm_isbn(val: Any) -> str:
    return str(val or "").lstrip("'").replace("-", "").replace(" ", "").strip().upper()


def _values_equal(a: Any, b: Any) -> bool:
    if a is None:
        a = ""
    if b is None:
        b = ""
    if isinstance(a, (int, float)) or isinstance(b, (int, float)):
        try:
            if str(a).strip() == "" and str(b).strip() == "":
                return True
            return float(a) == float(b)
        except (TypeError, ValueError):
            pass
    return str(a).lstrip("'").strip() == str(b).lstrip("'").strip()


def records_differ(sheet_row: Dict[str, Any], target_row: Dict[str, Any], key_field: str) -> bool:
    for k, target_val in target_row.items():
        if k == key_field:
            continue
        if not _values_equal(sheet_row.get(k), target_val):
            return True
    return False


def build_book_row(book: BookEntity) -> Dict[str, Any]:
    genre_names = sorted({g.name for g in (book.genres or []) if g.name})
    return sanitize_record(
        {
            "book_id": book.book_id,
            "title": book.title,
            "subtitle": book.subtitle or "",
            "authors": book.authors or "",
            "isbn_10": book.isbn_10 or "",
            "isbn_13": book.isbn_13 or "",
            "publisher": book.publisher or "",
            "publication_year": book.publication_year or "",
            "language": book.language or "English",
            "genre": ", ".join(genre_names),
            "cover_url": book.cover_url or "",
            "reading_status": book.reading_status or "UNREAD",
            "condition": book.condition or "Good",
            "location": book.location or "Home Shelf",
            "purchase_price": float(book.purchase_price) if book.purchase_price is not None else "",
            "rp": float(book.rp) if book.rp is not None else "",
            "purchase_date": book.purchase_date or "",
            "rating": book.rating if book.rating is not None else "",
            "notes": book.notes or "",
            "created_at": book.created_at or "",
            "updated_at": book.updated_at or "",
        }
    )


def build_reading_log_row(
    log: ReadingLogEntity, db_to_sheet_book_id: Dict[str, str]
) -> Dict[str, Any]:
    mapped_book_id = db_to_sheet_book_id.get(log.book_id or "", log.book_id or "")
    return sanitize_record(
        {
            "log_id": log.log_id,
            "book_id": mapped_book_id,
            "session_date": log.session_date,
            "start_page": log.start_page,
            "end_page": log.end_page,
            "pages_read": log.pages_read,
            "duration_minutes": log.duration_minutes,
            "session_note": log.session_note or "",
            "created_at": log.created_at or "",
        }
    )


def build_wishlist_row(item: WishlistEntity) -> Dict[str, Any]:
    return sanitize_record(
        {
            "wishlist_id": item.wishlist_id,
            "title": item.title,
            "authors": item.authors or "",
            "isbn_13": item.isbn_13 or "",
            "genre": item.genre or "",
            "expected_rp": float(item.expected_rp) if item.expected_rp is not None else "",
            "target_price": float(item.target_price) if item.target_price is not None else "",
            "priority": item.priority or "Normal",
            "notes": item.notes or "",
            "created_at": item.created_at or "",
        }
    )


def build_lending_row(
    rec: LendingEntity, db_to_sheet_book_id: Dict[str, str]
) -> Dict[str, Any]:
    mapped_book_id = db_to_sheet_book_id.get(rec.book_id or "", rec.book_id or "")
    return sanitize_record(
        {
            "lending_id": rec.lending_id,
            "book_id": mapped_book_id,
            "borrower_name": rec.borrower_name,
            "borrower_contact": rec.borrower_contact or "",
            "lent_date": rec.lent_date,
            "due_date": rec.due_date or "",
            "returned_date": rec.returned_date or "",
            "status": rec.status or "ACTIVE",
            "notes": rec.notes or "",
            "created_at": rec.created_at or "",
        }
    )


def _norm_date(val: Any) -> str:
    s = _norm_str(val)
    return s[:10] if len(s) >= 10 else s


def _norm_num(val: Any) -> str:
    s = _norm_str(val)
    if not s:
        return ""
    try:
        f = float(s)
        return str(int(f)) if f.is_integer() else str(f)
    except (TypeError, ValueError):
        return s


def _is_pretty_id(val: str, sheet_prefix: str) -> bool:
    return bool(re.match(rf"^{re.escape(sheet_prefix)}-\d+$", val.strip(), re.IGNORECASE))


def _make_id_generator(sheet_rows: List[Dict[str, Any]], key_field: str, sheet_prefix: str):
    max_num = 0
    pattern = re.compile(rf"^{re.escape(sheet_prefix)}-(\d+)$", re.IGNORECASE)
    for row in sheet_rows:
        m = pattern.match(_norm_str(row.get(key_field)))
        if m:
            max_num = max(max_num, int(m.group(1)))

    def next_id() -> str:
        nonlocal max_num
        max_num += 1
        return f"{sheet_prefix}-{max_num:03d}"

    return next_id


def _row_fallback_keys(
    row: Dict[str, Any],
    fallback_mode: Optional[str],
    book_alias_map: Optional[Dict[str, str]] = None,
) -> List[Tuple[Any, ...]]:
    keys: List[Tuple[Any, ...]] = []
    if fallback_mode == "book":
        i13 = _norm_isbn(row.get("isbn_13"))
        i10 = _norm_isbn(row.get("isbn_10"))
        if i13:
            keys.append(("isbn13", i13))
        if i10:
            keys.append(("isbn10", i10))
        title = _norm_str(row.get("title")).lower()
        authors = _norm_str(row.get("authors")).lower()
        if title:
            keys.append(("ta", title, authors))
    elif fallback_mode == "reading_log":
        raw_bid = _norm_str(row.get("book_id"))
        bid = book_alias_map.get(raw_bid, raw_bid) if book_alias_map else raw_bid
        sdate = _norm_date(row.get("session_date"))
        sp = _norm_num(row.get("start_page"))
        ep = _norm_num(row.get("end_page"))
        dur = _norm_num(row.get("duration_minutes"))
        if bid and sdate:
            keys.append(("log", bid, sdate, sp, ep, dur))
    elif fallback_mode == "wishlist":
        i13 = _norm_isbn(row.get("isbn_13"))
        if i13:
            keys.append(("isbn13", i13))
        title = _norm_str(row.get("title")).lower()
        authors = _norm_str(row.get("authors")).lower()
        if title:
            keys.append(("ta", title, authors))
    elif fallback_mode == "lending":
        raw_bid = _norm_str(row.get("book_id"))
        bid = book_alias_map.get(raw_bid, raw_bid) if book_alias_map else raw_bid
        borrower = _norm_str(row.get("borrower_name")).lower()
        ldate = _norm_date(row.get("lent_date"))
        if bid and borrower and ldate:
            keys.append(("lend", bid, borrower, ldate))
    return keys


def compute_table_diff(
    user_id: str,
    prefix: str,
    sheet_prefix: str,
    key_field: str,
    db_rows: List[Dict[str, Any]],
    sheet_rows: List[Dict[str, Any]],
    fallback_mode: Optional[str] = None,
    book_alias_map: Optional[Dict[str, str]] = None,
) -> Tuple[List[Dict[str, Any]], List[Tuple[str, Dict[str, Any]]], List[str], Dict[str, str], Dict[str, str]]:
    """
    Match DB rows against existing Google Sheet rows even when Sheet uses BOOK-001
    and DB uses UUIDv5 / UUIDv4, standardize all Sheet IDs to {sheet_prefix}-NNN,
    and deduplicate repeated rows.

    Returns: (to_append, to_update[(sheet_key, record)], to_delete[sheet_key], db_id_to_sheet_id, sheet_alias_map)
    """
    next_pretty_id = _make_id_generator(sheet_rows, key_field, sheet_prefix)

    sheet_by_exact: Dict[str, Dict[str, Any]] = {}
    sheet_by_uuidv5: Dict[str, Tuple[str, Dict[str, Any]]] = {}
    sheet_by_fallback: Dict[Tuple[Any, ...], List[Tuple[str, Dict[str, Any]]]] = {}

    for row in sheet_rows:
        raw_id = _norm_str(row.get(key_field))
        if not raw_id:
            continue
        sheet_by_exact[raw_id] = row
        sheet_by_uuidv5[to_uuid(user_id, prefix, raw_id)] = (raw_id, row)
        for fk in _row_fallback_keys(row, fallback_mode, book_alias_map):
            sheet_by_fallback.setdefault(fk, []).append((raw_id, row))

    matched_sheet_keys = set()
    db_id_to_sheet_id: Dict[str, str] = {}
    sheet_alias_map: Dict[str, str] = {}
    to_append: List[Dict[str, Any]] = []
    to_update: List[Tuple[str, Dict[str, Any]]] = []
    extra_deletes: List[str] = []

    for db_row in db_rows:
        db_id = _norm_str(db_row[key_field])
        matched_key: Optional[str] = None
        matched_sheet_row: Optional[Dict[str, Any]] = None

        if db_id in sheet_by_exact and db_id not in matched_sheet_keys:
            matched_key = db_id
            matched_sheet_row = sheet_by_exact[db_id]
        elif db_id in sheet_by_uuidv5 and sheet_by_uuidv5[db_id][0] not in matched_sheet_keys:
            matched_key, matched_sheet_row = sheet_by_uuidv5[db_id]
        elif fallback_mode:
            for fk in _row_fallback_keys(db_row, fallback_mode, book_alias_map):
                candidates = sheet_by_fallback.get(fk, [])
                # Prefer a row that already has a pretty ID (e.g. BOOK-001 / LOG-001)
                pretty_hit = next(
                    ((k, r) for k, r in candidates if k not in matched_sheet_keys and _is_pretty_id(k, sheet_prefix)),
                    None,
                )
                any_hit = pretty_hit or next(((k, r) for k, r in candidates if k not in matched_sheet_keys), None)
                if any_hit:
                    matched_key, matched_sheet_row = any_hit
                    break

        if matched_key and matched_sheet_row is not None:
            matched_sheet_keys.add(matched_key)
            if _is_pretty_id(matched_key, sheet_prefix):
                db_id_to_sheet_id[db_id] = matched_key
                sheet_alias_map[matched_key] = matched_key
                sheet_alias_map[db_id] = matched_key
                update_payload = {**db_row, key_field: matched_key}
                if records_differ(matched_sheet_row, update_payload, key_field):
                    to_update.append((matched_key, update_payload))
            else:
                # Replace raw UUID in Sheet with standardized PREFIX-NNN nomenclature
                pretty_id = next_pretty_id()
                db_id_to_sheet_id[db_id] = pretty_id
                sheet_alias_map[matched_key] = pretty_id
                sheet_alias_map[db_id] = pretty_id
                extra_deletes.append(matched_key)
                to_append.append({**db_row, key_field: pretty_id})
        else:
            pretty_id = next_pretty_id()
            db_id_to_sheet_id[db_id] = pretty_id
            sheet_alias_map[db_id] = pretty_id
            to_append.append({**db_row, key_field: pretty_id})

    to_delete = extra_deletes + [
        _norm_str(r.get(key_field))
        for r in sheet_rows
        if _norm_str(r.get(key_field)) and _norm_str(r.get(key_field)) not in matched_sheet_keys
    ]
    return to_append, to_update, to_delete, db_id_to_sheet_id, sheet_alias_map


async def fetch_sheet_table(
    client: httpx.AsyncClient, bridge_url: str, table_name: str, token: Optional[str]
) -> List[Dict[str, Any]]:
    params = {"action": f"get{table_name}", "table": table_name}
    if token:
        params["token"] = token
    resp = await client.get(bridge_url, params=params, timeout=45.0, follow_redirects=True)
    resp.raise_for_status()
    data = resp.json()
    return data.get("books") or data.get("rows") or []


async def post_bridge_action(
    client: httpx.AsyncClient,
    bridge_url: str,
    token: Optional[str],
    payload: Dict[str, Any],
) -> None:
    body = dict(payload)
    if token:
        body["token"] = token
    resp = await client.post(bridge_url, json=body, timeout=45.0, follow_redirects=True)
    resp.raise_for_status()
    data = resp.json()
    if isinstance(data, dict) and data.get("success") is False:
        raise RuntimeError(f"Apps Script error: {data.get('error')}")


async def resolve_target_user_id(
    session_factory: Any, user_id: Optional[str], username: Optional[str]
) -> str:
    if user_id:
        return user_id.strip()
    if not username:
        raise ValueError("Provide SYNC_USER_ID or SYNC_USERNAME (or --user-id / --username).")
    async with session_factory() as session:
        user = (
            await session.execute(
                select(UserEntity).where(func.lower(UserEntity.username) == username.strip().lower())
            )
        ).scalar_one_or_none()
        if not user:
            raise ValueError(f"User '{username}' not found in database.")
        return user.id


async def sync_db_to_sheet(
    user_id: Optional[str],
    username: Optional[str],
    database_url: str,
    bridge_url: str,
    bridge_token: Optional[str],
    dry_run: bool = False,
) -> Dict[str, Dict[str, int]]:
    if not database_url:
        raise ValueError("DATABASE_URL is missing.")
    if not bridge_url:
        raise ValueError("GOOGLE_SHEETS_BRIDGE_URL is missing.")

    session_factory = await db_manager.init_engine(database_url)
    if not session_factory:
        raise RuntimeError("Could not initialize SQLAlchemy database engine.")

    summary: Dict[str, Dict[str, int]] = {}
    try:
        resolved_user_id = await resolve_target_user_id(session_factory, user_id, username)
        print(f"Syncing DB -> Google Sheet for user_id={resolved_user_id} (dry_run={dry_run})")

        async with session_factory() as session:
            books = (
                await session.execute(
                    select(BookEntity)
                    .options(selectinload(BookEntity.genres))
                    .where(BookEntity.user_id == resolved_user_id)
                    .order_by(BookEntity.purchase_date.asc().nullslast(), BookEntity.created_at.asc(), BookEntity.title.asc())
                )
            ).scalars().all()

            logs = (
                await session.execute(
                    select(ReadingLogEntity)
                    .where(ReadingLogEntity.user_id == resolved_user_id)
                    .order_by(ReadingLogEntity.session_date, ReadingLogEntity.created_at)
                )
            ).scalars().all()

            wishlist = (
                await session.execute(
                    select(WishlistEntity)
                    .where(WishlistEntity.user_id == resolved_user_id)
                    .order_by(WishlistEntity.created_at)
                )
            ).scalars().all()

            lending = (
                await session.execute(
                    select(LendingEntity)
                    .where(LendingEntity.user_id == resolved_user_id)
                    .order_by(LendingEntity.lent_date, LendingEntity.created_at)
                )
            ).scalars().all()

        async with httpx.AsyncClient() as client:
            # 1. Books first (produces db_book_id -> sheet_book_id map)
            sheet_books = await fetch_sheet_table(client, bridge_url, "Books", bridge_token)
            db_book_rows = [build_book_row(b) for b in books]
            b_app, b_upd, b_del, book_id_map, book_alias_map = compute_table_diff(
                resolved_user_id,
                "book",
                "BOOK",
                "book_id",
                db_book_rows,
                sheet_books,
                fallback_mode="book",
            )

            tables = [
                ("Books", "book_id", b_app, b_upd, b_del),
                (
                    "Reading_Logs",
                    "log_id",
                    *compute_table_diff(
                        resolved_user_id,
                        "reading_log",
                        "LOG",
                        "log_id",
                        [build_reading_log_row(l, book_id_map) for l in logs],
                        await fetch_sheet_table(client, bridge_url, "Reading_Logs", bridge_token),
                        fallback_mode="reading_log",
                        book_alias_map=book_alias_map,
                    )[:3],
                ),
                (
                    "Wishlist",
                    "wishlist_id",
                    *compute_table_diff(
                        resolved_user_id,
                        "wishlist",
                        "WISH",
                        "wishlist_id",
                        [build_wishlist_row(w) for w in wishlist],
                        await fetch_sheet_table(client, bridge_url, "Wishlist", bridge_token),
                        fallback_mode="wishlist",
                    )[:3],
                ),
                (
                    "Lending",
                    "lending_id",
                    *compute_table_diff(
                        resolved_user_id,
                        "lending",
                        "LEND",
                        "lending_id",
                        [build_lending_row(r, book_id_map) for r in lending],
                        await fetch_sheet_table(client, bridge_url, "Lending", bridge_token),
                        fallback_mode="lending",
                        book_alias_map=book_alias_map,
                    )[:3],
                ),
            ]

            for table_name, key_field, to_append, to_update, to_delete in tables:
                summary[table_name] = {
                    "append": len(to_append),
                    "update": len(to_update),
                    "delete": len(to_delete),
                }
                print(
                    f"  {table_name}: +{len(to_append)} append, ~{len(to_update)} update, -{len(to_delete)} delete"
                )
                if dry_run or (not to_append and not to_update and not to_delete):
                    continue

                # Try 1-request-per-table batchSync first; fall back to row-by-row if Code.gs lacks it
                try:
                    await post_bridge_action(
                        client,
                        bridge_url,
                        bridge_token,
                        {
                            "action": "batchSync",
                            "table": table_name,
                            "keyField": key_field,
                            "updates": [{"keyValue": k, "record": rec} for k, rec in to_update],
                            "deletes": to_delete,
                            "appends": to_append,
                        },
                    )
                    continue
                except RuntimeError as batch_err:
                    print(f"  [{table_name}] batchSync unavailable ({batch_err}); falling back to row-by-row...")

                for key_val, rec in to_update:
                    await post_bridge_action(
                        client,
                        bridge_url,
                        bridge_token,
                        {
                            "action": "update",
                            "table": table_name,
                            "keyField": key_field,
                            "keyValue": key_val,
                            "record": rec,
                        },
                    )
                for key_val in to_delete:
                    await post_bridge_action(
                        client,
                        bridge_url,
                        bridge_token,
                        {
                            "action": "delete",
                            "table": table_name,
                            "keyField": key_field,
                            "keyValue": key_val,
                        },
                    )
                for rec in to_append:
                    await post_bridge_action(
                        client,
                        bridge_url,
                        bridge_token,
                        {"action": "append", "table": table_name, "record": rec},
                    )

        return summary
    finally:
        await db_manager.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Sync PostgreSQL -> Google Sheet for a single user.")
    parser.add_argument("--user-id", default=os.getenv("SYNC_USER_ID"))
    parser.add_argument("--username", default=os.getenv("SYNC_USERNAME"))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    asyncio.run(
        sync_db_to_sheet(
            user_id=args.user_id,
            username=args.username,
            database_url=os.getenv("DATABASE_URL") or settings.DATABASE_URL or "",
            bridge_url=os.getenv("GOOGLE_SHEETS_BRIDGE_URL") or "",
            bridge_token=os.getenv("BRIDGE_TOKEN"),
            dry_run=args.dry_run,
        )
    )


if __name__ == "__main__":
    main()
