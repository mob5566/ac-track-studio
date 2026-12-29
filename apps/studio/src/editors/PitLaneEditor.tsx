import React from 'react';
import { DOMAIN_BOUNDS } from '../store/types';
import { useStudioStore } from '../store/studioStore';
import { computePitLateralOffset, createDefaultPitLane } from '../store/validation';
import { NumericInput } from './NumericInput';

export const PitLaneEditor: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const togglePitLane = useStudioStore((s) => s.togglePitLane);
  const updatePitLane = useStudioStore((s) => s.updatePitLane);

  const pit = project.pitLane ?? createDefaultPitLane(project.mainSpline.closed);
  const lateralOffset = computePitLateralOffset(project.mainSpline, pit);

  return (
    <section className="inspector-section" aria-label="Linked Pit Lane">
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">Linked Pit Lane</h3>
        <button
          type="button"
          data-testid="toggle-pit-lane"
          className="studio-btn studio-btn--compact studio-btn--violet"
          aria-pressed={pit.enabled ? 'true' : 'false'}
          data-active={pit.enabled ? 'true' : 'false'}
          onClick={togglePitLane}
        >
          {pit.enabled ? 'Enabled' : 'Disabled'}
        </button>
      </div>

      {pit.enabled ? (
        <>
          <div className="inspector-field-grid">
            <div className="field-group">
              <label className="field-label" htmlFor="pit-side-select">
                Side
              </label>
              <select
                id="pit-side-select"
                className="studio-select"
                value={pit.side}
                onChange={(e) =>
                  updatePitLane({ side: e.target.value === 'left' ? 'left' : 'right' })
                }
              >
                <option value="right">Right</option>
                <option value="left">Left</option>
              </select>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="pit-width-input">
                Width (m)
              </label>
              <NumericInput
                id="pit-width-input"
                ariaLabel="Pit lane width"
                value={pit.width}
                min={DOMAIN_BOUNDS.pitWidth.min}
                max={DOMAIN_BOUNDS.pitWidth.max}
                step={0.5}
                precision={1}
                onCommit={(width) => updatePitLane({ width })}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="pit-entry-t-input">
                Entry t (0–1)
              </label>
              <NumericInput
                id="pit-entry-t-input"
                ariaLabel="Pit entry normalized t"
                value={pit.entryT}
                min={0}
                max={1}
                step={0.01}
                precision={3}
                onCommit={(entryT) => updatePitLane({ entryT })}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="pit-exit-t-input">
                Exit t (0–1)
              </label>
              <NumericInput
                id="pit-exit-t-input"
                ariaLabel="Pit exit normalized t"
                value={pit.exitT}
                min={0}
                max={1}
                step={0.01}
                precision={3}
                onCommit={(exitT) => updatePitLane({ exitT })}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="pit-offset-input">
                Lateral Offset (m)
              </label>
              <NumericInput
                id="pit-offset-input"
                ariaLabel="Pit lateral offset"
                value={lateralOffset}
                min={DOMAIN_BOUNDS.pitLateralOffset.min}
                max={DOMAIN_BOUNDS.pitLateralOffset.max}
                step={1}
                precision={1}
                onCommit={(nextOffset) => updatePitLane({ lateralOffset: nextOffset })}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="pit-stalls-input">
                Pit Stalls (AC_PIT)
              </label>
              <NumericInput
                id="pit-stalls-input"
                ariaLabel="Pit stall count"
                value={pit.stallCount}
                min={DOMAIN_BOUNDS.pitStallCount.min}
                max={DOMAIN_BOUNDS.pitStallCount.max}
                step={1}
                precision={0}
                onCommit={(stallCount) => updatePitLane({ stallCount })}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="pit-spacing-input">
              Stall Spacing (m)
            </label>
            <NumericInput
              id="pit-spacing-input"
              ariaLabel="Pit stall spacing"
              value={pit.stallSpacing}
              min={DOMAIN_BOUNDS.pitStallSpacing.min}
              max={DOMAIN_BOUNDS.pitStallSpacing.max}
              step={1}
              precision={1}
              onCommit={(stallSpacing) => updatePitLane({ stallSpacing })}
            />
          </div>
        </>
      ) : (
        <p className="empty-hint">
          Pit lane disabled. Enable to synthesize linked 1PIT / VIS_PIT spline &amp; AC_PIT stalls.
        </p>
      )}
    </section>
  );
};
