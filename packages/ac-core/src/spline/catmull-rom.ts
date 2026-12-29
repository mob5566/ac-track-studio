import type { Vec3 } from '../types/math.js';
import type { RoadSpline, SegmentRange, SplineFrame, SplineNode } from '../types/project.js';
import {
  buildBankedFrameBasis,
  clamp,
  dist3,
  len3,
  norm3,
  sub3,
} from './vec3.js';

const DEG_TO_RAD = Math.PI / 180;

export interface TrackSplineEvaluator {
  readonly closed: boolean;
  readonly totalLength: number;
  readonly nodeCount: number;
  atS(s: number): SplineFrame;
  atT(t: number): SplineFrame;
}

export interface SplineEndpointTangents {
  startTangent?: Vec3;
  endTangent?: Vec3;
}

interface CleanNode {
  pos: Vec3;
  width: number;
  bankingDeg: number;
}

interface SegmentQuad {
  p0: Vec3;
  p1: Vec3;
  p2: Vec3;
  p3: Vec3;
  t1: number;
  t2: number;
  t3: number;
  w1: number;
  w2: number;
  mw1: number;
  mw2: number;
  b1: number;
  b2: number;
  mb1: number;
  mb2: number;
  chord: number;
}

interface ArcLutEntry {
  segIdx: number;
  u: number;
  s: number;
}

export function sanitizeSplineNodes(
  nodes: readonly SplineNode[],
  closed: boolean
): CleanNode[] {
  const cleaned: CleanNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const x = Number.isFinite(n.x) ? n.x : 0;
    const y = Number.isFinite(n.y) ? n.y : 0;
    const z = Number.isFinite(n.z) ? n.z : 0;
    const width = clamp(Number.isFinite(n.width) ? n.width : 12, 3, 60);
    const bankingDeg = clamp(Number.isFinite(n.bankingDeg) ? n.bankingDeg : 0, -45, 45);
    const pos: Vec3 = [x, y, z];

    if (cleaned.length > 0) {
      const prev = cleaned[cleaned.length - 1]!;
      if (dist3(prev.pos, pos) < 1e-4) {
        continue;
      }
    }
    cleaned.push({ pos, width, bankingDeg });
  }

  if (closed && cleaned.length >= 2) {
    const first = cleaned[0]!;
    const last = cleaned[cleaned.length - 1]!;
    if (dist3(first.pos, last.pos) < 1e-4) {
      cleaned.pop();
    }
  }

  return cleaned;
}

/**
 * Fritsch-Carlson monotone cubic Hermite slopes (C1 smooth, zero overshoot).
 */
function computeMonotoneSlopes(
  values: readonly number[],
  chords: readonly number[],
  closed: boolean
): number[] {
  const n = values.length;
  const slopes = new Array<number>(n).fill(0);
  if (n < 2) return slopes;

  const segCount = closed ? n : n - 1;
  const deltas = new Array<number>(segCount).fill(0);
  for (let i = 0; i < segCount; i++) {
    const next = (i + 1) % n;
    const h = Math.max(1e-4, chords[i]!);
    deltas[i] = (values[next]! - values[i]!) / h;
  }

  if (closed) {
    for (let i = 0; i < n; i++) {
      const prevSeg = (i - 1 + n) % n;
      const dPrev = deltas[prevSeg]!;
      const dNext = deltas[i]!;
      if (dPrev * dNext <= 0) {
        slopes[i] = 0;
      } else {
        const hPrev = Math.max(1e-4, chords[prevSeg]!);
        const hNext = Math.max(1e-4, chords[i]!);
        const w1 = 2 * hNext + hPrev;
        const w2 = hNext + 2 * hPrev;
        slopes[i] = (w1 + w2) / (w1 / dPrev + w2 / dNext);
      }
    }
  } else {
    slopes[0] = deltas[0]!;
    slopes[n - 1] = deltas[segCount - 1]!;
    for (let i = 1; i < n - 1; i++) {
      const dPrev = deltas[i - 1]!;
      const dNext = deltas[i]!;
      if (dPrev * dNext <= 0) {
        slopes[i] = 0;
      } else {
        const hPrev = Math.max(1e-4, chords[i - 1]!);
        const hNext = Math.max(1e-4, chords[i]!);
        const w1 = 2 * hNext + hPrev;
        const w2 = hNext + 2 * hPrev;
        slopes[i] = (w1 + w2) / (w1 / dPrev + w2 / dNext);
      }
    }
  }

  return slopes;
}

