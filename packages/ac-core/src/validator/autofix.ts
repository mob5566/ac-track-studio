import {
  AI_MIN_BORDER_METERS,
  KN5_MAX_VERTICES,
  VALIDATION_AUTOFIX_IDS,
  type AiDetailPoint,
  type AiIdealPoint,
  type Kn5Node,
  type Kn5Scene,
  type TrackBundle,
  type UiTrackJson,
  type Vec3,
} from '../types/index.js';
import { parseAiSpline, writeAiSpline } from '../ai/index.js';
import {
  cloneTrackBundle,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  resolveLayoutPaths,
  setBundleTextFile,
} from '../bundle/track-bundle.js';
import { parseCameraFacingIni, serializeCameraFacingIni } from '../configs/camera-facing-ini.js';
import { parseCamerasIni, serializeCamerasIni } from '../configs/cameras-ini.js';
import { parseMapIni, serializeMapIni } from '../configs/map-ini.js';
import { parseModelsIni, serializeModelsIni } from '../configs/models-ini.js';
import { parseSurfacesIni, serializeSurfacesIni } from '../configs/surfaces-ini.js';
import { parseUiTrackJson, serializeUiTrackJson } from '../configs/ui-track-json.js';
import {
  DDS_MAGIC,
  decodeDds,
  encodeDds,
  inspectPngDimensions,
  validateDdsPayload,
} from '../dds/index.js';
import { computeBoundingSphere, parseKn5, sanitizeKn5Scene, writeKn5 } from '../kn5/index.js';
import {
  buildPhysicsSurfaceKeyPattern,
  detectWallCoincidentOppositeTriangles,
  discoverPureMultiLayouts,
  isMeshLikeNode,
  resolveActiveKn5Paths,
  traverseSceneNodes,
} from './helpers.js';

function isDdsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === DDS_MAGIC;
}

function createFallbackNeutralDds(): Uint8Array {
  const width = 4;
  const height = 4;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 160;
    data[i * 4 + 1] = 160;
    data[i * 4 + 2] = 160;
    data[i * 4 + 3] = 255;
  }
  return encodeDds({ width, height, data }, { format: 'DXT5', mipmaps: true });
}

function normalizeMat4UnitScale(m: Float32Array): void {
  // Normalize each 3D basis row vector to unit length, preserving translation [12..14] and [15]=1
  const normalizeRow = (offset: number, fallback: Vec3): void => {
    const x = m[offset]!;
    const y = m[offset + 1]!;
    const z = m[offset + 2]!;
    const len = Math.hypot(x, y, z);
    if (len > 1e-6 && Number.isFinite(len)) {
      m[offset] = x / len;
      m[offset + 1] = y / len;
      m[offset + 2] = z / len;
    } else {
      m[offset] = fallback[0];
      m[offset + 1] = fallback[1];
      m[offset + 2] = fallback[2];
    }
    m[offset + 3] = 0;
  };
  normalizeRow(0, [1, 0, 0]);
  normalizeRow(4, [0, 1, 0]);
  normalizeRow(8, [0, 0, 1]);
  if (!Number.isFinite(m[12]!)) m[12] = 0;
  if (!Number.isFinite(m[13]!)) m[13] = 0;
  if (!Number.isFinite(m[14]!)) m[14] = 0;
  m[15] = 1;
}

function collectDeduplicatedKn5Paths(
  bundle: TrackBundle,
  layoutIds?: readonly string[]
): string[] {
  const deduped: string[] = [];
  const seenLower = new Set<string>();
  const addFrom = (targetBundle: TrackBundle): void => {
    const { paths } = resolveActiveKn5Paths(targetBundle);
    for (const p of paths) {
      const lookup = findBundleFileCaseInsensitive(bundle, p);
      const canonical = lookup ? lookup.actualPath : p;
      const key = canonical.toLowerCase();
      if (!seenLower.has(key)) {
        seenLower.add(key);
        deduped.push(canonical);
      }
    }
  };
  if (layoutIds && layoutIds.length > 0) {
    for (const layoutId of layoutIds) {
      addFrom({ ...bundle, layoutId });
    }
  } else {
    addFrom(bundle);
  }
  return deduped;
}

function collectExtraSurfaceKeys(
  bundle: TrackBundle,
  layoutIds?: readonly string[]
): string[] {
  const keys = new Set<string>();
  const addFrom = (targetBundle: TrackBundle): void => {
    const layout = resolveLayoutPaths(targetBundle);
    const surfText = getBundleTextFile(bundle, `${layout.dataDir}/surfaces.ini`);
    if (!surfText) return;
    for (const s of parseSurfacesIni(surfText)) {
      if (s.key.trim().length > 0) {
        keys.add(s.key);
      }
    }
  };
  if (layoutIds && layoutIds.length > 0) {
    for (const layoutId of layoutIds) {
      addFrom({ ...bundle, layoutId });
    }
  } else {
    addFrom(bundle);
  }
  return Array.from(keys);
}

