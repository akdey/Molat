# backend/app/features/books/entity.py
from typing import Optional, List
from sqlalchemy import String, Integer, Numeric, Text, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.core.database import Base
from app.features.genres.entity import GenreEntity


class BookEntity(Base):
    __tablename__ = "books"

    book_id: Mapped[str] = mapped_column(String(50), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(100), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(500), nullable=False, index=True)
    subtitle: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    authors: Mapped[Optional[str]] = mapped_column(String(500), nullable=True, index=True)
    isbn_10: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, index=True)
    isbn_13: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, index=True)
    publisher: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    publication_year: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    page_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    height_mm: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    thickness_mm: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    preview_link: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    language: Mapped[Optional[str]] = mapped_column(String(100), default="English")
    cover_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reading_status: Mapped[str] = mapped_column(String(50), default="UNREAD", index=True)
    condition: Mapped[str] = mapped_column(String(50), default="Good")
    location: Mapped[Optional[str]] = mapped_column(String(200), default="Home Shelf")
    purchase_price: Mapped[Optional[float]] = mapped_column(Numeric(10, 2), nullable=True)
    rp: Mapped[Optional[float]] = mapped_column(Numeric(10, 2), nullable=True)
    purchase_date: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    rating: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    community_rating: Mapped[Optional[float]] = mapped_column(Numeric(3, 2), nullable=True)
    community_rating_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    alcove_id: Mapped[Optional[str]] = mapped_column(String(50), ForeignKey("alcoves.id", ondelete="SET NULL"), nullable=True, index=True)
    held_by_label: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    created_at: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    updated_at: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)

    # 3NF Relationship: Normalized genres linked via book_genres junction table
    genres: Mapped[List[GenreEntity]] = relationship(
        "GenreEntity",
        secondary="book_genres",
        lazy="selectin",
    )
