"""Datesheet Generation, Import, and Export Service."""
import base64
import datetime
import io
import logging
import re
from fastapi import HTTPException
import openpyxl

from data import store, enrolment_type
from database import database
from datesheet import generate_datesheet
from exports import datesheet_xlsx, datesheet_pdf
from app.state import datesheet_state, seating_cache
from app.services.seating_service import sync_datesheet_rooms, resolve_seating_plan

logger = logging.getLogger("exam_portal.datesheet_service")


def generate_datesheet_schedule(lab_mode: str = None, scope: str = "both") -> dict:
    """Solves timetable CSP, enriches rooms from seating solver, and publishes new datesheet."""
    global datesheet_state
    scope = (scope or "both").strip().lower()
    if scope not in ("lab", "theory", "both"):
        raise HTTPException(
            status_code=400,
            detail="Invalid scope: must be one of 'lab', 'theory', or 'both'.",
        )
    if not lab_mode:
        from app.routers.time_slots import get_lab_mode
        lab_mode = get_lab_mode()
    slots = store.get_time_slots()
    if not slots:
        raise HTTPException(status_code=400, detail="Validation Error: Cannot generate datesheet: No time slots defined.")
    if not store.get_courses():
        raise HTTPException(status_code=400, detail="Validation Error: Cannot generate datesheet: No courses defined.")
    if not store.get_rooms():
        raise HTTPException(status_code=400, detail="Validation Error: Cannot generate datesheet: No examination rooms configured in the system.")

    schedulable_courses = [
        course for course in store.get_courses()
        if course.get("eligible_roll_numbers")
    ]
    if not schedulable_courses:
        raise HTTPException(
            status_code=400,
            detail="Cannot generate datesheet: all courses have zero enrolled students.",
        )
    result = generate_datesheet(slots, store.get_courses(), store.get_rooms(), lab_mode=lab_mode)

    if scope != "both":
        keep_lab = scope == "lab"
        result["datesheet"] = [
            entry for entry in result.get("datesheet", [])
            if bool(entry.get("is_lab")) == keep_lab
        ]
        result["unplaced"] = [
            item for item in result.get("unplaced", [])
            if bool(item.get("is_lab")) == keep_lab
        ]

    if result.get("unplaced") and len(result["unplaced"]) > 0:
        unplaced_count = len(result["unplaced"])
        unplaced_codes = [u["course_code"] for u in result["unplaced"]]
        sample_codes = ", ".join(unplaced_codes[:5])
        if unplaced_count > 5:
            sample_codes += f" (+{unplaced_count - 5} more)"

        diagnostics = "; ".join(
            f"{item['course_code']} ({item['students']} students): {item['reason']}"
            for item in result["unplaced"]
        )
        logger.error(
            "Datesheet generation blocked by %d unplaced paper(s) [%s]: %s",
            unplaced_count,
            sample_codes,
            diagnostics,
        )
        hint = " Add more dates in Exam Slots and generate again."
        if any(item.get("is_lab") for item in result["unplaced"]):
            hint = " Add more dates, or regenerate slots with Lab Days set to Concurrent so labs share regular paper days."
        msg = (
            f"Datesheet not generated: {unplaced_count} paper(s) could not fit into the current "
            f"{len({slot['date'] for slot in slots})} exam days."
            + hint
        )

        courses_by_code = {c["code"]: c for c in store.get_courses()}
        students_list = store.get_students()
        enriched_unplaced = []

        for item in result["unplaced"]:
            c_code = item.get("course_code", "")
            c_meta = courses_by_code.get(c_code, {})
            enrolled = [s for s in students_list if c_code in s.get("courses", [])]
            cohort_map = {}
            for s in enrolled:
                tag = f"{s.get('program', '')} {s.get('batch', '')} Sec {s.get('section', '')}".strip()
                cohort_map[tag] = cohort_map.get(tag, 0) + 1

            cohorts_list = [
                {"cohort": k, "count": v}
                for k, v in sorted(cohort_map.items(), key=lambda x: -x[1])
            ]

            enriched_unplaced.append({
                "course_code": c_code,
                "course_title": item.get("course_title") or c_meta.get("title") or c_code,
                "students": item.get("students") or len(enrolled),
                "is_lab": bool(item.get("is_lab")),
                "reason": item.get("reason", "Could not find conflict-free slot for all batches simultaneously."),
                "cohorts": cohorts_list,
                "cohort_labels": [f"{c['cohort']} ({c['count']} students)" for c in cohorts_list],
            })

        raise HTTPException(
            status_code=422,
            detail={
                "message": msg,
                "unplaced_count": unplaced_count,
                "exam_days": len({slot['date'] for slot in slots}),
                "unplaced": enriched_unplaced,
            },
        )

    distinct_dates = {s["date"] for s in slots}
    is_final = len(distinct_dates) >= 10
    result["is_finalterm"] = is_final
    result["scope"] = scope
    result["exam_type"] = "final" if is_final else "midterm"
    result["exam_title"] = (
        "FINAL TERM EXAMS DATESHEET (MALE) - FALL 2026"
        if is_final else
        "MIDTERM EXAMS DATESHEET (MALE) - FALL 2026"
    )

    sync_datesheet_rooms(result)
    new_state = database.publish_datesheet(result, datetime.datetime.now().isoformat())
    datesheet_state.clear()
    datesheet_state.update(new_state)
    datesheet_state["is_finalterm"] = is_final
    datesheet_state["scope"] = scope
    datesheet_state["exam_type"] = "final" if is_final else "midterm"
    datesheet_state["exam_title"] = result["exam_title"]
    seating_cache.clear()
    # A new datesheet invalidates every existing invigilation assignment.
    database.clear_invigilation_duties()
    # Build the roster straight from the freshly generated seating plans so the
    # invigilators are ready with the seating sheet. Manual duties are kept on
    # later recalculations.
    try:
        from app.services.invigilation_service import generate_duties

        roster = generate_duties(preserve_manual=True)
        logger.info(
            "Invigilation roster auto-generated: %s new duty assignment(s), %s manual kept.",
            roster.get("generated_count", 0), roster.get("preserved_manual_count", 0),
        )
    except Exception:
        logger.exception("Automatic invigilation roster generation failed; use Recalculate Roster.")
    logger.info(
        "Datesheet successfully generated: all %d papers scheduled.",
        len(datesheet_state["datesheet"]),
    )
    return datesheet_state


