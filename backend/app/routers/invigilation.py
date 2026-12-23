"""Invigilation duty roster management, manual overrides, and recalculation routes."""
from typing import Optional

from fastapi import APIRouter, Query, status
from fastapi.responses import StreamingResponse

from app.schemas.invigilation import (
    DutyCreateIn,
    DutyGenerationIn,
    DutySwapIn,
    DutyUpdateIn,
    EcrShiftOverrideIn,
    EcrShiftSwapIn,
    FacultyPolicyIn,
    UnavailabilityCreateIn,
)
from app.services.invigilation_service import (
    add_faculty_unavailability,
    clear_ecr_shift_override,
    compile_combined_reports_xlsx_buffer,
    compile_daily_summary_pdf_buffer,
    compile_daily_summary_xlsx_buffer,
    compile_faculty_schedules_pdf_buffer,
    compile_faculty_schedules_xlsx_buffer,
    compile_workload_ecr_pdf_buffer,
    compile_workload_ecr_xlsx_buffer,
    create_manual_duty,
    delete_faculty_policy,
    delete_manual_duty,
    generate_duties,
    get_faculty_workload,
    get_roster_summary,
    get_slot_requirements,
    list_duties,
    list_faculty_policy,
    recalculate_duties,
    remove_faculty_unavailability,
    set_ecr_shift_override,
    swap_duties,
    swap_ecr_shifts,
    update_manual_duty,
    upsert_faculty_policy,
)
from database import database

router = APIRouter(prefix="/api/invigilation", tags=["Invigilation Management"])


@router.get("/duties")
def list_invigilation_duties(
    slot_id: Optional[str] = Query(None),
    instructor: Optional[str] = Query(None),
):
    """Lists current invigilation duties with slot, room, and policy metadata."""
    return list_duties(slot_id=slot_id, instructor=instructor)


@router.get("/roster")
def get_invigilation_roster():
    """Returns the roster, validation health, slot coverage, and faculty workload."""
    return get_roster_summary()


@router.get("/faculty")
def get_invigilation_faculty():
    """Returns eligible faculty, ECR exemptions, and current duty counts."""
    return get_faculty_workload()


@router.get("/slots/{slot_id}/requirements")
def get_invigilation_slot_requirements(slot_id: str):
    """Returns room-by-room staffing requirements and coverage for one slot."""
    return get_slot_requirements(slot_id)


@router.post("/generate")
def generate_invigilation_duties(payload: DutyGenerationIn):
    """Auto-generates duties enforcing staffing ratios, ECR exemptions, and the cap."""
    return generate_duties(
        slot_ids_filter=payload.slot_ids,
        preserve_manual=payload.preserve_manual,
        duty_cap=payload.duty_cap,
        release_invalid_manual=payload.release_invalid_manual,
        exam_type=payload.exam_type,
    )


@router.post("/recalculate")
def recalculate_invigilation_duties(payload: DutyGenerationIn):
    """Recalculates the roster while preserving valid manual overrides by default."""
    return recalculate_duties(
        slot_ids_filter=payload.slot_ids,
        preserve_manual=payload.preserve_manual,
        duty_cap=payload.duty_cap,
        release_invalid_manual=payload.release_invalid_manual,
        exam_type=payload.exam_type,
    )


@router.post("/duties", status_code=status.HTTP_201_CREATED)
def create_invigilation_duty(payload: DutyCreateIn):
    """Creates a manual assignment after validating every hard roster rule."""
    return create_manual_duty(payload.model_dump())


@router.patch("/duties/{duty_id}")
def update_invigilation_duty(duty_id: str, payload: DutyUpdateIn):
    """Updates a duty (usually a teacher replacement) and preserves it on recalc."""
    return update_manual_duty(duty_id, payload.model_dump(exclude_unset=True))


@router.put("/duties/{duty_id}")
def replace_invigilation_duty(duty_id: str, payload: DutyUpdateIn):
    """PUT alias for updating a duty."""
    return update_manual_duty(duty_id, payload.model_dump(exclude_unset=True))


@router.delete("/duties/{duty_id}")
def delete_invigilation_duty(duty_id: str):
    """Deletes a duty only when its room remains fully staffed."""
    return delete_manual_duty(duty_id)


@router.post("/duties/swap")
def swap_invigilation_duties(payload: DutySwapIn):
    """Swaps instructors between two scheduled duties after full validation."""
    return swap_duties(payload.source_duty_id, payload.target_duty_id)


@router.post("/ecr-overrides")
def upsert_ecr_shift_override_endpoint(payload: EcrShiftOverrideIn):
    """Manually assigns a specific ECR member to Morning or Evening Control Room duty."""
    return set_ecr_shift_override(payload.exam_date, payload.shift, payload.instructor)


