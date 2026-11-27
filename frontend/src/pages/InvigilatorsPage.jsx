import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { examOpsService } from '../services/index.js';
import Modal from '../components/Modal.jsx';
import { formatTimeRange12 } from '../utils/timeFormat.js';

const DUTY_STATUS_OPTIONS = ['assigned', 'confirmed', 'completed', 'absent'];

// Faculty roles (admin-manageable).  Labels describe what the algorithm may
// assign to a teacher holding that role.
const FACULTY_ROLE_OPTIONS = [
  { value: 'regular', label: 'Regular — duty pool' },
  { value: 'ecr', label: 'ECR — relief rotation' },
  { value: 'ecl', label: 'ECL — own exams only' },
  { value: 'chairman', label: 'Chairman/HOD — own exam only' },
  { value: 'senior', label: 'Most Senior — max 2, dire need' },
  { value: 'visiting', label: 'Visiting — own exam only' },
  { value: 'no_duty', label: 'No Duty — visits only' },
];

const FACULTY_ROLE_LABELS = Object.fromEntries(
  FACULTY_ROLE_OPTIONS.map((r) => [r.value, r.label.split(' — ')[0]])
);

const EMPTY_ADD_DUTY = {
  slot_id: '',
  room_id: '',
  instructor: '',
  status: 'assigned',
  notes: '',
};

const VIEW_META = {
  assignments: {
    title: 'Invigilator Duty Roster',
    subtitle: 'Manage slot-by-slot hall and lab assignments, filter schedules, or adjust manual overrides.',
  },
  ecr: {
    title: 'ECR Shift Rotation & Faculty Roles',
    subtitle: 'Review balanced Control Room shift coverage and configure faculty duty eligibility.',
  },
  coverage: {
    title: 'Room Staffing Coverage',
    subtitle: 'Inspect required versus assigned invigilators for every active hall and computer lab.',
  },
  workload: {
    title: 'Faculty Duty Workload',
    subtitle: 'Compare extra duties, own-subject duties, ECR shifts, and remaining quota capacity.',
  },
  rules: {
    title: 'Policy & Rule Validation',
    subtitle: 'Verify compliance with hard invigilation rules and review quota overflow notices.',
  },
};

