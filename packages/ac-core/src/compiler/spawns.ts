import type { TrackSplineEvaluator } from '../spline/catmull-rom.js';
import { clamp, cross3, norm3 } from '../spline/vec3.js';
import type { Kn5DummyNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type {
  PlacedAcObject,
  SplineFrame,
  TrackProject,
} from '../types/project.js';

const DEG_TO_RAD = Math.PI / 180;

export function createIdentityMatrix(): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

/**
 * Builds a strictly orthonormal DirectX row-major 4x4 Dummy transform from a SplineFrame:
 * Row 0 = +X (left/binormal), Row 1 = +Y (up/normal), Row 2 = +Z (forward/tangent),
 * Row 3 = translation (x, y, z, 1).
 */
export function buildDummyMatrixFromFrame(
  frame: SplineFrame,
  lateralOffset = 0,
  heightOffset = 0.6
): Float32Array {
  const rawUp = norm3(frame.normal, [0, 1, 0]);
  const fwd = norm3(frame.tangent, [0, 0, 1]);
  const left = norm3(cross3(rawUp, fwd), [1, 0, 0]);
  const up = norm3(cross3(fwd, left), [0, 1, 0]);

  const safeLat = Number.isFinite(lateralOffset) ? lateralOffset : 0;
  const safeHeight = Number.isFinite(heightOffset) ? heightOffset : 0.6;
  const fx = Number.isFinite(frame.position[0]) ? frame.position[0] : 0;
  const fy = Number.isFinite(frame.position[1]) ? frame.position[1] : 0;
  const fz = Number.isFinite(frame.position[2]) ? frame.position[2] : 0;

  const px = fx + left[0] * safeLat + up[0] * safeHeight;
  const py = fy + left[1] * safeLat + up[1] * safeHeight;
  const pz = fz + left[2] * safeLat + up[2] * safeHeight;

  return new Float32Array([
    left[0], left[1], left[2], 0,
    up[0], up[1], up[2], 0,
    fwd[0], fwd[1], fwd[2], 0,
    px, py, pz, 1,
  ]);
}

/**
 * Builds a strictly orthonormal DirectX row-major 4x4 Dummy transform from
 * position and Euler rotation angles in degrees `[pitchDeg, yawDeg, rollDeg]`.
 */
export function buildDummyMatrixFromEuler(
  position: Vec3,
  rotationDeg: Vec3
): Float32Array {
  const rx = (Number.isFinite(rotationDeg[0]) ? rotationDeg[0] : 0) * DEG_TO_RAD;
  const ry = (Number.isFinite(rotationDeg[1]) ? rotationDeg[1] : 0) * DEG_TO_RAD;
  const rz = (Number.isFinite(rotationDeg[2]) ? rotationDeg[2] : 0) * DEG_TO_RAD;

  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  const rotateVec = (v: Vec3): Vec3 => {
    const x1 = v[0] * cz - v[1] * sz;
    const y1 = v[0] * sz + v[1] * cz;
    const z1 = v[2];
    const x2 = x1;
    const y2 = y1 * cx - z1 * sx;
    const z2 = y1 * sx + z1 * cx;
    return [x2 * cy + z2 * sy, y2, -x2 * sy + z2 * cy];
  };

  const left = norm3(rotateVec([1, 0, 0]), [1, 0, 0]);
  const fwd = norm3(rotateVec([0, 0, 1]), [0, 0, 1]);
  const up = norm3(cross3(fwd, left), [0, 1, 0]);
  const orthoLeft = norm3(cross3(up, fwd), [1, 0, 0]);

  const px = Number.isFinite(position[0]) ? position[0] : 0;
  const py = Number.isFinite(position[1]) ? position[1] : 0;
  const pz = Number.isFinite(position[2]) ? position[2] : 0;

  return new Float32Array([
    orthoLeft[0], orthoLeft[1], orthoLeft[2], 0,
    up[0], up[1], up[2], 0,
    fwd[0], fwd[1], fwd[2], 0,
    px, py, pz, 1,
  ]);
}

function makeDummy(name: string, transform: Float32Array): Kn5DummyNode {
  return {
    nodeClass: 1,
    name,
    active: true,
    transform,
    children: [],
  };
}

function sampleFramesAtS(frames: readonly SplineFrame[], s: number): SplineFrame {
  if (frames.length === 1) return frames[0]!;
  const firstS = frames[0]!.s;
  const lastS = frames[frames.length - 1]!.s;
  const targetS = Number.isFinite(s)
    ? clamp(s, firstS, lastS)
    : s === Infinity
      ? lastS
      : firstS;

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (frames[mid]!.s <= targetS) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const f0 = frames[lo]!;
  const f1 = frames[hi]!;
  const ds = f1.s - f0.s;
  if (ds < 1e-6) return f0;
  const u = clamp((targetS - f0.s) / ds, 0, 1);

  const pos: Vec3 = [
    f0.position[0] + (f1.position[0] - f0.position[0]) * u,
    f0.position[1] + (f1.position[1] - f0.position[1]) * u,
    f0.position[2] + (f1.position[2] - f0.position[2]) * u,
  ];
  const tan = norm3(
    [
      f0.tangent[0] + (f1.tangent[0] - f0.tangent[0]) * u,
      f0.tangent[1] + (f1.tangent[1] - f0.tangent[1]) * u,
      f0.tangent[2] + (f1.tangent[2] - f0.tangent[2]) * u,
    ],
    f0.tangent
  );
  const norm = norm3(
    [
      f0.normal[0] + (f1.normal[0] - f0.normal[0]) * u,
      f0.normal[1] + (f1.normal[1] - f0.normal[1]) * u,
      f0.normal[2] + (f1.normal[2] - f0.normal[2]) * u,
    ],
    f0.normal
  );
  const bin = norm3(cross3(norm, tan), f0.binormal);
  const orthoNorm = norm3(cross3(tan, bin), norm);

  return {
    position: pos,
    tangent: tan,
    normal: orthoNorm,
    binormal: bin,
    width: f0.width + (f1.width - f0.width) * u,
    bankingRad: f0.bankingRad + (f1.bankingRad - f0.bankingRad) * u,
    s: targetS,
    t: f0.t + (f1.t - f0.t) * u,
  };
}

export interface SpawnGenerationResult {
  dummies: Kn5DummyNode[];
  pitBoxes: number;
  startPositions: number;
  abStartS?: number;
  abFinishS?: number;
}

/**
 * Generates all required AC spawn and timing gate Dummy nodes (`AC_PIT_0..N-1`,
 * `AC_START_0..N-1`, `AC_HOTLAP_START_0`, `AC_TIME_0..2_L/R` or `AC_AB_START/FINISH_L/R`)
 * and merges any custom `project.placedObjects`.
 */
export function buildTrackSpawnsAndGates(
  project: TrackProject,
  evaluator: TrackSplineEvaluator,
  pitFrames: readonly SplineFrame[]
): SpawnGenerationResult {
  const L = evaluator.totalLength;
  const isClosedCircuit = project.mode === 'circuit' && evaluator.closed;
  const dummyByUpper = new Map<string, Kn5DummyNode>();
  const orderedNames: string[] = [];

  const putDummy = (node: Kn5DummyNode): void => {
    const key = node.name.toUpperCase();
    if (!dummyByUpper.has(key)) {
      orderedNames.push(key);
    }
    dummyByUpper.set(key, node);
  };

  const parsedUiPitboxes = Number.parseInt(project.uiMeta.pitboxes, 10);
  const rawStallCount = project.pitLane?.enabled ? project.pitLane.stallCount : undefined;
  const requestedStalls =
    typeof rawStallCount === 'number' &&
    Number.isFinite(rawStallCount) &&
    rawStallCount > 0
      ? rawStallCount
      : Number.isFinite(parsedUiPitboxes) && parsedUiPitboxes > 0
        ? parsedUiPitboxes
        : 6;
  const stallCount = Math.max(1, Math.min(64, Math.round(requestedStalls)));

  let abStartS: number | undefined;
  let abFinishS: number | undefined;

  if (isClosedCircuit) {
    // 3 sector timing gates: AC_TIME_0 (s=0), AC_TIME_1 (1/3), AC_TIME_2 (2/3)
    const gateTs = [0, 1 / 3, 2 / 3];
    for (let g = 0; g < gateTs.length; g++) {
      const f = evaluator.atT(gateTs[g]!);
      const halfSpan = f.width * 0.5 + 1.5;
      putDummy(
        makeDummy(`AC_TIME_${g}_L`, buildDummyMatrixFromFrame(f, halfSpan, 0.6))
      );
      putDummy(
        makeDummy(`AC_TIME_${g}_R`, buildDummyMatrixFromFrame(f, -halfSpan, 0.6))
      );
    }

    // AC_PIT_0..N-1
    if (pitFrames.length >= 2) {
      const pitLen = pitFrames[pitFrames.length - 1]!.s;
      const blendMargin = Math.min(pitLen * 0.22, 45);
      const usableStart = blendMargin;
      const usableEnd = Math.min(
        pitLen,
        Math.max(usableStart, pitLen - blendMargin)
      );
      const usableSpan = Math.max(0, usableEnd - usableStart);
      const rawSpacing = project.pitLane?.stallSpacing;
      const requestedSpacing =
        typeof rawSpacing === 'number' &&
        Number.isFinite(rawSpacing) &&
        rawSpacing > 0
          ? Math.max(4, rawSpacing)
          : 14;
      const spacing =
        stallCount > 1
          ? Math.min(requestedSpacing, usableSpan / (stallCount - 1))
          : 0;
      const totalSpan = spacing * (stallCount - 1);
      const firstStallS = usableStart + (usableSpan - totalSpan) * 0.5;

      for (let i = 0; i < stallCount; i++) {
        const s = firstStallS + i * spacing;
        const f = sampleFramesAtS(pitFrames, s);
        putDummy(
          makeDummy(`AC_PIT_${i}`, buildDummyMatrixFromFrame(f, 0, 0.6))
        );
      }
    } else {
      const spacing = Math.min(8, Math.max(4, (L * 0.3) / Math.max(1, stallCount)));
      for (let i = 0; i < stallCount; i++) {
        const s = ((L - (12 + i * spacing)) % L + L) % L;
        const f = evaluator.atS(s);
        const lat = -(f.width * 0.25);
        putDummy(
          makeDummy(`AC_PIT_${i}`, buildDummyMatrixFromFrame(f, lat, 0.6))
        );
      }
    }

    // AC_START_0..N-1 staggered 2-wide racing grid behind s=0
    const gridSpacing = Math.min(8, Math.max(4.5, (L * 0.35) / Math.max(1, stallCount)));
    for (let i = 0; i < stallCount; i++) {
      const s = ((L - (10 + i * gridSpacing)) % L + L) % L;
      const f = evaluator.atS(s);
      const sideSign = i % 2 === 0 ? 1 : -1;
      const lat = sideSign * Math.min(2.4, f.width * 0.22);
      putDummy(
        makeDummy(`AC_START_${i}`, buildDummyMatrixFromFrame(f, lat, 0.6))
      );
    }

    // AC_HOTLAP_START_0
    const hotlapBack = Math.min(120, L * 0.12);
    const hotlapS = ((L - hotlapBack) % L + L) % L;
    putDummy(
      makeDummy(
        'AC_HOTLAP_START_0',
        buildDummyMatrixFromFrame(evaluator.atS(hotlapS), 0, 0.6)
      )
    );
  } else {
    // Point-to-Point A-to-B stage (bounded proportionally for short tracks while keeping 60 / L-80 on full stages)
    const minStart = Math.min(24, L * 0.2);
    const maxStart = Math.min(60, L * 0.3);
    abStartS = clamp(L * 0.04, minStart, maxStart);

    const endBuffer = Math.min(80, Math.max(Math.min(30, L * 0.12), L * 0.05));
    const minFinishGap = Math.max(1, Math.min(50, L * 0.4));
    const maxFinish = Math.max(
      abStartS + Math.min(1, L * 0.2),
      L - Math.min(5, L * 0.1)
    );
    abFinishS = clamp(
      L - endBuffer,
      Math.min(maxFinish, abStartS + minFinishGap),
      maxFinish
    );

    const fStart = evaluator.atS(abStartS);
    const startHalf = fStart.width * 0.5 + 1.5;
    putDummy(
      makeDummy('AC_AB_START_L', buildDummyMatrixFromFrame(fStart, startHalf, 0.6))
    );
    putDummy(
      makeDummy('AC_AB_START_R', buildDummyMatrixFromFrame(fStart, -startHalf, 0.6))
    );

    const fFinish = evaluator.atS(abFinishS);
    const finHalf = fFinish.width * 0.5 + 1.5;
    putDummy(
      makeDummy('AC_AB_FINISH_L', buildDummyMatrixFromFrame(fFinish, finHalf, 0.6))
    );
    putDummy(
      makeDummy('AC_AB_FINISH_R', buildDummyMatrixFromFrame(fFinish, -finHalf, 0.6))
    );

    // Staging grid AC_START_0..N-1 & AC_PIT_0..N-1 before AC_AB_START
    const stagingStart = Math.min(6, abStartS * 0.2);
    const stagingEnd = Math.max(
      stagingStart,
      abStartS - Math.min(8, abStartS * 0.25)
    );
    const stagingSpan = Math.max(0, stagingEnd - stagingStart);
    const spacing =
      stallCount > 1 ? Math.min(7.0, stagingSpan / (stallCount - 1)) : 0;

    for (let i = 0; i < stallCount; i++) {
      // Place index 0 closest to the start gate
      const s = Math.max(stagingStart, stagingEnd - i * spacing);
      const f = evaluator.atS(s);
      const sideSign = i % 2 === 0 ? 1 : -1;
      const lat = sideSign * Math.min(2.0, f.width * 0.2);
      putDummy(
        makeDummy(`AC_START_${i}`, buildDummyMatrixFromFrame(f, lat, 0.6))
      );
    }

    if (pitFrames.length >= 2) {
      const pitLen = pitFrames[pitFrames.length - 1]!.s;
      const pitStart = Math.min(pitLen * 0.2, 20);
      const pitEnd = Math.min(
        pitLen,
        Math.max(pitStart, pitLen - pitStart)
      );
      const usableSpan = Math.max(0, pitEnd - pitStart);
      const rawSpacing = project.pitLane?.stallSpacing;
      const requestedSpacing =
        typeof rawSpacing === 'number' &&
        Number.isFinite(rawSpacing) &&
        rawSpacing > 0
          ? Math.max(4, rawSpacing)
          : 14;
      const pitStep =
        stallCount > 1
          ? Math.min(requestedSpacing, usableSpan / (stallCount - 1))
          : 0;
      const totalSpan = pitStep * (stallCount - 1);
      const firstPitS = pitStart + (usableSpan - totalSpan) * 0.5;
      for (let i = 0; i < stallCount; i++) {
        const f = sampleFramesAtS(pitFrames, firstPitS + i * pitStep);
        putDummy(
          makeDummy(`AC_PIT_${i}`, buildDummyMatrixFromFrame(f, 0, 0.6))
        );
      }
    } else {
      for (let i = 0; i < stallCount; i++) {
        const s = Math.max(stagingStart, stagingEnd - i * spacing);
        const f = evaluator.atS(s);
        const sideSign = i % 2 === 0 ? -1 : 1;
        const lat = sideSign * Math.min(1.8, f.width * 0.18);
        putDummy(
          makeDummy(`AC_PIT_${i}`, buildDummyMatrixFromFrame(f, lat, 0.6))
        );
      }
    }

    const hotlapS = Math.max(
      stagingStart,
      abStartS - Math.min(10, abStartS * 0.35)
    );
    putDummy(
      makeDummy(
        'AC_HOTLAP_START_0',
        buildDummyMatrixFromFrame(evaluator.atS(hotlapS), 0, 0.6)
      )
    );
  }

  // Merge user-placed AC objects (replace matching name or append)
  if (project.placedObjects && project.placedObjects.length > 0) {
    for (let i = 0; i < project.placedObjects.length; i++) {
      const obj: PlacedAcObject = project.placedObjects[i]!;
      const name = obj.name.trim();
      if (!name) continue;
      const mat = buildDummyMatrixFromEuler(obj.position, [
        obj.pitchDeg ?? 0,
        obj.rotationYDeg,
        obj.rollDeg ?? 0,
      ]);
      putDummy(makeDummy(name, mat));
    }
  }

  const dummies: Kn5DummyNode[] = [];
  let pitBoxes = 0;
  let startPositions = 0;
  for (let i = 0; i < orderedNames.length; i++) {
    const key = orderedNames[i]!;
    const node = dummyByUpper.get(key)!;
    dummies.push(node);
    if (/^AC_PIT_\d+$/i.test(node.name)) pitBoxes++;
    if (/^AC_START_\d+$/i.test(node.name)) startPositions++;
  }

  return {
    dummies,
    pitBoxes,
    startPositions,
    abStartS,
    abFinishS,
  };
}
