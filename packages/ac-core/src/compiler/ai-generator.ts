import type { TrackSplineEvaluator } from '../spline/catmull-rom.js';
import { clamp, dot3, sub3 } from '../spline/vec3.js';
import type { AiDetailPoint, AiIdealPoint, AiSpline } from '../types/ai.js';
import { AI_MIN_BORDER_METERS, AI_SPLINE_VERSION } from '../types/constants.js';
import type { SplineFrame } from '../types/project.js';

export interface AiGeneratorOptions {
  closed: boolean;
  /** Maximum top speed in m/s (default 72 m/s ~ 259 km/h for fast_lane, 22.2 m/s for pit_lane). */
  maxSpeedMs?: number;
  /** Peak lateral friction coefficient (default 1.25). */
  muLat?: number;
  /** Peak longitudinal acceleration in m/s^2 (default 6.5). */
  maxAccelMs2?: number;
  /** Peak braking deceleration in m/s^2 (default 11.0). */
  maxBrakeMs2?: number;
}

const GRAVITY = 9.81;

/**
 * Generates a valid AC v7 AiSpline (`fast_lane.ai` or `pit_lane.ai`) from sampled
 * SplineFrames using a curvature-aware banking-assisted speed/gas/brake physics solver.
 * Guarantees `sideLeft >= 1.5 m`, `sideRight >= 1.5 m`, finite fields, and `hasGrid = false`.
 */
export function generateAiSplineFromFrames(
  rawFrames: readonly SplineFrame[],
  options: AiGeneratorOptions
): AiSpline {
  const closed = options.closed;
  const maxSpeedMs = options.maxSpeedMs ?? 72.0;
  const muLat = options.muLat ?? 1.25;
  const maxAccel = options.maxAccelMs2 ?? 6.5;
  const maxBrake = options.maxBrakeMs2 ?? 11.0;

  // On closed loops, drop duplicate closing endpoint if it coincides with Point 0
  let frames: readonly SplineFrame[] = rawFrames;
  if (closed && rawFrames.length >= 3) {
    const f0 = rawFrames[0]!;
    const fLast = rawFrames[rawFrames.length - 1]!;
    const gap = Math.hypot(
      fLast.position[0] - f0.position[0],
      fLast.position[1] - f0.position[1],
      fLast.position[2] - f0.position[2]
    );
    if (gap < 0.25) {
      frames = rawFrames.slice(0, -1);
    }
  }

  const n = frames.length;
  if (n < 2) {
    throw new Error('Cannot generate AI spline with fewer than 2 frames');
  }

  // Compute segment lengths and signed horizontal curvature
  const segLen = new Float64Array(n);
  const cumLen = new Float64Array(n);
  const kappa = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const cur = frames[i]!;
    const next = frames[(i + 1) % n]!;
    if (i === n - 1 && !closed) {
      segLen[i] = segLen[Math.max(0, i - 1)]!;
    } else {
      segLen[i] = Math.max(
        0.1,
        Math.hypot(
          next.position[0] - cur.position[0],
          next.position[1] - cur.position[1],
          next.position[2] - cur.position[2]
        )
      );
    }
    if (i > 0) {
      cumLen[i] = cumLen[i - 1]! + segLen[i - 1]!;
    }
  }

  for (let i = 0; i < n; i++) {
    const prevIdx = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
    const nextIdx = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    const ds = Math.max(
      0.2,
      (closed ? segLen[prevIdx]! + segLen[i]! : cumLen[nextIdx]! - cumLen[prevIdx]!)
    );
    const dT = sub3(frames[nextIdx]!.tangent, frames[prevIdx]!.tangent);
    kappa[i] = dot3(dT, frames[i]!.binormal) / ds;
  }

  // 1. Static lateral cornering speed limit (signed banking-assisted: favorable adds grip, off-camber reduces)
  const speed = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const kAbs = Math.abs(kappa[i]!);
    const bankSign = kappa[i]! === 0 ? 0 : Math.sign(kappa[i]!);
    const bankAssist = bankSign * Math.sin(frames[i]!.bankingRad) * 0.85;
    const aLatMax = GRAVITY * Math.max(0.35, muLat + bankAssist);
    const vCorner = Math.sqrt(aLatMax / Math.max(kAbs, 1e-5));
    speed[i] = clamp(vCorner, 6.0, maxSpeedMs);
  }

  // 2. Forward acceleration passes + backward braking passes
  const passes = closed ? 2 : 1;
  for (let p = 0; p < passes; p++) {
    // Forward pass (acceleration limit)
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const next = (i + 1) % n;
      const vMaxNext = Math.sqrt(speed[i]! * speed[i]! + 2 * maxAccel * segLen[i]!);
      if (vMaxNext < speed[next]!) {
        speed[next] = vMaxNext;
      }
    }
    // Backward pass (braking limit)
    for (let i = (closed ? n - 1 : n - 2); i >= 0; i--) {
      const next = (i + 1) % n;
      const vMaxCur = Math.sqrt(
        speed[next]! * speed[next]! + 2 * maxBrake * segLen[i]!
      );
      if (vMaxCur < speed[i]!) {
        speed[i] = vMaxCur;
      }
    }
  }

  const idealPoints: AiIdealPoint[] = new Array(n);
  const detailPoints: AiDetailPoint[] = new Array(n);
  let totalTimeSec = 0;

  for (let i = 0; i < n; i++) {
    const f = frames[i]!;
    const vCur = speed[i]!;
    const nextIdx = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    const vNext = speed[nextIdx]!;
    const ds = Math.max(0.1, segLen[i]!);

    if (closed || i < n - 1) {
      totalTimeSec += ds / Math.max(3.0, (vCur + vNext) * 0.5);
    }

    const aLong = (vNext * vNext - vCur * vCur) / (2 * ds);
    let gas = 0;
    let brake = 0;
    if (aLong >= -0.25) {
      gas = clamp(0.35 + (aLong / maxAccel) * 0.65, 0.1, 1.0);
    } else {
      brake = clamp(-aLong / maxBrake, 0.05, 1.0);
    }

    const kVal = kappa[i]!;
    const radius =
      Math.abs(kVal) > 1e-4 ? clamp(1 / kVal, -5000, 5000) : 0;
    const halfUsable = Math.max(AI_MIN_BORDER_METERS, f.width * 0.5 - 0.5);
    const direction = Math.atan2(f.tangent[0], f.tangent[2]);

    idealPoints[i] = {
      x: f.position[0],
      y: f.position[1],
      z: f.position[2],
      length: cumLen[i]!,
      id: i,
    };

    detailPoints[i] = {
      speed: vCur,
      gas,
      brake,
      obsoleteLatG: 0,
      radius,
      sideLeft: halfUsable,
      sideRight: halfUsable,
      camber: f.bankingRad,
      direction,
      normal: [f.normal[0], f.normal[1], f.normal[2]],
      length: cumLen[i]!,
      forwardVector: [f.tangent[0], f.tangent[1], f.tangent[2]],
      tag: 0,
      grade: f.tangent[1],
    };
  }

  return {
    version: AI_SPLINE_VERSION,
    lapTime: Math.max(1000, Math.round(totalTimeSec * 1000)),
    sampleCount: 0,
    idealPoints,
    detailPoints,
    hasGrid: false,
  };
}

