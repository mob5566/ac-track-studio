import * as THREE from 'three';
import {
  cloneTrackBundle,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  parseAiSpline,
  parseKn5,
  parseModelsIni,
  parseUiTrackJson,
  resolveLayoutPaths,
  sampleTrackSpline,
  serializeUiTrackJson,
  setBundleTextFile,
  type Kn5DummyNode,
  type Kn5Node,
  type Kn5Scene,
  type OverlayObject,
  type PlacedAcObject,
  type PlacedAcObjectType,
  type TrackBundle,
  type TrackProject,
  type Vec3,
} from '@ac-studio/core';
import {
  safeNormalizeLower,
  stripNodesByUpperName,
} from '../import-export/bundle-helpers';
import { useStudioStore } from '../store/studioStore';
import type { AcPlacementSelectType, RoadHitInfo } from '../store/types';

export { stripNodesByUpperName };

export const AC_PLACER_OPTIONS: readonly { value: AcPlacementSelectType; label: string }[] = [
  { value: 'AC_PIT', label: 'AC_PIT (Pit Box)' },
  { value: 'AC_START', label: 'AC_START (Race Grid)' },
  { value: 'AC_HOTLAP_START', label: 'AC_HOTLAP_START (Hotlap)' },
  { value: 'AC_TIME_0', label: 'AC_TIME_0 (Start/Finish Gate L/R)' },
  { value: 'AC_TIME_1', label: 'AC_TIME_1 (Sector 1 Gate L/R)' },
  { value: 'AC_TIME_2', label: 'AC_TIME_2 (Sector 2 Gate L/R)' },
  { value: 'AC_AB_START', label: 'AC_AB_START (A-to-B Start L/R)' },
  { value: 'AC_AB_FINISH', label: 'AC_AB_FINISH (A-to-B Finish L/R)' },
] as const;

const RAD_TO_DEG = 180 / Math.PI;
const GATE_HALF_SPAN_METERS = 7.5;
const SPAWN_HEIGHT_OFFSET_METERS = 0.6;

export interface ComputedAcTransform {
  position: Vec3;
  rotationDeg: Vec3; // [pitchDeg, yawDeg, rollDeg] matching buildDummyMatrixFromEuler
  matrix: Float32Array;
  left: Vec3;
  up: Vec3;
  forward: Vec3;
}