def is_current_datesheet_final() -> bool:
    """Final-term when the published datesheet was flagged or spans 10+ dates."""
    entries = datesheet_state.get("datesheet") or []
    return bool(datesheet_state.get("is_finalterm")) or len(
        {e.get("date") for e in entries if e.get("date")}
    ) >= 10


def get_datesheet_with_synced_rooms() -> dict:
    """Returns active datesheet state with real-time synced room allocations."""
    sync_datesheet_rooms(datesheet_state)
    entries = datesheet_state.get("datesheet", [])
    distinct_dates = {e.get("date") for e in entries if e.get("date")}
    is_final = bool(datesheet_state.get("is_finalterm")) or len(distinct_dates) >= 10
    datesheet_state["is_finalterm"] = is_final
    datesheet_state["exam_type"] = "final" if is_final else "midterm"
    datesheet_state["exam_title"] = (
        "FINAL TERM EXAMS DATESHEET (MALE) - FALL 2026"
        if is_final else
        "MIDTERM EXAMS DATESHEET (MALE) - FALL 2026"
    )
    return datesheet_state


def compile_datesheet_xlsx_buffer():
    """Compiles datesheet Excel workbook buffer with official IIUI format."""
    if not datesheet_state.get("datesheet"):
        raise HTTPException(status_code=404, detail="Generate the datesheet first before exporting.")
    if datesheet_state.get("status") == "SUPERSEDED":
        raise HTTPException(status_code=409, detail="Export is disabled for a superseded datesheet.")
    seating_by_slot = {}
    for entry in datesheet_state["datesheet"]:
        sid = entry["slot_id"]
        if sid not in seating_by_slot:
            try:
                seating_by_slot[sid] = resolve_seating_plan(sid)
            except HTTPException:
                seating_by_slot[sid] = {}
    is_final = bool(datesheet_state.get("is_finalterm")) or (len({e.get("date") for e in datesheet_state["datesheet"] if e.get("date")}) >= 10)
    return datesheet_xlsx(
        datesheet_state["datesheet"],
        seating_by_slot,
        version=datesheet_state.get("version", "1.2"),
        is_finalterm=is_final,
    )


