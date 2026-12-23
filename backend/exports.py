"""Excel / PDF exports matching the user's real IIUI samples.

Datesheet Excel — layout from
`Midterm_Exam_Date_Sheet_Fall_26__Male_Version_1.5.xlsx`:
  INTERNATIONAL ISLAMIC UNIVERSITY
  DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY
  MIDTERM EXAMS DATESHEET (MALE) - FALL 2026
  Version 1.5
  Columns: Date (Day) | Time | Course | Instructor | Batch(es) |
           Room No. | Students Count | Total Students per Session

Roll no slip PDF — layout from `rollno_slip.pdf`:
  INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD (EXAMINATION BRANCH)
  ROLL NO SLIP FOR MIDTERM EXAMINATION (FALL-2026) SEMESTER
  Fields: Roll No./Reg No#, Student Name, Son/Daughter of,
  Faculty/Institute/School, Degree Program, Examination to be held
  in, Issue Date. Course table S.No | Course Code | Course Title
  (+ Date, Time, Room, Seat, Remarks added after the sample columns,
  because the portal's slips must show them). Notes i-iv and the
  "Al-Jamia (IT-Center) Auto Generated on ..." footer.

Seating Excel — official seating sheet per room:
  INTERNATIONAL ISLAMIC UNIVERSITY
  DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY
  SEATING ARRANGEMENT — Date, Time Slot, Room No.
  Table: each physical column is a table column, head "Column 01",
  sub-head "Paper: <code>", roll numbers listed below it, Row 1 down.
"""

import datetime
import io
import re
from collections import defaultdict

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

# Typography & Palette matching IIUI standards & reference datesheet
TITLE_FONT = Font(name="Times New Roman", size=15, bold=True, color="000000")
SUB_FONT = Font(name="Times New Roman", size=13, bold=True, color="000000")
VERSION_FONT = Font(name="Times New Roman", size=11, bold=True, color="333333")

HEADER_FILL = PatternFill("solid", fgColor="0B3B2C")  # IIUI Deep University Green
HEADER_FONT = Font(name="Times New Roman", size=11, bold=True, color="FFFFFF")

DATE_BANNER_FILL = PatternFill("solid", fgColor="14532D")  # Dark Forest Green for crisp Day separation
DATE_BANNER_FONT = Font(name="Times New Roman", size=12, bold=True, color="FFFFFF")
SLOT_SEP_FILL = PatternFill("solid", fgColor="E2EFE8")  # Light soft mint/slate tint for slot separation
MORNING_SESSION_FILL = PatternFill("solid", fgColor="FDF0D2")  # Warm amber for Morning sessions (matches web/PDF)
EVENING_SESSION_FILL = PatternFill("solid", fgColor="EDE9FE")  # Soft violet for Evening sessions (matches web/PDF)
SESSION_MORNING_FONT = Font(name="Times New Roman", size=11, bold=True, italic=True, color="92400E")
SESSION_EVENING_FONT = Font(name="Times New Roman", size=11, bold=True, italic=True, color="5B21B6")

DATA_FONT = Font(name="Times New Roman", size=10, bold=False, color="111827")
DATA_BOLD_FONT = Font(name="Times New Roman", size=10, bold=True, color="111827")

THIN_BORDER_SIDE = Side(style="thin", color="CCCCCC")
THICK_BOTTOM_SIDE = Side(style="medium", color="0B3B2C")

CELL_BORDER = Border(
    left=THIN_BORDER_SIDE,
    right=THIN_BORDER_SIDE,
    top=THIN_BORDER_SIDE,
    bottom=THIN_BORDER_SIDE,
)

CENTER_ALIGN = Alignment(horizontal="center", vertical="center", wrap_text=True)
LEFT_ALIGN = Alignment(horizontal="left", vertical="center", wrap_text=True)
RIGHT_ALIGN = Alignment(horizontal="right", vertical="center", wrap_text=True)


def _weekday(date_str):
    try:
        return datetime.date.fromisoformat(date_str).strftime("%A")
    except ValueError:
        return ""


def _fmt_date(date_str):
    """'2026-11-10' -> '10/11/2026 - Tuesday' (sample style)."""
    try:
        d = datetime.date.fromisoformat(date_str)
        return f"{d.day:02d}/{d.month:02d}/{d.year} - {d.strftime('%A')}"
    except ValueError:
        return date_str


def _format_time_12(t_str):
    """Converts '08:45' or '14:30' into 12-hour format '08:45 AM' or '02:30 PM'."""
    if not t_str:
        return ""
    raw = str(t_str).strip()
    if "am" in raw.lower() or "pm" in raw.lower():
        return raw
    for fmt in ("%H:%M", "%H:%M:%S"):
        try:
            dt = datetime.datetime.strptime(raw, fmt)
            return dt.strftime("%I:%M %p")
        except ValueError:
            pass
    return raw


def _format_time_range_12(start_str, end_str=None, sep=" - "):
    """Formats start and end time into 12-hour AM/PM range (e.g. '08:45 AM - 10:15 AM')."""
    if end_str is None:
        raw = str(start_str).strip()
        for delimiter in (" \u2013 ", " - ", "-", "\u2013"):
            if delimiter in raw:
                parts = raw.split(delimiter, 1)
                return f"{_format_time_12(parts[0])}{sep}{_format_time_12(parts[1])}"
        return _format_time_12(raw)
    s = _format_time_12(start_str)
    e = _format_time_12(end_str)
    if s and e:
        return f"{s}{sep}{e}"
    return s or e or ""


def _clean_instructor(instructor_str):
    if not instructor_str:
        return "—"
    # If it has '|' separators with 'Sec ...: Teacher'
    if "|" in instructor_str:
        parts = [p.strip() for p in instructor_str.split("|")]
        teachers = []
        for p in parts:
            if ":" in p:
                t = p.split(":", 1)[1].strip()
            else:
                t = p
            t = re.sub(r"\s*\((?:BSCS|BSIT|BSSE|BSDS|MSCS|MSDS|PhD CS)[^)]*\)", "", t, flags=re.IGNORECASE).strip()
            if t and t not in teachers:
                teachers.append(t)
        if teachers:
            return ", ".join(teachers)

    cleaned = re.sub(r"\s*\(All Batches:[^)]*\)", "", instructor_str)
    cleaned = re.sub(r"\s*\((?:BSCS|BSIT|BSSE|BSDS|MSCS|MSDS|PhD CS)[^)]*\)", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r",\s*,", ",", cleaned).strip(" ,")
    return cleaned or instructor_str


def _apply_border_range(ws, start_row, start_col, end_row, end_col, border=CELL_BORDER):
    for r in range(start_row, end_row + 1):
        for c in range(start_col, end_col + 1):
            ws.cell(row=r, column=c).border = border


def _format_course_code(code):
    """'CS212' -> 'CS 212', 'GEC102' -> 'GEC 102', 'CS344L' -> 'CS 344L'"""
    if not code:
        return ""
    return re.sub(r"([A-Za-z]+)(\d+)", r"\1 \2", code)


TOTAL_COHORT_SECTIONS = {
    "BSCS F23": ["A", "B", "C"],
    "BSCS F24": ["A", "B"],
    "BSCS F25": ["A", "B"],
    "BSCS F26": ["A", "B"],
    "BSIT F23": ["A", "B"],
    "BSIT F24": ["A", "B"],
    "BSIT F25": ["A", "B"],
    "BSIT F26": ["A", "B"],
}


def _format_course_cohorts(centries):
    if not centries:
        return "—"
    is_misc_rpt = any(
        (e.get("batch") or "").upper() == "RPT" or
        (e.get("program") or "").upper() in ("MISC", "ALL") or
        "RPT" in (e.get("batches") or "").upper() or
        "MISC" in (e.get("batches") or "").upper() or
        (e.get("course_code") or "").upper() in ("CS 214", "CS 324", "SE 346", "CS 314", "CS214", "CS324", "SE346", "CS314", "ECOM")
        for e in centries
    )
    if is_misc_rpt:
        return "Misc / RPT"
    cohort_map = defaultdict(set)
    for e in centries:
        prog = (e.get("program") or "").strip()
        batch = (e.get("batch") or "").strip()
        if not prog or not batch:
            m = re.match(r"(BSCS|BSIT|BSSE|BSDS|MSCS|MSDS|PhD CS)\s+([F|S]\d+)", e.get("batches") or "", re.I)
            if m:
                prog = m.group(1).upper()
                batch = m.group(2).upper()
        key = f"{prog} {batch}".strip()
        if not key:
            continue
        secs = cohort_map[key]
        if e.get("sections"):
            for s in e["sections"]:
                if s:
                    secs.add(str(s).strip().upper())
        elif e.get("section"):
            for s in re.split(r"[,+/]", str(e["section"])):
                if s:
                    secs.add(s.strip().upper())
        elif e.get("batches"):
            sec_match = re.search(r"Section\s+([A-Za-z0-9+,\s]+)", e["batches"], re.I)
            if sec_match:
                for s in re.split(r"[+,\s]+", sec_match.group(1)):
                    if s:
                        secs.add(s.strip().upper())

    if not cohort_map:
        return centries[0].get("batches") or "—"

    labels = []
    for key, present_secs in cohort_map.items():
        known_all = TOTAL_COHORT_SECTIONS.get(key, ["A", "B"])
        is_all = len(present_secs) >= len(known_all) and all(s in present_secs for s in known_all)
        sorted_secs = sorted(present_secs)
        if sorted_secs and not is_all:
            labels.append(f"{key} (Sec {', '.join(sorted_secs)})")
        else:
            labels.append(key)

    return " / ".join(labels) or "—"


def _get_entry_cohort(e):
    p = (e.get("program") or "").strip().upper()
    b = (e.get("batch") or "").strip().upper()
    c = (e.get("course_code") or "").strip().upper()
    batches = (e.get("batches") or "").strip().upper()
    if b == "RPT" or p in ("MISC", "ALL") or "RPT" in batches or "MISC" in batches or c in ("CS 214", "CS 324", "SE 346", "CS 314", "CS214", "CS324", "SE346", "CS314", "ECOM"):
        return "Misc / RPT"
    if p and b:
        return f"{p} {b}".strip()
    batches = e.get("batches") or ""
    m = re.match(r"(BSCS|BSIT|BSSE|BSDS|MSCS|MSDS|PhD CS)\s+([F|S]\d+)", batches, re.I)
    if m:
        return f"{m.group(1).upper()} {m.group(2).upper()}"
    cleaned = re.sub(r"\s*Section\s+[A-Za-z0-9]+", "", batches, flags=re.I).strip()
    return cleaned or batches


def _get_course_rooms(centries, slot_id, seating_by_slot):
    is_lab_course = any(bool(e.get("is_lab")) for e in centries)
    rooms = []
    for e in centries:
        for r in e.get("allocated_rooms", []):
            is_lab_r = "lab" in str(r).lower()
            if is_lab_course == is_lab_r and r and r not in rooms:
                rooms.append(r)
    if rooms:
        return rooms

    plan = seating_by_slot.get(slot_id) or {}
    raw_ccode = re.sub(r"[^a-zA-Z0-9]", "", centries[0].get("course_code", "")).lower()
    for rm in plan.get("rooms", []):
        rname = rm.get("room_name", "")
        is_lab_rm = rm.get("room_type") == "lab" or "lab" in rname.lower()
        if is_lab_course != is_lab_rm:
            continue
        sheet = rm.get("seating_sheet", {})
        for col in sheet.get("columns", []):
            p = col.get("paper", "") or col.get("paper_header", "")
            norm_p = re.sub(r"[^a-zA-Z0-9]", "", p).lower()
            if raw_ccode and raw_ccode in norm_p:
                if rname not in rooms:
                    rooms.append(rname)
                break
    if not rooms and plan.get("rooms"):
        rooms = [
            rm["room_name"] for rm in plan["rooms"]
            if (rm.get("room_type") == "lab" or "lab" in rm.get("room_name", "").lower()) == is_lab_course
        ]
    return rooms


def _clean_pdf_text(text):
    if text is None:
        return "-"
    return str(text).replace("\u2014", "-").replace("\u2013", "-").replace("\u2018", "'").replace("\u2019", "'")


