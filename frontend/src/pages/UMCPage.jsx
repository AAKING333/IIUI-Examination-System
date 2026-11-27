import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { examOpsService, seatingService } from '../services/index.js';
import Modal from '../components/Modal.jsx';
import { formatTimeRange12 } from '../utils/timeFormat.js';

const DETAIL_BLOCK_STYLE = {
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  padding: '0.7rem 0.9rem',
  borderRadius: 6,
  marginTop: 4,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
  lineHeight: 1.5,
};

const EMPTY_REPORT = {
  slot_id: '',
  room_id: '',
  roll_no: '',
  course_code: '',
  invigilator: '',
  details: '',
  evidence: [],
  signature_data: '',
};

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

export default function UMCPage({
  slots = [],
  rooms = [],
  courses = [],
  students = [],
  datesheet = { datesheet: [] },
  showBanner,
}) {
  const [reports, setReports] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [filterStatus, setFilterStatus] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Modals
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [editingCase, setEditingCase] = useState(null);
  const [viewCase, setViewCase] = useState(null);
  const [evidenceViewer, setEvidenceViewer] = useState(null); // { images: [], index: 0 }
  const [actionCase, setActionCase] = useState(null); // { report, step: 'statement' | 'review' }
  const [actionFields, setActionFields] = useState({
    student_statement: '',
    invigilator_remarks: '',
    instructor_comments: '',
  });

  // New report form state
  const [reportDate, setReportDate] = useState('');
  const [slotPlan, setSlotPlan] = useState(null);
  const [isPlanLoading, setIsPlanLoading] = useState(false);
  const [newReport, setNewReport] = useState(EMPTY_REPORT);
  const [photos, setPhotos] = useState([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const [touchedFields, setTouchedFields] = useState({});
  const [submitAttempted, setSubmitAttempted] = useState(false);

  // Signature canvas
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);

  // Load reports from backend
  const loadReports = useCallback(async () => {
    setIsLoading(true);
    try {
      const params = filterStatus ? { status: filterStatus } : {};
      const data = await examOpsService.getUMCReports(params);
      setReports(Array.isArray(data) ? data : []);
    } catch (err) {
      showBanner?.(`Could not load UMC cases: ${err.message}`, 'danger');
    } finally {
      setIsLoading(false);
    }
  }, [filterStatus, showBanner]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  // Derived options for the UMC filing form: Day -> Session -> Room -> Course -> Student
  const slotEntries = useMemo(() => datesheet?.datesheet || [], [datesheet]);

  const reportSlots = useMemo(() => {
    const ids = new Set(slotEntries.map((e) => e.slot_id));
    return slots.filter((s) => ids.has(s.id));
  }, [slotEntries, slots]);

  const reportDates = useMemo(
    () => Array.from(new Set(reportSlots.map((s) => s.date))),
    [reportSlots]
  );

  const sessionsForDate = useMemo(
    () => reportSlots.filter((s) => s.date === reportDate),
    [reportSlots, reportDate]
  );

  const entriesForSlot = useMemo(
    () => slotEntries.filter((e) => e.slot_id === newReport.slot_id),
    [newReport.slot_id, slotEntries]
  );

  const courseTitleLookup = useMemo(() => {
    const map = {};
    courses.forEach((c) => {
      if (c?.code && c?.title) map[c.code.trim().toUpperCase()] = c.title;
    });
    slotEntries.forEach((e) => {
      if (e?.course_code && e?.course_title) map[e.course_code.trim().toUpperCase()] = e.course_title;
    });
    return map;
  }, [courses, slotEntries]);

  const resolveBaseCourseCode = useCallback(
    (rawCode) => {
      const clean = String(rawCode || '').trim();
      if (!clean) return '';
      const upper = clean.toUpperCase();
      if (courseTitleLookup[upper] || entriesForSlot.some((e) => (e.course_code || '').toUpperCase() === upper)) {
        return clean;
      }
      const stripped = clean
        .replace(/-(?:T\d+|BSCS[AB]?|BSIT[AB]?|BSSE[AB]?|BSDS[AB]?|MSCS|MSDS|MISC[AB]?|Sec[A-Z]|CS|IT)$/i, '')
        .trim();
      if (stripped !== clean) {
        const sUpper = stripped.toUpperCase();
        if (courseTitleLookup[sUpper] || entriesForSlot.some((e) => (e.course_code || '').toUpperCase() === sUpper)) {
          return stripped;
        }
      }
      const dashIdx = clean.lastIndexOf('-');
      if (dashIdx > 0) {
        const prefix = clean.slice(0, dashIdx).trim();
        if (courseTitleLookup[prefix.toUpperCase()]) return prefix;
      }
      return stripped || clean;
    },
    [courseTitleLookup, entriesForSlot]
  );

  const selectedBaseCourseCode = useMemo(
    () => resolveBaseCourseCode(newReport.course_code),
    [newReport.course_code, resolveBaseCourseCode]
  );

  const studentNameLookup = useMemo(() => {
    const map = {};
    students.forEach((s) => {
      if (s?.roll_no && s?.name) map[String(s.roll_no).trim().toUpperCase()] = s.name;
    });
    return map;
  }, [students]);

  const roomNameLookup = useMemo(() => {
    const map = {};
    rooms.forEach((r) => {
      if (r?.id && r?.name) map[r.id] = r.name;
    });
    return map;
  }, [rooms]);

  const getStudentName = useCallback(
    (rollNo) => studentNameLookup[String(rollNo || '').trim().toUpperCase()] || '',
    [studentNameLookup]
  );

  const getCourseTitle = useCallback(
    (rawCode) => {
      const base = resolveBaseCourseCode(rawCode);
      return courseTitleLookup[base.toUpperCase()] || courseTitleLookup[String(rawCode || '').trim().toUpperCase()] || '';
    },
    [resolveBaseCourseCode, courseTitleLookup]
  );

  const getRoomName = useCallback(
    (roomId) => roomNameLookup[roomId] || roomId || '—',
    [roomNameLookup]
  );

  const selectedEntry = useMemo(() => {
    if (!newReport.course_code) return undefined;
    const exact = entriesForSlot.find((e) => e.course_code === newReport.course_code);
    if (exact) return exact;
    const matching = entriesForSlot.filter((e) => e.course_code === selectedBaseCourseCode);
    if (matching.length <= 1) return matching[0];
    const suffix = newReport.course_code.slice(selectedBaseCourseCode.length).replace(/^-/, '').toUpperCase();
    return (
      matching.find((e) => {
        const prog = String(e.program || '').toUpperCase();
        const secs = (e.sections || [e.section]).map((s) => String(s || '').toUpperCase());
        return suffix && prog && secs.some((sec) => `${prog}${sec}` === suffix || prog === suffix);
      }) || matching[0]
    );
  }, [entriesForSlot, newReport.course_code, selectedBaseCourseCode]);

  useEffect(() => {
    let cancelled = false;
    if (!newReport.slot_id) {
      setSlotPlan(null);
      setIsPlanLoading(false);
      return undefined;
    }
    setIsPlanLoading(true);
    seatingService
      .getSeatingPlan(newReport.slot_id)
      .then((plan) => {
        if (!cancelled) setSlotPlan(plan);
      })
      .catch(() => {
        if (!cancelled) setSlotPlan(null);
      })
      .finally(() => {
        if (!cancelled) setIsPlanLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [newReport.slot_id]);

  const planRooms = useMemo(
    () => (slotPlan?.rooms || []).filter((r) => (r.seated || 0) > 0),
    [slotPlan]
  );

  const roomOptions = useMemo(() => {
    if (planRooms.length) {
      return planRooms.map((r) => ({ id: r.room_id, name: r.room_name, plan: r }));
    }
    return rooms.map((r) => ({ id: r.id, name: r.name, plan: null }));
  }, [planRooms, rooms]);

  const selectedRoomPlan = planRooms.find((r) => r.room_id === newReport.room_id) || null;

  const roomCourses = useMemo(() => {
    if (selectedRoomPlan) {
      const codes = new Set();
      (selectedRoomPlan.column_papers || []).forEach((p) => {
        const code = String(p || '').replace(/-T\d+$/, '');
        if (code) codes.add(code);
      });
      (selectedRoomPlan.grid || []).forEach((row) =>
        (row || []).forEach((cell) => {
          if (cell?.course_code) {
            const code = String(cell.course_code).replace(/-T\d+$/, '');
            if (code) codes.add(code);
          }
        })
      );
      return Array.from(codes)
        .map((code) => {
          const base = resolveBaseCourseCode(code);
          const title =
            entriesForSlot.find((e) => e.course_code === base || e.course_code === code)?.course_title ||
            courseTitleLookup[base.toUpperCase()] ||
            '';
          return { code, baseCode: base, title };
        })
        .sort((a, b) => a.code.localeCompare(b.code));
    }
    const seen = new Set();
    return entriesForSlot
      .filter((e) => {
        if (!e.course_code || seen.has(e.course_code)) return false;
        seen.add(e.course_code);
        return true;
      })
      .map((e) => ({
        code: e.course_code,
        baseCode: e.course_code,
        title: e.course_title || courseTitleLookup[e.course_code.toUpperCase()] || '',
      }));
  }, [selectedRoomPlan, entriesForSlot, resolveBaseCourseCode, courseTitleLookup]);

  const eligibleStudents = useMemo(() => {
    if (!selectedEntry) return [];
    const sections = selectedEntry.sections || [selectedEntry.section];
    return students.filter(
      (s) =>
        s.program === selectedEntry.program &&
        s.batch === selectedEntry.batch &&
        sections.includes(s.section) &&
        s.enrolments?.some((en) => en.course === selectedEntry.course_code)
    );
  }, [selectedEntry, students]);

  const roomStudents = useMemo(() => {
    if (!selectedRoomPlan || !newReport.course_code) return eligibleStudents;
    const seen = new Set();
    const seated = [];
    (selectedRoomPlan.grid || []).forEach((row) =>
      (row || []).forEach((cell) => {
        if (!cell?.roll_no || cell.is_buffer) return;
        const code = String(cell.course_code || '').replace(/-T\d+$/, '');
        if (code !== newReport.course_code || seen.has(cell.roll_no)) return;
        seen.add(cell.roll_no);
        const student = students.find((s) => s.roll_no === cell.roll_no);
        seated.push({
          roll_no: cell.roll_no,
          name: cell.name || student?.name || '',
          program: student?.program || '',
          batch: student?.batch || '',
          section: student?.section || '',
          instructor: cell.instructor || '',
          seat: cell.seat || '',
          is_back: Boolean(cell.is_back),
        });
      })
    );
    return seated.sort((a, b) => a.roll_no.localeCompare(b.roll_no));
  }, [selectedRoomPlan, newReport.course_code, eligibleStudents, students]);

  const getStudentMeta = useCallback(
    (rollNo, slotId, rawCourseCode) => {
      if (!rollNo) return null;
      const rollUpper = String(rollNo).trim().toUpperCase();
      const student = students.find((s) => String(s.roll_no || '').trim().toUpperCase() === rollUpper);
      const baseCode = resolveBaseCourseCode(rawCourseCode);
      const slotDsEntries = slotEntries.filter((e) => e.slot_id === slotId && e.course_code === baseCode);
      const matchingDs =
        (student &&
          slotDsEntries.find(
            (e) =>
              e.program === student.program &&
              e.batch === student.batch &&
              (e.sections || [e.section]).includes(student.section)
          )) ||
        slotDsEntries[0];
      const batchLabel = student ? [student.program, student.batch].filter(Boolean).join(' ') : '';
      const sectionLabel = student?.section ? `Section ${student.section}` : '';
      const isBack = Boolean(
        student?.enrolments?.some((en) => en.course === baseCode && en.type === 'back')
      );
      return {
        batchLabel,
        sectionLabel,
        isBack,
        courseInstructor: matchingDs?.instructor || '',
      };
    },
    [students, slotEntries, resolveBaseCourseCode]
  );

  const selectedStudentInfo = useMemo(() => {
    if (!newReport.roll_no) return null;
    const seatedRow = roomStudents.find((s) => s.roll_no === newReport.roll_no);
    const meta = getStudentMeta(newReport.roll_no, newReport.slot_id, newReport.course_code);
    const batchLabel =
      [seatedRow?.program, seatedRow?.batch].filter(Boolean).join(' ') || meta?.batchLabel || '';
    const sectionLabel = seatedRow?.section ? `Section ${seatedRow.section}` : meta?.sectionLabel || '';
    return {
      batchLabel,
      sectionLabel,
      isBack: Boolean(seatedRow?.is_back || meta?.isBack),
      courseInstructor: seatedRow?.instructor || meta?.courseInstructor || selectedEntry?.instructor || '',
      seat: seatedRow?.seat || '',
    };
  }, [newReport.roll_no, newReport.slot_id, newReport.course_code, roomStudents, getStudentMeta, selectedEntry]);

  const invigilatorOptions = useMemo(() => {
    const names = [];
    const add = (name) => {
      const clean = String(name || '').trim();
      if (clean && !names.includes(clean)) names.push(clean);
    };
    if (selectedRoomPlan) {
      (selectedRoomPlan.invigilators || []).forEach(add);
      (selectedRoomPlan.invigilation || []).forEach((d) => add(d.instructor));
    }
    // Only fall back to the course instructor when no room invigilation roster is attached.
    if (names.length === 0 && selectedEntry?.instructor) {
      add(selectedEntry.instructor);
    }
    return names.sort();
  }, [selectedRoomPlan, selectedEntry]);

  useEffect(() => {
    if (!newReport.room_id || isPlanLoading) return;
    setNewReport((curr) => {
      if (invigilatorOptions.length === 1) {
        return curr.invigilator === invigilatorOptions[0]
          ? curr
          : { ...curr, invigilator: invigilatorOptions[0] };
      }
      if (!curr.invigilator || invigilatorOptions.includes(curr.invigilator)) return curr;
      return { ...curr, invigilator: '' };
    });
  }, [invigilatorOptions, newReport.room_id, isPlanLoading]);

  useEffect(() => {
    if (!evidenceViewer) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setEvidenceViewer(null);
      } else if (e.key === 'ArrowLeft' && evidenceViewer.images.length > 1) {
        setEvidenceViewer((curr) => (curr ? {
          ...curr,
          index: (curr.index - 1 + curr.images.length) % curr.images.length,
        } : null));
      } else if (e.key === 'ArrowRight' && evidenceViewer.images.length > 1) {
        setEvidenceViewer((curr) => (curr ? {
          ...curr,
          index: (curr.index + 1) % curr.images.length,
        } : null));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [evidenceViewer]);

  // Pre-match stored base course code (e.g. "GEC 215") to the student's room paper option (e.g. "GEC 215-BSCSA") when editing.
  useEffect(() => {
    if (!isAddOpen || !editingCase || !roomCourses.length || !newReport.course_code) return;
    if (roomCourses.some((c) => c.code === newReport.course_code)) return;
    const targetBase = resolveBaseCourseCode(newReport.course_code);
    let matchedCode = '';
    if (selectedRoomPlan && newReport.roll_no) {
      for (const row of selectedRoomPlan.grid || []) {
        for (const cell of row || []) {
          if (cell?.roll_no === newReport.roll_no && cell?.course_code) {
            const candidate = String(cell.course_code).replace(/-T\d+$/, '');
            if (roomCourses.some((c) => c.code === candidate)) {
              matchedCode = candidate;
              break;
            }
          }
        }
        if (matchedCode) break;
      }
    }
    if (!matchedCode) {
      matchedCode = roomCourses.find((c) => c.baseCode === targetBase)?.code || '';
    }
    if (matchedCode) {
      setNewReport((curr) => ({ ...curr, course_code: matchedCode }));
    }
  }, [isAddOpen, editingCase, roomCourses, newReport.course_code, newReport.roll_no, selectedRoomPlan, resolveBaseCourseCode]);

  // Draw saved signature onto canvas when opening Edit modal.
  useEffect(() => {
    if (!isAddOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (editingCase && editingCase.signature_data) {
      const img = new Image();
      img.onload = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      img.src = editingCase.signature_data;
    }
  }, [isAddOpen, editingCase]);

  // Format slot label helper
  const formatSlotLabel = (slotId) => {
    const slot = slots.find((s) => s.id === slotId);
    if (!slot) return slotId;
    return `${slot.date} (${formatTimeRange12(slot.start_time, slot.end_time)})`;
  };

  // Canvas drawing handlers
  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    }
    setNewReport((curr) => ({ ...curr, signature_data: '' }));
  };

  const getPointerPos = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * canvas.width) / rect.width,
      y: ((e.clientY - rect.top) * canvas.height) / rect.height,
    };
  };

  const handlePointerDown = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = getPointerPos(e);
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1e3a8a';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    drawingRef.current = true;
  };

  const handlePointerMove = (e) => {
    if (!drawingRef.current || !canvasRef.current) return;
    const pt = getPointerPos(e);
    const ctx = canvasRef.current.getContext('2d');
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const handlePointerUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (canvasRef.current) {
      setNewReport((curr) => ({
        ...curr,
        signature_data: canvasRef.current.toDataURL('image/png'),
      }));
    }
  };

  const handlePhotoSelect = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    if (photos.length + files.length > 8) {
      showBanner?.('Maximum 8 evidence photos allowed.', 'danger');
      e.target.value = '';
      return;
    }
    try {
      const dataUrls = await Promise.all(files.map(readFileAsDataUrl));
      const nextPhotos = [...photos, ...dataUrls];
      setPhotos(nextPhotos);
      setNewReport((curr) => ({ ...curr, evidence: nextPhotos }));
    } catch (err) {
      showBanner?.(err.message, 'danger');
    }
    e.target.value = '';
  };

  const handleRemovePhoto = (idx) => {
    const updated = photos.filter((_, i) => i !== idx);
    setPhotos(updated);
    setNewReport((curr) => ({ ...curr, evidence: updated }));
  };

  const openEditCase = (item) => {
    const slotObj = slots.find((s) => s.id === item.slot_id);
    setEditingCase(item);
    setReportDate(slotObj?.date || '');
    setNewReport({
      slot_id: item.slot_id || '',
      room_id: item.room_id || '',
      roll_no: item.roll_no || '',
      course_code: item.course_code || '',
      invigilator: item.invigilator || '',
      details: item.details || '',
      evidence: Array.isArray(item.evidence) ? item.evidence : [],
      signature_data: item.signature_data || '',
    });
    setPhotos(Array.isArray(item.evidence) ? item.evidence : []);
    setTouchedFields({});
    setSubmitAttempted(false);
    setIsAddOpen(true);
  };

  // Inline field-level validation (same required rules, shown as the user works)
  const formErrors = useMemo(() => {
    const errs = {};
    if (!newReport.slot_id) errs.slot_id = 'Select the session.';
    if (!newReport.room_id) errs.room_id = 'Select the hall or lab.';
    if (!newReport.course_code) errs.course_code = 'Select the paper.';
    if (!newReport.roll_no?.trim()) errs.roll_no = 'Select the student.';
    if (!newReport.invigilator?.trim()) errs.invigilator = 'Enter the reporting invigilator.';
    if (!newReport.signature_data) errs.signature_data = 'Signature is required before filing.';
    if (!newReport.evidence || newReport.evidence.length === 0) errs.evidence = 'Attach at least one evidence photo.';
    return errs;
  }, [newReport]);

  const showFieldError = (name) =>
    Boolean((submitAttempted || touchedFields[name]) && formErrors[name]);

  const markTouched = (name) => setTouchedFields((curr) => ({ ...curr, [name]: true }));

  // Submit new or edited UMC report
  const handleCreateReport = async (e) => {
    e.preventDefault();
    setSubmitAttempted(true);
    const firstError = Object.values(formErrors)[0];
    if (firstError) {
      showBanner?.(`Validation Error: ${firstError}`, 'danger');
      const firstKey = Object.keys(formErrors)[0];
      const fieldId = {
        slot_id: 'umc-slot',
        room_id: 'umc-room',
        course_code: 'umc-course',
        roll_no: 'umc-roll',
        invigilator: 'umc-invigilator',
      }[firstKey];
      if (fieldId) {
        setTimeout(() => document.getElementById(fieldId)?.focus(), 0);
      }
      return;
    }
    setIsSubmitting(true);
    try {
      const payload = {
        ...newReport,
        course_code: selectedBaseCourseCode || newReport.course_code,
      };
      if (editingCase) {
        await examOpsService.updateUMCReport(editingCase.id, payload);
      } else {
        await examOpsService.createUMCReport(payload);
      }
      const wasEditing = Boolean(editingCase);
      setEditingCase(null);
      setNewReport(EMPTY_REPORT);
      setReportDate('');
      setPhotos([]);
      clearSignature();
      setTouchedFields({});
      setSubmitAttempted(false);
      setIsAddOpen(false);
      await loadReports();
      showBanner?.(
        wasEditing ? `UMC case #${editingCase.id} updated successfully.` : 'Official UMC report registered successfully.',
        'success'
      );
    } catch (err) {
      showBanner?.(`${editingCase ? 'Update failed' : 'Submission failed'}: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Advance UMC report workflow
  const handleAdvanceStatus = async (item, targetStatus, payload = {}) => {
    setIsAdvancing(true);
    try {
      await examOpsService.updateUMCReport(item.id, { ...payload, status: targetStatus });
      setActionCase(null);
      await loadReports();
      showBanner?.(`Case #${item.id} moved to ${targetStatus.replaceAll('_', ' ')}.`, 'success');
    } catch (err) {
      showBanner?.(`Workflow error: ${err.message}`, 'danger');
    } finally {
      setIsAdvancing(false);
    }
  };

  // Filtered reports
  const filteredReports = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return reports.filter((r) => {
      const studentName = getStudentName(r.roll_no);
      const courseTitle = getCourseTitle(r.course_code);
      const matchSearch =
        !q ||
        (r.roll_no || '').toLowerCase().includes(q) ||
        studentName.toLowerCase().includes(q) ||
        (r.course_code || '').toLowerCase().includes(q) ||
        courseTitle.toLowerCase().includes(q) ||
        (r.room_id || '').toLowerCase().includes(q) ||
        (r.invigilator || '').toLowerCase().includes(q) ||
        (r.details || '').toLowerCase().includes(q);
      const matchStatus = !filterStatus || r.status === filterStatus;
      return matchSearch && matchStatus;
    });
  }, [reports, searchQuery, filterStatus, getStudentName, getCourseTitle]);

  // Statistics
  const pendingStatements = useMemo(() => reports.filter((r) => r.status === 'reported').length, [reports]);
  const inReviewCount = useMemo(
    () => reports.filter((r) => r.status === 'statement_recorded' || r.status === 'instructor_reviewed').length,
    [reports]
  );
  const approvedCount = useMemo(() => reports.filter((r) => r.status === 'approved').length, [reports]);

  const getStatusBadge = (status) => {
    switch (status) {
      case 'reported':
        return { label: 'Reported', bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' };
      case 'statement_recorded':
        return { label: 'Statements Recorded', bg: '#fffbeb', text: '#b45309', border: '#fde68a' };
      case 'instructor_reviewed':
        return { label: 'Instructor Reviewed', bg: '#eff6ff', text: '#1d4ed8', border: '#bfdbfe' };
      case 'approved':
        return { label: 'Approved & Finalized', bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' };
      default:
        return { label: status, bg: '#f8fafc', text: '#64748b', border: '#e2e8f0' };
    }
  };

  return (
    <div className="itms-dash__main">
      {/* Header */}
      <div className="itms-dash__pageHeader">
        <div>
          <h1 className="itms-dash__pageTitle">UMC &amp; Disciplinary Cases</h1>
        </div>

        <button
          type="button"
          className="btn btn--primary"
          onClick={() => {
            setEditingCase(null);
            setNewReport(EMPTY_REPORT);
            setReportDate('');
            setPhotos([]);
            setTouchedFields({});
            setSubmitAttempted(false);
            setIsAddOpen(true);
          }}
          style={{ fontSize: '0.84rem' }}
        >
          + File UMC Incident
        </button>
      </div>

      {/* KPI Summary Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: '1rem',
          marginBottom: '1.25rem',
        }}
      >
        <div
          style={{
            background: '#ffffff',
            border: '1px solid var(--itms-border)',
            borderLeft: '4px solid var(--iiui-navy)',
            borderRadius: '8px',
            padding: '0.85rem 1.1rem',
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--itms-text-muted)', textTransform: 'uppercase' }}>
            Total Incidents
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--iiui-navy)', marginTop: 2 }}>
            {reports.length}
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
            Official registered examination cases
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid var(--itms-border)',
            borderLeft: '4px solid #b91c1c',
            borderRadius: '8px',
            padding: '0.85rem 1.1rem',
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--itms-text-muted)', textTransform: 'uppercase' }}>
            Pending Statements
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#b91c1c', marginTop: 2 }}>
            {pendingStatements}
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
            Require examinee statement recording
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid var(--itms-border)',
            borderLeft: '4px solid #b45309',
            borderRadius: '8px',
            padding: '0.85rem 1.1rem',
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--itms-text-muted)', textTransform: 'uppercase' }}>
            Under Review
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#b45309', marginTop: 2 }}>
            {inReviewCount}
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
            In instructor/ECR evaluation pipeline
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid var(--itms-border)',
            borderLeft: '4px solid #15803d',
            borderRadius: '8px',
            padding: '0.85rem 1.1rem',
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--itms-text-muted)', textTransform: 'uppercase' }}>
            Approved &amp; Finalized
          </div>
          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#15803d', marginTop: 2 }}>
            {approvedCount}
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
            Ready for disciplinary dossier export
          </div>
        </div>
      </div>

      {/* Filter Row */}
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
          gap: '0.75rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
          <div>
            <input
              type="text"
              className="form-control"
              style={{ width: '240px', padding: '5px 9px', fontSize: '0.84rem' }}
              placeholder="Search roll no, course, room..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <select
            className="form-control"
            style={{ width: 'auto', fontSize: '0.84rem', padding: '5px 9px' }}
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="reported">Reported (Pending Statements)</option>
            <option value="statement_recorded">Statements Recorded</option>
            <option value="instructor_reviewed">Instructor Reviewed</option>
            <option value="approved">Approved &amp; Finalized</option>
          </select>

          {(searchQuery || filterStatus) && (
            <button
              type="button"
              className="btn btn--sm btn--outline"
              onClick={() => {
                setSearchQuery('');
                setFilterStatus('');
              }}
              style={{ fontSize: '0.78rem' }}
            >
              Clear Filters
            </button>
          )}
        </div>

        <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
          Showing {filteredReports.length} of {reports.length} cases
        </span>
      </div>

      {/* Cases Queue Table */}
      <div className="card-table-wrapper" style={{ overflowX: 'hidden' }}>
        <table className="data-table" style={{ width: '100%', tableLayout: 'fixed' }}>
          <thead>
            <tr>
              <th style={{ width: '10%' }}>Case ID</th>
              <th style={{ width: '21%' }}>Student Examinee</th>
              <th style={{ width: '24%' }}>Paper &amp; Session</th>
              <th style={{ width: '15%' }}>Reported By</th>
              <th style={{ width: '12%' }}>Status</th>
              <th style={{ width: '18%', textAlign: 'right' }}>Workflow Action</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--itms-text-muted)' }}>
                  Loading UMC disciplinary records...
                </td>
              </tr>
            ) : filteredReports.map((item) => {
              const badge = getStatusBadge(item.status);
              const studentName = getStudentName(item.roll_no);
              const courseTitle = getCourseTitle(item.course_code);
              const roomLabel = getRoomName(item.room_id);
              return (
                <tr key={item.id}>
                  <td style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    <strong style={{ color: 'var(--iiui-navy)' }}>#{item.id}</strong>
                    <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)' }}>
                      {new Date(item.created_at).toLocaleDateString()}
                    </div>
                  </td>
                  <td style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    <strong style={{ color: 'var(--iiui-navy)' }}>
                      {studentName ? `${item.roll_no} \u2014 ${studentName}` : item.roll_no}
                    </strong>
                    <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)' }}>
                      Room: {roomLabel}
                    </div>
                  </td>
                  <td style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    <strong>
                      {courseTitle ? `${item.course_code} \u2014 ${courseTitle}` : item.course_code}
                    </strong>
                    <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)' }}>
                      {formatSlotLabel(item.slot_id)}
                    </div>
                  </td>
                  <td style={{ fontSize: '0.84rem', fontWeight: 600, color: '#0f172a', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {item.invigilator || '—'}
                  </td>
                  <td>
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        fontSize: '0.73rem',
                        fontWeight: 700,
                        background: badge.bg,
                        color: badge.text,
                        border: `1px solid ${badge.border}`,
                      }}
                    >
                      {badge.label}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '0.35rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn--sm btn--outline"
                        onClick={() => setViewCase(item)}
                        title="View Full Dossier"
                        style={{ padding: '2px 7px', fontSize: '0.78rem' }}
                      >
                        View
                      </button>

                      <button
                        type="button"
                        className="btn btn--sm btn--outline"
                        onClick={() => openEditCase(item)}
                        title="Edit UMC Case"
                        style={{ padding: '2px 7px', fontSize: '0.78rem' }}
                      >
                        Edit
                      </button>

                      {item.status === 'reported' && (
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          onClick={() => {
                            setActionCase({ report: item, step: 'statement' });
                            setActionFields({
                              student_statement: item.student_statement || '',
                              invigilator_remarks: item.invigilator_remarks || '',
                              instructor_comments: '',
                            });
                          }}
                          style={{ fontSize: '0.76rem', padding: '3px 8px' }}
                        >
                          Record Statements
                        </button>
                      )}

                      {item.status === 'statement_recorded' && (
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          onClick={() => {
                            setActionCase({ report: item, step: 'review' });
                            setActionFields({
                              student_statement: '',
                              invigilator_remarks: '',
                              instructor_comments: item.instructor_comments || '',
                            });
                          }}
                          style={{ fontSize: '0.76rem', padding: '3px 8px' }}
                        >
                          Instructor Review
                        </button>
                      )}

                      {item.status === 'instructor_reviewed' && (
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          onClick={() => handleAdvanceStatus(item, 'approved')}
                          disabled={isAdvancing}
                          style={{ background: '#16a34a', borderColor: '#15803d', fontSize: '0.76rem', padding: '3px 8px' }}
                        >
                          Approve
                        </button>
                      )}

                      {item.status === 'approved' && (
                        <a
                          className="btn btn--sm btn--outline"
                          href={`/api/umc/${item.id}/pdf`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: '0.76rem', padding: '2px 7px' }}
                        >
                          PDF
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!isLoading && filteredReports.length === 0 && (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--itms-text-muted)' }}>
                  {reports.length === 0 ? 'No UMC disciplinary cases reported yet.' : 'No cases match your filters.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* File / Edit UMC Modal */}
      <Modal
        isOpen={isAddOpen}
        title={editingCase ? `Edit UMC Case #${editingCase.id}` : 'File Unfair Means Case (UMC) Incident'}
        onClose={() => {
          setIsAddOpen(false);
          setEditingCase(null);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => {
                setIsAddOpen(false);
                setEditingCase(null);
              }}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleCreateReport}
              disabled={isSubmitting}
            >
              {isSubmitting
                ? (editingCase ? 'Saving...' : 'Registering...')
                : (editingCase ? 'Save Changes' : 'Register Official UMC')}
            </button>
          </>
        }
      >
        <form onSubmit={handleCreateReport} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem' }}>
            <label className="form-label">
              Exam Day <span style={{ color: 'var(--itms-danger)' }}>*</span>
              <select
                className="form-control"
                value={reportDate}
                required
                onChange={(e) => {
                  setReportDate(e.target.value);
                  setNewReport((curr) => ({
                    ...curr,
                    slot_id: '',
                    room_id: '',
                    course_code: '',
                    roll_no: '',
                    invigilator: '',
                  }));
                }}
              >
                <option value="">Select Day</option>
                {reportDates.map((d, idx) => (
                  <option key={d} value={d}>
                    {`Day ${idx + 1} \u00b7 `}
                    {new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', {
                      weekday: 'short',
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </option>
                ))}
              </select>
            </label>

            <label className="form-label">
              Session <span style={{ color: 'var(--itms-danger)' }}>*</span>
              <select
                id="umc-slot"
                className="form-control"
                value={newReport.slot_id}
                required
                disabled={!reportDate}
                aria-invalid={showFieldError('slot_id')}
                aria-describedby={showFieldError('slot_id') ? 'umc-slot-error' : undefined}
                onBlur={() => markTouched('slot_id')}
                onChange={(e) =>
                  setNewReport((curr) => ({
                    ...curr,
                    slot_id: e.target.value,
                    room_id: '',
                    course_code: '',
                    roll_no: '',
                    invigilator: '',
                  }))
                }
              >
                <option value="">{reportDate ? 'Select Session' : 'Select Day first'}</option>
                {sessionsForDate.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label ? `${s.label} \u00b7 ` : ''}
                    {formatTimeRange12(s.start_time, s.end_time)}
                  </option>
                ))}
              </select>
              {showFieldError('slot_id') && (
                <span id="umc-slot-error" className="form-error-text">{formErrors.slot_id}</span>
              )}
            </label>

            <label className="form-label">
              Hall / Lab <span style={{ color: 'var(--itms-danger)' }}>*</span>
              <select
                id="umc-room"
                className="form-control"
                value={newReport.room_id}
                required
                disabled={!newReport.slot_id}
                aria-invalid={showFieldError('room_id')}
                aria-describedby={showFieldError('room_id') ? 'umc-room-error' : undefined}
                onBlur={() => markTouched('room_id')}
                onChange={(e) =>
                  setNewReport((curr) => ({
                    ...curr,
                    room_id: e.target.value,
                    course_code: '',
                    roll_no: '',
                    invigilator: '',
                  }))
                }
              >
                <option value="">
                  {isPlanLoading ? 'Loading rooms...' : newReport.slot_id ? 'Select Room' : 'Select Session first'}
                </option>
                {roomOptions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              {showFieldError('room_id') && (
                <span id="umc-room-error" className="form-error-text">{formErrors.room_id}</span>
              )}
            </label>

            <label className="form-label">
              Course Paper <span style={{ color: 'var(--itms-danger)' }}>*</span>
              <select
                id="umc-course"
                className="form-control"
                value={newReport.course_code}
                required
                disabled={!newReport.room_id}
                aria-invalid={showFieldError('course_code')}
                aria-describedby={showFieldError('course_code') ? 'umc-course-error' : undefined}
                onBlur={() => markTouched('course_code')}
                onChange={(e) =>
                  setNewReport((curr) => ({
                    ...curr,
                    course_code: e.target.value,
                    roll_no: '',
                    invigilator: '',
                  }))
                }
              >
                <option value="">{newReport.room_id ? 'Select Course' : 'Select Room first'}</option>
                {roomCourses.map((course) => (
                  <option key={course.code} value={course.code}>
                    {course.code}
                    {course.title ? ` \u00b7 ${course.title}` : ''}
                  </option>
                ))}
              </select>
              {showFieldError('course_code') && (
                <span id="umc-course-error" className="form-error-text">{formErrors.course_code}</span>
              )}
            </label>

            <label className="form-label">
              Student Examinee <span style={{ color: 'var(--itms-danger)' }}>*</span>
              <select
                id="umc-roll"
                className="form-control"
                value={newReport.roll_no}
                required
                disabled={!newReport.course_code}
                aria-invalid={showFieldError('roll_no')}
                aria-describedby={showFieldError('roll_no') ? 'umc-roll-error' : undefined}
                onBlur={() => markTouched('roll_no')}
                onChange={(e) => setNewReport((curr) => ({ ...curr, roll_no: e.target.value }))}
              >
                <option value="">{newReport.course_code ? 'Select Student' : 'Select Course first'}</option>
                {roomStudents.map((s) => (
                  <option key={s.roll_no} value={s.roll_no}>
                    {s.roll_no} &mdash; {s.name}
                  </option>
                ))}
              </select>
              {showFieldError('roll_no') && (
                <span id="umc-roll-error" className="form-error-text">{formErrors.roll_no}</span>
              )}
            </label>

            <label className="form-label">
              Reporting Invigilator <span style={{ color: 'var(--itms-danger)' }}>*</span>
              {invigilatorOptions.length > 1 ? (
                <select
                  id="umc-invigilator"
                  className="form-control"
                  value={newReport.invigilator}
                  required
                  aria-invalid={showFieldError('invigilator')}
                  aria-describedby={showFieldError('invigilator') ? 'umc-invigilator-error' : undefined}
                  onBlur={() => markTouched('invigilator')}
                  onChange={(e) => setNewReport((curr) => ({ ...curr, invigilator: e.target.value }))}
                >
                  <option value="">Select Invigilator</option>
                  {invigilatorOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              ) : invigilatorOptions.length === 1 ? (
                <input
                  id="umc-invigilator"
                  type="text"
                  className="form-control"
                  value={invigilatorOptions[0]}
                  readOnly
                  style={{ background: '#f8fafc', fontWeight: 600 }}
                />
              ) : (
                <input
                  id="umc-invigilator"
                  type="text"
                  className="form-control"
                  placeholder="Invigilator name"
                  value={newReport.invigilator}
                  required
                  aria-invalid={showFieldError('invigilator')}
                  aria-describedby={showFieldError('invigilator') ? 'umc-invigilator-error' : undefined}
                  onBlur={() => markTouched('invigilator')}
                  onChange={(e) => setNewReport((curr) => ({ ...curr, invigilator: e.target.value }))}
                />
              )}
              {showFieldError('invigilator') && (
                <span id="umc-invigilator-error" className="form-error-text">{formErrors.invigilator}</span>
              )}
            </label>
          </div>

          {selectedStudentInfo && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '0.65rem',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: 8,
                padding: '0.65rem 0.85rem',
                fontSize: '0.82rem',
              }}
            >
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--itms-text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                  Batch &amp; Program
                </div>
                <div style={{ fontWeight: 700, color: 'var(--iiui-navy)', marginTop: 2 }}>
                  {selectedStudentInfo.batchLabel || '—'}
                  {selectedStudentInfo.isBack && (
                    <span
                      style={{
                        marginLeft: 6,
                        fontSize: '0.68rem',
                        background: '#fef3c7',
                        color: '#92400e',
                        padding: '1px 5px',
                        borderRadius: 4,
                      }}
                    >
                      Repeater
                    </span>
                  )}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--itms-text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                  Section
                </div>
                <div style={{ fontWeight: 700, color: '#0f172a', marginTop: 2 }}>
                  {selectedStudentInfo.sectionLabel || '—'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--itms-text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                  Course Instructor
                </div>
                <div style={{ fontWeight: 700, color: '#0f172a', marginTop: 2 }}>
                  {selectedStudentInfo.courseInstructor || '—'}
                </div>
              </div>
            </div>
          )}

          <label className="form-label">
            Incident Description &amp; Material Recovered
            <textarea
              className="form-control"
              rows={3}
              placeholder="Describe what occurred, unauthorized material seized (mobile phone, cheat sheet), and desk location..."
              value={newReport.details}
              onChange={(e) => setNewReport({ ...newReport, details: e.target.value })}
            />
          </label>

          {/* Evidence Photos */}
          <div>
            <label className="form-label">
              Physical Evidence Photos <span style={{ color: 'var(--itms-danger)' }}>*</span>
            </label>
            <input
              type="file"
              className="form-control"
              accept="image/*"
              multiple
              onChange={handlePhotoSelect}
            />
            {photos.length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {photos.map((src, i) => (
                  <div key={i} style={{ position: 'relative' }}>
                    <img
                      src={src}
                      alt={`Evidence ${i + 1}`}
                      title="Click to view full evidence"
                      onClick={() => setEvidenceViewer({ images: photos, index: i })}
                      style={{
                        width: 84,
                        height: 64,
                        objectFit: 'contain',
                        background: '#f8fafc',
                        borderRadius: 4,
                        border: '1px solid #cbd5e1',
                        cursor: 'zoom-in',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => handleRemovePhoto(i)}
                      style={{
                        position: 'absolute',
                        top: -5,
                        right: -5,
                        background: '#ef4444',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '50%',
                        width: 18,
                        height: 18,
                        fontSize: 11,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      &times;
                    </button>
                  </div>
                ))}
              </div>
            )}
            {submitAttempted && formErrors.evidence && (
              <span className="form-error-text">{formErrors.evidence}</span>
            )}
          </div>

          {/* Digital Signature */}
          <div>
            <div className="form-label" style={{ fontWeight: 600 }}>
              Invigilator Digital Signature <span style={{ color: 'var(--itms-danger)' }}>*</span>
            </div>
            <div style={{ position: 'relative', display: 'inline-block', width: '100%' }}>
              <canvas
                ref={canvasRef}
                width={550}
                height={120}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                style={{
                  width: '100%',
                  height: 120,
                  border: '1.5px dashed var(--itms-border-strong)',
                  borderRadius: 6,
                  touchAction: 'none',
                  background: '#ffffff',
                  cursor: 'crosshair',
                }}
              />
              {!newReport.signature_data && (
                <div
                  style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    color: '#94a3b8',
                    pointerEvents: 'none',
                    fontSize: '0.84rem',
                  }}
                >
                  Sign here using mouse or touch
                </div>
              )}
            </div>
            <div style={{ marginTop: 4 }}>
              <button
                type="button"
                className="btn btn--sm btn--outline"
                onClick={clearSignature}
                style={{ fontSize: '0.76rem' }}
              >
                Clear Signature
              </button>
            </div>
            {submitAttempted && formErrors.signature_data && (
              <span className="form-error-text">{formErrors.signature_data}</span>
            )}
          </div>
        </form>
      </Modal>

      {/* Record Statements / Review Modal */}
      <Modal
        isOpen={Boolean(actionCase)}
        title={actionCase?.step === 'statement' ? 'Record Statements' : 'Instructor Review'}
        onClose={() => setActionCase(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setActionCase(null)}
              disabled={isAdvancing}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                if (actionCase.step === 'statement') {
                  handleAdvanceStatus(actionCase.report, 'statement_recorded', {
                    student_statement: actionFields.student_statement,
                    invigilator_remarks: actionFields.invigilator_remarks,
                  });
                } else {
                  handleAdvanceStatus(actionCase.report, 'instructor_reviewed', {
                    instructor_comments: actionFields.instructor_comments,
                  });
                }
              }}
              disabled={isAdvancing}
            >
              {isAdvancing ? 'Saving...' : 'Save & Advance Workflow'}
            </button>
          </>
        }
      >
        {actionCase && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div style={{ background: '#f8fafc', padding: '0.65rem 0.85rem', borderRadius: 6, border: '1px solid #e2e8f0', fontSize: '0.82rem' }}>
              <strong>Case #{actionCase.report.id} &bull; {actionCase.report.roll_no}</strong>
              <div style={{ color: 'var(--itms-text-muted)', marginTop: 2 }}>
                {actionCase.report.course_code} &bull; Room {actionCase.report.room_id}
              </div>
            </div>

            {actionCase.step === 'statement' ? (
              <>
                <label className="form-label">
                  Student Examinee Statement
                  <textarea
                    className="form-control"
                    rows={3}
                    placeholder="Enter verbatim student explanation or response..."
                    value={actionFields.student_statement}
                    onChange={(e) => setActionFields({ ...actionFields, student_statement: e.target.value })}
                  />
                </label>
                <label className="form-label">
                  Invigilator Remarks
                  <textarea
                    className="form-control"
                    rows={2}
                    placeholder="Invigilator observation or additional remarks..."
                    value={actionFields.invigilator_remarks}
                    onChange={(e) => setActionFields({ ...actionFields, invigilator_remarks: e.target.value })}
                  />
                </label>
              </>
            ) : (
              <label className="form-label">
                Course Instructor Review Comments
                <textarea
                  className="form-control"
                  rows={3}
                  placeholder="Enter instructor findings and recommendation for the ECR committee..."
                  value={actionFields.instructor_comments}
                  onChange={(e) => setActionFields({ ...actionFields, instructor_comments: e.target.value })}
                />
              </label>
            )}
          </div>
        )}
      </Modal>

      {/* View Full Case Dossier Modal */}
      <Modal
        isOpen={Boolean(viewCase)}
        title={`UMC Case Dossier #${viewCase?.id}`}
        onClose={() => setViewCase(null)}
        footer={
          <button type="button" className="btn btn--outline" onClick={() => setViewCase(null)}>
            Close
          </button>
        }
      >
        {viewCase && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', fontSize: '0.85rem', minWidth: 0 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.5rem' }}>
              <div style={{ overflowWrap: 'anywhere' }}>
                <strong>Student:</strong>{' '}
                {getStudentName(viewCase.roll_no)
                  ? `${viewCase.roll_no} \u2014 ${getStudentName(viewCase.roll_no)}`
                  : viewCase.roll_no}
              </div>
              <div style={{ overflowWrap: 'anywhere' }}>
                <strong>Course:</strong>{' '}
                {getCourseTitle(viewCase.course_code)
                  ? `${viewCase.course_code} \u2014 ${getCourseTitle(viewCase.course_code)}`
                  : viewCase.course_code}
              </div>
              <div><strong>Exam Slot:</strong> {formatSlotLabel(viewCase.slot_id)}</div>
              <div><strong>Room:</strong> {getRoomName(viewCase.room_id)}</div>
              <div>
                <strong>Batch &amp; Section:</strong>{' '}
                {(() => {
                  const meta = getStudentMeta(viewCase.roll_no, viewCase.slot_id, viewCase.course_code);
                  return [meta?.batchLabel, meta?.sectionLabel].filter(Boolean).join(' · ') || '—';
                })()}
              </div>
              <div>
                <strong>Course Instructor:</strong>{' '}
                {getStudentMeta(viewCase.roll_no, viewCase.slot_id, viewCase.course_code)?.courseInstructor || '—'}
              </div>
              <div><strong>Reporting Invigilator:</strong> {viewCase.invigilator || '—'}</div>
              <div><strong>Status:</strong> {viewCase.status}</div>
            </div>

            {[
              { label: 'Allegation / Incident Details', value: viewCase.details || '—', always: true },
              { label: 'Student Statement', value: viewCase.student_statement },
              { label: 'Invigilator Remarks', value: viewCase.invigilator_remarks },
              { label: 'Instructor Review Comments', value: viewCase.instructor_comments },
            ]
              .filter((sec) => sec.always || sec.value)
              .map((sec) => (
                <div key={sec.label} style={{ minWidth: 0 }}>
                  <strong>{sec.label}:</strong>
                  <div style={DETAIL_BLOCK_STYLE}>{sec.value}</div>
                </div>
              ))}

            {viewCase.evidence && viewCase.evidence.length > 0 && (
              <div>
                <strong>Physical Evidence Photos:</strong>
                <div style={{ fontSize: '0.74rem', color: 'var(--itms-text-muted)', marginTop: 2 }}>
                  Click any photo to view full size
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                  {viewCase.evidence.map((img, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setEvidenceViewer({ images: viewCase.evidence, index: i })}
                      title="Click to view full evidence"
                      style={{
                        padding: 3,
                        background: '#f8fafc',
                        border: '1px solid #cbd5e1',
                        borderRadius: 6,
                        cursor: 'zoom-in',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <img
                        src={img}
                        alt={`Evidence ${i + 1}`}
                        style={{ width: 132, height: 96, objectFit: 'contain', borderRadius: 4, display: 'block' }}
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {viewCase.signature_data && (
              <div>
                <strong>Invigilator Digital Signature:</strong>
                <div style={{ marginTop: 4 }}>
                  <img
                    src={viewCase.signature_data}
                    alt="Signature"
                    style={{ maxHeight: 60, border: '1px solid #e2e8f0', borderRadius: 4, background: '#fff', padding: 4 }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Full-View Evidence Lightbox */}
      {evidenceViewer && evidenceViewer.images?.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setEvidenceViewer(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.9)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1.25rem',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: 'min(92vw, 1100px)',
              color: '#f8fafc',
              marginBottom: '0.75rem',
            }}
          >
            <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>
              Evidence Photo {evidenceViewer.index + 1} of {evidenceViewer.images.length}
            </span>
            <button
              type="button"
              onClick={() => setEvidenceViewer(null)}
              style={{
                background: 'rgba(255,255,255,0.14)',
                color: '#ffffff',
                border: '1px solid rgba(255,255,255,0.28)',
                borderRadius: 6,
                padding: '4px 12px',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: '0.84rem',
              }}
            >
              Close &times;
            </button>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.75rem',
              maxWidth: '94vw',
              maxHeight: '84vh',
            }}
          >
            {evidenceViewer.images.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setEvidenceViewer((curr) => (curr ? {
                    ...curr,
                    index: (curr.index - 1 + curr.images.length) % curr.images.length,
                  } : null))
                }
                aria-label="Previous evidence photo"
                style={{
                  background: 'rgba(255,255,255,0.16)',
                  color: '#ffffff',
                  border: '1px solid rgba(255,255,255,0.3)',
                  borderRadius: '9999px',
                  width: 40,
                  height: 40,
                  cursor: 'pointer',
                  fontSize: '1.2rem',
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                &#8249;
              </button>
            )}

            <img
              src={evidenceViewer.images[evidenceViewer.index]}
              alt={`Evidence ${evidenceViewer.index + 1}`}
              style={{
                maxWidth: '86vw',
                maxHeight: '82vh',
                objectFit: 'contain',
                borderRadius: 8,
                background: '#ffffff',
                boxShadow: '0 20px 50px rgba(0, 0, 0, 0.5)',
              }}
            />

            {evidenceViewer.images.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setEvidenceViewer((curr) => (curr ? {
                    ...curr,
                    index: (curr.index + 1) % curr.images.length,
                  } : null))
                }
                aria-label="Next evidence photo"
                style={{
                  background: 'rgba(255,255,255,0.16)',
                  color: '#ffffff',
                  border: '1px solid rgba(255,255,255,0.3)',
                  borderRadius: '9999px',
                  width: 40,
                  height: 40,
                  cursor: 'pointer',
                  fontSize: '1.2rem',
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                &#8250;
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
