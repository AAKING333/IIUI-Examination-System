"""Seating Plan Matrix generation, custom plan overrides, and datesheet synchronization service."""
import copy
import datetime
import logging
import re
from collections import defaultdict

from fastapi import HTTPException

from data import store, enrolment_type
from database import database
from seating import (
    build_seating_plan,
    build_seating_sheet,
    check_adjacent_columns,
    is_low_fill_room,
    room_column_heights,
)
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


def _compute_allocated_rooms(plan: dict, s_entries: list) -> dict:
    """Maps datesheet entry ids to the rooms used by a seating plan."""
    allocated_by_entry = defaultdict(list)
    for r in plan.get("rooms", []):
        if r.get("seated", 0) <= 0:
            continue
        r_name = r.get("room_name") or r.get("name") or str(r.get("room_id"))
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
            # Theory courses normally use halls but may overflow into labs; lab courses
            # may also sit in vacant alternating columns of already-open halls.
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
    return allocated_by_entry


def sync_datesheet_rooms(state: dict) -> None:
    """Enriches datesheet entries in real-time from active seating plan allocations."""
    if not state or not state.get("datesheet"):
        return
    if state.get("rooms_locked") and not state.get("rooms_from_seating"):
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
        allocated_by_entry = _compute_allocated_rooms(plan, s_entries)
        for e in s_entries:
            e["allocated_rooms"] = allocated_by_entry.get(id(e), [])


def apply_seating_rooms_to_datesheet(slot_id: str | None = None) -> dict:
    """Explicitly writes generated seating-plan room numbers into the active datesheet."""
    if not datesheet_state.get("datesheet"):
        raise HTTPException(status_code=400, detail="No active datesheet is available.")
    slot_entries = defaultdict(list)
    for e in datesheet_state["datesheet"]:
        sid = e.get("slot_id")
        if sid:
            slot_entries[sid].append(e)
    if slot_id:
        if slot_id not in slot_entries:
            raise HTTPException(status_code=404, detail=f"No datesheet entries found for slot '{slot_id}'.")
        target_ids = [slot_id]
    else:
        target_ids = list(slot_entries.keys())

    applied_slots = []
    updated_entries = 0
    for sid in target_ids:
        s_entries = slot_entries[sid]
        try:
            plan = resolve_seating_plan(sid)
        except HTTPException:
            if slot_id:
                raise
            continue
        allocated_by_entry = _compute_allocated_rooms(plan, s_entries)
        for e in s_entries:
            new_rooms = list(allocated_by_entry.get(id(e), []))
            if list(e.get("allocated_rooms") or []) != new_rooms:
                e["allocated_rooms"] = new_rooms
                updated_entries += 1
        applied_slots.append(sid)

    if not applied_slots:
        raise HTTPException(status_code=400, detail="No seating plans are available to write into the datesheet.")
    datesheet_state["rooms_from_seating"] = True
    database.publish_datesheet(datesheet_state, datetime.datetime.now().isoformat())
    if slot_id:
        message = "Room numbers written to the datesheet for the selected slot."
    else:
        message = f"Room numbers written to the datesheet for {len(applied_slots)} slot(s)."
    return {
        "status": "success",
        "message": message,
        "updated_entries": updated_entries,
        "slot_ids": applied_slots,
    }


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
    low_fill_warnings = []
    for room in plan.get("rooms", []) or []:
        usable = room.get("usable_capacity") or room.get("total_usable_seats") or room.get("capacity") or 0
        if is_low_fill_room(room.get("seated", 0), usable):
            room_name = room.get("room_name") or room.get("name") or room.get("room_id")
            message = (
                f"{room_name} has only {room.get('seated', 0)} student(s) and could not be "
                "consolidated into other rooms without breaking seating rules."
            )
            room["low_fill_alert"] = message
            low_fill_warnings.append({
                "room_id": room.get("room_id"),
                "room_name": room_name,
                "seated": room.get("seated", 0),
                "message": message,
            })
    plan["low_fill_warnings"] = low_fill_warnings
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


