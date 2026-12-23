import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Modal from '../components/Modal.jsx';
import { seatingService } from '../services/index.js';
import { formatTime12, formatTimeRange12 } from '../utils/timeFormat.js';
import { AlertIcon, SearchIcon, CloseIcon } from '../components/icons.jsx';

const getCleanTeacher = (inst) => {
  if (!inst) return '';
  let cleaned = inst.replace(/\s*\((?:BSCS|BSIT|BSSE|BS)[^)]*\)/gi, '').trim();
  if (!cleaned.includes('|') && !cleaned.includes(':')) return cleaned;

  // If text has pipe-separated program sections: "BSCS F24 Sec A: Dr. Sajid Ali Khan | BSIT F24 Sec A: Engr. Tariq Saleem"
  const parts = cleaned.split('|').map((p) => p.trim()).filter(Boolean);
  const teachers = [];
  parts.forEach((p) => {
    let name = p;
    if (name.includes(':')) {
      name = name.split(':')[1].trim();
    }
    name = name.replace(/\([^)]*\)/g, '').trim();
    if (name && !teachers.includes(name)) {
      teachers.push(name);
    }
  });

  return teachers.length > 0 ? teachers.join(' / ') : cleaned;
};

// Distinct Course Pastel Palette (24 High-Contrast Pastel Themes for Clear Navigation)
const COURSE_PALETTE = [
  { bg: '#eff6ff', text: '#1e40af', border: '#93c5fd', chip: '#dbeafe', badge: '#2563eb' }, // Soft Cobalt
  { bg: '#f0fdf4', text: '#166534', border: '#86efac', chip: '#dcfce7', badge: '#16a34a' }, // Mint Emerald
  { bg: '#fdf4ff', text: '#86198f', border: '#f0abfc', chip: '#fae8ff', badge: '#c026d3' }, // Soft Fuchsia
  { bg: '#fff7ed', text: '#9a3412', border: '#fdba74', chip: '#ffedd5', badge: '#ea580c' }, // Pastel Peach
  { bg: '#f0fdfa', text: '#115e59', border: '#5eead4', chip: '#ccfbf1', badge: '#0d9488' }, // Aqua Teal
  { bg: '#fefce8', text: '#854d0e', border: '#fde047', chip: '#fef9c3', badge: '#ca8a04' }, // Buttercup Yellow
  { bg: '#f5f3ff', text: '#5b21b6', border: '#c4b5fd', chip: '#ede9fe', badge: '#7c3aed' }, // Electric Lavender
  { bg: '#fff1f2', text: '#9f1239', border: '#fda4af', chip: '#ffe4e6', badge: '#e11d48' }, // Rose Petal
  { bg: '#ecfeff', text: '#155e75', border: '#67e8f9', chip: '#cffafe', badge: '#0891b2' }, // Sky Cyan
  { bg: '#fdf2f8', text: '#9d174d', border: '#f9a8d4', chip: '#fce7f3', badge: '#db2777' }, // Soft Raspberry
  { bg: '#f7fee7', text: '#3f6212', border: '#bef264', chip: '#ecfccb', badge: '#65a30d' }, // Lime Sorbet
  { bg: '#e0e7ff', text: '#3730a3', border: '#a5b4fc', chip: '#c7d2fe', badge: '#4f46e5' }, // Periwinkle
  { bg: '#fffbeb', text: '#92400e', border: '#fcd34d', chip: '#fef3c7', badge: '#d97706' }, // Warm Amber
  { bg: '#e0f2fe', text: '#075985', border: '#7dd3fc', chip: '#bae6fd', badge: '#0284c7' }, // Ocean Mist
  { bg: '#f3e8ff', text: '#6b21a8', border: '#d8b4fe', chip: '#e9d5ff', badge: '#9333ea' }, // Lilac Mist
  { bg: '#fef2f2', text: '#991b1b', border: '#fca5a5', chip: '#fee2e2', badge: '#dc2626' }, // Soft Coral
  { bg: '#ecfdf5', text: '#065f46', border: '#6ee7b7', chip: '#a7f3d0', badge: '#059669' }, // Forest Mint
  { bg: '#faebd7', text: '#7c2d12', border: '#fed7aa', chip: '#ffedd5', badge: '#c2410c' }, // Antique Apricot
  { bg: '#eef2ff', text: '#312e81', border: '#818cf8', chip: '#c7d2fe', badge: '#4338ca' }, // Deep Iris
  { bg: '#f8fafc', text: '#334155', border: '#94a3b8', chip: '#e2e8f0', badge: '#475569' }, // Cool Slate
  { bg: '#fefce8', text: '#713f12', border: '#fef08a', chip: '#fef9c3', badge: '#a16207' }, // Warm Gold
  { bg: '#f0fdf4', text: '#14532d', border: '#4ade80', chip: '#bbf7d0', badge: '#15803d' }, // Crisp Shamrock
  { bg: '#faf5ff', text: '#581c87', border: '#e9d5ff', chip: '#f3e8ff', badge: '#7e22ce' }, // Velvet Orchid
  { bg: '#e0f7fa', text: '#006064', border: '#80deea', chip: '#b2ebf2', badge: '#00838f' }, // Deep Cyan
];

function getCellPaperCode(col, rowIdx) {
  if (!col) return '';
  const cp = Array.isArray(col.cell_papers) && rowIdx < col.cell_papers.length
    ? col.cell_papers[rowIdx]
    : '';
  if (cp && cp !== 'Buffer') return cp;
  return col.paper && col.paper !== '—' && !String(col.paper).includes('Vacant') ? col.paper : '';
}

function getColumnDistinctPapers(col) {
  if (!col) return [];
  const seen = [];
  const addCode = (c) => {
    const val = String(c || '').trim();
    if (val && val !== '—' && val !== 'Buffer' && !val.includes('Vacant') && !seen.includes(val)) {
      seen.push(val);
    }
  };
  if (Array.isArray(col.cell_papers) && col.cell_papers.length > 0) {
    (col.roll_nos || []).forEach((r, idx) => {
      const rv = String(r || '').trim();
      if (rv && rv.toLowerCase() !== 'buffer') {
        addCode(col.cell_papers[idx] || col.paper);
      }
    });
  }
  if (seen.length === 0 && Array.isArray(col.papers) && col.papers.length > 0) {
    col.papers.forEach(addCode);
  }
  if (seen.length === 0) {
    addCode(col.paper);
  }
  return seen;
}

function orderRoomsCoursesFirst(planObj) {
  if (!planObj || !Array.isArray(planObj.rooms)) return planObj;
  const isLabRoom = (r) => {
    if (r?.is_theory_in_lab) return false;
    return /lab/i.test(r?.room_name || r?.name || '') || r?.room_type === 'lab';
  };
  return {
    ...planObj,
    rooms: [
      ...planObj.rooms.filter((r) => !isLabRoom(r)),
      ...planObj.rooms.filter((r) => isLabRoom(r)),
    ],
  };
}

function getCourseColor(code, roomCourses = []) {
  if (!code || code === '—' || code.includes('Vacant')) return null;
  if (Array.isArray(roomCourses) && roomCourses.length > 0) {
    const idx = roomCourses.indexOf(code);
    if (idx >= 0) {
      return COURSE_PALETTE[idx % COURSE_PALETTE.length];
    }
  }
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = (hash << 5) - hash + clean.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % COURSE_PALETTE.length;
  return COURSE_PALETTE[idx];
}

