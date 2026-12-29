import {
  cloneTrackBundle,
  createDefaultSurfaces,
  getBundleTextFile,
  normalizeRelPath,
  parseAiHintsIni,
  parseExtConfigIni,
  parseMapIni,
  parseModelsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  resolveLayoutPaths,
  serializeAiHintsIni,
  serializeExtConfigIni,
  serializeMapIni,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
  type AiHintsIniConfig,
  type ExtConfigIni,
  type MapIniConfig,
  type ModelsIniConfig,
  type SurfaceConfig,
  type TrackBundle,
  type UiTrackJson,
} from '@ac-studio/core';
import { useStudioStore, type StudioStoreState } from '../store/studioStore';
import { DOMAIN_BOUNDS } from '../store/types';

export function isEditBundleActive(state: StudioStoreState): boolean {
  return state.mode === 'edit' && state.m4.existingBundle !== null;
}

function mutateEditBundleTextFile(
  relPathResolver: (bundle: TrackBundle) => string,
  text: string,
): void {
  const store = useStudioStore.getState();
  if (!store.m4.existingBundle) return;
  const nextBundle = cloneTrackBundle(store.m4.existingBundle);
  const relPath = relPathResolver(nextBundle);
  setBundleTextFile(nextBundle, relPath, text);
  store.patchM4State({
    existingBundle: nextBundle,
    bundleRevision: store.m4.bundleRevision + 1,
  });
}

function setCreateFileOverrideText(relPath: string, text: string): void {
  const store = useStudioStore.getState();
  const normPath = normalizeRelPath(relPath);
  const normLower = normPath.toLowerCase();
  const encoded = new TextEncoder().encode(text);
  const nextOverrides: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(store.m4.createBundleFileOverrides)) {
    if (normalizeRelPath(k).toLowerCase() === normLower) continue;
    nextOverrides[k] = v;
  }
  nextOverrides[normPath] = encoded;
  store.patchM4State({
    createBundleFileOverrides: nextOverrides,
    bundleRevision: store.m4.bundleRevision + 1,
  });
}

function readCreateOverrideOrCompiledText(
  state: StudioStoreState,
  relPath: string,
): string | undefined {
  const normPath = normalizeRelPath(relPath);
  const exactOverride = state.m4.createBundleFileOverrides[normPath];
  if (exactOverride) {
    return new TextDecoder('utf-8').decode(exactOverride);
  }
  const normLower = normPath.toLowerCase();
  for (const [k, v] of Object.entries(state.m4.createBundleFileOverrides)) {
    if (normalizeRelPath(k).toLowerCase() === normLower) {
      return new TextDecoder('utf-8').decode(v);
    }
  }
  if (state.m4.compiledCreateBundle) {
    return getBundleTextFile(state.m4.compiledCreateBundle, normPath);
  }
  return undefined;
}

// --- surfaces.ini ---

export function readSurfaces(state: StudioStoreState): SurfaceConfig[] {
  if (isEditBundleActive(state) && state.m4.existingBundle) {
    const layout = resolveLayoutPaths(state.m4.existingBundle);
    const text = getBundleTextFile(state.m4.existingBundle, `${layout.dataDir}/surfaces.ini`);
    if (text) {
      try {
        return parseSurfacesIni(text);
      } catch {
        return [];
      }
    }
    return [];
  }
  return state.project.surfaces.length > 0 ? state.project.surfaces : createDefaultSurfaces();
}

export function writeSurfaces(surfaces: SurfaceConfig[]): void {
  const state = useStudioStore.getState();
  if (isEditBundleActive(state)) {
    mutateEditBundleTextFile(
      (b) => `${resolveLayoutPaths(b).dataDir}/surfaces.ini`,
      serializeSurfacesIni(surfaces),
    );
    return;
  }
  state.replaceProjectWithHistory((draft) => {
    draft.surfaces = surfaces.map((s) => ({ ...s }));
  });
}

// --- ui_track.json ---

export function readUiMeta(state: StudioStoreState): UiTrackJson {
  if (isEditBundleActive(state) && state.m4.existingBundle) {
    const layout = resolveLayoutPaths(state.m4.existingBundle);
    const text = getBundleTextFile(state.m4.existingBundle, `${layout.uiDir}/ui_track.json`);
    if (text) {
      try {
        return parseUiTrackJson(text);
      } catch {
        // fallback below
      }
    }
    return {
      name: state.m4.existingBundle.trackId,
      description: '',
      tags: ['circuit'],
      geotags: [],
      country: '',
      city: '',
      length: '',
      width: '',
      pitboxes: '6',
      run: 'clockwise',
    };
  }
  return state.project.uiMeta;
}

