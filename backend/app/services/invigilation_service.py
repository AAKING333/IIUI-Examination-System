"""Invigilation duty roster generation, validation, and manual override service.

The service deliberately keeps all hard departmental rules in one place:

* Room 26 always needs three invigilators, Room 19-A needs two, and the
  standard halls need one.  Computer labs need one course instructor.
* Faculty roles drive who may be allotted which duty.  The defaults come
  from the department's rulings and every role can be overridden (or new
  faculty added) by the admin through the faculty-policy table:

  - ``ecr`` (Tariq Sadad, Jibran Mir, Musharraf): relief/rotation staff.
    Exactly one ECR Shift Incharge is placed per shift, cycling round-robin
    across slots (Jibran → Musharraf → Tariq → …).  Only ECR-role members may
    take ECR duty; a teacher with their own paper or leave in a shift never
    takes ECR duty.  ECR rotation duties are exempt from the extra-duty cap.
  - ``chairman`` (Dr. Muhammad Nazir, the HOD): one duty only — his own exam.
  - ``senior`` (Dr. Qaisar Javaid ["Dr. Qaiser Javed" in the rulings], Dr.
    Muhammad Majid): at most two *extra* duties, allotted only when there is
    a dire need (after all other eligible faculty); their own-paper
    availability remains mandatory.  Note: Dr. Syed Qaiser Ali Shah is a
    separate regular teacher.
  - ``visiting``: visiting faculty, own exam only (admin-managed role).
  - ``no_duty``: never assigned (admin option); they only visit their own
    exam venue for student queries.
  - ``regular``: the normal duty pool with the extra-duty cap.
* A faculty member teaching a paper in a slot must be available in the
  room / hall where their taught course is seated (``own_subject`` duty).
  When a cohort is split across halls the teacher is placed in the room
  holding the largest share of their students, and seating prioritises the
  largest rooms (26/19-A) for the biggest cohorts.
* A faculty member may not be assigned to two rooms in the same slot.
* Senior professors (regular role) are prioritised for morning slots.
* Manual overrides are preserved during recalculation unless explicitly
  released, and every manual change is validated before it is persisted.
"""
import datetime
import re
import sqlite3
import threading
import uuid
from collections import defaultdict
from difflib import SequenceMatcher
from typing import Any, Dict, Iterable, List, Optional, Tuple

from fastapi import HTTPException

from data import store
from database import database
from app.config import (
    CHAIRMAN_MARKERS,
    DUTY_STATUSES,
    ECM_ROLE_MARKERS,
    ECR_MARKERS,
    FACULTY_ROLES,
    MAX_EXTRA_DUTIES,
    MIN_EXTRA_DUTIES,
    NO_DUTY_MARKERS,
    SENIOR_MARKERS,
    SENIOR_MAX_EXTRA_DUTIES,
    SENIOR_ROLE_MARKERS,
)
from app.state import datesheet_state, seating_cache
from app.services.seating_service import resolve_seating_plan

_ROSTER_LOCK = threading.RLock()


# ---------------------------------------------------------------------------
# Name and rule helpers
# ---------------------------------------------------------------------------
def normalize_name(name: str) -> str:
    """Normalize instructor name for robust comparison."""
    return re.sub(r"[^a-z]", "", (name or "").lower())


def _faculty_policy_rows() -> List[dict]:
    try:
        return database.list_faculty_policy()
    except Exception:  # pragma: no cover - policy table is optional
        return []


def _faculty_policy_map() -> Dict[str, dict]:
    """Return normalized-name -> policy row for admin overrides."""
    result: Dict[str, dict] = {}
    for row in _faculty_policy_rows():
        normalized = normalize_name(row.get("instructor_name", ""))
        if normalized:
            result.setdefault(normalized, row)
    return result


def _explicit_policy_role(name: str) -> Optional[str]:
    """Return an admin-saved policy role for this teacher, if any."""
    policy = _faculty_policy_map().get(normalize_name(name))
    if policy and policy.get("role"):
        role = str(policy["role"]).strip().lower()
        if role in FACULTY_ROLES:
            return role
    return None


def _teacher_designation(name: str) -> str:
    """Return the lowercase Teachers-page designation for a faculty member."""
    normalized = normalize_name(name)
    if not normalized:
        return ""
    for teacher in database.list_teachers():
        if normalize_name(teacher.get("name", "")) == normalized:
            return str(teacher.get("designation") or "").lower()
    return ""


def _default_faculty_role(name: str) -> str:
    """Return the departmental default role for a teacher.

    Admin policy overrides always win (see ``_faculty_role``); the Teachers
    designation marks visiting/Chairman faculty, and the remaining marker
    lists seed the defaults documented in the rulings.
    """
    normalized = normalize_name(name)
    designation = _teacher_designation(name)
    if "visiting" in designation:
        return "visiting"
    if "chairman" in designation:
        return "chairman"
    if any(marker in normalized for marker in CHAIRMAN_MARKERS):
        return "chairman"
    if any(marker in normalized for marker in SENIOR_ROLE_MARKERS):
        return "senior"
    if any(marker in normalized for marker in ECM_ROLE_MARKERS):
        return "ecm"
    if any(marker in normalized for marker in ECR_MARKERS):
        return "ecr"
    if any(marker in normalized for marker in NO_DUTY_MARKERS):
        return "no_duty"
    return "regular"


def _faculty_role(name: str) -> str:
    """Resolve a teacher's role: admin policy first, then designation/marker defaults."""
    normalized = normalize_name(name)
    if not normalized:
        return "regular"
    explicit = _explicit_policy_role(name)
    if explicit:
        return explicit
    return _default_faculty_role(name)


def is_ecr_member(name: str) -> bool:
    """Return True when the instructor is an ECR relief/rotation member."""
    return _faculty_role(name) == "ecr"


def is_no_duty_member(name: str) -> bool:
    """Return True for teachers on the no-duty list."""
    return _faculty_role(name) == "no_duty"


def is_exempt_from_extra_duty(name: str) -> bool:
    """Return True when a teacher may never be allotted extra invigilation duty.

    Chairman/HOD, visiting faculty, no-duty teachers, and ECR members are
    excluded from the routine duty rotation; every such teacher still
    invigilates their own taught paper when it is scheduled.  ECR members
    *are* hall-eligible through the rotation but are not generic extras.
    """
    return _faculty_role(name) in {"no_duty", "visiting", "chairman", "ecr", "ecm"}


def is_senior(name: str) -> bool:
    """Return True for the senior-professor morning-priority group."""
    normalized = normalize_name(name)
    return any(marker in normalized for marker in SENIOR_MARKERS)


def is_dire_need_senior(name: str) -> bool:
    """Return True for the most-senior teachers (max two duties, dire need)."""
    return _faculty_role(name) == "senior"


def _teacher_category(name: str) -> str:
    """Classify faculty member into academic rank category from teachers table."""
    normalized = normalize_name(name)
    desig = _teacher_designation(name)
    explicit = _explicit_policy_role(name)
    if "visiting" in desig and explicit in (None, "visiting"):
        return "visiting"
    if "chairman" in desig and explicit in (None, "chairman"):
        return "chairman"
    if "associate professor" in desig:
        return "associate"
    if "assistant professor" in desig:
        return "assistant"
    if "professor" in desig:
        return "professor"
    if "lecturer" in desig or "lab engineer" in desig:
        return "lecturer"
    if any(m in normalized for m in CHAIRMAN_MARKERS):
        return "chairman"
    if any(m in normalized for m in SENIOR_ROLE_MARKERS):
        return "professor"
    return "lecturer"


def _faculty_base_cap(name: str) -> int:
    """Return base extra duty quota according to academic rank and policy rulings.

    Rulings:
    - Chairman / HOD: 0 extra duties (only own course exam).
    - Visiting Faculty: 0 extra duties (only own courses).
    - ECR Members: 0 extra duties (only own course + ECR shift rotation duty).
    - Professor: at most 1 extra duty.
    - Associate Professor: at most 2 extra duties.
    - Assistant Professor: at most 4 extra duties.
    - Lecturer / Lab Engineer: up to 5 extra duties.
    """
    role = _faculty_role(name)
    if role in ("visiting", "chairman", "no_duty", "ecr", "ecm"):
        return 0
    cat = _teacher_category(name)
    if cat in ("visiting", "chairman"):
        return 0
    if cat == "professor":
        return 1
    if cat == "associate":
        return 2
    if cat == "assistant":
        return 4
    if cat == "lecturer":
        return 5
    return 5


def _faculty_cap(name: str, default: Optional[int] = None) -> int:
    """Return the per-teacher duty cap: admin override > rank base cap."""
    policy = _faculty_policy_map().get(normalize_name(name))
    if policy and policy.get("max_extra_duties") is not None:
        try:
            return max(0, int(policy["max_extra_duties"]))
        except (TypeError, ValueError):
            pass
    return _faculty_base_cap(name)


def _rank_total_cap(name: str) -> Optional[int]:
    """Return a soft total-duty ceiling per academic rank.

    Seniors carry a visibly lighter overall load than juniors:
    Professor <= 2, Associate <= 6, Assistant <= 8, Lecturer <= 11.
    The cap is only used when balancing auto-generated duties; overflow
    handling still allows the roster to be staffed when the exam volume
    genuinely exceeds these bands.
    """
    if _faculty_role(name) not in ("regular", "senior"):
        return None
    cat = _teacher_category(name)
    return {
        "professor": 2,
        "associate": 6,
        "assistant": 8,
        "lecturer": 11,
    }.get(cat)


def _duty_load(
    name: str, duties: Iterable[dict], ignore_id: Optional[str] = None,
) -> Tuple[int, int]:
    """Return (total_duties, counted_extra_duties) for one teacher."""
    normalized = normalize_name(name)
    total = counted = 0
    for duty in duties:
        if duty.get("id") == ignore_id:
            continue
        if normalize_name(duty.get("instructor", "")) != normalized:
            continue
        if duty.get("duty_type") == "ecr_rotation":
            # Relief rotation duties are exempt from every duty cap.
            continue
        total += 1
        if _duty_is_counted(duty):
            counted += 1
    return total, counted


def _cap_reached(
    name: str, duties: Iterable[dict], ignore_id: Optional[str] = None,
    cap: Optional[int] = None,
) -> bool:
    """Return True when a teacher has hit their per-teacher extra-duty cap.

    Own-paper duties are exempt for every role; dire-need seniors simply use
    a tighter cap and are considered last.
    """
    effective_cap = _faculty_cap(name) if cap is None else cap
    _total, counted = _duty_load(name, duties, ignore_id)
    return counted >= effective_cap


def _ecr_rotation_order(registry: Dict[str, str]) -> List[str]:
    """Return canonical ECR member names in the rotation marker order + admin-assigned ECRs.

    The rotation cycles in the order the rulings list the teachers
    (Jibran first, then Musharraf, then Tariq Sadad); admin policy assigned ECRs follow.
    """
    members: List[str] = []
    seen: set = set()
    used_normalized = set()
    for marker in ECR_MARKERS:
        match = next(
            (
                (normalized, name)
                for normalized, name in registry.items()
                if marker in normalized and normalized not in seen
            ),
            None,
        )
        if match and _faculty_role(match[1]) == "ecr" and match[0] not in used_normalized:
            seen.add(match[0])
            used_normalized.add(match[0])
            members.append(match[1])
    for normalized, name in sorted(registry.items(), key=lambda x: x[1]):
        if _faculty_role(name) == "ecr" and normalized not in used_normalized:
            seen.add(normalized)
            used_normalized.add(normalized)
            members.append(name)
    return members


def _now() -> str:
    return datetime.datetime.now().isoformat()


def _require_published_state() -> dict:
    if not datesheet_state.get("datesheet"):
        raise HTTPException(
            status_code=409,
            detail="Publish a valid datesheet before managing invigilation duties.",
        )
    if datesheet_state.get("status") != "PUBLISHED":
        raise HTTPException(
            status_code=409,
            detail=(
                f"Datesheet version {datesheet_state.get('version', '?')} is "
                f"{datesheet_state.get('status', 'not published')}; regenerate it before "
                "managing invigilation duties."
            ),
        )
    return datesheet_state


def _is_morning(slot: Dict[str, Any]) -> bool:
    return store._time_to_minutes(slot["start_time"]) < 12 * 60


def _slot_sort_key(slot: Dict[str, Any]) -> Tuple[str, str, str]:
    return (slot.get("date", ""), slot.get("start_time", ""), slot.get("id", ""))


def _entries_for_slot(state: dict, slot_id: str) -> List[dict]:
    return [entry for entry in state.get("datesheet", []) if entry.get("slot_id") == slot_id]


def _split_instructor_names(raw: Any) -> List[str]:
    names = []
    for part in re.split(r"[,|;/]", str(raw or "")):
        name = part.strip()
        if name and name.lower() not in ("unassigned", "tbd", "n/a", "none", "-", "—"):
            names.append(name)
    return names


def _resolve_entry_teachers(entry: dict, registry: Optional[Dict[str, str]] = None) -> List[str]:
    """Return canonical teacher names for a datesheet entry's instructor field.

    Datesheet imports sometimes contain shortened names or spelling variants
    (e.g. ``Mr. Muhammad Taufail`` vs ``Mr. Muhammad Tufail``); match those
    against the course's assigned teachers and the faculty registry.
    """
    if registry is None:
        registry, _ = _faculty_registry()
    raw_parts = _split_instructor_names(entry.get("instructor"))
    course_candidates: Optional[List[str]] = None
    resolved: List[str] = []
    seen = set()

    def _add(name: str) -> None:
        normalized = normalize_name(name)
        if normalized and normalized not in seen:
            seen.add(normalized)
            resolved.append(name)

    for raw in raw_parts:
        normalized = normalize_name(raw)
        if not normalized:
            continue
        canonical = registry.get(normalized)
        if canonical:
            _add(canonical)
            continue
        if course_candidates is None:
            code = str(entry.get("course_code") or "").strip().upper()
            course_candidates = []
            for assignment in store.get_instructor_assignments():
                if str(assignment.get("course_code") or "").strip().upper() != code:
                    continue
                assigned = str(assignment.get("instructor") or "").strip()
                if not assigned:
                    continue
                assigned_norm = normalize_name(assigned)
                canonical_assigned = registry.get(assigned_norm, assigned)
                if canonical_assigned not in course_candidates:
                    course_candidates.append(canonical_assigned)
            if not course_candidates:
                course_candidates = list(registry.values())
        best_name = None
        best_score = 0.0
        second_score = 0.0
        for candidate in course_candidates:
            score = SequenceMatcher(None, normalized, normalize_name(candidate)).ratio()
            if score > best_score:
                second_score = best_score
                best_score = score
                best_name = candidate
            elif score > second_score:
                second_score = score
        if best_name and best_score >= 0.72 and best_score > second_score + 0.05:
            _add(best_name)
        else:
            _add(raw)

    for name in entry.get("instructors") or []:
        if normalize_name(name) in registry:
            _add(registry[normalize_name(name)])
        else:
            _add(name)
    return resolved


def _is_own_subject(instructor: str, entries: Iterable[dict]) -> bool:
    normalized = normalize_name(instructor)
    if not normalized:
        return False
    registry: Optional[Dict[str, str]] = None
    for entry in entries:
        raw_inst = entry.get("instructor", "")
        if raw_inst:
            for part in _split_instructor_names(raw_inst):
                if normalize_name(part) == normalized:
                    return True
        for inst in entry.get("instructors") or []:
            if normalize_name(inst) == normalized:
                return True
        if raw_inst:
            if registry is None:
                registry, _ = _faculty_registry()
            for teacher in _resolve_entry_teachers(entry, registry):
                if normalize_name(teacher) == normalized:
                    return True
    return False


def _duty_is_counted(duty: Dict[str, Any]) -> bool:
    if duty.get("is_counted") is not None:
        return bool(duty["is_counted"])
    return duty.get("duty_type") == "extra"


def _extra_duty_counts(duties: Iterable[dict]) -> Dict[str, int]:
    counts: Dict[str, int] = defaultdict(int)
    for duty in duties:
        if _duty_is_counted(duty):
            counts[normalize_name(duty["instructor"])] += 1
    return counts


def _used_by_slot(duties: Iterable[dict]) -> Dict[str, set]:
    used: Dict[str, set] = defaultdict(set)
    for duty in duties:
        used[duty["slot_id"]].add(normalize_name(duty["instructor"]))
    return used


def _faculty_registry() -> Tuple[Dict[str, str], Dict[str, set]]:
    """Return normalized-name -> canonical-name and course-code mappings.

    Faculty added by the admin through the faculty-policy table (teachers
    with no course assignment) are included so they can hold duties too.
    """
    by_normalized: Dict[str, str] = {}
    courses: Dict[str, set] = defaultdict(set)
    for assignment in store.get_instructor_assignments():
        name = (assignment.get("instructor") or "").strip()
        if not name:
            continue
        normalized = normalize_name(name)
        by_normalized.setdefault(normalized, name)
        if assignment.get("course_code"):
            courses[normalized].add(assignment["course_code"])
    for row in _faculty_policy_rows():
        name = (row.get("instructor_name") or "").strip()
        if not name:
            continue
        normalized = normalize_name(name)
        by_normalized.setdefault(normalized, name)
    return by_normalized, courses


