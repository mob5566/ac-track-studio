import {
  cloneTrackBundle,
  detectKn5Encryption,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  normalizeRelPath,
  parseModelsIni,
  parseUiTrackJson,
  resolveLayoutPaths,
  serializeUiTrackJson,
  setBundleTextFile,
  type CompiledTrackResult,
  type Kn5DummyNode,
  type Kn5Node,
  type Kn5Scene,
  type ModelsIniConfig,
  type OverlayObject,
  type TrackBundle,
  type TrackProject,
} from '@ac-studio/core';
import {
  ROOT_LAYOUT_KEY,
  getOverlayLayoutKey,
  type M4ExtensionState,
} from '../store/types';
import type { StudioWorkerClient, WorkerCallOptions } from '../workers';
import { sanitizeTrackIdFromName } from './fs-access';

/**
 * Detects all layout IDs inside a TrackBundle from `models_<layout>.ini` and
 * `ui/<layout>/ui_track.json` entries.
 */
export function detectAvailableLayouts(bundle: TrackBundle): string[] {
  const layouts = new Set<string>();
  for (const relPath of bundle.files.keys()) {
    const modelsMatch = /^models_([^/]+)\.ini$/i.exec(relPath);
    if (modelsMatch && modelsMatch[1]) {
      layouts.add(modelsMatch[1]);
      continue;
    }
    const uiMatch = /^ui\/([^/]+)\/ui_track\.json$/i.exec(relPath);
    if (uiMatch && uiMatch[1]) {
      layouts.add(uiMatch[1]);
    }
  }
  return Array.from(layouts).sort((a, b) => a.localeCompare(b));
}

export function hasRootTrackLayout(bundle: TrackBundle): boolean {
  for (const relPath of bundle.files.keys()) {
    const lower = relPath.toLowerCase();
    if (lower === 'models.ini' || lower.startsWith('data/')) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the primary/base `.kn5` file inside a TrackBundle for the active layout.
 */
export function resolveBaseKn5Info(
  bundle: TrackBundle,
): { path: string; bytes: Uint8Array } | null {
  const layoutPaths = resolveLayoutPaths(bundle);
  const modelsIniText = getBundleTextFile(bundle, layoutPaths.modelsIniPath);
  if (modelsIniText) {
    try {
      const cfg = parseModelsIni(modelsIniText);
      for (const entry of cfg.models) {
        if (!entry.file) continue;
        const found = findBundleFileCaseInsensitive(bundle, entry.file);
        if (found) {
          return { path: found.actualPath, bytes: found.data };
        }
      }
    } catch {
      // fall through to heuristic lookup
    }
  }

  const byId = findBundleFileCaseInsensitive(bundle, `${bundle.trackId}.kn5`);
  if (byId) {
    return { path: byId.actualPath, bytes: byId.data };
  }

  const rootKn5s = Array.from(bundle.files.entries())
    .filter(([rel]) => !rel.includes('/') && rel.toLowerCase().endsWith('.kn5'))
    .sort(([a], [b]) => a.localeCompare(b));
  const firstRoot = rootKn5s[0];
  if (firstRoot) {
    return { path: firstRoot[0], bytes: firstRoot[1] };
  }

  const anyKn5s = Array.from(bundle.files.entries())
    .filter(([rel]) => rel.toLowerCase().endsWith('.kn5'))
    .sort(([a], [b]) => a.localeCompare(b));
  const firstAny = anyKn5s[0];
  if (firstAny) {
    return { path: firstAny[0], bytes: firstAny[1] };
  }

  return null;
}

export function isZipArchiveBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

export function isKn5HeaderMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x73 && // s
    bytes[1] === 0x63 && // c
    bytes[2] === 0x36 && // 6
    bytes[3] === 0x39 && // 9
    bytes[4] === 0x36 && // 6
    bytes[5] === 0x39 // 9
  );
}

export function isStandaloneKn5File(filename: string, bytes: Uint8Array): boolean {
  if (isZipArchiveBytes(bytes)) return false;
  if (filename.toLowerCase().endsWith('.kn5')) return true;
  if (isKn5HeaderMagic(bytes)) return true;
  if (detectKn5Encryption(bytes).encrypted) return true;
  return false;
}

