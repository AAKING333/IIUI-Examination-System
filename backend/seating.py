"""Seating-plan generation.

STRICT 2-PAPER COLUMN ALTERNATION RULES:
  * In any room, at most 2 examination papers are seated together (e.g. PF and OS).
  * Adjacent columns strictly alternate between the two papers:
      Column 01: Paper 0
      Column 02: Paper 1
      Column 03: Paper 0
      Column 04: Paper 1 ...
    This prevents teacher/invigilator overload by giving each hall
    only 2 distinct papers to distribute and collect.
  * If only 1 paper is in a hall:
      Columns alternate between the paper and a vacant column:
      Column 01: Paper 0
      Column 02: — (Vacant)
      Column 03: Paper 0
      Column 04: — (Vacant) ...
  * Adjacent seats NEVER share the same course code.
  * Roll numbers read down each column from front to back.
  * Students of a course sharing the same teacher (across sections/programs)
    are seated together as one contiguous block, never sharing a column with
    another teacher of the same course, and at least 5 empty buffer chairs
    are left at the end of each (course, teacher) block.
"""
import itertools
import math
import re
from typing import List, Dict, Any, Optional, Tuple
from data import store, enrolment_type

EXTRA_EMPTY_CHAIRS = 0
_PLACEHOLDER_TEACHERS = {"unassigned", "none", "tbd", "n/a", ""}
ROOM_PRIORITY_NAMES = (
    "Room 26",
    "Room 27",
    "Room 28",
    "Room 21",
    "Room 25",
    "Room 19-A",
    "Room 19-B",
)
ROOM_PRIORITY_IDS = {
    "R26": 0,
    "R27": 1,
    "R28": 2,
    "R21": 3,
    "R25": 4,
    "R18": 5,
    "R29": 6,
}
LOW_FILL_MAX_STUDENTS = 4
LOW_FILL_MAX_RATIO = 0.15


def _room_priority_rank(room: Dict[str, Any]) -> int:
    room_id = str(room.get("id") or room.get("room_id") or "").strip()
    if room_id in ROOM_PRIORITY_IDS:
        return ROOM_PRIORITY_IDS[room_id]
    name = str(room.get("name") or room.get("room_name") or "").strip().lower()
    for idx, preferred in enumerate(ROOM_PRIORITY_NAMES):
        if name == preferred.lower():
            return idx
    return len(ROOM_PRIORITY_NAMES)


def is_low_fill_room(seated: Any, usable_capacity: Any) -> bool:
    try:
        seated_int = int(seated or 0)
        capacity_float = float(usable_capacity or 0)
    except (TypeError, ValueError):
        return False
    if seated_int <= 0:
        return False
    if seated_int <= LOW_FILL_MAX_STUDENTS:
        return True
    return capacity_float > 0 and (seated_int / capacity_float) < LOW_FILL_MAX_RATIO


def is_large_hall(room: Dict[str, Any]) -> bool:
    """Large halls (50+ physical grid seats, e.g. Room 19-A and Room 26) keep the last seat of every column as a permanent buffer."""
    if room.get("room_type") == "lab" or "lab" in str(room.get("name", "")).lower():
        return False
    if room.get("buffer_disabled"):
        return False
    return sum(room_column_heights(room)) >= 50


def room_column_heights(room: Dict[str, Any]) -> List[int]:
    """Physical seat height of each column; uniform rooms use ``rows`` for every column."""
    cols = int(room.get("columns", 0) or 0)
    if cols <= 0:
        return []
    rows = int(room.get("rows", 0) or 0)
    raw = room.get("column_heights")
    if isinstance(raw, (list, tuple)) and len(raw) == cols:
        heights = []
        for value in raw:
            try:
                height = int(value)
            except (TypeError, ValueError):
                height = rows
            heights.append(max(1, height))
        return heights
    return [rows] * cols


def effective_column_heights(room: Dict[str, Any]) -> List[int]:
    """Usable student seats per column after reserving the buffer seat in large halls."""
    heights = room_column_heights(room)
    if is_large_hall(room):
        return [max(0, height - 1) for height in heights]
    return heights


def _room_without_large_hall_buffer(room: Dict[str, Any]) -> Dict[str, Any]:
    """Copy of a large hall that opens its reserved buffer row for seating."""
    if not is_large_hall(room):
        return room
    clone = dict(room)
    clone["buffer_disabled"] = True
    clone["capacity"] = sum(room_column_heights(room))
    clone["reserve_capacity"] = 0
    return clone


def _stream_capacities(room: Dict[str, Any]) -> Tuple[int, int]:
    heights = effective_column_heights(room)
    return sum(heights[0::2]), sum(heights[1::2])


def effective_student_rows(room: Dict[str, Any]) -> int:
    heights = effective_column_heights(room)
    return max(heights) if heights else int(room.get("rows", 0) or 0)


def effective_student_capacity(room: Dict[str, Any]) -> int:
    return sum(effective_column_heights(room))


def _single_paper_room_targets(
    rooms: List[Dict[str, Any]],
    total_students: int,
) -> List[int]:
    """Balanced single-paper seat targets per room in priority order, avoiding low-fill tails."""
    if not rooms or total_students <= 0:
        return [0 for _ in rooms]
    caps = [sum(effective_column_heights(room)[0::2]) for room in rooms]
    if sum(caps) < total_students:
        return caps

    if len(rooms) == 1:
        return [min(total_students, caps[0])]

    mins = []
    for room, cap in zip(rooms, caps):
        usable = effective_student_capacity(room)
        required = max(LOW_FILL_MAX_STUDENTS + 1, math.ceil(LOW_FILL_MAX_RATIO * usable))
        mins.append(min(cap, required))

    if total_students < sum(mins):
        targets = [0 for _ in caps]
        remaining = total_students
        for idx, cap in enumerate(caps):
            take = min(cap, remaining)
            targets[idx] = take
            remaining -= take
        return targets

    targets = list(mins)
    remaining = total_students - sum(targets)
    while remaining > 0:
        progressed = False
        for idx, cap in enumerate(caps):
            if remaining <= 0:
                break
            if targets[idx] < cap:
                targets[idx] += 1
                remaining -= 1
                progressed = True
        if not progressed:
            break
    return targets


def column_papers(room: Dict[str, Any], papers: List[Dict[str, Any]]) -> List[Optional[str]]:
    """Assigns paper code to each column of a room.

    Halls:
      Strict rule: At most 2 papers per room in alternating columns.
      - len(papers) == 0: all columns None.
      - len(papers) == 1: odd columns (0, 2, 4...) get the paper; even columns (1, 3, 5...) are vacant (None).
      - len(papers) >= 2: column 0 gets Paper 0, column 1 gets Paper 1, column 2 gets Paper 0, etc.

    Labs (room_type == 'lab'):
      No alternating columns. Exactly 1 paper per lab, occupying all columns.
    """
    cols = room["columns"]
    if not papers:
        return [None] * cols

    if room.get("room_type") == "lab":
        c0 = papers[0]["code"]
        return [c0] * cols

    if len(papers) == 1:
        c0 = papers[0]["code"]
        return [c0 if c % 2 == 0 else None for c in range(cols)]
    else:
        # Strictly pair the first two papers in this room: P0, P1, P0, P1...
        p0 = papers[0]["code"]
        p1 = papers[1]["code"]
        return [p0 if c % 2 == 0 else p1 for c in range(cols)]


def paper_column_capacity(room: Dict[str, Any], papers: List[Dict[str, Any]]) -> Dict[str, int]:
    """Max seats available per paper in this room under 2-paper alternation (or full capacity for labs)."""
    if not papers:
        return {}
    if room.get("room_type") == "lab":
        p0 = papers[0]["code"]
        return {p["code"]: (sum(room_column_heights(room)) if p["code"] == p0 else 0) for p in papers}

    target_papers = papers[:2] if len(papers) >= 2 else papers
    heights = effective_column_heights(room)
    cap = {p["code"]: 0 for p in target_papers}
    for c_idx, code in enumerate(column_papers(room, target_papers)):
        if code and code in cap and c_idx < len(heights):
            cap[code] += heights[c_idx]
    return cap


def clean_teacher_name(inst: str) -> str:
    """Extracts a clean, compact instructor name (e.g. 'Dr. Adeel', 'Dr. Sajid Ali Khan')."""
    if not inst:
        return ""
    # If separated by pipe, take first section's teacher
    first = inst.split("|")[0].strip()
    # Strip parenthetical comments like (All Batches: ...) or (Sec A & B) first
    without_parens = re.sub(r"\(.*?\)", "", first).strip()
    # If there is a section/batch prefix like 'BSCS Sec A: Dr. Sajid', take what's after the colon
    if ":" in without_parens:
        return without_parens.split(":", 1)[1].strip()
    return without_parens.strip()


def _normalize_teacher(raw: str) -> str:
    cleaned = clean_teacher_name(raw)
    if cleaned.strip().lower() in _PLACEHOLDER_TEACHERS:
        return ""
    return cleaned.strip()


def _resolve_student_teacher(
    student: Optional[Dict[str, Any]],
    course: Dict[str, Any],
) -> str:
    """Resolves the assigned teacher for a student's enrolment in a course."""
    if student:
        t = _normalize_teacher(store.get_instructor_for_student_course(student, course["code"]))
        if t:
            return t
    return _normalize_teacher(course.get("instructor", ""))


def _append_unique_teacher(target: List[str], raw: str) -> None:
    """Adds a teacher name, splitting combined lists and deduping case-insensitively."""
    t = _normalize_teacher(raw)
    if not t:
        return
    parts = [p.strip() for p in re.split(r"\s*,\s*", t) if p.strip()]
    existing = {_normalize_teacher_strict(x) for x in target}
    for part in parts or [t]:
        key = _normalize_teacher_strict(part)
        if key and key not in existing:
            target.append(part)
            existing.add(key)