def _canonical_faculty_name(name: str, registry: Dict[str, str]) -> Optional[str]:
    return registry.get(normalize_name(name))


def _room_key(room_source: dict, plan_room: dict) -> str:
    name = (room_source or {}).get("name") or (plan_room or {}).get("room_name") or ""
    return re.sub(r"[^a-z0-9]", "", name.lower())


def _room_is_lab(room_source: dict, plan_room: dict) -> bool:
    name = (room_source or {}).get("name") or (plan_room or {}).get("room_name") or ""
    room_type = (room_source or {}).get("room_type") or (plan_room or {}).get("room_type") or "hall"
    room_id = (room_source or {}).get("id") or (plan_room or {}).get("room_id") or ""
    return room_type == "lab" or "lab" in name.lower() or "LAB" in room_id


def _room_required(room_source: dict, plan_room: dict) -> int:
    """Return the policy-mandated invigilator count for a room.

    Known rooms are pinned to the values in the business-rules document even
    if a stale or edited room record says otherwise.  New rooms may use their
    configured value.
    """
    if _room_is_lab(room_source, plan_room):
        return 1
    key = _room_key(room_source, plan_room)
    if key in {"room26", "r26"}:
        return 3
    if key in {"room18", "r18"}:
        return 2
    if key in {"room25", "r25", "room27", "r27", "room21", "r21", "room28", "r28"}:
        return 1
    try:
        configured = int((room_source or {}).get("invigilators_required", 1) or 1)
    except (TypeError, ValueError):
        configured = 1
    return max(1, configured)


def _room_teachers_for_room(context: dict, room: dict) -> List[str]:
    """Return the distinct teachers whose papers are seated in this room.

    Works for labs and halls alike: hall seating plans carry one teacher per
    column in ``column_teachers`` (a hall may mix two papers).  Falls back to
    the datesheet entries allocated to the room when the plan lacks the
    metadata.
    """
    plan_room = room.get("plan_room") or {}
    teachers = [
        teacher for teacher in (plan_room.get("column_teachers") or [])
        if teacher and str(teacher).strip()
    ]
    if not teachers:
        room_name = plan_room.get("room_name") or room.get("room_name")
        for entry in context.get("entries", []):
            if room_name in (entry.get("allocated_rooms") or []):
                teacher = entry.get("instructor")
                if teacher:
                    teachers.append(teacher)
    # Preserve first-seen order while removing duplicate names.
    seen = set()
    unique = []
    for teacher in teachers:
        normalized = normalize_name(teacher)
        if normalized and normalized not in seen:
            seen.add(normalized)
            unique.append(teacher)
    return unique


def _build_context(slot: dict, state: dict) -> dict:
    entries = _entries_for_slot(state, slot["id"])
    context = {
        "slot": slot,
        "entries": entries,
        "rooms": [],
        "is_morning": _is_morning(slot),
        "error": "",
    }
    if not entries:
        context["error"] = "No papers are scheduled in this slot."
        return context
    plan = resolve_seating_plan(slot["id"])
    for plan_room in plan.get("rooms", []):
        if plan_room.get("seated", 0) <= 0:
            continue
        room_id = plan_room.get("room_id")
        room_source = store.get_room(room_id) or {}
        room = {
            "room_id": room_id,
            "room_name": room_source.get("name") or plan_room.get("room_name") or room_id,
            "room_type": room_source.get("room_type") or plan_room.get("room_type") or "hall",
            "plan_room": plan_room,
            "room_source": room_source,
            "required": _room_required(room_source, plan_room),
            "is_lab": _room_is_lab(room_source, plan_room),
        }
        room["room_teachers"] = _room_teachers_for_room(context, room)
        room["lab_teachers"] = (
            _lab_invigilators_for_room(room) if room["is_lab"] else []
        )
        context["rooms"].append(room)
    return context


def _safe_context(slot: dict, state: dict) -> dict:
    try:
        return _build_context(slot, state)
    except HTTPException as exc:
        return {
            "slot": slot,
            "entries": _entries_for_slot(state, slot["id"]),
            "rooms": [],
            "is_morning": _is_morning(slot),
            "error": str(exc.detail),
        }


def _slot_exam_type(state: dict, slot: dict) -> str:
    slot_type = str(slot.get("slot_type") or "").strip().lower()
    if slot_type == "lab":
        return "lab"
    if slot_type in ("written", "theory"):
        return "theory"
    entries = [e for e in state.get("datesheet", []) if e.get("slot_id") == slot.get("id")]
    return "lab" if entries and all(e.get("is_lab") for e in entries) else "theory"


def _selected_slots(
    state: dict,
    slot_ids: Optional[List[str]] = None,
    exam_type: Optional[str] = None,
) -> List[dict]:
    known_slots = {slot["id"]: slot for slot in store.get_time_slots()}
    if slot_ids:
        selected_ids = set(slot_ids)
        missing = selected_ids - set(known_slots)
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown time slot(s): {', '.join(sorted(missing))}.",
            )
    else:
        selected_ids = {entry["slot_id"] for entry in state.get("datesheet", [])}
    if not selected_ids:
        raise HTTPException(status_code=400, detail="No datesheet slots are available.")
    selected = [known_slots[slot_id] for slot_id in selected_ids if slot_id in known_slots]
    selected.sort(key=_slot_sort_key)
    if not selected:
        raise HTTPException(status_code=400, detail="No known datesheet slots are available.")
    if exam_type in ("theory", "lab"):
        selected = [slot for slot in selected if _slot_exam_type(state, slot) == exam_type]
        if not selected:
            raise HTTPException(
                status_code=400,
                detail=f"No {exam_type} exam slots are available in the datesheet selection.",
            )
    return selected


def _slot_has_papers(state: dict, slot_id: str) -> bool:
    return any(entry.get("slot_id") == slot_id for entry in state.get("datesheet", []))


def _make_duty(
    slot_id: str,
    room_id: str,
    instructor: str,
    entries: Iterable[dict],
    source: str = "auto",
    status: str = "assigned",
    notes: str = "",
) -> dict:
    own_subject = _is_own_subject(instructor, entries)
    timestamp = _now()
    return {
        "id": str(uuid.uuid4()),
        "slot_id": slot_id,
        "room_id": room_id,
        "instructor": instructor,
        "duty_type": "own_subject" if own_subject else "extra",
        "status": status,
        "source": source,
        "is_counted": 0 if own_subject else 1,
        "notes": notes,
        "created_at": timestamp,
        "updated_at": timestamp,
    }


def _room_duties(
    duties: Iterable[dict], slot_id: str, room_id: str, ignore_id: Optional[str] = None,
) -> List[dict]:
    return [
        duty for duty in duties
        if duty.get("slot_id") == slot_id
        and duty.get("room_id") == room_id
        and duty.get("id") != ignore_id
    ]


def _reserved_lab_teachers(context: dict) -> set:
    reserved = set()
    for room in context.get("rooms", []):
        if room.get("is_lab"):
            reserved.update(normalize_name(name) for name in room.get("lab_teachers", []))
    return reserved


def _lab_invigilators_for_room(room: dict) -> List[str]:
    """Return the faculty allowed to invigilate this lab room.

    A teacher on the no-duty list is never allotted an invigilation duty —
    not even for their own paper.  When such a teacher's students are seated
    in a lab, a co-instructor of the same lab course invigilates instead, so
    the one-invigilator-per-lab rule still holds.
    """
    teachers = list(room.get("room_teachers") or [])
    if not any(is_no_duty_member(teacher) for teacher in teachers):
        return teachers
    plan_room = room.get("plan_room") or {}
    course_codes = []
    for paper in plan_room.get("column_papers") or []:
        code = re.sub(r"-(T\d+|CS|IT)$", "", paper or "").strip()
        if code and code not in course_codes:
            course_codes.append(code)
    allowed = [teacher for teacher in teachers if not is_no_duty_member(teacher)]
    for code in course_codes:
        for instructor in store.get_instructors_for_course(code):
            if not is_no_duty_member(instructor) and instructor not in allowed:
                allowed.append(instructor)
    return allowed


def _course_codes_from_text(value: Any) -> set:
    codes = set()
    for part in str(value or "").split("/"):
        code = re.sub(r"\s*\(Sec\s+[^)]+\)$", "", part.strip(), flags=re.IGNORECASE)
        if code:
            codes.add(code.upper())
    return codes


def _entry_room_candidates(entry: dict, rooms: Iterable[dict]) -> List[dict]:
    allocated = {
        str(name).strip().lower()
        for name in (entry.get("allocated_rooms") or [])
        if str(name).strip()
    }
    entry_codes = _course_codes_from_text(entry.get("course_code"))
    matches = []
    for room in rooms:
        room_name = str(room.get("room_name") or "").strip().lower()
        if room_name and room_name in allocated:
            matches.append(room)
            continue
        plan_room = room.get("plan_room") or {}
        room_codes = set()
        for paper in plan_room.get("column_papers") or []:
            room_codes |= _course_codes_from_text(paper)
        for column in (plan_room.get("seating_sheet") or {}).get("columns") or []:
            room_codes |= _course_codes_from_text(column.get("paper"))
            room_codes |= _course_codes_from_text(column.get("course_code"))
            for paper in column.get("cell_papers") or []:
                room_codes |= _course_codes_from_text(paper)
        if entry_codes and (entry_codes & room_codes):
            matches.append(room)
    return matches


def _own_subject_rooms(context: dict, instructor: str) -> List[dict]:
    """Return the active rooms that seat a paper taught by ``instructor``.

    Per the own-subject rule, a teacher whose paper runs in a slot must be
    available in the room / hall where their taught course is examined.
    """
    normalized = normalize_name(instructor)
    if not normalized:
        return []
    rooms = []
    registry, _ = _faculty_registry()
    own_entries = [
        entry for entry in context.get("entries", [])
        if any(
            normalize_name(teacher) == normalized
            for teacher in _resolve_entry_teachers(entry, registry)
        )
    ]
    for room in context.get("rooms", []):
        teachers = room.get("room_teachers") or []
        if any(normalize_name(teacher) == normalized for teacher in teachers):
            rooms.append(room)
            continue
        if any(room in _entry_room_candidates(entry, [room]) for entry in own_entries):
            rooms.append(room)
    return rooms


def _own_subject_room_loads(room: dict) -> Dict[str, Tuple[str, int]]:
    """Return normalized teacher -> (canonical name, students seated here).

    Uses the seating sheet columns (and per-cell teachers when a column shares
    sections) so cohorts split across halls can be compared room by room; the
    fallback credits each room teacher one seat.
    """
    plan_room = room.get("plan_room") or {}
    columns = ((plan_room.get("seating_sheet") or {}).get("columns") or [])
    loads: Dict[str, Tuple[str, int]] = {}
    for column in columns:
        roll_nos = column.get("roll_nos") or []
        cell_teachers = column.get("cell_teachers") or []
        has_cell_t = bool(cell_teachers)
        if has_cell_t:
            for idx, roll in enumerate(roll_nos):
                if not roll or not str(roll).strip() or str(roll).strip().lower() == "buffer":
                    continue
                t_raw = cell_teachers[idx] if idx < len(cell_teachers) and cell_teachers[idx] else column.get("instructor") or ""
                for teacher in _split_instructor_names(t_raw):
                    normalized = normalize_name(teacher)
                    if not normalized:
                        continue
                    existing = loads.get(normalized)
                    loads[normalized] = (teacher, (existing[1] if existing else 0) + 1)
        else:
            seated = sum(
                1 for roll in roll_nos
                if roll and str(roll).strip() and str(roll).strip().lower() != "buffer"
            )
            if seated <= 0:
                continue
            for teacher in _split_instructor_names(column.get("instructor")):
                normalized = normalize_name(teacher)
                if not normalized:
                    continue
                existing = loads.get(normalized)
                loads[normalized] = (teacher, (existing[1] if existing else 0) + seated)
    if not loads:
        for teacher in room.get("room_teachers") or []:
            normalized = normalize_name(teacher)
            if normalized:
                loads.setdefault(normalized, (teacher, 1))
    return loads


def _own_subject_hall_plan(context: dict) -> Dict[str, Tuple[str, str, int]]:
    """Map normalized teacher -> (room_id, canonical name, student count).

    Every teacher listed on a scheduled paper gets one own-subject room,
    including co-teachers who do not appear in the per-student seating
    teacher column.  Teachers are first aimed at the room holding the largest
    share of their students; remaining co-teachers are spread across the
    paper's other rooms that still have invigilator capacity.
    """
    rooms = [room for room in context.get("rooms", []) if not room.get("is_lab")]
    if not rooms:
        return {}
    room_by_id = {room["room_id"]: room for room in rooms}
    loads_by_teacher: Dict[str, Dict[str, Tuple[str, int]]] = defaultdict(dict)
    for room in rooms:
        for normalized, (teacher, count) in _own_subject_room_loads(room).items():
            existing = loads_by_teacher[normalized].get(room["room_id"])
            if existing:
                loads_by_teacher[normalized][room["room_id"]] = (
                    existing[0], existing[1] + count,
                )
            else:
                loads_by_teacher[normalized][room["room_id"]] = (teacher, count)

    registry, _ = _faculty_registry()
    paper_teachers: Dict[str, Tuple[str, List[dict]]] = {}
    for entry in context.get("entries", []):
        for teacher in _resolve_entry_teachers(entry, registry):
            normalized = normalize_name(teacher)
            if not normalized:
                continue
            existing = paper_teachers.get(normalized)
            if existing:
                existing[1].append(entry)
            else:
                paper_teachers[normalized] = (teacher, [entry])

    assigned_room_count: Dict[str, int] = defaultdict(int)
    plan: Dict[str, Tuple[str, str, int]] = {}

    def _max_load(normalized: str) -> int:
        return max((count for _teacher, count in loads_by_teacher.get(normalized, {}).values()), default=0)

    ordered = sorted(set(loads_by_teacher) | set(paper_teachers), key=lambda n: (-_max_load(n), n))
    for normalized in ordered:
        paper_info = paper_teachers.get(normalized)
        load_rooms = loads_by_teacher.get(normalized, {})
        if paper_info:
            canonical = paper_info[0]
        elif load_rooms:
            canonical = next(iter(load_rooms.values()))[0]
        else:
            continue

        candidate_ids: List[str] = []
        if paper_info:
            for entry in paper_info[1]:
                for room in _entry_room_candidates(entry, rooms):
                    if room["room_id"] not in candidate_ids:
                        candidate_ids.append(room["room_id"])
        for room_id in load_rooms:
            if room_id not in candidate_ids:
                candidate_ids.append(room_id)
        if not candidate_ids:
            continue

        available = [
            room_id for room_id in candidate_ids
            if assigned_room_count[room_id] < max(1, room_by_id[room_id]["required"])
        ]
        pool = available or candidate_ids

        def _room_score(room_id: str) -> tuple:
            room = room_by_id[room_id]
            load_count = load_rooms.get(room_id, (canonical, 0))[1]
            required = max(1, room["required"])
            seated = (room.get("plan_room") or {}).get("seated", 0) or 0
            return (
                0 if load_count > 0 else 1,
                -load_count,
                assigned_room_count[room_id] / required,
                -seated,
                room.get("room_name", ""),
            )

        target_room_id = min(pool, key=_room_score)
        assigned_room_count[target_room_id] += 1
        student_count = load_rooms.get(target_room_id, (canonical, 0))[1]
        plan[normalized] = (target_room_id, canonical, student_count)
    return plan


def _ecr_relief_room(context: dict, slot_duties: Iterable[dict]) -> Optional[dict]:
    """Pick the hall where an ECR relief teacher is most valuable.

    The rotation places the relief teacher in the busiest hall that is
    still missing an invigilator, so the posted course teacher can be
    relieved to visit their students in other rooms.
    """
    duties = list(slot_duties)
    candidates = []
    for room in context.get("rooms", []):
        if room.get("is_lab"):
            continue
        assigned = sum(1 for duty in duties if duty.get("room_id") == room["room_id"])
        missing = room["required"] - assigned
        if missing <= 0:
            continue
        plan_room = room.get("plan_room") or {}
        candidates.append((
            plan_room.get("seated", 0) or 0,
            room["required"],
            room["room_name"],
            room,
        ))
    if not candidates:
        return None
    candidates.sort(key=lambda item: (-item[0], -item[1], item[2]))
    return candidates[0][3]


def _instructor_used_in_hall(
    slot_duties: Iterable[dict], context: dict, instructor: str,
) -> bool:
    normalized = normalize_name(instructor)
    for duty in slot_duties:
        if normalize_name(duty.get("instructor", "")) != normalized:
            continue
        room = next(
            (item for item in context.get("rooms", [])
             if item["room_id"] == duty.get("room_id")),
            None,
        )
        if room is None or not room.get("is_lab"):
            return True
    return False


