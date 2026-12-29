import React, { useEffect, useRef, useState } from 'react';

export function splitCsvList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export interface CsvListInputProps {
  values: readonly string[];
  onCommit: (next: string[]) => void;
  className?: string;
  id?: string;
  testId?: string;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
}

/**
 * Controlled CSV text input that preserves raw commas/spaces in local draft state
 * while typing, live-commits parsed non-empty tokens on change (Playwright `.fill()` friendly),
 * and canonicalizes to `values.join(', ')` on blur, Enter, or external store changes.
 */
export const CsvListInput: React.FC<CsvListInputProps> = ({
  values,
  onCommit,
  className = 'studio-input',
  id,
  testId,
  ariaLabel,
  placeholder,
  disabled = false,
}) => {
  const canonical = values.join(', ');
  const [draft, setDraft] = useState<string>(canonical);
  const [focused, setFocused] = useState(false);
  const lastCommittedCanonicalRef = useRef<string>(canonical);

  useEffect(() => {
    if (!focused && canonical !== lastCommittedCanonicalRef.current) {
      lastCommittedCanonicalRef.current = canonical;
      setDraft(canonical);
    }
  }, [canonical, focused]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraft(raw);
    const parsed = splitCsvList(raw);
    lastCommittedCanonicalRef.current = parsed.join(', ');
    onCommit(parsed);
  };

  const handleBlur = () => {
    setFocused(false);
    const parsed = splitCsvList(draft);
    const normalized = parsed.join(', ');
    lastCommittedCanonicalRef.current = normalized;
    setDraft(normalized);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const parsed = splitCsvList(draft);
      const normalized = parsed.join(', ');
      if (normalized !== lastCommittedCanonicalRef.current) {
        lastCommittedCanonicalRef.current = normalized;
        onCommit(parsed);
      }
      setFocused(false);
      setDraft(normalized);
      e.currentTarget.blur();
    }
  };

  return (
    <input
      id={id}
      type="text"
      className={className}
      data-testid={testId}
      aria-label={ariaLabel}
      placeholder={placeholder}
      disabled={disabled}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
};
