"""Seating Plan Matrix generation, custom plan overrides, and datesheet synchronization service."""
import copy
import datetime
import logging
import re
from collections import defaultdict

from fastapi import HTTPException

from data import store, enrolment_type
from database import database
from seating import build_seating_plan
from app.state import datesheet_state, seating_cache

logger = logging.getLogger("exam_portal.seating_service")


def _strip_section_suffix(paper_raw: str) -> str:
    """Strip section/program/teacher suffix tags like -T1, -BSCSA, -MISCA, -SecA."""
    cleaned = re.sub(
        r"-(T\d+|BSCS[AB]?|BSIT[AB]?|BSSE[AB]?|MISC[A-Z0-9]*|Sec[A-Z]|CS|IT|S\d+)$",
        "",
        str(paper_raw or "").strip(),
        flags=re.IGNORECASE,
    )
    return re.sub(r"\s*\(Sec\s+[^)]+\)$", "", cleaned).strip()


def sync_datesheet_rooms(state: dict) -> None:
    """Enriches datesheet entries in real-time from active seating plan allocations."""
    if not state or not state.get("datesheet"):
        return
    entries = state["datesheet"]
    slot_entries = defaultdict(list)
    for e in entries:
        sid = e.get("slot_id")
        if sid:
            slot_entries[sid].append(e)

    for sid, s_entries in slot_entries.items():
        try:
            plan = resolve_seating_plan(sid)
        except Exception:
            continue
        allocated_by_entry = defaultdict(list)
        for r in plan.get("rooms", []):
            if r.get("seated", 0) <= 0:
                continue
            r_name = r.get("room_name") or r.get("name") or str(r.get("room_id"))
            r_source = store.get_room(r.get("room_id")) or {}
            is_lab_room = r_source.get("room_type") == "lab" or "lab" in r_name.lower()
            col_papers = [_strip_section_suffix(p) for p in (r.get("column_papers") or []) if p]
            col_teachers = [t for t in (r.get("column_teachers") or []) if t]

            seated_rolls_by_course = defaultdict(set)
            for row in r.get("grid", []):
                for seat in row:
                    if seat and seat.get("roll_no") and seat.get("course_code"):
                        code_clean = _strip_section_suffix(seat["course_code"])
                        seated_rolls_by_course[code_clean].add(seat["roll_no"])

            sheet = r.get("seating_sheet")
            if sheet and sheet.get("columns"):
                for col in sheet["columns"]:
                    paper_raw = col.get("paper") or ""
                    cell_papers = col.get("cell_papers") or []
                    for r_idx, roll in enumerate(col.get("roll_nos", [])):
                        r_str = str(roll or "").strip()
                        if not r_str or r_str.lower() == "buffer":
                            continue
                        cell_p = (cell_papers[r_idx] if r_idx < len(cell_papers) and cell_papers[r_idx] else paper_raw).strip()
                        code_clean = _strip_section_suffix(cell_p)
                        seated_rolls_by_course[code_clean].add(r_str)

            for e in s_entries:
                e_is_lab = bool(e.get("is_lab"))
                # Written papers use halls (never labs); lab courses primarily use labs
                # but may also sit in vacant alternating columns of already-open halls.
                if not e_is_lab and is_lab_room:
                    continue

                e_code = e.get("course_code", "")
                e_inst = e.get("instructor", "")
                c = store.get_course(e_code)
                e_rolls = set(c.get("student_roll_numbers", [])) if c else set()

                matched = False
                course_seated_rolls = seated_rolls_by_course.get(e_code, set())
                if e_rolls and course_seated_rolls and (e_rolls & course_seated_rolls):
                    matched = True
                elif e_code in col_papers or bool(course_seated_rolls):
                    if not e_inst or e_inst in col_teachers or len(col_teachers) == 0:
                        matched = True

                if matched and r_name not in allocated_by_entry[id(e)]:
                    allocated_by_entry[id(e)].append(r_name)

        for e in s_entries:
            e["allocated_rooms"] = allocated_by_entry.get(id(e), [])


