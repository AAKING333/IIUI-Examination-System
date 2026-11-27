import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityIcon, CalendarIcon, CloseIcon, MenuIcon } from './icons.jsx';
import { formatLongDate, getTodayISO } from '../utils/date.js';

const A11Y_STORAGE_KEY = 'itms-display-options';

const readStoredOptions = () => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(A11Y_STORAGE_KEY) || '{}');
    return {
      largeText: Boolean(saved.largeText),
      highContrast: Boolean(saved.highContrast),
    };
  } catch {
    return { largeText: false, highContrast: false };
  }
};

export default function AdminTopbar({ health = null, onMenuClick, mobileNavOpen = false }) {
  const [todayISO, setTodayISO] = useState(getTodayISO());
  const [displayOptions, setDisplayOptions] = useState(readStoredOptions);
  const [isDisplayOpen, setIsDisplayOpen] = useState(false);
  const displayMenuRef = useRef(null);

  useEffect(() => {
    const timer = window.setInterval(() => setTodayISO(getTodayISO()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (displayOptions.largeText) root.setAttribute('data-a11y-text', 'large');
    else root.removeAttribute('data-a11y-text');

    if (displayOptions.highContrast) root.setAttribute('data-a11y-contrast', 'high');
    else root.removeAttribute('data-a11y-contrast');

    try {
      window.localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(displayOptions));
    } catch {
      // Storage may be unavailable; display options still apply for this session.
    }
  }, [displayOptions]);

  useEffect(() => {
    if (!isDisplayOpen) return undefined;
    const handleClickOutside = (event) => {
      if (displayMenuRef.current && !displayMenuRef.current.contains(event.target)) {
        setIsDisplayOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setIsDisplayOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDisplayOpen]);

  const toggleOption = (key) =>
    setDisplayOptions((curr) => ({ ...curr, [key]: !curr[key] }));

  return (
    <header className="itms-topbar">
      <div className="itms-topbar__inner">
        <button
          type="button"
          className="itms-topbar__menuBtn"
          onClick={onMenuClick}
          aria-label={mobileNavOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-controls="portal-sidebar"
          aria-expanded={mobileNavOpen}
        >
          {mobileNavOpen ? (
            <CloseIcon size={20} aria-hidden="true" />
          ) : (
            <MenuIcon size={20} aria-hidden="true" />
          )}
        </button>

        <div className="itms-topbar__brand">
          <div className="itms-topbar__brandText">
            <div className="itms-topbar__mainTitle">
              International Islamic University, Islamabad
            </div>
            <div className="itms-topbar__subTitle">
              Examinations Management Portal
              <span className="itms-topbar__dot" aria-hidden="true" />
              <span className="itms-topbar__department">
                Department of Computer Science &amp; IT
              </span>
            </div>
          </div>
        </div>

        <div className="itms-topbar__meta">
          <span className="itms-topbar__date">
            <CalendarIcon size={15} aria-hidden="true" />
            <span className="itms-topbar__dateLabel">Today</span>
            {formatLongDate(todayISO)}
          </span>
        </div>

        <div className="a11y-menu" ref={displayMenuRef}>
          <button
            type="button"
            className="a11y-menu__trigger"
            onClick={() => setIsDisplayOpen((open) => !open)}
            aria-haspopup="true"
            aria-expanded={isDisplayOpen}
            aria-controls="a11y-display-menu"
            title="Display and accessibility options"
          >
            <AccessibilityIcon size={17} aria-hidden="true" />
            <span className="a11y-menu__label">Display</span>
          </button>

          {isDisplayOpen && (
            <div className="a11y-menu__panel" id="a11y-display-menu" role="group" aria-label="Display options">
              <label className="a11y-menu__option">
                <input
                  type="checkbox"
                  checked={displayOptions.largeText}
                  onChange={() => toggleOption('largeText')}
                />
                <span>
                  <strong>Larger text</strong>
                  <small>Increase text size across the portal</small>
                </span>
              </label>
              <label className="a11y-menu__option">
                <input
                  type="checkbox"
                  checked={displayOptions.highContrast}
                  onChange={() => toggleOption('highContrast')}
                />
                <span>
                  <strong>High contrast</strong>
                  <small>Stronger borders and darker secondary text</small>
                </span>
              </label>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}