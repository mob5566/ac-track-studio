import type { Vec3 } from '../types/math.js';

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

export function addScaled3(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function lenSq3(v: Vec3): number {
  return v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
}

export function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

export function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function norm3(v: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(l) || l < 1e-10) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/**
 * Constructs a strictly right-handed orthonormal track frame from a forward tangent
 * and banking angle (radians, + = right-side up).
 * +Z local = tangent (forward)
 * +Y local = normal (up)
 * +X local = binormal = normal x tangent (left)
 */
export function buildBankedFrameBasis(
  rawTangent: Vec3,
  bankingRad: number
): { tangent: Vec3; normal: Vec3; binormal: Vec3 } {
  const tangent = norm3(rawTangent, [0, 0, 1]);
  const worldUp: Vec3 =
    Math.abs(tangent[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];

  // Unbanked left binormal: worldUp x tangent
  const b0 = norm3(cross3(worldUp, tangent), [1, 0, 0]);
  // Unbanked road normal: tangent x b0
  const n0 = norm3(cross3(tangent, b0), [0, 1, 0]);

  const cosB = Math.cos(bankingRad);
  const sinB = Math.sin(bankingRad);

  // Positive banking raises right edge (-binormal) upward (+n0):
  // B = cos(theta) * B0 - sin(theta) * N0
  // N = cos(theta) * N0 + sin(theta) * B0
  const binormal = norm3(
    [
      b0[0] * cosB - n0[0] * sinB,
      b0[1] * cosB - n0[1] * sinB,
      b0[2] * cosB - n0[2] * sinB,
    ],
    b0
  );
  const normal = norm3(cross3(tangent, binormal), n0);

  return { tangent, normal, binormal };
}