def _mark_repeater_seats(plan: dict) -> None:
    """Flags repeater (back-paper) seats and columns so the UI can colour them."""
    for room in plan.get("rooms", []) or []:
        for row in room.get("grid") or []:
            for seat in row or []:
                if not seat or seat.get("is_buffer"):
                    continue
                roll = str(seat.get("roll_no") or "").strip()
                code = re.sub(r"-(T\d+|BSCS[AB]?|BSIT[AB]?|Sec[A-Z]|CS|IT)$", "", str(seat.get("course_code") or ""))
                code = re.sub(r"\s*\(Sec\s+[^)]+\)$", "", code).strip()
                seat["is_back"] = bool(roll and code and enrolment_type(roll, code) == "back")
        sheet = room.get("seating_sheet") or {}
        for col in sheet.get("columns") or []:
            fallback_code = re.sub(r"-(T\d+|BSCS[AB]?|BSIT[AB]?|Sec[A-Z]|CS|IT)$", "", str(col.get("paper") or ""))
            fallback_code = re.sub(r"\s*\(Sec\s+[^)]+\)$", "", fallback_code).strip()
            cell_papers = col.get("cell_papers") or []
            back_rolls = []
            for r_idx, roll in enumerate(col.get("roll_nos") or []):
                roll_text = str(roll or "").strip()
                if not roll_text or roll_text.lower() == "buffer":
                    continue
                cell_p = cell_papers[r_idx] if r_idx < len(cell_papers) and cell_papers[r_idx] else ""
                code = _strip_section_suffix(cell_p or fallback_code)
                if code and enrolment_type(roll_text, code) == "back":
                    back_rolls.append(roll_text)
            col["repeater_rolls"] = back_rolls


def _sort_rooms_courses_first(rooms: list) -> list:
    """Keep written/theory course halls first and practical/lab rooms after."""
    def _is_lab_room(rm: dict) -> int:
        r_name = str(rm.get("room_name") or rm.get("name") or "").lower()
        r_type = str(rm.get("room_type") or "").lower()
        if rm.get("is_theory_in_lab"):
            return 0
        return 1 if (r_type == "lab" or "lab" in r_name) else 0
    return sorted(rooms or [], key=_is_lab_room)


def _attach_invigilators(plan: dict, slot_id: str) -> dict:
    """Attach current invigilation assignments to each room in a seating plan."""
    if plan.get("rooms"):
        plan["rooms"] = _sort_rooms_courses_first(plan["rooms"])
    _mark_repeater_seats(plan)
    duties = database.get_invigilation_duties(slot_id=slot_id)
    by_room = defaultdict(list)
    for duty in duties:
        room_id = duty.get("room_id")
        if room_id:
            by_room[room_id].append(duty)

    for room in plan.get("rooms", []):
        room_duties = sorted(
            by_room.get(room.get("room_id"), []),
            key=lambda d: (d.get("instructor") or "").lower(),
        )
        room["invigilators"] = [d.get("instructor") for d in room_duties if d.get("instructor")]
        room["invigilation"] = [
            {
                "id": d.get("id", ""),
                "instructor": d.get("instructor", ""),
                "status": d.get("status", "assigned"),
                "source": d.get("source", "auto"),
                "duty_type": d.get("duty_type", ""),
            }
            for d in room_duties
        ]

    unique = sorted({d.get("instructor") for d in duties if d.get("instructor")})
    # [RULE SP-4.1.4] Link ECR Incharge to the active Invigilator Duty roster if an ECR duty is assigned
    ecr_duty = next((d for d in duties if d.get("duty_type") == "ecr_rotation" and d.get("instructor")), None)
    if ecr_duty:
        plan["ecr_slot_incharge"] = ecr_duty["instructor"]
        plan["ecr_incharge"] = ecr_duty["instructor"]

    plan["invigilators"] = unique
    plan["invigilator_count"] = len(unique)
    plan["invigilation_duty_count"] = len(duties)
    plan["assigned_room_count"] = sum(1 for room in plan.get("rooms", []) if room.get("invigilators"))
    plan["unassigned_room_count"] = sum(1 for room in plan.get("rooms", []) if not room.get("invigilators"))
    return plan


