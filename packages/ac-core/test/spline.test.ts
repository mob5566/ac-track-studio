import { describe, expect, it } from 'vitest';
import {
  computeTrackSplineLength,
  createSplineEvaluator,
  createStarterTemplate,
  extractRangeFrames,
  samplePitLaneSpline,
  sampleTrackSpline,
  type PitLaneSpline,
  type RoadSpline,
  type Vec3,
} from '../src/index.js';

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

describe('M2 Spline Kernel (Catmull-Rom + Pit Lane)', () => {
  it('samples closed circuit with exact seam continuity and orthonormal right-handed frames', () => {
    const club = createStarterTemplate('club_circuit');
    const frames = sampleTrackSpline(club.mainSpline, 3.0);

    expect(frames.length).toBeGreaterThan(500);
    const first = frames[0]!;
    const last = frames[frames.length - 1]!;

    expect(first.s).toBe(0);
    expect(first.t).toBe(0);
    expect(last.t).toBe(1);
    expect(last.s).toBeCloseTo(computeTrackSplineLength(club.mainSpline), 4);

    // Closed seam exact match
    const seamDist = Math.hypot(
      last.position[0] - first.position[0],
      last.position[1] - first.position[1],
      last.position[2] - first.position[2]
    );
    expect(seamDist).toBeLessThan(1e-6);
    expect(dot(first.tangent, last.tangent)).toBeGreaterThan(0.999999);

    // Monotonic arc-length and strict RH Y-up orthonormality on EVERY frame
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!;
      expect(len(f.tangent)).toBeCloseTo(1, 5);
      expect(len(f.normal)).toBeCloseTo(1, 5);
      expect(len(f.binormal)).toBeCloseTo(1, 5);
      expect(Math.abs(dot(f.tangent, f.normal))).toBeLessThan(1e-5);
      expect(Math.abs(dot(f.normal, f.binormal))).toBeLessThan(1e-5);
      expect(Math.abs(dot(f.binormal, f.tangent))).toBeLessThan(1e-5);

      // B = N x T, det(B, N, T) = +1
      const nCrossT = cross(f.normal, f.tangent);
      expect(
        Math.hypot(
          nCrossT[0] - f.binormal[0],
          nCrossT[1] - f.binormal[1],
          nCrossT[2] - f.binormal[2]
        )
      ).toBeLessThan(1e-5);
      expect(dot(cross(f.binormal, f.normal), f.tangent)).toBeGreaterThan(0.9999);

      if (i > 0) {
        expect(f.s).toBeGreaterThan(frames[i - 1]!.s);
        expect(f.t).toBeGreaterThan(frames[i - 1]!.t);
      }
    }
  });

  it('enforces exact banking sign (+ right-side up) and monotone overshoot-free transitions', () => {
    const straightBanked: RoadSpline = {
      closed: false,
      tension: 0.5,
      nodes: [
        { id: 'n0', x: 0, y: 0, z: 0, width: 12, bankingDeg: 0 },
        { id: 'n1', x: 0, y: 0, z: 50, width: 12, bankingDeg: 0 },
        { id: 'n2', x: 0, y: 0, z: 100, width: 16, bankingDeg: 20 },
        { id: 'n3', x: 0, y: 0, z: 150, width: 16, bankingDeg: 20 },
      ],
      kerbRanges: [],
      wallRanges: [],
    };

    const frames = sampleTrackSpline(straightBanked, 2.0);
    expect(frames.length).toBeGreaterThan(50);

    for (const f of frames) {
      const deg = (f.bankingRad * 180) / Math.PI;
      // Fritsch-Carlson monotone Hermite guarantees zero overshoot
      expect(deg).toBeGreaterThanOrEqual(-1e-6);
      expect(deg).toBeLessThanOrEqual(20 + 1e-6);
      expect(f.width).toBeGreaterThanOrEqual(12 - 1e-6);
      expect(f.width).toBeLessThanOrEqual(16 + 1e-6);
    }

    // At the 20° banked end, right edge (-binormal) must have y > 0, left edge (+binormal) y < 0
    const endFrame = frames[frames.length - 1]!;
    const rightEdgeY = endFrame.position[1] - endFrame.binormal[1] * (endFrame.width * 0.5);
    const leftEdgeY = endFrame.position[1] + endFrame.binormal[1] * (endFrame.width * 0.5);
    expect(rightEdgeY).toBeGreaterThan(2.5);
    expect(leftEdgeY).toBeLessThan(-2.5);
  });

  it('handles edge cases cleanly: collinear, duplicate nodes, <2 nodes, 2-node closed fallback, tiny step', () => {
    const empty: RoadSpline = {
      closed: true,
      nodes: [{ id: 'only', x: 1, y: 2, z: 3, width: 12, bankingDeg: 0 }],
      kerbRanges: [],
      wallRanges: [],
    };
    expect(sampleTrackSpline(empty, 1.5)).toEqual([]);
    expect(computeTrackSplineLength(empty)).toBe(0);

    const twoClosed: RoadSpline = {
      closed: true,
      nodes: [
        { id: 'a', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
        { id: 'a_dup', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
        { id: 'b', x: 0, y: 0, z: 100, width: 10, bankingDeg: 0 },
      ],
      kerbRanges: [],
      wallRanges: [],
    };
    const twoFrames = sampleTrackSpline(twoClosed, 10);
    expect(twoFrames.length).toBeGreaterThanOrEqual(3);
    expect(twoFrames[twoFrames.length - 1]!.s).toBeCloseTo(100, 1);

    // Tiny adversarial stepMeters must not OOM (clamped internally)
    const clampedFrames = sampleTrackSpline(twoClosed, 1e-9);
    expect(clampedFrames.length).toBeLessThanOrEqual(50001);
    expect(clampedFrames.length).toBeGreaterThan(10);
  });

  it('samples linked pit lane with G1 tangential entry/exit alignment including closed wrap-around', () => {
    const club = createStarterTemplate('club_circuit');
    const mainEval = createSplineEvaluator(club.mainSpline);
    const pitFrames = samplePitLaneSpline(club.mainSpline, club.pitLane!, 2.0);

    expect(pitFrames.length).toBeGreaterThan(100);
    const entryMain = mainEval.atT(club.pitLane!.entryT);
    const exitMain = mainEval.atT(club.pitLane!.exitT);
    const pitFirst = pitFrames[0]!;
    const pitLast = pitFrames[pitFrames.length - 1]!;

    expect(
      Math.hypot(
        pitFirst.position[0] - entryMain.position[0],
        pitFirst.position[1] - entryMain.position[1],
        pitFirst.position[2] - entryMain.position[2]
      )
    ).toBeLessThan(1e-3);
    expect(
      Math.hypot(
        pitLast.position[0] - exitMain.position[0],
        pitLast.position[1] - exitMain.position[1],
        pitLast.position[2] - exitMain.position[2]
      )
    ).toBeLessThan(1e-3);
    expect(dot(pitFirst.tangent, entryMain.tangent)).toBeGreaterThan(0.98);
    expect(dot(pitLast.tangent, exitMain.tangent)).toBeGreaterThan(0.98);

    // Also verify auto-synthesized pit lane (nodes: [])
    const autoPit: PitLaneSpline = {
      ...club.pitLane!,
      nodes: [],
    };
    const autoPitFrames = samplePitLaneSpline(club.mainSpline, autoPit, 3.0);
    expect(autoPitFrames.length).toBeGreaterThan(50);
    expect(dot(autoPitFrames[0]!.tangent, entryMain.tangent)).toBeGreaterThan(0.95);
  });

  it('extracts partial, wrap-around, and full-ring SegmentRanges monotonically', () => {
    const club = createStarterTemplate('club_circuit');
    const evaluator = createSplineEvaluator(club.mainSpline);

    const wrap = extractRangeFrames(
      evaluator,
      { id: 'w', startT: 0.94, endT: 0.06, side: 'left' },
      2.0
    );
    expect(wrap.isFullClosedRing).toBe(false);
    expect(wrap.frames.length).toBeGreaterThan(50);
    for (let i = 1; i < wrap.frames.length; i++) {
      expect(wrap.frames[i]!.s).toBeGreaterThan(wrap.frames[i - 1]!.s);
    }

    const ring = extractRangeFrames(
      evaluator,
      { id: 'r', startT: 0, endT: 1, side: 'right' },
      5.0
    );
    expect(ring.isFullClosedRing).toBe(true);
    expect(ring.frames.length).toBeGreaterThan(100);

    // Zero-length range on closed loop must emit nothing
    const zeroMid = extractRangeFrames(
      evaluator,
      { id: 'z1', startT: 0.25, endT: 0.25, side: 'left' },
      2.0
    );
    expect(zeroMid.frames).toEqual([]);
    expect(zeroMid.isFullClosedRing).toBe(false);

    const zeroOrigin = extractRangeFrames(
      evaluator,
      { id: 'z0', startT: 0.0, endT: 0.0, side: 'left' },
      2.0
    );
    expect(zeroOrigin.frames).toEqual([]);
    expect(zeroOrigin.isFullClosedRing).toBe(false);

    // Half-loop ending at 1.0 must span 0.5 of totalLength
    const halfEnd = extractRangeFrames(
      evaluator,
      { id: 'h', startT: 0.5, endT: 1.0, side: 'left' },
      5.0
    );
    expect(halfEnd.isFullClosedRing).toBe(false);
    expect(halfEnd.frames.length).toBeGreaterThan(20);
    const halfSpan =
      halfEnd.frames[halfEnd.frames.length - 1]!.s - halfEnd.frames[0]!.s;
    expect(halfSpan).toBeCloseTo(evaluator.totalLength * 0.5, 1);

    // Shifted full-turn (0.2..1.2) must set isFullClosedRing: true
    const shiftedRing = extractRangeFrames(
      evaluator,
      { id: 'sr', startT: 0.2, endT: 1.2, side: 'left' },
      5.0
    );
    expect(shiftedRing.isFullClosedRing).toBe(true);
    expect(shiftedRing.frames.length).toBeGreaterThan(100);

    // Non-finite range bounds emit nothing
    const nanRange = extractRangeFrames(
      evaluator,
      { id: 'nr', startT: Number.NaN, endT: 0.5, side: 'left' },
      2.0
    );
    expect(nanRange.frames).toEqual([]);
    expect(nanRange.isFullClosedRing).toBe(false);
  });
});
