"""Time Slots and Exam Session Scheduling routes."""
import copy
import datetime
import json
from pathlib import Path
from typing import Dict, List, Optional
from fastapi import APIRouter, HTTPException, status

from data import store, overlaps_lunch_break, LUNCH_BREAK_MESSAGE
from app.schemas.time_slot import (
    TimeSlotIn,
    AutoGenerateSlotsIn,
    SlotPresetIn,
    PresetTemplateIn,
    BulkDeleteSlotsIn,
    BulkShiftSlotsIn,
)
from app.state import seating_cache

router = APIRouter(prefix="/api/time-slots", tags=["Time Slots Management"])

PRESETS_FILE = Path(__file__).resolve().parent.parent.parent / "presets_config.json"

# Lab scheduling preference chosen when slots are generated.
LAB_MODES = ("separate_days", "separate_dates", "concurrent")
DEFAULT_LAB_MODE = "separate_days"
LAB_MODE_KEY = "lab_mode"
LAB_DAYS_COUNT_KEY = "lab_days_count"

# Fixed session rules: midterms run 4 sessions per day, terminal/final exams run 3.
EXPECTED_DAILY_SESSIONS = {"midterm": 4, "terminal": 3}
# Number of sessions before the long morning-to-afternoon break.
MORNING_SESSIONS = {"midterm": 2, "terminal": 1}

# Official closing times: terminal theory ends 4:45 PM, practical labs end 5:00 PM.
PRESET_LAST_END_MIN = {"terminal": 16 * 60 + 45, "lab": 17 * 60}


def _time_to_minutes(value: str) -> int:
    hours, minutes = value.split(":")
    return int(hours) * 60 + int(minutes)


def _minutes_to_time(value: int) -> str:
    return f"{value // 60:02d}:{value % 60:02d}"


def _validate_session_times(times: list, allow_lunch_overlap: bool = False) -> None:
    previous_end = -1
    for start, end, _, _ in times:
        start_min = _time_to_minutes(start)
        end_min = _time_to_minutes(end)
        if not (0 <= start_min < end_min <= 24 * 60):
            raise HTTPException(
                status_code=400,
                detail=f"Preset session {start}-{end} must start and end within the same day.",
            )
        if start_min < 8 * 60 + 30:
            raise HTTPException(
                status_code=400,
                detail=f"Preset session {start}-{end} starts before 08:30 AM.",
            )
        if end_min > 19 * 60 + 10:
            raise HTTPException(
                status_code=400,
                detail=f"Preset session {start}-{end} ends after 07:10 PM.",
            )
        if start_min < previous_end:
            raise HTTPException(
                status_code=400,
                detail=f"Preset session {start}-{end} overlaps the session before it.",
            )
        if not allow_lunch_overlap and overlaps_lunch_break(start_min, end_min):
            raise HTTPException(
                status_code=400,
                detail=f"Preset session {start}-{end} falls in the lunch break. {LUNCH_BREAK_MESSAGE}",
            )
        previous_end = end_min


def _apply_long_break(times: list, long_break_minutes: Optional[int], preset: str = "") -> list:
    """Shift every evening session so the morning-to-evening gap is exactly the requested break."""
    if not long_break_minutes or len(times) < 2:
        return times
    # Find first evening index (start time >= 13:00)
    split = None
    for idx, (start, end, label, slot_type) in enumerate(times):
        if _time_to_minutes(start) >= 13 * 60:
            split = idx
            break
    if split is None or split == 0:
        return times
    current_gap = _time_to_minutes(times[split][0]) - _time_to_minutes(times[split - 1][1])
    delta = long_break_minutes - current_gap
    if delta == 0:
        return times
    shifted = []
    for index, (start, end, label, slot_type) in enumerate(times):
        if index >= split:
            start = _minutes_to_time(_time_to_minutes(start) + delta)
            end = _minutes_to_time(_time_to_minutes(end) + delta)
        shifted.append((start, end, label, slot_type))
    _validate_session_times(shifted)
    return shifted


def _validate_session_count(preset: str, sessions: list) -> None:
    if not sessions or len(sessions) < 1:
        raise HTTPException(
            status_code=400,
            detail=f"The {preset.title()} preset must have at least 1 daily examination session.",
        )
    if len(sessions) > 8:
        raise HTTPException(
            status_code=400,
            detail=f"The {preset.title()} preset cannot exceed 8 daily sessions (provided: {len(sessions)}).",
        )


