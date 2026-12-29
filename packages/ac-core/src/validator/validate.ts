import {
  AI_MAX_POINT_COUNT,
  AI_MIN_BORDER_METERS,
  AI_SPLINE_VERSION,
  AI_WARN_POINT_COUNT,
  KN5_MAX_BOUNDING_SPHERE_RADIUS,
  KN5_MAX_VERTICES,
  TRACK_ID_REGEX,
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  VANILLA_AC_SHADERS,
  type AiSpline,
  type Kn5Node,
  type Kn5Scene,
  type SurfaceConfig,
  type TrackBundle,
  type ValidateTrackOptions,
  type ValidationIssue,
  type ValidationReport,
  type Vec3,
} from '../types/index.js';
import { parseAiSpline } from '../ai/index.js';
import {
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  resolveLayoutPaths,
} from '../bundle/track-bundle.js';
import { parseCameraFacingIni } from '../configs/camera-facing-ini.js';
import { parseExtConfigIni } from '../configs/ext-config-ini.js';
import {
  getEntry,
  getSection,
  getSectionsByPrefix,
  parseIni,
  parseIniCsv,
} from '../configs/ini.js';
import { parseMapIni } from '../configs/map-ini.js';
import { parseModelsIni } from '../configs/models-ini.js';
import { parseSurfacesIni } from '../configs/surfaces-ini.js';
import { parseUiTrackJson } from '../configs/ui-track-json.js';
import {
  DDS_MAGIC,
  inspectPngDimensions,
  isPngSignature,
  validateDdsPayload,
  validatePngStructure,
} from '../dds/index.js';
import { computeBoundingSphere, parseKn5 } from '../kn5/index.js';
import {
  buildModelEntryMatrix,
  buildPhysicsSurfaceKeyPattern,
  detectWallCoincidentOppositeTriangles,
  discoverPureMultiLayouts,
  identityMat4,
  isMeshLikeNode,
  resolveActiveKn5Paths,
  transformPointMat4,
  traverseSceneNodes,
} from './helpers.js';

const VANILLA_SHADER_SET = new Set<string>(VANILLA_AC_SHADERS);

const CSP_DYNAMIC_SELECTOR_PREFIXES = [
  'shader:',
  'texture:',
  'mesh:',
  'material:',
  'is:',
  'has:',
  'active:',
];

function isCspDynamicSelector(token: string): boolean {
  const lower = token.toLowerCase();
  return CSP_DYNAMIC_SELECTOR_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function matchCspMaterialSelector(
  selector: string,
  sceneMaterialNames: readonly string[],
  sceneMaterialNamesLower: ReadonlySet<string>
): boolean {
  if (selector.includes('*') || selector.includes('?')) {
    const escaped = selector.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    const pattern = `^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`;
    const re = new RegExp(pattern, 'i');
    return sceneMaterialNames.some((name) => re.test(name));
  }
  return sceneMaterialNamesLower.has(selector.toLowerCase());
}

function isDdsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === DDS_MAGIC;
}

/**
 * Validates an Assetto Corsa TrackBundle against all 19 specification edge cases (EC-1..EC-19)
 * plus structural and CSP rules.
 */
