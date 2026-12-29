import { describe, expect, it } from 'vitest';
import {
  AI_SPLINE_VERSION,
  getAiSplineStats,
  parseAiSpline,
  writeAiSpline,
  type AiSpline,
} from '../src/index.js';

function makeSampleSpline(count = 10): AiSpline {
  const idealPoints = [];
  const detailPoints = [];
  for (let i = 0; i < count; i++) {
    const length = i * 2.5;
    idealPoints.push({
      x: i * 2.5,
      y: Math.sin(i * 0.2) * 0.5,
      z: i * 1.25,
      length,
      id: i,
    });
    detailPoints.push({
      speed: 45 + i * 0.5,
      gas: 0.9,
      brake: 0.1,
      obsoleteLatG: 0.05,
      radius: 120 + i,
      sideLeft: 5.5 + i * 0.1,
      sideRight: 6.25 + i * 0.1,
      camber: 0.03,
      direction: 0.45,
      normal: [0, 0.999, 0.0447] as [number, number, number],
      length,
      forwardVector: [0.8944, 0, 0.4472] as [number, number, number],
      tag: i,
      grade: 0.02,
    });
  }
  return {
    version: AI_SPLINE_VERSION,
    lapTime: 84500,
    sampleCount: count,
    idealPoints,
    detailPoints,
  };
}

describe('AI v7 binary spline codec (fast_lane.ai / pit_lane.ai)', () => {
  it('writes and parses exact byte offsets including extraCount, 18 detail floats, and hasGrid=0 trailer', () => {
    const spline = makeSampleSpline(8);
    const bytes = writeAiSpline(spline);

    // Exact expected byte length: 16B header + 8*20B ideal + 4B extraCount + 8*72B detail + 4B hasGrid
    expect(bytes.byteLength).toBe(16 + 8 * 20 + 4 + 8 * 72 + 4);

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getInt32(0, true)).toBe(7); // version
    expect(view.getInt32(4, true)).toBe(8); // detailCount
    expect(view.getInt32(8, true)).toBe(84500); // lapTime
    expect(view.getInt32(16 + 8 * 20, true)).toBe(8); // extraCount === N

    // Verify detail point 0 float [5] sideLeft and [6] sideRight at exact byte offsets
    const detailBase = 20 + 8 * 20;
    expect(view.getFloat32(detailBase + 5 * 4, true)).toBeCloseTo(5.5, 5);
    expect(view.getFloat32(detailBase + 6 * 4, true)).toBeCloseTo(6.25, 5);
    // Verify trailing int32 hasGrid = 0 at exact offset 20 + 92*N
    expect(view.getInt32(20 + 8 * 92, true)).toBe(0);

    const parsed = parseAiSpline(bytes);
    expect(parsed.version).toBe(7);
    expect(parsed.lapTime).toBe(84500);
    expect(parsed.hasGrid).toBe(false);
    expect(parsed.idealPoints).toHaveLength(8);
    expect(parsed.detailPoints).toHaveLength(8);
    expect(parsed.detailPoints[3]!.sideLeft).toBeCloseTo(5.8, 5);
    expect(parsed.detailPoints[3]!.sideRight).toBeCloseTo(6.55, 5);
    expect(parsed.detailPoints[3]!.grade).toBeCloseTo(0.02, 5);

    const stats = getAiSplineStats(parsed);
    expect(stats.pointCount).toBe(8);
    expect(stats.minSideLeft).toBeCloseTo(5.5, 5);
    expect(stats.minSideRight).toBeCloseTo(6.25, 5);
  });

  it('preserves trailing spatial grid payload on round-trip and accepts EOF right after detailPoints', () => {
    const spline = makeSampleSpline(4);
    spline.hasGrid = true;
    spline.trailingPayload = new Uint8Array([10, 20, 30, 40, 50, 60]);

    const bytes = writeAiSpline(spline);
    const parsed = parseAiSpline(bytes);
    expect(parsed.hasGrid).toBe(true);
    expect(Array.from(parsed.trailingPayload ?? [])).toEqual([10, 20, 30, 40, 50, 60]);

    // Minimal external writer without trailing 4-byte hasGrid
    const minimalNoGrid = bytes.subarray(0, 16 + 4 * 20 + 4 + 4 * 72);
    const parsedMinimal = parseAiSpline(minimalNoGrid);
    expect(parsedMinimal.idealPoints).toHaveLength(4);
    expect(parsedMinimal.hasGrid).toBe(false);
    expect(parsedMinimal.trailingPayload).toBeUndefined();
  });

  it('rejects extraCount mismatch, wrong version, and truncated streams', () => {
    const bytes = writeAiSpline(makeSampleSpline(5));

    // Corrupt extraCount
    const badExtra = new Uint8Array(bytes);
    new DataView(badExtra.buffer).setInt32(16 + 5 * 20, 4, true);
    expect(() => parseAiSpline(badExtra)).toThrow(/extraCount mismatch/);

    // Corrupt version
    const badVer = new Uint8Array(bytes);
    new DataView(badVer.buffer).setInt32(0, 6, true);
    expect(() => parseAiSpline(badVer)).toThrow(/Unsupported AI spline version/);

    // Truncated
    expect(() => parseAiSpline(bytes.subarray(0, 30))).toThrow();
  });
});