def _unavailability_set() -> set:
    """Return {(norm_instructor, exam_date, shift)} from persisted faculty unavailability."""
    entries = set()
    try:
        for row in database.list_faculty_unavailability():
            norm = normalize_name(row.get("instructor", ""))
            dt = (row.get("exam_date") or "").strip()
            sh = (row.get("shift") or "all").strip().lower()
            if norm and dt:
                entries.add((norm, dt, sh))
    except Exception:
        pass
    return entries


def _is_unavailable(
    instructor: str,
    exam_date: str,
    is_morning: bool,
    unavail_set: Optional[set] = None,
) -> bool:
    if not instructor or not exam_date:
        return False
    norm = normalize_name(instructor)
    if not norm:
        return False
    uset = _unavailability_set() if unavail_set is None else unavail_set
    shift = "morning" if is_morning else "evening"
    return (norm, exam_date, "all") in uset or (norm, exam_date, shift) in uset


def _validate_duty(
    duty: dict,
    context: dict,
    all_duties: Iterable[dict],
    cap: int,
    ignore_id: Optional[str] = None,
    require_known_faculty: bool = False,
    require_room_capacity: bool = True,
    shift_ecr_by_key: Optional[Dict[Tuple[str, str], str]] = None,
    unavail_set: Optional[set] = None,
    allow_soft_override: bool = False,
) -> List[str]:
    """Validate one duty and return a list of human-readable hard errors."""
    errors: List[str] = []
    instructor = (duty.get("instructor") or "").strip()
    normalized = normalize_name(instructor)
    if not normalized:
        return ["Instructor name is required."]

    if duty.get("status", "assigned") not in DUTY_STATUSES:
        errors.append(
            f"Invalid duty status '{duty.get('status')}'. Allowed: {', '.join(DUTY_STATUSES)}."
        )
    notes = duty.get("notes") or ""
    if len(notes) > 2000:
        errors.append("Duty notes must be 2000 characters or fewer.")

    if context.get("error"):
        errors.append(context["error"])
        return errors

    room = next(
        (item for item in context.get("rooms", []) if item["room_id"] == duty.get("room_id")),
        None,
    )
    if not room:
        errors.append(
            f"Room '{duty.get('room_id')}' is not active in slot {duty.get('slot_id')}."
        )
        return errors

    if require_known_faculty:
        registry, _ = _faculty_registry()
        if normalized not in registry:
            errors.append(f"'{instructor}' is not a registered CS & IT faculty member.")

    is_lab = bool(room.get("is_lab"))

    own_subject = _is_own_subject(instructor, context.get("entries", []))
    role = _faculty_role(instructor)

    # Chairman/HOD and ECR duties are hard departmental rules.  A manual
    # "force" request cannot bypass them.
    if role == "chairman" and not own_subject:
        errors.append(
            f"{instructor} is the Chairman/HOD and may only hold the duty of "
            "their own exam. This rule cannot be overridden."
        )
    if role == "ecr" and not own_subject:
        errors.append(
            f"{instructor} has the ECR role and may only hold own-subject duties "
            "or the designated ECR shift. Room/lab duty overrides are not allowed."
        )
    if role == "no_duty":
        errors.append(
            f"{instructor} has the no-duty role and cannot be allotted "
            "invigilation duties. This rule cannot be overridden."
        )
    if role == "visiting" and not own_subject:
        errors.append(
            f"{instructor} (visiting staff) may only invigilate their own "
            "teaching exams. This rule cannot be overridden."
        )
    if role == "ecm" and not own_subject:
        errors.append(
            f"{instructor} is an Exam Committee Member (ECM) and may only "
            "hold the duty of their own paper. Room/lab duty overrides are "
            "not allowed."
        )

    # Rule: An active ECR Shift Incharge cannot invigilate a room/lab in that same shift.
    slot_meta = context.get("slot") or {}
    slot_date = slot_meta.get("date", "")
    slot_shift = "morning" if context.get("is_morning") else "evening"
    if not allow_soft_override:
        if slot_date and _is_unavailable(instructor, slot_date, bool(context.get("is_morning")), unavail_set):
            errors.append(
                f"{instructor} is marked unavailable on {slot_date} ({slot_shift} shift)."
            )
        if shift_ecr_by_key is None and slot_date:
            try:
                sched_rows = _compute_ecr_schedule()
                shift_ecr_by_key = {
                    (row["date"], sh): row[f"{sh}_ecr"]
                    for row in sched_rows
                    for sh in ("morning", "evening")
                    if row.get(f"{sh}_ecr") and row.get(f"{sh}_ecr") != "—"
                }
            except Exception:
                shift_ecr_by_key = {}
        active_shift_ecr = (shift_ecr_by_key or {}).get((slot_date, slot_shift), "")
        if active_shift_ecr and normalize_name(active_shift_ecr) == normalized:
            errors.append(
                f"{instructor} is assigned as ECR Shift Incharge for this shift and cannot invigilate a room/lab at the same time."
            )

        if role == "no_duty":
            errors.append(
                f"{instructor} has the no-duty role and cannot be allotted "
                "invigilation duties."
            )
        elif role == "visiting" and not own_subject:
            errors.append(
                f"{instructor} (visiting staff) may only invigilate their own "
                "teaching exams."
            )
        elif role == "chairman" and not own_subject:
            errors.append(
                f"{instructor} is the Chairman/HOD and may only hold the duty of "
                "their own exam."
            )
        elif role == "ecm" and not own_subject:
            errors.append(
                f"{instructor} is an Exam Committee Member (ECM) and may only "
                "hold the duty of their own paper."
            )

        # Own-subject placement: a teacher whose paper runs in this slot must be
        # in the room / hall where their taught course is seated.
        if own_subject and not is_lab and role != "no_duty":
            own_rooms = _own_subject_rooms(context, instructor)
            if own_rooms and room not in own_rooms:
                errors.append(
                    f"{instructor} must invigilate the room where their taught "
                    f"course is seated ({', '.join(item['room_name'] for item in own_rooms)})."
                )

        if not is_lab and normalized in _reserved_lab_teachers(context):
            errors.append(
                f"{instructor} is required as the course instructor for a lab in this slot."
            )

    for other in all_duties:
        if other.get("id") == ignore_id:
            continue
        if other.get("slot_id") != duty.get("slot_id"):
            continue
        if normalize_name(other.get("instructor", "")) != normalized:
            continue
        errors.append(
            f"{instructor} is already assigned in slot {duty.get('slot_id')}."
        )
        break

    if require_room_capacity:
        existing = _room_duties(all_duties, duty.get("slot_id"), duty.get("room_id"), ignore_id)
        if len(existing) >= room["required"]:
            errors.append(
                f"{room['room_name']} already has {len(existing)} invigilator(s); "
                f"the policy requires {room['required']}."
            )

    effective_cap = _faculty_cap(instructor, cap)
    _total, counted = _duty_load(instructor, all_duties, ignore_id)
    if not allow_soft_override and not own_subject and counted >= effective_cap and duty.get("source") == "manual":
        if role == "senior":
            errors.append(
                f"{instructor} has reached the {effective_cap}-extra-duty limit "
                "for the most-senior faculty."
            )
        else:
            errors.append(
                f"{instructor} has reached the {effective_cap}-extra-duty cap. "
                "Own-subject duties are exempt, but this assignment is an extra duty."
            )
    return errors


def _tier_rank(name: str, current_count: int, effective_cap: int) -> int:
    """Tiered candidate ranking according to departmental policy:
    1. Lecturers assigned first up to 3 duties.
    2. Assistant & Associate Professors assigned up to 2 duties.
    3. Professors assigned up to 1 duty (only after lecturers have 3 and assist/assoc have 2).
    4. Lecturers filled up to 5 duties.
    5. Assistant Professors filled up to 4 duties.
    6. Associate Professors filled up to 2 duties.
    Overflow (all quotas reached):
    Round-wise across all eligible teaching faculty, junior-first within each round:
    Lecturers, then Assistant Professors, then Associate Professors, then Professors
    each receive one extra duty before anyone receives a second overflow duty.
    """
    role = _faculty_role(name)
    if role in ("visiting", "chairman", "no_duty", "ecr", "ecm"):
        return 999
    cat = _teacher_category(name)
    if cat in ("visiting", "chairman"):
        return 999

    if current_count < effective_cap:
        if cat == "lecturer" and current_count < 3:
            return 1
        if cat in ("assistant", "associate") and current_count < 2:
            return 2
        if cat == "professor" and current_count < 1:
            return 3
        if cat == "lecturer" and current_count < 5:
            return 4
        if cat == "assistant" and current_count < 4:
            return 5
        return 6
    over_rank = {"lecturer": 0, "assistant": 1, "associate": 2, "professor": 3}
    diff = max(0, current_count - effective_cap)
    return 100 + diff * 10 + over_rank.get(cat, 4)


def _precompute_expected_own_duties(target_slots: List[dict], contexts: Dict[str, dict]) -> Dict[str, int]:
    """Precompute expected own-subject duty counts for all instructors across target slots.
    
    Used to balance total overall workload (own subject + extra duties) when assigning duties,
    ensuring teachers with fewer own-subject exams (e.g. Umer Aftab, Abid Jamil) are prioritized
    for remaining/overflow duties so no faculty member is overloaded with high total duties.
    """
    expected = defaultdict(int)
    for slot in target_slots:
        context = contexts.get(slot.get("id", ""))
        if not context:
            continue
        for room in context.get("rooms", []):
            if room.get("is_lab"):
                lab_teachers = _lab_invigilators_for_room(room)
                if lab_teachers:
                    expected[normalize_name(lab_teachers[0])] += 1
        own_plan = _own_subject_hall_plan(context)
        for normalized_teacher in own_plan:
            expected[normalized_teacher] += 1
    return dict(expected)


def _precompute_expected_own_by_slot(target_slots: List[dict], contexts: Dict[str, dict]) -> Dict[str, Dict[str, int]]:
    """Return {slot_id: {normalized_teacher: expected_own_count_in_slot}}."""
    by_slot: Dict[str, Dict[str, int]] = {}
    for slot in target_slots:
        sid = slot.get("id", "")
        context = contexts.get(sid)
        if not context:
            continue
        slot_own: Dict[str, int] = defaultdict(int)
        for room in context.get("rooms", []):
            if room.get("is_lab"):
                lab_teachers = _lab_invigilators_for_room(room)
                if lab_teachers:
                    slot_own[normalize_name(lab_teachers[0])] += 1
        own_plan = _own_subject_hall_plan(context)
        for normalized_teacher in own_plan:
            slot_own[normalized_teacher] += 1
        by_slot[sid] = dict(slot_own)
    return by_slot


def _candidate_sort_key(
    name: str,
    counts: Dict[str, int],
    context: dict,
    allow_overflow: bool = False,
    expected_own_duties: Optional[Dict[str, int]] = None,
    projected_daily_duties: Optional[Dict[str, int]] = None,
) -> tuple:
    normalized = normalize_name(name)
    current_count = counts.get(normalized, 0)
    effective_cap = _faculty_cap(name)
    tier = _tier_rank(name, current_count, effective_cap)
    role = _faculty_role(name)
    # Dire-need seniors come last: they are only allotted duties once every
    # other eligible teacher has already been considered.
    role_rank = 1 if role == "senior" else 0
    # Regular senior professors still get morning priority.
    senior_morning = (is_senior(name) or _teacher_category(name) == "professor") and role == "regular"
    # Seniors first in the morning, non-seniors first in the afternoon.
    senior_priority = 0 if senior_morning == context.get("is_morning", False) else 1

    # Soft 2-duties/day balance rule: prioritize teachers whose projected duties today
    # (already assigned today + remaining own-subject duties later today) are under 2.
    # Falls back to >=2 only when all eligible <2/day teachers are exhausted/busy.
    daily_load = (projected_daily_duties or {}).get(normalized, 0)
    daily_over_cap = 1 if daily_load >= 2 else 0

    # Total workload includes both expected own-subject duties and extra duties assigned so far.
    # Prioritizes teachers whose overall total duties is lower to balance total workload evenly.
    own_count = (expected_own_duties or {}).get(normalized, 0)
    total_duties = own_count + current_count
    total_cap = _rank_total_cap(name)
    if total_cap is None or expected_own_duties is None:
        total_excess = 0
    else:
        # A candidate already at the cap would exceed it with one more duty.
        total_excess = max(0, total_duties - total_cap + 1)
    total_over_cap = 1 if total_excess > 0 else 0

    return (
        role_rank,
        daily_over_cap,
        total_over_cap,
        total_excess,
        tier,
        senior_priority,
        total_duties,
        daily_load,
        current_count,
        normalized,
    )


def _eligible_candidates(
    context: dict,
    used_this_slot: set,
    counts: Dict[str, int],
    cap: int,
    all_duties: Optional[Iterable[dict]] = None,
    allow_ecr: bool = False,
    allow_overflow: bool = False,
    expected_own_duties: Optional[Dict[str, int]] = None,
    projected_daily_duties: Optional[Dict[str, int]] = None,
) -> List[str]:
    """Return faculty eligible for an *extra* invigilation duty in this slot.

    Chairman/HOD, visiting faculty, and no-duty teachers are
    never allotted extra duties.  Own-subject teachers are reserved for the
    room / hall where their taught course is seated, so they are not generic
    candidates either.  ECR members are only used as a last resort here
    (their duties normally come from the rotation), and dire-need seniors
    sort after everyone else.
    """
    registry, _ = _faculty_registry()
    reserved_labs = _reserved_lab_teachers(context)
    unavail_set = _unavailability_set()
    slot_date = (context.get("slot") or {}).get("date", "")
    slot_morning = bool(context.get("is_morning", False))
    duty_list = list(all_duties) if all_duties is not None else []
    candidates = []
    for normalized, name in registry.items():
        if normalized in used_this_slot:
            continue
        if _is_unavailable(name, slot_date, slot_morning, unavail_set):
            continue
        if normalized in reserved_labs:
            continue
        role = _faculty_role(name)
        if role in {"no_duty", "visiting", "chairman", "ecm"}:
            continue
        if role == "ecr" and not allow_ecr:
            continue
        cat = _teacher_category(name)
        if cat in {"visiting", "chairman"}:
            continue
        if _is_own_subject(name, context.get("entries", [])):
            continue
        if not allow_overflow and _cap_reached(name, duty_list, cap=_faculty_cap(name, cap)):
            continue
        if not allow_overflow and expected_own_duties is not None:
            total_cap = _rank_total_cap(name)
            if total_cap is not None:
                projected_total = expected_own_duties.get(normalized, 0) + counts.get(normalized, 0)
                if projected_total >= total_cap:
                    continue
        candidates.append(name)
    candidates.sort(
        key=lambda name: _candidate_sort_key(
            name, counts, context,
            allow_overflow=allow_overflow,
            expected_own_duties=expected_own_duties,
            projected_daily_duties=projected_daily_duties,
        )
    )
    return candidates


# ---------------------------------------------------------------------------
# Response enrichment and health reporting
# ---------------------------------------------------------------------------
def _enrich_duty(
    duty: dict,
    context: Optional[dict] = None,
    ecr_by_date: Optional[Dict[str, dict]] = None,
) -> dict:
    slot = (context or {}).get("slot") or store.get_time_slot(duty["slot_id"]) or {}
    room_source = store.get_room(duty["room_id"]) or {}
    plan_room = {}
    required = _room_required(room_source, plan_room)
    if context:
        room = next(
            (item for item in context.get("rooms", []) if item["room_id"] == duty["room_id"]),
            None,
        )
        if room:
            required = room["required"]
            plan_room = room.get("plan_room") or {}
    stored_type = duty.get("duty_type") or ""
    is_ecr_rotation = stored_type == "ecr_rotation"
    own_subject = (
        stored_type == "own_subject"
        or (stored_type != "ecr_rotation" and _is_own_subject(
            duty.get("instructor", ""), (context or {}).get("entries", [])
        ))
    )
    is_morning = _is_morning(slot) if slot else False
    warnings = []
    instructor_role = _faculty_role(duty.get("instructor", ""))
    if (
        is_senior(duty.get("instructor", ""))
        and instructor_role == "regular"
        and not is_morning
    ):
        warnings.append("Senior professor assigned outside the preferred morning slots.")
    if duty.get("source") == "manual":
        warnings.append("Manual override: preserved during recalculation unless released.")
    shift_key = "morning_ecr" if is_morning else "evening_ecr"
    ecr_incharge = (ecr_by_date or {}).get(slot.get("date", ""), {}).get(shift_key, "—")
    return {
        **duty,
        "source": duty.get("source", "auto"),
        "is_counted": 0 if is_ecr_rotation else int(not own_subject),
        "duty_type": "ecr_rotation" if is_ecr_rotation else (
            "own_subject" if own_subject else "extra"
        ),
        "notes": duty.get("notes") or "",
        "updated_at": duty.get("updated_at") or duty.get("created_at", ""),
        "slot_date": slot.get("date", ""),
        "slot_start_time": slot.get("start_time", ""),
        "slot_end_time": slot.get("end_time", ""),
        "slot_label": slot.get("label", ""),
        "slot_is_morning": is_morning,
        "ecr_incharge": ecr_incharge,
        "room_name": room_source.get("name") or plan_room.get("room_name") or duty["room_id"],
        "room_type": room_source.get("room_type") or plan_room.get("room_type") or "hall",
        "required_invigilators": required,
        "faculty_role": instructor_role,
        "is_ecr": instructor_role == "ecr",
        "is_ecm": instructor_role == "ecm",
        "is_no_duty": instructor_role == "no_duty",
        "is_chairman": instructor_role == "chairman",
        "is_visiting": instructor_role == "visiting",
        "is_senior_role": instructor_role == "senior",
        "is_senior": instructor_role == "senior" or is_senior(duty.get("instructor", "")),
        "is_ecr_rotation": is_ecr_rotation,
        "warnings": warnings,
    }


