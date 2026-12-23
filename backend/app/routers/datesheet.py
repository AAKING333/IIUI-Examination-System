"""Datesheet Generation, Inspection, and Export routes."""
import base64
from typing import Optional
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from database import database
from app.routers.time_slots import get_lab_mode
from app.services.datesheet_service import (
    generate_datesheet_schedule,
    get_datesheet_with_synced_rooms,
    compile_datesheet_xlsx_buffer,
    compile_datesheet_pdf_buffer,
    import_datesheet_from_xlsx,
    is_current_datesheet_final,
)

router = APIRouter(prefix="/api/datesheet", tags=["Datesheet Management"])


class DatesheetImportIn(BaseModel):
    filename: str = "datesheet.xlsx"
    content_base64: str


def _export_filename(extension: str) -> str:
    term = "Final_Term" if is_current_datesheet_final() else "Midterm"
    return f"IIUI_{term}_Exam_Datesheet_Fall_2026.{extension}"


@router.post("/generate")
def generate_datesheet_endpoint(
    lab_mode: Optional[str] = Query(
        None,
        description="Lab scheduling mode: separate_days or concurrent. Defaults to the choice saved when slots were generated.",
    ),
    scope: Optional[str] = Query(
        "both",
        description="Which datesheet to generate: lab, theory, or both.",
    ),
):
    """Generates the clash-free exam schedule and synchronizes active room allocations."""
    return generate_datesheet_schedule(lab_mode=lab_mode or get_lab_mode(), scope=scope or "both")


@router.get("")
def get_current_datesheet():
    """Retrieves current datesheet with real-time room synchronization."""
    return get_datesheet_with_synced_rooms()


@router.get("/versions")
def get_datesheet_versions():
    """Lists published datesheet version history from database."""
    return database.get_datesheet_versions()


@router.get("/export.xlsx")
def export_datesheet_xlsx():
    """Downloads official IIUI examination datesheet in Excel format."""
    buf = compile_datesheet_xlsx_buffer()
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{_export_filename("xlsx")}"'},
    )


@router.post("/import.xlsx")
def import_datesheet_xlsx_endpoint(payload: DatesheetImportIn):
    """Imports a manually created or exported Excel (.xlsx) datesheet and publishes it."""
    b64 = payload.content_base64.strip()
    if "," in b64 and b64.lower().startswith("data:"):
        b64 = b64.split(",", 1)[1]
    try:
        raw_bytes = base64.b64decode(b64)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 file content.")
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded Excel file is empty.")
    return import_datesheet_from_xlsx(raw_bytes, filename=payload.filename)


@router.get("/export.pdf")
def export_datesheet_pdf():
    """Downloads official IIUI examination datesheet in PDF format."""
    buf = compile_datesheet_pdf_buffer()
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{_export_filename("pdf")}"'},
    )
