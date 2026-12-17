# backend/app/features/reading/models.py
from datetime import date, datetime
from typing import Optional, List, Dict
from zoneinfo import ZoneInfo
from pydantic import BaseModel, Field, field_validator, model_validator

IST = ZoneInfo("Asia/Kolkata")

READING_LOGS_COLUMNS = [
    "log_id", "book_id", "session_date", "start_page", "end_page",
    "pages_read", "duration_minutes", "session_note", "created_at",
]


class ReadingLogCreate(BaseModel):
    book_id: str
    session_date: Optional[str] = None
    start_page: int = Field(..., ge=1, description="Starting page (1-indexed)")
    end_page: int = Field(..., ge=1, description="Ending page (inclusive)")
    pages_read: Optional[int] = Field(None, ge=1)
    duration_minutes: Optional[int] = Field(0, ge=0)
    session_note: Optional[str] = None
    finished_book: Optional[bool] = False
    rating: Optional[int] = Field(None, ge=1, le=5)

    @field_validator("session_date")
    @classmethod
    def validate_session_date(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        s = v.strip()
        try:
            if len(s) == 10:
                parsed = date.fromisoformat(s)
            else:
                dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
                if dt.tzinfo is not None:
                    dt = dt.astimezone(IST)
                parsed = dt.date()
        except ValueError:
            raise ValueError("session_date must be a valid YYYY-MM-DD or ISO datetime string")
        if parsed < date(1970, 1, 1):
            raise ValueError("session_date cannot be earlier than 1970-01-01")
        return parsed.strftime("%Y-%m-%d")

    @model_validator(mode="after")
    def validate_page_range(self) -> "ReadingLogCreate":
        if self.end_page < self.start_page:
            raise ValueError(f"end_page ({self.end_page}) cannot be less than start_page ({self.start_page})")
        if self.pages_read is None:
            self.pages_read = (self.end_page - self.start_page) + 1
        return self


class ReadingLog(BaseModel):
    log_id: str
    book_id: Optional[str] = None
    book_title: Optional[str] = None
    user_id: str = "owner"
    session_date: str
    start_page: int
    end_page: int
    pages_read: int
    duration_minutes: int
    session_note: Optional[str] = None
    created_at: str


class StreakSummaryResponse(BaseModel):
    current_streak_days: int
    longest_streak_days: int
    streak_at_risk: bool
    today_pages: int
    daily_goal_pages: int = 15
    freeze_bank_count: int = 1
    freeze_max_bank: int = 3
    freeze_progress_days: int = 0
    freeze_next_tier_required: int = 7
    freeze_recovery_active: bool = False
    frozen_dates: List[str] = Field(default_factory=list)
    grace_freeze_used: bool = False
    grace_freeze_available: bool = False
    freeze_cooldown_days_left: int = 0
    freeze_prior_pages: int = 0
    freeze_required_pages: int = 0
    reading_velocity_pages_per_day: float
    heatmap_365: Dict[str, int]