def _issue(
    severity: str,
    code: str,
    message: str,
    duty: Optional[dict] = None,
    slot_id: str = "",
    room_id: str = "",
    instructor: str = "",
) -> dict:
    return {
        "severity": severity,
        "code": code,
        "message": message,
        "duty_id": (duty or {}).get("id", ""),
        "slot_id": (duty or {}).get("slot_id", slot_id),
        "room_id": (duty or {}).get("room_id", room_id),
        "instructor": (duty or {}).get("instructor", instructor),
    }


def _validate_roster(
    duties: List[dict],
    contexts: Dict[str, dict],
    cap: int,
    coverage_slot_ids: Optional[set] = None,
    shift_ecr_by_key: Optional[Dict[Tuple[str, str], str]] = None,
) -> List[dict]:
    issues: List[dict] = []
    unavail_set = _unavailability_set()
    if shift_ecr_by_key is None:
        try:
            sched_rows = _compute_ecr_schedule(duties=duties)
            shift_ecr_by_key = {
                (row["date"], sh): row[f"{sh}_ecr"]
                for row in sched_rows
                for sh in ("morning", "evening")
                if row.get(f"{sh}_ecr") and row.get(f"{sh}_ecr") != "—"
            }
        except Exception:
            shift_ecr_by_key = {}
    by_slot: Dict[str, List[dict]] = defaultdict(list)
    for duty in duties:
        by_slot[duty["slot_id"]].append(duty)

    for duty in duties:
        context = contexts.get(duty["slot_id"])
        if not context:
            issues.append(_issue(
                "error", "unknown_slot",
                f"Duty references slot {duty['slot_id']} which is not in the active datesheet.",
                duty,
            ))
            continue
        if context.get("error"):
            issues.append(_issue("error", "slot_unavailable", context["error"], duty))
            continue
        for message in _validate_duty(
            duty, context, duties, cap, ignore_id=duty["id"],
            require_known_faculty=False, require_room_capacity=True,
            shift_ecr_by_key=shift_ecr_by_key,
            unavail_set=unavail_set,
            allow_soft_override=(duty.get("source") == "manual"),
        ):
            issues.append(_issue("error", "invalid_duty", message, duty))
        duty_role = _faculty_role(duty.get("instructor", ""))
        if (
            is_senior(duty.get("instructor", ""))
            and duty_role == "regular"
            and not context["is_morning"]
        ):
            issues.append(_issue(
                "warning", "senior_afternoon",
                f"Senior professor {duty['instructor']} is assigned to an afternoon slot.",
                duty,
            ))

    # Room-level coverage checks.  A targeted recalculation only validates
    # coverage for the slots it actually regenerated; duties in other slots
    # are still validated above for room, clash, ECR, and cap violations.
    for slot_id, context in contexts.items():
        if coverage_slot_ids is not None and slot_id not in coverage_slot_ids:
            continue
        if context.get("error"):
            continue
        slot_duties = by_slot.get(slot_id, [])
        for room in context.get("rooms", []):
            assigned = [
                duty for duty in slot_duties if duty["room_id"] == room["room_id"]
            ]
            if len(assigned) < room["required"]:
                issues.append(_issue(
                    "error", "understaffed_room",
                    f"{room['room_name']} in slot {slot_id} has {len(assigned)} "
                    f"invigilator(s); {room['required']} required.",
                    slot_id=slot_id, room_id=room["room_id"],
                ))
            elif len(assigned) > room["required"]:
                issues.append(_issue(
                    "error", "overstaffed_room",
                    f"{room['room_name']} in slot {slot_id} has {len(assigned)} "
                    f"invigilator(s); only {room['required']} allowed.",
                    slot_id=slot_id, room_id=room["room_id"],
                ))
        known_room_ids = {room["room_id"] for room in context.get("rooms", [])}
        for duty in slot_duties:
            if duty["room_id"] not in known_room_ids:
                issues.append(_issue(
                    "error", "inactive_room",
                    f"Room {duty['room_id']} is not active in slot {slot_id}.",
                    duty,
                ))

    # Slot-level duplicate checks are handled per duty above.  Lab instructors
    # may appear in multiple lab rooms when a lab paper is split; halls cannot.
    # Per-teacher caps (own-paper duties exempt): admin overrides replace the
    # default cap; dire-need seniors use their tighter limit.
    seen_names: Dict[str, str] = {}
    for duty in duties:
        normalized = normalize_name(duty.get("instructor", ""))
        if normalized and normalized not in seen_names:
            seen_names[normalized] = duty.get("instructor", "")
    for normalized, name in seen_names.items():
        effective_cap = _faculty_cap(name)
        _total, counted = _duty_load(name, duties)
        if counted > effective_cap:
            issues.append(_issue(
                "warning", "cap_exceeded_overflow",
                f"{name} has {counted} counted extra duties (base quota is "
                f"{effective_cap}) due to department quota overflow.",
                instructor=name,
            ))

    # ECR rotation: at most one relief duty (rotation or extra) per slot.
    ecr_by_slot: Dict[str, List[dict]] = defaultdict(list)
    for duty in duties:
        if duty.get("duty_type") == "ecr_rotation" or (
            _faculty_role(duty.get("instructor", "")) == "ecr"
            and duty.get("duty_type") == "extra"
        ):
            ecr_by_slot[duty["slot_id"]].append(duty)
    for slot_id, slot_ecr in ecr_by_slot.items():
        if len(slot_ecr) > 1:
            issues.append(_issue(
                "warning", "multiple_ecr_duties",
                f"Slot {slot_id} has {len(slot_ecr)} ECR relief duties; the "
                "rotation allots one ECR teacher per slot.",
                slot_id=slot_id,
            ))

    # De-duplicate identical issues while preserving order.
    unique = []
    seen_keys = set()
    for issue in issues:
        key = (
            issue["severity"], issue["code"], issue["message"],
            issue["slot_id"], issue["room_id"], issue["instructor"],
        )
        if key in seen_keys:
            continue
        seen_keys.add(key)
        unique.append(issue)
    return unique


def _slot_requirements(
    contexts: Dict[str, dict],
    duties: List[dict],
    ecr_by_date: Optional[Dict[str, dict]] = None,
) -> List[dict]:
    if ecr_by_date is None:
        try:
            sched = _compute_ecr_schedule(state=datesheet_state, duties=duties)
            ecr_by_date = {r["date"]: r for r in sched}
        except Exception:
            ecr_by_date = {}
    by_room: Dict[Tuple[str, str], int] = defaultdict(int)
    for duty in duties:
        by_room[(duty["slot_id"], duty["room_id"])] += 1
    result = []
    for slot_id, context in contexts.items():
        slot = context["slot"]
        rooms = []
        for room in context.get("rooms", []):
            assigned = by_room.get((slot_id, room["room_id"]), 0)
            rooms.append({
                "room_id": room["room_id"],
                "room_name": room["room_name"],
                "room_type": room["room_type"],
                "is_lab": room["is_lab"],
                "required": room["required"],
                "assigned": assigned,
                "missing": max(0, room["required"] - assigned),
                "overstaffed": max(0, assigned - room["required"]),
                "lab_teachers": room.get("lab_teachers", []),
            })
        rooms.sort(key=lambda item: (0 if item["is_lab"] else 1, item["room_name"]))
        is_morning = context.get("is_morning", False)
        shift_key = "morning_ecr" if is_morning else "evening_ecr"
        ecr_info = (ecr_by_date or {}).get(slot.get("date", ""), {})
        ecr_incharge = ecr_info.get(shift_key) or "—"
        result.append({
            "slot_id": slot_id,
            "date": slot.get("date", ""),
            "start_time": slot.get("start_time", ""),
            "end_time": slot.get("end_time", ""),
            "label": slot.get("label", ""),
            "is_morning": is_morning,
            "ecr_incharge": ecr_incharge,
            "error": context.get("error", ""),
            "rooms": rooms,
        })
    result.sort(key=lambda item: (item["date"], item["start_time"], item["slot_id"]))
    return result


def _faculty_workload(
    duties: List[dict],
    cap: int = MAX_EXTRA_DUTIES,
    ecr_schedule: Optional[List[dict]] = None,
) -> List[dict]:
    registry, courses = _faculty_registry()
    # Include any historical duty holder who may no longer have an assignment.
    for duty in duties:
        name = (duty.get("instructor") or "").strip()
        if name:
            registry.setdefault(normalize_name(name), name)

    if ecr_schedule is None:
        try:
            ecr_schedule = _compute_ecr_schedule(state=datesheet_state, duties=duties)
        except Exception:
            ecr_schedule = []

    ecr_shift_counts: Dict[str, int] = defaultdict(int)
    for row in ecr_schedule or []:
        for key in ("morning_ecr", "evening_ecr"):
            m_name = (row.get(key) or "").strip()
            if m_name and m_name != "—":
                ecr_shift_counts[normalize_name(m_name)] += 1

    extra_counts = _extra_duty_counts(duties)
    own_counts: Dict[str, int] = defaultdict(int)
    ecr_rotation_counts: Dict[str, int] = defaultdict(int)
    for duty in duties:
        normalized = normalize_name(duty.get("instructor", ""))
        if duty.get("duty_type") == "ecr_rotation":
            ecr_rotation_counts[normalized] += 1
        elif not _duty_is_counted(duty):
            own_counts[normalized] += 1
    result = []
    for normalized, name in registry.items():
        role = _faculty_role(name)
        extra = extra_counts.get(normalized, 0)
        own = own_counts.get(normalized, 0)
        ecr_rotation = max(ecr_shift_counts.get(normalized, 0), ecr_rotation_counts.get(normalized, 0))
        total_duties_val = extra + own + ecr_rotation
        effective_cap = _faculty_cap(name, cap)
        if role == "no_duty":
            reason = (
                "No-duty role: no invigilation duty is allotted; they only "
                "visit their own exam venue to handle student queries."
            )
        elif role == "chairman":
            reason = (
                "Chairman/HOD: one duty only — their own exam."
            )
        elif role == "visiting":
            reason = "Visiting faculty are only allotted duty in their own exam."
        elif role == "senior":
            reason = (
                "Most-senior faculty: at most two extra duties, allotted only "
                "when other teachers are already carrying extra load."
            )
        elif role == "ecr":
            reason = (
                "ECR Shift Incharge: shifts are balanced equally across all ECR members; "
                "never takes room invigilation during an ECR shift and never takes ECR during own exams."
            )
        elif role == "ecm":
            reason = (
                "Exam Committee Member: own paper only; no extra room/lab duties. "
                "ECR shift is possible only by manual override."
            )
        else:
            reason = ""
        used = extra
        result.append({
            "name": name,
            "normalized_name": normalized,
            "faculty_role": role,
            "is_ecr": role == "ecr",
            "is_no_duty": role == "no_duty",
            "is_chairman": role == "chairman",
            "is_visiting": role == "visiting",
            "is_ecm": role == "ecm",
            "is_senior_role": role == "senior",
            "is_senior": role == "senior" or is_senior(name),
            "eligible_for_hall": role in {"regular", "ecr", "senior"},
            "exemption_reason": reason,
            "max_duties": effective_cap,
            "courses": sorted(courses.get(normalized, set())),
            "total_duties": total_duties_val,
            "extra_duties": extra,
            "own_subject_duties": own,
            "ecr_rotation_duties": ecr_rotation,
            "remaining_extra_capacity": max(0, effective_cap - used),
        })
    result.sort(key=lambda item: (
        item["is_no_duty"], item["is_ecr"],
        -item["extra_duties"], item["normalized_name"],
    ))
    return result


def list_duties(slot_id: Optional[str] = None, instructor: Optional[str] = None) -> List[dict]:
    """Return duties enriched with slot, room, and policy metadata."""
    duties = database.get_invigilation_duties(slot_id=slot_id, instructor=instructor)
    state = datesheet_state
    contexts: Dict[str, dict] = {}
    for duty in duties:
        sid = duty["slot_id"]
        if sid in contexts:
            continue
        slot = store.get_time_slot(sid)
        contexts[sid] = _safe_context(slot, state) if slot else {}
    enriched = [_enrich_duty(duty, contexts.get(duty["slot_id"])) for duty in duties]
    enriched.sort(key=lambda duty: (
        duty.get("slot_date", ""), duty.get("slot_start_time", ""),
        duty.get("room_name", ""), normalize_name(duty.get("instructor", "")),
    ))
    return enriched


