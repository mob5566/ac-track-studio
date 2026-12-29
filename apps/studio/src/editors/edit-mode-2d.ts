import {
  findBundleFileCaseInsensitive,
  parseAiSpline,
  resolveLayoutPaths,
  type Kn5Node,
  type Kn5Scene,
  type OverlayObject,
  type TrackBundle,
} from '@ac-studio/core';
import type { PlanBounds } from './canvas-utils';

export interface Edit2dAiPoint {
  x: number;
  y: number;
  z: number;
  sideLeft: number;
  sideRight: number;
  camberDeg: number;
  t: number;
}

export interface Edit2dMarker {
  name: string;
  x: number;
  z: number;
  kind: 'pit' | 'start' | 'time' | 'overlay';
}

export interface EditMode2dData {
  trackLabel: string;
  aiPoints: Edit2dAiPoint[];
  totalLengthMeters: number;
  roadPointsXZ: Array<[number, number]>;
  markers: Edit2dMarker[];
  bounds: PlanBounds;
  hasGeometry: boolean;
}

function classifyMarker(name: string): Edit2dMarker['kind'] | null {
  const upper = name.toUpperCase();
  if (upper.startsWith('AC_PIT_')) return 'pit';
  if (upper.startsWith('AC_START_') || upper.startsWith('AC_HOTLAP_START_')) return 'start';
  if (upper.startsWith('AC_TIME_') || upper.startsWith('AC_AB_')) return 'time';
  return null;
}

function multiplyRowMajor4x4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let row = 0; row < 4; row += 1) {
    const r = row * 4;
    for (let col = 0; col < 4; col += 1) {
      out[r + col] =
        (a[r] ?? 0) * (b[col] ?? 0) +
        (a[r + 1] ?? 0) * (b[4 + col] ?? 0) +
        (a[r + 2] ?? 0) * (b[8 + col] ?? 0) +
        (a[r + 3] ?? 0) * (b[12 + col] ?? 0);
    }
  }
  return out;
}

const IDENTITY_4X4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