function normalizeVec3(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-6) return [...fallback];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * Computes a strictly orthonormal right-handed +Y-up DirectX row-major 4x4 transform
 * (and exact YXZ Euler angles matching `@ac-studio/core`'s `buildDummyMatrixFromEuler`).
 */
export function computeOrthonormalAcTransform(
  point: Vec3,
  normal: Vec3,
  rawForward: Vec3 = [0, 0, 1],
  heightOffset = SPAWN_HEIGHT_OFFSET_METERS,
): ComputedAcTransform {
  let up = normalizeVec3(normal, [0, 1, 0]);
  if (up[1] < 0) {
    up = [-up[0], -up[1], -up[2]];
  }
  if (Math.fround(up[1]) <= 1e-4) {
    up = [0, 1, 0];
  }

  const safeForward: Vec3 = [
    Number.isFinite(rawForward[0]) ? rawForward[0] : 0,
    Number.isFinite(rawForward[1]) ? rawForward[1] : 0,
    Number.isFinite(rawForward[2]) ? rawForward[2] : 1,
  ];
  const fwdDotUp = dot3(safeForward, up);
  let projFwd: Vec3 = [
    safeForward[0] - up[0] * fwdDotUp,
    safeForward[1] - up[1] * fwdDotUp,
    safeForward[2] - up[2] * fwdDotUp,
  ];
  if (Math.hypot(projFwd[0], projFwd[1], projFwd[2]) < 1e-5) {
    const fallbackAxis: Vec3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
    projFwd = cross3(up, fallbackAxis);
  }
  const fwd0 = normalizeVec3(projFwd, [0, 0, 1]);
  const left = normalizeVec3(cross3(up, fwd0), [1, 0, 0]);
  const forward = normalizeVec3(cross3(left, up), [0, 0, 1]);

  const px = Number.isFinite(point[0]) ? point[0] : 0;
  const py = Number.isFinite(point[1]) ? point[1] : 0;
  const pz = Number.isFinite(point[2]) ? point[2] : 0;
  const safeOffset = Number.isFinite(heightOffset) ? heightOffset : SPAWN_HEIGHT_OFFSET_METERS;
  const position: Vec3 = [
    px + up[0] * safeOffset,
    py + up[1] * safeOffset,
    pz + up[2] * safeOffset,
  ];

  const matrix = new Float32Array([
    left[0],
    left[1],
    left[2],
    0,
    up[0],
    up[1],
    up[2],
    0,
    forward[0],
    forward[1],
    forward[2],
    0,
    position[0],
    position[1],
    position[2],
    1,
  ]);

  const threeMat = new THREE.Matrix4().fromArray([
    left[0],
    left[1],
    left[2],
    0,
    up[0],
    up[1],
    up[2],
    0,
    forward[0],
    forward[1],
    forward[2],
    0,
    0,
    0,
    0,
    1,
  ]);
  const euler = new THREE.Euler().setFromRotationMatrix(threeMat, 'YXZ');
  const rotationDeg: Vec3 = [
    euler.x * RAD_TO_DEG,
    euler.y * RAD_TO_DEG,
    euler.z * RAD_TO_DEG,
  ];

  return {
    position,
    rotationDeg,
    matrix,
    left,
    up,
    forward,
  };
}

export function deriveRoadForwardDirection(
  hitPoint: Vec3,
  mode: 'create' | 'edit',
  project: TrackProject,
  existingBundle: TrackBundle | null,
): Vec3 {
  if (mode === 'edit' && existingBundle) {
    const layoutPaths = resolveLayoutPaths(existingBundle);
    const aiBytes = findBundleFileCaseInsensitive(
      existingBundle,
      `${layoutPaths.aiDir}/fast_lane.ai`,
    )?.data;
    if (aiBytes && aiBytes.byteLength > 16) {
      try {
        const spline = parseAiSpline(aiBytes);
        const pts = spline.idealPoints;
        if (pts.length >= 2) {
          let bestIdx = 0;
          let bestDistSq = Infinity;
          for (let i = 0; i < pts.length; i += 1) {
            const p = pts[i]!;
            const dx = p.x - hitPoint[0];
            const dy = p.y - hitPoint[1];
            const dz = p.z - hitPoint[2];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < bestDistSq) {
              bestDistSq = d2;
              bestIdx = i;
            }
          }
          const first = pts[0]!;
          const last = pts[pts.length - 1]!;
          const prevLast = pts[pts.length - 2]!;
          const endGap = Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z);
          const stepStart = Math.hypot(
            pts[1]!.x - first.x,
            pts[1]!.y - first.y,
            pts[1]!.z - first.z,
          );
          const stepEnd = Math.hypot(
            last.x - prevLast.x,
            last.y - prevLast.y,
            last.z - prevLast.z,
          );
          const stepDist = Math.max(stepStart, stepEnd);

          let isOpenSpline = pts.length === 2;
          if (!isOpenSpline) {
            if (endGap > Math.max(25, stepDist * 4)) {
              isOpenSpline = true;
            } else if (endGap > 1e-4) {
              const wrapX = first.x - last.x;
              const wrapY = first.y - last.y;
              const wrapZ = first.z - last.z;
              const incX = last.x - prevLast.x;
              const incY = last.y - prevLast.y;
              const incZ = last.z - prevLast.z;
              if (wrapX * incX + wrapY * incY + wrapZ * incZ <= 0) {
                isOpenSpline = true;
              }
            }
          }

          let dir: Vec3;
          if (isOpenSpline && bestIdx === pts.length - 1) {
            const prev = pts[bestIdx - 1]!;
            const curr = pts[bestIdx]!;
            dir = [curr.x - prev.x, curr.y - prev.y, curr.z - prev.z];
          } else {
            const curr = pts[bestIdx]!;
            const next = pts[(bestIdx + 1) % pts.length]!;
            dir = [next.x - curr.x, next.y - curr.y, next.z - curr.z];
            if (Math.hypot(dir[0], dir[1], dir[2]) <= 1e-4 && bestIdx === pts.length - 1) {
              const prev = pts[bestIdx - 1]!;
              dir = [curr.x - prev.x, curr.y - prev.y, curr.z - prev.z];
            }
          }
          if (Math.hypot(dir[0], dir[1], dir[2]) > 1e-4) {
            return normalizeVec3(dir, [0, 0, 1]);
          }
        }
      } catch {
        // fallback below
      }
    }

    // Circular road heuristic around origin if point is away from origin
    const r = Math.hypot(hitPoint[0], hitPoint[2]);
    if (r > 5) {
      return normalizeVec3([-hitPoint[2], 0, hitPoint[0]], [0, 0, 1]);
    }
    return [0, 0, 1];
  }

  // Create mode: nearest spline frame tangent
  try {
    const frames = sampleTrackSpline(project.mainSpline, 4);
    if (frames.length > 0) {
      let best = frames[0]!;
      let bestDistSq = Infinity;
      for (const f of frames) {
        const dx = f.position[0] - hitPoint[0];
        const dy = f.position[1] - hitPoint[1];
        const dz = f.position[2] - hitPoint[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          best = f;
        }
      }
      return normalizeVec3(best.tangent, [0, 0, 1]);
    }
  } catch {
    // fallback
  }
  return [0, 0, 1];
}