def _build_shift_ecr_assignments(
    target_slots: List[dict],
    current_state: dict,
    preserved_manual: Optional[List[dict]] = None,
    contexts: Optional[Dict[str, dict]] = None,
) -> Dict[Tuple[str, str], str]:
    """Computes a fair, balanced, alternating morning/evening shift ECR assignment.

    Rulings enforced:
    1. Anti-Same-Day Rule: A member assigned to the Morning shift on a date CANNOT be assigned to Evening on that same date.
    2. Own-Exam Exclusion: An ECR member never takes ECR duty in a shift where their taught course exam runs.
    3. Equal Workload & Alternating Rotation: Total ECR duties across all exam days are divided equally among available ECR members without favoritism.
    4. ECR-Only Rule: only faculty with the ECR role can take ECR duty.
       ECM members never enter this automatic pool; they may only be placed in
       the ECR Control Room through an explicit manual shift override.
    """
    registry_all, _ = _faculty_registry()
    ecr_members = _ecr_rotation_order(registry_all)
    if not ecr_members:
        return {}

    datesheet_entries = (current_state or {}).get("datesheet", [])

    def _slot_entries(s):
        if contexts and s["id"] in contexts:
            return contexts[s["id"]].get("entries", [])
        return [e for e in datesheet_entries if e.get("slot_id") == s["id"]]

    # Group target slots by date and shift
    slots_by_date: Dict[str, Dict[str, list]] = defaultdict(lambda: {"morning": [], "evening": []})
    for s in sorted(target_slots, key=lambda s: (s.get("date", ""), s.get("start_time", ""))):
        shift = "morning" if _is_morning(s) else "evening"
        slots_by_date[s["date"]][shift].append(s)

    assigned: Dict[Tuple[str, str], str] = {}
    manual_members: set = set()
    duties_count = {m: 0 for m in ecr_members}
    slot_load = {m: 0 for m in ecr_members}
    own_load = {m: 0 for m in ecr_members}
    seen_own_slots = set()
    for s in target_slots:
        s_entries = _slot_entries(s)
        for m in ecr_members:
            if (m, s["id"]) not in seen_own_slots and _is_own_subject(m, s_entries):
                own_load[m] += 1
                seen_own_slots.add((m, s["id"]))
    rot_order = {m: i for i, m in enumerate(ecr_members)}

    # Account for explicit ECR shift overrides first, then any preserved manual ECR duties.
    unavail_set = _unavailability_set()
    for ov in database.list_ecr_shift_overrides():
        ov_date = (ov.get("exam_date") or "").strip()
        ov_shift = (ov.get("shift") or "").strip().lower()
        ov_inst = _canonical_faculty_name(ov.get("instructor", ""), registry_all) or ov.get("instructor", "")
        s_key = (ov_date, ov_shift)
        if ov_date in slots_by_date and ov_inst:
            assigned[s_key] = ov_inst
            manual_members.add(ov_inst)
            if ov_inst in duties_count:
                duties_count[ov_inst] += 1
                slot_load[ov_inst] += len(slots_by_date[ov_date].get(ov_shift, []))

    if preserved_manual:
        for d in preserved_manual:
            if d.get("source") == "manual" and (
                d.get("duty_type") == "ecr_rotation"
                or _faculty_role(d.get("instructor", "")) in ("ecr", "ecm")
            ):
                slot = store.get_time_slot(d.get("slot_id", ""))
                inst = d.get("instructor", "")
                if slot and inst:
                    shift = "morning" if _is_morning(slot) else "evening"
                    s_key = (slot["date"], shift)
                    if s_key not in assigned:
                        assigned[s_key] = inst
                        manual_members.add(inst)
                        if inst in duties_count:
                            duties_count[inst] += 1
                            slot_load[inst] += len(slots_by_date[slot["date"]][shift])

    last_assigned_idx = -1
    for date_str in sorted(slots_by_date.keys()):
        shifts = slots_by_date[date_str]
        m_slots = shifts["morning"]
        e_slots = shifts["evening"]

        m_key = (date_str, "morning")
        e_key = (date_str, "evening")

        m_manual = assigned.get(m_key)
        e_manual = assigned.get(e_key)

        m_entries = [e for s in m_slots for e in _slot_entries(s)]
        e_entries = [e for s in e_slots for e in _slot_entries(s)]

        m_free = [
            m for m in ecr_members
            if not _is_own_subject(m, m_entries) and not _is_unavailable(m, date_str, True, unavail_set)
        ] if m_slots else []
        e_free = [
            m for m in ecr_members
            if not _is_own_subject(m, e_entries) and not _is_unavailable(m, date_str, False, unavail_set)
        ] if e_slots else []

        def _single_score(member, add_slots):
            manual_member = member in manual_members
            return (
                1 if manual_member else 0,
                duties_count[member],
                slot_load[member] + add_slots,
                duties_count[member] + own_load[member],
                (rot_order[member] - last_assigned_idx) % len(ecr_members),
            )

        if m_slots and e_slots:
            if m_manual and e_manual:
                continue
            elif m_manual:
                eligible_e = [e for e in e_free if e != m_manual]
                eligible_e.sort(key=lambda e: _single_score(e, len(e_slots)))
                if eligible_e:
                    chosen = eligible_e[0]
                    assigned[e_key] = chosen
                    duties_count[chosen] += 1
                    slot_load[chosen] += len(e_slots)
                    last_assigned_idx = rot_order[chosen]
            elif e_manual:
                eligible_m = [m for m in m_free if m != e_manual]
                eligible_m.sort(key=lambda m: _single_score(m, len(m_slots)))
                if eligible_m:
                    chosen = eligible_m[0]
                    assigned[m_key] = chosen
                    duties_count[chosen] += 1
                    slot_load[chosen] += len(m_slots)
                    last_assigned_idx = rot_order[chosen]
            else:
                # Both shifts need assignment on this date: strictly ensure morning != evening
                # and never place an ECR member in a shift where they teach their own paper.
                valid_pairs = [(m, e) for m in m_free for e in e_free if m != e]

                if valid_pairs:
                    def pair_score(p):
                        m, e = p
                        peak_shifts = max(duties_count[m] + 1, duties_count[e] + 1)
                        peak_slots = max(slot_load[m] + len(m_slots), slot_load[e] + len(e_slots))
                        peak_overall = max(duties_count[m] + 1 + own_load[m], duties_count[e] + 1 + own_load[e])
                        total_shifts = duties_count[m] + duties_count[e]
                        total_slots = slot_load[m] + slot_load[e]
                        rot_step = ((rot_order[m] - last_assigned_idx) % len(ecr_members))
                        return (
                            1 if m in manual_members else 0,
                            1 if e in manual_members else 0,
                            peak_shifts, peak_slots, total_shifts, peak_overall,
                            total_slots, rot_step,
                        )

                    valid_pairs.sort(key=pair_score)
                    m_chosen, e_chosen = valid_pairs[0]
                    assigned[m_key] = m_chosen
                    assigned[e_key] = e_chosen
                    duties_count[m_chosen] += 1
                    duties_count[e_chosen] += 1
                    slot_load[m_chosen] += len(m_slots)
                    slot_load[e_chosen] += len(e_slots)
                    last_assigned_idx = rot_order[e_chosen]
                elif m_free:
                    m_free.sort(key=lambda m: _single_score(m, len(m_slots)))
                    chosen = m_free[0]
                    assigned[m_key] = chosen
                    duties_count[chosen] += 1
                    slot_load[chosen] += len(m_slots)
                    last_assigned_idx = rot_order[chosen]
                elif e_free:
                    e_free.sort(key=lambda e: _single_score(e, len(e_slots)))
                    chosen = e_free[0]
                    assigned[e_key] = chosen
                    duties_count[chosen] += 1
                    slot_load[chosen] += len(e_slots)
                    last_assigned_idx = rot_order[chosen]
        elif m_slots:
            if not m_manual and m_free:
                m_free.sort(key=lambda m: _single_score(m, len(m_slots)))
                chosen = m_free[0]
                assigned[m_key] = chosen
                duties_count[chosen] += 1
                slot_load[chosen] += len(m_slots)
                last_assigned_idx = rot_order[chosen]
        elif e_slots:
            if not e_manual and e_free:
                e_free.sort(key=lambda e: _single_score(e, len(e_slots)))
                chosen = e_free[0]
                assigned[e_key] = chosen
                duties_count[chosen] += 1
                slot_load[chosen] += len(e_slots)
                last_assigned_idx = rot_order[chosen]

    return assigned


def _compute_ecr_schedule(state: Optional[dict] = None, duties: Optional[List[dict]] = None) -> List[dict]:
    """Return shift-based ECR rotation schedule for all active exam dates.
    Each day has exactly 2 ECR duties:
    - 1 for Morning shift (all morning slots)
    - 1 for Evening shift (all evening slots)
    """
    current_state = state if state is not None else datesheet_state
    if not current_state or not current_state.get("datesheet"):
        return []
    active_duties = duties if duties is not None else database.get_invigilation_duties()

    all_slots = store.get_time_slots()
    used_slot_ids = {e["slot_id"] for e in current_state.get("datesheet", [])}
    active_slots = [s for s in all_slots if s["id"] in used_slot_ids]
    active_slots.sort(key=lambda s: (s["date"], s["start_time"]))

    slots_by_date: Dict[str, Dict[str, list]] = defaultdict(lambda: {"morning": [], "evening": []})
    for s in active_slots:
        shift = "morning" if _is_morning(s) else "evening"
        slots_by_date[s["date"]][shift].append(s)

    # Use the unified fair, anti-same-day assignment algorithm (respecting manual ECR overrides)
    assigned = _build_shift_ecr_assignments(active_slots, current_state, preserved_manual=active_duties)
    override_keys = {
        ((ov.get("exam_date") or "").strip(), (ov.get("shift") or "").strip().lower())
        for ov in database.list_ecr_shift_overrides()
    }

    schedule = []
    for date_str in sorted(slots_by_date.keys()):
        shifts_data = slots_by_date[date_str]
        morning_slots = shifts_data["morning"]
        evening_slots = shifts_data["evening"]

        morning_ecr = assigned.get((date_str, "morning"), "—") if morning_slots else "—"
        evening_ecr = assigned.get((date_str, "evening"), "—") if evening_slots else "—"

        day_name = ""
        try:
            day_name = datetime.date.fromisoformat(date_str).strftime("%A")
        except Exception:
            pass

        schedule.append({
            "date": date_str,
            "day": day_name,
            "formatted_date": f"{date_str} ({day_name})" if day_name else date_str,
            "morning_slots": [f"{s.get('label') or s['id']} ({s['start_time']} - {s['end_time']})" for s in morning_slots],
            "evening_slots": [f"{s.get('label') or s['id']} ({s['start_time']} - {s['end_time']})" for s in evening_slots],
            "morning_slots_count": len(morning_slots),
            "evening_slots_count": len(evening_slots),
            "morning_ecr": morning_ecr or "—",
            "evening_ecr": evening_ecr or "—",
            "morning_is_manual": (date_str, "morning") in override_keys,
            "evening_is_manual": (date_str, "evening") in override_keys,
            "relief_room": "Room 26",
        })
    return schedule


def get_roster_summary() -> dict:
    """Return the complete roster, health issues, slot coverage, and workload."""
    state = datesheet_state
    if not state.get("datesheet"):
        saved = database.load_datesheet()
        if saved and saved.get("status") == "PUBLISHED":
            datesheet_state.clear()
            datesheet_state.update(saved)
            state = datesheet_state
    duties = database.get_invigilation_duties()
    contexts: Dict[str, dict] = {}
    if state.get("status") == "PUBLISHED" and state.get("datesheet"):
        for slot in _selected_slots(state):
            contexts[slot["id"]] = _safe_context(slot, state)
    ecr_sched = _compute_ecr_schedule(state, duties)
    ecr_by_date = {row["date"]: row for row in ecr_sched}
    shift_ecr_by_key = {
        (row["date"], sh): row[f"{sh}_ecr"]
        for row in ecr_sched
        for sh in ("morning", "evening")
        if row.get(f"{sh}_ecr") and row.get(f"{sh}_ecr") != "—"
    }
    issues = _validate_roster(duties, contexts, MAX_EXTRA_DUTIES, shift_ecr_by_key=shift_ecr_by_key)
    enriched = [_enrich_duty(duty, contexts.get(duty["slot_id"]), ecr_by_date) for duty in duties]
    enriched.sort(key=lambda duty: (
        duty.get("slot_date", ""), duty.get("slot_start_time", ""),
        duty.get("room_name", ""), normalize_name(duty.get("instructor", "")),
    ))
    slots = _slot_requirements(contexts, duties, ecr_by_date)
    faculty = _faculty_workload(duties, ecr_schedule=ecr_sched)
    own_subject_count = sum(1 for duty in duties if _duty_is_counted(duty) == False and duty.get("duty_type") != "ecr_rotation")
    ecr_shift_count = sum(
        1 for row in ecr_sched for key in ("morning_ecr", "evening_ecr")
        if row.get(key) and row.get(key) != "—"
    )
    ecr_rotation_count = ecr_shift_count
    extra_count = sum(1 for duty in duties if _duty_is_counted(duty))
    manual_count = sum(1 for duty in duties if duty.get("source") == "manual")
    auto_count = len(duties) - manual_count
    required_rooms = sum(len(slot["rooms"]) for slot in slots)
    staffed_rooms = sum(
        1 for slot in slots for room in slot["rooms"] if room["missing"] == 0 and not room["overstaffed"]
    )
    understaffed_rooms = sum(
        1 for slot in slots for room in slot["rooms"] if room["missing"] > 0
    )
    overstaffed_rooms = sum(
        1 for slot in slots for room in slot["rooms"] if room["overstaffed"] > 0
    )
    errors = [issue for issue in issues if issue["severity"] == "error"]
    warnings = [issue for issue in issues if issue["severity"] == "warning"]

    all_teachers = database.list_teachers()
    extra_counts = _extra_duty_counts(duties)
    own_counts: Dict[str, int] = defaultdict(int)
    for d in duties:
        if not _duty_is_counted(d) and d.get("duty_type") != "ecr_rotation":
            own_counts[normalize_name(d.get("instructor", ""))] += 1

    ecr_shift_counts: Dict[str, int] = defaultdict(int)
    for row in ecr_sched:
        for key in ("morning_ecr", "evening_ecr"):
            m_name = (row.get(key) or "").strip()
            if m_name and m_name != "—":
                ecr_shift_counts[normalize_name(m_name)] += 1

    teachers_summary = []
    for t in all_teachers:
        t_name = t.get("name", "")
        t_norm = normalize_name(t_name)
        role = _faculty_role(t_name)
        base_cap = _faculty_base_cap(t_name)
        eff_cap = _faculty_cap(t_name)
        cat = _teacher_category(t_name)
        extra = extra_counts.get(t_norm, 0)
        own = own_counts.get(t_norm, 0)
        ecr_dut = ecr_shift_counts.get(t_norm, 0)
        teachers_summary.append({
            "id": t.get("id"),
            "name": t_name,
            "designation": t.get("designation") or "Lecturer",
            "department": t.get("department") or "Computer Science",
            "email": t.get("email") or "",
            "phone": t.get("phone") or "",
            "category": cat,
            "role": role,
            "base_cap": base_cap,
            "effective_cap": eff_cap,
            "is_ecr": role == "ecr",
            "is_ecm": role == "ecm",
            "is_visiting": role == "visiting" or cat == "visiting",
            "is_chairman": role == "chairman" or cat == "chairman",
            "extra_duties": extra,
            "own_subject_duties": own,
            "ecr_rotation_duties": ecr_dut,
            "total_duties": extra + own + ecr_dut,
            "remaining_extra_capacity": max(0, eff_cap - extra),
        })
    teachers_summary.sort(key=lambda item: (
        0 if item["is_ecr"] else 1,
        0 if item["category"] == "lecturer" else (
            1 if item["category"] == "assistant" else (
                2 if item["category"] == "associate" else (
                    3 if item["category"] == "professor" else 4
                )
            )
        ),
        item["name"],
    ))

    return {
        "datesheet_status": state.get("status", ""),
        "datesheet_version": state.get("version"),
        "duties": enriched,
        "faculty": faculty,
        "teachers": teachers_summary,
        "ecr_schedule": ecr_sched,
        "unavailability": database.list_faculty_unavailability(),
        "issues": issues,
        "slots": slots,
        "stats": {
            "total_duties": len(duties),
            "own_subject_count": own_subject_count,
            "extra_count": extra_count,
            "manual_count": manual_count,
            "auto_count": auto_count,
            "required_rooms": required_rooms,
            "staffed_rooms": staffed_rooms,
            "understaffed_rooms": understaffed_rooms,
            "overstaffed_rooms": overstaffed_rooms,
            "error_count": len(errors),
            "warning_count": len(warnings),
            "ecr_rotation_count": ecr_rotation_count,
            "ecr_count": sum(1 for item in faculty if item["is_ecr"]),
            "chairman_count": sum(1 for item in faculty if item["is_chairman"]),
            "senior_role_count": sum(1 for item in faculty if item["is_senior_role"]),
            "visiting_count": sum(1 for item in faculty if item["is_visiting"]),
            "no_duty_count": sum(1 for item in faculty if item["is_no_duty"]),
            "ecr_exempt_count": sum(1 for item in faculty if item["is_ecr"]),
            "senior_count": sum(1 for item in faculty if item["is_senior"]),
        },
        "extra_duty_cap": MAX_EXTRA_DUTIES,
        "min_extra_duty_cap": MIN_EXTRA_DUTIES,
        "ecr_rotation_applied": True,
        "chairman_own_exam_only": True,
        "senior_dire_need_cap": SENIOR_MAX_EXTRA_DUTIES,
        "ecr_exemptions_applied": True,
        "no_duty_exclusions_applied": True,
        "own_subject_room_placement": True,
        "senior_morning_priority": True,
    }


def get_faculty_workload() -> List[dict]:
    state = datesheet_state
    if not state.get("datesheet"):
        saved = database.load_datesheet()
        if saved and saved.get("status") == "PUBLISHED":
            datesheet_state.clear()
            datesheet_state.update(saved)
            state = datesheet_state
    duties = database.get_invigilation_duties()
    ecr_sched = _compute_ecr_schedule(state, duties)
    return _faculty_workload(duties, ecr_schedule=ecr_sched)


def get_slot_requirements(slot_id: str) -> dict:
    state = _require_published_state()
    slot = store.get_time_slot(slot_id)
    if not slot:
        raise HTTPException(status_code=404, detail=f"Time slot '{slot_id}' not found.")
    if not _slot_has_papers(state, slot_id):
        raise HTTPException(status_code=404, detail="No papers are scheduled in this slot.")
    context = _build_context(slot, state)
    duties = database.get_invigilation_duties(slot_id=slot_id)
    return _slot_requirements({slot_id: context}, duties)[0]


# ---------------------------------------------------------------------------
# Manual override CRUD
# ---------------------------------------------------------------------------
def _context_for_duty(duty: dict) -> dict:
    state = _require_published_state()
    slot = store.get_time_slot(duty["slot_id"])
    if not slot:
        raise HTTPException(status_code=404, detail=f"Time slot '{duty['slot_id']}' not found.")
    context = _build_context(slot, state)
    if context.get("error"):
        raise HTTPException(status_code=409, detail=context["error"])
    return context


def _raise_validation(errors: List[str], status_code: int = 422) -> None:
    if errors:
        raise HTTPException(status_code=status_code, detail="; ".join(errors))