def _roll_belongs_to_entry(roll: str, code: str, entry: dict) -> bool:
    """Matches a student to a datesheet paper, honouring repeater paper sections."""
    if entry.get("student_rolls") and roll in entry["student_rolls"]:
        return True
    student = store.student_by_roll.get(roll)
    if not student:
        return False
    if entry.get("batch") == "RPT" or entry.get("program") == "MISC":
        return enrolment_type(roll, code) == "back"
    paper = store.get_paper_section(roll, code)
    if paper:
        return (
            paper.get("program") == entry.get("program")
            and paper.get("batch") == entry.get("batch")
            and paper.get("section") in entry.get("sections", [entry.get("section")])
        )
    return (
        student.get("program") == entry.get("program")
        and student.get("batch") == entry.get("batch")
        and student.get("section") in entry.get("sections", [entry.get("section")])
    )


def _paper_teacher(entry: dict, code: str) -> str:
    inst = (entry.get("instructor") or "").strip()
    if inst and inst.lower() not in ("unassigned", "tbd", "n/a", "none"):
        return inst
    sections = entry.get("sections") or [entry.get("section", "")]
    return store.get_instructor_for_paper(
        entry.get("program", ""), entry.get("batch", ""), sections[0] if sections else "", code,
    )


def resolve_seating_plan(slot_id: str):
    """Resolves the seating plan for a time slot: custom DB override or algorithmic generator."""
    if datesheet_state.get("status") == "SUPERSEDED":
        raise HTTPException(
            status_code=409,
            detail=f"Datesheet version {datesheet_state.get('version')} is superseded; regenerate it before using seating plans.",
        )
    if slot_id in seating_cache:
        return _attach_invigilators(seating_cache[slot_id], slot_id)

    custom = database.get_custom_seating_plan(slot_id)
    if custom:
        custom = _attach_invigilators(custom, slot_id)
        seating_cache[slot_id] = custom
        return custom

    slot = store.get_time_slot(slot_id)
    if not slot:
        raise HTTPException(status_code=404, detail=f"Time slot '{slot_id}' not found.")

    entries = [d for d in datesheet_state["datesheet"] if d["slot_id"] == slot_id]
    if not entries:
        raise HTTPException(
            status_code=404,
            detail="No courses scheduled in this slot yet. Generate the datesheet first.",
        )

    slot_courses = []
    for e in entries:
        course = store.get_course(e["course_code"])
        if not course:
            continue
        course = copy.deepcopy(course)
        if e.get("program") and e.get("batch") and e.get("section"):
            teacher = _paper_teacher(e, e["course_code"])
            group_rolls = [
                roll for roll in course.get("student_roll_numbers", [])
                if _roll_belongs_to_entry(roll, e["course_code"], e)
                and store.get_attendance_percent(roll, e["course_code"]) >= 75
                and teacher == e.get("instructor")
            ]
            group_rolls.sort(key=lambda r: (0 if enrolment_type(r, e["course_code"]) == "regular" else 1, r))
            course["student_roll_numbers"] = group_rolls
            course["regular_roll_numbers"] = [
                roll for roll in group_rolls if enrolment_type(roll, e["course_code"]) == "regular"
            ]
            course["back_roll_numbers"] = [
                roll for roll in group_rolls if enrolment_type(roll, e["course_code"]) == "back"
            ]
            course["instructor"] = e.get("instructor", course.get("instructor", ""))
            course["instructors"] = [course["instructor"]] if course["instructor"] else []
            course["batches"] = e.get("batches", course.get("batches", ""))
            course["is_lab"] = bool(e.get("is_lab"))
        slot_courses.append(course)

    written_papers = []
    written_entries_by_code = defaultdict(list)
    for e in entries:
        if not e.get("is_lab"):
            written_entries_by_code[e["course_code"]].append(e)

    for code, e_list in written_entries_by_code.items():
        course = store.get_course(code)
        if not course:
            continue

        teacher_rolls = defaultdict(list)
        entry_rolls = []
        for e in e_list:
            teacher = _paper_teacher(e, code)
            group_rolls = [
                roll for roll in course.get("student_roll_numbers", [])
                if _roll_belongs_to_entry(roll, code, e)
                and store.get_attendance_percent(roll, code) >= 75
                and teacher == e.get("instructor")
            ]
            group_rolls.sort(key=lambda r: (0 if enrolment_type(r, code) == "regular" else 1, r))
            inst = e.get("instructor") or course.get("instructor", "")
            teacher_rolls[inst].extend(group_rolls)
            sec = e.get("section") or ""
            prog = e.get("program") or ""
            if group_rolls:
                entry_rolls.append((prog, sec, inst, group_rolls))

        for t_idx, (inst, _) in enumerate(teacher_rolls.items(), start=1):
            inst_entries = [e for e in entry_rolls if e[2] == inst]
            if len(inst_entries) >= 2:
                for sec_idx, (prog, sec, _, rolls) in enumerate(inst_entries, start=1):
                    rolls.sort(key=lambda roll: (0 if enrolment_type(roll, code) == "regular" else 1, roll))
                    if rolls:
                        prog_tag = prog.strip() if prog else ""
                        sec_tag = sec.strip() if sec else ""
                        tag = f"{prog_tag}{sec_tag}" if (prog_tag or sec_tag) else f"S{sec_idx}"
                        label = f"{prog_tag} {sec_tag}".strip()
                        written_papers.append({
                            "code": f"{code}-{tag}",
                            "title": f"{course['title']} ({label})" if label else course["title"],
                            "instructor": inst,
                            "student_roll_numbers": rolls,
                        })
            else:
                rolls = [r for e in inst_entries for r in e[3]]
                rolls.sort(key=lambda roll: (0 if enrolment_type(roll, code) == "regular" else 1, roll))
                if rolls:
                    code_tag = f"{code}-T{t_idx}" if len(teacher_rolls) >= 2 else code
                    written_papers.append({
                        "code": code_tag,
                        "title": course["title"],
                        "instructor": inst,
                        "student_roll_numbers": rolls,
                    })

    lab_courses = [c for c in slot_courses if c.get("is_lab")]
    hall_rooms = [r for r in store.get_rooms() if r.get("room_type", "hall") != "lab" and r.get("capacity", 0) > 0]
    lab_rooms = [r for r in store.get_rooms() if r.get("room_type") == "lab" and r.get("capacity", 0) > 0]

    rooms_out = []
    lab_plan_rooms = []
    written_plan_rooms = []
    used_rolls = set()

    # 1. Allocate written/theory papers into examination halls first
    if written_papers:
        sp_written = build_seating_plan(written_papers, hall_rooms, store.student_by_roll)
        written_plan_rooms = sp_written.get("rooms", [])
        for r in written_plan_rooms:
            for row in r.get("grid", []):
                for seat in row:
                    if seat and seat.get("roll_no") and not seat.get("is_buffer"):
                        used_rolls.add(str(seat["roll_no"]).strip())

    # 2. Deduplicate lab rolls against written papers, place lab students into vacant
    #    alternating columns of already-open halls first, and put remaining lab students into labs.
    if lab_courses:
        from seating import _extract_lab_groups, _seat_labs_in_open_hall_vacancies, _build_lab_seating_plan

        cleaned_lab_courses = []
        for lc in lab_courses:
            lc_c = copy.deepcopy(lc)
            lc_c["student_roll_numbers"] = [
                r for r in lc_c.get("student_roll_numbers", [])
                if str(r).strip() not in used_rolls
            ]
            if lc_c["student_roll_numbers"]:
                cleaned_lab_courses.append(lc_c)

        lab_groups = _extract_lab_groups(cleaned_lab_courses, store.student_by_roll)
        if lab_groups and written_plan_rooms:
            lab_cap = max((r.get("capacity", 0) or (r.get("rows", 0) * r.get("columns", 0)) for r in lab_rooms), default=40)
            _seat_labs_in_open_hall_vacancies(
                written_plan_rooms,
                lab_groups,
                written_papers + cleaned_lab_courses,
                store.student_by_roll,
                lab_capacity=lab_cap,
            )

        remaining_groups = [g for g in lab_groups if g.get("rolls")]
        if remaining_groups and lab_rooms:
            used_lab_ids = {r.get("room_id") for r in written_plan_rooms if r.get("seated", 0) > 0}
            free_labs = [r for r in lab_rooms if r.get("id") not in used_lab_ids]
            sp_labs = _build_lab_seating_plan(
                cleaned_lab_courses, free_labs, store.student_by_roll, prebuilt_groups=remaining_groups
            )
            lab_plan_rooms = sp_labs.get("rooms", [])

    # Show written/course rooms first, followed by practical/lab rooms
    rooms_out = [r for r in (written_plan_rooms + lab_plan_rooms) if r.get("seated", 0) > 0]
    total_seated = sum(r["seated"] for r in rooms_out)
    total_usable = sum(r["usable_capacity"] for r in rooms_out)
    total_physical = sum(r["capacity"] for r in rooms_out)
    util_pct = round((total_seated / total_usable * 100), 1) if total_usable else 0.0

    # [RULE SP-4.1.2] Single Desk Allocation Guard: A student roll number can occupy exactly ONE seat desk in any given timeslot
    slot_seen_rolls = set()
    duplicate_allocations = []
    for r in rooms_out:
        sheet = r.get("seating_sheet")
        if sheet and sheet.get("columns"):
            for col in sheet["columns"]:
                for roll in col.get("roll_nos", []):
                    roll_str = str(roll or "").strip()
                    if roll_str and roll_str.lower() != "buffer":
                        if roll_str in slot_seen_rolls:
                            duplicate_allocations.append(roll_str)
                        slot_seen_rolls.add(roll_str)
    if duplicate_allocations:
        logger.warning(
            "[RULE SP-4.1.2] Duplicate allocation detected across courses in slot %s: %s",
            slot_id, duplicate_allocations
        )

    # [RULE SP-4.1.4 (NR-08)] Deterministic shift round-robin cycles among available ECR members
    from app.services.invigilation_service import _compute_ecr_schedule
    slot_shift = "morning" if int(slot.get("start_time", "08:00").split(":")[0]) < 13 else "evening"
    sched = _compute_ecr_schedule()
    sched_row = next((r for r in sched if r.get("date") == slot.get("date")), None)
    if sched_row:
        ecr_slot_incharge = sched_row["morning_ecr"] if slot_shift == "morning" else sched_row["evening_ecr"]
        if not ecr_slot_incharge or ecr_slot_incharge == "—":
            ecr_slot_incharge = "Dr. Tariq Sadad"
    else:
        ecr_slot_incharge = "Dr. Tariq Sadad"

    # Detection of theory/written exams placed in labs due to hall capacity overflow
    lab_overflow_warnings = []
    for r in rooms_out:
        is_lab_room = (r.get("room_type") == "lab" or "lab" in (r.get("name") or "").lower())
        if is_lab_room:
            papers = [p for p in r.get("column_papers", []) if p]
            theory_papers = []
            for p in papers:
                clean_p = _strip_section_suffix(p)
                course_obj = store.get_course(clean_p)
                is_lab_paper = False
                if course_obj and course_obj.get("is_lab"):
                    is_lab_paper = True
                elif clean_p.endswith(" L") or clean_p.endswith(" LAB") or "lab" in clean_p.lower() or " L " in clean_p:
                    is_lab_paper = True
                if not is_lab_paper:
                    theory_papers.append(p)
            if theory_papers:
                r["is_theory_in_lab"] = True
                unique_theory = sorted(list(set(_strip_section_suffix(p) for p in theory_papers)))
                warn = {
                    "room_name": r.get("name"),
                    "room_id": r.get("room_id"),
                    "seated": r.get("seated", 0),
                    "courses": unique_theory,
                    "message": f"Theory exam ({', '.join(unique_theory)}) seated in {r.get('name')} due to examination halls reaching maximum capacity."
                }
                r["theory_in_lab_alert"] = warn["message"]
                lab_overflow_warnings.append(warn)

    plan = {
        "rooms": rooms_out,
        "total_students": total_seated,
        "total_capacity": total_usable,
        "physical_capacity": total_physical,
        "utilisation_pct": util_pct,
        "adjacent_rule_pass": all(r.get("adjacent_rule_pass", True) for r in rooms_out),
        "single_desk_guard_pass": len(duplicate_allocations) == 0,
        "duplicate_rolls": duplicate_allocations,
        "extra_empty_chairs": 0,
        "empty_chairs_rule_pass": True,
        "lab_overflow_warnings": lab_overflow_warnings,
        "has_theory_in_lab": bool(lab_overflow_warnings),
        "slot_id": slot_id,
        "date": slot["date"],
        "start_time": slot["start_time"],
        "end_time": slot["end_time"],
        "label": slot.get("label", ""),
        "ecr_slot_incharge": ecr_slot_incharge,
        "ecr_incharge": ecr_slot_incharge,
        "courses": [{"code": c["code"], "title": c["title"]} for c in slot_courses],
    }

    plan = _attach_invigilators(plan, slot_id)
    seating_cache[slot_id] = plan
    return plan


