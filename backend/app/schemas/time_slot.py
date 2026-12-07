"""Pydantic schemas for Time Slots with date range, break, and days threshold validations."""
import datetime
from typing import List, Optional, Dict
from pydantic import BaseModel, Field, model_validator, field_validator


class TimeSlotIn(BaseModel):
    date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$", json_schema_extra={"example": "2026-11-10"})
    start_time: str = Field(..., pattern=r"^\d{2}:\d{2}$", json_schema_extra={"example": "08:45"})
    end_time: str = Field(..., pattern=r"^\d{2}:\d{2}$", json_schema_extra={"example": "10:15"})
    label: str = Field("", max_length=80, json_schema_extra={"example": "Morning 1"})
    slot_type: str = Field("written", pattern="^(written|lab)$")

    @model_validator(mode="after")
    def validate_slot_times(self):
        try:
            slot_date = datetime.date.fromisoformat(self.date)
        except ValueError:
            raise ValueError(f"Invalid examination date '{self.date}'. Use YYYY-MM-DD format.")

        today = datetime.date.today()
        if slot_date < today:
            raise ValueError(
                f"Examination date {self.date} is in the past. "
                f"Only today ({today.isoformat()}) or future dates are allowed."
            )

        parts_s = self.start_time.split(":")
        parts_e = self.end_time.split(":")
        s_min = int(parts_s[0]) * 60 + int(parts_s[1])
        e_min = int(parts_e[0]) * 60 + int(parts_e[1])
        if s_min < 8 * 60 + 30:
            raise ValueError(f"Session start time ({self.start_time}) cannot be before 08:30 AM.")
        if e_min > 19 * 60 + 10:
            raise ValueError(f"Session end time ({self.end_time}) cannot be after 07:10 PM.")
        if e_min <= s_min:
            raise ValueError(f"Slot end time ({self.end_time}) must be later than its start time ({self.start_time}).")
        return self