# ---------------------------------------------------------------- datesheet
def _populate_datesheet_sheet(ws, entries, seating_by_slot, term_heading, version="1.2"):
    """Populate a single worksheet matching the official IIUI reference datesheet layout."""
    ws.views.sheetView[0].showGridLines = True

    headers = [
        "Date  (Day)",
        "Course",
        "Instructor",
        "Batch(es)",
        "Room No.",
        "Students Count",
        "Total Students per Session",
    ]
    ncols = len(headers)

    # 1. Header block (Rows 1-4)
    titles = [
        ("INTERNATIONAL ISLAMIC UNIVERSITY", TITLE_FONT, 24),
        ("DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", SUB_FONT, 22),
        (term_heading, SUB_FONT, 22),
        (f"Version {version}", VERSION_FONT, 18),
    ]
    for row_idx, (text, font, height) in enumerate(titles, start=1):
        ws.row_dimensions[row_idx].height = height
        ws.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=ncols)
        c = ws.cell(row=row_idx, column=1, value=text)
        c.font = font
        c.alignment = CENTER_ALIGN

    # 2. Table Column Headers (Row 5)
    ws.row_dimensions[5].height = 36
    for j, h in enumerate(headers, start=1):
        c = ws.cell(row=5, column=j, value=h)
        c.font = HEADER_FONT
        c.fill = HEADER_FILL
        c.alignment = CENTER_ALIGN
        c.border = CELL_BORDER

    # Set column widths matching reference
    widths = [24, 42, 38, 24, 22, 16, 26]
    for j, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(j)].width = w

    # Row 6: Blank row before data
    ws.row_dimensions[6].height = 10

    # 3. Group entries by date, then by slot, then by course_code
    entries_by_date = {}
    for e in sorted(entries, key=lambda x: (x.get("date", ""), x.get("start_time", ""))):
        d = e.get("date", "")
        entries_by_date.setdefault(d, []).append(e)

    curr_row = 7

    for date_str, day_entries in entries_by_date.items():
        total_day_students = sum(e.get("students", 0) for e in day_entries)

        # Dark Date section banner with Date (Day) on left & Total Day Candidates on right
        ws.row_dimensions[curr_row].height = 30
        ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=ncols - 2)
        ws.merge_cells(start_row=curr_row, start_column=ncols - 1, end_row=curr_row, end_column=ncols)

        banner_cell = ws.cell(row=curr_row, column=1, value=_fmt_date(date_str))
        banner_cell.font = DATE_BANNER_FONT
        banner_cell.fill = DATE_BANNER_FILL
        banner_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)

        total_banner_cell = ws.cell(
            row=curr_row, column=ncols - 1,
            value=f"Total Day Candidates: {total_day_students} students",
        )
        total_banner_cell.font = Font(name="Times New Roman", size=11, bold=True, color="FFFFFF")
        total_banner_cell.fill = DATE_BANNER_FILL
        total_banner_cell.alignment = Alignment(horizontal="right", vertical="center")

        day_border_side = Side(style="medium", color="000000")
        for col_i in range(1, ncols + 1):
            cell_obj = ws.cell(row=curr_row, column=col_i)
            cell_obj.fill = DATE_BANNER_FILL
            cell_obj.border = Border(
                left=THIN_BORDER_SIDE,
                right=THIN_BORDER_SIDE,
                top=day_border_side,
                bottom=day_border_side,
            )
        curr_row += 1

        # Group by slot within this day
        slots_in_day = {}
        for e in day_entries:
            key = (e.get("slot_id", ""), e.get("start_time", ""), e.get("end_time", ""))
            slots_in_day.setdefault(key, []).append(e)

        for slot_idx, ((slot_id, start_time, end_time), slot_entries) in enumerate(slots_in_day.items()):
            time_str = _format_time_range_12(start_time, end_time)
            total_students_session = sum(e.get("students", 0) for e in slot_entries)

            # Determine Morning vs Evening for distinct green sub-header shade
            try:
                start_hour = int(str(start_time or "08:00").split(":")[0])
            except (ValueError, IndexError):
                start_hour = 8
            is_morning_slot = start_hour < 12
            slot_label = next((e.get("label") for e in slot_entries if e.get("label")), "")
            session_name = slot_label or ("Morning" if is_morning_slot else "Evening")
            session_label = f"{session_name} -> {time_str}"
            session_fill = MORNING_SESSION_FILL if is_morning_slot else EVENING_SESSION_FILL

            # Session Sub-header row (merged across all columns)
            ws.row_dimensions[curr_row].height = 22
            ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=ncols)
            sub_cell = ws.cell(row=curr_row, column=1, value=session_label)
            sub_cell.font = SESSION_MORNING_FONT if is_morning_slot else SESSION_EVENING_FONT
            sub_cell.fill = session_fill
            sub_cell.alignment = CENTER_ALIGN
            for col_i in range(1, ncols + 1):
                sc_cell = ws.cell(row=curr_row, column=col_i)
                sc_cell.fill = session_fill
                sc_cell.border = CELL_BORDER
            curr_row += 1

            # Group courses in this session by unique course_code
            course_map = {}
            for e in slot_entries:
                course_map.setdefault(e.get("course_code", ""), []).append(e)

            slot_courses = []
            for ccode, centries in course_map.items():
                ctitle = centries[0].get("course_title", "").strip()
                fmt_code = _format_course_code(ccode)
                course_name = f"{fmt_code} {ctitle}".strip()

                insts = []
                for e in centries:
                    ci = _clean_instructor(e.get("instructor", ""))
                    for part in [p.strip() for p in ci.split(",")]:
                        if part and part != "—" and part not in insts:
                            insts.append(part)
                inst_str = ", ".join(insts) if insts else "—"

                batch_str = _format_course_cohorts(centries)

                rooms = _get_course_rooms(centries, slot_id, seating_by_slot)
                room_str = ", ".join(rooms) if rooms else "—"
                c_students = sum(e.get("students", 0) for e in centries)

                slot_courses.append({
                    "course_code": ccode,
                    "course_name": course_name,
                    "instructor": inst_str,
                    "batches": batch_str,
                    "rooms": room_str,
                    "students": c_students,
                })

            k = len(slot_courses)
            slot_start_row = curr_row
            all_same_rooms = len(set(sc["rooms"] for sc in slot_courses)) == 1

            for idx, sc in enumerate(slot_courses):
                r = curr_row + idx
                max_lines = max(
                    1,
                    (len(sc["course_name"]) + 35) // 36,
                    (len(sc["instructor"]) + 32) // 33,
                    (len(sc["rooms"]) + 18) // 19,
                )
                ws.row_dimensions[r].height = max(24, max_lines * 15)

                # Col 1: Time (merged across session)
                c1 = ws.cell(row=r, column=1, value=time_str if idx == 0 else "")
                c1.font = DATA_BOLD_FONT
                c1.alignment = CENTER_ALIGN
                c1.border = CELL_BORDER

                # Col 2: Course
                c2 = ws.cell(row=r, column=2, value=sc["course_name"])
                c2.font = DATA_BOLD_FONT
                c2.alignment = LEFT_ALIGN
                c2.border = CELL_BORDER

                # Col 3: Instructor
                c3 = ws.cell(row=r, column=3, value=sc["instructor"])
                c3.font = DATA_FONT
                c3.alignment = LEFT_ALIGN
                c3.border = CELL_BORDER

                # Col 4: Batch(es)
                c4 = ws.cell(row=r, column=4, value=sc["batches"])
                c4.font = DATA_FONT
                c4.alignment = CENTER_ALIGN
                c4.border = CELL_BORDER

                # Col 5: Room No.
                if all_same_rooms:
                    c5 = ws.cell(row=r, column=5, value=sc["rooms"] if idx == 0 else "")
                else:
                    c5 = ws.cell(row=r, column=5, value=sc["rooms"])
                c5.font = DATA_FONT
                c5.alignment = CENTER_ALIGN
                c5.border = CELL_BORDER

                # Col 6: Students Count
                c6 = ws.cell(row=r, column=6, value=sc["students"])
                c6.font = DATA_FONT
                c6.alignment = CENTER_ALIGN
                c6.border = CELL_BORDER

                # Col 7: Total Students per Session
                c7 = ws.cell(row=r, column=7, value=total_students_session if idx == 0 else "")
                c7.font = DATA_BOLD_FONT
                c7.alignment = CENTER_ALIGN
                c7.border = CELL_BORDER

            # Merge columns across session rows if k > 1
            if k > 1:
                ws.merge_cells(start_row=slot_start_row, start_column=1, end_row=slot_start_row + k - 1, end_column=1)
                _apply_border_range(ws, slot_start_row, 1, slot_start_row + k - 1, 1)

                if all_same_rooms:
                    ws.merge_cells(start_row=slot_start_row, start_column=5, end_row=slot_start_row + k - 1, end_column=5)
                    _apply_border_range(ws, slot_start_row, 5, slot_start_row + k - 1, 5)

                ws.merge_cells(start_row=slot_start_row, start_column=7, end_row=slot_start_row + k - 1, end_column=7)
                _apply_border_range(ws, slot_start_row, 7, slot_start_row + k - 1, 7)

            curr_row += k