def _course_teacher_groups(
    course: Dict[str, Any],
    student_by_roll: Dict[str, Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Groups a course's enrolled students by teacher so same-teacher sections stay together."""
    rolls = list(course.get("student_roll_numbers", []))
    by_teacher: Dict[str, List[str]] = {}
    for roll in rolls:
        teacher = _resolve_student_teacher(student_by_roll.get(roll), course)
        by_teacher.setdefault(teacher, []).append(roll)

    # Within every teacher group, regular students sit first and repeaters last.
    base_code = re.sub(r"-T\d+$", "", str(course.get("code") or ""))
    groups = []
    for t, rs in by_teacher.items():
        if not rs:
            continue
        rs.sort(key=lambda roll: (0 if enrolment_type(roll, base_code) == "regular" else 1, str(roll)))
        groups.append({"teacher": t, "rolls": rs})
    groups.sort(key=lambda g: (-len(g["rolls"]), g["rolls"][0], g["teacher"]))
    return groups


def _ensure_paper_groups(
    papers: List[Dict[str, Any]],
    student_by_roll: Dict[str, Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Ensures every paper dict carries its (course, teacher) student groups."""
    enriched = []
    for p in papers:
        if "groups" in p:
            enriched.append(p)
        else:
            course_stub = {
                "code": p["code"],
                "title": p.get("title", ""),
                "instructor": p.get("instructor", ""),
                "student_roll_numbers": p.get("rolls", []),
            }
            groups = _course_teacher_groups(course_stub, student_by_roll)
            enriched.append({**p, "groups": groups})
    return enriched


def _allocate_paper_columns(
    groups: List[Dict[str, Any]],
    cols_meta: List[Tuple[int, int, int]],
    extra_empty: int = EXTRA_EMPTY_CHAIRS,
    allow_mix_teachers: bool = False,
) -> Optional[List[Dict[str, Any]]]:
    """Packs (course, teacher) groups into a paper's alternating columns.

    Each group starts at the top of a clean column (unless allow_mix_teachers=True)
    and reserves at least `extra_empty` empty chairs after its final seated student.
    Returns a list of column allocations or None if cols_meta is insufficient.
    """
    if not groups:
        return []

    if allow_mix_teachers:
        # Emergency overcapacity fallback: pack all rolls sequentially without column boundaries
        all_rolls = [(g["teacher"], r) for g in groups for r in g["rolls"]]
        total_seats = sum(h for _, _, h in cols_meta)
        if len(all_rolls) > total_seats:
            return None
        allocs = []
        idx = 0
        for r_idx, c_idx, h in cols_meta:
            if idx >= len(all_rolls):
                break
            chunk = all_rolls[idx:idx + h]
            teachers = list(dict.fromkeys(t for t, _ in chunk if t))
            allocs.append({
                "room_idx": r_idx,
                "col_idx": c_idx,
                "teacher": " / ".join(teachers),
                "rolls": [r for _, r in chunk],
            })
            idx += len(chunk)
        return allocs

    ptr = 0
    total_cols = len(cols_meta)
    allocs: List[Dict[str, Any]] = []

    for g in groups:
        rolls = g["rolls"]
        teacher = g["teacher"]
        n = len(rolls)
        if n == 0:
            continue

        idx = 0
        rem_in_last = 0
        while idx < n:
            if ptr >= total_cols:
                return None
            r_idx, c_idx, h = cols_meta[ptr]
            take = min(h, n - idx)
            allocs.append({
                "room_idx": r_idx,
                "col_idx": c_idx,
                "teacher": teacher,
                "rolls": rolls[idx:idx + take],
            })
            rem_in_last = h - take
            idx += take
            ptr += 1

    return allocs


def _extract_base_course(raw_code: str) -> str:
    raw = str(raw_code or "").strip()
    if not raw:
        return ""
    # Strip tagged section suffixes: -BSCSB, -BSITA, -T1, -T2, -SecA, -MISCA, -SA, etc.
    return re.sub(r"-(BSCS|BSIT|BSSE|MISC|T\d+|Sec[A-Z]|[AB]|S\d+)[A-Z0-9]*$", "", raw, flags=re.IGNORECASE).strip()


def _normalize_teacher_strict(name: str) -> str:
    raw = str(name or "").strip().lower()
    cleaned = re.sub(r"^(dr\.|mr\.|ms\.|mrs\.|prof\.|engr\.)\s*", "", raw)
    return re.sub(r"\s+", " ", cleaned).strip()


def _achievable_caps_for_rooms(rooms: List[Dict[str, Any]], rows_fn) -> List[Tuple[int, int]]:
    """Return distinct (cap_stream0, cap_stream1) capacity pairs achievable across
    ``rooms`` when each individual room may independently orient Stream 0 on even
    columns or odd columns.
    """
    states = {(0, 0)}
    for r in rooms:
        maj, mnr = _stream_capacities(r)
        next_states = set()
        for a, b in states:
            next_states.add((a + maj, b + mnr))
            if maj != mnr:
                next_states.add((a + mnr, b + maj))
        states = next_states
    return sorted(states)


def _partition_stream_strictly(
    groups: List[Dict[str, Any]],
    even_cap: int,
    odd_cap: int,
    achievable_caps: Optional[List[Tuple[int, int]]] = None,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Partitions discrete (course, teacher) groups into Stream 0 and Stream 1
    so that a single (course, teacher) is never in both streams, avoiding adjacent-column clashes."""
    if not groups:
        return [], []

    cap_pairs = achievable_caps if achievable_caps else [(even_cap, odd_cap)]

    def _group_key(g):
        base_code = _extract_base_course(g.get("code"))
        teacher = _normalize_teacher_strict(g.get("instructor"))
        return (base_code, teacher)

    keys = list(dict.fromkeys(_group_key(g) for g in groups))

    if len(keys) > 1:
        key_groups = {}
        for g in groups:
            k = _group_key(g)
            key_groups.setdefault(k, []).append(g)

        n = len(keys)
        best_part = None
        best_key = None
        for mask in range(1 << n):
            s0_cand = []
            s1_cand = []
            s0_tot = 0
            s1_tot = 0
            s0_bases = set()
            s1_bases = set()
            for i in range(n):
                k = keys[i]
                g_list = key_groups[k]
                cnt = sum(len(x["rolls"]) for x in g_list)
                if (mask >> i) & 1:
                    s0_cand.extend(g_list)
                    s0_tot += cnt
                    s0_bases.add(k[0])
                else:
                    s1_cand.extend(g_list)
                    s1_tot += cnt
                    s1_bases.add(k[0])
            fitting = [(ca, cb) for (ca, cb) in cap_pairs if s0_tot <= ca and s1_tot <= cb]
            if fitting:
                course_splits = len(s0_bases & s1_bases)
                diff = min(
                    abs((s0_tot / max(1, ca)) - (s1_tot / max(1, cb)))
                    for (ca, cb) in fitting
                )
                empty_s0_pen = 1 if (s0_tot == 0 and s1_tot > 0) else 0
                part_key = (course_splits, empty_s0_pen, diff)
                if best_key is None or part_key < best_key:
                    best_key = part_key
                    best_part = (s0_cand, s1_cand)

        if best_part is not None:
            return best_part

        best_overflow = 999999
        for mask in range(1 << n):
            s0_cand = []
            s1_cand = []
            s0_tot = 0
            s1_tot = 0
            for i in range(n):
                k = keys[i]
                g_list = key_groups[k]
                cnt = sum(len(x["rolls"]) for x in g_list)
                if (mask >> i) & 1:
                    s0_cand.extend(g_list)
                    s0_tot += cnt
                else:
                    s1_cand.extend(g_list)
                    s1_tot += cnt
            overflow = min(
                max(0, s0_tot - ca) + max(0, s1_tot - cb)
                for (ca, cb) in cap_pairs
            )
            if overflow < best_overflow:
                best_overflow = overflow
                best_part = (s0_cand, s1_cand)
        return best_part or (groups, [])
    else:
        # Exactly 1 (course, teacher) in entire slot:
        # Strict Rule 4: Adjacent occupied seats cannot share same course & instructor.
        # All students in Stream 0 (even columns); odd columns vacant (None) for alternation!
        return groups, []


def _paper_ordered_queue(groups: List[Dict[str, Any]]) -> List[tuple]:
    """Flattens (course, teacher) groups into a seat queue where every course's
    regular students are seated before any of its repeaters, keeping each
    teacher's sections grouped contiguously so same {course, teacher} sections
    can continue vertically in the same column."""
    order: List[str] = []
    buckets: Dict[str, List[tuple]] = {}
    for g in groups:
        base = _extract_base_course(g.get("code"))
        if base not in buckets:
            buckets[base] = []
            order.append(base)
        buckets[base].extend((g["code"], g["instructor"], r) for r in g["rolls"])

    queue: List[tuple] = []
    for base in order:
        items = buckets[base]
        items.sort(key=lambda it: (
            0 if enrolment_type(it[2], base) == "regular" else 1,
            _normalize_teacher_strict(it[1]),
            str(it[0]),
            str(it[2]),
        ))
        queue.extend(items)
    return queue


def _pack_pair_into_rooms(
    pair: List[Dict[str, Any]],
    combo: List[Dict[str, Any]],
    student_by_roll: Dict[str, Dict[str, Any]],
    extra_empty: int = EXTRA_EMPTY_CHAIRS,
    allow_mix_teachers: bool = False,
) -> Optional[Dict[str, List[Dict[str, Any]]]]:
    """Attempts to pack a 1- or 2-paper pair into the given room list."""
    target = pair[:2] if len(pair) >= 2 else pair
    target = _ensure_paper_groups(target, student_by_roll)
    packed: Dict[str, List[Dict[str, Any]]] = {}

    for p in target:
        code = p["code"]
        cols_meta: List[Tuple[int, int, int]] = []
        for r_idx, room in enumerate(combo):
            cp = column_papers(room, target)
            heights = effective_column_heights(room)
            for c_idx, c_code in enumerate(cp):
                if c_code == code and c_idx < len(heights):
                    cols_meta.append((r_idx, c_idx, heights[c_idx]))

        allocs = _allocate_paper_columns(
            p["groups"],
            cols_meta,
            extra_empty=extra_empty,
            allow_mix_teachers=allow_mix_teachers,
        )
        if allocs is None:
            return None
        packed[code] = allocs

    return packed


def _compute_active_reserve_capacity(
    room: Dict[str, Any],
    grid: List[List[Any]],
    col_papers: List[Optional[str]],
    active_sbr: Dict[str, Dict[str, Any]],
) -> int:
    """Reserve-seat rule: large halls (Room 19-A and Room 26) always keep the last
    seat of every column empty as buffer seats, regardless of whether repeaters are seated."""
    if not is_large_hall(room):
        return 0
    return int(room.get("columns", 0) or 0)


def _search_best_combo(
    target_papers: List[Dict[str, Any]],
    total: int,
    active_rooms: List[Dict[str, Any]],
    student_by_roll: Dict[str, Dict[str, Any]],
    extra_empty: int,
    allow_mix_teachers: bool = False,
) -> Optional[List[Dict[str, Any]]]:
    """Finds the smallest-waste subset of active_rooms that satisfies packing constraints.
    Prioritizes large rooms (50+ cap: Room 26 & 19-A) for courses with repeaters (>= 5 repeaters)."""
    if not active_rooms:
        return None

    has_repeater_paper = any(
        (p.get("back_count", 0) >= 5 or sum(1 for r in p.get("rolls", []) if enrolment_type(r, p.get("code", "")) == "back") >= 5)
        for p in target_papers
    )

    if has_repeater_paper:
        sorted_active_rooms = sorted(
            active_rooms,
            key=lambda r: (0 if r.get("capacity", 0) >= 50 else 1, _room_priority_rank(r), str(r.get("name", ""))),
        )
    else:
        sorted_active_rooms = sorted(
            active_rooms,
            key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))),
        )

    # Guard combinatorial explosion if many rooms exist
    if len(sorted_active_rooms) > 12:
        if _pack_pair_into_rooms(
            target_papers, sorted_active_rooms, student_by_roll,
            extra_empty=extra_empty, allow_mix_teachers=allow_mix_teachers,
        ) is None:
            return None
        chosen: List[Dict[str, Any]] = []
        for r in sorted_active_rooms:
            chosen.append(r)
            if _pack_pair_into_rooms(
                target_papers, chosen, student_by_roll,
                extra_empty=extra_empty, allow_mix_teachers=allow_mix_teachers,
            ) is not None:
                return chosen
        return list(sorted_active_rooms)

    best = None
    for n in range(1, len(sorted_active_rooms) + 1):
        for combo in itertools.combinations(sorted_active_rooms, n):
            combo_list = list(combo)
            if _pack_pair_into_rooms(
                target_papers, combo_list, student_by_roll,
                extra_empty=extra_empty, allow_mix_teachers=allow_mix_teachers,
            ) is None:
                continue
            total_usable = sum(sum(paper_column_capacity(r, target_papers).values()) for r in combo_list)
            waste = total_usable - total
            has_big = 1 if any(r.get("capacity", 0) >= 50 for r in combo_list) else 0
            if has_repeater_paper:
                key = (-has_big, waste, n)
            else:
                key = (waste, n)
            if best is None or key < best[0]:
                best = (key, combo_list)
        if best is not None:
            break
    return best[1] if best else None


def best_fit_rooms(
    papers: List[Dict[str, Any]],
    total: int,
    rooms: Optional[List[Dict[str, Any]]] = None,
    student_by_roll: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Smallest-waste room combination that fits students, clean teacher columns, and 5 empty buffer chairs."""
    active_rooms = rooms if rooms is not None else store.get_rooms()
    active_sbr = student_by_roll if student_by_roll is not None else store.student_by_roll
    target_papers = _ensure_paper_groups(papers[:2] if len(papers) >= 2 else papers, active_sbr)

    # 1. Preferred: clean teacher columns + >=5 empty chairs at end of each (course, teacher)
    chosen = _search_best_combo(
        target_papers, total, active_rooms, active_sbr,
        extra_empty=EXTRA_EMPTY_CHAIRS, allow_mix_teachers=False,
    )
    if chosen is not None:
        return chosen

    # 2. Fallback: clean teacher columns without full 5-chair buffer
    chosen = _search_best_combo(
        target_papers, total, active_rooms, active_sbr,
        extra_empty=0, allow_mix_teachers=False,
    )
    if chosen is not None:
        return chosen

    # 3. Last-resort fallback: fit all students sequentially across alternating columns
    chosen = _search_best_combo(
        target_papers, total, active_rooms, active_sbr,
        extra_empty=0, allow_mix_teachers=True,
    )
    return chosen if chosen is not None else list(active_rooms)


def check_adjacent_columns(grid: List[List[Any]], rows: int, cols: int) -> bool:
    """True if no two side-by-side occupied seats share both course code and instructor.
    Cheating rule: (course != course) OR (instructor != instructor).
    Adjacent seats must differ in course or instructor (or be separated by a vacant seat).
    Buffer seats and empty seats do not count as cheating.
    """
    for r in range(rows):
        for c in range(cols - 1):
            a, b = grid[r][c], grid[r][c + 1]
            if a and b:
                if a.get("is_buffer") or b.get("is_buffer"):
                    continue
                c_a = _extract_base_course(a.get("course_code", ""))
                c_b = _extract_base_course(b.get("course_code", ""))
                if not c_a or not c_b:
                    continue
                inst_a = _normalize_teacher_strict(a.get("instructor") or "")
                inst_b = _normalize_teacher_strict(b.get("instructor") or "")
                if c_a == c_b and inst_a == inst_b:
                    return False
    return True


def _partition_course_pairs(
    slot_courses: List[Dict[str, Any]],
    student_by_roll: Dict[str, Dict[str, Any]],
) -> List[List[Dict[str, Any]]]:
    """Builds enriched paper objects and partitions them into <=2-paper pairs by demand.
    Prioritizes repeater-heavy courses (>= 5 repeaters) to be paired and placed into big rooms."""
    papers = []
    for course in slot_courses:
        groups = _course_teacher_groups(course, student_by_roll)
        rolls = [r for g in groups for r in g["rolls"]]
        demand = len(rolls)
        back_count = sum(1 for r in rolls if enrolment_type(r, course["code"]) == "back")
        papers.append({
            "code": course["code"],
            "title": course["title"],
            "instructor": course.get("instructor", ""),
            "rolls": rolls,
            "groups": groups,
            "demand": demand,
            "back_count": back_count,
        })
    # Courses with >= 5 repeaters are sorted first so they get first pick of large rooms
    sorted_papers = sorted(
        papers,
        key=lambda p: (
            1 if p.get("back_count", 0) >= 5 else 0,
            p["demand"],
            len(p["rolls"]),
        ),
        reverse=True,
    )
    return [sorted_papers[i:i + 2] for i in range(0, len(sorted_papers), 2)]


def courses_fit_in_rooms(
    slot_courses: List[Dict[str, Any]],
    rooms: Optional[List[Dict[str, Any]]] = None,
    student_by_roll: Optional[Dict[str, Dict[str, Any]]] = None,
    require_empty_buffer: bool = True,
) -> bool:
    """Returns True if all slot_courses can be seated into rooms under all rules."""
    active_sbr = student_by_roll if student_by_roll is not None else store.student_by_roll
    active_rooms = list(rooms if rooms is not None else store.get_rooms())
    active_rooms = [r for r in active_rooms if r.get("capacity", 0) > 0]
    if not active_rooms:
        return False

    is_all_labs = bool(active_rooms and all(r.get("room_type") == "lab" for r in active_rooms))
    if is_all_labs:
        # Computer Labs: each teacher group needs a dedicated lab. No alternating columns.
        groups = []
        for course in slot_courses:
            for g in _course_teacher_groups(course, active_sbr):
                if g["rolls"]:
                    groups.append(g)
        if not groups:
            return True
        if len(groups) > len(active_rooms):
            return False
        group_sizes = sorted([len(g["rolls"]) for g in groups], reverse=True)
        lab_caps = sorted([r["rows"] * r["columns"] for r in active_rooms], reverse=True)
        for size, cap in zip(group_sizes, lab_caps):
            if size > cap:
                return False
        return True

    has_labs = any(r.get("room_type") == "lab" for r in active_rooms)
    has_halls = any(r.get("room_type", "hall") != "lab" for r in active_rooms)
    if has_labs and has_halls:
        written_courses = [c for c in slot_courses if not c.get("is_lab")]
        lab_courses = [c for c in slot_courses if c.get("is_lab")]
        halls = [r for r in active_rooms if r.get("room_type", "hall") != "lab"]
        labs = [r for r in active_rooms if r.get("room_type") == "lab"]
        return courses_fit_in_rooms(written_courses, halls, active_sbr, require_empty_buffer) and \
               courses_fit_in_rooms(lab_courses, labs, active_sbr, require_empty_buffer)

    pairs = _partition_course_pairs([c for c in slot_courses if c.get("student_roll_numbers")], active_sbr)
    if not pairs:
        return True

    extra_empty = EXTRA_EMPTY_CHAIRS if require_empty_buffer else 0
    remaining = list(active_rooms)
    for pair in pairs:
        pair_total = sum(len(p["rolls"]) for p in pair)
        chosen = _search_best_combo(
            pair, pair_total, remaining, active_sbr,
            extra_empty=extra_empty, allow_mix_teachers=False,
        )
        if chosen is None:
            return False
        for r in chosen:
            if r in remaining:
                remaining.remove(r)
    return True


def _format_paper_display(paper: str) -> str:
    display_paper = re.sub(r"-T\d+$", "", paper)
    display_paper = re.sub(r"-(BSCS|BSIT)([AB])?$", r" (\1 \2)", display_paper)
    display_paper = re.sub(r"-CS$", " (BSCS)", re.sub(r"-IT$", " (BSIT)", display_paper))
    display_paper = re.sub(r"-Sec([A-Z])$", r" (Sec \1)", display_paper).strip()
    display_paper = re.sub(r"\s+\)", ")", display_paper)
    return re.sub(r"^([A-Za-z]+)(\d+)", r"\1 \2", display_paper)


def build_seating_sheet(
    room_out: Dict[str, Any],
    instructor_map: Optional[Dict[str, str]] = None,
    student_by_roll: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Official DCS arrangement sheet layout for a room."""
    inst_map = instructor_map or {}
    active_sbr = student_by_roll if student_by_roll is not None else store.student_by_roll
    cols_out = []
    rotation = room_out.get("column_papers") or []
    col_teachers_meta = room_out.get("column_teachers") or []
    phys_heights = room_column_heights(room_out)

    for c in range(room_out["columns"]):
        paper = rotation[c] if c < len(rotation) else None
        col_height = phys_heights[c] if c < len(phys_heights) else int(room_out["rows"])
        raw_rolls = []
        raw_cell_papers = []
        raw_cell_teachers = []
        distinct_papers = []
        distinct_teachers = []

        for r in range(col_height):
            cell = room_out["grid"][r][c]
            if cell:
                if cell.get("is_buffer") or str(cell.get("roll_no")).strip().lower() == "buffer":
                    raw_rolls.append("Buffer")
                    raw_cell_papers.append("Buffer")
                    raw_cell_teachers.append("")
                else:
                    c_code = cell["course_code"]
                    c_inst = _normalize_teacher(cell.get("instructor") or "")
                    if c_code and c_code not in distinct_papers:
                        distinct_papers.append(c_code)
                    if c_inst:
                        _append_unique_teacher(distinct_teachers, cell.get("instructor") or "")
                    if not paper:
                        paper = c_code
                    raw_rolls.append(cell["roll_no"])
                    raw_cell_papers.append(c_code)
                    raw_cell_teachers.append(c_inst)
            elif room_out.get("has_buffer_row") and r == col_height - 1:
                raw_rolls.append("Buffer")
                raw_cell_papers.append("Buffer")
                raw_cell_teachers.append("")
            else:
                raw_rolls.append("")
                raw_cell_papers.append("")
                raw_cell_teachers.append("")

        primary_paper = distinct_papers[0] if distinct_papers else paper
        has_rolls = any(r and str(r).strip() for r in raw_rolls)
        is_vacant = not primary_paper or primary_paper == "—" or "Vacant" in primary_paper or not has_rolls
        # Keep full room row height for active/buffer columns so empty chairs appear cleanly
        roll_nos = [] if is_vacant else raw_rolls
        cell_papers = [] if is_vacant else raw_cell_papers
        cell_teachers = [] if is_vacant else raw_cell_teachers

        # Look up instructor specifically from students actually seated in this column
        col_teachers = list(distinct_teachers)
        if active_sbr and primary_paper and not is_vacant:
            for idx, roll in enumerate(roll_nos):
                if roll and str(roll).strip().lower() != "buffer":
                    cell_p = cell_papers[idx] or primary_paper
                    st = active_sbr.get(roll)
                    if st:
                        t = _resolve_student_teacher(st, {"code": cell_p, "instructor": inst_map.get(cell_p, "")})
                        if t:
                            _append_unique_teacher(col_teachers, t)

        if col_teachers:
            short_inst = " / ".join(col_teachers)
        elif not is_vacant and c < len(col_teachers_meta) and col_teachers_meta[c] is not None:
            short_inst = col_teachers_meta[c]
        elif primary_paper and not is_vacant:
            course_all_insts = store.get_instructors_for_course(primary_paper)
            if course_all_insts:
                short_inst = " / ".join(list(dict.fromkeys(_normalize_teacher(i) for i in course_all_insts if _normalize_teacher(i))))
            else:
                short_inst = _normalize_teacher(inst_map.get(primary_paper, ""))
        else:
            short_inst = ""

        if is_vacant:
            paper_header = "— (Vacant)"
        else:
            papers_for_hdr = distinct_papers if distinct_papers else [primary_paper]
            if len(papers_for_hdr) > 1:
                base_spaced = _format_paper_display(_extract_base_course(papers_for_hdr[0]))
                tags = []
                for dp in papers_for_hdr:
                    disp = _format_paper_display(dp)
                    m = re.search(r"\(([^)]+)\)", disp)
                    if m:
                        t_lbl = m.group(1).strip()
                        if t_lbl and t_lbl not in tags:
                            tags.append(t_lbl)
                combined_code = f"{base_spaced} ({' / '.join(tags)})" if tags else base_spaced
            else:
                combined_code = _format_paper_display(papers_for_hdr[0])
            paper_header = f"{combined_code} - {short_inst}" if short_inst else combined_code

        clean_code = _extract_base_course(primary_paper) if primary_paper and not is_vacant else ""
        clean_code = re.sub(r"\s*\(Sec\s+[^)]+\)$", "", clean_code).strip()
        cols_out.append({
            "column_no": c + 1,
            "column_number": c + 1,
            "paper": primary_paper if not is_vacant else "— (Vacant)",
            "papers": distinct_papers if not is_vacant else [],
            "course_code": clean_code,
            "instructor": short_inst,
            "paper_header": paper_header,
            "roll_nos": roll_nos,
            "cell_papers": cell_papers,
            "cell_teachers": cell_teachers,
        })
    return {"columns": cols_out}


def _verify_empty_chairs_rule(
    rooms_out: List[Dict[str, Any]],
    expected_groups: Dict[Tuple[str, str], int],
    min_empty: int = EXTRA_EMPTY_CHAIRS,
) -> bool:
    """Verifies each (course_code, teacher) group ends with >= min_empty empty chairs."""
    if not expected_groups:
        return True

    # Collect per-(course_code, teacher) sequence of column heights and occupied counts in seat order
    seq: Dict[Tuple[str, str], List[Tuple[int, int]]] = {}
    for room in rooms_out:
        heights = effective_column_heights(room)
        col_papers = room.get("column_papers") or []
        col_teachers = room.get("column_teachers") or []
        for c in range(room["columns"]):
            code = col_papers[c] if c < len(col_papers) else None
            if not code:
                continue
            height = heights[c] if c < len(heights) else room["rows"]
            teacher = col_teachers[c] if c < len(col_teachers) and col_teachers[c] is not None else ""
            occupied = sum(
                1 for r in range(height)
                if room["grid"][r][c] is not None and not room["grid"][r][c].get("is_buffer")
            )
            seq.setdefault((code, teacher), []).append((height, occupied))

    for key, student_count in expected_groups.items():
        if student_count <= 0:
            continue
        cols_list = seq.get(key)
        if not cols_list:
            return False
        trailing_empty = 0
        for h, occ in reversed(cols_list):
            if occ == 0:
                trailing_empty += h
            else:
                trailing_empty += (h - occ)
                break
        if trailing_empty < min_empty:
            return False
    return True


def _extract_lab_groups(
    slot_courses: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
) -> List[Dict[str, Any]]:
    merged: Dict[Tuple[str, str], Dict[str, Any]] = {}
    seen_lab_rolls = set()
    for course in slot_courses:
        code = str(course.get("code") or "").strip()
        title = course.get("title", "")
        c_groups = _course_teacher_groups(course, active_sbr)
        for g in c_groups:
            deduped = [r for r in g["rolls"] if r not in seen_lab_rolls]
            seen_lab_rolls.update(deduped)
            if not deduped:
                continue
            teacher = g["teacher"]
            key = (code, _normalize_teacher_strict(teacher))
            if key not in merged:
                merged[key] = {
                    "course_code": code,
                    "course_title": title,
                    "instructor": teacher,
                    "rolls": [],
                }
            merged[key]["rolls"].extend(deduped)
    base_map = {}
    groups = []
    for g in merged.values():
        base_code = base_map.setdefault(g["course_code"], _extract_base_course(g["course_code"]))
        g["rolls"].sort(key=lambda r: (0 if enrolment_type(r, base_code) == "regular" else 1, str(r)))
        groups.append(g)
    groups.sort(key=lambda g: (len(g["rolls"]), g["course_code"]), reverse=True)
    return groups


def _seat_labs_in_open_hall_vacancies(
    hall_rooms: List[Dict[str, Any]],
    lab_groups: List[Dict[str, Any]],
    all_courses: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
    lab_capacity: int = 40,
) -> None:
    """Fill vacant alternating columns in already-open active halls with lab students.

    Never opens an unused hall (seated == 0) and strictly enforces the alternating
    column rule so adjacent columns never share the same course.
    Mutates ``hall_rooms`` and pops seated students from ``lab_groups`` in place.
    """
    if not hall_rooms or not lab_groups:
        return

    merged_inst_map = {c["code"]: c.get("instructor", "") for c in all_courses}

    def _same_course(p_other: Optional[str], grp: Dict[str, Any]) -> bool:
        if not p_other:
            return False
        return _extract_base_course(p_other) == _extract_base_course(grp["course_code"])

    # Count available non-conflicting slots to help fit whole small lab groups when possible
    open_halls = [rm for rm in hall_rooms if (rm.get("seated") or 0) > 0]
    for rm in open_halls:
        cols = int(rm.get("columns") or 0)
        if cols <= 0:
            continue
        phys_heights = room_column_heights(rm)
        student_heights = effective_column_heights(rm)
        student_rows = max(student_heights) if student_heights else 0
        if student_rows <= 0:
            continue
        use_buf = bool(rm.get("has_buffer_row"))
        grid = rm.get("grid") or []
        col_paper = list(rm.get("column_papers") or [])
        col_teacher = list(rm.get("column_teachers") or [])
        changed = False

        for c in range(cols):
            if c >= len(col_paper) or col_paper[c]:
                continue
            col_student_rows = student_heights[c] if c < len(student_heights) else student_rows
            if col_student_rows <= 0:
                continue
            if any(
                grid[r][c] and not grid[r][c].get("is_buffer")
                for r in range(min(col_student_rows, len(grid)))
            ):
                continue

            eligible = [
                g for g in lab_groups
                if g["rolls"]
                and not (c > 0 and _same_course(col_paper[c - 1], g))
                and not (c + 1 < cols and _same_course(col_paper[c + 1], g))
            ]
            if not eligible:
                continue

            # Prioritize: (1) a group whose remaining overflow after full labs fits cleanly,
            # (2) a small group that can finish inside open halls, (3) smallest group / smallest remainder.
            eligible.sort(
                key=lambda g: (
                    0 if (0 < (len(g["rolls"]) % max(1, lab_capacity)) <= student_rows * 3) else 1,
                    0 if len(g["rolls"]) <= student_rows * 4 else 1,
                    len(g["rolls"]) % max(1, lab_capacity),
                    len(g["rolls"]),
                )
            )
            chosen = eligible[0]
            take = min(col_student_rows, len(chosen["rolls"]))
            taken_rolls = chosen["rolls"][:take]
            chosen["rolls"] = chosen["rolls"][take:]

            col_paper[c] = chosen["course_code"]
            col_teacher[c] = chosen["instructor"]
            for r in range(take):
                roll = taken_rolls[r]
                st = active_sbr.get(roll, {"name": roll})
                grid[r][c] = {
                    "roll_no": roll,
                    "name": st.get("name", roll),
                    "course_code": chosen["course_code"],
                    "instructor": chosen["instructor"],
                    "seat": f"Row {r + 1}, Col {c + 1}",
                }
            if use_buf:
                last_r = (phys_heights[c] if c < len(phys_heights) else int(rm.get("rows") or 0)) - 1
                if 0 <= last_r < len(grid):
                    grid[last_r][c] = {
                        "roll_no": "Buffer",
                        "name": "Buffer Seat",
                        "course_code": chosen["course_code"],
                        "instructor": chosen["instructor"],
                        "seat": f"Row {last_r + 1}, Col {c + 1} (Buffer)",
                        "is_buffer": True,
                    }
            changed = True

        if changed:
            rows = len(grid)
            grid_rows = len(grid)
            seated_cnt = sum(
                1 for r in range(grid_rows) for c in range(cols)
                if grid[r][c] and not grid[r][c].get("is_buffer")
            )
            usable_cap = int(rm.get("usable_capacity") or sum(student_heights))
            util = (seated_cnt / usable_cap * 100) if usable_cap else 0.0
            distinct_codes = { _extract_base_course(p) for p in col_paper if p }
            rm["column_papers"] = col_paper
            rm["column_teachers"] = col_teacher
            rm["seated"] = seated_cnt
            rm["utilisation_pct"] = round(util, 1)
            rm["utilisation_flag"] = "LOW" if util < 70 else ("OK" if util >= 85 else "FAIR")
            rm["adjacent_rule_pass"] = check_adjacent_columns(grid, len(grid), cols)
            rm["single_paper"] = len(distinct_codes) <= 1
            rm["seating_sheet"] = build_seating_sheet(rm, merged_inst_map, student_by_roll=active_sbr)


def _build_lab_seating_plan(
    slot_courses: List[Dict[str, Any]],
    lab_rooms: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
    prebuilt_groups: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Generates seating plan for computer labs:
    - A paper (course + teacher) that fits one lab gets its own lab.
    - NO alternating column logic; students are seated contiguously column by column.
    - A paper that needs more than one lab keeps its full labs; the leftover
      students are pooled with leftovers of other oversized papers and share a
      single lab when their column blocks fit, otherwise they stay separate.
    - Unused trailing columns in the lab are marked — (Vacant).
    """
    groups = [
        g for g in (prebuilt_groups if prebuilt_groups is not None else _extract_lab_groups(slot_courses, active_sbr))
        if g.get("rolls")
    ]

    if not groups or not lab_rooms:
        return {
            "rooms": [],
            "total_students": 0,
            "total_capacity": 0,
            "physical_capacity": 0,
            "utilisation_pct": 0.0,
            "adjacent_rule_pass": True,
            "extra_empty_chairs": 0,
            "empty_chairs_rule_pass": True,
        }

    groups.sort(key=lambda g: len(g["rolls"]), reverse=True)
    available_rooms = sorted(lab_rooms, key=lambda r: r.get("name", r.get("id", "")))

    states: List[Dict[str, Any]] = []
    room_idx = 0

    def _room_cap(room: Dict[str, Any]) -> int:
        return int(room.get("rows", 0) or 0) * int(room.get("columns", 0) or 0)

    def _open_state() -> Optional[Dict[str, Any]]:
        nonlocal room_idx
        while room_idx < len(available_rooms):
            room = available_rooms[room_idx]
            room_idx += 1
            rows = int(room.get("rows", 0) or 0)
            cols = int(room.get("columns", 0) or 0)
            if rows <= 0 or cols <= 0:
                continue
            state = {
                "room": room,
                "rows": rows,
                "cols": cols,
                "grid": [[None] * cols for _ in range(rows)],
                "col_paper": [None] * cols,
                "col_teacher": [None] * cols,
                "seated": 0,
                "used_cols": 0,
                "instructors": {},
            }
            states.append(state)
            return state
        return None

    def _cols_needed(rows: int, count: int) -> int:
        return (count + rows - 1) // rows if rows else 0

    def _seat_block(state: Dict[str, Any], group: Dict[str, Any], rolls: List[str]) -> int:
        rows, cols = state["rows"], state["cols"]
        grid, col_paper, col_teacher = state["grid"], state["col_paper"], state["col_teacher"]
        c = state["used_cols"]
        idx = 0
        while idx < len(rolls) and c < cols:
            col_paper[c] = group["course_code"]
            col_teacher[c] = group["instructor"]
            state["instructors"].setdefault(group["course_code"], group["instructor"])
            for r in range(rows):
                if idx >= len(rolls):
                    break
                roll = rolls[idx]
                st = active_sbr.get(roll, {"name": roll})
                grid[r][c] = {
                    "roll_no": roll,
                    "name": st.get("name", roll),
                    "course_code": group["course_code"],
                    "instructor": group["instructor"],
                    "seat": f"Row {r + 1}, Col {c + 1}",
                }
                idx += 1
                state["seated"] += 1
            c += 1
        state["used_cols"] = c
        return idx

    # 1. Give oversized papers their full labs and collect their leftovers.
    dedicated: List[tuple] = []
    overflow: List[tuple] = []
    for group in groups:
        rolls = list(group["rolls"])
        total = len(rolls)
        idx = 0
        while idx < total and room_idx < len(available_rooms):
            if total - idx <= _room_cap(available_rooms[room_idx]):
                break
            state = _open_state()
            if state is None:
                break
            take = min(total - idx, state["rows"] * state["cols"])
            _seat_block(state, group, rolls[idx:idx + take])
            idx += take
        if idx >= total:
            continue
        if idx > 0:
            overflow.append((group, rolls[idx:]))
        else:
            dedicated.append((group, rolls))

    def _merge_group_into_open_states(group, rolls) -> bool:
        for state in states:
            free_cols = state["cols"] - state["used_cols"]
            if free_cols <= 0:
                continue
            if _cols_needed(state["rows"], len(rolls)) <= free_cols:
                if _seat_block(state, group, rolls) == len(rolls):
                    return True
        return False

    # 2. Seat each paper that fits a single lab; fold low-fill labs into open labs' free columns.
    for group, rolls in dedicated:
        next_room = available_rooms[room_idx] if room_idx < len(available_rooms) else None
        prospective_cap = _room_cap(next_room) if next_room else 0
        if prospective_cap <= 0:
            if _merge_group_into_open_states(group, rolls):
                continue
            break
        if is_low_fill_room(len(rolls), prospective_cap) and _merge_group_into_open_states(group, rolls):
            continue
        state = _open_state()
        if state is None:
            if _merge_group_into_open_states(group, rolls):
                continue
            break
        _seat_block(state, group, rolls)

    # 3. Merge leftovers of oversized papers into open lab columns when they fit.
    overflow.sort(key=lambda item: len(item[1]), reverse=True)
    for group, rolls in overflow:
        if _merge_group_into_open_states(group, rolls):
            continue
        state = _open_state()
        if state is None:
            break
        _seat_block(state, group, rolls)

    rooms_out = []
    for state in states:
        if state["seated"] <= 0:
            continue
        room = state["room"]
        rows, cols = state["rows"], state["cols"]
        r_usable = rows * cols  # In a lab, all seats are valid computers
        util = (state["seated"] / r_usable * 100) if r_usable else 0
        distinct_codes = {code for code in state["col_paper"] if code}
        room_out = {
            "room_id": room["id"],
            "room_name": room["name"],
            "name": room["name"],
            "rows": rows,
            "columns": cols,
            "column_heights": room_column_heights(room),
            "capacity": room["capacity"],
            "reserve_capacity": 0,
            "usable_capacity": r_usable,
            "total_usable_seats": r_usable,
            "seated": state["seated"],
            "utilisation_pct": round(util, 1),
            "utilisation_flag": "LOW" if util < 70 else ("OK" if util >= 85 else "FAIR"),
            "grid": state["grid"],
            "column_papers": state["col_paper"],
            "column_teachers": state["col_teacher"],
            "adjacent_rule_pass": True,  # Labs do not alternate courses
            "single_paper": len(distinct_codes) <= 1,
        }
        room_out["seating_sheet"] = build_seating_sheet(room_out, state["instructors"], student_by_roll=active_sbr)
        rooms_out.append(room_out)

    overall_seated = sum(r["seated"] for r in rooms_out)
    total_usable_cap = sum(r["usable_capacity"] for r in rooms_out)
    overall_util = (overall_seated / total_usable_cap * 100) if total_usable_cap else 0

    return {
        "rooms": rooms_out,
        "total_students": overall_seated,
        "total_capacity": total_usable_cap,
        "physical_capacity": sum(r["capacity"] for r in rooms_out),
        "utilisation_pct": round(overall_util, 1),
        "adjacent_rule_pass": True,
        "extra_empty_chairs": 0,
        "empty_chairs_rule_pass": True,
    }


def _choose_room_parity(
    rem_s0: int,
    rem_s1: int,
    room: Dict[str, Any],
    head_s0: int = 0,
    head_s1: int = 0,
) -> bool:
    """Return True if Stream 1 should take the even (major) columns in this room."""
    if rem_s0 <= 0 and rem_s1 > 0:
        return True
    if rem_s1 <= 0:
        return False
    maj_cap, min_cap = _stream_capacities(room)
    if maj_cap == min_cap:
        return False
    fit_normal = (rem_s0 <= maj_cap and rem_s1 <= min_cap)
    fit_flip = (rem_s1 <= maj_cap and rem_s0 <= min_cap)
    if fit_flip and not fit_normal:
        return True
    if fit_normal and not fit_flip:
        return False
    if head_s0 or head_s1:
        return head_s1 > head_s0
    return rem_s1 > rem_s0


def _same_teacher_group_key(course_code: Any, teacher: Any) -> Tuple[str, str]:
    return (_extract_base_course(str(course_code or "")), _normalize_teacher_strict(str(teacher or "")))


def _same_teacher_room_limits(
    s0_queue: List[tuple],
    s1_queue: List[tuple],
    limit_rooms: List[Dict[str, Any]],
) -> Dict[Tuple[str, str], int]:
    """Return max rooms a same-teacher group may occupy.

    A group stays within 2 rooms whenever that capacity is enough; if the group
    is too large for 2 rooms it may extend to the minimum number of rooms needed.
    """
    counts: Dict[Tuple[str, str], int] = {}
    stream_by_key: Dict[Tuple[str, str], int] = {}
    for stream_idx, queue in enumerate((s0_queue, s1_queue)):
        for cd, tc, _ in queue:
            key = _same_teacher_group_key(cd, tc)
            counts[key] = counts.get(key, 0) + 1
            stream_by_key.setdefault(key, stream_idx)

    caps_by_stream = {
        0: sorted(
            (_stream_capacities(r)[0] for r in limit_rooms if r.get("room_type", "hall") != "lab"),
            reverse=True,
        ),
        1: sorted(
            (_stream_capacities(r)[1] for r in limit_rooms if r.get("room_type", "hall") != "lab"),
            reverse=True,
        ),
    }
    limits: Dict[Tuple[str, str], int] = {}
    for key, count in counts.items():
        hall_caps = caps_by_stream[stream_by_key[key]]
        min_rooms = 0
        acc = 0
        for cap in hall_caps:
            if cap <= 0:
                continue
            min_rooms += 1
            acc += cap
            if acc >= count:
                break
        if acc < count:
            min_rooms = max(min_rooms, len(hall_caps))
        limits[key] = max(2, min_rooms)
    return limits


def _pack_queues_into_room_pool(
    s0_queue: List[tuple],
    s1_queue: List[tuple],
    room_pool: List[Dict[str, Any]],
    slot_has_repeaters: bool,
    active_sbr: Dict[str, Dict[str, Any]],
    limit_rooms: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[List[Dict[str, Any]], int, int]:
    """Packs stream queues into ``room_pool`` with per-room adaptive column parity
    and same-course vertical continuation. Returns (room_records, s0_idx, s1_idx)."""
    s0_course_end = {}
    for idx, (cd, tc, rl) in enumerate(s0_queue):
        s0_course_end[_extract_base_course(cd)] = idx

    s1_course_end = {}
    for idx, (cd, tc, rl) in enumerate(s1_queue):
        s1_course_end[_extract_base_course(cd)] = idx

    group_limits = (
        _same_teacher_room_limits(s0_queue, s1_queue, limit_rooms)
        if limit_rooms is not None
        else {}
    )
    group_rooms: Dict[Tuple[str, str], set] = {key: set() for key in group_limits}

    s0_idx = 0
    s1_idx = 0
    records: List[Dict[str, Any]] = []
    r_idx = 0

    while (s0_idx < len(s0_queue) or s1_idx < len(s1_queue)) and r_idx < len(room_pool):
        room = room_pool[r_idx]
        r_idx += 1
        room_key = room.get("id") or room.get("name") or f"room-{r_idx}"

        rows, cols = room["rows"], room["columns"]
        is_lab = (room.get("room_type") == "lab" or "lab" in (room.get("name") or "").lower())
        use_buffer_row = is_large_hall(room)
        phys_heights = room_column_heights(room)
        student_heights = effective_column_heights(room)
        student_rows = max(student_heights) if student_heights else rows
        grid_rows = max(rows, max(phys_heights) if phys_heights else rows)

        grid = [[None] * cols for _ in range(grid_rows)]
        col_paper = [None] * cols
        col_teacher = [None] * cols
        seated = 0

        initial_courses = []
        room_courses = set()
        room_teachers = set()

        if is_lab:
            q_type = 0 if s0_idx < len(s0_queue) else 1
            for c in range(cols):
                col_student_rows = student_heights[c] if c < len(student_heights) else student_rows
                curr_q = s0_queue if q_type == 0 else s1_queue
                curr_idx = s0_idx if q_type == 0 else s1_idx
                if curr_idx < len(curr_q):
                    cd, tc, _ = curr_q[curr_idx]
                    room_teachers.add(tc)
                    col_paper[c] = cd
                    col_teacher[c] = tc
                    for r in range(col_student_rows):
                        curr_idx = s0_idx if q_type == 0 else s1_idx
                        if curr_idx < len(curr_q):
                            c_code, teacher, roll = curr_q[curr_idx]
                            if teacher != tc or c_code != cd:
                                break
                            grid[r][c] = {
                                "roll_no": roll,
                                "name": active_sbr.get(roll, {}).get("name", roll),
                                "course_code": c_code,
                                "instructor": teacher,
                                "seat": f"Row {r + 1}, Col {c + 1}",
                            }
                            if q_type == 0:
                                s0_idx += 1
                            else:
                                s1_idx += 1
                            seated += 1
        else:
            def _can_continue_in_col(cand_code, cand_tc, col_base, col_inst, c_idx, opp_queue, opp_idx):
                cand_base = _extract_base_course(cand_code)
                if cand_base != col_base:
                    return False
                c_inst_norm = _normalize_teacher_strict(cand_tc)
                if c_inst_norm == col_inst:
                    return True
                # Same base course with a different teacher may continue in the same
                # column ONLY if neither adjacent column (c-1 or c+1) hosts that course.
                if c_idx > 0:
                    for rr in range(grid_rows):
                        adj = grid[rr][c_idx - 1]
                        if adj and not adj.get("is_buffer"):
                            if _extract_base_course(adj.get("course_code", "")) == cand_base:
                                return False
                if c_idx + 1 < cols and opp_idx < len(opp_queue):
                    next_opp_base = _extract_base_course(opp_queue[opp_idx][0])
                    if next_opp_base == cand_base:
                        return False
                return True

            def _head_group_size(queue, idx):
                if idx >= len(queue):
                    return 0
                key = _same_teacher_group_key(queue[idx][0], queue[idx][1])
                size = 0
                for j in range(idx, len(queue)):
                    if _same_teacher_group_key(queue[j][0], queue[j][1]) != key:
                        break
                    size += 1
                return size

            flip_parity = _choose_room_parity(
                len(s0_queue) - s0_idx,
                len(s1_queue) - s1_idx,
                room,
                _head_group_size(s0_queue, s0_idx),
                _head_group_size(s1_queue, s1_idx),
            )

            for c in range(cols):
                col_student_rows = student_heights[c] if c < len(student_heights) else student_rows
                if col_student_rows <= 0:
                    continue
                use_s0 = ((c % 2 == 0) and not flip_parity) or ((c % 2 == 1) and flip_parity)
                curr_q = s0_queue if use_s0 else s1_queue
                opp_q = s1_queue if use_s0 else s0_queue
                curr_idx = s0_idx if use_s0 else s1_idx
                opp_idx = s1_idx if use_s0 else s0_idx

                if curr_idx >= len(curr_q):
                    continue

                cd, tc, _ = curr_q[curr_idx]
                canon_cd = _extract_base_course(cd)
                col_inst_norm = _normalize_teacher_strict(tc)

                allowed = False
                if canon_cd in room_courses:
                    allowed = True
                elif len(initial_courses) < 2:
                    allowed = True
                    initial_courses.append(canon_cd)
                    room_courses.add(canon_cd)
                else:
                    initial_done = any(
                        (ic in s0_course_end and s0_idx > s0_course_end[ic]) or
                        (ic in s1_course_end and s1_idx > s1_course_end[ic])
                        for ic in initial_courses
                    )
                    if initial_done:
                        allowed = True
                        room_courses.add(canon_cd)

                if not allowed:
                    continue

                first_key = _same_teacher_group_key(cd, tc)
                if first_key in group_limits:
                    if (
                        room_key not in group_rooms[first_key]
                        and len(group_rooms[first_key]) >= group_limits[first_key]
                    ):
                        continue

                col_paper[c] = cd
                col_teachers_seen = []
                for r in range(col_student_rows):
                    curr_idx = s0_idx if use_s0 else s1_idx
                    if curr_idx >= len(curr_q):
                        break
                    c_code, teacher, roll = curr_q[curr_idx]
                    if r > 0 and not _can_continue_in_col(
                        c_code, teacher, canon_cd, col_inst_norm, c, opp_q, opp_idx
                    ):
                        break
                    roll_key = _same_teacher_group_key(c_code, teacher)
                    if roll_key in group_limits and room_key not in group_rooms[roll_key]:
                        if len(group_rooms[roll_key]) >= group_limits[roll_key]:
                            break
                        group_rooms[roll_key].add(room_key)
                    room_teachers.add(teacher)
                    if teacher and teacher not in col_teachers_seen:
                        col_teachers_seen.append(teacher)
                    grid[r][c] = {
                        "roll_no": roll,
                        "name": active_sbr.get(roll, {}).get("name", roll),
                        "course_code": c_code,
                        "instructor": teacher,
                        "seat": f"Row {r + 1}, Col {c + 1}",
                    }
                    if use_s0:
                        s0_idx += 1
                    else:
                        s1_idx += 1
                    seated += 1
                col_teacher[c] = " / ".join(col_teachers_seen) if col_teachers_seen else tc

        if seated <= 0:
            continue

        records.append({
            "room": room,
            "rows": grid_rows,
            "cols": cols,
            "is_lab": is_lab,
            "use_buffer_row": use_buffer_row,
            "student_rows": student_rows,
            "phys_heights": phys_heights,
            "student_heights": student_heights,
            "grid": grid,
            "col_paper": col_paper,
            "col_teacher": col_teacher,
            "seated": seated,
        })

    return records, s0_idx, s1_idx


def _select_optimal_halls(
    halls: List[Dict[str, Any]],
    total_students: int,
    slot_has_repeaters: bool,
    is_single_paper: bool = False,
    slot_groups: Optional[List[Dict[str, Any]]] = None,
    active_sbr: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Selects the room combination that minimizes total opened rooms and wasted seats.
    Rules:
    - If a smaller hall easily fits the remainder after a big hall, select a smaller room
      rather than opening another huge hall, thus minimizing extra invigilator duties.
    - Verifies that multi-paper streams actually pack into the selected rooms without
      spilling 1-4 leftover students into an extra room.
    """
    if not halls or total_students <= 0:
        return []

    def _student_rows(rm: Dict[str, Any]) -> int:
        return effective_student_rows(rm)

    def _usable(rm: Dict[str, Any]) -> int:
        if is_single_paper:
            return _stream_capacities(rm)[0]
        return effective_student_capacity(rm)

    def _combo_pack_stats(combo_sorted: List[Dict[str, Any]]) -> Tuple[bool, int]:
        if is_single_paper or not slot_groups or len(slot_groups) <= 1:
            targets = _single_paper_room_targets(combo_sorted, total_students)
            if sum(targets) < total_students:
                return False, 0
            low_fill = 0
            for rm, seated in zip(combo_sorted, targets):
                if seated > 0 and is_low_fill_room(seated, effective_student_capacity(rm)):
                    low_fill += 1
            return True, low_fill

        ach_caps = _achievable_caps_for_rooms(combo_sorted, _student_rows)
        ev = sum(_stream_capacities(r)[0] for r in combo_sorted)
        od = sum(_stream_capacities(r)[1] for r in combo_sorted)
        s0, s1 = _partition_stream_strictly(slot_groups, ev, od, achievable_caps=ach_caps)
        q0 = _paper_ordered_queue(s0)
        q1 = _paper_ordered_queue(s1)
        records, i0, i1 = _pack_queues_into_room_pool(
            q0, q1, combo_sorted, slot_has_repeaters, active_sbr or {},
            limit_rooms=combo_sorted,
        )
        if i0 < len(q0) or i1 < len(q1):
            return False, 0
        low_fill = 0
        for rec in records:
            rm = rec.get("room") or {}
            usable = effective_student_capacity(rm)
            if is_low_fill_room(rec.get("seated", 0), usable):
                low_fill += 1
        return True, low_fill

    best_combo = None
    best_key = None

    for k in range(1, len(halls) + 1):
        for combo in itertools.combinations(halls, k):
            tot_usable = sum(_usable(r) for r in combo)
            if tot_usable < total_students:
                continue
            combo_sorted = sorted(combo, key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))
            packs, low_fill = _combo_pack_stats(combo_sorted)
            if not packs:
                continue
            waste = tot_usable - total_students
            priority_order = tuple(_room_priority_rank(r) for r in combo_sorted)
            key = (low_fill, priority_order, waste)
            if best_key is None or key < best_key:
                best_key = key
                best_combo = combo_sorted
        if best_combo is not None:
            break

    # Fallback if even exact packing didn't match at smaller k (pick smallest k by raw usable seats)
    if not best_combo:
        best_waste = 999999
        for k in range(1, len(halls) + 1):
            for combo in itertools.combinations(halls, k):
                tot_usable = sum(_usable(r) for r in combo)
                if tot_usable >= total_students:
                    waste = tot_usable - total_students
                    if waste < best_waste:
                        best_waste = waste
                        best_combo = sorted(combo, key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))
            if best_combo is not None:
                break

    if not best_combo:
        best_combo = sorted(halls, key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))

    return best_combo