function collectNodeNamesFromKn5(node: Kn5Node, out: Set<string>): void {
  out.add(node.name.toUpperCase());
  for (const child of node.children) {
    collectNodeNamesFromKn5(child, out);
  }
}

function findNextSequentialIndex(prefix: string, existingUpperNames: ReadonlySet<string>): number {
  let idx = 0;
  while (existingUpperNames.has(`${prefix}_${idx}`)) {
    idx += 1;
  }
  return idx;
}

function isTimingGatePairTool(toolType: AcPlacementSelectType): boolean {
  return (
    toolType === 'AC_TIME_0' ||
    toolType === 'AC_TIME_1' ||
    toolType === 'AC_TIME_2' ||
    toolType === 'AC_AB_START' ||
    toolType === 'AC_AB_FINISH'
  );
}

function mapToolToPlacedType(toolType: AcPlacementSelectType): PlacedAcObjectType {
  if (toolType === 'AC_TIME_0' || toolType === 'AC_TIME_1' || toolType === 'AC_TIME_2') {
    return 'AC_TIME';
  }
  return toolType;
}

export interface GeneratedAcPlacementEntry {
  name: string;
  acObjectType: PlacedAcObjectType;
  position: Vec3;
  rotationDeg: Vec3;
  matrix: Float32Array;
  replaceExistingName: boolean;
}

/**
 * Pure naming + geometry generator for AC special-object road placement.
 * - `AC_PIT` / `AC_START`: next sequential free index (`AC_PIT_0`, `AC_PIT_1`, ...).
 * - `AC_HOTLAP_START`: `AC_HOTLAP_START_0` (replaces existing if present).
 * - `AC_TIME_0/1/2`, `AC_AB_START`, `AC_AB_FINISH`: emits BOTH `_L` and `_R` nodes
 *   laterally offset ±7.5 m along local ±left.
 */
export function createPlacedAcEntries(
  toolType: AcPlacementSelectType,
  hit: RoadHitInfo,
  existingUpperNames: ReadonlySet<string>,
  rawForward: Vec3,
): GeneratedAcPlacementEntry[] {
  const baseTransform = computeOrthonormalAcTransform(hit.point, hit.normal, rawForward);
  const acObjectType = mapToolToPlacedType(toolType);

  if (isTimingGatePairTool(toolType)) {
    const leftPos: Vec3 = [
      hit.point[0] + baseTransform.left[0] * GATE_HALF_SPAN_METERS,
      hit.point[1] + baseTransform.left[1] * GATE_HALF_SPAN_METERS,
      hit.point[2] + baseTransform.left[2] * GATE_HALF_SPAN_METERS,
    ];
    const rightPos: Vec3 = [
      hit.point[0] - baseTransform.left[0] * GATE_HALF_SPAN_METERS,
      hit.point[1] - baseTransform.left[1] * GATE_HALF_SPAN_METERS,
      hit.point[2] - baseTransform.left[2] * GATE_HALF_SPAN_METERS,
    ];
    const leftTf = computeOrthonormalAcTransform(leftPos, hit.normal, rawForward);
    const rightTf = computeOrthonormalAcTransform(rightPos, hit.normal, rawForward);

    return [
      {
        name: `${toolType}_L`,
        acObjectType,
        position: leftTf.position,
        rotationDeg: leftTf.rotationDeg,
        matrix: leftTf.matrix,
        replaceExistingName: true,
      },
      {
        name: `${toolType}_R`,
        acObjectType,
        position: rightTf.position,
        rotationDeg: rightTf.rotationDeg,
        matrix: rightTf.matrix,
        replaceExistingName: true,
      },
    ];
  }

  if (toolType === 'AC_HOTLAP_START') {
    return [
      {
        name: 'AC_HOTLAP_START_0',
        acObjectType,
        position: baseTransform.position,
        rotationDeg: baseTransform.rotationDeg,
        matrix: baseTransform.matrix,
        replaceExistingName: true,
      },
    ];
  }

  const nextIndex = findNextSequentialIndex(toolType, existingUpperNames);
  return [
    {
      name: `${toolType}_${nextIndex}`,
      acObjectType,
      position: baseTransform.position,
      rotationDeg: baseTransform.rotationDeg,
      matrix: baseTransform.matrix,
      replaceExistingName: false,
    },
  ];
}