function evalHermite(
  v1: number,
  v2: number,
  m1: number,
  m2: number,
  h: number,
  u: number
): number {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * v1 + h10 * h * m1 + h01 * v2 + h11 * h * m2;
}

function evalCatmullRomSegment(
  seg: SegmentQuad,
  u: number
): { position: Vec3; tangent: Vec3 } {
  const { p0, p1, p2, p3, t1, t2, t3 } = seg;
  const tau = t1 + u * (t2 - t1);

  const dt10 = t1; // t0 = 0
  const dt21 = t2 - t1;
  const dt32 = t3 - t2;
  const dt20 = t2;
  const dt31 = t3 - t1;

  const inv10 = 1 / dt10;
  const inv21 = 1 / dt21;
  const inv32 = 1 / dt32;
  const inv20 = 1 / dt20;
  const inv31 = 1 / dt31;

  const w10a = (t1 - tau) * inv10;
  const w10b = tau * inv10;
  const w21a = (t2 - tau) * inv21;
  const w21b = (tau - t1) * inv21;
  const w32a = (t3 - tau) * inv32;
  const w32b = (tau - t2) * inv32;

  const w20a = (t2 - tau) * inv20;
  const w20b = tau * inv20;
  const w31a = (t3 - tau) * inv31;
  const w31b = (tau - t1) * inv31;

  const pos: Vec3 = [0, 0, 0];
  const dPos: Vec3 = [0, 0, 0];

  for (let c = 0; c < 3; c++) {
    const q0 = p0[c]!;
    const q1 = p1[c]!;
    const q2 = p2[c]!;
    const q3 = p3[c]!;

    const a1 = w10a * q0 + w10b * q1;
    const a2 = w21a * q1 + w21b * q2;
    const a3 = w32a * q2 + w32b * q3;

    const da1 = (q1 - q0) * inv10;
    const da2 = (q2 - q1) * inv21;
    const da3 = (q3 - q2) * inv32;

    const b1 = w20a * a1 + w20b * a2;
    const b2 = w31a * a2 + w31b * a3;

    const db1 = (a2 - a1) * inv20 + w20a * da1 + w20b * da2;
    const db2 = (a3 - a2) * inv31 + w31a * da2 + w31b * da3;

    pos[c] = w21a * b1 + w21b * b2;
    dPos[c] = (b2 - b1) * inv21 + w21a * db1 + w21b * db2;
  }

  let tangent: Vec3;
  if (len3(dPos) > 1e-8) {
    tangent = norm3(dPos, [0, 0, 1]);
  } else {
    const chordVec = sub3(p2, p1);
    tangent = len3(chordVec) > 1e-8 ? norm3(chordVec, [0, 0, 1]) : [0, 0, 1];
  }

  return { position: pos, tangent };
}