export function createBundleFromStandaloneKn5(filename: string, bytes: Uint8Array): TrackBundle {
  const trackId = sanitizeTrackIdFromName(filename, 'imported_track');
  const kn5Name = `${trackId}.kn5`;
  const files = new Map<string, Uint8Array>();
  files.set(kn5Name, new Uint8Array(bytes));
  return { trackId, files };
}

export function sanitizeOverlayLayoutKey(layoutKey: string): string {
  const cleaned = layoutKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'overlay';
}

export function safeNormalizeLower(rawPath: string): string | null {
  try {
    return normalizeRelPath(rawPath).toLowerCase();
  } catch {
    return null;
  }
}

function isIdentityTransform(m: Float32Array | undefined): boolean {
  if (!m || m.length !== 16) return true;
  const eps = 1e-5;
  return (
    Math.abs((m[0] ?? 1) - 1) <= eps &&
    Math.abs(m[1] ?? 0) <= eps &&
    Math.abs(m[2] ?? 0) <= eps &&
    Math.abs(m[3] ?? 0) <= eps &&
    Math.abs(m[4] ?? 0) <= eps &&
    Math.abs((m[5] ?? 1) - 1) <= eps &&
    Math.abs(m[6] ?? 0) <= eps &&
    Math.abs(m[7] ?? 0) <= eps &&
    Math.abs(m[8] ?? 0) <= eps &&
    Math.abs(m[9] ?? 0) <= eps &&
    Math.abs((m[10] ?? 1) - 1) <= eps &&
    Math.abs(m[11] ?? 0) <= eps &&
    Math.abs(m[12] ?? 0) <= eps &&
    Math.abs(m[13] ?? 0) <= eps &&
    Math.abs(m[14] ?? 0) <= eps &&
    Math.abs((m[15] ?? 1) - 1) <= eps
  );
}

function collectUpperNodeNames(node: Kn5Node, out: Set<string>): void {
  out.add(node.name.toUpperCase());
  for (const child of node.children) {
    collectUpperNodeNames(child, out);
  }
}

function collectUsedMaterialIds(node: Kn5Node, out: Set<number>): void {
  if (node.nodeClass !== 1 && node.materialId >= 0) {
    out.add(node.materialId);
  }
  for (const child of node.children) {
    collectUsedMaterialIds(child, out);
  }
}

/**
 * Recursively strips any descendant node whose name (case-insensitive) appears in
 * `removeSet`, returning a new immutable tree without mutating the original nodes.
 */
export function stripNodesByUpperName<T extends Kn5Node>(
  node: T,
  removeSet: ReadonlySet<string>,
): T {
  if (removeSet.size === 0 || node.children.length === 0) {
    return node;
  }
  let changed = false;
  const nextChildren: Kn5Node[] = [];
  for (const child of node.children) {
    if (removeSet.has(child.name.toUpperCase())) {
      changed = true;
      continue;
    }
    const strippedChild = stripNodesByUpperName(child, removeSet);
    if (strippedChild !== child) {
      changed = true;
    }
    nextChildren.push(strippedChild);
  }
  if (!changed) {
    return node;
  }
  return {
    ...node,
    children: nextChildren,
  };
}

/**
 * Pure non-mutating merger for combining a prior persisted `overlay_*.kn5` scene with a
 * newly compiled overlay scene:
 * - Strips any prior nodes overridden by `incomingObjects` (e.g. `AC_HOTLAP_START_0`,
 *   `AC_TIME_*_L/R`, `AC_AB_*_L/R`, or exact uppercase matching names).
 * - Preserves all prior overlay textures, materials, meshes, and dummies (e.g. `AC_PIT_8`).
 * - Appends unique new textures and any referenced new overlay materials with remapped `materialId`.
 * - Flattens `nextOverlayScene.root.children` directly into `mergedRoot.children` with unique
 *   node names so `OVERLAY_ROOT` is never nested inside `OVERLAY_ROOT`.
 */
