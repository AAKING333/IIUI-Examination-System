"""Teachers & Faculty management routes."""
import re
from typing import List, Optional
from fastapi import APIRouter, HTTPException, Query, status

from database import database
from data import store
from app.schemas.teacher import TeacherIn, TeacherUpdateIn, TeacherOut

router = APIRouter(prefix="/api/teachers", tags=["Teachers / Faculty"])


def _get_assigned_info(teacher_name: str):
    """Retrieve assigned courses and count from active instructor assignments."""
    clean_target = teacher_name.strip().lower()
    assignments = [
        a for a in store.instructor_assignments
        if a.get("instructor", "").strip().lower() == clean_target
    ]
    if not assignments:
        with database.connect() as conn:
            rows = conn.execute(
                "SELECT program, batch, section, course_code FROM instructor_assignments WHERE LOWER(TRIM(instructor)) = ?",
                (clean_target,)
            ).fetchall()
            assignments = [dict(r) for r in rows]

    formatted = []
    seen = set()
    for a in assignments:
        prog = a.get('program', '').strip()
        batch = a.get('batch', '').strip()
        sec = a.get('section', '').strip()
        code = a.get('course_code', '').strip()
        if code == 'SE 346' or prog in ('MISC', 'ALL') or (batch == 'ALL' and sec == 'ALL'):
            tag = "CS & IT All"
        else:
            tag = f"{prog} {batch} Sec {sec}".strip()
        item_str = f"{code} ({tag})"
        if item_str not in seen:
            seen.add(item_str)
            formatted.append(item_str)
    return len(formatted), formatted


@router.get("", response_model=List[TeacherOut])
def list_teachers(
    department: Optional[str] = Query(None, description="Filter by department"),
    active_only: Optional[bool] = Query(False, description="Filter active teachers only"),
):
    dep_val = department if isinstance(department, str) else None
    act_val = active_only if isinstance(active_only, bool) else False

    all_teachers = database.list_teachers()
    results = []
    for t in all_teachers:
        if dep_val and t.get("department", "").lower() != dep_val.lower():
            continue
        if act_val and not t.get("is_active", 1):
            continue
        count, courses = _get_assigned_info(t["name"])
        results.append(
            TeacherOut(
                id=t["id"],
                name=t["name"],
                designation=t.get("designation") or "Lecturer",
                department=t.get("department") or "Computer Science",
                email=t.get("email") or "",
                phone=t.get("phone") or "",
                is_active=bool(t.get("is_active", 1)),
                assigned_count=count,
                assigned_courses=courses,
            )
        )
    return results


@router.get("/{teacher_id}", response_model=TeacherOut)
def get_teacher(teacher_id: str):
    t = database.get_teacher(teacher_id)
    if not t:
        raise HTTPException(status_code=404, detail=f"Teacher '{teacher_id}' not found.")
    count, courses = _get_assigned_info(t["name"])
    return TeacherOut(
        id=t["id"],
        name=t["name"],
        designation=t.get("designation") or "Lecturer",
        department=t.get("department") or "Computer Science",
        email=t.get("email") or "",
        phone=t.get("phone") or "",
        is_active=bool(t.get("is_active", 1)),
        assigned_count=count,
        assigned_courses=courses,
    )