export function countActivePitsInKn5(node: Kn5Node, parentActive = true): number {
  const effectiveActive = parentActive && node.active;
  let count = 0;
  if (effectiveActive && node.nodeClass === 1 && /^AC_PIT_\d+$/i.test(node.name)) {
    count += 1;
  }
  for (const child of node.children) {
    count += countActivePitsInKn5(child, effectiveActive);
  }
  return count;
}

// stripNodesByUpperName is shared from ../import-export/bundle-helpers and re-exported above.

function collectActivePitNamesFromKn5(node: Kn5Node, out: Set<string>, parentActive = true): void {
  const active = parentActive && node.active;
  if (active && node.nodeClass === 1 && /^AC_PIT_\d+$/i.test(node.name)) {
    out.add(node.name.toUpperCase());
  }
  for (const child of node.children) {
    collectActivePitNamesFromKn5(child, out, active);
  }
}

interface SiblingKn5Info {
  nodeNames: Set<string>;
  pitNames: Set<string>;
  hasUnreadableSibling: boolean;
}

function collectSiblingKn5Info(
  bundle: TrackBundle,
  primaryBaseKn5Path: string | null | undefined,
): SiblingKn5Info {
  const nodeNames = new Set<string>();
  const pitNames = new Set<string>();
  let hasUnreadableSibling = false;

  const layoutPaths = resolveLayoutPaths(bundle);
  const modelsIniText = getBundleTextFile(bundle, layoutPaths.modelsIniPath);
  if (!modelsIniText) {
    return { nodeNames, pitNames, hasUnreadableSibling };
  }

  let modelFiles: string[] = [];
  try {
    const cfg = parseModelsIni(modelsIniText);
    modelFiles = cfg.models
      .map((m) => m.file)
      .filter((f) => typeof f === 'string' && f.trim().length > 0);
  } catch {
    return { nodeNames, pitNames, hasUnreadableSibling: true };
  }

  let primaryLower = primaryBaseKn5Path ? safeNormalizeLower(primaryBaseKn5Path) : null;
  if (!primaryLower) {
    for (const relFile of modelFiles) {
      const found = findBundleFileCaseInsensitive(bundle, relFile);
      if (found) {
        primaryLower = safeNormalizeLower(found.actualPath);
        break;
      }
    }
  }

  const visitedPaths = new Set<string>();
  for (const relFile of modelFiles) {
    const relLower = safeNormalizeLower(relFile);
    if (primaryLower && relLower !== null && relLower === primaryLower) continue;
    const found = findBundleFileCaseInsensitive(bundle, relFile);
    if (!found) {
      hasUnreadableSibling = true;
      continue;
    }
    const foundLower = safeNormalizeLower(found.actualPath);
    if (primaryLower && foundLower !== null && foundLower === primaryLower) continue;
    if (foundLower !== null && visitedPaths.has(foundLower)) continue;
    if (foundLower !== null) visitedPaths.add(foundLower);

    const parsed = parseKn5(found.data);
    if (parsed.ok) {
      collectNodeNamesFromKn5(parsed.scene.root, nodeNames);
      collectActivePitNamesFromKn5(parsed.scene.root, pitNames, true);
    } else {
      hasUnreadableSibling = true;
    }
  }

  return { nodeNames, pitNames, hasUnreadableSibling };
}