def create_manual_duty(payload: dict) -> dict:
    """Create a manual assignment while enforcing every hard roster rule."""
    with _ROSTER_LOCK:
        state = _require_published_state()
        slot_id = (payload.get("slot_id") or "").strip()
        room_id = (payload.get("room_id") or "").strip()
        instructor_input = (payload.get("instructor") or "").strip()
        status = payload.get("status") or "assigned"
        notes = payload.get("notes") or ""
        if not slot_id or not room_id or not instructor_input:
            raise HTTPException(
                status_code=400,
                detail="slot_id, room_id, and instructor are required.",
            )
        slot = store.get_time_slot(slot_id)
        if not slot:
            raise HTTPException(status_code=404, detail=f"Time slot '{slot_id}' not found.")
        if not _slot_has_papers(state, slot_id):
            raise HTTPException(status_code=404, detail="No papers are scheduled in this slot.")
        context = _build_context(slot, state)
        if context.get("error"):
            raise HTTPException(status_code=409, detail=context["error"])
        room = next((item for item in context["rooms"] if item["room_id"] == room_id), None)
        if not room:
            raise HTTPException(
                status_code=400,
                detail=f"Room '{room_id}' is not active in slot {slot_id}.",
            )
        registry, _ = _faculty_registry()
        instructor = _canonical_faculty_name(instructor_input, registry)
        if not instructor:
            raise HTTPException(
                status_code=400,
                detail=f"'{instructor_input}' is not a registered CS & IT faculty member.",
            )
        all_duties = database.get_invigilation_duties()
        duty = _make_duty(
            slot_id, room_id, instructor, context["entries"],
            source="manual", status=status, notes=notes,
        )
        errors = _validate_duty(
            duty, context, all_duties, MAX_EXTRA_DUTIES,
            require_known_faculty=True,
            require_room_capacity=not bool(payload.get("force", False)),
            allow_soft_override=bool(payload.get("force", False)),
        )
        _raise_validation(errors)
        try:
            saved = database.add_invigilation_duty(duty)
        except sqlite3.IntegrityError as exc:
            raise HTTPException(
                status_code=409,
                detail="That instructor is already assigned in this slot.",
            ) from exc
        return _enrich_duty(saved, context)


def update_manual_duty(duty_id: str, payload: dict) -> dict:
    """Edit a duty and mark it as a manual override preserved by recalculation."""
    with _ROSTER_LOCK:
        existing = database.get_invigilation_duty(duty_id)
        if not existing:
            raise HTTPException(status_code=404, detail="Invigilation duty not found.")
        context = _context_for_duty(existing)
        instructor_input = payload.get("instructor")
        if instructor_input is not None:
            instructor_input = instructor_input.strip()
            if not instructor_input:
                raise HTTPException(status_code=400, detail="Instructor name cannot be empty.")
            registry, _ = _faculty_registry()
            instructor = _canonical_faculty_name(instructor_input, registry)
            if not instructor:
                raise HTTPException(
                    status_code=400,
                    detail=f"'{instructor_input}' is not a registered CS & IT faculty member.",
                )
        else:
            instructor = existing["instructor"]
        status = payload.get("status", existing.get("status", "assigned"))
        notes = payload.get("notes", existing.get("notes", "")) or ""
        updated = {
            **existing,
            "instructor": instructor,
            "status": status,
            "notes": notes,
            "source": "manual",
            "updated_at": _now(),
        }
        updated["duty_type"] = (
            "own_subject" if _is_own_subject(instructor, context["entries"]) else "extra"
        )
        updated["is_counted"] = 0 if updated["duty_type"] == "own_subject" else 1
        all_duties = database.get_invigilation_duties()
        errors = _validate_duty(
            updated, context, all_duties, MAX_EXTRA_DUTIES,
            ignore_id=duty_id, require_known_faculty=True,
            require_room_capacity=True,
            allow_soft_override=bool(payload.get("force", False)),
        )
        _raise_validation(errors)
        try:
            saved = database.update_invigilation_duty(duty_id, {
                "instructor": instructor,
                "status": status,
                "notes": notes,
                "source": "manual",
                "duty_type": updated["duty_type"],
                "is_counted": updated["is_counted"],
                "updated_at": updated["updated_at"],
            })
        except sqlite3.IntegrityError as exc:
            raise HTTPException(
                status_code=409,
                detail="That instructor is already assigned in this slot.",
            ) from exc
        if not saved:
            raise HTTPException(status_code=404, detail="Invigilation duty not found.")
        return _enrich_duty(saved, context)


def delete_manual_duty(duty_id: str) -> dict:
    """Delete a duty only when the room would remain fully staffed."""
    with _ROSTER_LOCK:
        duty = database.get_invigilation_duty(duty_id)
        if not duty:
            raise HTTPException(status_code=404, detail="Invigilation duty not found.")
        try:
            context = _context_for_duty(duty)
        except HTTPException:
            # A stale duty for a superseded datesheet can always be removed.
            context = None
        if context:
            room = next(
                (item for item in context["rooms"] if item["room_id"] == duty["room_id"]),
                None,
            )
            if room:
                room_duties = [
                    item for item in database.get_invigilation_duties(slot_id=duty["slot_id"])
                    if item["room_id"] == duty["room_id"]
                ]
                if len(room_duties) - 1 < room["required"]:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"Cannot remove {duty['instructor']} from {room['room_name']}: "
                            f"{room['required']} invigilator(s) are required. "
                            "Assign a replacement first, or recalculate the slot."
                        ),
                    )
        database.delete_invigilation_duty(duty_id)
        return {"deleted": True, "duty_id": duty_id}


def swap_duties(source_duty_id: str, target_duty_id: str) -> dict:
    """Atomically swap the instructors assigned to two existing duties after full rule validation."""
    with _ROSTER_LOCK:
        if source_duty_id == target_duty_id:
            raise HTTPException(status_code=400, detail="Select two different duties to swap.")
        d1 = database.get_invigilation_duty(source_duty_id)
        d2 = database.get_invigilation_duty(target_duty_id)
        if not d1 or not d2:
            raise HTTPException(status_code=404, detail="One or both invigilation duties were not found.")
        if normalize_name(d1.get("instructor", "")) == normalize_name(d2.get("instructor", "")):
            raise HTTPException(status_code=400, detail="Both duties are already assigned to the same instructor.")

        ctx1 = _context_for_duty(d1)
        ctx2 = _context_for_duty(d2)
        inst1_new = d2["instructor"]
        inst2_new = d1["instructor"]
        ts = _now()

        own1 = _is_own_subject(inst1_new, ctx1["entries"])
        own2 = _is_own_subject(inst2_new, ctx2["entries"])
        upd1 = {
            **d1,
            "instructor": inst1_new,
            "source": "manual",
            "duty_type": "own_subject" if own1 else "extra",
            "is_counted": 0 if own1 else 1,
            "updated_at": ts,
        }
        upd2 = {
            **d2,
            "instructor": inst2_new,
            "source": "manual",
            "duty_type": "own_subject" if own2 else "extra",
            "is_counted": 0 if own2 else 1,
            "updated_at": ts,
        }

        all_duties = database.get_invigilation_duties()
        simulated = [
            upd1 if item["id"] == d1["id"] else (upd2 if item["id"] == d2["id"] else item)
            for item in all_duties
        ]
        errors = _validate_duty(
            upd1, ctx1, simulated, MAX_EXTRA_DUTIES,
            ignore_id=d1["id"], require_known_faculty=True, require_room_capacity=True,
        ) + _validate_duty(
            upd2, ctx2, simulated, MAX_EXTRA_DUTIES,
            ignore_id=d2["id"], require_known_faculty=True, require_room_capacity=True,
        )
        _raise_validation(errors)

        database.update_invigilation_duty(d1["id"], upd1)
        database.update_invigilation_duty(d2["id"], upd2)
        return {
            "swapped": True,
            "duties": [_enrich_duty(upd1, ctx1), _enrich_duty(upd2, ctx2)],
        }


def _reconcile_ecr_shift_conflicts(exam_date: str, shift: str, ecr_member: str) -> None:
    """Release any room duties held by the active ECR Shift Incharge and refill affected slots."""
    target_is_morning = shift == "morning"
    member_norm = normalize_name(ecr_member)
    slot_map = {s["id"]: s for s in store.get_time_slots()}
    affected_slots = set()
    for d in database.get_invigilation_duties():
        s = slot_map.get(d["slot_id"])
        if not s or s.get("date") != exam_date:
            continue
        if _is_morning(s) != target_is_morning:
            continue
        if normalize_name(d.get("instructor", "")) == member_norm:
            database.delete_invigilation_duty(d["id"])
            affected_slots.add(s["id"])
    if affected_slots:
        generate_duties(slot_ids_filter=sorted(affected_slots), preserve_manual=True)


def set_ecr_shift_override(exam_date: str, shift: str, instructor_input: str) -> dict:
    """Manually assign an ECR or ECM member to Morning/Evening Control Room duty."""
    with _ROSTER_LOCK:
        state = _require_published_state()
        shift_norm = (shift or "").strip().lower()
        if shift_norm not in ("morning", "evening"):
            raise HTTPException(status_code=400, detail="shift must be 'morning' or 'evening'.")
        registry, _ = _faculty_registry()
        canonical = _canonical_faculty_name(instructor_input, registry)
        allowed_roles = {"ecr", "ecm"}
        if not canonical or _faculty_role(canonical) not in allowed_roles:
            raise HTTPException(
                status_code=400,
                detail=f"'{instructor_input}' is not an active ECR or ECM role member.",
            )

        is_morning = shift_norm == "morning"
        if _is_unavailable(canonical, exam_date, is_morning):
            raise HTTPException(
                status_code=422,
                detail=f"{canonical} is marked unavailable on {exam_date} ({shift_norm}).",
            )

        # Check own-subject exam in this shift
        shift_slots = [
            s for s in _selected_slots(state)
            if s.get("date") == exam_date and _is_morning(s) == is_morning
        ]
        if not shift_slots:
            raise HTTPException(status_code=404, detail=f"No {shift_norm} slots scheduled on {exam_date}.")
        shift_entries = [
            e for e in state.get("datesheet", [])
            if any(e.get("slot_id") == s["id"] for s in shift_slots)
        ]
        if _is_own_subject(canonical, shift_entries):
            raise HTTPException(
                status_code=422,
                detail=f"{canonical} has their own subject exam in {exam_date} {shift_norm} and cannot take ECR duty.",
            )

        # Ensure morning != evening on same day
        current_sched = _compute_ecr_schedule(state)
        day_row = next((r for r in current_sched if r.get("date") == exam_date), None)
        other_key = "evening_ecr" if is_morning else "morning_ecr"
        if day_row and normalize_name(day_row.get(other_key, "")) == normalize_name(canonical):
            raise HTTPException(
                status_code=422,
                detail=f"{canonical} is already assigned to the opposite shift on {exam_date}. Use Swap M/E to trade shifts.",
            )

        database.upsert_ecr_shift_override(exam_date, shift_norm, canonical, _now())
        _reconcile_ecr_shift_conflicts(exam_date, shift_norm, canonical)
        return {"updated": True, "exam_date": exam_date, "shift": shift_norm, "instructor": canonical}


def swap_ecr_shifts(exam_date: str) -> dict:
    """Swap Morning ECR <-> Evening ECR on a given date after validating own-exam & leave rules."""
    with _ROSTER_LOCK:
        state = _require_published_state()
        current_sched = _compute_ecr_schedule(state)
        day_row = next((r for r in current_sched if r.get("date") == exam_date), None)
        if not day_row:
            raise HTTPException(status_code=404, detail=f"No exam schedule found for {exam_date}.")
        old_m = (day_row.get("morning_ecr") or "").strip()
        old_e = (day_row.get("evening_ecr") or "").strip()
        if not old_m or old_m == "—" or not old_e or old_e == "—":
            raise HTTPException(
                status_code=400,
                detail="Both Morning and Evening shifts must have active ECR assignments to swap.",
            )

        new_m, new_e = old_e, old_m
        unavail = _unavailability_set()
        if _is_unavailable(new_m, exam_date, True, unavail):
            raise HTTPException(status_code=422, detail=f"{new_m} is unavailable on {exam_date} Morning.")
        if _is_unavailable(new_e, exam_date, False, unavail):
            raise HTTPException(status_code=422, detail=f"{new_e} is unavailable on {exam_date} Evening.")

        slots_for_date = [s for s in _selected_slots(state) if s.get("date") == exam_date]
        m_ids = {s["id"] for s in slots_for_date if _is_morning(s)}
        e_ids = {s["id"] for s in slots_for_date if not _is_morning(s)}
        ds = state.get("datesheet", [])
        if _is_own_subject(new_m, [e for e in ds if e.get("slot_id") in m_ids]):
            raise HTTPException(status_code=422, detail=f"Cannot swap: {new_m} has own exam in {exam_date} Morning.")
        if _is_own_subject(new_e, [e for e in ds if e.get("slot_id") in e_ids]):
            raise HTTPException(status_code=422, detail=f"Cannot swap: {new_e} has own exam in {exam_date} Evening.")

        ts = _now()
        database.upsert_ecr_shift_override(exam_date, "morning", new_m, ts)
        database.upsert_ecr_shift_override(exam_date, "evening", new_e, ts)
        _reconcile_ecr_shift_conflicts(exam_date, "morning", new_m)
        _reconcile_ecr_shift_conflicts(exam_date, "evening", new_e)
        return {"swapped": True, "exam_date": exam_date, "morning_ecr": new_m, "evening_ecr": new_e}


def clear_ecr_shift_override(exam_date: str, shift: str) -> dict:
    """Clear a manual ECR shift override so the slot returns to balanced auto-rotation."""
    with _ROSTER_LOCK:
        shift_norm = (shift or "").strip().lower()
        if shift_norm not in ("morning", "evening"):
            raise HTTPException(status_code=400, detail="shift must be 'morning' or 'evening'.")
        database.delete_ecr_shift_override(exam_date, shift_norm)
        return {"cleared": True, "exam_date": exam_date, "shift": shift_norm}


def add_faculty_unavailability(payload: dict) -> dict:
    """Mark a teacher unavailable on a date (all/morning/evening) and optionally reassign affected duties."""
    with _ROSTER_LOCK:
        registry, _ = _faculty_registry()
        raw_inst = (payload.get("instructor") or "").strip()
        canonical = _canonical_faculty_name(raw_inst, registry)
        if not canonical:
            raise HTTPException(status_code=400, detail=f"'{raw_inst}' is not a registered faculty member.")
        exam_date = (payload.get("exam_date") or "").strip()
        shift = (payload.get("shift") or "all").strip().lower()
        reason = (payload.get("reason") or "").strip()
        auto_reassign = bool(payload.get("auto_reassign", True))
        if not exam_date:
            raise HTTPException(status_code=400, detail="exam_date is required.")
        if shift not in ("all", "morning", "evening"):
            raise HTTPException(status_code=400, detail="shift must be 'all', 'morning', or 'evening'.")

        entry = database.upsert_faculty_unavailability({
            "id": str(uuid.uuid4()),
            "instructor": canonical,
            "exam_date": exam_date,
            "shift": shift,
            "reason": reason,
            "created_at": _now(),
        })

        inst_norm = normalize_name(canonical)
        for ov in database.list_ecr_shift_overrides():
            if ov.get("exam_date") == exam_date and normalize_name(ov.get("instructor", "")) == inst_norm:
                if shift in ("all", ov.get("shift")):
                    database.delete_ecr_shift_override(exam_date, ov["shift"])

        reassigned_slots = 0
        released_count = 0
        if auto_reassign and datesheet_state.get("status") == "PUBLISHED":
            slot_map = {s["id"]: s for s in store.get_time_slots()}
            affected_slots = set()
            for d in database.get_invigilation_duties():
                if normalize_name(d.get("instructor", "")) != inst_norm:
                    continue
                s = slot_map.get(d["slot_id"])
                if not s or s.get("date") != exam_date:
                    continue
                s_shift = "morning" if _is_morning(s) else "evening"
                if shift in ("all", s_shift):
                    database.delete_invigilation_duty(d["id"])
                    affected_slots.add(s["id"])
                    released_count += 1
            if affected_slots:
                generate_duties(slot_ids_filter=sorted(affected_slots), preserve_manual=True)
                reassigned_slots = len(affected_slots)

        return {
            "entry": entry,
            "released_duties": released_count,
            "reassigned_slots": reassigned_slots,
        }