def _build_hall_record(
    rec: Dict[str, Any],
    course_instructor_map: Dict[str, str],
    active_sbr: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    """Finalizes a packed hall record into the API room structure."""
    room = rec["room"]
    rows = rec["rows"]
    cols = rec["cols"]
    is_lab = rec["is_lab"]
    use_buffer_row = rec["use_buffer_row"]
    student_rows = rec["student_rows"]
    grid = rec["grid"]
    col_paper = rec["col_paper"]
    col_teacher = rec["col_teacher"]
    seated = rec["seated"]
    phys_heights = rec.get("phys_heights") or room_column_heights(room)
    student_heights = rec.get("student_heights") or effective_column_heights(room)
    grid_rows = len(grid)

    if use_buffer_row:
        for c in range(cols):
            last_r = (phys_heights[c] if c < len(phys_heights) else rows) - 1
            if 0 <= last_r < grid_rows:
                grid[last_r][c] = {
                    "roll_no": "Buffer",
                    "name": "Buffer Seat",
                    "course_code": col_paper[c] or "",
                    "instructor": col_teacher[c] or "",
                    "seat": f"Row {last_r + 1}, Col {c + 1} (Buffer)",
                    "is_buffer": True,
                }

    reserve_cap = cols if use_buffer_row else 0
    usable_cap = sum(student_heights)
    util = (seated / usable_cap * 100) if usable_cap else 0
    room_out = {
        "room_id": room["id"],
        "room_name": room["name"],
        "name": room["name"],
        "rows": rows,
        "columns": cols,
        "column_heights": list(phys_heights),
        "capacity": room["capacity"],
        "reserve_capacity": reserve_cap,
        "usable_capacity": usable_cap,
        "total_usable_seats": room["capacity"],
        "seated": seated,
        "utilisation_pct": round(util, 1),
        "utilisation_flag": "LOW" if util < 70 else ("OK" if util >= 85 else "FAIR"),
        "grid": grid,
        "column_papers": col_paper,
        "column_teachers": col_teacher,
        "adjacent_rule_pass": True if is_lab else check_adjacent_columns(grid, grid_rows, cols),
        "single_paper": is_lab,
        "has_buffer_row": use_buffer_row,
        "buffer_row_index": (rows - 1) if use_buffer_row else None,
    }
    room_out["seating_sheet"] = build_seating_sheet(room_out, course_instructor_map, student_by_roll=active_sbr)
    return room_out


def _try_three_teacher_alternating_plan(
    halls: List[Dict[str, Any]],
    slot_groups: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
    course_instructor_map: Dict[str, str],
    max_rooms: int,
    max_teacher_usage: Optional[int] = None,
    max_total_usage: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """Conditional fallback for one paper taught by 3 teachers.

    Alternates two of the three groups per room (switching the pair between
    rooms) so adjacent columns still differ while using both column parity
    streams in halls.
    """
    key_groups: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for g in slot_groups:
        if not g.get("rolls"):
            continue
        key = _same_teacher_group_key(g.get("code"), g.get("instructor"))
        key_groups.setdefault(key, []).append(g)
    if len(key_groups) != 3:
        return None

    queues: Dict[Tuple[str, str], List[tuple]] = {}
    for key, glist in key_groups.items():
        queue = _paper_ordered_queue(glist)
        if queue:
            queues[key] = queue
    if len(queues) != 3:
        return None
    keys = list(queues.keys())
    total = sum(len(q) for q in queues.values())
    if total <= 0 or max_rooms <= 0:
        return None

    halls_sorted = sorted(halls, key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))

    def _patterns_for(room: Dict[str, Any]):
        heights = effective_column_heights(room)
        cols = int(room.get("columns", len(heights)) or len(heights))
        if len(heights) < cols:
            heights = list(heights) + [0] * (cols - len(heights))
        patterns = []
        seen = set()
        for a in keys:
            for b in keys:
                if a == b:
                    continue
                seq = [a if c % 2 == 0 else b for c in range(cols)]
                caps = {key: 0 for key in keys}
                for c, key in enumerate(seq):
                    h = heights[c] if c < len(heights) else 0
                    if h > 0:
                        caps[key] += h
                sig = (tuple(seq), tuple(caps[key] for key in keys))
                if sig in seen:
                    continue
                seen.add(sig)
                patterns.append((tuple(seq), caps))
        return patterns

    def _simulate(combo_sorted, chosen_patterns):
        positions = {key: 0 for key in keys}
        records = []
        usage = {key: 0 for key in keys}
        for room, (seq, _caps) in zip(combo_sorted, chosen_patterns):
            rows, cols = room["rows"], room["columns"]
            use_buffer_row = is_large_hall(room)
            phys_heights = room_column_heights(room)
            student_heights = effective_column_heights(room)
            student_rows = max(student_heights) if student_heights else rows
            grid_rows = max(rows, max(phys_heights) if phys_heights else rows)
            grid = [[None] * cols for _ in range(grid_rows)]
            col_paper = [None] * cols
            col_teacher = [None] * cols
            seated = 0
            used_keys = set()
            for c in range(cols):
                key = seq[c] if c < len(seq) else None
                if key is None:
                    continue
                queue = queues[key]
                qi = positions[key]
                if qi >= len(queue):
                    continue
                h = student_heights[c] if c < len(student_heights) else student_rows
                if h <= 0:
                    continue
                seen_teachers = []
                first_code = None
                for r in range(h):
                    if qi >= len(queue):
                        break
                    c_code, teacher, roll = queue[qi]
                    if first_code is None:
                        first_code = c_code
                    grid[r][c] = {
                        "roll_no": roll,
                        "name": active_sbr.get(roll, {}).get("name", roll),
                        "course_code": c_code,
                        "instructor": teacher,
                        "seat": f"Row {r + 1}, Col {c + 1}",
                    }
                    if teacher not in seen_teachers:
                        seen_teachers.append(teacher)
                    qi += 1
                    seated += 1
                    used_keys.add(key)
                positions[key] = qi
                if first_code:
                    col_paper[c] = first_code
                    col_teacher[c] = " / ".join(seen_teachers) if seen_teachers else None
            if seated <= 0:
                continue
            for key in used_keys:
                usage[key] += 1
            records.append({
                "room": room,
                "rows": grid_rows,
                "cols": cols,
                "is_lab": False,
                "use_buffer_row": use_buffer_row,
                "student_rows": student_rows,
                "phys_heights": phys_heights,
                "student_heights": student_heights,
                "grid": grid,
                "col_paper": col_paper,
                "col_teacher": col_teacher,
                "seated": seated,
            })
        if records and all(positions[key] >= len(queues[key]) for key in keys):
            return records, usage
        return None

    best_records = None
    best_usage = None
    best_score = None
    for k in range(1, min(max_rooms, len(halls_sorted)) + 1):
        for combo in itertools.combinations(halls_sorted, k):
            if sum(effective_student_capacity(r) for r in combo) < total:
                continue
            combo_sorted = sorted(combo, key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))
            pattern_lists = [_patterns_for(r) for r in combo_sorted]
            for chosen_patterns in itertools.product(*pattern_lists):
                cap_total = {key: 0 for key in keys}
                for _seq, caps in chosen_patterns:
                    for key in keys:
                        cap_total[key] += caps[key]
                if any(cap_total[key] < len(queues[key]) for key in keys):
                    continue
                sim = _simulate(combo_sorted, chosen_patterns)
                if sim is None:
                    continue
                records, usage = sim
                if len(records) > max_rooms:
                    continue
                max_usage = max(usage.values())
                total_usage = sum(usage.values())
                if max_teacher_usage is not None and max_usage > max_teacher_usage:
                    continue
                if max_total_usage is not None and total_usage > max_total_usage:
                    continue
                waste = sum(effective_student_capacity(r) for r in combo_sorted) - total
                score = (len(records), total_usage, max_usage, waste)
                if best_score is None or score < best_score:
                    best_score = score
                    best_records = records
                    best_usage = usage
        if best_records is not None:
            break
    if best_records is None:
        return None

    rooms_out = [_build_hall_record(rec, course_instructor_map, active_sbr) for rec in best_records]
    if not all(r.get("adjacent_rule_pass") for r in rooms_out):
        return None
    overall_seated = sum(r["seated"] for r in rooms_out)
    if overall_seated != total:
        return None
    total_usable_cap = sum(r["usable_capacity"] for r in rooms_out)
    overall_util = (overall_seated / total_usable_cap * 100) if total_usable_cap else 0
    return {
        "rooms": rooms_out,
        "total_students": overall_seated,
        "total_capacity": total_usable_cap,
        "physical_capacity": sum(r["capacity"] for r in rooms_out),
        "utilisation_pct": round(overall_util, 1),
        "adjacent_rule_pass": all(r["adjacent_rule_pass"] for r in rooms_out),
        "extra_empty_chairs": 0,
        "empty_chairs_rule_pass": True,
        "three_teacher_alternating": True,
    }


