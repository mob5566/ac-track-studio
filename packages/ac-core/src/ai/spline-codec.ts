import {
  AI_SPLINE_VERSION,
  type AiDetailPoint,
  type AiIdealPoint,
  type AiSpline,
  type AiSplineStats,
} from '../types/index.js';
import { BinaryCodecError, BinaryReader, BinaryWriter } from '../kn5/binary.js';

const MAX_AI_POINTS_READ = 500_000;

/**
 * Parses an Assetto Corsa v7 binary AI spline (`fast_lane.ai`, `pit_lane.ai`, `ideal_line.ai`).
 * Verifies 16B header (version=7), N*20B ideal points, int32 extraCount === N, N*72B 18-float detail points,
 * and accepts either EOF after detail points OR `int32 hasGrid` + optional trailing spatial payload.
 */
export function parseAiSpline(bytes: Uint8Array): AiSpline {
  if (bytes.byteLength < 20) {
    throw new BinaryCodecError(`AI spline file too short (${bytes.byteLength} bytes; expected >= 20)`);
  }

  const reader = new BinaryReader(bytes);
  const version = reader.readI32();
  const detailCount = reader.readI32();
  const lapTime = reader.readI32();
  const sampleCount = reader.readI32();

  if (version !== AI_SPLINE_VERSION) {
    throw new BinaryCodecError(`Unsupported AI spline version ${version} (expected ${AI_SPLINE_VERSION})`);
  }
  if (detailCount <= 0 || detailCount > MAX_AI_POINTS_READ) {
    throw new BinaryCodecError(`Invalid AI spline point count: ${detailCount} (must be >= 1)`);
  }

  if (detailCount * 92 + 4 > reader.remaining) {
    throw new BinaryCodecError(
      `Unexpected EOF in AI spline: detailCount ${detailCount} requires at least ${detailCount * 92 + 4} bytes, only ${reader.remaining} remaining`
    );
  }

  const idealPoints: AiIdealPoint[] = new Array<AiIdealPoint>(detailCount);
  for (let i = 0; i < detailCount; i++) {
    const x = reader.readF32();
    const y = reader.readF32();
    const z = reader.readF32();
    const length = reader.readF32();
    const id = reader.readI32();
    idealPoints[i] = { x, y, z, length, id };
  }

  const extraCount = reader.readI32();
  if (extraCount !== detailCount) {
    throw new BinaryCodecError(
      `AI spline extraCount mismatch: header detailCount=${detailCount}, extraCount=${extraCount}`
    );
  }
  if (extraCount * 72 > reader.remaining) {
    throw new BinaryCodecError(
      `Unexpected EOF in AI spline: extraCount ${extraCount} requires ${extraCount * 72} bytes, only ${reader.remaining} remaining`
    );
  }

  // Verified 18-float ordering per AiPointExtra (72 bytes/point):
  // [0] speed, [1] gas, [2] brake, [3] obsoleteLatG, [4] radius,
  // [5] sideLeft, [6] sideRight, [7] camber, [8] direction,
  // [9..11] normal (x,y,z), [12] length, [13..15] forwardVector (x,y,z),
  // [16] tag, [17] grade
  const detailPoints: AiDetailPoint[] = new Array<AiDetailPoint>(extraCount);
  for (let i = 0; i < extraCount; i++) {
    const speed = reader.readF32();
    const gas = reader.readF32();
    const brake = reader.readF32();
    const obsoleteLatG = reader.readF32();
    const radius = reader.readF32();
    const sideLeft = reader.readF32();
    const sideRight = reader.readF32();
    const camber = reader.readF32();
    const direction = reader.readF32();
    const nx = reader.readF32();
    const ny = reader.readF32();
    const nz = reader.readF32();
    const length = reader.readF32();
    const fx = reader.readF32();
    const fy = reader.readF32();
    const fz = reader.readF32();
    const tag = reader.readF32();
    const grade = reader.readF32();

    detailPoints[i] = {
      speed,
      gas,
      brake,
      obsoleteLatG,
      radius,
      sideLeft,
      sideRight,
      camber,
      direction,
      normal: [nx, ny, nz],
      length,
      forwardVector: [fx, fy, fz],
      tag,
      grade,
    };
  }

  let hasGrid = false;
  let trailingPayload: Uint8Array | undefined;

  if (reader.remaining >= 4) {
    const hasGridRaw = reader.readI32();
    hasGrid = hasGridRaw !== 0;
    if (reader.remaining > 0) {
      trailingPayload = reader.readBytes(reader.remaining);
    }
  } else if (reader.remaining > 0) {
    trailingPayload = reader.readBytes(reader.remaining);
  }

  return {
    version,
    lapTime,
    sampleCount,
    idealPoints,
    detailPoints,
    hasGrid,
    ...(trailingPayload !== undefined ? { trailingPayload } : {}),
  };
}

