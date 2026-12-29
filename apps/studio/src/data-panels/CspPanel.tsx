import React from 'react';
import { serializeExtConfigIni, type ExtConfigIni, type Kn5Scene } from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import { CsvListInput } from './CsvListInput';
import { isEditBundleActive, readExtConfig, writeExtConfig } from './track-data-adapter';

export interface ResolvedCspMaterials {
  grassMaterials: string[];
  occludingMaterials: string[];
  puddlesMaterials: string[];
  soakingMaterials: string[];
  smoothMaterials: string[];
  roughMaterials: string[];
  lightMaterials: string;
}

/**
 * Resolves valid default CSP material selectors from the active KN5 scene in Edit Mode,
 * or exact Create Mode material pack names (without nonexistent aliases like 'GRASS'),
 * ensuring non-empty OCCLUDING_MATERIALS and zero CSP_UNKNOWN_MATERIAL warnings.
 */
export function resolveDefaultCspMaterials(
  kn5Scene: Kn5Scene | null,
  isEdit: boolean,
): ResolvedCspMaterials {
  if (isEdit && kn5Scene && kn5Scene.materials.length > 0) {
    const uniqueNames: string[] = [];
    const seenLower = new Set<string>();
    for (const mat of kn5Scene.materials) {
      const name = mat.name.trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      if (!seenLower.has(lower)) {
        seenLower.add(lower);
        uniqueNames.push(name);
      }
    }

    if (uniqueNames.length > 0) {
      const pick = (re: RegExp): string[] => uniqueNames.filter((n) => re.test(n));
      const dedupe = (list: string[]): string[] => {
        const out: string[] = [];
        const s = new Set<string>();
        for (const item of list) {
          const l = item.toLowerCase();
          if (!s.has(l)) {
            s.add(l);
            out.push(item);
          }
        }
        return out;
      };

      const grass = pick(/grass|terrain|lawn|turf/i);
      const road = pick(/road|asphalt|tarmac|track/i);
      const pit = pick(/pit/i);
      const kerb = pick(/kerb|curb/i);
      const sand = pick(/sand|gravel|dirt/i);
      const wall = pick(/wall|barrier|guard/i);

      const firstFallback = [uniqueNames[0]!];
      const roadOrFallback = road.length > 0 ? road : firstFallback;
      const grassMaterials = grass.length > 0 ? grass : firstFallback;

      const occludingCandidates = dedupe([...road, ...kerb, ...pit]);
      const nonGrassFallback = uniqueNames.filter(
        (n) => !grassMaterials.some((g) => g.toLowerCase() === n.toLowerCase()),
      );
      const occludingMaterials =
        occludingCandidates.length > 0
          ? occludingCandidates
          : nonGrassFallback.length > 0
            ? nonGrassFallback
            : firstFallback;

      const puddlesMaterials = dedupe([...road, ...pit]);
      const soakingMaterials = dedupe([...road, ...kerb, ...pit]);
      const roughCandidates = dedupe([...grass, ...sand]);
      const lightCandidates = dedupe([...wall, ...road]);

      return {
        grassMaterials,
        occludingMaterials,
        puddlesMaterials: puddlesMaterials.length > 0 ? puddlesMaterials : roadOrFallback,
        soakingMaterials: soakingMaterials.length > 0 ? soakingMaterials : occludingMaterials,
        smoothMaterials: roadOrFallback,
        roughMaterials: roughCandidates.length > 0 ? roughCandidates : grassMaterials,
        lightMaterials: (lightCandidates.length > 0 ? lightCandidates : roadOrFallback).join(', '),
      };
    }
  }

  return {
    grassMaterials: ['MAT_GRASS'],
    occludingMaterials: ['MAT_ROAD', 'MAT_KERB', 'MAT_PIT'],
    puddlesMaterials: ['MAT_ROAD', 'MAT_PIT'],
    soakingMaterials: ['MAT_ROAD', 'MAT_KERB', 'MAT_PIT'],
    smoothMaterials: ['MAT_ROAD'],
    roughMaterials: ['MAT_GRASS', 'MAT_SAND'],
    lightMaterials: 'MAT_WALL, MAT_ROAD',
  };
}

