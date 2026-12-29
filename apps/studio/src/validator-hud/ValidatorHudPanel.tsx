import React, { useState } from 'react';
import { useStudioStore } from '../store/studioStore';
import { runValidationAutoFix, runValidationForCurrentState } from './validation-service';

export const ValidatorHudPanel: React.FC = () => {
  const report = useStudioStore((s) => s.m4.validationReport);
  const validationTarget = useStudioStore((s) => s.m4.validationTarget);
  const activeAutoFixId = useStudioStore((s) => s.m4.activeAutoFixId);
  const setValidationTarget = useStudioStore((s) => s.setValidationTarget);

  const [isChecking, setIsChecking] = useState(false);

  const handleRevalidate = async () => {
    setIsChecking(true);
    try {
      await runValidationForCurrentState();
    } finally {
      setIsChecking(false);
    }
  };

  const handleAutoFix = (autoFixId: string) => {
    void runValidationAutoFix(autoFixId);
  };

  const allIssues = report ? [...report.errors, ...report.warnings] : [];
  const emittedFixTestIds = new Set<string>();

  return (
    <section className="inspector-section">
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">AC Compliance Validator</h3>
        <span className="inspector-badge">
          {report ? (report.valid ? 'PASS' : `${report.errors.length} ERR`) : 'Checking…'}
        </span>
      </div>

      <div className="inspector-row">
        <div className="segmented-control" role="group" aria-label="Validation Target">
          <button
            type="button"
            className="toolbar-btn"
            aria-pressed={validationTarget === 'vanilla' ? 'true' : 'false'}
            data-active={validationTarget === 'vanilla' ? 'true' : 'false'}
            onClick={() => setValidationTarget('vanilla')}
          >
            Vanilla 1.16.4
          </button>
          <button
            type="button"
            className="toolbar-btn"
            aria-pressed={validationTarget === 'csp' ? 'true' : 'false'}
            data-active={validationTarget === 'csp' ? 'true' : 'false'}
            onClick={() => setValidationTarget('csp')}
          >
            CSP
          </button>
        </div>

        <button
          type="button"
          className="studio-btn studio-btn--compact"
          disabled={isChecking}
          onClick={() => void handleRevalidate()}
        >
          {isChecking ? 'Checking…' : 'Re-Validate'}
        </button>
      </div>

      {report && (
        <div className="validator-summary-row">
          <span className="validator-summary-pill" data-severity="error">
            Errors: <strong>{report.errors.length}</strong>
          </span>
          <span className="validator-summary-pill" data-severity="warning">
            Warnings: <strong>{report.warnings.length}</strong>
          </span>
        </div>
      )}

      <div className="validator-issue-list" data-testid="validator-issue-list">
        {!report ? (
          <p className="empty-hint">Running AC compliance check…</p>
        ) : allIssues.length === 0 ? (
          <div className="validator-clean-card">
            <strong>All 19 AC compliance checks passed!</strong>
            <span>0 errors · 0 warnings — ready for Assetto Corsa &amp; Content Manager.</span>
          </div>
        ) : (
          allIssues.map((issue, idx) => {
            const fixId = issue.autoFixId;
            let btnTestId: string | undefined;
            if (fixId) {
              const candidate = `validator-autofix-btn-${fixId}`;
              if (!emittedFixTestIds.has(candidate)) {
                emittedFixTestIds.add(candidate);
                btnTestId = candidate;
              }
            }
            return (
              <div
                key={`${issue.code}-${issue.path ?? ''}-${idx}`}
                className="validator-issue-card"
                data-severity={issue.severity}
              >
                <div className="validator-issue-head">
                  <span className="validator-issue-code">{issue.code}</span>
                  <span className="validator-severity-tag" data-severity={issue.severity}>
                    {issue.severity.toUpperCase()}
                  </span>
                </div>
                <p className="validator-issue-msg">{issue.message}</p>
                {issue.path && <div className="validator-issue-path">{issue.path}</div>}
                {fixId && (
                  <button
                    type="button"
                    data-testid={btnTestId}
                    className="studio-btn studio-btn--compact validator-autofix-btn"
                    disabled={activeAutoFixId !== null}
                    onClick={() => handleAutoFix(fixId)}
                  >
                    {activeAutoFixId === fixId ? 'Applying…' : `Auto-Fix (${fixId})`}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
};