class AutoGenerateSlotsIn(BaseModel):
    from_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$", json_schema_extra={"example": "2026-11-10"})
    exam_days: Optional[int] = Field(
        None,
        ge=1,
        le=18,
        description="Number of exam days. The end date is computed from the start date (weekends skipped when enabled).",
        json_schema_extra={"example": 8},
    )
    to_date: Optional[str] = Field(
        None,
        pattern=r"^\d{4}-\d{2}-\d{2}$",
        description="Legacy end date. Used only when exam_days is not provided.",
        json_schema_extra={"example": "2026-11-12"},
    )
    start_time: str = Field("08:30", pattern=r"^\d{2}:\d{2}$", json_schema_extra={"example": "08:30"})
    end_time: str = Field("17:40", pattern=r"^\d{2}:\d{2}$", json_schema_extra={"example": "17:40"})
    duration_minutes: int = Field(90, ge=15, le=360, json_schema_extra={"example": 90})
    break_minutes: int = Field(15, ge=1, le=180, description="Break cannot be zero (minimum 15 mins).", json_schema_extra={"example": 15})
    sessions_per_day: Optional[int] = Field(
        None,
        ge=1,
        le=4,
        description="Number of daily sessions: minimum 1, maximum 4. When set, the day end time is computed automatically.",
    )
    long_break_minutes: Optional[int] = Field(
        None,
        ge=30,
        le=240,
        description="Break between the morning and afternoon sessions (30 to 240 minutes).",
    )
    skip_weekends: bool = Field(True, json_schema_extra={"example": True})
    replace_existing: bool = False
    lab_mode: Optional[str] = Field(
        None,
        pattern="^(separate_days|separate_dates|concurrent)$",
        description="separate_dates: independent Lab & Theory date ranges. separate_days: reserve last days for labs. concurrent: labs share regular days.",
    )
    lab_days_count: Optional[int] = Field(
        None,
        description="Number of dedicated lab days (1 to 3) when lab_mode is separate_days.",
    )
    lab_from_date: Optional[str] = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    lab_to_date: Optional[str] = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    lab_exam_days: Optional[int] = Field(None, ge=3, le=5, description="Number of lab exam days (minimum 3, maximum 5).")
    lab_start_time: Optional[str] = Field(None, pattern=r"^\d{2}:\d{2}$")
    lab_duration_minutes: Optional[int] = Field(None, ge=15, le=360)
    lab_break_minutes: Optional[int] = Field(None, ge=1, le=180)
    lab_sessions_per_day: Optional[int] = Field(None, ge=1, le=4)
    lab_long_break_minutes: Optional[int] = Field(None, ge=30, le=240)
    lab_skip_weekends: Optional[bool] = None

    @field_validator("lab_days_count")
    @classmethod
    def validate_lab_days_threshold(cls, v):
        if v is not None:
            if v > 3:
                raise ValueError("Maximum 3 days can be fixed for labs.")
            if v < 1:
                raise ValueError("Number of lab days must be at least 1.")
        return v

    @model_validator(mode="after")
    def validate_dates_and_times(self):
        try:
            d_start = datetime.date.fromisoformat(self.from_date.strip())
        except ValueError as e:
            raise ValueError(f"Invalid date format (must be YYYY-MM-DD): {e}")

        today = datetime.date.today()
        if d_start < today:
            raise ValueError(
                f"From Date ({self.from_date}) is in the past. "
                f"Only today ({today.isoformat()}) or future dates are allowed."
            )

        if self.exam_days is None:
            if not self.to_date:
                raise ValueError("Provide the number of exam days (exam_days) or an end date (to_date).")
            try:
                d_end = datetime.date.fromisoformat(self.to_date.strip())
            except ValueError as e:
                raise ValueError(f"Invalid date format (must be YYYY-MM-DD): {e}")

            if d_start > d_end:
                raise ValueError("Start date (From Date) cannot be greater than End date (To Date). From date must be earlier than or equal to To date.")

            diff_days = (d_end - d_start).days + 1
            if diff_days < 6:
                raise ValueError(f"Exam duration must be at least 6 days (selected range is {diff_days} days).")
            if diff_days > 18:
                raise ValueError(f"Exam duration exceeds the maximum allowed threshold of 18 days (selected range is {diff_days} days). Maximum allowed duration is 18 days.")
        elif not (1 <= self.exam_days <= 18):
            raise ValueError("Exam days must be between 1 and 18 days.")

        if self.break_minutes <= 0:
            raise ValueError("Break duration between slots cannot be zero. Break must be at least 15 minutes (options: 15, 30, 45, or 60 minutes).")

        if self.sessions_per_day is not None:
            if not (1 <= self.sessions_per_day <= 4):
                raise ValueError("Daily sessions must be between 1 and 4.")
            if self.sessions_per_day >= 2 and self.long_break_minutes is None:
                raise ValueError("A long break between the morning and afternoon sessions is required (30 to 240 minutes).")

        parts_s = self.start_time.split(":")
        parts_e = self.end_time.split(":")
        s_min = int(parts_s[0]) * 60 + int(parts_s[1])
        e_min = int(parts_e[0]) * 60 + int(parts_e[1])
        if s_min < 8 * 60 + 30:
            raise ValueError(f"Daily start time ({self.start_time}) cannot be before 08:30 AM.")
        if self.sessions_per_day is None:
            if e_min <= s_min:
                raise ValueError(f"Day end time ({self.end_time}) must be later than start time ({self.start_time}).")
            if e_min > 19 * 60 + 10:
                raise ValueError(f"Daily end time ({self.end_time}) cannot be after 07:10 PM.")
            if (e_min - s_min) < self.duration_minutes:
                raise ValueError(f"Daily exam window ({e_min - s_min} mins) is shorter than the paper duration ({self.duration_minutes} mins).")

        if self.lab_mode == "separate_days" and self.lab_days_count is not None:
            if self.lab_days_count > 3:
                raise ValueError("Maximum 3 days can be fixed for labs.")
            if self.lab_days_count < 1:
                raise ValueError("Number of lab days must be at least 1.")

        if self.lab_mode == "separate_dates":
            if not self.lab_from_date:
                raise ValueError("Lab Start Date (lab_from_date) is required when using separate dates for Lab and Theory.")
            try:
                lab_start = datetime.date.fromisoformat(self.lab_from_date.strip())
            except ValueError as e:
                raise ValueError(f"Invalid Lab Start Date format (must be YYYY-MM-DD): {e}")
            if lab_start < today:
                raise ValueError(
                    f"Lab Start Date ({self.lab_from_date}) is in the past. "
                    f"Only today ({today.isoformat()}) or future dates are allowed."
                )
            if self.lab_exam_days is None:
                if not self.lab_to_date:
                    raise ValueError("Provide Lab Exam Days (lab_exam_days) or Lab End Date (lab_to_date).")
                try:
                    lab_end = datetime.date.fromisoformat(self.lab_to_date.strip())
                except ValueError as e:
                    raise ValueError(f"Invalid Lab End Date format (must be YYYY-MM-DD): {e}")
                if lab_start > lab_end:
                    raise ValueError("Lab Start Date cannot be greater than Lab End Date.")
                lab_span = (lab_end - lab_start).days + 1
                if lab_span < 3 or lab_span > 5:
                    raise ValueError("Lab exam days must be between 3 and 5 days (minimum 3, maximum 5).")
            elif not (3 <= self.lab_exam_days <= 5):
                raise ValueError("Lab exam days must be between 3 and 5 days (minimum 3, maximum 5).")
            if self.lab_start_time:
                lp = self.lab_start_time.split(":")
                if int(lp[0]) * 60 + int(lp[1]) < 8 * 60 + 30:
                    raise ValueError(f"Lab start time ({self.lab_start_time}) cannot be before 08:30 AM.")

        return self


class PresetSessionIn(BaseModel):
    start_time: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    end_time: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    label: str = Field("", max_length=80)
    slot_type: str = Field("written", pattern="^(written|lab)$")