/**
 * Checks whether a KN5 scene actually contains defects targeted by `fixId`
 * so clean-validating sibling KN5s (such as untouched v6 base KN5s in Overlay Mode,
 * including meshes with harmless collinear sliver visual triangles) remain
 * byte-for-byte identical.
 */
function sceneNeedsSanitization(scene: Kn5Scene, fixId: string): boolean {
  const seenNames = new Set<string>();
  let needsFix = false;

  const visit = (node: Kn5Node): void => {
    if (needsFix) return;

    if (fixId === VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES) {
      if (node.name.trim().length === 0 || seenNames.has(node.name)) {
        needsFix = true;
        return;
      }
      seenNames.add(node.name);
    } else if (isMeshLikeNode(node)) {
      const vCount = node.vertexCount;
      if (fixId === VALIDATION_AUTOFIX_IDS.FIX_KN5_SPLIT_MESHES) {
        if (vCount > KN5_MAX_VERTICES || node.indices.length % 3 !== 0) {
          needsFix = true;
          return;
        }
        for (let i = 0; i < node.indices.length; i++) {
          const idx = node.indices[i]!;
          if (idx > KN5_MAX_VERTICES || idx >= vCount) {
            needsFix = true;
            return;
          }
        }
      } else if (fixId === VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS) {
        for (let i = 0; i < vCount * 3; i++) {
          if (!Number.isFinite(node.positions[i]!)) {
            needsFix = true;
            return;
          }
        }
        for (let i = 0; i < vCount * 2; i++) {
          if (!Number.isFinite(node.uvs[i]!)) {
            needsFix = true;
            return;
          }
        }
        for (let v = 0; v < vCount; v++) {
          const nx = node.normals[v * 3]!;
          const ny = node.normals[v * 3 + 1]!;
          const nz = node.normals[v * 3 + 2]!;
          const lenSq = nx * nx + ny * ny + nz * nz;
          if (!Number.isFinite(lenSq) || lenSq < 1e-8) {
            needsFix = true;
            return;
          }
        }
      }
    }

    for (const child of node.children) {
      visit(child);
      if (needsFix) return;
    }
  };

  visit(scene.root);
  return needsFix;
}

function mutateAllActiveKn5s(
  bundle: TrackBundle,
  mutator: (scene: Kn5Scene, kn5Path: string) => boolean,
  writeOpts?: { sanitize?: boolean },
  activePaths?: readonly string[]
): void {
  const paths = activePaths ?? collectDeduplicatedKn5Paths(bundle);
  const seenActualPaths = new Set<string>();
  for (const p of paths) {
    const lookup = findBundleFileCaseInsensitive(bundle, p);
    if (!lookup) continue;
    const key = lookup.actualPath.toLowerCase();
    if (seenActualPaths.has(key)) continue;
    seenActualPaths.add(key);
    const parsed = parseKn5(lookup.data);
    if (!parsed.ok) continue;
    const changed = mutator(parsed.scene, lookup.actualPath);
    if (changed) {
      const updated = writeKn5(parsed.scene, {
        sanitize: writeOpts?.sanitize ?? false,
        recomputeBoundingSpheres: true,
      });
      bundle.files.set(lookup.actualPath, updated);
    }
  }
}

function visitAllNodes(node: Kn5Node, fn: (n: Kn5Node) => void): void {
  fn(node);
  for (const child of node.children) {
    visitAllNodes(child, fn);
  }
}

function visitNodesWithAncestors(
  node: Kn5Node,
  ancestors: Kn5Node[],
  fn: (n: Kn5Node, pathAncestors: readonly Kn5Node[]) => void
): void {
  fn(node, ancestors);
  ancestors.push(node);
  for (const child of node.children) {
    visitNodesWithAncestors(child, ancestors, fn);
  }
  ancestors.pop();
}

const KN5_AND_DDS_AUTOFIX_IDS = new Set<string>([
  VALIDATION_AUTOFIX_IDS.FIX_KN5_SPLIT_MESHES,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_COLLIDERS,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_FIX_PHYSICS_PREFIX,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_SPAWNS,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_STRIP_WALL_BACKFACES,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES,
  VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_REMOVE_AC_CREW_DDS,
  VALIDATION_AUTOFIX_IDS.FIX_KN5_ATTACH_FALLBACK_TEXTURE,
]);