def _validate_preset_end_caps(preset: str, sessions: list) -> None:
    """Terminal theory must finish by 4:45 PM; practical labs must finish by 5:00 PM."""
    limit = PRESET_LAST_END_MIN.get(preset)
    if limit is None:
        return
    limit_label = "04:45 PM" if preset == "terminal" else "05:00 PM"
    for session in sessions:
        start = getattr(session, "start_time", None) or session["start_time"]
        end = getattr(session, "end_time", None) or session["end_time"]
        end_min = _time_to_minutes(end)
        if end_min > limit:
            label = "Terminal theory" if preset == "terminal" else "Lab"
            raise HTTPException(
                status_code=400,
                detail=(
                    f"{label} session {start}-{end} ends after {limit_label}. "
                    f"{label} sessions must end by {limit_label}."
                ),
            )

def _is_single_boundary_day(overlap: list, theory_dates: set, lab_dates: set) -> bool:
    """True when the two date ranges share exactly one day and it is the touching boundary
    (lab end = theory start, or theory end = lab start)."""
    if len(overlap) != 1 or not theory_dates or not lab_dates:
        return False
    shared = overlap[0]
    theory = sorted(theory_dates)
    labs = sorted(lab_dates)
    return (
        (shared == labs[-1] and shared == theory[0])
        or (shared == theory[-1] and shared == labs[0])
    )


DEFAULT_PRESET_TEMPLATES = {
    "midterm": {
        "name": "Midterm Examination",
        "days": 8,
        "long_break_minutes": 120,
        "sessions": [
            {"start_time": "08:45", "end_time": "10:15", "label": "Morning 1", "slot_type": "written"},
            {"start_time": "10:30", "end_time": "12:00", "label": "Morning 2", "slot_type": "written"},
            {"start_time": "14:00", "end_time": "15:30", "label": "Evening 1", "slot_type": "written"},
            {"start_time": "15:45", "end_time": "17:15", "label": "Evening 2", "slot_type": "written"},
        ],
        "friday_sessions": [
            {"start_time": "08:45", "end_time": "10:15", "label": "Morning 1", "slot_type": "written"},
            {"start_time": "10:30", "end_time": "12:00", "label": "Morning 2", "slot_type": "written"},
            {"start_time": "14:00", "end_time": "15:30", "label": "Evening 1", "slot_type": "written"},
            {"start_time": "15:45", "end_time": "17:15", "label": "Evening 2", "slot_type": "written"},
        ],
    },
    "terminal": {
        "name": "Terminal Examination",
        "days": 18,
        "long_break_minutes": 180,
        "sessions": [
            {"start_time": "08:45", "end_time": "11:15", "label": "Morning", "slot_type": "written"},
            {"start_time": "14:15", "end_time": "16:45", "label": "Evening", "slot_type": "written"},
        ],
        "friday_sessions": [
            {"start_time": "08:45", "end_time": "11:15", "label": "Morning", "slot_type": "written"},
            {"start_time": "14:15", "end_time": "16:45", "label": "Evening", "slot_type": "written"},
        ],
    },
    "lab": {
        "name": "Practical Lab Examination",
        "days": 4,
        "long_break_minutes": 30,
        "sessions": [
            {"start_time": "08:45", "end_time": "11:15", "label": "Lab Morning 1", "slot_type": "lab"},
            {"start_time": "11:30", "end_time": "14:00", "label": "Lab Morning 2", "slot_type": "lab"},
            {"start_time": "14:30", "end_time": "17:00", "label": "Lab Evening", "slot_type": "lab"},
        ],
    },
}