export const CspPanel: React.FC = () => {
  const state = useStudioStore();
  const cfg = readExtConfig(state);
  const isEdit = isEditBundleActive(state);
  const defaultMats = resolveDefaultCspMaterials(state.m4.kn5Scene, isEdit);

  const grassEnabled = Boolean(cfg.grassFx);
  const rainEnabled = Boolean(cfg.rainFx);
  const lightsEnabled = cfg.lightSeries.length > 0 || cfg.lights.length > 0;

  const commit = (next: ExtConfigIni) => {
    writeExtConfig(next);
  };

  const toggleGrassFx = (enabled: boolean) => {
    if (enabled) {
      commit({
        ...cfg,
        grassFx: {
          grassMaterials: [...defaultMats.grassMaterials],
          occludingMaterials: [...defaultMats.occludingMaterials],
          shapeSize: 1.0,
          shapeTidy: 0.7,
          shapeCut: 0.25,
        },
      });
    } else {
      const next = { ...cfg };
      delete next.grassFx;
      commit(next);
    }
  };

  const toggleRainFx = (enabled: boolean) => {
    if (enabled) {
      commit({
        ...cfg,
        rainFx: {
          puddlesMaterials: [...defaultMats.puddlesMaterials],
          soakingMaterials: [...defaultMats.soakingMaterials],
          smoothMaterials: [...defaultMats.smoothMaterials],
          roughMaterials: [...defaultMats.roughMaterials],
        },
      });
    } else {
      const next = { ...cfg };
      delete next.rainFx;
      commit(next);
    }
  };

  const toggleLights = (enabled: boolean) => {
    if (enabled) {
      commit({
        ...cfg,
        lightSeries: [
          {
            // Wildcard suffix '...' guarantees CSP section-collision safety
            sectionSuffix: '...',
            materials: defaultMats.lightMaterials,
            color: '1.0, 0.92, 0.78, 12',
            range: 35,
            spot: 140,
            offset: [0, 6, 0],
            direction: [0, -1, 0],
          },
        ],
      });
    } else {
      commit({
        ...cfg,
        lights: [],
        lightSeries: [],
      });
    }
  };

  const hasAnySection = Boolean(
    cfg.includes.length > 0 ||
      (cfg.basic && Object.keys(cfg.basic).length > 0) ||
      grassEnabled ||
      rainEnabled ||
      lightsEnabled ||
      cfg.materialAdjustments.length > 0 ||
      cfg.shaderReplacements.length > 0 ||
      cfg.modelReplacements.length > 0 ||
      cfg.extraSections.length > 0,
  );
  const previewText = hasAnySection ? serializeExtConfigIni(cfg) : '';

  return (
    <section className="inspector-section">
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">CSP Config (extension/ext_config.ini)</h3>
        <span className="inspector-badge">
          {previewText ? 'Active' : 'Vanilla Only'}
        </span>
      </div>

      <label className="checkbox-row">
        <input
          type="checkbox"
          data-testid="csp-enable-grassfx"
          checked={grassEnabled}
          onChange={(e) => toggleGrassFx(e.target.checked)}
        />
        <span>Enable GrassFX ([GRASS_FX])</span>
      </label>

      {cfg.grassFx && (
        <div className="range-card">
          <div className="field-group">
            <label className="field-label">GRASS_MATERIALS</label>
            <CsvListInput
              values={cfg.grassFx.grassMaterials}
              onCommit={(next) =>
                commit({
                  ...cfg,
                  grassFx: {
                    ...cfg.grassFx!,
                    grassMaterials: next,
                  },
                })
              }
            />
          </div>
          <div className="field-group">
            <label className="field-label">OCCLUDING_MATERIALS</label>
            <CsvListInput
              values={cfg.grassFx.occludingMaterials}
              onCommit={(next) =>
                commit({
                  ...cfg,
                  grassFx: {
                    ...cfg.grassFx!,
                    occludingMaterials: next,
                  },
                })
              }
            />
          </div>
        </div>
      )}

      <label className="checkbox-row">
        <input
          type="checkbox"
          data-testid="csp-enable-rainfx"
          checked={rainEnabled}
          onChange={(e) => toggleRainFx(e.target.checked)}
        />
        <span>Enable RainFX ([RAIN_FX])</span>
      </label>

      {cfg.rainFx && (
        <div className="range-card">
          <div className="field-group">
            <label className="field-label">PUDDLES_MATERIALS</label>
            <CsvListInput
              values={cfg.rainFx.puddlesMaterials}
              onCommit={(next) =>
                commit({
                  ...cfg,
                  rainFx: {
                    ...cfg.rainFx!,
                    puddlesMaterials: next,
                  },
                })
              }
            />
          </div>
          <div className="field-group">
            <label className="field-label">SOAKING_MATERIALS</label>
            <CsvListInput
              values={cfg.rainFx.soakingMaterials}
              onCommit={(next) =>
                commit({
                  ...cfg,
                  rainFx: {
                    ...cfg.rainFx!,
                    soakingMaterials: next,
                  },
                })
              }
            />
          </div>
        </div>
      )}

      <label className="checkbox-row">
        <input
          type="checkbox"
          data-testid="csp-enable-lights"
          checked={lightsEnabled}
          onChange={(e) => toggleLights(e.target.checked)}
        />
        <span>Enable Track Lights ([LIGHT_SERIES_...])</span>
      </label>

      {cfg.lightSeries[0] && (
        <div className="range-card">
          <div className="field-group">
            <label className="field-label">LIGHT_SERIES MATERIALS</label>
            <input
              type="text"
              className="studio-input"
              value={cfg.lightSeries[0].materials ?? ''}
              onChange={(e) => {
                const nextSeries = cfg.lightSeries.map((ls, i) =>
                  i === 0
                    ? { ...ls, sectionSuffix: '...', materials: e.target.value }
                    : ls,
                );
                commit({ ...cfg, lightSeries: nextSeries });
              }}
            />
          </div>
          <div className="inspector-field-grid">
            <div className="field-group">
              <label className="field-label">RANGE (m)</label>
              <input
                type="number"
                step="5"
                className="studio-input"
                value={cfg.lightSeries[0].range ?? 35}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isFinite(v)) return;
                  const nextSeries = cfg.lightSeries.map((ls, i) =>
                    i === 0 ? { ...ls, sectionSuffix: '...', range: v } : ls,
                  );
                  commit({ ...cfg, lightSeries: nextSeries });
                }}
              />
            </div>
            <div className="field-group">
              <label className="field-label">SPOT (deg)</label>
              <input
                type="number"
                step="5"
                className="studio-input"
                value={cfg.lightSeries[0].spot ?? 140}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isFinite(v)) return;
                  const nextSeries = cfg.lightSeries.map((ls, i) =>
                    i === 0 ? { ...ls, sectionSuffix: '...', spot: v } : ls,
                  );
                  commit({ ...cfg, lightSeries: nextSeries });
                }}
              />
            </div>
          </div>
        </div>
      )}

      {previewText ? (
        <div className="field-group">
          <label className="field-label">Generated extension/ext_config.ini</label>
          <pre className="csp-preview-code">{previewText}</pre>
        </div>
      ) : (
        <p className="empty-hint">
          No CSP features enabled. Export remains 100% vanilla AC 1.16.4 compatible.
        </p>
      )}
    </section>
  );
};