export function syncEditBundlePitboxesCount(
  bundle: TrackBundle,
  kn5Scene: Kn5Scene | null,
  overlayObjects: readonly OverlayObject[],
  primaryBaseKn5Path?: string | null,
): TrackBundle {
  // Never destructively overwrite ui_track.json pitboxes when base or sibling KN5 geometry is unavailable/encrypted/corrupt.
  if (!kn5Scene) {
    return bundle;
  }

  const uniquePitNames = new Set<string>();
  collectActivePitNamesFromKn5(kn5Scene.root, uniquePitNames, true);

  const siblingInfo = collectSiblingKn5Info(bundle, primaryBaseKn5Path);
  if (siblingInfo.hasUnreadableSibling) {
    return bundle;
  }
  for (const pitName of siblingInfo.pitNames) {
    uniquePitNames.add(pitName);
  }

  for (const ov of overlayObjects) {
    if (/^AC_PIT_\d+$/i.test(ov.name)) {
      uniquePitNames.add(ov.name.toUpperCase());
    }
  }

  const pitCount = Math.max(1, uniquePitNames.size || countActivePitsInKn5(kn5Scene.root));
  const nextBundle = cloneTrackBundle(bundle);
  const layoutPaths = resolveLayoutPaths(nextBundle);
  const uiPath = `${layoutPaths.uiDir}/ui_track.json`;
  const existingUiText = getBundleTextFile(nextBundle, uiPath);
  if (existingUiText) {
    try {
      const ui = parseUiTrackJson(existingUiText);
      ui.pitboxes = String(pitCount);
      setBundleTextFile(nextBundle, uiPath, serializeUiTrackJson(ui));
    } catch {
      // keep existing file untouched if malformed
    }
  }
  return nextBundle;
}

/**
 * Places the currently selected AC special object at `hit` according to the active Studio mode
 * and Dual-Mode policy (Overlay vs Direct vs Encrypted vs Create).
 */
export function placeAcObjectAtHit(hit: RoadHitInfo): GeneratedAcPlacementEntry[] {
  const store = useStudioStore.getState();
  const toolType = store.m4.selectedPlacementType;
  const rawForward = deriveRoadForwardDirection(
    hit.point,
    store.mode,
    store.project,
    store.m4.existingBundle,
  );

  // Edit Mode placement
  if (store.mode === 'edit' && store.m4.existingBundle) {
    const existingNames = new Set<string>();
    if (store.m4.kn5Scene) {
      collectNodeNamesFromKn5(store.m4.kn5Scene.root, existingNames);
    }
    const siblingInfo = collectSiblingKn5Info(store.m4.existingBundle, store.m4.baseKn5Path);
    for (const name of siblingInfo.nodeNames) {
      existingNames.add(name);
    }
    for (const ov of store.m4.overlayObjects) {
      existingNames.add(ov.name.toUpperCase());
    }

    const entries = createPlacedAcEntries(toolType, hit, existingNames, rawForward);

    if (store.m4.editMode === 'direct' && store.m4.kn5Scene && !store.m4.kn5Encrypted) {
      const replaceSet = new Set(
        entries.filter((e) => e.replaceExistingName).map((e) => e.name.toUpperCase()),
      );
      const strippedRoot = stripNodesByUpperName(store.m4.kn5Scene.root, replaceSet);
      const keptOverlays =
        replaceSet.size > 0
          ? store.m4.overlayObjects.filter((ov) => !replaceSet.has(ov.name.toUpperCase()))
          : store.m4.overlayObjects;
      const overlaysChanged = keptOverlays.length !== store.m4.overlayObjects.length;

      const addedDummies: Kn5DummyNode[] = entries.map((e) => ({
        nodeClass: 1,
        name: e.name,
        active: true,
        transform: new Float32Array(e.matrix),
        children: [],
      }));
      const nextScene: Kn5Scene = {
        ...store.m4.kn5Scene,
        root: {
          ...strippedRoot,
          children: [...strippedRoot.children, ...addedDummies],
        },
      };

      const nextBundle =
        toolType === 'AC_PIT'
          ? syncEditBundlePitboxesCount(
              store.m4.existingBundle,
              nextScene,
              keptOverlays,
              store.m4.baseKn5Path,
            )
          : store.m4.existingBundle;
      const bundleChanged = nextBundle !== store.m4.existingBundle;

      store.patchM4State({
        kn5Scene: nextScene,
        ...(overlaysChanged ? { overlayObjects: keptOverlays } : {}),
        existingBundle: nextBundle,
        selectedSceneNodeName: entries[0]?.name ?? store.m4.selectedSceneNodeName,
        isPlacementActive: false,
        placementMode: null,
        kn5Dirty: true,
        kn5Revision: store.m4.kn5Revision + 1,
        bundleRevision:
          bundleChanged || overlaysChanged
            ? store.m4.bundleRevision + 1
            : store.m4.bundleRevision,
      });
      store.setIoFeedback({
        kind: 'info',
        message: `Placed ${entries.map((e) => e.name).join(' & ')} directly in .kn5`,
      });
      return entries;
    }

    // Safe Overlay Mode / Encrypted Read-Only Mode: append to overlayObjects (base .kn5 untouched!)
    const replaceSet = new Set(
      entries.filter((e) => e.replaceExistingName).map((e) => e.name.toUpperCase()),
    );
    const keptOverlays = store.m4.overlayObjects.filter(
      (ov) => !replaceSet.has(ov.name.toUpperCase()),
    );
    const newOverlays: OverlayObject[] = entries.map((e, idx) => ({
      id: `ovl_${Date.now()}_${idx}_${e.name}`,
      name: e.name,
      kind: 'ac_object',
      acObjectType: e.acObjectType,
      position: [...e.position] as Vec3,
      rotationDeg: [...e.rotationDeg] as Vec3,
    }));
    const nextOverlays = [...keptOverlays, ...newOverlays];

    const canSyncPitboxes = !store.m4.kn5Encrypted && store.m4.kn5Scene !== null;
    const nextBundle =
      toolType === 'AC_PIT' && canSyncPitboxes
        ? syncEditBundlePitboxesCount(
            store.m4.existingBundle,
            store.m4.kn5Scene,
            nextOverlays,
            store.m4.baseKn5Path,
          )
        : store.m4.existingBundle;
    const bundleChanged = nextBundle !== store.m4.existingBundle;

    store.patchM4State({
      overlayObjects: nextOverlays,
      existingBundle: nextBundle,
      selectedSceneNodeName: entries[0]?.name ?? store.m4.selectedSceneNodeName,
      isPlacementActive: false,
      placementMode: null,
      bundleRevision: bundleChanged ? store.m4.bundleRevision + 1 : store.m4.bundleRevision,
    });
    store.setIoFeedback({
      kind: 'info',
      message: `Placed ${entries.map((e) => e.name).join(' & ')} in Overlay Mode`,
    });
    return entries;
  }

  // Create Mode placement -> store in project.placedObjects (history-tracked)
  const existingNames = new Set<string>(
    (store.project.placedObjects ?? []).map((o) => o.name.toUpperCase()),
  );
  const entries = createPlacedAcEntries(toolType, hit, existingNames, rawForward);
  const replaceSet = new Set(
    entries.filter((e) => e.replaceExistingName).map((e) => e.name.toUpperCase()),
  );

  store.replaceProjectWithHistory((draft) => {
    const existing = (draft.placedObjects ?? []).filter(
      (o) => !replaceSet.has(o.name.toUpperCase()),
    );
    const added: PlacedAcObject[] = entries.map((e, idx) => ({
      id: `ac_${Date.now()}_${idx}_${e.name}`,
      name: e.name,
      type: e.acObjectType,
      position: [...e.position] as Vec3,
      rotationYDeg: e.rotationDeg[1],
      pitchDeg: e.rotationDeg[0],
      rollDeg: e.rotationDeg[2],
    }));
    draft.placedObjects = [...existing, ...added];
  });
  store.patchM4State({
    selectedSceneNodeName: entries[0]?.name ?? store.m4.selectedSceneNodeName,
    isPlacementActive: false,
    placementMode: null,
  });
  store.setIoFeedback({
    kind: 'info',
    message: `Placed ${entries.map((e) => e.name).join(' & ')} on road`,
  });
  return entries;
}

