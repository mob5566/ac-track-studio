import React, { useMemo, useState } from 'react';
import {
  VALIDATION_AUTOFIX_IDS,
  buildModelEntryMatrix,
  findBundleFileCaseInsensitive,
  getAiSplineStats,
  getBundleTextFile,
  parseAiSpline,
  parseKn5,
  parseModelsIni,
  resolveLayoutPaths,
  type AiSplineStats,
  type Kn5Node,
  type MapIniConfig,
  type Vec3,
} from '@ac-studio/core';
import { safeNormalizeLower } from '../import-export/bundle-helpers';
import { useStudioStore } from '../store/studioStore';
import { runValidationAutoFix } from '../validator-hud/validation-service';
import {
  isEditBundleActive,
  readAiHints,
  readMapIni,
  writeAiHints,
  writeMapIni,
} from './track-data-adapter';

const IDENTITY_MAT4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function multiplyRowMajorMat4(local: Float32Array, parent: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    const r0 = local[r * 4] ?? 0;
    const r1 = local[r * 4 + 1] ?? 0;
    const r2 = local[r * 4 + 2] ?? 0;
    const r3 = local[r * 4 + 3] ?? 0;
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        r0 * (parent[c] ?? 0) +
        r1 * (parent[4 + c] ?? 0) +
        r2 * (parent[8 + c] ?? 0) +
        r3 * (parent[12 + c] ?? 0);
    }
  }
  return out;
}

function collectTime0GateWorldPositions(
  node: Kn5Node,
  out: { left: Vec3 | null; right: Vec3 | null },
  parentWorld: Float32Array = IDENTITY_MAT4,
  parentActive = true,
): void {
  const effectiveActive = parentActive && node.active;
  const worldMatrix =
    node.nodeClass === 1
      ? multiplyRowMajorMat4(node.transform, parentWorld)
      : parentWorld;

  if (effectiveActive && node.nodeClass === 1) {
    const upper = node.name.toUpperCase();
    if (upper === 'AC_TIME_0_L') {
      out.left = [worldMatrix[12] ?? 0, worldMatrix[13] ?? 0, worldMatrix[14] ?? 0];
    } else if (upper === 'AC_TIME_0_R') {
      out.right = [worldMatrix[12] ?? 0, worldMatrix[13] ?? 0, worldMatrix[14] ?? 0];
    }
  }
  for (const child of node.children) {
    collectTime0GateWorldPositions(child, out, worldMatrix, effectiveActive);
  }
}