export function mergePersistedOverlayScene(
  priorScene: Kn5Scene,
  nextOverlayScene: Kn5Scene,
  incomingObjects: readonly OverlayObject[],
): Kn5Scene {
  const overrideNamesUpper = new Set<string>();
  for (const obj of incomingObjects) {
    const trimmed = obj.name.trim();
    if (trimmed.length > 0) {
      overrideNamesUpper.add(trimmed.toUpperCase());
    }
  }

  const cleanedPriorRoot = stripNodesByUpperName(priorScene.root, overrideNamesUpper);

  const textures = priorScene.textures.map((t) => ({ ...t }));
  const seenTexturesLower = new Set(
    textures.filter((t) => t.type !== 0).map((t) => t.name.toLowerCase()),
  );
  for (const ovTex of nextOverlayScene.textures) {
    const lower = ovTex.name.toLowerCase();
    if (!seenTexturesLower.has(lower)) {
      if (ovTex.type !== 0) {
        seenTexturesLower.add(lower);
      }
      textures.push({ ...ovTex });
    }
  }

  const usedOverlayMatIds = new Set<number>();
  for (const child of nextOverlayScene.root.children) {
    collectUsedMaterialIds(child, usedOverlayMatIds);
  }

  const materials = [...priorScene.materials];
  const matIdMap = new Map<number, number>();
  for (let i = 0; i < nextOverlayScene.materials.length; i += 1) {
    if (!usedOverlayMatIds.has(i)) continue;
    const mat = nextOverlayScene.materials[i]!;
    matIdMap.set(i, materials.length);
    materials.push({ ...mat });
  }

  const priorRootIsIdentity = isIdentityTransform(cleanedPriorRoot.transform);
  const nextRootIsIdentity = isIdentityTransform(nextOverlayScene.root.transform);

  const usedNamesUpper = new Set<string>();
  collectUpperNodeNames(cleanedPriorRoot, usedNamesUpper);
  if (!priorRootIsIdentity) {
    usedNamesUpper.add('OVERLAY_ROOT');
  }

  const allocateUniqueName = (rawName: string): string => {
    const base = rawName.trim() || 'OVERLAY_NODE';
    if (!usedNamesUpper.has(base.toUpperCase())) {
      usedNamesUpper.add(base.toUpperCase());
      return base;
    }
    let idx = 1;
    while (usedNamesUpper.has(`${base}_ovl${idx}`.toUpperCase())) {
      idx += 1;
    }
    const next = `${base}_ovl${idx}`;
    usedNamesUpper.add(next.toUpperCase());
    return next;
  };

  const remapNode = (node: Kn5Node): Kn5Node => {
    const name = allocateUniqueName(node.name);
    const children = node.children.map(remapNode);
    if (node.nodeClass === 1) {
      return {
        ...node,
        name,
        children,
      };
    }
    const remappedMatId =
      node.materialId >= 0 ? (matIdMap.get(node.materialId) ?? node.materialId) : node.materialId;
    return {
      ...node,
      name,
      materialId: remappedMatId,
      children,
    };
  };

  const incomingChildren: Kn5Node[] = nextRootIsIdentity
    ? nextOverlayScene.root.children.map(remapNode)
    : [
        {
          nodeClass: 1,
          name: allocateUniqueName('OVERLAY_GROUP'),
          active: nextOverlayScene.root.active,
          transform: new Float32Array(nextOverlayScene.root.transform),
          children: nextOverlayScene.root.children.map(remapNode),
        },
      ];

  let mergedRoot: Kn5DummyNode;
  if (priorRootIsIdentity) {
    mergedRoot = {
      ...cleanedPriorRoot,
      children: [...cleanedPriorRoot.children, ...incomingChildren],
    };
  } else {
    const priorGroup: Kn5DummyNode = {
      ...cleanedPriorRoot,
      name: allocateUniqueName('PRIOR_OVERLAY_GROUP'),
    };
    mergedRoot = {
      nodeClass: 1,
      name: 'OVERLAY_ROOT',
      active: true,
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      children: [priorGroup, ...incomingChildren],
    };
  }

  return {
    ...priorScene,
    version: 5,
    textures,
    materials,
    root: mergedRoot,
  };
}

/**
 * Builds the effective Edit-Mode TrackBundle ready for validation or export:
 * - In `overlay` or `encrypted-readonly` mode: base `.kn5` is strictly preserved
 *   byte-for-byte from `baseKn5OriginalBytes`, and any per-layout `overlayObjects`
 *   compile into `overlay_<cleanLayout>.kn5` wired via `models*.ini`.
 * - In `direct` mode: if `kn5Dirty && kn5Scene`, repacks the base `.kn5` via `writeKn5`.
 */