def remove_faculty_unavailability(entry_id: str) -> dict:
    with _ROSTER_LOCK:
        deleted = database.delete_faculty_unavailability(entry_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Unavailability record not found.")
        return {"deleted": True, "id": entry_id}


# ---------------------------------------------------------------------------
# Generation and recalculation
# ---------------------------------------------------------------------------
def _entry_teacher_names(entry: dict) -> List[str]:
    names: List[str] = []
    raw = entry.get("instructor", "")
    if raw:
        names.extend(part.strip() for part in re.split(r"[,|]", str(raw)) if part.strip())
    for inst in entry.get("instructors") or []:
        if inst and str(inst).strip():
            names.append(str(inst).strip())
    return names


def _resolve_ecr_lab_reschedule(state: dict) -> int:
    """Move an ECR member's lab paper when a shift has no eligible ECR member.

    Only lab papers taught by an ECR member are candidates. The destination
    must be another lab slot (different exam date) with no student same-day
    clash, no instructor clash, free lab capacity, and the ECR rotation must
    remain fully coverable afterwards. The updated datesheet is published as
    a new version and cached seating plans are invalidated.
    """
    registry_all, _ = _faculty_registry()
    ecr_members = _ecr_rotation_order(registry_all)
    if not ecr_members:
        return 0
    active_slots = _selected_slots(state)
    if not active_slots:
        return 0
    lab_rooms = [
        room for room in store.get_rooms()
        if room.get("room_type") == "lab" or "lab" in (room.get("name") or "").lower()
    ]
    if not lab_rooms:
        return 0

    working = {**state, "datesheet": [dict(e) for e in state.get("datesheet", [])]}

    def _required_shift_keys(slots: List[dict]) -> set:
        return {
            (slot["date"], "morning" if _is_morning(slot) else "evening")
            for slot in slots
        }

    def _missing_shifts(slots: List[dict], current: dict) -> set:
        assigned = _build_shift_ecr_assignments(slots, current)
        return _required_shift_keys(slots) - set(assigned.keys())

    def _capacity(room: dict) -> int:
        value = room.get("capacity")
        if value:
            try:
                return int(value)
            except (TypeError, ValueError):
                pass
        try:
            return int(room.get("rows") or 0) * int(room.get("columns") or 0)
        except (TypeError, ValueError):
            return 0

    moves = 0
    for _ in range(max(1, len(ecr_members) * 3)):
        slots_now = _selected_slots(working)
        missing_before = _missing_shifts(slots_now, working)
        if not missing_before:
            break
        source_key = sorted(missing_before)[0]
        date_str, shift = source_key
        source_slot_ids = {
            slot["id"] for slot in slots_now
            if slot["date"] == date_str
            and ("morning" if _is_morning(slot) else "evening") == shift
        }
        source_entries = [
            entry for entry in working["datesheet"]
            if entry.get("slot_id") in source_slot_ids
        ]

        candidates = []
        for entry in source_entries:
            if not entry.get("is_lab"):
                continue
            teachers = _entry_teacher_names(entry)
            teacher_norms = {normalize_name(t) for t in teachers if normalize_name(t)}
            other_entries = [other for other in source_entries if other is not entry]
            freed = set()
            for member in ecr_members:
                if not _is_own_subject(member, source_entries):
                    continue
                if normalize_name(member) not in teacher_norms:
                    continue
                if _is_own_subject(member, other_entries):
                    continue
                freed.add(member)
            if not freed:
                continue
            student_count = (
                len(entry.get("student_rolls") or [])
                or int(entry.get("students") or 0)
                or 0
            )
            candidates.append((
                student_count,
                len(entry.get("allocated_rooms") or []),
                str(entry.get("instructor") or ""),
                entry,
            ))
        candidates.sort(key=lambda item: item[:3])

        moved_this_round = False
        for student_count, _room_count, _inst, entry in candidates:
            rolls = set(entry.get("student_rolls") or [])
            teachers = _entry_teacher_names(entry)
            teacher_norms = {normalize_name(t) for t in teachers if normalize_name(t)}
            source_slot_id = entry.get("slot_id")
            dest_slots = [
                slot for slot in slots_now
                if slot["id"] != source_slot_id
                and slot.get("date") != date_str
                and slot.get("slot_type") == "lab"
            ]
            dest_slots.sort(
                key=lambda slot: (
                    0 if slot["date"] > date_str else 1,
                    _slot_sort_key(slot),
                )
            )
            for dest in dest_slots:
                dest_entries = [
                    item for item in working["datesheet"]
                    if item.get("slot_id") == dest["id"]
                ]
                date_slot_ids = {
                    slot["id"] for slot in slots_now if slot["date"] == dest["date"]
                }
                date_entries = [
                    item for item in working["datesheet"]
                    if item.get("slot_id") in date_slot_ids
                ]
                if rolls and any(
                    rolls & set(item.get("student_rolls") or [])
                    for item in date_entries
                ):
                    continue
                if teacher_norms and any(
                    teacher_norms
                    & {normalize_name(t) for t in _entry_teacher_names(item)}
                    for item in date_entries
                ):
                    continue

                used_rooms = set()
                for item in dest_entries:
                    used_rooms.update(item.get("allocated_rooms") or [])
                free_labs = [
                    room for room in lab_rooms
                    if (room.get("name") or "") not in used_rooms
                ]
                if not free_labs:
                    continue
                free_labs.sort(key=lambda room: (-_capacity(room), room.get("name") or ""))
                picked: List[str] = []
                total_capacity = 0
                needed = max(student_count, 1)
                for room in free_labs:
                    if total_capacity >= needed:
                        break
                    picked.append(room.get("name") or "")
                    total_capacity += _capacity(room)
                if not picked or total_capacity < needed:
                    continue

                # Validate on a copy before committing the move.
                candidate = {
                    **working,
                    "datesheet": [dict(item) for item in working["datesheet"]],
                }
                idx = next(
                    i for i, item in enumerate(working["datesheet"]) if item is entry
                )
                moved_entry = candidate["datesheet"][idx]
                unit_id = str(moved_entry.get("unit_id") or "")
                parts = unit_id.split("|")
                if len(parts) >= 3:
                    parts[1] = dest["id"]
                    moved_entry["unit_id"] = "|".join(parts)
                else:
                    moved_entry["unit_id"] = (
                        f"{moved_entry.get('course_code', '')}|{dest['id']}|{idx}"
                    )
                moved_entry.update({
                    "slot_id": dest["id"],
                    "date": dest.get("date", ""),
                    "start_time": dest.get("start_time", ""),
                    "end_time": dest.get("end_time", ""),
                    "label": dest.get("label", ""),
                    "allocated_rooms": sorted(picked),
                })
                slots_after = _selected_slots(candidate)
                missing_after = _missing_shifts(slots_after, candidate)
                if source_key in missing_after:
                    continue
                if missing_after - missing_before:
                    continue
                if len(missing_after) >= len(missing_before):
                    continue
                working = candidate
                moves += 1
                moved_this_round = True
                break
            if moved_this_round:
                break
        if not moved_this_round:
            break

    if moves:
        result = {
            key: value for key, value in working.items()
            if key not in ("version", "status", "published_at")
        }
        new_state = database.publish_datesheet(result, _now())
        datesheet_state.clear()
        datesheet_state.update(new_state)
        seating_cache.clear()
    return moves


def generate_duties(
    slot_ids_filter: Optional[List[str]] = None,
    preserve_manual: bool = True,
    duty_cap: int = MAX_EXTRA_DUTIES,
    release_invalid_manual: bool = False,
    exam_type: Optional[str] = None,
) -> dict:
    """Generate or recalculate duties while enforcing all departmental rules."""
    with _ROSTER_LOCK:
        state = _require_published_state()
        if _resolve_ecr_lab_reschedule(state):
            state = _require_published_state()
            slot_ids_filter = None
        try:
            cap = int(duty_cap or MAX_EXTRA_DUTIES)
        except (TypeError, ValueError):
            cap = MAX_EXTRA_DUTIES
        if cap < MIN_EXTRA_DUTIES or cap > MAX_EXTRA_DUTIES:
            raise HTTPException(
                status_code=400,
                detail=f"Extra-duty cap must be between {MIN_EXTRA_DUTIES} and {MAX_EXTRA_DUTIES}.",
            )

        target_slots = _selected_slots(state, slot_ids_filter, exam_type=exam_type)
        target_ids = {slot["id"] for slot in target_slots}
        for slot in target_slots:
            if not _slot_has_papers(state, slot["id"]):
                raise HTTPException(
                    status_code=400,
                    detail=f"No papers are scheduled in slot {slot['id']}.",
                )

        contexts: Dict[str, dict] = {}
        for slot in target_slots:
            context = _build_context(slot, state)
            if context.get("error"):
                raise HTTPException(status_code=409, detail=context["error"])
            if not context.get("rooms"):
                raise HTTPException(
                    status_code=409,
                    detail=f"No active rooms are available for slot {slot['id']}.",
                )
            contexts[slot["id"]] = context

        # Validate retained duties against every active slot, not only the
        # target subset.  Coverage failures are still scoped to target slots
        # so a targeted recalculation can run while other slots are awaiting
        # their first generation.
        validation_contexts = dict(contexts)
        for slot in _selected_slots(state):
            if slot["id"] not in validation_contexts:
                validation_contexts[slot["id"]] = _safe_context(slot, state)

        existing = database.get_invigilation_duties()
        retained: List[dict] = []
        preserved_manual: List[dict] = []
        active_slot_ids = {slot["id"] for slot in _selected_slots(state)}
        for duty in existing:
            if duty["slot_id"] not in active_slot_ids:
                continue
            if duty["slot_id"] not in target_ids:
                retained.append(duty)
            elif preserve_manual and duty.get("source") == "manual":
                preserved_manual.append(duty)

        working = retained + preserved_manual
        manual_errors: List[str] = []
        released_manual: List[dict] = []
        for duty in list(preserved_manual):
            context = contexts.get(duty["slot_id"])
            if not context:
                manual_errors.append(
                    f"Manual duty {duty['id']} references an unavailable slot."
                )
                continue
            # Keep stored classification in sync with the current datesheet.
            own_subject = _is_own_subject(duty["instructor"], context["entries"])
            duty["duty_type"] = "own_subject" if own_subject else "extra"
            duty["is_counted"] = 0 if own_subject else 1
            errors = _validate_duty(
                duty, context, working, cap,
                ignore_id=duty["id"], require_known_faculty=True,
                require_room_capacity=True,
                allow_soft_override=True,
            )
            if errors:
                manual_errors.extend(
                    f"{duty['instructor']} in {duty['room_id']} / {duty['slot_id']}: {message}"
                    for message in errors
                )
        if manual_errors and not release_invalid_manual:
            raise HTTPException(
                status_code=409,
                detail=(
                    "Manual overrides conflict with the current datesheet or hard rules: "
                    + "; ".join(manual_errors)
                    + " Fix or release the conflicting overrides, then recalculate."
                ),
            )
        if manual_errors and release_invalid_manual:
            # Re-validate incrementally against only the overrides that have
            # already been accepted, so one bad override cannot poison the
            # validation of unrelated manual duties.
            accepted_manual: List[dict] = []
            working = retained.copy()
            for duty in preserved_manual:
                context = contexts.get(duty["slot_id"])
                errors = _validate_duty(
                    duty, context, working + [duty], cap,
                    ignore_id=duty["id"], require_known_faculty=True,
                    require_room_capacity=True,
                ) if context else ["Slot unavailable."]
                if errors:
                    released_manual.append(duty)
                else:
                    accepted_manual.append(duty)
                    working.append(duty)
            preserved_manual = accepted_manual

        counts = _extra_duty_counts(working)
        used_by_slot = _used_by_slot(working)
        new_duties: List[dict] = []
        registry_all, _ = _faculty_registry()
        ecr_members = _ecr_rotation_order(registry_all)
        # Rotation pointer persists across slots in chronological order so the
        # cycle continues from the last assigned member (one ECR per slot).
        ecr_state = {"pos": 0}
        if ecr_members and retained:
            # Targeted recalculation: resume the cycle after the last rotation
            # duty scheduled before the target slots so a partial recalc does
            # not restart the rotation from the beginning.
            first_target_key = min(_slot_sort_key(slot) for slot in target_slots)
            member_norms = [normalize_name(member) for member in ecr_members]
            last_before: Optional[Tuple[Tuple[str, str, str], str]] = None
            for duty in retained:
                if duty.get("duty_type") != "ecr_rotation":
                    continue
                prior_slot = store.get_time_slot(duty["slot_id"])
                if not prior_slot:
                    continue
                slot_key = _slot_sort_key(prior_slot)
                if slot_key < first_target_key and (
                    last_before is None or slot_key > last_before[0]
                ):
                    last_before = (slot_key, duty["instructor"])
            if last_before:
                normalized_last = normalize_name(last_before[1])
                if normalized_last in member_norms:
                    ecr_state["pos"] = (
                        member_norms.index(normalized_last) + 1
                    ) % len(ecr_members)

        # Shift-based ECR assignment: 1 morning ECR, 1 evening ECR per exam date.
        # Enforces anti-same-day duty (morning != evening on same date), skips own exams, balances workload equally.
        assigned_ecr_by_shift = _build_shift_ecr_assignments(
            target_slots, state, preserved_manual=preserved_manual, contexts=contexts
        )
        expected_own_duties = _precompute_expected_own_duties(target_slots, contexts)
        expected_own_by_slot = _precompute_expected_own_by_slot(target_slots, contexts)

        # Precompute date lookup for all known slots so retained/manual duties count toward daily totals.
        slot_date_by_id = {s["id"]: s.get("date", "") for s in store.get_time_slots()}
        unavail_set = _unavailability_set()
        daily_assigned_counts: Dict[Tuple[str, str], int] = defaultdict(int)
        for d in working:
            d_date = slot_date_by_id.get(d.get("slot_id", ""), "")
            norm_inst = normalize_name(d.get("instructor", ""))
            if d_date and norm_inst:
                daily_assigned_counts[(norm_inst, d_date)] += 1

        for slot_pos, slot in enumerate(target_slots):
            context = contexts[slot["id"]]
            slot_id = slot["id"]
            slot_date = slot.get("date", "")
            slot_shift = "morning" if _is_morning(slot) else "evening"
            shift_ecr_member = assigned_ecr_by_shift.get((slot_date, slot_shift))
            slot_duties = [duty for duty in working if duty["slot_id"] == slot_id]
            slot_used = set(used_by_slot[slot_id])
            if shift_ecr_member:
                # Active ECR Shift Incharge works in the Control Room and never invigilates rooms/labs in that shift.
                slot_used.add(normalize_name(shift_ecr_member))
            rooms = sorted(
                context["rooms"],
                key=lambda room: (0 if room["is_lab"] else 1, room["room_name"]),
            )
            reserved_labs = _reserved_lab_teachers(context)

            def _room_missing(room: dict) -> int:
                assigned = sum(
                    1 for duty in slot_duties if duty["room_id"] == room["room_id"]
                )
                return max(0, room["required"] - assigned)

            for room in rooms:
                existing_room = [
                    duty for duty in slot_duties if duty["room_id"] == room["room_id"]
                ]
                if len(existing_room) > room["required"]:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"{room['room_name']} in slot {slot_id} already has "
                            f"{len(existing_room)} invigilator(s); only "
                            f"{room['required']} allowed."
                        ),
                    )

            def _append_duty(duty: dict, instructor: str, counted: bool):
                working.append(duty)
                slot_duties.append(duty)
                new_duties.append(duty)
                norm_inst = normalize_name(instructor)
                slot_used.add(norm_inst)
                if slot_date and norm_inst:
                    daily_assigned_counts[(norm_inst, slot_date)] += 1
                if counted:
                    counts[norm_inst] = counts.get(norm_inst, 0) + 1

            def _projected_daily_map() -> Dict[str, int]:
                proj: Dict[str, int] = {}
                for (norm_inst, d_date), cnt in daily_assigned_counts.items():
                    if d_date == slot_date:
                        proj[norm_inst] = proj.get(norm_inst, 0) + cnt
                for later_slot in target_slots[slot_pos + 1:]:
                    if later_slot.get("date") != slot_date:
                        continue
                    for norm_inst, own_cnt in (expected_own_by_slot.get(later_slot["id"]) or {}).items():
                        proj[norm_inst] = proj.get(norm_inst, 0) + own_cnt
                return proj

            # ---- Phase 1: labs -------------------------------------------
            # Place the lab's course instructor in at most one lab room when free;
            # split labs or unavailable instructors fall through to Phase 4 extra duties.
            for room in rooms:
                if not room["is_lab"]:
                    continue
                missing = _room_missing(room)
                if missing <= 0:
                    continue
                lab_teachers = _lab_invigilators_for_room(room)
                if not lab_teachers:
                    continue
                cand = next(
                    (
                        t for t in lab_teachers
                        if normalize_name(t) not in slot_used
                        and not _is_unavailable(t, slot_date, _is_morning(slot), unavail_set)
                        and (
                            _faculty_role(t) not in ("no_duty", "ecr", "ecm", "chairman", "visiting")
                            or (_faculty_role(t) != "no_duty" and _is_own_subject(t, context["entries"]))
                        )
                    ),
                    None,
                )
                if not cand:
                    continue
                duty = _make_duty(
                    slot_id, room["room_id"], cand,
                    context["entries"], source="auto",
                )
                duty["duty_type"] = "own_subject"
                duty["is_counted"] = 0
                _append_duty(duty, cand, False)

            # ---- Phase 2: own-subject hall placement ---------------------
            # A teacher whose paper runs must be in the hall seating their
            # course.  Each teacher is aimed at the room holding the largest
            # share of their students (rooms 26/18 for the biggest cohorts).
            own_plan = _own_subject_hall_plan(context)
            for room in rooms:
                if room["is_lab"]:
                    continue
                missing = _room_missing(room)
                if missing <= 0:
                    continue
                planned = []
                for normalized, (target_room_id, teacher, student_count) in own_plan.items():
                    if target_room_id != room["room_id"]:
                        continue
                    if normalize_name(teacher) in slot_used:
                        continue
                    if _is_unavailable(teacher, slot_date, _is_morning(slot), unavail_set):
                        continue
                    if _faculty_role(teacher) == "no_duty":
                        continue
                    if not _is_own_subject(teacher, context["entries"]):
                        continue
                    planned.append((student_count, normalized, teacher))
                # The teacher with the most students in this room goes first.
                planned.sort(key=lambda item: (-item[0], item[1]))
                for _count, normalized_teacher, teacher in planned:
                    if missing <= 0:
                        break
                    duty = _make_duty(
                        slot_id, room["room_id"], teacher,
                        context["entries"], source="auto",
                    )
                    _append_duty(duty, teacher, False)
                    missing -= 1
            # Fallback: any own-paper teacher not yet placed (their
            # max-student room filled up) still covers one of their rooms.
            for room in rooms:
                if room["is_lab"]:
                    continue
                missing = _room_missing(room)
                for room_teacher in room.get("room_teachers", []):
                    if missing <= 0:
                        break
                    normalized_teacher = normalize_name(room_teacher)
                    if normalized_teacher in slot_used:
                        continue
                    if _is_unavailable(room_teacher, slot_date, _is_morning(slot), unavail_set):
                        continue
                    if _faculty_role(room_teacher) == "no_duty":
                        continue
                    if not _is_own_subject(room_teacher, context["entries"]):
                        continue
                    duty = _make_duty(
                        slot_id, room["room_id"], room_teacher,
                        context["entries"], source="auto",
                    )
                    _append_duty(duty, room_teacher, False)
                    missing -= 1

            # ---- Phase 3: ECR Shift Incharge Isolation ----------------
            # Active ECR Shift Incharge covers the Control Room (ECR) for the entire shift
            # and does not hold any hall/lab invigilation duty during that same shift.

            # ---- Phase 4: generic fill (Tiered Priority with Overflow) ---
            for room in rooms:
                missing = _room_missing(room)
                for _ in range(missing):
                    proj_daily = _projected_daily_map()
                    candidates = _eligible_candidates(
                        context, slot_used, counts, cap,
                        all_duties=working, allow_ecr=False, allow_overflow=False,
                        expected_own_duties=expected_own_duties,
                        projected_daily_duties=proj_daily,
                    )
                    if not candidates:
                        # Department quota overflow fallback: Lecturers +1 first, Assistant +1, etc.
                        candidates = _eligible_candidates(
                            context, slot_used, counts, cap,
                            all_duties=working, allow_ecr=False, allow_overflow=True,
                            expected_own_duties=expected_own_duties,
                            projected_daily_duties=proj_daily,
                        )
                    if not candidates:
                        raise HTTPException(
                            status_code=422,
                            detail=(
                                f"Invigilation roster could not staff {room['room_name']} "
                                f"for slot {slot_id}; {room['required']} invigilator(s) are "
                                "required, and eligible faculty have reached their duty "
                                "caps. Release a manual override, adjust faculty policy, "
                                "or add more faculty."
                            ),
                        )
                    instructor = candidates[0]
                    duty = _make_duty(
                        slot_id, room["room_id"], instructor,
                        context["entries"], source="auto",
                    )
                    _append_duty(duty, instructor, True)

        ecr_sched = _compute_ecr_schedule(state, working)
        shift_ecr_by_key = {
            (row["date"], sh): row[f"{sh}_ecr"]
            for row in ecr_sched
            for sh in ("morning", "evening")
            if row.get(f"{sh}_ecr") and row.get(f"{sh}_ecr") != "—"
        }
        issues = _validate_roster(
            working, validation_contexts, cap,
            coverage_slot_ids=target_ids,
            shift_ecr_by_key=shift_ecr_by_key,
        )
        hard_errors = [issue for issue in issues if issue["severity"] == "error"]
        if hard_errors:
            raise HTTPException(
                status_code=422,
                detail=(
                    "Generated roster failed hard-rule validation: "
                    + "; ".join(issue["message"] for issue in hard_errors[:8])
                ),
            )

        database.replace_invigilation_duties(working)
        enriched_new = [_enrich_duty(duty, contexts.get(duty["slot_id"])) for duty in new_duties]
        return {
            "generated_count": len(new_duties),
            "preserved_manual_count": len(preserved_manual),
            "released_manual_count": len(released_manual),
            "ecr_rotation_count": sum(
                1 for row in ecr_sched for key in ("morning_ecr", "evening_ecr")
                if row.get(key) and row.get(key) != "—"
            ),
            "duties": enriched_new,
            "extra_duty_cap": cap,
            "ecr_rotation_applied": True,
            "chairman_own_exam_only": True,
            "senior_dire_need_cap": SENIOR_MAX_EXTRA_DUTIES,
            "ecr_exemptions_applied": True,
            "no_duty_exclusions_applied": True,
            "own_subject_room_placement": True,
            "senior_morning_priority": True,
            "warnings": [issue for issue in issues if issue["severity"] == "warning"],
        }