function buildSegments(
  nodes: readonly CleanNode[],
  effectiveClosed: boolean,
  alpha: number,
  endpointTangents?: SplineEndpointTangents
): SegmentQuad[] {
  const n = nodes.length;
  const segCount = effectiveClosed ? n : n - 1;
  const chords = new Array<number>(segCount);
  const widths = new Array<number>(n);
  const bankings = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    widths[i] = nodes[i]!.width;
    bankings[i] = nodes[i]!.bankingDeg;
  }

  for (let i = 0; i < segCount; i++) {
    const p1 = nodes[i]!.pos;
    const p2 = nodes[(i + 1) % n]!.pos;
    chords[i] = Math.max(1e-4, dist3(p1, p2));
  }

  const widthSlopes = computeMonotoneSlopes(widths, chords, effectiveClosed);
  const bankSlopes = computeMonotoneSlopes(bankings, chords, effectiveClosed);

  const segments: SegmentQuad[] = [];
  for (let i = 0; i < segCount; i++) {
    const i1 = i;
    const i2 = (i + 1) % n;
    const p1 = nodes[i1]!.pos;
    const p2 = nodes[i2]!.pos;

    let p0: Vec3;
    let p3: Vec3;

    if (effectiveClosed) {
      p0 = nodes[(i - 1 + n) % n]!.pos;
      p3 = nodes[(i + 2) % n]!.pos;
    } else {
      if (i === 0) {
        const d12 = Math.max(1e-4, dist3(p1, p2));
        if (endpointTangents?.startTangent) {
          const st = norm3(endpointTangents.startTangent, sub3(p2, p1));
          p0 = [p1[0] - st[0] * d12, p1[1] - st[1] * d12, p1[2] - st[2] * d12];
        } else {
          p0 = [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], 2 * p1[2] - p2[2]];
        }
      } else {
        p0 = nodes[i - 1]!.pos;
      }

      if (i === segCount - 1) {
        const d12 = Math.max(1e-4, dist3(p1, p2));
        if (endpointTangents?.endTangent) {
          const et = norm3(endpointTangents.endTangent, sub3(p2, p1));
          p3 = [p2[0] + et[0] * d12, p2[1] + et[1] * d12, p2[2] + et[2] * d12];
        } else {
          p3 = [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], 2 * p2[2] - p1[2]];
        }
      } else {
        p3 = nodes[i + 2]!.pos;
      }
    }

    const d01 = Math.max(1e-4, dist3(p0, p1));
    const d12 = Math.max(1e-4, dist3(p1, p2));
    const d23 = Math.max(1e-4, dist3(p2, p3));

    const t1 = Math.pow(d01, alpha);
    const t2 = t1 + Math.pow(d12, alpha);
    const t3 = t2 + Math.pow(d23, alpha);

    segments.push({
      p0,
      p1,
      p2,
      p3,
      t1: Math.max(1e-4, t1),
      t2: Math.max(t1 + 1e-4, t2),
      t3: Math.max(t2 + 1e-4, t3),
      w1: widths[i1]!,
      w2: widths[i2]!,
      mw1: widthSlopes[i1]!,
      mw2: widthSlopes[i2]!,
      b1: bankings[i1]!,
      b2: bankings[i2]!,
      mb1: bankSlopes[i1]!,
      mb2: bankSlopes[i2]!,
      chord: chords[i]!,
    });
  }

  return segments;
}

function emptyFrame(): SplineFrame {
  return {
    position: [0, 0, 0],
    tangent: [0, 0, 1],
    normal: [0, 1, 0],
    binormal: [1, 0, 0],
    width: 12,
    bankingRad: 0,
    s: 0,
    t: 0,
  };
}

