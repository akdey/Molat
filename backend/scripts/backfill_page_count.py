"""Backfill `page_count` for existing books using Google Books and Open Library APIs.

Usage:
  cd backend && .venv/bin/python -m scripts.backfill_page_count
"""
import asyncio
import logging
import random
from typing import Optional

import httpx
from sqlalchemy import select

from app.config import settings
from app.core.database import db_manager
from app.features.books.entity import BookEntity

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("molat.backfill_page_count")


async def _fetch_google_pages(client: httpx.AsyncClient, query: str) -> Optional[int]:
    for attempt in range(3):
        try:
            res = await client.get(
                "https://www.googleapis.com/books/v1/volumes",
                params={"q": query, "maxResults": 1},
            )
            if res.status_code == 429:
                wait_s = random.uniform(3.0, 6.0) * (attempt + 1)
                logger.warning("Google Books 429 rate limit; backing off %.1fs", wait_s)
                await asyncio.sleep(wait_s)
                continue
            if res.status_code != 200:
                return None
            items = res.json().get("items") or []
            if not items:
                return None
            pc = items[0].get("volumeInfo", {}).get("pageCount")
            if isinstance(pc, int) and 1 <= pc <= 20000:
                return pc
            return None
        except Exception:
            return None
    return None


async def _fetch_openlibrary_pages(client: httpx.AsyncClient, isbn: str) -> Optional[int]:
    try:
        res = await client.get(
            "https://openlibrary.org/api/books",
            params={"bibkeys": f"ISBN:{isbn}", "format": "json", "jscmd": "data"},
        )
        if res.status_code != 200:
            return None
        data = res.json().get(f"ISBN:{isbn}") or {}
        pc = data.get("number_of_pages")
        if isinstance(pc, int) and 1 <= pc <= 20000:
            return pc
    except Exception:
        return None
    return None


async def resolve_page_count(client: httpx.AsyncClient, book: BookEntity) -> Optional[int]:
    for raw_isbn in (book.isbn_13, book.isbn_10):
        clean = (raw_isbn or "").replace("-", "").replace(" ", "").strip()
        if not clean:
            continue
        pc = await _fetch_google_pages(client, f"isbn:{clean}")
        if pc:
            return pc
        pc = await _fetch_openlibrary_pages(client, clean)
        if pc:
            return pc

    if book.title:
        q = f'intitle:"{book.title.strip()}"'
        if book.authors:
            first_author = book.authors.split(",")[0].strip()
            if first_author:
                q += f' inauthor:"{first_author}"'
        pc = await _fetch_google_pages(client, q)
        if pc:
            return pc

    return None


async def backfill() -> None:
    if not settings.DATABASE_URL:
        print("DATABASE_URL is not configured.")
        return

    session_factory = await db_manager.init_engine(settings.DATABASE_URL)
    if not session_factory:
        print("Failed to initialize database.")
        return

    updated = 0
    scanned = 0
    try:
        async with session_factory() as session:
            books = (
                await session.execute(
                    select(BookEntity).where(BookEntity.page_count.is_(None))
                )
            ).scalars().all()

            scanned = len(books)
            print(f"Found {scanned} books missing page_count.")
            if not books:
                return

            async with httpx.AsyncClient(timeout=8.0) as client:
                for book in books:
                    pc = await resolve_page_count(client, book)
                    if pc:
                        book.page_count = pc
                        updated += 1
                        print(f"  + {book.title[:50]} -> {pc} pages")
                    await asyncio.sleep(random.uniform(1.2, 2.8))

            await session.commit()
            print(f"Backfill complete: updated {updated} of {scanned} books.")
    finally:
        await db_manager.close()


if __name__ == "__main__":
    asyncio.run(backfill())
