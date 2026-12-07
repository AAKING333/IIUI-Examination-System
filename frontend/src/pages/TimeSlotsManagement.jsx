import React, { useState, useMemo, useEffect, useRef } from 'react';
import Modal from '../components/Modal.jsx';
import DatePicker from '../components/DatePicker.jsx';
import NumberInput from '../components/NumberInput.jsx';
import { masterDataService } from '../services/index.js';
import { extractErrorMessage } from '../services/apiClient.js';
import { formatTime12, formatTimeRange12, formatSlotTime, formatDateAndSlotTime } from '../utils/timeFormat.js';
import {
  formatLongDate,
  getTodayISO,
  isValidISODate,
  parseISODate,
  toISODate,
} from '../utils/date.js';

const MIN_EXAM_DAYS = 6;
const MAX_EXAM_DAYS = 18;
const LUNCH_START_MIN = 13 * 60;
const LUNCH_END_MIN = 14 * 60;
const MIN_LONG_BREAK_MINUTES = 30;
const MAX_LONG_BREAK_MINUTES = 240;
const MAX_SESSION_BREAK_MINUTES = 60;
const PRESET_LAST_END_MIN = { terminal: 16 * 60 + 45, lab: 17 * 60 };
const DURATION_OPTIONS = [
  { minutes: 60, label: '1 hour' },
  { minutes: 75, label: '1 hr 15 min' },
  { minutes: 90, label: '1 hr 30 min' },
  { minutes: 105, label: '1 hr 45 min' },
  { minutes: 120, label: '2 hours' },
  { minutes: 150, label: '2 hr 30 min' },
  { minutes: 180, label: '3 hours' },
];

const minutesFromTime = (value) => {
  if (!value || !value.includes(':')) return 0;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

const timeFromMinutes = (value) => {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, value));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
};

/**
 * Morning slot: 8:00 AM (08:00) to 1:00 PM (13:00)
 * Evening slot: 2:00 PM (14:00) to 7:00 PM (19:00), or start >= 13:00
 */
export const getSlotPeriod = (timeStr) => {
  const mins = minutesFromTime(timeStr);
  return mins < 13 * 60 ? 'morning' : 'evening';
};

/** Automatically labels sessions as Morning 1, Morning 2, Evening 1, Evening 2 based on start times */
export const autoLabelSessions = (sessions) => {
  const morningList = [];
  const eveningList = [];
  sessions.forEach((s) => {
    if (getSlotPeriod(s.start_time) === 'morning') {
      morningList.push(s);
    } else {
      eveningList.push(s);
    }
  });

  let mIdx = 0;
  let eIdx = 0;
  return sessions.map((s) => {
    const period = getSlotPeriod(s.start_time);
    if (period === 'morning') {
      mIdx++;
      const label = morningList.length > 1 ? `Morning ${mIdx}` : 'Morning';
      return { ...s, label };
    } else {
      eIdx++;
      const label = eveningList.length > 1 ? `Evening ${eIdx}` : 'Evening';
      return { ...s, label };
    }
  });
};

const findFirstEveningIndex = (sessions) => {
  return (sessions || []).findIndex((s) => getSlotPeriod(s.start_time) === 'evening');
};

/** Keep the morning sessions fixed and re-time the evening sessions so the long break matches. */
const applyLongBreak = (sessions, breakMinutes) => {
  const split = findFirstEveningIndex(sessions);
  if (split <= 0 || !sessions || sessions.length <= split) return sessions;
  const gap = minutesFromTime(sessions[split].start_time) - minutesFromTime(sessions[split - 1].end_time);
  const delta = Number(breakMinutes) - gap;
  if (!delta) return sessions;
  return sessions.map((session, index) => (
    index < split
      ? session
      : {
          ...session,
          start_time: timeFromMinutes(minutesFromTime(session.start_time) + delta),
          end_time: timeFromMinutes(minutesFromTime(session.end_time) + delta),
        }
  ));
};

const longBreakLabel = (minutes) => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours && rest) return `${hours} hr ${rest} min`;
  if (hours) return `${hours} hr${hours > 1 ? 's' : ''}`;
  return `${rest} min`;
};

const presetBreakSummary = (template) => {
  const sessions = template?.sessions || [];
  const split = findFirstEveningIndex(sessions);
  if (split <= 0 || !sessions[split] || !sessions[split - 1]) return null;
  const minutes = Number(template?.long_break_minutes) || 0;
  return `${longBreakLabel(minutes)} · ${formatTime12(sessions[split - 1].end_time)} – ${formatTime12(sessions[split].start_time)}`;
};

