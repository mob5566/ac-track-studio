import * as THREE from 'three';
import {
  findBundleFileCaseInsensitive,
  parseAiSpline,
  resolveLayoutPaths,
  type AiSpline,
  type RoadSpline,
  type TrackBundle,
} from '@ac-studio/core';

export interface BuiltAiLineOverlay {
  group: THREE.Group;
  dispose: () => void;
}

/**
 * Extracts and parses the active layout's `fast_lane.ai` from a TrackBundle.
 */
export function extractActiveLayoutAiSpline(bundle: TrackBundle | null): AiSpline | null {
  if (!bundle) return null;
  const layoutPaths = resolveLayoutPaths(bundle);
  const aiFile =
    findBundleFileCaseInsensitive(bundle, `${layoutPaths.aiDir}/fast_lane.ai`) ??
    findBundleFileCaseInsensitive(bundle, 'ai/fast_lane.ai');
  if (!aiFile) return null;
  try {
    const parsed = parseAiSpline(aiFile.data);
    return parsed.idealPoints.length >= 2 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Converts a parsed binary `AiSpline` into a `RoadSpline` suitable for
 * `SplineFlythroughController` in Edit Mode so users can preview an AI lap.
 */
export function aiSplineToFlythroughRoadSpline(ai: AiSpline): RoadSpline | null {
  const pts = ai.idealPoints;
  if (pts.length < 3) return null;

  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const gap = Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z);
  const closed = gap <= 35;

  const maxNodes = 140;
  const stride = Math.max(1, Math.floor(pts.length / maxNodes));
  const nodes: RoadSpline['nodes'] = [];

  for (let i = 0; i < pts.length; i += stride) {
    const p = pts[i]!;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
    const d = ai.detailPoints[i];
    const width =
      d && Number.isFinite(d.sideLeft) && Number.isFinite(d.sideRight)
        ? Math.max(4, Math.min(40, d.sideLeft + d.sideRight))
        : 10;
    const bankingDeg =
      d && Number.isFinite(d.camber)
        ? Math.max(-35, Math.min(35, (d.camber * 180) / Math.PI))
        : 0;
    nodes.push({ id: `ai_${i}`, x: p.x, y: p.y, z: p.z, width, bankingDeg });
  }

  if (nodes.length < 3) return null;
  return { closed, nodes, kerbRanges: [], wallRanges: [] };
}

/**
 * Builds a 3D Three.js overlay showing the active layout's `fast_lane.ai` centerline,
 * left/right AI border rails, directional chevrons, and green Point 0 start ring.
 */
export function buildAiLine3dOverlay(ai: AiSpline): BuiltAiLineOverlay {
  const group = new THREE.Group();
  group.name = 'ai_line_3d_overlay';
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const pts = ai.idealPoints;
  if (pts.length < 2) {
    return { group, dispose: () => {} };
  }

  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const isClosed = Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z) <= 35;

  const centerPositions: number[] = [];
  const leftPositions: number[] = [];
  const rightPositions: number[] = [];
  const chevronPositions: number[] = [];

  const n = pts.length;
  const stride = Math.max(1, Math.floor(n / 600));
  let distSinceChevron = 0;

  for (let i = 0; i < n; i += stride) {
    const curr = pts[i]!;
    if (!Number.isFinite(curr.x) || !Number.isFinite(curr.y) || !Number.isFinite(curr.z)) {
      continue;
    }
    const prev = pts[(i - stride + n) % n]!;
    const next = pts[(i + stride) % n]!;
    centerPositions.push(curr.x, curr.y + 0.35, curr.z);

    const fx = next.x - prev.x;
    const fz = next.z - prev.z;
    const fLen = Math.hypot(fx, fz) || 1;
    const fwdX = fx / fLen;
    const fwdZ = fz / fLen;
    const rightX = -fwdZ;
    const rightZ = fwdX;

    const d = ai.detailPoints[i];
    const sL = d && Number.isFinite(d.sideLeft) ? Math.min(18, Math.max(1.5, d.sideLeft)) : 4;
    const sR = d && Number.isFinite(d.sideRight) ? Math.min(18, Math.max(1.5, d.sideRight)) : 4;

    leftPositions.push(curr.x - rightX * sL, curr.y + 0.25, curr.z - rightZ * sL);
    rightPositions.push(curr.x + rightX * sR, curr.y + 0.25, curr.z + rightZ * sR);

    if (i > 0) {
      distSinceChevron += Math.hypot(curr.x - prev.x, curr.z - prev.z);
    }
    if (distSinceChevron >= 35) {
      distSinceChevron = 0;
      const tipX = curr.x + fwdX * 2.2;
      const tipZ = curr.z + fwdZ * 2.2;
      const y = curr.y + 0.4;
      const wingL_X = curr.x - fwdX * 0.8 - rightX * 1.4;
      const wingL_Z = curr.z - fwdZ * 0.8 - rightZ * 1.4;
      const wingR_X = curr.x - fwdX * 0.8 + rightX * 1.4;
      const wingR_Z = curr.z - fwdZ * 0.8 + rightZ * 1.4;
      chevronPositions.push(wingL_X, y, wingL_Z, tipX, y, tipZ);
      chevronPositions.push(wingR_X, y, wingR_Z, tipX, y, tipZ);
    }
  }

  const addLine = (
    positions: number[],
    color: number,
    opacity: number,
    loop: boolean,
    name: string,
  ) => {
    if (positions.length < 6) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      depthTest: true,
    });
    const obj = loop ? new THREE.LineLoop(geom, mat) : new THREE.Line(geom, mat);
    obj.name = name;
    obj.userData = { ignoreRaycast: true, isAcMarker: true };
    geometries.push(geom);
    materials.push(mat);
    group.add(obj);
  };

  // Glowing cyan AI racing centerline
  addLine(centerPositions, 0x22d3ee, 1.0, isClosed, 'ai_fast_lane_center');
  // Subtle amber AI border rails
  addLine(leftPositions, 0xf59e0b, 0.45, isClosed, 'ai_fast_lane_left');
  addLine(rightPositions, 0xf59e0b, 0.45, isClosed, 'ai_fast_lane_right');

  // Direction chevrons
  if (chevronPositions.length >= 6) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(chevronPositions, 3));
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    const segs = new THREE.LineSegments(geom, mat);
    segs.name = 'ai_fast_lane_chevrons';
    segs.userData = { ignoreRaycast: true, isAcMarker: true };
    geometries.push(geom);
    materials.push(mat);
    group.add(segs);
  }

  // Green Point 0 start ring
  const ringGeom = new THREE.RingGeometry(1.1, 1.8, 24);
  ringGeom.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(ringGeom, ringMat);
  ring.name = 'ai_fast_lane_point0';
  ring.position.set(first.x, first.y + 0.4, first.z);
  ring.userData = { ignoreRaycast: true, isAcMarker: true };
  geometries.push(ringGeom);
  materials.push(ringMat);
  group.add(ring);

  return {
    group,
    dispose: () => {
      group.clear();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
