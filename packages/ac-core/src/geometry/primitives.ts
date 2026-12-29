import type { Kn5MeshNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type { OverlayObject } from '../types/project.js';
import { clamp, cross3, norm3, sub3 } from '../spline/vec3.js';
import { MeshBufferBuilder } from './mesh-builder.js';

export type OverlayPrimitiveKind = NonNullable<OverlayObject['primitive']>;

export interface PrimitiveMeshOptions {
  name: string;
  primitive: OverlayPrimitiveKind;
  dimensions?: Vec3;
  materialId: number;
  position?: Vec3;
  rotationDeg?: Vec3;
  scale?: Vec3;
  castShadows?: boolean;
}

const DEG_TO_RAD = Math.PI / 180;

function defaultDimensions(primitive: OverlayPrimitiveKind): Vec3 {
  switch (primitive) {
    case 'box':
      return [2.0, 2.0, 2.0];
    case 'barrier':
      return [4.0, 1.0, 0.5];
    case 'cone':
      return [0.45, 0.75, 0.45];
    case 'gantry':
      return [14.0, 6.0, 1.2];
    case 'grandstand':
      return [20.0, 6.0, 8.0];
  }
}

/**
 * Adds an axis-aligned outward-CCW box spanning [minX..maxX] x [minY..maxY] x [minZ..maxZ].
 */
function appendBox(
  builder: MeshBufferBuilder,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
  transformPoint: (p: Vec3) => Vec3,
  transformDir: (d: Vec3) => Vec3
): void {
  const dx = Math.max(0.05, maxX - minX);
  const dy = Math.max(0.05, maxY - minY);
  const dz = Math.max(0.05, maxZ - minZ);

  const emitFace = (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    n: Vec3,
    t: Vec3,
    uMax: number,
    vMax: number
  ): void => {
    const tn = norm3(transformDir(n), [0, 1, 0]);
    const tt = norm3(transformDir(t), [1, 0, 0]);
    const i0 = builder.addVertex(transformPoint(p0), tn, 0, vMax, tt);
    const i1 = builder.addVertex(transformPoint(p1), tn, uMax, vMax, tt);
    const i2 = builder.addVertex(transformPoint(p2), tn, uMax, 0, tt);
    const i3 = builder.addVertex(transformPoint(p3), tn, 0, 0, tt);
    builder.addQuadCcw(i0, i1, i2, i3);
  };

  // +Z (Front)
  emitFace(
    [minX, minY, maxZ],
    [maxX, minY, maxZ],
    [maxX, maxY, maxZ],
    [minX, maxY, maxZ],
    [0, 0, 1],
    [1, 0, 0],
    dx / 2,
    dy / 2
  );
  // -Z (Back)
  emitFace(
    [maxX, minY, minZ],
    [minX, minY, minZ],
    [minX, maxY, minZ],
    [maxX, maxY, minZ],
    [0, 0, -1],
    [-1, 0, 0],
    dx / 2,
    dy / 2
  );
  // +X (Left in RH Y-up when looking +Z)
  emitFace(
    [maxX, minY, maxZ],
    [maxX, minY, minZ],
    [maxX, maxY, minZ],
    [maxX, maxY, maxZ],
    [1, 0, 0],
    [0, 0, -1],
    dz / 2,
    dy / 2
  );
  // -X (Right)
  emitFace(
    [minX, minY, minZ],
    [minX, minY, maxZ],
    [minX, maxY, maxZ],
    [minX, maxY, minZ],
    [-1, 0, 0],
    [0, 0, 1],
    dz / 2,
    dy / 2
  );
  // +Y (Top)
  emitFace(
    [minX, maxY, maxZ],
    [maxX, maxY, maxZ],
    [maxX, maxY, minZ],
    [minX, maxY, minZ],
    [0, 1, 0],
    [1, 0, 0],
    dx / 2,
    dz / 2
  );
  // -Y (Bottom)
  emitFace(
    [minX, minY, minZ],
    [maxX, minY, minZ],
    [maxX, minY, maxZ],
    [minX, minY, maxZ],
    [0, -1, 0],
    [1, 0, 0],
    dx / 2,
    dz / 2
  );
}

/**
 * Adds a Jersey-style tapered barrier prism centered on X/Z, resting on Y = [0..h].
 * Thickness is enforced >= 0.4 m so EC-7 sticky wall check never triggers.
 */
function appendBarrier(
  builder: MeshBufferBuilder,
  w: number,
  h: number,
  d: number,
  transformPoint: (p: Vec3) => Vec3,
  transformDir: (d: Vec3) => Vec3
): void {
  const halfW = w * 0.5;
  const halfBotD = Math.max(0.25, d * 0.5);
  const halfTopD = Math.max(0.14, halfBotD * 0.45);

  const emitQuad = (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    uMax: number,
    vMax: number
  ): void => {
    const q0 = transformPoint(p0);
    const q1 = transformPoint(p1);
    const q2 = transformPoint(p2);
    const q3 = transformPoint(p3);
    const e1 = sub3(q1, q0);
    const e2 = sub3(q2, q0);
    const normal = norm3(cross3(e1, e2), [0, 1, 0]);
    const tan = norm3(e1, [1, 0, 0]);
    const i0 = builder.addVertex(q0, normal, 0, vMax, tan);
    const i1 = builder.addVertex(q1, normal, uMax, vMax, tan);
    const i2 = builder.addVertex(q2, normal, uMax, 0, tan);
    const i3 = builder.addVertex(q3, normal, 0, 0, tan);
    builder.addQuadCcw(i0, i1, i2, i3);
  };

  // +Z sloped face
  emitQuad(
    [-halfW, 0, halfBotD],
    [halfW, 0, halfBotD],
    [halfW, h, halfTopD],
    [-halfW, h, halfTopD],
    w / 2,
    1
  );
  // -Z sloped face
  emitQuad(
    [halfW, 0, -halfBotD],
    [-halfW, 0, -halfBotD],
    [-halfW, h, -halfTopD],
    [halfW, h, -halfTopD],
    w / 2,
    1
  );
  // Top face (+Y)
  emitQuad(
    [-halfW, h, halfTopD],
    [halfW, h, halfTopD],
    [halfW, h, -halfTopD],
    [-halfW, h, -halfTopD],
    w / 2,
    0.25
  );
  // Bottom face (-Y)
  emitQuad(
    [-halfW, 0, -halfBotD],
    [halfW, 0, -halfBotD],
    [halfW, 0, halfBotD],
    [-halfW, 0, halfBotD],
    w / 2,
    0.5
  );
  // +X end cap
  emitQuad(
    [halfW, 0, halfBotD],
    [halfW, 0, -halfBotD],
    [halfW, h, -halfTopD],
    [halfW, h, halfTopD],
    0.5,
    1
  );
  // -X end cap
  emitQuad(
    [-halfW, 0, -halfBotD],
    [-halfW, 0, halfBotD],
    [-halfW, h, halfTopD],
    [-halfW, h, -halfTopD],
    0.5,
    1
  );

  // Suppress unused lint if transformDir not needed directly
  void transformDir;
}

function appendCone(
  builder: MeshBufferBuilder,
  w: number,
  h: number,
  d: number,
  transformPoint: (p: Vec3) => Vec3,
  transformDir: (d: Vec3) => Vec3
): void {
  const baseH = Math.min(0.06, h * 0.12);
  const halfW = w * 0.5;
  const halfD = d * 0.5;
  appendBox(
    builder,
    -halfW,
    halfW,
    0,
    baseH,
    -halfD,
    halfD,
    transformPoint,
    transformDir
  );

  const sides = 8;
  const rBot = Math.min(halfW, halfD) * 0.8;
  const rTop = Math.max(0.03, rBot * 0.22);

  for (let i = 0; i < sides; i++) {
    // Decrementing angle sweeps CCW around +Y from outside
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const p0 = transformPoint([rBot * c0, baseH, rBot * s0]);
    const p1 = transformPoint([rBot * c1, baseH, rBot * s1]);
    const p2 = transformPoint([rTop * c1, h, rTop * s1]);
    const p3 = transformPoint([rTop * c0, h, rTop * s0]);

    // Check winding: in RH Y-up, (cos a, sin a) in XZ goes clockwise looking from +Y,
    // so p0 -> p3 -> p2 -> p1 points outward!
    const e1 = sub3(p3, p0);
    const e2 = sub3(p2, p0);
    const normal = norm3(cross3(e1, e2), [0, 1, 0]);
    const tan = norm3(sub3(p1, p0), [1, 0, 0]);

    const i0 = builder.addVertex(p0, normal, i / sides, 1, tan);
    const i3 = builder.addVertex(p3, normal, i / sides, 0, tan);
    const i2 = builder.addVertex(p2, normal, (i + 1) / sides, 0, tan);
    const i1 = builder.addVertex(p1, normal, (i + 1) / sides, 1, tan);
    builder.addQuadCcw(i0, i3, i2, i1);
  }
}

function makeEulerRotationFn(rotationDeg: Vec3): (v: Vec3) => Vec3 {
  const rx = rotationDeg[0] * DEG_TO_RAD;
  const ry = rotationDeg[1] * DEG_TO_RAD;
  const rz = rotationDeg[2] * DEG_TO_RAD;

  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  // Intrinsic Y -> X -> Z rotation matrix
  return (v: Vec3): Vec3 => {
    // Rotate Z
    const x1 = v[0] * cz - v[1] * sz;
    const y1 = v[0] * sz + v[1] * cz;
    const z1 = v[2];
    // Rotate X
    const x2 = x1;
    const y2 = y1 * cx - z1 * sx;
    const z2 = y1 * sx + z1 * cx;
    // Rotate Y
    return [x2 * cy + z2 * sy, y2, -x2 * sy + z2 * cy];
  };
}

/**
 * Builds an outward-CCW Kn5MeshNode for an overlay primitive (`box`, `barrier`,
 * `cone`, `gantry`, `grandstand`), baking scale, rotation, and translation directly
 * into vertices so the parent Dummy stays strictly unit-scale (EC-9).
 */
export function buildPrimitiveMesh(options: PrimitiveMeshOptions): Kn5MeshNode {
  const defaults = defaultDimensions(options.primitive);
  const rawDims = options.dimensions ?? defaults;
  const rawScale = options.scale ?? [1, 1, 1];
  const rawPos = options.position ?? [0, 0, 0];
  const rawRot = options.rotationDeg ?? [0, 0, 0];

  const sanitizeDim = (v: number | undefined, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v)
      ? clamp(Math.abs(v), 0.1, 1000)
      : fallback;
  const sanitizeScale = (v: number | undefined): number =>
    typeof v === 'number' && Number.isFinite(v)
      ? clamp(v, -1000, 1000)
      : 1;
  const sanitizeCoord = (v: number | undefined): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0;

  const baseDims: Vec3 = [
    sanitizeDim(rawDims[0], defaults[0]),
    sanitizeDim(rawDims[1], defaults[1]),
    sanitizeDim(rawDims[2], defaults[2]),
  ];
  const scale: Vec3 = [
    sanitizeScale(rawScale[0]),
    sanitizeScale(rawScale[1]),
    sanitizeScale(rawScale[2]),
  ];
  const dims: Vec3 = [
    clamp(Math.max(0.1, Math.abs(baseDims[0] * scale[0])), 0.1, 1000),
    clamp(Math.max(0.1, Math.abs(baseDims[1] * scale[1])), 0.1, 1000),
    clamp(Math.max(0.1, Math.abs(baseDims[2] * scale[2])), 0.1, 1000),
  ];

  const pos: Vec3 = [
    sanitizeCoord(rawPos[0]),
    sanitizeCoord(rawPos[1]),
    sanitizeCoord(rawPos[2]),
  ];
  const rotDeg: Vec3 = [
    sanitizeCoord(rawRot[0]),
    sanitizeCoord(rawRot[1]),
    sanitizeCoord(rawRot[2]),
  ];
  const rot = makeEulerRotationFn(rotDeg);

  const transformPoint = (p: Vec3): Vec3 => {
    const r = rot(p);
    return [r[0] + pos[0], r[1] + pos[1], r[2] + pos[2]];
  };

  const builder = new MeshBufferBuilder();
  const [w, h, d] = dims;

  switch (options.primitive) {
    case 'box':
      appendBox(
        builder,
        -w * 0.5,
        w * 0.5,
        0,
        h,
        -d * 0.5,
        d * 0.5,
        transformPoint,
        rot
      );
      break;

    case 'barrier':
      appendBarrier(builder, w, h, d, transformPoint, rot);
      break;

    case 'cone':
      appendCone(builder, w, h, d, transformPoint, rot);
      break;

    case 'gantry': {
      const pillarW = Math.min(0.8, w * 0.08);
      const beamH = Math.min(1.2, h * 0.22);
      const halfW = w * 0.5;
      const halfD = d * 0.5;
      // Left pillar
      appendBox(
        builder,
        halfW - pillarW,
        halfW,
        0,
        h,
        -halfD,
        halfD,
        transformPoint,
        rot
      );
      // Right pillar
      appendBox(
        builder,
        -halfW,
        -halfW + pillarW,
        0,
        h,
        -halfD,
        halfD,
        transformPoint,
        rot
      );
      // Overhead crossbeam
      appendBox(
        builder,
        -halfW,
        halfW,
        h - beamH,
        h,
        -halfD,
        halfD,
        transformPoint,
        rot
      );
      break;
    }

    case 'grandstand': {
      const halfW = w * 0.5;
      const halfD = d * 0.5;
      const tiers = 4;
      const tierD = d / tiers;
      const tierH = (h * 0.65) / tiers;
      for (let t = 0; t < tiers; t++) {
        appendBox(
          builder,
          -halfW,
          halfW,
          0,
          (t + 1) * tierH,
          -halfD + t * tierD,
          -halfD + (t + 1) * tierD,
          transformPoint,
          rot
        );
      }
      // Rear wall
      appendBox(
        builder,
        -halfW,
        halfW,
        0,
        h,
        halfD - 0.4,
        halfD,
        transformPoint,
        rot
      );
      // Overhang roof
      appendBox(
        builder,
        -halfW,
        halfW,
        h - 0.35,
        h,
        -halfD * 0.6,
        halfD,
        transformPoint,
        rot
      );
      break;
    }
  }

  const mesh = builder.build({
    name: options.name,
    materialId: options.materialId,
    active: true,
    isVisible: true,
    isRenderable: true,
    castShadows: options.castShadows ?? true,
  });

  if (!mesh) {
    throw new Error(`Failed to generate primitive mesh "${options.name}"`);
  }
  return mesh;
}