export async function buildEffectiveEditBundle(
  m4: M4ExtensionState,
  client: StudioWorkerClient,
  options?: WorkerCallOptions,
): Promise<TrackBundle> {
  if (!m4.existingBundle) {
    throw new Error('No existing track bundle is loaded.');
  }

  const outBundle = cloneTrackBundle(m4.existingBundle);

  // Direct Edit repack when base KN5 has been modified
  if (m4.editMode === 'direct' && m4.kn5Dirty && m4.kn5Scene && m4.baseKn5Path) {
    const repacked = await client.writeKn5(m4.kn5Scene, undefined, options);
    outBundle.files.set(m4.baseKn5Path, repacked);
  } else if (m4.baseKn5Path && m4.baseKn5OriginalBytes) {
    // Strictly guarantee byte-for-byte identity of base .kn5 in overlay/encrypted/clean modes
    outBundle.files.set(m4.baseKn5Path, new Uint8Array(m4.baseKn5OriginalBytes));
  }

  // Merge per-layout overlays with the active layout's live overlayObjects
  const activeLayoutKey = getOverlayLayoutKey(outBundle.layoutId);
  const overlaysByLayout: Record<string, OverlayObject[]> = {
    ...m4.overlayObjectsByLayout,
    [activeLayoutKey]: m4.overlayObjects,
  };

  let compiledAnyOverlay = false;
  const sortedLayoutKeys = Object.keys(overlaysByLayout).sort((a, b) => a.localeCompare(b));
  for (const layoutKey of sortedLayoutKeys) {
    const objects = overlaysByLayout[layoutKey];
    if (!objects || objects.length === 0) continue;

    const targetLayoutId = layoutKey === ROOT_LAYOUT_KEY ? undefined : layoutKey;
    const layoutScopeBundle: TrackBundle = {
      trackId: outBundle.trackId,
      layoutId: targetLayoutId,
      files: outBundle.files,
    };
    const layoutPaths = resolveLayoutPaths(layoutScopeBundle);
    const existingModelsText = getBundleTextFile(outBundle, layoutPaths.modelsIniPath);
    const fallbackBaseModel =
      resolveBaseKn5Info(layoutScopeBundle)?.path ?? m4.baseKn5Path ?? `${outBundle.trackId}.kn5`;
    const existingModelsCfg: ModelsIniConfig = existingModelsText
      ? parseModelsIni(existingModelsText)
      : {
          models: [
            {
              file: fallbackBaseModel,
              position: [0, 0, 0],
              rotation: [0, 0, 0],
            },
          ],
          dynamicObjects: [],
        };

    const compileLayoutKey = targetLayoutId ?? 'overlay';
    const compiledOverlay = await client.compileOverlayKn5(
      objects,
      outBundle.trackId,
      compileLayoutKey,
      existingModelsCfg,
      options,
    );

    // Match the exact expected overlay filename case-insensitively (never grab a non-overlay trailing model)
    const expectedOverlayName = `overlay_${sanitizeOverlayLayoutKey(compileLayoutKey)}.kn5`;
    let overlayFileName = expectedOverlayName;
    try {
      const parsedOut = parseModelsIni(compiledOverlay.modelsIniText);
      const matched = parsedOut.models.find(
        (m) => safeNormalizeLower(m.file) === expectedOverlayName.toLowerCase(),
      );
      if (matched?.file) {
        overlayFileName = normalizeRelPath(matched.file);
      }
    } catch {
      // keep expectedOverlayName
    }

    // Preserve prior persisted overlay KN5 contents (e.g. AC_PIT_8 from an earlier Overlay Mode session)
    let finalOverlayBytes = compiledOverlay.overlayKn5;
    const baseKn5Lower = m4.baseKn5Path ? safeNormalizeLower(m4.baseKn5Path) : null;
    const priorLookup = findBundleFileCaseInsensitive(outBundle, overlayFileName);
    if (priorLookup && safeNormalizeLower(priorLookup.actualPath) !== baseKn5Lower) {
      try {
        const priorParsed = await client.parseKn5(priorLookup.data, options);
        if (priorParsed.ok) {
          const mergedOverlayScene = mergePersistedOverlayScene(
            priorParsed.scene,
            compiledOverlay.scene,
            objects,
          );
          finalOverlayBytes = await client.writeKn5(mergedOverlayScene, undefined, options);
        }
      } catch (err) {
        if (options?.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err;
        }
        // Corrupt/unparseable prior overlay falls back cleanly to freshly compiled overlayKn5
      }
    }

    const overlayFileLower = normalizeRelPath(overlayFileName).toLowerCase();
    for (const existingKey of Array.from(outBundle.files.keys())) {
      if (safeNormalizeLower(existingKey) === overlayFileLower) {
        outBundle.files.delete(existingKey);
      }
    }
    outBundle.files.set(overlayFileName, finalOverlayBytes);
    setBundleTextFile(outBundle, layoutPaths.modelsIniPath, compiledOverlay.modelsIniText);
    compiledAnyOverlay = true;
  }

  // Re-assert untouched base KN5 bytes in overlay / encrypted-readonly modes
  if (compiledAnyOverlay && m4.editMode !== 'direct' && m4.baseKn5Path && m4.baseKn5OriginalBytes) {
    outBundle.files.set(m4.baseKn5Path, new Uint8Array(m4.baseKn5OriginalBytes));
  }

  return outBundle;
}

