"""Backfill missing ISBN metadata for existing books:
  - page_count
  - height_mm, thickness_mm
  - description
  - preview_link
  - community_rating, community_rating_count

Uses random intervals, a descriptive User-Agent, 403/429 backoff, and per-book commits
so it never holds long locks on PostgreSQL.

Usage:
  cd backend && .venv/bin/python -m scripts.backfill_page_count
"""
import argparse
import asyncio
import logging
import os
import random
import re
import sys
from pathlib import Path
from typing import Any, Dict, Optional

import httpx
from sqlalchemy import or_, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings
from app.core.database import db_manager
from app.features.books.entity import BookEntity

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("molat.backfill_metadata")

HEADERS = {
    "User-Agent": "MolatPersonalLibrary/2.0 (https://molat-akdey.vercel.app; personal-catalogue)",
    "Accept": "application/json",
}


def _parse_dimension_mm(raw: Optional[str], min_mm: int, max_mm: int) -> Optional[int]:
    if not raw or not isinstance(raw, str):
        return None
    m = re.search(r"(\d+(?:\.\d+)?)", raw)
    if not m:
        return None
    val = float(m.group(1))
    if val <= 0:
        return None
    mm = round(val * 10) if "cm" in raw.lower() else round(val)
    return mm if min_mm <= mm <= max_mm else None


def _clean_html(raw: Optional[str]) -> Optional[str]:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = re.sub(r"<[^>]+>", "", raw).strip()
    return cleaned if len(cleaned) > 15 else None


async def _fetch_google_info(client: httpx.AsyncClient, query: str) -> Optional[Dict[str, Any]]:
    api_key = os.getenv("GOOGLE_BOOKS_API_KEY", "").strip()
    for attempt in range(3):
        try:
            params: Dict[str, Any] = {"q": query, "maxResults": 1}
            if api_key:
                params["key"] = api_key
            res = await client.get(
                "https://www.googleapis.com/books/v1/volumes",
                params=params,
                headers=HEADERS,
            )
            if res.status_code in (403, 429):
                wait_s = random.uniform(4.0, 8.0) * (attempt + 1)
                logger.warning("Google Books HTTP %s; backing off %.1fs", res.status_code, wait_s)
                await asyncio.sleep(wait_s)
                continue
            if res.status_code != 200:
                return None
            items = res.json().get("items") or []
            if not items:
                return None
            volume_info = items[0].get("volumeInfo") or {}
            volume_id = items[0].get("id")
            # Google Books search endpoint omits dimensions; fetch individual volume detail when missing
            if volume_id and not volume_info.get("dimensions"):
                try:
                    detail_params: Dict[str, Any] = {"key": api_key} if api_key else {}
                    detail_res = await client.get(
                        f"https://www.googleapis.com/books/v1/volumes/{volume_id}",
                        params=detail_params,
                        headers=HEADERS,
                    )
                    if detail_res.status_code == 200:
                        detail_info = detail_res.json().get("volumeInfo") or {}
                        if detail_info.get("dimensions"):
                            volume_info["dimensions"] = detail_info["dimensions"]
                        for k in ("pageCount", "description", "averageRating", "ratingsCount", "previewLink", "infoLink"):
                            if k not in volume_info and k in detail_info:
                                volume_info[k] = detail_info[k]
                except Exception:
                    pass
            return volume_info
        except Exception:
            return None
    return None


def _parse_openlibrary_dimensions(raw: Optional[str]) -> Dict[str, int]:
    """Parse Open Library physical_dimensions (e.g. '8.5 x 5.5 x 1.2 inches' or '21 x 14 x 2.5 cm')."""
    if not raw or not isinstance(raw, str):
        return {}
    nums = [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)", raw)]
    if not nums:
        return {}
    lower = raw.lower()
    factor = 25.4 if ("inch" in lower or "in" in lower.split()) else (10.0 if "cm" in lower else 1.0)
    mms = sorted((round(n * factor) for n in nums if n > 0), reverse=True)
    out: Dict[str, int] = {}
    if mms and 50 <= mms[0] <= 600:
        out["height_mm"] = mms[0]
    if len(mms) >= 3 and 2 <= mms[-1] <= 200:
        out["thickness_mm"] = mms[-1]
    return out


async def _fetch_openlibrary_info(client: httpx.AsyncClient, isbn: str) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    try:
        res = await client.get(
            "https://openlibrary.org/api/books",
            params={"bibkeys": f"ISBN:{isbn}", "format": "json", "jscmd": "data"},
            headers=HEADERS,
        )
        if res.status_code == 200:
            data = res.json().get(f"ISBN:{isbn}") or {}
            pc = data.get("number_of_pages")
            if isinstance(pc, int) and 1 <= pc <= 20000:
                out["page_count"] = pc
            if isinstance(data.get("url"), str):
                out["preview_link"] = data["url"]

        isbn_res = await client.get(f"https://openlibrary.org/isbn/{isbn}.json", headers=HEADERS)
        if isbn_res.status_code == 200:
            isbn_data = isbn_res.json()
            if "page_count" not in out and isinstance(isbn_data.get("number_of_pages"), int):
                pc = isbn_data["number_of_pages"]
                if 1 <= pc <= 20000:
                    out["page_count"] = pc
            ol_dims = _parse_openlibrary_dimensions(isbn_data.get("physical_dimensions"))
            if "height_mm" in ol_dims:
                out["height_mm"] = ol_dims["height_mm"]
            if "thickness_mm" in ol_dims:
                out["thickness_mm"] = ol_dims["thickness_mm"]
            works = isbn_data.get("works") or []
            if works and works[0].get("key"):
                w_res = await client.get(
                    f"https://openlibrary.org{works[0]['key']}.json", headers=HEADERS
                )
                if w_res.status_code == 200:
                    w_data = w_res.json()
                    raw_desc = (
                        w_data.get("description")
                        if isinstance(w_data.get("description"), str)
                        else (w_data.get("description") or {}).get("value")
                    )
                    cleaned = _clean_html(raw_desc)
                    if cleaned:
                        out["description"] = cleaned
    except Exception:
        pass
    return out