def _read_config() -> dict:
    if PRESETS_FILE.exists():
        try:
            with open(PRESETS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except Exception:
            return {}
    return {}


def get_lab_mode() -> str:
    mode = _read_config().get(LAB_MODE_KEY)
    return mode if mode in LAB_MODES else DEFAULT_LAB_MODE


def save_lab_mode(mode: str, lab_days_count: Optional[int] = None) -> None:
    if mode not in LAB_MODES:
        raise HTTPException(
            status_code=400,
            detail="Lab days must be separate_days, separate_dates, or concurrent.",
        )
    if mode == "separate_days" and lab_days_count is not None and lab_days_count > 3:
        raise HTTPException(
            status_code=400,
            detail="Maximum 3 days can be fixed for labs.",
        )
    config = _read_config()
    config[LAB_MODE_KEY] = mode
    if lab_days_count is not None:
        config[LAB_DAYS_COUNT_KEY] = lab_days_count
    try:
        with open(PRESETS_FILE, "w", encoding="utf-8") as f:
            json.dump(config, f, indent=2)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not persist lab days setting: {e}")


def apply_lab_days(lab_mode: str, lab_days_count: Optional[int] = None, labs_first: bool = False) -> None:
    """Stamps every slot with its type: dedicated lab days (first week if labs_first else last N days) or all written."""
    dates = sorted({slot["date"] for slot in store.time_slots})
    lab_dates = set()
    if lab_mode == "separate_days":
        if lab_days_count is not None and lab_days_count > 0:
            count = min(lab_days_count, len(dates))
        else:
            saved_count = _read_config().get(LAB_DAYS_COUNT_KEY)
            if saved_count and isinstance(saved_count, int) and 1 <= saved_count <= 3:
                count = min(saved_count, len(dates))
            else:
                count = (min(5, len(dates)) if labs_first else 2) if len(dates) >= 7 else (1 if len(dates) >= 3 else 0)
        if count:
            lab_dates = set(dates[:count] if labs_first else dates[-count:])
    for slot in store.time_slots:
        slot["slot_type"] = "lab" if slot["date"] in lab_dates else "written"


def get_preset_templates() -> dict:
    templates = copy.deepcopy(DEFAULT_PRESET_TEMPLATES)
    saved = _read_config()
    if saved:
        templates.update({key: value for key, value in saved.items() if key != LAB_MODE_KEY})
    return templates


def save_preset_templates(templates: dict) -> None:
    config = _read_config()
    config.update(templates)
    try:
        with open(PRESETS_FILE, "w", encoding="utf-8") as f:
            json.dump(config, f, indent=2)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not persist presets: {e}")


@router.get("/presets/templates")
def get_presets_endpoint():
    return get_preset_templates()


@router.get("/lab-mode")
def get_lab_mode_endpoint():
    cfg = _read_config()
    return {
        "lab_mode": get_lab_mode(),
        "lab_days_count": cfg.get(LAB_DAYS_COUNT_KEY, 2),
    }


@router.put("/presets/templates")
def save_presets_endpoint(templates: Dict[str, PresetTemplateIn]):
    for key, tpl in templates.items():
        if key == "midterm" and (tpl.days < 6 or tpl.days > 9):
            raise HTTPException(
                status_code=400,
                detail=f"Midterm exam days threshold must be between 6 and 9 days. (Provided: {tpl.days} days)",
            )
        if key == "terminal" and (tpl.days < 7 or tpl.days > 18):
            raise HTTPException(
                status_code=400,
                detail=f"Terminal/Final exam days threshold cannot exceed 18 days (must be between 7 and 18 days). (Provided: {tpl.days} days)",
            )
        if key == "lab" and (tpl.days < 3 or tpl.days > 5):
            raise HTTPException(
                status_code=400,
                detail=f"Lab exam days must be between 3 and 5 days. (Provided: {tpl.days} days)",
            )
        if tpl.days > 18:
            raise HTTPException(
                status_code=400,
                detail=f"Exam duration cannot exceed the maximum threshold of 18 days. (Provided: {tpl.days} days)",
            )
        _validate_session_count(key, tpl.sessions)
        _validate_preset_end_caps(key, tpl.sessions)
        if tpl.friday_sessions is not None:
            _validate_session_count(key, tpl.friday_sessions)
            _validate_preset_end_caps(key, tpl.friday_sessions)
        _validate_session_times(
            [(s.start_time, s.end_time, s.label, s.slot_type) for s in tpl.sessions],
            allow_lunch_overlap=(key == "lab"),
        )
        if tpl.friday_sessions is not None:
            _validate_session_times(
                [(s.start_time, s.end_time, s.label, s.slot_type) for s in tpl.friday_sessions],
                allow_lunch_overlap=(key == "lab"),
            )
    clean = {k: v.model_dump() for k, v in templates.items()}
    save_preset_templates(clean)
    return {"message": "Preset templates updated successfully.", "templates": clean}



@router.get("")
def list_time_slots():
    return store.get_time_slots()


@router.get("/{slot_id}")
def get_time_slot(slot_id: str):
    slot = store.get_time_slot(slot_id)
    if not slot:
        raise HTTPException(status_code=404, detail=f"Time slot '{slot_id}' not found.")
    return slot


@router.post("", status_code=status.HTTP_201_CREATED)
def create_time_slot(slot: TimeSlotIn):
    try:
        created = store.add_time_slot(slot.date, slot.start_time, slot.end_time, slot.label, slot.slot_type)
        return created
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.put("/{slot_id}")
def update_time_slot(slot_id: str, slot: TimeSlotIn):
    try:
        updated = store.update_time_slot(slot_id, slot.date, slot.start_time, slot.end_time, slot.label, slot.slot_type)
        if not updated:
            raise HTTPException(status_code=404, detail=f"Time slot '{slot_id}' not found.")
        seating_cache.pop(slot_id, None)
        return updated
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/{slot_id}")
def delete_time_slot(slot_id: str):
    deleted = store.delete_time_slot(slot_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Time slot '{slot_id}' not found.")
    seating_cache.pop(slot_id, None)
    return {"message": f"Time slot '{slot_id}' deleted successfully."}


@router.delete("")
def clear_all_time_slots():
    count = store.clear_time_slots()
    seating_cache.clear()
    return {"message": f"Cleared {count} time slots."}


@router.post("/generate")
def auto_generate_time_slots_endpoint(params: AutoGenerateSlotsIn):
    mode = params.lab_mode or get_lab_mode()
    lab_days_count = params.lab_days_count
    if mode == "separate_days" and params.lab_days_count is not None and params.lab_days_count > 3:
        raise HTTPException(status_code=400, detail="Maximum 3 days can be fixed for labs.")
    if params.lab_mode:
        save_lab_mode(mode, lab_days_count if mode == "separate_days" else None)
    try:
        new_slots = store.auto_generate_time_slots(
            from_date=params.from_date,
            to_date=params.to_date,
            exam_days=params.exam_days,
            start_time=params.start_time,
            end_time=params.end_time,
            duration_minutes=params.duration_minutes,
            break_minutes=params.break_minutes,
            skip_weekends=params.skip_weekends,
            replace_existing=params.replace_existing,
            sessions_per_day=params.sessions_per_day,
            long_break_minutes=params.long_break_minutes,
        )
        if mode == "separate_dates":
            theory_dates = {s["date"] for s in new_slots}
            for s in new_slots:
                s["slot_type"] = "written"
            lab_skip_wk = params.lab_skip_weekends if params.lab_skip_weekends is not None else params.skip_weekends
            lab_slots = store.auto_generate_time_slots(
                from_date=params.lab_from_date,
                to_date=params.lab_to_date,
                exam_days=params.lab_exam_days,
                start_time=params.lab_start_time or params.start_time,
                end_time=params.end_time,
                duration_minutes=params.lab_duration_minutes or params.duration_minutes,
                break_minutes=params.lab_break_minutes or params.break_minutes,
                skip_weekends=lab_skip_wk,
                replace_existing=False,
                sessions_per_day=params.lab_sessions_per_day or params.sessions_per_day,
                long_break_minutes=params.lab_long_break_minutes if params.lab_long_break_minutes is not None else params.long_break_minutes,
                allow_lunch_overlap=True,
            )
            lab_dates = {s["date"] for s in lab_slots}
            overlap = sorted(theory_dates & lab_dates)
            if overlap or not lab_slots:
                # Roll back newly added slots if dates overlap
                added_ids = {s["id"] for s in new_slots + lab_slots}
                store.bulk_delete_time_slots(list(added_ids))
                overlap_msg = f" ({', '.join(overlap)})" if overlap else ""
                raise ValueError(
                    f"Lab dates and Theory dates cannot overlap{overlap_msg}. "
                    "Choose separate non-overlapping date ranges for Labs and Theory."
                )
            for s in lab_slots:
                s["slot_type"] = "lab"
            new_slots = lab_slots + new_slots
        else:
            apply_lab_days(mode, lab_days_count=lab_days_count)
        seating_cache.clear()
        return {
            "message": f"Successfully generated {len(new_slots)} time slots.",
            "generated_count": len(new_slots),
            "lab_mode": mode,
            "lab_days_count": lab_days_count,
            "slots": new_slots,
            "total_slots": len(store.get_time_slots()),
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/presets")
def create_exam_preset(params: SlotPresetIn):
    try:
        first_date = datetime.date.fromisoformat(params.from_date)
        holidays = {datetime.date.fromisoformat(value) for value in params.study_holidays}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"Invalid preset date: {e}")

    today = datetime.date.today()
    if first_date < today:
        raise HTTPException(
            status_code=400,
            detail=f"Preset start date {params.from_date} is in the past. Only today ({today.isoformat()}) or future dates are allowed.",
        )
    past_holidays = sorted(value for value in holidays if value < today)
    if past_holidays:
        raise HTTPException(
            status_code=400,
            detail=f"Study holiday {past_holidays[0].isoformat()} is in the past. Only today ({today.isoformat()}) or future dates are allowed.",
        )

    templates = get_preset_templates()
    template = templates.get(params.preset)
    if not template:
        raise HTTPException(status_code=400, detail=f"Unknown preset '{params.preset}'.")

    if params.custom_sessions:
        _validate_session_count(params.preset, params.custom_sessions)
        _validate_preset_end_caps(params.preset, params.custom_sessions)
        regular_times = [(s.start_time, s.end_time, s.label or f"Session {i+1}", s.slot_type) for i, s in enumerate(params.custom_sessions)]
        _validate_session_times(regular_times)
        friday_times = regular_times
    else:
        sessions = template["sessions"]
        _validate_session_count(params.preset, sessions)
        regular_times = [(s["start_time"], s["end_time"], s.get("label", ""), s.get("slot_type", "written")) for s in sessions]
        friday_sessions = template.get("friday_sessions") or sessions
        _validate_session_count(params.preset, friday_sessions)
        _validate_preset_end_caps(params.preset, sessions)
        _validate_preset_end_caps(params.preset, friday_sessions)
        friday_times = [(s["start_time"], s["end_time"], s.get("label", ""), s.get("slot_type", "written")) for s in friday_sessions]
        long_break = params.long_break_minutes or template.get("long_break_minutes") or 120
        regular_times = _apply_long_break(regular_times, long_break, params.preset)
        friday_times = _apply_long_break(friday_times, long_break, params.preset)
        _validate_session_times(friday_times)

    requested_days = params.requested_days or template.get("days", 6 if params.preset == "midterm" else 18)
    if requested_days > 18:
        raise HTTPException(
            status_code=400,
            detail=f"Exam duration exceeds the maximum allowed threshold of 18 days (requested: {requested_days} days).",
        )
    if params.preset == "midterm" and (requested_days < 6 or requested_days > 9):
        raise HTTPException(
            status_code=400,
            detail=f"Midterm examination days threshold must be between 6 and 9 days (requested: {requested_days} days).",
        )
    if params.preset == "terminal" and (requested_days < 7 or requested_days > 18):
        raise HTTPException(
            status_code=400,
            detail=f"Terminal/Final examination days threshold cannot exceed 18 days (must be between 7 and 18 days, requested: {requested_days} days).",
        )

    candidates = []
    current_date = first_date
    while len({item[0] for item in candidates}) < requested_days:
        if current_date.weekday() < 5 and current_date not in holidays:
            times = friday_times if current_date.weekday() == 4 else regular_times
            for start, end, label, slot_type in times:
                candidates.append((current_date.isoformat(), start, end, label, slot_type))
        current_date += datetime.timedelta(days=1)
        if (current_date - first_date).days > 366:
            raise HTTPException(status_code=400, detail="Preset could not find enough exam days in the next year.")

    existing_slots = [] if params.replace_existing else list(store.time_slots)
    if params.replace_existing:
        store.clear_time_slots()
    existing_keys = {
        (slot["date"], slot["start_time"], slot["end_time"]) for slot in existing_slots
    }
    proposed = []
    for candidate in candidates:
        date, start, end, label, slot_type = candidate
        if (date, start, end) in existing_keys:
            continue
        proposed.append(candidate)

    all_times = [
        (slot["date"], store._time_to_minutes(slot["start_time"]), store._time_to_minutes(slot["end_time"]))
        for slot in existing_slots
    ]
    for date, start, end, _, _ in proposed:
        start_min = store._time_to_minutes(start)
        end_min = store._time_to_minutes(end)
        if any(day == date and start_min < other_end and other_start < end_min for day, other_start, other_end in all_times):
            raise HTTPException(status_code=400, detail=f"Preset slot {date} {start}-{end} overlaps an existing time slot.")
        all_times.append((date, start_min, end_min))

    existing_ids = [
        int(slot["id"][1:]) for slot in existing_slots
        if slot["id"].startswith("S") and slot["id"][1:].isdigit()
    ]
    next_id = max(existing_ids) + 1 if existing_ids else 1
    created = []
    for date, start, end, label, slot_type in proposed:
        slot = {
            "id": f"S{next_id}", "date": date, "start_time": start,
            "end_time": end, "label": label, "slot_type": slot_type,
        }
        store.time_slots.append(slot)
        created.append(slot)
        next_id += 1
    mode = params.lab_mode or get_lab_mode()
    lab_days_count = params.lab_days_count
    if mode == "separate_days" and params.lab_days_count is not None and params.lab_days_count > 3:
        raise HTTPException(status_code=400, detail="Maximum 3 days can be fixed for labs.")
    if params.lab_mode:
        save_lab_mode(mode, lab_days_count if mode == "separate_days" else None)

    if mode == "separate_dates":
        theory_dates = {s["date"] for s in created}
        for s in created:
            s["slot_type"] = "written"
        lab_tpl = templates.get("lab") or DEFAULT_PRESET_TEMPLATES["lab"]
        lab_days = params.lab_exam_days or int(lab_tpl.get("days") or 4)
        lab_sessions_list = lab_tpl.get("sessions") or DEFAULT_PRESET_TEMPLATES["lab"]["sessions"]
        lab_sessions = params.lab_sessions_per_day or len(lab_sessions_list)
        first_lab_s = lab_sessions_list[0] if lab_sessions_list else {"start_time": "08:45", "end_time": "11:15"}
        default_lab_dur = store._time_to_minutes(first_lab_s["end_time"]) - store._time_to_minutes(first_lab_s["start_time"])
        lab_duration = params.lab_duration_minutes or (default_lab_dur if default_lab_dur > 0 else 150)
        lab_start = params.lab_start_time or first_lab_s.get("start_time", "08:45")
        lab_break = params.lab_break_minutes or 15
        lab_long_break = params.lab_long_break_minutes if params.lab_long_break_minutes is not None else int(lab_tpl.get("long_break_minutes") or 30)
        lab_skip_wk = params.lab_skip_weekends if params.lab_skip_weekends is not None else True
        try:
            lab_slots = store.auto_generate_time_slots(
                from_date=params.lab_from_date,
                exam_days=lab_days,
                start_time=lab_start,
                duration_minutes=lab_duration,
                break_minutes=lab_break,
                skip_weekends=lab_skip_wk,
                replace_existing=False,
                sessions_per_day=lab_sessions,
                long_break_minutes=lab_long_break,
                allow_lunch_overlap=True,
                holidays=params.study_holidays,
                allow_time_overlap=params.allow_boundary_overlap,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        lab_dates = {s["date"] for s in lab_slots}
        overlap = sorted(theory_dates & lab_dates)
        boundary_shared = _is_single_boundary_day(overlap, theory_dates, lab_dates)
        if overlap and not (params.allow_boundary_overlap and boundary_shared):
            added_ids = {s["id"] for s in created + lab_slots}
            store.bulk_delete_time_slots(list(added_ids))
            hint = (
                " Only one boundary day may be shared (lab end = theory start, or theory end = lab start)."
                if params.allow_boundary_overlap else
                " Choose separate non-overlapping dates, or enable sharing a single boundary day."
            )
            raise HTTPException(
                status_code=400,
                detail=f"Lab dates and Theory dates cannot overlap ({', '.join(overlap)}).{hint}",
            )
        for s in lab_slots:
            s["slot_type"] = "lab"
        created = lab_slots + created
    else:
        apply_lab_days(mode, lab_days_count=lab_days_count, labs_first=(params.preset == "terminal"))
    seating_cache.clear()
    return {
        "message": f"Created {len(created)} slots for the {params.preset} preset.",
        "generated_count": len(created),
        "lab_mode": mode,
        "lab_days_count": lab_days_count,
        "slots": created,
        "total_slots": len(store.get_time_slots()),
    }


@router.post("/bulk-delete")
def bulk_delete_time_slots_endpoint(payload: BulkDeleteSlotsIn):
    count = store.bulk_delete_time_slots(payload.slot_ids)
    seating_cache.clear()
    return {"message": f"Deleted {count} time slots.", "count": count}


@router.post("/bulk-shift")
def bulk_shift_time_slots_endpoint(payload: BulkShiftSlotsIn):
    try:
        count = store.bulk_shift_time_slots(payload.slot_ids, payload.shift_days)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    seating_cache.clear()
    return {"message": f"Shifted {count} time slots by {payload.shift_days} days.", "count": count}
