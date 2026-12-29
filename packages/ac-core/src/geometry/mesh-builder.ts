import { computeBoundingSphere } from '../kn5/sanitizer.js';
import type { Kn5MeshNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type { SplineFrame } from '../types/project.js';
import { clamp, cross3, dot3, len3, norm3, sub3 } from '../spline/vec3.js';

export interface MeshNodeMetadata {
  name: string;
  materialId: number;
  active?: boolean;
  isVisible?: boolean;
  isRenderable?: boolean;
  castShadows?: boolean;
  isTransparent?: boolean;
  layer?: number;
  lodIn?: number;
  lodOut?: number;
}

/**
 * Computes a unit tangent vector strictly orthogonal to `normal`.
 */
export function orthogonalizeTangent(rawTangent: Vec3, normal: Vec3): Vec3 {
  const n = norm3(normal, [0, 1, 0]);
  const d = dot3(rawTangent, n);
  const ortho: Vec3 = [
    rawTangent[0] - n[0] * d,
    rawTangent[1] - n[1] * d,
    rawTangent[2] - n[2] * d,
  ];
  if (len3(ortho) > 1e-6) {
    return norm3(ortho, [1, 0, 0]);
  }
  const fallback: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return norm3(cross3(fallback, n), [1, 0, 0]);
}

/**
 * Accumulator for a single Kn5MeshNode with automatic normal/tangent sanitization,
 * degenerate triangle filtering, and exact bounding-sphere computation.
 */
export class MeshBufferBuilder {
  private readonly pos: number[] = [];
  private readonly norm: number[] = [];
  private readonly uv: number[] = [];
  private readonly tan: number[] = [];
  private readonly idx: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  get triangleCount(): number {
    return this.idx.length / 3;
  }

  addVertex(
    position: Vec3,
    normal: Vec3,
    u: number,
    v: number,
    tangent: Vec3
  ): number {
    const vertIdx = this.pos.length / 3;
    const n = norm3(normal, [0, 1, 0]);
    const t = orthogonalizeTangent(tangent, n);

    this.pos.push(
      Number.isFinite(position[0]) ? position[0] : 0,
      Number.isFinite(position[1]) ? position[1] : 0,
      Number.isFinite(position[2]) ? position[2] : 0
    );
    this.norm.push(n[0], n[1], n[2]);
    this.uv.push(Number.isFinite(u) ? u : 0, Number.isFinite(v) ? v : 0);
    this.tan.push(t[0], t[1], t[2]);
    return vertIdx;
  }

  addTriangle(i0: number, i1: number, i2: number): boolean {
    if (i0 === i1 || i1 === i2 || i2 === i0) return false;
    const p0: Vec3 = [this.pos[i0 * 3]!, this.pos[i0 * 3 + 1]!, this.pos[i0 * 3 + 2]!];
    const p1: Vec3 = [this.pos[i1 * 3]!, this.pos[i1 * 3 + 1]!, this.pos[i1 * 3 + 2]!];
    const p2: Vec3 = [this.pos[i2 * 3]!, this.pos[i2 * 3 + 1]!, this.pos[i2 * 3 + 2]!];
    const e1 = sub3(p1, p0);
    const e2 = sub3(p2, p0);
    const c = cross3(e1, e2);
    if (len3(c) < 1e-8) {
      return false;
    }
    this.idx.push(i0, i1, i2);
    return true;
  }

  /**
   * Adds a quad given in CCW order (a, b, c, d) -> triangles (a, b, c) and (a, c, d).
   */
  addQuadCcw(a: number, b: number, c: number, d: number): void {
    this.addTriangle(a, b, c);
    this.addTriangle(a, c, d);
  }

  /**
   * Adds a lofted grid quad between row r (v00, v01) and row r+1 (v10, v11).
   * Emits (v00, v01, v10) and (v01, v11, v10) for outward CCW winding when
   * advancing along +T and profile direction d satisfies (d x T) = outward normal.
   */
  addLoftQuad(v00: number, v01: number, v10: number, v11: number): void {
    this.addTriangle(v00, v01, v10);
    this.addTriangle(v01, v11, v10);
  }

  build(meta: MeshNodeMetadata): Kn5MeshNode | null {
    const vCount = this.vertexCount;
    if (vCount === 0 || this.idx.length === 0) {
      return null;
    }

    const positions = new Float32Array(this.pos);
    const normals = new Float32Array(this.norm);
    const uvs = new Float32Array(this.uv);
    const tangents = new Float32Array(this.tan);
    const indices =
      vCount <= 65535
        ? new Uint16Array(this.idx)
        : new Uint32Array(this.idx);

    const sphere = computeBoundingSphere(positions);

    return {
      nodeClass: 2,
      name: meta.name,
      active: meta.active ?? true,
      castShadows: meta.castShadows ?? false,
      isVisible: meta.isVisible ?? true,
      isTransparent: meta.isTransparent ?? false,
      vertexCount: vCount,
      positions,
      normals,
      uvs,
      tangents,
      indices,
      materialId: meta.materialId,
      layer: meta.layer ?? 0,
      lodIn: meta.lodIn ?? 0,
      lodOut: meta.lodOut ?? 0,
      boundingSphereCenter: sphere.center,
      boundingSphereRadius: sphere.radius,
      isRenderable: meta.isRenderable ?? true,
      children: [],
    };
  }
}

export interface FrameSpan {
  startIdx: number;
  endIdx: number;
}

/**
 * Partitions spline frame indices [0..frames.length-1] into contiguous chunks
 * of length <= chunkLengthMeters, sharing the exact boundary frame index between
 * adjacent chunks for crack-free stitching.
 */
export function partitionFrameSpans(
  frames: readonly SplineFrame[],
  chunkLengthMeters: number
): FrameSpan[] {
  if (frames.length < 2) return [];
  const maxChunkLen =
    Number.isFinite(chunkLengthMeters) && chunkLengthMeters > 0
      ? clamp(chunkLengthMeters, 25, 300)
      : 250;

  const spans: FrameSpan[] = [];
  let startIdx = 0;
  const lastIdx = frames.length - 1;

  while (startIdx < lastIdx) {
    const startS = frames[startIdx]!.s;
    let endIdx = startIdx + 1;
    while (
      endIdx < lastIdx &&
      frames[endIdx + 1]!.s - startS <= maxChunkLen
    ) {
      endIdx++;
    }
    spans.push({ startIdx, endIdx });
    startIdx = endIdx;
  }

  return spans;
}

export function formatChunkName(prefix: string, index: number): string {
  return `${prefix}_${String(index).padStart(3, '0')}`;
}

/**
 * Runs a chunk builder over partitioned frame spans with defensive recursive halving
 * to guarantee every emitted mesh satisfies boundingSphereRadius <= 750 m and
 * vertexCount <= 65535.
 */
export function buildChunkedMeshes(
  frames: readonly SplineFrame[],
  chunkLengthMeters: number,
  namePrefix: string,
  buildSpan: (
    startIdx: number,
    endIdx: number,
    chunkName: string,
    isFirstSpan: boolean,
    isLastSpan: boolean
  ) => Kn5MeshNode | null
): Kn5MeshNode[] {
  const initialSpans = partitionFrameSpans(frames, chunkLengthMeters);
  const result: Kn5MeshNode[] = [];
  let seq = 0;

  const emitSpan = (
    startIdx: number,
    endIdx: number,
    isFirst: boolean,
    isLast: boolean
  ): void => {
    const tempName = formatChunkName(namePrefix, seq);
    const mesh = buildSpan(startIdx, endIdx, tempName, isFirst, isLast);
    if (!mesh) return;

    const needsSplit =
      (mesh.boundingSphereRadius > 750 || mesh.vertexCount > 65535) &&
      endIdx - startIdx > 1;

    if (needsSplit) {
      const mid = (startIdx + endIdx) >>> 1;
      emitSpan(startIdx, mid, isFirst, false);
      emitSpan(mid, endIdx, false, isLast);
      return;
    }

    mesh.name = formatChunkName(namePrefix, seq);
    seq++;
    result.push(mesh);
  };

  for (let i = 0; i < initialSpans.length; i++) {
    const span = initialSpans[i]!;
    emitSpan(span.startIdx, span.endIdx, i === 0, i === initialSpans.length - 1);
  }

  return result;
}