def _is_imported_entry(entry: dict) -> bool:
    return entry.get("display_code") is not None or entry.get("display_batches") is not None


def _has_valid_fixed_rooms(entries: list) -> bool:
    rooms_by_name = {str(r.get("name", "")).strip().lower() for r in store.get_rooms()}
    for entry in entries:
        names = [str(name).strip().lower() for name in (entry.get("allocated_rooms") or []) if str(name).strip()]
        if not names or not any(name in rooms_by_name for name in names):
            return False
    return True


def _imported_entry_teacher_rolls(entry: dict, code: str, teacher: str, rolls: list) -> list:
    grouped = defaultdict(list)
    for roll in rolls:
        student = store.student_by_roll.get(roll)
        assigned = store.get_instructor_for_student_course(student, code).strip() if student else ""
        if not assigned or assigned.lower() in ("unassigned", "none", "tbd", "n/a"):
            assigned = teacher
        grouped[assigned].append(roll)
    return list(grouped.items())


def _max_flow_item_room(items, rooms):
    """Assigns each item's rolls across its allowed rooms using Edmonds-Karp max-flow.
    Returns dict {(item_idx, room_id): roll_count}."""
    src = "__source__"
    snk = "__sink__"
    cap = defaultdict(lambda: defaultdict(int))

    def _room_grid_capacity(rm):
        return sum(room_column_heights(rm)) or int(rm.get("rows") or 0) * int(rm.get("columns") or 0)

    def add_edge(u, v, c):
        cap[u][v] += c

    total_needed = 0
    for i, it in enumerate(items):
        n = len(it["rolls"])
        if n <= 0:
            continue
        total_needed += n
        add_edge(src, i, n)
        for rm in it["rooms"]:
            add_edge(i, rm["id"], n)
    for rm in rooms:
        add_edge(rm["id"], snk, _room_grid_capacity(rm))

    flow = 0
    while True:
        parent = {}
        queue = [src]
        parent[src] = None
        found = False
        while queue and not found:
            u = queue.pop(0)
            for v, c in cap[u].items():
                if c > 0 and v not in parent:
                    parent[v] = u
                    if v == snk:
                        found = True
                        break
                    queue.append(v)
        if not found:
            break
        aug = None
        v = snk
        while v != src:
            u = parent[v]
            aug = cap[u][v] if aug is None else min(aug, cap[u][v])
            v = u
        v = snk
        while v != src:
            u = parent[v]
            cap[u][v] -= aug
            cap[v][u] += aug
            v = u
        flow += aug

    result = {}
    for i, it in enumerate(items):
        n = len(it["rolls"])
        if n <= 0:
            continue
        for rm in it["rooms"]:
            used = n - cap[i][rm["id"]]
            if used > 0:
                result[(i, rm["id"])] = used
    return result, flow, total_needed


