import type { Vec3 } from './math.js';

export interface AiIdealPoint {
  x: number;
  y: number;
  z: number;
  length: number; // cumulative arc length from Point 0 in meters (length[0] = 0)
  id: number;     // 0-based sequential index (0..N-1)
}

export interface AiDetailPoint {
  speed: number;         // [0] Target AI speed (m/s)
  gas: number;           // [1] Throttle (0..1)
  brake: number;         // [2] Brake (0..1)
  obsoleteLatG: number;  // [3] Legacy lateral G
  radius: number;        // [4] Signed turn radius (m)
  sideLeft: number;      // [5] Distance from line to left track edge (m; >= 1.5 m)
  sideRight: number;     // [6] Distance from line to right track edge (m; >= 1.5 m)
  camber: number;        // [7] Road banking / camber angle (radians)
  direction: number;     // [8] Heading / direction angle (radians)
  normal: Vec3;          // [9..11] Track surface unit normal
  length: number;        // [12] Segment / cumulative length (m)
  forwardVector: Vec3;   // [13..15] Unit forward tangent
  tag: number;           // [16] Tag metadata
  grade: number;         // [17] Longitudinal grade / slope (dy/ds)
}

export interface AiSpline {
  version: number; // 7
  lapTime: number; // estimated lap time in ms (integer)
  sampleCount: number;
  idealPoints: AiIdealPoint[];
  detailPoints: AiDetailPoint[];
  /** Whether a spatial lookup grid follows `hasGrid` (default false -> writes int32(0)). */
  hasGrid?: boolean;
  /** Optional raw trailing bytes after `int32 hasGrid`, preserved on lossless round-trip. */
  trailingPayload?: Uint8Array;
}

export interface AiSplineStats {
  pointCount: number;
  totalLengthMeters: number;
  minSideLeft: number;
  minSideRight: number;
}