export function extractEditMode2dData(
  bundle: TrackBundle | null,
  kn5Scene: Kn5Scene | null,
  overlayObjects: readonly OverlayObject[],
): EditMode2dData {
  const trackLabel = bundle
    ? bundle.layoutId
      ? `${bundle.trackId} / ${bundle.layoutId}`
      : bundle.trackId
    : kn5Scene?.root.name ?? 'Imported Track';

  const aiPoints: Edit2dAiPoint[] = [];
  let totalLengthMeters = 0;

  if (bundle) {
    const layoutPaths = resolveLayoutPaths(bundle);
    const aiFile =
      findBundleFileCaseInsensitive(bundle, `${layoutPaths.aiDir}/fast_lane.ai`) ??
      findBundleFileCaseInsensitive(bundle, 'ai/fast_lane.ai');
    if (aiFile) {
      try {
        const parsed = parseAiSpline(aiFile.data);
        const pts = parsed.idealPoints;
        if (pts.length >= 2) {
          const cumDist: number[] = [0];
          for (let i = 1; i < pts.length; i += 1) {
            const prev = pts[i - 1]!;
            const curr = pts[i]!;
            cumDist.push(
              cumDist[i - 1]! + Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z),
            );
          }
          totalLengthMeters = cumDist[cumDist.length - 1] ?? 0;
          const step = Math.max(1, Math.floor(pts.length / 400));
          for (let i = 0; i < pts.length; i += step) {
            const p = pts[i]!;
            const d = parsed.detailPoints[i];
            aiPoints.push({
              x: p.x,
              y: p.y,
              z: p.z,
              sideLeft: d && Number.isFinite(d.sideLeft) ? Math.min(40, Math.max(0, d.sideLeft)) : 0,
              sideRight: d && Number.isFinite(d.sideRight) ? Math.min(40, Math.max(0, d.sideRight)) : 0,
              camberDeg: d && Number.isFinite(d.camber) ? (d.camber * 180) / Math.PI : 0,
              t: totalLengthMeters > 1e-4 ? (cumDist[i] ?? 0) / totalLengthMeters : i / Math.max(1, pts.length - 1),
            });
          }
          // Ensure final point is included
          const lastIdx = pts.length - 1;
          if (lastIdx % step !== 0) {
            const p = pts[lastIdx]!;
            const d = parsed.detailPoints[lastIdx];
            aiPoints.push({
              x: p.x,
              y: p.y,
              z: p.z,
              sideLeft: d && Number.isFinite(d.sideLeft) ? Math.min(40, Math.max(0, d.sideLeft)) : 0,
              sideRight: d && Number.isFinite(d.sideRight) ? Math.min(40, Math.max(0, d.sideRight)) : 0,
              camberDeg: d && Number.isFinite(d.camber) ? (d.camber * 180) / Math.PI : 0,
              t: 1,
            });
          }
        }
      } catch {
        // Ignore malformed AI file and fall back to KN5 geometry
      }
    }
  }

  const roadPointsXZ: Array<[number, number]> = [];
  const fallbackMeshPointsXZ: Array<[number, number]> = [];
  const markers: Edit2dMarker[] = [];

  if (kn5Scene) {
    const roadNodes: Array<{ positions: Float32Array; vertexCount: number }> = [];
    const anyMeshNodes: Array<{ positions: Float32Array; vertexCount: number }> = [];

    const walk = (node: Kn5Node, parentMatrix: Float32Array) => {
      if (!node.active) return;
      let worldMatrix = parentMatrix;
      if (node.nodeClass === 1) {
        worldMatrix = multiplyRowMajor4x4(node.transform, parentMatrix);
        const kind = classifyMarker(node.name);
        if (kind) {
          markers.push({
            name: node.name,
            x: worldMatrix[12] ?? 0,
            z: worldMatrix[14] ?? 0,
            kind,
          });
        }
      } else if (node.vertexCount > 0) {
        if (/^(?:\d+ROAD|\d+PIT|VIS_ROAD)/i.test(node.name)) {
          roadNodes.push({ positions: node.positions, vertexCount: node.vertexCount });
        } else {
          anyMeshNodes.push({ positions: node.positions, vertexCount: node.vertexCount });
        }
      }
      for (const child of node.children) {
        walk(child, worldMatrix);
      }
    };
    walk(kn5Scene.root, IDENTITY_4X4);

    const sampleNodes = (
      nodes: Array<{ positions: Float32Array; vertexCount: number }>,
      target: Array<[number, number]>,
      maxPoints: number,
    ) => {
      const totalVerts = nodes.reduce((sum, n) => sum + n.vertexCount, 0);
      if (totalVerts === 0) return;
      const stride = Math.max(1, Math.floor(totalVerts / maxPoints));
      let seen = 0;
      for (const n of nodes) {
        for (let v = 0; v < n.vertexCount; v += 1) {
          if (seen % stride === 0) {
            const x = n.positions[v * 3] ?? 0;
            const z = n.positions[v * 3 + 2] ?? 0;
            if (Number.isFinite(x) && Number.isFinite(z)) {
              target.push([x, z]);
            }
          }
          seen += 1;
        }
      }
    };

    sampleNodes(roadNodes, roadPointsXZ, 3000);
    if (roadPointsXZ.length === 0) {
      sampleNodes(anyMeshNodes, fallbackMeshPointsXZ, 2000);
    }
  }

  for (const obj of overlayObjects) {
    markers.push({
      name: obj.name,
      x: obj.position[0],
      z: obj.position[2],
      kind: classifyMarker(obj.name) ?? 'overlay',
    });
  }

  const effectiveRoadPts = roadPointsXZ.length > 0 ? roadPointsXZ : fallbackMeshPointsXZ;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const includeXZ = (x: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (const p of aiPoints) includeXZ(p.x, p.z);
  for (const [x, z] of effectiveRoadPts) includeXZ(x, z);
  for (const m of markers) includeXZ(m.x, m.z);

  const hasGeometry = Number.isFinite(minX) && Number.isFinite(maxX);
  if (!hasGeometry) {
    minX = -100;
    maxX = 100;
    minZ = -100;
    maxZ = 100;
  }

  const rawSpanX = Math.max(20, maxX - minX);
  const rawSpanZ = Math.max(20, maxZ - minZ);
  const pad = Math.max(12, Math.max(rawSpanX, rawSpanZ) * 0.1);
  const bounds: PlanBounds = {
    minX: minX - pad,
    maxX: maxX + pad,
    minZ: minZ - pad,
    maxZ: maxZ + pad,
    spanX: maxX - minX + pad * 2,
    spanZ: maxZ - minZ + pad * 2,
  };

  return {
    trackLabel,
    aiPoints,
    totalLengthMeters,
    roadPointsXZ: effectiveRoadPts,
    markers,
    bounds,
    hasGeometry,
  };
}
