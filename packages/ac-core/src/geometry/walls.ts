import type { Kn5MeshNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type { SegmentRange, SplineFrame } from '../types/project.js';
import type { TrackSplineEvaluator } from '../spline/catmull-rom.js';
import { extractRangeFrames } from '../spline/catmull-rom.js';
import { addScaled3, clamp, scale3 } from '../spline/vec3.js';
import { buildChunkedMeshes, MeshBufferBuilder } from './mesh-builder.js';

const WALL_THICKNESS = 0.5; // 500 mm >> 1 mm EC-7 quantization -> zero sticky triangles
const WALL_BOTTOM_OFFSET = -0.25;

function defaultWallSetback(style?: string): number {
  if (style === 'close' || style === 'street' || style === 'concrete_close') {
    return 1.5;
  }
  if (style === 'guardrail' || style === 'cliff') {
    return 2.4;
  }
  return 2.6;
}

interface WallCrossCorners {
  innerBot: Vec3;
  innerTop: Vec3;
  outerTop: Vec3;
  outerBot: Vec3;
}

function evalWallCorners(
  f: SplineFrame,
  side: 'left' | 'right',
  setback: number,
  wallHeight: number
): WallCrossCorners {
  const halfW = f.width * 0.5;
  const sideSign = side === 'left' ? 1 : -1;
  const latInner = sideSign * (halfW + setback);
  const latOuter = sideSign * (halfW + setback + WALL_THICKNESS);

  const baseInner = addScaled3(f.position, f.binormal, latInner);
  const baseOuter = addScaled3(f.position, f.binormal, latOuter);

  return {
    innerBot: addScaled3(baseInner, f.normal, WALL_BOTTOM_OFFSET),
    innerTop: addScaled3(baseInner, f.normal, wallHeight),
    outerTop: addScaled3(baseOuter, f.normal, wallHeight),
    outerBot: addScaled3(baseOuter, f.normal, WALL_BOTTOM_OFFSET),
  };
}

/**
 * Emits an outward-facing start (-T) or end (+T) cap on a solid rectangular wall cross-section.
 */
function addWallCap(
  builder: MeshBufferBuilder,
  f: SplineFrame,
  side: 'left' | 'right',
  corners: WallCrossCorners,
  isEndCap: boolean
): void {
  // Left corner has larger +binormal; right corner has smaller +binormal
  const pLBot = side === 'left' ? corners.outerBot : corners.innerBot;
  const pLTop = side === 'left' ? corners.outerTop : corners.innerTop;
  const pRTop = side === 'left' ? corners.innerTop : corners.outerTop;
  const pRBot = side === 'left' ? corners.innerBot : corners.outerBot;

  const capNormal: Vec3 = isEndCap ? f.tangent : scale3(f.tangent, -1);
  const capTan: Vec3 = isEndCap ? scale3(f.binormal, -1) : f.binormal;

  // DirectX UV: v = 0 at top, v = 1 at bottom
  const vLBot = builder.addVertex(pLBot, capNormal, 0, 1, capTan);
  const vLTop = builder.addVertex(pLTop, capNormal, 0, 0, capTan);
  const vRTop = builder.addVertex(pRTop, capNormal, 0.25, 0, capTan);
  const vRBot = builder.addVertex(pRBot, capNormal, 0.25, 1, capTan);

  if (isEndCap) {
    // Facing +T: (pLTop - pLBot) x (pRTop - pLBot) = (+h N) x (-w B) = +w h T
    builder.addQuadCcw(vLBot, vLTop, vRTop, vRBot);
  } else {
    // Facing -T: reverse winding
    builder.addQuadCcw(vLBot, vRBot, vRTop, vLTop);
  }
}

/**
 * Generates solid single-sided boxed barrier/retaining walls (`1WALL_L_*`, `1WALL_R_*`)
 * along all configured wallRanges. Thickness = 0.5 m with 3 separate hard-edged longitudinal
 * strips (outer/back, top, inner/front) + optional end caps -> zero sticky EC-7 triangles.
 */
export function buildWallMeshes(
  evaluator: TrackSplineEvaluator,
  wallRanges: readonly SegmentRange[],
  materialId: number,
  stepMeters: number,
  chunkLengthMeters: number
): Kn5MeshNode[] {
  const meshes: Kn5MeshNode[] = [];
  let leftSeq = 0;
  let rightSeq = 0;

  for (let rIdx = 0; rIdx < wallRanges.length; rIdx++) {
    const range = wallRanges[rIdx]!;
    const { frames, isFullClosedRing } = extractRangeFrames(
      evaluator,
      range,
      stepMeters
    );
    if (frames.length < 2) continue;

    const wallHeight = clamp(
      Number.isFinite(range.height) ? (range.height as number) : 1.2,
      0.5,
      4.0
    );
    const setback = clamp(
      Number.isFinite(range.width)
        ? (range.width as number)
        : defaultWallSetback(range.style),
      0.5,
      25.0
    );

    const sides: Array<'left' | 'right'> =
      range.side === 'both' ? ['left', 'right'] : [range.side];

    for (const side of sides) {
      const prefix = side === 'left' ? '1WALL_L' : '1WALL_R';
      const chunks = buildChunkedMeshes(
        frames,
        chunkLengthMeters,
        prefix,
        (startIdx, endIdx, chunkName, isFirstSpan, isLastSpan) => {
          const builder = new MeshBufferBuilder();
          const rowCount = endIdx - startIdx + 1;

          // Build 3 hard-edged faces:
          // Left side:  0=Back (+B), 1=Top (+N), 2=Front (-B)
          // Right side: 0=Front (+B), 1=Top (+N), 2=Back (-B)
          for (let face = 0; face < 3; face++) {
            const baseVert = builder.vertexCount;
            for (let r = 0; r < rowCount; r++) {
              const f = frames[startIdx + r]!;
              const c = evalWallCorners(f, side, setback, wallHeight);
              const uCoord = f.s / 4.0;
              const tan: Vec3 = f.tangent;

              let pA: Vec3;
              let pB: Vec3;
              let vA: number;
              let vB: number;
              let normal: Vec3;

              if (side === 'left') {
                if (face === 0) {
                  // Back: outerBot -> outerTop (Δup > 0 => +B)
                  pA = c.outerBot;
                  pB = c.outerTop;
                  vA = 1.0;
                  vB = 0.0;
                  normal = f.binormal;
                } else if (face === 1) {
                  // Top: outerTop -> innerTop (Δlat < 0 => +N)
                  pA = c.outerTop;
                  pB = c.innerTop;
                  vA = 0.0;
                  vB = 0.25;
                  normal = f.normal;
                } else {
                  // Front: innerTop -> innerBot (Δup < 0 => -B)
                  pA = c.innerTop;
                  pB = c.innerBot;
                  vA = 0.0;
                  vB = 1.0;
                  normal = scale3(f.binormal, -1);
                }
              } else {
                if (face === 0) {
                  // Front: innerBot -> innerTop (Δup > 0 => +B)
                  pA = c.innerBot;
                  pB = c.innerTop;
                  vA = 1.0;
                  vB = 0.0;
                  normal = f.binormal;
                } else if (face === 1) {
                  // Top: innerTop -> outerTop (Δlat < 0 => +N)
                  pA = c.innerTop;
                  pB = c.outerTop;
                  vA = 0.0;
                  vB = 0.25;
                  normal = f.normal;
                } else {
                  // Back: outerTop -> outerBot (Δup < 0 => -B)
                  pA = c.outerTop;
                  pB = c.outerBot;
                  vA = 0.0;
                  vB = 1.0;
                  normal = scale3(f.binormal, -1);
                }
              }

              builder.addVertex(pA, normal, uCoord, vA, tan);
              builder.addVertex(pB, normal, uCoord, vB, tan);
            }

            for (let r = 0; r < rowCount - 1; r++) {
              const v00 = baseVert + r * 2;
              const v01 = v00 + 1;
              const v10 = baseVert + (r + 1) * 2;
              const v11 = v10 + 1;
              builder.addLoftQuad(v00, v01, v10, v11);
            }
          }

          // Start & end caps for non-ring wall segments
          if (!isFullClosedRing && isFirstSpan) {
            const f0 = frames[startIdx]!;
            addWallCap(
              builder,
              f0,
              side,
              evalWallCorners(f0, side, setback, wallHeight),
              false
            );
          }
          if (!isFullClosedRing && isLastSpan) {
            const fLast = frames[endIdx]!;
            addWallCap(
              builder,
              fLast,
              side,
              evalWallCorners(fLast, side, setback, wallHeight),
              true
            );
          }

          return builder.build({
            name: chunkName,
            materialId,
            active: true,
            isVisible: true,
            isRenderable: true,
            castShadows: true,
          });
        }
      );

      for (const m of chunks) {
        if (side === 'left') {
          m.name = `1WALL_L_${String(leftSeq++).padStart(3, '0')}`;
        } else {
          m.name = `1WALL_R_${String(rightSeq++).padStart(3, '0')}`;
        }
        meshes.push(m);
      }
    }
  }

  return meshes;
}
