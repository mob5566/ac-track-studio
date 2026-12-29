import React from 'react';
import type { SurfaceConfig } from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import { readSurfaces, writeSurfaces } from './track-data-adapter';

function createVanillaSafeCustomSurface(existing: readonly SurfaceConfig[]): SurfaceConfig {
  const existingKeys = new Set(existing.map((s) => s.key.toUpperCase()));
  let idx = 1;
  while (existingKeys.has(`CUSTOM_${idx}`)) {
    idx += 1;
  }
  return {
    key: `CUSTOM_${idx}`,
    friction: 0.72,
    damping: 0.04,
    wav: 'grass.wav',
    wavPitch: 0,
    ffEffect: 'NULL',
    dirtAdditive: 0.4,
    isValidTrack: false,
    blackFlagTime: 5,
    sinHeight: 0.01,
    sinLength: 1.5,
    isPitlane: false,
    vibrationGain: 0.15,
    vibrationLength: 1.2,
  };
}

export const SurfacesPanel: React.FC = () => {
  const state = useStudioStore();
  const surfaces = readSurfaces(state);

  const handleAddSurface = () => {
    const nextSurface = createVanillaSafeCustomSurface(surfaces);
    const firstPitIdx = surfaces.findIndex(
      (s) => s.isPitlane || s.key.trim().toUpperCase() === 'PIT',
    );
    const nextList = [...surfaces];
    if (firstPitIdx >= 0) {
      // Insert BEFORE trailing PIT entries to preserve AC SURFACE_PIT_ORDER rule
      nextList.splice(firstPitIdx, 0, nextSurface);
    } else {
      nextList.push(nextSurface);
    }
    writeSurfaces(nextList);
  };

  const handleUpdateSurface = (index: number, patch: Partial<SurfaceConfig>) => {
    const nextList = surfaces.map((s, i) => (i === index ? { ...s, ...patch } : s));
    writeSurfaces(nextList);
  };

  const handleDeleteSurface = (index: number) => {
    if (surfaces.length <= 1) return;
    writeSurfaces(surfaces.filter((_, i) => i !== index));
  };

  const handleMoveSurface = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= surfaces.length) return;
    const nextList = [...surfaces];
    const [item] = nextList.splice(index, 1);
    if (!item) return;
    nextList.splice(target, 0, item);
    writeSurfaces(nextList);
  };

  return (
    <section className="inspector-section">
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">Surfaces (surfaces.ini)</h3>
        <span className="inspector-badge">{surfaces.length} sections</span>
      </div>

      <button
        type="button"
        data-testid="surfaces-add-btn"
        className="studio-btn studio-btn--compact"
        onClick={handleAddSurface}
      >
        + Add Surface
      </button>

      <div className="range-list">
        {surfaces.map((surf, idx) => (
          <div key={idx} className="range-card" data-testid={`surface-row-${idx}`}>
            <div className="range-card-header">
              <span className="range-card-id">
                [SURFACE_{idx}] {surf.key}
              </span>
              <div className="inline-actions">
                <button
                  type="button"
                  className="studio-btn studio-btn--compact"
                  disabled={idx === 0}
                  onClick={() => handleMoveSurface(idx, -1)}
                  title="Move Up"
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="studio-btn studio-btn--compact"
                  disabled={idx === surfaces.length - 1}
                  onClick={() => handleMoveSurface(idx, 1)}
                  title="Move Down"
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="studio-btn studio-btn--compact studio-btn--danger"
                  disabled={surfaces.length <= 1}
                  onClick={() => handleDeleteSurface(idx)}
                  title="Delete Surface"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="inspector-field-grid">
              <div className="field-group">
                <label className="field-label">KEY</label>
                <input
                  type="text"
                  className="studio-input"
                  value={surf.key}
                  onChange={(e) =>
                    handleUpdateSurface(idx, { key: e.target.value.toUpperCase() })
                  }
                />
              </div>
              <div className="field-group">
                <label className="field-label">FRICTION</label>
                <input
                  type="number"
                  step="0.01"
                  className="studio-input"
                  value={surf.friction}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) handleUpdateSurface(idx, { friction: v });
                  }}
                />
              </div>
              <div className="field-group">
                <label className="field-label">DAMPING</label>
                <input
                  type="number"
                  step="0.01"
                  className="studio-input"
                  value={surf.damping}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) handleUpdateSurface(idx, { damping: v });
                  }}
                />
              </div>
              <div className="field-group">
                <label className="field-label">BLACK_FLAG_TIME</label>
                <input
                  type="number"
                  step="1"
                  className="studio-input"
                  value={surf.blackFlagTime}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) handleUpdateSurface(idx, { blackFlagTime: v });
                  }}
                />
              </div>
              <div className="field-group">
                <label className="field-label">DIRT_ADDITIVE</label>
                <input
                  type="number"
                  step="0.05"
                  className="studio-input"
                  value={surf.dirtAdditive}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) handleUpdateSurface(idx, { dirtAdditive: v });
                  }}
                />
              </div>
              <div className="field-group">
                <label className="field-label">WAV_PITCH</label>
                <input
                  type="text"
                  className="studio-input"
                  value={String(surf.wavPitch)}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    const asNum = Number(raw);
                    handleUpdateSurface(idx, {
                      wavPitch: raw !== '' && Number.isFinite(asNum) ? asNum : raw,
                    });
                  }}
                />
              </div>
            </div>

            <div className="inspector-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={surf.isValidTrack}
                  onChange={(e) =>
                    handleUpdateSurface(idx, {
                      isValidTrack: e.target.checked,
                      blackFlagTime:
                        !e.target.checked && !surf.isPitlane && surf.blackFlagTime <= 0
                          ? 5
                          : surf.blackFlagTime,
                    })
                  }
                />
                <span>Valid Track</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={surf.isPitlane}
                  onChange={(e) => handleUpdateSurface(idx, { isPitlane: e.target.checked })}
                />
                <span>Pitlane</span>
              </label>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