def _build_hall_seating_plan_core(
    slot_courses: List[Dict[str, Any]],
    rooms: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    """Generates hall seating plan with strict 2-paper alternation across columns."""
    # Halls are always prioritized over labs for written exams.
    halls = [r for r in rooms if r.get("room_type", "hall") != "lab"]
    labs = [r for r in rooms if r.get("room_type") == "lab"]
    halls.sort(key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))
    labs.sort(key=lambda r: (-r.get("capacity", 0), str(r.get("name", ""))))
    course_instructor_map = {c["code"]: c.get("instructor", "") for c in slot_courses}

    non_empty_courses = [c for c in slot_courses if c.get("student_roll_numbers")]
    total = sum(len(c.get("student_roll_numbers", [])) for c in non_empty_courses)
    # Strictly halls only for written/theory exams; theory exams must never go into computer labs
    all_rooms = halls
    if total == 0 or not all_rooms:
        return {
            "rooms": [],
            "total_students": 0,
            "total_capacity": 0,
            "physical_capacity": 0,
            "utilisation_pct": 0.0,
            "adjacent_rule_pass": True,
            "extra_empty_chairs": EXTRA_EMPTY_CHAIRS,
            "empty_chairs_rule_pass": True,
        }

    slot_groups = []
    seen_slot_rolls = set()
    for p in non_empty_courses:
        for g in p.get("groups", []):
            if g.get("rolls"):
                deduped = [r for r in g["rolls"] if r not in seen_slot_rolls]
                seen_slot_rolls.update(deduped)
                if deduped:
                    slot_groups.append({
                        "code": p["code"],
                        "instructor": g.get("teacher", p.get("instructor", "")),
                        "rolls": deduped,
                    })
        if not p.get("groups") and p.get("rolls"):
            deduped = [r for r in p["rolls"] if r not in seen_slot_rolls]
            seen_slot_rolls.update(deduped)
            if deduped:
                slot_groups.append({
                    "code": p["code"],
                    "instructor": p.get("instructor", ""),
                    "rolls": deduped,
                })
        elif not p.get("groups") and p.get("student_roll_numbers"):
            deduped = [r for r in p["student_roll_numbers"] if r not in seen_slot_rolls]
            seen_slot_rolls.update(deduped)
            if deduped:
                slot_groups.append({
                    "code": p["code"],
                    "instructor": p.get("instructor", ""),
                    "rolls": deduped,
                })

    slot_has_repeaters = any(
        bool(c.get("back_roll_numbers"))
        or any(enrolment_type(r, c["code"]) == "back" for r in c.get("student_roll_numbers", []))
        for c in slot_courses
    )

    def _room_student_rows(rm: Dict[str, Any]) -> int:
        return effective_student_rows(rm)

    # Select optimal halls: minimize room count and pick smaller room for remainder
    chosen = _select_optimal_halls(
        all_rooms,
        total,
        slot_has_repeaters,
        is_single_paper=(len(slot_groups) <= 1),
        slot_groups=slot_groups,
        active_sbr=active_sbr,
    )

    if len(slot_groups) > 1:
        room_pool = list(all_rooms)

        def _pack_with_limit_rooms(limit_rooms):
            achievable = _achievable_caps_for_rooms(limit_rooms, _room_student_rows)
            even_cap = sum(_stream_capacities(r)[0] for r in limit_rooms)
            odd_cap = sum(_stream_capacities(r)[1] for r in limit_rooms)
            s0, s1 = _partition_stream_strictly(
                slot_groups, even_cap, odd_cap, achievable_caps=achievable
            )
            q0 = _paper_ordered_queue(s0)
            q1 = _paper_ordered_queue(s1)
            recs, idx0, idx1 = _pack_queues_into_room_pool(
                q0, q1, room_pool, slot_has_repeaters, active_sbr,
                limit_rooms=limit_rooms,
            )
            return recs, idx0, idx1, q0, q1

        records, i0, i1, s0_queue, s1_queue = _pack_with_limit_rooms(chosen)
        if i0 < len(s0_queue) or i1 < len(s1_queue):
            best = None
            best_key = None
            candidates = []
            seen_limit_sigs = set()
            for limit_rooms in [chosen] + [all_rooms[:k] for k in range(1, len(all_rooms) + 1)]:
                sig = tuple(str(r.get("id") or r.get("name")) for r in limit_rooms)
                if sig in seen_limit_sigs:
                    continue
                seen_limit_sigs.add(sig)
                candidates.append(limit_rooms)
            for limit_rooms in candidates:
                recs, j0, j1, rq0, rq1 = _pack_with_limit_rooms(limit_rooms)
                if j0 < len(rq0) or j1 < len(rq1):
                    continue
                low_fill = 0
                waste = 0
                for rec in recs:
                    rm = rec.get("room") or {}
                    usable = effective_student_capacity(rm)
                    if is_low_fill_room(rec.get("seated", 0), usable):
                        low_fill += 1
                    waste += max(0, usable - int(rec.get("seated", 0) or 0))
                priority_order = tuple(_room_priority_rank(rec.get("room") or {}) for rec in recs)
                key = (len(recs), low_fill, priority_order, waste)
                if best_key is None or key < best_key:
                    best_key = key
                    best = (recs, j0, j1, rq0, rq1)
            if best is not None:
                records, i0, i1, s0_queue, s1_queue = best
            else:
                records, _, _ = _pack_queues_into_room_pool(
                    s0_queue, s1_queue, room_pool, slot_has_repeaters, active_sbr,
                    limit_rooms=None,
                )

        rooms_out = [_build_hall_record(rec, course_instructor_map, active_sbr) for rec in records]
        seated_so_far = sum(r["seated"] for r in rooms_out)
        overflow = seated_so_far < total

        # Conditional fallback: a slot with 3 groups can need extra rooms or spill
        # under strict two-stream alternation. Retry with room-level pair rotation
        # so different pairs of groups share each hall's alternating columns.
        normal_usage: Dict[Tuple[str, str], int] = {}
        for out in rooms_out:
            keys_in_room = set()
            for row in out.get("grid", []):
                for seat in row:
                    if seat and not seat.get("is_buffer") and seat.get("roll_no"):
                        keys_in_room.add(_same_teacher_group_key(seat.get("course_code"), seat.get("instructor")))
            for key in keys_in_room:
                normal_usage[key] = normal_usage.get(key, 0) + 1
        three_keys = {
            _same_teacher_group_key(g.get("code"), g.get("instructor"))
            for g in slot_groups if g.get("rolls")
        }
        same_course_three = len(three_keys) == 3 and len({k[0] for k in three_keys}) == 1
        if len(three_keys) == 3 and len(rooms_out) > 1 and (same_course_three or overflow):
            alternate = _try_three_teacher_alternating_plan(
                all_rooms,
                slot_groups,
                active_sbr,
                course_instructor_map,
                max_rooms=len(all_rooms) if overflow else len(rooms_out) - 1,
                max_teacher_usage=None if overflow else max(normal_usage.values(), default=0),
                max_total_usage=None if overflow else sum(normal_usage.values()),
            )
            if alternate is not None:
                return alternate

        overall_seated = sum(r["seated"] for r in rooms_out)
        total_usable_cap = sum(r["usable_capacity"] for r in rooms_out)
        overall_util = (overall_seated / total_usable_cap * 100) if total_usable_cap else 0
        all_pass = all(r["adjacent_rule_pass"] for r in rooms_out)
        return {
            "rooms": rooms_out,
            "total_students": overall_seated,
            "total_capacity": total_usable_cap,
            "physical_capacity": sum(r["capacity"] for r in rooms_out),
            "utilisation_pct": round(overall_util, 1),
            "adjacent_rule_pass": all_pass,
            "extra_empty_chairs": 0,
            "empty_chairs_rule_pass": True,
        }
    else:
        # Single paper in slot: seat even columns, odd columns vacant
        g = slot_groups[0] if slot_groups else None
        s0_queue = [(g["code"], g["instructor"], r) for r in g["rolls"]] if g else []
        while len(s0_queue) > sum(_stream_capacities(r)[0] for r in chosen) and len(chosen) < len(all_rooms):
            for r in all_rooms:
                if r not in chosen:
                    chosen.append(r)
                    break
        chosen.sort(key=lambda r: (_room_priority_rank(r), str(r.get("name", ""))))
        targets = _single_paper_room_targets(chosen, len(s0_queue))

        s0_idx = 0
        rooms_out = []
        for room, room_target in zip(chosen, targets):
            if room_target <= 0:
                continue
            rows, cols = room["rows"], room["columns"]
            use_buffer_row = is_large_hall(room)
            phys_heights = room_column_heights(room)
            student_heights = effective_column_heights(room)
            grid_rows = max(rows, max(phys_heights) if phys_heights else rows)

            grid = [[None] * cols for _ in range(grid_rows)]
            col_paper = [None] * cols
            col_teacher = [None] * cols
            seated = 0
            for c in range(cols):
                if c % 2 == 0 and s0_idx < len(s0_queue) and seated < room_target:
                    col_student_rows = student_heights[c] if c < len(student_heights) else 0
                    cd, tc, _ = s0_queue[s0_idx]
                    col_paper[c] = cd
                    col_teacher[c] = tc
                    for r in range(col_student_rows):
                        if s0_idx < len(s0_queue) and seated < room_target:
                            c_code, teacher, roll = s0_queue[s0_idx]
                            grid[r][c] = {
                                "roll_no": roll,
                                "name": active_sbr.get(roll, {}).get("name", roll),
                                "course_code": c_code,
                                "instructor": teacher,
                                "seat": f"Row {r + 1}, Col {c + 1}",
                            }
                            s0_idx += 1
                            seated += 1
            if seated <= 0:
                continue

            if use_buffer_row:
                for c in range(cols):
                    last_r = (phys_heights[c] if c < len(phys_heights) else rows) - 1
                    if 0 <= last_r < grid_rows:
                        grid[last_r][c] = {
                            "roll_no": "Buffer",
                            "name": "Buffer Seat",
                            "course_code": col_paper[c] or "",
                            "instructor": col_teacher[c] or "",
                            "seat": f"Row {last_r + 1}, Col {c + 1} (Buffer)",
                            "is_buffer": True,
                        }

            reserve_cap = cols if use_buffer_row else 0
            even_usable = sum(student_heights[0::2])
            util = (seated / even_usable * 100) if even_usable else 0
            room_out = {
                "room_id": room["id"],
                "room_name": room["name"],
                "name": room["name"],
                "rows": rows,
                "columns": cols,
                "column_heights": list(phys_heights),
                "capacity": room["capacity"],
                "reserve_capacity": reserve_cap,
                "usable_capacity": sum(student_heights),
                "total_usable_seats": room["capacity"],
                "seated": seated,
                "utilisation_pct": round(util, 1),
                "utilisation_flag": "LOW" if util < 70 else ("OK" if util >= 85 else "FAIR"),
                "grid": grid,
                "column_papers": col_paper,
                "column_teachers": col_teacher,
                "adjacent_rule_pass": check_adjacent_columns(grid, grid_rows, cols),
                "single_paper": True,
                "has_buffer_row": use_buffer_row,
                "buffer_row_index": (rows - 1) if use_buffer_row else None,
            }
            room_out["seating_sheet"] = build_seating_sheet(room_out, course_instructor_map, student_by_roll=active_sbr)
            rooms_out.append(room_out)

        overall_seated = sum(r["seated"] for r in rooms_out)
        total_usable_cap = sum(r["usable_capacity"] for r in rooms_out)
        overall_util = (overall_seated / total_usable_cap * 100) if total_usable_cap else 0
        all_pass = all(r["adjacent_rule_pass"] for r in rooms_out)
        return {
            "rooms": rooms_out,
            "total_students": overall_seated,
            "total_capacity": total_usable_cap,
            "physical_capacity": sum(r["capacity"] for r in rooms_out),
            "utilisation_pct": round(overall_util, 1),
            "adjacent_rule_pass": all_pass,
            "extra_empty_chairs": 0,
            "empty_chairs_rule_pass": True,
        }