def _resolve_fixed_room_plan(slot_id: str, slot: dict, entries: list) -> dict:
    """Seating plan honouring the exact room allocations of an imported (locked) datesheet."""
    rooms_by_name = {str(r.get("name", "")).strip().lower(): r for r in store.get_rooms()}
    all_rooms = list(store.get_rooms())
    hall_rooms = [r for r in all_rooms if r.get("room_type", "hall") != "lab" and (r.get("rows") or 0) * (r.get("columns") or 0) > 0]
    lab_rooms = [r for r in all_rooms if r.get("room_type") == "lab" and (r.get("rows") or 0) * (r.get("columns") or 0) > 0]

    items = []
    instructor_map = {}
    for e in entries:
        code = e["course_code"]
        course = store.get_course(code) or {}
        rolls = [str(r).strip() for r in (e.get("student_rolls") or []) if str(r).strip()]
        if not rolls:
            rolls = [
                str(r).strip() for r in course.get("student_roll_numbers", [])
                if _roll_belongs_to_entry(str(r).strip(), code, e)
            ]
        rolls = list(dict.fromkeys(rolls))
        rolls.sort(key=lambda r: (0 if enrolment_type(r, code) == "regular" else 1, r))
        inst = (e.get("instructor") or course.get("instructor") or "").strip()
        if inst and inst not in ("—", "-"):
            instructor_map.setdefault(code, inst)
        listed = []
        for nm in e.get("allocated_rooms") or []:
            rm = rooms_by_name.get(str(nm).strip().lower())
            if rm and all(x["id"] != rm["id"] for x in listed):
                listed.append(rm)
        if not listed:
            listed = list(lab_rooms if e.get("is_lab") else hall_rooms)
        roll_teacher = {}
        for roll in rolls:
            student = store.student_by_roll.get(roll)
            t = store.get_instructor_for_student_course(student, code).strip() if student else ""
            roll_teacher[roll] = t if t and t.lower() not in ("unassigned", "none", "tbd", "n/a") else inst
        items.append({
            "entry": e,
            "code": code,
            "instructor": inst,
            "rolls": rolls,
            "roll_teacher": roll_teacher,
            "rooms": listed,
            "is_lab": bool(e.get("is_lab")),
        })

    slot_room_pool = []
    for it in items:
        for rm in it["rooms"]:
            if all(x["id"] != rm["id"] for x in slot_room_pool):
                slot_room_pool.append(rm)

    flow_map, flow, total_needed = _max_flow_item_room(items, slot_room_pool)
    if flow < total_needed:
        logger.warning(
            "Fixed-room seating for slot %s: max-flow placed %s of %s students.",
            slot_id, flow, total_needed,
        )

    # Spread each paper's rolls across all its listed rooms (proportional to capacity)
    # and ensure every listed room is actually used.
    room_caps = {
        rm["id"]: sum(room_column_heights(rm)) or int(rm.get("rows") or 0) * int(rm.get("columns") or 0)
        for rm in slot_room_pool
    }
    room_totals = defaultdict(int)
    for (i, rid), cnt in flow_map.items():
        room_totals[rid] += cnt

    for i, it in enumerate(items):
        n = len(it["rolls"])
        rooms = it["rooms"]
        if n <= 0 or len(rooms) <= 1:
            continue
        counts = {rm["id"]: flow_map.get((i, rm["id"]), 0) for rm in rooms}
        total_cap = sum(room_caps[rm["id"]] for rm in rooms)
        if total_cap <= 0:
            continue
        raw = {rm["id"]: n * room_caps[rm["id"]] / total_cap for rm in rooms}
        desired = {rid: int(raw[rid]) for rid in raw}
        rem = n - sum(desired.values())
        for rid in sorted(raw, key=lambda x: raw[x] - int(raw[x]), reverse=True)[:max(0, rem)]:
            desired[rid] += 1
        if n >= len(rooms):
            for rm in rooms:
                rid = rm["id"]
                if desired[rid] < 1:
                    desired[rid] = 1
            excess = sum(desired.values()) - n
            while excess > 0:
                rid = max(desired, key=lambda x: desired[x])
                desired[rid] -= 1
                excess -= 1
        for rid, d in desired.items():
            if counts[rid] >= d:
                continue
            move = min(d - counts[rid], room_caps[rid] - room_totals[rid])
            if move <= 0:
                continue
            for orm in sorted(rooms, key=lambda x: counts[x["id"]], reverse=True):
                orid = orm["id"]
                if orid == rid:
                    continue
                avail = max(0, counts[orid] - max(desired.get(orid, 0), 1))
                take = min(avail, move)
                if take > 0:
                    counts[orid] -= take
                    counts[rid] += take
                    room_totals[orid] -= take
                    room_totals[rid] += take
                    flow_map[(i, orid)] = counts[orid]
                    flow_map[(i, rid)] = counts[rid]
                    move -= take
                    if move <= 0:
                        break
        for rm in rooms:
            rid = rm["id"]
            if counts[rid] > 0 or n < len(rooms):
                continue
            if room_caps[rid] - room_totals[rid] <= 0:
                continue
            for orm in sorted(rooms, key=lambda x: counts[x["id"]], reverse=True):
                orid = orm["id"]
                if orid != rid and counts[orid] > 1:
                    counts[orid] -= 1
                    counts[rid] += 1
                    room_totals[orid] -= 1
                    room_totals[rid] += 1
                    flow_map[(i, orid)] = counts[orid]
                    flow_map[(i, rid)] = counts[rid]
                    break

    # Assign concrete rolls per (item, room), keeping each student's own
    # instructor grouped together so a room/column never mixes teachers
    # unless the room quota is smaller than a teacher's group.
    room_assignments = defaultdict(list)  # room_id -> [(item, [rolls])]
    for i, it in enumerate(items):
        groups = {}
        order = []
        for roll in it["rolls"]:
            teacher = it["roll_teacher"].get(roll, it["instructor"])
            key = teacher.strip().lower()
            if key not in groups:
                groups[key] = []
                order.append(key)
            groups[key].append(roll)
        queues = [list(groups[k]) for k in order]
        queues.sort(key=lambda g: (-len(g), g[0]))
        quotas = [(rm, flow_map.get((i, rm["id"]), 0)) for rm in it["rooms"]]
        for rm, cnt in quotas:
            chosen = []
            need = cnt
            while need > 0:
                best = None
                for qi, q in enumerate(queues):
                    if 0 < len(q) <= need and (best is None or len(q) > len(queues[best])):
                        best = qi
                if best is None:
                    cands = [qi for qi, q in enumerate(queues) if q]
                    if not cands:
                        break
                    best = max(cands, key=lambda qi: len(queues[qi]))
                take = min(need, len(queues[best]))
                chosen.extend(queues[best][:take])
                del queues[best][:take]
                need -= take
            if chosen:
                room_assignments[rm["id"]].append((it, chosen))
        leftover = [roll for q in queues for roll in q]
        if leftover:
            # Spill any unplaced rolls into any slot room with spare physical capacity
            for rm in slot_room_pool:
                cap_phys = sum(room_column_heights(rm)) or (rm.get("rows") or 0) * (rm.get("columns") or 0)
                used_here = sum(len(r) for _, r in room_assignments[rm["id"]])
                if used_here < cap_phys:
                    take = leftover[:cap_phys - used_here]
                    room_assignments[rm["id"]].append((it, take))
                    leftover = leftover[len(take):]
                    if not leftover:
                        break
            if leftover:
                logger.warning("Fixed-room seating for slot %s: %d rolls could not be seated.", slot_id, len(leftover))

    sbr = store.student_by_roll
    rooms_out = []
    for rm in slot_room_pool:
        assigns = [(it, rolls) for it, rolls in room_assignments.get(rm["id"], []) if rolls]
        if not assigns:
            continue
        rows = int(rm.get("rows") or 0)
        cols = int(rm.get("columns") or 0)
        col_heights = room_column_heights(rm)
        grid_rows = max(rows, max(col_heights) if col_heights else rows)
        grid = [[None] * cols for _ in range(grid_rows)]
        col_paper = [None] * cols
        col_teacher = [None] * cols
        is_lab_room = rm.get("room_type") == "lab" or "lab" in str(rm.get("name", "")).lower()
        seated = 0

        def _place(item, roll, r, c):
            st = sbr.get(roll, {"name": roll})
            grid[r][c] = {
                "roll_no": roll,
                "name": st.get("name", roll),
                "course_code": item["code"],
                "instructor": item["roll_teacher"].get(roll, item["instructor"]),
                "seat": f"Row {r + 1}, Col {c + 1}",
            }

        if is_lab_room:
            c = 0
            r2 = 0
            for it, rolls in assigns:
                if c >= cols:
                    break
                for roll in rolls:
                    if c >= cols:
                        break
                    if col_paper[c] is None:
                        col_paper[c] = it["code"]
                        col_teacher[c] = it["roll_teacher"].get(roll, it["instructor"])
                    _place(it, roll, r2, c)
                    seated += 1
                    r2 += 1
                    col_limit = col_heights[c] if c < len(col_heights) else rows
                    if r2 >= col_limit:
                        r2 = 0
                        c += 1
        else:
            pending = [[it, list(rolls), 0] for it, rolls in assigns]
            idx = -1
            for c in range(cols):
                start = None
                for step in range(1, len(pending) + 1):
                    j = (idx + step) % len(pending)
                    if pending[j][2] < len(pending[j][1]):
                        start = j
                        break
                if start is None:
                    break
                idx = start
                cur = start
                r = 0
                col_limit = col_heights[c] if c < len(col_heights) else rows
                while r < col_limit:
                    if pending[cur][2] >= len(pending[cur][1]):
                        nxt = None
                        for step in range(1, len(pending) + 1):
                            j = (cur + step) % len(pending)
                            if pending[j][2] < len(pending[j][1]):
                                nxt = j
                                break
                        if nxt is None:
                            break
                        cur = nxt
                    it = pending[cur][0]
                    rolls = pending[cur][1]
                    pos = pending[cur][2]
                    chunk = rolls[pos:pos + (col_limit - r)]
                    if col_paper[c] is None:
                        col_paper[c] = it["code"]
                        col_teacher[c] = it["roll_teacher"].get(chunk[0], it["instructor"]) if chunk else it["instructor"]
                    for roll in chunk:
                        _place(it, roll, r, c)
                        r += 1
                        seated += 1
                    pending[cur][2] += len(chunk)
                    if r >= col_limit:
                        idx = cur

        if seated <= 0:
            continue
        phys = sum(col_heights) or (rows * cols)
        util = (seated / phys * 100) if phys else 0.0
        distinct_codes = {p for p in col_paper if p}
        room_out = {
            "room_id": rm["id"],
            "room_name": rm["name"],
            "name": rm["name"],
            "rows": grid_rows,
            "columns": cols,
            "column_heights": col_heights,
            "capacity": rm.get("capacity", phys),
            "reserve_capacity": 0,
            "usable_capacity": phys,
            "total_usable_seats": phys,
            "seated": seated,
            "utilisation_pct": round(util, 1),
            "utilisation_flag": "LOW" if util < 70 else ("OK" if util >= 85 else "FAIR"),
            "grid": grid,
            "column_papers": col_paper,
            "column_teachers": col_teacher,
            "adjacent_rule_pass": True if is_lab_room else check_adjacent_columns(grid, grid_rows, cols),
            "single_paper": len(distinct_codes) <= 1,
            "has_buffer_row": False,
            "buffer_row_index": None,
        }
        room_out["seating_sheet"] = build_seating_sheet(room_out, instructor_map, student_by_roll=sbr)
        rooms_out.append(room_out)

    rooms_out = [r for r in rooms_out if r.get("seated", 0) > 0]
    total_seated = sum(r["seated"] for r in rooms_out)
    total_usable = sum(r["usable_capacity"] for r in rooms_out)
    total_physical = sum(r["capacity"] for r in rooms_out)
    util_pct = round((total_seated / total_usable * 100), 1) if total_usable else 0.0

    slot_seen_rolls = set()
    duplicate_allocations = []
    for r in rooms_out:
        for col in (r.get("seating_sheet") or {}).get("columns", []):
            for roll in col.get("roll_nos", []):
                roll_str = str(roll or "").strip()
                if roll_str and roll_str.lower() != "buffer":
                    if roll_str in slot_seen_rolls:
                        duplicate_allocations.append(roll_str)
                    slot_seen_rolls.add(roll_str)

    from app.services.invigilation_service import _compute_ecr_schedule
    slot_shift = "morning" if int(str(slot.get("start_time", "08:00")).split(":")[0]) < 13 else "evening"
    sched = _compute_ecr_schedule()
    sched_row = next((r for r in sched if r.get("date") == slot.get("date")), None)
    if sched_row:
        ecr_slot_incharge = sched_row["morning_ecr"] if slot_shift == "morning" else sched_row["evening_ecr"]
        if not ecr_slot_incharge or ecr_slot_incharge == "—":
            ecr_slot_incharge = ""
    else:
        ecr_slot_incharge = ""

    slot_courses = []
    for e in entries:
        c = store.get_course(e["course_code"])
        if c:
            slot_courses.append({"code": c["code"], "title": c["title"]})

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
        "lab_overflow_warnings": [],
        "has_theory_in_lab": False,
        "slot_id": slot_id,
        "date": slot["date"],
        "start_time": slot["start_time"],
        "end_time": slot["end_time"],
        "label": slot.get("label", ""),
        "ecr_slot_incharge": ecr_slot_incharge,
        "ecr_incharge": ecr_slot_incharge,
        "courses": slot_courses,
        "rooms_locked": True,
    }
    return _attach_invigilators(plan, slot_id)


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

    if datesheet_state.get("rooms_locked") and not datesheet_state.get("rooms_from_seating") and _has_valid_fixed_rooms(entries):
        plan = _resolve_fixed_room_plan(slot_id, slot, entries)
        seating_cache[slot_id] = plan
        return plan

    slot_courses = []
    for e in entries:
        course = store.get_course(e["course_code"])
        if not course:
            continue
        course = copy.deepcopy(course)
        if e.get("program") and e.get("batch") and e.get("section"):
            teacher = _paper_teacher(e, e["course_code"])
            if _is_imported_entry(e) and e.get("student_rolls"):
                group_rolls = [
                    str(roll).strip() for roll in e.get("student_rolls", [])
                    if str(roll).strip()
                    and store.get_attendance_percent(str(roll).strip(), e["course_code"]) >= 75
                ]
            else:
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
            if _is_imported_entry(e) and e.get("student_rolls"):
                group_rolls = [
                    str(roll).strip() for roll in e.get("student_rolls", [])
                    if str(roll).strip()
                    and store.get_attendance_percent(str(roll).strip(), code) >= 75
                ]
            else:
                group_rolls = [
                    roll for roll in course.get("student_roll_numbers", [])
                    if _roll_belongs_to_entry(roll, code, e)
                    and store.get_attendance_percent(roll, code) >= 75
                    and teacher == e.get("instructor")
                ]
            group_rolls.sort(key=lambda r: (0 if enrolment_type(r, code) == "regular" else 1, r))
            sec = e.get("section") or ""
            prog = e.get("program") or ""
            inst = e.get("instructor") or course.get("instructor", "")
            teacher_groups = (
                _imported_entry_teacher_rolls(e, code, inst, group_rolls)
                if _is_imported_entry(e) and group_rolls
                else [(inst, group_rolls)] if group_rolls else []
            )
            for grouped_teacher, rolls in teacher_groups:
                teacher_rolls[grouped_teacher].extend(rolls)
                entry_rolls.append((prog, sec, grouped_teacher, rolls))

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
        sp_written = build_seating_plan(written_papers, hall_rooms + lab_rooms, store.student_by_roll)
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
            ecr_slot_incharge = ""
    else:
        ecr_slot_incharge = ""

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
                col_rolls = [
                    str(roll).strip()
                    for roll in col.get("roll_nos", [])
                    if roll and str(roll).strip() and str(roll).strip().lower() != "buffer"
                ]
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


def regenerate_seating_plan(slot_id: str, exam_type: str | None = None) -> dict:
    """Clears custom overrides for a slot and regenerates algorithmic plan."""
    if exam_type in ("theory", "lab"):
        slot_info = store.get_time_slot(slot_id) or {}
        slot_type = str(slot_info.get("slot_type") or "").lower()
        if slot_type == "lab":
            actual_type = "lab"
        elif slot_type in ("written", "theory"):
            actual_type = "theory"
        else:
            entries = [e for e in datesheet_state.get("datesheet", []) if e.get("slot_id") == slot_id]
            actual_type = "lab" if entries and all(e.get("is_lab") for e in entries) else "theory"
        if actual_type != exam_type:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Slot {slot_id} is a {actual_type} exam, not {exam_type}. "
                    f"Select {actual_type.capitalize()} to generate its seating plan."
                ),
            )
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