@router.post("/ecr-overrides/swap")
def swap_ecr_shifts_endpoint(payload: EcrShiftSwapIn):
    """Swaps Morning ECR and Evening ECR on the given date."""
    return swap_ecr_shifts(payload.exam_date)


@router.delete("/ecr-overrides/{exam_date}/{shift}")
def delete_ecr_shift_override_endpoint(exam_date: str, shift: str):
    """Clears a manual ECR override so that shift returns to auto-rotation."""
    return clear_ecr_shift_override(exam_date, shift)


@router.get("/unavailability")
def list_faculty_unavailability_endpoint():
    """Lists all faculty leave / unavailability records."""
    return database.list_faculty_unavailability()


@router.post("/unavailability", status_code=status.HTTP_201_CREATED)
def add_faculty_unavailability_endpoint(payload: UnavailabilityCreateIn):
    """Marks a teacher unavailable on a date/shift and optionally reassigns their duties."""
    return add_faculty_unavailability(payload.model_dump())


@router.delete("/unavailability/{entry_id}")
def delete_faculty_unavailability_endpoint(entry_id: str):
    """Removes a faculty leave / unavailability record."""
    return remove_faculty_unavailability(entry_id)


@router.get("/faculty-policy")
def get_faculty_policy():
    """Lists every faculty member with their effective role and duty cap."""
    return list_faculty_policy()


@router.post("/faculty-policy")
def save_faculty_policy(payload: FacultyPolicyIn):
    """Adds a teacher or updates a role / max-duty override, then flags recalc."""
    return upsert_faculty_policy(payload.model_dump())


@router.delete("/faculty-policy/{instructor}")
def remove_faculty_policy(instructor: str):
    """Removes an override (and admin-added teachers) from the roster policy."""
    return delete_faculty_policy(instructor)


@router.get("/export/daily-summary.pdf")
def export_daily_exam_summary_pdf():
    """Downloads complete day-by-day summary PDF (rooms, papers, invigilators, ECR, time slots)."""
    buf = compile_daily_summary_pdf_buffer()
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="IIUI_Daily_Exam_Summary.pdf"'},
    )


@router.get("/export/workload-ecr.pdf")
def export_workload_and_ecr_pdf():
    """Downloads complete ECR Shift Rotation and Faculty Invigilation Workload PDF."""
    buf = compile_workload_ecr_pdf_buffer()
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="IIUI_Faculty_Workload_and_ECR.pdf"'},
    )


@router.get("/export/faculty-schedules.pdf")
def export_all_faculty_schedules_pdf():
    """Downloads one PDF with individual duty blocks for every faculty member (for faculty group sharing)."""
    buf = compile_faculty_schedules_pdf_buffer()
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="IIUI_All_Faculty_Duty_Schedules.pdf"'},
    )


_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@router.get("/export/daily-summary.xlsx")
def export_daily_exam_summary_xlsx():
    """Downloads complete day-by-day summary in Excel format."""
    buf = compile_daily_summary_xlsx_buffer()
    return StreamingResponse(
        buf,
        media_type=_XLSX_MIME,
        headers={"Content-Disposition": 'attachment; filename="IIUI_Daily_Exam_Summary.xlsx"'},
    )


@router.get("/export/workload-ecr.xlsx")
def export_workload_and_ecr_xlsx():
    """Downloads complete Faculty Workload & ECR Shift Rotation in Excel format."""
    buf = compile_workload_ecr_xlsx_buffer()
    return StreamingResponse(
        buf,
        media_type=_XLSX_MIME,
        headers={"Content-Disposition": 'attachment; filename="IIUI_Faculty_Workload_and_ECR.xlsx"'},
    )


@router.get("/export/all-reports.xlsx")
def export_combined_invigilation_reports_xlsx():
    """Downloads one Excel workbook with Daily Exam Duties, Faculty Workload, and ECR Rotation sheets."""
    buf = compile_combined_reports_xlsx_buffer()
    return StreamingResponse(
        buf,
        media_type=_XLSX_MIME,
        headers={"Content-Disposition": 'attachment; filename="IIUI_Invigilation_All_Reports.xlsx"'},
    )


@router.get("/export/faculty-schedules.xlsx")
def export_all_faculty_schedules_xlsx():
    """Downloads individual faculty duty blocks in Excel format."""
    buf = compile_faculty_schedules_xlsx_buffer()
    return StreamingResponse(
        buf,
        media_type=_XLSX_MIME,
        headers={"Content-Disposition": 'attachment; filename="IIUI_All_Faculty_Duty_Schedules.xlsx"'},
    )