export default function SeatingPlanPage({ slots = [], datesheet = { datesheet: [] }, courses = [], students = [], rooms = [], planGenerating = false }) {
  const [selectedSlotId, setSelectedSlotId] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [examType, setExamType] = useState('theory');
  const [plan, setPlan] = useState(null);
  const [duties, setDuties] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Student finder (roll no, name, batch or section) and roll-slip preview
  const [findQuery, setFindQuery] = useState('');
  const [isFindOpen, setIsFindOpen] = useState(false);
  const [slipModal, setSlipModal] = useState(null); // { roll, loading, data, error }
  const [highlightedDesk, setHighlightedDesk] = useState(null); // { roomId, roomName, colIdx, colNo, rowIdx, rowNo, roll }

  // Interactive Editing State
  const [isEditMode, setIsEditMode] = useState(false);
  const [selectedSeat, setSelectedSeat] = useState(null); // { roomIdx, colIdx, rowIdx, roll, roomName, columnNo, ... }
  const [hasChanges, setHasChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [transferModal, setTransferModal] = useState(null); // { sourceRoomIdx, sourceRoomName, targetRoomIdx }
  const [saveSuccessMsg, setSaveSuccessMsg] = useState('');

  // Bulk print state
  const [isPrintingAll, setIsPrintingAll] = useState(false);
  const [bulkPlans, setBulkPlans] = useState([]);
  const [bulkScope, setBulkScope] = useState('date'); // 'date' | 'all'
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [printScope, setPrintScope] = useState('current'); // 'current' | 'date' | 'all'
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const seatingExportRef = useRef(null);

  useEffect(() => {
    const closeExportMenu = (e) => {
      if (seatingExportRef.current && !seatingExportRef.current.contains(e.target)) {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', closeExportMenu);
    return () => document.removeEventListener('mousedown', closeExportMenu);
  }, []);

  // Venue Directory States (Quick Navigation)
  const [venueFilter, setVenueFilter] = useState('all'); // 'all' | 'hall' | 'lab'
  const [venueViewMode, setVenueViewMode] = useState('grid'); // 'grid' | 'table'
  const [isVenueDirectoryOpen, setIsVenueDirectoryOpen] = useState(false);

  // Room Utilization Notification / Alerts State
  const [isNotificationOpen, setIsNotificationOpen] = useState(false);
  const [hasSeenNotifications, setHasSeenNotifications] = useState(false);
  const [checkedAlerts, setCheckedAlerts] = useState({});
  const [dismissedAlerts, setDismissedAlerts] = useState({});
  const notificationRef = useRef(null);

  const typedSlots = useMemo(() => {
    const activeIds = new Set(
      ((datesheet && datesheet.datesheet) || []).map((d) => d.slot_id).filter(Boolean)
    );
    const baseSlots = activeIds.size > 0 ? slots.filter((s) => activeIds.has(s.id)) : slots;
    return baseSlots.filter((s) => (s.slot_type === 'lab') === (examType === 'lab'));
  }, [slots, datesheet, examType]);

  const distinctDates = useMemo(() => {
    return Array.from(new Set(typedSlots.map((s) => s.date))).filter(Boolean);
  }, [typedSlots]);

  const courseMap = useMemo(() => {
    const map = {};
    (courses || []).forEach((c) => {
      map[c.code] = c.instructor;
    });
    ((datesheet && datesheet.datesheet) || []).forEach((d) => {
      if (!map[d.course_code] && d.instructor) {
        map[d.course_code] = d.instructor;
      }
    });
    return map;
  }, [courses, datesheet]);

  // Set default slot & date if none selected
  useEffect(() => {
    if (typedSlots.length > 0) {
      if (!selectedSlotId || !typedSlots.some((s) => s.id === selectedSlotId)) {
        setSelectedSlotId(typedSlots[0].id);
        setSelectedDate(typedSlots[0].date);
      } else if (!selectedDate) {
        const found = typedSlots.find((s) => s.id === selectedSlotId);
        if (found) setSelectedDate(found.date);
      }
    } else {
      setSelectedSlotId('');
      setSelectedDate('');
      setPlan(null);
    }
  }, [typedSlots, selectedSlotId, selectedDate]);

  const availableSlotsForDate = useMemo(() => {
    if (!selectedDate) return typedSlots;
    const forDate = typedSlots.filter((s) => s.date === selectedDate);
    return forDate.length > 0 ? forDate : typedSlots;
  }, [typedSlots, selectedDate]);

  const currentSlot = useMemo(() => {
    return typedSlots.find((s) => s.id === selectedSlotId);
  }, [typedSlots, selectedSlotId]);

  const activeRooms = useMemo(() => {
    if (!plan || !plan.rooms) return [];
    return plan.rooms.filter((r) => isEditMode || (r.seated || 0) > 0);
  }, [plan, isEditMode]);

  const hallsCount = useMemo(() => {
    return activeRooms.filter((r) => !(/lab/i.test(r.room_name || '') || r.room_type === 'lab')).length;
  }, [activeRooms]);

  const labsCount = useMemo(() => {
    return activeRooms.filter((r) => /lab/i.test(r.room_name || '') || r.room_type === 'lab').length;
  }, [activeRooms]);

  const filteredRooms = useMemo(() => {
    if (venueFilter === 'hall') {
      return activeRooms.filter((r) => !(/lab/i.test(r.room_name || '') || r.room_type === 'lab'));
    }
    if (venueFilter === 'lab') {
      return activeRooms.filter((r) => /lab/i.test(r.room_name || '') || r.room_type === 'lab');
    }
    return activeRooms;
  }, [activeRooms, venueFilter]);

  const totalSeatedInSlot = useMemo(() => {
    return activeRooms.reduce((sum, r) => sum + (r.seated || 0), 0);
  }, [activeRooms]);

  const totalStaffedInSlot = useMemo(() => {
    const currentSlotId = plan?.slot_id || selectedSlotId;
    const activeRoomIds = new Set(activeRooms.map((r) => r.room_id));
    const activeRoomNames = new Set(activeRooms.map((r) => (r.room_name || '').toLowerCase().trim()));
    const matchedDuties = duties.filter(
      (d) =>
        d.slot_id === currentSlotId &&
        (activeRoomIds.has(d.room_id) ||
          (d.room_name && activeRoomNames.has(d.room_name.toLowerCase().trim())))
    );
    return matchedDuties.length;
  }, [activeRooms, duties, plan, selectedSlotId]);

  // Low-fill detection: rooms where seated ≤ 20% of total usable seats
  const lowFillRooms = useMemo(() => {
    return activeRooms.filter((r) => {
      const totalUsable =
        Number(r.total_usable_seats) ||
        (Number(r.capacity || r.rows * r.columns || 0) + Number(r.reserve_capacity || 0));
      const pct = totalUsable > 0 ? (Number(r.seated || 0) / totalUsable) : 1;
      return totalUsable > 0 && pct <= 0.2 && Number(r.seated || 0) > 0;
    });
  }, [activeRooms]);

  // Room Utilization & Policy Alerts (< 50% capacity utilized OR Theory Paper in Lab)
  const roomAlerts = useMemo(() => {
    if (!activeRooms || activeRooms.length === 0) return [];
    return activeRooms
      .map((r) => {
        const seated = Number(r.seated || 0);
        const cap = Number(r.usable_capacity || r.capacity || (r.rows && r.columns ? r.rows * r.columns : 0) || 0);
        const pct = cap > 0 ? seated / cap : 1;
        const isLab = /lab/i.test(r.room_name || '') || r.room_type === 'lab';
        const isTheoryInLab = Boolean(r.is_theory_in_lab);
        return {
          roomId: r.room_id,
          roomName: r.room_name,
          seated,
          capacity: cap,
          utilization: pct,
          isLab,
          isTheoryInLab,
        };
      })
      .filter((item) => (item.seated > 0 && item.capacity > 0 && item.utilization < 0.5) || item.isTheoryInLab);
  }, [activeRooms]);

  const visibleAlerts = useMemo(() => {
    return roomAlerts.filter((a) => !dismissedAlerts[a.roomId]);
  }, [roomAlerts, dismissedAlerts]);

  const unreadAlertsCount = visibleAlerts.length;

  // Reset alert and finder states when slot changes
  useEffect(() => {
    setHasSeenNotifications(false);
    setCheckedAlerts({});
    setDismissedAlerts({});
    setIsNotificationOpen(false);
    setFindQuery('');
    setIsFindOpen(false);
    setHighlightedDesk(null);
  }, [selectedSlotId]);

  // Add student lookup by roll number for seat tooltips and roll-slip preview
  const studentByRoll = useMemo(() => {
    const map = {};
    (students || []).forEach((s) => {
      if (s && s.roll_no) map[String(s.roll_no).trim().toUpperCase()] = s;
    });
    return map;
  }, [students]);

  const planSeatIndex = useMemo(() => {
    if (!plan) return [];
    const list = [];
    (plan.rooms || []).forEach((room) => {
      const sheet = room.seating_sheet;
      if (!sheet) return;
      const hasBufferRow =
        (Number(room.reserve_capacity || 0) > 0 || room.has_buffer_row) &&
        Number(room.capacity || 0) >= 50;
      const maxRows = Math.max(
        room.rows || 0,
        ...(sheet.columns || []).map((c) => (c.roll_nos || []).length),
        0
      );
      (sheet.columns || []).forEach((col, cIdx) => {
        (col.roll_nos || []).forEach((roll, rIdx) => {
          const rv = String(roll || '').trim();
          if (!rv || rv.toLowerCase() === 'buffer') return;
          if (hasBufferRow && rIdx === maxRows - 1) return;
          list.push({
            roll: rv,
            roomId: room.room_id,
            roomName: room.room_name,
            colIdx: cIdx,
            colNo: col.column_no,
            rowIdx: rIdx,
            rowNo: rIdx + 1,
            paper: getCellPaperCode(col, rIdx) || col.paper || '',
          });
        });
      });
    });
    return list;
  }, [plan]);

  const findResults = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return planSeatIndex
      .filter((seat) => {
        const stu = studentByRoll[seat.roll.toUpperCase()] || {};
        return (
          seat.roll.toLowerCase().includes(q) ||
          (stu.name || '').toLowerCase().includes(q) ||
          (stu.father_name || '').toLowerCase().includes(q) ||
          `${stu.program || ''} ${stu.batch || ''} ${stu.section || ''}`.toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [findQuery, planSeatIndex, studentByRoll]);

  const resetFinder = () => {
    setFindQuery('');
    setIsFindOpen(false);
  };

  const focusSeat = (roomId, roll) => {
    if (!plan || !roomId || !roll) return;
    const room = (plan.rooms || []).find((r) => r.room_id === roomId);
    if (!room || !room.seating_sheet) return;

    for (let cIdx = 0; cIdx < room.seating_sheet.columns.length; cIdx++) {
      const col = room.seating_sheet.columns[cIdx];
      const rIdx = (col.roll_nos || []).findIndex(
        (r) => (r || '').trim().toLowerCase() === roll.trim().toLowerCase()
      );
      if (rIdx !== -1) {
        setHighlightedDesk({
          roomId: room.room_id,
          roomName: room.room_name,
          colIdx: cIdx,
          colNo: col.column_no,
          rowIdx: rIdx,
          rowNo: rIdx + 1,
          roll,
        });

        setTimeout(() => {
          const elem = document.getElementById(`cell-${room.room_id}-${cIdx}-${rIdx}`);
          if (elem) {
            elem.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 100);

        setTimeout(() => {
          setHighlightedDesk(null);
        }, 6000);
        return;
      }
    }
  };

  const openRollSlip = useCallback(async (roll) => {
    if (!roll) return;
    setSlipModal({ roll, loading: true, data: null, error: '' });
    try {
      const res = await fetch(`/api/roll-slip/${encodeURIComponent(roll)}`);
      if (!res.ok) {
        throw new Error(
          res.status === 404 ? 'No roll slip found for this student.' : `Roll slip could not be loaded (${res.status}).`
        );
      }
      const data = await res.json();
      setSlipModal({ roll, loading: false, data, error: '' });
    } catch (err) {
      setSlipModal({ roll, loading: false, data: null, error: err.message || 'Roll slip could not be loaded.' });
    }
  }, []);

  // Click outside to close notification popup
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (notificationRef.current && !notificationRef.current.contains(event.target)) {
        setIsNotificationOpen(false);
      }
    };
    if (isNotificationOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isNotificationOpen]);

  const handleCheckRoom = (roomId) => {
    setCheckedAlerts((prev) => ({ ...prev, [roomId]: true }));
    const element = document.getElementById(`room-sheet-${roomId}`);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      element.style.transition = 'box-shadow 0.3s ease, border-color 0.3s ease';
      element.style.boxShadow = '0 0 0 4px #2563eb';
      element.style.borderColor = '#2563eb';
      setTimeout(() => {
        element.style.boxShadow = '';
        element.style.borderColor = '';
      }, 2500);
    }
  };

  const handleDismissAlert = (roomId) => {
    setDismissedAlerts((prev) => ({ ...prev, [roomId]: true }));
  };

  // Per-room state for reserve consolidation actions
  const [reserveApplied, setReserveApplied] = useState({});
  const [dismissedLowFill, setDismissedLowFill] = useState(false);

  const roomMasterMap = useMemo(() => {
    const map = {};
    (rooms || []).forEach((r) => {
      if (r?.id) map[r.id] = r;
      if (r?.name) map[r.name] = r;
    });
    return map;
  }, [rooms]);

  const handleConsolidateLowFillRoom = async (sourceRoomId) => {
    if (!plan?.rooms?.length) return;
    const nextPlan = JSON.parse(JSON.stringify(plan));
    const source = nextPlan.rooms.find((r) => r.room_id === sourceRoomId);
    if (!source) return;

    const sourceStudents = [];
    (source.seating_sheet?.columns || []).forEach((col) => {
      (col.roll_nos || []).forEach((roll, ri) => {
        const v = String(roll || '').trim();
        if (v) {
          sourceStudents.push({
            roll: v,
            paper: col.paper,
            course_code: col.course_code,
            instructor: col.instructor,
            paper_header: col.paper_header,
          });
          col.roll_nos[ri] = '';
        }
      });
      col.paper = '—';
      col.paper_header = '— (Vacant)';
      col.instructor = '';
      col.course_code = '';
    });

    if (sourceStudents.length === 0) {
      setReserveApplied((prev) => ({ ...prev, [sourceRoomId]: true }));
      return;
    }

    const sourceIsLab = /lab/i.test(source.room_name || '') || source.room_type === 'lab';
    const targets = nextPlan.rooms.filter((r) => {
      if (r.room_id === sourceRoomId) return false;
      const targetIsLab = /lab/i.test(r.room_name || '') || r.room_type === 'lab';
      return sourceIsLab ? targetIsLab : !targetIsLab;
    });
    if (!targets.length) {
      setErrorMsg(
        sourceIsLab
          ? 'No other labs are available to absorb this lab. Students in labs must be adjusted within other labs only.'
          : 'No other examination halls/rooms are available to absorb this room into reserve seats.'
      );
      return;
    }

    const ensureRoomMeta = (room) => {
      const master = roomMasterMap[room.room_id] || roomMasterMap[room.room_name] || {};
      const reserve = Number(room.reserve_capacity ?? master.reserve_capacity ?? 0);
      const baseCap = Number(room.capacity || room.rows * room.columns || 0);
      room.reserve_capacity = reserve;
      room.total_usable_seats = baseCap + reserve;
      room.capacity = baseCap;
      room.usable_capacity = Number(room.usable_capacity || baseCap);
      if (!room.seating_sheet || !Array.isArray(room.seating_sheet.columns)) {
        room.seating_sheet = { columns: [] };
      }
    };
    targets.forEach(ensureRoomMeta);
    ensureRoomMeta(source);

    let studentIdx = 0;

    const tryPlaceInRoom = (room) => {
      const cols = room.seating_sheet.columns || [];
      if (!cols.length) return;
      const maxRowsNow = Math.max(room.rows || 0, ...cols.map((c) => (c.roll_nos || []).length), 0);
      const hasBuffer = Boolean(room.has_buffer_row || (Number(room.capacity || 0) >= 50 && Number(room.reserve_capacity || 0) > 0));

      // Fill existing empty cells only — never add rows to a room.
      for (let r = 0; r < maxRowsNow && studentIdx < sourceStudents.length; r++) {
        for (let c = 0; c < cols.length && studentIdx < sourceStudents.length; c++) {
          const col = cols[c];
          while ((col.roll_nos || []).length <= r) col.roll_nos.push('');
          if (hasBuffer) {
            const colHeight = Number(room.column_heights?.[c] ?? room.rows ?? 0);
            if (colHeight > 0 && r === colHeight - 1) continue;
          }
          if (!String(col.roll_nos[r] || '').trim()) {
            const st = sourceStudents[studentIdx++];
            col.roll_nos[r] = st.roll;
            if (!col.paper || col.paper === '—' || String(col.paper).includes('Vacant')) {
              col.paper = st.paper;
              col.course_code = st.course_code;
              col.instructor = st.instructor;
              col.paper_header = st.paper_header;
            }
          }
        }
      }

      room.seated = cols.reduce((acc, c) => acc + (c.roll_nos || []).filter((x) => String(x || '').trim()).length, 0);
      room.utilisation_pct =
        room.usable_capacity > 0 ? Math.round((room.seated / room.usable_capacity) * 1000) / 10 : 0;
    };

    for (const target of targets) {
      if (studentIdx >= sourceStudents.length) break;
      tryPlaceInRoom(target);
    }

    source.seated = 0;
    source.utilisation_pct = 0;

    if (studentIdx < sourceStudents.length) {
      setErrorMsg(
        `Could not consolidate all students from ${source.room_name}. ${sourceStudents.length - studentIdx} student(s) remain; use Edit Seating Plan to place them manually.`
      );
      // Put remaining students back into source first column(s) so none are lost
      let backIdx = studentIdx;
      const cols = source.seating_sheet?.columns || [];
      if (cols.length) {
        let r = 0;
        while (backIdx < sourceStudents.length) {
          for (let c = 0; c < cols.length && backIdx < sourceStudents.length; c++) {
            const col = cols[c];
            while ((col.roll_nos || []).length <= r) col.roll_nos.push('');
            const st = sourceStudents[backIdx++];
            col.roll_nos[r] = st.roll;
            col.paper = st.paper;
            col.course_code = st.course_code;
            col.instructor = st.instructor;
            col.paper_header = st.paper_header;
          }
          r += 1;
        }
        source.seated = sourceStudents.length - studentIdx;
      }
      setPlan(nextPlan);
      setHasChanges(true);
      return;
    }

    setPlan(nextPlan);
    setHasChanges(true);
    setReserveApplied((prev) => ({ ...prev, [sourceRoomId]: true }));
    setSaveSuccessMsg(
      `Consolidated ${sourceStudents.length} student(s) from ${source.room_name} into reserve/available seats of other halls. Save changes to sync datesheet and invigilation roster.`
    );
  };

  const handleDateChange = (newDate) => {
    if (isEditMode && hasChanges) {
      if (!window.confirm('You have unsaved changes in the current seating plan. Discard and switch date?')) {
        return;
      }
    }
    setIsEditMode(false);
    setSelectedSeat(null);
    setHasChanges(false);
    setSelectedDate(newDate);
    const slotsForDate = typedSlots.filter((s) => s.date === newDate);
    if (slotsForDate.length > 0) {
      setSelectedSlotId(slotsForDate[0].id);
    }
    setBulkPlans([]);
  };

  const handleTimeChange = (newSlotId) => {
    if (isEditMode && hasChanges) {
      if (!window.confirm('You have unsaved changes in the current seating plan. Discard and switch slot?')) {
        return;
      }
    }
    setIsEditMode(false);
    setSelectedSeat(null);
    setHasChanges(false);
    setSelectedSlotId(newSlotId);
    const found = typedSlots.find((s) => s.id === newSlotId);
    if (found && found.date !== selectedDate) {
      setSelectedDate(found.date);
    }
    setBulkPlans([]);
  };

  const dateOptionLabel = (dStr) => {
    const idx = distinctDates.indexOf(dStr);
    return idx >= 0 ? `Day ${idx + 1} · ${formatDateLabel(dStr)}` : formatDateLabel(dStr);
  };

  const formatDateLabel = (dStr) => {
    try {
      const d = new Date(dStr + 'T00:00:00');
      return d.toLocaleDateString('en-US', {
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return dStr;
    }
  };

  // Load single plan when selectedSlotId changes
  const fetchPlan = async (slotId) => {
    if (!slotId) return;
    setIsLoading(true);
    setErrorMsg('');
    try {
      const data = await seatingService.getSeatingPlan(slotId);
      setPlan(orderRoomsCoursesFirst(data));
      setSelectedSeat(null);
      setHasChanges(false);
    } catch (err) {
      setPlan(null);
      setErrorMsg(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchDuties = useCallback(async () => {
    try {
      const res = await fetch('/api/invigilation/duties');
      if (res.ok) {
        const data = await res.json();
        setDuties(Array.isArray(data) ? data : []);
      }
    } catch {
      // duty roster may be empty initially
    }
  }, []);

  useEffect(() => {
    if (selectedSlotId) {
      fetchPlan(selectedSlotId);
      fetchDuties();
    }
  }, [selectedSlotId, fetchDuties]);

  const handleRegenerate = async () => {
    if (!selectedSlotId) return;
    setIsLoading(true);
    try {
      const data = await seatingService.regeneratePlan(selectedSlotId, examType);
      setPlan(orderRoomsCoursesFirst(data));
      setSelectedSeat(null);
      setHasChanges(false);
      setSaveSuccessMsg('Seating plan reset to algorithmic default.');
      setTimeout(() => setSaveSuccessMsg(''), 5000);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  // Save customized plan to SQLite backend
  const handleSaveCustomPlan = async () => {
    if (!plan || !selectedSlotId) return;
    setIsSaving(true);
    setErrorMsg('');
    setSaveSuccessMsg('');
    try {
      const result = await seatingService.saveCustomPlan(plan);
      setPlan(result.plan);
      setHasChanges(false);
      setIsEditMode(false);
      setSelectedSeat(null);
      setSaveSuccessMsg('Seating plan saved successfully! Datesheet room allocations have been synchronized.');
      setTimeout(() => setSaveSuccessMsg(''), 7000);
    } catch (err) {
      setErrorMsg(err.message || 'Error occurred while saving seating plan.');
    } finally {
      setIsSaving(false);
    }
  };

  // Keyboard shortcut: Press Enter to save changes while in Edit Mode
  useEffect(() => {
    if (!isEditMode) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Enter') {
        const tag = (e.target?.tagName || '').toLowerCase();
        if (tag === 'textarea' || (tag === 'input' && e.target.type !== 'button' && e.target.type !== 'submit')) {
          return;
        }
        if (transferModal || isPrintModalOpen) return;

        if (hasChanges && !isSaving) {
          e.preventDefault();
          handleSaveCustomPlan();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEditMode, hasChanges, isSaving, transferModal, isPrintModalOpen, plan, selectedSlotId]);

  // Cell Click / Move / Swap logic
  const handleCellClick = (roomIdx, colIdx, rowIdx) => {
    if (!isEditMode) return;

    const room = plan.rooms[roomIdx];
    if (!room || !room.seating_sheet || !room.seating_sheet.columns) return;
    const col = room.seating_sheet.columns[colIdx];
    if (!col) return;
    const roll = (col.roll_nos[rowIdx] || '').trim();

    if (!selectedSeat) {
      // Must select an occupied seat first
      if (!roll) return;
      setSelectedSeat({
        roomIdx,
        colIdx,
        rowIdx,
        roll,
        roomName: room.room_name,
        columnNo: col.column_no,
        paper: getCellPaperCode(col, rowIdx) || col.paper,
        instructor: (Array.isArray(col.cell_teachers) && col.cell_teachers[rowIdx]) || col.instructor,
        paper_header: col.paper_header,
      });
    } else {
      // Clicking the already-selected seat deselects it
      if (
        selectedSeat.roomIdx === roomIdx &&
        selectedSeat.colIdx === colIdx &&
        selectedSeat.rowIdx === rowIdx
      ) {
        setSelectedSeat(null);
        return;
      }

      // Execute Move or Swap
      const nextPlan = JSON.parse(JSON.stringify(plan));
      const srcRoom = nextPlan.rooms[selectedSeat.roomIdx];
      const srcCol = srcRoom.seating_sheet.columns[selectedSeat.colIdx];
      const dstRoom = nextPlan.rooms[roomIdx];
      const dstCol = dstRoom.seating_sheet.columns[colIdx];

      while (srcCol.roll_nos.length <= selectedSeat.rowIdx) srcCol.roll_nos.push('');
      while (dstCol.roll_nos.length <= rowIdx) dstCol.roll_nos.push('');

      const srcRoll = selectedSeat.roll;
      const dstRoll = (dstCol.roll_nos[rowIdx] || '').trim();

      // Swap roll numbers
      srcCol.roll_nos[selectedSeat.rowIdx] = dstRoll;
      dstCol.roll_nos[rowIdx] = srcRoll;

      // Keep per-cell paper & teacher aligned when moving/swapping
      const ensureCellArrays = (c) => {
        if (!Array.isArray(c.cell_papers)) {
          c.cell_papers = (c.roll_nos || []).map((r) => (String(r || '').trim() ? (c.paper || '') : ''));
        }
        if (!Array.isArray(c.cell_teachers)) {
          c.cell_teachers = (c.roll_nos || []).map((r) => (String(r || '').trim() ? (c.instructor || '') : ''));
        }
        while (c.cell_papers.length < c.roll_nos.length) c.cell_papers.push('');
        while (c.cell_teachers.length < c.roll_nos.length) c.cell_teachers.push('');
      };
      ensureCellArrays(srcCol);
      ensureCellArrays(dstCol);
      const srcCellPaper = srcCol.cell_papers[selectedSeat.rowIdx] || selectedSeat.paper || '';
      const srcCellTeacher = srcCol.cell_teachers[selectedSeat.rowIdx] || selectedSeat.instructor || '';
      const dstCellPaper = dstRoll ? (dstCol.cell_papers[rowIdx] || dstCol.paper || '') : '';
      const dstCellTeacher = dstRoll ? (dstCol.cell_teachers[rowIdx] || dstCol.instructor || '') : '';
      srcCol.cell_papers[selectedSeat.rowIdx] = dstCellPaper;
      srcCol.cell_teachers[selectedSeat.rowIdx] = dstCellTeacher;
      dstCol.cell_papers[rowIdx] = srcRoll ? srcCellPaper : '';
      dstCol.cell_teachers[rowIdx] = srcRoll ? srcCellTeacher : '';

      // Metadata propagation for newly occupied destination column
      if ((!dstCol.paper || dstCol.paper === '—' || dstCol.paper.includes('Vacant')) && srcRoll) {
        dstCol.paper = srcCellPaper || selectedSeat.paper;
        dstCol.instructor = srcCellTeacher || selectedSeat.instructor;
        dstCol.paper_header = selectedSeat.paper_header;
      }
      dstCol.papers = getColumnDistinctPapers(dstCol);
      srcCol.papers = getColumnDistinctPapers(srcCol);
      if (srcCol.papers.length > 0 && (!srcCol.paper || srcCol.paper === '—' || String(srcCol.paper).includes('Vacant'))) {
        srcCol.paper = srcCol.papers[0];
      }

      // If source column is now empty, mark as vacant
      const srcRemaining = srcCol.roll_nos.filter((r) => r && r.trim()).length;
      if (srcRemaining === 0 && !dstRoll) {
        srcCol.paper = '—';
        srcCol.paper_header = '— (Vacant)';
      }

      // Recalculate seated counts
      srcRoom.seated = srcRoom.seating_sheet.columns.reduce(
        (acc, c) => acc + c.roll_nos.filter((r) => r && r.trim()).length,
        0
      );
      dstRoom.seated = dstRoom.seating_sheet.columns.reduce(
        (acc, c) => acc + c.roll_nos.filter((r) => r && r.trim()).length,
        0
      );

      setPlan(nextPlan);
      setHasChanges(true);
      setSelectedSeat(null);
    }
  };

  // Add extra row to a room to allow extra capacity
  const handleAddRow = (roomIdx) => {
    const nextPlan = JSON.parse(JSON.stringify(plan));
    const r = nextPlan.rooms[roomIdx];
    const currentMax = Math.max(r.rows || 0, ...r.seating_sheet.columns.map((c) => c.roll_nos.length), 0);
    const newRows = currentMax + 1;
    r.rows = newRows;
    const colCount = r.columns || r.seating_sheet.columns.length;
    r.capacity = (r.capacity || 25) + colCount;
    r.usable_capacity = r.capacity;
    r.seating_sheet.columns.forEach((c) => {
      while (c.roll_nos.length < newRows) {
        c.roll_nos.push('');
      }
    });
    setPlan(nextPlan);
    setHasChanges(true);
  };

  // Transfer all seated students from one room to another
  const handleExecuteTransfer = () => {
    if (!transferModal || transferModal.targetRoomIdx === undefined) return;
    const { sourceRoomIdx, targetRoomIdx } = transferModal;
    if (sourceRoomIdx === targetRoomIdx) return;

    const nextPlan = JSON.parse(JSON.stringify(plan));
    const srcRoom = nextPlan.rooms[sourceRoomIdx];
    const dstRoom = nextPlan.rooms[targetRoomIdx];

    // Collect all students from srcRoom
    const students = [];
    srcRoom.seating_sheet.columns.forEach((col) => {
      col.roll_nos.forEach((roll, ri) => {
        if (roll && roll.trim()) {
          students.push({
            roll: roll.trim(),
            paper: col.paper,
            instructor: col.instructor,
            paper_header: col.paper_header,
          });
          col.roll_nos[ri] = '';
        }
      });
      col.paper = '—';
      col.paper_header = '— (Vacant)';
    });

    if (students.length === 0) {
      setTransferModal(null);
      return;
    }

    let studentIdx = 0;
    const maxRowsDst = Math.max(dstRoom.rows || 0, ...dstRoom.seating_sheet.columns.map((c) => c.roll_nos.length), 0);

    // 1. Fill empty cells in dstRoom
    for (let r = 0; r < maxRowsDst && studentIdx < students.length; r++) {
      for (let c = 0; c < dstRoom.seating_sheet.columns.length && studentIdx < students.length; c++) {
        const col = dstRoom.seating_sheet.columns[c];
        while (col.roll_nos.length <= r) col.roll_nos.push('');
        if (!col.roll_nos[r] || !col.roll_nos[r].trim()) {
          const st = students[studentIdx++];
          col.roll_nos[r] = st.roll;
          if (!col.paper || col.paper === '—' || col.paper.includes('Vacant')) {
            col.paper = st.paper;
            col.instructor = st.instructor;
            col.paper_header = st.paper_header;
          }
        }
      }
    }

    // 2. Expand rows in dstRoom if more capacity is required
    while (studentIdx < students.length) {
      const newRowIdx = Math.max(dstRoom.rows || 0, ...dstRoom.seating_sheet.columns.map((c) => c.roll_nos.length), 0);
      dstRoom.rows = newRowIdx + 1;
      dstRoom.capacity = (dstRoom.capacity || 25) + dstRoom.seating_sheet.columns.length;
      dstRoom.usable_capacity = dstRoom.capacity;
      for (let c = 0; c < dstRoom.seating_sheet.columns.length && studentIdx < students.length; c++) {
        const col = dstRoom.seating_sheet.columns[c];
        while (col.roll_nos.length <= newRowIdx) col.roll_nos.push('');
        const st = students[studentIdx++];
        col.roll_nos[newRowIdx] = st.roll;
        if (!col.paper || col.paper === '—' || col.paper.includes('Vacant')) {
          col.paper = st.paper;
          col.instructor = st.instructor;
          col.paper_header = st.paper_header;
        }
      }
    }

    // Recalculate seated counts
    srcRoom.seated = 0;
    dstRoom.seated = dstRoom.seating_sheet.columns.reduce(
      (acc, c) => acc + c.roll_nos.filter((r) => r && r.trim()).length,
      0
    );

    setPlan(nextPlan);
    setHasChanges(true);
    setTransferModal(null);
    setSaveSuccessMsg(
      `Transferred ${students.length} students from ${srcRoom.room_name} to ${dstRoom.room_name}. Click 'Save Changes' to update the datesheet.`
    );
  };

  // Clear selected seat
  const handleClearSelectedSeat = () => {
    if (!selectedSeat) return;
    const nextPlan = JSON.parse(JSON.stringify(plan));
    const srcRoom = nextPlan.rooms[selectedSeat.roomIdx];
    const srcCol = srcRoom.seating_sheet.columns[selectedSeat.colIdx];
    srcCol.roll_nos[selectedSeat.rowIdx] = '';
    const remaining = srcCol.roll_nos.filter((r) => r && r.trim()).length;
    if (remaining === 0) {
      srcCol.paper = '—';
      srcCol.paper_header = '— (Vacant)';
    }
    srcRoom.seated = srcRoom.seating_sheet.columns.reduce(
      (acc, c) => acc + c.roll_nos.filter((r) => r && r.trim()).length,
      0
    );
    setPlan(nextPlan);
    setHasChanges(true);
    setSelectedSeat(null);
  };

  // Fetch and print all plans for day or entire schedule
  const handlePrintAll = async (scope = 'date') => {
    const targetSlots = scope === 'all'
      ? slots
      : slots.filter((s) => s.date === selectedDate);

    if (!targetSlots.length) {
      setErrorMsg('No examination slots found for the selected printing scope.');
      return;
    }

    setIsPrintingAll(true);
    setBulkScope(scope);
    setErrorMsg('');

    try {
      const responses = await Promise.all(
        targetSlots.map((s) =>
          fetch(`/api/seating-plan?slot_id=${s.id}`).then((r) => (r.ok ? r.json() : null))
        )
      );
      const loadedPlans = responses.filter(Boolean).map(orderRoomsCoursesFirst);
      if (!loadedPlans.length) {
        throw new Error('Unable to generate seating sheets for the selected slots.');
      }

      setBulkPlans(loadedPlans);

      // Give React a tick to mount all the sheets into the DOM before opening the print dialog
      setTimeout(() => {
        window.print();
        setIsPrintingAll(false);
      }, 400);
    } catch (err) {
      setErrorMsg(err.message || 'Error occurred while loading bulk seating sheets.');
      setIsPrintingAll(false);
    }
  };

  const handleExecutePrint = () => {
    setIsPrintModalOpen(false);
    if (printScope === 'current') {
      setBulkPlans([]);
      setTimeout(() => window.print(), 120);
    } else if (printScope === 'date') {
      handlePrintAll('date');
    } else if (printScope === 'all') {
      handlePrintAll('all');
    }
  };

  const renderDcsSheets = (planData) => {
    if (!planData || !planData.rooms || !planData.rooms.length) {
      return (
        <div
          className="card-table-wrapper"
          style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--itms-text-muted)' }}
        >
          No rooms or seating allocations found for this examination slot.
        </div>
      );
    }

    // Filter out vacated rooms in non-edit mode
    const roomsToRender = isEditMode
      ? planData.rooms
      : planData.rooms.filter((r) => (r.seated || 0) > 0);

    // Session-wide consistent color list across ALL rooms in this timeslot
    const sessionCourses = [];
    roomsToRender.forEach((rm) => {
      const rmSheet = rm?.seating_sheet;
      if (!rmSheet || !Array.isArray(rmSheet.columns)) return;
      rmSheet.columns.forEach((col) => {
        getColumnDistinctPapers(col).forEach((code) => {
          if (!sessionCourses.includes(code)) {
            sessionCourses.push(code);
          }
        });
      });
    });

    return roomsToRender.map((room, roomIdx) => {
      const sheet = room.seating_sheet;
      if (!sheet || !sheet.columns) return null;
      const roomCourses = [];
      (sheet.columns || []).forEach((col) => {
        getColumnDistinctPapers(col).forEach((code) => {
          if (!roomCourses.includes(code)) {
            roomCourses.push(code);
          }
        });
      });
      const maxRows = Math.max(room.rows || 0, ...sheet.columns.map((c) => c.roll_nos.length), 0);
      const isRoomEmpty = (room.seated || 0) === 0;

      const hasBufferRow = Boolean(
        (Number(room.reserve_capacity || 0) > 0 || room.has_buffer_row) &&
        Number(room.capacity || 0) >= 50
      );
      const bufferSeatsCount = hasBufferRow ? Number(room.reserve_capacity || room.columns || 0) : 0;

      const currentSlotId = planData.slot_id || selectedSlotId;
      const dutyMatches = duties.filter(
        (d) =>
          d.slot_id === currentSlotId &&
          (d.room_id === room.room_id ||
            (d.room_name &&
              room.room_name &&
              d.room_name.trim().toLowerCase() === room.room_name.trim().toLowerCase()))
      );
      const roomInvigilators =
        dutyMatches.length > 0
          ? dutyMatches
          : (room.invigilation || []).length > 0
            ? room.invigilation
            : (room.invigilators || []).map((name) => ({ instructor: name, duty_type: 'hall' }));

      return (
        <div
          key={`${planData.slot_id || planData.date}-${room.room_id}`}
          id={`room-sheet-${room.room_id}`}
          className="dcs-seating-sheet"
          style={isRoomEmpty && isEditMode ? { opacity: 0.65, border: '2px dashed #f87171' } : undefined}
        >
          {/* DCS Official Header */}
          <div className="dcs-seating-sheet__header">
            <h2>INTERNATIONAL ISLAMIC UNIVERSITY, ISLAMABAD</h2>
            <h3>DEPARTMENT OF COMPUTER SCIENCE &amp; INFORMATION TECHNOLOGY</h3>
            <h4>OFFICIAL EXAMINATION SEATING ARRANGEMENT SHEET</h4>
            <p>
              <strong>Date:</strong> {planData.date} &bull; <strong>Session:</strong>{' '}
              {parseInt(String(planData.start_time || '').split(':')[0], 10) < 12 ? 'Morning' : 'Evening'} &bull;{' '}
              <strong>Time Slot:</strong> {formatTimeRange12(planData.start_time, planData.end_time)} &bull;{' '}
              <strong>Room:</strong> <span style={{ fontWeight: 400 }}>{room.room_name}</span>{' '}
              &bull; <strong>Capacity:</strong>{' '}
              {Number(room.capacity || (room.rows || 0) * (room.columns || 0))}
              {planData.ecr_slot_incharge && (
                <>
                  {' '}&bull; <strong>ECR Incharge:</strong> {planData.ecr_slot_incharge}
                </>
              )}
              {Boolean(room.is_theory_in_lab) && (
                <span
                  style={{
                    marginLeft: '0.5rem',
                    background: '#fee2e2',
                    color: '#991b1b',
                    border: '1px solid #f87171',
                    borderRadius: '4px',
                    padding: '2px 8px',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                  title="Theory exam placed in computer lab due to examination halls reaching maximum capacity."
                >
                  <AlertIcon size={13} /> Overflow: Theory Paper in Lab
                </span>
              )}
            </p>

            {/* Official Invigilator Assignment Strip */}
            <div className="dcs-seating-sheet__invigilation-bar">
              <span className="dcs-seating-sheet__invig-title">
                <strong>Invigilator(s):</strong>
              </span>
              {roomInvigilators.length > 0 ? (
                <div className="dcs-seating-sheet__invig-list">
                  {roomInvigilators.map((inv, idx) => (
                    <span key={inv.id || idx} className="dcs-invig-pill">
                      <strong>{inv.instructor}</strong>
                    </span>
                  ))}
                </div>
              ) : (
                <span className="dcs-seating-sheet__invig-empty">
                  Not assigned yet
                </span>
              )}
            </div>

            {/* Course Color Legend for this Room (Imran's Note & PRD v3.0) */}
            {roomCourses.length > 0 && (
              <div
                className="dcs-seating-sheet__legend"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: '0.45rem',
                  marginTop: '0.45rem',
                  padding: '4px 8px',
                  background: '#f8fafc',
                  borderRadius: '4px',
                  border: '1px solid #e2e8f0',
                }}
              >
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--iiui-navy)' }}>
                  Courses in this Room:
                </span>
                {roomCourses.map((cCode) => {
                  const theme = getCourseColor(cCode, sessionCourses);
                  const studentCount = sheet.columns.reduce((acc, col) => {
                    const colCnt = (col.roll_nos || []).filter((r, rIdx) => {
                      const rv = (r || '').trim();
                      if (!rv || rv.toLowerCase() === 'buffer') return false;
                      return getCellPaperCode(col, rIdx) === cCode;
                    }).length;
                    return acc + colCnt;
                  }, 0);
                  return (
                    <span
                      key={cCode}
                      style={{
                        background: theme?.bg || '#f1f5f9',
                        color: theme?.text || '#0f172a',
                        border: `1px solid ${theme?.border || '#cbd5e1'}`,
                        padding: '2px 9px',
                        borderRadius: '9999px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        boxShadow: '0 1px 2px rgba(0,0,0,0.03)',
                      }}
                    >
                      <span
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          background: theme?.badge || theme?.text || '#0f172a',
                          display: 'inline-block',
                        }}
                      />
                      {cCode.replace(/-(BSCS|BSIT)([AB])?$/, ' ($1 $2)').replace(/-Sec([A-Z])$/, ' (Sec $1)')} ({studentCount} students)
                    </span>
                  );
                })}
                {hasBufferRow && bufferSeatsCount > 0 && (
                  <span
                    style={{
                      background: '#e2e8f0',
                      color: '#334155',
                      border: '1px solid #94a3b8',
                      padding: '1px 8px',
                      borderRadius: '10px',
                      fontSize: '0.7rem',
                      fontWeight: 800,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                    }}
                  >
                    <span
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '50%',
                        background: '#475569',
                        display: 'inline-block',
                      }}
                    />
                    {bufferSeatsCount} buffer seat{bufferSeatsCount === 1 ? '' : 's'} reserved
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Interactive Room Edit Bar in Edit Mode */}
          {isEditMode && !bulkPlans.length && (
            <div className="room-edit-bar no-print">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <strong style={{ color: 'var(--iiui-navy)', fontSize: '0.88rem' }}>{room.room_name}</strong>
                <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
                  Seated: <strong style={{ color: isRoomEmpty ? '#ef4444' : '#166534' }}>{room.seated || 0}</strong> /{' '}
                  {room.capacity || room.rows * room.columns}
                </span>
                {isRoomEmpty && (
                  <span
                    style={{
                      background: '#fee2e2',
                      color: '#b91c1c',
                      padding: '2px 7px',
                      borderRadius: '4px',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                    }}
                  >
                    0 Seated (Will be removed on Save)
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <button
                  type="button"
                  className="btn btn--sm btn--outline"
                  onClick={() => handleAddRow(roomIdx)}
                  title={`Add an extra seat row to ${room.room_name}`}
                  style={{ fontSize: '0.78rem', padding: '3px 8px' }}
                >
                  + Add Row
                </button>
                {(room.seated || 0) > 0 && (
                  <button
                    type="button"
                    className="btn btn--sm btn--outline"
                    onClick={() => {
                      const otherRooms = (plan?.rooms || []).map((r, i) => ({ r, i })).filter((item) => item.i !== roomIdx);
                      const defaultTarget = otherRooms.length > 0 ? otherRooms[0].i : 0;
                      setTransferModal({
                        sourceRoomIdx: roomIdx,
                        sourceRoomName: room.room_name,
                        targetRoomIdx: defaultTarget,
                      });
                    }}
                    title={`Transfer all students from ${room.room_name} to another room`}
                    style={{ fontSize: '0.78rem', padding: '3px 8px', color: '#0369a1', borderColor: '#bae6fd' }}
                  >
                    Transfer All to...
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="dcs-seating-sheet__tableWrap" style={{ overflowX: 'auto' }}>
            <table
              className="data-table dcs-seating-sheet__table"
              style={{
                textAlign: 'center',
                border: '1px solid #000',
                width: '100%',
                tableLayout: 'auto',
              }}
            >
              <thead>
                <tr>
                  {sheet.columns.map((col) => {
                    const colPapers = getColumnDistinctPapers(col);
                    const courseTheme = getCourseColor(colPapers[0] || col.paper, sessionCourses);
                    const isVacant = colPapers.length === 0;
                    const dotColor = isVacant
                      ? '#cbd5e1'
                      : courseTheme?.badge || courseTheme?.border || '#94a3b8';
                    return (
                      <th
                        key={col.column_no}
                        style={{
                          background: 'var(--itms-surface-muted, #f8fafc)',
                          color: isVacant ? 'var(--itms-text-muted, #64748b)' : '#0f172a',
                          textAlign: 'center',
                          borderRight: '1px solid #cbd5e1',
                          borderBottom: '1px solid #cbd5e1',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          padding: '6px 4px',
                          minWidth: '85px',
                          maxWidth: '120px',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                          <span
                            aria-hidden="true"
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              background: dotColor,
                              display: 'inline-block',
                            }}
                          />
                          Column {String(col.column_no).padStart(2, '0')}
                        </span>
                      </th>
                    );
                  })}
                </tr>
                <tr>
                  {sheet.columns.map((col) => {
                    const colPapers = getColumnDistinctPapers(col);
                    const isVacant = colPapers.length === 0;
                    const primaryPaper = colPapers[0] || col.paper || '';
                    const spacedCode = primaryPaper.replace(/^([A-Za-z]+)(\d+)/, '$1 $2');
                    const rawInst = col.instructor || courseMap[primaryPaper] || '';
                    const cleanInst = getCleanTeacher(rawInst);
                    const rawHeader = isVacant
                      ? '— (Vacant)'
                      : col.paper_header || (cleanInst ? `${spacedCode} - ${cleanInst}` : spacedCode);
                    const headerText = rawHeader
                      .replace(/\s*\((?:BSCS|BSIT|BSSE|BS|Sec|MISC)[^)]*\)/gi, '')
                      .replace(/\s{2,}/g, ' ')
                      .trim();
                    const batchLabel = (() => {
                      if (isVacant) return '';
                      const m = String(col.paper_header || '').match(/\(([^)]+)\)/);
                      return m ? m[1].replace(/\s+/g, ' ').trim() : '';
                    })();

                    return (
                      <th
                        key={col.column_no}
                        style={{
                          background: '#ffffff',
                          color: isVacant ? 'var(--itms-text-muted)' : '#0f172a',
                          textAlign: 'center',
                          fontSize: '0.73rem',
                          fontWeight: 600,
                          borderRight: '1px solid #cbd5e1',
                          borderBottom: '2px solid #cbd5e1',
                          padding: '5px 4px',
                          minWidth: '85px',
                          maxWidth: '120px',
                          whiteSpace: 'normal',
                          lineHeight: 1.25,
                        }}
                        title={[headerText, batchLabel, primaryPaper].filter(Boolean).join(' · ')}
                      >
                        {isVacant ? (
                          <span style={{ color: 'var(--itms-text-muted)' }}>&mdash; (Vacant)</span>
                        ) : (
                          <div style={{ maxWidth: '115px', margin: '0 auto', wordBreak: 'break-word' }}>
                            <div>{headerText}</div>
                            {batchLabel && (
                              <div style={{ marginTop: '2px', fontSize: '0.66rem', fontWeight: 500, color: '#475569' }}>
                                {batchLabel}
                              </div>
                            )}
                          </div>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: maxRows }, (_, ri) => (
                  <tr key={ri}>
                    {sheet.columns.map((col, colIdx) => {
                      const rollVal = (col.roll_nos[ri] || '').trim();
                      const columnHeight = Number(
                        (Array.isArray(room.column_heights) && room.column_heights[colIdx]) || maxRows
                      );
                      const beyondColumn = columnHeight > 0 && ri >= columnHeight;
                      const isBufferCell = !beyondColumn && (rollVal.toLowerCase() === 'buffer' ||
                        (hasBufferRow && ri === columnHeight - 1 && (col.roll_nos?.length || 0) >= columnHeight));
                      const isVacant = !rollVal && !isBufferCell && !beyondColumn;
                      const isSelected =
                        selectedSeat &&
                        selectedSeat.roomIdx === roomIdx &&
                        selectedSeat.colIdx === colIdx &&
                        selectedSeat.rowIdx === ri;
                      const isTargetVacant = selectedSeat && isVacant;
                      const cellPaper = !isVacant && !isBufferCell ? (getCellPaperCode(col, ri) || col.paper) : col.paper;
                      const courseTheme = getCourseColor(cellPaper, sessionCourses);
                      const isThisHighlighted =
                        highlightedDesk &&
                        highlightedDesk.roomId === room.room_id &&
                        highlightedDesk.colIdx === colIdx &&
                        highlightedDesk.rowIdx === ri;
                      const isRepeater = Boolean(
                        rollVal && !isBufferCell && (col.repeater_rolls || []).includes(rollVal)
                      );
                      const cellStudent = rollVal && !isBufferCell
                        ? studentByRoll[rollVal.toUpperCase()]
                        : null;

                      let cellClass = '';
                      if (isEditMode && !beyondColumn) {
                        cellClass += ' seat-cell--editable';
                        if (isSelected) cellClass += ' seat-cell--selected';
                        else if (isTargetVacant) cellClass += ' seat-cell--vacant-target';
                      }
                      if (isBufferCell) {
                        cellClass += ' seat-cell--buffer';
                      }
                      if (isRepeater) {
                        cellClass += ' seat-cell--repeater';
                      }
                      if (isThisHighlighted) {
                        cellClass += ' seat-cell--highlighted';
                      }

                      return (
                        <td
                          key={col.column_no}
                          id={`cell-${room.room_id}-${colIdx}-${ri}`}
                          className={cellClass.trim()}
                          onClick={() => {
                            if (beyondColumn) return;
                            if (isEditMode && !isBufferCell) {
                              handleCellClick(roomIdx, colIdx, ri);
                            } else if (rollVal && !isBufferCell) {
                              openRollSlip(rollVal);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (!isEditMode && rollVal && !isBufferCell && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              openRollSlip(rollVal);
                            }
                          }}
                          tabIndex={!isEditMode && rollVal && !isBufferCell ? 0 : undefined}
                          style={{
                            borderRight: '1px solid #cbd5e1',
                            borderLeft: !beyondColumn && !isVacant && !isBufferCell && courseTheme ? `3px solid ${courseTheme.border}` : undefined,
                            fontWeight: rollVal ? 700 : 400,
                            fontSize: '0.74rem',
                            fontFamily: rollVal || isBufferCell ? 'monospace' : 'inherit',
                            cursor: !beyondColumn && !isEditMode && rollVal && !isBufferCell ? 'pointer' : undefined,
                            background: isSelected
                              ? undefined
                              : beyondColumn
                                ? '#f1f5f9'
                                : isThisHighlighted
                                  ? '#fef08a'
                                  : isBufferCell
                                    ? '#e2e8f0'
                                    : isRepeater
                                      ? '#fde68a'
                                      : isVacant
                                        ? '#fafafa'
                                        : (courseTheme ? courseTheme.bg : 'transparent'),
                            color: isBufferCell
                              ? '#334155'
                              : isRepeater
                                ? '#78350f'
                                : (courseTheme && rollVal ? courseTheme.text : undefined),
                            boxShadow: isThisHighlighted
                              ? '0 0 0 3px #eab308, inset 0 0 8px #fef08a'
                              : isRepeater
                                ? 'inset 0 0 0 2px #f59e0b'
                                : isBufferCell
                                  ? 'inset 0 0 0 2px #64748b'
                                  : undefined,
                            padding: '4px 6px',
                            minWidth: '85px',
                            maxWidth: '120px',
                            height: '26px',
                            position: 'relative',
                            textAlign: isBufferCell ? 'center' : 'inherit',
                          }}
                          title={
                            beyondColumn
                              ? 'No physical seat in this column'
                              : isBufferCell
                              ? 'Buffer seat (reserved in last row for repeaters and exam contingency)'
                              : rollVal
                                ? [
                                    isRepeater ? `${rollVal} (Repeater)` : rollVal,
                                    cellStudent?.name,
                                    [cellStudent?.program, cellStudent?.batch, cellStudent?.section ? `Sec ${cellStudent.section}` : '']
                                      .filter(Boolean)
                                      .join(' · '),
                                    `Seat: Row ${ri + 1}, Column ${String(col.column_no).padStart(2, '0')}`,
                                    cellPaper ? `Paper: ${cellPaper}` : '',
                                    isEditMode ? 'Click to select for move/swap' : 'Click to view roll slip',
                                  ]
                                    .filter(Boolean)
                                    .join('\n')
                                : isEditMode
                                  ? selectedSeat
                                    ? `Click to move ${selectedSeat.roll} here`
                                    : 'Empty seat'
                                  : undefined
                          }
                        >
                          {beyondColumn ? (
                            <span style={{ color: '#cbd5e1', fontSize: '0.68rem' }}>—</span>
                          ) : isBufferCell ? (
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '1px 8px',
                                borderRadius: '4px',
                                fontSize: '0.68rem',
                                fontWeight: 700,
                                backgroundColor: '#334155',
                                color: '#ffffff',
                                border: '1px solid #1e293b',
                                letterSpacing: '0.02em',
                              }}
                            >
                              Buffer
                            </span>
                          ) : (
                            rollVal || (isEditMode ? <span style={{ color: '#cbd5e1', fontSize: '0.68rem' }}>·</span> : '')
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    });
  };

  return (
    <div className="itms-dash__main">
      <div
        className="itms-dash__pageHeader no-print"
        style={{ flexDirection: 'column', alignItems: 'stretch', gap: '1rem', marginBottom: '1.25rem' }}
      >
        {/* Top Row: Title on Left, Edit (Pen) & Alert (Bell) Icons at screen end (Far Right) */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            width: '100%',
          }}
        >
          <h1 className="itms-dash__pageTitle" style={{ margin: 0 }}>
            Room Seating Plan Matrix &amp; Arrangements
          </h1>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            {/* Edit Seating Plan Button (Pen Icon) */}
            <button
              type="button"
              className={`btn ${isEditMode ? 'btn--primary' : 'btn--outline'}`}
              onClick={() => {
                if (isEditMode && hasChanges) {
                  if (!window.confirm('You have unsaved changes. Discard them and exit edit mode?')) return;
                  fetchPlan(selectedSlotId);
                }
                setIsEditMode(!isEditMode);
                setSelectedSeat(null);
                setHasChanges(false);
              }}
              disabled={isLoading || isPrintingAll || !plan}
              style={{
                position: 'relative',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '38px',
                height: '38px',
                padding: 0,
                borderRadius: '6px',
                backgroundColor: isEditMode ? 'var(--iiui-navy, #0f3d3e)' : undefined,
                color: isEditMode ? '#ffffff' : '#475569',
                borderColor: isEditMode ? 'var(--iiui-navy, #0f3d3e)' : undefined,
                boxShadow: isEditMode ? '0 0 0 2px rgba(15, 61, 62, 0.25)' : undefined,
              }}
              title={isEditMode ? 'Exit Edit Mode (Editing Active - Press Enter to Save)' : 'Edit Seating Plan (Interactive Mode)'}
              aria-label={isEditMode ? 'Exit Edit Mode' : 'Edit Seating Plan'}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                <path d="M15 5l4 4" />
              </svg>
            </button>

            {/* Room Utilization & Policy Notification / Alerts Button (Bell Icon) */}
            <div style={{ position: 'relative' }} ref={notificationRef}>
              <button
                type="button"
                className="btn btn--outline"
                onClick={() => {
                  setIsNotificationOpen((prev) => !prev);
                  if (!isNotificationOpen) {
                    setHasSeenNotifications(true);
                  }
                }}
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '38px',
                  height: '38px',
                  padding: 0,
                  borderRadius: '6px',
                  borderColor: !hasSeenNotifications && unreadAlertsCount > 0 ? '#ef4444' : undefined,
                  backgroundColor: !hasSeenNotifications && unreadAlertsCount > 0 ? '#fef2f2' : undefined,
                  color: !hasSeenNotifications && unreadAlertsCount > 0 ? '#b91c1c' : '#475569',
                }}
                title={unreadAlertsCount > 0 ? `${unreadAlertsCount} Alert(s)` : 'Alerts & Notifications'}
                aria-label="Alerts"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
                {!hasSeenNotifications && unreadAlertsCount > 0 && (
                  <span
                    style={{
                      position: 'absolute',
                      top: '-5px',
                      right: '-5px',
                      backgroundColor: '#ef4444',
                      color: '#ffffff',
                      borderRadius: '9999px',
                      fontSize: '0.7rem',
                      fontWeight: 700,
                      minWidth: '18px',
                      height: '18px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '0 4px',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                    }}
                  >
                    {unreadAlertsCount}
                  </span>
                )}
              </button>

              {/* Notification Popover Dropdown */}
              {isNotificationOpen && (
                <div
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: 'calc(100% + 8px)',
                    width: '380px',
                    maxHeight: '440px',
                    overflowY: 'auto',
                    backgroundColor: '#ffffff',
                    borderRadius: '10px',
                    boxShadow: '0 10px 25px -5px rgba(0,0,0,0.15), 0 8px 10px -6px rgba(0,0,0,0.1)',
                    border: '1px solid #e2e8f0',
                    zIndex: 1200,
                    padding: '14px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: '10px',
                      paddingBottom: '8px',
                      borderBottom: '1px solid #f1f5f9',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#1e293b' }}>
                        Room Utilization Alerts
                      </div>
                      <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                        Rooms with &lt; 50% seat utilization in this slot
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsNotificationOpen(false)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                        color: '#94a3b8',
                        fontSize: '1.1rem',
                        lineHeight: 1,
                        padding: '4px',
                      }}
                      title="Close"
                    >
                      &times;
                    </button>
                  </div>

                  {visibleAlerts.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '16px 8px', color: '#059669' }}>
                      <div style={{ fontSize: '1.4rem', marginBottom: '4px' }}>&#10003;</div>
                      <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>All Rooms Well Utilized</div>
                      <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
                        All active rooms are 50% or more utilized in this session.
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {visibleAlerts.map((alert) => {
                        const isChecked = !!checkedAlerts[alert.roomId];
                        const pctInt = Math.round(alert.utilization * 100);

                        return (
                          <div
                            key={alert.roomId}
                            style={{
                              border: isChecked ? '1px solid #86efac' : '1px solid #fed7aa',
                              backgroundColor: isChecked ? '#f0fdf4' : '#fffbeb',
                              borderRadius: '8px',
                              padding: '10px 12px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>
                                  {alert.roomName}
                                </strong>
                                <span
                                  style={{
                                    fontSize: '0.7rem',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    backgroundColor: alert.isLab ? '#e0f2fe' : '#f1f5f9',
                                    color: alert.isLab ? '#0369a1' : '#475569',
                                    fontWeight: 600,
                                  }}
                                >
                                  {alert.isLab ? 'Lab' : 'Hall'}
                                </span>
                              </div>
                              <span
                                style={{
                                  fontSize: '0.74rem',
                                  fontWeight: 700,
                                  color: pctInt < 30 ? '#dc2626' : '#d97706',
                                }}
                              >
                                {pctInt}% utilized
                              </span>
                            </div>

                            <div style={{ fontSize: '0.78rem', color: '#4b5563' }}>
                              <strong>{alert.seated}</strong> of <strong>{alert.capacity}</strong> seats occupied
                            </div>

                            {alert.isTheoryInLab && (
                              <div
                                style={{
                                  fontSize: '0.74rem',
                                  color: '#991b1b',
                                  background: '#fee2e2',
                                  border: '1px solid #fecaca',
                                  padding: '3px 8px',
                                  borderRadius: '4px',
                                  fontWeight: 600,
                                  marginTop: '4px',
                                }}
                              >
                                <AlertIcon size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                                Theory Paper placed in Computer Lab (Hall Capacity Overflow)
                              </div>
                            )}

                            {/* Mini progress bar */}
                            <div
                              style={{
                                width: '100%',
                                height: '6px',
                                backgroundColor: '#e5e7eb',
                                borderRadius: '3px',
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${Math.min(pctInt, 100)}%`,
                                  height: '100%',
                                  backgroundColor: pctInt < 30 ? '#ef4444' : '#f59e0b',
                                  borderRadius: '3px',
                                }}
                              />
                            </div>

                            {/* Actions: Check & Dismiss (✕) */}
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                marginTop: '4px',
                                paddingTop: '4px',
                                borderTop: isChecked ? '1px solid #dcfce7' : '1px solid #fef3c7',
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => handleCheckRoom(alert.roomId)}
                                style={{
                                  background: isChecked ? '#16a34a' : '#2563eb',
                                  color: '#ffffff',
                                  border: 'none',
                                  borderRadius: '4px',
                                  padding: '4px 10px',
                                  fontSize: '0.74rem',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                }}
                                title="Locate and highlight this room's seating sheet"
                              >
                                {isChecked ? 'Checked' : 'Check Room'}
                              </button>

                              <button
                                type="button"
                                onClick={() => handleDismissAlert(alert.roomId)}
                                style={{
                                  background: 'transparent',
                                  color: '#9ca3af',
                                  border: '1px solid #d1d5db',
                                  borderRadius: '4px',
                                  padding: '3px 8px',
                                  fontSize: '0.74rem',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                                title="Dismiss this alert"
                              >
                                Dismiss
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Second Row: All filters and action buttons bounded inside the screen */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem 1rem',
            width: '100%',
            maxWidth: '100%',
            minWidth: 0,
          }}
        >
          {/* Left filters: Exam Type, Date and Time */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem 1rem', flex: '1 1 560px', minWidth: 0 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', maxWidth: '100%' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--itms-text-muted)', whiteSpace: 'nowrap' }}>Exam Type:</span>
              <select
                className="form-control"
                style={{ width: 'auto', fontWeight: 600, fontSize: '0.84rem', padding: '6px 10px' }}
                value={examType}
                onChange={(e) => {
                  setExamType(e.target.value);
                  setPlan(null);
                }}
                title="Choose theory or lab exam seating"
              >
                <option value="theory">Theory</option>
                <option value="lab">Lab</option>
              </select>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--itms-text-muted)', whiteSpace: 'nowrap' }}>Exam Day &amp; Date:</span>
              <select
                className="form-control"
                style={{ width: 'auto', fontWeight: 600, fontSize: '0.84rem', padding: '6px 10px' }}
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                title="Select examination day and date"
              >
                {distinctDates.map((d) => (
                  <option key={d} value={d}>
                    {dateOptionLabel(d)}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--itms-text-muted)', whiteSpace: 'nowrap' }}>Session:</span>
              <select
                className="form-control"
                style={{ width: 'auto', fontWeight: 600, fontSize: '0.84rem', padding: '6px 10px' }}
                value={selectedSlotId}
                onChange={(e) => handleTimeChange(e.target.value)}
                title="Select examination session slot"
              >
                {availableSlotsForDate.length === 0 && (
                  <option value="">No {examType} slots</option>
                )}
                {availableSlotsForDate.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label ? `${s.label} · ${formatTimeRange12(s.start_time, s.end_time)}` : formatTimeRange12(s.start_time, s.end_time)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Right actions: Recalculate, Export Excel, Print Seating Plans... */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '0.6rem', flex: '0 1 auto', maxWidth: '100%', minWidth: 0 }}>
            <button
              type="button"
              className="btn btn--outline"
              onClick={handleRegenerate}
              disabled={isLoading || planGenerating || !selectedSlotId || isPrintingAll || typedSlots.length === 0}
              title={planGenerating ? 'Examination plan is generating — seating will refresh when it completes' : 'Recalculate allocations for this slot'}
              style={{ whiteSpace: 'nowrap' }}
            >
              {planGenerating ? 'Generating…' : isLoading ? 'Recalculating...' : 'Recalculate'}
            </button>

            <div ref={seatingExportRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="btn btn--outline"
                disabled={!plan}
                onClick={() => setIsExportMenuOpen((prev) => !prev)}
                title="Download seating arrangement in Excel or PDF"
                style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
              >
                Export <span style={{ fontSize: '0.7rem' }}>&#9662;</span>
              </button>

              {isExportMenuOpen && plan && (
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 4px)',
                    right: 0,
                    minWidth: '175px',
                    background: '#ffffff',
                    border: '1px solid var(--itms-border, #cbd5e1)',
                    borderRadius: '8px',
                    boxShadow: '0 8px 20px rgba(15, 23, 42, 0.12)',
                    padding: '0.3rem',
                    zIndex: 60,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  <a
                    href={seatingService.getExcelExportUrl(selectedSlotId, 'current')}
                    download
                    onClick={() => setIsExportMenuOpen(false)}
                    style={{
                      display: 'block',
                      padding: '0.45rem 0.7rem',
                      borderRadius: '6px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      color: '#166534',
                      textDecoration: 'none',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = '#f0fdf4'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    Download Excel (.xlsx)
                  </a>
                  <a
                    href={seatingService.getPdfExportUrl(selectedSlotId, 'current')}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setIsExportMenuOpen(false)}
                    style={{
                      display: 'block',
                      padding: '0.45rem 0.7rem',
                      borderRadius: '6px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      color: '#1e3a8a',
                      textDecoration: 'none',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = '#eff6ff'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    Download PDF (.pdf)
                  </a>
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn btn--primary"
              onClick={() => setIsPrintModalOpen(true)}
              disabled={isPrintingAll || !plan}
              title="Open print / PDF options popup"
              style={{ whiteSpace: 'nowrap' }}
            >
              {isPrintingAll ? 'Preparing Print...' : 'Print Seating Plans...'}
            </button>
          </div>
        </div>
      </div>

      {/* Edit Mode Banner */}
      {isEditMode && (
        <div className="seating-edit-banner no-print">
          <div className="seating-edit-banner__info">
            <div>
              <strong>Interactive Seating Editor Active:</strong>
              <span style={{ marginLeft: '6px', fontSize: '0.84rem' }}>
                Click any student to select, then click another cell to move/swap. Press <strong>Enter ↵</strong> on keyboard to save changes. Use <em>"Transfer All to..."</em> on a room to merge trailing students into another room.
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            {hasChanges && (
              <span
                style={{
                  background: '#fef3c7',
                  color: '#92400e',
                  padding: '3px 8px',
                  borderRadius: '4px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                }}
              >
                Unsaved Changes
              </span>
            )}
            <button
              type="button"
              className="btn btn--sm btn--primary"
              onClick={handleSaveCustomPlan}
              disabled={isSaving || !hasChanges}
              style={{
                background: '#16a34a',
                borderColor: '#15803d',
              }}
              title="Save changes (Press Enter on keyboard)"
            >
              {isSaving ? 'Saving...' : 'Save Changes (Enter ↵)'}
            </button>
            <button
              type="button"
              className="btn btn--sm btn--outline"
              onClick={() => {
                if (hasChanges && !window.confirm('Discard all unsaved edits?')) return;
                fetchPlan(selectedSlotId);
                setSelectedSeat(null);
                setHasChanges(false);
              }}
              disabled={!hasChanges}
            >
              Discard
            </button>
            <button
              type="button"
              className="btn btn--sm btn--outline"
              onClick={async () => {
                if (
                  !window.confirm(
                    'Reset this slot to the algorithmic default seating arrangement? Custom adjustments will be cleared.'
                  )
                )
                  return;
                await handleRegenerate();
                setHasChanges(false);
                setSelectedSeat(null);
              }}
              title="Reset to algorithmic default arrangement"
            >
              Reset to Default
            </button>
          </div>
        </div>
      )}

      {/* Success Notification */}
      {saveSuccessMsg && (
        <div
          className="alert-banner alert-banner--success no-print"
          style={{
            background: '#f0fdf4',
            border: '1px solid #86efac',
            color: '#166534',
            marginBottom: '1rem',
            padding: '0.75rem 1rem',
            borderRadius: '6px',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <strong>{saveSuccessMsg}</strong>
        </div>
      )}

      {errorMsg && (
        <div className="alert-banner alert-banner--warning no-print">
          <div>
            <strong>Notice:</strong> {errorMsg}
          </div>
        </div>
      )}

      {plan?.low_fill_warnings?.length > 0 && !bulkPlans.length && (
        <div className="alert-banner alert-banner--warning no-print">
          <div>
            <strong>Low-fill room warning:</strong>{' '}
            {plan.low_fill_warnings.map((warning, idx) => (
              <span key={warning.room_id || idx}>
                {idx > 0 ? ' ' : ''}
                {warning.message}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Bulk Print Mode active banner */}
      {bulkPlans.length > 0 && (
        <div
          className="alert-banner alert-banner--info no-print"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1.25rem',
            background: 'var(--iiui-green-50)',
            border: '1px solid var(--iiui-green-300)',
            color: 'var(--iiui-green-900)',
          }}
        >
          <div>
            <strong>Bulk Print Mode:</strong> Showing all{' '}
            {bulkPlans.reduce((acc, p) => acc + (p.rooms?.length || 0), 0)} room seating sheets across{' '}
            {bulkPlans.length} examination slots ({bulkScope === 'all' ? 'All Dates' : selectedDate}).
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              type="button"
              className="btn btn--sm btn--primary"
              onClick={() => window.print()}
            >
              Print Again
            </button>
            <button
              type="button"
              className="btn btn--sm btn--outline"
              onClick={() => setBulkPlans([])}
            >
              Back to Single Slot
            </button>
          </div>
        </div>
      )}


      {/* ECR Slot Incharge Status Banner (Imran's Note & PRD v3.0 NR-08/NR-13) */}
      {plan && plan.ecr_slot_incharge && !bulkPlans.length && (
        <div
          className="no-print"
          style={{
            background: '#ffffff',
            border: '1px solid var(--itms-border, #e2e8f0)',
            borderRadius: '8px',
            padding: '0.65rem 1rem',
            marginBottom: '1rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.5rem',
            boxShadow: '0 1px 2px rgba(0,0,0,0.03)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Examination Control Room (ECR) Administration
              </div>
              <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#0f172a' }}>
                Designated Slot Incharge: {plan.ecr_slot_incharge}
              </div>
            </div>
          </div>
          <div style={{ fontSize: '0.78rem', color: '#475569', background: '#f8fafc', border: '1px solid #e2e8f0', padding: '3px 10px', borderRadius: '4px', fontWeight: 600 }}>
            Session: {currentSlot ? `${currentSlot.date} • ${formatTimeRange12(currentSlot.start_time, currentSlot.end_time)}` : 'Active'}
          </div>
        </div>
      )}



      {/* Slot Venues & Staffing Directory (Executive Overview & Quick Navigation) */}
      {plan && plan.rooms && plan.rooms.length > 0 && !bulkPlans.length && (
        <>


          <div className={`slot-venues-directory no-print ${!isVenueDirectoryOpen ? 'slot-venues-directory--collapsed' : ''}`}>
            <div className="slot-venues-directory__header">
              <div className="slot-venues-directory__title-group">
                <h3 className="slot-venues-directory__title">
                  Slot Venues &amp; Invigilation Directory
                </h3>
                <span className="slot-venues-directory__count-badge">
                  {activeRooms.length} {activeRooms.length === 1 ? 'Venue' : 'Venues'}
                </span>
              </div>

              <div className="slot-venues-directory__controls">
                {isVenueDirectoryOpen && (
                  <>
                    {/* Category Filter Pills */}
                    <div className="venue-filter-pills">
                      <button
                        type="button"
                        className={`venue-filter-pill-btn ${venueFilter === 'all' ? 'venue-filter-pill-btn--active' : ''}`}
                        onClick={() => setVenueFilter('all')}
                      >
                        All ({activeRooms.length})
                      </button>
                      <button
                        type="button"
                        className={`venue-filter-pill-btn ${venueFilter === 'hall' ? 'venue-filter-pill-btn--active' : ''}`}
                        onClick={() => setVenueFilter('hall')}
                      >
                        Halls ({hallsCount})
                      </button>
                      <button
                        type="button"
                        className={`venue-filter-pill-btn ${venueFilter === 'lab' ? 'venue-filter-pill-btn--active' : ''}`}
                        onClick={() => setVenueFilter('lab')}
                      >
                        Labs ({labsCount})
                      </button>
                    </div>

                    {/* View Switch: Grid vs Table */}
                    <div className="venue-view-toggle">
                      <button
                        type="button"
                        className={`venue-view-toggle-btn ${venueViewMode === 'grid' ? 'venue-view-toggle-btn--active' : ''}`}
                        onClick={() => setVenueViewMode('grid')}
                        title="Card Grid View"
                        style={{ fontSize: '0.74rem', padding: '2px 7px' }}
                      >
                        Grid
                      </button>
                      <button
                        type="button"
                        className={`venue-view-toggle-btn ${venueViewMode === 'table' ? 'venue-view-toggle-btn--active' : ''}`}
                        onClick={() => setVenueViewMode('table')}
                        title="Table View"
                        style={{ fontSize: '0.74rem', padding: '2px 7px' }}
                      >
                        List
                      </button>
                    </div>
                  </>
                )}

                {/* Collapse/Expand Toggle Button */}
                <button
                  type="button"
                  className={`slot-venues-directory__toggle-btn ${isVenueDirectoryOpen ? 'slot-venues-directory__toggle-btn--open' : ''}`}
                  onClick={() => setIsVenueDirectoryOpen(!isVenueDirectoryOpen)}
                  title={isVenueDirectoryOpen ? 'Hide Directory' : 'Show Directory'}
                >
                  <span>{isVenueDirectoryOpen ? 'Hide Directory' : 'Show Directory'}</span>
                  <span style={{ fontSize: '0.65rem' }}>{isVenueDirectoryOpen ? '▲' : '▼'}</span>
                </button>
              </div>
            </div>

            {isVenueDirectoryOpen && (
              <div className="slot-venues-directory__body">
                {venueViewMode === 'grid' ? (
                  <div className="slot-venues-grid">
                    {filteredRooms.map((r) => {
                      const currentSlotId = plan.slot_id || selectedSlotId;
                      const rDuties = duties.filter(
                        (d) =>
                          d.slot_id === currentSlotId &&
                          (d.room_id === r.room_id ||
                            (d.room_name &&
                              r.room_name &&
                              d.room_name.trim().toLowerCase() === r.room_name.trim().toLowerCase()))
                      );
                      const isLab = /lab/i.test(r.room_name || '') || r.room_type === 'lab';

                      return (
                        <a
                          key={r.room_id}
                          href={`#room-sheet-${r.room_id}`}
                          className="slot-venue-card"
                          title={`Click to jump to ${r.room_name} seating sheet`}
                        >
                          <div className="slot-venue-card__top">
                            <div className="slot-venue-card__title-row">
                              <span className="slot-venue-card__name">{r.room_name}</span>
                              <span
                                className={`slot-venue-card__type ${isLab ? 'slot-venue-card__type--lab' : 'slot-venue-card__type--hall'
                                  }`}
                              >
                                {isLab ? 'Computer Lab' : 'Hall'}
                              </span>
                            </div>
                            <span className="slot-venue-card__seated">
                              <strong>{r.seated || 0}</strong> seated
                            </span>
                          </div>

                          <div className="slot-venue-card__staff-box">
                            <div className="slot-venue-card__staff-heading">
                              <span>Invigilator(s)</span>
                            </div>
                            <div className="slot-venue-card__staff-list">
                              {rDuties.length > 0 ? (
                                rDuties.map((d, dIdx) => (
                                  <div key={d.id || dIdx} className="slot-venue-card__staff-row">
                                    <span className="slot-venue-card__staff-name" title={d.instructor}>
                                      {d.instructor}
                                    </span>
                                    <span
                                      className={`slot-venue-card__staff-role ${d.duty_type === 'own_subject'
                                        ? 'slot-venue-card__staff-role--own'
                                        : 'slot-venue-card__staff-role--hall'
                                        }`}
                                    >
                                      {d.duty_type === 'own_subject' ? 'Course Teacher' : 'Invigilator'}
                                    </span>
                                  </div>
                                ))
                              ) : (
                                <div className="slot-venue-card__staff-empty">
                                  <span>No invigilator assigned</span>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="slot-venue-card__footer">
                            <span>Jump to sheet &darr;</span>
                          </div>
                        </a>
                      );
                    })}
                  </div>
                ) : (
                  <div className="slot-venues-table-wrapper">
                    <table className="slot-venues-table">
                      <thead>
                        <tr>
                          <th>Venue Name</th>
                          <th>Category</th>
                          <th>Seated Count</th>
                          <th>Assigned Invigilators &amp; Role</th>
                          <th style={{ textAlign: 'right' }}>Quick Jump</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRooms.map((r) => {
                          const currentSlotId = plan.slot_id || selectedSlotId;
                          const rDuties = duties.filter(
                            (d) =>
                              d.slot_id === currentSlotId &&
                              (d.room_id === r.room_id ||
                                (d.room_name &&
                                  r.room_name &&
                                  d.room_name.trim().toLowerCase() === r.room_name.trim().toLowerCase()))
                          );
                          const isLab = /lab/i.test(r.room_name || '') || r.room_type === 'lab';

                          return (
                            <tr key={r.room_id}>
                              <td>
                                <strong style={{ color: 'var(--iiui-navy)', fontSize: '0.88rem' }}>
                                  {r.room_name}
                                </strong>
                              </td>
                              <td>
                                <span
                                  className={`slot-venue-card__type ${isLab ? 'slot-venue-card__type--lab' : 'slot-venue-card__type--hall'
                                    }`}
                                >
                                  {isLab ? 'Computer Lab' : 'Exam Hall'}
                                </span>
                              </td>
                              <td>
                                <span className="slot-venue-card__seated">
                                  <strong>{r.seated || 0}</strong> seated
                                </span>
                              </td>
                              <td>
                                {rDuties.length > 0 ? (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                                    {rDuties.map((d, dIdx) => (
                                      <span
                                        key={d.id || dIdx}
                                        className="dcs-invig-pill"
                                        style={{ fontSize: '0.74rem', padding: '2px 7px' }}
                                      >
                                        <strong>{d.instructor}</strong>
                                        <span
                                          className={`dcs-invig-type ${d.duty_type === 'own_subject' ? 'dcs-invig-type--own' : 'dcs-invig-type--hall'
                                            }`}
                                        >
                                          {d.duty_type === 'own_subject' ? 'Course Teacher' : 'Invigilator'}
                                        </span>
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span style={{ color: '#b45309', fontSize: '0.76rem', fontStyle: 'italic' }}>
                                    No invigilator assigned
                                  </span>
                                )}
                              </td>
                              <td style={{ textAlign: 'right' }}>
                                <a
                                  href={`#room-sheet-${r.room_id}`}
                                  className="btn btn--sm btn--outline"
                                  style={{ fontSize: '0.74rem', padding: '3px 8px' }}
                                >
                                  Jump to Sheet &darr;
                                </a>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* Global student finder for the selected session */}
      {plan && !bulkPlans.length && (
        <div className="seat-finder no-print">
          <div className="seat-finder__head">
            <SearchIcon size={15} />
            <label htmlFor="seat-finder-input" className="seat-finder__label">
              Find a student
            </label>
          </div>
          <div className="seat-finder__control">
            <input
              id="seat-finder-input"
              className="seat-finder__input"
              type="search"
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setIsFindOpen(true);
              }}
              onFocus={() => setIsFindOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setIsFindOpen(false);
                  e.currentTarget.blur();
                }
              }}
              placeholder="Reg no, name, batch or section"
              autoComplete="off"
            />
            {findQuery && (
              <button
                type="button"
                className="seat-finder__clear"
                onClick={resetFinder}
                aria-label="Clear student search"
              >
                <CloseIcon size={13} />
              </button>
            )}
            {isFindOpen && findQuery.trim().length >= 2 && (
              <div className="seat-finder__results" role="listbox" aria-label="Seated students">
                {findResults.length === 0 ? (
                  <div className="seat-finder__empty">
                    No student in this session matches “{findQuery.trim()}”.
                  </div>
                ) : (
                  findResults.map((seat) => {
                    const stu = studentByRoll[seat.roll.toUpperCase()] || {};
                    const cohort = [stu.program, stu.batch, stu.section ? `Sec ${stu.section}` : '']
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <button
                        key={`${seat.roomId}-${seat.roll}`}
                        type="button"
                        className="seat-finder__result"
                        role="option"
                        aria-selected="false"
                        onClick={() => {
                          focusSeat(seat.roomId, seat.roll);
                          setIsFindOpen(false);
                        }}
                      >
                        <span className="seat-finder__roll">{seat.roll}</span>
                        <span className="seat-finder__name">{stu.name || '—'}</span>
                        <span className="seat-finder__meta">{cohort || seat.paper}</span>
                        <span className="seat-finder__seat">
                          {seat.roomName} · R{seat.rowNo} C{String(seat.colNo).padStart(2, '0')}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* DCS Seating Sheets */}
      <div className="dcs-sheets-container">
        {bulkPlans.length > 0 ? (
          bulkPlans.map((bp) => renderDcsSheets(bp))
        ) : (
          plan && renderDcsSheets(plan)
        )}
      </div>

      {/* Floating Bottom Seat Action Bar (when a seat is selected in Edit Mode) */}
      {isEditMode && selectedSeat && (
        <div className="floating-seat-bar no-print">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <span
              style={{
                background: '#f59e0b',
                color: '#000',
                borderRadius: '4px',
                padding: '2px 6px',
                fontWeight: 700,
                fontSize: '0.75rem',
              }}
            >
              SELECTED
            </span>
            <strong style={{ fontSize: '0.92rem' }}>{selectedSeat.roll}</strong>
            <span style={{ opacity: 0.85, fontSize: '0.8rem' }}>
              ({selectedSeat.roomName} &bull; Col {String(selectedSeat.columnNo).padStart(2, '0')})
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <span style={{ fontSize: '0.78rem', color: '#cbd5e1' }}>
              Click any target cell to Move / Swap
            </span>
            <button
              type="button"
              className="btn btn--sm btn--outline"
              style={{ borderColor: '#ef4444', color: '#fca5a5' }}
              onClick={handleClearSelectedSeat}
              title="Remove student from this seat"
            >
              Clear Seat
            </button>
            <button
              type="button"
              className="btn btn--sm btn--outline"
              style={{ borderColor: '#94a3b8', color: '#ffffff' }}
              onClick={() => setSelectedSeat(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Transfer Students Modal */}
      {transferModal && (
        <Modal
          isOpen={Boolean(transferModal)}
          title={`Transfer Students from ${transferModal.sourceRoomName}`}
          size="default"
          onClose={() => setTransferModal(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn--outline"
                onClick={() => setTransferModal(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={handleExecuteTransfer}
              >
                Transfer Students
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '0.5rem 0' }}>
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--itms-text-secondary)' }}>
              Transfer all seated students from <strong>{transferModal.sourceRoomName}</strong> ({plan?.rooms[transferModal.sourceRoomIdx]?.seated || 0} students) to another room in this session.
            </p>
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem' }}>
                Select Destination Room:
              </label>
              <select
                className="form-control"
                style={{ width: '100%', padding: '8px 12px', fontSize: '0.88rem', fontWeight: 600 }}
                value={transferModal.targetRoomIdx}
                onChange={(e) =>
                  setTransferModal({
                    ...transferModal,
                    targetRoomIdx: parseInt(e.target.value, 10),
                  })
                }
              >
                {(plan?.rooms || []).map((r, idx) => {
                  if (idx === transferModal.sourceRoomIdx) return null;
                  return (
                    <option key={r.room_id || idx} value={idx}>
                      {r.room_name} (Current seated: {r.seated || 0} / {r.capacity || r.rows * r.columns})
                    </option>
                  );
                })}
              </select>
            </div>
            <div
              style={{
                background: '#f8fafc',
                padding: '0.75rem',
                borderRadius: '6px',
                border: '1px solid #e2e8f0',
                fontSize: '0.8rem',
                color: '#475569',
              }}
            >
              <strong>Note:</strong> Destination room rows will be expanded automatically if more capacity is needed. {transferModal.sourceRoomName} will become empty (0 students) and will be automatically removed from datesheet room allocations once you save.
            </div>
          </div>
        </Modal>
      )}

      {/* Print Options Modal Popup */}
      <Modal
        isOpen={isPrintModalOpen}
        title="Print Seating Arrangements"
        size="default"
        onClose={() => setIsPrintModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setIsPrintModalOpen(false)}
            >
              Cancel
            </button>
            <a
              href={seatingService.getExcelExportUrl(selectedSlotId, printScope, selectedDate)}
              download
              className="btn btn--outline"
              onClick={() => setIsPrintModalOpen(false)}
              style={{ textDecoration: 'none' }}
            >
              Download Excel
            </a>
            <a
              href={seatingService.getPdfExportUrl(selectedSlotId, printScope, selectedDate)}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn--outline"
              onClick={() => setIsPrintModalOpen(false)}
              style={{ textDecoration: 'none' }}
            >
              Download PDF
            </a>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleExecutePrint}
            >
              Print Selected Sheets
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', padding: '0.25rem 0' }}>
          <p style={{ margin: '0 0 0.5rem', fontSize: '0.84rem', color: 'var(--itms-text-secondary)' }}>
            Choose which examination session sheets you want to generate for printing:
          </p>

          {/* Option 1: Current Slot */}
          <div
            onClick={() => setPrintScope('current')}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.85rem',
              padding: '0.85rem 1rem',
              borderRadius: '8px',
              border: printScope === 'current' ? '2px solid var(--iiui-green)' : '1px solid var(--itms-border)',
              background: printScope === 'current' ? 'var(--iiui-green-50)' : 'var(--itms-surface)',
              cursor: 'pointer',
              transition: 'all 120ms ease',
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: '0.88rem', color: 'var(--iiui-navy)' }}>
                  Current Slot Only
                </strong>
                {printScope === 'current' && (
                  <span style={{ color: 'var(--iiui-green)', fontWeight: 700, fontSize: '0.78rem' }}>Selected</span>
                )}
              </div>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: 'var(--itms-text-muted)' }}>
                Prints active halls for <strong>{selectedDate}</strong> ({formatTimeRange12(currentSlot?.start_time, currentSlot?.end_time)}).
              </p>
            </div>
          </div>

          {/* Option 2: Today's Slots */}
          <div
            onClick={() => setPrintScope('date')}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.85rem',
              padding: '0.85rem 1rem',
              borderRadius: '8px',
              border: printScope === 'date' ? '2px solid var(--iiui-green)' : '1px solid var(--itms-border)',
              background: printScope === 'date' ? 'var(--iiui-green-50)' : 'var(--itms-surface)',
              cursor: 'pointer',
              transition: 'all 120ms ease',
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: '0.88rem', color: 'var(--iiui-navy)' }}>
                  Today's Slots ({availableSlotsForDate.length} Sessions)
                </strong>
                {printScope === 'date' && (
                  <span style={{ color: 'var(--iiui-green)', fontWeight: 700, fontSize: '0.78rem' }}>Selected</span>
                )}
              </div>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: 'var(--itms-text-muted)' }}>
                Prints all rooms across all session windows on <strong>{selectedDate}</strong> in chronological order.
              </p>
            </div>
          </div>

          {/* Option 3: All Dates */}
          <div
            onClick={() => setPrintScope('all')}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.85rem',
              padding: '0.85rem 1rem',
              borderRadius: '8px',
              border: printScope === 'all' ? '2px solid var(--iiui-green)' : '1px solid var(--itms-border)',
              background: printScope === 'all' ? 'var(--iiui-green-50)' : 'var(--itms-surface)',
              cursor: 'pointer',
              transition: 'all 120ms ease',
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: '0.88rem', color: 'var(--iiui-navy)' }}>
                  All Exam Dates ({slots.length} Total Sessions)
                </strong>
                {printScope === 'all' && (
                  <span style={{ color: 'var(--iiui-green)', fontWeight: 700, fontSize: '0.78rem' }}>Selected</span>
                )}
              </div>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: 'var(--itms-text-muted)' }}>
                Batch compiles and prints the full seating roster for all examination dates in the semester.
              </p>
            </div>
          </div>
        </div>
      </Modal>

      {/* Roll Slip Preview (opened from a seat) */}
      <Modal
        isOpen={Boolean(slipModal)}
        onClose={() => setSlipModal(null)}
        title={
          slipModal?.data?.student
            ? `Roll Slip · ${slipModal.data.student.roll_no}`
            : 'Roll Slip'
        }
        size="lg"
        footer={
          slipModal?.data?.student ? (
            <>
              <button type="button" className="btn btn--outline" onClick={() => setSlipModal(null)}>
                Close
              </button>
              <a
                className="btn btn--primary"
                href={`/api/roll-slip/${encodeURIComponent(slipModal.data.student.roll_no)}/pdf`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: 'none' }}
              >
                Open Printable PDF
              </a>
            </>
          ) : null
        }
      >
        {slipModal?.loading && (
          <p style={{ margin: 0, fontWeight: 600, color: 'var(--itms-text-muted)' }}>Loading roll slip…</p>
        )}
        {slipModal?.error && (
          <div className="itms-form-alert" role="alert">{slipModal.error}</div>
        )}
        {slipModal?.data?.student && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div className="slip-preview__student">
              {[
                ['Name', slipModal.data.student.name],
                ['Reg No', slipModal.data.student.roll_no],
                ['Program', slipModal.data.student.program],
                ['Batch', slipModal.data.student.batch],
                ['Section', slipModal.data.student.section || '—'],
                ['Father Name', slipModal.data.student.father_name || '—'],
              ].map(([label, value]) => (
                <div key={label} className="slip-preview__field">
                  <span className="slip-preview__label">{label}</span>
                  <span className="slip-preview__value">{value || '—'}</span>
                </div>
              ))}
            </div>

            <div className="table-responsive">
              <table className="data-table" style={{ fontSize: '0.8rem' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Course</th>
                    <th>Date</th>
                    <th>Time</th>
                    <th>Room</th>
                    <th>Seat</th>
                  </tr>
                </thead>
                <tbody>
                  {(slipModal.data.exams || []).map((exam, idx) => (
                    <tr key={`${exam.course_code}-${idx}`}>
                      <td style={{ textAlign: 'left' }}>
                        <strong>{exam.course_code}</strong>
                        <span style={{ display: 'block', color: 'var(--itms-text-muted)', fontSize: '0.75rem' }}>
                          {exam.course_title}
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>{exam.date || '—'}</td>
                      <td style={{ textAlign: 'center' }}>
                        {formatTimeRange12(exam.start_time, exam.end_time)}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        {exam.seat_released === false ? 'Locked' : exam.room || '—'}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        {exam.seat_released === false ? 'Revealed 30 min prior' : exam.seat || '—'}
                      </td>
                    </tr>
                  ))}
                  {(slipModal.data.exams || []).length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: '1.25rem', color: 'var(--itms-text-muted)' }}>
                        No examination rows on this roll slip.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
