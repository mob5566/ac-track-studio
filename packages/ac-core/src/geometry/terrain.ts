import type { Kn5MeshNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type { SplineFrame } from '../types/project.js';
import {
  addScaled3,
  clamp,
  cross3,
  dist3,
  dot3,
  norm3,
  scale3,
  sub3,
} from '../spline/vec3.js';
import { buildChunkedMeshes, MeshBufferBuilder } from './mesh-builder.js';

export interface TerrainSkirtOptions {
  sandMaterialId: number;
  grassMaterialId: number;
  chunkLengthMeters: number;
  shoulderWidth?: number; // default 2.5 m
  grassWidth?: number;    // default 18.0 m
}

interface CurvatureEnvelopes {
  left: Float32Array;
  right: Float32Array;
  segDs: Float32Array;
  isClosed: boolean;
}

/**
 * Computes closed-loop-aware local max-curvature envelopes per side (+binormal = left,
 * -binormal = right) so peak inner-corner curvature is never underestimated below raw
 * curvature and S-bend sign flips never cancel out.
 */
function computeCurvatureEnvelopes(
  frames: readonly SplineFrame[]
): CurvatureEnvelopes {
  const n = frames.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const segDs = new Float32Array(n);
  if (n < 2) {
    return { left, right, segDs, isClosed: false };
  }

  const isClosed =
    n >= 3 && dist3(frames[0]!.position, frames[n - 1]!.position) < 0.25;
  const ringN = isClosed ? n - 1 : n;

  for (let i = 0; i < ringN; i++) {
    if (i < n - 1) {
      const dsS = frames[i + 1]!.s - frames[i]!.s;
      const dsP = dist3(frames[i]!.position, frames[i + 1]!.position);
      segDs[i] = Math.max(1e-3, Number.isFinite(dsS) && dsS > 1e-3 ? dsS : dsP);
    } else {
      segDs[i] = segDs[Math.max(0, i - 1)]!;
    }
  }
  if (isClosed) {
    segDs[n - 1] = segDs[0]!;
  }

  // Per-segment signed curvature toward left (+binormal)
  const segCount = isClosed ? ringN : n - 1;
  const segKappa = new Float32Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const a = frames[i]!;
    const b = frames[isClosed ? (i + 1) % ringN : i + 1]!;
    const ds = segDs[i]!;
    const dT = sub3(b.tangent, a.tangent);
    const avgB = norm3(
      [
        a.binormal[0] + b.binormal[0],
        a.binormal[1] + b.binormal[1],
        a.binormal[2] + b.binormal[2],
      ],
      a.binormal
    );
    segKappa[i] = dot3(dT, avgB) / ds;
  }

  const rawLeft = new Float32Array(ringN);
  const rawRight = new Float32Array(ringN);

  for (let i = 0; i < ringN; i++) {
    const prevIdx = isClosed ? (i - 1 + ringN) % ringN : Math.max(0, i - 1);
    const nextIdx = isClosed ? (i + 1) % ringN : Math.min(ringN - 1, i + 1);
    const prev = frames[prevIdx]!;
    const next = frames[nextIdx]!;
    const dsCentral =
      isClosed
        ? segDs[prevIdx]! + segDs[i]!
        : Math.max(1e-3, next.s - prev.s);
    const dT = sub3(next.tangent, prev.tangent);
    const kCentral = dot3(dT, frames[i]!.binormal) / Math.max(1e-3, dsCentral);

    const kSegPrev =
      isClosed
        ? segKappa[prevIdx]!
        : i > 0
          ? segKappa[i - 1]!
          : kCentral;
    const kSegNext =
      isClosed
        ? segKappa[i]!
        : i < segCount
          ? segKappa[i]!
          : kCentral;

    rawLeft[i] = Math.max(0, kCentral, kSegPrev, kSegNext);
    rawRight[i] = Math.max(0, -kCentral, -kSegPrev, -kSegNext);
  }

  // Local max-dilation envelope over [i-3..i+3] with closed-loop wrap
  const windowHalf = 3;
  for (let i = 0; i < ringN; i++) {
    let maxL = 0;
    let maxR = 0;
    for (let k = -windowHalf; k <= windowHalf; k++) {
      const idx = isClosed
        ? (i + k + ringN) % ringN
        : clamp(i + k, 0, ringN - 1);
      if (rawLeft[idx]! > maxL) maxL = rawLeft[idx]!;
      if (rawRight[idx]! > maxR) maxR = rawRight[idx]!;
    }
    left[i] = maxL;
    right[i] = maxR;
  }

  if (isClosed) {
    left[n - 1] = left[0]!;
    right[n - 1] = right[0]!;
  }

  return { left, right, segDs, isClosed };
}