async def resolve_metadata(client: httpx.AsyncClient, book: BookEntity) -> Dict[str, Any]:
    merged: Dict[str, Any] = {}

    def _merge_google(info: Optional[Dict[str, Any]]) -> None:
        if not info:
            return
        pc = info.get("pageCount")
        if "page_count" not in merged and isinstance(pc, int) and 1 <= pc <= 20000:
            merged["page_count"] = pc
        desc = _clean_html(info.get("description"))
        if "description" not in merged and desc:
            merged["description"] = desc
        link = info.get("previewLink") or info.get("infoLink")
        if "preview_link" not in merged and isinstance(link, str) and link.strip():
            merged["preview_link"] = link.replace("http://", "https://").strip()
        avg_r = info.get("averageRating")
        if "community_rating" not in merged and isinstance(avg_r, (int, float)) and 0 < avg_r <= 5:
            merged["community_rating"] = round(float(avg_r), 2)
        cnt_r = info.get("ratingsCount")
        if "community_rating_count" not in merged and isinstance(cnt_r, int) and cnt_r > 0:
            merged["community_rating_count"] = cnt_r
        dims = info.get("dimensions") or {}
        if isinstance(dims, dict):
            h = _parse_dimension_mm(dims.get("height"), 50, 600)
            t = _parse_dimension_mm(dims.get("thickness"), 2, 200)
            if "height_mm" not in merged and h:
                merged["height_mm"] = h
            if "thickness_mm" not in merged and t:
                merged["thickness_mm"] = t

    for raw_isbn in (book.isbn_13, book.isbn_10):
        clean = (raw_isbn or "").replace("-", "").replace(" ", "").strip()
        if not clean:
            continue
        _merge_google(await _fetch_google_info(client, f"isbn:{clean}"))
        ol_info = await _fetch_openlibrary_info(client, clean)
        for k, v in ol_info.items():
            merged.setdefault(k, v)
        if merged.get("page_count") and merged.get("description"):
            break

    if book.title and not (merged.get("page_count") and merged.get("description")):
        q = f'intitle:"{book.title.strip()}"'
        if book.authors:
            first_author = book.authors.split(",")[0].strip()
            if first_author:
                q += f' inauthor:"{first_author}"'
        _merge_google(await _fetch_google_info(client, q))

    return merged


async def backfill(limit: int = 0) -> None:
    if not settings.DATABASE_URL:
        print("DATABASE_URL is not configured.")
        return

    session_factory = await db_manager.init_engine(settings.DATABASE_URL)
    if not session_factory:
        print("Failed to initialize database.")
        return

    updated_books = 0
    try:
        async with session_factory() as session:
            stmt = select(BookEntity.book_id).where(
                or_(
                    BookEntity.page_count.is_(None),
                    BookEntity.height_mm.is_(None),
                    BookEntity.thickness_mm.is_(None),
                    BookEntity.description.is_(None),
                    BookEntity.preview_link.is_(None),
                    BookEntity.community_rating.is_(None),
                )
            )
            if limit > 0:
                stmt = stmt.limit(limit)
            book_ids = (await session.execute(stmt)).scalars().all()

        print(f"Found {len(book_ids)} books to process (limit={limit or 'all'}).")
        if not book_ids:
            return

        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
            for bid in book_ids:
                async with session_factory() as session:
                    book = await session.get(BookEntity, bid)
                    if not book:
                        continue
                    meta = await resolve_metadata(client, book)
                    changed: list[str] = []
                    for field in (
                        "page_count",
                        "height_mm",
                        "thickness_mm",
                        "description",
                        "preview_link",
                        "community_rating",
                        "community_rating_count",
                    ):
                        if getattr(book, field) is None and meta.get(field) is not None:
                            setattr(book, field, meta[field])
                            changed.append(field)

                    if changed:
                        await session.commit()
                        updated_books += 1
                        print(f"  + {book.title[:45]} -> {', '.join(changed)}")

                await asyncio.sleep(random.uniform(3.0, 6.0))

        print(f"Metadata backfill complete: updated {updated_books} of {len(book_ids)} books.")
    finally:
        await db_manager.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Backfill missing ISBN metadata.")
    parser.add_argument("--limit", type=int, default=0, help="Max books per run (0 = all)")
    args = parser.parse_args()
    asyncio.run(backfill(limit=args.limit))