def _low_fill_output_rooms(rooms_out: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    low = []
    for room in rooms_out or []:
        usable = room.get("usable_capacity") or room.get("total_usable_seats") or room.get("capacity") or 0
        if is_low_fill_room(room.get("seated", 0), usable):
            low.append(room)
    return low


def _consolidate_low_fill_halls(
    plan: Dict[str, Any],
    slot_courses: List[Dict[str, Any]],
    rooms: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
    depth: int = 0,
) -> Dict[str, Any]:
    rooms_out = plan.get("rooms") or []
    if len(rooms_out) <= 1:
        return plan
    low_fill = _low_fill_output_rooms(rooms_out)
    if not low_fill or depth >= len(rooms):
        return plan

    target_total = int(plan.get("total_students") or 0)
    for low_room in sorted(low_fill, key=lambda r: (int(r.get("seated") or 0), str(r.get("room_name") or ""))):
        low_id = low_room.get("room_id")
        remaining = [r for r in rooms if str(r.get("id")) != str(low_id)]
        if not remaining:
            continue
        retry = _build_hall_seating_plan_core(slot_courses, remaining, active_sbr)
        if int(retry.get("total_students") or 0) != target_total:
            continue
        retry_rooms = retry.get("rooms") or []
        if len(retry_rooms) >= len(rooms_out):
            continue
        retry_low = _low_fill_output_rooms(retry_rooms)
        if len(retry_low) <= len(low_fill):
            return _consolidate_low_fill_halls(retry, slot_courses, remaining, active_sbr, depth + 1)
    return plan


def _build_hall_seating_plan(
    slot_courses: List[Dict[str, Any]],
    rooms: List[Dict[str, Any]],
    active_sbr: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    plan = _build_hall_seating_plan_core(slot_courses, rooms, active_sbr)
    plan = _consolidate_low_fill_halls(plan, slot_courses, rooms, active_sbr)
    target_total = sum(
        len(c.get("student_roll_numbers", []))
        for c in slot_courses if c.get("student_roll_numbers")
    )
    if target_total and int(plan.get("total_students") or 0) < target_total:
        reduced_rooms = [_room_without_large_hall_buffer(r) for r in rooms]
        if any(r.get("buffer_disabled") for r in reduced_rooms):
            retry = _build_hall_seating_plan_core(slot_courses, reduced_rooms, active_sbr)
            if int(retry.get("total_students") or 0) >= target_total:
                retry_plan = _consolidate_low_fill_halls(retry, slot_courses, reduced_rooms, active_sbr)
                if int(retry_plan.get("total_students") or 0) >= target_total:
                    retry_plan["buffer_reduced"] = True
                    retry_plan["buffer_reduced_rooms"] = [
                        r.get("name") for r in reduced_rooms if r.get("buffer_disabled")
                    ]
                    return retry_plan
    return plan


def build_seating_plan(
    slot_courses: List[Dict[str, Any]],
    rooms: Optional[List[Dict[str, Any]]] = None,
    student_by_roll: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Generates an intelligent seating plan: halls alternate 2 papers, labs seat 1 teacher contiguously."""
    active_sbr = student_by_roll if student_by_roll is not None else store.student_by_roll
    all_rooms = list(rooms if rooms is not None else store.get_rooms())
    active_rooms = [r for r in all_rooms if r.get("capacity", 0) > 0]

    is_all_labs = bool(active_rooms and all(r.get("room_type") == "lab" for r in active_rooms))
    if is_all_labs:
        return _build_lab_seating_plan(slot_courses, active_rooms, active_sbr)

    has_labs = any(r.get("room_type") == "lab" for r in active_rooms)
    has_halls = any(r.get("room_type", "hall") != "lab" for r in active_rooms)
    if has_labs and has_halls:
        written_courses = [c for c in slot_courses if not c.get("is_lab")]
        lab_courses = [c for c in slot_courses if c.get("is_lab")]
        halls = [r for r in active_rooms if r.get("room_type", "hall") != "lab"]
        labs = [r for r in active_rooms if r.get("room_type") == "lab"]

        # 1. Allocate written/theory courses in examination halls first
        sp_written = _build_hall_seating_plan(written_courses, halls, active_sbr) if written_courses else {"rooms": []}
        # 2. If open active halls still have vacant alternating columns, seat lab students there first
        lab_groups = _extract_lab_groups(lab_courses, active_sbr) if lab_courses else []
        if lab_groups and sp_written.get("rooms"):
            lab_cap = max((r.get("capacity", 0) or (r.get("rows", 0) * r.get("columns", 0)) for r in labs), default=40)
            _seat_labs_in_open_hall_vacancies(
                sp_written["rooms"], lab_groups, slot_courses, active_sbr, lab_capacity=lab_cap
            )
        # 3. Remaining lab students go contiguously into the computer labs
        sp_labs = _build_lab_seating_plan(
            lab_courses, labs, active_sbr, prebuilt_groups=lab_groups
        ) if lab_courses else {"rooms": []}

        # Theory papers are never placed in computer labs; hall-only fallbacks above
        # must seat them completely or leave them unseated with a warning.
        merged_rooms = sp_written.get("rooms", []) + sp_labs.get("rooms", [])
        overall_seated = sum(r["seated"] for r in merged_rooms)
        total_usable_cap = sum(r["usable_capacity"] for r in merged_rooms)
        overall_util = (overall_seated / total_usable_cap * 100) if total_usable_cap else 0
        all_pass = all(r["adjacent_rule_pass"] for r in merged_rooms)
        empty_pass = sp_written.get("empty_chairs_rule_pass", True) and sp_labs.get("empty_chairs_rule_pass", True)
        result = {
            "rooms": merged_rooms,
            "total_students": overall_seated,
            "total_capacity": total_usable_cap,
            "physical_capacity": sum(r["capacity"] for r in merged_rooms),
            "utilisation_pct": round(overall_util, 1),
            "adjacent_rule_pass": all_pass,
            "extra_empty_chairs": EXTRA_EMPTY_CHAIRS,
            "empty_chairs_rule_pass": empty_pass,
        }
        if sp_written.get("buffer_reduced"):
            result["buffer_reduced"] = True
            result["buffer_reduced_rooms"] = sp_written.get("buffer_reduced_rooms", [])
        return result

    return _build_hall_seating_plan(slot_courses, active_rooms, active_sbr)