export function createSplineEvaluator(
  spline: RoadSpline,
  endpointTangents?: SplineEndpointTangents
): TrackSplineEvaluator {
  const cleaned = sanitizeSplineNodes(spline.nodes, spline.closed);
  const effectiveClosed = spline.closed && cleaned.length >= 3;
  const alpha = clamp(
    Number.isFinite(spline.tension) ? (spline.tension as number) : 0.5,
    0,
    1
  );

  if (cleaned.length < 2) {
    return {
      closed: false,
      totalLength: 0,
      nodeCount: cleaned.length,
      atS: () => emptyFrame(),
      atT: () => emptyFrame(),
    };
  }

  const segments = buildSegments(cleaned, effectiveClosed, alpha, endpointTangents);

  // Build high-resolution arc-length lookup table
  const lut: ArcLutEntry[] = [];
  let cumS = 0;

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx]!;
    const subSteps = clamp(Math.ceil(seg.chord / 1.0), 16, 128);
    let prevPos = evalCatmullRomSegment(seg, 0).position;

    if (segIdx === 0) {
      lut.push({ segIdx: 0, u: 0, s: 0 });
    }

    for (let k = 1; k <= subSteps; k++) {
      const u = k / subSteps;
      const curPos = evalCatmullRomSegment(seg, u).position;
      cumS += dist3(prevPos, curPos);
      lut.push({ segIdx, u, s: cumS });
      prevPos = curPos;
    }
  }

  const totalLength = cumS;

  const evaluateAtS = (rawS: number): SplineFrame => {
    if (totalLength <= 1e-8) {
      return emptyFrame();
    }

    let s: number;
    if (!Number.isFinite(rawS)) {
      if (effectiveClosed) {
        s = 0;
      } else {
        s = rawS === Infinity ? totalLength : 0;
      }
    } else if (effectiveClosed) {
      if (rawS === totalLength) {
        s = totalLength;
      } else {
        s = ((rawS % totalLength) + totalLength) % totalLength;
      }
    } else {
      s = clamp(rawS, 0, totalLength);
    }

    const t = totalLength > 0 ? clamp(s / totalLength, 0, 1) : 0;

    // Exact closed-loop seam parity: s === totalLength matches s === 0
    const lookupS = effectiveClosed && s >= totalLength ? 0 : s;

    // Binary search in LUT
    let lo = 0;
    let hi = lut.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (lut[mid]!.s <= lookupS) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const e0 = lut[lo]!;
    const e1 = lut[hi]!;
    const ds = e1.s - e0.s;
    const frac = ds > 1e-10 ? clamp((lookupS - e0.s) / ds, 0, 1) : 0;

    let segIdx: number;
    let u: number;
    if (e0.segIdx === e1.segIdx) {
      segIdx = e0.segIdx;
      u = e0.u + (e1.u - e0.u) * frac;
    } else {
      segIdx = e1.segIdx;
      u = e1.u * frac;
    }

    const seg = segments[segIdx]!;
    const { position, tangent } = evalCatmullRomSegment(seg, u);
    const width = clamp(
      evalHermite(seg.w1, seg.w2, seg.mw1, seg.mw2, seg.chord, u),
      3,
      60
    );
    const bankingDeg = clamp(
      evalHermite(seg.b1, seg.b2, seg.mb1, seg.mb2, seg.chord, u),
      -45,
      45
    );
    const bankingRad = bankingDeg * DEG_TO_RAD;
    const basis = buildBankedFrameBasis(tangent, bankingRad);

    return {
      position,
      tangent: basis.tangent,
      normal: basis.normal,
      binormal: basis.binormal,
      width,
      bankingRad,
      s,
      t,
    };
  };

  return {
    closed: effectiveClosed,
    totalLength,
    nodeCount: cleaned.length,
    atS: evaluateAtS,
    atT: (rawT: number): SplineFrame => {
      if (totalLength <= 1e-8) return emptyFrame();
      if (!Number.isFinite(rawT)) {
        if (effectiveClosed) {
          return evaluateAtS(0);
        }
        return evaluateAtS(rawT === Infinity ? totalLength : 0);
      }
      if (effectiveClosed) {
        if (rawT === 1) return evaluateAtS(totalLength);
        const wrapped = ((rawT % 1) + 1) % 1;
        return evaluateAtS(wrapped * totalLength);
      }
      return evaluateAtS(clamp(rawT, 0, 1) * totalLength);
    },
  };
}

export function computeTrackSplineLength(spline: RoadSpline): number {
  return createSplineEvaluator(spline).totalLength;
}

export function evaluateTrackSplineAtT(spline: RoadSpline, t: number): SplineFrame {
  return createSplineEvaluator(spline).atT(t);
}

export function evaluateTrackSplineAtS(spline: RoadSpline, s: number): SplineFrame {
  return createSplineEvaluator(spline).atS(s);
}

export function sampleTrackSpline(
  spline: RoadSpline,
  stepMeters: number,
  endpointTangents?: SplineEndpointTangents
): SplineFrame[] {
  const evaluator = createSplineEvaluator(spline, endpointTangents);
  if (evaluator.totalLength <= 1e-6) {
    return [];
  }

  const step = Math.max(
    0.25,
    Number.isFinite(stepMeters) && stepMeters > 0 ? stepMeters : 1.5
  );
  const numIntervals = clamp(Math.round(evaluator.totalLength / step), 2, 50000);

  const frames: SplineFrame[] = [];
  for (let k = 0; k <= numIntervals; k++) {
    if (evaluator.closed && k === numIntervals && frames.length > 0) {
      const f0 = frames[0]!;
      frames.push({
        position: [f0.position[0], f0.position[1], f0.position[2]],
        tangent: [f0.tangent[0], f0.tangent[1], f0.tangent[2]],
        normal: [f0.normal[0], f0.normal[1], f0.normal[2]],
        binormal: [f0.binormal[0], f0.binormal[1], f0.binormal[2]],
        width: f0.width,
        bankingRad: f0.bankingRad,
        s: evaluator.totalLength,
        t: 1,
      });
    } else {
      const t = k / numIntervals;
      const s = t * evaluator.totalLength;
      frames.push(evaluator.atS(s));
    }
  }

  return frames;
}

/**
 * Samples a normalized [startT, endT] SegmentRange along a track spline evaluator.
 * Supports closed-loop wrap-around (startT > endT) and full-loop rings ([0, 1]).
 */
