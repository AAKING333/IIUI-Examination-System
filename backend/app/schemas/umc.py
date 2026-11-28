"""Pydantic schemas for Unfair Means Case (UMC) Reports."""
from typing import List, Optional
from pydantic import BaseModel, Field, field_validator


class UMCReportIn(BaseModel):
    slot_id: str = Field(..., min_length=1)
    room_id: str = Field(..., min_length=1)
    roll_no: str = Field(..., min_length=3, max_length=30)
    course_code: str = Field(..., min_length=2, max_length=20)
    invigilator: str = Field(..., min_length=2, max_length=120)
    details: str = Field("", max_length=4000)
    evidence: List[str] = Field(..., min_length=1, max_length=10)
    signature_data: str = Field(..., min_length=16, max_length=2_000_000)
    student_signature: Optional[str] = Field("", max_length=2_000_000)

    @field_validator("roll_no")
    @classmethod
    def check_roll(cls, v: str) -> str:
        cleaned = (v or "").strip().upper()
        if len(cleaned) < 3:
            raise ValueError("Validation Error: Roll Number must have at least 3 characters.")
        return cleaned

    @field_validator("course_code")
    @classmethod
    def check_course(cls, v: str) -> str:
        cleaned = (v or "").strip().upper()
        if len(cleaned) < 2:
            raise ValueError("Validation Error: Course code must have at least 2 characters.")
        return cleaned

    @field_validator("invigilator")
    @classmethod
    def check_invigilator(cls, v: str) -> str:
        cleaned = (v or "").strip()
        if len(cleaned) < 2 or not any(c.isalpha() for c in cleaned):
            raise ValueError("Validation Error: Invigilator name must contain letters and be at least 2 characters.")
        return cleaned

    @field_validator("details")
    @classmethod
    def check_details(cls, v: Optional[str]) -> str:
        return (v or "").strip()

    @field_validator("evidence")
    @classmethod
    def check_evidence(cls, v: List[str]) -> List[str]:
        if not v or len(v) == 0:
            raise ValueError("Validation Error: At least one evidence item is required.")
        return v


class UMCReportUpdateIn(BaseModel):
    slot_id: Optional[str] = Field(None, min_length=1)
    room_id: Optional[str] = Field(None, min_length=1)
    roll_no: Optional[str] = Field(None, min_length=3, max_length=30)
    course_code: Optional[str] = Field(None, min_length=2, max_length=20)
    invigilator: Optional[str] = Field(None, min_length=2, max_length=120)
    details: Optional[str] = Field(None, max_length=4000)
    evidence: Optional[List[str]] = Field(None, min_length=1, max_length=10)
    signature_data: Optional[str] = Field(None, min_length=16, max_length=2_000_000)
    student_signature: Optional[str] = Field(None, max_length=2_000_000)
    student_statement: Optional[str] = Field(None, max_length=4000)
    invigilator_remarks: Optional[str] = Field(None, max_length=4000)
    instructor_comments: Optional[str] = Field(None, max_length=4000)
    status: Optional[str] = Field(None, pattern="^(statement_recorded|instructor_reviewed|approved)$")

    @field_validator("invigilator")
    @classmethod
    def check_update_invigilator(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if len(cleaned) < 2 or not any(c.isalpha() for c in cleaned):
            raise ValueError("Validation Error: Invigilator name must contain letters and be at least 2 characters.")
        return cleaned

    @field_validator("details")
    @classmethod
    def check_update_details(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None else v.strip()