function formatHumanDate(dateStr) {
  if (!dateStr) return '—';
  try {
    return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

export default function InvigilatorsPage({
  slots = [],
  datesheet = { datesheet: [] },
  showBanner,
  activeView: controlledView,
  onChangeView,
  onIssuesSummaryChange,
}) {
  const [internalView, setInternalView] = useState('assignments');
  const activeView = controlledView || internalView;
  const setActiveView = useCallback(
    (nextView) => {
      if (onChangeView) {
        onChangeView(nextView);
      } else {
        setInternalView(nextView);
      }
    },
    [onChangeView]
  );

  // Core roster state
  const [roster, setRoster] = useState(null);
  const [duties, setDuties] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);

  // Unified Export Reports dropdown state
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef(null);

  useEffect(() => {
    const handleOutside = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  // Recalculation & progressive filter disclosure state
  const [preserveManual, setPreserveManual] = useState(true);
  const [showMoreFilters, setShowMoreFilters] = useState(false);

  // Filters for duties table
  const [searchQuery, setSearchQuery] = useState('');
  const [personFilter, setPersonFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [timeFilter, setTimeFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Filter for faculty view
  const [facultySearch, setFacultySearch] = useState('');

  // ECR & Roles view state
  const [ecrTeacherSearch, setEcrTeacherSearch] = useState('');
  const [ecrCategoryFilter, setEcrCategoryFilter] = useState('all');
  const [isUpdatingRole, setIsUpdatingRole] = useState(false);
  const [isUpdatingEcrShift, setIsUpdatingEcrShift] = useState('');

  // Modals state
  const [editDuty, setEditDuty] = useState(null);
  const [editMode, setEditMode] = useState('replace'); // 'replace' | 'swap'
  const [swapTargetId, setSwapTargetId] = useState('');
  const [editForm, setEditForm] = useState({ instructor: '', status: 'assigned', notes: '' });
  const [addDutyOpen, setAddDutyOpen] = useState(false);
  const [addDutyForm, setAddDutyForm] = useState(EMPTY_ADD_DUTY);
  const [isSavingDuty, setIsSavingDuty] = useState(false);
  const [confirmRemoveDuty, setConfirmRemoveDuty] = useState(null);
  const [isRemovingDuty, setIsRemovingDuty] = useState(false);

  // Manage Faculty (policy) modal state
  const [manageOpen, setManageOpen] = useState(false);
  const [policyRows, setPolicyRows] = useState([]);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState('');
  const [addFacultyForm, setAddFacultyForm] = useState({
    instructor: '',
    role: 'regular',
    max_extra_duties: '',
  });

  // Load roster data from backend
  const loadRoster = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await examOpsService.getRoster();
      setRoster(data || null);
      setDuties(Array.isArray(data?.duties) ? data.duties : []);
    } catch (err) {
      showBanner?.(`Could not load invigilation roster: ${err.message}`, 'danger');
    } finally {
      setIsLoading(false);
    }
  }, [showBanner]);

  useEffect(() => {
    loadRoster();
  }, [loadRoster]);

  // Derived properties from roster
  const rosterSlots = useMemo(() => roster?.slots || [], [roster]);
  const rosterIssues = useMemo(() => roster?.issues || [], [roster]);
  const facultyWorkload = useMemo(() => roster?.faculty || [], [roster]);
  const teachersList = useMemo(() => roster?.teachers || [], [roster]);
  const ecrSchedule = useMemo(() => roster?.ecr_schedule || [], [roster]);
  const ecrMembers = useMemo(
    () => teachersList.filter((t) => t.is_ecr),
    [teachersList]
  );
  const stats = roster?.stats || {};
  const extraDutyCap = roster?.extra_duty_cap || 4;
  const isDatesheetPublished = (roster?.datesheet_status || datesheet?.status) === 'PUBLISHED';

  useEffect(() => {
    const errCnt = stats.error_count ?? rosterIssues.filter((i) => i.severity === 'error').length;
    onIssuesSummaryChange?.({ total: rosterIssues.length, errors: errCnt });
  }, [rosterIssues, stats.error_count, onIssuesSummaryChange]);

  // ECR shift swap & override handlers
  const handleSwapEcrShifts = async (examDate) => {
    setIsUpdatingEcrShift(examDate);
    try {
      const res = await examOpsService.swapEcrShifts(examDate);
      await loadRoster();
      showBanner?.(
        `Swapped ECR shifts for ${formatHumanDate(examDate)}: Morning (${res.morning_ecr}), Evening (${res.evening_ecr}).`,
        'success'
      );
    } catch (err) {
      showBanner?.(`ECR swap failed: ${err.message}`, 'danger');
    } finally {
      setIsUpdatingEcrShift('');
    }
  };

  const handleChangeEcrShift = async (examDate, shift, instructor) => {
    setIsUpdatingEcrShift(`${examDate}-${shift}`);
    try {
      if (instructor === '__auto__') {
        await examOpsService.clearEcrShiftOverride(examDate, shift);
        await loadRoster();
        showBanner?.(`Reset ${shift} ECR on ${formatHumanDate(examDate)} to auto-rotation.`, 'success');
      } else {
        await examOpsService.setEcrShiftOverride(examDate, shift, instructor);
        await loadRoster();
        showBanner?.(`Updated ${shift} ECR on ${formatHumanDate(examDate)} to ${instructor}.`, 'success');
      }
    } catch (err) {
      showBanner?.(`ECR update failed: ${err.message}`, 'danger');
    } finally {
      setIsUpdatingEcrShift('');
    }
  };

  // Quick role change handler
  const handleUpdateTeacherRole = async (instructorName, newRole) => {
    setIsUpdatingRole(true);
    try {
      await examOpsService.saveFacultyPolicy({
        instructor: instructorName,
        role: newRole,
      });
      showBanner?.(`Updated role for ${instructorName} to '${newRole}'. Please recalculate duties to apply rotation.`, 'success');
      await loadRoster();
    } catch (err) {
      showBanner?.(`Failed to update teacher role: ${err.message}`, 'danger');
    } finally {
      setIsUpdatingRole(false);
    }
  };

  // Filtered teachers list for ECR & Roles tab
  const filteredTeachers = useMemo(() => {
    return teachersList.filter((t) => {
      const q = ecrTeacherSearch.trim().toLowerCase();
      const matchSearch =
        !q ||
        t.name.toLowerCase().includes(q) ||
        (t.designation || '').toLowerCase().includes(q) ||
        (t.department || '').toLowerCase().includes(q);
      if (!matchSearch) return false;
      if (ecrCategoryFilter === 'all') return true;
      if (ecrCategoryFilter === 'ecr') return t.is_ecr;
      if (ecrCategoryFilter === 'visiting') return t.is_visiting;
      if (ecrCategoryFilter === 'chairman') return t.is_chairman;
      return t.category === ecrCategoryFilter;
    });
  }, [teachersList, ecrTeacherSearch, ecrCategoryFilter]);

  // Format slot label helper
  const formatSlotLabel = useCallback((slotId) => {
    const slot =
      slots.find((s) => s.id === slotId) ||
      rosterSlots.find((s) => s.slot_id === slotId);
    if (!slot) return slotId;
    return `${slot.date} (${formatTimeRange12(slot.start_time, slot.end_time)})`;
  }, [slots, rosterSlots]);

  // Recalculate duties handler
  const handleRecalculate = async (targetSlotId = '') => {
    setIsRecalculating(true);
    try {
      const result = await examOpsService.recalculateDuties({
        slot_ids: targetSlotId ? [targetSlotId] : [],
        preserve_manual: preserveManual,
        duty_cap: extraDutyCap,
      });
      await loadRoster();
      const parts = [`${result.generated_count || 0} duties scheduled`];
      if (result.preserved_manual_count) {
        parts.push(`${result.preserved_manual_count} manual overrides preserved`);
      }
      showBanner?.(`Roster updated: ${parts.join(', ')}.`, 'success');
    } catch (err) {
      showBanner?.(`Recalculation error: ${err.message}`, 'danger');
    } finally {
      setIsRecalculating(false);
    }
  };

  // Add Duty handlers
  const handleOpenAdd = (slotId = '', roomId = '') => {
    const availableSlots = rosterSlots.length ? rosterSlots : slots;
    const defaultSlot = slotId || (availableSlots[0]?.slot_id || availableSlots[0]?.id || '');
    const slotObj = rosterSlots.find((s) => s.slot_id === defaultSlot);
    const defaultRoom = roomId || slotObj?.rooms?.find((r) => r.missing > 0)?.room_id || '';

    setAddDutyForm({
      ...EMPTY_ADD_DUTY,
      slot_id: defaultSlot,
      room_id: defaultRoom,
    });
    setAddDutyOpen(true);
  };

  const handleSaveAdd = async (e) => {
    e.preventDefault();
    if (!addDutyForm.slot_id) {
      showBanner?.('Validation Error: Please select an examination time slot.', 'danger');
      return;
    }
    if (!addDutyForm.room_id) {
      showBanner?.('Validation Error: Please select an examination room.', 'danger');
      return;
    }
    if (!addDutyForm.instructor?.trim()) {
      showBanner?.('Validation Error: Please select an invigilator for this duty.', 'danger');
      return;
    }
    setIsSavingDuty(true);
    try {
      await examOpsService.createDuty(addDutyForm);
      await loadRoster();
      setAddDutyOpen(false);
      showBanner?.(`Assigned ${addDutyForm.instructor} to room as manual override.`, 'success');
    } catch (err) {
      showBanner?.(`Assignment failed: ${err.message}`, 'danger');
    } finally {
      setIsSavingDuty(false);
    }
  };

  // Edit Duty handlers
  const handleOpenEdit = (duty) => {
    setEditDuty(duty);
    setEditMode('replace');
    setSwapTargetId('');
    setEditForm({
      instructor: duty.instructor,
      status: duty.status || 'assigned',
      notes: duty.notes || '',
    });
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editDuty) return;
    if (editMode === 'swap') {
      if (!swapTargetId) {
        showBanner?.('Please select a target duty to swap with.', 'danger');
        return;
      }
      setIsSavingDuty(true);
      try {
        await examOpsService.swapDuties(editDuty.id, swapTargetId);
        await loadRoster();
        setEditDuty(null);
        showBanner?.('Successfully swapped invigilation duties.', 'success');
      } catch (err) {
        showBanner?.(`Swap failed: ${err.message}`, 'danger');
      } finally {
        setIsSavingDuty(false);
      }
      return;
    }
    if (!editForm.instructor?.trim()) {
      showBanner?.('Validation Error: Invigilator name cannot be empty.', 'danger');
      return;
    }
    setIsSavingDuty(true);
    try {
      await examOpsService.updateDuty(editDuty.id, editForm);
      await loadRoster();
      setEditDuty(null);
      showBanner?.(`Updated assignment for ${editForm.instructor}.`, 'success');
    } catch (err) {
      showBanner?.(`Update failed: ${err.message}`, 'danger');
    } finally {
      setIsSavingDuty(false);
    }
  };

  // Delete Duty handlers (HCI confirmation modal instead of abrupt browser confirm)
  const handleDeleteDuty = (duty) => {
    setConfirmRemoveDuty(duty);
  };

  const executeRemoveDuty = async () => {
    if (!confirmRemoveDuty) return;
    setIsRemovingDuty(true);
    try {
      await examOpsService.deleteDuty(confirmRemoveDuty.id);
      await loadRoster();
      showBanner?.(`Removed ${confirmRemoveDuty.instructor} assignment.`, 'success');
      setConfirmRemoveDuty(null);
    } catch (err) {
      showBanner?.(`Removal failed: ${err.message}`, 'danger');
    } finally {
      setIsRemovingDuty(false);
    }
  };

  // ------------------------------------------------------------------
  // Manage Faculty (roles, duty caps, admin-added teachers)
  // ------------------------------------------------------------------
  const refreshPolicyRows = useCallback(async () => {
    const rows = await examOpsService.getFacultyPolicy();
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      ...row,
      max_extra_duties_input:
        row.max_extra_duties_override === null || row.max_extra_duties_override === undefined
          ? ''
          : String(row.max_extra_duties_override),
      _dirty: false,
    }));
  }, []);

  const handleOpenManageFaculty = useCallback(async () => {
    setManageOpen(true);
    setPolicyLoading(true);
    try {
      setPolicyRows(await refreshPolicyRows());
    } catch (err) {
      showBanner?.(`Could not load faculty policy: ${err.message}`, 'danger');
    } finally {
      setPolicyLoading(false);
    }
  }, [refreshPolicyRows, showBanner]);

  const updatePolicyRow = useCallback((instructor, field, value) => {
    setPolicyRows((rows) =>
      rows.map((row) =>
        row.instructor === instructor ? { ...row, [field]: value, _dirty: true } : row
      )
    );
  }, []);

  const handleSavePolicyRow = useCallback(
    async (row) => {
      setSavingPolicy(row.instructor);
      try {
        await examOpsService.saveFacultyPolicy({
          instructor: row.instructor,
          role: row.role,
          max_extra_duties:
            row.max_extra_duties_input === '' ? null : Number(row.max_extra_duties_input),
        });
        setPolicyRows(await refreshPolicyRows());
        await loadRoster();
        showBanner?.(
          `Saved policy for ${row.instructor}. Recalculate the roster to redesign duties.`,
          'success'
        );
      } catch (err) {
        showBanner?.(`Could not save policy: ${err.message}`, 'danger');
      } finally {
        setSavingPolicy('');
      }
    },
    [refreshPolicyRows, loadRoster, showBanner]
  );

  const handleAddFaculty = useCallback(
    async (e) => {
      e.preventDefault();
      const name = addFacultyForm.instructor.trim();
      if (!name || name.length < 2) {
        showBanner?.('Validation Error: Faculty member name must be at least 2 characters long.', 'danger');
        return;
      }
      if (!/[A-Za-z]/.test(name)) {
        showBanner?.('Validation Error: Faculty member name must contain letters.', 'danger');
        return;
      }
      if (addFacultyForm.max_extra_duties !== '') {
        const cap = Number(addFacultyForm.max_extra_duties);
        if (isNaN(cap) || cap < 0 || cap > 10) {
          showBanner?.('Validation Error: Extra duty cap must be between 0 and 10.', 'danger');
          return;
        }
      }
      setSavingPolicy('__add__');
      try {
        await examOpsService.saveFacultyPolicy({
          instructor: name,
          role: addFacultyForm.role,
          max_extra_duties:
            addFacultyForm.max_extra_duties === ''
              ? null
              : Number(addFacultyForm.max_extra_duties),
        });
        setAddFacultyForm({ instructor: '', role: 'regular', max_extra_duties: '' });
        setPolicyRows(await refreshPolicyRows());
        await loadRoster();
        showBanner?.(`${name} added to the faculty roster. Recalculating duties...`, 'success');
        // The algorithm redesigns the roster so the new teacher is used.
        await handleRecalculate();
      } catch (err) {
        showBanner?.(`Could not add teacher: ${err.message}`, 'danger');
      } finally {
        setSavingPolicy('');
      }
    },
    [addFacultyForm, refreshPolicyRows, loadRoster, showBanner, handleRecalculate]
  );

  const handleDeletePolicy = useCallback(
    async (row) => {
      const isAdded = row.source === 'policy';
      const ok = window.confirm(
        isAdded
          ? `Remove ${row.instructor} from the faculty roster entirely?`
          : `Reset ${row.instructor} to the default departmental role rules?`
      );
      if (!ok) return;
      setSavingPolicy(row.instructor);
      try {
        await examOpsService.deleteFacultyPolicy(row.instructor);
        setPolicyRows(await refreshPolicyRows());
        await loadRoster();
        showBanner?.(
          isAdded
            ? `${row.instructor} removed from the roster.`
            : `${row.instructor} reset to default rules. Recalculate to apply.`,
          'success'
        );
      } catch (err) {
        showBanner?.(`Could not remove policy: ${err.message}`, 'danger');
      } finally {
        setSavingPolicy('');
      }
    },
    [refreshPolicyRows, loadRoster, showBanner]
  );

  // Slot lookup map for instant metadata access
  const slotLookup = useMemo(() => {
    const map = new Map();
    (rosterSlots || []).forEach((s) => map.set(s.slot_id, s));
    (slots || []).forEach((s) => { if (!map.has(s.id)) map.set(s.id, s); });
    return map;
  }, [rosterSlots, slots]);

  // Distinct dates across slots and duties
  const dateOptions = useMemo(() => {
    const dates = new Set();
    (rosterSlots || []).forEach((s) => { if (s.date) dates.add(s.date); });
    (slots || []).forEach((s) => { if (s.date) dates.add(s.date); });
    (duties || []).forEach((d) => { if (d.slot_date) dates.add(d.slot_date); });
    return Array.from(dates).sort();
  }, [rosterSlots, slots, duties]);

  // Distinct time windows across slots and duties
  const timeOptions = useMemo(() => {
    const timesMap = new Map();
    const addTime = (start, end) => {
      if (!start || !end) return;
      const key = `${start}-${end}`;
      if (!timesMap.has(key)) {
        timesMap.set(key, {
          start,
          end,
          key,
          label: formatTimeRange12(start, end),
        });
      }
    };
    (rosterSlots || []).forEach((s) => addTime(s.start_time, s.end_time));
    (slots || []).forEach((s) => addTime(s.start_time, s.end_time));
    (duties || []).forEach((d) => addTime(d.slot_start_time, d.slot_end_time));
    return Array.from(timesMap.values()).sort((a, b) => a.start.localeCompare(b.start));
  }, [rosterSlots, slots, duties]);

  // Filtered duties
  const filteredDuties = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return duties.filter((d) => {
      const matchQuery =
        !q ||
        (d.instructor || '').toLowerCase().includes(q) ||
        (d.room_name || d.room_id || '').toLowerCase().includes(q) ||
        (d.notes || '').toLowerCase().includes(q);

      const s = slotLookup.get(d.slot_id);
      const dDate = d.slot_date || s?.date || '';
      const dStart = d.slot_start_time || s?.start_time || '';
      const dEnd = d.slot_end_time || s?.end_time || '';
      const dTimeKey = (dStart && dEnd) ? `${dStart}-${dEnd}` : '';

      const matchDate = !dateFilter || dDate === dateFilter;
      const matchTime = !timeFilter || dTimeKey === timeFilter;
      const matchPerson = !personFilter || d.instructor === personFilter;
      const matchType = !typeFilter || d.duty_type === typeFilter;
      const matchSource = !sourceFilter || (d.source || 'auto') === sourceFilter;
      const matchStatus = !statusFilter || (d.status || 'assigned') === statusFilter;
      return matchQuery && matchDate && matchTime && matchPerson && matchType && matchSource && matchStatus;
    });
  }, [duties, searchQuery, personFilter, dateFilter, timeFilter, typeFilter, sourceFilter, statusFilter, slotLookup]);

  // Filtered slots for Room Coverage view
  const filteredCoverageSlots = useMemo(() => {
    return rosterSlots.filter((slot) => {
      const matchDate = !dateFilter || slot.date === dateFilter;
      const slotTimeKey = (slot.start_time && slot.end_time) ? `${slot.start_time}-${slot.end_time}` : '';
      const matchTime = !timeFilter || slotTimeKey === timeFilter;
      return matchDate && matchTime;
    });
  }, [rosterSlots, dateFilter, timeFilter]);

  const personOptions = useMemo(
    () =>
      Array.from(new Set(duties.map((d) => d.instructor).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [duties]
  );

  const getSlotEcr = useCallback(
    (slot, fallbackDuties = []) => {
      if (slot?.ecr_incharge && slot.ecr_incharge !== '—') {
        return slot.ecr_incharge;
      }
      const dutyWithEcr = (fallbackDuties || []).find((d) => d?.ecr_incharge && d.ecr_incharge !== '—');
      if (dutyWithEcr) {
        return dutyWithEcr.ecr_incharge;
      }
      const date = slot?.date || fallbackDuties?.[0]?.slot_date;
      if (!date) return '—';
      const sched = (ecrSchedule || []).find((r) => r.date === date);
      if (!sched) return '—';
      const isMorning = slot?.is_morning !== undefined
        ? slot.is_morning
        : (slot?.start_time || fallbackDuties?.[0]?.slot_start_time)
          ? parseInt((slot?.start_time || fallbackDuties?.[0]?.slot_start_time).split(':')[0], 10) < 12
          : true;
      const incharge = isMorning ? sched.morning_ecr : sched.evening_ecr;
      return incharge || '—';
    },
    [ecrSchedule]
  );

  const dutyBlocks = useMemo(() => {
    const order = new Map(rosterSlots.map((s, idx) => [s.slot_id, idx]));
    const groups = new Map();
    filteredDuties.forEach((d) => {
      const key = d.slot_id || 'unassigned';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(d);
    });
    return Array.from(groups.entries())
      .map(([slotId, list]) => {
        const matched = rosterSlots.find((s) => s.slot_id === slotId);
        const slot = matched || {
          slot_id: slotId,
          date: list[0]?.slot_date || '',
          start_time: list[0]?.slot_start_time || '',
          end_time: list[0]?.slot_end_time || '',
          is_morning: list[0]?.slot_is_morning !== undefined ? list[0].slot_is_morning : true,
          ecr_incharge: list[0]?.ecr_incharge || '',
        };
        const rooms = new Set(list.map((d) => d.room_id || d.room_name));
        return {
          slotId,
          duties: list,
          slot,
          rooms: rooms.size,
          order: order.has(slotId) ? order.get(slotId) : 9999,
        };
      })
      .sort((a, b) => a.order - b.order);
  }, [filteredDuties, rosterSlots]);

  // Filtered faculty for workload view
  const filteredFaculty = useMemo(() => {
    const q = facultySearch.trim().toLowerCase();
    if (!q) return facultyWorkload;
    return facultyWorkload.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.courses || []).some((c) => c.toLowerCase().includes(q))
    );
  }, [facultyWorkload, facultySearch]);

  // Candidate instructors for add modal
  const addSlotContext = useMemo(
    () => rosterSlots.find((s) => s.slot_id === addDutyForm.slot_id) || null,
    [rosterSlots, addDutyForm.slot_id]
  );
  const addRoomContext = useMemo(
    () => addSlotContext?.rooms?.find((r) => r.room_id === addDutyForm.room_id) || null,
    [addSlotContext, addDutyForm.room_id]
  );
  const addCandidates = useMemo(() => {
    if (!addRoomContext) return [];
    const slotDuties = duties.filter((d) => d.slot_id === addDutyForm.slot_id);
    const usedInSlot = new Set(slotDuties.map((d) => d.instructor));
    const labTeacherSet = new Set(addRoomContext.lab_teachers || []);
    const pool = facultyWorkload.filter(
      (m) =>
        !usedInSlot.has(m.name) &&
        (labTeacherSet.has(m.name) || (!m.is_ecl && !m.is_no_duty && !m.is_chairman && !m.is_visiting))
    );
    return pool.sort((a, b) => {
      const aLab = labTeacherSet.has(a.name) ? 0 : 1;
      const bLab = labTeacherSet.has(b.name) ? 0 : 1;
      if (aLab !== bLab) return aLab - bLab;
      return (a.extra_duties || 0) - (b.extra_duties || 0) || a.name.localeCompare(b.name);
    });
  }, [addDutyForm.slot_id, addRoomContext, duties, facultyWorkload]);

  // Swap candidates: duties in other slots held by another instructor
  const swapCandidates = useMemo(() => {
    if (!editDuty) return [];
    return duties
      .filter((d) => d.id !== editDuty.id && d.instructor !== editDuty.instructor)
      .sort((a, b) => (a.slot_date || '').localeCompare(b.slot_date || '') || (a.slot_start_time || '').localeCompare(b.slot_start_time || ''));
  }, [duties, editDuty]);

  // Candidate instructors for edit modal
  const editCandidates = useMemo(() => {
    if (!editDuty) return [];
    const slotDuties = duties.filter(
      (d) => d.slot_id === editDuty.slot_id && d.id !== editDuty.id
    );
    const usedInSlot = new Set(slotDuties.map((d) => d.instructor));
    return facultyWorkload.filter(
      (m) =>
        ((!m.is_ecl && !m.is_no_duty && !m.is_chairman && !m.is_visiting && !usedInSlot.has(m.name)) ||
          m.name === editDuty.instructor)
    );
  }, [duties, editDuty, facultyWorkload]);

  const understaffedCount = stats.understaffed_rooms || 0;
  const errorCount = stats.error_count || rosterIssues.filter((i) => i.severity === 'error').length;
  const warningCount = Math.max(0, rosterIssues.length - errorCount);
  const viewMeta = VIEW_META[activeView] || VIEW_META.assignments;
  const advancedFilterCount = [personFilter, typeFilter, sourceFilter, statusFilter].filter(Boolean).length;
  const hasAnyDutyFilter = Boolean(searchQuery || dateFilter || timeFilter || advancedFilterCount > 0);
  const resetDutyFilters = () => {
    setSearchQuery('');
    setPersonFilter('');
    setDateFilter('');
    setTimeFilter('');
    setTypeFilter('');
    setSourceFilter('');
    setStatusFilter('');
  };

  return (
    <div className="itms-dash__main">
      {/* Contextual Page Header */}
      <div className="itms-dash__pageHeader" style={{ alignItems: 'flex-start' }}>
        <div>
          <h1 className="itms-dash__pageTitle">{viewMeta.title}</h1>
          <p className="itms-dash__pageSub">
            {viewMeta.subtitle}
          </p>
        </div>

        {/* Streamlined Header Controls: Export menu + Assign Duty + Recalculate */}
        <div
          ref={exportMenuRef}
          style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}
        >
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="btn btn--outline"
              disabled={!isDatesheetPublished}
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              title="Download PDF or Excel invigilation reports"
              onClick={() => setExportMenuOpen((prev) => !prev)}
            >
              Export Reports <span style={{ fontSize: '0.7rem' }} aria-hidden="true">&#9662;</span>
            </button>

            {exportMenuOpen && isDatesheetPublished && (
              <div
                role="menu"
                aria-label="Invigilation Reports"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  minWidth: '250px',
                  background: '#ffffff',
                  border: '1px solid var(--itms-border-strong)',
                  borderRadius: '10px',
                  boxShadow: 'var(--itms-shadow-md)',
                  padding: '0.45rem',
                  zIndex: 70,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.35rem',
                }}
              >
                {[
                  {
                    key: 'daily',
                    label: 'Daily Exam Summary',
                    desc: 'Slots, ECR, halls & invigilators',
                    pdfUrl: examOpsService.getDailySummaryPdfUrl(),
                    xlsxUrl: examOpsService.getDailySummaryXlsxUrl(),
                  },
                  {
                    key: 'workload',
                    label: 'Workload & ECR Rotation',
                    desc: 'Teacher quotas & shift schedule',
                    pdfUrl: examOpsService.getWorkloadEcrPdfUrl(),
                    xlsxUrl: examOpsService.getWorkloadEcrXlsxUrl(),
                  },
                  {
                    key: 'faculty',
                    label: 'Faculty Duty Blocks',
                    desc: 'Per-instructor printable sheets',
                    pdfUrl: examOpsService.getFacultySchedulesPdfUrl(),
                    xlsxUrl: examOpsService.getFacultySchedulesXlsxUrl(),
                  },
                ].map((grp) => (
                  <div
                    key={grp.key}
                    style={{
                      padding: '0.4rem 0.5rem',
                      borderRadius: '7px',
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <div style={{ fontSize: '0.79rem', fontWeight: 700, color: 'var(--iiui-navy)' }}>
                      {grp.label}
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--itms-text-muted)', marginBottom: '0.3rem' }}>
                      {grp.desc}
                    </div>
                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      <a
                        href={grp.xlsxUrl}
                        download
                        role="menuitem"
                        onClick={() => setExportMenuOpen(false)}
                        className="btn btn--sm btn--outline"
                        style={{ flex: 1, fontSize: '0.73rem', color: '#166534', borderColor: '#bbf7d0', background: '#ffffff' }}
                      >
                        Excel (.xlsx)
                      </a>
                      <a
                        href={grp.pdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        role="menuitem"
                        onClick={() => setExportMenuOpen(false)}
                        className="btn btn--sm btn--outline"
                        style={{ flex: 1, fontSize: '0.73rem', color: '#1e3a8a', borderColor: '#bfdbfe', background: '#ffffff' }}
                      >
                        PDF (.pdf)
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn btn--outline"
            onClick={() => handleOpenAdd()}
            disabled={!isDatesheetPublished}
          >
            + Assign Duty
          </button>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              padding: '0.38rem 0.65rem',
              borderRadius: '8px',
              background: '#ffffff',
              border: '1px solid var(--itms-border)',
              fontSize: '0.78rem',
              fontWeight: 500,
              color: 'var(--itms-text-secondary)',
              cursor: 'pointer',
              userSelect: 'none',
            }}
            title="Keep manual overrides intact when recalculating automated duties."
          >
            <input
              type="checkbox"
              checked={preserveManual}
              onChange={(e) => setPreserveManual(e.target.checked)}
              style={{ accentColor: 'var(--iiui-green)' }}
            />
            Keep Manual
          </label>

          <button
            type="button"
            className="btn btn--primary"
            onClick={() => handleRecalculate()}
            disabled={isRecalculating || !isDatesheetPublished}
          >
            {isRecalculating ? 'Recalculating...' : 'Recalculate Roster'}
          </button>
        </div>
      </div>

      {/* Clickable 4-Metric Status Strip (Quick Jump + System Status Visibility) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '0.85rem',
          marginBottom: '1.25rem',
        }}
      >
        {[
          {
            view: 'assignments',
            label: 'Total Duties',
            value: stats.total_duties ?? duties.length,
            sub: `${stats.own_subject_count || 0} own paper · ${stats.extra_count || 0} extra`,
            accent: 'var(--iiui-green)',
            valueColor: 'var(--iiui-navy)',
          },
          {
            view: 'coverage',
            label: 'Rooms Covered',
            value: `${stats.staffed_rooms ?? 0} / ${stats.required_rooms ?? 0}`,
            sub: understaffedCount > 0 ? `${understaffedCount} hall(s) understaffed` : 'All active halls staffed',
            accent: understaffedCount > 0 ? 'var(--itms-danger)' : '#0284c7',
            valueColor: understaffedCount > 0 ? 'var(--itms-danger)' : 'var(--iiui-navy)',
          },
          {
            view: 'workload',
            label: 'Faculty Active',
            value: facultyWorkload.length,
            sub: `Cap ${extraDutyCap} extra · ${stats.ecr_count || 0} ECR members`,
            accent: '#d97706',
            valueColor: 'var(--iiui-navy)',
          },
          {
            view: 'rules',
            label: 'Rule Validation',
            value: errorCount > 0 ? `${errorCount} Errors` : warningCount > 0 ? `${warningCount} Notices` : 'All Passed',
            sub: errorCount > 0 ? 'Review conflicts in validation view' : warningCount > 0 ? 'Soft quota notices only' : 'Zero conflicts across slots',
            accent: errorCount > 0 ? 'var(--itms-danger)' : warningCount > 0 ? '#d97706' : '#16a34a',
            valueColor: errorCount > 0 ? 'var(--itms-danger)' : warningCount > 0 ? '#b45309' : '#15803d',
          },
        ].map((card) => {
          const isCurrent = activeView === card.view;
          return (
            <button
              key={card.view}
              type="button"
              onClick={() => setActiveView(card.view)}
              style={{
                textAlign: 'left',
                background: isCurrent ? '#f8faf8' : '#ffffff',
                border: isCurrent ? `1.5px solid ${card.accent}` : '1px solid var(--itms-border)',
                borderLeft: `4px solid ${card.accent}`,
                borderRadius: '8px',
                padding: '0.8rem 1rem',
                cursor: 'pointer',
                transition: 'border-color 150ms ease, background-color 150ms ease',
              }}
            >
              <div style={{ fontSize: '0.71rem', fontWeight: 700, color: 'var(--itms-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                {card.label}
              </div>
              <div style={{ fontSize: '1.4rem', fontWeight: 800, color: card.valueColor, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {card.value}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
                {card.sub}
              </div>
            </button>
          );
        })}
      </div>

      {/* VIEW 1: Duty Assignments Table */}
      {activeView === 'assignments' && (
        <>
          {/* Progressive-Disclosure Filter Bar */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid var(--itms-border)',
              borderRadius: '10px',
              padding: '0.75rem 1rem',
              marginBottom: '1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.65rem', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', flex: '1 1 auto' }}>
                <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 280 }}>
                  <input
                    type="text"
                    className="form-control"
                    aria-label="Search invigilator or room"
                    style={{ width: '100%', paddingRight: searchQuery ? '28px' : undefined, fontSize: '0.84rem' }}
                    placeholder="Search invigilator or room..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search text"
                      style={{
                        position: 'absolute',
                        right: 6,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--itms-text-muted)',
                        cursor: 'pointer',
                        fontSize: '1rem',
                        lineHeight: 1,
                        padding: '2px 4px',
                      }}
                    >
                      &times;
                    </button>
                  )}
                </div>

                <select
                  className="form-control"
                  aria-label="Filter by exam date"
                  style={{ width: 'auto', fontSize: '0.84rem' }}
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                >
                  <option value="">All Exam Dates</option>
                  {dateOptions.map((dt) => (
                    <option key={dt} value={dt}>
                      {formatHumanDate(dt)}
                    </option>
                  ))}
                </select>

                <select
                  className="form-control"
                  aria-label="Filter by exam session"
                  style={{ width: 'auto', fontSize: '0.84rem' }}
                  value={timeFilter}
                  onChange={(e) => setTimeFilter(e.target.value)}
                >
                  <option value="">All Sessions</option>
                  {timeOptions.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className={`btn btn--sm ${showMoreFilters || advancedFilterCount > 0 ? 'btn--secondary' : 'btn--outline'}`}
                  aria-expanded={showMoreFilters}
                  onClick={() => setShowMoreFilters((prev) => !prev)}
                >
                  More Filters{advancedFilterCount > 0 ? ` (${advancedFilterCount})` : ''}
                </button>

                {hasAnyDutyFilter && (
                  <button
                    type="button"
                    className="btn btn--sm btn--outline"
                    onClick={resetDutyFilters}
                  >
                    Reset
                  </button>
                )}
              </div>

              <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
                {filteredDuties.length} of {duties.length} assignments
              </span>
            </div>

            {showMoreFilters && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.6rem',
                  flexWrap: 'wrap',
                  paddingTop: '0.6rem',
                  borderTop: '1px solid var(--itms-border)',
                }}
              >
                <select
                  className="form-control"
                  aria-label="Filter by invigilator"
                  style={{ width: 'auto', fontSize: '0.82rem' }}
                  value={personFilter}
                  onChange={(e) => setPersonFilter(e.target.value)}
                >
                  <option value="">All Invigilators</option>
                  {personOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>

                <select
                  className="form-control"
                  aria-label="Filter by duty type"
                  style={{ width: 'auto', fontSize: '0.82rem' }}
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                >
                  <option value="">All Duty Types</option>
                  <option value="own_subject">Own Subject (Exempt)</option>
                  <option value="extra">Extra Duty (Counted)</option>
                </select>

                <select
                  className="form-control"
                  aria-label="Filter by assignment source"
                  style={{ width: 'auto', fontSize: '0.82rem' }}
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                >
                  <option value="">All Sources</option>
                  <option value="auto">Auto-Generated</option>
                  <option value="manual">Manual Override</option>
                </select>

                <select
                  className="form-control"
                  aria-label="Filter by duty status"
                  style={{ width: 'auto', fontSize: '0.82rem' }}
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="">All Statuses</option>
                  {DUTY_STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {st.charAt(0).toUpperCase() + st.slice(1)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Duty blocks grouped by exam slot */}
          {isLoading ? (
            <div className="card-table-wrapper" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--itms-text-muted)' }}>
              Loading invigilation roster...
            </div>
          ) : duties.length === 0 ? (
            <div className="card-table-wrapper" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--itms-text-muted)' }}>
              <p style={{ margin: '0 0 0.75rem', fontWeight: 500 }}>
                No invigilation duty roster has been generated yet.
              </p>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => handleRecalculate()}
                disabled={isRecalculating || !isDatesheetPublished}
              >
                {isRecalculating ? 'Generating...' : 'Generate Invigilation Roster'}
              </button>
            </div>
          ) : dutyBlocks.length === 0 ? (
            <div className="card-table-wrapper" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--itms-text-muted)' }}>
              No assignments matched your filters.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {dutyBlocks.map((block) => (
                <div key={block.slotId} className="card-table-wrapper" style={{ padding: '0.9rem 1.15rem' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '1rem',
                      marginBottom: '0.65rem',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                      <strong style={{ color: 'var(--iiui-navy)', fontSize: '0.95rem' }}>
                        {block.slot.date ? formatHumanDate(block.slot.date) : block.slotId}
                      </strong>
                      {block.slot.start_time && (
                        <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)', fontWeight: 600 }}>
                          {formatTimeRange12(block.slot.start_time, block.slot.end_time)}
                        </span>
                      )}
                      {block.slot.is_morning !== undefined && (
                        <span
                          style={{
                            fontSize: '0.72rem',
                            fontWeight: 600,
                            padding: '2px 7px',
                            borderRadius: 4,
                            background: block.slot.is_morning ? '#fffbeb' : '#f1f5f9',
                            color: block.slot.is_morning ? '#92400e' : '#334155',
                          }}
                        >
                          {block.slot.is_morning ? 'Morning' : 'Evening'}
                        </span>
                      )}
                      {(() => {
                        const ecr = getSlotEcr(block.slot, block.duties);
                        const hasEcr = ecr && ecr !== '—';
                        return (
                          <span
                            style={{
                              fontSize: '0.74rem',
                              fontWeight: 600,
                              padding: '2px 9px',
                              borderRadius: 4,
                              background: hasEcr ? '#ecfdf5' : '#f8fafc',
                              color: hasEcr ? '#065f46' : '#4b5563',
                              border: `1px solid ${hasEcr ? '#a7f3d0' : '#e2e8f0'}`,
                            }}
                            title={`Examination Control Room Incharge for this ${block.slot.is_morning ? 'Morning' : 'Evening'} shift`}
                          >
                            ECR Incharge: {hasEcr ? ecr : 'Not Assigned'}
                          </span>
                        );
                      })()}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--itms-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        {block.rooms} room{block.rooms === 1 ? '' : 's'} &middot; {block.duties.length} dut{block.duties.length === 1 ? 'y' : 'ies'}
                      </span>
                      <button
                        type="button"
                        className="btn btn--sm btn--outline"
                        onClick={() => handleOpenAdd(block.slotId)}
                        disabled={!isDatesheetPublished}
                      >
                        + Add Duty
                      </button>
                    </div>
                  </div>

                  <table className="data-table">
                    <thead>
                      <tr>
                        <th style={{ width: '16%' }}>Room / Lab</th>
                        <th style={{ width: '34%' }}>Invigilator</th>
                        <th style={{ width: '16%' }}>Duty Type</th>
                        <th style={{ width: '16%' }}>Status</th>
                        <th style={{ width: '18%', textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {block.duties.map((duty) => {
                        const isOwn = duty.duty_type === 'own_subject';
                        const isManual = duty.source === 'manual';
                        const statusVal = duty.status || 'assigned';
                        const roleTag = duty.is_chairman
                          ? 'Chairman/HOD'
                          : duty.is_visiting
                            ? 'Visiting'
                            : duty.is_senior_role
                              ? 'Senior (Max 2)'
                              : duty.is_ecl
                                ? 'ECL'
                                : duty.is_no_duty
                                  ? 'No-Duty'
                                  : null;
                        return (
                          <tr key={duty.id}>
                            <td>
                              <div style={{ fontWeight: 700, color: 'var(--iiui-navy)' }}>
                                {duty.room_name || duty.room_id}
                              </div>
                              <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)' }}>
                                {duty.room_type === 'lab' ? 'Computer Lab' : 'Written Hall'}
                              </div>
                            </td>
                            <td>
                              <div style={{ fontWeight: 600, color: '#0f172a' }}>
                                {duty.instructor}
                              </div>
                              {(roleTag || duty.notes) && (
                                <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)', marginTop: 1 }}>
                                  {[roleTag, duty.notes].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </td>
                            <td>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '2px 8px',
                                  borderRadius: '9999px',
                                  fontSize: '0.73rem',
                                  fontWeight: 600,
                                  background: isOwn ? '#f0fdf4' : '#eff6ff',
                                  color: isOwn ? '#15803d' : '#1d4ed8',
                                  border: `1px solid ${isOwn ? '#bbf7d0' : '#bfdbfe'}`,
                                }}
                              >
                                {isOwn ? 'Own Subject' : 'Extra Duty'}
                              </span>
                            </td>
                            <td>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '2px 8px',
                                  borderRadius: '9999px',
                                  fontSize: '0.72rem',
                                  fontWeight: 600,
                                  background:
                                    statusVal === 'completed'
                                      ? '#f0fdf4'
                                      : statusVal === 'absent'
                                        ? '#fef2f2'
                                        : '#f1f5f9',
                                  color:
                                    statusVal === 'completed'
                                      ? '#15803d'
                                      : statusVal === 'absent'
                                        ? '#b91c1c'
                                        : '#334155',
                                }}
                              >
                                {statusVal.charAt(0).toUpperCase() + statusVal.slice(1)}
                              </span>
                              {isManual && (
                                <span
                                  style={{
                                    marginLeft: 6,
                                    fontSize: '0.7rem',
                                    fontWeight: 600,
                                    color: '#92400e',
                                  }}
                                >
                                  (Manual)
                                </span>
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: '0.35rem', justifyContent: 'flex-end' }}>
                                <button
                                  type="button"
                                  className="btn btn--sm btn--outline"
                                  onClick={() => handleOpenEdit(duty)}
                                  aria-label={`Edit duty for ${duty.instructor} in ${duty.room_name || duty.room_id}`}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--sm btn--danger"
                                  onClick={() => handleDeleteDuty(duty)}
                                  aria-label={`Remove duty for ${duty.instructor} from ${duty.room_name || duty.room_id}`}
                                >
                                  Remove
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* VIEW: ECR & Faculty Roles Management */}
      {activeView === 'ecr' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          {/* Section 1: ECR Shift Rotation Schedule */}
          <div className="card-table-wrapper" style={{ padding: '1rem 1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>
                  ECR Shift Rotation Schedule ({ecrSchedule.length} Exam Days)
                </h3>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
                  Morning Shift ECR covers all morning slots; Evening Shift ECR covers all evening slots (Control Room duty only &mdash; never scheduled during own exams or room invigilation, and balanced equally across ECR staff).
                </p>
              </div>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => handleRecalculate('')}
                disabled={isRecalculating}
              >
                {isRecalculating ? 'Recalculating...' : 'Recalculate Roster with Current Roles'}
              </button>
            </div>

            {ecrSchedule.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--itms-text-muted)', fontSize: '0.88rem' }}>
                No active exam dates in datesheet. Please generate or publish a datesheet first.
              </div>
            ) : (
              <div className="table-responsive">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: '20%' }}>Date &amp; Day</th>
                      <th style={{ width: '32%' }}>Morning Shift ECR</th>
                      <th style={{ width: '32%' }}>Evening Shift ECR</th>
                      <th style={{ width: '16%', textAlign: 'center' }}>Swap / Station</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ecrSchedule.map((dayItem) => {
                      const canSwap =
                        dayItem.morning_ecr &&
                        dayItem.morning_ecr !== '—' &&
                        dayItem.evening_ecr &&
                        dayItem.evening_ecr !== '—';
                      const isRowBusy = isUpdatingEcrShift.startsWith(dayItem.date);
                      return (
                        <tr key={dayItem.date}>
                          <td style={{ verticalAlign: 'top', paddingTop: '0.85rem' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{formatHumanDate(dayItem.date)}</div>
                            <div style={{ fontSize: '0.78rem', color: 'var(--itms-text-muted)' }}>{dayItem.day}</div>
                          </td>
                          <td style={{ verticalAlign: 'top', paddingTop: '0.75rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.3rem' }}>
                              <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 7px', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 700 }}>
                                Morning
                              </span>
                              {dayItem.morning_slots_count > 0 ? (
                                <select
                                  className="form-control form-control--sm"
                                  aria-label={`Morning ECR for ${dayItem.date}`}
                                  value={dayItem.morning_ecr || ''}
                                  disabled={isRowBusy}
                                  onChange={(e) => handleChangeEcrShift(dayItem.date, 'morning', e.target.value)}
                                  style={{ width: 'auto', minWidth: 165, fontSize: '0.8rem', fontWeight: 600 }}
                                >
                                  {ecrMembers.map((m) => (
                                    <option key={m.name} value={m.name}>{m.name}</option>
                                  ))}
                                  {dayItem.morning_ecr && !ecrMembers.some((m) => m.name === dayItem.morning_ecr) && (
                                    <option value={dayItem.morning_ecr}>{dayItem.morning_ecr}</option>
                                  )}
                                  {dayItem.morning_is_manual && (
                                    <option value="__auto__">&#x21BA; Reset to Auto</option>
                                  )}
                                </select>
                              ) : (
                                <span style={{ color: 'var(--itms-text-muted)', fontSize: '0.8rem' }}>—</span>
                              )}
                              {dayItem.morning_is_manual && (
                                <span style={{ fontSize: '0.68rem', fontWeight: 700, background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a', padding: '1px 5px', borderRadius: 4 }}>
                                  Manual
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)' }}>
                              Slots: {dayItem.morning_slots.join(' · ') || 'None scheduled'}
                            </div>
                          </td>
                          <td style={{ verticalAlign: 'top', paddingTop: '0.75rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.3rem' }}>
                              <span style={{ background: '#ede9fe', color: '#5b21b6', padding: '2px 7px', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 700 }}>
                                Evening
                              </span>
                              {dayItem.evening_slots_count > 0 ? (
                                <select
                                  className="form-control form-control--sm"
                                  aria-label={`Evening ECR for ${dayItem.date}`}
                                  value={dayItem.evening_ecr || ''}
                                  disabled={isRowBusy}
                                  onChange={(e) => handleChangeEcrShift(dayItem.date, 'evening', e.target.value)}
                                  style={{ width: 'auto', minWidth: 165, fontSize: '0.8rem', fontWeight: 600 }}
                                >
                                  {ecrMembers.map((m) => (
                                    <option key={m.name} value={m.name}>{m.name}</option>
                                  ))}
                                  {dayItem.evening_ecr && !ecrMembers.some((m) => m.name === dayItem.evening_ecr) && (
                                    <option value={dayItem.evening_ecr}>{dayItem.evening_ecr}</option>
                                  )}
                                  {dayItem.evening_is_manual && (
                                    <option value="__auto__">&#x21BA; Reset to Auto</option>
                                  )}
                                </select>
                              ) : (
                                <span style={{ color: 'var(--itms-text-muted)', fontSize: '0.8rem' }}>—</span>
                              )}
                              {dayItem.evening_is_manual && (
                                <span style={{ fontSize: '0.68rem', fontWeight: 700, background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a', padding: '1px 5px', borderRadius: 4 }}>
                                  Manual
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)' }}>
                              Slots: {dayItem.evening_slots.join(' · ') || 'None scheduled'}
                            </div>
                          </td>
                          <td style={{ verticalAlign: 'middle', textAlign: 'center' }}>
                            <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem' }}>
                              {canSwap && (
                                <button
                                  type="button"
                                  className="btn btn--sm btn--outline"
                                  disabled={isRowBusy}
                                  onClick={() => handleSwapEcrShifts(dayItem.date)}
                                  title="Swap Morning and Evening ECR members for this day"
                                >
                                  &#8644; Swap M/E
                                </button>
                              )}
                              <span style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)' }}>
                                Room 26
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Section 2: Faculty Members, Quotas & Role Management */}
          <div className="card-table-wrapper" style={{ padding: '1rem 1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>
                  Faculty Roles, Academic Quotas &amp; ECR Assignment ({teachersList.length} Faculty Members)
                </h3>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
                  Assign teachers to the ECR relief rotation, or adjust faculty roles. Roster priorities automatically balance duties.
                </p>
              </div>
            </div>

            {/* Filter toolbar */}
            <div style={{ display: 'flex', gap: '0.6rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
              <input
                type="text"
                className="form-control"
                placeholder="Search faculty by name, designation, department..."
                value={ecrTeacherSearch}
                onChange={(e) => setEcrTeacherSearch(e.target.value)}
                style={{ flex: '1 1 240px', minWidth: '220px', fontSize: '0.85rem' }}
              />
              <select
                className="form-control"
                value={ecrCategoryFilter}
                onChange={(e) => setEcrCategoryFilter(e.target.value)}
                style={{ width: 'auto', minWidth: '180px', fontSize: '0.85rem' }}
              >
                <option value="all">All Faculty ({teachersList.length})</option>
                <option value="ecr">ECR Members Only ({teachersList.filter((t) => t.is_ecr).length})</option>
                <option value="lecturer">Lecturers ({teachersList.filter((t) => t.category === 'lecturer').length})</option>
                <option value="assistant">Assistant Professors ({teachersList.filter((t) => t.category === 'assistant').length})</option>
                <option value="associate">Associate Professors ({teachersList.filter((t) => t.category === 'associate').length})</option>
                <option value="professor">Professors ({teachersList.filter((t) => t.category === 'professor').length})</option>
                <option value="visiting">Visiting Faculty ({teachersList.filter((t) => t.is_visiting).length})</option>
                <option value="chairman">Chairman / HOD ({teachersList.filter((t) => t.is_chairman).length})</option>
              </select>
            </div>

            {/* Faculty Table */}
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: '25%' }}>Faculty Member</th>
                    <th style={{ width: '20%' }}>Designation</th>
                    <th style={{ width: '10%', textAlign: 'center' }}>Extra Quota</th>
                    <th style={{ width: '18%' }}>System Role</th>
                    <th style={{ width: '15%', textAlign: 'center' }}>ECR Role</th>
                    <th style={{ width: '12%', textAlign: 'center' }}>Duty Load</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTeachers.map((teacher) => {
                    const isEcr = teacher.is_ecr;
                    return (
                      <tr key={teacher.id || teacher.name} style={{ background: isEcr ? '#f8fafc' : 'inherit' }}>
                        <td>
                          <div style={{ fontWeight: 700, color: '#0f172a' }}>{teacher.name}</div>
                          <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{teacher.department || 'Computer Science'}</div>
                        </td>
                        <td>
                          <span style={{ fontSize: '0.82rem', color: '#334155' }}>
                            {teacher.designation || 'Lecturer'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '2px 8px',
                              borderRadius: '4px',
                              fontWeight: 700,
                              fontSize: '0.78rem',
                              background: teacher.effective_cap === 0 ? '#f1f5f9' : '#dbeafe',
                              color: teacher.effective_cap === 0 ? '#64748b' : '#1e40af',
                            }}
                          >
                            {teacher.effective_cap} {teacher.effective_cap === 1 ? 'duty' : 'duties'}
                          </span>
                        </td>
                        <td>
                          <select
                            className="form-control form-control--sm"
                            value={teacher.role || 'regular'}
                            onChange={(e) => handleUpdateTeacherRole(teacher.name, e.target.value)}
                            disabled={isUpdatingRole}
                            style={{ fontSize: '0.8rem', padding: '3px 8px' }}
                          >
                            <option value="regular">Regular (Duty Pool)</option>
                            <option value="ecr">ECR (Relief Rotation)</option>
                            <option value="chairman">Chairman (Own Exam)</option>
                            <option value="visiting">Visiting (Own Exam)</option>
                            <option value="senior">Most Senior (Dire Need)</option>
                            <option value="no_duty">No Duty (Visits Only)</option>
                          </select>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {isEcr ? (
                            <button
                              type="button"
                              className="btn btn--sm"
                              onClick={() => handleUpdateTeacherRole(teacher.name, 'regular')}
                              disabled={isUpdatingRole}
                              style={{
                                background: '#fef3c7',
                                borderColor: '#fde68a',
                                color: '#92400e',
                                fontWeight: 700,
                                fontSize: '0.75rem',
                                padding: '3px 8px',
                              }}
                              title="Click to remove from ECR"
                            >
                              ★ ECR Active (Remove)
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn--sm btn--outline"
                              onClick={() => handleUpdateTeacherRole(teacher.name, 'ecr')}
                              disabled={isUpdatingRole}
                              style={{
                                fontSize: '0.75rem',
                                padding: '3px 8px',
                                color: '#047857',
                                borderColor: '#a7f3d0',
                              }}
                              title="Click to assign ECR role"
                            >
                              + Make ECR
                            </button>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span style={{ fontWeight: 700, color: teacher.extra_duties > teacher.effective_cap ? 'var(--itms-danger)' : '#0f172a' }}>
                            {teacher.extra_duties}
                          </span>
                          <span style={{ fontSize: '0.74rem', color: '#64748b' }}>
                            {' '}/ {teacher.effective_cap} extra
                          </span>
                          {teacher.own_subject_duties > 0 && (
                            <div style={{ fontSize: '0.72rem', color: '#059669' }}>
                              +{teacher.own_subject_duties} own
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: Room Coverage View */}
      {activeView === 'coverage' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Filter Bar for Room Coverage */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid var(--itms-border)',
              borderRadius: '8px',
              padding: '0.75rem 1rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
              <select
                className="form-control"
                style={{ width: 'auto', fontSize: '0.84rem', padding: '5px 9px' }}
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                title="Filter by Exam Date"
              >
                  <option value="">All Exam Dates</option>
                  {dateOptions.map((dt) => (
                    <option key={dt} value={dt}>
                      {formatHumanDate(dt)}
                    </option>
                  ))}
              </select>

              <select
                className="form-control"
                style={{ width: 'auto', fontSize: '0.84rem', padding: '5px 9px' }}
                value={timeFilter}
                onChange={(e) => setTimeFilter(e.target.value)}
                title="Filter by Exam Time Slot"
              >
                <option value="">All Exam Times</option>
                {timeOptions.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </select>

              {(dateFilter || timeFilter) && (
                <button
                  type="button"
                  className="btn btn--sm btn--outline"
                  onClick={() => {
                    setDateFilter('');
                    setTimeFilter('');
                  }}
                  style={{ fontSize: '0.78rem' }}
                >
                  Clear Filters
                </button>
              )}
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--itms-text-muted)' }}>
              Showing {filteredCoverageSlots.length} of {rosterSlots.length} exam slots
            </div>
          </div>

          {filteredCoverageSlots.length === 0 ? (
            <div className="card-table-wrapper" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--itms-text-muted)', fontSize: '0.9rem' }}>
              {rosterSlots.length === 0
                ? 'No exam slots available. Please generate or publish a datesheet first.'
                : 'No examination slots match the selected date and time filter.'}
            </div>
          ) : (
            filteredCoverageSlots.map((slot) => (
              <div key={slot.slot_id} className="card-table-wrapper" style={{ padding: '0.85rem 1.15rem' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '1rem',
                    marginBottom: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <strong style={{ color: 'var(--iiui-navy)', fontSize: '0.95rem' }}>
                      {formatHumanDate(slot.date)} &middot; {formatTimeRange12(slot.start_time, slot.end_time)}
                    </strong>
                    <span
                      style={{
                        fontSize: '0.72rem',
                        fontWeight: 600,
                        padding: '2px 7px',
                        borderRadius: 4,
                        background: slot.is_morning ? '#fffbeb' : '#f1f5f9',
                        color: slot.is_morning ? '#b45309' : '#334155',
                      }}
                    >
                      {slot.is_morning ? 'Morning' : 'Evening'}
                    </span>
                    {(() => {
                      const ecr = getSlotEcr(slot);
                      const hasEcr = ecr && ecr !== '—';
                      return (
                        <span
                          style={{
                            fontSize: '0.74rem',
                            fontWeight: 600,
                            padding: '2px 9px',
                            borderRadius: 4,
                            background: hasEcr ? '#ecfdf5' : '#f8fafc',
                            color: hasEcr ? '#065f46' : '#64748b',
                            border: `1px solid ${hasEcr ? '#a7f3d0' : '#e2e8f0'}`,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                          }}
                          title={`Examination Control Room Incharge for this ${slot.is_morning ? 'Morning' : 'Evening'} slot`}
                        >
                          <span style={{ fontWeight: 700, color: hasEcr ? '#047857' : '#475569' }}>
                            ECR:
                          </span>
                          <span>{hasEcr ? ecr : 'Not Assigned'}</span>
                        </span>
                      );
                    })()}
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm btn--outline"
                    onClick={() => handleRecalculate(slot.slot_id)}
                    disabled={isRecalculating}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.78rem' }}
                  >
                    Recalculate Slot
                  </button>
                </div>

                <table className="data-table">
                <thead>
                  <tr>
                    <th>Room / Lab</th>
                    <th>Type</th>
                    <th>Required</th>
                    <th>Assigned</th>
                    <th>Coverage Status</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {(slot.rooms || []).map((room) => {
                    const isUnder = room.missing > 0;
                    const isOver = room.overstaffed > 0;
                    return (
                      <tr key={`${slot.slot_id}-${room.room_id}`}>
                        <td style={{ fontWeight: 600 }}>{room.room_name}</td>
                        <td>{room.is_lab ? 'Lab' : 'Hall'}</td>
                        <td>{room.required}</td>
                        <td style={{ fontWeight: 700 }}>{room.assigned}</td>
                        <td>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '2px 8px',
                              borderRadius: '9999px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              background: isUnder ? '#fef2f2' : isOver ? '#fffbeb' : '#f0fdf4',
                              color: isUnder ? '#b91c1c' : isOver ? '#b45309' : '#15803d',
                              border: `1px solid ${isUnder ? '#fecaca' : isOver ? '#fde68a' : '#bbf7d0'}`,
                            }}
                          >
                            {isUnder
                              ? `Understaffed (${room.missing} missing)`
                              : isOver
                                ? `Overstaffed (+${room.overstaffed})`
                                : 'Fully Staffed'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {isUnder ? (
                            <button
                              type="button"
                              className="btn btn--sm btn--outline"
                              onClick={() => handleOpenAdd(slot.slot_id, room.room_id)}
                              style={{ fontSize: '0.76rem' }}
                            >
                              + Assign
                            </button>
                          ) : (
                            <span style={{ color: 'var(--itms-text-muted)', fontSize: '0.78rem' }}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(!slot.rooms || slot.rooms.length === 0) && (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', color: 'var(--itms-text-muted)', padding: '1rem' }}>
                        No examination rooms active in this slot.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )))}
        </div>
      )}

      {/* VIEW 3: Faculty Workload View */}
      {activeView === 'workload' && (
        <>
          <div
            style={{
              background: '#ffffff',
              border: '1px solid var(--itms-border)',
              borderRadius: '8px',
              padding: '0.75rem 1rem',
              marginBottom: '1rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '1rem',
            }}
          >
            <div>
              <input
                type="text"
                className="form-control"
                style={{ width: '260px', padding: '5px 9px', fontSize: '0.84rem' }}
                placeholder="Search faculty name or course..."
                value={facultySearch}
                onChange={(e) => setFacultySearch(e.target.value)}
              />
            </div>
            <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
              Showing {filteredFaculty.length} faculty members &bull; Extra Duty Cap: {extraDutyCap}
            </span>
          </div>

          <div className="card-table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Faculty Member</th>
                  <th>Assigned Courses</th>
                  <th style={{ width: 100 }}>Extra Duties</th>
                  <th style={{ width: 90 }}>Own Subject</th>
                  <th style={{ width: 90 }}>ECR Shifts</th>
                  <th style={{ width: 90 }}>Total</th>
                  <th style={{ width: 150 }}>Quota Capacity</th>
                  <th style={{ width: 140 }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredFaculty.map((member) => {
                  const maxDuties = member.max_duties ?? extraDutyCap;
                  const capReached =
                    member.is_no_duty ||
                    member.is_ecl ||
                    member.is_chairman ||
                    member.is_visiting ||
                    member.extra_duties >= maxDuties;
                  return (
                    <tr key={member.name}>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--iiui-navy)' }}>{member.name}</div>
                        {member.faculty_role && member.faculty_role !== 'regular' && (
                          <div style={{ fontSize: '0.7rem', color: 'var(--itms-text-muted)', marginTop: 1 }}>
                            {FACULTY_ROLE_LABELS[member.faculty_role] || member.faculty_role}
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: '0.78rem', color: 'var(--itms-text-muted)', maxWidth: 260 }}>
                        {member.courses?.length ? member.courses.join(', ') : '—'}
                      </td>
                      <td style={{ fontWeight: 700 }}>{member.extra_duties}</td>
                      <td>{member.own_subject_duties}</td>
                      <td>{member.ecr_rotation_duties || 0}</td>
                      <td style={{ fontWeight: 700, color: 'var(--iiui-navy)' }}>{member.total_duties}</td>
                      <td>
                        {member.is_no_duty ? (
                          <span style={{ fontSize: '0.74rem', color: '#9a3412', fontWeight: 600 }}>
                            No-Duty Role
                          </span>
                        ) : member.is_ecl ? (
                          <span style={{ fontSize: '0.74rem', color: '#6d28d9', fontWeight: 600 }}>
                            Own Exams Only
                          </span>
                        ) : member.is_chairman ? (
                          <span style={{ fontSize: '0.74rem', color: '#1e40af', fontWeight: 600 }}>
                            Own Exam Only (HOD)
                          </span>
                        ) : member.is_visiting ? (
                          <span style={{ fontSize: '0.74rem', color: '#0f766e', fontWeight: 600 }}>
                            Own Exam Only
                          </span>
                        ) : member.is_ecr ? (
                          <span style={{ fontSize: '0.74rem', color: '#0369a1', fontWeight: 600 }}>
                            ECR Rotation
                          </span>
                        ) : member.is_senior_role ? (
                          <span style={{ fontSize: '0.74rem', color: '#92400e', fontWeight: 600 }}>
                            Max 2 Extra (Dire Need)
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                            {member.remaining_extra_capacity} of {maxDuties} left
                          </span>
                        )}
                      </td>
                      <td>
                        {member.is_no_duty ? (
                          <span style={{ fontSize: '0.72rem', background: '#ffedd5', color: '#9a3412', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            No Duty Assigned
                          </span>
                        ) : member.is_ecl ? (
                          <span style={{ fontSize: '0.72rem', background: '#ede9fe', color: '#6d28d9', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            ECL &mdash; Own Exams Only
                          </span>
                        ) : member.is_chairman ? (
                          <span style={{ fontSize: '0.72rem', background: '#dbeafe', color: '#1e40af', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            Chairman &mdash; Own Exam
                          </span>
                        ) : member.is_visiting ? (
                          <span style={{ fontSize: '0.72rem', background: '#ccfbf1', color: '#0f766e', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            Visiting &mdash; Own Exam
                          </span>
                        ) : member.is_ecr ? (
                          <span style={{ fontSize: '0.72rem', background: '#e0f2fe', color: '#0369a1', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            ECR Rotation Staff
                          </span>
                        ) : member.is_senior_role ? (
                          <span style={{ fontSize: '0.72rem', background: '#fef3c7', color: '#92400e', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            Dire-Need Senior
                          </span>
                        ) : capReached ? (
                          <span style={{ fontSize: '0.72rem', background: '#fef2f2', color: '#b91c1c', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            Cap Reached
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.72rem', background: '#f0fdf4', color: '#15803d', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            Eligible
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* VIEW 4: Rule Validation & Policy Checks */}
      {activeView === 'rules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {rosterIssues.length === 0 ? (
            <div
              className="card-table-wrapper"
              style={{
                padding: '2rem',
                textAlign: 'center',
                background: '#f0fdf4',
                border: '1px solid #bbf7d0',
                borderRadius: '8px',
              }}
            >
              <div style={{ fontSize: '1.75rem', color: '#15803d', marginBottom: 8, lineHeight: 1 }}>✓</div>
              <div style={{ fontWeight: 700, fontSize: '1.05rem', color: '#15803d' }}>
                All Invigilation Policy Rules Satisfied
              </div>
              <p style={{ margin: '0.5rem auto 0', color: 'var(--itms-text-muted)', fontSize: '0.84rem', maxWidth: 560 }}>
                The active duty roster adheres strictly to room staffing ratios, the balanced ECR
                Shift Incharge rotation (one ECR member per shift, excluded from own-paper shifts
                and hall/lab duties during their ECR shift), the Chairman/HOD own-exam-only rule,
                the two-extra-duty dire-need limit for the most-senior faculty, ECL and visiting
                own-exam-only exemptions, faculty policy caps, and practical course teacher lab
                ownership.
              </p>
            </div>
          ) : (
            <div className="card-table-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 100 }}>Severity</th>
                    <th style={{ width: 120 }}>Rule Code</th>
                    <th>Diagnostic Message</th>
                    <th style={{ width: 100 }}>Slot</th>
                    <th style={{ width: 100 }}>Room</th>
                    <th style={{ width: 160 }}>Instructor</th>
                  </tr>
                </thead>
                <tbody>
                  {rosterIssues.map((issue, idx) => (
                    <tr key={`${issue.code}-${idx}`}>
                      <td>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '2px 7px',
                            borderRadius: '4px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            background: issue.severity === 'error' ? '#fef2f2' : '#fffbeb',
                            color: issue.severity === 'error' ? '#b91c1c' : '#b45309',
                          }}
                        >
                          {issue.severity.toUpperCase()}
                        </span>
                      </td>
                      <td style={{ fontSize: '0.78rem', color: 'var(--itms-text-muted)', fontWeight: 600 }}>
                        {issue.code}
                      </td>
                      <td style={{ fontSize: '0.84rem' }}>{issue.message}</td>
                      <td style={{ fontSize: '0.78rem' }}>{issue.slot_id || '—'}</td>
                      <td style={{ fontSize: '0.78rem' }}>{issue.room_id || '—'}</td>
                      <td style={{ fontSize: '0.78rem', fontWeight: 600 }}>{issue.instructor || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add Manual Duty Modal */}
      <Modal
        isOpen={addDutyOpen}
        title="Assign Manual Invigilation Duty"
        onClose={() => setAddDutyOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setAddDutyOpen(false)}
              disabled={isSavingDuty}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSaveAdd}
              disabled={isSavingDuty || !addDutyForm.slot_id || !addDutyForm.room_id || !addDutyForm.instructor}
            >
              {isSavingDuty ? 'Assigning...' : 'Assign Duty'}
            </button>
          </>
        }
      >
        <form onSubmit={handleSaveAdd} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <label className="form-label">
            Exam Slot
            <select
              className="form-control"
              value={addDutyForm.slot_id}
              onChange={(e) => {
                const sId = e.target.value;
                const slotObj = rosterSlots.find((s) => s.slot_id === sId);
                const rObj = slotObj?.rooms?.find((r) => r.missing > 0);
                setAddDutyForm({
                  ...addDutyForm,
                  slot_id: sId,
                  room_id: rObj?.room_id || '',
                  instructor: '',
                });
              }}
              required
            >
              <option value="">Select Examination Slot</option>
              {rosterSlots.map((s) => {
                const missing = (s.rooms || []).reduce((acc, r) => acc + (r.missing || 0), 0);
                return (
                  <option key={s.slot_id} value={s.slot_id}>
                    {s.date} ({formatTimeRange12(s.start_time, s.end_time)}) {missing > 0 ? `· (${missing} needed)` : ''}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="form-label">
            Room / Lab
            <select
              className="form-control"
              value={addDutyForm.room_id}
              disabled={!addDutyForm.slot_id}
              onChange={(e) => setAddDutyForm({ ...addDutyForm, room_id: e.target.value, instructor: '' })}
              required
            >
              <option value="">Select Room</option>
              {(addSlotContext?.rooms || []).map((r) => (
                <option key={r.room_id} value={r.room_id}>
                  {r.room_name} ({r.is_lab ? 'Lab' : 'Hall'}) &bull; {r.assigned}/{r.required} assigned
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Invigilator
            <select
              className="form-control"
              value={addDutyForm.instructor}
              disabled={!addDutyForm.room_id}
              onChange={(e) => setAddDutyForm({ ...addDutyForm, instructor: e.target.value })}
              required
            >
              <option value="">Select Faculty Member</option>
              {addCandidates.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name} ({m.extra_duties}/{m.max_duties ?? extraDutyCap} extra duties)
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Duty Status
            <select
              className="form-control"
              value={addDutyForm.status}
              onChange={(e) => setAddDutyForm({ ...addDutyForm, status: e.target.value })}
            >
              {DUTY_STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st.charAt(0).toUpperCase() + st.slice(1)}
                </option>
              ))}
            </select>
          </label>

          <label className="form-label">
            Notes (Optional)
            <textarea
              className="form-control"
              rows={2}
              placeholder="e.g. Approved replacement by department coordinator"
              value={addDutyForm.notes}
              onChange={(e) => setAddDutyForm({ ...addDutyForm, notes: e.target.value })}
            />
          </label>
        </form>
      </Modal>

      {/* Edit / Swap Duty Modal */}
      <Modal
        isOpen={Boolean(editDuty)}
        title={editMode === 'swap' ? 'Swap Invigilation Duties' : 'Edit Invigilation Duty'}
        onClose={() => setEditDuty(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setEditDuty(null)}
              disabled={isSavingDuty}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSaveEdit}
              disabled={isSavingDuty || (editMode === 'swap' ? !swapTargetId : !editForm.instructor)}
            >
              {isSavingDuty
                ? (editMode === 'swap' ? 'Swapping...' : 'Saving...')
                : (editMode === 'swap' ? 'Confirm Swap' : 'Save Changes')}
            </button>
          </>
        }
      >
        {editDuty && (
          <form onSubmit={handleSaveEdit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '6px',
                padding: '0.65rem 0.85rem',
                fontSize: '0.82rem',
              }}
            >
              <strong style={{ color: 'var(--iiui-navy)' }}>{formatSlotLabel(editDuty.slot_id)}</strong>
              <div style={{ color: 'var(--itms-text-muted)', marginTop: 2 }}>
                {editDuty.room_name || editDuty.room_id} &bull; Currently: <strong>{editDuty.instructor}</strong>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button
                type="button"
                className={`btn btn--sm ${editMode === 'replace' ? 'btn--primary' : 'btn--outline'}`}
                onClick={() => setEditMode('replace')}
                style={{ flex: 1 }}
              >
                Replace Instructor
              </button>
              <button
                type="button"
                className={`btn btn--sm ${editMode === 'swap' ? 'btn--primary' : 'btn--outline'}`}
                onClick={() => setEditMode('swap')}
                style={{ flex: 1 }}
              >
                &#8644; Swap with Another Duty
              </button>
            </div>

            {editMode === 'swap' ? (
              <label className="form-label">
                Select Target Duty to Swap With
                <select
                  className="form-control"
                  value={swapTargetId}
                  onChange={(e) => setSwapTargetId(e.target.value)}
                  required
                >
                  <option value="">Choose another duty...</option>
                  {swapCandidates.map((d) => (
                    <option key={d.id} value={d.id}>
                      {formatHumanDate(d.slot_date)} ({formatTimeRange12(d.slot_start_time, d.slot_end_time)}) &middot; {d.room_name || d.room_id} &mdash; {d.instructor}
                    </option>
                  ))}
                </select>
                <span style={{ fontSize: '0.75rem', color: 'var(--itms-text-muted)', marginTop: 4, display: 'block' }}>
                  Both duties trade instructors immediately if neither has a clash, leave, or ECR conflict.
                </span>
              </label>
            ) : (
              <>
                <label className="form-label">
                  Assigned Faculty Member
                  <select
                    className="form-control"
                    value={editForm.instructor}
                    onChange={(e) => setEditForm({ ...editForm, instructor: e.target.value })}
                    required
                  >
                    {editCandidates.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name} ({m.extra_duties}/{m.max_duties ?? extraDutyCap} extra duties)
                      </option>
                    ))}
                  </select>
                </label>

                <label className="form-label">
                  Duty Status
                  <select
                    className="form-control"
                    value={editForm.status}
                    onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}
                  >
                    {DUTY_STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st.charAt(0).toUpperCase() + st.slice(1)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="form-label">
                  Notes
                  <textarea
                    className="form-control"
                    rows={2}
                    placeholder="Reason for manual adjustment..."
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                  />
                </label>
              </>
            )}
          </form>
        )}
      </Modal>



      {/* Manage Faculty Modal (admin policy: add teachers, roles, duty caps) */}
      <Modal
        isOpen={manageOpen}
        title="Manage Faculty"
        onClose={() => setManageOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setManageOpen(false)}
              disabled={Boolean(savingPolicy)}
            >
              Close
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={async () => {
                setManageOpen(false);
                await handleRecalculate();
              }}
              disabled={Boolean(savingPolicy) || isRecalculating || !isDatesheetPublished}
            >
              {isRecalculating ? 'Recalculating...' : 'Recalculate Roster'}
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '6px',
              padding: '0.65rem 0.85rem',
              fontSize: '0.8rem',
              color: 'var(--itms-text-muted)',
            }}
          >
            Roles drive the duty algorithm: <strong>Regular</strong> teachers carry up to 4 extra
            duties; <strong>ECR</strong> members rotate one relief duty per exam slot;{' '}
            <strong>ECL / Visiting / Chairman</strong> cover only their own exams; the{' '}
            <strong>most-senior</strong> teachers get at most 2 extra duties and only in dire need.
            &ldquo;Max duties&rdquo; overrides the default cap per teacher (leave empty for the
            default).
          </div>

          {/* Add teacher form */}
          <form
            onSubmit={handleAddFaculty}
            style={{
              display: 'grid',
              gridTemplateColumns: '2fr 1.4fr 0.8fr auto',
              gap: '0.5rem',
              alignItems: 'end',
            }}
          >
            <label className="form-label" style={{ margin: 0 }}>
              Add Teacher
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Dr. New Faculty Member"
                value={addFacultyForm.instructor}
                onChange={(e) => setAddFacultyForm({ ...addFacultyForm, instructor: e.target.value })}
                required
              />
            </label>
            <label className="form-label" style={{ margin: 0 }}>
              Role
              <select
                className="form-control"
                value={addFacultyForm.role}
                onChange={(e) => setAddFacultyForm({ ...addFacultyForm, role: e.target.value })}
              >
                {FACULTY_ROLE_OPTIONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-label" style={{ margin: 0 }}>
              Max Duties
              <input
                type="number"
                min={0}
                max={20}
                className="form-control"
                placeholder="Default"
                value={addFacultyForm.max_extra_duties}
                onChange={(e) =>
                  setAddFacultyForm({ ...addFacultyForm, max_extra_duties: e.target.value })
                }
              />
            </label>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={Boolean(savingPolicy)}
            >
              {savingPolicy === '__add__' ? 'Adding...' : '+ Add Teacher'}
            </button>
          </form>

          {/* Policy table */}
          <div className="card-table-wrapper" style={{ maxHeight: '46vh', overflowY: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ minWidth: 180 }}>Faculty Member</th>
                  <th style={{ width: 190 }}>Role</th>
                  <th style={{ width: 110 }}>Max Duties</th>
                  <th style={{ width: 140, textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {policyLoading ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--itms-text-muted)' }}>
                      Loading faculty...
                    </td>
                  </tr>
                ) : policyRows.map((row) => (
                  <tr key={row.instructor}>
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--iiui-navy)' }}>
                        {row.instructor}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)' }}>
                        {row.courses?.length ? row.courses.join(', ') : 'No course assignment'}
                        {row.source === 'policy' && (
                          <span
                            style={{
                              marginLeft: 6,
                              fontSize: '0.68rem',
                              background: '#ecfdf5',
                              color: '#047857',
                              padding: '1px 5px',
                              borderRadius: 4,
                              fontWeight: 600,
                            }}
                          >
                            Admin-added
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <select
                        className="form-control"
                        style={{ padding: '4px 7px', fontSize: '0.8rem' }}
                        value={row.role}
                        onChange={(e) => updatePolicyRow(row.instructor, 'role', e.target.value)}
                      >
                        {FACULTY_ROLE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        className="form-control"
                        style={{ padding: '4px 7px', fontSize: '0.8rem' }}
                        placeholder="Default"
                        value={row.max_extra_duties_input}
                        onChange={(e) =>
                          updatePolicyRow(row.instructor, 'max_extra_duties_input', e.target.value)
                        }
                      />
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          disabled={!row._dirty || Boolean(savingPolicy)}
                          onClick={() => handleSavePolicyRow(row)}
                          style={{ padding: '2px 8px', fontSize: '0.76rem' }}
                        >
                          {savingPolicy === row.instructor ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm btn--outline"
                          disabled={Boolean(savingPolicy)}
                          onClick={() => handleDeletePolicy(row)}
                          style={{ padding: '2px 8px', fontSize: '0.76rem', color: 'var(--itms-danger)', borderColor: '#fecaca' }}
                          title={
                            row.source === 'policy'
                              ? 'Remove this admin-added teacher entirely'
                              : 'Reset to the default departmental role rules'
                          }
                        >
                          {row.source === 'policy' ? 'Remove' : 'Reset'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!policyLoading && policyRows.length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--itms-text-muted)' }}>
                      No faculty found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      {/* Confirm Duty Removal Modal */}
      <Modal
        isOpen={Boolean(confirmRemoveDuty)}
        title="Remove Invigilation Duty"
        busy={isRemovingDuty}
        onClose={() => {
          if (!isRemovingDuty) setConfirmRemoveDuty(null);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setConfirmRemoveDuty(null)}
              disabled={isRemovingDuty}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={executeRemoveDuty}
              disabled={isRemovingDuty}
            >
              {isRemovingDuty ? 'Removing...' : 'Remove Assignment'}
            </button>
          </>
        }
      >
        {confirmRemoveDuty && (
          <div style={{ fontSize: '0.88rem', color: 'var(--itms-text-secondary)', lineHeight: 1.55 }}>
            <p style={{ margin: '0 0 0.65rem' }}>
              Are you sure you want to remove{' '}
              <strong style={{ color: 'var(--itms-text)' }}>{confirmRemoveDuty.instructor}</strong> from{' '}
              <strong style={{ color: 'var(--itms-text)' }}>
                {confirmRemoveDuty.room_name || confirmRemoveDuty.room_id}
              </strong>
              ?
            </p>
            <div
              style={{
                background: '#f8fafc',
                border: '1px solid var(--itms-border)',
                borderRadius: 8,
                padding: '0.65rem 0.85rem',
                fontSize: '0.8rem',
              }}
            >
              <div>
                <strong>Session:</strong>{' '}
                {confirmRemoveDuty.slot_date
                  ? `${formatHumanDate(confirmRemoveDuty.slot_date)} (${formatTimeRange12(confirmRemoveDuty.slot_start_time, confirmRemoveDuty.slot_end_time)})`
                  : confirmRemoveDuty.slot_id}
              </div>
              <div>
                <strong>Note:</strong> Removing this duty will leave the room understaffed until another invigilator is assigned or you recalculate the roster.
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