@router.post("", response_model=TeacherOut, status_code=status.HTTP_201_CREATED)
def create_teacher(payload: TeacherIn):
    clean_name = payload.name.strip()
    if len(clean_name) < 3 or not re.search(r"[A-Za-z]", clean_name):
        raise HTTPException(
            status_code=400,
            detail="Validation Error: Teacher name must contain at least 3 letters.",
        )
    existing = database.get_teacher_by_name(clean_name)
    if existing:
        raise HTTPException(
            status_code=400,
            detail=f"Validation Error: A faculty member named '{clean_name}' already exists.",
        )

    # Generate next ID (TCH-XXX)
    all_teachers = database.list_teachers()
    max_num = 0
    for t in all_teachers:
        m = re.match(r"TCH-(\d+)", t.get("id", ""))
        if m:
            max_num = max(max_num, int(m.group(1)))
    new_id = f"TCH-{max_num + 1:03d}"

    record = {
        "id": new_id,
        "name": clean_name,
        "designation": payload.designation.strip() if payload.designation else "Lecturer",
        "department": payload.department.strip() if payload.department else "Computer Science",
        "email": payload.email.strip() if payload.email else "",
        "phone": payload.phone.strip() if payload.phone else "",
        "is_active": 1 if payload.is_active else 0,
    }
    saved = database.upsert_teacher(record)
    count, courses = _get_assigned_info(saved["name"])
    return TeacherOut(
        id=saved["id"],
        name=saved["name"],
        designation=saved["designation"],
        department=saved["department"],
        email=saved["email"],
        phone=saved["phone"],
        is_active=bool(saved["is_active"]),
        assigned_count=count,
        assigned_courses=courses,
    )


@router.put("/{teacher_id}", response_model=TeacherOut)
def update_teacher(teacher_id: str, payload: TeacherUpdateIn):
    existing = database.get_teacher(teacher_id)
    if not existing:
        raise HTTPException(status_code=404, detail=f"Teacher '{teacher_id}' not found.")

    old_name = existing["name"]
    new_name = payload.name.strip() if payload.name is not None else old_name

    if new_name != old_name:
        if len(new_name) < 3 or not re.search(r"[A-Za-z]", new_name):
            raise HTTPException(
                status_code=400,
                detail="Validation Error: Teacher name must contain at least 3 letters.",
            )
        conflict = database.get_teacher_by_name(new_name)
        if conflict and conflict["id"] != teacher_id:
            raise HTTPException(
                status_code=400,
                detail=f"Validation Error: Another faculty member named '{new_name}' already exists.",
            )

    updated_record = {
        "id": teacher_id,
        "name": new_name,
        "designation": payload.designation.strip() if payload.designation is not None else existing.get("designation", "Lecturer"),
        "department": payload.department.strip() if payload.department is not None else existing.get("department", "Computer Science"),
        "email": payload.email.strip() if payload.email is not None else existing.get("email", ""),
        "phone": payload.phone.strip() if payload.phone is not None else existing.get("phone", ""),
        "is_active": 1 if (payload.is_active if payload.is_active is not None else bool(existing.get("is_active", 1))) else 0,
    }
    saved = database.upsert_teacher(updated_record)

    # If name changed, propagate to allocations and in-memory store
    if new_name != old_name:
        database.rename_teacher_references(old_name, new_name)
        for a in store.instructor_assignments:
            if a.get("instructor", "").strip().lower() == old_name.lower():
                a["instructor"] = new_name

    count, courses = _get_assigned_info(saved["name"])
    return TeacherOut(
        id=saved["id"],
        name=saved["name"],
        designation=saved["designation"],
        department=saved["department"],
        email=saved["email"],
        phone=saved["phone"],
        is_active=bool(saved["is_active"]),
        assigned_count=count,
        assigned_courses=courses,
    )


@router.delete("/{teacher_id}")
def delete_teacher(teacher_id: str, force: bool = Query(False)):
    force_val = force if isinstance(force, bool) else False
    existing = database.get_teacher(teacher_id)
    if not existing:
        raise HTTPException(status_code=404, detail=f"Teacher '{teacher_id}' not found.")

    count, courses = _get_assigned_info(existing["name"])
    if count > 0 and not force_val:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Cannot delete faculty member '{existing['name']}': They are currently assigned to "
                f"{count} course section(s) ({', '.join(courses[:3])}{'...' if len(courses) > 3 else ''}). "
                "Please reassign those sections to another instructor before deleting."
            ),
        )

    database.delete_teacher(teacher_id)
    return {"message": f"Faculty member '{existing['name']}' removed successfully."}