def datesheet_xlsx(datesheet_entries, seating_by_slot, version="1.2", is_finalterm=None):
    """datesheet_entries: list from datesheet_state['datesheet'].
    seating_by_slot: {slot_id: seating plan dict} for Room No. column.
    When Lab and Theory exams are on separate dates, generates separate
    'Lab Datesheet' and 'Theory Datesheet' worksheets matching the official IIUI format."""
    wb = Workbook()

    if is_finalterm is None:
        is_final = len({e.get("date") for e in datesheet_entries if e.get("date")}) >= 10
    else:
        is_final = bool(is_finalterm)

    lab_entries = [e for e in datesheet_entries if e.get("is_lab")]
    theory_entries = [e for e in datesheet_entries if not e.get("is_lab")]
    lab_dates = {e.get("date") for e in lab_entries if e.get("date")}
    theory_dates = {e.get("date") for e in theory_entries if e.get("date")}

    is_split = bool(lab_entries and theory_entries)

    if is_split:
        lab_first = bool(lab_dates and theory_dates and min(lab_dates) < min(theory_dates))
        sections = (
            [
                ("Lab Datesheet", lab_entries, "LAB EXAMS DATESHEET (MALE) - FALL 2026"),
                ("Theory Datesheet", theory_entries, "THEORY EXAMS DATESHEET (MALE) - FALL 2026"),
            ]
            if lab_first
            else [
                ("Theory Datesheet", theory_entries, "THEORY EXAMS DATESHEET (MALE) - FALL 2026"),
                ("Lab Datesheet", lab_entries, "LAB EXAMS DATESHEET (MALE) - FALL 2026"),
            ]
        )
        for idx, (sheet_name, entries, heading) in enumerate(sections):
            ws = wb.active if idx == 0 else wb.create_sheet(title=sheet_name)
            ws.title = sheet_name
            _populate_datesheet_sheet(ws, entries, seating_by_slot, heading, version=version)
    else:
        ws = wb.active
        ws.title = "Datesheet"
        if lab_entries and not theory_entries:
            term_heading = "LAB EXAMS DATESHEET (MALE) - FALL 2026"
        elif is_final:
            term_heading = "FINAL TERM EXAMS DATESHEET (MALE) - FALL 2026"
        else:
            term_heading = "MIDTERM EXAMS DATESHEET (MALE) - FALL 2026"
        _populate_datesheet_sheet(ws, datesheet_entries, seating_by_slot, term_heading, version=version)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def datesheet_pdf(datesheet_entries, seating_by_slot, version="1.2", is_finalterm=None):
    """Landscape A4 PDF export matching the official IIUI reference datesheet."""
    from fpdf import FPDF
    from fpdf.fonts import FontFace

    if is_finalterm is None:
        is_final = len({e.get("date") for e in datesheet_entries if e.get("date")}) >= 10
    else:
        is_final = bool(is_finalterm)
    term_heading = "FINAL TERM EXAMS DATESHEET (MALE) - FALL 2026" if is_final else "MIDTERM EXAMS DATESHEET (MALE) - FALL 2026"

    pdf = FPDF(orientation="L", unit="mm", format="A4")
    pdf.set_auto_page_break(auto=True, margin=10)
    pdf.set_font("Helvetica", "", 8)
    pdf.add_page()

    # Title Header Block
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(0, 6, "INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 5, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 10)
    pdf.cell(0, 5, term_heading, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "I", 9)
    pdf.cell(0, 5, f"Version {version}", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)

    pdf.set_font("Helvetica", "", 8)
    headings_style = FontFace(emphasis="BOLD", color=255, fill_color=(11, 59, 44))
    banner_style = FontFace(emphasis="BOLD", size_pt=9.5, color=(255, 255, 255), fill_color=(11, 59, 44))
    morning_band_style = FontFace(emphasis="BOLD", size_pt=7.5, color=(146, 64, 14), fill_color=(254, 243, 199))
    evening_band_style = FontFace(emphasis="BOLD", size_pt=7.5, color=(91, 33, 182), fill_color=(237, 233, 254))

    col_widths = (32, 60, 63, 38, 38, 20, 26)
    headers = [
        "Date  (Day)",
        "Course",
        "Instructor",
        "Batch(es)",
        "Room No.",
        "Students Count",
        "Total Students per Session",
    ]

    entries_by_date = {}
    for e in sorted(datesheet_entries, key=lambda x: (x.get("date", ""), x.get("start_time", ""))):
        d = e.get("date", "")
        entries_by_date.setdefault(d, []).append(e)

    with pdf.table(col_widths=col_widths, headings_style=headings_style, text_align=("C", "L", "L", "C", "C", "C", "C"), line_height=4.5) as table:
        hrow = table.row()
        for h in headers:
            hrow.cell(h)

        for date_str, day_entries in entries_by_date.items():
            total_day_students = sum(e.get("students", 0) for e in day_entries)
            brow = table.row(style=banner_style)
            brow.cell(
                _clean_pdf_text(f"{_fmt_date(date_str)}   |   Total Day Candidates: {total_day_students} students"),
                colspan=7,
            )

            slots_in_day = {}
            for e in day_entries:
                key = (e.get("slot_id", ""), e.get("start_time", ""), e.get("end_time", ""))
                slots_in_day.setdefault(key, []).append(e)

            for slot_idx, ((slot_id, start_time, end_time), slot_entries) in enumerate(slots_in_day.items()):
                time_str = _clean_pdf_text(_format_time_range_12(start_time, end_time))
                try:
                    sh_hour = int(str(start_time or "08:00").split(":")[0])
                except (ValueError, IndexError):
                    sh_hour = 8
                is_morn = sh_hour < 12
                slot_label = next((e.get("label") for e in slot_entries if e.get("label")), "")
                band_name = slot_label or ("MORNING" if is_morn else "EVENING")
                band_label = f"{band_name} SESSION · {time_str}" if not slot_label else f"{band_name} · {time_str}"
                srow = table.row(style=morning_band_style if is_morn else evening_band_style)
                srow.cell(_clean_pdf_text(band_label), colspan=7)
                total_students_session = sum(e.get("students", 0) for e in slot_entries)

                course_map = {}
                for e in slot_entries:
                    course_map.setdefault(e.get("course_code", ""), []).append(e)

                slot_courses = []
                for ccode, centries in course_map.items():
                    ctitle = centries[0].get("course_title", "").strip()
                    fmt_code = _format_course_code(ccode)
                    course_name = _clean_pdf_text(f"{fmt_code} {ctitle}".strip())

                    insts = []
                    for e in centries:
                        ci = _clean_instructor(e.get("instructor", ""))
                        for part in [p.strip() for p in ci.split(",")]:
                            if part and part != "—" and part not in insts:
                                insts.append(part)
                    inst_str = _clean_pdf_text(", ".join(insts) if insts else "-")

                    batch_str = _clean_pdf_text(_format_course_cohorts(centries))

                    rooms = _get_course_rooms(centries, slot_id, seating_by_slot)
                    room_str = _clean_pdf_text(", ".join(rooms) if rooms else "-")
                    c_students = sum(e.get("students", 0) for e in centries)

                    slot_courses.append({
                        "name": course_name,
                        "inst": inst_str,
                        "batch": batch_str,
                        "rooms": room_str,
                        "students": c_students,
                    })

                k = len(slot_courses)
                all_same_rooms = len(set(sc["rooms"] for sc in slot_courses)) == 1

                for idx, sc in enumerate(slot_courses):
                    r = table.row()
                    if idx == 0:
                        r.cell(time_str, rowspan=k)
                    r.cell(sc["name"])
                    r.cell(sc["inst"])
                    r.cell(sc["batch"])
                    if all_same_rooms:
                        if idx == 0:
                            r.cell(sc["rooms"], rowspan=k)
                    else:
                        r.cell(sc["rooms"])
                    r.cell(str(sc["students"]))
                    if idx == 0:
                        r.cell(str(total_students_session), rowspan=k)

    buf = io.BytesIO(pdf.output())
    return buf


# ------------------------------------------------------------------ seating
def seating_xlsx(plans):
    """One worksheet per room, official seating-sheet layout (supports single plan or list of plans)."""
    plan_list = plans if isinstance(plans, list) else [plans]
    is_multi = len(plan_list) > 1
    wb = Workbook()
    wb.remove(wb.active)
    used_titles = set()

    for plan in plan_list:
        if not plan or not plan.get("rooms"):
            continue
        sid = plan.get("slot_id") or ""
        for room in plan["rooms"]:
            if (room.get("seated") or 0) <= 0 and is_multi:
                continue
            raw_title = f"{sid} {room['room_name']}" if (is_multi and sid) else room["room_name"]
            base_title = re.sub(r"[\\/*?:\[\]]", "-", raw_title)[:28]
            title = base_title
            cnt = 2
            while title in used_titles:
                title = f"{base_title[:27]}_{cnt}"
                cnt += 1
            used_titles.add(title)

            ws = wb.create_sheet(title=title[:31])
            sheet = room["seating_sheet"]
            ncols = room["columns"]
            ecr_str = f"ECR Slot Incharge: {plan.get('ecr_slot_incharge') or plan.get('ecr_incharge') or 'ECR Relief Team'}"
            for i, text in enumerate([
                    "INTERNATIONAL ISLAMIC UNIVERSITY",
                    "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY",
                    "SEATING ARRANGEMENT",
                    f"Date: {_fmt_date(plan['date'])}",
                    f"Time Slot: {_format_time_range_12(plan.get('start_time', ''), plan.get('end_time', ''))}",
                    f"Room No.: {room['room_name']}",
                    ecr_str], start=1):
                ws.merge_cells(start_row=i, start_column=1, end_row=i, end_column=ncols)
                c = ws.cell(row=i, column=1, value=text)
                c.font = TITLE_FONT if i <= 3 else Font(name="Times New Roman", bold=True, size=11)
                c.alignment = CENTER_ALIGN
            # Head row: Column 01, Column 02, ...
            ws.row_dimensions[8].height = 24
            for j, col in enumerate(sheet["columns"], start=1):
                c = ws.cell(row=8, column=j, value=f"Column {col['column_no']:02d}")
                c.font = HEADER_FONT
                c.fill = HEADER_FILL
                c.alignment = CENTER_ALIGN
                c.border = CELL_BORDER
            # Sub-head row: CS 201 - [teachername]
            ws.row_dimensions[9].height = 28
            for j, col in enumerate(sheet["columns"], start=1):
                val = col.get("paper_header") or col.get("paper", "")
                c = ws.cell(row=9, column=j, value=val)
                c.font = Font(name="Times New Roman", bold=True, size=10)
                c.alignment = CENTER_ALIGN
                c.border = CELL_BORDER
            # Roll numbers, Row 1 down each column (keeping full room rows so empty chairs show cleanly).
            max_rows = max([room.get("rows", 0)] + [len(c["roll_nos"]) for c in sheet["columns"]], default=0)
            for r in range(max_rows):
                ws.row_dimensions[10 + r].height = 20
                for j, col in enumerate(sheet["columns"], start=1):
                    v = col["roll_nos"][r] if r < len(col["roll_nos"]) else ""
                    c = ws.cell(row=10 + r, column=j, value=v)
                    c.alignment = CENTER_ALIGN
                    c.border = CELL_BORDER
                    if str(v).strip().lower() == "buffer":
                        c.value = "Buffer"
                        c.font = Font(name="Times New Roman", bold=True, size=10, color="92400E")
                        c.fill = PatternFill("solid", fgColor="FEF3C7")
                    else:
                        c.font = DATA_FONT
            for j in range(1, ncols + 1):
                ws.column_dimensions[get_column_letter(j)].width = 20

    if not wb.sheetnames:
        ws = wb.create_sheet(title="Seating")
        ws.cell(row=1, column=1, value="No seating plans available.")

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def seating_pdf(plans):
    """Official Landscape A4 PDF seating arrangement sheets (one room per page),
    matching the web seating table with session-consistent pastel colors, repeaters, and Buffer row.
    """
    from fpdf.fonts import FontFace

    plan_list = plans if isinstance(plans, list) else [plans]
    pdf = _new_official_pdf(orientation="L", footer_label="IIUI DCS&IT - Official Seating Arrangement")

    pastel_palette = [
        ((239, 246, 255), (30, 64, 175)),   # Soft Cobalt
        ((240, 253, 244), (22, 101, 52)),   # Mint Emerald
        ((253, 244, 255), (134, 25, 143)),  # Soft Fuchsia
        ((255, 247, 237), (154, 52, 18)),   # Pastel Peach
        ((240, 253, 250), (17, 94, 89)),    # Aqua Teal
        ((245, 243, 255), (91, 33, 182)),   # Electric Lavender
        ((255, 241, 242), (159, 18, 57)),   # Rose Petal
        ((236, 254, 255), (21, 94, 117)),   # Sky Cyan
        ((253, 242, 248), (157, 23, 77)),   # Soft Raspberry
        ((247, 254, 231), (63, 98, 18)),    # Lime Sorbet
        ((224, 231, 255), (55, 48, 163)),   # Periwinkle
        ((224, 242, 254), (7, 89, 133)),    # Ocean Mist
    ]

    for plan in plan_list:
        if not plan or not plan.get("rooms"):
            continue
        active_rooms = [rm for rm in plan["rooms"] if (rm.get("seated") or 0) > 0]
        if not active_rooms:
            continue

        # Session-wide course/section order for consistent colors across rooms
        session_courses = []
        for rm in active_rooms:
            sheet = rm.get("seating_sheet") or {}
            for col in sheet.get("columns") or []:
                cps = list(col.get("papers") or [])
                if not cps:
                    p = (col.get("paper") or "").strip()
                    if p and p != "—" and "Vacant" not in p:
                        cps = [p]
                for cp in cps:
                    if cp and cp != "Buffer" and cp not in session_courses:
                        session_courses.append(cp)

        def _palette_for(code):
            if not code or code == "—" or "Vacant" in str(code) or code == "Buffer":
                return None
            if code in session_courses:
                idx = session_courses.index(code)
                return pastel_palette[idx % len(pastel_palette)]
            return pastel_palette[sum(ord(ch) for ch in str(code)) % len(pastel_palette)]

        date_str = _fmt_date(plan.get("date", ""))
        time_str = _format_time_range_12(plan.get("start_time", ""), plan.get("end_time", ""))
        ecr_name = plan.get("ecr_slot_incharge") or plan.get("ecr_incharge") or "-"

        for room in active_rooms:
            sheet = room.get("seating_sheet") or {}
            cols = sheet.get("columns") or []
            ncols = len(cols) or int(room.get("columns") or 0)
            if ncols <= 0:
                continue

            pdf.add_page()
            # Top Header matching official IIUI Seating Arrangement format
            pdf.set_text_color(0, 0, 0)
            pdf.set_font("Times", "B", 13.5)
            pdf.cell(0, 5.2, "INTERNATIONAL ISLAMIC UNIVERSITY", align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Times", "B", 12.0)
            pdf.cell(0, 4.8, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Times", "B", 11.0)
            pdf.cell(0, 4.4, "SEATING ARRANGEMENT", align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Times", "B", 9.6)
            pdf.cell(0, 4.1, _clean_pdf_text(f"Date: {date_str}"), align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.cell(0, 4.1, _clean_pdf_text(f"Time Slot: {time_str}"), align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.cell(0, 4.1, _clean_pdf_text(f"Room No.: {room.get('room_name', '')}"), align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.cell(0, 4.1, _clean_pdf_text(f"ECR Slot Incharge: {ecr_name}"), align="C", new_x="LMARGIN", new_y="NEXT")
            pdf.ln(1.6)

            max_rows = max([int(room.get("rows") or 0)] + [len(c.get("roll_nos") or []) for c in cols], default=0)
            col_w = 277.0 / ncols
            col_widths = tuple([col_w] * ncols)

            vacant_style = FontFace(color=(100, 116, 139), fill_color=(248, 250, 252))
            vacant_body_style = FontFace(color=(148, 163, 184), fill_color=(250, 250, 250))
            repeater_style = FontFace(emphasis="BOLD", color=(120, 53, 15), fill_color=(253, 230, 138))
            buffer_style = FontFace(emphasis="BOLD", color=(51, 65, 85), fill_color=(226, 232, 240))

            lh = 4.5 if max_rows <= 9 else (4.0 if max_rows <= 11 else 3.5)
            font_sz = 7.8 if ncols <= 7 else (7.0 if ncols <= 9 else 6.4)
            pdf.set_font("Helvetica", "", font_sz)

            # Part 1: Column 01..N + Teacher Header rows with slightly thicker dark borders
            pdf.set_draw_color(15, 23, 42)
            pdf.set_line_width(0.45)
            with pdf.table(
                col_widths=col_widths,
                first_row_as_headings=False,
                text_align="CENTER",
                line_height=lh,
                padding=(1.2, 1.0, 1.2, 1.0),
                outer_border_width=0.5,
            ) as htable:
                r1 = htable.row()
                for col in cols:
                    p0 = (col.get("papers") or [col.get("paper")])[0]
                    pal = _palette_for(p0)
                    st = FontFace(emphasis="BOLD", color=pal[1], fill_color=pal[0]) if pal else FontFace(emphasis="BOLD", color=(100, 116, 139), fill_color=(248, 250, 252))
                    r1.cell(f"Column {col['column_no']:02d}", style=st)

                r2 = htable.row()
                for col in cols:
                    p0 = (col.get("papers") or [col.get("paper")])[0]
                    is_vac = not p0 or p0 == "—" or "Vacant" in str(p0)
                    if is_vac:
                        r2.cell("- (Vacant)", style=vacant_style)
                    else:
                        raw_hdr = col.get("paper_header") or col.get("paper") or ""
                        clean_hdr = re.sub(r"\s*\((?:BSCS|BSIT|BSSE|BS|Sec|MISC)[^)]*\)", "", raw_hdr, flags=re.IGNORECASE)
                        clean_hdr = re.sub(r"\s{2,}", " ", clean_hdr).strip()
                        pal = _palette_for(p0)
                        st = FontFace(emphasis="BOLD", color=pal[1], fill_color=pal[0]) if pal else FontFace(emphasis="BOLD", color=(15, 23, 42), fill_color=(241, 245, 249))
                        r2.cell(_clean_pdf_text(clean_hdr), style=st)

            # Part 2: Student Roll Rows with lighter row borders, plus crisp thicker column dividers
            body_y_start = pdf.get_y()
            pdf.set_draw_color(148, 163, 184)
            pdf.set_line_width(0.16)
            with pdf.table(
                col_widths=col_widths,
                first_row_as_headings=False,
                text_align="CENTER",
                line_height=lh,
                padding=(1.0, 1.0, 1.0, 1.0),
            ) as table:
                for r_idx in range(max_rows):
                    dr = table.row()
                    for col in cols:
                        rlist = col.get("roll_nos") or []
                        roll_val = str(rlist[r_idx]).strip() if r_idx < len(rlist) and rlist[r_idx] else ""
                        cps = col.get("cell_papers") or []
                        rep_rolls = set(str(x).strip() for x in (col.get("repeater_rolls") or []))

                        if roll_val.lower() == "buffer" or (cps and r_idx < len(cps) and str(cps[r_idx]).lower() == "buffer"):
                            dr.cell("Buffer", style=buffer_style)
                        elif not roll_val:
                            dr.cell("", style=vacant_body_style)
                        elif roll_val in rep_rolls:
                            dr.cell(_clean_pdf_text(f"{roll_val} (R)"), style=repeater_style)
                        else:
                            cell_p = (cps[r_idx] if r_idx < len(cps) and cps[r_idx] else col.get("paper") or "").strip()
                            pal = _palette_for(cell_p)
                            st = FontFace(emphasis="BOLD", color=pal[1], fill_color=pal[0]) if pal else None
                            dr.cell(_clean_pdf_text(roll_val), style=st)

            body_y_end = pdf.get_y()
            # Overlay slightly thicker dark column dividers & top/bottom framing to separate columns clearly
            pdf.set_draw_color(15, 23, 42)
            pdf.set_line_width(0.42)
            pdf.line(10, body_y_start, 287, body_y_start)
            pdf.line(10, body_y_end, 287, body_y_end)
            for j in range(ncols + 1):
                vx = 10 + j * col_w
                pdf.line(vx, body_y_start, vx, body_y_end)
            pdf.set_draw_color(0, 0, 0)
            pdf.set_line_width(0.2)

    if pdf.page == 0:
        pdf.add_page()
        pdf.set_font("Helvetica", "", 11)
        pdf.cell(0, 10, "No active seating arrangements available to export.", align="C")

    return io.BytesIO(pdf.output())



# ---------------------------------------------------------------- roll slips
NOTES = [
    "i. Candidates must bring this printed Roll No. Slip and their original University Student ID Card.",
    "ii. Cell phones, digital gadgets, smartwatches, and programmable electronic devices are strictly prohibited.",
    "iii. Candidates must be seated at their assigned hall and desk at least 15 minutes before the examination starts.",
    "iv. Candidates may not leave the examination hall during the examination session.",
    "v. Borrowing or sharing stationery, calculators, or instruments is prohibited.",
    "vi. Slips are provisional. Candidates with less than 75% attendance in any course are ineligible; any exam taken despite short attendance will be cancelled.",
]


def _slip_pdf(pdf, slip):
    from fpdf import FPDF  # local import so the module loads without fpdf2

    is_final = bool(slip.get("is_finalterm"))
    roll_term_title = "ROLL NO SLIP FOR FINAL TERM EXAMINATION" if is_final else "ROLL NO SLIP FOR MIDTERM EXAMINATION"
    exam_held_text = "Final Term Examination Fall-2026" if is_final else "Midterm Examination Fall-2026"

    pdf.add_page()
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(0, 7, "INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 11)
    pdf.cell(0, 6, "(EXAMINATION BRANCH)", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)
    pdf.set_font("Helvetica", "B", 12)
    pdf.cell(0, 7, roll_term_title, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.cell(0, 7, "(FALL-2026) SEMESTER", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)
    pdf.set_font("Helvetica", "", 11)
    fields = [
        ("Roll No. / Reg No#", slip["roll_no"]),
        ("Student Name Mr./Ms:", slip["name"]),
        ("Son/Daughter of:", slip.get("father_name", "")),
        ("Faculty/Institute/School:", slip.get("faculty", "Computing and Information Technology")),
        ("Degree Program:", f"{slip.get('program', '')} {slip['batch']}"),
        ("Examination to be held in:", exam_held_text),
        ("Datesheet Version:", f"Version {slip.get('datesheet_version', '—')}"),
        ("Slip Status:", slip.get("datesheet_status", "PUBLISHED")),
        ("Issue Date:", slip.get("issue_date", "")),
    ]
    for label, value in fields:
        pdf.set_font("Helvetica", "B", 11)
        pdf.cell(52, 7, label)
        pdf.set_font("Helvetica", "", 11)
        pdf.cell(0, 7, _clean_pdf_text(value), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 7, "DETAIL OF COURSES, ALLOWED TO BE APPEARED IN EXAM FALL-2026",
            new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    # Table: sample columns first, then Date/Time/Room/Seat, then Remarks.
    widths = [10, 22, 46, 22, 38, 16, 18, 18]  # total 190 (A4 usable width)
    headers = ["S.No", "Course Code", "Course Title", "Date", "Time", "Room", "Seat", "Remarks"]
    pdf.set_font("Helvetica", "B", 9)
    for w, h in zip(widths, headers):
        pdf.cell(w, 8, h, border=1, align="C")
    pdf.ln()
    pdf.set_font("Helvetica", "", 9)
    for i, p in enumerate(slip["papers"], start=1):
        title = p["course_title"]
        if len(title) > 30:
            title = title[:27] + "..."
        formatted_time = _clean_pdf_text(_format_time_range_12(p.get("start_time", ""), p.get("end_time", "")))
        vals = [str(i), p["course_code"], _clean_pdf_text(title), _clean_pdf_text(p["date"]),
                formatted_time, _clean_pdf_text(p.get("room", "—")),
                _clean_pdf_text(p.get("seat", "—")), _clean_pdf_text(p.get("remarks", p.get("type", "")).title())]
        for w, v in zip(widths, vals):
            pdf.cell(w, 8, v, border=1, align="C" if w != 46 else "L")
        pdf.ln()
    pdf.ln(4)
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 7, "Note:", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 10)
    for note in NOTES:
        pdf.set_x(pdf.l_margin)
        pdf.multi_cell(pdf.epw, 6, note)
    pdf.ln(4)
    pdf.set_font("Helvetica", "I", 10)
    generated = datetime.datetime.now().strftime("%b-%d-%Y %I:%M:%S %p")
    pdf.cell(0, 6, f"Al-Jamia (IT-Center) Auto Generated on {generated}",
            new_x="LMARGIN", new_y="NEXT")


def roll_slip_pdf(slip):
    from fpdf import FPDF
    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=15)
    _slip_pdf(pdf, slip)
    return io.BytesIO(pdf.output())


def roll_slips_pdf(slips):
    from fpdf import FPDF
    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=15)
    for slip in slips:
        _slip_pdf(pdf, slip)
    return io.BytesIO(pdf.output())


def umc_report_pdf(report):
    import base64
    from fpdf.fonts import FontFace

    def _safe_wrap(txt, max_run=65):
        s = _clean_pdf_text(str(txt or ""))
        out_words = []
        for token in s.split(" "):
            if len(token) > max_run:
                out_words.extend(token[i:i + max_run] for i in range(0, len(token), max_run))
            else:
                out_words.append(token)
        return " ".join(out_words)

    def _decode_data_url(data_url):
        if not isinstance(data_url, str) or not data_url.startswith("data:image/"):
            return None
        try:
            header, b64 = data_url.split(",", 1)
            raw = base64.b64decode(b64)
            return io.BytesIO(raw) if raw else None
        except Exception:
            return None

    pdf = _new_official_pdf(orientation="P", footer_label="IIUI DCS&IT - Official UMC Disciplinary Dossier")
    pdf.add_page()

    # Executive University Header
    pdf.set_font("Helvetica", "B", 13.5)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 5.8, "INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 9.6)
    pdf.set_text_color(30, 41, 59)
    pdf.cell(0, 4.6, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 10.2)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 4.8, "OFFICIAL UNFAIR MEANS CASE (UMC) DOSSIER", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)

    rule_y = pdf.get_y() + 1.0
    pdf.set_draw_color(11, 59, 44)
    pdf.set_line_width(0.55)
    pdf.line(10, rule_y, 200, rule_y)
    pdf.set_y(rule_y + 2.0)

    reported_val = str(report.get("created_at", ""))
    try:
        dt = datetime.datetime.fromisoformat(reported_val.replace("Z", "+00:00"))
        reported_val = dt.strftime("%d-%b-%Y %I:%M %p")
    except Exception:
        pass

    status_label = str(report.get("status", "")).replace("_", " ").upper() or "REPORTED"

    # Metadata Strip (190mm)
    pdf.set_fill_color(241, 245, 249)
    pdf.set_draw_color(148, 163, 184)
    pdf.set_line_width(0.25)
    pdf.set_font("Helvetica", "B", 8.5)
    pdf.set_text_color(15, 23, 42)
    for w, txt in (
        (42, f"Case No.: #{report.get('id', '')}"),
        (68, f"Status: {status_label}"),
        (80, f"Reported On: {reported_val}"),
    ):
        pdf.cell(w, 6.4, _clean_pdf_text(txt), border=1, align="C", fill=True)
    pdf.ln(8.4)

    # Section 1: Case Summary Grid
    student_disp = report.get("roll_no", "")
    if report.get("student_name") and report.get("student_name") != "Unknown":
        student_disp = f"{student_disp} - {report['student_name']}"
    cohort_parts = [p for p in (report.get("student_program"), report.get("student_batch")) if p]
    cohort_disp = " ".join(cohort_parts)
    if report.get("student_section"):
        cohort_disp = f"{cohort_disp} (Sec {report['student_section']})".strip()
    if not cohort_disp:
        cohort_disp = "-"

    course_disp = report.get("course_code", "")
    if report.get("course_title"):
        course_disp = f"{course_disp} - {report['course_title']}"

    slot_disp = report.get("slot_label") or report.get("slot_id", "-")
    room_disp = report.get("room_name") or report.get("room_id", "-")

    lbl_face = FontFace(emphasis="BOLD", color=(30, 41, 59), fill_color=(248, 250, 252))
    val_face = FontFace(color=(15, 23, 42), fill_color=(255, 255, 255))
    pdf.set_draw_color(203, 213, 225)
    pdf.set_line_width(0.22)
    pdf.set_font("Helvetica", "", 8.6)
    with pdf.table(
        col_widths=(36, 62, 34, 58),
        first_row_as_headings=False,
        line_height=4.8,
        padding=(1.6, 2.0, 1.6, 2.0),
    ) as summary_tbl:
        for l1, v1, l2, v2 in (
            ("Student", student_disp, "Program / Batch", cohort_disp),
            ("Course Paper", course_disp, "Examination Room", room_disp),
            ("Exam Session", slot_disp, "Reporting Invigilator", report.get("invigilator", "-")),
        ):
            row = summary_tbl.row()
            row.cell(_clean_pdf_text(l1), style=lbl_face)
            row.cell(_safe_wrap(v1), style=val_face)
            row.cell(_clean_pdf_text(l2), style=lbl_face)
            row.cell(_safe_wrap(v2), style=val_face)

    pdf.ln(3.5)

    # Section 2: Incident Details & Disciplinary Statements
    sec_hdr_face = FontFace(emphasis="BOLD", color=(11, 59, 44), fill_color=(239, 246, 255))
    sec_body_face = FontFace(color=(15, 23, 42), fill_color=(255, 255, 255))
    sections = [
        ("1. Allegation / Incident Details", report.get("details") or "Not provided"),
        ("2. Student Examinee Statement", report.get("student_statement") or "Not recorded"),
        ("3. Invigilator Remarks", report.get("invigilator_remarks") or "Not recorded"),
        ("4. Course Instructor Review & Comments", report.get("instructor_comments") or "Not reviewed"),
    ]
    for label, value in sections:
        pdf.set_draw_color(203, 213, 225)
        pdf.set_line_width(0.22)
        pdf.set_font("Helvetica", "", 8.8)
        with pdf.table(
            col_widths=(190,),
            first_row_as_headings=False,
            line_height=4.8,
            padding=(1.5, 2.5, 1.5, 2.5),
        ) as sec_tbl:
            r_hdr = sec_tbl.row()
            r_hdr.cell(_clean_pdf_text(label), style=sec_hdr_face)
            r_body = sec_tbl.row()
            r_body.cell(_safe_wrap(value), style=sec_body_face)
        pdf.ln(2.5)

    # Section 3: Physical Evidence Photos
    evidence_items = report.get("evidence") or []
    if pdf.get_y() > 220:
        pdf.add_page()
    pdf.set_fill_color(241, 245, 249)
    pdf.set_draw_color(203, 213, 225)
    pdf.set_line_width(0.22)
    pdf.set_font("Helvetica", "B", 9.0)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(190, 6.4, f"5. Physical Evidence ({len(evidence_items)})", border=1, fill=True, new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2.0)

    if not evidence_items:
        pdf.set_font("Helvetica", "I", 8.5)
        pdf.set_text_color(100, 116, 139)
        pdf.cell(190, 6.0, "No physical evidence attachments recorded.", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(2.0)
    else:
        col_x = [10, 107]
        box_w, box_h = 91, 54
        idx_img = 0
        row_start_y = pdf.get_y()
        for idx, item in enumerate(evidence_items, start=1):
            img_stream = _decode_data_url(item)
            if img_stream is None:
                if idx_img % 2 == 1:
                    pdf.set_y(row_start_y + box_h + 7)
                    idx_img += 1
                pdf.set_font("Helvetica", "", 8.5)
                pdf.set_text_color(15, 23, 42)
                pdf.multi_cell(190, 5.2, _safe_wrap(f"- Evidence {idx}: {item}"), new_x="LMARGIN", new_y="NEXT")
                row_start_y = pdf.get_y()
                continue

            if idx_img % 2 == 0:
                if pdf.get_y() + box_h + 10 > 275:
                    pdf.add_page()
                row_start_y = pdf.get_y()

            x_pos = col_x[idx_img % 2]
            pdf.set_draw_color(203, 213, 225)
            pdf.set_fill_color(248, 250, 252)
            pdf.rect(x_pos, row_start_y, box_w, box_h, style="DF")
            try:
                from PIL import Image as PILImage
                with PILImage.open(img_stream) as pil_im:
                    iw, ih = pil_im.size
                img_stream.seek(0)
                pad = 2.0
                avail_w = box_w - 2 * pad
                avail_h = box_h - 2 * pad
                scale = min(avail_w / max(1, iw), avail_h / max(1, ih))
                dw, dh = iw * scale, ih * scale
                ix = x_pos + (box_w - dw) / 2
                iy = row_start_y + (box_h - dh) / 2
                pdf.image(img_stream, x=ix, y=iy, w=dw, h=dh)
            except Exception:
                pdf.set_xy(x_pos + 3, row_start_y + box_h / 2 - 3)
                pdf.set_font("Helvetica", "I", 8.0)
                pdf.set_text_color(100, 116, 139)
                pdf.cell(box_w - 6, 5, f"Evidence Image #{idx} (digital attachment)", align="C")

            pdf.set_xy(x_pos, row_start_y + box_h + 0.8)
            pdf.set_font("Helvetica", "B", 7.8)
            pdf.set_text_color(71, 85, 105)
            pdf.cell(box_w, 4.2, f"Evidence Photo #{idx}", align="C")

            idx_img += 1
            if idx_img % 2 == 0:
                pdf.set_y(row_start_y + box_h + 7.5)
                row_start_y = pdf.get_y()

        if idx_img % 2 == 1:
            pdf.set_y(row_start_y + box_h + 7.5)

    # Section 4: Digital Signature & Approval Block
    if pdf.get_y() + 36 > 275:
        pdf.add_page()
    pdf.ln(2.0)
    sig_y = pdf.get_y()
    pdf.set_draw_color(203, 213, 225)
    pdf.set_fill_color(255, 255, 255)
    pdf.rect(10, sig_y, 91, 28, style="D")
    pdf.rect(107, sig_y, 93, 28, style="D")

    sig_stream = _decode_data_url(report.get("signature_data"))
    if sig_stream is not None:
        try:
            from PIL import Image as PILImage
            with PILImage.open(sig_stream) as pil_sig:
                sw, sh = pil_sig.size
            sig_stream.seek(0)
            scale = min(81.0 / max(1, sw), 16.0 / max(1, sh))
            dw, dh = sw * scale, sh * scale
            pdf.image(sig_stream, x=10 + (91 - dw) / 2, y=sig_y + 2.0, w=dw, h=dh)
        except Exception:
            pass

    pdf.set_xy(10, sig_y + 19)
    pdf.set_font("Helvetica", "B", 8.0)
    pdf.set_text_color(15, 23, 42)
    pdf.cell(91, 4.0, _clean_pdf_text(report.get("invigilator", "")), align="C")
    pdf.set_xy(10, sig_y + 23)
    pdf.set_font("Helvetica", "", 7.5)
    pdf.set_text_color(100, 116, 139)
    pdf.cell(91, 4.0, "Reporting Invigilator Digital Signature", align="C")

    pdf.set_xy(107, sig_y + 19)
    pdf.set_font("Helvetica", "B", 8.0)
    pdf.set_text_color(15, 23, 42)
    pdf.cell(93, 4.0, "Chairman / Disciplinary Committee Approval", align="C")
    pdf.set_xy(107, sig_y + 23)
    pdf.set_font("Helvetica", "", 7.5)
    pdf.set_text_color(21, 128, 61)
    pdf.cell(93, 4.0, _clean_pdf_text(f"Verified Status: {status_label}"), align="C")
    pdf.set_text_color(0, 0, 0)

    return io.BytesIO(pdf.output())


# ------------------------------------------------------------ invigilation PDFs
def _new_official_pdf(orientation="P", footer_label="IIUI DCS&IT Examination System"):
    from fpdf import FPDF

    class _OfficialPDF(FPDF):
        def footer(self):
            self.set_y(-10)
            self.set_font("Helvetica", "I", 7.5)
            self.set_text_color(100, 116, 139)
            ts = datetime.datetime.now().strftime("%d-%b-%Y %I:%M %p")
            self.cell(0, 5, _clean_pdf_text(f"{footer_label} | Generated: {ts}"), align="L")
            self.set_x(self.l_margin)
            self.cell(0, 5, f"Page {self.page_no()}/{{nb}}", align="R")
            self.set_text_color(0, 0, 0)

    pdf = _OfficialPDF(orientation=orientation, unit="mm", format="A4")
    pdf.alias_nb_pages()
    pdf.set_margins(10, 10, 10)
    pdf.set_auto_page_break(auto=True, margin=13)
    return pdf


def daily_exam_summary_pdf(daily_days, is_finalterm=None):
    """Landscape A4 PDF showing complete day-by-day summary:
    Date, Time Slot, Shift ECR Incharge, Active Rooms/Labs, Papers/Courses, and Assigned Invigilators.
    """
    from fpdf.fonts import FontFace

    if is_finalterm is None:
        is_final = len(daily_days or []) >= 10
    else:
        is_final = bool(is_finalterm)
    term_title = (
        "FINAL TERM EXAMINATION DAILY DUTY & ROOM SUMMARY (MALE) - FALL 2026"
        if is_final
        else "MIDTERM EXAMINATION DAILY DUTY & ROOM SUMMARY (MALE) - FALL 2026"
    )

    pdf = _new_official_pdf(orientation="L", footer_label="IIUI DCS&IT - Daily Exam & Invigilation Summary")
    pdf.add_page()

    pdf.set_font("Helvetica", "B", 13)
    pdf.cell(0, 6, "INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 10.5)
    pdf.cell(0, 5, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 9.5)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 5, term_title, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)
    pdf.ln(2)

    if not daily_days:
        pdf.set_font("Helvetica", "", 10)
        pdf.cell(0, 10, "No active exam schedule or invigilation duties found.", align="C", new_x="LMARGIN", new_y="NEXT")
        return io.BytesIO(pdf.output())

    headings_style = FontFace(emphasis="BOLD", color=255, fill_color=(11, 59, 44))
    banner_style = FontFace(emphasis="BOLD", color=(11, 59, 44), fill_color=(235, 243, 238))
    sub_style = FontFace(emphasis="BOLD", color=(30, 41, 59), fill_color=(248, 250, 252))

    # Usable Landscape A4 width = 297 - 20 = 277 mm
    col_widths = (45, 33, 107, 92)
    headers = ["Time Slot & Shift ECR", "Room / Lab", "Paper(s) / Course(s) Seated", "Invigilators on Duty"]

    pdf.set_font("Helvetica", "", 8)
    with pdf.table(
        col_widths=col_widths,
        headings_style=headings_style,
        text_align=("C", "C", "L", "L"),
        line_height=4.4,
        padding=(1.6, 2.0, 1.6, 2.0),
    ) as table:
        hrow = table.row()
        for h in headers:
            hrow.cell(h)

        for day in daily_days:
            date_lbl = _fmt_date(day.get("date", ""))
            m_ecr = day.get("morning_ecr") or "-"
            e_ecr = day.get("evening_ecr") or "-"
            day_slots = day.get("slots") or []
            total_rooms = sum(len(s.get("rooms") or []) for s in day_slots)
            total_duties = sum(
                len(rm.get("invigilators") or [])
                for s in day_slots
                for rm in (s.get("rooms") or [])
            )

            brow = table.row(style=banner_style)
            brow.cell(
                _clean_pdf_text(
                    f"{date_lbl}   |   Morning ECR: {m_ecr}   |   Evening ECR: {e_ecr}   "
                    f"|   {len(day_slots)} Slots, {total_rooms} Room Sessions, {total_duties} Duties"
                ),
                colspan=4,
            )

            if not day_slots:
                erow = table.row()
                erow.cell("No slots scheduled for this date.", colspan=4)
                continue

            for slot in day_slots:
                time_range = _format_time_range_12(slot.get("start_time", ""), slot.get("end_time", ""))
                shift_lbl = "Morning" if slot.get("is_morning") else "Evening"
                ecr_name = slot.get("ecr_incharge") or "-"
                slot_cell_text = _clean_pdf_text(
                    f"{time_range}\n({shift_lbl})\nECR: {ecr_name}"
                )
                rooms = slot.get("rooms") or []
                if not rooms:
                    r = table.row()
                    r.cell(slot_cell_text)
                    r.cell("-", colspan=3)
                    continue

                k = len(rooms)
                for idx, rm in enumerate(rooms):
                    r = table.row()
                    if idx == 0:
                        r.cell(slot_cell_text, rowspan=k, style=sub_style)
                    cap_str = f"\n({rm['seated']}/{rm['capacity']})" if rm.get("capacity") else ""
                    r.cell(_clean_pdf_text(f"{rm.get('room_name', '')}{cap_str}"))
                    r.cell(_clean_pdf_text(rm.get("papers_text") or "-"))
                    inv_list = rm.get("invigilators") or []
                    inv_text = ", ".join(inv_list) if inv_list else "Unassigned"
                    r.cell(_clean_pdf_text(inv_text))

    return io.BytesIO(pdf.output())


def workload_and_ecr_pdf(faculty_rows, ecr_schedule, stats=None, is_finalterm=None):
    """Portrait A4 PDF combining complete ECR Shift Rotation Schedule and Faculty Workload Summary."""
    from fpdf.fonts import FontFace

    if is_finalterm is None:
        is_final = len(ecr_schedule or []) >= 10
    else:
        is_final = bool(is_finalterm)
    term_title = (
        "FINAL TERM ECR ROTATION & FACULTY INVIGILATION WORKLOAD (FALL 2026)"
        if is_final
        else "MIDTERM ECR ROTATION & FACULTY INVIGILATION WORKLOAD (FALL 2026)"
    )

    role_labels = {
        "regular": "Regular",
        "ecr": "ECR Relief",
        "ecm": "ECM (Own Paper Only)",
        "ecl": "ECL (Own Only)",
        "chairman": "Chairman/HOD",
        "senior": "Most Senior",
        "visiting": "Visiting",
        "no_duty": "No Duty",
    }

    pdf = _new_official_pdf(orientation="P", footer_label="IIUI DCS&IT - Faculty Workload & ECR Rotation")
    pdf.add_page()

    pdf.set_font("Helvetica", "B", 13)
    pdf.cell(0, 6, "INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 10)
    pdf.cell(0, 5, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 9.5)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 5, term_title, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)
    pdf.ln(3)

    headings_style = FontFace(emphasis="BOLD", color=255, fill_color=(11, 59, 44))
    total_style = FontFace(emphasis="BOLD", color=(11, 59, 44), fill_color=(235, 243, 238))

    # Section 1: ECR Shift Rotation Schedule
    pdf.set_font("Helvetica", "B", 10.5)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 6, f"1. ECR Shift Rotation Schedule ({len(ecr_schedule or [])} Exam Days)", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)
    pdf.ln(1)

    if ecr_schedule:
        pdf.set_font("Helvetica", "", 8)
        # Portrait usable width = 210 - 20 = 190 mm
        ecr_widths = (38, 65, 65, 22)
        with pdf.table(
            col_widths=ecr_widths,
            headings_style=headings_style,
            text_align=("L", "L", "L", "C"),
            line_height=4.3,
            padding=(1.5, 2.0, 1.5, 2.0),
        ) as table:
            hr = table.row()
            for h in ("Date & Day", "Morning Shift ECR & Slots", "Evening Shift ECR & Slots", "Station"):
                hr.cell(h)

            for day in ecr_schedule:
                m_slots = [_format_time_range_12(s.split("(", 1)[-1].rstrip(")")) if "(" in s else s for s in (day.get("morning_slots") or [])]
                e_slots = [_format_time_range_12(s.split("(", 1)[-1].rstrip(")")) if "(" in s else s for s in (day.get("evening_slots") or [])]
                m_str = f"{day.get('morning_ecr') or '-'}\nSlots: {', '.join(m_slots) if m_slots else 'None'}"
                e_str = f"{day.get('evening_ecr') or '-'}\nSlots: {', '.join(e_slots) if e_slots else 'None'}"
                row = table.row()
                row.cell(_clean_pdf_text(_fmt_date(day.get("date", ""))))
                row.cell(_clean_pdf_text(m_str))
                row.cell(_clean_pdf_text(e_str))
                row.cell(_clean_pdf_text(day.get("relief_room") or "Room 26"))
    else:
        pdf.set_font("Helvetica", "I", 8.5)
        pdf.cell(0, 6, "No ECR rotation schedule generated yet.", new_x="LMARGIN", new_y="NEXT")

    pdf.ln(6)

    # Section 2: Faculty Invigilation Workload Summary
    sorted_faculty = sorted(
        faculty_rows or [],
        key=lambda m: (
            1 if m.get("is_no_duty") else 0,
            -(m.get("total_duties") or 0),
            (m.get("name") or "").lower(),
        ),
    )
    pdf.set_font("Helvetica", "B", 10.5)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 6, f"2. Complete Faculty Invigilation Workload ({len(sorted_faculty)} Faculty Members)", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)
    if stats:
        pdf.set_font("Helvetica", "", 8)
        pdf.set_text_color(71, 85, 105)
        pdf.cell(
            0, 5,
            _clean_pdf_text(
                f"Total Assignments: {stats.get('total_duties', 0)}   |   "
                f"Own Subject: {stats.get('own_subject_count', 0)}   |   "
                f"Extra Duties: {stats.get('extra_count', 0)}   |   "
                f"ECR Rotation Duties: {stats.get('ecr_rotation_count', 0)}   |   "
                f"Active Rooms Covered: {stats.get('staffed_rooms', 0)}/{stats.get('required_rooms', 0)}"
            ),
            new_x="LMARGIN", new_y="NEXT",
        )
        pdf.set_text_color(0, 0, 0)
    pdf.ln(1)

    if sorted_faculty:
        pdf.set_font("Helvetica", "", 7.8)
        # Total = 190 mm
        wl_widths = (8, 44, 24, 62, 13, 13, 13, 13)
        with pdf.table(
            col_widths=wl_widths,
            headings_style=headings_style,
            text_align=("C", "L", "L", "L", "C", "C", "C", "C"),
            line_height=4.2,
            padding=(1.3, 1.5, 1.3, 1.5),
        ) as table:
            hr = table.row()
            for h in ("#", "Faculty Member", "Role", "Assigned Courses", "Extra", "Own", "ECR", "Total"):
                hr.cell(h)

            sum_extra = sum(m.get("extra_duties") or 0 for m in sorted_faculty)
            sum_own = sum(m.get("own_subject_duties") or 0 for m in sorted_faculty)
            sum_ecr = sum(m.get("ecr_rotation_duties") or 0 for m in sorted_faculty)
            sum_total = sum(m.get("total_duties") or 0 for m in sorted_faculty)

            for idx, m in enumerate(sorted_faculty, start=1):
                role_txt = role_labels.get(m.get("faculty_role", "regular"), m.get("faculty_role", "Regular"))
                courses_txt = ", ".join(m.get("courses") or []) or "-"
                r = table.row()
                r.cell(str(idx))
                r.cell(_clean_pdf_text(m.get("name", "")))
                r.cell(_clean_pdf_text(role_txt))
                r.cell(_clean_pdf_text(courses_txt))
                r.cell(str(m.get("extra_duties") or 0))
                r.cell(str(m.get("own_subject_duties") or 0))
                r.cell(str(m.get("ecr_rotation_duties") or 0))
                r.cell(str(m.get("total_duties") or 0))

            tot_row = table.row(style=total_style)
            tot_row.cell("TOTAL", colspan=4)
            tot_row.cell(str(sum_extra))
            tot_row.cell(str(sum_own))
            tot_row.cell(str(sum_ecr))
            tot_row.cell(str(sum_total))

    return io.BytesIO(pdf.output())


def faculty_schedules_pdf(faculty_rows, duties, ecr_schedule, room_papers_map=None, is_finalterm=None):
    """Portrait A4 multi-page PDF with one self-contained bordered schedule block per faculty member,
    showing every duty date, day, time slot, room/lab, duty type, and papers for easy faculty group sharing.
    """
    from fpdf.fonts import FontFace

    if is_finalterm is None:
        is_final = len(ecr_schedule or []) >= 10
    else:
        is_final = bool(is_finalterm)
    term_title = (
        "FINAL TERM INDIVIDUAL FACULTY INVIGILATION SCHEDULES (FALL 2026)"
        if is_final
        else "MIDTERM INDIVIDUAL FACULTY INVIGILATION SCHEDULES (FALL 2026)"
    )

    role_labels = {
        "regular": "Regular Faculty",
        "ecr": "ECR Relief Staff",
        "ecm": "ECM (Own Paper Only)",
        "ecl": "ECL (Own Exams Only)",
        "chairman": "Chairman / HOD",
        "senior": "Most Senior Faculty",
        "visiting": "Visiting Faculty",
        "no_duty": "No-Duty Role",
    }
    duty_type_labels = {
        "own_subject": "Own Subject",
        "extra": "Extra Duty",
        "ecr_rotation": "ECR Relief",
        "ecr_shift": "ECR Incharge",
    }

    pdf = _new_official_pdf(orientation="P", footer_label="IIUI DCS&IT - Faculty Invigilation Schedule")
    pdf.add_page()

    pdf.set_font("Helvetica", "B", 13)
    pdf.cell(0, 6, "INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 10)
    pdf.cell(0, 5, "DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 9.5)
    pdf.set_text_color(11, 59, 44)
    pdf.cell(0, 5, term_title, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)
    pdf.ln(3)

    # Group room duties by normalized instructor name
    duties_by_teacher = defaultdict(list)
    for d in duties or []:
        key = re.sub(r"\s+", " ", (d.get("instructor") or "").strip()).lower()
        if key:
            duties_by_teacher[key].append(d)

    # Also track ECR shift incharge entries from ecr_schedule so ECR teachers see their full shift schedule
    ecr_shifts_by_teacher = defaultdict(list)
    for day in ecr_schedule or []:
        date_str = day.get("date", "")
        if day.get("morning_ecr") and day["morning_ecr"] != "-":
            key = re.sub(r"\s+", " ", day["morning_ecr"].strip()).lower()
            ecr_shifts_by_teacher[key].append({
                "date": date_str,
                "shift": "Morning Shift",
                "slots": day.get("morning_slots") or [],
                "station": day.get("relief_room") or "Room 26",
            })
        if day.get("evening_ecr") and day["evening_ecr"] != "-":
            key = re.sub(r"\s+", " ", day["evening_ecr"].strip()).lower()
            ecr_shifts_by_teacher[key].append({
                "date": date_str,
                "shift": "Evening Shift",
                "slots": day.get("evening_slots") or [],
                "station": day.get("relief_room") or "Room 26",
            })

    card_banner_style = FontFace(emphasis="BOLD", color=255, fill_color=(11, 59, 44))
    card_sub_style = FontFace(emphasis="ITALICS", color=(11, 59, 44), fill_color=(235, 243, 238))
    card_col_style = FontFace(emphasis="BOLD", color=(30, 41, 59), fill_color=(241, 245, 249))

    # Sort all faculty alphabetically so anyone can locate their block immediately
    sorted_faculty = sorted(faculty_rows or [], key=lambda m: (m.get("name") or "").lower())
    col_widths = (38, 38, 25, 25, 64)  # Total = 190 mm

    for member in sorted_faculty:
        name = member.get("name", "")
        norm_key = re.sub(r"\s+", " ", name.strip()).lower()
        t_duties = sorted(
            duties_by_teacher.get(norm_key, []),
            key=lambda d: (d.get("slot_date", ""), d.get("slot_start_time", ""), d.get("room_name", "")),
        )
        t_ecr_shifts = sorted(
            ecr_shifts_by_teacher.get(norm_key, []),
            key=lambda s: (s.get("date", ""), 0 if "Morning" in s.get("shift", "") else 1),
        )

        # Build unified chronological rows for this faculty block
        rows_data = []
        covered_ecr_shifts = set()
        for d in t_duties:
            s_date = d.get("slot_date", "")
            s_start = d.get("slot_start_time", "")
            s_end = d.get("slot_end_time", "")
            is_m = d.get("slot_is_morning", True)
            dtype = d.get("duty_type", "extra")
            if dtype == "ecr_rotation":
                covered_ecr_shifts.add((s_date, "Morning Shift" if is_m else "Evening Shift"))

            papers_txt = "-"
            if room_papers_map is not None:
                papers_txt = room_papers_map.get((d.get("slot_id", ""), d.get("room_id", ""))) or "-"

            rows_data.append({
                "sort_key": (s_date, s_start, d.get("room_name", "")),
                "date_lbl": _fmt_date(s_date),
                "time_lbl": _format_time_range_12(s_start, s_end) or "-",
                "room_lbl": d.get("room_name") or d.get("room_id") or "-",
                "type_lbl": duty_type_labels.get(dtype, dtype.replace("_", " ").title()),
                "detail_lbl": papers_txt,
            })

        # Add ECR shift-incharge entries for any shift assigned in ecr_schedule
        for es in t_ecr_shifts:
            shift_slots = [
                _format_time_range_12(s.split("(", 1)[-1].rstrip(")")) if "(" in s else s
                for s in (es.get("slots") or [])
            ]
            rows_data.append({
                "sort_key": (es["date"], "00:00" if "Morning" in es["shift"] else "12:00", "ECR"),
                "date_lbl": _fmt_date(es["date"]),
                "time_lbl": f"{es['shift']}\n({', '.join(shift_slots) if shift_slots else '-'})",
                "room_lbl": f"ECR ({es.get('station', 'Room 26')})",
                "type_lbl": "ECR Incharge",
                "detail_lbl": "Exam Control Room Shift Incharge (Covers relief & shift supervision)",
            })

        rows_data.sort(key=lambda item: item["sort_key"])

        # Estimate block height carefully to keep each teacher's card intact on one page
        extra_lines = sum(
            max(0, len(r["detail_lbl"]) // 42) + (1 if "\n" in r["time_lbl"] else 0)
            for r in rows_data
        )
        courses_str = ", ".join(member.get("courses") or [])
        has_courses = bool(courses_str)
        est_height = 14 + (6 if has_courses else 0) + max(1, len(rows_data)) * 6.5 + extra_lines * 3.8 + 6
        if pdf.get_y() + est_height > (pdf.h - pdf.b_margin) and pdf.get_y() > 35:
            pdf.add_page()

        role_lbl = role_labels.get(member.get("faculty_role", "regular"), "Faculty")
        own_cnt = member.get("own_subject_duties") or 0
        extra_cnt = member.get("extra_duties") or 0
        ecr_cnt = member.get("ecr_rotation_duties") or 0
        tot_cnt = member.get("total_duties") or 0
        shift_note = f", {len(t_ecr_shifts)} ECR Shifts" if t_ecr_shifts else ""
        summary_str = (
            f"Duties: {tot_cnt} (Own: {own_cnt}, Extra: {extra_cnt}"
            + (f", Relief: {ecr_cnt}" if ecr_cnt else "")
            + f"{shift_note})"
        )

        pdf.set_font("Helvetica", "", 7.8)
        with pdf.table(
            col_widths=col_widths,
            first_row_as_headings=False,
            text_align=("L", "C", "C", "C", "L"),
            line_height=4.2,
            padding=(1.4, 1.8, 1.4, 1.8),
        ) as table:
            # Block Title Bar (Faculty Name + Role + Duty Count Summary)
            top_row = table.row(style=card_banner_style)
            top_row.cell(_clean_pdf_text(f"{name}  [{role_lbl}]"), colspan=3)
            top_row.cell(_clean_pdf_text(summary_str), colspan=2)

            if has_courses:
                sub_row = table.row(style=card_sub_style)
                sub_row.cell(_clean_pdf_text(f"Assigned Courses: {courses_str}"), colspan=5)

            if rows_data:
                ch = table.row(style=card_col_style)
                for h in ("Date & Day", "Time Slot", "Room / Lab", "Duty Type", "Paper(s) / Details"):
                    ch.cell(h)
                for rd in rows_data:
                    dr = table.row()
                    dr.cell(_clean_pdf_text(rd["date_lbl"]))
                    dr.cell(_clean_pdf_text(rd["time_lbl"]))
                    dr.cell(_clean_pdf_text(rd["room_lbl"]))
                    dr.cell(_clean_pdf_text(rd["type_lbl"]))
                    dr.cell(_clean_pdf_text(rd["detail_lbl"]))
            else:
                empty_r = table.row()
                empty_r.cell("No invigilation duties assigned.", colspan=5)

        pdf.ln(3.5)

    return io.BytesIO(pdf.output())


# ----------------------------------------------------------- invigilation XLSX
def daily_exam_summary_xlsx(daily_days, is_finalterm=None):
    """Excel workbook containing the complete day-by-day summary:
    Date & ECR, Time Slot, Room/Lab (Seated/Cap), Papers Seated, and Invigilators on Duty.
    """
    wb = Workbook()
    ws = wb.active
    ws.title = "Daily Exam Summary"
    _write_daily_exam_summary_sheet(ws, daily_days, is_finalterm=is_finalterm)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def _write_daily_exam_summary_sheet(ws, daily_days, is_finalterm=None):
    is_final = len(daily_days or []) >= 10 if is_finalterm is None else bool(is_finalterm)
    term_title = (
        "FINAL TERM EXAMINATION DAILY DUTY & ROOM SUMMARY (MALE) - FALL 2026"
        if is_final
        else "MIDTERM EXAMINATION DAILY DUTY & ROOM SUMMARY (MALE) - FALL 2026"
    )

    ncols = 4

    for idx, (text, font, height) in enumerate([
        ("INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", TITLE_FONT, 24),
        ("DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", SUB_FONT, 20),
        (term_title, VERSION_FONT, 18),
    ], start=1):
        ws.row_dimensions[idx].height = height
        ws.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=ncols)
        c = ws.cell(row=idx, column=1, value=text)
        c.font = font
        c.alignment = CENTER_ALIGN

    headers = ["Time Slot & Shift ECR", "Room / Lab (Seated/Cap)", "Paper(s) / Course(s) Seated", "Invigilators on Duty"]
    ws.row_dimensions[4].height = 28
    for j, h in enumerate(headers, start=1):
        c = ws.cell(row=4, column=j, value=h)
        c.font = HEADER_FONT
        c.fill = HEADER_FILL
        c.alignment = CENTER_ALIGN
        c.border = CELL_BORDER

    for j, w in enumerate([32, 22, 60, 44], start=1):
        ws.column_dimensions[get_column_letter(j)].width = w

    curr_row = 5
    for day in daily_days or []:
        date_lbl = _fmt_date(day.get("date", ""))
        m_ecr = day.get("morning_ecr") or "-"
        e_ecr = day.get("evening_ecr") or "-"
        day_slots = day.get("slots") or []
        total_rooms = sum(len(s.get("rooms") or []) for s in day_slots)
        total_duties = sum(len(rm.get("invigilators") or []) for s in day_slots for rm in (s.get("rooms") or []))

        ws.row_dimensions[curr_row].height = 24
        ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=ncols)
        bc = ws.cell(
            row=curr_row, column=1,
            value=f"{date_lbl}   |   Morning ECR: {m_ecr}   |   Evening ECR: {e_ecr}   |   {len(day_slots)} Slots, {total_rooms} Rooms, {total_duties} Duties",
        )
        bc.font = DATE_BANNER_FONT
        bc.fill = DATE_BANNER_FILL
        bc.alignment = LEFT_ALIGN
        _apply_border_range(ws, curr_row, 1, curr_row, ncols, CELL_BORDER)
        curr_row += 1

        for s_idx, slot in enumerate(day_slots):
            time_range = _format_time_range_12(slot.get("start_time", ""), slot.get("end_time", ""))
            shift_lbl = "Morning" if slot.get("is_morning") else "Evening"
            ecr_name = slot.get("ecr_incharge") or "-"
            slot_txt = f"{time_range} ({shift_lbl})\nECR: {ecr_name}"
            rooms = slot.get("rooms") or []
            if not rooms:
                ws.row_dimensions[curr_row].height = 24
                ws.cell(row=curr_row, column=1, value=slot_txt).alignment = CENTER_ALIGN
                ws.cell(row=curr_row, column=2, value="-").alignment = CENTER_ALIGN
                _apply_border_range(ws, curr_row, 1, curr_row, ncols, CELL_BORDER)
                curr_row += 1
                continue

            slot_start = curr_row
            for idx, rm in enumerate(rooms):
                r = curr_row + idx
                ws.row_dimensions[r].height = 26
                cap_str = f" ({rm['seated']}/{rm['capacity']})" if rm.get("capacity") else ""
                inv_txt = ", ".join(rm.get("invigilators") or []) or "Unassigned"
                vals = [
                    slot_txt if idx == 0 else "",
                    f"{rm.get('room_name', '')}{cap_str}",
                    rm.get("papers_text") or "-",
                    inv_txt,
                ]
                for col_i, val in enumerate(vals, start=1):
                    cell = ws.cell(row=r, column=col_i, value=val)
                    cell.font = DATA_BOLD_FONT if col_i in (1, 2) else DATA_FONT
                    cell.alignment = CENTER_ALIGN if col_i in (1, 2) else LEFT_ALIGN
                    cell.border = CELL_BORDER
            if len(rooms) > 1:
                ws.merge_cells(start_row=slot_start, start_column=1, end_row=slot_start + len(rooms) - 1, end_column=1)
                _apply_border_range(ws, slot_start, 1, slot_start + len(rooms) - 1, 1)
            curr_row += len(rooms)

            if s_idx < len(day_slots) - 1:
                ws.row_dimensions[curr_row].height = 8
                ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=ncols)
                for ci in range(1, ncols + 1):
                    sc = ws.cell(row=curr_row, column=ci)
                    sc.fill = SLOT_SEP_FILL
                    sc.border = CELL_BORDER
                curr_row += 1


def workload_and_ecr_xlsx(faculty_rows, ecr_schedule, stats=None, is_finalterm=None):
    """Excel workbook with 2 tabs: ECR Shift Rotation Schedule & Faculty Workload Summary."""
    is_final = len(ecr_schedule or []) >= 10 if is_finalterm is None else bool(is_finalterm)
    wb = Workbook()
    ws_wl = wb.active
    ws_wl.title = "Faculty Workload"
    _write_faculty_workload_sheet(ws_wl, faculty_rows, is_finalterm=is_final)
    ws_ecr = wb.create_sheet(title="ECR Rotation")
    _write_ecr_rotation_sheet(ws_ecr, ecr_schedule, is_finalterm=is_final)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def combined_reports_xlsx(
    daily_days, faculty_rows, ecr_schedule, stats=None, is_finalterm=None,
    datesheet_entries=None, seating_by_slot=None, version="1.0",
):
    """Single workbook with three tabs: Daily Exam Duties, Faculty Workload, ECR Rotation."""
    is_final = len(ecr_schedule or []) >= 10 if is_finalterm is None else bool(is_finalterm)
    wb = Workbook()
    ws_daily = wb.active
    ws_daily.title = "Daily Exam Duties"
    if datesheet_entries is not None:
        _write_invigilation_daily_sheet(
            ws_daily, daily_days, datesheet_entries,
            seating_by_slot or {}, is_finalterm=is_final, version=version,
        )
    else:
        _write_daily_exam_summary_sheet(ws_daily, daily_days, is_finalterm=is_final)
    ws_wl = wb.create_sheet(title="Faculty Workload")
    _write_faculty_workload_sheet(ws_wl, faculty_rows, is_finalterm=is_final)
    ws_ecr = wb.create_sheet(title="ECR Rotation")
    _write_ecr_rotation_sheet(ws_ecr, ecr_schedule, is_finalterm=is_final)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def _write_invigilation_daily_sheet(
    ws, daily_days, entries, seating_by_slot, is_finalterm=None, version="1.0",
):
    """Datesheet-style daily duty sheet with ECR and room-wise invigilators."""
    ws.views.sheetView[0].showGridLines = True
    is_final = bool(is_finalterm)
    term_heading = (
        "FINAL TERM EXAMS DATESHEET (MALE) - FALL 2026"
        if is_final else
        "MIDTERM EXAMS DATESHEET (MALE) - FALL 2026"
    )
    headers = [
        "Date  (Day)", "Course", "Instructor", "Batch(es)", "Room No.",
        "Students Count", "Total Students per Session", "ECR",
        "Invigilators on Duty (Room wise)",
    ]
    ncols = len(headers)
    widths = [24, 42, 38, 24, 22, 16, 26, 24, 90]

    daily_title_font = Font(name="Times New Roman", size=12, bold=True, color="000000")
    daily_version_font = Font(name="Times New Roman", size=12, bold=True, color="333333")
    daily_header_font = Font(name="Times New Roman", size=12, bold=True, color="FFFFFF")
    daily_data_font = Font(name="Times New Roman", size=12, bold=False, color="111827")
    daily_data_bold = Font(name="Times New Roman", size=12, bold=True, color="111827")
    daily_banner_font = Font(name="Times New Roman", size=12, bold=True, color="FFFFFF")
    morning_session_font = Font(
        name="Times New Roman", size=12, bold=True, italic=True, color="92400E",
    )
    evening_session_font = Font(
        name="Times New Roman", size=12, bold=True, italic=True, color="5B21B6",
    )

    titles = [
        ("INTERNATIONAL ISLAMIC UNIVERSITY", daily_title_font, 24),
        ("DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", daily_title_font, 21.75),
        (term_heading, daily_title_font, 21.75),
        (f"Version {version}", daily_version_font, 18),
    ]
    for row_idx, (text, font, height) in enumerate(titles, start=1):
        ws.row_dimensions[row_idx].height = height
        ws.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=ncols)
        cell = ws.cell(row=row_idx, column=1, value=text)
        cell.font = font
        cell.alignment = CENTER_ALIGN

    ws.row_dimensions[5].height = 36
    for j, header in enumerate(headers, start=1):
        cell = ws.cell(row=5, column=j, value=header)
        cell.font = daily_header_font
        cell.fill = HEADER_FILL
        cell.alignment = CENTER_ALIGN
        cell.border = CELL_BORDER
    for j, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(j)].width = width
    ws.row_dimensions[6].height = 9.75

    entries_by_slot = defaultdict(list)
    for entry in entries or []:
        entries_by_slot[entry.get("slot_id", "")].append(entry)

    curr_row = 7
    for day in daily_days or []:
        day_entries = [
            entry for slot in (day.get("slots") or [])
            for entry in entries_by_slot.get(slot.get("slot_id", ""), [])
        ]
        total_day_students = sum(entry.get("students", 0) for entry in day_entries)

        ws.row_dimensions[curr_row].height = 30
        ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=5)
        ws.merge_cells(start_row=curr_row, start_column=6, end_row=curr_row, end_column=ncols)
        banner_cell = ws.cell(row=curr_row, column=1, value=_fmt_date(day.get("date", "")))
        banner_cell.font = daily_banner_font
        banner_cell.fill = DATE_BANNER_FILL
        banner_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        total_cell = ws.cell(
            row=curr_row, column=6,
            value=f"Total Day Candidates: {total_day_students} students",
        )
        total_cell.font = daily_banner_font
        total_cell.fill = DATE_BANNER_FILL
        total_cell.alignment = Alignment(horizontal="right", vertical="center")
        day_border = Border(
            left=Side(style="thin", color="CCCCCC"),
            right=Side(style="thin", color="CCCCCC"),
            top=Side(style="medium", color="000000"),
            bottom=Side(style="medium", color="000000"),
        )
        for col_i in range(1, ncols + 1):
            cell = ws.cell(row=curr_row, column=col_i)
            cell.fill = DATE_BANNER_FILL
            cell.border = day_border
        curr_row += 1

        for slot in day.get("slots") or []:
            slot_id = slot.get("slot_id", "")
            slot_entries = entries_by_slot.get(slot_id, [])
            if not slot_entries:
                continue
            start_time = slot.get("start_time", "")
            end_time = slot.get("end_time", "")
            time_str = _format_time_range_12(start_time, end_time)
            slot_label = next((e.get("label") for e in slot_entries if e.get("label")), "")
            session_name = slot_label or ("Morning" if slot.get("is_morning") else "Evening")
            session_fill = MORNING_SESSION_FILL if slot.get("is_morning") else EVENING_SESSION_FILL
            session_font = morning_session_font if slot.get("is_morning") else evening_session_font

            ws.row_dimensions[curr_row].height = 21.75
            ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=ncols)
            session_cell = ws.cell(
                row=curr_row, column=1, value=f"{session_name} -> {time_str}",
            )
            session_cell.font = session_font
            session_cell.fill = session_fill
            session_cell.alignment = CENTER_ALIGN
            for col_i in range(1, ncols + 1):
                cell = ws.cell(row=curr_row, column=col_i)
                cell.fill = session_fill
                cell.border = CELL_BORDER
            curr_row += 1

            course_map = {}
            for entry in slot_entries:
                course_map.setdefault(entry.get("course_code", ""), []).append(entry)
            slot_courses = []
            for ccode, centries in course_map.items():
                title = (centries[0].get("course_title") or "").strip()
                code_label = _format_course_code(ccode)
                instructors = []
                for entry in centries:
                    for part in _clean_instructor(entry.get("instructor", "")).split(","):
                        part = part.strip()
                        if part and part != "—" and part not in instructors:
                            instructors.append(part)
                rooms = _get_course_rooms(centries, slot_id, seating_by_slot)
                slot_courses.append({
                    "course": f"{code_label} {title}".strip(),
                    "instructor": ", ".join(instructors) if instructors else "—",
                    "batches": _format_course_cohorts(centries),
                    "rooms": ", ".join(rooms) if rooms else "—",
                    "students": sum(entry.get("students", 0) for entry in centries),
                })

            total_session_students = sum(entry.get("students", 0) for entry in slot_entries)
            room_lines = []
            for room in sorted(slot.get("rooms") or [], key=lambda r: (r.get("room_name") or "").lower()):
                invigilators = sorted(
                    (item for item in (room.get("invigilators") or []) if item),
                    key=lambda item: item.lower(),
                )
                room_lines.append(
                    f"{room.get('room_name', '')}: {', '.join(invigilators) if invigilators else 'Unassigned'}"
                )
            zero_entries = []
            for entry in slot_entries:
                if (entry.get("students") or 0) <= 0:
                    code = entry.get("course_code") or ""
                    if code and code not in zero_entries:
                        zero_entries.append(code)
            for code in zero_entries:
                room_lines.append(f"{code}: 0 students, koi duty nahi")
            invigilator_text = "\n".join(room_lines)
            ecr_name = slot.get("ecr_incharge") or "—"

            k = len(slot_courses)
            slot_start_row = curr_row
            all_same_rooms = len({course["rooms"] for course in slot_courses}) == 1
            for idx, course in enumerate(slot_courses):
                r = curr_row + idx
                line_estimate = max(
                    1,
                    len(invigilator_text.splitlines()) if idx == 0 else 1,
                    (len(course["course"]) + 35) // 36,
                    (len(course["instructor"]) + 32) // 33,
                )
                ws.row_dimensions[r].height = max(24, line_estimate * 15)
                values = [
                    time_str if idx == 0 else None,
                    course["course"],
                    course["instructor"],
                    course["batches"],
                    (course["rooms"] if idx == 0 else None) if all_same_rooms else course["rooms"],
                    course["students"],
                    total_session_students if idx == 0 else None,
                    ecr_name if idx == 0 else None,
                    invigilator_text if idx == 0 else None,
                ]
                for col_i, value in enumerate(values, start=1):
                    cell = ws.cell(row=r, column=col_i, value=value)
                    if col_i in (1, 2, 7, 8):
                        cell.font = daily_data_bold
                    else:
                        cell.font = daily_data_font
                    if col_i in (2, 3, 9):
                        cell.alignment = LEFT_ALIGN
                    else:
                        cell.alignment = CENTER_ALIGN
                    cell.border = CELL_BORDER

            if k > 1:
                for col_i in (1, 7, 8, 9):
                    ws.merge_cells(
                        start_row=slot_start_row, start_column=col_i,
                        end_row=slot_start_row + k - 1, end_column=col_i,
                    )
                    _apply_border_range(ws, slot_start_row, col_i, slot_start_row + k - 1, col_i)
                if all_same_rooms:
                    ws.merge_cells(
                        start_row=slot_start_row, start_column=5,
                        end_row=slot_start_row + k - 1, end_column=5,
                    )
                    _apply_border_range(ws, slot_start_row, 5, slot_start_row + k - 1, 5)
            curr_row += k


def _write_faculty_workload_sheet(ws_wl, faculty_rows, is_finalterm=None):
    is_final = bool(is_finalterm)
    term_lbl = "FINAL TERM" if is_final else "MIDTERM"
    role_labels = {
        "regular": "Regular",
        "ecr": "ECR Relief",
        "ecm": "ECM (Own Paper Only)",
        "ecl": "ECL (Own Only)",
        "chairman": "Chairman/HOD",
        "senior": "Most Senior",
        "visiting": "Visiting",
        "no_duty": "No Duty",
    }

    ncols_wl = 8
    for idx, (text, font, h) in enumerate([
        ("INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", TITLE_FONT, 24),
        ("DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", SUB_FONT, 20),
        (f"{term_lbl} FACULTY INVIGILATION WORKLOAD SUMMARY (FALL 2026)", VERSION_FONT, 18),
    ], start=1):
        ws_wl.row_dimensions[idx].height = h
        ws_wl.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=ncols_wl)
        c = ws_wl.cell(row=idx, column=1, value=text)
        c.font = font
        c.alignment = CENTER_ALIGN

    wl_headers = ["#", "Faculty Member", "Role", "Assigned Courses", "Extra Duties", "Own Subject", "ECR Rot.", "Total"]
    ws_wl.row_dimensions[4].height = 28
    for j, hdr in enumerate(wl_headers, start=1):
        c = ws_wl.cell(row=4, column=j, value=hdr)
        c.font = HEADER_FONT
        c.fill = HEADER_FILL
        c.alignment = CENTER_ALIGN
        c.border = CELL_BORDER
    for j, w in enumerate([6, 30, 18, 44, 14, 14, 12, 12], start=1):
        ws_wl.column_dimensions[get_column_letter(j)].width = w

    sorted_faculty = sorted(
        faculty_rows or [],
        key=lambda m: (
            1 if m.get("is_no_duty") else 0,
            -(m.get("total_duties") or 0),
            (m.get("name") or "").lower(),
        ),
    )
    curr = 5
    for idx, m in enumerate(sorted_faculty, start=1):
        ws_wl.row_dimensions[curr].height = 22
        vals = [
            idx,
            m.get("name", ""),
            role_labels.get(m.get("faculty_role", "regular"), m.get("faculty_role", "Regular")),
            ", ".join(m.get("courses") or []) or "-",
            m.get("extra_duties") or 0,
            m.get("own_subject_duties") or 0,
            m.get("ecr_rotation_duties") or 0,
            m.get("total_duties") or 0,
        ]
        for ci, val in enumerate(vals, start=1):
            cell = ws_wl.cell(row=curr, column=ci, value=val)
            cell.font = DATA_BOLD_FONT if ci in (2, 8) else DATA_FONT
            cell.alignment = LEFT_ALIGN if ci in (2, 3, 4) else CENTER_ALIGN
            cell.border = CELL_BORDER
        curr += 1

    # Totals row
    ws_wl.row_dimensions[curr].height = 24
    ws_wl.merge_cells(start_row=curr, start_column=1, end_row=curr, end_column=4)
    tc = ws_wl.cell(row=curr, column=1, value="TOTAL")
    tc.font = DATE_BANNER_FONT
    tc.fill = DATE_BANNER_FILL
    tc.alignment = CENTER_ALIGN
    for ci, tot_val in zip(
        [5, 6, 7, 8],
        [
            sum(m.get("extra_duties") or 0 for m in sorted_faculty),
            sum(m.get("own_subject_duties") or 0 for m in sorted_faculty),
            sum(m.get("ecr_rotation_duties") or 0 for m in sorted_faculty),
            sum(m.get("total_duties") or 0 for m in sorted_faculty),
        ],
    ):
        cell = ws_wl.cell(row=curr, column=ci, value=tot_val)
        cell.font = DATE_BANNER_FONT
        cell.fill = DATE_BANNER_FILL
        cell.alignment = CENTER_ALIGN
    _apply_border_range(ws_wl, curr, 1, curr, ncols_wl, CELL_BORDER)