/**
 * Serializes an AiSpline into Assetto Corsa v7 binary format.
 * Always writes `int32 extraCount = N` before detail points and `int32 hasGrid` (0 by default)
 * after detail points for full compatibility with acs.exe, Content Manager (AcTools), and assetto-ts.
 */
export function writeAiSpline(spline: AiSpline): Uint8Array {
  const n = spline.idealPoints.length;
  if (n <= 0) {
    throw new BinaryCodecError('Cannot write AI spline with 0 points');
  }
  if (spline.detailPoints.length !== n) {
    throw new BinaryCodecError(
      `Cannot write AI spline: idealPoints.length (${n}) !== detailPoints.length (${spline.detailPoints.length})`
    );
  }

  const trailingLen = spline.trailingPayload?.byteLength ?? 0;
  const totalBytes = 16 + n * 20 + 4 + n * 72 + 4 + trailingLen;
  const writer = new BinaryWriter(totalBytes);

  // 16-byte header
  writer.writeI32(spline.version || AI_SPLINE_VERSION);
  writer.writeI32(n);
  writer.writeI32(Math.trunc(spline.lapTime));
  writer.writeI32(Math.trunc(spline.sampleCount));

  // N * 20 bytes ideal points
  for (let i = 0; i < n; i++) {
    const pt = spline.idealPoints[i]!;
    writer.writeF32(pt.x);
    writer.writeF32(pt.y);
    writer.writeF32(pt.z);
    writer.writeF32(pt.length);
    writer.writeI32(Math.trunc(pt.id));
  }

  // Mandatory 4-byte extraCount prefix === N
  writer.writeI32(n);

  // N * 72 bytes (18 float32) detail points
  for (let i = 0; i < n; i++) {
    const d = spline.detailPoints[i]!;
    writer.writeF32(d.speed);
    writer.writeF32(d.gas);
    writer.writeF32(d.brake);
    writer.writeF32(d.obsoleteLatG);
    writer.writeF32(d.radius);
    writer.writeF32(d.sideLeft);
    writer.writeF32(d.sideRight);
    writer.writeF32(d.camber);
    writer.writeF32(d.direction);
    writer.writeF32(d.normal[0]);
    writer.writeF32(d.normal[1]);
    writer.writeF32(d.normal[2]);
    writer.writeF32(d.length);
    writer.writeF32(d.forwardVector[0]);
    writer.writeF32(d.forwardVector[1]);
    writer.writeF32(d.forwardVector[2]);
    writer.writeF32(d.tag);
    writer.writeF32(d.grade);
  }

  // Trailing int32 hasGrid (0 when no spatial grid follows) + optional preserved payload
  writer.writeI32(spline.hasGrid ? 1 : 0);
  if (spline.trailingPayload && spline.trailingPayload.byteLength > 0) {
    writer.writeBytes(spline.trailingPayload);
  }

  return writer.toUint8Array();
}

export function getAiSplineStats(spline: AiSpline): AiSplineStats {
  const n = spline.idealPoints.length;
  let totalLengthMeters = 0;
  if (n > 0) {
    totalLengthMeters = spline.idealPoints[n - 1]!.length;
    if (totalLengthMeters <= 0 && n > 1) {
      let acc = 0;
      for (let i = 1; i < n; i++) {
        const a = spline.idealPoints[i - 1]!;
        const b = spline.idealPoints[i]!;
        acc += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      }
      totalLengthMeters = acc;
    }
  }

  let minSideLeft = n > 0 ? Infinity : 0;
  let minSideRight = n > 0 ? Infinity : 0;
  for (let i = 0; i < spline.detailPoints.length; i++) {
    const d = spline.detailPoints[i]!;
    if (d.sideLeft < minSideLeft) minSideLeft = d.sideLeft;
    if (d.sideRight < minSideRight) minSideRight = d.sideRight;
  }

  return {
    pointCount: n,
    totalLengthMeters,
    minSideLeft: Number.isFinite(minSideLeft) ? minSideLeft : 0,
    minSideRight: Number.isFinite(minSideRight) ? minSideRight : 0,
  };
}
