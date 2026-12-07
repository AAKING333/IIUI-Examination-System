"""Datesheet generation — greedy packing algorithm (v2).

BACK-PAPER & TEACHER CLASH RULES (v2):
  Per student, per day:
    (a) never 2 papers in the same time slot,
    (b) at most 1 REGULAR paper per day,
    (c) at most 2 papers per day in total.
  Allowed per day: 1 regular alone, 1 back alone, or 1 regular + 1 back
  in DIFFERENT slots. Regular papers therefore never clash.
  A course can be regular for some students and back for others — the
  check is per student, per enrolment type (see data.enrolment_type).

  Per instructor/faculty:
    (d) Teacher Clash Guard: an instructor cannot invigilate / conduct exams
        in multiple courses in the same time slot, whether courses belong to
        same or different batches/sections.

Also: a slot's total students must fit in the total room capacity
available for that slot (sum of all rooms).
"""
from typing import List, Dict, Any, Optional
from datetime import datetime
from collections import defaultdict
import copy
import math
import random
import re
import time
from data import store, enrolment_type

# Courses allowed to share a day with another regular paper (NR-12 exception).
_SECOND_REGULAR_CODES = ("ISLAMIC1", "GEC 103/GEC 104", "GEC 103 / GEC 104", "M101", "SE346", "SE 346", "URC 302", "URC302")
# Courses that also allow a third course in the same session.
_THIRD_SLOT_CODES = ("M101", "SE346", "SE 346", "URC 302", "URC302", "GEC 103/GEC 104", "GEC 103 / GEC 104")


def get_course_teachers(course: Dict[str, Any]) -> List[str]:
    teachers = [t for t in (course.get("instructors") or []) if t and t.strip().lower() not in ("unassigned", "tbd", "n/a", "none")]
    if not teachers:
        for s in course.get("sections", []):
            inst = (s.get("instructor", "") if isinstance(s, dict) else "").strip()
            if inst and inst.lower() not in ("unassigned", "tbd", "n/a", "none"):
                teachers.append(inst)
    if not teachers:
        raw = course.get("instructor", "").strip()
        if raw and raw.lower() not in ("unassigned", "tbd", "n/a", "none"):
            teachers.append(raw)
    return list(dict.fromkeys(teachers))


def _is_misc_rpt_unit(unit: Dict[str, Any]) -> bool:
    """Return True for Misc/RPT cohort units that must not share a regular-paper day."""
    program = str(unit.get("program") or "").strip().upper()
    batch = str(unit.get("batch") or "").strip().upper()
    batches = str(unit.get("batches") or "").strip().upper()
    return (
        batch == "RPT"
        or program in ("MISC", "ALL")
        or batch in ("MISC", "ALL")
        or "MISC / RPT" in batches
    )