def compile_datesheet_pdf_buffer():
    """Compiles datesheet PDF document buffer."""
    if not datesheet_state.get("datesheet"):
        raise HTTPException(status_code=404, detail="Generate the datesheet first before exporting.")
    if datesheet_state.get("status") == "SUPERSEDED":
        raise HTTPException(status_code=409, detail="Export is disabled for a superseded datesheet.")
    seating_by_slot = {}
    for entry in datesheet_state["datesheet"]:
        sid = entry["slot_id"]
        if sid not in seating_by_slot:
            try:
                seating_by_slot[sid] = resolve_seating_plan(sid)
            except HTTPException:
                seating_by_slot[sid] = {}
    is_final = bool(datesheet_state.get("is_finalterm")) or (len({e.get("date") for e in datesheet_state["datesheet"] if e.get("date")}) >= 10)
    return datesheet_pdf(
        datesheet_state["datesheet"],
        seating_by_slot,
        version=datesheet_state.get("version", "1.2"),
        is_finalterm=is_final,
    )


def _norm_code(code: str) -> str:
    return re.sub(r"[^a-zA-Z0-9]", "", str(code or "")).upper()


def _parse_excel_date(val) -> str:
    """Parse '21/12/2026 - Monday', '1/1/2027 - Friday', '2026-12-21', or datetime into YYYY-MM-DD."""
    if isinstance(val, datetime.datetime):
        return val.date().isoformat()
    if isinstance(val, datetime.date):
        return val.isoformat()
    raw = str(val or "").strip()
    if not raw:
        return ""
    # Strip trailing ' - Monday' etc.
    head = raw.split(" - ", 1)[0].strip()
    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})$", head)
    if m_iso:
        return datetime.date(int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))).isoformat()
    m_dmy = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", head)
    if m_dmy:
        return datetime.date(int(m_dmy.group(3)), int(m_dmy.group(2)), int(m_dmy.group(1))).isoformat()
    return ""


def _to_24h(hour: int, minute: int, ampm: str, is_end: bool = False, start_24_min: int = 0) -> str:
    ampm_l = (ampm or "").lower()
    if ampm_l == "pm" and hour < 12:
        hour += 12
    elif ampm_l == "am" and hour == 12:
        hour = 0
    elif not ampm_l:
        # IIUI academic hours are 08:00 AM - 07:30 PM: hours 1..7 mean PM (13:00..19:00)
        if 1 <= hour <= 7:
            hour += 12
        elif is_end and hour * 60 + minute <= start_24_min and hour < 12:
            hour += 12
    return f"{hour:02d}:{minute:02d}"


def _parse_excel_time_range(val) -> tuple:
    """Parse '8:45-11:15', '08:45 AM - 11:15 AM', 'Morning -> 08:45 AM - 11:15 AM' into ('HH:MM', 'HH:MM')."""
    raw = str(val or "").strip()
    if not raw:
        return ("", "")
    if "->" in raw:
        raw = raw.split("->", 1)[1].strip()
    m = re.match(
        r"^(\d{1,2}):(\d{2})\s*(AM|PM)?\s*[-\u2013]\s*(\d{1,2}):(\d{2})\s*(AM|PM)?$",
        raw,
        re.IGNORECASE,
    )
    if not m:
        return ("", "")
    sh, sm, sa = int(m.group(1)), int(m.group(2)), m.group(3) or ""
    eh, em, ea = int(m.group(4)), int(m.group(5)), m.group(6) or ""
    s_str = _to_24h(sh, sm, sa)
    s_min = int(s_str.split(":")[0]) * 60 + int(s_str.split(":")[1])
    e_str = _to_24h(eh, em, ea, is_end=True, start_24_min=s_min)
    return (s_str, e_str)


