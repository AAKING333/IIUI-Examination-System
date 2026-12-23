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
  { value: 'ecm', label: 'ECM — own paper only, manual ECR' },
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
  const [recalcExamType, setRecalcExamType] = useState('theory');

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
  const [workloadFilter, setWorkloadFilter] = useState('all');

  // Teacher Unavailable / Reassign modal state
  const [unavailableModalOpen, setUnavailableModalOpen] = useState(false);
  const [unavailableForm, setUnavailableForm] = useState({
    instructor: '',
    exam_date: '',
    shift: 'all',
    reason: '',
    auto_reassign: true,
  });
  const [isSavingUnavailable, setIsSavingUnavailable] = useState(false);
  const [removingUnavailableId, setRemovingUnavailableId] = useState('');

  // ECR & Roles view state
  const [ecrTeacherSearch, setEcrTeacherSearch] = useState('');
  const [ecrCategoryFilter, setEcrCategoryFilter] = useState('all');
  const [isUpdatingRole, setIsUpdatingRole] = useState(false);
  const [isUpdatingEcrShift, setIsUpdatingEcrShift] = useState('');

  // Modals state
  const [editDuty, setEditDuty] = useState(null);
  const [editMode, setEditMode] = useState('replace'); // 'replace' | 'swap'
  const [swapTargetId, setSwapTargetId] = useState('');
  const [swapPartner, setSwapPartner] = useState('');
  const [replaceSearch, setReplaceSearch] = useState('');
  const [showEditDetails, setShowEditDetails] = useState(false);
  const [editForm, setEditForm] = useState({ instructor: '', status: 'assigned', notes: '' });
  const [addDutyOpen, setAddDutyOpen] = useState(false);
  const [addDutyForm, setAddDutyForm] = useState(EMPTY_ADD_DUTY);
  const [isSavingDuty, setIsSavingDuty] = useState(false);
  const [confirmRemoveDuty, setConfirmRemoveDuty] = useState(null);
  const [isRemovingDuty, setIsRemovingDuty] = useState(false);
  const [overrideConfirm, setOverrideConfirm] = useState(null);
  const [isForcingOverride, setIsForcingOverride] = useState(false);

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
  const unavailabilityList = useMemo(() => roster?.unavailability || [], [roster]);
  const ecrMembers = useMemo(
    () => teachersList.filter((t) => t.is_ecr || t.is_ecm),
    [teachersList]
  );
  const stats = roster?.stats || {};
  const extraDutyCap = roster?.extra_duty_cap || 4;
  const isDatesheetPublished = (roster?.datesheet_status || datesheet?.status) === 'PUBLISHED';

  useEffect(() => {
    const errCnt = stats.error_count ?? rosterIssues.filter((i) => i.severity === 'error').length;
    onIssuesSummaryChange?.({ total: rosterIssues.length, errors: errCnt });
  }, [rosterIssues, stats.error_count, onIssuesSummaryChange]);

  // Recalculate duties handler
  const handleRecalculate = async (targetSlotId = '') => {
    setIsRecalculating(true);
    try {
      const payload = {
        slot_ids: targetSlotId ? [targetSlotId] : [],
        preserve_manual: preserveManual,
        duty_cap: extraDutyCap,
      };
      if (!targetSlotId) payload.exam_type = recalcExamType;
      const result = await examOpsService.recalculateDuties(payload);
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
      await loadRoster();
      if (isDatesheetPublished) {
        await handleRecalculate();
        showBanner?.(`Updated role for ${instructorName} to '${newRole}' and recalculated duties.`, 'success');
      } else {
        showBanner?.(`Updated role for ${instructorName} to '${newRole}'. Publish the datesheet before recalculating duties.`, 'success');
      }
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
      if (ecrCategoryFilter === 'ecm') return t.is_ecm;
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

  // Jump to Duty Roster filtered to a specific teacher (and optional date)
  const handleJumpToTeacherDuties = useCallback((instructorName, examDate = '') => {
    setSearchQuery('');
    setPersonFilter(instructorName || '');
    setDateFilter(examDate || '');
    setTimeFilter('');
    setTypeFilter('');
    setSourceFilter('');
    setStatusFilter('');
    setActiveView('assignments');
  }, [setActiveView]);

  // Teacher Unavailable / Reassign handlers
  const handleOpenUnavailableModal = useCallback((defaultInstructor = '', defaultDate = '') => {
    const firstDate = defaultDate || rosterSlots[0]?.date || '';
    setUnavailableForm({
      instructor: defaultInstructor || '',
      exam_date: firstDate,
      shift: 'all',
      reason: '',
      auto_reassign: true,
    });
    setUnavailableModalOpen(true);
  }, [rosterSlots]);

  const handleSaveUnavailable = async (e) => {
    e?.preventDefault?.();
    if (!unavailableForm.instructor || !unavailableForm.exam_date) {
      showBanner?.('Please select both a faculty member and an exam date.', 'danger');
      return;
    }
    setIsSavingUnavailable(true);
    try {
      const res = await examOpsService.addUnavailability(unavailableForm);
      await loadRoster();
      setUnavailableModalOpen(false);
      const released = res?.released_duties || 0;
      const reassigned = res?.reassigned_slots || 0;
      showBanner?.(
        unavailableForm.auto_reassign && released > 0
          ? `Marked ${unavailableForm.instructor} unavailable on ${formatHumanDate(unavailableForm.exam_date)} — ${released} dut${released === 1 ? 'y' : 'ies'} automatically reassigned across ${reassigned} slot(s).`
          : `Marked ${unavailableForm.instructor} unavailable on ${formatHumanDate(unavailableForm.exam_date)}.`,
        'success'
      );
    } catch (err) {
      showBanner?.(`Could not save unavailability: ${err.message}`, 'danger');
    } finally {
      setIsSavingUnavailable(false);
    }
  };

  const handleRemoveUnavailable = async (entry) => {
    if (!entry?.id) return;
    setRemovingUnavailableId(entry.id);
    try {
      await examOpsService.deleteUnavailability(entry.id);
      await loadRoster();
      showBanner?.(`Restored availability for ${entry.instructor} (${formatHumanDate(entry.exam_date)}).`, 'success');
    } catch (err) {
      showBanner?.(`Failed to remove unavailability: ${err.message}`, 'danger');
    } finally {
      setRemovingUnavailableId('');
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
      const msg = err.message || 'Assignment failed.';
      if (
        /cannot be overridden|cannot be changed|not allowed|already assigned in slot|already assigned in this slot/i.test(msg)
        && /Chairman|HOD|ECR|visiting|no-duty/i.test(msg)
      ) {
        showBanner?.(`Assignment failed: ${msg}`, 'danger');
      } else if (/already assigned in slot|already assigned in this slot/i.test(msg)) {
        showBanner?.(`Assignment failed: ${msg}`, 'danger');
      } else {
        setOverrideConfirm({
          mode: 'add',
          instructor: addDutyForm.instructor,
          message: msg,
          payload: addDutyForm,
        });
      }
    } finally {
      setIsSavingDuty(false);
    }
  };

  // Edit Duty handlers
  const handleOpenEdit = (duty) => {
    setEditDuty(duty);
    setEditMode('replace');
    setSwapTargetId('');
    setSwapPartner('');
    setReplaceSearch('');
    setShowEditDetails(false);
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
      const msg = err.message || 'Update failed.';
      if (
        /cannot be overridden|cannot be changed|not allowed|already assigned in slot|already assigned in this slot/i.test(msg)
        && /Chairman|HOD|ECR|visiting|no-duty/i.test(msg)
      ) {
        showBanner?.(`Update failed: ${msg}`, 'danger');
      } else if (/already assigned in slot|already assigned in this slot/i.test(msg)) {
        showBanner?.(`Update failed: ${msg}`, 'danger');
      } else {
        setOverrideConfirm({
          mode: 'edit',
          dutyId: editDuty.id,
          instructor: editForm.instructor,
          message: msg,
          payload: editForm,
        });
      }
    } finally {
      setIsSavingDuty(false);
    }
  };

  const handleConfirmPolicyOverride = async () => {
    if (!overrideConfirm) return;
    setIsForcingOverride(true);
    try {
      if (overrideConfirm.mode === 'add') {
        await examOpsService.createDuty({ ...overrideConfirm.payload, force: true });
        await loadRoster();
        setOverrideConfirm(null);
        setAddDutyOpen(false);
        showBanner?.(`Assigned ${overrideConfirm.instructor} (policy override confirmed).`, 'success');
      } else {
        await examOpsService.updateDuty(overrideConfirm.dutyId, { ...overrideConfirm.payload, force: true });
        await loadRoster();
        setOverrideConfirm(null);
        setEditDuty(null);
        showBanner?.(`Updated assignment for ${overrideConfirm.instructor} (policy override confirmed).`, 'success');
      }
    } catch (err) {
      showBanner?.(`Override failed: ${err.message}`, 'danger');
      setOverrideConfirm(null);
    } finally {
      setIsForcingOverride(false);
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
        if (isDatesheetPublished) {
          await handleRecalculate();
          showBanner?.(
            `Saved policy for ${row.instructor} and recalculated duties.`,
            'success'
          );
        } else {
          showBanner?.(
            `Saved policy for ${row.instructor}. Publish the datesheet before recalculating duties.`,
            'success'
          );
        }
      } catch (err) {
        showBanner?.(`Could not save policy: ${err.message}`, 'danger');
      } finally {
        setSavingPolicy('');
      }
    },
    [refreshPolicyRows, loadRoster, showBanner, isDatesheetPublished, handleRecalculate]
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

  // Lookup duties per (slot_id, room_id) for Room Coverage inline display & quick edit
  const dutiesBySlotRoom = useMemo(() => {
    const map = new Map();
    duties.forEach((d) => {
      const key = `${d.slot_id}::${d.room_id}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(d);
    });
    return map;
  }, [duties]);

  // Live preview of duties & ECR shifts affected in Teacher Unavailable modal
  const unavailablePreview = useMemo(() => {
    if (!unavailableForm.instructor || !unavailableForm.exam_date) {
      return { affectedDuties: [], affectedEcrShifts: [] };
    }
    const instNorm = unavailableForm.instructor.trim().toLowerCase();
    const affectedDuties = duties.filter((d) => {
      if ((d.instructor || '').trim().toLowerCase() !== instNorm) return false;
      if (d.slot_date !== unavailableForm.exam_date) return false;
      const isMorn = d.slot_is_morning !== undefined
        ? d.slot_is_morning
        : d.slot_start_time
          ? parseInt(d.slot_start_time.split(':')[0], 10) < 12
          : true;
      if (unavailableForm.shift === 'morning' && !isMorn) return false;
      if (unavailableForm.shift === 'evening' && isMorn) return false;
      return true;
    });
    const dayEcr = ecrSchedule.find((r) => r.date === unavailableForm.exam_date);
    const affectedEcrShifts = [];
    if (dayEcr) {
      if (
        (unavailableForm.shift === 'all' || unavailableForm.shift === 'morning') &&
        (dayEcr.morning_ecr || '').trim().toLowerCase() === instNorm
      ) {
        affectedEcrShifts.push('Morning ECR');
      }
      if (
        (unavailableForm.shift === 'all' || unavailableForm.shift === 'evening') &&
        (dayEcr.evening_ecr || '').trim().toLowerCase() === instNorm
      ) {
        affectedEcrShifts.push('Evening ECR');
      }
    }
    return { affectedDuties, affectedEcrShifts };
  }, [unavailableForm.instructor, unavailableForm.exam_date, unavailableForm.shift, duties, ecrSchedule]);

  // Filtered faculty for workload view
  const filteredFaculty = useMemo(() => {
    const q = facultySearch.trim().toLowerCase();
    return facultyWorkload.filter((m) => {
      const matchesSearch =
        !q ||
        m.name.toLowerCase().includes(q) ||
        (m.courses || []).some((c) => c.toLowerCase().includes(q));
      if (!matchesSearch) return false;
      const maxD = m.max_duties ?? extraDutyCap;
      const isExempt = m.is_no_duty || m.is_ecl || m.is_ecm || m.is_chairman || m.is_visiting || m.is_ecr;
      if (workloadFilter === 'eligible') return !isExempt && (m.extra_duties || 0) < maxD;
      if (workloadFilter === 'capped') return !isExempt && (m.extra_duties || 0) >= maxD;
      if (workloadFilter === 'exempt') return isExempt;
      return true;
    });
  }, [facultyWorkload, facultySearch, workloadFilter, extraDutyCap]);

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
        (labTeacherSet.has(m.name) || (!m.is_ecl && !m.is_ecm && !m.is_no_duty && !m.is_chairman && !m.is_visiting))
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

  // Candidate instructors for edit modal: ALL faculty members with live availability & quota info
  const editCandidates = useMemo(() => {
    if (!editDuty) return [];
    const slotDuties = duties.filter(
      (d) => d.slot_id === editDuty.slot_id && d.id !== editDuty.id
    );
    const usedInSlot = new Set(slotDuties.map((d) => d.instructor));
    const workloadMap = new Map(facultyWorkload.map((m) => [m.name, m]));
    const allNames = new Set([
      ...teachersList.map((t) => t.name),
      ...facultyWorkload.map((m) => m.name),
    ]);

    return Array.from(allNames)
      .map((name) => {
        const t = teachersList.find((x) => x.name === name) || {};
        const w = workloadMap.get(name) || {};
        const maxD = w.max_duties ?? t.effective_cap ?? extraDutyCap;
        const extraD = w.extra_duties ?? t.extra_duties ?? 0;
        const isEcl = Boolean(w.is_ecl ?? t.is_ecl ?? w.is_ecm ?? t.is_ecm);
        const isNoDuty = Boolean(w.is_no_duty ?? t.is_no_duty);
        const isChairman = Boolean(w.is_chairman ?? t.is_chairman);
        const isVisiting = Boolean(w.is_visiting ?? t.is_visiting);
        const isEcr = Boolean(w.is_ecr ?? t.is_ecr);
        const isBusyInSlot = usedInSlot.has(name);
        const isCurrent = name === editDuty.instructor;
        const isExempt = isEcl || isNoDuty || isChairman || isVisiting || isEcr;
        return {
          name,
          designation: t.designation || w.designation || '',
          extra_duties: extraD,
          max_duties: maxD,
          isBusyInSlot,
          isCurrent,
          isExempt,
          roleTag: isChairman
            ? 'Chairman'
            : isVisiting
              ? 'Visiting'
              : isEcl
                ? 'ECM'
                : isNoDuty
                  ? 'No-Duty'
                  : isEcr
                    ? 'ECR'
                    : '',
        };
      })
      .sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (a.isBusyInSlot !== b.isBusyInSlot) return a.isBusyInSlot ? 1 : -1;
        if (a.isExempt !== b.isExempt) return a.isExempt ? 1 : -1;
        return a.extra_duties - b.extra_duties || a.name.localeCompare(b.name);
      });
  }, [duties, editDuty, facultyWorkload, teachersList, extraDutyCap]);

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
                  left: 0,
                  minWidth: '260px',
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

          <a
            href={examOpsService.getCombinedReportsXlsxUrl()}
            download
            className="btn btn--outline"
            title="Download Daily Exam Duties, Faculty Workload, and ECR Rotation in one Excel workbook"
            aria-disabled={!isDatesheetPublished}
            onClick={(e) => {
              if (!isDatesheetPublished) e.preventDefault();
            }}
            style={!isDatesheetPublished ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
          >
            Combined Reports (.xlsx)
          </a>

          <button
            type="button"
            className="btn btn--outline"
            onClick={() => handleOpenUnavailableModal()}
            disabled={!isDatesheetPublished}
            title="Mark a teacher unavailable on a date/shift and reassign their duties"
          >
            Teacher Unavailable
          </button>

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
              fontSize: '0.78rem',
              fontWeight: 600,
              color: 'var(--itms-text-secondary)',
              whiteSpace: 'nowrap',
            }}
            title="Choose whether to recalculate Theory or Lab exam duties"
          >
            Exam Type
            <select
              className="form-control"
              style={{ width: 'auto', fontWeight: 600, fontSize: '0.78rem', padding: '5px 8px' }}
              value={recalcExamType}
              onChange={(e) => setRecalcExamType(e.target.value)}
            >
              <option value="theory">Theory</option>
              <option value="lab">Lab</option>
            </select>
          </label>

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
          {/* Active Unavailability Banner (only shown when teachers are marked unavailable) */}
          {unavailabilityList.length > 0 && (
            <div
              style={{
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '10px',
                padding: '0.6rem 0.9rem',
                marginBottom: '0.85rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.6rem',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.8rem', color: '#92400e' }}>
                <strong>Unavailable Faculty ({unavailabilityList.length}):</strong>
                {unavailabilityList.map((u) => (
                  <span
                    key={u.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      background: '#ffffff',
                      border: '1px solid #fcd34d',
                      borderRadius: '9999px',
                      padding: '2px 9px',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      color: '#78350f',
                    }}
                  >
                    <span>
                      {u.instructor} &middot; {formatHumanDate(u.exam_date)} ({u.shift === 'all' ? 'Full Day' : u.shift})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveUnavailable(u)}
                      disabled={removingUnavailableId === u.id}
                      title="Restore availability"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: '#b45309',
                        cursor: 'pointer',
                        fontWeight: 800,
                        padding: '0 2px',
                        lineHeight: 1,
                      }}
                    >
                      &times;
                    </button>
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="btn btn--sm btn--outline"
                onClick={() => handleOpenUnavailableModal()}
                style={{ fontSize: '0.75rem', borderColor: '#f59e0b', color: '#92400e', background: '#ffffff' }}
              >
                + Mark Unavailable
              </button>
            </div>
          )}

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
                      {[
                        {
                          key: 'own',
                          label: 'Own Subject Duties',
                          list: block.duties.filter((d) => d.duty_type === 'own_subject'),
                          bg: '#f0fdf4',
                          color: '#15803d',
                          border: '#bbf7d0',
                        },
                        {
                          key: 'extra',
                          label: 'Extra Duties',
                          list: block.duties.filter((d) => d.duty_type !== 'own_subject'),
                          bg: '#eff6ff',
                          color: '#1d4ed8',
                          border: '#bfdbfe',
                        },
                      ]
                        .filter((grp) => grp.list.length > 0)
                        .map((grp) => (
                          <React.Fragment key={grp.key}>
                            <tr>
                              <td
                                colSpan={5}
                                style={{
                                  background: grp.bg,
                                  color: grp.color,
                                  borderTop: `1px solid ${grp.border}`,
                                  borderBottom: `1px solid ${grp.border}`,
                                  padding: '0.4rem 0.85rem',
                                  fontSize: '0.76rem',
                                  fontWeight: 800,
                                  letterSpacing: '0.03em',
                                  textTransform: 'uppercase',
                                }}
                              >
                                {grp.label} ({grp.list.length})
                              </td>
                            </tr>
                            {grp.list.map((duty) => {
                              const isOwn = duty.duty_type === 'own_subject';
                              const isManual = duty.source === 'manual';
                              const statusVal = duty.status || 'assigned';
                              const roleTag = duty.is_chairman
                                ? 'Chairman/HOD'
                                : duty.is_visiting
                                  ? 'Visiting'
                                  : duty.is_senior_role
                                    ? 'Senior (Max 2)'
                                    : duty.is_ecl || duty.is_ecm
                                      ? 'ECM'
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
                                    <button
                                      type="button"
                                      onClick={() => setPersonFilter(personFilter === duty.instructor ? '' : duty.instructor)}
                                      title={
                                        personFilter === duty.instructor
                                          ? 'Click to show all invigilators'
                                          : `Click to view all duties for ${duty.instructor}`
                                      }
                                      style={{
                                        border: 'none',
                                        background: 'transparent',
                                        padding: 0,
                                        textAlign: 'left',
                                        fontWeight: 600,
                                        color: personFilter === duty.instructor ? 'var(--iiui-green)' : '#0f172a',
                                        cursor: 'pointer',
                                        textDecoration: 'underline',
                                        textDecorationColor: 'rgba(15, 23, 42, 0.2)',
                                        textUnderlineOffset: '2px',
                                      }}
                                    >
                                      {duty.instructor}
                                    </button>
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
                                        aria-label={`Change or swap duty for ${duty.instructor} in ${duty.room_name || duty.room_id}`}
                                      >
                                        Change / Swap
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
                          </React.Fragment>
                        ))}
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
                <option value="ecm">ECM Members ({teachersList.filter((t) => t.is_ecm).length})</option>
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
                            <option value="ecm">ECM (Own Paper / Manual ECR)</option>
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
                    <th style={{ width: '16%' }}>Room / Lab</th>
                    <th style={{ width: '10%' }}>Type</th>
                    <th style={{ width: '10%' }}>Staffing</th>
                    <th style={{ width: '34%' }}>Assigned Invigilators (Click to Change)</th>
                    <th style={{ width: '16%' }}>Coverage Status</th>
                    <th style={{ width: '14%', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {(slot.rooms || []).map((room) => {
                    const isUnder = room.missing > 0;
                    const isOver = room.overstaffed > 0;
                    const roomDuties = dutiesBySlotRoom.get(`${slot.slot_id}::${room.room_id}`) || [];
                    return (
                      <tr key={`${slot.slot_id}-${room.room_id}`}>
                        <td style={{ fontWeight: 600 }}>{room.room_name}</td>
                        <td>{room.is_lab ? 'Lab' : 'Hall'}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                          <strong>{room.assigned}</strong> / {room.required}
                        </td>
                        <td>
                          {roomDuties.length === 0 ? (
                            <span style={{ color: 'var(--itms-text-muted)', fontSize: '0.78rem' }}>None assigned</span>
                          ) : (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                              {roomDuties.map((d) => (
                                <button
                                  key={d.id}
                                  type="button"
                                  onClick={() => handleOpenEdit(d)}
                                  title={`Click to replace or swap ${d.instructor}`}
                                  style={{
                                    border: '1px solid #cbd5e1',
                                    background: '#f8fafc',
                                    color: '#0f172a',
                                    borderRadius: '9999px',
                                    padding: '2px 9px',
                                    fontSize: '0.74rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {d.instructor}
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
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
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <input
                type="text"
                className="form-control"
                style={{ width: '250px', padding: '5px 9px', fontSize: '0.84rem' }}
                placeholder="Search faculty name or course..."
                value={facultySearch}
                onChange={(e) => setFacultySearch(e.target.value)}
              />
              <select
                className="form-control"
                aria-label="Filter faculty by eligibility"
                style={{ width: 'auto', padding: '5px 9px', fontSize: '0.84rem' }}
                value={workloadFilter}
                onChange={(e) => setWorkloadFilter(e.target.value)}
              >
                <option value="all">All Faculty</option>
                <option value="eligible">Available / Eligible</option>
                <option value="capped">Quota Reached</option>
                <option value="exempt">ECR / Exempt Roles</option>
              </select>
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
                  <th style={{ width: 160, textAlign: 'right' }}>Quick Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredFaculty.map((member) => {
                  const maxDuties = member.max_duties ?? extraDutyCap;
                  const capReached =
                    member.is_no_duty ||
                    member.is_ecl ||
                    member.is_ecm ||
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
                        ) : member.is_ecl || member.is_ecm ? (
                          <span style={{ fontSize: '0.74rem', color: '#6d28d9', fontWeight: 600 }}>
                            Own Paper Only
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
                        ) : member.is_ecl || member.is_ecm ? (
                          <span style={{ fontSize: '0.72rem', background: '#ede9fe', color: '#6d28d9', padding: '2px 7px', borderRadius: 4, fontWeight: 600 }}>
                            ECM &mdash; Own Paper Only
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
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '0.35rem', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn--sm btn--outline"
                            onClick={() => handleJumpToTeacherDuties(member.name)}
                            style={{ fontSize: '0.73rem', padding: '2px 8px' }}
                            title={`View all duties assigned to ${member.name}`}
                          >
                            Duties
                          </button>
                          <button
                            type="button"
                            className="btn btn--sm btn--outline"
                            onClick={() => handleOpenUnavailableModal(member.name)}
                            disabled={!isDatesheetPublished}
                            style={{ fontSize: '0.73rem', padding: '2px 8px', color: '#92400e', borderColor: '#fde68a' }}
                            title={`Mark ${member.name} unavailable on a date and reassign duties`}
                          >
                            Unavailable
                          </button>
                        </div>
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
                the two-extra-duty dire-need limit for the most-senior faculty, ECM and visiting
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
                    <th style={{ width: 110, textAlign: 'right' }}>Action</th>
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
                      <td style={{ textAlign: 'right' }}>
                        {issue.slot_id && issue.room_id ? (
                          <button
                            type="button"
                            className="btn btn--sm btn--outline"
                            onClick={() => handleOpenAdd(issue.slot_id, issue.room_id)}
                            style={{ fontSize: '0.74rem' }}
                          >
                            + Assign
                          </button>
                        ) : issue.instructor ? (
                          <button
                            type="button"
                            className="btn btn--sm btn--outline"
                            onClick={() => handleJumpToTeacherDuties(issue.instructor)}
                            style={{ fontSize: '0.74rem' }}
                          >
                            View Duties
                          </button>
                        ) : (
                          <span style={{ color: 'var(--itms-text-muted)', fontSize: '0.78rem' }}>—</span>
                        )}
                      </td>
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
        title={editMode === 'swap' ? 'Swap Duty With Another Teacher' : 'Change / Replace Invigilator'}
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
                : (editMode === 'swap' ? 'Confirm 2-Way Swap' : 'Save Change')}
            </button>
          </>
        }
      >
        {editDuty && (() => {
          const swapTeachers = Array.from(new Set(swapCandidates.map((d) => d.instructor))).sort();
          const partnerDuties = swapPartner
            ? swapCandidates.filter((d) => d.instructor === swapPartner)
            : swapCandidates;
          const selectedSwapDuty = swapCandidates.find((d) => d.id === swapTargetId) || null;
          const isChangedInstructor = editForm.instructor && editForm.instructor !== editDuty.instructor;
          return (
            <form onSubmit={handleSaveEdit} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {/* Current Duty Summary Card */}
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                  padding: '0.7rem 0.9rem',
                  fontSize: '0.82rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, color: 'var(--iiui-navy)', fontSize: '0.88rem' }}>
                    {formatHumanDate(editDuty.slot_date)} &middot; {formatTimeRange12(editDuty.slot_start_time, editDuty.slot_end_time)}
                  </div>
                  <div style={{ color: 'var(--itms-text-muted)', marginTop: 2 }}>
                    <strong>{editDuty.room_name || editDuty.room_id}</strong> &bull; Current: <strong style={{ color: '#0f172a' }}>{editDuty.instructor}</strong>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '9999px',
                    background: editDuty.duty_type === 'own_subject' ? '#f0fdf4' : '#eff6ff',
                    color: editDuty.duty_type === 'own_subject' ? '#15803d' : '#1d4ed8',
                    border: `1px solid ${editDuty.duty_type === 'own_subject' ? '#bbf7d0' : '#bfdbfe'}`,
                  }}
                >
                  {editDuty.duty_type === 'own_subject' ? 'Own Subject' : 'Extra Duty'}
                </span>
              </div>

              {/* Clear 2-Option Segmented Choice */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setEditMode('replace')}
                  style={{
                    textAlign: 'left',
                    padding: '0.6rem 0.75rem',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    border: editMode === 'replace' ? '1.5px solid var(--iiui-green)' : '1px solid #cbd5e1',
                    background: editMode === 'replace' ? '#f0fdf4' : '#ffffff',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.82rem', color: editMode === 'replace' ? '#15803d' : '#0f172a' }}>
                    Replace Teacher
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
                    Assign a free teacher to this room
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setEditMode('swap')}
                  style={{
                    textAlign: 'left',
                    padding: '0.6rem 0.75rem',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    border: editMode === 'swap' ? '1.5px solid var(--iiui-green)' : '1px solid #cbd5e1',
                    background: editMode === 'swap' ? '#f0fdf4' : '#ffffff',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.82rem', color: editMode === 'swap' ? '#15803d' : '#0f172a' }}>
                    &#8644; Swap Duties
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
                    Exchange duties between 2 teachers
                  </div>
                </button>
              </div>

              {editMode === 'swap' ? (
                <>
                  <label className="form-label">
                    Step 1: Choose Teacher to Swap With
                    <select
                      className="form-control"
                      value={swapPartner}
                      onChange={(e) => {
                        const nextPartner = e.target.value;
                        setSwapPartner(nextPartner);
                        const firstMatch = swapCandidates.find((d) => d.instructor === nextPartner);
                        setSwapTargetId(firstMatch ? firstMatch.id : '');
                      }}
                    >
                      <option value="">All Teachers ({swapTeachers.length})</option>
                      {swapTeachers.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="form-label">
                    Step 2: Select Their Duty
                    <select
                      className="form-control"
                      value={swapTargetId}
                      onChange={(e) => setSwapTargetId(e.target.value)}
                      required
                    >
                      <option value="">Choose duty to trade...</option>
                      {partnerDuties.map((d) => (
                        <option key={d.id} value={d.id}>
                          {formatHumanDate(d.slot_date)} ({formatTimeRange12(d.slot_start_time, d.slot_end_time)}) &middot; {d.room_name || d.room_id}
                          {!swapPartner ? ` — ${d.instructor}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>

                  {selectedSwapDuty && (
                    <div
                      style={{
                        background: '#f0fdf4',
                        border: '1px solid #bbf7d0',
                        borderRadius: '8px',
                        padding: '0.65rem 0.85rem',
                        fontSize: '0.79rem',
                        color: '#14532d',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ fontWeight: 700 }}>Swap Preview:</div>
                      <div>
                        &bull; <strong>{editDuty.instructor}</strong> &rarr; {selectedSwapDuty.room_name || selectedSwapDuty.room_id} ({formatHumanDate(selectedSwapDuty.slot_date)})
                      </div>
                      <div>
                        &bull; <strong>{selectedSwapDuty.instructor}</strong> &rarr; {editDuty.room_name || editDuty.room_id} ({formatHumanDate(editDuty.slot_date)})
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="form-label" style={{ marginBottom: 0 }}>
                    <span>Select New Replacement Teacher ({editCandidates.length} Faculty)</span>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="Search teacher by name or role..."
                      value={replaceSearch}
                      onChange={(e) => setReplaceSearch(e.target.value)}
                      style={{ marginTop: 4, marginBottom: 6, fontSize: '0.84rem' }}
                    />
                    <div
                      style={{
                        maxHeight: '200px',
                        overflowY: 'auto',
                        border: '1px solid #cbd5e1',
                        borderRadius: '8px',
                        background: '#ffffff',
                      }}
                    >
                      {(() => {
                        const q = replaceSearch.trim().toLowerCase();
                        const filtered = q
                          ? editCandidates.filter(
                              (m) =>
                                m.name.toLowerCase().includes(q) ||
                                (m.designation || '').toLowerCase().includes(q) ||
                                (m.roleTag || '').toLowerCase().includes(q)
                            )
                          : editCandidates;
                        if (filtered.length === 0) {
                          return (
                            <div style={{ padding: '0.75rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
                              No faculty member matches &ldquo;{replaceSearch}&rdquo;.
                            </div>
                          );
                        }
                        return filtered.map((m) => {
                          const isSelected = editForm.instructor === m.name;
                          const rem = Math.max(0, (m.max_duties || 0) - m.extra_duties);
                          return (
                            <button
                              key={m.name}
                              type="button"
                              onClick={() => setEditForm({ ...editForm, instructor: m.name })}
                              style={{
                                width: '100%',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '0.5rem',
                                padding: '0.48rem 0.75rem',
                                border: 'none',
                                borderBottom: '1px solid #f1f5f9',
                                background: isSelected ? '#f0fdf4' : '#ffffff',
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: isSelected ? 700 : 600, fontSize: '0.82rem', color: isSelected ? '#15803d' : '#0f172a' }}>
                                  {m.name}
                                </div>
                                {(m.designation || m.roleTag) && (
                                  <div style={{ fontSize: '0.71rem', color: 'var(--itms-text-muted)' }}>
                                    {[m.designation, m.roleTag].filter(Boolean).join(' · ')}
                                  </div>
                                )}
                              </div>
                              {(() => {
                                const roleColors = {
                                  ECR: { bg: '#e0f2fe', fg: '#0369a1' },
                                  Chairman: { bg: '#ede9fe', fg: '#5b21b6' },
                                  Visiting: { bg: '#fef3c7', fg: '#92400e' },
                                  ECL: { bg: '#f3e8ff', fg: '#6b21a8' },
                                  'No-Duty': { bg: '#ffedd5', fg: '#9a3412' },
                                };
                                const rc = roleColors[m.roleTag] || { bg: '#fef3c7', fg: '#92400e' };
                                const badgeBg = m.isCurrent
                                  ? '#e2e8f0'
                                  : m.isBusyInSlot
                                    ? '#fef2f2'
                                    : m.isExempt
                                      ? rc.bg
                                      : rem > 0
                                        ? '#f0fdf4'
                                        : '#f1f5f9';
                                const badgeFg = m.isCurrent
                                  ? '#334155'
                                  : m.isBusyInSlot
                                    ? '#b91c1c'
                                    : m.isExempt
                                      ? rc.fg
                                      : rem > 0
                                        ? '#15803d'
                                        : '#475569';
                                return (
                                  <span
                                    style={{
                                      flexShrink: 0,
                                      fontSize: '0.71rem',
                                      fontWeight: 700,
                                      padding: '2px 7px',
                                      borderRadius: '9999px',
                                      background: badgeBg,
                                      color: badgeFg,
                                    }}
                                  >
                                    {m.isCurrent
                                      ? 'Current'
                                      : m.isBusyInSlot
                                        ? 'Busy in Slot'
                                        : m.isExempt
                                          ? m.roleTag
                                          : `${m.extra_duties}/${m.max_duties} (${rem} left)`}
                                  </span>
                                );
                              })()}
                            </button>
                          );
                        });
                      })()}
                    </div>
                  </div>

                  {isChangedInstructor && (
                    <div
                      style={{
                        background: '#f0fdf4',
                        border: '1px solid #bbf7d0',
                        borderRadius: '8px',
                        padding: '0.6rem 0.85rem',
                        fontSize: '0.8rem',
                        color: '#14532d',
                      }}
                    >
                      <strong>Change Preview:</strong> {editDuty.instructor} &rarr; <strong>{editForm.instructor}</strong> in {editDuty.room_name || editDuty.room_id}
                    </div>
                  )}

                  <div>
                    <button
                      type="button"
                      onClick={() => setShowEditDetails((prev) => !prev)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        color: 'var(--iiui-navy)',
                        cursor: 'pointer',
                      }}
                    >
                      {showEditDetails ? '▾ Hide Status & Notes' : '▸ Optional: Status & Notes'}
                    </button>

                    {showEditDetails && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '0.55rem' }}>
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
                      </div>
                    )}
                  </div>
                </>
              )}
            </form>
          );
        })()}
      </Modal>



      {/* Teacher Unavailable / Reassign Duties Modal */}
      <Modal
        isOpen={unavailableModalOpen}
        title="Teacher Unavailable / Reassign Duties"
        busy={isSavingUnavailable}
        onClose={() => {
          if (!isSavingUnavailable) setUnavailableModalOpen(false);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setUnavailableModalOpen(false)}
              disabled={isSavingUnavailable}
            >
              Cancel
            </button>
            {unavailablePreview.affectedDuties.length > 0 && (
              <button
                type="button"
                className="btn btn--outline"
                disabled={isSavingUnavailable}
                onClick={() => {
                  setUnavailableModalOpen(false);
                  handleJumpToTeacherDuties(unavailableForm.instructor, unavailableForm.exam_date);
                }}
                title="View these duties in Duty Roster to manually edit or swap each one"
              >
                Manual Edit ({unavailablePreview.affectedDuties.length})
              </button>
            )}
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSaveUnavailable}
              disabled={isSavingUnavailable || !unavailableForm.instructor || !unavailableForm.exam_date}
            >
              {isSavingUnavailable
                ? 'Saving & Reassigning...'
                : unavailableForm.auto_reassign
                  ? 'Mark Unavailable & Auto-Reassign'
                  : 'Save Unavailability'}
            </button>
          </>
        }
      >
        <form onSubmit={handleSaveUnavailable} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <label className="form-label">
            Faculty Member
            <select
              className="form-control"
              value={unavailableForm.instructor}
              onChange={(e) => setUnavailableForm({ ...unavailableForm, instructor: e.target.value })}
              required
            >
              <option value="">Select Teacher</option>
              {teachersList.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.designation || 'Faculty'})
                </option>
              ))}
            </select>
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <label className="form-label">
              Exam Date
              <select
                className="form-control"
                value={unavailableForm.exam_date}
                onChange={(e) => setUnavailableForm({ ...unavailableForm, exam_date: e.target.value })}
                required
              >
                <option value="">Select Date</option>
                {dateOptions.map((dt) => (
                  <option key={dt} value={dt}>
                    {formatHumanDate(dt)}
                  </option>
                ))}
              </select>
            </label>

            <label className="form-label">
              Shift Scope
              <select
                className="form-control"
                value={unavailableForm.shift}
                onChange={(e) => setUnavailableForm({ ...unavailableForm, shift: e.target.value })}
              >
                <option value="all">Full Day (Morning &amp; Evening)</option>
                <option value="morning">Morning Shift Only</option>
                <option value="evening">Evening Shift Only</option>
              </select>
            </label>
          </div>

          {unavailableForm.instructor && unavailableForm.exam_date && (
            <div
              style={{
                background:
                  unavailablePreview.affectedDuties.length > 0 || unavailablePreview.affectedEcrShifts.length > 0
                    ? '#fffbeb'
                    : '#f8fafc',
                border: `1px solid ${
                  unavailablePreview.affectedDuties.length > 0 || unavailablePreview.affectedEcrShifts.length > 0
                    ? '#fde68a'
                    : '#e2e8f0'
                }`,
                borderRadius: '8px',
                padding: '0.65rem 0.85rem',
                fontSize: '0.8rem',
              }}
            >
              <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>
                Scheduled Duties on {formatHumanDate(unavailableForm.exam_date)}:
              </div>
              {unavailablePreview.affectedDuties.length === 0 && unavailablePreview.affectedEcrShifts.length === 0 ? (
                <div style={{ color: 'var(--itms-text-muted)' }}>
                  No hall/lab or ECR duties currently assigned in this shift.
                </div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: '1.1rem', color: '#78350f', display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {unavailablePreview.affectedDuties.map((d) => (
                    <li key={d.id}>
                      {formatTimeRange12(d.slot_start_time, d.slot_end_time)} &middot; <strong>{d.room_name || d.room_id}</strong> ({d.duty_type === 'own_subject' ? 'Own Subject' : 'Extra'})
                    </li>
                  ))}
                  {unavailablePreview.affectedEcrShifts.map((sh) => (
                    <li key={sh}>
                      <strong>{sh}</strong> (Control Room Incharge)
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <label className="form-label">
            Reason (Optional)
            <input
              type="text"
              className="form-control"
              placeholder="e.g. Medical leave, conference, urgent personal matter..."
              value={unavailableForm.reason}
              onChange={(e) => setUnavailableForm({ ...unavailableForm, reason: e.target.value })}
            />
          </label>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.45rem',
              fontSize: '0.82rem',
              color: 'var(--itms-text-secondary)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={unavailableForm.auto_reassign}
              onChange={(e) => setUnavailableForm({ ...unavailableForm, auto_reassign: e.target.checked })}
              style={{ accentColor: 'var(--iiui-green)' }}
            />
            Automatically replace affected duties with eligible free faculty
          </label>
        </form>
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
            <strong>ECM / Visiting / Chairman</strong> cover only their own exams; the{' '}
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

      {/* Confirm Policy / Cap Override Modal */}
      <Modal
        isOpen={Boolean(overrideConfirm)}
        title="Confirm Rule Override"
        busy={isForcingOverride}
        onClose={() => {
          if (!isForcingOverride) setOverrideConfirm(null);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setOverrideConfirm(null)}
              disabled={isForcingOverride}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleConfirmPolicyOverride}
              disabled={isForcingOverride}
            >
              {isForcingOverride ? 'Applying Override...' : 'Confirm & Override'}
            </button>
          </>
        }
      >
        {overrideConfirm && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', fontSize: '0.88rem' }}>
            <div
              style={{
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '8px',
                padding: '0.75rem 0.9rem',
                color: '#92400e',
                lineHeight: 1.5,
              }}
            >
              <strong>Policy Notice:</strong> {overrideConfirm.message}
            </div>
            <p style={{ margin: 0, color: '#334155', lineHeight: 1.5 }}>
              Do you still want to manually override this policy and assign{' '}
              <strong>{overrideConfirm.instructor}</strong>?
            </p>
          </div>
        )}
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