def _write_ecr_rotation_sheet(ws_ecr, ecr_schedule, is_finalterm=None):
    is_final = bool(is_finalterm)
    term_lbl = "FINAL TERM" if is_final else "MIDTERM"
    ncols_ecr = 4
    for idx, (text, font, h) in enumerate([
        ("INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", TITLE_FONT, 24),
        ("DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", SUB_FONT, 20),
        (f"{term_lbl} ECR SHIFT ROTATION SCHEDULE (FALL 2026)", VERSION_FONT, 18),
    ], start=1):
        ws_ecr.row_dimensions[idx].height = h
        ws_ecr.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=ncols_ecr)
        c = ws_ecr.cell(row=idx, column=1, value=text)
        c.font = font
        c.alignment = CENTER_ALIGN

    ecr_headers = ["Date & Day", "Morning Shift ECR & Slots", "Evening Shift ECR & Slots", "Station"]
    ws_ecr.row_dimensions[4].height = 28
    for j, hdr in enumerate(ecr_headers, start=1):
        c = ws_ecr.cell(row=4, column=j, value=hdr)
        c.font = HEADER_FONT
        c.fill = HEADER_FILL
        c.alignment = CENTER_ALIGN
        c.border = CELL_BORDER
    for j, w in enumerate([26, 48, 48, 16], start=1):
        ws_ecr.column_dimensions[get_column_letter(j)].width = w

    erow = 5
    for day in ecr_schedule or []:
        ws_ecr.row_dimensions[erow].height = 30
        m_slots = [_format_time_range_12(s.split("(", 1)[-1].rstrip(")")) if "(" in s else s for s in (day.get("morning_slots") or [])]
        e_slots = [_format_time_range_12(s.split("(", 1)[-1].rstrip(")")) if "(" in s else s for s in (day.get("evening_slots") or [])]
        m_str = f"{day.get('morning_ecr') or '-'}\nSlots: {', '.join(m_slots) if m_slots else 'None'}"
        e_str = f"{day.get('evening_ecr') or '-'}\nSlots: {', '.join(e_slots) if e_slots else 'None'}"
        for ci, val in enumerate([_fmt_date(day.get("date", "")), m_str, e_str, day.get("relief_room") or "Room 26"], start=1):
            c = ws_ecr.cell(row=erow, column=ci, value=val)
            c.font = DATA_BOLD_FONT if ci == 1 else DATA_FONT
            c.alignment = LEFT_ALIGN if ci in (1, 2, 3) else CENTER_ALIGN
            c.border = CELL_BORDER
        erow += 1