export function writeUiMeta(nextUi: UiTrackJson, options?: { syncPitLaneStalls?: boolean }): void {
  const state = useStudioStore.getState();
  if (isEditBundleActive(state)) {
    mutateEditBundleTextFile(
      (b) => `${resolveLayoutPaths(b).uiDir}/ui_track.json`,
      serializeUiTrackJson(nextUi),
    );
    return;
  }

  state.replaceProjectWithHistory((draft) => {
    draft.uiMeta = { ...nextUi, tags: [...nextUi.tags], geotags: [...nextUi.geotags] };
    if (nextUi.name.trim().length > 0) {
      draft.name = nextUi.name;
    }
    if (options?.syncPitLaneStalls && draft.pitLane) {
      const trimmed = nextUi.pitboxes.trim();
      if (/^\d+$/.test(trimmed)) {
        const parsedPits = Number.parseInt(trimmed, 10);
        if (
          Number.isFinite(parsedPits) &&
          parsedPits >= DOMAIN_BOUNDS.pitStallCount.min &&
          parsedPits <= DOMAIN_BOUNDS.pitStallCount.max
        ) {
          draft.pitLane.stallCount = parsedPits;
        }
      }
    }
  });
}

// --- models.ini / models_<layout>.ini ---

export function readModelsIni(state: StudioStoreState): ModelsIniConfig {
  if (isEditBundleActive(state) && state.m4.existingBundle) {
    const layout = resolveLayoutPaths(state.m4.existingBundle);
    const text = getBundleTextFile(state.m4.existingBundle, layout.modelsIniPath);
    if (text) {
      try {
        return parseModelsIni(text);
      } catch {
        return { models: [], dynamicObjects: [] };
      }
    }
    return {
      models: [
        {
          file: state.m4.baseKn5Path ?? `${state.m4.existingBundle.trackId}.kn5`,
          position: [0, 0, 0],
          rotation: [0, 0, 0],
        },
      ],
      dynamicObjects: [],
    };
  }

  const text = readCreateOverrideOrCompiledText(state, 'models.ini');
  if (text) {
    try {
      return parseModelsIni(text);
    } catch {
      // fallback
    }
  }
  return {
    models: [
      {
        file: `${state.project.id || 'custom_track'}.kn5`,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
      },
    ],
    dynamicObjects: [],
  };
}

export function writeModelsIni(cfg: ModelsIniConfig): void {
  const state = useStudioStore.getState();
  const serialized = serializeModelsIni(cfg);
  if (isEditBundleActive(state)) {
    mutateEditBundleTextFile((b) => resolveLayoutPaths(b).modelsIniPath, serialized);
    return;
  }
  setCreateFileOverrideText('models.ini', serialized);
}

// --- data/map.ini ---

export function readMapIni(state: StudioStoreState): MapIniConfig {
  if (isEditBundleActive(state) && state.m4.existingBundle) {
    const layout = resolveLayoutPaths(state.m4.existingBundle);
    const text = getBundleTextFile(state.m4.existingBundle, `${layout.dataDir}/map.ini`);
    if (text) {
      try {
        return parseMapIni(text);
      } catch {
        // fallback
      }
    }
  } else {
    const text = readCreateOverrideOrCompiledText(state, 'data/map.ini');
    if (text) {
      try {
        return parseMapIni(text);
      } catch {
        // fallback
      }
    }
  }
  return {
    width: 512,
    height: 512,
    margin: 20,
    scaleFactor: 1,
    maxSize: 1600,
    xOffset: 0,
    zOffset: 0,
    drawingSize: 10,
  };
}

export function writeMapIni(cfg: MapIniConfig): void {
  const state = useStudioStore.getState();
  const serialized = serializeMapIni(cfg);
  if (isEditBundleActive(state)) {
    mutateEditBundleTextFile((b) => `${resolveLayoutPaths(b).dataDir}/map.ini`, serialized);
    return;
  }
  setCreateFileOverrideText('data/map.ini', serialized);
}