export function extractRangeFrames(
  evaluator: TrackSplineEvaluator,
  range: SegmentRange,
  stepMeters: number
): { frames: SplineFrame[]; isFullClosedRing: boolean } {
  const totalLen = evaluator.totalLength;
  if (totalLen <= 1e-6) {
    return { frames: [], isFullClosedRing: false };
  }

  const step = Math.max(
    0.25,
    Number.isFinite(stepMeters) && stepMeters > 0 ? stepMeters : 1.5
  );

  if (!Number.isFinite(range.startT) || !Number.isFinite(range.endT)) {
    return { frames: [], isFullClosedRing: false };
  }

  let startT = range.startT;
  let endT = range.endT;

  if (!evaluator.closed) {
    startT = clamp(startT, 0, 1);
    endT = clamp(endT, 0, 1);
    if (endT - startT <= 1e-6) {
      return { frames: [], isFullClosedRing: false };
    }
    const spanLen = (endT - startT) * totalLen;
    if (spanLen < 0.5) {
      return { frames: [], isFullClosedRing: false };
    }
    const intervals = clamp(Math.round(spanLen / step), 2, 20000);
    const frames: SplineFrame[] = [];
    for (let k = 0; k <= intervals; k++) {
      const t = startT + (endT - startT) * (k / intervals);
      const s = t * totalLen;
      frames.push(evaluator.atS(s));
    }
    return { frames, isFullClosedRing: false };
  }

  const buildFullClosedRing = (ringStartNormT: number): {
    frames: SplineFrame[];
    isFullClosedRing: boolean;
  } => {
    const intervals = clamp(Math.round(totalLen / step), 4, 20000);
    const ringStartS = ringStartNormT * totalLen;
    const frames: SplineFrame[] = [];
    for (let k = 0; k <= intervals; k++) {
      if (k === intervals && frames.length > 0) {
        const f0 = frames[0]!;
        frames.push({
          position: [f0.position[0], f0.position[1], f0.position[2]],
          tangent: [f0.tangent[0], f0.tangent[1], f0.tangent[2]],
          normal: [f0.normal[0], f0.normal[1], f0.normal[2]],
          binormal: [f0.binormal[0], f0.binormal[1], f0.binormal[2]],
          width: f0.width,
          bankingRad: f0.bankingRad,
          s: ringStartS + totalLen,
          t: ringStartNormT === 0 ? 1 : ringStartNormT,
        });
      } else {
        const localS = (k / intervals) * totalLen;
        const f = evaluator.atS(ringStartS + localS);
        frames.push(
          ringStartNormT === 0
            ? f
            : {
                ...f,
                s: ringStartS + localS,
              }
        );
      }
    }
    return { frames, isFullClosedRing: true };
  };

  // Closed loop full ring check (covers [0..1], [0.2..1.2], [-0.5..0.5], etc.)
  if (endT - startT >= 1 - 1e-4) {
    const ringStartNormT =
      Math.abs(startT) <= 1e-4 ? 0 : ((startT % 1) + 1) % 1;
    return buildFullClosedRing(ringStartNormT);
  }

  // Zero-length range emits nothing
  if (Math.abs(endT - startT) < 1e-6) {
    return { frames: [], isFullClosedRing: false };
  }

  // Closed loop partial or wrap-around range
  const normStart = ((startT % 1) + 1) % 1;
  const normEnd = ((endT % 1) + 1) % 1;
  if (Math.abs(normEnd - normStart) < 1e-6) {
    return { frames: [], isFullClosedRing: false };
  }

  const spanT =
    normEnd > normStart ? normEnd - normStart : 1 - normStart + normEnd;

  // Promote near-full wrap-around ranges to full closed ring to prevent coincident start/end caps
  if (spanT >= 1 - 1e-4) {
    return buildFullClosedRing(normStart);
  }

  const spanLen = spanT * totalLen;
  if (spanLen < 0.5) {
    return { frames: [], isFullClosedRing: false };
  }

  const intervals = clamp(Math.round(spanLen / step), 2, 20000);
  const startS = normStart * totalLen;
  const frames: SplineFrame[] = [];
  for (let k = 0; k <= intervals; k++) {
    const localS = (k / intervals) * spanLen;
    const rawS = startS + localS;
    const f = evaluator.atS(rawS);
    frames.push({
      ...f,
      // Keep monotonic s for seamless UV mapping across the wrap-around seam
      s: startS + localS,
    });
  }

  return { frames, isFullClosedRing: false };
}
