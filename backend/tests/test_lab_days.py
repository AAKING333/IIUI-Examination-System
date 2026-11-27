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


if __name__ == "__main__":
    unittest.main()