export const AiMapPanel: React.FC = () => {
  const state = useStudioStore();
  const isEdit = isEditBundleActive(state);
  const activeBundle = isEdit ? state.m4.existingBundle : state.m4.compiledCreateBundle;
  const isWorkerBusy = state.m4.isWorkerBusy;
  const [isApplyingFix, setIsApplyingFix] = useState(false);

  const handleQuickFix = async (fixId: string) => {
    if (isApplyingFix || isWorkerBusy) return;
    setIsApplyingFix(true);
    try {
      await runValidationAutoFix(fixId);
    } finally {
      setIsApplyingFix(false);
    }
  };

  const mapIni = readMapIni(state);
  const aiHints = readAiHints(state);

  const aiSummary = useMemo(() => {
    if (!activeBundle) {
      return {
        fastStats: null as AiSplineStats | null,
        pitStats: null as AiSplineStats | null,
        point0: null as Vec3 | null,
        point0OffsetMeters: null as number | null,
        parseError: null as string | null,
      };
    }

    const layout = resolveLayoutPaths(activeBundle);
    const fastBytes = findBundleFileCaseInsensitive(
      activeBundle,
      `${layout.aiDir}/fast_lane.ai`,
    )?.data;
    const pitBytes = findBundleFileCaseInsensitive(
      activeBundle,
      `${layout.aiDir}/pit_lane.ai`,
    )?.data;

    let fastStats: AiSplineStats | null = null;
    let pitStats: AiSplineStats | null = null;
    let point0: Vec3 | null = null;
    let point0OffsetMeters: number | null = null;
    let parseError: string | null = null;

    if (fastBytes) {
      try {
        const fast = parseAiSpline(fastBytes);
        fastStats = getAiSplineStats(fast);
        const p0 = fast.idealPoints[0];
        if (p0) {
          point0 = [p0.x, p0.y, p0.z];
          if (isEdit) {
            const gatePositions: { left: Vec3 | null; right: Vec3 | null } = {
              left: null,
              right: null,
            };

            const modelsText = getBundleTextFile(activeBundle, layout.modelsIniPath);
            let usedModelsIni = false;
            if (modelsText !== undefined) {
              try {
                const modelsCfg = parseModelsIni(modelsText);
                usedModelsIni = true;
                const targetBaseLower = state.m4.baseKn5Path
                  ? safeNormalizeLower(state.m4.baseKn5Path)
                  : null;
                for (const entry of modelsCfg.models) {
                  if (!entry.file) continue;
                  const modelWorldMatrix = buildModelEntryMatrix(entry);
                  const entryLower = safeNormalizeLower(entry.file);
                  if (
                    state.m4.kn5Scene &&
                    targetBaseLower !== null &&
                    entryLower !== null &&
                    entryLower === targetBaseLower
                  ) {
                    collectTime0GateWorldPositions(
                      state.m4.kn5Scene.root,
                      gatePositions,
                      modelWorldMatrix,
                    );
                    continue;
                  }

                  const found = findBundleFileCaseInsensitive(activeBundle, entry.file);
                  if (!found) continue;
                  const foundLower = safeNormalizeLower(found.actualPath);
                  if (
                    state.m4.kn5Scene &&
                    targetBaseLower !== null &&
                    foundLower !== null &&
                    foundLower === targetBaseLower
                  ) {
                    collectTime0GateWorldPositions(
                      state.m4.kn5Scene.root,
                      gatePositions,
                      modelWorldMatrix,
                    );
                    continue;
                  }

                  try {
                    const parsed = parseKn5(found.data);
                    if (parsed.ok) {
                      collectTime0GateWorldPositions(
                        parsed.scene.root,
                        gatePositions,
                        modelWorldMatrix,
                      );
                    }
                  } catch {
                    // ignore corrupt/unparseable sibling KN5
                  }
                }
              } catch {
                usedModelsIni = false;
              }
            }

            if (!usedModelsIni && state.m4.kn5Scene) {
              collectTime0GateWorldPositions(
                state.m4.kn5Scene.root,
                gatePositions,
                IDENTITY_MAT4,
              );
            }

            for (const ov of state.m4.overlayObjects) {
              const upper = ov.name.toUpperCase();
              if (upper === 'AC_TIME_0_L') {
                gatePositions.left = ov.position;
              } else if (upper === 'AC_TIME_0_R') {
                gatePositions.right = ov.position;
              }
            }

            if (gatePositions.left && gatePositions.right) {
              const midX = (gatePositions.left[0] + gatePositions.right[0]) * 0.5;
              const midZ = (gatePositions.left[2] + gatePositions.right[2]) * 0.5;
              point0OffsetMeters = Math.hypot(p0.x - midX, p0.z - midZ);
            }
          }
        }
      } catch (err) {
        parseError = err instanceof Error ? err.message : 'Malformed fast_lane.ai';
      }
    }

    if (pitBytes) {
      try {
        const pit = parseAiSpline(pitBytes);
        pitStats = getAiSplineStats(pit);
      } catch {
        // ignore optional pit lane parse issue
      }
    }

    return { fastStats, pitStats, point0, point0OffsetMeters, parseError };
  }, [
    activeBundle,
    isEdit,
    state.m4.baseKn5Path,
    state.m4.bundleRevision,
    state.m4.kn5Revision,
    state.m4.kn5Scene,
    state.m4.overlayObjects,
  ]);

  const updateMapField = (field: keyof MapIniConfig, raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val)) return;
    writeMapIni({ ...mapIni, [field]: val });
  };

  const handleAddHint = () => {
    writeAiHints({
      ...aiHints,
      hints: [...aiHints.hints, { start: 0.1, end: 0.2, value: 0.85 }],
    });
  };

  const handleRemoveHint = (idx: number) => {
    writeAiHints({
      ...aiHints,
      hints: aiHints.hints.filter((_, i) => i !== idx),
    });
  };

  const handleUpdateHint = (idx: number, field: 'start' | 'end' | 'value', raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    writeAiHints({
      ...aiHints,
      hints: aiHints.hints.map((h, i) => (i === idx ? { ...h, [field]: num } : h)),
    });
  };

  return (
    <>
      <section className="inspector-section">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">AI Splines (fast_lane.ai / pit_lane.ai)</h3>
          <span className="inspector-badge">
            {aiSummary.fastStats ? `${aiSummary.fastStats.pointCount} pts` : 'N/A'}
          </span>
        </div>

        {aiSummary.parseError ? (
          <p className="empty-hint">{aiSummary.parseError}</p>
        ) : aiSummary.fastStats ? (
          <>
            <div className="kv-row">
              <span className="kv-key">Fast Lane Length</span>
              <span className="kv-val">{aiSummary.fastStats.totalLengthMeters.toFixed(1)} m</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Min Border L / R</span>
              <span className="kv-val">
                {aiSummary.fastStats.minSideLeft.toFixed(2)} m /{' '}
                {aiSummary.fastStats.minSideRight.toFixed(2)} m
              </span>
            </div>
            {aiSummary.point0 && (
              <div className="kv-row">
                <span className="kv-key">Point 0 Coords</span>
                <span className="kv-val">
                  ({aiSummary.point0[0].toFixed(1)}, {aiSummary.point0[1].toFixed(1)},{' '}
                  {aiSummary.point0[2].toFixed(1)})
                </span>
              </div>
            )}
            {aiSummary.point0OffsetMeters !== null && (
              <div className="kv-row">
                <span className="kv-key">Point 0 → AC_TIME_0</span>
                <span className="kv-val">{aiSummary.point0OffsetMeters.toFixed(2)} m</span>
              </div>
            )}
            {aiSummary.pitStats && (
              <div className="kv-row">
                <span className="kv-key">Pit Lane AI</span>
                <span className="kv-val">
                  {aiSummary.pitStats.pointCount} pts ·{' '}
                  {aiSummary.pitStats.totalLengthMeters.toFixed(1)} m
                </span>
              </div>
            )}

            <div className="inspector-btn-row">
              <button
                type="button"
                className="studio-btn studio-btn--compact"
                disabled={isApplyingFix || isWorkerBusy}
                onClick={() => void handleQuickFix(VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS)}
              >
                Clamp Borders ≥1.5m
              </button>
              <button
                type="button"
                className="studio-btn studio-btn--compact"
                disabled={isApplyingFix || isWorkerBusy}
                onClick={() => void handleQuickFix(VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0)}
              >
                Align Pt 0 → TIME_0
              </button>
            </div>
          </>
        ) : (
          <p className="empty-hint">No fast_lane.ai detected in active bundle yet.</p>
        )}
      </section>

      <section className="inspector-section">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">Minimap Config (data/map.ini)</h3>
          <span className="inspector-badge">
            {mapIni.width}×{mapIni.height}
          </span>
        </div>

        <div className="inspector-field-grid">
          {(
            [
              ['width', 'WIDTH'],
              ['height', 'HEIGHT'],
              ['margin', 'MARGIN'],
              ['scaleFactor', 'SCALE_FACTOR'],
              ['xOffset', 'X_OFFSET'],
              ['zOffset', 'Z_OFFSET'],
              ['maxSize', 'MAX_SIZE'],
              ['drawingSize', 'DRAWING_SIZE'],
            ] as const
          ).map(([field, label]) => (
            <div key={field} className="field-group">
              <label className="field-label">{label}</label>
              <input
                type="number"
                step={field === 'scaleFactor' ? '0.1' : '1'}
                className="studio-input"
                value={mapIni[field]}
                onChange={(e) => updateMapField(field, e.target.value)}
              />
            </div>
          ))}
        </div>
      </section>

      <section className="inspector-section">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">AI Hints (data/ai_hints.ini)</h3>
          <button
            type="button"
            className="studio-btn studio-btn--compact"
            onClick={handleAddHint}
          >
            + Add Hint
          </button>
        </div>

        {aiHints.hints.length > 0 ? (
          <div className="range-list">
            {aiHints.hints.map((hint, idx) => (
              <div key={idx} className="range-card">
                <div className="range-card-header">
                  <span className="range-card-id">[HINT_{idx}]</span>
                  <button
                    type="button"
                    className="studio-btn studio-btn--compact studio-btn--danger"
                    onClick={() => handleRemoveHint(idx)}
                  >
                    ×
                  </button>
                </div>
                <div className="inspector-field-grid inspector-field-grid--3">
                  <div className="field-group">
                    <label className="field-label">START</label>
                    <input
                      type="number"
                      step="0.01"
                      className="studio-input"
                      value={hint.start}
                      onChange={(e) => handleUpdateHint(idx, 'start', e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">END</label>
                    <input
                      type="number"
                      step="0.01"
                      className="studio-input"
                      value={hint.end}
                      onChange={(e) => handleUpdateHint(idx, 'end', e.target.value)}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">VALUE</label>
                    <input
                      type="number"
                      step="0.05"
                      className="studio-input"
                      value={hint.value}
                      onChange={(e) => handleUpdateHint(idx, 'value', e.target.value)}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-hint">No AI speed/brake hints configured.</p>
        )}
      </section>
    </>
  );
};
