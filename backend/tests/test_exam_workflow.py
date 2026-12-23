import os
import sys
import tempfile
import unittest
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

_database_directory = tempfile.TemporaryDirectory()
os.environ["EXAM_PORTAL_DB"] = str(Path(_database_directory.name) / "exam-test.sqlite3")

import data
import datesheet
import main
import seating
from database import DATABASE_PATH, SQLiteDatabase
from fastapi import HTTPException
from app.services.invigilation_service import (
    _is_own_subject,
    add_faculty_unavailability,
    clear_ecr_shift_override,
    create_manual_duty,
    delete_faculty_policy,
    delete_manual_duty,
    generate_duties,
    get_faculty_workload,
    get_roster_summary,
    is_ecr_member,
    is_no_duty_member,
    list_duties,
    list_faculty_policy,
    normalize_name,
    recalculate_duties,
    remove_faculty_unavailability,
    set_ecr_shift_override,
    swap_duties,
    swap_ecr_shifts,
    update_manual_duty,
    upsert_faculty_policy,
)


class ExamWorkflowTests(unittest.TestCase):
    def setUp(self):
        data.store.reset_to_seed()
        main.datesheet_state = {
            "datesheet": [],
            "unplaced": [],
            "total_capacity_per_slot": 0,
        }
        main.seating_cache.clear()

    def test_seed_covers_all_requested_cohorts_and_persists(self):
        students = data.store.get_students()
        self.assertEqual(len(students), 663)
        cohort_counts = Counter((student["program"], student["batch"]) for student in students)
        self.assertEqual(cohort_counts, {
            ("BSCS", "F22"): 11,
            ("BSCS", "F23"): 100,
            ("BSCS", "F24"): 72,
            ("BSCS", "F25"): 101,
            ("BSCS", "F26"): 106,
            ("BSIT", "F22"): 11,
            ("BSIT", "F23"): 58,
            ("BSIT", "F24"): 62,
            ("BSIT", "F25"): 73,
            ("BSIT", "F26"): 69,
        })

        reopened = SQLiteDatabase(DATABASE_PATH).load_master_data()
        self.assertEqual(len(reopened["students"]), 663)
        self.assertEqual(len(reopened["courses"]), 48)

    def test_seed_datesheet_is_complete_and_preserves_clash_rules(self):
        published = main.generate_datesheet_endpoint()
        self.assertEqual(published["status"], "PUBLISHED")
        self.assertEqual(published["unplaced"], [])
        self.assertTrue(published["datesheet"])

        # SE 311 Software Engineering is shared by BSCS/BSIT F25 under one teacher.
        se_entries = [e for e in published["datesheet"] if e["course_code"] == "SE 311"]
        self.assertTrue(len(se_entries) > 1)
        self.assertEqual(len(set(e["slot_id"] for e in se_entries)), 1)
        self.assertEqual(se_entries[0]["instructor"], "Mr. Muhammad Imran Saeed")

        teachers_by_slot = defaultdict(dict)
        for entry in published["datesheet"]:
            inst = entry["instructor"]
            sid = entry["slot_id"]
            code = entry["course_code"]
            # Courses without an assigned instructor share the "Unassigned"
            # placeholder, which is not a real teacher clash.
            if (inst or "").strip().lower() == "unassigned":
                continue
            if inst in teachers_by_slot[sid]:
                self.assertEqual(
                    teachers_by_slot[sid][inst], code,
                    f"Teacher {inst} scheduled for multiple DIFFERENT courses in slot {sid}: {teachers_by_slot[sid][inst]} vs {code}"
                )
            teachers_by_slot[sid][inst] = code

        # All batches studying a written course must have their exam in the same slot
        written_codes = {e["course_code"] for e in published["datesheet"] if not e.get("is_lab")}
        for code in written_codes:
            entries = [e for e in published["datesheet"] if e["course_code"] == code]
            slots = {e["slot_id"] for e in entries}
            self.assertEqual(len(slots), 1, f"Course {code} batches scheduled in multiple slots: {slots}")

        for student in data.store.get_students():
            papers = []
            enrolment_types = {item["course"]: item["type"] for item in student["enrolments"]}
            for entry in published["datesheet"]:
                paper = data.store.get_paper_section(student["roll_no"], entry["course_code"])
                if paper:
                    in_paper = (
                        paper["program"] == entry["program"]
                        and paper["batch"] == entry["batch"]
                        and paper["section"] in entry["sections"]
                    )
                else:
                    in_paper = (
                        entry["program"] == student["program"]
                        and entry["batch"] == student["batch"]
                        and student["section"] in entry["sections"]
                    )
                if in_paper and entry["course_code"] in enrolment_types:
                    papers.append(entry)
            self.assertEqual(len({paper["slot_id"] for paper in papers}), len(papers))
            daily_counts = Counter(paper["date"] for paper in papers)
            self.assertTrue(all(count <= 2 for count in daily_counts.values()))
            regular_written_days = [
                paper["date"] for paper in papers
                if enrolment_types[paper["course_code"]] == "regular"
                and not paper.get("is_lab")
                and paper["course_code"] not in ("GEC 103/GEC 104", "GEC 103 / GEC 104", "M101", "SE346", "URC 302", "URC302")
            ]
            self.assertEqual(len(regular_written_days), len(set(regular_written_days)))

    def test_seating_generation_does_not_mutate_master_course_rosters(self):
        published = main.generate_datesheet_endpoint()
        course = data.store.get_course("CS 342")
        original_rolls = list(course["student_roll_numbers"])
        entries = [
            entry for entry in published["datesheet"]
            if entry["course_code"] == "CS 342"
        ]
        self.assertGreater(len(entries), 1)

        for entry in entries:
            main._resolve_seating_plan(entry["slot_id"])
            self.assertEqual(course["student_roll_numbers"], original_rolls)

    def test_student_below_attendance_threshold_is_not_seated(self):
        student = data.store.get_students()[0]
        enrolments = [dict(item) for item in student["enrolments"]]
        enrolments[0]["attendance_percent"] = 74
        data.store.update_student(student["roll_no"], enrolments=enrolments)

        published = main.generate_datesheet_endpoint()
        course_code = enrolments[0]["course"]
        entry = next(
            item for item in published["datesheet"]
            if item["course_code"] == course_code
            and item["program"] == student["program"]
            and item["batch"] == student["batch"]
            and student["section"] in item["sections"]
        )
        plan = main._resolve_seating_plan(entry["slot_id"])
        seated_rolls = {
            cell["roll_no"]
            for room in plan["rooms"]
            for row in room["grid"]
            for cell in row
            if cell
        }
        self.assertNotIn(student["roll_no"], seated_rolls)
        verification = main._compile_student_exam_allocations()
        record = next(item for item in verification if item["roll_no"] == student["roll_no"])
        self.assertIn(course_code, {item["course_code"] for item in record["ineligible_courses"]})

    def test_lab_seating_rules_single_teacher_and_no_alternation(self):
        published = main.generate_datesheet_endpoint()
        lab_entries = [e for e in published["datesheet"] if e.get("is_lab")]
        self.assertTrue(len(lab_entries) > 0)

        allowed_labs = {"Lab 2", "Lab 3", "Lab 4", "Lab 5", "Lab 6", "Lab 7"}
        lab_codes = {e["course_code"] for e in lab_entries}
        slots_with_labs = set(e["slot_id"] for e in lab_entries)
        for sid in slots_with_labs:
            plan = main._resolve_seating_plan(sid)
            for room in plan["rooms"]:
                cols = room["seating_sheet"]["columns"]
                occupied_cols = [c for c in cols if any(c["roll_nos"])]
                if room.get("room_name") in allowed_labs:
                    teachers = set(t for t in (room.get("column_teachers") or []) if t)
                    self.assertLessEqual(len(teachers), 1, f"Multiple teachers found in {room['room_name']}: {teachers}")

                    occupied_indices = [idx for idx, c in enumerate(cols) if any(c["roll_nos"])]
                    if occupied_indices:
                        expected = list(range(occupied_indices[0], occupied_indices[-1] + 1))
                        self.assertEqual(occupied_indices, expected, f"Gaps found in lab {room['room_name']} columns!")

                    codes = set(c["course_code"] for c in occupied_cols if c["course_code"])
                    self.assertLessEqual(len(codes), 1)
                elif occupied_cols:
                    # Any hall seating a lab course must be an already-open written hall
                    # and must obey non-adjacent course placement.
                    has_lab_col = any(c.get("course_code") in lab_codes for c in occupied_cols)
                    if has_lab_col:
                        has_written_col = any(c.get("course_code") not in lab_codes for c in occupied_cols)
                        self.assertTrue(has_written_col, f"Empty hall {room['room_name']} opened purely for labs in {sid}")
                        self.assertTrue(room.get("adjacent_rule_pass", False))

    def test_lab_invigilation_duty_assigned_to_course_instructor(self):
        main.generate_datesheet_endpoint()
        class DummyPayload:
            slot_ids = []

        result = main.generate_invigilation_duties(DummyPayload())
        lab_duties = [d for d in result["duties"] if "LAB" in d["room_id"]]
        self.assertTrue(len(lab_duties) > 0)

        # At most 1 invigilator per lab room, and no instructor cloned across 2+ labs in same slot
        room_slot_pairs = [(d["slot_id"], d["room_id"]) for d in lab_duties]
        self.assertEqual(len(room_slot_pairs), len(set(room_slot_pairs)), "A lab room has duplicate duties in same slot!")
        instructor_slot_pairs = [(d["slot_id"], d["instructor"]) for d in lab_duties]
        self.assertEqual(len(instructor_slot_pairs), len(set(instructor_slot_pairs)), "Instructor assigned to multiple labs in same slot!")

        for d in lab_duties:
            self.assertIn(d["duty_type"], {"own_subject", "extra"})
            self.assertFalse(is_no_duty_member(d["instructor"]))
            if d["duty_type"] == "own_subject":
                plan = main._resolve_seating_plan(d["slot_id"])
                room = next(r for r in plan["rooms"] if r["room_id"] == d["room_id"])
                allowed = set(t for t in (room.get("column_teachers") or []) if t)
                for code in {c["course_code"] for c in room["seating_sheet"]["columns"] if c["course_code"]}:
                    allowed.update(data.store.get_instructors_for_course(code))
                self.assertIn(d["instructor"], allowed)

        self.assertTrue(any(d["duty_type"] == "extra" for d in lab_duties), "Split/overflow labs should assign extra duties")

    def test_no_adjacent_columns_share_same_course_and_instructor_in_halls(self):
        published = main.generate_datesheet_endpoint()
        all_slots = sorted(set(e["slot_id"] for e in published["datesheet"]))
        for sid in all_slots:
            plan = main._resolve_seating_plan(sid)
            for room in plan["rooms"]:
                if room.get("room_type") == "lab" or "Lab" in room.get("room_name", ""):
                    continue
                self.assertTrue(room["adjacent_rule_pass"], f"Adjacent rule failed in slot {sid} room {room['room_name']}")
                cols = room["seating_sheet"]["columns"]
                for i in range(len(cols) - 1):
                    c1, c2 = cols[i], cols[i + 1]
                    if c1["roll_nos"] and c2["roll_nos"]:
                        same_code = (c1["course_code"] == c2["course_code"])
                        same_inst = (c1["instructor"].strip().lower() == c2["instructor"].strip().lower())
                        self.assertFalse(
                            same_code and same_inst,
                            f"Adjacent cheating hazard in slot {sid} room {room['room_name']}: "
                            f"Cols {c1['column_no']} and {c2['column_no']} both share {c1['course_code']} - {c1['instructor']}!"
                        )

    def test_datesheet_reference_layout_xlsx_and_pdf(self):
        import openpyxl
        published = main.generate_datesheet_endpoint()
        self.assertEqual(published["status"], "PUBLISHED")

        # Test XLSX export
        xlsx_res = main.export_datesheet_xlsx()
        self.assertEqual(xlsx_res.status_code, 200)

        seating_by_slot = {}
        for entry in published["datesheet"]:
            sid = entry["slot_id"]
            if sid not in seating_by_slot:
                try:
                    seating_by_slot[sid] = main._resolve_seating_plan(sid)
                except Exception:
                    seating_by_slot[sid] = {}

        buf_x = main.datesheet_xlsx(published["datesheet"], seating_by_slot, version=published.get("version", "1.2"))
        wb = openpyxl.load_workbook(buf_x)
        self.assertIn("Theory Datesheet", wb.sheetnames)
        self.assertIn("Lab Datesheet", wb.sheetnames)
        ws = wb["Theory Datesheet"]

        # Check institutional headers (Rows 1-5 matching reference_datesheet.xlsx)
        self.assertEqual(ws.cell(1, 1).value, "INTERNATIONAL ISLAMIC UNIVERSITY")
        self.assertEqual(ws.cell(2, 1).value, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY")
        self.assertEqual(ws.cell(3, 1).value, "THEORY EXAMS DATESHEET (MALE) - FALL 2026")
        self.assertIn("Version", ws.cell(4, 1).value)

        expected_headers = [
            "Date  (Day)",
            "Course",
            "Instructor",
            "Batch(es)",
            "Room No.",
            "Students Count",
            "Total Students per Session",
        ]
        actual_headers = [ws.cell(5, c).value for c in range(1, 8)]
        self.assertEqual(actual_headers, expected_headers)

        # Verify Row 7 is a date banner
        row7_val = ws.cell(7, 1).value
        self.assertIn("2026", str(row7_val))
        self.assertIn("-", str(row7_val))

        # Verify Row 8 has 12-hour AM/PM formatted session time
        row8_time = str(ws.cell(8, 1).value)
        self.assertTrue("AM" in row8_time or "PM" in row8_time, f"Time in XLSX export must use 12-hour AM/PM: {row8_time}")

        # Test PDF export
        pdf_res = main.export_datesheet_pdf()
        self.assertEqual(pdf_res.status_code, 200)

        buf_p = main.datesheet_pdf(published["datesheet"], seating_by_slot, version=published.get("version", "1.2"))
        pdf_bytes = buf_p.getvalue()
        self.assertTrue(len(pdf_bytes) > 2000, "PDF export should produce valid document bytes")
        self.assertTrue(pdf_bytes.startswith(b"%PDF"), "Exported PDF must have valid PDF header")

    def test_invigilation_roster_enforces_staffing_ecr_and_cap(self):
        main.generate_datesheet_endpoint()
        result = generate_duties([])
        self.assertGreater(result["generated_count"], 0)

        summary = get_roster_summary()
        self.assertEqual(summary["stats"]["error_count"], 0)
        self.assertEqual(summary["stats"]["understaffed_rooms"], 0)
        self.assertEqual(summary["stats"]["overstaffed_rooms"], 0)

        for slot in summary["slots"]:
            for room in slot["rooms"]:
                if room["is_lab"]:
                    expected = 1
                elif room["room_name"] == "Room 26":
                    expected = 3
                elif room["room_name"] == "Room 19-A":
                    expected = 2
                else:
                    expected = 1
                self.assertEqual(room["required"], expected, room["room_name"])
                self.assertEqual(room["assigned"], expected, room["room_name"])

        hall_instructors = defaultdict(set)
        counted = Counter()
        slot_ecr_incharge = {
            slot["slot_id"]: normalize_name(slot.get("ecr_incharge") or "")
            for slot in summary["slots"]
            if slot.get("ecr_incharge") and slot.get("ecr_incharge") != "—"
        }
        for duty in summary["duties"]:
            self.assertNotEqual(
                duty["duty_type"], "ecr_rotation",
                "ECR Shift Incharge works in Control Room and must not hold a Room 26 relief duty.",
            )
            self.assertEqual(
                duty["is_counted"],
                0 if duty["duty_type"] == "own_subject" else 1,
            )
            if duty["is_counted"]:
                counted[normalize_name(duty["instructor"])] += 1
            active_ecr = slot_ecr_incharge.get(duty["slot_id"], "")
            if active_ecr:
                self.assertNotEqual(
                    normalize_name(duty["instructor"]),
                    active_ecr,
                    f"{duty['instructor']} is ECR Incharge for slot {duty['slot_id']} "
                    "and cannot invigilate a room/lab in that same slot.",
                )
            if duty["room_type"] != "lab":
                # Visiting faculty and the Chairman carry only own-subject
                # duties; the no-duty role is never on the roster.
                if duty["is_visiting"] or duty["is_chairman"]:
                    self.assertEqual(
                        duty["duty_type"], "own_subject",
                        f"{duty['instructor']} given an extra duty but is "
                        "exempt (own exam only)",
                    )
                self.assertFalse(
                    is_no_duty_member(duty["instructor"]),
                    f"{duty['instructor']} has the no-duty role but was "
                    "allotted a hall duty.",
                )
                normalized = normalize_name(duty["instructor"])
                self.assertNotIn(
                    normalized, hall_instructors[duty["slot_id"]],
                    f"{duty['instructor']} assigned to two halls in {duty['slot_id']}",
                )
                hall_instructors[duty["slot_id"]].add(normalized)

        self.assertTrue(
            summary["ecr_schedule"] and summary["stats"]["ecr_rotation_count"] > 0,
            "Expected shift-based ECR incharge schedule to be generated.",
        )
        self.assertTrue(
            all(value <= 5 for value in counted.values()),
            f"Extra-duty cap violated: {dict(counted)}",
        )
        for member in get_faculty_workload():
            if member["is_senior_role"]:
                self.assertLessEqual(
                    member["extra_duties"], 2,
                    f"Dire-need senior {member['name']} exceeded two extra duties.",
                )

    def test_invigilation_own_subject_room_placement(self):
        """Every own-subject hall duty sits in the room where the course is seated."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        duties = list_duties()
        self.assertTrue(duties)
        checked = 0
        for duty in duties:
            if duty["duty_type"] != "own_subject" or duty["room_type"] == "lab":
                continue
            plan = main._resolve_seating_plan(duty["slot_id"])
            room = next(
                (r for r in plan["rooms"] if r["room_id"] == duty["room_id"]), None
            )
            self.assertIsNotNone(room, f"Room {duty['room_id']} missing from plan")
            seated_teachers = {
                normalize_name(t) for t in (room.get("column_teachers") or []) if t
            }
            self.assertIn(
                normalize_name(duty["instructor"]), seated_teachers,
                f"{duty['instructor']} own-subject duty is not in the hall seating "
                f"their course ({room['room_name']}, slot {duty['slot_id']})",
            )
            checked += 1
        self.assertGreater(checked, 0, "Expected at least one own-subject hall duty.")

    def test_invigilation_no_duty_list_and_role_defaults(self):
        """Role defaults match the rulings: chairman own exam, visiting own
        exam, dire-need seniors capped, ECR rotation, and nobody on no-duty
        by default."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()

        no_duty_names = {m["name"] for m in summary["faculty"] if m["is_no_duty"]}
        visiting_names = {m["name"] for m in summary["faculty"] if m["is_visiting"]}
        chairman_names = {m["name"] for m in summary["faculty"] if m["is_chairman"]}
        senior_names = {m["name"] for m in summary["faculty"] if m["is_senior_role"]}
        ecr_names = {m["name"] for m in summary["faculty"] if m["is_ecr"]}
        roles = {normalize_name(m["name"]): m["faculty_role"] for m in summary["faculty"]}
        # The latest ruling retired the no-duty default: the Chairman holds
        # his own exam duty and the most-senior teachers carry dire-need
        # duties, so nobody defaults to the no_duty role.
        self.assertEqual(no_duty_names, set())
        # Faculty not on the DCS attendance list default to Visiting Lecturer.
        self.assertTrue(
            any("arif" in normalize_name(name) for name in visiting_names),
            "Expected non-DCS faculty to default to Visiting Lecturer.",
        )
        # The former ECL members now sit in the regular duty pool; Jibran Mir
        # moved to the ECR rotation pool.
        self.assertEqual(roles.get("mrmuhammadimransaeed"), "regular")
        self.assertEqual(roles.get("mrtahirhussain"), "regular")
        self.assertTrue(any("jibran" in n for n in {normalize_name(x) for x in ecr_names}))
        self.assertTrue(any("musharraf" in n or "musharaf" in n
                            for n in {normalize_name(x) for x in ecr_names}))
        self.assertTrue(any("tariqsadad" in n or "tariqsaddad" in n
                            for n in {normalize_name(x) for x in ecr_names}))
        self.assertTrue(any("muhammadnazir" in n or "muhammadnazeer" in n
                            for n in {normalize_name(x) for x in chairman_names}))
        self.assertTrue(any("muhammadmajid" in n
                            for n in {normalize_name(x) for x in senior_names}))

        for member in summary["faculty"]:
            if member["is_visiting"] or member["is_chairman"]:
                self.assertEqual(
                    member["extra_duties"], 0,
                    f"{member['name']} may only invigilate their own exams.",
                )
            if member["is_ecr"]:
                # ECR members carry rotation duties, which are exempt from
                # the extra-duty cap, and no counted extras of their own.
                self.assertEqual(
                    member["extra_duties"], 0,
                    f"ECR member {member['name']} must not carry generic "
                    "extra duties.",
                )
                self.assertGreaterEqual(member["ecr_rotation_duties"], 0)
            if member["is_senior_role"]:
                self.assertLessEqual(
                    member["extra_duties"], 2,
                    f"Dire-need senior {member['name']} exceeded two extra duties.",
                )

        for duty in summary["duties"]:
            self.assertFalse(
                is_no_duty_member(duty["instructor"]),
                f"{duty['instructor']} has the no-duty role but was "
                f"allotted a duty ({duty['slot_id']} / {duty['room_name']}).",
            )
            if duty["is_visiting"]:
                self.assertEqual(
                    duty["duty_type"], "own_subject",
                    f"{duty['instructor']} must only have own-subject duties.",
                )
            if duty.get("is_chairman"):
                self.assertEqual(
                    duty["duty_type"], "own_subject",
                    "The Chairman/HOD may only hold the duty of their own exam.",
                )

    def test_manual_duty_rejects_no_duty_and_exempt_members(self):
        """Manual overrides cannot allot duties to exempt roles (visiting,
        chairman, no-duty via policy)."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()
        duty = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab" and item["required_invigilators"] == 1
        )
        plan = main._resolve_seating_plan(duty["slot_id"])
        room = next(r for r in plan["rooms"] if r["room_id"] == duty["room_id"])
        seated_teachers = {
            normalize_name(t) for t in (room.get("column_teachers") or []) if t
        }
        rejected = 0
        for member in get_faculty_workload():
            normalized = normalize_name(member["name"])
            if member["is_visiting"] or member["is_chairman"]:
                # An exempt member whose own paper is seated in this exact
                # room may be assigned there; every other placement is
                # rejected (own exams only).
                if normalized in seated_teachers:
                    continue
                with self.assertRaises(HTTPException) as context:
                    update_manual_duty(duty["id"], {"instructor": member["name"]})
                self.assertEqual(context.exception.status_code, 422)
                rejected += 1
        self.assertGreater(rejected, 0, "Expected at least one rejected exemption.")

    def test_manual_duty_rejects_policy_no_duty_member(self):
        """An admin can switch a teacher to the no-duty role; the roster and
        manual overrides must then refuse every duty for them."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()
        member = next(
            item for item in get_faculty_workload()
            if item["faculty_role"] == "regular" and item["courses"]
        )
        upsert_faculty_policy({
            "instructor": member["name"],
            "role": "no_duty",
        })
        self.assertTrue(is_no_duty_member(member["name"]))
        duty = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab" and item["required_invigilators"] == 1
        )
        with self.assertRaises(HTTPException) as context:
            update_manual_duty(duty["id"], {"instructor": member["name"]})
        self.assertEqual(context.exception.status_code, 422)
        delete_faculty_policy(member["name"])
        self.assertFalse(is_no_duty_member(member["name"]))

    def test_invigilation_recalculation_is_deterministic(self):
        main.generate_datesheet_endpoint()
        generate_duties([])
        first = sorted(
            (duty["slot_id"], duty["room_id"], normalize_name(duty["instructor"]), duty["duty_type"])
            for duty in list_duties()
        )
        generate_duties([], preserve_manual=False)
        second = sorted(
            (duty["slot_id"], duty["room_id"], normalize_name(duty["instructor"]), duty["duty_type"])
            for duty in list_duties()
        )
        self.assertEqual(first, second)

    def test_invigilation_recalculation_can_target_one_slot(self):
        main.generate_datesheet_endpoint()
        generate_duties([])
        before = list_duties()
        target_slot = before[0]["slot_id"]
        other_before = sorted(
            (duty["slot_id"], duty["room_id"], normalize_name(duty["instructor"]))
            for duty in before
            if duty["slot_id"] != target_slot
        )

        result = recalculate_duties([target_slot], preserve_manual=False)
        self.assertGreater(result["generated_count"], 0)

        after = list_duties()
        other_after = sorted(
            (duty["slot_id"], duty["room_id"], normalize_name(duty["instructor"]))
            for duty in after
            if duty["slot_id"] != target_slot
        )
        self.assertEqual(other_before, other_after)
        self.assertTrue(any(duty["slot_id"] == target_slot for duty in after))

        summary = get_roster_summary()
        self.assertEqual(summary["stats"]["error_count"], 0)
        self.assertEqual(summary["stats"]["understaffed_rooms"], 0)
        self.assertEqual(summary["stats"]["overstaffed_rooms"], 0)

    def test_manual_override_is_preserved_by_recalculation(self):
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()
        duty = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab" and item["required_invigilators"] == 1
        )
        used = {
            normalize_name(item["instructor"])
            for item in summary["duties"]
            if item["slot_id"] == duty["slot_id"]
        }
        candidates = [
            faculty["name"] for faculty in get_faculty_workload()
            if not faculty["is_ecr"]
            and not faculty["is_no_duty"]
            and not faculty["is_chairman"]
            and not faculty["is_visiting"]
            and faculty["remaining_extra_capacity"] > 0
            and faculty["name"] != duty["instructor"]
            and normalize_name(faculty["name"]) not in used
        ]
        self.assertTrue(candidates)

        updated = None
        last_error = None
        for candidate in candidates:
            try:
                updated = update_manual_duty(
                    duty["id"], {"instructor": candidate, "notes": "manual swap"},
                )
                break
            except HTTPException as exc:
                last_error = exc
        self.assertIsNotNone(updated, f"Could not find a valid replacement: {last_error}")
        self.assertEqual(updated["source"], "manual")
        self.assertEqual(updated["instructor"], candidate)
        self.assertEqual(updated["notes"], "manual swap")

        result = recalculate_duties([], preserve_manual=True)
        self.assertGreaterEqual(result["preserved_manual_count"], 1)
        persisted = next(item for item in list_duties() if item["id"] == duty["id"])
        self.assertEqual(persisted["source"], "manual")
        self.assertEqual(persisted["instructor"], candidate)
        self.assertEqual(persisted["notes"], "manual swap")

        recalculate_duties([], preserve_manual=False)
        self.assertFalse(any(item["id"] == duty["id"] for item in list_duties()))

    def test_manual_override_rejects_hard_rule_violations(self):
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()
        duty = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab" and item["required_invigilators"] == 1
        )

        # The Chairman/HOD may only hold the duty of their own exam: any
        # other hall posting is rejected.
        workload = get_faculty_workload()
        chairman = next((item for item in workload if item["is_chairman"]), None)
        if chairman:
            normalized_chairman = normalize_name(chairman["name"])

            def _seated_teachers(item):
                plan = main._resolve_seating_plan(item["slot_id"])
                room = next(
                    (r for r in plan["rooms"] if r["room_id"] == item["room_id"]),
                    None,
                )
                return {
                    normalize_name(t) for t in (room.get("column_teachers") or []) if t
                } if room else set()

            target = next(
                item for item in summary["duties"]
                if item["room_type"] != "lab"
                and normalized_chairman not in _seated_teachers(item)
            )
            with self.assertRaises(HTTPException) as context:
                update_manual_duty(target["id"], {"instructor": chairman["name"]})
            self.assertEqual(context.exception.status_code, 422)

        same_slot = next(
            item for item in summary["duties"]
            if item["slot_id"] == duty["slot_id"]
            and item["id"] != duty["id"]
            and item["room_type"] != "lab"
        )
        with self.assertRaises(HTTPException):
            update_manual_duty(duty["id"], {"instructor": same_slot["instructor"]})

        with self.assertRaises(HTTPException) as context:
            delete_manual_duty(duty["id"])
        self.assertEqual(context.exception.status_code, 409)

        full_slot = next(
            slot for slot in summary["slots"]
            if any(room["assigned"] == room["required"] for room in slot["rooms"])
        )
        full_room = next(
            room for room in full_slot["rooms"] if room["assigned"] == room["required"]
        )
        candidate = next(
            item["name"] for item in get_faculty_workload()
            if not item["is_ecr"] and not item["is_no_duty"]
            and not item["is_chairman"] and not item["is_visiting"]
            and item["remaining_extra_capacity"] > 0
        )
        with self.assertRaises(HTTPException):
            create_manual_duty({
                "slot_id": full_slot["slot_id"],
                "room_id": full_room["room_id"],
                "instructor": candidate,
            })

    def test_datesheet_regeneration_rebuilds_invigilation_roster(self):
        main.generate_datesheet_endpoint()
        generate_duties([])
        self.assertTrue(list_duties())
        main.generate_datesheet_endpoint()
        rebuilt = list_duties()
        self.assertTrue(rebuilt, "A fresh datesheet must carry a rebuilt roster.")
        self.assertTrue(all(duty["source"] == "auto" for duty in rebuilt))

    def test_custom_seating_plan_edit_and_datesheet_sync(self):
        import copy
        published = main.generate_datesheet_endpoint()
        self.assertEqual(published["status"], "PUBLISHED")

        # Resolve algorithmic plan for S1
        plan_initial = main._resolve_seating_plan("S1")
        initial_room_names = [r["room_name"] for r in plan_initial["rooms"]]
        self.assertIn("Room 26", initial_room_names)
        self.assertIn("Room 28", initial_room_names)

        # Pick a dated sheet entry seated in the room we are about to vacate.
        sync_entry = next(
            e for e in main.datesheet_state["datesheet"]
            if e.get("slot_id") == "S1" and "Room 28" in (e.get("allocated_rooms") or [])
        )
        # Simulate the user emptying Room 28 entirely.
        plan_mod = copy.deepcopy(plan_initial)
        target = next(r for r in plan_mod["rooms"] if r["room_name"] == "Room 28")
        for col in target["seating_sheet"]["columns"]:
            col["roll_nos"] = [""] * len(col["roll_nos"])
            col["paper"] = "—"
            col["paper_header"] = "— (Vacant)"
        target["seated"] = 0

        # Save custom plan
        save_resp = main.save_custom_seating_plan(plan_mod)
        self.assertEqual(save_resp["status"], "success")

        # Verify updated plan
        plan_saved = main._resolve_seating_plan("S1")
        saved_room_names = [r["room_name"] for r in plan_saved["rooms"]]
        self.assertNotIn("Room 28", saved_room_names, "Vacated Room 28 must be dropped from active rooms.")
        self.assertIn("Room 26", saved_room_names)

        # Verify datesheet room synchronization
        synced_entries = [
            e for e in main.datesheet_state["datesheet"]
            if e.get("slot_id") == "S1"
            and e.get("course_code") == sync_entry["course_code"]
        ]
        self.assertTrue(synced_entries)
        for entry in synced_entries:
            self.assertNotIn(
                "Room 28", entry.get("allocated_rooms") or [],
                "Vacated Room 28 must be removed from the datesheet allocations.",
            )

        # Verify regenerate clears custom override
        reg = main.regenerate_seating_plan("S1")
        reg_rooms = [r["room_name"] for r in reg["rooms"]]
        self.assertIn("Room 28", reg_rooms)

    def test_terminal_datesheet_study_gap_rule(self):
        """Rule 9: In Final/Terminal datesheet, batches must get at least 1 day study gap between theory exams."""
        from datetime import datetime, timedelta
        base_d = datetime(2026, 12, 1)
        terminal_slots = []
        slot_num = 1
        for day_idx in range(18):
            d = (base_d + timedelta(days=day_idx)).date()
            if d.weekday() >= 5:
                continue
            d_str = d.strftime("%Y-%m-%d")
            terminal_slots.append({"id": f"S{slot_num}", "date": d_str, "start_time": "08:45", "end_time": "11:45", "label": "Morning"})
            slot_num += 1
            terminal_slots.append({"id": f"S{slot_num}", "date": d_str, "start_time": "14:30", "end_time": "17:30", "label": "Afternoon"})
            slot_num += 1

        res = datesheet.generate_datesheet(time_slots=terminal_slots)
        self.assertEqual(len(res["unplaced"]), 0, "All courses should be placed in terminal exam.")

        from collections import defaultdict
        cohort_dates = defaultdict(set)
        for e in res["datesheet"]:
            if not e.get("is_lab"):
                cohort_dates[(e.get("program"), e.get("batch"))].add(e["date"])

        for cohort, dates in cohort_dates.items():
            sorted_dates = sorted(list(dates))
            for i in range(len(sorted_dates) - 1):
                d1 = datetime.strptime(sorted_dates[i], "%Y-%m-%d").date()
                d2 = datetime.strptime(sorted_dates[i + 1], "%Y-%m-%d").date()
                diff = (d2 - d1).days
                self.assertGreaterEqual(
                    diff, 2,
                    f"Cohort {cohort} has theory exams on consecutive days {d1} and {d2} with 0 study gap days!"
                )

    def test_buffer_last_row_for_large_rooms(self):
        """Rule 10: Every 50+ cap hall (Room 19-A & Room 26) reserves the last seat of each column as buffer."""
        for r in data.store.get_rooms():
            cap = r.get("capacity", 0)
            res_cap = r.get("reserve_capacity", 0)
            if cap >= 50 and r.get("room_type") != "lab":
                heights = r.get("column_heights") or [r.get("rows", 0)] * r.get("columns", 0)
                self.assertEqual(res_cap, r.get("columns", 0), f"Large room {r['name']} reserve must equal its columns.")
                self.assertEqual(cap, sum(max(0, h - 1) for h in heights))
            else:
                self.assertEqual(res_cap, 0, f"Room {r['name']} (cap {cap}) must have 0 reserve capacity.")

        room_19a = next(r for r in data.store.get_rooms() if r["name"] == "Room 19-A")
        self.assertEqual(room_19a.get("column_heights"), [8, 8, 8, 8, 7, 7, 7, 7])
        self.assertTrue(any(r["name"] == "Room 19-B" for r in data.store.get_rooms()))

        def _assert_buffers(plan):
            for r in plan.get("rooms", []):
                cap = r.get("capacity", 0)
                if cap >= 50:
                    self.assertEqual(r.get("reserve_capacity", 0), r.get("columns", 0))
                    self.assertTrue(r.get("has_buffer_row"))
                    heights = r.get("column_heights") or [r.get("rows", 0)] * r.get("columns", 0)
                    for c_idx, height in enumerate(heights):
                        cell = r["grid"][height - 1][c_idx]
                        self.assertTrue(cell and cell.get("roll_no") == "Buffer" and cell.get("is_buffer"))
                else:
                    self.assertEqual(r.get("reserve_capacity", 0), 0)
                    self.assertFalse(r.get("has_buffer_row", False))

        courses_without_repeaters = [c for c in data.store.get_courses() if c["code"] in ("CS101", "CS201")]
        if courses_without_repeaters:
            _assert_buffers(seating.build_seating_plan(courses_without_repeaters))

        course_gec112 = [c for c in data.store.get_courses() if c["code"] in ("GEC 112", "GEC112")]
        if course_gec112:
            _assert_buffers(seating.build_seating_plan(course_gec112))

    def test_ecr_rotation_pattern(self):
        """Shift-based ECR rotation: balanced across ECR members, skips shifts
        where the member has their own paper, and isolates active ECR Incharges
        from room/lab invigilation during that shift."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        from app.services.invigilation_service import (
            _ecr_rotation_order,
            _faculty_registry,
        )
        registry, _ = _faculty_registry()
        cycle = [normalize_name(member) for member in _ecr_rotation_order(registry)]
        self.assertIn(len(cycle), (3, 4), "Expected 3 or 4 ECR rotation members.")

        summary = get_roster_summary()
        ecr_schedule = summary["ecr_schedule"]
        self.assertTrue(ecr_schedule, "Expected shift-based ECR schedule to be generated.")

        duties_by_slot = defaultdict(set)
        for duty in summary["duties"]:
            self.assertNotEqual(
                duty["duty_type"], "ecr_rotation",
                "ECR members should not receive Room 26 relief room duties.",
            )
            duties_by_slot[duty["slot_id"]].add(normalize_name(duty["instructor"]))

        for row in ecr_schedule:
            m_name = row.get("morning_ecr") or "—"
            e_name = row.get("evening_ecr") or "—"
            if m_name != "—" and e_name != "—":
                self.assertNotEqual(
                    normalize_name(m_name),
                    normalize_name(e_name),
                    f"Same day {row['date']} morning and evening cannot have the same ECR member.",
                )
            for is_morning, member_name in ((True, m_name), (False, e_name)):
                if member_name == "—":
                    continue
                member_norm = normalize_name(member_name)
                for slot_info in summary["slots"]:
                    if slot_info["date"] != row["date"] or bool(slot_info["is_morning"]) != is_morning:
                        continue
                    slot_entries = [
                        entry for entry in main.datesheet_state["datesheet"]
                        if entry.get("slot_id") == slot_info["slot_id"]
                    ]
                    self.assertFalse(
                        _is_own_subject(member_name, slot_entries),
                        f"ECR member {member_name} cannot be ECR Incharge during own exam in slot {slot_info['slot_id']}",
                    )
                    self.assertNotIn(
                        member_norm,
                        duties_by_slot[slot_info["slot_id"]],
                        f"ECR Incharge {member_name} cannot hold room/lab invigilation in slot {slot_info['slot_id']}",
                    )

        ecr_loads = [m["ecr_rotation_duties"] for m in get_faculty_workload() if m["is_ecr"]]
        self.assertTrue(ecr_loads, "Expected ECR members in faculty workload.")
        self.assertLessEqual(
            max(ecr_loads) - min(ecr_loads),
            1,
            f"ECR shift workload should be balanced across ECR members: {ecr_loads}",
        )

    def test_faculty_policy_override_and_admin_added_teacher(self):
        """Admin can add teachers and override roles / duty caps; the roster
        and validation follow the policy immediately."""
        main.generate_datesheet_endpoint()
        generate_duties([])

        # 1. Per-teacher cap override via the policy table.
        member = next(
            m for m in get_faculty_workload()
            if m["faculty_role"] == "regular" and m["courses"] and m["extra_duties"] >= 1
        )
        upsert_faculty_policy({
            "instructor": member["name"],
            "role": "regular",
            "max_extra_duties": 1,
        })
        workload = {m["name"]: m for m in get_faculty_workload()}
        self.assertEqual(workload[member["name"]]["max_duties"], 1)
        self.assertEqual(workload[member["name"]]["remaining_extra_capacity"], 0)
        # Re-assigning any further extra duty to them must now be refused.
        summary = get_roster_summary()
        member_slot = next(
            d["slot_id"] for d in summary["duties"]
            if normalize_name(d["instructor"]) == normalize_name(member["name"])
            and d["is_counted"]
        )
        target = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab"
            and item["slot_id"] != member_slot
            and normalize_name(member["name"]) not in {
                normalize_name(t)
                for t in (next(
                    r for r in main._resolve_seating_plan(item["slot_id"])["rooms"]
                    if r["room_id"] == item["room_id"]
                ).get("column_teachers") or [])
            }
        )
        with self.assertRaises(HTTPException) as context:
            update_manual_duty(target["id"], {"instructor": member["name"]})
        self.assertEqual(context.exception.status_code, 422)
        delete_faculty_policy(member["name"])

        # 2. Admin-added teacher (no course assignment) joins the roster.
        added_name = "Dr. Test Added Teacher"
        upsert_faculty_policy({"instructor": added_name, "role": "visiting"})
        added = next(
            m for m in get_faculty_workload()
            if normalize_name(m["name"]) == normalize_name(added_name)
        )
        self.assertEqual(added["faculty_role"], "visiting")
        # Visiting faculty may only invigilate their own exam: hall postings
        # are rejected.
        summary = get_roster_summary()
        duty = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab" and item["required_invigilators"] == 1
        )
        with self.assertRaises(HTTPException) as context:
            update_manual_duty(duty["id"], {"instructor": added_name})
        self.assertEqual(context.exception.status_code, 422)
        # Role becomes regular -> the teacher can be swapped into a hall duty.
        upsert_faculty_policy({
            "instructor": added_name, "role": "regular", "max_extra_duties": 2,
        })
        # The added teacher has no duties yet, so any free hall reassignment
        # works: pick a single-invigilator hall duty to swap onto them.
        candidate_duty = next(
            item for item in summary["duties"]
            if item["room_type"] != "lab" and item["required_invigilators"] == 1
        )
        updated = update_manual_duty(candidate_duty["id"], {"instructor": added_name})
        self.assertEqual(updated["instructor"], added_name)
        # 3. Deleting the policy removes the admin-added teacher; a clean
        # recalculation then clears any duties they were holding.
        delete_faculty_policy(added_name)
        recalculate_duties([], preserve_manual=False)
        self.assertFalse(any(
            normalize_name(m["name"]) == normalize_name(added_name)
            for m in get_faculty_workload()
        ))

    def test_own_subject_teacher_placed_in_max_student_room(self):
        """A course teacher's hall duty lands in the room holding the largest
        share of their students (rooms 26/18 first), unless that room was
        already fully staffed."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()
        assigned_by_room = defaultdict(int)
        required_by_room = {}
        for slot in summary["slots"]:
            for room in slot["rooms"]:
                assigned_by_room[(slot["slot_id"], room["room_id"])] = room["assigned"]
                required_by_room[(slot["slot_id"], room["room_id"])] = room["required"]
        checked = 0
        for duty in list_duties():
            if duty["duty_type"] != "own_subject" or duty["room_type"] == "lab":
                continue
            plan = main._resolve_seating_plan(duty["slot_id"])
            halls = [
                r for r in plan["rooms"]
                if r.get("room_type") != "lab" and "Lab" not in r.get("room_name", "")
            ]
            counts = {}
            seated_by_room = {}
            for room in halls:
                total = 0
                for col in room["seating_sheet"]["columns"]:
                    teachers = [
                        p.strip() for p in str(col.get("instructor") or "").split("/")
                    ]
                    if not any(
                        normalize_name(t) == normalize_name(duty["instructor"])
                        for t in teachers
                    ):
                        continue
                    total += sum(
                        1 for roll in col["roll_nos"]
                        if roll and str(roll).strip()
                        and str(roll).strip().lower() != "buffer"
                    )
                counts[room["room_id"]] = total
                seated_by_room[room["room_id"]] = room.get("seated", 0) or 0
            if not counts or not any(counts.values()):
                continue
            best = max(
                counts,
                key=lambda rid: (counts[rid], seated_by_room[rid]),
            )
            room_full = assigned_by_room[(duty["slot_id"], best)] >= required_by_room[
                (duty["slot_id"], best)
            ]
            if counts[best] > counts[duty["room_id"]] and not room_full:
                self.fail(
                    f"{duty['instructor']} own-subject duty in "
                    f"{duty['room_id']} instead of the max-student room {best} "
                    f"({duty['slot_id']})."
                )
            checked += 1
        self.assertGreater(checked, 0, "Expected own-subject hall duties to check.")

    def test_largest_cohorts_seated_in_largest_halls(self):
        """Room 26 / Room 19-A (the biggest halls) hold the biggest cohorts."""
        main.generate_datesheet_endpoint()
        slots = sorted({e["slot_id"] for e in main.datesheet_state["datesheet"]})
        checked = 0
        for slot_id in slots:
            plan = main._resolve_seating_plan(slot_id)
            halls = [
                r for r in plan["rooms"]
                if r.get("room_type") != "lab"
                and "Lab" not in r.get("room_name", "")
                and r.get("seated", 0) > 0
            ]
            if len(halls) < 2:
                continue
            biggest = max(halls, key=lambda r: r["seated"])
            self.assertIn(
                biggest["room_name"], {"Room 26", "Room 19-A"},
                f"Slot {slot_id}: largest hall cohort seated in "
                f"{biggest['room_name']} instead of Room 26/19-A.",
            )
            checked += 1
        self.assertGreater(checked, 0)

    def test_manual_leave_duty_swap_and_ecr_shift_swap(self):
        """Manual faculty unavailability, atomic duty swap, and ECR Morning/Evening shift swap."""
        main.generate_datesheet_endpoint()
        generate_duties([])
        summary = get_roster_summary()
        slot_meta = {s["slot_id"]: s for s in summary["slots"]}
        role_by_norm = {normalize_name(m["name"]): m["faculty_role"] for m in get_faculty_workload()}

        # 1. Mark a regular instructor with an extra duty unavailable on that date/shift
        sample_duty = next(
            d for d in summary["duties"]
            if d["duty_type"] == "extra"
            and role_by_norm.get(normalize_name(d["instructor"])) == "regular"
        )
        s_info = slot_meta[sample_duty["slot_id"]]
        target_shift = "morning" if s_info["is_morning"] else "evening"
        leave_res = add_faculty_unavailability({
            "instructor": sample_duty["instructor"],
            "exam_date": s_info["date"],
            "shift": target_shift,
            "reason": "Medical Leave",
            "auto_reassign": True,
        })
        self.assertGreaterEqual(leave_res["released_duties"], 1)
        summary_after_leave = get_roster_summary()
        for d in summary_after_leave["duties"]:
            ds = slot_meta[d["slot_id"]]
            if ds["date"] == s_info["date"] and ("morning" if ds["is_morning"] else "evening") == target_shift:
                self.assertNotEqual(normalize_name(d["instructor"]), normalize_name(sample_duty["instructor"]))
        refilled = next(d for d in summary_after_leave["duties"] if d["slot_id"] == sample_duty["slot_id"] and d["room_id"] == sample_duty["room_id"])
        with self.assertRaises(HTTPException) as ctx:
            update_manual_duty(refilled["id"], {"instructor": sample_duty["instructor"]})
        self.assertEqual(ctx.exception.status_code, 422)
        del_res = remove_faculty_unavailability(leave_res["entry"]["id"])
        self.assertTrue(del_res["deleted"])

        # 2. Swap two regular hall extra duties across different slots
        current = get_roster_summary()
        busy_in_slot = defaultdict(set)
        for d in current["duties"]:
            busy_in_slot[d["slot_id"]].add(normalize_name(d["instructor"]))
        entries_by_slot = defaultdict(list)
        for e in main.datesheet_state["datesheet"]:
            entries_by_slot[e["slot_id"]].append(e)

        candidates = [
            d for d in current["duties"]
            if d["duty_type"] == "extra"
            and d["room_type"] != "lab"
            and role_by_norm.get(normalize_name(d["instructor"])) == "regular"
        ]
        pair = None
        for i, d1 in enumerate(candidates):
            for d2 in candidates[i + 1:]:
                if d1["slot_id"] == d2["slot_id"]:
                    continue
                n1, n2 = normalize_name(d1["instructor"]), normalize_name(d2["instructor"])
                if n1 == n2:
                    continue
                if n2 in busy_in_slot[d1["slot_id"]] or n1 in busy_in_slot[d2["slot_id"]]:
                    continue
                if _is_own_subject(d2["instructor"], entries_by_slot[d1["slot_id"]]):
                    continue
                if _is_own_subject(d1["instructor"], entries_by_slot[d2["slot_id"]]):
                    continue
                pair = (d1, d2)
                break
            if pair:
                break
        self.assertIsNotNone(pair, "Expected two swappable extra hall duties.")
        d1, d2 = pair
        swapped_duties = swap_duties(d1["id"], d2["id"])
        self.assertTrue(swapped_duties["swapped"])
        by_id = {d["id"]: d for d in list_duties()}
        self.assertEqual(normalize_name(by_id[d1["id"]]["instructor"]), normalize_name(d2["instructor"]))
        self.assertEqual(normalize_name(by_id[d2["id"]]["instructor"]), normalize_name(d1["instructor"]))

        # 3. Swap Morning <-> Evening ECR shifts on an eligible exam day, then clear override
        ecr_row = None
        for row in current["ecr_schedule"]:
            m_name, e_name = row.get("morning_ecr"), row.get("evening_ecr")
            if not m_name or m_name == "—" or not e_name or e_name == "—":
                continue
            m_entries = [e for s in current["slots"] if s["date"] == row["date"] and s["is_morning"] for e in entries_by_slot[s["slot_id"]]]
            e_entries = [e for s in current["slots"] if s["date"] == row["date"] and not s["is_morning"] for e in entries_by_slot[s["slot_id"]]]
            if not _is_own_subject(e_name, m_entries) and not _is_own_subject(m_name, e_entries):
                ecr_row = row
                break
        self.assertIsNotNone(ecr_row, "Expected an exam day eligible for Morning/Evening ECR swap.")
        ecr_swapped = swap_ecr_shifts(ecr_row["date"])
        self.assertEqual(normalize_name(ecr_swapped["morning_ecr"]), normalize_name(ecr_row["evening_ecr"]))
        self.assertEqual(normalize_name(ecr_swapped["evening_ecr"]), normalize_name(ecr_row["morning_ecr"]))
        sched_after = next(r for r in get_roster_summary()["ecr_schedule"] if r["date"] == ecr_row["date"])
        self.assertTrue(sched_after["morning_is_manual"])
        self.assertTrue(sched_after["evening_is_manual"])
        clear_ecr_shift_override(ecr_row["date"], "morning")
        clear_ecr_shift_override(ecr_row["date"], "evening")
        sched_cleared = next(r for r in get_roster_summary()["ecr_schedule"] if r["date"] == ecr_row["date"])
        self.assertFalse(sched_cleared["morning_is_manual"])
        self.assertFalse(sched_cleared["evening_is_manual"])


if __name__ == "__main__":
    unittest.main()
