import sys
import unittest
import datetime
from pathlib import Path
from fastapi import HTTPException
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import data
from app.schemas.time_slot import AutoGenerateSlotsIn, SlotPresetIn
from app.routers.time_slots import (
    apply_lab_days,
    save_lab_mode,
    get_lab_mode,
    auto_generate_time_slots_endpoint,
    create_exam_preset,
)


class LabDaysConfigurationTests(unittest.TestCase):
    def setUp(self):
        data.store.reset_to_seed()
        self.config_path = Path(__file__).resolve().parent.parent / "presets_config.json"
        self.original_config = self.config_path.read_text(encoding="utf-8") if self.config_path.exists() else None

    def tearDown(self):
        if self.original_config and self.config_path.exists():
            self.config_path.write_text(self.original_config, encoding="utf-8")

    def test_schema_rejects_more_than_3_lab_days(self):
        # AutoGenerateSlotsIn schema validation
        today = datetime.date.today()
        from_date = (today + datetime.timedelta(days=1)).isoformat()
        to_date = (today + datetime.timedelta(days=10)).isoformat()

        with self.assertRaises(ValidationError) as ctx:
            AutoGenerateSlotsIn(
                from_date=from_date,
                to_date=to_date,
                sessions_per_day=4,
                long_break_minutes=60,
                lab_mode="separate_days",
                lab_days_count=4,
            )
        self.assertIn("Maximum 3 days can be fixed for labs", str(ctx.exception))

        # SlotPresetIn schema validation
        with self.assertRaises(ValidationError) as ctx2:
            SlotPresetIn(
                preset="midterm",
                from_date=from_date,
                lab_mode="separate_days",
                lab_days_count=5,
            )
        self.assertIn("Maximum 3 days can be fixed for labs", str(ctx2.exception))

    def test_schema_accepts_valid_1_to_3_lab_days(self):
        today = datetime.date.today()
        from_date = (today + datetime.timedelta(days=1)).isoformat()
        to_date = (today + datetime.timedelta(days=10)).isoformat()

        for count in (1, 2, 3):
            req = AutoGenerateSlotsIn(
                from_date=from_date,
                to_date=to_date,
                sessions_per_day=4,
                long_break_minutes=60,
                lab_mode="separate_days",
                lab_days_count=count,
            )
            self.assertEqual(req.lab_days_count, count)

            preset_req = SlotPresetIn(
                preset="midterm",
                from_date=from_date,
                lab_mode="separate_days",
                lab_days_count=count,
            )
            self.assertEqual(preset_req.lab_days_count, count)

    def test_apply_lab_days_stamps_exact_number_of_days(self):
        today = datetime.date.today()
        from_date = (today + datetime.timedelta(days=1)).isoformat()
        to_date = (today + datetime.timedelta(days=10)).isoformat()

        req = AutoGenerateSlotsIn(
            from_date=from_date,
            to_date=to_date,
            sessions_per_day=4,
            long_break_minutes=60,
            replace_existing=True,
            lab_mode="separate_days",
            lab_days_count=3,
        )
        res = auto_generate_time_slots_endpoint(req)
        slots = data.store.get_time_slots()
        distinct_dates = sorted(list({s["date"] for s in slots}))
        lab_dates = sorted(list({s["date"] for s in slots if s.get("slot_type") == "lab"}))

        # Total distinct exam days
        self.assertGreater(len(distinct_dates), 3)
        # Exactly 3 days stamped as lab
        self.assertEqual(len(lab_dates), 3)
        # And they are the last 3 days
        self.assertEqual(lab_dates, distinct_dates[-3:])

    def test_concurrent_mode_has_no_separate_lab_days(self):
        today = datetime.date.today()
        from_date = (today + datetime.timedelta(days=1)).isoformat()
        to_date = (today + datetime.timedelta(days=10)).isoformat()

        req = AutoGenerateSlotsIn(
            from_date=from_date,
            to_date=to_date,
            sessions_per_day=4,
            long_break_minutes=60,
            replace_existing=True,
            lab_mode="concurrent",
        )
        res = auto_generate_time_slots_endpoint(req)
        slots = data.store.get_time_slots()
        lab_slots = [s for s in slots if s.get("slot_type") == "lab"]
        self.assertEqual(len(lab_slots), 0)

    def test_separate_dates_generates_independent_lab_and_theory_ranges(self):
        today = datetime.date.today()
        lab_from = (today + datetime.timedelta(days=1)).isoformat()
        theory_from = (today + datetime.timedelta(days=10)).isoformat()

        req = AutoGenerateSlotsIn(
            from_date=theory_from,
            exam_days=10,
            start_time="08:45",
            duration_minutes=150,
            break_minutes=15,
            sessions_per_day=2,
            long_break_minutes=180,
            skip_weekends=True,
            replace_existing=True,
            lab_mode="separate_dates",
            lab_from_date=lab_from,
            lab_exam_days=4,
            lab_start_time="08:45",
            lab_duration_minutes=150,
            lab_break_minutes=15,
            lab_sessions_per_day=3,
            lab_long_break_minutes=30,
            lab_skip_weekends=True,
        )
        res = auto_generate_time_slots_endpoint(req)
        self.assertEqual(res["lab_mode"], "separate_dates")

        slots = data.store.get_time_slots()
        lab_dates = {s["date"] for s in slots if s.get("slot_type") == "lab"}
        written_dates = {s["date"] for s in slots if s.get("slot_type") == "written"}
        self.assertEqual(len(lab_dates), 4)
        self.assertEqual(len(written_dates), 10)
        self.assertTrue(lab_dates.isdisjoint(written_dates))

    def test_separate_dates_rejects_overlapping_lab_and_theory_dates(self):
        today = datetime.date.today()
        from_date = (today + datetime.timedelta(days=1)).isoformat()

        req = AutoGenerateSlotsIn(
            from_date=from_date,
            exam_days=6,
            start_time="08:45",
            duration_minutes=150,
            break_minutes=15,
            sessions_per_day=2,
            long_break_minutes=180,
            skip_weekends=True,
            replace_existing=True,
            lab_mode="separate_dates",
            lab_from_date=from_date,
            lab_exam_days=3,
        )
        with self.assertRaises(HTTPException) as ctx:
            auto_generate_time_slots_endpoint(req)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("overlap", ctx.exception.detail.lower())

    def test_separate_dates_enforces_min_3_and_max_4_lab_days(self):
        today = datetime.date.today()
        lab_from = (today + datetime.timedelta(days=1)).isoformat()
        theory_from = (today + datetime.timedelta(days=12)).isoformat()

        for invalid_days in (2, 5):
            with self.assertRaises(ValidationError):
                AutoGenerateSlotsIn(
                    from_date=theory_from,
                    exam_days=8,
                    sessions_per_day=2,
                    long_break_minutes=120,
                    lab_mode="separate_dates",
                    lab_from_date=lab_from,
                    lab_exam_days=invalid_days,
                )

        for valid_days in (3, 4):
            req = AutoGenerateSlotsIn(
                from_date=theory_from,
                exam_days=8,
                sessions_per_day=2,
                long_break_minutes=120,
                lab_mode="separate_dates",
                lab_from_date=lab_from,
                lab_exam_days=valid_days,
            )
            self.assertEqual(req.lab_exam_days, valid_days)

    def test_daily_start_before_0830_and_end_after_1910_raise_errors(self):
        today = datetime.date.today()
        from_date = (today + datetime.timedelta(days=1)).isoformat()

        with self.assertRaises(ValidationError) as ctx1:
            AutoGenerateSlotsIn(
                from_date=from_date,
                exam_days=6,
                start_time="08:15",
                duration_minutes=90,
                break_minutes=15,
                sessions_per_day=2,
                long_break_minutes=120,
            )
        self.assertIn("08:30 AM", str(ctx1.exception))

        with self.assertRaises(HTTPException) as ctx2:
            auto_generate_time_slots_endpoint(
                AutoGenerateSlotsIn(
                    from_date=from_date,
                    exam_days=6,
                    start_time="08:30",
                    duration_minutes=180,
                    break_minutes=15,
                    sessions_per_day=4,
                    long_break_minutes=60,
                    replace_existing=True,
                )
            )
        self.assertEqual(ctx2.exception.status_code, 400)
        self.assertIn("07:10 PM", ctx2.exception.detail)

    def test_import_datesheet_from_xlsx_roundtrip_and_reference(self):
        import base64
        from exports import datesheet_xlsx
        from app.routers.datesheet import DatesheetImportIn, import_datesheet_xlsx_endpoint

        sample_entries = [
            {
                "course_code": "GEC 114 L",
                "course_title": "Application of Information & Communication Technologies Lab",
                "instructor": "Mr. M. Kashif Shafique",
                "program": "BSIT",
                "batch": "F26",
                "batches": "BSIT F26",
                "is_lab": True,
                "students": 40,
                "slot_id": "S1",
                "date": "2026-12-21",
                "start_time": "08:45",
                "end_time": "11:15",
                "allocated_rooms": ["Lab_3"],
            },
            {
                "course_code": "GEC 102",
                "course_title": "Functional English",
                "instructor": "Mr. Kausar Mehmood",
                "program": "BSIT",
                "batch": "F26",
                "batches": "BSIT F26",
                "is_lab": False,
                "students": 90,
                "slot_id": "S2",
                "date": "2026-12-28",
                "start_time": "08:45",
                "end_time": "11:15",
                "allocated_rooms": ["Room 26"],
            },
        ]
        buf = datesheet_xlsx(sample_entries, {}, version="1.0")
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        res = import_datesheet_xlsx_endpoint(DatesheetImportIn(filename="manual.xlsx", content_base64=b64))
        self.assertEqual(res["status"], "PUBLISHED")
        self.assertEqual(len(res["datesheet"]), 2)
        codes = {e["course_code"] for e in res["datesheet"]}
        self.assertIn("GEC 114 L", codes)
        self.assertIn("GEC 102", codes)

    def test_datesheet_xlsx_splits_lab_and_theory_sheets_matching_reference(self):
        import openpyxl
        from exports import datesheet_xlsx

        entries = [
            {
                "course_code": "GEC114L",
                "course_title": "Application of Information and Communication Technologies Lab",
                "instructor": "Mr. M. Kashif Shafique",
                "program": "BSIT",
                "batch": "F26",
                "batches": "BSIT F26",
                "is_lab": True,
                "students": 40,
                "slot_id": "S1",
                "date": "2026-12-21",
                "start_time": "08:45",
                "end_time": "11:15",
                "allocated_rooms": ["Lab_3"],
            },
            {
                "course_code": "CS212L",
                "course_title": "Object Oriented Programming Lab",
                "instructor": "Dr. Muhammad Nadeem",
                "program": "BSCS",
                "batch": "F25",
                "batches": "BSCS F25",
                "is_lab": True,
                "students": 38,
                "slot_id": "S2",
                "date": "2026-12-21",
                "start_time": "11:30",
                "end_time": "14:00",
                "allocated_rooms": ["Lab_4"],
            },
            {
                "course_code": "GEC102",
                "course_title": "Functional English",
                "instructor": "Mr. Kausar Mehmood",
                "program": "BSIT",
                "batch": "F26",
                "batches": "BSIT F26",
                "is_lab": False,
                "students": 90,
                "slot_id": "S3",
                "date": "2026-12-28",
                "start_time": "08:45",
                "end_time": "11:15",
                "allocated_rooms": ["Auditorium"],
            },
        ]

        buf = datesheet_xlsx(entries, {}, version="1.0")
        wb = openpyxl.load_workbook(buf)
        self.assertEqual(wb.sheetnames, ["Lab Datesheet", "Theory Datesheet"])

        ws_lab = wb["Lab Datesheet"]
        self.assertEqual(ws_lab.cell(3, 1).value, "LAB EXAMS DATESHEET (MALE) - FALL 2026")
        self.assertEqual(ws_lab.cell(4, 1).value, "Version 1.0")
        self.assertEqual(ws_lab.cell(7, 1).value, "21/12/2026 - Monday")
        self.assertIn("Total Day Candidates: 78 students", str(ws_lab.cell(7, 6).value))
        self.assertEqual(ws_lab.cell(8, 1).value, "Morning -> 08:45 AM - 11:15 AM")
        self.assertEqual(ws_lab.cell(9, 1).value, "08:45 AM - 11:15 AM")
        self.assertEqual(ws_lab.cell(10, 1).value, "Morning -> 11:30 AM - 02:00 PM")

        ws_theory = wb["Theory Datesheet"]
        self.assertEqual(ws_theory.cell(3, 1).value, "THEORY EXAMS DATESHEET (MALE) - FALL 2026")
        self.assertEqual(ws_theory.cell(7, 1).value, "28/12/2026 - Monday")
        self.assertIn("Total Day Candidates: 90 students", str(ws_theory.cell(7, 6).value))
        self.assertEqual(ws_theory.cell(8, 1).value, "Morning -> 08:45 AM - 11:15 AM")


if __name__ == "__main__":
    unittest.main()
