import React from 'react';
import { useStudioStore } from '../store/studioStore';

export const ValidatorStatusBadge: React.FC = () => {
  const report = useStudioStore((s) => s.m4.validationReport);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);

  const errorCount = report ? report.errors.length : 0;
  const warningCount = report ? report.warnings.length : 0;
  const status = !report
    ? 'pending'
    : errorCount > 0
      ? 'errors'
      : warningCount > 0
        ? 'warnings'
        : 'valid';

  const badgeLabel = report?.valid ? 'AC PASS' : 'AC';

  return (
    <button
      type="button"
      data-testid="validator-status-badge"
      data-status={status}
      data-valid={report ? String(report.valid) : undefined}
      className="validator-badge-btn"
      onClick={() => setActiveTab('validator')}
      title="Open AC Compliance Validator HUD"
    >
      <span className="validator-badge-label">{badgeLabel}</span>
      <span className="validator-count-chip validator-count-chip--err" title="Validation Errors">
        E:<span data-testid="validator-error-count">{errorCount}</span>
      </span>
      <span className="validator-count-chip validator-count-chip--warn" title="Validation Warnings">
        W:<span data-testid="validator-warning-count">{warningCount}</span>
      </span>
    </button>
  );
};