function makeDefaultUiTrackJson(trackId: string): UiTrackJson {
  return {
    name: trackId.replace(/_/g, ' ').trim() || 'Untitled Track',
    description: 'Created with AC Track Studio',
    tags: ['circuit'],
    geotags: ['0', '0'],
    country: 'Unknown',
    city: 'Unknown',
    length: '1000',
    width: '12',
    pitboxes: '1',
    run: 'clockwise',
    author: 'AC Track Studio',
    version: '1.0',
  };
}

/**
 * Pure, immutable, idempotent auto-fix engine for AC Compliance Validator issues.
 * Unknown `fixId` returns a deep clone of `bundle` unchanged without throwing.
 */
export function applyValidationAutoFix(bundle: TrackBundle, fixId: string): TrackBundle {
  const out = cloneTrackBundle(bundle);
  const discoveredLayouts = discoverPureMultiLayouts(out);

  // Bundle-global fixes execute once regardless of single vs multi-layout structure
  if (fixId === VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID) {
    const oldId = out.trackId;
    const normalized =
      oldId
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'custom_track';
    if (normalized !== oldId) {
      out.trackId = normalized;
      const oldKn5 = `${oldId}.kn5`;
      const newKn5 = `${normalized}.kn5`;
      let oldLookup = findBundleFileCaseInsensitive(out, oldKn5);
      if (!oldLookup) {
        const hasAnyModelsIni = Array.from(out.files.keys()).some((k) =>
          /^models(?:_[^/]+)?\.ini$/i.test(k)
        );
        if (!hasAnyModelsIni) {
          const rootKn5s = Array.from(out.files.keys()).filter(
            (k) => !k.includes('/') && k.toLowerCase().endsWith('.kn5')
          );
          if (rootKn5s.length === 1) {
            const solePath = rootKn5s[0]!;
            oldLookup = {
              exactMatch: false,
              actualPath: solePath,
              data: out.files.get(solePath)!,
            };
          }
        }
      }
      const existingNewLookup = findBundleFileCaseInsensitive(out, newKn5);
      if (
        oldLookup &&
        (!existingNewLookup || existingNewLookup.actualPath === oldLookup.actualPath)
      ) {
        out.files.delete(oldLookup.actualPath);
        out.files.set(newKn5, oldLookup.data);

        const oldKn5Lower = oldKn5.toLowerCase();
        const actualOldLower = oldLookup.actualPath.toLowerCase();
        for (const fileKey of Array.from(out.files.keys())) {
          if (!/^models(?:_[^/]+)?\.ini$/i.test(fileKey)) continue;
          const text = getBundleTextFile(out, fileKey);
          if (text === undefined) continue;
          const cfg = parseModelsIni(text);
          let changed = false;
          for (const entry of cfg.models) {
            const entryLower = entry.file.toLowerCase();
            if (entryLower === oldKn5Lower || entryLower === actualOldLower) {
              entry.file = newKn5;
              changed = true;
            }
          }
          if (changed) {
            setBundleTextFile(out, fileKey, serializeModelsIni(cfg));
          }
        }
      }
    }
    return out;
  }

  if (fixId === VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_REMOVE_ROOT_UI) {
    const hasRootModels = Array.from(out.files.keys()).some(
      (k) => k.toLowerCase() === 'models.ini'
    );
    if ((out.layoutId || discoveredLayouts.length > 0) && !hasRootModels) {
      for (const key of Array.from(out.files.keys())) {
        if (key.toLowerCase() === 'ui/ui_track.json') {
          out.files.delete(key);
        }
      }
    }
    return out;
  }

  // L1: Symmetric pure multi-layout handling when layoutId is omitted
  if (discoveredLayouts.length > 0) {
    if (fixId === VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT) {
      for (const layoutId of discoveredLayouts) {
        const layoutPaths = resolveLayoutPaths({ ...out, layoutId });
        const uiPath = `${layoutPaths.uiDir}/ui_track.json`;
        const existingText = getBundleTextFile(out, uiPath);
        let needsCreate = existingText === undefined;
        if (existingText !== undefined) {
          try {
            parseUiTrackJson(existingText);
          } catch {
            needsCreate = true;
          }
        }
        if (needsCreate) {
          setBundleTextFile(out, uiPath, serializeUiTrackJson(makeDefaultUiTrackJson(out.trackId)));
        }
      }
      return out;
    }

    if (KN5_AND_DDS_AUTOFIX_IDS.has(fixId)) {
      const dedupKn5Paths = collectDeduplicatedKn5Paths(out, discoveredLayouts);
      const unionSurfaceKeys = collectExtraSurfaceKeys(out, discoveredLayouts);
      applyKn5OrDdsAutoFix(out, fixId, dedupKn5Paths, unionSurfaceKeys);
      return out;
    }

    for (const layoutId of discoveredLayouts) {
      applySingleLayoutConfigAutoFix(out, { ...out, layoutId }, fixId);
    }
    return out;
  }

  // Single-layout or explicit layoutId
  if (KN5_AND_DDS_AUTOFIX_IDS.has(fixId)) {
    const activePaths = collectDeduplicatedKn5Paths(out);
    const extraKeys = collectExtraSurfaceKeys(out);
    applyKn5OrDdsAutoFix(out, fixId, activePaths, extraKeys);
    return out;
  }

  applySingleLayoutConfigAutoFix(out, out, fixId);
  return out;
}