def recalculate_duties(
    slot_ids_filter: Optional[List[str]] = None,
    preserve_manual: bool = True,
    duty_cap: int = MAX_EXTRA_DUTIES,
    release_invalid_manual: bool = False,
    exam_type: Optional[str] = None,
) -> dict:
    """Alias for generate_duties used by the explicit recalculate endpoint."""
    return generate_duties(
        slot_ids_filter=slot_ids_filter,
        preserve_manual=preserve_manual,
        duty_cap=duty_cap,
        release_invalid_manual=release_invalid_manual,
        exam_type=exam_type,
    )


# ---------------------------------------------------------------------------
# Admin faculty policy (roles, duty caps, admin-added teachers)
# ---------------------------------------------------------------------------
def _faculty_policy_view() -> List[dict]:
    registry, courses = _faculty_registry()
    overrides = {
        normalize_name(row.get("instructor_name", "")): row
        for row in _faculty_policy_rows()
        if row.get("instructor_name")
    }
    result = []
    for normalized, name in registry.items():
        row = overrides.get(normalized)
        result.append({
            "instructor": name,
            "role": _faculty_role(name),
            "max_extra_duties": _faculty_cap(name),
            "max_extra_duties_override": (
                row.get("max_extra_duties") if row else None
            ),
            "notes": (row or {}).get("notes", ""),
            "courses": sorted(courses.get(normalized, set())),
            "source": "policy" if row else "default",
        })
    for normalized, row in overrides.items():
        if normalized in registry:
            continue
        name = row["instructor_name"]
        # Admin-added teacher: lives only in the policy table until a course
        # assignment exists for them.
        result.append({
            "instructor": name,
            "role": _faculty_role(name),
            "max_extra_duties": _faculty_cap(name),
            "max_extra_duties_override": row.get("max_extra_duties"),
            "notes": row.get("notes", ""),
            "courses": [],
            "source": "policy",
        })
    result.sort(key=lambda item: normalize_name(item["instructor"]))
    return result


def list_faculty_policy() -> List[dict]:
    """Return every faculty member with their effective role and duty cap."""
    return _faculty_policy_view()


def upsert_faculty_policy(payload: dict) -> dict:
    """Create or update a faculty policy row (role / cap / new teacher)."""
    instructor = (payload.get("instructor") or "").strip()
    if not instructor:
        raise HTTPException(status_code=400, detail="Instructor name is required.")
    role = (payload.get("role") or "regular").strip().lower()
    if role not in FACULTY_ROLES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown faculty role '{role}'. Allowed: {', '.join(FACULTY_ROLES)}.",
        )
    max_extra = payload.get("max_extra_duties")
    if max_extra is not None:
        try:
            max_extra = int(max_extra)
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=400, detail="max_extra_duties must be a number.",
            )
        if max_extra < 0 or max_extra > 20:
            raise HTTPException(
                status_code=400,
                detail="max_extra_duties must be between 0 and 20.",
            )
    designated_role = _default_faculty_role(instructor)
    if designated_role in ("chairman", "ecr", "ecm") and role != designated_role:
        raise HTTPException(
            status_code=422,
            detail=(
                f"{instructor} is designated as {designated_role.upper()} by the "
                "department rules. This role cannot be changed or overridden."
            ),
        )
    if role in ("chairman", "ecr", "ecm") and max_extra is not None and int(max_extra) != 0:
        raise HTTPException(
            status_code=422,
            detail=f"{role.upper()} faculty must have max_extra_duties set to 0.",
        )
    notes = (payload.get("notes") or "").strip()
    saved = database.upsert_faculty_policy({
        "instructor_name": instructor,
        "role": role,
        "max_extra_duties": max_extra,
        "notes": notes,
        "updated_at": _now(),
    })
    view = next(
        (item for item in _faculty_policy_view()
         if normalize_name(item["instructor"]) == normalize_name(instructor)),
        None,
    )
    return {
        "policy": saved,
        "faculty": view,
        "message": (
            f"{instructor} saved with role '{role}'. Recalculate the roster to "
            "apply the new policy."
        ),
    }


def delete_faculty_policy(instructor: str) -> dict:
    """Remove an override; for admin-added teachers this removes them entirely."""
    normalized = normalize_name(instructor)
    if not normalized:
        raise HTTPException(status_code=400, detail="Instructor name is required.")
    policy = database.get_faculty_policy(instructor)
    if not policy:
        # The policy may exist under a different spelling of the same name.
        policy = next(
            (row for row in _faculty_policy_rows()
             if normalize_name(row["instructor_name"]) == normalized),
            None,
        )
        if not policy:
            raise HTTPException(
                status_code=404, detail=f"No faculty policy found for '{instructor}'.",
            )
    database.delete_faculty_policy(policy["instructor_name"])
    return {
        "deleted": True,
        "instructor": policy["instructor_name"],
        "message": (
            "Policy override removed. Recalculate the roster to apply the "
            "default rules."
        ),
    }


# ---------------------------------------------------------------------------
# PDF Export Builders
# ---------------------------------------------------------------------------
def _extract_room_papers_info(plan_room: dict) -> str:
    """Format seated papers/courses and student counts inside a room from its seating sheet."""
    sheet = plan_room.get("seating_sheet") or {}
    columns = sheet.get("columns") or []
    counts: Dict[str, int] = defaultdict(int)
    order: List[str] = []
    for col in columns:
        cell_papers = col.get("cell_papers") or []
        cell_teachers = col.get("cell_teachers") or []
        roll_nos = col.get("roll_nos") or []
        if cell_papers:
            for idx, r in enumerate(roll_nos):
                r_str = str(r or "").strip()
                if not r_str or r_str.lower() == "buffer":
                    continue
                cp = (cell_papers[idx] if idx < len(cell_papers) else "").strip()
                if not cp or cp.lower() == "buffer":
                    continue
                ct = (cell_teachers[idx] if idx < len(cell_teachers) else "").strip()
                lbl = f"{cp} - {ct}" if ct else cp
                if lbl not in counts:
                    order.append(lbl)
                counts[lbl] += 1
        else:
            label = (col.get("paper_header") or col.get("paper") or "").strip()
            if not label or "vacant" in label.lower():
                continue
            seated = sum(
                1 for r in roll_nos
                if r and str(r).strip() and str(r).strip().lower() != "buffer"
            )
            if seated <= 0:
                continue
            if label not in counts:
                order.append(label)
            counts[label] += seated
    if order:
        return "; ".join(f"{lbl} ({counts[lbl]})" for lbl in order)
    col_papers = [p for p in (plan_room.get("column_papers") or []) if p]
    return ", ".join(dict.fromkeys(col_papers)) or "-"


def _build_room_meta_map(roster_slots: List[dict]) -> Dict[Tuple[str, str], dict]:
    """Return {(slot_id, room_id): {'papers_text': ..., 'seated': ..., 'capacity': ...}}."""
    meta: Dict[Tuple[str, str], dict] = {}
    for slot in roster_slots:
        sid = slot.get("slot_id")
        if not sid:
            continue
        try:
            plan = resolve_seating_plan(sid)
        except Exception:
            continue
        for rm in plan.get("rooms", []) or []:
            if (rm.get("seated") or 0) <= 0:
                continue
            rid = rm.get("room_id")
            if not rid:
                continue
            meta[(sid, rid)] = {
                "papers_text": _extract_room_papers_info(rm),
                "seated": rm.get("seated") or 0,
                "capacity": rm.get("capacity") or 0,
            }
    return meta


def _prepare_daily_summary_days(roster: Optional[dict] = None) -> list:
    roster = roster or get_roster_summary()
    roster_slots = roster.get("slots") or []
    duties = roster.get("duties") or []
    ecr_by_date = {row["date"]: row for row in (roster.get("ecr_schedule") or [])}
    room_meta = _build_room_meta_map(roster_slots)

    role_tags = {
        "own_subject": "Own",
        "extra": "Extra",
        "ecr_rotation": "ECR",
    }
    duties_by_slot_room: Dict[Tuple[str, str], List[str]] = defaultdict(list)
    for d in duties:
        tag = role_tags.get(d.get("duty_type", ""), "")
        inst = d.get("instructor", "")
        if inst:
            label = f"{inst} ({tag})" if tag else inst
            duties_by_slot_room[(d.get("slot_id", ""), d.get("room_id", ""))].append(label)

    days_map: Dict[str, dict] = {}
    for slot in roster_slots:
        d_str = slot.get("date", "")
        ecr_info = ecr_by_date.get(d_str, {})
        day_entry = days_map.setdefault(d_str, {
            "date": d_str,
            "morning_ecr": ecr_info.get("morning_ecr") or "-",
            "evening_ecr": ecr_info.get("evening_ecr") or "-",
            "slots": [],
        })
        rooms_out = []
        for rm in slot.get("rooms") or []:
            sid = slot["slot_id"]
            rid = rm["room_id"]
            meta = room_meta.get((sid, rid), {})
            rooms_out.append({
                "room_id": rid,
                "room_name": rm.get("room_name") or rid,
                "seated": meta.get("seated", 0),
                "capacity": meta.get("capacity", 0),
                "papers_text": meta.get("papers_text", "-"),
                "invigilators": duties_by_slot_room.get((sid, rid), []),
            })
        day_entry["slots"].append({
            "slot_id": slot["slot_id"],
            "start_time": slot.get("start_time", ""),
            "end_time": slot.get("end_time", ""),
            "is_morning": slot.get("is_morning", True),
            "ecr_incharge": slot.get("ecr_incharge") or "-",
            "rooms": rooms_out,
        })

    return [days_map[d] for d in sorted(days_map.keys())]


def compile_daily_summary_pdf_buffer():
    from exports import daily_exam_summary_pdf

    return daily_exam_summary_pdf(_prepare_daily_summary_days())


def compile_daily_summary_xlsx_buffer():
    from exports import daily_exam_summary_xlsx

    return daily_exam_summary_xlsx(_prepare_daily_summary_days())


def compile_workload_ecr_pdf_buffer():
    from exports import workload_and_ecr_pdf

    roster = get_roster_summary()
    return workload_and_ecr_pdf(
        roster.get("faculty") or [],
        roster.get("ecr_schedule") or [],
        stats=roster.get("stats") or {},
    )


def compile_workload_ecr_xlsx_buffer():
    from exports import workload_and_ecr_xlsx

    roster = get_roster_summary()
    return workload_and_ecr_xlsx(
        roster.get("faculty") or [],
        roster.get("ecr_schedule") or [],
        stats=roster.get("stats") or {},
    )


def compile_combined_reports_xlsx_buffer():
    from exports import combined_reports_xlsx

    roster = get_roster_summary()
    state = datesheet_state
    entries = state.get("datesheet") or []
    seating_by_slot = {}
    for slot_id in sorted({entry.get("slot_id") for entry in entries if entry.get("slot_id")}):
        try:
            seating_by_slot[slot_id] = resolve_seating_plan(slot_id)
        except Exception:
            seating_by_slot[slot_id] = {}
    return combined_reports_xlsx(
        _prepare_daily_summary_days(roster),
        roster.get("faculty") or [],
        roster.get("ecr_schedule") or [],
        stats=roster.get("stats") or {},
        datesheet_entries=entries,
        seating_by_slot=seating_by_slot,
        version=state.get("version", "1.0"),
    )


def compile_faculty_schedules_pdf_buffer():
    from exports import faculty_schedules_pdf

    roster = get_roster_summary()
    roster_slots = roster.get("slots") or []
    room_meta = _build_room_meta_map(roster_slots)
    room_papers_map = {k: v["papers_text"] for k, v in room_meta.items()}
    return faculty_schedules_pdf(
        roster.get("faculty") or [],
        roster.get("duties") or [],
        roster.get("ecr_schedule") or [],
        room_papers_map=room_papers_map,
    )


def compile_faculty_schedules_xlsx_buffer():
    from exports import faculty_schedules_xlsx

    roster = get_roster_summary()
    roster_slots = roster.get("slots") or []
    room_meta = _build_room_meta_map(roster_slots)
    room_papers_map = {k: v["papers_text"] for k, v in room_meta.items()}
    return faculty_schedules_xlsx(
        roster.get("faculty") or [],
        roster.get("duties") or [],
        roster.get("ecr_schedule") or [],
        room_papers_map=room_papers_map,
    )

