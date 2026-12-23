"""Seating Plan Matrix and DCS Seating Sheet routes."""
from typing import Optional
from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse

from data import store
from exports import seating_pdf, seating_xlsx
from app.services.seating_service import (
    resolve_seating_plan,
    save_custom_seating_plan as save_plan_service,
    regenerate_seating_plan as regenerate_plan_service,
    apply_seating_rooms_to_datesheet as apply_rooms_service,
)
from app.state import datesheet_state

router = APIRouter(prefix="/api/seating-plan", tags=["Seating Plan Management"])


@router.get("")
def get_seating_plan(slot_id: str = Query(..., description="ID of the time slot")):
    """Resolves and returns the seating plan matrix for an examination slot."""
    return resolve_seating_plan(slot_id)


@router.put("")
def save_custom_seating_plan(payload: dict):
    """Saves interactive manual adjustments to the seating plan in SQLite and synchronizes datesheet."""
    return save_plan_service(payload)


@router.post("/generate")
def regenerate_seating_plan(
    slot_id: str = Query(..., description="ID of the time slot"),
    exam_type: Optional[str] = Query(None, pattern="^(theory|lab)$", description="Exam type: theory or lab"),
):
    """Clears custom seating overrides for the slot and recalculates algorithmic layout."""
    return regenerate_plan_service(slot_id, exam_type=exam_type)


@router.post("/apply-rooms")
def apply_rooms_to_datesheet(
    slot_id: Optional[str] = Query(None, description="Apply rooms for this slot; omit to apply all slots"),
):
    """Writes generated seating-plan room numbers into the active datesheet."""
    return apply_rooms_service(slot_id=slot_id)


def _resolve_plans_for_export(slot_id: Optional[str], scope: str, date: Optional[str]):
    active_slot_ids = {e.get("slot_id") for e in (datesheet_state.get("datesheet") or []) if e.get("slot_id")}
    all_slots = [s for s in store.get_time_slots() if s["id"] in active_slot_ids]
    all_slots.sort(key=lambda s: (s.get("date", ""), s.get("start_time", ""), s.get("id", "")))

    if scope == "all":
        target_ids = [s["id"] for s in all_slots]
        stem = "IIUI_Seating_Arrangements_All_Dates"
    elif scope == "date" and date:
        target_ids = [s["id"] for s in all_slots if s.get("date") == date]
        stem = f"IIUI_Seating_Arrangements_{date}"
    else:
        target_ids = [slot_id] if slot_id else ([all_slots[0]["id"]] if all_slots else [])
        stem = f"IIUI_Seating_Arrangement_{slot_id or 'Slot'}"

    plans = []
    for sid in target_ids:
        try:
            plans.append(resolve_seating_plan(sid))
        except Exception:
            continue
    return plans, stem


@router.get("/export.xlsx")
def export_seating_plan_xlsx(
    slot_id: Optional[str] = Query(None, description="ID of the time slot (when scope=current)"),
    scope: str = Query("current", description="current | date | all"),
    date: Optional[str] = Query(None, description="Date string when scope=date"),
):
    """Downloads official DCS Seating Sheet(s) in Excel format."""
    plans, stem = _resolve_plans_for_export(slot_id, scope, date)
    buf = seating_xlsx(plans)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{stem}.xlsx"'},
    )


@router.get("/export.pdf")
def export_seating_plan_pdf(
    slot_id: Optional[str] = Query(None, description="ID of the time slot (when scope=current)"),
    scope: str = Query("current", description="current | date | all"),
    date: Optional[str] = Query(None, description="Date string when scope=date"),
):
    """Downloads official DCS Seating Sheet(s) with full tables in PDF format."""
    plans, stem = _resolve_plans_for_export(slot_id, scope, date)
    buf = seating_pdf(plans)
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{stem}.pdf"'},
    )

