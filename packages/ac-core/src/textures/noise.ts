import type { RgbaImage } from '../types/dds.js';

export function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

export function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Deterministic periodic 2D hash returning a float in [0, 1].
 * Wraps cleanly modulo (periodX, periodY) for 100% seamless tileability.
 */
export function hash2DPeriodic(
  ix: number,
  iy: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const wx = ((ix % periodX) + periodX) % periodX;
  const wy = ((iy % periodY) + periodY) % periodY;
  let h =
    (Math.imul(wx, 374761393) +
      Math.imul(wy, 668265263) +
      Math.imul(seed, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Tileable 2D value noise with integer frequency (freqX, freqY) over u, v in [0, 1).
 */
export function periodicValueNoise(
  u: number,
  v: number,
  freqX: number,
  freqY: number,
  seed: number
): number {
  const gx = u * freqX;
  const gy = v * freqY;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = fade(gx - ix);
  const fy = fade(gy - iy);

  const v00 = hash2DPeriodic(ix, iy, freqX, freqY, seed);
  const v10 = hash2DPeriodic(ix + 1, iy, freqX, freqY, seed);
  const v01 = hash2DPeriodic(ix, iy + 1, freqX, freqY, seed);
  const v11 = hash2DPeriodic(ix + 1, iy + 1, freqX, freqY, seed);

  const nx0 = v00 + (v10 - v00) * fx;
  const nx1 = v01 + (v11 - v01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

/**
 * Tileable multi-octave Fractal Brownian Motion in [0, 1].
 */
export function periodicFbm(
  u: number,
  v: number,
  baseFreqX: number,
  baseFreqY: number,
  octaves: number,
  persistence: number,
  seed: number
): number {
  let sum = 0;
  let amp = 1.0;
  let norm = 0;
  let fx = baseFreqX;
  let fy = baseFreqY;

  for (let o = 0; o < octaves; o++) {
    sum += periodicValueNoise(u, v, fx, fy, seed + o * 97) * amp;
    norm += amp;
    amp *= persistence;
    fx <<= 1;
    fy <<= 1;
  }

  return norm > 0 ? sum / norm : 0.5;
}

export interface WorleySample {
  f1: number;
  f2: number;
  cellVal: number;
}

/**
 * Tileable periodic Worley cellular noise for gravel pebbles and stone aggregate.
 */
export function periodicWorley(
  u: number,
  v: number,
  freqX: number,
  freqY: number,
  seed: number
): WorleySample {
  const gx = u * freqX;
  const gy = v * freqY;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);

  let f1 = 1e9;
  let f2 = 1e9;
  let cellVal = 0.5;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const jx = 0.15 + 0.7 * hash2DPeriodic(cx, cy, freqX, freqY, seed);
      const jy = 0.15 + 0.7 * hash2DPeriodic(cx, cy, freqX, freqY, seed + 53);
      const ddx = cx + jx - gx;
      const ddy = cy + jy - gy;
      const dist = Math.hypot(ddx, ddy);

      if (dist < f1) {
        f2 = f1;
        f1 = dist;
        cellVal = hash2DPeriodic(cx, cy, freqX, freqY, seed + 131);
      } else if (dist < f2) {
        f2 = dist;
      }
    }
  }

  return { f1, f2, cellVal };
}

/**
 * Converts a periodic scalar heightfield (length = size * size) into a seamless
 * RGB tangent-space normal map (Z-dominant, DirectX +V down convention).
 */
export function heightToNormalMap(
  heights: Float32Array,
  size: number,
  strength: number
): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4);

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    const rowM = ym * size;
    const row0 = y * size;
    const rowP = yp * size;

    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const tl = heights[rowM + xm]!;
      const t = heights[rowM + x]!;
      const tr = heights[rowM + xp]!;
      const l = heights[row0 + xm]!;
      const r = heights[row0 + xp]!;
      const bl = heights[rowP + xm]!;
      const b = heights[rowP + x]!;
      const br = heights[rowP + xp]!;

      const gx = (tl + 2 * l + bl - (tr + 2 * r + br)) * 0.25 * strength;
      const gy = (tl + 2 * t + tr - (bl + 2 * b + br)) * 0.25 * strength;
      const nz = 1.0;

      const invLen = 1 / Math.hypot(gx, gy, nz);
      const outIdx = (row0 + x) * 4;
      data[outIdx] = clampByte((gx * invLen * 0.5 + 0.5) * 255);
      data[outIdx + 1] = clampByte((gy * invLen * 0.5 + 0.5) * 255);
      data[outIdx + 2] = clampByte((nz * invLen * 0.5 + 0.5) * 255);
      data[outIdx + 3] = 255;
    }
  }

  return { width: size, height: size, data };
}