/**
 * Removes an Edit-Mode overlay object by ID, syncing `overlayObjectsByLayout` and
 * re-syncing `ui_track.json` `pitboxes` whenever an `AC_PIT_*` overlay is removed.
 */
export function removeOverlayObjectById(id: string): void {
  const store = useStudioStore.getState();
  const removed = store.m4.overlayObjects.find((o) => o.id === id);
  if (!removed) return;

  const nextOverlays = store.m4.overlayObjects.filter((o) => o.id !== id);
  const isPit = /^AC_PIT_\d+$/i.test(removed.name);
  const canSyncPitboxes = !store.m4.kn5Encrypted && store.m4.kn5Scene !== null;
  const nextBundle =
    isPit && store.m4.existingBundle && canSyncPitboxes
      ? syncEditBundlePitboxesCount(
          store.m4.existingBundle,
          store.m4.kn5Scene,
          nextOverlays,
          store.m4.baseKn5Path,
        )
      : store.m4.existingBundle;
  const bundleChanged = nextBundle !== store.m4.existingBundle;

  store.patchM4State({
    overlayObjects: nextOverlays,
    existingBundle: nextBundle,
    selectedSceneNodeName:
      removed.name === store.m4.selectedSceneNodeName ? null : store.m4.selectedSceneNodeName,
    bundleRevision: bundleChanged ? store.m4.bundleRevision + 1 : store.m4.bundleRevision,
  });
}
