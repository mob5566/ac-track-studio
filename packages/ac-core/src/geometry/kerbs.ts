import type { Kn5MeshNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type { SegmentRange, SplineFrame } from '../types/project.js';
import type { TrackSplineEvaluator } from '../spline/catmull-rom.js';
import { extractRangeFrames } from '../spline/catmull-rom.js';
import { addScaled3, clamp, cross3, norm3, scale3, sub3 } from '../spline/vec3.js';
import { buildChunkedMeshes, MeshBufferBuilder } from './mesh-builder.js';

interface ProfilePt {
  latOffset: number; // offset from centerline along +binormal
  upOffset: number;  // offset along +normal
  u: number;
}

function buildKerbProfile(
  halfW: number,
  side: 'left' | 'right',
  kerbWidth: number,
  kerbHeight: number
): [ProfilePt, ProfilePt, ProfilePt, ProfilePt] {
  const innerChamfer = Math.min(0.22, kerbWidth * 0.25);
  const outerChamfer = Math.min(0.16, kerbWidth * 0.2);

  // Always ordered with strictly decreasing latOffset (LEFT -> RIGHT) so (d x T) points UP (+N)!
  if (side === 'left') {
    const outerLat = halfW + kerbWidth;
    const innerLat = halfW;
    return [
      { latOffset: outerLat, upOffset: -0.02, u: 0.0 },
      { latOffset: outerLat - outerChamfer, upOffset: kerbHeight, u: 0.22 },
      { latOffset: innerLat + innerChamfer, upOffset: kerbHeight, u: 0.78 },
      { latOffset: innerLat, upOffset: 0.005, u: 1.0 },
    ];
  }

  const innerLat = -halfW;
  const outerLat = -(halfW + kerbWidth);
  return [
    { latOffset: innerLat, upOffset: 0.005, u: 0.0 },
    { latOffset: innerLat - innerChamfer, upOffset: kerbHeight, u: 0.22 },
    { latOffset: outerLat + outerChamfer, upOffset: kerbHeight, u: 0.78 },
    { latOffset: outerLat, upOffset: -0.02, u: 1.0 },
  ];
}

function evalProfilePos(frame: SplineFrame, pt: ProfilePt): Vec3 {
  const p = addScaled3(frame.position, frame.binormal, pt.latOffset);
  return addScaled3(p, frame.normal, pt.upOffset);
}

/**
 * Generates 3D chamfered kerb meshes (`1KERB_L_*`, `1KERB_R_*`) for all kerb ranges.
 * Uses separate faceted strips for outer ramp, flat crown, and inner bevel for crisp normals
 * and exact CCW outward winding.
 */
export function buildKerbMeshes(
  evaluator: TrackSplineEvaluator,
  kerbRanges: readonly SegmentRange[],
  materialId: number,
  stepMeters: number,
  chunkLengthMeters: number
): Kn5MeshNode[] {
  const meshes: Kn5MeshNode[] = [];
  let leftSeq = 0;
  let rightSeq = 0;

  for (let rIdx = 0; rIdx < kerbRanges.length; rIdx++) {
    const range = kerbRanges[rIdx]!;
    const { frames } = extractRangeFrames(evaluator, range, stepMeters);
    if (frames.length < 2) continue;

    const kerbWidth = clamp(
      Number.isFinite(range.width) ? (range.width as number) : 1.2,
      0.4,
      4.0
    );
    const kerbHeight = clamp(
      Number.isFinite(range.height) ? (range.height as number) : 0.08,
      0.02,
      0.25
    );

    const sides: Array<'left' | 'right'> =
      range.side === 'both' ? ['left', 'right'] : [range.side];

    for (const side of sides) {
      const prefix = side === 'left' ? '1KERB_L' : '1KERB_R';
      const chunks = buildChunkedMeshes(
        frames,
        chunkLengthMeters,
        prefix,
        (startIdx, endIdx, chunkName) => {
          const builder = new MeshBufferBuilder();
          const rowCount = endIdx - startIdx + 1;

          // Build 3 hard-edged faceted strips (j -> j+1 for j in 0..2)
          for (let strip = 0; strip < 3; strip++) {
            const baseVert = builder.vertexCount;
            for (let r = 0; r < rowCount; r++) {
              const f = frames[startIdx + r]!;
              const profile = buildKerbProfile(
                f.width * 0.5,
                side,
                kerbWidth,
                kerbHeight
              );
              const ptA = profile[strip]!;
              const ptB = profile[strip + 1]!;
              const posA = evalProfilePos(f, ptA);
              const posB = evalProfilePos(f, ptB);

              // Exact outward normal = normalize((posB - posA) x T)
              const segDir = sub3(posB, posA);
              const faceNormal = norm3(cross3(segDir, f.tangent), f.normal);
              const vCoord = f.s / 2.0; // 2 m stripe cadence
              const tan: Vec3 = scale3(f.binormal, -1);

              builder.addVertex(posA, faceNormal, ptA.u, vCoord, tan);
              builder.addVertex(posB, faceNormal, ptB.u, vCoord, tan);
            }

            for (let r = 0; r < rowCount - 1; r++) {
              const v00 = baseVert + r * 2;
              const v01 = v00 + 1;
              const v10 = baseVert + (r + 1) * 2;
              const v11 = v10 + 1;
              builder.addLoftQuad(v00, v01, v10, v11);
            }
          }

          return builder.build({
            name: chunkName,
            materialId,
            active: true,
            isVisible: true,
            isRenderable: true,
            castShadows: false,
          });
        }
      );

      for (const m of chunks) {
        if (side === 'left') {
          m.name = `1KERB_L_${String(leftSeq++).padStart(3, '0')}`;
        } else {
          m.name = `1KERB_R_${String(rightSeq++).padStart(3, '0')}`;
        }
        meshes.push(m);
      }
    }
  }

  return meshes;
}
