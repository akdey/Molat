# backend/app/core/database.py
import logging
from typing import AsyncGenerator, Optional
from urllib.parse import urlparse, quote, unquote
from sqlalchemy.ext.asyncio import create_async_engine, AsyncEngine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase

logger = logging.getLogger("molat.database")


class Base(DeclarativeBase):
    """SQLAlchemy 2.0 Declarative Base shared across all feature slice entities."""
    pass


def _normalize_database_url(dsn: str) -> str:
    """
    Ensures database DSN uses the asyncpg driver dialect (postgresql+asyncpg://)
    and safely URL-percent-encodes user credentials if special characters (like '@' or ':')
    exist in the username or password without prior encoding.
    """
    clean_dsn = dsn.strip()
    if clean_dsn.startswith("postgresql://"):
        clean_dsn = "postgresql+asyncpg://" + clean_dsn[len("postgresql://"):]
    elif clean_dsn.startswith("postgres://"):
        clean_dsn = "postgresql+asyncpg://" + clean_dsn[len("postgres://"):]

    prefix, sep, rest = clean_dsn.partition("://")
    if not sep:
        return clean_dsn

    # Find the boundary of authority (before / or ?)
    path_start = len(rest)
    for ch in ("/", "?"):
        idx = rest.find(ch)
        if idx != -1 and idx < path_start:
            path_start = idx

    authority = rest[:path_start]
    remainder = rest[path_start:]

    # In authority: user:password@host:port
    # The LAST "@" separates user credentials from host[:port]
    if "@" in authority:
        userinfo, hostport = authority.rsplit("@", 1)
        if ":" in userinfo:
            user, pwd = userinfo.split(":", 1)
            # URL-encode user and password to prevent '@' or ':' in credentials breaking host extraction
            userinfo = f"{quote(unquote(user), safe='')}:{quote(unquote(pwd), safe='')}"
        else:
            userinfo = quote(unquote(userinfo), safe='')
        authority = f"{userinfo}@{hostport}"

    return f"{prefix}://{authority}{remainder}"


