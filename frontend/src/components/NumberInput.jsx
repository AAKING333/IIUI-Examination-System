import { useEffect, useRef, useState } from 'react';

const toText = (value) => (value === '' || value === null || value === undefined ? '' : String(value));

export default function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  className = 'form-control',
  allowEmpty = false,
  onOutOfRange,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}) {
  const [draft, setDraft] = useState(() => toText(value));
  const focusedRef = useRef(false);
  const latestRef = useRef();
  latestRef.current = { onChange, min, max, allowEmpty, onOutOfRange };

  useEffect(() => {
    if (!focusedRef.current) setDraft(toText(value));
  }, [value]);

  const inRange = (n) =>
    (min === undefined || n >= min) && (max === undefined || n <= max);

  const handleChange = (event) => {
    const raw = event.target.value;
    setDraft(raw);
    if (raw === '' || !/^\d+$/.test(raw)) return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && inRange(parsed)) onChange(parsed);
  };

  const commitDraft = () => {
    const { onChange: commit, allowEmpty: canBeEmpty, min: lo, max: hi, onOutOfRange: report } = latestRef.current;
    const raw = draft.trim();
    const parsed = raw === '' ? NaN : Number(raw);

    if (!Number.isFinite(parsed)) {
      if (canBeEmpty) {
        setDraft('');
        return;
      }
      const fallback = lo ?? 0;
      setDraft(String(fallback));
      commit(fallback);
      return;
    }

    const clamped = Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, Math.round(parsed)));
    if (clamped !== parsed) report?.(parsed, clamped);
    setDraft(String(clamped));
    commit(clamped);
  };

  return (
    <input
      {...rest}
      type="number"
      min={min}
      max={max}
      step={step}
      className={className}
      value={draft}
      onFocus={(event) => {
        focusedRef.current = true;
        onFocus?.(event);
      }}
      onBlur={(event) => {
        focusedRef.current = false;
        commitDraft();
        onBlur?.(event);
      }}
      onChange={handleChange}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commitDraft();
        onKeyDown?.(event);
      }}
    />
  );
}