class PresetTemplateIn(BaseModel):
    name: str = Field(..., max_length=120)
    days: int = Field(..., ge=1, le=18, description="Exam days cannot exceed the maximum threshold of 18 days.")
    sessions: List[PresetSessionIn]
    friday_sessions: Optional[List[PresetSessionIn]] = None
    long_break_minutes: int = Field(
        120,
        ge=30,
        le=240,
        description="Break between the morning and afternoon sessions (30 to 240 minutes).",
    )


class SlotPresetIn(BaseModel):
    preset: str = Field(..., pattern="^(midterm|terminal)$")
    from_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    study_holidays: List[str] = Field(default_factory=list)
    allow_boundary_overlap: bool = Field(
        False,
        description="Allow Lab and Theory ranges to share exactly one boundary day (e.g. lab ends on the day theory starts).",
    )
    replace_existing: bool = False
    requested_days: Optional[int] = Field(None, ge=1, le=18)
    custom_sessions: Optional[List[PresetSessionIn]] = None
    long_break_minutes: Optional[int] = Field(
        None,
        ge=30,
        le=240,
        description="Optional override for the morning-to-afternoon break (30 to 240 minutes).",
    )
    lab_mode: Optional[str] = Field(
        None,
        pattern="^(separate_days|separate_dates|concurrent)$",
        description="separate_dates: independent Lab & Theory date ranges. separate_days: reserve last days for labs. concurrent: labs share regular days.",
    )
    lab_days_count: Optional[int] = Field(
        None,
        description="Number of dedicated lab days (1 to 3) when lab_mode is separate_days.",
    )
    lab_from_date: Optional[str] = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    lab_exam_days: Optional[int] = Field(None, ge=3, le=5, description="Number of lab exam days (minimum 3, maximum 5).")
    lab_start_time: Optional[str] = Field(None, pattern=r"^\d{2}:\d{2}$")
    lab_duration_minutes: Optional[int] = Field(None, ge=15, le=360)
    lab_break_minutes: Optional[int] = Field(None, ge=1, le=180)
    lab_sessions_per_day: Optional[int] = Field(None, ge=1, le=4)
    lab_long_break_minutes: Optional[int] = Field(None, ge=30, le=240)
    lab_skip_weekends: Optional[bool] = None

    @field_validator("lab_days_count")
    @classmethod
    def validate_lab_days_threshold(cls, v):
        if v is not None:
            if v > 3:
                raise ValueError("Maximum 3 days can be fixed for labs.")
            if v < 1:
                raise ValueError("Number of lab days must be at least 1.")
        return v

    @model_validator(mode="after")
    def validate_preset_threshold(self):
        try:
            first_date = datetime.date.fromisoformat(self.from_date)
        except ValueError:
            raise ValueError(f"Invalid preset start date '{self.from_date}'. Use YYYY-MM-DD format.")

        today = datetime.date.today()
        if first_date < today:
            raise ValueError(
                f"Preset start date {self.from_date} is in the past. "
                f"Only today ({today.isoformat()}) or future dates are allowed."
            )

        for holiday in self.study_holidays:
            try:
                holiday_date = datetime.date.fromisoformat(holiday)
            except ValueError:
                raise ValueError(f"Invalid study holiday '{holiday}'. Use YYYY-MM-DD format.")
            if holiday_date < today:
                raise ValueError(
                    f"Study holiday {holiday} is in the past. "
                    f"Only today ({today.isoformat()}) or future dates are allowed."
                )

        if self.requested_days is not None:
            if self.requested_days > 18:
                raise ValueError(f"Exam duration exceeds the maximum allowed threshold of 18 days (requested: {self.requested_days} days).")
            if self.preset == "midterm" and (self.requested_days < 6 or self.requested_days > 9):
                raise ValueError(f"Midterm examination days threshold must be between 6 and 9 days (requested: {self.requested_days} days).")
            if self.preset == "terminal" and (self.requested_days < 7 or self.requested_days > 18):
                raise ValueError(f"Terminal/Final examination days threshold cannot exceed 18 days (must be between 7 and 18 days, requested: {self.requested_days} days).")

        if self.lab_mode == "separate_days" and self.lab_days_count is not None:
            if self.lab_days_count > 3:
                raise ValueError("Maximum 3 days can be fixed for labs.")
            if self.lab_days_count < 1:
                raise ValueError("Number of lab days must be at least 1.")

        if self.lab_mode == "separate_dates":
            if not self.lab_from_date:
                raise ValueError("Lab Start Date (lab_from_date) is required when using separate dates for Lab and Theory.")
            try:
                lab_start = datetime.date.fromisoformat(self.lab_from_date.strip())
            except ValueError as e:
                raise ValueError(f"Invalid Lab Start Date format (must be YYYY-MM-DD): {e}")
            if lab_start < today:
                raise ValueError(
                    f"Lab Start Date ({self.lab_from_date}) is in the past. "
                    f"Only today ({today.isoformat()}) or future dates are allowed."
                )

        return self


class BulkDeleteSlotsIn(BaseModel):
    slot_ids: List[str]


class BulkShiftSlotsIn(BaseModel):
    slot_ids: List[str]
    shift_days: int
