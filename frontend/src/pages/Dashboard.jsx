import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Modal from '../components/Modal.jsx';
import { extractErrorMessage } from '../services/apiClient.js';
import {
  BookIcon,
  CalendarClockIcon,
  CalendarIcon,
  ChevronRightIcon,
  DoorIcon,
  GraduationIcon,
  ShieldIcon,
  UsersIcon,
} from '../components/icons.jsx';

const STATUS = {
  ready: { label: 'Ready', icon: 'check', tip: 'Inputs available — this step is ready.' },
  warn: { label: 'Needs input', icon: 'warn', tip: 'Some inputs are missing — open this step to complete it.' },
  blocked: { label: 'Blocked', icon: 'blocked', tip: 'Blocked — resolve the steps above first.' },
  loading: { label: 'Checking', icon: 'clock', tip: 'Reading the current duty roster…' },
};

function StatusIcon({ name }) {
  if (name === 'check') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.4 8.4 6.6 11.6 12.6 4.6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (name === 'warn') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 2.1 14.4 13.3H1.6Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M8 6.2v3.1M8 11.6v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === 'blocked') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="m4.3 4.3 7.4 7.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === 'lock') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <rect x="3.4" y="7.1" width="9.2" height="6.6" rx="1.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M5.7 7.1V5.3a2.3 2.3 0 0 1 4.6 0v1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    );
  }
  if (name === 'clock') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 4.9V8l2 1.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === 'shield') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 1.8 13.4 3.6v4.1c0 3.2-2.2 5.4-5.4 6.5-3.2-1.1-5.4-3.3-5.4-6.5V3.6Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="m5.6 7.8 1.6 1.6 3.2-3.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (name === 'info') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 7.2v3.4M8 4.9v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === 'refresh') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M13.4 2.6v3.1h-3.1" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return null;
}

const stepStatus = (state) => {
  const meta = STATUS[state] || STATUS.warn;
  return (
    <span className={`dashx__pill dashx__pill--${state}`}>
      <StatusIcon name={meta.icon} />
      {meta.label}
    </span>
  );
};