def save_custom_seating_plan(payload: dict) -> dict:
    """Saves custom edited seating plan, updates datesheet allocations, and publishes state."""
    global datesheet_state
    slot_id = payload.get("slot_id")
    if not slot_id:
        raise HTTPException(status_code=400, detail="Missing slot_id in seating plan payload.")

    rooms = payload.get("rooms", [])
    seen_rolls = set()
    for r in rooms:
        r_name = r.get("room_name") or r.get("name") or str(r.get("room_id"))
        sheet = r.get("seating_sheet")
        if sheet and sheet.get("columns"):
            if len(sheet["columns"]) > 11:
                raise HTTPException(
                    status_code=400,
                    detail=f"Validation Error: Room '{r_name}' seating plan exceeds maximum allowed columns (11). Found: {len(sheet['columns'])}.",
                )
            count = 0
            for col_idx, col in enumerate(sheet["columns"], start=1):
                col_rolls = [str(roll).strip() for roll in col.get("roll_nos", []) if roll and str(roll).strip()]
                if len(col_rolls) > 15:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Validation Error: Column {col_idx} in Room '{r_name}' exceeds maximum allowed rows (15). Found: {len(col_rolls)} seats.",
                    )
                for roll in col_rolls:
                    if roll in seen_rolls:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Validation Error: [RULE SP-4.1.2] Student '{roll}' is allocated to multiple desks in time slot '{slot_id}'.",
                        )
                    seen_rolls.add(roll)
                count += len(col_rolls)
            r["seated"] = count

            # [RULE SP-4.1.1] Strict Alternating Course Columns Guard in Examination Halls (Checkerboard Isolation)
            is_lab_room = r.get("room_type") == "lab" or "lab" in r_name.lower()
            if not is_lab_room:
                for c_idx in range(len(sheet["columns"]) - 1):
                    col_a = sheet["columns"][c_idx]
                    col_b = sheet["columns"][c_idx + 1]
                    pa = (col_a.get("paper") or "").strip()
                    pb = (col_b.get("paper") or "").strip()
                    r_a = [str(x).strip() for x in col_a.get("roll_nos", []) if x and str(x).strip() and str(x).lower() != "buffer"]
                    r_b = [str(x).strip() for x in col_b.get("roll_nos", []) if x and str(x).strip() and str(x).lower() != "buffer"]
                    if r_a and r_b and pa and pb:
                        code_a = re.sub(r"-(T\d+|BSCS[AB]?|BSIT[AB]?|Sec[A-Z]|CS|IT)$", "", pa).strip()
                        code_b = re.sub(r"-(T\d+|BSCS[AB]?|BSIT[AB]?|Sec[A-Z]|CS|IT)$", "", pb).strip()
                        inst_a = (col_a.get("instructor") or "").strip().lower()
                        inst_b = (col_b.get("instructor") or "").strip().lower()
                        if code_a == code_b and (not inst_a or not inst_b or inst_a == inst_b):
                            raise HTTPException(
                                status_code=400,
                                detail=f"Validation Error: [RULE SP-4.1.1] Room '{r_name}' adjacent columns {c_idx + 1} and {c_idx + 2} cannot host candidates of the same course '{code_a}'."
                            )

            # [RULE SP-4.1.3] Room Capacity & Usable Ceiling Guard
            r_usable = r.get("usable_capacity") or r.get("capacity") or 165
            if count > r_usable:
                raise HTTPException(
                    status_code=400,
                    detail=f"Validation Error: [RULE SP-4.1.3] Room '{r_name}' seating count ({count}) exceeds usable capacity ceiling of {r_usable} seats.",
                )
            if count > 165:
                raise HTTPException(
                    status_code=400,
                    detail=f"Validation Error: Room '{r_name}' seating count ({count}) exceeds maximum capacity ceiling of 165 seats.",
                )
            max_c_rows = max([r.get("rows", 0)] + [len(col.get("roll_nos", [])) for col in sheet["columns"]], default=0)
            r["rows"] = max_c_rows

    active_rooms = [r for r in rooms if r.get("seated", 0) > 0]
    total_seated = sum(r.get("seated", 0) for r in active_rooms)
    total_usable = sum(r.get("usable_capacity", 0) for r in active_rooms)
    total_physical = sum(r.get("capacity", 0) for r in active_rooms)
    util_pct = round((total_seated / total_usable * 100), 1) if total_usable else 0.0

    plan = {
        **payload,
        "rooms": active_rooms,
        "total_students": total_seated,
        "total_capacity": total_usable,
        "physical_capacity": total_physical,
        "utilisation_pct": util_pct,
    }

    timestamp = datetime.datetime.now().isoformat()
    _mark_repeater_seats(plan)
    database.save_custom_seating_plan(slot_id, plan, timestamp)
    database.delete_invigilation_duties_for_slot(slot_id)
    plan = _attach_invigilators(plan, slot_id)
    seating_cache[slot_id] = plan

    # Synchronize datesheet state so any vacated rooms (like Lab 4) are removed from datesheet
    sync_datesheet_rooms(datesheet_state)
    database.publish_datesheet(datesheet_state, timestamp)

    logger.info("Custom seating plan saved for slot %s (%d rooms, %d students).", slot_id, len(active_rooms), total_seated)
    return {
        "status": "success",
        "message": "Seating plan saved and datesheet synchronized.",
        "plan": plan,
    }


def regenerate_seating_plan(slot_id: str) -> dict:
    """Clears custom overrides for a slot and regenerates algorithmic plan."""
    database.delete_custom_seating_plan(slot_id)
    seating_cache.pop(slot_id, None)
    database.delete_invigilation_duties_for_slot(slot_id)
    plan = resolve_seating_plan(slot_id)
    # Rebuild this slot's invigilation duties to match the new room layout.
    try:
        from app.services.invigilation_service import generate_duties

        generate_duties(slot_ids_filter=[slot_id], preserve_manual=True)
        plan = resolve_seating_plan(slot_id)
    except Exception:
        logger.exception("Automatic invigilation generation failed for slot %s.", slot_id)
    sync_datesheet_rooms(datesheet_state)
    database.publish_datesheet(datesheet_state, datetime.datetime.now().isoformat())
    return plan