/**
 * Compiles the current Create-Mode TrackProject via worker and merges any
 * Create-mode file overrides (e.g., manual models.ini / map.ini edits or binary auto-fixes).
 */
export async function buildEffectiveCreateBundle(
  project: TrackProject,
  m4: M4ExtensionState,
  client: StudioWorkerClient,
  options?: WorkerCallOptions,
): Promise<CompiledTrackResult> {
  const includeCsp = Boolean(project.exportSettings?.includeCspConfig);

  const compiled = await client.compileTrackProject(
    project,
    {
      textureFormat: m4.exportTextureFormat,
      includeCspConfig: includeCsp,
      target: m4.validationTarget,
    },
    options,
  );

  const overrideEntries = Object.entries(m4.createBundleFileOverrides);
  const hasUiOverride = overrideEntries.some(
    ([relPath]) => normalizeRelPath(relPath).toLowerCase() === 'ui/ui_track.json',
  );

  let patchedUiText: string | null = null;
  if (!hasUiOverride) {
    const compiledUiText = getBundleTextFile(compiled.bundle, 'ui/ui_track.json');
    if (compiledUiText !== undefined) {
      try {
        const compiledUi = parseUiTrackJson(compiledUiText);
        const pitboxesDiverged = project.uiMeta.pitboxes !== compiledUi.pitboxes;
        const nameCleared = project.uiMeta.name.trim().length === 0;
        if (pitboxesDiverged || nameCleared) {
          patchedUiText = serializeUiTrackJson({
            ...compiledUi,
            ...(pitboxesDiverged ? { pitboxes: project.uiMeta.pitboxes } : {}),
            ...(nameCleared ? { name: project.uiMeta.name } : {}),
          });
        }
      } catch {
        // Keep compiled ui/ui_track.json if unparseable
      }
    }
  }

  if (patchedUiText !== null || overrideEntries.length > 0) {
    const mergedBundle = cloneTrackBundle(compiled.bundle);
    if (patchedUiText !== null) {
      setBundleTextFile(mergedBundle, 'ui/ui_track.json', patchedUiText);
    }
    for (const [relPath, bytes] of overrideEntries) {
      const normPath = normalizeRelPath(relPath);
      const normLower = normPath.toLowerCase();
      let targetKey: string | null = null;
      for (const existingKey of Array.from(mergedBundle.files.keys())) {
        if (normalizeRelPath(existingKey).toLowerCase() === normLower) {
          if (targetKey === null) {
            targetKey = existingKey;
          } else {
            mergedBundle.files.delete(existingKey);
          }
        }
      }
      mergedBundle.files.set(targetKey ?? normPath, new Uint8Array(bytes));
    }
    const validation = await client.validateTrackBundle(
      mergedBundle,
      { target: m4.validationTarget },
      options,
    );
    return {
      ...compiled,
      bundle: mergedBundle,
      validation,
    };
  }

  return compiled;
}

export function triggerBrowserDownload(
  bytes: Uint8Array,
  filename: string,
  mimeType: string,
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}