const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`;

const STEP_ICONS = {
  data: GraduationIcon,
  slots: CalendarClockIcon,
  datesheet: CalendarIcon,
  seating: DoorIcon,
  invig: UsersIcon,
};

export default function Dashboard({
  rooms = [],
  courses = [],
  students = [],
  teachers = [],
  instructorAssignments = [],
  slots = [],
  datesheet = { datesheet: [], unplaced: [] },
  onRefresh,
  showBanner,
  onNavigate,
  onOpenSlots,
  onShowUnplaced,
  planState = { running: false, stage: '', lastRun: null },
  setPlanState,
}) {
  const [roster, setRoster] = useState(null);
  const [runError, setRunError] = useState('');
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [generateScope, setGenerateScope] = useState('both');

  const isRunning = Boolean(planState?.running);
  const activeStage = planState?.stage || '';
  const lastRun = planState?.lastRun || null;

  const updatePlanState = useCallback(
    (patch) => {
      setPlanState?.((current) => ({ ...current, ...patch }));
    },
    [setPlanState]
  );

  const loadRoster = useCallback(async () => {
    try {
      const res = await fetch('/api/invigilation/roster');
      if (!res.ok) return null;
      const data = await res.json();
      setRoster(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    loadRoster();
  }, [loadRoster]);

  const activeTeachers = useMemo(
    () => teachers.filter((teacher) => teacher?.is_active !== false && teacher?.is_active !== 0),
    [teachers]
  );
  const papers = datesheet?.datesheet?.length || 0;
  const examDays = useMemo(
    () => new Set((datesheet?.datesheet || []).map((entry) => entry.date).filter(Boolean)).size,
    [datesheet]
  );
  const slotDays = useMemo(() => new Set(slots.map((slot) => slot.date).filter(Boolean)).size, [slots]);
  const duties = roster?.duties?.length || 0;
  const roomsWithoutCapacity = useMemo(
    () => rooms.filter((room) => Number(room.capacity || 0) <= 0),
    [rooms]
  );
  const totalSeats = useMemo(
    () => rooms.reduce((sum, room) => sum + (Number(room.capacity) || 0), 0),
    [rooms]
  );

  const dataReady = courses.length > 0 && students.length > 0 && instructorAssignments.length > 0;
  const slotsReady = slots.length > 0;
  const datesheetInputsReady = slotsReady && courses.length > 0 && students.length > 0 && rooms.length > 0;

  const missingData = useMemo(() => {
    const missing = [];
    if (!courses.length) missing.push('courses');
    if (!students.length) missing.push('students');
    if (!instructorAssignments.length) missing.push('course allocations');
    return missing;
  }, [courses.length, students.length, instructorAssignments.length]);

  const dependencyNote = !slotsReady
    ? 'Waiting on time slots.'
    : !rooms.length
      ? 'Waiting on examination rooms.'
      : !courses.length || !students.length
        ? 'Waiting on academic data.'
        : '';

  const steps = useMemo(() => {
    const dataMeta = dataReady
      ? `<b>${courses.length}</b> courses · <b>${students.length}</b> students · <b>${instructorAssignments.length}</b> allocations`
      : `Missing ${missingData.join(', ')}.`;

    const slotsMeta = slotsReady
      ? `<b>${slots.length}</b> slots across <b>${slotDays}</b> exam days`
      : 'No exam slots configured for this term.';

    const datesheetMeta = !datesheetInputsReady
      ? dependencyNote
      : papers
        ? `<b>${papers}</b> papers · <b>${examDays}</b> exam days`
        : 'Not generated yet · created in this run.';

    const seatingMeta = !datesheetInputsReady
      ? dependencyNote
      : roomsWithoutCapacity.length
        ? `<b>${roomsWithoutCapacity.length}</b> rooms have no seat capacity set.`
        : `<b>${rooms.length}</b> halls · <b>${totalSeats}</b> seats available`;

    const facultyMeta = !datesheetInputsReady
      ? dependencyNote
      : roster === null
        ? 'Reading the current duty roster…'
        : duties
          ? `<b>${duties}</b> duties currently assigned${activeTeachers.length ? ` · <b>${activeTeachers.length}</b> faculty` : ''}`
          : activeTeachers.length
            ? `<b>${activeTeachers.length}</b> faculty ready · duties are created with the datesheet`
            : 'No active faculty available for invigilation.';

    return [
      {
        id: 'data',
        name: 'Academic Data',
        state: dataReady ? 'ready' : 'warn',
        meta: dataMeta,
        action: { label: 'Review Data', view: 'students' },
        blocker: !dataReady && {
          title: 'Academic data',
          text: `Add the missing ${missingData.join(', ')} before generating.`,
          link: 'Open Students',
          view: 'students',
        },
      },
      {
        id: 'slots',
        name: 'Time Slots',
        state: slotsReady ? 'ready' : 'warn',
        meta: slotsMeta,
        action: slotsReady
          ? { label: 'Edit Slots', view: 'slots' }
          : { label: 'Open Exam Slots', openSlots: true },
        blocker: !slotsReady && {
          title: 'Time slots',
          text: 'Set a preset and exam dates for this term.',
          link: 'Open Exam Slots',
          openSlots: true,
        },
      },
      {
        id: 'datesheet',
        name: 'Datesheet',
        state: datesheetInputsReady ? 'ready' : 'blocked',
        meta: datesheetMeta,
        action: papers && datesheetInputsReady ? { label: 'Open Datesheet', view: 'datesheet' } : null,
        blockedLabel: dependencyNote ? 'Unlocks when dependencies are resolved' : 'Waiting on dependencies',
      },
      {
        id: 'seating',
        name: 'Seating Plan',
        state: !datesheetInputsReady ? 'blocked' : roomsWithoutCapacity.length ? 'warn' : 'ready',
        meta: seatingMeta,
        action:
          datesheetInputsReady && roomsWithoutCapacity.length
            ? { label: 'Add Capacity', view: 'rooms' }
            : datesheetInputsReady
              ? { label: 'Open Seating', view: 'seating' }
              : null,
        blocker:
          datesheetInputsReady && roomsWithoutCapacity.length
            ? {
                title: 'Seating plan',
                text: `${roomsWithoutCapacity.length} rooms still lack seat capacity.`,
                link: 'Open Rooms',
                view: 'rooms',
              }
            : null,
        blockedLabel: 'Unlocks after the datesheet is ready',
      },
      {
        id: 'invig',
        name: 'Invigilation',
        state: !datesheetInputsReady
          ? 'blocked'
          : roster === null
            ? 'loading'
            : activeTeachers.length || duties
              ? 'ready'
              : 'warn',
        meta: facultyMeta,
        action: { label: 'Review Roster', view: 'invigilators' },
        blocker:
          datesheetInputsReady && roster !== null && !activeTeachers.length && !duties
            ? {
                title: 'Invigilation',
                text: 'No active faculty are available for duty assignment.',
                link: 'Open Faculty',
                view: 'teachers',
              }
            : null,
        blockedLabel: 'Unlocks after the datesheet is ready',
      },
    ];
  }, [
    activeTeachers.length,
    courses.length,
    dataReady,
    datesheetInputsReady,
    dependencyNote,
    duties,
    examDays,
    instructorAssignments.length,
    missingData,
    papers,
    rooms.length,
    roomsWithoutCapacity.length,
    roster,
    slotDays,
    slots.length,
    slotsReady,
    students.length,
    totalSeats,
  ]);

  const blockers = steps.filter((step) => step.blocker);
  const readyCount = steps.filter((step) => step.state === 'ready').length;
  const allReady = readyCount === steps.length;
  const isChecking = datesheetInputsReady && roster === null;
  const hasPlan = Boolean(lastRun) || (papers > 0 && duties > 0);

  const overviewState = isRunning
    ? 'running'
    : hasPlan
      ? 'done'
      : allReady
        ? 'ready'
        : 'waiting';

  const overviewValue = isRunning
    ? 'Generating examination plan'
    : isChecking
      ? 'Checking readiness'
      : hasPlan
        ? 'Plan Generated'
        : allReady
          ? 'All 5 steps ready'
          : `${readyCount} of ${steps.length} steps ready`;

  const overviewHint = isRunning
    ? activeStage === 'invigilation'
      ? 'Building the invigilation roster…'
      : 'Scheduling papers and assigning rooms…'
    : isChecking
      ? 'Reading the current duty roster…'
      : hasPlan
        ? lastRun
          ? `${lastRun.papers} papers · ${lastRun.duties} duties · ${lastRun.at.toLocaleString('en-GB', {
              day: '2-digit',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}`
          : `${papers} papers · ${duties} duties`
        : allReady
          ? 'Dependencies resolved. Generation can start.'
          : `${blockers.length} ${blockers.length === 1 ? 'blocker' : 'blockers'} must be resolved first.`;

  const triggerAction = (action) => {
    if (!action || isRunning) return;
    if (action.openSlots) onOpenSlots?.();
    else if (action.view) onNavigate?.(action.view);
  };

  const runPlan = async () => {
    setIsConfirmOpen(false);
    setRunError('');
    updatePlanState({ running: true, stage: 'datesheet' });
    try {
      const res = await fetch(`/api/datesheet/generate?scope=${encodeURIComponent(generateScope)}`, { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const detail = body?.detail;
        if (detail && typeof detail === 'object' && Array.isArray(detail.unplaced)) {
          onShowUnplaced?.({
            message: detail.message || 'Some papers could not be placed in the current exam days.',
            unplaced: detail.unplaced,
            daysCount: detail.exam_days || slotDays,
          });
        }
        const message = extractErrorMessage(body, 'Plan generation failed.');
        setRunError(message);
        showBanner?.(message, 'danger');
        return;
      }

      const data = await res.json();
      updatePlanState({ stage: 'invigilation' });
      const rosterData = await loadRoster();
      const paperCount = data?.datesheet?.length || 0;
      const dayCount = new Set((data?.datesheet || []).map((entry) => entry.date).filter(Boolean)).size;
      const dutyCount = rosterData?.stats?.total_duties ?? rosterData?.duties?.length ?? 0;

      await onRefresh?.();
      updatePlanState({
        lastRun: {
          at: new Date(),
          papers: paperCount,
          days: dayCount,
          duties: dutyCount,
          halls: rooms.length,
          seats: totalSeats,
        },
      });
      showBanner?.(
        `Plan generated: ${paperCount} papers placed and ${dutyCount} invigilation duties assigned.`,
        'success'
      );
    } catch (err) {
      const message = err?.message || 'Plan generation failed.';
      setRunError(message);
      showBanner?.(message, 'danger');
    } finally {
      updatePlanState({ running: false, stage: '' });
    }
  };

  const requestRun = () => {
    if (!allReady || isRunning) return;
    setGenerateScope('both');
    setIsConfirmOpen(true);
  };

  const kpis = [
    {
      id: 'courses',
      label: 'Courses',
      value: courses.length,
      hint: 'In the academic catalog',
      icon: BookIcon,
      view: 'courses',
    },
    {
      id: 'students',
      label: 'Students',
      value: students.length,
      hint: 'Registered for this term',
      icon: UsersIcon,
      view: 'students',
    },
    {
      id: 'papers',
      label: 'Papers Placed',
      value: papers,
      hint: papers ? `${plural(examDays, 'exam day')} scheduled` : 'Datesheet not generated',
      icon: CalendarIcon,
      view: 'datesheet',
    },
    {
      id: 'duties',
      label: 'Invigilation Duties',
      value: roster === null ? '—' : duties,
      hint: roster === null
        ? 'Reading the duty roster…'
        : duties
          ? 'Assigned on the duty roster'
          : 'Assigned with the datesheet',
      icon: ShieldIcon,
      view: 'invigilators',
    },
  ];

  return (
    <div className="dashx">
      <header className="dashx__head">
        <h1 className="dashx__title">Examination Dashboard</h1>
        <p className="dashx__sub">
          Term status and readiness, with the whole plan generated from one place.
        </p>
      </header>

      {runError && (
        <div className="genpage__alert" role="alert">
          <StatusIcon name="blocked" />
          <div>
            <strong>Plan generation stopped.</strong> {runError}
          </div>
          <button type="button" className="genpage__link" onClick={onOpenSlots}>
            Open Exam Slots
          </button>
        </div>
      )}

      <section className="dashx__kpis" aria-label="Term totals">
        {kpis.map(({ id, label, value, hint, icon: Icon, view }) => (
          <button
            type="button"
            className="dashx__kpi"
            key={id}
            onClick={() => onNavigate?.(view)}
            title={`Open ${label}`}
          >
            <span className="dashx__kpiIcon">
              <Icon size={22} strokeWidth={1.7} aria-hidden="true" />
            </span>
            <span className="dashx__kpiBody">
              <span className="dashx__kpiLabel">{label}</span>
              <span className="dashx__kpiValue">{value}</span>
            </span>
            <ChevronRightIcon size={18} className="dashx__kpiChevron" aria-hidden="true" />
            <span className="dashx__kpiHint">{hint}</span>
          </button>
        ))}
      </section>

      <div className="dashx__grid">
        <div className="dashx__mainCol">
          <section className="dashx__status" data-state={overviewState} aria-live="polite">
            <span className="dashx__statusIcon">
              <StatusIcon name={isRunning ? 'clock' : hasPlan ? 'check' : 'shield'} />
            </span>
            <div className="dashx__statusBody">
              <span className="dashx__statusEyebrow">{hasPlan ? 'Status' : 'Readiness'}</span>
              <span className="dashx__statusValue">{overviewValue}</span>
              <span className="dashx__statusHint">{overviewHint}</span>
              <div
                className="dashx__statusProgress"
                role="img"
                aria-label={steps.map((step) => `${step.name}: ${step.state}`).join('. ')}
              >
                {steps.map((step) => {
                  const state = isRunning ? 'running' : hasPlan ? 'done' : step.state;
                  const icon = isRunning
                    ? 'clock'
                    : hasPlan || step.state === 'ready'
                      ? 'check'
                      : step.state === 'blocked'
                        ? 'blocked'
                        : step.state === 'loading'
                          ? 'clock'
                          : 'warn';
                  return (
                    <span key={step.id} className={`dashx__seg dashx__seg--${state}`}>
                      <StatusIcon name={icon} />
                    </span>
                  );
                })}
              </div>
            </div>
            <button
              type="button"
              className="dashx__runBtn"
              onClick={requestRun}
              disabled={!allReady || isRunning || isChecking}
              title={
                isChecking
                  ? 'Checking the current duty roster'
                  : allReady
                    ? 'Builds the datesheet, seating and invigilation roster in one pass'
                    : 'Resolve the blockers listed below to enable generation'
              }
            >
              <StatusIcon name={isRunning ? 'clock' : 'refresh'} />
              {isRunning ? 'Generating…' : hasPlan ? 'Regenerate Plan' : 'Generate Plan'}
            </button>
          </section>

          <section className="dashx__stepsCard">
            <ol className="dashx__flow" aria-label="Generation steps">
              {steps.map((step, index) => {
                const StepIcon = STEP_ICONS[step.id] || BookIcon;
                return (
                  <li className="dashx__step" key={step.id} data-state={step.state}>
                    <div className="dashx__rail">
                      <span className="dashx__node" aria-hidden="true">{index + 1}</span>
                    </div>
                    <span className="dashx__stepIcon">
                      <StepIcon size={20} strokeWidth={1.8} aria-hidden="true" />
                    </span>
                    <div className="dashx__stepBody">
                      <div className="dashx__stepRow">
                        <span className="dashx__stepName">{step.name}</span>
                        {stepStatus(step.state)}
                      </div>
                      <div
                        className="dashx__stepMeta"
                        dangerouslySetInnerHTML={{ __html: step.meta }}
                      />
                    </div>
                    <div className="dashx__stepAction">
                      {step.action ? (
                        <button
                          type="button"
                          className="dashx__stepBtn"
                          onClick={() => triggerAction(step.action)}
                          disabled={isRunning}
                        >
                          {step.action.label}
                          <ChevronRightIcon size={14} aria-hidden="true" />
                        </button>
                      ) : step.state === 'blocked' ? (
                        <span className="genpage__locked">
                          <StatusIcon name="lock" />
                          {step.blockedLabel}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {lastRun && (
            <section className="genpage__results" aria-live="polite" aria-label="Generation results">
              <div className="genpage__resultsHead">
                <h2>Generation results</h2>
                <span>
                  {lastRun.at.toLocaleString('en-GB', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>

              <div className="genpage__result">
                <span className="genpage__resultCheck"><StatusIcon name="check" /></span>
                <div>
                  <div className="genpage__resultName">Datesheet</div>
                  <div className="genpage__resultOut">
                    {plural(lastRun.papers, 'paper')} placed · {plural(lastRun.days, 'exam day')}
                  </div>
                </div>
                <button type="button" className="btn btn--outline genpage__act" onClick={() => onNavigate?.('datesheet')}>
                  Open
                </button>
              </div>

              <div className="genpage__result">
                <span className="genpage__resultCheck"><StatusIcon name="check" /></span>
                <div>
                  <div className="genpage__resultName">Seating plan</div>
                  <div className="genpage__resultOut">
                    Built from this datesheet · {plural(lastRun.halls, 'hall')} · {lastRun.seats} seats
                  </div>
                </div>
                <button type="button" className="btn btn--outline genpage__act" onClick={() => onNavigate?.('seating')}>
                  Open
                </button>
              </div>

              <div className="genpage__result">
                <span className="genpage__resultCheck"><StatusIcon name="check" /></span>
                <div>
                  <div className="genpage__resultName">Invigilation</div>
                  <div className="genpage__resultOut">
                    {plural(lastRun.duties, 'duty', 'duties')} assigned
                    {activeTeachers.length ? ` · ${plural(activeTeachers.length, 'faculty member')}` : ''}
                  </div>
                </div>
                <button type="button" className="btn btn--outline genpage__act" onClick={() => onNavigate?.('invigilators')}>
                  Open
                </button>
              </div>
            </section>
          )}

          <p className="genpage__foot">
            Regenerating replaces the current datesheet and reassigns invigilation duties.
          </p>
        </div>

        <aside className="dashx__side">
          <section className="dashx__panel">
            <div className="dashx__panelHead">
              <h2>Dependencies</h2>
              <span className={`dashx__count${blockers.length === 0 ? ' dashx__count--zero' : ''}`}>
                {blockers.length}
              </span>
            </div>
            <div className="dashx__blockers">
              {isChecking ? (
                <div className="genpage__clear genpage__clear--muted">
                  <StatusIcon name="clock" />
                  Reading the current duty roster…
                </div>
              ) : blockers.length === 0 ? (
                <div className="dashx__clear">
                  <StatusIcon name="check" />
                  No blockers. Ready to generate.
                </div>
              ) : (
                blockers.map((step) => (
                  <div className="genpage__blocker" key={step.id}>
                    <span className="genpage__blockerIcon"><StatusIcon name="warn" /></span>
                    <div className="genpage__blockerText">
                      <b>{step.blocker.title}:</b> {step.blocker.text}
                      <br />
                      <button
                        type="button"
                        className="genpage__link"
                        onClick={() => triggerAction(step.blocker)}
                        disabled={isRunning}
                      >
                        {step.blocker.link} →
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="dashx__panel">
            <div className="dashx__panelHead">
              <h2>Run Order</h2>
            </div>
            <ol className="dashx__order">
              {steps.map((step, index) => {
                const state = hasPlan ? 'done' : step.state;
                const meta =
                  state === 'done' || state === 'ready'
                    ? { icon: 'check', label: 'Ready' }
                    : state === 'blocked'
                      ? { icon: 'blocked', label: 'Blocked' }
                      : state === 'loading'
                        ? { icon: 'clock', label: 'Checking' }
                        : { icon: 'warn', label: 'Needs input' };
                return (
                  <li key={step.id}>
                    <span className="dashx__orderNum" aria-hidden="true">{index + 1}</span>
                    <span>{step.name}</span>
                    <span
                      className={`dashx__orderMark dashx__orderMark--${state}`}
                      title={meta.label}
                      aria-hidden="true"
                    >
                      <StatusIcon name={meta.icon} />
                    </span>
                    <span className="dashx__srOnly">{meta.label}</span>
                  </li>
                );
              })}
            </ol>
          </section>
        </aside>
      </div>

      <Modal
        isOpen={isConfirmOpen}
        title={hasPlan ? 'Regenerate examination plan' : 'Generate examination plan'}
        onClose={() => setIsConfirmOpen(false)}
        busy={isRunning}
        footer={
          <>
            <button type="button" className="btn btn--outline" onClick={() => setIsConfirmOpen(false)} disabled={isRunning}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={runPlan} disabled={isRunning}>
              Generate plan
            </button>
          </>
        }
      >
        <p style={{ margin: '0 0 0.75rem', fontSize: '0.9rem', color: 'var(--itms-text)' }}>
          Select which datesheet to generate:
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {[
            { value: 'both', label: 'Both (Lab + Theory)' },
            { value: 'lab', label: 'Lab datesheet only' },
            { value: 'theory', label: 'Theory datesheet only' },
          ].map((option) => (
            <label
              key={option.value}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                padding: '0.5rem 0.65rem',
                border: `1px solid ${generateScope === option.value ? 'var(--iiui-navy, #123c69)' : 'var(--itms-border, #d5dbe3)'}`,
                borderRadius: '6px',
                cursor: 'pointer',
                fontSize: '0.88rem',
              }}
            >
              <input
                type="radio"
                name="plan-generate-scope"
                value={option.value}
                checked={generateScope === option.value}
                onChange={() => setGenerateScope(option.value)}
                disabled={isRunning}
              />
              {option.label}
            </label>
          ))}
        </div>
        {(papers > 0 || duties > 0) && (
          <>
            <p style={{ margin: '0.75rem 0 0', fontSize: '0.9rem', color: 'var(--itms-text)' }}>
              The current datesheet will be replaced and invigilation duties reassigned.
            </p>
            <p style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: 'var(--itms-danger)' }}>
              Unsaved seating adjustments on the current plan will be cleared.
            </p>
          </>
        )}
      </Modal>
    </div>
  );
}
