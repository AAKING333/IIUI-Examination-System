import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ToastContainer, toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { extractErrorMessage } from './services/apiClient.js';
import AdminTopbar from './components/AdminTopbar.jsx';
import AdminSidebar from './components/AdminSidebar.jsx';
import Modal from './components/Modal.jsx';
import Dashboard from './pages/Dashboard.jsx';
import RoomsManagement from './pages/RoomsManagement.jsx';
import CoursesManagement from './pages/CoursesManagement.jsx';
import TeachersManagement from './pages/TeachersManagement.jsx';
import StudentsManagement from './pages/StudentsManagement.jsx';
import InstructorAssignmentsPage from './pages/InstructorAssignmentsPage.jsx';
import TimeSlotsManagement from './pages/TimeSlotsManagement.jsx';
import DatesheetPage from './pages/DatesheetPage.jsx';
import SeatingPlanPage from './pages/SeatingPlanPage.jsx';
import RollSlipPage from './pages/RollSlipPage.jsx';
import StudentVerificationPage from './pages/StudentVerificationPage.jsx';
import InvigilatorsPage from './pages/InvigilatorsPage.jsx';
import UMCPage from './pages/UMCPage.jsx';
import { CalendarIcon, ChevronLeftIcon, SearchIcon } from './components/icons.jsx';
import './styles/tokens.css';
import './styles/dashboard.css';
import './styles/admin.css';
import './styles/dashboard-v2.css';

// Views reachable from the dashboard that offer a way back to it.
const DASHBOARD_DRILL_VIEWS = [
  'slots',
  'rooms',
  'teachers',
  'students',
  'datesheet',
  'verification',
  'seating',
  'invigilators',
  'invigilation',
  'operations',
  'reports',
];