def _match_catalog_course(course_text: str, is_lab_hint: bool, courses_by_norm: dict, all_courses: list):
    """Match 'CS 212 Object Oriented Programming' or 'GEC 114 L ...' against catalog courses."""
    text = str(course_text or "").strip()
    # Try matching code prefix against known catalog codes (longest normalized code first)
    norm_text = _norm_code(text)
    for norm_c in sorted(courses_by_norm.keys(), key=len, reverse=True):
        if norm_c and norm_text.startswith(norm_c):
            return courses_by_norm[norm_c], text
    # Fallback: title match
    low = text.lower()
    for c in all_courses:
        t = (c.get("title") or "").strip().lower()
        if t and len(t) > 5 and t in low and bool(c.get("is_lab")) == is_lab_hint:
            return c, text
    return None, text


def _extract_code_and_title(course_text: str):
    text = re.sub(r"\s+", " ", str(course_text or "")).strip()
    m = re.match(r"^([A-Za-z]{1,6}\s*\d{2,4}(?:\s*L)?(?:\s*/\s*[A-Za-z]{1,6}\s*\d{2,4})?)\s+(.+)$", text)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return text[:16].strip(), text


_COHORT_RE = re.compile(
    r"\b(BSCS|BSIT|BSSE|BSDS|MSCS|MSDS|PhD\s*CS)\s+([FS]\d{2})\s*(?:\(\s*Sec(?:tion)?\s+([A-Za-z0-9]+)\s*\))?",
    re.IGNORECASE,
)


def _merged_value_map(ws) -> dict:
    """Maps every cell inside a merged range to the range's top-left value."""
    merged = {}
    for rng in ws.merged_cells.ranges:
        value = ws.cell(rng.min_row, rng.min_col).value
        if value is None:
            continue
        for r in range(rng.min_row, rng.max_row + 1):
            for c in range(rng.min_col, rng.max_col + 1):
                merged[(r, c)] = value
    return merged


def _sheet_cell(ws, merged: dict, r: int, c: int):
    value = ws.cell(r, c).value
    if value is None:
        value = merged.get((r, c))
    return value


def _parse_excel_cohorts(batches_text: str):
    """Returns ([(program, batch, section_or_None)], is_misc_rpt)."""
    text = str(batches_text or "").strip()
    cohorts = []
    for match in _COHORT_RE.finditer(text):
        programs = match.group(1).upper().split()
        program = " ".join(programs)
        section = (match.group(3) or "").upper() or None
        cohorts.append((program, match.group(2).upper(), section))
    if not cohorts and re.search(r"misc|rpt", text, re.IGNORECASE):
        return [], True
    return cohorts, False


def _effective_student_cohort(roll: str, code: str):
    paper = store.get_paper_section(roll, code) or {}
    student = store.student_by_roll.get(roll) or {}
    program = (paper.get("program") or student.get("program") or "").upper()
    batch = (paper.get("batch") or student.get("batch") or "").upper()
    section = (paper.get("section") or student.get("section") or "").upper()
    return program, batch, section


def _resolve_excel_entry_rolls(course: dict, batches_text: str):
    """Selects the exact enrolled rolls for one Excel row from its Batch(es) column."""
    code = course["code"]
    all_rolls = list(course.get("student_roll_numbers") or [])
    cohorts, is_misc_rpt = _parse_excel_cohorts(batches_text)
    if is_misc_rpt:
        rolls = [r for r in all_rolls if enrolment_type(r, code) == "back"]
        rolls.sort(key=lambda r: str(r))
        return rolls, [], True
    if not cohorts:
        rolls = list(all_rolls)
        rolls.sort(key=lambda r: (0 if enrolment_type(r, code) == "regular" else 1, str(r)))
        return rolls, [], False

    selected = []
    seen = set()
    for roll in all_rolls:
        if roll in seen:
            continue
        prog, batch, sec = _effective_student_cohort(roll, code)
        for c_prog, c_batch, c_sec in cohorts:
            if prog == c_prog and batch == c_batch and (not c_sec or sec == c_sec):
                selected.append(roll)
                seen.add(roll)
                break
    selected.sort(key=lambda r: (0 if enrolment_type(r, code) == "regular" else 1, str(r)))
    return selected, cohorts, False