/** Last scheduled exam day when counting `days` non-weekend, non-holiday dates from `startISO`. */
const computeExamEndISO = (startISO, days, holidays = []) => {
  if (!isValidISODate(startISO)) return '';
  const total = Math.max(1, Number(days) || 1);
  const skip = new Set(holidays);
  const cursor = parseISODate(startISO);
  if (!cursor) return '';
  let counted = 0;
  for (let guard = 0; guard < 400; guard += 1) {
    const iso = toISODate(cursor);
    const dow = cursor.getDay();
    if (dow !== 0 && dow !== 6 && !skip.has(iso)) {
      counted += 1;
      if (counted >= total) return iso;
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return '';
};

export default function TimeSlotsManagement({ slots = [], onRefresh, showBanner, openGeneratorSignal = 0, onReturnToDashboard }) {
  const todayISO = getTodayISO();

  // Auto-generate modal state
  const [isAutoModalOpen, setIsAutoModalOpen] = useState(false);
  const [generateMode, setGenerateMode] = useState('preset'); // 'preset' | 'custom'
  const [autoForm, setAutoForm] = useState(() => {
    const start = getTodayISO();
    return {
      from_date: start,
      exam_days: 8,
      start_time: '08:30',
      end_time: '17:40',
      duration_minutes: 90,
      break_minutes: 15,
      sessions_per_day: 4,
      long_break_minutes: 120,
      skip_weekends: true,
      replace_existing: true,
    };
  });

  // Single Slot Add / Edit modal state
  const [isSingleModalOpen, setIsSingleModalOpen] = useState(false);
  const [editingSlot, setEditingSlot] = useState(null);
  const [singleFormData, setSingleFormData] = useState(() => ({
    date: getTodayISO(),
    start_time: '08:45',
    end_time: '10:15',
    label: 'Morning 1',
    slot_type: 'written',
  }));
  const [presetDate, setPresetDate] = useState(() => getTodayISO());
  const [studyHolidays, setStudyHolidays] = useState([]);
  const [holidayDraft, setHolidayDraft] = useState('');
  const [shareBoundaryDay, setShareBoundaryDay] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState('midterm'); // 'midterm' | 'terminal'
  const [labMode, setLabMode] = useState('separate_days'); // 'separate_days' | 'separate_dates' | 'concurrent'
  const [fixLabDays, setFixLabDays] = useState(true);
  const [labDaysCount, setLabDaysCount] = useState(2);
  const [labFromDate, setLabFromDate] = useState(() => getTodayISO());
  const [labExamDays, setLabExamDays] = useState(4);
  const [labStartTime, setLabStartTime] = useState('08:45');
  const [labDurationMinutes, setLabDurationMinutes] = useState(150);
  const [labBreakMinutes, setLabBreakMinutes] = useState(15);
  const [labSessionsPerDay, setLabSessionsPerDay] = useState(3);
  const [labLongBreakMinutes, setLabLongBreakMinutes] = useState(30);
  const [labSkipWeekends, setLabSkipWeekends] = useState(true);
  const [showAdvancedLabTimings, setShowAdvancedLabTimings] = useState(false);
  const [slotView, setSlotView] = useState('theory'); // 'theory' | 'lab'

  // Opened from the dashboard / datesheet "unscheduled papers" modal: jump straight into the custom generator
  const cameFromDashboardRef = useRef(false);
  useEffect(() => {
    if (openGeneratorSignal > 0) {
      cameFromDashboardRef.current = true;
      setGenerateMode('custom');
      setIsAutoModalOpen(true);
    }
  }, [openGeneratorSignal]);

  const maybeReturnToDashboard = () => {
    if (!cameFromDashboardRef.current) return;
    cameFromDashboardRef.current = false;
    onReturnToDashboard?.();
  };

  // Editable Preset Templates
  const [presetTemplates, setPresetTemplates] = useState({
    midterm: {
      name: 'Midterm Examination',
      days: 8,
      long_break_minutes: 120,
      sessions: [
        { start_time: '08:45', end_time: '10:15', label: 'Morning 1', slot_type: 'written' },
        { start_time: '10:30', end_time: '12:00', label: 'Morning 2', slot_type: 'written' },
        { start_time: '14:00', end_time: '15:30', label: 'Evening 1', slot_type: 'written' },
        { start_time: '15:45', end_time: '17:15', label: 'Evening 2', slot_type: 'written' },
      ],
    },
    terminal: {
      name: 'Terminal Examination',
      days: 18,
      long_break_minutes: 180,
      sessions: [
        { start_time: '08:45', end_time: '11:15', label: 'Morning', slot_type: 'written' },
        { start_time: '14:15', end_time: '16:45', label: 'Evening', slot_type: 'written' },
      ],
    },
    lab: {
      name: 'Practical Lab Examination',
      days: 4,
      long_break_minutes: 30,
      sessions: [
        { start_time: '08:45', end_time: '11:15', label: 'Lab Morning 1', slot_type: 'lab' },
        { start_time: '11:30', end_time: '14:00', label: 'Lab Morning 2', slot_type: 'lab' },
        { start_time: '14:30', end_time: '17:00', label: 'Lab Evening', slot_type: 'lab' },
      ],
    },
  });

  const [editingPresetKey, setEditingPresetKey] = useState(null); // 'midterm' | 'terminal' | 'lab' | null
  const [presetEditForm, setPresetEditForm] = useState(null);

  useEffect(() => {
    masterDataService.getPresetTemplates()
      .then((data) => {
        if (data && data.midterm && data.terminal) {
          const normalize = (key, fallback) => {
            const tpl = data[key] || fallback;
            const storedBreak = Number(tpl?.long_break_minutes);
            const breakMinutes = Number.isFinite(storedBreak) && storedBreak >= MIN_LONG_BREAK_MINUTES && storedBreak <= MAX_LONG_BREAK_MINUTES
              ? storedBreak
              : (fallback?.long_break_minutes || 120);
            const sessions = (tpl?.sessions || fallback?.sessions || []).map((session) => ({ ...session }));
            return {
              ...tpl,
              long_break_minutes: breakMinutes,
              sessions: applyLongBreak(sessions, breakMinutes),
            };
          };
          setPresetTemplates((prev) => ({
            midterm: normalize('midterm', prev.midterm),
            terminal: normalize('terminal', prev.terminal),
            lab: normalize('lab', prev.lab),
          }));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch('/api/time-slots/lab-mode')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.lab_mode) {
          setLabMode(data.lab_mode);
          setFixLabDays(data.lab_mode === 'separate_days');
        }
        if (data?.lab_days_count) {
          setLabDaysCount(Math.min(3, Math.max(1, Number(data.lab_days_count) || 2)));
        }
      })
      .catch(() => {});
  }, []);

  const labPresetDays = Number(presetTemplates.lab?.days) || 4;
  const theoryPresetDays = Number(presetTemplates[selectedPreset]?.days) || (selectedPreset === 'midterm' ? 8 : 18);
  const labEndISO = useMemo(
    () => computeExamEndISO(labFromDate, labPresetDays, studyHolidays),
    [labFromDate, labPresetDays, studyHolidays]
  );
  const theoryEndISO = useMemo(
    () => computeExamEndISO(presetDate, theoryPresetDays, studyHolidays),
    [presetDate, theoryPresetDays, studyHolidays]
  );
  const holidayBounds = useMemo(() => {
    const starts = [labFromDate, presetDate].filter(isValidISODate).sort();
    const ends = [labEndISO, theoryEndISO].filter(Boolean).sort();
    return { min: starts[0] || getTodayISO(), max: ends[ends.length - 1] || '' };
  }, [labFromDate, presetDate, labEndISO, theoryEndISO]);

  useEffect(() => {
    if (!shareBoundaryDay || !labEndISO) return;
    setPresetDate((current) => (current === labEndISO ? current : labEndISO));
  }, [shareBoundaryDay, labEndISO]);

  useEffect(() => {
    if (!studyHolidays.length) return;
    const kept = studyHolidays.filter(
      (date) => date >= holidayBounds.min && (!holidayBounds.max || date <= holidayBounds.max)
    );
    if (kept.length !== studyHolidays.length) {
      setStudyHolidays(kept);
      setHolidayDraft('');
      showBanner?.(
        `Validation Error: Removed ${studyHolidays.length - kept.length} holiday date(s) outside the exam period.`,
        'danger'
      );
    }
  }, [holidayBounds.min, holidayBounds.max, studyHolidays]);

  const handleOpenPresetEditor = (presetKey, e) => {
    e?.stopPropagation();
    const current = presetTemplates[presetKey];
    if (!current) return;
    setEditingPresetKey(presetKey);
    setPresetEditForm({
      name: current.name || (presetKey === 'midterm' ? 'Midterm Examination' : 'Terminal Examination'),
      days: current.days || (presetKey === 'midterm' ? 8 : 18),
      long_break_minutes: Number(current.long_break_minutes) || 120,
      sessions: (current.sessions || []).map((s) => ({ ...s })),
    });
  };

  const handleSavePresetEdit = async () => {
    if (!editingPresetKey || !presetEditForm) return;
    const days = Number(presetEditForm.days);
    if (isNaN(days) || days <= 0) {
      showBanner?.('Validation Error: Total days must be a positive integer.', 'danger');
      return;
    }
    if (editingPresetKey === 'midterm' && (days < 6 || days > 9)) {
      showBanner?.(`Validation Error: Midterm exam days threshold must be between 6 and 9 days. (Provided: ${days} days)`, 'danger');
      return;
    }
    if (editingPresetKey === 'terminal' && (days < 7 || days > 18)) {
      showBanner?.(`Validation Error: Terminal/Final exam days threshold cannot exceed 18 days (must be between 7 and 18 days). (Provided: ${days} days)`, 'danger');
      return;
    }
    if (editingPresetKey === 'lab' && (days < 3 || days > 5)) {
      showBanner?.(`Validation Error: Lab exam days must be between 3 and 5 days. (Provided: ${days} days)`, 'danger');
      return;
    }
    if (days > 18) {
      showBanner?.(`Validation Error: Exam duration cannot exceed the maximum threshold of 18 days. (Provided: ${days} days)`, 'danger');
      return;
    }
    if (!presetEditForm.sessions || presetEditForm.sessions.length === 0) {
      showBanner?.('Validation Error: At least one daily examination session is required.', 'danger');
      return;
    }
    const breakMinutes = Number(presetEditForm.long_break_minutes);
    if (!Number.isFinite(breakMinutes) || breakMinutes < MIN_LONG_BREAK_MINUTES || breakMinutes > MAX_LONG_BREAK_MINUTES) {
      showBanner?.('Validation Error: The long break must be between 30 minutes and 4 hours.', 'danger');
      return;
    }
    let previousEnd = -1;
    for (let idx = 0; idx < presetEditForm.sessions.length; idx++) {
      const session = presetEditForm.sessions[idx];
      const start = minutesFromTime(session.start_time);
      const end = minutesFromTime(session.end_time);
      if (!session.start_time || !session.end_time || end <= start) {
        showBanner?.(`Validation Error: Session ${idx + 1} end time must be after its start time.`, 'danger');
        return;
      }
      if (start < previousEnd) {
        showBanner?.(`Validation Error: Session ${idx + 1} (${session.start_time}) overlaps the session before it.`, 'danger');
        return;
      }
      if (start < 8 * 60 + 30) {
        showBanner?.(`Validation Error: Session ${idx + 1} (${session.start_time}) starts before 08:30 AM. Daily sessions cannot start before 08:30 AM.`, 'danger');
        return;
      }
      if (end > 19 * 60 + 10) {
        showBanner?.(`Validation Error: Session ${idx + 1} (${session.end_time}) ends after 07:10 PM. Daily sessions cannot end after 07:10 PM.`, 'danger');
        return;
      }
      const presetLastEnd = PRESET_LAST_END_MIN[editingPresetKey];
      if (presetLastEnd && end > presetLastEnd) {
        showBanner?.(
          `Validation Error: ${editingPresetKey === 'terminal' ? 'Terminal theory' : 'Lab'} sessions must end by ${formatTime12(timeFromMinutes(presetLastEnd))}. Session ${idx + 1} ends at ${formatTime12(session.end_time)}.`,
          'danger'
        );
        return;
      }
      if (start < LUNCH_END_MIN && end > LUNCH_START_MIN) {
        showBanner?.(`Validation Error: Session ${idx + 1} (${session.start_time}–${session.end_time}) falls in the 1:00 PM – 2:00 PM lunch break.`, 'danger');
        return;
      }
      previousEnd = end;
    }

    const appliedSessions = applyLongBreak(presetEditForm.sessions, breakMinutes);
    const lunchClash = editingPresetKey === 'lab'
      ? null
      : appliedSessions.find((session) => {
          const start = minutesFromTime(session.start_time);
          const end = minutesFromTime(session.end_time);
          return start < LUNCH_END_MIN && end > LUNCH_START_MIN;
        });
    if (lunchClash) {
      showBanner?.(`Validation Error: With a ${breakMinutes}-minute long break, session ${lunchClash.start_time}–${lunchClash.end_time} falls in the 1:00 PM – 2:00 PM lunch break.`, 'danger');
      return;
    }
    const presetLastEnd = PRESET_LAST_END_MIN[editingPresetKey];
    const lateSession = presetLastEnd
      ? appliedSessions.find((session) => minutesFromTime(session.end_time) > presetLastEnd)
      : null;
    if (lateSession) {
      showBanner?.(
        `Validation Error: With a ${breakMinutes}-minute long break, the last session ends at ${formatTime12(lateSession.end_time)}. ${editingPresetKey === 'terminal' ? 'Terminal theory sessions must end by 04:45 PM.' : 'Lab sessions must end by 05:00 PM.'}`,
        'danger'
      );
      return;
    }

    const updated = {
      ...presetTemplates,
      [editingPresetKey]: {
        ...presetTemplates[editingPresetKey],
        ...presetEditForm,
        days: days,
        long_break_minutes: breakMinutes,
        sessions: appliedSessions,
        friday_sessions: appliedSessions,
      },
    };
    try {
      setIsSubmitting(true);
      await masterDataService.savePresetTemplates(updated);
      setPresetTemplates(updated);
      setEditingPresetKey(null);
      setPresetEditForm(null);
      showBanner?.(`${presetEditForm.name || 'Preset'} updated and saved successfully!`, 'success');
    } catch (err) {
      showBanner?.(`Failed to save preset: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [clearAllConfirm, setClearAllConfirm] = useState(false);
  const [presetConfirm, setPresetConfirm] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const distinctDays = Array.from(new Set(slots.map((s) => s.date))).length;

  // Group slots into one block per examination day, kept separate for theory and labs.
  const slotDayBlocks = useMemo(() => {
    const build = (list) => {
      const dayMap = new Map();
      const sorted = [...list].sort(
        (a, b) =>
          String(a.date || '').localeCompare(String(b.date || '')) ||
          String(a.start_time || '').localeCompare(String(b.start_time || ''))
      );
      sorted.forEach((slot) => {
        const key = slot.date || 'Unscheduled';
        if (!dayMap.has(key)) dayMap.set(key, []);
        dayMap.get(key).push(slot);
      });

      return Array.from(dayMap.entries()).map(([date, daySlots]) => {
        const parsed = parseISODate(date);
        return {
          date,
          slots: daySlots,
          isPast: date < todayISO,
          weekday: parsed
            ? parsed.toLocaleDateString('en-US', { weekday: 'long' })
            : 'Unscheduled',
          dateDisplay: parsed
            ? parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
            : 'No date assigned',
        };
      });
    };

    const theorySlots = slots.filter((slot) => slot.slot_type !== 'lab');
    const labSlots = slots.filter((slot) => slot.slot_type === 'lab');
    return {
      theory: build(theorySlots),
      lab: build(labSlots),
      theoryCount: theorySlots.length,
      labCount: labSlots.length,
    };
  }, [slots, todayISO]);

  // Helper time math
  const timeToMin = (tStr) => {
    if (!tStr) return 0;
    const [h, m] = tStr.split(':').map((v) => parseInt(v, 10) || 0);
    return h * 60 + m;
  };

  const minToTime = (min) => {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };

  // Live calculation preview for auto generation
  const previewCalculation = useMemo(() => {
    try {
      const dStart = parseISODate(autoForm.from_date);
      const examDays = Number(autoForm.exam_days) || 0;

      if (!dStart) {
        return { valid: false, error: 'Validation Error: Please select a valid starting date for the examination.' };
      }
      if (!Number.isFinite(examDays) || examDays < MIN_EXAM_DAYS || examDays > MAX_EXAM_DAYS) {
        return {
          valid: false,
          error: `Validation Error: Number of exam days must be between ${MIN_EXAM_DAYS} and ${MAX_EXAM_DAYS}.`,
        };
      }

      const today = getTodayISO();
      if (autoForm.from_date < today) {
        return {
          valid: false,
          error: `Validation Error: Past dates are locked. Starting date must be ${formatLongDate(today)} or later.`,
        };
      }

      // Derive the end date from the requested number of exam days.
      const dEnd = new Date(dStart);
      let counted = 0;
      while (counted < examDays) {
        const dow = dEnd.getDay();
        if (!(autoForm.skip_weekends && (dow === 0 || dow === 6))) {
          counted += 1;
        }
        if (counted < examDays) {
          dEnd.setDate(dEnd.getDate() + 1);
        }
      }

      const startMin = timeToMin(autoForm.start_time);
      const duration = Number(autoForm.duration_minutes) || 0;
      const breakMin = Number(autoForm.break_minutes) || 0;
      const sessionsPerDay = Number(autoForm.sessions_per_day) || 0;
      const longBreak = Number(autoForm.long_break_minutes) || 0;

      if (startMin < 8 * 60 + 30) {
        return { valid: false, error: 'Validation Error: Daily start time cannot be before 08:30 AM.' };
      }
      if (sessionsPerDay < 1 || sessionsPerDay > 4) {
        return { valid: false, error: 'Validation Error: Daily sessions must be between 1 and 4 (minimum 1, maximum 4).' };
      }
      if (breakMin < 0) {
        return {
          valid: false,
          error: 'Validation Error: Break duration cannot be negative.',
        };
      }
      if (breakMin > MAX_SESSION_BREAK_MINUTES) {
        return {
          valid: false,
          error: `Validation Error: The break between sessions cannot exceed ${MAX_SESSION_BREAK_MINUTES} minutes.`,
        };
      }
      if (duration <= 0) {
        return { valid: false, error: 'Validation Error: Paper duration must be greater than 0.' };
      }
      if (sessionsPerDay >= 2 && (longBreak < MIN_LONG_BREAK_MINUTES || longBreak > MAX_LONG_BREAK_MINUTES)) {
        return { valid: false, error: 'Validation Error: The long break must be between 30 minutes and 4 hours.' };
      }

      const morningCount = Math.ceil(sessionsPerDay / 2);
      const daySlots = [];
      let curr = startMin;

      for (let index = 0; index < sessionsPerDay; index += 1) {
        if (index > 0) {
          curr += index === morningCount ? longBreak : breakMin;
        }
        // Papers cannot run during the 1:00 PM - 2:00 PM lunch break.
        if (curr < LUNCH_END_MIN && curr + duration > LUNCH_START_MIN) {
          curr = LUNCH_END_MIN;
        }
        const slotEnd = curr + duration;
        if (slotEnd > 19 * 60 + 10) {
          return { valid: false, error: 'Validation Error: Daily sessions end after 07:10 PM. Reduce paper duration, sessions, or break.' };
        }
        let label = `Session ${index + 1}`;
        if (sessionsPerDay === 1) {
          label = curr < 13 * 60 ? 'Morning' : 'Evening';
        } else if (sessionsPerDay === 2) {
          label = index === 0 ? 'Morning' : 'Afternoon';
        } else if (sessionsPerDay === 3) {
          if (index === 0) label = 'Morning 1';
          else if (index === 1) label = 'Morning 2';
          else label = 'Afternoon';
        } else if (index === 0) label = 'Morning 1';
        else if (index === 1) label = 'Morning 2';
        else if (index === 2) label = 'Afternoon 1';
        else label = 'Afternoon 2';

        daySlots.push({
          start: minToTime(curr),
          end: minToTime(slotEnd),
          label,
        });
        curr = slotEnd;
      }

      // Count actual exam dates (weekends excluded when skipped)
      let dateCount = 0;
      const sampleDates = [];
      const curDate = new Date(dStart);

      while (curDate <= dEnd) {
        const dayOfWeek = curDate.getDay(); // 0 is Sun, 6 is Sat
        if (!(autoForm.skip_weekends && (dayOfWeek === 0 || dayOfWeek === 6))) {
          dateCount += 1;
          if (sampleDates.length < 5) {
            sampleDates.push(toISODate(curDate));
          }
        }
        curDate.setDate(curDate.getDate() + 1);
      }

      if (dateCount < MIN_EXAM_DAYS) {
        return {
          valid: false,
          error: `Validation Error: A minimum of ${MIN_EXAM_DAYS} exam days is required (this range gives ${dateCount} exam day${dateCount === 1 ? '' : 's'}${
            autoForm.skip_weekends ? ' after skipping weekends' : ''
          }). Extend the To Date to add more days.`,
        };
      }

      return {
        valid: true,
        slotsPerDay: daySlots.length,
        daySlots,
        endTime: daySlots[daySlots.length - 1].end,
        endDate: toISODate(dEnd),
        dateCount,
        sampleDates,
        totalSlots: daySlots.length * dateCount,
      };
    } catch {
      return { valid: false, error: 'Invalid parameters.' };
    }
  }, [autoForm]);

  // Execute Auto Generate
  const handleAutoGenerateSubmit = async (e) => {
    e.preventDefault();
    if (!previewCalculation.valid) {
      showBanner(previewCalculation.error || 'Invalid configuration.', 'danger');
      return;
    }
    if (labMode === 'separate_days' && Number(labDaysCount) > 3) {
      showBanner('Validation Error: Maximum 3 days can be fixed for labs.', 'danger');
      return;
    }
    if (labMode === 'separate_dates') {
      const today = getTodayISO();
      if (!labFromDate || !isValidISODate(labFromDate)) {
        showBanner('Validation Error: Choose a valid Lab Start Date.', 'danger');
        return;
      }
      if (labFromDate < today) {
        showBanner(`Validation Error: Lab Start Date must be ${formatLongDate(today)} or later.`, 'danger');
        return;
      }
      const labDaysNum = Number(labExamDays);
      if (!Number.isFinite(labDaysNum) || labDaysNum < 3 || labDaysNum > 5) {
        showBanner('Validation Error: Lab exam days must be between 3 and 5 days.', 'danger');
        return;
      }
      const labStartMin = timeToMin(labStartTime);
      if (labStartMin < 8 * 60 + 30) {
        showBanner('Validation Error: Lab start time cannot be before 08:30 AM.', 'danger');
        return;
      }
      let labCursor = labStartMin;
      const labMorning = Math.ceil(Number(labSessionsPerDay) / 2);
      for (let i = 0; i < Number(labSessionsPerDay); i += 1) {
        if (i > 0) labCursor += i === labMorning ? Number(labLongBreakMinutes) : Number(labBreakMinutes);
        labCursor += Number(labDurationMinutes);
      }
      if (labCursor > 19 * 60 + 10) {
        showBanner('Validation Error: Lab daily sessions end after 07:10 PM. Reduce lab duration, sessions, or break.', 'danger');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/time-slots/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from_date: autoForm.from_date,
          exam_days: Number(autoForm.exam_days),
          start_time: autoForm.start_time,
          end_time: previewCalculation.endTime,
          duration_minutes: Number(autoForm.duration_minutes),
          break_minutes: Number(autoForm.break_minutes),
          sessions_per_day: Number(autoForm.sessions_per_day),
          long_break_minutes: Number(autoForm.long_break_minutes),
          skip_weekends: autoForm.skip_weekends,
          replace_existing: autoForm.replace_existing,
          lab_mode: labMode,
          lab_days_count: labMode === 'separate_days' ? Number(labDaysCount) : undefined,
          ...(labMode === 'separate_dates' ? {
            lab_from_date: labFromDate,
            lab_exam_days: Number(labExamDays),
            lab_start_time: labStartTime,
            lab_duration_minutes: Number(labDurationMinutes),
            lab_break_minutes: Number(labBreakMinutes),
            lab_sessions_per_day: Number(labSessionsPerDay),
            lab_long_break_minutes: Number(labLongBreakMinutes),
            lab_skip_weekends: labSkipWeekends,
          } : {}),
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractErrorMessage(err, 'Failed to auto-generate slots.'));
      }

      const data = await res.json();
      showBanner(
        `Auto-generation complete: ${data.generated_count} examination slots created across ${previewCalculation.dateCount} days.`,
        'success'
      );
      setIsAutoModalOpen(false);
      onRefresh();
      maybeReturnToDashboard();
    } catch (err) {
      showBanner(`Auto-generation error: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Single Slot Handlers
  const handleOpenAddSingle = () => {
    setEditingSlot(null);
    setSingleFormData({
      date: getTodayISO(),
      start_time: '08:45',
      end_time: '10:15',
      label: 'Morning 1',
      slot_type: 'written',
    });
    setIsSingleModalOpen(true);
  };

  const handleOpenEdit = (slot) => {
    setEditingSlot(slot);
    setSingleFormData({
      date: slot.date,
      start_time: slot.start_time,
      end_time: slot.end_time,
      label: slot.label || '',
      slot_type: slot.slot_type || 'written',
    });
    setIsSingleModalOpen(true);
  };

  const handleRequestPreset = (preset) => {
    const today = getTodayISO();
    if (!presetDate || !isValidISODate(presetDate)) {
      showBanner('Validation Error: Choose a valid start date for the exam preset.', 'danger');
      return;
    }
    if (presetDate < today) {
      showBanner(
        `Validation Error: Past dates are locked. The exam start date must be ${formatLongDate(today)} or later.`,
        'danger'
      );
      return;
    }

    const holidayValues = studyHolidays;
    const invalidHoliday = holidayValues.find((date) => !isValidISODate(date));
    if (invalidHoliday) {
      showBanner(
        `Validation Error: "${invalidHoliday}" is not a valid holiday date.`,
        'danger'
      );
      return;
    }
    const pastHoliday = holidayValues.find((date) => date < today);
    if (pastHoliday) {
      showBanner(
        `Validation Error: Holiday ${formatLongDate(pastHoliday)} has already passed. Only ${formatLongDate(today)} or later dates are allowed.`,
        'danger'
      );
      return;
    }

    const template = presetTemplates[preset];
    const days = Number(template?.days || (preset === 'midterm' ? 8 : 18));
    if (preset === 'midterm' && (days < 6 || days > 9)) {
      showBanner(`Validation Error: Midterm preset days must be between 6 and 9 days (currently configured: ${days} days).`, 'danger');
      return;
    }
    if (preset === 'terminal' && (days < 7 || days > 18)) {
      showBanner(`Validation Error: Terminal preset days cannot exceed 18 days (must be between 7 and 18 days, currently configured: ${days} days).`, 'danger');
      return;
    }
    if (days > 18) {
      showBanner(`Validation Error: Exam duration cannot exceed the maximum allowed threshold of 18 days (currently configured: ${days} days).`, 'danger');
      return;
    }
    if (slots.length > 0) {
      setPresetConfirm(preset);
    } else {
      executePreset(preset);
    }
  };

  const addStudyHoliday = () => {
    if (!holidayDraft || !isValidISODate(holidayDraft)) {
      showBanner('Validation Error: Pick a valid holiday date from the calendar.', 'danger');
      return;
    }
    if (holidayDraft < getTodayISO()) {
      showBanner(`Validation Error: ${formatLongDate(holidayDraft)} has already passed.`, 'danger');
      return;
    }
    const windowLabel = holidayBounds.max
      ? `${formatLongDate(holidayBounds.min)} – ${formatLongDate(holidayBounds.max)}`
      : formatLongDate(holidayBounds.min);
    if (holidayDraft < holidayBounds.min || (holidayBounds.max && holidayDraft > holidayBounds.max)) {
      showBanner(`Validation Error: Holidays must fall inside the exam period (${windowLabel}).`, 'danger');
      return;
    }
    const dow = parseISODate(holidayDraft).getDay();
    if (dow === 0 || dow === 6) {
      showBanner('Validation Error: Weekends are already skipped in both Lab and Theory schedules.', 'danger');
      return;
    }
    setStudyHolidays((current) => (current.includes(holidayDraft) ? current : [...current, holidayDraft].sort()));
    setHolidayDraft('');
  };

  const removeStudyHoliday = (date) => {
    setStudyHolidays((current) => current.filter((entry) => entry !== date));
  };

  const executePreset = async (preset) => {
    const today = getTodayISO();
    const labTemplate = presetTemplates.lab;
    const labPresetDays = Number(labTemplate?.days) || 4;
    if (labPresetDays < 3 || labPresetDays > 5) {
      showBanner('Validation Error: Lab preset days must be between 3 and 5.', 'danger');
      return;
    }
    if (!labFromDate || !isValidISODate(labFromDate)) {
      showBanner('Validation Error: Choose a valid Lab Start Date.', 'danger');
      return;
    }
    if (labFromDate < today) {
      showBanner(`Validation Error: Lab Start Date must be ${formatLongDate(today)} or later.`, 'danger');
      return;
    }
    const theoryStartDate = shareBoundaryDay ? labEndISO : presetDate;
    if (!theoryStartDate || !isValidISODate(theoryStartDate)) {
      showBanner('Validation Error: Choose a valid theory start date.', 'danger');
      return;
    }
    if (theoryStartDate < today) {
      showBanner(`Validation Error: The theory start date must be ${formatLongDate(today)} or later.`, 'danger');
      return;
    }
    const labPresetSessions = (labTemplate?.sessions || []).filter((sess) => sess?.start_time && sess?.end_time);
    const firstLabSession = labPresetSessions[0] || { start_time: '08:45', end_time: '11:15' };
    const firstLabGap = labPresetSessions.length > 1
      ? timeToMin(labPresetSessions[1].start_time) - timeToMin(firstLabSession.end_time)
      : 0;
    const labPayload = {
      lab_mode: 'separate_dates',
      lab_from_date: labFromDate,
      lab_exam_days: labPresetDays,
      lab_start_time: firstLabSession.start_time,
      lab_duration_minutes: Math.max(15, timeToMin(firstLabSession.end_time) - timeToMin(firstLabSession.start_time)),
      lab_break_minutes: firstLabGap > 0 ? firstLabGap : 15,
      lab_sessions_per_day: Math.min(4, Math.max(1, labPresetSessions.length || 3)),
      lab_long_break_minutes: Math.max(30, Number(labTemplate?.long_break_minutes) || 30),
      lab_skip_weekends: true,
    };
    setIsSubmitting(true);
    try {
      const template = presetTemplates[preset];
      const res = await fetch('/api/time-slots/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset,
          from_date: theoryStartDate,
          allow_boundary_overlap: shareBoundaryDay,
          study_holidays: studyHolidays,
          replace_existing: true,
          requested_days: template?.days,
          long_break_minutes: Number(template?.long_break_minutes) || 120,
          custom_sessions: template?.sessions,
          ...labPayload,
        }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(extractErrorMessage(error, 'Preset creation failed.'));
      }
      const result = await res.json();
      showBanner(result.message, 'success');
      setPresetConfirm(null);
      setIsAutoModalOpen(false);
      onRefresh();
      maybeReturnToDashboard();
    } catch (error) {
      showBanner(`Preset creation failed: ${error.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSingleSubmit = async (e) => {
    e.preventDefault();
    if (!singleFormData.date || !singleFormData.start_time || !singleFormData.end_time) {
      showBanner('Validation Error: Date, start time, and end time are required.', 'danger');
      return;
    }
    if (!isValidISODate(singleFormData.date)) {
      showBanner('Validation Error: Choose a valid examination date from the calendar.', 'danger');
      return;
    }
    const today = getTodayISO();
    if (singleFormData.date < today) {
      showBanner(
        `Validation Error: ${formatLongDate(singleFormData.date)} has already passed. Choose ${formatLongDate(today)} or a later date.`,
        'danger'
      );
      return;
    }

    const startMin = timeToMin(singleFormData.start_time);
    const endMin = timeToMin(singleFormData.end_time);
    if (endMin <= startMin) {
      showBanner(`Validation Error: Slot end time (${singleFormData.end_time}) must be later than start time (${singleFormData.start_time}).`, 'danger');
      return;
    }
    if (startMin < LUNCH_END_MIN && endMin > LUNCH_START_MIN) {
      showBanner('Validation Error: Papers cannot be conducted during the 1:00 PM - 2:00 PM lunch break. End by 1:00 PM or start at 2:00 PM or later.', 'danger');
      return;
    }

    setIsSubmitting(true);
    try {
      if (editingSlot) {
        const res = await fetch(`/api/time-slots/${editingSlot.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(singleFormData),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractErrorMessage(errData, 'Failed to update time slot.'));
        }
        showBanner(`Time Slot "${editingSlot.id}" updated successfully.`, 'success');
      } else {
        const res = await fetch('/api/time-slots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(singleFormData),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractErrorMessage(errData, 'Failed to create time slot.'));
        }
        showBanner('New time slot added successfully.', 'success');
      }
      setIsSingleModalOpen(false);
      onRefresh();
    } catch (err) {
      showBanner(`Operation failed: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (slotId) => {
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/time-slots/${slotId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await res.text());
      showBanner('Time slot removed successfully.', 'success');
      setDeleteConfirm(null);
      onRefresh();
    } catch (err) {
      showBanner(`Delete failed: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClearAll = async () => {
    setIsSubmitting(true);
    try {
      const res = await fetch('/api/time-slots', { method: 'DELETE' });
      if (!res.ok) throw new Error(await res.text());
      showBanner('All time slots cleared.', 'info');
      setClearAllConfirm(false);
      onRefresh();
    } catch (err) {
      showBanner(`Clear failed: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderDayBlocks = (groups, kind) => groups.map((group) => {
    const isLab = kind === 'lab';
    return (
      <section
        key={group.date}
        className={`slot-day-block${group.isPast ? ' slot-day-block--past' : ''}`}
        style={{
          borderLeft: isLab ? '5px solid #0284c7' : '5px solid #15803d',
          background: isLab ? '#f8fcff' : '#ffffff',
        }}
        aria-label={`${group.weekday}, ${group.dateDisplay}: ${group.slots.length} ${isLab ? 'lab' : 'theory'} session${group.slots.length === 1 ? '' : 's'}`}
      >
        <header
          className="slot-day-block__header"
          style={{
            background: isLab ? '#e0f2fe' : '#f0fdf4',
            borderBottom: isLab ? '1px solid #bae6fd' : '1px solid #dcfce7',
          }}
        >
          <div className="slot-day-block__date">
            <span className="slot-day-block__weekday" style={{ color: isLab ? '#0369a1' : '#166534' }}>{group.weekday}</span>
            <span className="slot-day-block__dateText">{group.dateDisplay}</span>
          </div>
          <div className="slot-day-block__meta">
            {group.isPast && <span className="badge badge--muted">Past</span>}
            <span
              className="badge"
              style={{ background: isLab ? '#0284c7' : '#15803d', color: '#ffffff', fontWeight: 700 }}
            >
              {isLab ? 'LAB DAY' : 'THEORY DAY'}
            </span>
            <span className="badge badge--info">
              {group.slots.length} session{group.slots.length === 1 ? '' : 's'}
            </span>
          </div>
        </header>

        <div className="slot-day-block__ids" aria-label="Slot IDs for this day">
          {group.slots.map((s) => (
            <span key={s.id} className="slot-id-chip">{s.id}</span>
          ))}
        </div>

        <ul className="slot-day-block__rows">
          {group.slots.map((s) => (
            <li key={s.id} className="slot-day-row">
              <span className="slot-day-row__id">{s.id}</span>
              <div className="slot-day-row__session">
                <strong>{formatTimeRange12(s.start_time, s.end_time)}</strong>
                {s.label && <span className="slot-day-row__label">{s.label}</span>}
              </div>
              <div className="slot-day-row__actions">
                <button
                  type="button"
                  className="btn btn--outline btn--sm"
                  onClick={() => handleOpenEdit(s)}
                  title="Edit time slot"
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="btn btn--danger btn--sm"
                  onClick={() => setDeleteConfirm(s)}
                  title="Delete time slot"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  });

  const renderLabPresetCard = ({ withDate = false } = {}) => (
    <div
      style={{
        border: '1px solid #bae6fd',
        borderRadius: '8px',
        padding: '0.65rem 0.85rem',
        background: '#ffffff',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.35rem',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span className="badge" style={{ background: '#0284c7', color: '#ffffff', fontWeight: 700, fontSize: '0.7rem' }}>
            LAB PRESET
          </span>
          <strong style={{ fontSize: '0.88rem', color: '#0369a1' }}>
            {presetTemplates.lab?.name || 'Practical Lab Examination'}
          </strong>
          <span style={{ fontSize: '0.72rem', fontWeight: 600, padding: '2px 7px', borderRadius: '4px', background: '#e0f2fe', color: '#0369a1' }}>
            {presetTemplates.lab?.days || 4} Days (3–5)
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {withDate && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#0369a1', whiteSpace: 'nowrap' }}>Lab Start</span>
              <div style={{ width: '170px' }}>
                <DatePicker
                  id="preset-lab-start-date"
                  value={labFromDate}
                  onChange={setLabFromDate}
                  onInvalid={(message) => showBanner(message, 'danger')}
                  placeholder="Select lab start date"
                />
              </div>
            </div>
          )}
          <button
            type="button"
            className="btn btn--sm btn--outline"
            style={{ padding: '2px 8px', fontSize: '0.72rem', borderColor: '#7dd3fc', color: '#0369a1', background: '#ffffff' }}
            onClick={(e) => handleOpenPresetEditor('lab', e)}
            title="Edit Lab Preset sessions & timings"
          >
            Edit Lab Preset
          </button>
        </div>
      </div>
      <div style={{ fontSize: '0.77rem', color: '#334155', lineHeight: 1.6 }}>
        {(presetTemplates.lab?.sessions || []).map((sess, idx) => (
          <span key={idx} style={{ whiteSpace: 'nowrap' }}>
            {idx > 0 && <span style={{ color: '#94a3b8' }}> &middot; </span>}
            <strong>{formatTimeRange12(sess.start_time, sess.end_time)}</strong>
          </span>
        ))}
        {presetTemplates.lab?.sessions?.length ? (
          <span style={{ color: '#64748b' }}> &middot; {presetTemplates.lab?.sessions.length} sessions/day</span>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="itms-dash__main">
      <div className="itms-dash__pageHeader">
        <div>
          <h1 className="itms-dash__pageTitle">Exam Dates &amp; Time Slots</h1>
        </div>

        <div className="toolbar__actions">
          <button
            type="button"
            className="btn btn--outline"
            onClick={handleOpenAddSingle}
          >
            + Add Single Slot
          </button>

          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              setGenerateMode('preset');
              setIsAutoModalOpen(true);
            }}
          >
            Generate Time Slots
          </button>

          {slots.length > 0 && (
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => setClearAllConfirm(true)}
              title="Delete all slots"
            >
              Clear All Slots
            </button>
          )}
        </div>
      </div>

      <section className="itms-dash__stats">
        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Active Time Slots</span>
            <span className="itms-dash__statValue">{slots.length}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Theory Slots</span>
            <span className="itms-dash__statValue" style={{ color: '#15803d' }}>{slotDayBlocks.theoryCount}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Lab Slots</span>
            <span className="itms-dash__statValue" style={{ color: '#0284c7' }}>{slotDayBlocks.labCount}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Scheduled Exam Days</span>
            <span className="itms-dash__statValue">{distinctDays} Days</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Average Slots / Day</span>
            <span className="itms-dash__statValue">
              {distinctDays ? Math.round(slots.length / distinctDays) : 0} Sessions
            </span>
          </div>
        </article>
      </section>

      <div className="slot-day-list">
        <div className="slot-tabs" role="tablist" aria-label="Slot type">
          <button
            type="button"
            role="tab"
            aria-selected={slotView === 'theory'}
            className={`slot-tab slot-tab--theory${slotView === 'theory' ? ' slot-tab--active' : ''}`}
            onClick={() => setSlotView('theory')}
          >
            Theory Slots
            <span className="slot-tab__count">{slotDayBlocks.theoryCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={slotView === 'lab'}
            className={`slot-tab slot-tab--lab${slotView === 'lab' ? ' slot-tab--active' : ''}`}
            onClick={() => setSlotView('lab')}
          >
            Lab Slots
            <span className="slot-tab__count">{slotDayBlocks.labCount}</span>
          </button>
        </div>

        {slotView === 'theory' ? (
          <section className="slot-group slot-group--theory" role="tabpanel" aria-labelledby="theory-slots-heading">
            <header className="slot-group__header">
              <div>
                <h2 id="theory-slots-heading" className="slot-group__title">Theory Exam Slots</h2>
                <span className="slot-group__meta">
                  {slotDayBlocks.theoryCount} session{slotDayBlocks.theoryCount === 1 ? '' : 's'} across {slotDayBlocks.theory.length} day{slotDayBlocks.theory.length === 1 ? '' : 's'}
                </span>
              </div>
              <span className="slot-group__badge slot-group__badge--theory">THEORY</span>
            </header>
            {slots.length > 0 && slotDayBlocks.theory.length === 0 ? (
              <div className="slot-day-empty">
                <p>No theory slots configured yet.</p>
              </div>
            ) : (
              renderDayBlocks(slotDayBlocks.theory, 'theory')
            )}
          </section>
        ) : (
          <section className="slot-group slot-group--lab" role="tabpanel" aria-labelledby="lab-slots-heading">
            <header className="slot-group__header">
              <div>
                <h2 id="lab-slots-heading" className="slot-group__title">Practical Lab Slots</h2>
                <span className="slot-group__meta">
                  {slotDayBlocks.labCount} session{slotDayBlocks.labCount === 1 ? '' : 's'} across {slotDayBlocks.lab.length} day{slotDayBlocks.lab.length === 1 ? '' : 's'}
                </span>
              </div>
              <span className="slot-group__badge slot-group__badge--lab">LAB</span>
            </header>
            {slots.length > 0 && slotDayBlocks.lab.length === 0 ? (
              <div className="slot-day-empty">
                <p>No lab slots configured. Lab sessions are created by the Separate Dates or Last N Days lab mode.</p>
              </div>
            ) : (
              renderDayBlocks(slotDayBlocks.lab, 'lab')
            )}
          </section>
        )}

        {slots.length === 0 && (
          <div className="slot-day-empty">
            <p>No time slots configured. Click "Generate Time Slots" above to generate them automatically.</p>
          </div>
        )}
      </div>

      {/* Generation & Presets Modal */}
      <Modal
        isOpen={isAutoModalOpen}
        busy={isSubmitting}
        title="Generate Examination Time Slots"
        size="lg"
        onClose={() => setIsAutoModalOpen(false)}
        footer={
          generateMode === 'preset' ? (
            <>
              <button
                type="button"
                className="btn btn--outline"
                onClick={() => setIsAutoModalOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => handleRequestPreset(selectedPreset)}
                disabled={isSubmitting || !presetDate}
              >
                {isSubmitting
                  ? 'Applying...'
                  : `Generate ${selectedPreset === 'midterm' ? 'Midterm' : 'Terminal'} Slots`}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn--outline"
                onClick={() => setIsAutoModalOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={handleAutoGenerateSubmit}
                disabled={isSubmitting || !previewCalculation.valid}
              >
                {isSubmitting
                  ? 'Generating...'
                  : `Generate ${previewCalculation.valid ? previewCalculation.totalSlots : ''} Slots`}
              </button>
            </>
          )
        }
      >
        <div style={{ display: 'inline-flex', background: '#f1f5f9', padding: '3px', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '1.25rem' }}>
          <button
            type="button"
            style={{
              padding: '6px 14px',
              fontSize: '0.82rem',
              fontWeight: 600,
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              background: generateMode === 'preset' ? '#ffffff' : 'transparent',
              color: generateMode === 'preset' ? 'var(--iiui-navy, #1e3a5f)' : '#64748b',
              boxShadow: generateMode === 'preset' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              transition: 'all 0.15s ease',
            }}
            onClick={() => setGenerateMode('preset')}
          >
            Official Presets
          </button>
          <button
            type="button"
            style={{
              padding: '6px 14px',
              fontSize: '0.82rem',
              fontWeight: 600,
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              background: generateMode === 'custom' ? '#ffffff' : 'transparent',
              color: generateMode === 'custom' ? 'var(--iiui-navy, #1e3a5f)' : '#64748b',
              boxShadow: generateMode === 'custom' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              transition: 'all 0.15s ease',
            }}
            onClick={() => setGenerateMode('custom')}
          >
            Custom Range
          </button>
        </div>

        {generateMode === 'custom' && (
        <div style={{ marginBottom: '1.15rem' }}>
          <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#475569', marginBottom: '0.5rem' }}>
            1. Practical Lab Scheduling
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.6rem', marginBottom: labMode !== 'concurrent' ? '0.85rem' : 0 }}>
            {[
              {
                id: 'separate_dates',
                title: 'Separate Dates',
                desc: 'Own dates for Labs (3–5 days) & Theory',
              },
              {
                id: 'separate_days',
                title: 'Last N Days',
                desc: 'Reserve last 1–3 days of exam range',
              },
              {
                id: 'concurrent',
                title: 'Concurrent',
                desc: 'Labs share regular theory exam days',
              },
            ].map((opt) => {
              const active = labMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setLabMode(opt.id);
                    setFixLabDays(opt.id === 'separate_days');
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: active ? '1.5px solid var(--iiui-green-700, #15803d)' : '1.5px solid #e2e8f0',
                    background: active ? '#f0fdf4' : '#ffffff',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.84rem', color: active ? '#166534' : 'var(--iiui-navy, #1e3a5f)', marginBottom: '2px' }}>
                    {opt.title}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748b', lineHeight: 1.35 }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>

          {labMode === 'separate_days' && (
            <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
              <label className="form-label" style={{ fontWeight: 700, fontSize: '0.83rem', color: '#1e293b', marginBottom: '0.35rem', display: 'block' }}>
                Days reserved for Labs (1–3 days)
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <NumberInput
                  min={1}
                  max={3}
                  style={{ width: '96px', fontWeight: 700, fontSize: '0.9rem' }}
                  value={labDaysCount}
                  onChange={setLabDaysCount}
                  onOutOfRange={(raw) => {
                    if (raw > 3) showBanner('Validation Error: Maximum 3 days can be fixed for labs.', 'danger');
                  }}
                />
                <span style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Last <strong>{labDaysCount}</strong> exam {labDaysCount === 1 ? 'day' : 'days'} will be reserved for labs.
                </span>
              </div>
            </div>
          )}

          {labMode === 'separate_dates' && (
            <div style={{ background: '#f0f9ff', padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #bae6fd', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0369a1' }}>
                  Practical Lab Dates
                </span>
                <button
                  type="button"
                  onClick={() => setShowAdvancedLabTimings((v) => !v)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#0284c7',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    padding: 0,
                  }}
                >
                  {showAdvancedLabTimings ? 'Hide lab timings' : 'Customize lab timings'}
                </button>
              </div>

              <div className="form-row">
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label" style={{ fontWeight: 600, fontSize: '0.8rem' }}>Lab Start Date</label>
                  <DatePicker
                    id="lab-start-date"
                    value={labFromDate}
                    onChange={setLabFromDate}
                    onInvalid={(message) => showBanner(message, 'danger')}
                    placeholder="Select Lab start date"
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label" style={{ fontWeight: 600, fontSize: '0.8rem' }}>Lab Days (Min 3, Max 5)</label>
                  <NumberInput
                    min={3}
                    max={5}
                    value={labExamDays}
                    onChange={setLabExamDays}
                    onOutOfRange={(raw) => {
                      showBanner(
                        raw < 3
                          ? 'Validation Error: Minimum 3 days are required for labs.'
                          : 'Validation Error: Maximum 5 days can be given for labs.',
                        'danger'
                      );
                    }}
                  />
                </div>
              </div>

              {!showAdvancedLabTimings ? (
                <div style={{ fontSize: '0.76rem', color: '#475569' }}>
                  Lab schedule: <strong>{labSessionsPerDay} sessions/day</strong> starting <strong>{labStartTime}</strong> ({labDurationMinutes} mins each){labSkipWeekends ? ' · Weekends skipped' : ''}
                </div>
              ) : (
                <div style={{ paddingTop: '0.5rem', borderTop: '1px dashed #bae6fd', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                  <div className="form-row">
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-label" style={{ fontWeight: 600, fontSize: '0.78rem' }}>Sessions / Day</label>
                      <NumberInput
                        min={1}
                        max={4}
                        value={labSessionsPerDay}
                        onChange={setLabSessionsPerDay}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-label" style={{ fontWeight: 600, fontSize: '0.78rem' }}>Start Time</label>
                      <input
                        type="time"
                        className="form-control"
                        value={labStartTime}
                        onChange={(e) => setLabStartTime(e.target.value)}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-label" style={{ fontWeight: 600, fontSize: '0.78rem' }}>Lab Duration</label>
                      <select
                        className="form-control"
                        value={labDurationMinutes}
                        onChange={(e) => setLabDurationMinutes(Number(e.target.value))}
                      >
                        {DURATION_OPTIONS.map((option) => (
                          <option key={option.minutes} value={option.minutes}>{option.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="form-row">
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-label" style={{ fontWeight: 600, fontSize: '0.78rem' }}>Short Break (mins)</label>
                      <NumberInput
                        min={1}
                        max={180}
                        value={labBreakMinutes}
                        onChange={setLabBreakMinutes}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-label" style={{ fontWeight: 600, fontSize: '0.78rem' }}>Long Break (mins)</label>
                      <NumberInput
                        min={30}
                        max={240}
                        value={labLongBreakMinutes}
                        onChange={setLabLongBreakMinutes}
                      />
                    </div>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem', color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={labSkipWeekends}
                      onChange={(e) => setLabSkipWeekends(e.target.checked)}
                    />
                    <span>Skip weekends (Sat/Sun) for Lab dates</span>
                  </label>
                </div>
              )}
              {renderLabPresetCard()}
            </div>
          )}
        </div>
        )}

        {generateMode === 'custom' && (
          <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#475569', marginBottom: '0.5rem' }}>
            2. {labMode === 'separate_dates' ? 'Theory Exam Dates & Schedule' : 'Exam Dates & Schedule'}
          </div>
        )}

        {generateMode === 'preset' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
            <div>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#475569', marginBottom: '0.5rem' }}>
                1. Practical Lab Preset
              </div>
              {renderLabPresetCard({ withDate: true })}
            </div>

            <div>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#475569', marginBottom: '0.5rem' }}>
                2. Theory Preset Schedule
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label" style={{ fontWeight: 600 }}>Exam Start Date</label>
                  <DatePicker
                    id="preset-start-date"
                    value={presetDate}
                    onChange={setPresetDate}
                    onInvalid={(message) => showBanner(message, 'danger')}
                    placeholder="Select first examination date"
                    disabled={shareBoundaryDay}
                  />
                  {shareBoundaryDay && labEndISO && (
                    <div style={{ fontSize: '0.72rem', color: '#b45309', marginTop: '6px' }}>
                      Theory starts on the final lab day: <strong>{formatLongDate(labEndISO)}</strong>
                    </div>
                  )}
                </div>
                <div className="form-group">
                  <label className="form-label" style={{ fontWeight: 600 }}>Official Holidays (Optional)</label>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <DatePicker
                        id="preset-holiday-date"
                        value={holidayDraft}
                        onChange={setHolidayDraft}
                        min={holidayBounds.min}
                        max={holidayBounds.max || undefined}
                        placeholder="Pick a holiday date"
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn--outline"
                      style={{ whiteSpace: 'nowrap' }}
                      onClick={addStudyHoliday}
                      disabled={!holidayDraft}
                    >
                      Add Holiday
                    </button>
                  </div>
                  {studyHolidays.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                      {studyHolidays.map((date) => (
                        <span
                          key={date}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '3px 7px 3px 10px',
                            borderRadius: '999px',
                            background: '#f0fdf4',
                            border: '1px solid #bbf7d0',
                            fontSize: '0.74rem',
                            fontWeight: 600,
                            color: '#166534',
                          }}
                        >
                          {formatLongDate(date)}
                          <button
                            type="button"
                            onClick={() => removeStudyHoliday(date)}
                            aria-label={`Remove holiday ${formatLongDate(date)}`}
                            title="Remove holiday"
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: '#166534',
                              cursor: 'pointer',
                              fontSize: '0.95rem',
                              lineHeight: 1,
                              padding: '0 2px',
                            }}
                          >
                            &times;
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '6px' }}>
                    Skipped for both theory and lab scheduling. Only dates inside the exam period
                    {holidayBounds.max ? ` (${formatLongDate(holidayBounds.min)} – ${formatLongDate(holidayBounds.max)})` : ''} can be selected.
                  </div>
                </div>
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  marginTop: '0.9rem',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: shareBoundaryDay ? '1.5px solid #f59e0b' : '1px solid #e2e8f0',
                  background: shareBoundaryDay ? '#fffbeb' : '#f8fafc',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={shareBoundaryDay}
                  onChange={(event) => setShareBoundaryDay(event.target.checked)}
                  style={{ marginTop: '2px', accentColor: '#d97706' }}
                />
                <span style={{ fontSize: '0.8rem', color: '#334155', lineHeight: 1.45 }}>
                  <strong style={{ color: '#92400e' }}>Share one boundary day between Lab and Theory</strong>
                  <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
                    {labEndISO
                      ? `Lab exams end on ${formatLongDate(labEndISO)} and theory exams start the same day.`
                      : 'Lab exams end on the final lab day and theory exams start the same day.'}
                    {' '}Leave off to keep every Lab and Theory day separate.
                  </div>
                </span>
              </label>
            </div>

            <div>
              <label className="form-label" style={{ fontWeight: 600, marginBottom: '0.5rem', display: 'block', color: '#166534' }}>
                Select Theory Preset Schedule
              </label>
              <div className="preset-choice-grid">
                {/* Midterm Card */}
                <div
                  onClick={() => setSelectedPreset('midterm')}
                  style={{
                    border: selectedPreset === 'midterm' ? '1.5px solid var(--iiui-green-700, #15803d)' : '1.5px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '1rem',
                    cursor: 'pointer',
                    background: selectedPreset === 'midterm' ? '#f0fdf4' : '#ffffff',
                    boxShadow: selectedPreset === 'midterm' ? '0 1px 4px rgba(21, 128, 61, 0.12)' : '0 1px 2px rgba(0,0,0,0.03)',
                    transition: 'all 0.15s ease',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.65rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                      <input
                        type="radio"
                        name="examPreset"
                        checked={selectedPreset === 'midterm'}
                        onChange={() => setSelectedPreset('midterm')}
                        style={{ cursor: 'pointer', accentColor: 'var(--iiui-green-700, #15803d)' }}
                      />
                      <strong style={{ fontSize: '0.92rem', color: 'var(--iiui-navy, #1e3a5f)' }}>
                        {presetTemplates.midterm?.name || 'Midterm Examination'}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          padding: '2px 7px',
                          borderRadius: '4px',
                          background: selectedPreset === 'midterm' ? '#dcfce7' : '#f1f5f9',
                          color: selectedPreset === 'midterm' ? '#166534' : '#64748b',
                        }}
                      >
                        {presetTemplates.midterm?.days || 8} Days
                      </span>
                      <button
                        type="button"
                        className="btn btn--sm btn--outline"
                        style={{ padding: '2px 7px', fontSize: '0.72rem', borderColor: '#cbd5e1' }}
                        onClick={(e) => handleOpenPresetEditor('midterm', e)}
                        title="Edit Midterm Preset sessions & timings"
                      >
                        Edit Preset
                      </button>
                    </div>
                  </div>

                  <div style={{ fontSize: '0.77rem', color: '#475569', lineHeight: 1.6, paddingLeft: '1.45rem' }}>
                    {(presetTemplates.midterm?.sessions || []).map((sess, idx) => (
                      <span key={idx} style={{ whiteSpace: 'nowrap' }}>
                        {idx > 0 && <span style={{ color: '#94a3b8' }}> &middot; </span>}
                        <strong style={{ color: 'var(--iiui-navy)' }}>{formatTimeRange12(sess.start_time, sess.end_time)}</strong>
                      </span>
                    ))}
                    {presetBreakSummary(presetTemplates.midterm) && (
                      <div style={{ marginTop: '2px', color: '#166534', fontWeight: 600 }}>
                        Break: {presetBreakSummary(presetTemplates.midterm)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Terminal Card */}
                <div
                  onClick={() => setSelectedPreset('terminal')}
                  style={{
                    border: selectedPreset === 'terminal' ? '1.5px solid var(--iiui-navy, #1e3a5f)' : '1.5px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '1rem',
                    cursor: 'pointer',
                    background: selectedPreset === 'terminal' ? '#f0f9ff' : '#ffffff',
                    boxShadow: selectedPreset === 'terminal' ? '0 1px 4px rgba(30, 58, 95, 0.12)' : '0 1px 2px rgba(0,0,0,0.03)',
                    transition: 'all 0.15s ease',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.65rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                      <input
                        type="radio"
                        name="examPreset"
                        checked={selectedPreset === 'terminal'}
                        onChange={() => setSelectedPreset('terminal')}
                        style={{ cursor: 'pointer', accentColor: 'var(--iiui-navy, #1e3a5f)' }}
                      />
                      <strong style={{ fontSize: '0.92rem', color: 'var(--iiui-navy, #1e3a5f)' }}>
                        {presetTemplates.terminal?.name || 'Terminal Examination'}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          padding: '2px 7px',
                          borderRadius: '4px',
                          background: selectedPreset === 'terminal' ? '#e0f2fe' : '#f1f5f9',
                          color: selectedPreset === 'terminal' ? '#0369a1' : '#64748b',
                        }}
                      >
                        {presetTemplates.terminal?.days || 18} Days
                      </span>
                      <button
                        type="button"
                        className="btn btn--sm btn--outline"
                        style={{ padding: '2px 7px', fontSize: '0.72rem', borderColor: '#cbd5e1' }}
                        onClick={(e) => handleOpenPresetEditor('terminal', e)}
                        title="Edit Terminal Preset sessions & timings"
                      >
                        Edit Preset
                      </button>
                    </div>
                  </div>

                  <div style={{ fontSize: '0.77rem', color: '#475569', lineHeight: 1.6, paddingLeft: '1.45rem' }}>
                    {(presetTemplates.terminal?.sessions || []).map((sess, idx) => (
                      <span key={idx} style={{ whiteSpace: 'nowrap' }}>
                        {idx > 0 && <span style={{ color: '#94a3b8' }}> &middot; </span>}
                        <strong style={{ color: 'var(--iiui-navy)' }}>{formatTimeRange12(sess.start_time, sess.end_time)}</strong>
                      </span>
                    ))}
                    {presetBreakSummary(presetTemplates.terminal) && (
                      <div style={{ marginTop: '2px', color: '#0369a1', fontWeight: 600 }}>
                        Break: {presetBreakSummary(presetTemplates.terminal)}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleAutoGenerateSubmit}>
            {!previewCalculation.valid && previewCalculation.error && (
              <div className="itms-form-alert" role="alert" style={{ marginBottom: '0.9rem' }}>
                {previewCalculation.error}
              </div>
            )}
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Starting Date</label>
                <DatePicker
                  id="auto-from-date"
                  value={autoForm.from_date}
                  onChange={(date) => setAutoForm((current) => ({ ...current, from_date: date }))}
                  onInvalid={(message) => showBanner(message, 'danger')}
                  placeholder="Select start date"
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="auto-exam-days">
                  Number of Exam Days
                </label>
                <NumberInput
                  id="auto-exam-days"
                  min={MIN_EXAM_DAYS}
                  max={MAX_EXAM_DAYS}
                  step={1}
                  allowEmpty
                  value={autoForm.exam_days}
                  onChange={(days) => setAutoForm((current) => ({ ...current, exam_days: days }))}
                  required
                />
                <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '4px' }}>
                  {previewCalculation.valid
                    ? `Runs until ${formatLongDate(previewCalculation.endDate)} (${previewCalculation.dateCount} exam days${autoForm.skip_weekends ? ', weekends skipped' : ''}).`
                    : `Between ${MIN_EXAM_DAYS} and ${MAX_EXAM_DAYS} days.`}
                </div>
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Daily Exam Start Time</label>
                <input
                  type="time"
                  className="form-control"
                  value={autoForm.start_time}
                  onChange={(e) => setAutoForm({ ...autoForm, start_time: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <label className="form-label">Daily Sessions</label>
                <select
                  className="form-control"
                  value={autoForm.sessions_per_day}
                  onChange={(e) => setAutoForm({ ...autoForm, sessions_per_day: Number(e.target.value) })}
                >
                  <option value={1}>1 session</option>
                  <option value={2}>2 sessions (Terminal)</option>
                  <option value={3}>3 sessions</option>
                  <option value={4}>4 sessions (Midterms)</option>
                </select>
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Paper Duration</label>
                <select
                  className="form-control"
                  value={autoForm.duration_minutes}
                  onChange={(e) => setAutoForm({ ...autoForm, duration_minutes: Number(e.target.value) })}
                >
                  {DURATION_OPTIONS.map((option) => (
                    <option key={option.minutes} value={option.minutes}>{option.label}</option>
                  ))}
                </select>
              </div>

              {Number(autoForm.sessions_per_day) >= 3 && (
                <div className="form-group">
                  <label className="form-label" htmlFor="auto-break-minutes">
                    Break Between Sessions (minutes)
                  </label>
                  <NumberInput
                    id="auto-break-minutes"
                    min={0}
                    max={MAX_SESSION_BREAK_MINUTES}
                    step={5}
                    allowEmpty
                    value={autoForm.break_minutes}
                    onChange={(minutes) => setAutoForm((current) => ({ ...current, break_minutes: minutes }))}
                  />
                </div>
              )}
            </div>

            <div className="form-row">
              {Number(autoForm.sessions_per_day) >= 2 && (
                <div className="form-group">
                  <label className="form-label" htmlFor="auto-long-break-minutes">
                    Long Break &mdash; Morning to Afternoon (minutes)
                  </label>
                  <NumberInput
                    id="auto-long-break-minutes"
                    min={0}
                    max={MAX_LONG_BREAK_MINUTES}
                    step={5}
                    allowEmpty
                    value={autoForm.long_break_minutes}
                    onChange={(minutes) => setAutoForm((current) => ({ ...current, long_break_minutes: minutes }))}
                  />
                </div>
              )}
              <div className="form-group">
                <label className="form-label">Daily End Time (Auto-calculated)</label>
                <div
                  className="form-control"
                  style={{
                    background: '#f8f5ec',
                    border: '1px solid #e2e0d6',
                    fontWeight: 600,
                    color: 'var(--iiui-navy, #1e3a5f)',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  {previewCalculation.valid ? formatTime12(previewCalculation.endTime) : '—'}
                </div>
              </div>
            </div>

            <div className="form-group" style={{ display: 'flex', gap: '1.5rem', marginTop: '0.6rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.84rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoForm.skip_weekends}
                  onChange={(e) => setAutoForm({ ...autoForm, skip_weekends: e.target.checked })}
                />
                Skip Weekends (Saturday &amp; Sunday)
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.84rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoForm.replace_existing}
                  onChange={(e) => setAutoForm({ ...autoForm, replace_existing: e.target.checked })}
                />
                Replace Existing Time Slots
              </label>
            </div>
          </form>
        )}
      </Modal>

      {/* Single Add / Edit Modal */}
      <Modal
        isOpen={isSingleModalOpen}
        busy={isSubmitting}
        title={editingSlot ? `Edit Slot ${editingSlot.id}` : 'Create Single Examination Slot'}
        onClose={() => setIsSingleModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setIsSingleModalOpen(false)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSingleSubmit}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Saving...' : editingSlot ? 'Update Slot' : 'Create Slot'}
            </button>
          </>
        }
      >
        <form onSubmit={handleSingleSubmit}>
          <div className="form-group">
            <label className="form-label">Examination Date</label>
            <DatePicker
              id="single-slot-date"
              value={singleFormData.date}
              onChange={(date) => setSingleFormData({ ...singleFormData, date })}
              onInvalid={(message) => showBanner(message, 'danger')}
              placeholder="Select examination date"
            />
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">
                Session Start Time {singleFormData.start_time ? `(${formatTime12(singleFormData.start_time)})` : ''}
              </label>
              <input
                type="time"
                className="form-control"
                value={singleFormData.start_time}
                onChange={(e) => setSingleFormData({ ...singleFormData, start_time: e.target.value })}
                required
              />
            </div>
            <div className="form-group">
              <label className="form-label">
                Session End Time {singleFormData.end_time ? `(${formatTime12(singleFormData.end_time)})` : ''}
              </label>
              <input
                type="time"
                className="form-control"
                value={singleFormData.end_time}
                onChange={(e) => setSingleFormData({ ...singleFormData, end_time: e.target.value })}
                required
              />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Slot Type</label>
              <select
                className="form-control"
                value={singleFormData.slot_type}
                onChange={(e) => setSingleFormData({ ...singleFormData, slot_type: e.target.value })}
              >
                <option value="written">Theory / Written</option>
                <option value="lab">Practical Lab</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Session Label</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Morning 1, Afternoon 1"
                value={singleFormData.label}
                onChange={(e) => setSingleFormData({ ...singleFormData, label: e.target.value })}
              />
            </div>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteConfirm)}
        busy={isSubmitting}
        title="Confirm Slot Deletion"
        onClose={() => setDeleteConfirm(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setDeleteConfirm(null)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => handleDelete(deleteConfirm.id)}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Deleting...' : 'Confirm Delete'}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: '0.88rem' }}>
          Are you sure you want to delete time slot <strong>{deleteConfirm?.id}</strong> on{' '}
          <strong>{deleteConfirm?.date}</strong> ({formatTimeRange12(deleteConfirm?.start_time, deleteConfirm?.end_time)})?
        </p>
      </Modal>

      {/* Clear All Confirmation Modal */}
      <Modal
        isOpen={clearAllConfirm}
        busy={isSubmitting}
        title="Confirm Clear All Time Slots"
        onClose={() => setClearAllConfirm(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setClearAllConfirm(false)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={handleClearAll}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Clearing...' : 'Yes, Clear All Slots'}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: '0.88rem' }}>
          Are you sure you want to delete all <strong>{slots.length}</strong> time slots?
        </p>
        <p style={{ marginTop: '0.5rem', fontSize: '0.8rem', color: 'var(--itms-danger)' }}>
          You can re-generate them at any time using the <strong>Auto Generate Time Slots</strong> tool.
        </p>
      </Modal>

      {/* Preset Customization / Edit Modal */}
      <Modal
        isOpen={Boolean(editingPresetKey && presetEditForm)}
        busy={isSubmitting}
        title={`Customize ${presetEditForm?.name || 'Preset'}`}
        size="md"
        onClose={() => { setEditingPresetKey(null); setPresetEditForm(null); }}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => { setEditingPresetKey(null); setPresetEditForm(null); }}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSavePresetEdit}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Saving...' : 'Save Preset Changes'}
            </button>
          </>
        }
      >
        {presetEditForm && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div className="form-row">
              <div className="form-group">
                <label className="form-label" style={{ fontWeight: 600 }}>Preset Name</label>
                <input
                  type="text"
                  className="form-control"
                  value={presetEditForm.name}
                  onChange={(e) => setPresetEditForm({ ...presetEditForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="form-group" style={{ maxWidth: '170px' }}>
                <label className="form-label" style={{ fontWeight: 600 }}>
                  Total Days {editingPresetKey === 'midterm' ? '(6-9)' : editingPresetKey === 'lab' ? '(3-5)' : '(7-18)'}
                </label>
                <NumberInput
                  min={editingPresetKey === 'midterm' ? 6 : editingPresetKey === 'lab' ? 3 : 7}
                  max={editingPresetKey === 'midterm' ? 9 : editingPresetKey === 'lab' ? 5 : 18}
                  value={presetEditForm.days}
                  onChange={(days) => setPresetEditForm((form) => ({ ...form, days }))}
                  required
                />
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', gap: '0.75rem', flexWrap: 'wrap' }}>
                <label className="form-label" style={{ fontWeight: 600, margin: 0 }}>
                  Daily Examination Sessions ({presetEditForm.sessions.length})
                </label>
                {findFirstEveningIndex(presetEditForm.sessions) > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <label htmlFor="preset-long-break" style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--iiui-navy)' }}>
                      Morning &rarr; Evening Break
                    </label>
                    <NumberInput
                      id="preset-long-break"
                      min={MIN_LONG_BREAK_MINUTES}
                      max={MAX_LONG_BREAK_MINUTES}
                      step={5}
                      style={{ width: '92px', fontSize: '0.78rem', padding: '4px 8px' }}
                      value={presetEditForm.long_break_minutes}
                      onChange={(breakMinutes) => setPresetEditForm((form) => ({
                        ...form,
                        long_break_minutes: breakMinutes,
                        sessions: breakMinutes >= MIN_LONG_BREAK_MINUTES
                          ? applyLongBreak(form.sessions, breakMinutes)
                          : form.sessions,
                      }))}
                      aria-label="Long break in minutes (30 to 240)"
                    />
                    <span style={{ fontSize: '0.7rem', color: 'var(--itms-text-muted)' }}>min</span>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {presetEditForm.sessions.map((sess, sIdx) => {
                  const period = getSlotPeriod(sess.start_time);
                  const isMorning = period === 'morning';
                  return (
                    <div
                      key={sIdx}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.6rem',
                        padding: '0.5rem 0.75rem',
                        background: isMorning ? '#f0fdf4' : '#f8fafc',
                        border: `1px solid ${isMorning ? '#bbf7d0' : '#e2e8f0'}`,
                        borderRadius: '6px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span
                        style={{
                          background: isMorning ? '#dcfce7' : '#e0e7ff',
                          color: isMorning ? '#166534' : '#3730a3',
                          border: `1px solid ${isMorning ? '#bbf7d0' : '#c7d2fe'}`,
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          minWidth: '70px',
                          textAlign: 'center',
                        }}
                      >
                        {isMorning ? 'Morning' : 'Evening'}
                      </span>
                      <input
                        type="text"
                        className="form-control"
                        style={{ flex: '1 1 120px', minWidth: '100px', fontSize: '0.82rem' }}
                        value={sess.label}
                        placeholder="Session Label"
                        onChange={(e) => {
                          const copy = [...presetEditForm.sessions];
                          copy[sIdx] = { ...copy[sIdx], label: e.target.value };
                          setPresetEditForm({ ...presetEditForm, sessions: copy });
                        }}
                      />
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <input
                          type="time"
                          className="form-control"
                          style={{ width: '105px', fontSize: '0.82rem', padding: '4px 6px' }}
                          value={sess.start_time}
                          onChange={(e) => {
                            const newStart = e.target.value;
                            const copy = [...presetEditForm.sessions];
                            const curDur = Math.max(30, minutesFromTime(sess.end_time) - minutesFromTime(sess.start_time)) || 90;
                            const newEnd = timeFromMinutes(minutesFromTime(newStart) + curDur);
                            const isDefaultLabel = !sess.label || /^(morning|evening|afternoon|session)\s*\d*$/i.test(sess.label.trim());
                            copy[sIdx] = {
                              ...copy[sIdx],
                              start_time: newStart,
                              end_time: sess.end_time && minutesFromTime(sess.end_time) > minutesFromTime(newStart) ? sess.end_time : newEnd,
                            };
                            if (isDefaultLabel) {
                              setPresetEditForm({ ...presetEditForm, sessions: autoLabelSessions(copy) });
                            } else {
                              setPresetEditForm({ ...presetEditForm, sessions: copy });
                            }
                          }}
                        />
                        <span style={{ fontSize: '0.75rem', color: '#64748b' }}>to</span>
                        <input
                          type="time"
                          className="form-control"
                          style={{ width: '105px', fontSize: '0.82rem', padding: '4px 6px' }}
                          value={sess.end_time}
                          onChange={(e) => {
                            const copy = [...presetEditForm.sessions];
                            copy[sIdx] = { ...copy[sIdx], end_time: e.target.value };
                            setPresetEditForm({ ...presetEditForm, sessions: copy });
                          }}
                        />
                      </div>
                      <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--iiui-navy)', minWidth: '135px' }}>
                        {formatTimeRange12(sess.start_time, sess.end_time)}
                      </span>
                      <button
                        type="button"
                        className="btn btn--sm btn--danger"
                        style={{ padding: '2px 8px', fontSize: '0.75rem', marginLeft: 'auto' }}
                        onClick={() => {
                          if (presetEditForm.sessions.length <= 1) {
                            showBanner?.('Cannot delete: At least one examination session is required.', 'danger');
                            return;
                          }
                          const copy = presetEditForm.sessions.filter((_, idx) => idx !== sIdx);
                          setPresetEditForm({ ...presetEditForm, sessions: autoLabelSessions(copy) });
                        }}
                        disabled={presetEditForm.sessions.length <= 1}
                        title="Delete session"
                      >
                        Delete
                      </button>
                    </div>
                  );
                })}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ fontSize: '0.76rem', color: 'var(--itms-text-muted)' }}>
                  Auto Classification: <strong>Morning</strong> (8:00 AM &ndash; 1:00 PM) &bull; <strong>Evening</strong> (2:00 PM &ndash; 7:00 PM)
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn--sm btn--outline"
                    style={{ fontSize: '0.78rem' }}
                    onClick={() => {
                      setPresetEditForm({
                        ...presetEditForm,
                        sessions: autoLabelSessions(presetEditForm.sessions),
                      });
                    }}
                    title="Auto-label sessions as Morning 1, Morning 2, Evening 1, Evening 2 based on times"
                  >
                    Auto Morning/Evening Labels
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm btn--primary"
                    style={{ fontSize: '0.78rem' }}
                    onClick={() => {
                      const last = presetEditForm.sessions[presetEditForm.sessions.length - 1];
                      let newStart = '14:00';
                      let newEnd = '15:30';
                      if (last) {
                        const lastEnd = minutesFromTime(last.end_time);
                        if (lastEnd < 13 * 60) {
                          newStart = '14:00';
                          newEnd = '15:30';
                        } else {
                          newStart = timeFromMinutes(lastEnd + 15);
                          newEnd = timeFromMinutes(lastEnd + 105);
                        }
                      }
                      const newSession = {
                        start_time: newStart,
                        end_time: newEnd,
                        label: '',
                        slot_type: 'written',
                      };
                      const updated = autoLabelSessions([...presetEditForm.sessions, newSession]);
                      setPresetEditForm({ ...presetEditForm, sessions: updated });
                    }}
                  >
                    + Add Session
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Preset Replace Confirmation Modal */}
      <Modal
        isOpen={Boolean(presetConfirm)}
        busy={isSubmitting}
        title="Confirm Preset Application"
        onClose={() => setPresetConfirm(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setPresetConfirm(null)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => executePreset(presetConfirm)}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Applying...' : 'Yes, Replace & Generate'}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--itms-text)' }}>
          Replace existing <strong>{slots.length}</strong> time slot(s) with the{' '}
          <strong>{presetConfirm === 'midterm' ? 'IIUI Midterm' : 'Terminal Exam'}</strong> preset?
        </p>
        <p style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: 'var(--itms-text-muted)', lineHeight: 1.45 }}>
          This will replace all current examination slots and generate the official preset starting from{' '}
          <strong>{shareBoundaryDay && labEndISO ? labEndISO : presetDate}</strong>.
        </p>
      </Modal>
    </div>
  );
}