/**
 * Samples a track evaluator over `[startS, endS]` with automatic point-count capping
 * (`<= 7500` points < EC-14's 10,000 warning limit) and builds `fast_lane.ai`.
 */
export function generateMainFastLaneAi(
  evaluator: TrackSplineEvaluator,
  closed: boolean,
  startS = 0,
  endS?: number
): AiSpline {
  const L = evaluator.totalLength;
  const minSpan = Math.min(1, L * 0.25);
  const s0 = closed
    ? 0
    : clamp(Number.isFinite(startS) ? startS : 0, 0, Math.max(0, L - minSpan));
  const rawEnd = endS !== undefined && Number.isFinite(endS) ? endS : L;
  const s1 = closed ? L : clamp(rawEnd, Math.min(L, s0 + minSpan), L);
  const span = Math.max(1e-3, s1 - s0);

  const aiStep = Math.max(2.0, span / 7500);
  const intervals = clamp(Math.round(span / aiStep), 8, 7500);

  const frames: SplineFrame[] = [];
  const count = closed ? intervals : intervals + 1;
  for (let i = 0; i < count; i++) {
    const s = s0 + (i / intervals) * span;
    frames.push(evaluator.atS(s));
  }

  return generateAiSplineFromFrames(frames, {
    closed,
    maxSpeedMs: 72.0,
    muLat: 1.25,
  });
}

/**
 * Downsamples pit-lane frames to `<= 2500` points and generates `pit_lane.ai`
 * with pit-lane speed limit (80 km/h = 22.2 m/s).
 */
export function generatePitLaneAi(pitFrames: readonly SplineFrame[]): AiSpline {
  const stride = Math.max(1, Math.ceil(pitFrames.length / 2500));
  const sampled: SplineFrame[] = [];
  for (let i = 0; i < pitFrames.length; i += stride) {
    sampled.push(pitFrames[i]!);
  }
  const last = pitFrames[pitFrames.length - 1]!;
  if (sampled[sampled.length - 1] !== last) {
    sampled.push(last);
  }

  return generateAiSplineFromFrames(sampled, {
    closed: false,
    maxSpeedMs: 22.2,
    muLat: 1.0,
    maxAccelMs2: 4.5,
    maxBrakeMs2: 8.5,
  });
}