export default function App() {
  const [currentView, setCurrentView] = useState('dashboard');
  const contentRef = useRef(null);
  const [invigilatorSubView, setInvigilatorSubView] = useState('assignments');
  const [invigilatorIssueStats, setInvigilatorIssueStats] = useState({ total: 0, errors: 0 });
  const [isNavExpanded, setIsNavExpanded] = useState(true);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);

  // Core Data
  const [health, setHealth] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [courses, setCourses] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [instructorAssignments, setInstructorAssignments] = useState([]);
  const [students, setStudents] = useState([]);
  const [slots, setSlots] = useState([]);
  const [datesheet, setDatesheet] = useState({ datesheet: [], unplaced: [] });

  // UI state
  const [isGenerating, setIsGenerating] = useState(false);
  const [planState, setPlanState] = useState({ running: false, stage: '', lastRun: null });
  const [isResetting, setIsResetting] = useState(false);
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);
  const [unplacedModalData, setUnplacedModalData] = useState(null);
  const [generationError, setGenerationError] = useState(null);
  const [openSlotsGeneratorSignal, setOpenSlotsGeneratorSignal] = useState(0);

  const showBanner = useCallback((message, type = 'info', options = {}) => {
    const toastType = type === 'danger' ? 'error' : type;
    const toastFn = typeof toast[toastType] === 'function' ? toast[toastType] : toast.info;
    const defaultOptions = toastType === 'error' ? { autoClose: 10000, closeOnClick: true, pauseOnHover: true } : { autoClose: 5000 };
    toastFn(message, { ...defaultOptions, ...options });
  }, []);

  // Load all foundational records
  const loadInitialData = useCallback(async () => {
    try {
      const [hRes, rRes, cRes, sRes, slotRes, dRes, iaRes, tRes] = await Promise.all([
        fetch('/api/health').then((r) => (r.ok ? r.json() : null)),
        fetch('/api/rooms').then((r) => (r.ok ? r.json() : [])),
        fetch('/api/courses').then((r) => (r.ok ? r.json() : [])),
        fetch('/api/students').then((r) => (r.ok ? r.json() : [])),
        fetch('/api/time-slots').then((r) => (r.ok ? r.json() : [])),
        fetch('/api/datesheet').then((r) => (r.ok ? r.json() : { datesheet: [], unplaced: [] })),
        fetch('/api/instructor-assignments').then((r) => (r.ok ? r.json() : [])),
        fetch('/api/teachers').then((r) => (r.ok ? r.json() : [])),
      ]);

      setHealth(hRes);
      setRooms(rRes);
      setCourses(cRes);
      setStudents(sRes);
      setSlots(slotRes);
      setDatesheet(dRes);
      setInstructorAssignments(iaRes);
      setTeachers(tRes);
    } catch (err) {
      showBanner(`System notice: Could not connect to API server (${err.message})`, 'danger');
    }
  }, [showBanner]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const refreshDatesheet = useCallback(async () => {
    try {
      const res = await fetch('/api/datesheet');
      if (res.ok) setDatesheet(await res.json());
    } catch {
      // keep existing datesheet state if refresh fails
    }
  }, []);

  useEffect(() => {
    if (!isMobileNavOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setIsMobileNavOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMobileNavOpen]);

  // Each view starts at the top of the content pane
  useEffect(() => {
    window.scrollTo(0, 0);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [currentView]);

  // Generate Datesheet
  const handleGenerateDatesheet = async (scope = 'both') => {
    if (!slots || slots.length === 0) {
      showBanner('Validation Error: Cannot generate datesheet: No time slots defined. Please configure time slots first.', 'danger');
      return;
    }
    if (!courses || courses.length === 0) {
      showBanner('Validation Error: Cannot generate datesheet: No courses defined in the academic catalog.', 'danger');
      return;
    }
    if (!rooms || rooms.length === 0) {
      showBanner('Validation Error: Cannot generate datesheet: No examination rooms configured.', 'danger');
      return;
    }
    if (!students || students.length === 0) {
      showBanner('Validation Error: Cannot generate datesheet: No students registered in the system.', 'danger');
      return;
    }

    setIsGenerating(true);
    try {
      const res = await fetch(`/api/datesheet/generate?scope=${encodeURIComponent(scope)}`, { method: 'POST' });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const errDetail = errJson.detail;
        const unplacedList = (errDetail && typeof errDetail === 'object' && Array.isArray(errDetail.unplaced))
          ? errDetail.unplaced
          : null;
        const rawMsg = extractErrorMessage(errJson, 'Datesheet generation failed.');
        const cleanMsg = rawMsg
          .replace(/^Datesheet generation error:\s*/i, '')
          .replace(/^Critical Error:\s*/i, '');

        if (unplacedList && unplacedList.length > 0) {
          const errPayload = {
            message: cleanMsg,
            unplaced: unplacedList,
            daysCount: errDetail?.exam_days || slots?.length || 7,
          };
          setGenerationError(errPayload);

          const count = unplacedList.length;
          showBanner(
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontWeight: 600, fontSize: '0.88rem', lineHeight: 1.4 }}>
                {cleanMsg}
              </div>
              <div>
                <button
                  type="button"
                  style={{
                    background: '#dc2626',
                    color: '#ffffff',
                    border: '1px solid rgba(255,255,255,0.4)',
                    borderRadius: '5px',
                    padding: '5px 12px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.15)',
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setUnplacedModalData(errPayload);
                  }}
                >
                  <SearchIcon size={13} /> View Unscheduled Details ({count} course{count === 1 ? '' : 's'})
                </button>
              </div>
            </div>,
            'danger',
            { autoClose: 25000, closeOnClick: false }
          );
          return;
        }

        throw new Error(cleanMsg);
      }
      const data = await res.json();
      setDatesheet(data);
      setGenerationError(null);
      const scopeLabel = scope === 'lab' ? 'Lab datesheet' : scope === 'theory' ? 'Theory datesheet' : 'Datesheet';
      showBanner(
        data.unplaced?.length
          ? `${scopeLabel} generated with ${data.unplaced.length} unplaced course(s). Check diagnostic warnings.`
          : `${scopeLabel} successfully generated: all ${data.datesheet?.length || 0} examination papers placed!`,
        data.unplaced?.length ? 'warning' : 'success'
      );
      loadInitialData();
    } catch (err) {
      const rawMsg = err.message || 'Datesheet generation failed.';
      const cleanMsg = rawMsg
        .replace(/^Datesheet generation error:\s*/i, '')
        .replace(/^Critical Error:\s*/i, '');
      showBanner(cleanMsg, 'danger');
    } finally {
      setIsGenerating(false);
    }
  };

  // Reset to seed data
  const handleRequestReset = () => {
    setIsResetConfirmOpen(true);
  };

  const executeResetData = async () => {
    setIsResetting(true);
    try {
      const res = await fetch('/api/reset-data', { method: 'POST' });
      if (!res.ok) throw new Error(await res.text());
      await loadInitialData();
      showBanner('Database successfully reset to initial factory seed data.', 'success');
      setIsResetConfirmOpen(false);
    } catch (err) {
      showBanner(`Reset failed: ${err.message}`, 'danger');
    } finally {
      setIsResetting(false);
    }
  };

  const handleImportDatesheetExcel = async (file) => {
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/datesheet/import.xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          content_base64: base64,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractErrorMessage(payload, 'Excel import failed.'));
      }
      setDatesheet(payload);
      setGenerationError(null);
      await loadInitialData();
      showBanner(
        `Datesheet imported from "${file.name}": ${payload.datesheet?.length || 0} examination entries published (Version ${payload.version || '1.0'}).`,
        'success'
      );
    } catch (err) {
      showBanner(`Excel import error: ${err.message}`, 'danger');
    }
  };

  return (
    <div className="itms-portal-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <AdminTopbar
        health={health}
        mobileNavOpen={isMobileNavOpen}
        onMenuClick={() => setIsMobileNavOpen((open) => !open)}
      />

      <ToastContainer
        position="top-right"
        autoClose={3500}
        hideProgressBar={false}
        newestOnTop
        closeOnClick
        rtl={false}
        pauseOnFocusLoss
        draggable
        pauseOnHover
        theme="light"
        icon={({ type }) => {
          if (type === 'success') {
            return (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" fill="#16a34a" />
                <path
                  d="M8 12.5l2.8 2.8 5.7-5.8"
                  stroke="#ffffff"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            );
          }
          if (type === 'error') {
            return (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" fill="#dc2626" />
                <path
                  d="M8.5 8.5l7 7M15.5 8.5l-7 7"
                  stroke="#ffffff"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            );
          }
          if (type === 'info') {
            return (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" fill="#2563eb" />
                <path
                  d="M12 7.5v6M12 16.5v.5"
                  stroke="#ffffff"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
            );
          }
          if (type === 'warning') {
            return (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" fill="#d97706" />
                <path
                  d="M12 7.5v6M12 16.5v.5"
                  stroke="#ffffff"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
            );
          }
          return null;
        }}
      />

      <div className="itms-portal-body">
        {isMobileNavOpen && (
          <div
            className="itms-sidebar-backdrop"
            role="presentation"
            onClick={() => setIsMobileNavOpen(false)}
          />
        )}

        <AdminSidebar
          active={currentView}
          activeSubView={invigilatorSubView}
          invigilatorIssueStats={invigilatorIssueStats}
          onNavigate={(viewId, subViewId = null) => {
            setCurrentView(viewId);
            if (subViewId) setInvigilatorSubView(subViewId);
            setIsMobileNavOpen(false);
          }}
          expanded={isNavExpanded}
          onToggle={() => setIsNavExpanded((prev) => !prev)}
          mobileOpen={isMobileNavOpen}
        />

        <main id="main-content" tabIndex={-1} ref={contentRef} className="itms-portal-content">
          {DASHBOARD_DRILL_VIEWS.includes(currentView) && (
            <nav className="itms-backbar" aria-label="Page origin">
              <button
                type="button"
                className="itms-backbar__btn"
                onClick={() => setCurrentView('dashboard')}
              >
                <ChevronLeftIcon size={15} aria-hidden="true" />
                Dashboard
              </button>
            </nav>
          )}

          {currentView === 'dashboard' && (
            <Dashboard
              rooms={rooms}
              courses={courses}
              students={students}
              teachers={teachers}
              instructorAssignments={instructorAssignments}
              slots={slots}
              datesheet={datesheet}
              onRefresh={loadInitialData}
              showBanner={showBanner}
              onNavigate={setCurrentView}
              onOpenSlots={() => {
                setCurrentView('slots');
                setOpenSlotsGeneratorSignal((n) => n + 1);
              }}
              onShowUnplaced={(payload) => setUnplacedModalData(payload)}
              planState={planState}
              setPlanState={setPlanState}
            />
          )}

          {currentView === 'slots' && (
            <TimeSlotsManagement
              slots={slots}
              onRefresh={loadInitialData}
              showBanner={showBanner}
              openGeneratorSignal={openSlotsGeneratorSignal}
              onReturnToDashboard={() => setCurrentView('dashboard')}
            />
          )}

          {currentView === 'rooms' && (
            <RoomsManagement
              rooms={rooms}
              onRefresh={loadInitialData}
              showBanner={showBanner}
            />
          )}

          {currentView === 'courses' && (
            <CoursesManagement
              courses={courses}
              onRefresh={loadInitialData}
              showBanner={showBanner}
            />
          )}

          {currentView === 'teachers' && (
            <TeachersManagement
              teachers={teachers}
              onRefresh={loadInitialData}
              showBanner={showBanner}
            />
          )}

          {currentView === 'instructors' && (
            <InstructorAssignmentsPage
              assignments={instructorAssignments}
              courses={courses}
              teachers={teachers}
              onRefresh={loadInitialData}
              showBanner={showBanner}
            />
          )}

          {currentView === 'students' && (
            <StudentsManagement
              students={students}
              courses={courses}
              onRefresh={loadInitialData}
              showBanner={showBanner}
            />
          )}

          {(currentView === 'datesheet' || currentView === 'verification') && (
            <DatesheetPage
              datesheet={datesheet}
              onGenerate={handleGenerateDatesheet}
              onImportExcel={handleImportDatesheetExcel}
              onDatesheetRefresh={refreshDatesheet}
              isGenerating={isGenerating || planState.running}
              coursesCount={courses.length}
              studentsCount={students.length}
              roomsCount={rooms.length}
              generationError={generationError}
              onOpenUnplacedDetails={(payload) => setUnplacedModalData(payload)}
            />
          )}

          {currentView === 'seating' && (
            <SeatingPlanPage
              slots={slots}
              datesheet={datesheet}
              courses={courses}
              students={students}
              rooms={rooms}
              planGenerating={planState.running}
            />
          )}

          {(currentView === 'invigilators' || currentView === 'invigilation' || currentView === 'operations' || currentView === 'reports') && (
            <InvigilatorsPage
              slots={slots}
              rooms={rooms}
              students={students}
              datesheet={datesheet}
              showBanner={showBanner}
              activeView={invigilatorSubView}
              onChangeView={setInvigilatorSubView}
              onIssuesSummaryChange={setInvigilatorIssueStats}
            />
          )}

          {currentView === 'umc' && (
            <UMCPage
              slots={slots}
              rooms={rooms}
              courses={courses}
              students={students}
              datesheet={datesheet}
              showBanner={showBanner}
            />
          )}

          {currentView === 'rollslip' && (
            <RollSlipPage
              showBanner={showBanner}
            />
          )}
        </main>
      </div>

      {/* Database Reset Confirmation Modal */}
      <Modal
        isOpen={isResetConfirmOpen}
        title="Confirm Database Reset"
        onClose={() => setIsResetConfirmOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setIsResetConfirmOpen(false)}
              disabled={isResetting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={executeResetData}
              disabled={isResetting}
            >
              {isResetting ? 'Resetting...' : 'Yes, Reset Database'}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--itms-text)' }}>
          Reset database to default seed state?
        </p>
        <p style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: 'var(--itms-danger)' }}>
          Any custom entries or adjustments will be erased and restored to factory seed defaults.
        </p>
      </Modal>

      {/* Unscheduled Course Diagnostic & Details Modal */}
      <Modal
        isOpen={Boolean(unplacedModalData)}
        title="Unscheduled Course Diagnostic & Details"
        onClose={() => setUnplacedModalData(null)}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                setUnplacedModalData(null);
                setCurrentView('slots');
                setOpenSlotsGeneratorSignal((n) => n + 1);
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
            >
              <CalendarIcon size={15} /> Go to Exam Slots (+ Add More Dates)
            </button>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setUnplacedModalData(null)}
            >
              Close
            </button>
          </div>
        }
      >
        {unplacedModalData && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '8px',
                padding: '0.85rem 1rem',
                color: '#991b1b',
                fontSize: '0.86rem',
                lineHeight: 1.5,
              }}
            >
              <strong>Constraint Notice:</strong> {unplacedModalData.message}
            </div>

            <div>
              <h4 style={{ margin: '0 0 0.6rem', fontSize: '0.95rem', color: 'var(--iiui-navy)' }}>
                Unscheduled Course{unplacedModalData.unplaced.length === 1 ? '' : 's'} ({unplacedModalData.unplaced.length}):
              </h4>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                {unplacedModalData.unplaced.map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px',
                      padding: '0.85rem 1rem',
                      background: '#ffffff',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span className="badge badge--danger" style={{ fontSize: '0.85rem', fontWeight: 700 }}>
                          {item.course_code}
                        </span>
                        <strong style={{ fontSize: '0.95rem', color: '#0f172a' }}>
                          {item.course_title}
                        </strong>
                      </div>
                      <span className="badge badge--info" style={{ fontWeight: 600 }}>
                        {item.students} Enrolled Student{item.students === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div style={{ margin: '0.5rem 0', fontSize: '0.82rem', color: '#475569', lineHeight: 1.4 }}>
                      <strong style={{ color: '#0f172a' }}>Constraint Conflict:</strong> {item.reason}
                    </div>

                    {item.cohort_labels && item.cohort_labels.length > 0 && (
                      <div style={{ marginTop: '0.6rem' }}>
                        <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                          Affected Batches &amp; Sections:
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {item.cohort_labels.map((cLabel, cIdx) => (
                            <span
                              key={cIdx}
                              style={{
                                background: '#f1f5f9',
                                border: '1px solid #cbd5e1',
                                borderRadius: '4px',
                                padding: '2px 8px',
                                fontSize: '0.75rem',
                                color: '#334155',
                                fontWeight: 500,
                              }}
                            >
                              {cLabel}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '8px',
                padding: '0.85rem 1rem',
                fontSize: '0.82rem',
                color: '#475569',
              }}
            >
              <strong style={{ color: '#0f172a' }}>Recommended Solution:</strong>
              <p style={{ margin: '4px 0 0', lineHeight: 1.4 }}>
                1. Click <strong>"Go to Exam Slots"</strong> to add more exam dates (e.g. Day 8 or 9) to provide conflict-free examination hours.
                <br />
                2. Or verify your daily sessions configuration (up to 4 sessions daily) to increase placement capacity.
              </p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