/**
 * Computes curvature-clamped and longitudinally slope-rate-limited runoff widths
 * for a single side so tight inside hairpins never fold or invert triangles.
 */
function computeSideAllowedRunoffs(
  frames: readonly SplineFrame[],
  env: CurvatureEnvelopes,
  side: 'left' | 'right',
  totalRunoff: number
): Float32Array {
  const n = frames.length;
  const ringN = env.isClosed ? n - 1 : n;
  const kappaArr = side === 'left' ? env.left : env.right;
  const allowed = new Float32Array(n);

  for (let i = 0; i < ringN; i++) {
    const rawW = frames[i]!.width;
    const halfW = (Number.isFinite(rawW) && rawW > 0 ? rawW : 12) * 0.5;
    const kappaSide = kappaArr[i]!;
    if (kappaSide <= 1e-4) {
      allowed[i] = totalRunoff;
    } else {
      const safeRadius = 0.65 / kappaSide;
      const targetReach = Math.min(halfW + totalRunoff, safeRadius);
      allowed[i] = clamp(targetReach - halfW, 0.5, totalRunoff);
    }
  }

  // Forward + backward min-propagation slope limiter (|d(runoff)/ds| <= 0.35)
  // Guarantees adjacent rows never jump outward faster than forward progression
  // while never exceeding the local curvature-safe envelope.
  const maxSlope = 0.35;
  const passes = env.isClosed ? 2 : 1;
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < ringN; i++) {
      if (!env.isClosed && i === 0) continue;
      const prev = env.isClosed ? (i - 1 + ringN) % ringN : i - 1;
      const limit = allowed[prev]! + maxSlope * env.segDs[prev]!;
      if (limit < allowed[i]!) {
        allowed[i] = limit;
      }
    }
    for (let i = ringN - 1; i >= 0; i--) {
      if (!env.isClosed && i === ringN - 1) continue;
      const next = env.isClosed ? (i + 1) % ringN : i + 1;
      const limit = allowed[next]! + maxSlope * env.segDs[i]!;
      if (limit < allowed[i]!) {
        allowed[i] = limit;
      }
    }
  }

  if (env.isClosed) {
    allowed[n - 1] = allowed[0]!;
  }

  return allowed;
}

interface SkirtColumnSpec {
  distFromRoadEdge: number;
  upOffset: number;
}

function buildSkirtStripSide(
  frames: readonly SplineFrame[],
  allowedRunoffs: Float32Array,
  side: 'left' | 'right',
  namePrefix: string,
  materialId: number,
  chunkLengthMeters: number,
  totalRunoff: number,
  columnsTemplate: readonly SkirtColumnSpec[]
): Kn5MeshNode[] {
  const colCount = columnsTemplate.length - 1;
  const vertsPerRow = columnsTemplate.length;
  const sideSign = side === 'left' ? 1 : -1;

  return buildChunkedMeshes(
    frames,
    chunkLengthMeters,
    namePrefix,
    (startIdx, endIdx, chunkName) => {
      const builder = new MeshBufferBuilder();
      const rowCount = endIdx - startIdx + 1;

      for (let r = 0; r < rowCount; r++) {
        const frameIdx = startIdx + r;
        const f = frames[frameIdx]!;
        const rawW = f.width;
        const halfW = (Number.isFinite(rawW) && rawW > 0 ? rawW : 12) * 0.5;
        const allowedRunoff = allowedRunoffs[frameIdx]!;
        const scaleFactor = clamp(allowedRunoff / totalRunoff, 0.02, 1.0);

        // Compute ordered column positions strictly DECREASING in lat (LEFT -> RIGHT)
        // Left side: outer (+halfW + maxDist) -> inner (+halfW + minDist)
        // Right side: inner (-halfW - minDist) -> outer (-halfW - maxDist)
        const rowPositions: Vec3[] = new Array(vertsPerRow);
        const rowU: number[] = new Array(vertsPerRow);

        for (let k = 0; k < vertsPerRow; k++) {
          const tplIdx = side === 'left' ? vertsPerRow - 1 - k : k;
          const spec = columnsTemplate[tplIdx]!;
          const dist = spec.distFromRoadEdge * scaleFactor;
          const lat = sideSign * (halfW + dist);
          let pos = addScaled3(f.position, f.binormal, lat);
          pos = addScaled3(pos, f.normal, spec.upOffset);
          rowPositions[k] = pos;
          rowU[k] = dist / 8.0;
        }

        const vCoord = f.s / 8.0;
        const tan: Vec3 = scale3(f.binormal, -1);

        for (let k = 0; k < vertsPerRow; k++) {
          const prevPos = rowPositions[Math.max(0, k - 1)]!;
          const nextPos = rowPositions[Math.min(vertsPerRow - 1, k + 1)]!;
          const latVec = sub3(nextPos, prevPos);
          const vNorm = norm3(cross3(latVec, f.tangent), f.normal);
          builder.addVertex(rowPositions[k]!, vNorm, rowU[k]!, vCoord, tan);
        }
      }

      for (let r = 0; r < rowCount - 1; r++) {
        const row0 = r * vertsPerRow;
        const row1 = (r + 1) * vertsPerRow;
        for (let c = 0; c < colCount; c++) {
          builder.addLoftQuad(
            row0 + c,
            row0 + c + 1,
            row1 + c,
            row1 + c + 1
          );
        }
      }

      return builder.build({
        name: chunkName,
        materialId,
        active: true,
        isVisible: true,
        isRenderable: true,
        castShadows: false,
      });
    }
  );
}

