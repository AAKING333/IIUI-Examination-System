# Backend changes requested by the 26-11-2026 UI meeting

Prepared for the backend owner. The UI side of these items has been implemented or
prepared in the frontend; the list below is what the API must also accept or expose.
No backend code has been changed.

## 1. Time slot generation

1. **Long break up to 4 hours** — the UI now allows a long break of 30 to 240 minutes
   (previously 30 to 120). The backend currently rejects anything above 120 minutes.
   - `backend/app/routers/time_slots.py` (generate endpoint and preset update) must
     accept `long_break_minutes` up to `240`.
   - `backend/presets_config.json` validation and the stored preset values must follow
     the same limit.
2. **Minimum exam days** — the UI now requires at least 6 exam days for a custom
   generation range, matching the existing midterm preset minimum. The generate
   endpoint should enforce the same minimum so direct API calls cannot bypass it.
3. **Terminal lab week and 3 sessions** — the meeting note asks for terminal labs to
   start one week before the written papers and to run 3 sessions per day. The
   terminal preset currently defines 2 sessions and `separate_days` lab handling.
   This requires a preset/rule change on the backend before the UI can offer it.
   The UI has not been changed for this item.

## 2. UMC discipline

4. **Student sign-on with remarks** — the report currently stores an invigilator
   digital signature, a student statement and invigilator remarks. It has no student
   signature/acknowledgement field. To display it in the UI it must be added to:
   - the UMC report schema (`backend/app/schemas/umc.py`),
   - the SQLite table (`umc_reports`) and create/update routes.

   The UI will only add the field after the API accepts and returns it.

## 3. Datesheet exports (PDF and Excel)

The web datesheet now shows a wide coloured "Morning Session / Evening Session · time"
band, but the exported files are generated in `backend/exports.py` and still use the old
separators: Excel uses an unlabelled 10px mint row, and the PDF has no session separator
at all. The day banner is pale mint in the PDF, so it is hard to see. Both exports need
the following.

**Excel (`datesheet_xlsx`)**

- Day banner: keep the dark green fill (`14532D`), white bold 12pt text, row height 30,
  full 7-column merge, and add a 1.5pt black top/bottom border so the day break is
  visible when printed in greyscale.
- Session separator: replace the 10px mint row with a labelled band.
  - Row height 24–26, merged A:G.
  - Morning: fill `FEF3C7`, text `92400E`. Evening: fill `EDE9FE`, text `5B21B6`.
  - Text: `MORNING SESSION · 08:30 AM – 10:00 AM` (same 12-hour format as the web),
    bold 10pt, left aligned, indent 1.
  - Add 1.5pt top border in the matching session colour.
  - Insert one band before every session except the first session of each day,
    matching the web datesheet.
- Keep the existing session merges and totals unchanged.

**PDF (`datesheet_pdf`)**

- Day banner: change `banner_style` from pale mint to dark green fill `(11, 59, 44)`
  with white bold 9.5pt text, 7mm row height, full 7-column width.
- Session band before each non-first session of a day:
  - 6mm high full-width row, colspan 7.
  - Morning: fill `(254, 243, 199)`, text `(146, 64, 14)`. Evening: fill
    `(237, 233, 254)`, text `(91, 33, 182)`.
  - Text: `MORNING SESSION · 08:30 AM – 10:00 AM`, bold 7.5pt.
  - Keep the band on the same page as its session rows (no orphan band at a page end).

## 4. Explicitly deferred

- Visiting faculty duty counts based on the number of sections taught: to be designed
  later, not part of this UI pass.

## 5. No backend work needed for

- Roll number slip preview from the seating plan (existing `GET /api/roll-slip/{roll_no}`).
- On-screen datesheet session bands, seating headings, batch display, seat tooltips,
  student search/filter, real-time form validation and accessibility display options.
  These are frontend-only. (The exported PDF/Excel separators are backend work and are
  covered in section 3.)