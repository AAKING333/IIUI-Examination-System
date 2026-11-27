"""Pydantic schemas for Teachers / Faculty management."""
from typing import List, Optional
from pydantic import BaseModel, Field


class TeacherIn(BaseModel):
    name: str = Field(..., min_length=2, description="Faculty member full name")
    designation: Optional[str] = Field("Lecturer", description="Academic designation")
    department: Optional[str] = Field("Computer Science", description="Department / Field")
    email: Optional[str] = Field("", description="Official email address")
    phone: Optional[str] = Field("", description="Contact phone number")
    is_active: Optional[bool] = Field(True, description="Active teaching status")


class TeacherUpdateIn(BaseModel):
    name: Optional[str] = Field(None, min_length=2)
    designation: Optional[str] = None
    department: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    is_active: Optional[bool] = None


class TeacherOut(BaseModel):
    id: str
    name: str
    designation: str = "Lecturer"
    department: str = "Computer Science"
    email: str = ""
    phone: str = ""
    is_active: bool = True
    assigned_count: int = 0
    assigned_courses: List[str] = []
