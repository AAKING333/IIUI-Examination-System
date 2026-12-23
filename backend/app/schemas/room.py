"""Pydantic schemas for Examination Rooms with strict dimension validations."""
from typing import List, Optional
from pydantic import BaseModel, Field, model_validator


class RoomIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=100, json_schema_extra={"example": "Room A"})
    rows: int = Field(..., ge=1, le=15, description="Number of rows (max 15).", json_schema_extra={"example": 6})
    columns: int = Field(..., ge=1, le=11, description="Number of columns (max 11).", json_schema_extra={"example": 10})
    room_type: Optional[str] = Field("hall", description="Room category: 'hall' (Examination Hall) or 'lab' (Computer Lab)")
    department: Optional[str] = Field("CS", description="Department e.g. 'CS' or 'IT'")
    invigilators_required: Optional[int] = Field(1, ge=1, le=10, description="Required invigilators for this room.")
    column_heights: Optional[List[int]] = Field(None, description="Optional physical seat height per column for irregular layouts.")

    @model_validator(mode="after")
    def validate_room_dimensions(self):
        if self.rows > 15:
            raise ValueError(f"Rows cannot be more than 15 (provided: {self.rows}).")
        if self.rows < 1:
            raise ValueError(f"Rows must be at least 1 (provided: {self.rows}).")
        if self.columns > 11:
            raise ValueError(f"Columns cannot be more than 11 (provided: {self.columns}).")
        if self.columns < 1:
            raise ValueError(f"Columns must be at least 1 (provided: {self.columns}).")

        if self.column_heights:
            if len(self.column_heights) != self.columns:
                raise ValueError(f"Column heights must provide exactly {self.columns} values (provided: {len(self.column_heights)}).")
            if any(height < 1 or height > 15 for height in self.column_heights):
                raise ValueError("Each column height must be between 1 and 15 seats.")
        if self.column_heights:
            self.rows = max(self.rows, max(self.column_heights))
        physical = sum(self.column_heights) if self.column_heights else (self.rows * self.columns)
        if physical > 165:
            raise ValueError(
                f"Room capacity cannot exceed 165 seats (calculated: {physical}). Maximum physical limit is 15 rows × 11 columns."
            )
        if physical < 1:
            raise ValueError("Room capacity must be at least 1 seat.")
        return self
