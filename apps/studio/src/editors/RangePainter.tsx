import React from 'react';
import { DOMAIN_BOUNDS } from '../store/types';
import { useStudioStore } from '../store/studioStore';
import { NumericInput } from './NumericInput';

export const RangePainter: React.FC = () => {
  const kerbRanges = useStudioStore((s) => s.project.mainSpline.kerbRanges);
  const wallRanges = useStudioStore((s) => s.project.mainSpline.wallRanges);

  const addKerbRange = useStudioStore((s) => s.addKerbRange);
  const updateKerbRange = useStudioStore((s) => s.updateKerbRange);
  const removeKerbRange = useStudioStore((s) => s.removeKerbRange);

  const addWallRange = useStudioStore((s) => s.addWallRange);
  const updateWallRange = useStudioStore((s) => s.updateWallRange);
  const removeWallRange = useStudioStore((s) => s.removeWallRange);

  return (
    <>
      <section className="inspector-section" aria-label="Kerb Ranges">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">Kerbs ({kerbRanges.length})</h3>
          <button
            type="button"
            data-testid="btn-add-kerb-range"
            className="studio-btn studio-btn--compact"
            onClick={addKerbRange}
          >
            + Add Kerb
          </button>
        </div>

        {kerbRanges.length === 0 ? (
          <p className="empty-hint">No kerb segments painted yet.</p>
        ) : (
          <div className="range-list">
            {kerbRanges.map((range, index) => (
              <div key={range.id} className="range-card" data-testid={`kerb-range-item-${index}`}>
                <div className="range-card-header">
                  <span className="range-card-id">{range.id}</span>
                  <button
                    type="button"
                    className="studio-btn studio-btn--compact studio-btn--danger"
                    onClick={() => removeKerbRange(index)}
                    aria-label={`Remove kerb ${range.id}`}
                  >
                    Remove
                  </button>
                </div>

                <div className="inspector-field-grid">
                  <div className="field-group">
                    <span className="field-label">Side</span>
                    <select
                      className="studio-select"
                      aria-label={`Kerb ${range.id} side`}
                      value={range.side}
                      onChange={(e) =>
                        updateKerbRange(index, {
                          side: e.target.value as 'left' | 'right' | 'both',
                        })
                      }
                    >
                      <option value="left">Left</option>
                      <option value="right">Right</option>
                      <option value="both">Both</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <span className="field-label">Width (m)</span>
                    <NumericInput
                      ariaLabel={`Kerb ${range.id} width`}
                      value={range.width ?? 1.2}
                      min={DOMAIN_BOUNDS.kerbWidth.min}
                      max={DOMAIN_BOUNDS.kerbWidth.max}
                      step={0.1}
                      precision={2}
                      onCommit={(width) => updateKerbRange(index, { width })}
                    />
                  </div>

                  <div className="field-group">
                    <span className="field-label">Start t</span>
                    <NumericInput
                      ariaLabel={`Kerb ${range.id} start t`}
                      value={range.startT}
                      min={0}
                      max={1}
                      step={0.01}
                      precision={3}
                      onCommit={(startT) => updateKerbRange(index, { startT })}
                    />
                  </div>

                  <div className="field-group">
                    <span className="field-label">End t</span>
                    <NumericInput
                      ariaLabel={`Kerb ${range.id} end t`}
                      value={range.endT}
                      min={0}
                      max={1}
                      step={0.01}
                      precision={3}
                      onCommit={(endT) => updateKerbRange(index, { endT })}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="inspector-section" aria-label="Barrier and Wall Ranges">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">Walls &amp; Barriers ({wallRanges.length})</h3>
          <button
            type="button"
            data-testid="btn-add-wall-range"
            className="studio-btn studio-btn--compact"
            onClick={addWallRange}
          >
            + Add Wall
          </button>
        </div>

        {wallRanges.length === 0 ? (
          <p className="empty-hint">No wall/barrier ranges painted yet.</p>
        ) : (
          <div className="range-list">
            {wallRanges.map((range, index) => (
              <div key={range.id} className="range-card" data-testid={`wall-range-item-${index}`}>
                <div className="range-card-header">
                  <span className="range-card-id">{range.id}</span>
                  <button
                    type="button"
                    className="studio-btn studio-btn--compact studio-btn--danger"
                    onClick={() => removeWallRange(index)}
                    aria-label={`Remove wall ${range.id}`}
                  >
                    Remove
                  </button>
                </div>

                <div className="inspector-field-grid">
                  <div className="field-group">
                    <span className="field-label">Side</span>
                    <select
                      className="studio-select"
                      aria-label={`Wall ${range.id} side`}
                      value={range.side}
                      onChange={(e) =>
                        updateWallRange(index, {
                          side: e.target.value as 'left' | 'right' | 'both',
                        })
                      }
                    >
                      <option value="left">Left</option>
                      <option value="right">Right</option>
                      <option value="both">Both</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <span className="field-label">Height (m)</span>
                    <NumericInput
                      ariaLabel={`Wall ${range.id} height`}
                      value={range.height ?? 1.2}
                      min={DOMAIN_BOUNDS.wallHeight.min}
                      max={DOMAIN_BOUNDS.wallHeight.max}
                      step={0.1}
                      precision={2}
                      onCommit={(height) => updateWallRange(index, { height })}
                    />
                  </div>

                  <div className="field-group">
                    <span className="field-label">Start t</span>
                    <NumericInput
                      ariaLabel={`Wall ${range.id} start t`}
                      value={range.startT}
                      min={0}
                      max={1}
                      step={0.01}
                      precision={3}
                      onCommit={(startT) => updateWallRange(index, { startT })}
                    />
                  </div>

                  <div className="field-group">
                    <span className="field-label">End t</span>
                    <NumericInput
                      ariaLabel={`Wall ${range.id} end t`}
                      value={range.endT}
                      min={0}
                      max={1}
                      step={0.01}
                      precision={3}
                      onCommit={(endT) => updateWallRange(index, { endT })}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
};