/**
 * Generates smoothly graded gravel shoulder (`1SAND_L/R_*`) and grass runoff skirt
 * (`1GRASS_L/R_*`) meshes on both sides of the main road spline, with automatic
 * curvature-aware clamping on tight inside hairpins.
 */
export function buildTerrainSkirtMeshes(
  frames: readonly SplineFrame[],
  options: TerrainSkirtOptions
): { sandMeshes: Kn5MeshNode[]; grassMeshes: Kn5MeshNode[] } {
  if (frames.length < 2) {
    return { sandMeshes: [], grassMeshes: [] };
  }

  const shoulderW =
    options.shoulderWidth !== undefined &&
    Number.isFinite(options.shoulderWidth) &&
    options.shoulderWidth > 0
      ? clamp(options.shoulderWidth, 0.5, 20)
      : 2.5;
  const grassW =
    options.grassWidth !== undefined &&
    Number.isFinite(options.grassWidth) &&
    options.grassWidth > 0
      ? clamp(options.grassWidth, 1.0, 100)
      : 18.0;
  const totalRunoff = shoulderW + grassW;
  const envelopes = computeCurvatureEnvelopes(frames);
  const allowedLeft = computeSideAllowedRunoffs(frames, envelopes, 'left', totalRunoff);
  const allowedRight = computeSideAllowedRunoffs(frames, envelopes, 'right', totalRunoff);

  const sandCols: SkirtColumnSpec[] = [
    { distFromRoadEdge: 0.0, upOffset: -0.025 },
    { distFromRoadEdge: shoulderW * 0.5, upOffset: -0.06 },
    { distFromRoadEdge: shoulderW, upOffset: -0.14 },
  ];

  const grassCols: SkirtColumnSpec[] = [
    { distFromRoadEdge: shoulderW, upOffset: -0.14 },
    { distFromRoadEdge: shoulderW + grassW * 0.2, upOffset: -0.35 },
    { distFromRoadEdge: shoulderW + grassW * 0.45, upOffset: -0.75 },
    { distFromRoadEdge: shoulderW + grassW * 0.72, upOffset: -1.35 },
    { distFromRoadEdge: totalRunoff, upOffset: -2.0 },
  ];

  const sandMeshes: Kn5MeshNode[] = [
    ...buildSkirtStripSide(
      frames,
      allowedLeft,
      'left',
      '1SAND_L',
      options.sandMaterialId,
      options.chunkLengthMeters,
      totalRunoff,
      sandCols
    ),
    ...buildSkirtStripSide(
      frames,
      allowedRight,
      'right',
      '1SAND_R',
      options.sandMaterialId,
      options.chunkLengthMeters,
      totalRunoff,
      sandCols
    ),
  ];

  const grassMeshes: Kn5MeshNode[] = [
    ...buildSkirtStripSide(
      frames,
      allowedLeft,
      'left',
      '1GRASS_L',
      options.grassMaterialId,
      options.chunkLengthMeters,
      totalRunoff,
      grassCols
    ),
    ...buildSkirtStripSide(
      frames,
      allowedRight,
      'right',
      '1GRASS_R',
      options.grassMaterialId,
      options.chunkLengthMeters,
      totalRunoff,
      grassCols
    ),
  ];

  return { sandMeshes, grassMeshes };
}