// --- data/ai_hints.ini ---

export function readAiHints(state: StudioStoreState): AiHintsIniConfig {
  if (isEditBundleActive(state) && state.m4.existingBundle) {
    const layout = resolveLayoutPaths(state.m4.existingBundle);
    const text = getBundleTextFile(state.m4.existingBundle, `${layout.dataDir}/ai_hints.ini`);
    if (text) {
      try {
        return parseAiHintsIni(text);
      } catch {
        // fallback
      }
    }
    return { hints: [], brakeHints: [], dangerHints: [], maxSpeedHints: [] };
  }
  return (
    state.project.aiHints ?? {
      hints: [],
      brakeHints: [],
      dangerHints: [],
      maxSpeedHints: [],
    }
  );
}

export function writeAiHints(cfg: AiHintsIniConfig): void {
  const state = useStudioStore.getState();
  if (isEditBundleActive(state)) {
    mutateEditBundleTextFile(
      (b) => `${resolveLayoutPaths(b).dataDir}/ai_hints.ini`,
      serializeAiHintsIni(cfg),
    );
    return;
  }
  state.replaceProjectWithHistory((draft) => {
    draft.aiHints = {
      hints: cfg.hints.map((h) => ({ ...h })),
      brakeHints: cfg.brakeHints.map((h) => ({ ...h })),
      dangerHints: cfg.dangerHints.map((h) => ({ ...h })),
      maxSpeedHints: cfg.maxSpeedHints.map((h) => ({ ...h })),
    };
  });
}

// --- extension/ext_config.ini (CSP) ---

export function createEmptyExtConfig(): ExtConfigIni {
  return {
    includes: [],
    lights: [],
    lightSeries: [],
    materialAdjustments: [],
    shaderReplacements: [],
    modelReplacements: [],
    extraSections: [],
  };
}

export function readExtConfig(state: StudioStoreState): ExtConfigIni {
  if (isEditBundleActive(state) && state.m4.existingBundle) {
    const text = getBundleTextFile(state.m4.existingBundle, 'extension/ext_config.ini');
    if (text) {
      try {
        return parseExtConfigIni(text);
      } catch {
        // fallback
      }
    }
    return createEmptyExtConfig();
  }
  if (!state.project.exportSettings?.includeCspConfig) {
    return createEmptyExtConfig();
  }
  return state.project.cspConfig ?? createEmptyExtConfig();
}

export function writeExtConfig(cfg: ExtConfigIni): void {
  const state = useStudioStore.getState();
  const hasAnyFeature = Boolean(
    cfg.grassFx ||
      cfg.rainFx ||
      cfg.lightSeries.length > 0 ||
      cfg.lights.length > 0 ||
      cfg.includes.length > 0 ||
      (cfg.basic && Object.keys(cfg.basic).length > 0) ||
      cfg.materialAdjustments.length > 0 ||
      cfg.shaderReplacements.length > 0 ||
      cfg.modelReplacements.length > 0 ||
      cfg.extraSections.length > 0,
  );

  if (isEditBundleActive(state)) {
    const store = useStudioStore.getState();
    if (!store.m4.existingBundle) return;
    const nextBundle = cloneTrackBundle(store.m4.existingBundle);
    if (hasAnyFeature) {
      setBundleTextFile(nextBundle, 'extension/ext_config.ini', serializeExtConfigIni(cfg));
    } else {
      for (const existingKey of Array.from(nextBundle.files.keys())) {
        if (normalizeRelPath(existingKey).toLowerCase() === 'extension/ext_config.ini') {
          nextBundle.files.delete(existingKey);
        }
      }
    }
    store.patchM4State({
      existingBundle: nextBundle,
      bundleRevision: store.m4.bundleRevision + 1,
    });
    return;
  }

  state.replaceProjectWithHistory((draft) => {
    draft.cspConfig = cfg;
    draft.exportSettings = {
      textureFormat: draft.exportSettings?.textureFormat ?? state.m4.exportTextureFormat,
      includeCspConfig: hasAnyFeature,
      physicsStepMeters: draft.exportSettings?.physicsStepMeters,
      visualStepMeters: draft.exportSettings?.visualStepMeters,
      chunkLengthMeters: draft.exportSettings?.chunkLengthMeters,
    };
  });
}
