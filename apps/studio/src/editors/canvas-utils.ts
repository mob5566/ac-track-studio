import type { SplineFrame, SplineNode } from '@ac-studio/core';

export interface PlanBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  spanX: number;
  spanZ: number;
}

export interface CanvasPoint {
  px: number;
  py: number;
}

export interface ElevationStats {
  minY: number;
  maxY: number;
  minBankDeg: number;
  maxBankDeg: number;
  totalLength: number;
}

export const ELEVATION_PADDING = {
  left: 44,
  right: 42,
  top: 22,
  bottom: 24,
} as const;

export function computePlanBounds(
  frames: readonly SplineFrame[],
  pitFrames: readonly SplineFrame[],
  nodes: readonly SplineNode[],
  paddingRatio = 0.14,
): PlanBounds {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const expand = (x: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (const f of frames) {
    expand(f.position[0], f.position[2]);
  }
  for (const f of pitFrames) {
    expand(f.position[0], f.position[2]);
  }
  for (const n of nodes) {
    expand(n.x, n.z);
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) {
    return {
      minX: -100,
      maxX: 100,
      minZ: -100,
      maxZ: 100,
      spanX: 200,
      spanZ: 200,
    };
  }

  const rawSpanX = Math.max(20, maxX - minX);
  const rawSpanZ = Math.max(20, maxZ - minZ);
  const padX = rawSpanX * paddingRatio;
  const padZ = rawSpanZ * paddingRatio;

  const pMinX = minX - padX;
  const pMaxX = maxX + padX;
  const pMinZ = minZ - padZ;
  const pMaxZ = maxZ + padZ;

  return {
    minX: pMinX,
    maxX: pMaxX,
    minZ: pMinZ,
    maxZ: pMaxZ,
    spanX: Math.max(20, pMaxX - pMinX),
    spanZ: Math.max(20, pMaxZ - pMinZ),
  };
}

export function getPlanProjectionScale(
  bounds: PlanBounds,
  width: number,
  height: number,
  marginPx = 16,
): { scale: number; offsetX: number; offsetY: number } {
  const usableW = Math.max(10, width - marginPx * 2);
  const usableH = Math.max(10, height - marginPx * 2);
  const scale = Math.min(usableW / bounds.spanX, usableH / bounds.spanZ);
  const drawnW = bounds.spanX * scale;
  const drawnH = bounds.spanZ * scale;
  const offsetX = (width - drawnW) * 0.5;
  const offsetY = (height - drawnH) * 0.5;
  return { scale, offsetX, offsetY };
}

/**
 * Projects world (x, z) meters onto 2D top-down canvas pixels (+X right, +Z down),
 * matching Assetto Corsa map.ini worldToMapPixel orientation.
 */
export function worldToPlanCanvas(
  x: number,
  z: number,
  bounds: PlanBounds,
  width: number,
  height: number,
  marginPx = 16,
): CanvasPoint {
  const { scale, offsetX, offsetY } = getPlanProjectionScale(bounds, width, height, marginPx);
  return {
    px: offsetX + (x - bounds.minX) * scale,
    py: offsetY + (z - bounds.minZ) * scale,
  };
}

/**
 * Inverse projection from 2D top-down canvas pixels back to world (x, z) meters.
 */
export function planCanvasToWorld(
  px: number,
  py: number,
  bounds: PlanBounds,
  width: number,
  height: number,
  marginPx = 16,
): { x: number; z: number } {
  const { scale, offsetX, offsetY } = getPlanProjectionScale(bounds, width, height, marginPx);
  const safeScale = scale > 1e-6 ? scale : 1;
  return {
    x: bounds.minX + (px - offsetX) / safeScale,
    z: bounds.minZ + (py - offsetY) / safeScale,
  };
}

/**
 * Computes approximate normalized arc-length parameter t in [0, 1] for each spline control node.
 */
export function computeNodeNormalizedT(nodes: readonly SplineNode[], closed: boolean): number[] {
  const n = nodes.length;
  if (n === 0) return [];
  if (n === 1) return [0];

  const cum: number[] = [0];
  let total = 0;
  for (let i = 1; i < n; i += 1) {
    const a = nodes[i - 1]!;
    const b = nodes[i]!;
    total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    cum.push(total);
  }
  if (closed) {
    const last = nodes[n - 1]!;
    const first = nodes[0]!;
    total += Math.hypot(first.x - last.x, first.y - last.y, first.z - last.z);
  }

  if (total <= 1e-6) {
    return nodes.map((_, idx) => idx / Math.max(1, closed ? n : n - 1));
  }
  return cum.map((d) => Math.min(1, Math.max(0, d / total)));
}

/**
 * Computes elevation (Y) and banking (degrees) axis ranges with safe non-zero spans.
 */
export function computeElevationStats(frames: readonly SplineFrame[]): ElevationStats {
  if (frames.length === 0) {
    return {
      minY: -2,
      maxY: 10,
      minBankDeg: -10,
      maxBankDeg: 10,
      totalLength: 0,
    };
  }

  let rawMinY = Number.POSITIVE_INFINITY;
  let rawMaxY = Number.NEGATIVE_INFINITY;
  let maxAbsBank = 0;

  for (const f of frames) {
    const y = f.position[1];
    if (Number.isFinite(y)) {
      if (y < rawMinY) rawMinY = y;
      if (y > rawMaxY) rawMaxY = y;
    }
    const bankDeg = (f.bankingRad * 180) / Math.PI;
    if (Number.isFinite(bankDeg)) {
      const absB = Math.abs(bankDeg);
      if (absB > maxAbsBank) maxAbsBank = absB;
    }
  }

  if (!Number.isFinite(rawMinY) || !Number.isFinite(rawMaxY)) {
    rawMinY = 0;
    rawMaxY = 4;
  }

  const rawSpanY = rawMaxY - rawMinY;
  const yPad = Math.max(2, rawSpanY * 0.14);
  const minY = rawMinY - yPad;
  const maxY = rawMaxY + yPad;
  const bankLimit = Math.max(10, Math.ceil((maxAbsBank * 1.2) / 5) * 5);
  const lastFrame = frames[frames.length - 1];

  return {
    minY,
    maxY: maxY - minY < 4 ? minY + 4 : maxY,
    minBankDeg: -bankLimit,
    maxBankDeg: bankLimit,
    totalLength: lastFrame?.s ?? 0,
  };
}

/**
 * Hit-tests control nodes in 2D plan pixel space, returning closest index within `hitRadiusPx`.
 */
export function hitTestPlanNodes(
  px: number,
  py: number,
  nodes: readonly SplineNode[],
  bounds: PlanBounds,
  width: number,
  height: number,
  hitRadiusPx = 14,
): number | null {
  let bestIdx: number | null = null;
  let bestDistSq = hitRadiusPx * hitRadiusPx;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    const pt = worldToPlanCanvas(node.x, node.z, bounds, width, height);
    const dSq = (pt.px - px) ** 2 + (pt.py - py) ** 2;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Maps elevation Y (m) to vertical canvas pixel inside the elevation graph plot area.
 */
export function elevationYToCanvasPy(
  y: number,
  stats: ElevationStats,
  height: number,
): number {
  const plotH = Math.max(10, height - ELEVATION_PADDING.top - ELEVATION_PADDING.bottom);
  const norm = (y - stats.minY) / Math.max(1e-4, stats.maxY - stats.minY);
  return ELEVATION_PADDING.top + (1 - norm) * plotH;
}

/**
 * Inverse mapping from elevation graph vertical canvas pixel to world elevation Y (m).
 */
export function canvasPyToElevationY(
  py: number,
  stats: ElevationStats,
  height: number,
): number {
  const plotH = Math.max(10, height - ELEVATION_PADDING.top - ELEVATION_PADDING.bottom);
  const norm = 1 - (py - ELEVATION_PADDING.top) / plotH;
  return stats.minY + norm * (stats.maxY - stats.minY);
}