def _resolve_or_create_slot(date_str: str, start_time: str, end_time: str, is_lab: bool) -> dict:
    for s in store.time_slots:
        if s.get("date") == date_str and s.get("start_time") == start_time and s.get("end_time") == end_time:
            return s
    existing_ids = [
        int(s["id"][1:]) for s in store.time_slots
        if str(s.get("id", "")).startswith("S") and str(s["id"][1:]).isdigit()
    ]
    next_id = max(existing_ids) + 1 if existing_ids else 1
    s_hour = int(start_time.split(":")[0]) if ":" in start_time else 8
    label = ("Lab " if is_lab else "") + ("Morning" if s_hour < 13 else "Evening")
    slot = {
        "id": f"S{next_id}",
        "date": date_str,
        "start_time": start_time,
        "end_time": end_time,
        "label": label,
        "slot_type": "lab" if is_lab else "written",
    }
    store.time_slots.append(slot)
    return slot


def import_datesheet_from_xlsx(raw_bytes: bytes, filename: str = "datesheet.xlsx") -> dict:
    """Parse a manually created or exported IIUI .xlsx datesheet and publish it as the active datesheet."""
    global datesheet_state
    try:
        wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), data_only=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid Excel (.xlsx) file '{filename}': {exc}")

    all_courses = store.get_courses()
    courses_by_norm = {_norm_code(c.get("code", "")): c for c in all_courses if c.get("code")}

    parsed_entries = []
    for ws in wb.worksheets:
        sheet_title_low = (ws.title or "").lower()
        top_text = " ".join(
            str(ws.cell(r, 1).value or "")
            for r in range(1, min(6, ws.max_row + 1))
        ).lower()
        sheet_is_lab = "lab" in sheet_title_low or "lab_" in top_text or "lab exams" in top_text
        sheet_is_theory = "theory" in sheet_title_low or "theory_" in top_text or "theory exams" in top_text

        # Find header row containing Date & Course columns
        header_row = None
        for r in range(1, min(20, ws.max_row + 1)):
            c1 = str(ws.cell(r, 1).value or "").strip().lower()
            c2 = str(ws.cell(r, 2).value or "").strip().lower()
            if "date" in c1 and "course" in c2:
                header_row = r
                break
        if header_row is None:
            continue

        current_date = ""
        current_start = ""
        current_end = ""
        merged_values = _merged_value_map(ws)

        for r in range(header_row + 1, ws.max_row + 1):
            col1 = _sheet_cell(ws, merged_values, r, 1)
            col2 = _sheet_cell(ws, merged_values, r, 2)
            col3 = _sheet_cell(ws, merged_values, r, 3)
            col4 = _sheet_cell(ws, merged_values, r, 4)
            col5 = _sheet_cell(ws, merged_values, r, 5)
            col6 = _sheet_cell(ws, merged_values, r, 6)

            c1_str = str(col1 or "").strip()
            c2_str = str(col2 or "").strip()

            # Check if this is a date banner row (date in col1, course empty or merged)
            maybe_date = _parse_excel_date(col1)
            if maybe_date and (not c2_str or c2_str == c1_str):
                current_date = maybe_date
                current_start = ""
                current_end = ""
                continue

            # Check if this is a session subheader row (e.g. 'Morning -> 08:45 AM - 11:15 AM')
            if "->" in c1_str and (not c2_str or c2_str == c1_str):
                st, et = _parse_excel_time_range(c1_str)
                if st and et:
                    current_start, current_end = st, et
                continue

            # Skip blank separator rows
            if not c2_str:
                continue

            # Update time range if col1 has a time string
            if c1_str:
                st, et = _parse_excel_time_range(c1_str)
                if st and et:
                    current_start, current_end = st, et

            if not current_date or not current_start or not current_end:
                continue

            is_lab_row = sheet_is_lab or (
                not sheet_is_theory and ("lab" in c2_str.lower() or bool(re.search(r"\bL\b", c2_str)))
            )
            matched, _ = _match_catalog_course(c2_str, is_lab_row, courses_by_norm, all_courses)
            display_code, display_title = _extract_code_and_title(c2_str)
            instructor = str(col3 or "").strip() or (matched.get("instructor", "—") if matched else "—")
            batches = str(col4 or "").strip() or (matched.get("batches", "—") if matched else "—")
            rooms_raw = str(col5 or "").strip()
            allocated_rooms = [
                rm.strip() for rm in rooms_raw.split(",")
                if rm.strip() and rm.strip() not in {"—", "-", "N/A", "NA", "Lab TBA"}
            ]

            if matched:
                c_code = matched["code"]
                c_title = matched["title"]
                is_lab_entry = bool(matched.get("is_lab"))
                rolls, cohort_list, is_misc_rpt = _resolve_excel_entry_rolls(matched, batches)
                reg_count = sum(1 for roll in rolls if enrolment_type(roll, c_code) == "regular")
                back_count = sum(1 for roll in rolls if enrolment_type(roll, c_code) == "back")
            else:
                c_code, c_title = display_code, display_title
                is_lab_entry = is_lab_row
                rolls, cohort_list, is_misc_rpt = [], [], False
                reg_count = 0
                back_count = 0

            # Parse student count from col6 if provided, else use matched cohort count
            try:
                stu_count = int(col6) if col6 not in (None, "") else len(rolls)
            except (TypeError, ValueError):
                stu_count = len(rolls)
            if matched and rolls and stu_count != len(rolls):
                logger.warning(
                    "Datesheet import row %s of '%s' (%s): Excel count %s differs from matched cohort rolls %s.",
                    r, c2_str, batches, stu_count, len(rolls),
                )

            slot = _resolve_or_create_slot(current_date, current_start, current_end, is_lab_entry)
            if is_misc_rpt:
                prog, batch, sections = "MISC", "RPT", []
            elif cohort_list:
                prog, batch = cohort_list[0][0], cohort_list[0][1]
                sections = [sec for _, _, sec in cohort_list if sec]
            else:
                prog_match = re.match(r"^(BSCS|BSIT|BSSE|BSDS|MSCS|MSDS|PhD CS)\s+([FS]\d+)", batches, re.I)
                prog = prog_match.group(1).upper() if prog_match else ""
                batch = prog_match.group(2).upper() if prog_match else ""
                sections = []

            parsed_entries.append({
                "course_code": c_code,
                "course_title": c_title,
                "display_code": display_code,
                "display_title": display_title,
                "display_batches": batches,
                "instructor": instructor,
                "batches": batches,
                "program": prog,
                "batch": batch,
                "section": sections[0] if len(sections) == 1 else "",
                "sections": sections,
                "unit_id": f"{c_code}|{slot['id']}|{len(parsed_entries)}",
                "is_lab": is_lab_entry,
                "students": stu_count,
                "student_rolls": rolls,
                "regular_students": reg_count,
                "back_students": back_count,
                "slot_id": slot["id"],
                "date": current_date,
                "start_time": current_start,
                "end_time": current_end,
                "label": slot.get("label", ""),
                "allocated_rooms": allocated_rooms,
            })

    if not parsed_entries:
        raise HTTPException(
            status_code=400,
            detail="No valid datesheet rows found in the uploaded Excel file. Ensure it has 'Date (Day)' and 'Course' columns.",
        )

    distinct_dates = {e["date"] for e in parsed_entries if e.get("date")}
    is_final = len(distinct_dates) >= 10 or any("theory" in (ws.title or "").lower() for ws in wb.worksheets)
    result = {
        "datesheet": parsed_entries,
        "unplaced": [],
        "rooms_locked": True,
        "is_finalterm": is_final,
        "exam_type": "final" if is_final else "midterm",
        "exam_title": (
            "FINAL TERM EXAMS DATESHEET (MALE) - FALL 2026"
            if is_final
            else "MIDTERM EXAMS DATESHEET (MALE) - FALL 2026"
        ),
    }
    sync_datesheet_rooms(result)
    new_state = database.publish_datesheet(result, datetime.datetime.now().isoformat())
    datesheet_state.clear()
    datesheet_state.update(new_state)
    datesheet_state["is_finalterm"] = is_final
    datesheet_state["exam_type"] = result["exam_type"]
    datesheet_state["exam_title"] = result["exam_title"]
    seating_cache.clear()
    database.clear_invigilation_duties()
    try:
        from app.services.invigilation_service import generate_duties
        generate_duties(preserve_manual=True)
    except Exception:
        logger.exception("Invigilation roster generation after Excel import failed; use Recalculate Roster.")
    logger.info("Imported datesheet from Excel '%s': %d entries published.", filename, len(parsed_entries))
    return datesheet_state