class DatabaseManager:
    """Manages the SQLAlchemy 2.0 async engine and session factory."""

    def __init__(self):
        self.engine: Optional[AsyncEngine] = None
        self.session_factory: Optional[async_sessionmaker[AsyncSession]] = None

    @property
    def is_connected(self) -> bool:
        return self.engine is not None and self.session_factory is not None

    async def init_engine(self, dsn: Optional[str]) -> Optional[async_sessionmaker[AsyncSession]]:
        if not dsn or "[YOUR-DATABASE-PASSWORD]" in dsn or "[YOUR-PASSWORD]" in dsn:
            logger.info("Database URL placeholder detected or empty. Skipping database initialization.")
            return None

        try:
            logger.info("Initializing SQLAlchemy 2.0 AsyncEngine...")
            normalized_url = _normalize_database_url(dsn)

            # SSL handling for hosted PostgreSQL (Supabase / AWS / GCP)
            connect_args = {}
            if "supabase" in normalized_url or "ssl" in normalized_url:
                connect_args["ssl"] = "require"

            # Strip any query parameters asyncpg does not natively support
            parsed = urlparse(normalized_url)
            clean_url = f"{parsed.scheme}://{parsed.netloc}{parsed.path}"

            self.engine = create_async_engine(
                clean_url,
                echo=False,
                pool_size=10,
                max_overflow=5,
                pool_pre_ping=True,
                connect_args=connect_args,
            )

            self.session_factory = async_sessionmaker(
                bind=self.engine,
                expire_on_commit=False,
                class_=AsyncSession,
            )

            # Auto-register all slice entity models onto Base.metadata
            import app.features.auth.entity  # noqa
            import app.features.alcoves.entity  # noqa
            import app.features.books.entity  # noqa
            import app.features.genres.entity  # noqa
            import app.features.reading.entity  # noqa
            import app.features.lending.entity  # noqa
            import app.features.wishlist.entity  # noqa
            import app.features.settings.entity  # noqa
            import app.features.notifications.entity  # noqa
            import app.features.adda.entity  # noqa

            # Fast, lock-free schema check: skip create_all on Postgres if all tables already exist
            if "postgresql" in clean_url:
                from sqlalchemy import text
                existing_tables = set()
                try:
                    async with self.engine.connect() as conn:
                        tbl_rows = (
                            await conn.execute(
                                text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
                            )
                        ).fetchall()
                        existing_tables = {r[0] for r in tbl_rows}
                except Exception:
                    existing_tables = set()

                expected_tables = set(Base.metadata.tables.keys())
                if not expected_tables.issubset(existing_tables):
                    async with self.engine.begin() as conn:
                        await conn.run_sync(Base.metadata.create_all)
            else:
                async with self.engine.begin() as conn:
                    await conn.run_sync(Base.metadata.create_all)

            # Fast, lock-free column check: only run ALTER TABLE if columns are actually missing
            if "postgresql" in clean_url:
                from sqlalchemy import text
                try:
                    async with self.engine.connect() as conn:
                        rows = (
                            await conn.execute(
                                text(
                                    "SELECT table_name, column_name, is_nullable "
                                    "FROM information_schema.columns "
                                    "WHERE table_schema = 'public' "
                                    "AND table_name IN ('users', 'books', 'reading_logs')"
                                )
                            )
                        ).fetchall()

                    existing_cols = {(r[0], r[1]): r[2] for r in rows}
                    column_migrations = [
                        ("users", "email_verified", "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE"),
                        ("books", "alcove_id", "ALTER TABLE books ADD COLUMN IF NOT EXISTS alcove_id VARCHAR(50) REFERENCES alcoves(id) ON DELETE SET NULL"),
                        ("books", "held_by_label", "ALTER TABLE books ADD COLUMN IF NOT EXISTS held_by_label VARCHAR(100)"),
                        ("books", "page_count", "ALTER TABLE books ADD COLUMN IF NOT EXISTS page_count INTEGER"),
                        ("books", "description", "ALTER TABLE books ADD COLUMN IF NOT EXISTS description TEXT"),
                        ("books", "preview_link", "ALTER TABLE books ADD COLUMN IF NOT EXISTS preview_link TEXT"),
                        ("books", "community_rating", "ALTER TABLE books ADD COLUMN IF NOT EXISTS community_rating NUMERIC(3, 2)"),
                        ("books", "community_rating_count", "ALTER TABLE books ADD COLUMN IF NOT EXISTS community_rating_count INTEGER"),
                        ("books", "height_mm", "ALTER TABLE books ADD COLUMN IF NOT EXISTS height_mm INTEGER"),
                        ("books", "thickness_mm", "ALTER TABLE books ADD COLUMN IF NOT EXISTS thickness_mm INTEGER"),
                        ("reading_logs", "book_title", "ALTER TABLE reading_logs ADD COLUMN IF NOT EXISTS book_title VARCHAR(500)"),
                    ]
                    pending_ddl = [
                        sql for tbl, col, sql in column_migrations if (tbl, col) not in existing_cols
                    ]
                    if existing_cols.get(("reading_logs", "book_id")) == "NO":
                        pending_ddl.append("ALTER TABLE reading_logs ALTER COLUMN book_id DROP NOT NULL")

                    if pending_ddl:
                        for sql in pending_ddl:
                            async with self.engine.begin() as ddl_conn:
                                await ddl_conn.execute(text("SET LOCAL lock_timeout = '10s'"))
                                await ddl_conn.execute(text(sql))
                        logger.info("Applied %d pending column migration(s).", len(pending_ddl))
                except Exception as mig_err:
                    logger.warning("Non-fatal schema migration check/apply warning: %s", mig_err)

            logger.info("SQLAlchemy 2.0 AsyncEngine and slice entities initialized successfully.")
            return self.session_factory

        except Exception as e:
            logger.error(f"Failed to initialize SQLAlchemy 2.0 engine: {e}", exc_info=True)
            self.engine = None
            self.session_factory = None
            return None

    async def close(self) -> None:
        if self.engine:
            logger.info("Disposing SQLAlchemy AsyncEngine...")
            await self.engine.dispose()
            self.engine = None
            self.session_factory = None


db_manager = DatabaseManager()


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency yielding an isolated async database session per request."""
    if not db_manager.session_factory:
        raise RuntimeError("Database engine is not initialized. Please verify DATABASE_URL.")
    async with db_manager.session_factory() as session:
        yield session
