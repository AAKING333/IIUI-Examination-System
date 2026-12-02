import React, { useEffect, useState } from 'react';
import {
  AlertIcon,
  BookIcon,
  CalendarClockIcon,
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CollapseIcon,
  DashboardIcon,
  DoorIcon,
  ExpandIcon,
  GraduationIcon,
  GridIcon,
  ShieldIcon,
  TeacherIcon,
  TicketIcon,
  UsersIcon,
} from './icons.jsx';

function HeadsetIcon({ size = 18, ...props }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M4 14v-3a8 8 0 0 1 16 0v3" />
      <rect x="3" y="13" width="4" height="7" rx="1.6" />
      <rect x="17" y="13" width="4" height="7" rx="1.6" />
      <path d="M19 20a3 3 0 0 1-3 3h-2.5" />
    </svg>
  );
}

const NAV_GROUPS = [
  {
    id: 'overview',
    label: 'Overview',
    items: [{ id: 'dashboard', label: 'Dashboard', icon: DashboardIcon }],
  },
  {
    id: 'setup',
    label: 'Academic & Schedule Setup',
    items: [
      { id: 'slots', label: 'Exam Slots', icon: CalendarClockIcon },
      { id: 'rooms', label: 'Rooms', icon: DoorIcon },
      { id: 'courses', label: 'Courses', icon: BookIcon },
      { id: 'teachers', label: 'Faculty / Teachers', icon: TeacherIcon },
      { id: 'instructors', label: 'Course Allocations', icon: GraduationIcon },
      { id: 'students', label: 'Students', icon: UsersIcon },
    ],
  },
  {
    id: 'operations',
    label: 'Examination Operations',
    items: [
      { id: 'datesheet', label: 'Datesheet', icon: CalendarIcon },
      { id: 'seating', label: 'Seating Plan', icon: GridIcon },
      {
        id: 'invigilators',
        label: 'Invigilators',
        icon: ShieldIcon,
        subItems: [
          { id: 'assignments', label: 'Duty Roster' },
          { id: 'ecr', label: 'ECR & Faculty Roles' },
          { id: 'coverage', label: 'Room Coverage' },
          { id: 'workload', label: 'Faculty Workload' },
          { id: 'rules', label: 'Rule Validation' },
        ],
      },
    ],
  },
  {
    id: 'compliance',
    label: 'Discipline & Documents',
    items: [
      { id: 'umc', label: 'UMC Discipline', icon: AlertIcon },
      { id: 'rollslip', label: 'Roll No Slips', icon: TicketIcon },
    ],
  },
];

export default function AdminSidebar({
  active = 'dashboard',
  activeSubView = 'assignments',
  invigilatorIssueStats = { total: 0, errors: 0 },
  onNavigate,
  expanded = true,
  onToggle,
  mobileOpen = false,
}) {
  const showLabels = expanded || mobileOpen;
  const isInvigilatorsActive =
    active === 'invigilators' || active === 'invigilation' || active === 'operations' || active === 'reports';
  const [invigSubOpen, setInvigSubOpen] = useState(isInvigilatorsActive);

  useEffect(() => {
    if (isInvigilatorsActive) {
      setInvigSubOpen(true);
    }
  }, [isInvigilatorsActive]);

  return (
    <aside
      id="portal-sidebar"
      className={`itms-sidebar${expanded ? ' itms-sidebar--expanded' : ' itms-sidebar--collapsed'}${
        mobileOpen ? ' itms-sidebar--mobileOpen' : ''
      }`}
      aria-label="Portal sections"
    >
      <nav className="itms-dash__nav" aria-label="Portal Navigation">
        {NAV_GROUPS.map((group, groupIdx) => (
          <React.Fragment key={group.id}>
            {showLabels ? (
              group.id !== 'overview' && <div className="itms-sidebar__groupLabel">{group.label}</div>
            ) : (
              groupIdx > 0 && <div className="itms-sidebar__groupDivider" aria-hidden="true" />
            )}

            {group.items.map(({ id, label, icon: Icon, subItems }) => {
              const hasSubs = Array.isArray(subItems) && subItems.length > 0;
              const isParentActive = id === 'invigilators' ? isInvigilatorsActive : active === id;
              const isSubExpanded = hasSubs && showLabels && invigSubOpen;

              return (
                <div key={id} className="itms-dash__navGroup">
                  <button
                    type="button"
                    onClick={() => {
                      if (hasSubs) {
                        if (!isParentActive) {
                          setInvigSubOpen(true);
                          onNavigate(id, activeSubView || 'assignments');
                        } else if (showLabels) {
                          setInvigSubOpen((prev) => !prev);
                        } else {
                          onNavigate(id, activeSubView || 'assignments');
                        }
                      } else {
                        onNavigate(id);
                      }
                    }}
                    aria-current={isParentActive && !hasSubs ? 'page' : undefined}
                    aria-expanded={hasSubs && showLabels ? isSubExpanded : undefined}
                    aria-label={!showLabels ? label : undefined}
                    title={!showLabels ? label : undefined}
                    className={`itms-dash__navBtn ${isParentActive ? 'itms-dash__navBtn--active' : ''}`}
                  >
                    <Icon className="itms-dash__navIcon" size={18} strokeWidth={1.9} aria-hidden="true" />
                    {showLabels && <span className="itms-dash__navLabel">{label}</span>}
                    {hasSubs && showLabels && (
                      <ChevronDownIcon
                        size={15}
                        className={`itms-dash__navChevron${isSubExpanded ? ' itms-dash__navChevron--open' : ''}`}
                        aria-hidden="true"
                      />
                    )}
                  </button>

                  {isSubExpanded && (
                    <div className="itms-dash__subNav" role="group" aria-label={`${label} sub-sections`}>
                      {subItems.map((sub) => {
                        const isSubActive = isParentActive && activeSubView === sub.id;
                        const showBadge = sub.id === 'rules' && (invigilatorIssueStats?.total || 0) > 0;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() => onNavigate(id, sub.id)}
                            aria-current={isSubActive ? 'page' : undefined}
                            className={`itms-dash__subBtn${isSubActive ? ' itms-dash__subBtn--active' : ''}`}
                          >
                            <span>{sub.label}</span>
                            {showBadge && (
                              <span
                                className={`itms-dash__subBadge${
                                  (invigilatorIssueStats?.errors || 0) > 0 ? ' itms-dash__subBadge--danger' : ''
                                }`}
                              >
                                {invigilatorIssueStats.total}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </React.Fragment>
        ))}
      </nav>

      <div className="itms-sidebar__footer">
        {expanded && (
          <div className="itms-sidebar__help">
            <span className="itms-sidebar__helpIcon">
              <HeadsetIcon size={18} />
            </span>
            <span className="itms-sidebar__helpText">
              <strong>Need Help?</strong>
              <span>Contact Support</span>
            </span>
            <ChevronRightIcon size={16} className="itms-sidebar__helpChevron" aria-hidden="true" />
          </div>
        )}
        <button
          type="button"
          className="itms-sidebar__toggle"
          onClick={onToggle}
          aria-label={expanded ? 'Collapse navigation' : 'Expand navigation'}
          title={expanded ? 'Collapse navigation' : 'Expand navigation'}
        >
          {expanded ? (
            <CollapseIcon size={17} aria-hidden="true" />
          ) : (
            <ExpandIcon size={17} aria-hidden="true" />
          )}
          {expanded && <span>Collapse menu</span>}
        </button>
      </div>
    </aside>
  );
}