export function validateTrackBundle(
  bundle: TrackBundle,
  options?: ValidateTrackOptions
): ValidationReport {
  // H1: Auto-detect pure multi-layout bundles when layoutId is omitted
  const discoveredLayouts = discoverPureMultiLayouts(bundle);
  if (discoveredLayouts.length > 0) {
    const mergedErrors: ValidationIssue[] = [];
    const mergedWarnings: ValidationIssue[] = [];
    const seen = new Set<string>();
    for (const layoutId of discoveredLayouts) {
      const sub = validateTrackBundle({ ...bundle, layoutId }, options);
      for (const iss of sub.errors) {
        const key = `E|${iss.code}|${iss.path ?? ''}|${iss.message}`;
        if (!seen.has(key)) {
          seen.add(key);
          mergedErrors.push(iss);
        }
      }
      for (const iss of sub.warnings) {
        const key =
          iss.code === VALIDATION_CODES.MULTI_LAYOUT_ROOT_UI_CONFLICT
            ? `W|${iss.code}|${iss.path ?? ''}`
            : `W|${iss.code}|${iss.path ?? ''}|${iss.message}`;
        if (!seen.has(key)) {
          seen.add(key);
          mergedWarnings.push(iss);
        }
      }
    }
    return {
      valid: mergedErrors.length === 0,
      errors: mergedErrors,
      warnings: mergedWarnings,
    };
  }

  const target = options?.target ?? 'vanilla';
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const pushIssue = (issue: ValidationIssue): void => {
    if (issue.severity === 'error') {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  };

  const layout = resolveLayoutPaths(bundle);

  // EX-22: Track ID & Layout ID lowercase ASCII validation
  if (!TRACK_ID_REGEX.test(bundle.trackId)) {
    pushIssue({
      code: VALIDATION_CODES.TRACK_ID_INVALID_CHARS,
      severity: 'error',
      message: `Track ID "${bundle.trackId}" must contain only lowercase ASCII letters, digits, and underscores ([a-z0-9_]+).`,
      autoFixId: VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID,
    });
  }
  if (bundle.layoutId !== undefined && !TRACK_ID_REGEX.test(bundle.layoutId)) {
    pushIssue({
      code: VALIDATION_CODES.TRACK_ID_INVALID_CHARS,
      severity: 'error',
      message: `Layout ID "${bundle.layoutId}" must match [a-z0-9_]+.`,
    });
  }

  // EX-26: Multi-layout stray root ui/ui_track.json conflict
  if (bundle.layoutId) {
    const hasRootModels = Boolean(findBundleFileCaseInsensitive(bundle, 'models.ini'));
    const hasLayoutModels = Boolean(findBundleFileCaseInsensitive(bundle, layout.modelsIniPath));
    const hasLayoutUi = Boolean(findBundleFileCaseInsensitive(bundle, `${layout.uiDir}/ui_track.json`));
    const hasRootUi = Boolean(findBundleFileCaseInsensitive(bundle, 'ui/ui_track.json'));
    if (hasLayoutModels && hasLayoutUi && hasRootUi && !hasRootModels) {
      pushIssue({
        code: VALIDATION_CODES.MULTI_LAYOUT_ROOT_UI_CONFLICT,
        severity: 'warning',
        path: 'ui/ui_track.json',
        message: `Stray root ui/ui_track.json conflicts with multi-layout ${layout.uiDir}/ui_track.json.`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_REMOVE_ROOT_UI,
      });
    }
  }

  // Parse surfaces.ini early so custom surface keys are known for physics collider checks
  const surfacesPath = `${layout.dataDir}/surfaces.ini`;
  const surfacesText = getBundleTextFile(bundle, surfacesPath);
  let surfaces: SurfaceConfig[] = [];
  if (surfacesText !== undefined) {
    surfaces = parseSurfacesIni(surfacesText);

    // EC-10: Off-track surface BLACK_FLAG_TIME=0 race cut bug
    const offTrackZeroFlag = surfaces.filter(
      (s) => !s.isValidTrack && !s.isPitlane && s.blackFlagTime <= 0
    );
    if (offTrackZeroFlag.length > 0) {
      pushIssue({
        code: VALIDATION_CODES.SURFACE_RACE_CUT_DISABLED,
        severity: 'error',
        path: surfacesPath,
        message: `Off-track surface(s) ${offTrackZeroFlag.map((s) => s.key).join(', ')} have BLACK_FLAG_TIME=0, which disables cut penalties in Race sessions.`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME,
      });
    }

    // EC-11: PIT surface before ROAD surface overlap priority bug
    let lastRoadIdx = -1;
    let firstPitIdx = -1;
    surfaces.forEach((s, idx) => {
      if (s.key.toUpperCase() === 'ROAD') lastRoadIdx = idx;
      if ((s.isPitlane || s.key.toUpperCase() === 'PIT') && firstPitIdx < 0) firstPitIdx = idx;
    });
    if (lastRoadIdx >= 0 && firstPitIdx >= 0 && firstPitIdx < lastRoadIdx) {
      pushIssue({
        code: VALIDATION_CODES.SURFACE_PIT_ORDER,
        severity: 'error',
        path: surfacesPath,
        message: `Surface PIT (index ${firstPitIdx}) appears before ROAD (index ${lastRoadIdx}); higher [SURFACE_N] wins overlap priority so ROAD will override PIT.`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_SURFACE_PIT_ORDER,
      });
    }

    // EC-17: CSP extended WAV_PITCH (e.g. "extended-0") in vanilla AC
    const nonNumericPitch = surfaces.filter(
      (s) => typeof s.wavPitch === 'string' && s.wavPitch.trim().length > 0 && !Number.isFinite(Number(s.wavPitch))
    );
    if (nonNumericPitch.length > 0) {
      pushIssue({
        code: VALIDATION_CODES.SURFACE_CSP_EXTENDED_IN_VANILLA,
        severity: target === 'vanilla' ? 'error' : 'warning',
        path: surfacesPath,
        message: `Surface(s) ${nonNumericPitch.map((s) => `${s.key} (${String(s.wavPitch)})`).join(', ')} use non-numeric CSP WAV_PITCH which breaks vanilla AC 1.16.4.`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_SURFACE_VANILLA_WAV_PITCH,
      });
    }
  }

  const surfaceKeyPattern = buildPhysicsSurfaceKeyPattern(surfaces.map((s) => s.key));
  const validPhysicsRe = new RegExp(`^[1-9]\\d*(${surfaceKeyPattern})`, 'i');
  const invalidZeroPrefixRe = new RegExp(`^0(${surfaceKeyPattern})`, 'i');
  const missingDigitPrefixRe = new RegExp(`^(${surfaceKeyPattern})(_|$)`, 'i');
  const validRoadRe = /^[1-9]\d*ROAD/i;
  const validWallRe = /^[1-9]\d*WALL/i;

  // EX-22: Resolve active KN5 files from models*.ini or <trackId>.kn5
  const modelsInfo = resolveActiveKn5Paths(bundle);
  const loadedScenes: { path: string; scene: Kn5Scene; modelMatrix: Float32Array }[] = [];
  let hasEncryptedKn5 = false;

  if (modelsInfo.modelsIniPresent) {
    const modelsText = getBundleTextFile(bundle, modelsInfo.modelsIniPath)!;
    const modelsCfg = parseModelsIni(modelsText);
    if (modelsCfg.models.length === 0) {
      pushIssue({
        code: VALIDATION_CODES.TRACK_MAIN_KN5_MISSING,
        severity: 'error',
        path: modelsInfo.modelsIniPath,
        message: `${modelsInfo.modelsIniPath} declares no [MODEL_n] KN5 entries.`,
      });
    }
    for (const entry of modelsCfg.models) {
      if (entry.scale) {
        const [sx, sy, sz] = entry.scale;
        if (
          !Number.isFinite(sx) ||
          !Number.isFinite(sy) ||
          !Number.isFinite(sz) ||
          Math.abs(sx - 1) > 0.01 ||
          Math.abs(sy - 1) > 0.01 ||
          Math.abs(sz - 1) > 0.01
        ) {
          pushIssue({
            code: VALIDATION_CODES.KN5_NON_UNIT_SCALE,
            severity: 'error',
            path: modelsInfo.modelsIniPath,
            message: `${modelsInfo.modelsIniPath} entry "${entry.file}" has non-unit SCALE (${String(sx)}, ${String(sy)}, ${String(sz)}).`,
          });
        }
      }

      const lookup = findBundleFileCaseInsensitive(bundle, entry.file);
      if (!lookup) {
        pushIssue({
          code: VALIDATION_CODES.MODELS_INI_MISSING_FILE,
          severity: 'error',
          path: modelsInfo.modelsIniPath,
          message: `${modelsInfo.modelsIniPath} references missing KN5 file "${entry.file}".`,
        });
        continue;
      }
      if (!lookup.exactMatch) {
        pushIssue({
          code: VALIDATION_CODES.MODELS_INI_CASE_MISMATCH,
          severity: 'error',
          path: modelsInfo.modelsIniPath,
          message: `${modelsInfo.modelsIniPath} references "${entry.file}", but bundle contains "${lookup.actualPath}" (case mismatch).`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_MODELS_FIX_CASE,
        });
      }
      const parsed = parseKn5(lookup.data);
      if (!parsed.ok) {
        if (parsed.encrypted) {
          hasEncryptedKn5 = true;
          pushIssue({
            code: VALIDATION_CODES.KN5_ENCRYPTED,
            severity: 'warning',
            path: lookup.actualPath,
            message: `${lookup.actualPath} is CSP-encrypted (KN5ENC). Direct KN5 editing is disabled; use Overlay Mode.`,
          });
        } else {
          pushIssue({
            code: VALIDATION_CODES.KN5_PARSE_ERROR,
            severity: 'error',
            path: lookup.actualPath,
            message: `Failed to parse ${lookup.actualPath}: ${parsed.error}`,
          });
        }
      } else {
        loadedScenes.push({
          path: lookup.actualPath,
          scene: parsed.scene,
          modelMatrix: buildModelEntryMatrix(entry),
        });
      }
    }
  } else {
    const expectedMainKn5 = `${bundle.trackId}.kn5`;
    const lookup = findBundleFileCaseInsensitive(bundle, expectedMainKn5);
    if (!lookup) {
      pushIssue({
        code: VALIDATION_CODES.TRACK_MAIN_KN5_MISSING,
        severity: 'error',
        path: expectedMainKn5,
        message: `Main track KN5 "${expectedMainKn5}" is missing and no ${layout.modelsIniPath} was found.`,
      });
    } else {
      const parsed = parseKn5(lookup.data);
      if (!parsed.ok) {
        if (parsed.encrypted) {
          hasEncryptedKn5 = true;
          pushIssue({
            code: VALIDATION_CODES.KN5_ENCRYPTED,
            severity: 'warning',
            path: lookup.actualPath,
            message: `${lookup.actualPath} is CSP-encrypted (KN5ENC). Direct KN5 editing is disabled; use Overlay Mode.`,
          });
        } else {
          pushIssue({
            code: VALIDATION_CODES.KN5_PARSE_ERROR,
            severity: 'error',
            path: lookup.actualPath,
            message: `Failed to parse ${lookup.actualPath}: ${parsed.error}`,
          });
        }
      } else {
        loadedScenes.push({
          path: lookup.actualPath,
          scene: parsed.scene,
          modelMatrix: identityMat4(),
        });
      }
    }
  }

  // Aggregated scene metadata across all loaded KN5s
  const allNodeMap = new Map<string, Kn5Node>();
  let drivableRoadMeshCount = 0;
  const activePitNames = new Set<string>();
  const activeStartNames = new Set<string>();
  let hasActivePit0 = false;
  let hasActiveStart0 = false;
  let hasInactiveSpawn = false;
  const activeSpawnDummies: { name: string; kn5Path: string; worldMatrix: Float32Array }[] = [];
  const timingGatePositions = new Map<string, Vec3>();
  let hasTooManySectors = false;

  // World AABB for road meshes (fallback: all meshes) for EC-9 & EC-15
  let roadMinX = Infinity, roadMinY = Infinity, roadMinZ = Infinity;
  let roadMaxX = -Infinity, roadMaxY = -Infinity, roadMaxZ = -Infinity;
  let allMinX = Infinity, allMinY = Infinity, allMinZ = Infinity;
  let allMaxX = -Infinity, allMaxY = -Infinity, allMaxZ = -Infinity;
  let hasRoadVerts = false;
  let hasAnyVerts = false;

  for (const { path: kn5Path, scene, modelMatrix } of loadedScenes) {
    // Textures: EC-4 (DDS DX10 / missing mipmaps) & EC-19 (ac_crew.dds)
    const textureNamesLower = new Set<string>();
    let flaggedDx10 = false;
    let flaggedMissingMips = false;

    for (const tex of scene.textures) {
      if (tex.type === 0) continue;
      textureNamesLower.add(tex.name.toLowerCase());

      // EC-19
      if (tex.name.toLowerCase() === 'ac_crew.dds') {
        pushIssue({
          code: VALIDATION_CODES.KN5_AC_CREW_DDS_OVERRIDE,
          severity: 'warning',
          path: kn5Path,
          message: `Embedded texture "ac_crew.dds" in ${kn5Path} overrides global AC pit-crew uniforms.`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_REMOVE_AC_CREW_DDS,
        });
      }

      // EC-4
      if (isDdsBytes(tex.data)) {
        try {
          const payload = validateDdsPayload(tex.data);
          const { info, hasTruncatedMipChain } = payload;
          if (hasTruncatedMipChain) {
            pushIssue({
              code: VALIDATION_CODES.DDS_MALFORMED_HEADER,
              severity: 'error',
              path: kn5Path,
              message: `DDS texture "${tex.name}" (${info.width}x${info.height}, mipCount=${info.mipCount}) in ${kn5Path} has a truncated mipmap chain (${tex.data.byteLength} bytes).`,
              autoFixId: VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS,
            });
          } else if (info.isDx10 && !flaggedDx10) {
            flaggedDx10 = true;
            pushIssue({
              code: VALIDATION_CODES.DDS_DX10_HEADER,
              severity: target === 'vanilla' ? 'error' : 'warning',
              path: kn5Path,
              message: `Texture "${tex.name}" in ${kn5Path} uses unsupported DX10 DDS header; vanilla AC requires DX9 DDS.`,
              autoFixId: VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS,
            });
          } else if (info.mipCount <= 1 && (info.width > 4 || info.height > 4) && !flaggedMissingMips) {
            flaggedMissingMips = true;
            pushIssue({
              code: VALIDATION_CODES.DDS_MISSING_MIPMAPS,
              severity: 'warning',
              path: kn5Path,
              message: `DDS texture "${tex.name}" (${info.width}x${info.height}) in ${kn5Path} has no mipmap chain.`,
              autoFixId: VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS,
            });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          pushIssue({
            code: VALIDATION_CODES.DDS_MALFORMED_HEADER,
            severity: 'error',
            path: kn5Path,
            message: `DDS texture "${tex.name}" in ${kn5Path} has a malformed or truncated header/payload: ${msg}`,
          });
        }
      } else if (isPngSignature(tex.data)) {
        try {
          validatePngStructure(tex.data);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          pushIssue({
            code: VALIDATION_CODES.DDS_MALFORMED_HEADER,
            severity: 'error',
            path: kn5Path,
            message: `PNG texture "${tex.name}" in ${kn5Path} is malformed or truncated: ${msg}`,
          });
        }
      } else {
        pushIssue({
          code: VALIDATION_CODES.DDS_MALFORMED_HEADER,
          severity: 'error',
          path: kn5Path,
          message: `Active texture "${tex.name}" in ${kn5Path} is neither a valid DDS nor PNG image (${tex.data.byteLength} bytes).`,
        });
      }
    }

    // Track which materials are referenced by renderable meshes (EX-25)
    const usedRenderableMaterialIds = new Set<number>();

    // Traverse nodes for EC-1, EC-2, EC-5, EC-6, EC-7, EC-8, EC-9, EX-20, EX-21, EX-24
    const seenNodeNames = new Set<string>();
    let flaggedDuplicateName = false;
    let flaggedVertLimit = false;
    let flaggedInactiveCollider = false;
    let flaggedInvalidPrefix = false;
    let flaggedStickyWall = false;
    let flaggedCoarseRoad = false;
    let flaggedZeroNormal = false;
    let flaggedStaleBounds = false;
    let flaggedNonUnitScaleError = false;
    let flaggedNonUnitScaleWarn = false;

    const traversed = traverseSceneNodes(scene, modelMatrix);
    for (const entry of traversed) {
      const { node, worldMatrix, effectiveActive, isRoot } = entry;
      allNodeMap.set(node.name, node);

      // EC-2: Duplicate node names within the same KN5
      if (seenNodeNames.has(node.name)) {
        if (!flaggedDuplicateName) {
          flaggedDuplicateName = true;
          pushIssue({
            code: VALIDATION_CODES.KN5_DUPLICATE_NODE_NAME,
            severity: 'error',
            path: kn5Path,
            message: `Duplicate KN5 node name "${node.name}" found in ${kn5Path}.`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES,
          });
        }
      } else {
        seenNodeNames.add(node.name);
      }

      if (node.nodeClass === 1) {
        // EC-9: Dummy matrix non-unit scale or non-finite transform entries
        const m = node.transform;
        let hasNonFiniteTransform = false;
        for (let i = 0; i < 16; i++) {
          if (!Number.isFinite(m[i]!)) {
            hasNonFiniteTransform = true;
            break;
          }
        }
        const sx = Math.hypot(m[0]!, m[1]!, m[2]!);
        const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
        const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
        if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) {
          hasNonFiniteTransform = true;
        }
        const isCriticalDummy = isRoot || /^AC_/i.test(node.name);
        if (
          hasNonFiniteTransform ||
          Math.abs(sx - 1) > 0.01 ||
          Math.abs(sy - 1) > 0.01 ||
          Math.abs(sz - 1) > 0.01
        ) {
          const fmtScale = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : 'NaN');
          if ((isCriticalDummy || hasNonFiniteTransform) && !flaggedNonUnitScaleError) {
            flaggedNonUnitScaleError = true;
            pushIssue({
              code: VALIDATION_CODES.KN5_NON_UNIT_SCALE,
              severity: 'error',
              path: kn5Path,
              message: `Critical Dummy node "${node.name}" has non-unit or non-finite transform scale (${fmtScale(sx)}, ${fmtScale(sy)}, ${fmtScale(sz)}).`,
              autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES,
            });
          } else if (!isCriticalDummy && !hasNonFiniteTransform && !flaggedNonUnitScaleWarn) {
            flaggedNonUnitScaleWarn = true;
            pushIssue({
              code: VALIDATION_CODES.KN5_NON_UNIT_SCALE,
              severity: 'warning',
              path: kn5Path,
              message: `Dummy node "${node.name}" has non-unit transform scale (${fmtScale(sx)}, ${fmtScale(sy)}, ${fmtScale(sz)}).`,
              autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES,
            });
          }
        }

        // Spawn & Timing Gate accounting (EC-13, EC-16, EX-24, T2-F07-05)
        const upper = node.name.toUpperCase();
        if (/^AC_PIT_\d+$/.test(upper)) {
          if (effectiveActive) {
            activePitNames.add(upper);
            if (upper === 'AC_PIT_0') hasActivePit0 = true;
            activeSpawnDummies.push({ name: node.name, kn5Path, worldMatrix });
          } else {
            hasInactiveSpawn = true;
          }
        } else if (/^AC_START_\d+$/.test(upper)) {
          if (effectiveActive) {
            activeStartNames.add(upper);
            if (upper === 'AC_START_0') hasActiveStart0 = true;
            activeSpawnDummies.push({ name: node.name, kn5Path, worldMatrix });
          } else {
            hasInactiveSpawn = true;
          }
        } else if (/^AC_HOTLAP_START_\d+$/.test(upper)) {
          if (effectiveActive) {
            activeSpawnDummies.push({ name: node.name, kn5Path, worldMatrix });
          } else {
            hasInactiveSpawn = true;
          }
        } else if (/^AC_TIME_(\d+)_(L|R)$/.test(upper)) {
          const mTime = /^AC_TIME_(\d+)_(L|R)$/.exec(upper)!;
          const sectorNum = Number(mTime[1]!);
          if (sectorNum >= 3) {
            hasTooManySectors = true;
          }
          if (effectiveActive) {
            timingGatePositions.set(upper, [worldMatrix[12]!, worldMatrix[13]!, worldMatrix[14]!]);
          } else {
            hasInactiveSpawn = true;
          }
        } else if (/^AC_AB_(START|FINISH)_(L|R)$/.test(upper)) {
          if (effectiveActive) {
            timingGatePositions.set(upper, [worldMatrix[12]!, worldMatrix[13]!, worldMatrix[14]!]);
          } else {
            hasInactiveSpawn = true;
          }
        }

        continue;
      }

      if (!isMeshLikeNode(node)) continue;

      if (node.isRenderable) {
        usedRenderableMaterialIds.add(node.materialId);
      }

      // EC-1: Vertex count > 65,535 or invalid indices
      let hasBadIndex = false;
      for (let i = 0; i < node.indices.length; i++) {
        const idx = node.indices[i]!;
        if (idx > KN5_MAX_VERTICES || idx >= node.vertexCount) {
          hasBadIndex = true;
          break;
        }
      }
      if ((node.vertexCount > KN5_MAX_VERTICES || hasBadIndex || node.indices.length % 3 !== 0) && !flaggedVertLimit) {
        flaggedVertLimit = true;
        pushIssue({
          code: VALIDATION_CODES.KN5_VERTEX_LIMIT_EXCEEDED,
          severity: 'error',
          path: kn5Path,
          message: `Mesh "${node.name}" exceeds KN5 65,535-vertex limit (${node.vertexCount} verts) or has out-of-range indices.`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_SPLIT_MESHES,
        });
      }

      // EX-21: Zero-length or non-finite vertex normals, positions, or UVs
      if (!flaggedZeroNormal && node.vertexCount > 0) {
        let hasInvalidVertexAttr = false;
        for (let i = 0; i < node.vertexCount * 3; i++) {
          if (!Number.isFinite(node.positions[i]!)) {
            hasInvalidVertexAttr = true;
            break;
          }
        }
        if (!hasInvalidVertexAttr) {
          for (let i = 0; i < node.vertexCount * 2; i++) {
            if (!Number.isFinite(node.uvs[i]!)) {
              hasInvalidVertexAttr = true;
              break;
            }
          }
        }
        if (!hasInvalidVertexAttr) {
          for (let v = 0; v < node.vertexCount; v++) {
            const nx = node.normals[v * 3]!;
            const ny = node.normals[v * 3 + 1]!;
            const nz = node.normals[v * 3 + 2]!;
            const lenSq = nx * nx + ny * ny + nz * nz;
            if (!Number.isFinite(lenSq) || lenSq < 1e-8) {
              hasInvalidVertexAttr = true;
              break;
            }
          }
        }
        if (hasInvalidVertexAttr) {
          flaggedZeroNormal = true;
          pushIssue({
            code: VALIDATION_CODES.KN5_ZERO_LENGTH_NORMAL,
            severity: 'error',
            path: kn5Path,
            message: `Mesh "${node.name}" contains zero-length or non-finite vertex normals, positions, or UVs which cause rendering failure in AC.`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS,
          });
        }
      }

      // EX-20: Bounding sphere limit (> 800m warn, > 1500m error) & staleness check
      if (node.nodeClass === 2 && node.vertexCount > 0) {
        const actualSphere = computeBoundingSphere(node.positions);
        const [cx, cy, cz] = node.boundingSphereCenter;
        const storedSphereFinite =
          Number.isFinite(node.boundingSphereRadius) &&
          Number.isFinite(cx) &&
          Number.isFinite(cy) &&
          Number.isFinite(cz);
        if (node.isVisible && node.isRenderable) {
          const effectiveRadius = storedSphereFinite
            ? Math.max(node.boundingSphereRadius, actualSphere.radius)
            : actualSphere.radius;
          if (effectiveRadius > 1500) {
            pushIssue({
              code: VALIDATION_CODES.KN5_BOUNDING_SPHERE_TOO_LARGE,
              severity: 'error',
              path: kn5Path,
              message: `Renderable mesh "${node.name}" bounding-sphere radius (${effectiveRadius.toFixed(1)} m) exceeds 1500 m; chunk mesh to <= 300 m segments.`,
            });
          } else if (effectiveRadius > KN5_MAX_BOUNDING_SPHERE_RADIUS) {
            pushIssue({
              code: VALIDATION_CODES.KN5_BOUNDING_SPHERE_TOO_LARGE,
              severity: 'warning',
              path: kn5Path,
              message: `Renderable mesh "${node.name}" bounding-sphere radius (${effectiveRadius.toFixed(1)} m) exceeds ${KN5_MAX_BOUNDING_SPHERE_RADIUS} m AC frustum limit.`,
            });
          }
        }

        // Check if stored bounding sphere is non-finite or fails to enclose actual vertices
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
        if (
          !flaggedStaleBounds &&
          (!storedSphereFinite ||
            maxStoredDist > node.boundingSphereRadius + 0.5 ||
            Math.abs(node.boundingSphereRadius - actualSphere.radius) > Math.max(2, actualSphere.radius * 0.5))
        ) {
          flaggedStaleBounds = true;
          const storedLabel = Number.isFinite(node.boundingSphereRadius)
            ? node.boundingSphereRadius.toFixed(1)
            : 'NaN';
          pushIssue({
            code: VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE,
            severity: 'warning',
            path: kn5Path,
            message: `Mesh "${node.name}" has stale bounding sphere (stored r=${storedLabel} m, actual r=${actualSphere.radius.toFixed(1)} m).`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS,
          });
        }
      }

      // EC-5 & EC-6: Physics collider prefix & active flag (including ancestor Dummy inheritance)
      const isVisMesh = /^VIS_/i.test(node.name);
      const isValidPhysics = validPhysicsRe.test(node.name);
      if (isValidPhysics) {
        if (!effectiveActive && !flaggedInactiveCollider) {
          flaggedInactiveCollider = true;
          pushIssue({
            code: VALIDATION_CODES.PHYSICS_COLLIDER_INACTIVE,
            severity: 'error',
            path: kn5Path,
            message: `Physics collider mesh "${node.name}" is inactive (active=0 on node or ancestor Dummy); AC ignores inactive physics colliders.`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_COLLIDERS,
          });
        }
        if (effectiveActive && validRoadRe.test(node.name)) {
          drivableRoadMeshCount++;
        }
      } else if (!isVisMesh && (invalidZeroPrefixRe.test(node.name) || missingDigitPrefixRe.test(node.name))) {
        if (!flaggedInvalidPrefix) {
          flaggedInvalidPrefix = true;
          pushIssue({
            code: VALIDATION_CODES.PHYSICS_INVALID_PREFIX,
            severity: 'warning',
            path: kn5Path,
            message: `Mesh "${node.name}" uses leading 0 or missing digit prefix; AC physics requires ID >= 1 (e.g., 1ROAD, 1WALL).`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_FIX_PHYSICS_PREFIX,
          });
        }
      }

      // EC-7: Sticky double-sided coincident triangles on 1WALL
      if (effectiveActive && validWallRe.test(node.name) && !flaggedStickyWall) {
        const sticky = detectWallCoincidentOppositeTriangles(node);
        if (sticky.hasOppositePairs) {
          flaggedStickyWall = true;
          pushIssue({
            code: VALIDATION_CODES.WALL_DOUBLE_SIDED_STICKY,
            severity: 'warning',
            path: kn5Path,
            message: `Wall collider "${node.name}" contains ${sticky.oppositeTriangleIndices.size} opposite-winding coincident triangle(s) ("sticky walls").`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_STRIP_WALL_BACKFACES,
          });
        }
      }

      // EC-8: Low-poly coarse 1ROAD physics triangles ("staircase effect")
      // Measure longitudinal boundary edge spacing (position-quantized undirected boundary edges count === 1,
      // falling back to shortest triangle edges if closed/non-manifold) so wide 2-column dense roads do not false-positive.
      if (effectiveActive && validRoadRe.test(node.name) && !flaggedCoarseRoad && node.indices.length >= 3) {
        const triCount = Math.floor(node.indices.length / 3);
        const vKeys: string[] = new Array<string>(node.vertexCount);
        for (let v = 0; v < node.vertexCount; v++) {
          const qx = Math.round(node.positions[v * 3]! * 1000);
          const qy = Math.round(node.positions[v * 3 + 1]! * 1000);
          const qz = Math.round(node.positions[v * 3 + 2]! * 1000);
          vKeys[v] = `${qx},${qy},${qz}`;
        }

        const edgeMap = new Map<string, { count: number; len: number }>();
        const minTriEdges: number[] = [];
        let minY = Infinity;
        let maxY = -Infinity;

        const recordEdge = (aIdx: number, bIdx: number, len: number): void => {
          const ka = vKeys[aIdx]!;
          const kb = vKeys[bIdx]!;
          if (ka === kb) return;
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          const existing = edgeMap.get(key);
          if (existing) {
            existing.count++;
          } else {
            edgeMap.set(key, { count: 1, len });
          }
        };

        for (let t = 0; t < triCount; t++) {
          const i0 = node.indices[t * 3]!;
          const i1 = node.indices[t * 3 + 1]!;
          const i2 = node.indices[t * 3 + 2]!;
          if (i0 >= node.vertexCount || i1 >= node.vertexCount || i2 >= node.vertexCount) continue;
          const x0 = node.positions[i0 * 3]!, y0 = node.positions[i0 * 3 + 1]!, z0 = node.positions[i0 * 3 + 2]!;
          const x1 = node.positions[i1 * 3]!, y1 = node.positions[i1 * 3 + 1]!, z1 = node.positions[i1 * 3 + 2]!;
          const x2 = node.positions[i2 * 3]!, y2 = node.positions[i2 * 3 + 1]!, z2 = node.positions[i2 * 3 + 2]!;

          const e01 = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
          const e12 = Math.hypot(x2 - x1, y2 - y1, z2 - z1);
          const e20 = Math.hypot(x0 - x2, y0 - y2, z0 - z2);
          if (
            !Number.isFinite(e01) ||
            !Number.isFinite(e12) ||
            !Number.isFinite(e20) ||
            e01 < 1e-6 ||
            e12 < 1e-6 ||
            e20 < 1e-6
          ) {
            continue;
          }

          if (y0 < minY) minY = y0;
          if (y1 < minY) minY = y1;
          if (y2 < minY) minY = y2;
          if (y0 > maxY) maxY = y0;
          if (y1 > maxY) maxY = y1;
          if (y2 > maxY) maxY = y2;

          recordEdge(i0, i1, e01);
          recordEdge(i1, i2, e12);
          recordEdge(i2, i0, e20);
          minTriEdges.push(Math.min(e01, e12, e20));
        }

        const boundaryLens: number[] = [];
        for (const edge of edgeMap.values()) {
          if (edge.count === 1) {
            boundaryLens.push(edge.len);
          }
        }
        const sampleLens = boundaryLens.length > 0 ? boundaryLens : minTriEdges;
        if (sampleLens.length > 0) {
          sampleLens.sort((a, b) => a - b);
          const medianEdge = sampleLens[Math.floor(sampleLens.length * 0.5)]!;
          if (medianEdge > 6.0 || (medianEdge > 5.0 && maxY - minY > 0.05)) {
            flaggedCoarseRoad = true;
            pushIssue({
              code: VALIDATION_CODES.PHYSICS_ROAD_COARSE_TRIS,
              severity: 'warning',
              path: kn5Path,
              message: `Physics road mesh "${node.name}" has coarse triangles (median longitudinal edge ${medianEdge.toFixed(1)} m > 6.0 m); subdivide physics road to ~1.5 m rows.`,
            });
          }
        }
      }

      // Accumulate world AABB
      const isActiveRoad = effectiveActive && validRoadRe.test(node.name);
      for (let v = 0; v < node.vertexCount; v++) {
        const [wx, wy, wz] = transformPointMat4(
          node.positions[v * 3]!,
          node.positions[v * 3 + 1]!,
          node.positions[v * 3 + 2]!,
          worldMatrix
        );
        if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) continue;
        hasAnyVerts = true;
        if (wx < allMinX) allMinX = wx;
        if (wy < allMinY) allMinY = wy;
        if (wz < allMinZ) allMinZ = wz;
        if (wx > allMaxX) allMaxX = wx;
        if (wy > allMaxY) allMaxY = wy;
        if (wz > allMaxZ) allMaxZ = wz;
        if (isActiveRoad) {
          hasRoadVerts = true;
          if (wx < roadMinX) roadMinX = wx;
          if (wy < roadMinY) roadMinY = wy;
          if (wz < roadMinZ) roadMinZ = wz;
          if (wx > roadMaxX) roadMaxX = wx;
          if (wy > roadMaxY) roadMaxY = wy;
          if (wz > roadMaxZ) roadMaxZ = wz;
        }
      }
    }

    // EX-25: Material missing texture / unknown vanilla shader
    let flaggedMissingTex = false;
    let flaggedUnknownShader = false;
    for (const matId of usedRenderableMaterialIds) {
      const mat = scene.materials[matId];
      if (!mat) {
        pushIssue({
          code: VALIDATION_CODES.MATERIAL_MISSING_TEXTURE,
          severity: 'error',
          path: kn5Path,
          message: `Renderable mesh in ${kn5Path} references out-of-range materialId ${matId} (materials count: ${scene.materials.length}).`,
        });
        continue;
      }

      const hasMissingMapping =
        mat.textureMappings.length === 0 ||
        mat.textureMappings.some((m) => !textureNamesLower.has(m.textureName.toLowerCase()));
      if (hasMissingMapping && !flaggedMissingTex) {
        flaggedMissingTex = true;
        pushIssue({
          code: VALIDATION_CODES.MATERIAL_MISSING_TEXTURE,
          severity: 'error',
          path: kn5Path,
          message: `Renderable material "${mat.name}" in ${kn5Path} has missing or unresolved texture mapping.`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_ATTACH_FALLBACK_TEXTURE,
        });
      }

      if (target === 'vanilla' && !VANILLA_SHADER_SET.has(mat.shaderName) && !flaggedUnknownShader) {
        flaggedUnknownShader = true;
        pushIssue({
          code: VALIDATION_CODES.MATERIAL_UNKNOWN_SHADER,
          severity: 'warning',
          path: kn5Path,
          message: `Material "${mat.name}" uses non-vanilla shader "${mat.shaderName}".`,
        });
      }
    }
  }

  // EC-9 Track-level 100x scale sanity check
  if (hasRoadVerts) {
    const span = Math.max(roadMaxX - roadMinX, roadMaxZ - roadMinZ);
    if (span > 50_000 || span < 10) {
      pushIssue({
        code: VALIDATION_CODES.KN5_NON_UNIT_SCALE,
        severity: 'warning',
        message: `Track road AABB horizontal span (${span.toFixed(1)} m) suggests a possible 100x cm/m scale error.`,
      });
    }
  }

  // EC-6: No valid drivable 1ROAD collider found (skip when KN5 is encrypted or failed to parse)
  if (!hasEncryptedKn5 && loadedScenes.length > 0 && drivableRoadMeshCount === 0) {
    pushIssue({
      code: VALIDATION_CODES.MISSING_DRIVABLE_ROAD,
      severity: 'error',
      message: `No active drivable road physics mesh matching /^[1-9]\\d*ROAD/i was found across loaded KN5 files.`,
      autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_FIX_PHYSICS_PREFIX,
    });
  }

  // EX-24: Spawns & timing gate pairs (skip when base KN5 is encrypted or none parsed)
  if (!hasEncryptedKn5 && loadedScenes.length > 0) {
    if (!hasActivePit0) {
      pushIssue({
        code: VALIDATION_CODES.SPAWN_AC_PIT_0_MISSING,
        severity: 'error',
        message: `Required active spawn dummy AC_PIT_0 was not found.`,
        ...(hasInactiveSpawn ? { autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_SPAWNS } : {}),
      });
    }
    if (!hasActiveStart0) {
      pushIssue({
        code: VALIDATION_CODES.SPAWN_AC_START_0_MISSING,
        severity: 'warning',
        message: `Active race start dummy AC_START_0 was not found.`,
        ...(hasInactiveSpawn ? { autoFixId: VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_SPAWNS } : {}),
      });
    }

    // T2-F07-05: Spawn dummy orientation (up.y <= 1e-4) & subterranean elevation checks
    for (const spawn of activeSpawnDummies) {
      const m = spawn.worldMatrix;
      const upLen = Math.hypot(m[4]!, m[5]!, m[6]!);
      const upY = upLen > 1e-6 ? m[5]! / upLen : 0;
      if (!Number.isFinite(upY) || upY <= 1e-4) {
        pushIssue({
          code: VALIDATION_CODES.SPAWN_INVALID_ORIENTATION,
          severity: 'error',
          path: spawn.kn5Path,
          message: `Spawn dummy "${spawn.name}" is inverted/upside-down (world up.y=${Number.isFinite(upY) ? upY.toFixed(4) : 'NaN'} <= 1e-4).`,
        });
      }
      const wy = m[13]!;
      if (hasAnyVerts && (!Number.isFinite(wy) || wy < allMinY - 5.0)) {
        pushIssue({
          code: VALIDATION_CODES.SPAWN_BELOW_SURFACE,
          severity: 'error',
          path: spawn.kn5Path,
          message: `Spawn dummy "${spawn.name}" is below track surface (y=${Number.isFinite(wy) ? wy.toFixed(1) : 'NaN'} m < scene min y=${allMinY.toFixed(1)} m).`,
        });
      }
    }

    // T2-F07-03: Primary Start/Finish gates are errors when unpaired; optional sector splits stay warnings
    const primaryGates = new Set(['AC_TIME_0', 'AC_AB_START', 'AC_AB_FINISH']);
    const gatePrefixes = ['AC_TIME_0', 'AC_TIME_1', 'AC_TIME_2', 'AC_AB_START', 'AC_AB_FINISH'];
    for (const prefix of gatePrefixes) {
      const hasL = timingGatePositions.has(`${prefix}_L`);
      const hasR = timingGatePositions.has(`${prefix}_R`);
      if (hasL !== hasR) {
        pushIssue({
          code: VALIDATION_CODES.TIMING_GATES_INCOMPLETE,
          severity: primaryGates.has(prefix) ? 'error' : 'warning',
          message: `Timing gate ${prefix} is incomplete (requires both ${prefix}_L and ${prefix}_R).`,
        });
      }
    }
    if (hasTooManySectors) {
      pushIssue({
        code: VALIDATION_CODES.TIMING_TOO_MANY_SECTORS,
        severity: 'warning',
        message: `Found AC_TIME_3_* or higher; vanilla AC supports at most 2 intermediate sector gates (AC_TIME_1, AC_TIME_2).`,
      });
    }
  }

  // EC-12, EC-13, EC-14, EC-15: AI splines (`fast_lane.ai`, `pit_lane.ai`)
  const fastLanePath = `${layout.aiDir}/fast_lane.ai`;
  const pitLanePath = `${layout.aiDir}/pit_lane.ai`;

  const validateAiFile = (aiPath: string, isFastLane: boolean): void => {
    const aiLookup = findBundleFileCaseInsensitive(bundle, aiPath);
    if (!aiLookup) return;
    const aiBytes = aiLookup.data;

    let spline: AiSpline;
    try {
      spline = parseAiSpline(aiBytes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushIssue({
        code: VALIDATION_CODES.AI_SPLINE_MALFORMED,
        severity: 'error',
        path: aiPath,
        message: `Malformed AI spline ${aiPath}: ${msg}`,
      });
      return;
    }

    if (
      spline.version !== AI_SPLINE_VERSION ||
      spline.idealPoints.length < 2 ||
      spline.detailPoints.length !== spline.idealPoints.length
    ) {
      pushIssue({
        code: VALIDATION_CODES.AI_SPLINE_MALFORMED,
        severity: 'error',
        path: aiPath,
        message: `Invalid AI spline ${aiPath} (version=${spline.version}, ideal=${spline.idealPoints.length}, detail=${spline.detailPoints.length}).`,
      });
      return;
    }

    let hasNonFinite = false;
    for (const p of spline.idealPoints) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z) || !Number.isFinite(p.length)) {
        hasNonFinite = true;
        break;
      }
    }
    if (!hasNonFinite) {
      for (const d of spline.detailPoints) {
        if (
          !Number.isFinite(d.speed) ||
          !Number.isFinite(d.gas) ||
          !Number.isFinite(d.brake) ||
          !Number.isFinite(d.radius) ||
          !Number.isFinite(d.sideLeft) ||
          !Number.isFinite(d.sideRight) ||
          !Number.isFinite(d.camber) ||
          !Number.isFinite(d.direction) ||
          !Number.isFinite(d.normal[0]) ||
          !Number.isFinite(d.normal[1]) ||
          !Number.isFinite(d.normal[2]) ||
          !Number.isFinite(d.length) ||
          !Number.isFinite(d.forwardVector[0]) ||
          !Number.isFinite(d.forwardVector[1]) ||
          !Number.isFinite(d.forwardVector[2]) ||
          !Number.isFinite(d.obsoleteLatG) ||
          !Number.isFinite(d.tag) ||
          !Number.isFinite(d.grade)
        ) {
          hasNonFinite = true;
          break;
        }
      }
    }
    if (hasNonFinite) {
      pushIssue({
        code: VALIDATION_CODES.AI_SPLINE_MALFORMED,
        severity: 'error',
        path: aiPath,
        message: `AI spline ${aiPath} contains NaN or Infinity coordinates or detail fields.`,
      });
      return;
    }

    if (!isFastLane) return;

    // EC-14: Excessive point count & narrow side borders
    const ptCount = spline.idealPoints.length;
    if (ptCount > AI_MAX_POINT_COUNT) {
      pushIssue({
        code: VALIDATION_CODES.AI_EXCESSIVE_POINTS,
        severity: 'error',
        path: aiPath,
        message: `fast_lane.ai has ${ptCount} points (exceeds AC hard limit of ${AI_MAX_POINT_COUNT}).`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_AI_DOWNSAMPLE,
      });
    } else if (ptCount > AI_WARN_POINT_COUNT) {
      pushIssue({
        code: VALIDATION_CODES.AI_EXCESSIVE_POINTS,
        severity: 'warning',
        path: aiPath,
        message: `fast_lane.ai has ${ptCount} points (exceeds recommended ${AI_WARN_POINT_COUNT}).`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_AI_DOWNSAMPLE,
      });
    }

    let minBorder = Infinity;
    for (const d of spline.detailPoints) {
      if (d.sideLeft < minBorder) minBorder = d.sideLeft;
      if (d.sideRight < minBorder) minBorder = d.sideRight;
    }
    if (minBorder <= 0) {
      pushIssue({
        code: VALIDATION_CODES.AI_NARROW_BORDERS,
        severity: 'error',
        path: aiPath,
        message: `fast_lane.ai has non-positive side border (${minBorder.toFixed(2)} m; must be >= ${AI_MIN_BORDER_METERS} m).`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS,
      });
    } else if (minBorder < AI_MIN_BORDER_METERS) {
      pushIssue({
        code: VALIDATION_CODES.AI_NARROW_BORDERS,
        severity: 'warning',
        path: aiPath,
        message: `fast_lane.ai has narrow side border (${minBorder.toFixed(2)} m < ${AI_MIN_BORDER_METERS} m).`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS,
      });
    }

    // EC-13: Point 0 desynced from AC_TIME_0_L / AC_TIME_0_R midpoint
    const t0L = timingGatePositions.get('AC_TIME_0_L');
    const t0R = timingGatePositions.get('AC_TIME_0_R');
    if (t0L && t0R) {
      const midX = (t0L[0] + t0R[0]) * 0.5;
      const midZ = (t0L[2] + t0R[2]) * 0.5;
      const p0 = spline.idealPoints[0]!;
      const dist = Math.hypot(p0.x - midX, p0.z - midZ);
      if (dist > 30) {
        pushIssue({
          code: VALIDATION_CODES.AI_POINT0_DESYNC,
          severity: 'error',
          path: aiPath,
          message: `fast_lane.ai Point 0 is ${dist.toFixed(1)} m away from AC_TIME_0_L/R midpoint (> 30 m).`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0,
        });
      } else if (dist > 10) {
        pushIssue({
          code: VALIDATION_CODES.AI_POINT0_DESYNC,
          severity: 'warning',
          path: aiPath,
          message: `fast_lane.ai Point 0 is ${dist.toFixed(1)} m away from AC_TIME_0_L/R midpoint (> 10 m).`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0,
        });
      }
    }

    // EC-15: Stale AI spline outside track world AABB (+ 50m margin)
    if (hasRoadVerts || hasAnyVerts) {
      const minX = (hasRoadVerts ? roadMinX : allMinX) - 50;
      const maxX = (hasRoadVerts ? roadMaxX : allMaxX) + 50;
      const minY = (hasRoadVerts ? roadMinY : allMinY) - 50;
      const maxY = (hasRoadVerts ? roadMaxY : allMaxY) + 50;
      const minZ = (hasRoadVerts ? roadMinZ : allMinZ) - 50;
      const maxZ = (hasRoadVerts ? roadMaxZ : allMaxZ) + 50;

      let outCount = 0;
      for (const p of spline.idealPoints) {
        if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY || p.z < minZ || p.z > maxZ) {
          outCount++;
        }
      }
      if (outCount / spline.idealPoints.length > 0.2) {
        pushIssue({
          code: VALIDATION_CODES.AI_OUT_OF_BOUNDS,
          severity: 'error',
          path: aiPath,
          message: `${Math.round((outCount / spline.idealPoints.length) * 100)}% of fast_lane.ai points lie outside track geometry bounds (+50 m margin).`,
        });
      }
    }
  };

  validateAiFile(fastLanePath, true);
  validateAiFile(pitLanePath, false);

  // EC-16: ui_track.json existence & pitboxes parity
  const uiJsonPath = `${layout.uiDir}/ui_track.json`;
  const uiJsonText = getBundleTextFile(bundle, uiJsonPath);
  if (uiJsonText === undefined) {
    pushIssue({
      code: VALIDATION_CODES.UI_TRACK_JSON_MISSING,
      severity: 'error',
      path: uiJsonPath,
      message: `Missing required track UI metadata file ${uiJsonPath}.`,
      autoFixId: VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT,
    });
  } else {
    try {
      const ui = parseUiTrackJson(uiJsonText);
      if (!ui.name || ui.name.trim().length === 0) {
        pushIssue({
          code: VALIDATION_CODES.UI_TRACK_NAME_MISSING,
          severity: 'error',
          path: uiJsonPath,
          message: `${uiJsonPath} is missing a non-empty "name" field.`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME,
        });
      }
      const pitboxesRaw = ui.pitboxes.trim();
      const pitboxes = /^\d+$/.test(pitboxesRaw) ? Number(pitboxesRaw) : Number.NaN;
      if (!Number.isFinite(pitboxes) || !Number.isInteger(pitboxes) || pitboxes < 1) {
        pushIssue({
          code: VALIDATION_CODES.UI_PITBOXES_MISMATCH,
          severity: 'error',
          path: uiJsonPath,
          message: `ui_track.json "pitboxes" ("${ui.pitboxes}") must be a positive integer >= 1.`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
        });
      } else if (!hasEncryptedKn5 && loadedScenes.length > 0) {
        const activePitCount = activePitNames.size;
        const activeStartCount = activeStartNames.size;
        if (activePitCount === 0 || pitboxes > activePitCount) {
          pushIssue({
            code: VALIDATION_CODES.UI_PITBOXES_MISMATCH,
            severity: 'error',
            path: uiJsonPath,
            message: `ui_track.json declares ${pitboxes} pitboxes, but active KN5 scene has only ${activePitCount} unique AC_PIT_* dummy node(s).`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
          });
        } else if (pitboxes > activeStartCount) {
          pushIssue({
            code: VALIDATION_CODES.UI_PITBOXES_MISMATCH,
            severity: 'warning',
            path: uiJsonPath,
            message: `ui_track.json declares ${pitboxes} pitboxes, exceeding ${activeStartCount} unique AC_START_* grid slots for Race sessions.`,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushIssue({
        code: VALIDATION_CODES.UI_TRACK_JSON_MISSING,
        severity: 'error',
        path: uiJsonPath,
        message: `Failed to parse ${uiJsonPath}: ${msg}`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT,
      });
    }
  }

  // EC-18: camera_facing.ini SURFACE= pointing to a Dummy node
  const camFacingPath = `${layout.dataDir}/camera_facing.ini`;
  const camFacingText = getBundleTextFile(bundle, camFacingPath);
  if (camFacingText !== undefined && allNodeMap.size > 0) {
    const entries = parseCameraFacingIni(camFacingText);
    const badEntries = entries.filter((e) => {
      const targetNode = allNodeMap.get(e.surface);
      return targetNode !== undefined && targetNode.nodeClass === 1;
    });
    if (badEntries.length > 0) {
      pushIssue({
        code: VALIDATION_CODES.CAMERA_FACING_DUMMY_TARGET,
        severity: target === 'vanilla' ? 'error' : 'warning',
        path: camFacingPath,
        message: `${camFacingPath} targets Dummy node(s) ${badEntries.map((e) => e.surface).join(', ')}; SURFACE must reference a Mesh node.`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_CAMERA_FACING_DUMMY,
      });
    }
  }

  // T2-F09-05: data/drs_zones.ini raw normalized spline range [0, 1] (wrap-around end < start is valid)
  const drsPath = `${layout.dataDir}/drs_zones.ini`;
  const drsText = getBundleTextFile(bundle, drsPath);
  if (drsText !== undefined) {
    const drsDoc = parseIni(drsText);
    const zoneSections = getSectionsByPrefix(drsDoc, 'ZONE_');
    for (const sec of zoneSections) {
      const invalidFields: string[] = [];
      for (const field of ['DETECTION', 'START', 'END'] as const) {
        const raw = getEntry(sec, field);
        if (raw === undefined) {
          invalidFields.push(`${field}=<missing>`);
          continue;
        }
        const trimmed = raw.trim();
        const v = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
        if (!Number.isFinite(v) || v < 0 || v > 1) {
          invalidFields.push(`${field}=${trimmed || '<empty>'}`);
        }
      }
      if (invalidFields.length > 0) {
        pushIssue({
          code: VALIDATION_CODES.DRS_ZONE_OUT_OF_RANGE,
          severity: 'error',
          path: drsPath,
          message: `${drsPath} [${sec.name}] has out-of-range or invalid normalized spline value(s) (${invalidFields.join(', ')}); values must be finite numbers within [0, 1].`,
        });
      }
    }
  }

  // T2-F09-06: data/cameras.ini [HEADER] CAMERA_COUNT parity check against [CAMERA_*] sections
  const camerasPath = `${layout.dataDir}/cameras.ini`;
  const camerasText = getBundleTextFile(bundle, camerasPath);
  if (camerasText !== undefined) {
    const doc = parseIni(camerasText);
    const header = getSection(doc, 'HEADER');
    const rawCount = getEntry(header, 'CAMERA_COUNT');
    const camSections = getSectionsByPrefix(doc, 'CAMERA_');
    if (rawCount === undefined) {
      if (camSections.length > 0) {
        pushIssue({
          code: VALIDATION_CODES.CAMERAS_COUNT_MISMATCH,
          severity: 'error',
          path: camerasPath,
          message: `${camerasPath} [HEADER] is missing CAMERA_COUNT while ${camSections.length} [CAMERA_*] section(s) exist.`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_CAMERAS_SYNC_COUNT,
        });
      }
    } else {
      const trimmed = rawCount.trim();
      const declared = Number(trimmed);
      if (
        trimmed.length === 0 ||
        !Number.isInteger(declared) ||
        declared < 0 ||
        declared !== camSections.length
      ) {
        pushIssue({
          code: VALIDATION_CODES.CAMERAS_COUNT_MISMATCH,
          severity: 'error',
          path: camerasPath,
          message: `${camerasPath} [HEADER] CAMERA_COUNT=${trimmed || '<empty>'} does not match actual [CAMERA_*] section count (${camSections.length}).`,
          autoFixId: VALIDATION_AUTOFIX_IDS.FIX_CAMERAS_SYNC_COUNT,
        });
      }
    }
  }

  // EX-23 & H2: map.ini & map.png dimension sync (raw SCALE_FACTOR and WIDTH/HEIGHT checked independently)
  const mapIniPath = `${layout.dataDir}/map.ini`;
  const mapIniText = getBundleTextFile(bundle, mapIniPath);
  const mapPngBytes = findBundleFileCaseInsensitive(bundle, layout.mapPath)?.data;
  if (mapIniText !== undefined) {
    const mapCfg = parseMapIni(mapIniText);
    const mapDoc = parseIni(mapIniText);
    const mapParams = getSection(mapDoc, 'PARAMETERS');
    const rawScale = getEntry(mapParams, 'SCALE_FACTOR');
    const rawWidth = getEntry(mapParams, 'WIDTH');
    const rawHeight = getEntry(mapParams, 'HEIGHT');

    const parseRawNumeric = (raw: string | undefined): number | undefined => {
      if (raw === undefined) return undefined;
      const trimmed = raw.trim();
      return trimmed.length > 0 ? Number(trimmed) : Number.NaN;
    };

    const parsedScale = parseRawNumeric(rawScale);
    const effectiveScale = parsedScale !== undefined ? parsedScale : mapCfg.scaleFactor;
    if (!Number.isFinite(effectiveScale) || effectiveScale <= 0) {
      pushIssue({
        code: VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH,
        severity: 'error',
        path: mapIniPath,
        message: `${mapIniPath} has invalid SCALE_FACTOR=${rawScale !== undefined ? rawScale.trim() || '<empty>' : mapCfg.scaleFactor} (must be a finite number > 0).`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS,
      });
    }

    const parsedWidth = parseRawNumeric(rawWidth);
    const parsedHeight = parseRawNumeric(rawHeight);
    const effectiveWidth = parsedWidth !== undefined ? parsedWidth : mapCfg.width;
    const effectiveHeight = parsedHeight !== undefined ? parsedHeight : mapCfg.height;
    if (
      !Number.isInteger(effectiveWidth) ||
      effectiveWidth <= 0 ||
      !Number.isInteger(effectiveHeight) ||
      effectiveHeight <= 0
    ) {
      pushIssue({
        code: VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH,
        severity: 'error',
        path: mapIniPath,
        message: `${mapIniPath} has invalid dimensions WIDTH=${rawWidth !== undefined ? rawWidth.trim() || '<empty>' : mapCfg.width}, HEIGHT=${rawHeight !== undefined ? rawHeight.trim() || '<empty>' : mapCfg.height} (must be positive integers > 0).`,
        autoFixId: VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS,
      });
    } else if (mapPngBytes) {
      try {
        const dims = inspectPngDimensions(mapPngBytes);
        if (dims.width !== mapCfg.width || dims.height !== mapCfg.height) {
          pushIssue({
            code: VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH,
            severity: 'error',
            path: mapIniPath,
            message: `${mapIniPath} dimensions (${mapCfg.width}x${mapCfg.height}) do not match ${layout.mapPath} (${dims.width}x${dims.height}).`,
            autoFixId: VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        pushIssue({
          code: VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH,
          severity: 'error',
          path: layout.mapPath,
          message: `Invalid PNG header in ${layout.mapPath}: ${msg}`,
        });
      }
    }
  }

  // T2-F10-02 & T2-F10-05: CSP extension/ext_config.ini semantic checks (gated on target === 'csp')
  if (target === 'csp') {
    const extCandidates = bundle.layoutId
      ? [`${bundle.layoutId}/extension/ext_config.ini`, 'extension/ext_config.ini']
      : ['extension/ext_config.ini'];
    const checkedExtPaths = new Set<string>();

    for (const extConfigPath of extCandidates) {
      if (checkedExtPaths.has(extConfigPath)) continue;
      const extText = getBundleTextFile(bundle, extConfigPath);
      if (extText === undefined) continue;
      checkedExtPaths.add(extConfigPath);

      const extCfg = parseExtConfigIni(extText);

      // T2-F10-02: [GRASS_FX] without OCCLUDING_MATERIALS or OCCLUDING_MATERIALS_ALPHA
      if (
        extCfg.grassFx &&
        extCfg.grassFx.occludingMaterials.length === 0 &&
        (extCfg.grassFx.occludingMaterialsAlpha?.length ?? 0) === 0
      ) {
        pushIssue({
          code: VALIDATION_CODES.CSP_GRASSFX_NO_OCCLUDERS,
          severity: 'warning',
          path: extConfigPath,
          message: `${extConfigPath} [GRASS_FX] has empty or missing OCCLUDING_MATERIALS; grass blades may bleed through road/kerb meshes.`,
        });
      }

      // T2-F10-05: Non-fatal cross-check of CSP material selectors against loaded KN5 materials
      if (!hasEncryptedKn5 && loadedScenes.length > 0) {
        const sceneMaterialNames: string[] = [];
        const sceneMaterialNamesLower = new Set<string>();
        for (const { scene } of loadedScenes) {
          for (const mat of scene.materials) {
            sceneMaterialNames.push(mat.name);
            sceneMaterialNamesLower.add(mat.name.toLowerCase());
          }
        }

        const referencedTokens: string[] = [];
        if (extCfg.grassFx) {
          referencedTokens.push(
            ...extCfg.grassFx.grassMaterials,
            ...extCfg.grassFx.occludingMaterials,
            ...(extCfg.grassFx.occludingMaterialsAlpha ?? []),
            ...(extCfg.grassFx.originalGrassMaterials ?? [])
          );
        }
        if (extCfg.rainFx) {
          referencedTokens.push(
            ...extCfg.rainFx.puddlesMaterials,
            ...extCfg.rainFx.soakingMaterials,
            ...extCfg.rainFx.smoothMaterials,
            ...extCfg.rainFx.roughMaterials,
            ...(extCfg.rainFx.linesMaterials ?? [])
          );
        }
        for (const ls of extCfg.lightSeries) {
          if (ls.materials) referencedTokens.push(...parseIniCsv(ls.materials));
        }
        for (const ma of extCfg.materialAdjustments) {
          if (ma.materials) referencedTokens.push(...parseIniCsv(ma.materials));
        }
        for (const sr of extCfg.shaderReplacements) {
          if (sr.materials) referencedTokens.push(...parseIniCsv(sr.materials));
        }

        const unmatched: string[] = [];
        const unmatchedSeen = new Set<string>();
        for (const rawToken of referencedTokens) {
          const token = rawToken.trim();
          if (token.length === 0 || isCspDynamicSelector(token)) continue;
          if (!matchCspMaterialSelector(token, sceneMaterialNames, sceneMaterialNamesLower)) {
            const lower = token.toLowerCase();
            if (!unmatchedSeen.has(lower)) {
              unmatchedSeen.add(lower);
              unmatched.push(token);
            }
          }
        }

        if (unmatched.length > 0) {
          pushIssue({
            code: VALIDATION_CODES.CSP_UNKNOWN_MATERIAL,
            severity: 'warning',
            path: extConfigPath,
            message: `${extConfigPath} references unknown material(s) not present in loaded KN5 scene(s): ${unmatched.join(', ')}.`,
          });
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