def _expand_course_sections(courses: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Create one schedulable paper per program, cohort, section, and teacher."""
    units = []
    cohort_sections = defaultdict(set)
    for student in store.get_students():
        cohort_sections[(student["program"], student["batch"])].add(student.get("section", "A"))
    for course in courses:
        groups = defaultdict(list)
        for roll in course.get("eligible_roll_numbers", course.get("student_roll_numbers", [])):
            student = store.student_by_roll.get(roll)
            if not student:
                continue
            paper = store.get_paper_section(roll, course["code"])
            if paper and paper.get("batch"):
                # Repeater sitting with the paper's own batch/section.
                program = paper["program"]
                batch = paper["batch"]
                sec = paper.get("section") or "A"
                teacher = store.get_instructor_for_paper(program, batch, sec, course["code"])
            else:
                program = student["program"]
                batch = student["batch"]
                teacher = store.get_instructor_for_student_course(student, course["code"])
                sec = student.get("section", "A") if bool(course.get("is_lab")) or len(cohort_sections[(program, batch)]) >= 2 else ""
            groups[(
                program, batch, sec,
                teacher or course.get("instructor", ""),
            )].append(roll)

        for (program, batch, isolated_section, teacher), rolls in groups.items():
            sections = [isolated_section] if isolated_section else sorted({
                store.student_by_roll[roll].get("section", "A") for roll in rolls
            })
            unit = copy.deepcopy(course)
            unit["program"] = program
            unit["batch"] = batch
            unit["section"] = isolated_section or ",".join(sections)
            unit["sections"] = sections
            unit["instructor"] = teacher or "Unassigned"
            unit["instructors"] = [teacher] if teacher else []
            is_misc_rpt = (
                batch == "RPT" or
                program in ("MISC", "ALL") or
                batch in ("MISC", "ALL") or
                course["code"].strip().upper() in ("CS 214", "CS 324", "SE 346", "CS 314", "CS214", "CS324", "SE346", "CS314", "ECOM")
            )
            if is_misc_rpt:
                unit["batches"] = "Misc / RPT"
                unit["program"] = "MISC"
                unit["batch"] = "RPT"
            else:
                sec_label = f"Section {isolated_section}" if isolated_section else f"Section {'+'.join(sections)}"
                unit["batches"] = f"{program} {batch} {sec_label}"
            regular_rolls = sorted(r for r in rolls if enrolment_type(r, course["code"]) == "regular")
            back_rolls = sorted(r for r in rolls if enrolment_type(r, course["code"]) == "back")
            # Repeaters are listed after the regular students of the paper.
            unit["student_roll_numbers"] = regular_rolls + back_rolls
            unit["regular_roll_numbers"] = regular_rolls
            unit["back_roll_numbers"] = back_rolls
            unit["unit_id"] = f"{course['code']}|{program}|{batch}|{isolated_section}|{teacher}"
            units.append(unit)
    return units


def generate_datesheet(
    time_slots: Optional[List[Dict[str, Any]]] = None,
    courses: Optional[List[Dict[str, Any]]] = None,
    rooms: Optional[List[Dict[str, Any]]] = None,
    max_courses_per_slot: int = 2,
    lab_mode: str = "separate_days",
) -> Dict[str, Any]:
    active_slots = time_slots if time_slots is not None else store.get_time_slots()
    active_courses = courses if courses is not None else store.get_courses()
    active_rooms = rooms if rooms is not None else store.get_rooms()

    active_rooms = [r for r in active_rooms if r.get("capacity", 0) > 0]
    room_groups = {
        False: [r for r in active_rooms if r.get("room_type", "hall") != "lab"],
        True: [r for r in active_rooms if r.get("room_type") == "lab"],
    }
    total_capacity = sum(room["capacity"] for room in active_rooms)
    MAX_STUDENTS_PER_SLOT = total_capacity  # Allow full room capacity ceiling

    def is_morning(s: Dict[str, Any]) -> bool:
        try:
            return int((s.get("start_time") or "08:00").split(":")[0]) < 13
        except Exception:
            return True

    def is_evening(s: Dict[str, Any]) -> bool:
        return not is_morning(s)

    # student -> set of slot ids already used
    student_slots = {}
    # student -> set of dates on which they already have a REGULAR paper
    student_regular_days = {}
    # student -> list of dicts for NR-03 Evening-to-Morning tracking
    student_regular_papers = defaultdict(list)
    # student -> {date: number of papers that day}
    student_day_count = {}
    # teacher -> set of slot ids already scheduled (faculty clash guard)
    teacher_slots = defaultdict(set)
    # cohort -> {date_str: count} for tracking study gap between theory papers
    batch_written_dates = defaultdict(lambda: defaultdict(int))
    unplaced = []
    datesheet = []  # one entry per (course, slot)

    # Schedule all units:
    # 1. Written courses: All batches/sections taking a course (e.g. OS CS342 for BSCS & BSIT)
    #    must have their exam at the EXACT SAME TIME in the same time slot.
    all_course_units = _expand_course_sections(active_courses)
    written_groups = defaultdict(list)
    lab_units = []

    for u in all_course_units:
        if u.get("is_lab"):
            lab_units.append(u)
        else:
            written_groups[u["code"]].append(u)

    sorted_slots = sorted(active_slots, key=lambda s: (s["date"], s["start_time"]))
    distinct_dates = sorted(list(set(s["date"] for s in sorted_slots)))
    unique_dates_count = len(distinct_dates)
    cfg_preset = ""
    try:
        import json
        from pathlib import Path
        p = Path(__file__).resolve().parent / "presets_config.json"
        if p.exists():
            with open(p, "r", encoding="utf-8") as f:
                cfg = json.load(f)
                cfg_preset = str(cfg.get("active_preset") or "").lower()
    except Exception:
        pass
    is_terminal_or_final = (cfg_preset in ("terminal", "final", "finalterm")) or (unique_dates_count >= 10)
    
    # NR-04 Lab scheduling mode: dedicated lab days segregation.
    # Slots generated with "Separate" carry slot_type=lab on the reserved last days.
    marked_lab_dates = {s["date"] for s in sorted_slots if s.get("slot_type") == "lab"}
    if lab_mode in ("separate_days", "separate_week", "separate_dates"):
        if marked_lab_dates and len(marked_lab_dates) < len(distinct_dates):
            lab_dates = marked_lab_dates
        else:
            saved_count = None
            try:
                import json
                from pathlib import Path
                p = Path(__file__).resolve().parent / "presets_config.json"
                if p.exists():
                    with open(p, "r", encoding="utf-8") as f:
                        cfg = json.load(f)
                        saved_count = cfg.get("lab_days_count")
            except Exception:
                pass
            if saved_count and isinstance(saved_count, int) and 1 <= saved_count <= 3:
                lab_dates_count = min(saved_count, len(distinct_dates))
            else:
                lab_dates_count = 2 if len(distinct_dates) >= 7 else (1 if len(distinct_dates) >= 3 else 0)
            lab_dates = set(distinct_dates[-lab_dates_count:]) if lab_dates_count else set()
        theory_dates = set(distinct_dates) - lab_dates
    else:
        lab_dates = set(distinct_dates)
        theory_dates = set(distinct_dates)

    slot_courses_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)

    # Large courses (>145 students across BSCS & BSIT) and Small courses (<=145 students)
    hall_cap = sum(room["capacity"] for room in room_groups[False])
    large_courses = sorted(
        [c for c in written_groups if sum(len(u["student_roll_numbers"]) for u in written_groups[c]) > 145],
        key=lambda c: sum(len(u["student_roll_numbers"]) for u in written_groups[c]),
        reverse=True,
    )
    small_courses = sorted(
        [c for c in written_groups if sum(len(u["student_roll_numbers"]) for u in written_groups[c]) <= 145],
        key=lambda c: (
            1 if c in _THIRD_SLOT_CODES else 0,
            -sum(len(u["student_roll_numbers"]) for u in written_groups[c]),
        ),
    )

    teacher_courses = defaultdict(dict)  # teacher -> {slot_id: course_code}

    def can_place_written_course(code: str, slot: Dict[str, Any]) -> bool:
        if lab_mode in ("separate_days", "separate_week", "separate_dates") and slot.get("slot_type") == "lab":
            return False

        units = written_groups[code]
        candidate_is_misc_rpt = any(_is_misc_rpt_unit(u) for u in units)
        rolls = [r for u in units for r in u["student_roll_numbers"]]
        total_rolls = len(rolls)

        current_units = [u for u in slot_courses_map[slot["id"]] if not u.get("is_lab")]
        current_rolls = sum(len(u["student_roll_numbers"]) for u in current_units)
        # Strict rule: Written/theory papers must never overflow into computer labs.
        # Max written students in any slot must strictly fit in examination halls (hall_cap = 270).
        if current_rolls + total_rolls > hall_cap:
            return False

        current_codes = set(u["code"] for u in current_units)
        # Allow up to 4 courses per slot (slot_priority still prefers <=2 first)
        # as long as total students fit within hall_cap (270) and clash rules pass.
        max_c = 4
        if len(current_codes) >= max_c and code not in current_codes:
            return False

        for u in units:
            for t in get_course_teachers(u):
                if slot["id"] in teacher_courses[t]:
                    if teacher_courses[t][slot["id"]] != code:
                        return False

        # Midterm: Regular and Misc/RPT may be scheduled on the same date,
        # but they must use different time slots.
        if not is_terminal_or_final:
            for scheduled_unit in current_units:
                scheduled_is_misc_rpt = _is_misc_rpt_unit(scheduled_unit)
                if candidate_is_misc_rpt != scheduled_is_misc_rpt:
                    return False

        # NR-13 ECR Member Availability Guard: never all ECR members in the same slot
        course_ecrs = {t for u in units for t in get_course_teachers(u) if any(m in t.lower() for m in ("jibran", "musharraf", "tariq sadad"))}
        current_ecrs = {t for u in slot_courses_map[slot["id"]] for t in get_course_teachers(u) if any(m in t.lower() for m in ("jibran", "musharraf", "tariq sadad"))}
        if len(current_ecrs | course_ecrs) >= 3:
            return False

        s_date = datetime.strptime(slot["date"], "%Y-%m-%d").date()
        s_is_eve = is_evening(slot)
        s_is_mor = is_morning(slot)

        # Note: Consecutive-day study gaps are handled as a soft priority in
        # get_batch_gap_penalty / slot_priority (prioritizing high credit-hour courses)
        # rather than a hard block, so tight schedules (e.g. 10 theory days) still succeed.

        for u in units:
            for r in u["student_roll_numbers"]:
                if slot["id"] in student_slots.get(r, set()):
                    return False
                if student_day_count.get(r, {}).get(slot["date"], 0) >= 2:
                    return False
                typ = enrolment_type(r, code)
                if typ == "regular":
                    day_regs = [p for p in student_regular_days.get(r, {}).get(slot["date"], []) if not p["is_lab"]]
                    if day_regs:
                        if is_terminal_or_final:
                            return False
                        allowed = (code in _SECOND_REGULAR_CODES) or any(p["code"] in _SECOND_REGULAR_CODES for p in day_regs)
                        if not allowed:
                            return False
                # NR-03: Evening-to-Morning Constraint (Theory & Lab, Regular & Repeaters)
                for p in student_regular_papers.get(r, []):
                    diff = (s_date - p["date"]).days
                    if diff == 1 and s_is_mor and p["is_evening"]:
                        return False
                    if diff == -1 and s_is_eve and p["is_morning"]:
                        return False

        return True

    def place_written_course(code: str, slot: Dict[str, Any]) -> None:
        units = written_groups[code]
        s_date = datetime.strptime(slot["date"], "%Y-%m-%d").date()
        s_is_eve = is_evening(slot)
        s_is_mor = is_morning(slot)
        for u in units:
            rolls = u["student_roll_numbers"]
            datesheet.append({
                "course_code": u["code"],
                "course_title": u["title"],
                "instructor": u["instructor"],
                "batches": u["batches"],
                "program": u["program"],
                "batch": u["batch"],
                "section": u["section"],
                "sections": u["sections"],
                "unit_id": u["unit_id"],
                "is_lab": False,
                "students": len(rolls),
                "student_rolls": list(rolls),
                "regular_students": len(u.get("regular_roll_numbers", [])),
                "back_students": len(u.get("back_roll_numbers", [])),
                "slot_id": slot["id"],
                "date": slot["date"],
                "start_time": slot["start_time"],
                "end_time": slot["end_time"],
                "label": slot.get("label", ""),
            })
            slot_courses_map[slot["id"]].append(u)
            for t in get_course_teachers(u):
                teacher_courses[t][slot["id"]] = code
            for r in rolls:
                student_slots.setdefault(r, set()).add(slot["id"])
                student_day_count.setdefault(r, {}).setdefault(slot["date"], 0)
                student_day_count[r][slot["date"]] += 1
                if enrolment_type(r, code) == "regular":
                    student_regular_days.setdefault(r, {}).setdefault(slot["date"], []).append({
                        "code": code, "is_lab": False,
                    })
                student_regular_papers[r].append({
                    "code": code, "date": s_date, "is_evening": s_is_eve, "is_morning": s_is_mor, "slot_id": slot["id"],
                })
        cohorts = {(u["program"], u["batch"]) for u in units if u.get("program") and u.get("batch")}
        for cohort in cohorts:
            batch_written_dates[cohort][slot["date"]] += 1

    def unplace_written_course(code: str, slot: Dict[str, Any]) -> None:
        nonlocal datesheet
        units = written_groups[code]
        unit_ids = set(u["unit_id"] for u in units)
        datesheet = [d for d in datesheet if not (d["slot_id"] == slot["id"] and d["unit_id"] in unit_ids)]
        slot_courses_map[slot["id"]] = [u for u in slot_courses_map[slot["id"]] if u["code"] != code]
        for u in units:
            for t in get_course_teachers(u):
                teacher_courses[t].pop(slot["id"], None)
            for r in u["student_roll_numbers"]:
                student_slots.get(r, set()).discard(slot["id"])
                if slot["date"] in student_day_count.get(r, {}):
                    student_day_count[r][slot["date"]] -= 1
                if enrolment_type(r, code) == "regular":
                    regs = student_regular_days.get(r, {}).get(slot["date"], [])
                    student_regular_days[r][slot["date"]] = [p for p in regs if p["code"] != code]
                student_regular_papers[r] = [p for p in student_regular_papers.get(r, []) if not (p["code"] == code and p["slot_id"] == slot["id"])]
        cohorts = {(u["program"], u["batch"]) for u in units if u.get("program") and u.get("batch")}
        for cohort in cohorts:
            if slot["date"] in batch_written_dates[cohort]:
                batch_written_dates[cohort][slot["date"]] -= 1
                if batch_written_dates[cohort][slot["date"]] <= 0:
                    del batch_written_dates[cohort][slot["date"]]

    def get_batch_gap_penalty(code: str, slot: Dict[str, Any]) -> int:
        s_date_str = slot.get("date", "")
        try:
            s_date = datetime.strptime(s_date_str, "%Y-%m-%d").date()
        except Exception:
            return 0

        cohorts = {(u["program"], u["batch"]) for u in written_groups[code] if u.get("program") and u.get("batch")}
        credits = max(int(u.get("credit_hours") or 3) for u in written_groups[code]) if written_groups[code] else 3
        penalty = 0
        for cohort in cohorts:
            for d_str in batch_written_dates[cohort]:
                if d_str == s_date_str:
                    continue
                try:
                    d = datetime.strptime(d_str, "%Y-%m-%d").date()
                except Exception:
                    continue
                diff = abs((s_date - d).days)
                if diff == 1:
                    # Consecutive calendar days -> 0 study preparation days!
                    # Weight by credit_hours so high-credit courses strongly prefer a gap.
                    penalty += 50 * max(1, credits)
        return penalty

    all_written_codes = sorted(
        list(written_groups.keys()),
        key=lambda c: sum(len(u["student_roll_numbers"]) for u in written_groups[c]),
        reverse=True,
    )

    # --- Greedy multi-restart scheduler -----------------------------------
    # The previous exhaustive backtracker could explore an exponential search
    # tree (minutes of CPU) when a late course was hard to place. We now place
    # courses greedily and, only if the first pass gets stuck, retry with a
    # different ordering under a small, hard time budget.
    course_weight = {
        c: sum(len(u["student_roll_numbers"]) for u in written_groups[c])
        for c in all_written_codes
    }
    course_roll_sets = {
        c: {r for u in written_groups[c] for r in u["student_roll_numbers"]}
        for c in all_written_codes
    }
    course_teacher_sets = {
        c: {t for u in written_groups[c] for t in get_course_teachers(u)}
        for c in all_written_codes
    }
    conflict_degree = {c: 0 for c in all_written_codes}
    codes_list = list(all_written_codes)
    for i, a in enumerate(codes_list):
        for b in codes_list[i + 1:]:
            if (course_roll_sets[a] & course_roll_sets[b]) or (course_teacher_sets[a] & course_teacher_sets[b]):
                conflict_degree[a] += 1
                conflict_degree[b] += 1

    def slot_priority(code: str, s: Dict[str, Any], rng: Optional[random.Random] = None):
        gap_pen = get_batch_gap_penalty(code, s) if is_terminal_or_final else 0
        # Strongly avoid putting 2 regular papers on the same day for any student (even in Midterm)
        same_day_reg_pen = 0
        if not is_terminal_or_final:
            s_date_str = s.get("date", "")
            for u in written_groups[code]:
                for r in u.get("regular_roll_numbers", []):
                    if any(not p.get("is_lab") for p in student_regular_days.get(r, {}).get(s_date_str, [])):
                        same_day_reg_pen = 1000
                        break
                if same_day_reg_pen:
                    break
        current_written = [u for u in slot_courses_map[s["id"]] if not u.get("is_lab")]
        curr = sum(len(u["student_roll_numbers"]) for u in current_written)
        tot = curr + course_weight[code]
        noise = rng.random() * 0.75 if rng else 0.0
        c_count = len(set(u["code"] for u in current_written))

        # Midterms: front-load the schedule and prefer morning sessions, while
        # finals keep the study-gap constraint as their primary ordering rule.
        if not is_terminal_or_final:
            date_index = distinct_dates.index(s["date"]) if s["date"] in distinct_dates else 999
            shift_rank = 0 if is_morning(s) else 2
            if c_count == 1 and tot <= 255:
                return (same_day_reg_pen, gap_pen, date_index, shift_rank, 0, -tot, noise)
            if c_count == 0:
                s_num = rng.randint(0, 1000) if rng else int(re.sub(r"\D", "", s["id"]) or 0)
                return (same_day_reg_pen, gap_pen, date_index, shift_rank, 1, s_num, noise)
            return (same_day_reg_pen, gap_pen, date_index, shift_rank, 2, -tot, noise)

        # Preference: Pair courses from different classes/batches in the same slot
        # so rooms alternate between 2 different classes (e.g. F23 PDC + F26/F22)
        # and rooms are fully utilized (>=95% utilization without vacant columns).
        if c_count == 1 and tot <= 255:
            return (gap_pen, 0, -tot, noise)
        elif c_count == 0:
            s_num = rng.randint(0, 1000) if rng else int(re.sub(r"\D", "", s["id"]) or 0)
            return (gap_pen, 1, s_num, noise)
        else:
            return (gap_pen, 2, -tot, noise)

    def _unplace_all(placed: List[tuple]) -> None:
        for code, slot in reversed(placed):
            unplace_written_course(code, slot)

    def _greedy_pass(order: List[str], rng: Optional[random.Random] = None):
        placed = []
        for code in order:
            for slot in sorted(sorted_slots, key=lambda s: slot_priority(code, s, rng)):
                if can_place_written_course(code, slot):
                    place_written_course(code, slot)
                    placed.append((code, slot))
                    break
            else:
                return False, placed
        return True, placed

    base_order = sorted(
        all_written_codes,
        key=lambda c: (-course_weight[c], -conflict_degree[c], c),
    )

    def _order_for(attempt: int) -> List[str]:
        if attempt == 0:
            return base_order
        order_rng = random.Random(20261119 + attempt)
        # Place large and high credit-hour courses first so they get full study gaps
        def _sort_key(c):
            w = course_weight[c]
            credits = max(int(u.get("credit_hours") or 3) for u in written_groups[c]) if written_groups[c] else 3
            is_large = 1 if w > 140 else 0
            perturb = order_rng.uniform(-0.3, 0.3) if not is_large else 0.0
            return (-is_large, -credits if is_terminal_or_final else 0, -w * (1 + perturb), -conflict_degree[c], c)
        return sorted(all_written_codes, key=_sort_key)

    # 2. Schedule Lab units (each dedicated to 1 teacher in an available lab)
    lab_rooms_pool = room_groups[True]
    total_lab_rooms = len(lab_rooms_pool)

    def needed_labs_count(u: Dict[str, Any]) -> int:
        return max(1, math.ceil(len(u.get("student_roll_numbers", [])) / 40))

    def can_place_lab_unit(unit: Dict[str, Any], slot: Dict[str, Any]) -> bool:
        if lab_mode == "separate_dates" and marked_lab_dates and slot["date"] not in lab_dates:
            return False
        current_labs = [u for u in slot_courses_map[slot["id"]] if u.get("is_lab")]
        used_lab_rooms = sum(needed_labs_count(u) for u in current_labs)
        if used_lab_rooms + needed_labs_count(unit) > total_lab_rooms:
            return False

        # Constraint: in any slot, total student count (written + lab) must not exceed 270 (NR-11)
        total_slot_students = sum(len(u.get("student_roll_numbers", [])) for u in slot_courses_map[slot["id"]])
        if total_slot_students + len(unit.get("student_roll_numbers", [])) > MAX_STUDENTS_PER_SLOT:
            return False

        for t in get_course_teachers(unit):
            if slot["id"] in teacher_courses[t]:
                if teacher_courses[t][slot["id"]] != unit["code"]:
                    return False

        # NR-13 ECR Member Availability Guard
        course_ecrs = {t for t in get_course_teachers(unit) if any(m in t.lower() for m in ("jibran", "musharraf", "tariq sadad"))}
        current_ecrs = {t for u in slot_courses_map[slot["id"]] for t in get_course_teachers(u) if any(m in t.lower() for m in ("jibran", "musharraf", "tariq sadad"))}
        if len(current_ecrs | course_ecrs) >= 3:
            return False

        s_date = datetime.strptime(slot["date"], "%Y-%m-%d").date()
        s_is_eve = is_evening(slot)
        s_is_mor = is_morning(slot)

        for r in unit["student_roll_numbers"]:
            if slot["id"] in student_slots.get(r, set()):
                return False
            if student_day_count.get(r, {}).get(slot["date"], 0) >= 2:
                return False
            typ = enrolment_type(r, unit["code"])
            if typ == "regular":
                day_labs = [p for p in student_regular_days.get(r, {}).get(slot["date"], []) if p["is_lab"]]
                if day_labs:
                    return False
            # NR-03 Evening-to-Morning (Theory & Lab, Regular & Repeaters)
            for p in student_regular_papers.get(r, []):
                diff = (s_date - p["date"]).days
                if diff == 1 and s_is_mor and p["is_evening"]:
                    return False
                if diff == -1 and s_is_eve and p["is_morning"]:
                    return False

        return True

    def place_lab_unit(unit: Dict[str, Any], slot: Dict[str, Any]) -> None:
        rolls = unit["student_roll_numbers"]
        s_date = datetime.strptime(slot["date"], "%Y-%m-%d").date()
        s_is_eve = is_evening(slot)
        s_is_mor = is_morning(slot)
        datesheet.append({
            "course_code": unit["code"],
            "course_title": unit["title"],
            "instructor": unit["instructor"],
            "batches": unit["batches"],
            "program": unit["program"],
            "batch": unit["batch"],
            "section": unit["section"],
            "sections": unit["sections"],
            "unit_id": unit["unit_id"],
            "is_lab": True,
            "students": len(rolls),
            "student_rolls": list(rolls),
            "regular_students": len(unit.get("regular_roll_numbers", [])),
            "back_students": len(unit.get("back_roll_numbers", [])),
            "slot_id": slot["id"],
            "date": slot["date"],
            "start_time": slot["start_time"],
            "end_time": slot["end_time"],
            "label": slot.get("label", ""),
        })
        slot_courses_map[slot["id"]].append(unit)
        for t in get_course_teachers(unit):
            teacher_courses[t][slot["id"]] = unit["code"]
        for r in rolls:
            student_slots.setdefault(r, set()).add(slot["id"])
            student_day_count.setdefault(r, {}).setdefault(slot["date"], 0)
            student_day_count[r][slot["date"]] += 1
            if enrolment_type(r, unit["code"]) == "regular":
                student_regular_days.setdefault(r, {}).setdefault(slot["date"], []).append({
                    "code": unit["code"], "is_lab": True,
                })
            student_regular_papers[r].append({
                "code": unit["code"], "date": s_date, "is_evening": s_is_eve, "is_morning": s_is_mor, "slot_id": slot["id"],
            })

    # NR-04 Lab mode: prioritize dedicated lab dates first
    if lab_mode in ("separate_days", "separate_week", "separate_dates"):
        ordered_lab_slots = [s for s in sorted_slots if s["date"] in lab_dates] + [s for s in sorted_slots if s["date"] not in lab_dates]
    else:
        ordered_lab_slots = sorted_slots

    def unplace_lab_unit(unit: Dict[str, Any], slot: Dict[str, Any]) -> None:
        nonlocal datesheet
        unit_id = unit["unit_id"]
        datesheet = [
            d for d in datesheet
            if not (d["slot_id"] == slot["id"] and d["unit_id"] == unit_id)
        ]
        slot_courses_map[slot["id"]] = [
            u for u in slot_courses_map[slot["id"]] if u.get("unit_id") != unit_id
        ]
        for t in get_course_teachers(unit):
            teacher_courses[t].pop(slot["id"], None)
        for r in unit["student_roll_numbers"]:
            student_slots.get(r, set()).discard(slot["id"])
            if slot["date"] in student_day_count.get(r, {}):
                student_day_count[r][slot["date"]] -= 1
            if enrolment_type(r, unit["code"]) == "regular":
                regs = student_regular_days.get(r, {}).get(slot["date"], [])
                student_regular_days[r][slot["date"]] = [
                    p for p in regs if not (p["code"] == unit["code"] and p.get("is_lab"))
                ]
            student_regular_papers[r] = [
                p for p in student_regular_papers.get(r, [])
                if not (p["code"] == unit["code"] and p["slot_id"] == slot["id"])
            ]

    def _unplace_all_labs(placed: List[tuple]) -> None:
        for unit, slot in reversed(placed):
            unplace_lab_unit(unit, slot)

    def _lab_slot_order(attempt: int) -> List[Dict[str, Any]]:
        slots = list(ordered_lab_slots)
        if attempt:
            rng = random.Random(4242 + attempt)
            lab_part = [s for s in slots if s["date"] in lab_dates] if lab_mode in ("separate_days", "separate_week", "separate_dates") else []
            other_part = [s for s in slots if s not in lab_part]
            rng.shuffle(lab_part)
            rng.shuffle(other_part)
            slots = lab_part + other_part
        return slots

    def _lab_order_for(attempt: int) -> List[Dict[str, Any]]:
        if attempt == 0:
            return sorted(lab_units, key=lambda u: (-len(u["student_roll_numbers"]), u["code"]))
        rng = random.Random(1212 + attempt)
        return sorted(
            lab_units,
            key=lambda u: (
                -len(u["student_roll_numbers"]) * (1 + rng.uniform(-0.4, 0.4)),
                u["code"],
            ),
        )

    def _theory_date_for_lab(unit: Dict[str, Any]) -> Optional[str]:
        """Date of the matching theory paper, when the lab code is <theory>L."""
        code = unit["code"]
        theory_code = re.sub(r"\s*L$", "", code).strip()
        for entry in datesheet:
            if not entry.get("is_lab") and (entry.get("course_code", "").strip() == theory_code or entry.get("code", "").strip() == theory_code):
                return entry.get("date")
        return None

    def _greedy_lab_pass(order: List[Dict[str, Any]], slots: List[Dict[str, Any]]):
        placed = []
        for unit in order:
            slot_order = slots
            if lab_mode == "concurrent":
                theory_date = _theory_date_for_lab(unit)
                if theory_date:
                    # Concurrent labs sit on the same day as their theory paper when possible.
                    slot_order = [s for s in slots if s["date"] == theory_date] + [
                        s for s in slots if s["date"] != theory_date
                    ]
            for slot in slot_order:
                if can_place_lab_unit(unit, slot):
                    place_lab_unit(unit, slot)
                    placed.append((unit, slot))
                    break
            else:
                return False, placed
        return True, placed

    # --- Joint written & lab search loop ---
    best_overall_unplaced = 999
    best_overall_datesheet = None
    best_overall_remaining_labs = list(lab_units)
    remaining_labs = list(lab_units)
    outer_deadline = time.monotonic() + 10.0

    for w_attempt in range(40):
        ok, placed = _greedy_pass(
            _order_for(w_attempt),
            random.Random(7777 + w_attempt) if w_attempt else None,
        )
        if not ok:
            _unplace_all(placed)
            continue

        lab_success = False
        lab_best_attempt = None
        lab_best_count = 0
        lab_deadline = time.monotonic() + 2.0
        for l_attempt in range(50):
            l_ok, l_placed = _greedy_lab_pass(_lab_order_for(l_attempt), _lab_slot_order(l_attempt))
            if l_ok:
                lab_success = True
                break
            if len(l_placed) > lab_best_count:
                lab_best_count = len(l_placed)
                lab_best_attempt = l_attempt
            _unplace_all_labs(l_placed)
            if time.monotonic() > lab_deadline:
                break

        if not lab_success and lab_best_attempt is not None:
            _greedy_lab_pass(_lab_order_for(lab_best_attempt), _lab_slot_order(lab_best_attempt))

        already_labs = {
            u.get("unit_id")
            for u_list in slot_courses_map.values()
            for u in u_list
            if u.get("is_lab")
        }
        remaining_labs = [u for u in lab_units if u["unit_id"] not in already_labs]
        for unit in list(remaining_labs):
            for slot in ordered_lab_slots:
                if can_place_lab_unit(unit, slot):
                    place_lab_unit(unit, slot)
                    remaining_labs.remove(unit)
                    break

        unp_count = len(remaining_labs)
        if unp_count < best_overall_unplaced:
            best_overall_unplaced = unp_count
            best_overall_datesheet = list(datesheet)
            best_overall_remaining_labs = list(remaining_labs)

        if unp_count == 0:
            break

        # Reset state for next attempt
        datesheet = []
        for s in sorted_slots:
            slot_courses_map[s["id"]] = []
        teacher_courses.clear()
        student_slots.clear()
        student_regular_days.clear()
        student_regular_papers.clear()
        student_day_count.clear()
        batch_written_dates.clear()


        if time.monotonic() > outer_deadline:
            break

    if best_overall_datesheet is not None:
        datesheet = best_overall_datesheet
        remaining_labs = best_overall_remaining_labs
        # Rebuild slot_courses_map from datesheet so written courses are never falsely reported unplaced
        for s in sorted_slots:
            slot_courses_map[s["id"]] = []
        for d in datesheet:
            entry = dict(d)
            entry["code"] = d.get("course_code") or d.get("code")
            slot_courses_map[d["slot_id"]].append(entry)

    for code in written_groups:
        if not any(u["code"] == code for u_list in slot_courses_map.values() for u in u_list):
            unplaced.append({
                "course_code": code,
                "course_title": written_groups[code][0]["title"] if written_groups[code] else code,
                "students": sum(len(u["student_roll_numbers"]) for u in written_groups[code]),
                "is_lab": False,
                "reason": "Could not find conflict-free slot for all batches simultaneously.",
            })

    for unit in remaining_labs:
        unplaced.append({
            "course_code": unit["code"],
            "course_title": unit["title"],
            "students": len(unit.get("student_roll_numbers", [])),
            "is_lab": True,
            "reason": "No available lab room or clash with teacher/student slots.",
        })

    # Enrich each datesheet entry with day_name and allocated_rooms (AAKING333 style)
    try:
        from seating import build_seating_plan
        slot_entries = defaultdict(list)
        for entry in datesheet:
            try:
                entry["day_name"] = datetime.strptime(entry["date"], "%Y-%m-%d").strftime("%A")
            except Exception:
                entry["day_name"] = ""
            slot_entries[entry["slot_id"]].append(entry)

        courses_by_unit = {c["unit_id"]: c for c in all_course_units}
        for sid, entries in slot_entries.items():
            slot_courses = [courses_by_unit[e["unit_id"]] for e in entries if e["unit_id"] in courses_by_unit]
            written_courses = [c for c in slot_courses if not c.get("is_lab")]
            lab_courses = [c for c in slot_courses if c.get("is_lab")]
            course_rooms = defaultdict(list)
            for sub_courses, pool in [(written_courses, room_groups[False]), (lab_courses, room_groups[True])]:
                if not sub_courses or not pool:
                    continue
                try:
                    sp = build_seating_plan(sub_courses, rooms=pool)
                    for r in sp.get("rooms", []):
                        if r.get("seated", 0) <= 0:
                            continue
                        r_name = r.get("room_name") or r.get("name") or str(r.get("room_id"))
                        col_papers = r.get("column_papers") or []
                        col_teachers = r.get("column_teachers") or []
                        for c_idx, code in enumerate(col_papers):
                            if not code:
                                continue
                            t = col_teachers[c_idx] if c_idx < len(col_teachers) else None
                            if t and r_name not in course_rooms[(code, t)]:
                                course_rooms[(code, t)].append(r_name)
                            if r_name not in course_rooms[code]:
                                course_rooms[code].append(r_name)
                except Exception:
                    pass
            for e in entries:
                inst = e.get("instructor")
                code = e.get("course_code")
                if inst and (code, inst) in course_rooms:
                    e["allocated_rooms"] = course_rooms[(code, inst)]
                elif code in course_rooms:
                    e["allocated_rooms"] = course_rooms[code]
                else:
                    e["allocated_rooms"] = []
    except Exception:
        for e in datesheet:
            e.setdefault("day_name", "")
            e.setdefault("allocated_rooms", [])

    return {
        "datesheet": datesheet,
        "unplaced": unplaced,
        "total_capacity_per_slot": total_capacity,
    }
