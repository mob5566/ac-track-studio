import React, { useEffect, useRef, useState } from 'react';
import { useStudioStore } from '../store/studioStore';

export interface NumericInputProps {
  value: number;
  onCommit: (nextValue: number) => void;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  testId?: string;
  id?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

function formatNumeric(value: number, precision: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Number(value.toFixed(precision));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Resilient numeric input bound to store state:
 * - Coalesces keystrokes during a focus session into a single undo entry via store coalesced edit sessions.
 * - Immediately parses and live-commits finite numeric values on change (live 3D preview & Playwright `.fill()` friendly).
 * - Pressing Escape fully rolls back any committed keystrokes in the current focus session and restores pre-focus undo history.
 * - Rejects NaN / Infinity / malformed text without poisoning the store.
 * - Resyncs display text to clamped store value on Enter, blur, or external state changes (undo/redo/drag).
 */
export const NumericInput: React.FC<NumericInputProps> = ({
  value,
  onCommit,
  min,
  max,
  step = 0.5,
  precision = 2,
  testId,
  id,
  ariaLabel,
  disabled = false,
  className = 'studio-input',
}) => {
  const [draft, setDraft] = useState<string>(() => formatNumeric(value, precision));
  const [focused, setFocused] = useState(false);
  const skipNextBlurCommitRef = useRef(false);
  const preFocusValueRef = useRef<number>(value);
  const inEditSessionRef = useRef(false);
  const lastCommittedRawRef = useRef<string | null>(formatNumeric(value, precision));

  useEffect(() => {
    if (!focused) {
      const formatted = formatNumeric(value, precision);
      preFocusValueRef.current = value;
      lastCommittedRawRef.current = formatted;
      setDraft(formatted);
    }
  }, [value, precision, focused]);

  useEffect(() => {
    return () => {
      if (inEditSessionRef.current) {
        inEditSessionRef.current = false;
        useStudioStore.getState().endCoalescedEdit();
      }
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraft(raw);

    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
      lastCommittedRawRef.current = null;
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      lastCommittedRawRef.current = null;
      return;
    }
    lastCommittedRawRef.current = trimmed;
    onCommit(parsed);
  };

  const handleBlur = () => {
    setFocused(false);
    if (skipNextBlurCommitRef.current) {
      skipNextBlurCommitRef.current = false;
      const reverted = formatNumeric(preFocusValueRef.current, precision);
      lastCommittedRawRef.current = reverted;
      setDraft(reverted);
      return;
    }
    const trimmed = draft.trim();
    const parsed = Number(trimmed);
    if (trimmed !== '' && Number.isFinite(parsed) && trimmed !== lastCommittedRawRef.current) {
      lastCommittedRawRef.current = trimmed;
      onCommit(parsed);
    }
    if (inEditSessionRef.current) {
      inEditSessionRef.current = false;
      useStudioStore.getState().endCoalescedEdit();
    }
    const synced = formatNumeric(value, precision);
    lastCommittedRawRef.current = synced;
    setDraft(synced);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const trimmed = draft.trim();
      const parsed = Number(trimmed);
      if (trimmed !== '' && Number.isFinite(parsed) && trimmed !== lastCommittedRawRef.current) {
        lastCommittedRawRef.current = trimmed;
        onCommit(parsed);
      }
      if (inEditSessionRef.current) {
        inEditSessionRef.current = false;
        useStudioStore.getState().endCoalescedEdit();
      }
      setFocused(false);
      setDraft(formatNumeric(value, precision));
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      skipNextBlurCommitRef.current = true;
      if (inEditSessionRef.current) {
        inEditSessionRef.current = false;
        useStudioStore.getState().cancelCoalescedEdit();
      }
      const reverted = formatNumeric(preFocusValueRef.current, precision);
      lastCommittedRawRef.current = reverted;
      setFocused(false);
      setDraft(reverted);
      e.currentTarget.blur();
    }
  };

  return (
    <input
      id={id}
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft}
      disabled={disabled}
      data-testid={testId}
      aria-label={ariaLabel}
      className={className}
      onFocus={() => {
        skipNextBlurCommitRef.current = false;
        preFocusValueRef.current = value;
        lastCommittedRawRef.current = formatNumeric(value, precision);
        inEditSessionRef.current = true;
        useStudioStore.getState().beginCoalescedEdit();
        setFocused(true);
      }}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
};