function applySingleLayoutConfigAutoFix(
  out: TrackBundle,
  layoutView: TrackBundle,
  fixId: string
): void {
  const layout = resolveLayoutPaths(layoutView);

  switch (fixId) {
    case VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME: {
      const path = `${layout.dataDir}/surfaces.ini`;
      const text = getBundleTextFile(out, path);
      if (text !== undefined) {
        const surfaces = parseSurfacesIni(text).map((s) =>
          !s.isValidTrack && !s.isPitlane && s.blackFlagTime <= 0
            ? { ...s, blackFlagTime: 5 }
            : s
        );
        setBundleTextFile(out, path, serializeSurfacesIni(surfaces));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_SURFACE_PIT_ORDER: {
      const path = `${layout.dataDir}/surfaces.ini`;
      const text = getBundleTextFile(out, path);
      if (text !== undefined) {
        const surfaces = parseSurfacesIni(text);
        const nonPit = surfaces.filter((s) => !s.isPitlane && s.key.toUpperCase() !== 'PIT');
        const pit = surfaces.filter((s) => s.isPitlane || s.key.toUpperCase() === 'PIT');
        setBundleTextFile(out, path, serializeSurfacesIni([...nonPit, ...pit]));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_SURFACE_VANILLA_WAV_PITCH: {
      const path = `${layout.dataDir}/surfaces.ini`;
      const text = getBundleTextFile(out, path);
      if (text !== undefined) {
        const surfaces = parseSurfacesIni(text).map((s) =>
          typeof s.wavPitch === 'string' && !Number.isFinite(Number(s.wavPitch))
            ? { ...s, wavPitch: 0 }
            : s
        );
        setBundleTextFile(out, path, serializeSurfacesIni(surfaces));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT: {
      const path = `${layout.uiDir}/ui_track.json`;
      setBundleTextFile(out, path, serializeUiTrackJson(makeDefaultUiTrackJson(out.trackId)));
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME: {
      const path = `${layout.uiDir}/ui_track.json`;
      const text = getBundleTextFile(out, path);
      if (text !== undefined) {
        try {
          const ui = parseUiTrackJson(text);
          if (!ui.name || ui.name.trim().length === 0) {
            ui.name = out.trackId.replace(/_/g, ' ').trim() || 'Untitled Track';
            setBundleTextFile(out, path, serializeUiTrackJson(ui));
          }
        } catch {
          // Malformed JSON handled by FIX_UI_CREATE_DEFAULT
        }
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES: {
      const path = `${layout.uiDir}/ui_track.json`;
      const text = getBundleTextFile(out, path);
      if (text !== undefined) {
        try {
          const ui = parseUiTrackJson(text);
          const pitNames = new Set<string>();
          const { paths } = resolveActiveKn5Paths(layoutView);
          for (const p of paths) {
            const lookup = findBundleFileCaseInsensitive(out, p);
            if (!lookup) continue;
            const parsed = parseKn5(lookup.data);
            if (!parsed.ok) continue;
            for (const item of traverseSceneNodes(parsed.scene)) {
              if (item.node.nodeClass === 1 && item.effectiveActive && /^AC_PIT_\d+$/i.test(item.node.name)) {
                pitNames.add(item.node.name.toUpperCase());
              }
            }
          }
          ui.pitboxes = String(Math.max(1, pitNames.size));
          setBundleTextFile(out, path, serializeUiTrackJson(ui));
        } catch {
          // Malformed JSON handled by FIX_UI_CREATE_DEFAULT
        }
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_CAMERAS_SYNC_COUNT: {
      const path = `${layout.dataDir}/cameras.ini`;
      const text = getBundleTextFile(out, path);
      if (text !== undefined) {
        const cfg = parseCamerasIni(text);
        setBundleTextFile(out, path, serializeCamerasIni(cfg));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS: {
      const mapIniPath = `${layout.dataDir}/map.ini`;
      const text = getBundleTextFile(out, mapIniPath);
      if (text !== undefined) {
        const cfg = parseMapIni(text);
        if (!Number.isFinite(cfg.scaleFactor) || cfg.scaleFactor <= 0) cfg.scaleFactor = 1;
        const pngBytes = findBundleFileCaseInsensitive(out, layout.mapPath)?.data;
        if (pngBytes) {
          try {
            const dims = inspectPngDimensions(pngBytes);
            cfg.width = dims.width;
            cfg.height = dims.height;
          } catch {
            if (!Number.isFinite(cfg.width) || cfg.width <= 0) cfg.width = 512;
            if (!Number.isFinite(cfg.height) || cfg.height <= 0) cfg.height = 512;
          }
        } else {
          if (!Number.isFinite(cfg.width) || cfg.width <= 0) cfg.width = 512;
          if (!Number.isFinite(cfg.height) || cfg.height <= 0) cfg.height = 512;
        }
        setBundleTextFile(out, mapIniPath, serializeMapIni(cfg));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_MODELS_FIX_CASE: {
      const text = getBundleTextFile(out, layout.modelsIniPath);
      if (text !== undefined) {
        const cfg = parseModelsIni(text);
        let changed = false;
        for (const entry of cfg.models) {
          const lookup = findBundleFileCaseInsensitive(out, entry.file);
          if (lookup && !lookup.exactMatch) {
            entry.file = lookup.actualPath;
            changed = true;
          }
        }
        if (changed) {
          setBundleTextFile(out, layout.modelsIniPath, serializeModelsIni(cfg));
        }
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_CAMERA_FACING_DUMMY: {
      const camPath = `${layout.dataDir}/camera_facing.ini`;
      const text = getBundleTextFile(out, camPath);
      if (text !== undefined) {
        const dummyNames = new Set<string>();
        const { paths } = resolveActiveKn5Paths(layoutView);
        for (const p of paths) {
          const lookup = findBundleFileCaseInsensitive(out, p);
          if (!lookup) continue;
          const parsed = parseKn5(lookup.data);
          if (!parsed.ok) continue;
          visitAllNodes(parsed.scene.root, (node) => {
            if (node.nodeClass === 1) dummyNames.add(node.name);
          });
        }
        const entries = parseCameraFacingIni(text).filter((e) => !dummyNames.has(e.surface));
        setBundleTextFile(out, camPath, serializeCameraFacingIni(entries));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS: {
      const aiPath = `${layout.aiDir}/fast_lane.ai`;
      const aiLookup = findBundleFileCaseInsensitive(out, aiPath);
      if (aiLookup) {
        try {
          const spline = parseAiSpline(aiLookup.data);
          for (const d of spline.detailPoints) {
            if (!Number.isFinite(d.sideLeft) || d.sideLeft < AI_MIN_BORDER_METERS) {
              d.sideLeft = AI_MIN_BORDER_METERS;
            }
            if (!Number.isFinite(d.sideRight) || d.sideRight < AI_MIN_BORDER_METERS) {
              d.sideRight = AI_MIN_BORDER_METERS;
            }
          }
          out.files.set(aiLookup.actualPath, writeAiSpline(spline));
        } catch {
          // Skip corrupt AI file
        }
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_AI_DOWNSAMPLE: {
      const aiPath = `${layout.aiDir}/fast_lane.ai`;
      const aiLookup = findBundleFileCaseInsensitive(out, aiPath);
      if (aiLookup) {
        try {
          const spline = parseAiSpline(aiLookup.data);
          const targetCount = 8000;
          if (spline.idealPoints.length > targetCount) {
            const newIdeal: AiIdealPoint[] = [];
            const newDetail: AiDetailPoint[] = [];
            const srcLen = spline.idealPoints.length;
            let accLen = 0;
            for (let i = 0; i < targetCount; i++) {
              const srcIdx = Math.min(srcLen - 1, Math.floor((i * srcLen) / targetCount));
              const pt = spline.idealPoints[srcIdx]!;
              const det = spline.detailPoints[srcIdx]!;
              if (i > 0) {
                const prev = newIdeal[i - 1]!;
                accLen += Math.hypot(pt.x - prev.x, pt.y - prev.y, pt.z - prev.z);
              }
              newIdeal.push({ x: pt.x, y: pt.y, z: pt.z, length: accLen, id: i });
              newDetail.push({ ...det, length: accLen });
            }
            spline.idealPoints = newIdeal;
            spline.detailPoints = newDetail;
            spline.hasGrid = false;
            delete spline.trailingPayload;
            out.files.set(aiLookup.actualPath, writeAiSpline(spline));
          }
        } catch {
          // Skip corrupt AI file
        }
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0: {
      const aiPath = `${layout.aiDir}/fast_lane.ai`;
      const aiLookup = findBundleFileCaseInsensitive(out, aiPath);
      if (!aiLookup) return;
      const aiBytes = aiLookup.data;

      // Locate AC_TIME_0_L and AC_TIME_0_R world coordinates (including [MODEL_n] transforms)
      let posL: Vec3 | null = null;
      let posR: Vec3 | null = null;
      const { entries } = resolveActiveKn5Paths(layoutView);
      for (const entry of entries) {
        const lookup = findBundleFileCaseInsensitive(out, entry.path);
        if (!lookup) continue;
        const parsed = parseKn5(lookup.data);
        if (!parsed.ok) continue;
        for (const item of traverseSceneNodes(parsed.scene, entry.modelMatrix)) {
          if (item.node.nodeClass !== 1 || !item.effectiveActive) continue;
          const up = item.node.name.toUpperCase();
          if (up === 'AC_TIME_0_L') {
            posL = [item.worldMatrix[12]!, item.worldMatrix[13]!, item.worldMatrix[14]!];
          } else if (up === 'AC_TIME_0_R') {
            posR = [item.worldMatrix[12]!, item.worldMatrix[13]!, item.worldMatrix[14]!];
          }
        }
      }

      if (!posL || !posR) return;
      const midX = (posL[0] + posR[0]) * 0.5;
      const midZ = (posL[2] + posR[2]) * 0.5;

      try {
        const spline = parseAiSpline(aiBytes);
        const n = spline.idealPoints.length;
        if (n < 2) return;

        let bestIdx = 0;
        let bestDistSq = Infinity;
        for (let i = 0; i < n; i++) {
          const pt = spline.idealPoints[i]!;
          const dx = pt.x - midX;
          const dz = pt.z - midZ;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
          }
        }

        if (bestIdx !== 0) {
          const rotatedIdeal: AiIdealPoint[] = [];
          const rotatedDetail: AiDetailPoint[] = [];
          let accLen = 0;
          for (let i = 0; i < n; i++) {
            const srcIdx = (bestIdx + i) % n;
            const pt = spline.idealPoints[srcIdx]!;
            const det = spline.detailPoints[srcIdx]!;
            if (i > 0) {
              const prev = rotatedIdeal[i - 1]!;
              accLen += Math.hypot(pt.x - prev.x, pt.y - prev.y, pt.z - prev.z);
            }
            rotatedIdeal.push({ x: pt.x, y: pt.y, z: pt.z, length: accLen, id: i });
            rotatedDetail.push({ ...det, length: accLen });
          }
          spline.idealPoints = rotatedIdeal;
          spline.detailPoints = rotatedDetail;
          spline.hasGrid = false;
          delete spline.trailingPayload;
          out.files.set(aiLookup.actualPath, writeAiSpline(spline));
        }
      } catch {
        // Ignore corrupt AI spline
      }
      return;
    }

    default:
      return;
  }
}

function applyKn5OrDdsAutoFix(
  out: TrackBundle,
  fixId: string,
  activePaths: readonly string[],
  extraKeys: readonly string[]
): void {
  switch (fixId) {
    case VALIDATION_AUTOFIX_IDS.FIX_KN5_SPLIT_MESHES:
    case VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES:
    case VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS: {
      const seenActualPaths = new Set<string>();
      for (const p of activePaths) {
        const lookup = findBundleFileCaseInsensitive(out, p);
        if (!lookup) continue;
        const key = lookup.actualPath.toLowerCase();
        if (seenActualPaths.has(key)) continue;
        seenActualPaths.add(key);
        const parsed = parseKn5(lookup.data);
        if (!parsed.ok) continue;
        // L2: Skip rewriting clean sibling KN5s (e.g. untouched base KN5 in Overlay Mode)
        if (!sceneNeedsSanitization(parsed.scene, fixId)) continue;
        const sanitized = sanitizeKn5Scene(parsed.scene, {
          recomputeBoundingSpheres: true,
        }).scene;
        out.files.set(lookup.actualPath, writeKn5(sanitized, { sanitize: false }));
      }
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS: {
      mutateAllActiveKn5s(
        out,
        (scene) => {
          let changed = false;
          visitAllNodes(scene.root, (node) => {
            if (node.nodeClass === 2) {
              const sphere = computeBoundingSphere(node.positions);
              const [cx, cy, cz] = node.boundingSphereCenter;
              const storedSphereFinite =
                Number.isFinite(node.boundingSphereRadius) &&
                Number.isFinite(cx) &&
                Number.isFinite(cy) &&
                Number.isFinite(cz);
              let isStale: boolean;
              if (node.vertexCount === 0) {
                isStale = !storedSphereFinite || node.boundingSphereRadius < 0;
              } else {
                let maxStoredDist = 0;
                if (storedSphereFinite) {
                  for (let v = 0; v < node.vertexCount; v++) {
                    const dx = node.positions[v * 3]! - cx;
                    const dy = node.positions[v * 3 + 1]! - cy;
                    const dz = node.positions[v * 3 + 2]! - cz;
                    const d = Math.hypot(dx, dy, dz);
                    if (d > maxStoredDist) maxStoredDist = d;
                  }
                }
                isStale =
                  !storedSphereFinite ||
                  maxStoredDist > node.boundingSphereRadius + 0.5 ||
                  Math.abs(node.boundingSphereRadius - sphere.radius) >
                    Math.max(2, sphere.radius * 0.5);
              }
              if (isStale) {
                node.boundingSphereCenter = sphere.center;
                node.boundingSphereRadius = sphere.radius;
                changed = true;
              }
            }
          });
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_COLLIDERS: {
      const physicsRe = new RegExp(`^[1-9]\\d*(${buildPhysicsSurfaceKeyPattern(extraKeys)})`, 'i');
      mutateAllActiveKn5s(
        out,
        (scene) => {
          let changed = false;
          visitNodesWithAncestors(scene.root, [], (node, ancestors) => {
            if (isMeshLikeNode(node) && physicsRe.test(node.name)) {
              if (!node.active) {
                node.active = true;
                changed = true;
              }
              for (const anc of ancestors) {
                if (!anc.active) {
                  anc.active = true;
                  changed = true;
                }
              }
            }
          });
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_FIX_PHYSICS_PREFIX: {
      const keyPat = buildPhysicsSurfaceKeyPattern(extraKeys);
      const zeroRe = new RegExp(`^0(${keyPat})`, 'i');
      const noDigitRe = new RegExp(`^(${keyPat})(_|$)`, 'i');
      mutateAllActiveKn5s(
        out,
        (scene) => {
          const usedNames = new Set<string>();
          visitAllNodes(scene.root, (n) => {
            usedNames.add(n.name);
          });

          const allocateUniquePhysicsName = (rest: string): string => {
            let prefix = 1;
            while (usedNames.has(`${prefix}${rest}`)) {
              prefix++;
            }
            const candidate = `${prefix}${rest}`;
            usedNames.add(candidate);
            return candidate;
          };

          let changed = false;
          visitNodesWithAncestors(scene.root, [], (node, ancestors) => {
            if (!isMeshLikeNode(node) || /^VIS_/i.test(node.name)) return;
            if (zeroRe.test(node.name)) {
              node.name = allocateUniquePhysicsName(node.name.slice(1));
              node.active = true;
              for (const anc of ancestors) {
                if (!anc.active) anc.active = true;
              }
              changed = true;
            } else if (noDigitRe.test(node.name)) {
              node.name = allocateUniquePhysicsName(node.name);
              node.active = true;
              for (const anc of ancestors) {
                if (!anc.active) anc.active = true;
              }
              changed = true;
            }
          });
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_SPAWNS: {
      mutateAllActiveKn5s(
        out,
        (scene) => {
          let changed = false;
          visitNodesWithAncestors(scene.root, [], (node, ancestors) => {
            if (node.nodeClass === 1 && /^AC_/i.test(node.name)) {
              if (!node.active) {
                node.active = true;
                changed = true;
              }
              for (const anc of ancestors) {
                if (!anc.active) {
                  anc.active = true;
                  changed = true;
                }
              }
            }
          });
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_STRIP_WALL_BACKFACES: {
      const wallRe = /^[1-9]\d*WALL/i;
      mutateAllActiveKn5s(
        out,
        (scene) => {
          let changed = false;
          visitAllNodes(scene.root, (node) => {
            if (!isMeshLikeNode(node) || !wallRe.test(node.name)) return;
            const sticky = detectWallCoincidentOppositeTriangles(node);
            if (!sticky.hasOppositePairs) return;
            const triCount = Math.floor(node.indices.length / 3);
            const kept: number[] = [];
            for (let t = 0; t < triCount; t++) {
              if (sticky.oppositeTriangleIndices.has(t)) continue;
              kept.push(node.indices[t * 3]!, node.indices[t * 3 + 1]!, node.indices[t * 3 + 2]!);
            }
            node.indices = Uint16Array.from(kept);
            changed = true;
          });
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES: {
      mutateAllActiveKn5s(
        out,
        (scene) => {
          let changed = false;
          visitAllNodes(scene.root, (node) => {
            if (node.nodeClass !== 1) return;
            const m = node.transform;
            let hasNonFinite = false;
            for (let i = 0; i < 16; i++) {
              if (!Number.isFinite(m[i]!)) {
                hasNonFinite = true;
                break;
              }
            }
            const sx = Math.hypot(m[0]!, m[1]!, m[2]!);
            const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
            const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
            if (
              hasNonFinite ||
              !Number.isFinite(sx) ||
              !Number.isFinite(sy) ||
              !Number.isFinite(sz) ||
              Math.abs(sx - 1) > 0.01 ||
              Math.abs(sy - 1) > 0.01 ||
              Math.abs(sz - 1) > 0.01
            ) {
              normalizeMat4UnitScale(m);
              changed = true;
            }
          });
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS: {
      mutateAllActiveKn5s(
        out,
        (scene) => {
          let changed = false;
          for (const tex of scene.textures) {
            if (tex.type === 0 || !isDdsBytes(tex.data)) continue;
            try {
              const { info, hasTruncatedMipChain } = validateDdsPayload(tex.data);
              const needsFix =
                info.isDx10 ||
                hasTruncatedMipChain ||
                (info.mipCount <= 1 && (info.width > 4 || info.height > 4));
              if (needsFix) {
                const decoded = decodeDds(tex.data);
                tex.data = encodeDds(decoded, { format: 'DXT5', mipmaps: true });
                changed = true;
              }
            } catch {
              // Skip undecodable DDS
            }
          }
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_REMOVE_AC_CREW_DDS: {
      mutateAllActiveKn5s(
        out,
        (scene) => {
          const matchingIndices: number[] = [];
          for (let i = 0; i < scene.textures.length; i++) {
            if (scene.textures[i]!.name.toLowerCase() === 'ac_crew.dds') {
              matchingIndices.push(i);
            }
          }
          if (matchingIndices.length === 0) return false;

          const existingNamesLower = new Set(scene.textures.map((t) => t.name.toLowerCase()));
          const allocateCrewReplacement = (): string => {
            let candidate = 'track_crew_custom.dds';
            let suffix = 1;
            while (existingNamesLower.has(candidate.toLowerCase())) {
              candidate = `track_crew_custom_${suffix++}.dds`;
            }
            existingNamesLower.add(candidate.toLowerCase());
            return candidate;
          };

          const referenced = scene.materials.some((m) =>
            m.textureMappings.some((tm) => tm.textureName.toLowerCase() === 'ac_crew.dds')
          );
          if (referenced) {
            // Keep & rename the first active matching texture (or first match), and remove any extra duplicates
            const keepIdx =
              matchingIndices.find((idx) => scene.textures[idx]!.type !== 0) ?? matchingIndices[0]!;
            const renamed = allocateCrewReplacement();
            scene.textures[keepIdx]!.name = renamed;
            for (const mat of scene.materials) {
              for (const tm of mat.textureMappings) {
                if (tm.textureName.toLowerCase() === 'ac_crew.dds') {
                  tm.textureName = renamed;
                }
              }
            }
            for (let i = matchingIndices.length - 1; i >= 0; i--) {
              const idx = matchingIndices[i]!;
              if (idx !== keepIdx) {
                scene.textures.splice(idx, 1);
              }
            }
          } else {
            for (let i = matchingIndices.length - 1; i >= 0; i--) {
              scene.textures.splice(matchingIndices[i]!, 1);
            }
          }
          return true;
        },
        undefined,
        activePaths
      );
      return;
    }

    case VALIDATION_AUTOFIX_IDS.FIX_KN5_ATTACH_FALLBACK_TEXTURE: {
      mutateAllActiveKn5s(
        out,
        (scene) => {
          const texNames = new Set(scene.textures.filter((t) => t.type !== 0).map((t) => t.name.toLowerCase()));
          const usedMatIds = new Set<number>();
          visitAllNodes(scene.root, (node) => {
            if (isMeshLikeNode(node) && node.isRenderable) {
              usedMatIds.add(node.materialId);
            }
          });

          let changed = false;
          const fallbackName = 'ac_studio_fallback.dds';
          const ensureFallbackTex = (): void => {
            if (!texNames.has(fallbackName)) {
              scene.textures.push({
                type: 1,
                name: fallbackName,
                data: createFallbackNeutralDds(),
              });
              texNames.add(fallbackName);
            }
          };

          for (const matId of usedMatIds) {
            const mat = scene.materials[matId];
            if (!mat) continue;
            if (mat.textureMappings.length === 0) {
              ensureFallbackTex();
              mat.textureMappings.push({
                slotName: 'txDiffuse',
                txSlot: 0,
                textureName: fallbackName,
              });
              changed = true;
            } else {
              for (const tm of mat.textureMappings) {
                if (!texNames.has(tm.textureName.toLowerCase())) {
                  ensureFallbackTex();
                  tm.textureName = fallbackName;
                  changed = true;
                }
              }
            }
          }
          return changed;
        },
        undefined,
        activePaths
      );
      return;
    }

    default:
      return;
  }
}