def faculty_schedules_xlsx(faculty_rows, duties, ecr_schedule, room_papers_map=None, is_finalterm=None):
    """Excel workbook containing individual schedule blocks for every faculty member."""
    is_final = len(ecr_schedule or []) >= 10 if is_finalterm is None else bool(is_finalterm)
    term_lbl = "FINAL TERM" if is_final else "MIDTERM"
    role_labels = {
        "regular": "Regular Faculty",
        "ecr": "ECR Relief Staff",
        "ecm": "ECM (Own Paper Only)",
        "ecl": "ECL (Own Exams Only)",
        "chairman": "Chairman / HOD",
        "senior": "Most Senior Faculty",
        "visiting": "Visiting Faculty",
        "no_duty": "No-Duty Role",
    }
    duty_type_labels = {
        "own_subject": "Own Subject",
        "extra": "Extra Duty",
        "ecr_rotation": "ECR Relief",
    }

    duties_by_teacher = defaultdict(list)
    for d in duties or []:
        key = re.sub(r"\s+", " ", (d.get("instructor") or "").strip()).lower()
        if key:
            duties_by_teacher[key].append(d)

    ecr_shifts_by_teacher = defaultdict(list)
    for day in ecr_schedule or []:
        date_str = day.get("date", "")
        if day.get("morning_ecr") and day["morning_ecr"] != "-":
            key = re.sub(r"\s+", " ", day["morning_ecr"].strip()).lower()
            ecr_shifts_by_teacher[key].append({
                "date": date_str, "shift": "Morning Shift",
                "slots": day.get("morning_slots") or [], "station": day.get("relief_room") or "Room 26",
            })
        if day.get("evening_ecr") and day["evening_ecr"] != "-":
            key = re.sub(r"\s+", " ", day["evening_ecr"].strip()).lower()
            ecr_shifts_by_teacher[key].append({
                "date": date_str, "shift": "Evening Shift",
                "slots": day.get("evening_slots") or [], "station": day.get("relief_room") or "Room 26",
            })

    wb = Workbook()
    ws = wb.active
    ws.title = "Faculty Duty Schedules"
    ncols = 5

    for idx, (text, font, h) in enumerate([
        ("INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD", TITLE_FONT, 24),
        ("DEPARTMENT OF COMPUTER SCIENCE & INFORMATION TECHNOLOGY", SUB_FONT, 20),
        (f"{term_lbl} INDIVIDUAL FACULTY INVIGILATION SCHEDULES (FALL 2026)", VERSION_FONT, 18),
    ], start=1):
        ws.row_dimensions[idx].height = h
        ws.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=ncols)
        c = ws.cell(row=idx, column=1, value=text)
        c.font = font
        c.alignment = CENTER_ALIGN

    for j, w in enumerate([26, 28, 18, 18, 52], start=1):
        ws.column_dimensions[get_column_letter(j)].width = w

    curr = 5
    sorted_faculty = sorted(faculty_rows or [], key=lambda m: (m.get("name") or "").lower())
    for member in sorted_faculty:
        name = member.get("name", "")
        norm_key = re.sub(r"\s+", " ", name.strip()).lower()
        t_duties = sorted(
            duties_by_teacher.get(norm_key, []),
            key=lambda d: (d.get("slot_date", ""), d.get("slot_start_time", ""), d.get("room_name", "")),
        )
        t_ecr_shifts = sorted(
            ecr_shifts_by_teacher.get(norm_key, []),
            key=lambda s: (s.get("date", ""), 0 if "Morning" in s.get("shift", "") else 1),
        )
        role_lbl = role_labels.get(member.get("faculty_role", "regular"), "Faculty")
        own_cnt = member.get("own_subject_duties") or 0
        extra_cnt = member.get("extra_duties") or 0
        ecr_cnt = member.get("ecr_rotation_duties") or 0
        tot_cnt = member.get("total_duties") or 0
        shift_note = f", {len(t_ecr_shifts)} ECR Shifts" if t_ecr_shifts else ""
        summary_str = f"Duties: {tot_cnt} (Own: {own_cnt}, Extra: {extra_cnt}" + (f", Relief: {ecr_cnt}" if ecr_cnt else "") + f"{shift_note})"

        # Dark faculty block header banner
        ws.row_dimensions[curr].height = 24
        ws.merge_cells(start_row=curr, start_column=1, end_row=curr, end_column=3)
        ws.merge_cells(start_row=curr, start_column=4, end_row=curr, end_column=5)
        hc1 = ws.cell(row=curr, column=1, value=f"{name} [{role_lbl}]")
        hc1.font = DATE_BANNER_FONT
        hc1.fill = DATE_BANNER_FILL
        hc1.alignment = LEFT_ALIGN
        hc2 = ws.cell(row=curr, column=4, value=summary_str)
        hc2.font = DATE_BANNER_FONT
        hc2.fill = DATE_BANNER_FILL
        hc2.alignment = RIGHT_ALIGN
        for ci in range(1, ncols + 1):
            ws.cell(row=curr, column=ci).fill = DATE_BANNER_FILL
            ws.cell(row=curr, column=ci).border = CELL_BORDER
        curr += 1

        courses_str = ", ".join(member.get("courses") or [])
        if courses_str:
            ws.row_dimensions[curr].height = 20
            ws.merge_cells(start_row=curr, start_column=1, end_row=curr, end_column=ncols)
            sc = ws.cell(row=curr, column=1, value=f"Assigned Courses: {courses_str}")
            sc.font = Font(name="Times New Roman", size=9.5, italic=True, color="0B3B2C")
            sc.fill = SLOT_SEP_FILL
            sc.alignment = LEFT_ALIGN
            _apply_border_range(ws, curr, 1, curr, ncols, CELL_BORDER)
            curr += 1

        rows_data = []
        for d in t_duties:
            s_date = d.get("slot_date", "")
            s_start = d.get("slot_start_time", "")
            s_end = d.get("slot_end_time", "")
            dtype = d.get("duty_type", "extra")
            papers_txt = room_papers_map.get((d.get("slot_id", ""), d.get("room_id", "")), "-") if room_papers_map else "-"
            rows_data.append({
                "sort_key": (s_date, s_start, d.get("room_name", "")),
                "date": _fmt_date(s_date),
                "time": _format_time_range_12(s_start, s_end) or "-",
                "room": d.get("room_name") or d.get("room_id") or "-",
                "type": duty_type_labels.get(dtype, dtype.replace("_", " ").title()),
                "detail": papers_txt or "-",
            })
        for es in t_ecr_shifts:
            shift_slots = [_format_time_range_12(s.split("(", 1)[-1].rstrip(")")) if "(" in s else s for s in (es.get("slots") or [])]
            rows_data.append({
                "sort_key": (es["date"], "00:00" if "Morning" in es["shift"] else "12:00", "ECR"),
                "date": _fmt_date(es["date"]),
                "time": f"{es['shift']} ({', '.join(shift_slots) if shift_slots else '-'})",
                "room": f"ECR ({es.get('station', 'Room 26')})",
                "type": "ECR Incharge",
                "detail": "Exam Control Room Shift Incharge",
            })
        rows_data.sort(key=lambda x: x["sort_key"])

        if rows_data:
            ws.row_dimensions[curr].height = 20
            for ci, hdr in enumerate(["Date & Day", "Time Slot", "Room / Lab", "Duty Type", "Paper(s) / Details"], start=1):
                c = ws.cell(row=curr, column=ci, value=hdr)
                c.font = DATA_BOLD_FONT
                c.fill = PatternFill("solid", fgColor="F1F5F9")
                c.alignment = CENTER_ALIGN
                c.border = CELL_BORDER
            curr += 1
            for rd in rows_data:
                ws.row_dimensions[curr].height = 22
                for ci, val in enumerate([rd["date"], rd["time"], rd["room"], rd["type"], rd["detail"]], start=1):
                    c = ws.cell(row=curr, column=ci, value=val)
                    c.font = DATA_FONT
                    c.alignment = LEFT_ALIGN if ci in (1, 5) else CENTER_ALIGN
                    c.border = CELL_BORDER
                curr += 1
        else:
            ws.row_dimensions[curr].height = 20
            ws.merge_cells(start_row=curr, start_column=1, end_row=curr, end_column=ncols)
            ec = ws.cell(row=curr, column=1, value="No invigilation duties assigned.")
            ec.font = DATA_FONT
            ec.alignment = CENTER_ALIGN
            _apply_border_range(ws, curr, 1, curr, ncols, CELL_BORDER)
            curr += 1

        ws.row_dimensions[curr].height = 10
        curr += 1

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


