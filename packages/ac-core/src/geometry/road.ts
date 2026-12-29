import type { Kn5MeshNode } from '../types/kn5.js';
import type { Vec3 } from '../types/math.js';
import type { SplineFrame } from '../types/project.js';
import { addScaled3, clamp, scale3 } from '../spline/vec3.js';
import { buildChunkedMeshes, MeshBufferBuilder } from './mesh-builder.js';

export interface RoadChunkBuildOptions {
  namePrefix: string;
  materialId: number;
  chunkLengthMeters: number;
  /** Invisible physics collider (isRenderable=false, isVisible=false) vs visible mesh. */
  isPhysics: boolean;
  /** Vertical offset along frame.normal (e.g. 0.002 for 1PIT physics, 0.015 for VIS_PIT). */
  heightOffset?: number;
  /** Longitudinal UV tile period in meters (default 12 m for road, 10 m for pit). */
  uvTileV?: number;
  /** Maximum lateral strip width in meters (<= 3.0 m for physics road EC-8 compliance). */
  maxLateralStep?: number;
  /** Minimum number of lateral columns (default 4). */
  minCols?: number;
}

/**
 * Generates longitudinally chunked road or pit-lane ribbon meshes from sampled SplineFrames.
 * Uses transverse subdivision (`cols >= 4`, `dw <= 3.0 m` for physics) so every triangle
 * on `1ROAD_*` and `1PIT_*` stays well under EC-8's edge-length threshold.
 */
export function buildRoadChunks(
  frames: readonly SplineFrame[],
  options: RoadChunkBuildOptions
): Kn5MeshNode[] {
  if (frames.length < 2) return [];

  let maxWidth = 0;
  for (let i = 0; i < frames.length; i++) {
    const w = frames[i]!.width;
    if (Number.isFinite(w) && w > maxWidth) {
      maxWidth = w;
    }
  }
  if (maxWidth <= 0) {
    maxWidth = 12;
  }

  const defaultMaxLat = options.isPhysics ? 3.0 : 4.0;
  const maxLatStep =
    options.maxLateralStep !== undefined &&
    Number.isFinite(options.maxLateralStep) &&
    options.maxLateralStep > 0
      ? clamp(options.maxLateralStep, 0.25, 20)
      : defaultMaxLat;
  const minCols =
    options.minCols !== undefined &&
    Number.isFinite(options.minCols) &&
    options.minCols >= 1
      ? clamp(Math.round(options.minCols), 1, 64)
      : 4;
  const cols = clamp(
    Math.max(minCols, Math.ceil(maxWidth / maxLatStep)),
    1,
    128
  );
  const vertsPerRow = cols + 1;
  const heightOffset =
    options.heightOffset !== undefined && Number.isFinite(options.heightOffset)
      ? options.heightOffset
      : 0;
  const uvTileV =
    options.uvTileV !== undefined &&
    Number.isFinite(options.uvTileV) &&
    options.uvTileV > 0
      ? options.uvTileV
      : 12.0;
  const chunkLen =
    Number.isFinite(options.chunkLengthMeters) && options.chunkLengthMeters > 0
      ? options.chunkLengthMeters
      : 250;

  return buildChunkedMeshes(
    frames,
    chunkLen,
    options.namePrefix,
    (startIdx, endIdx, chunkName) => {
      const builder = new MeshBufferBuilder();
      const rowCount = endIdx - startIdx + 1;

      for (let r = 0; r < rowCount; r++) {
        const f = frames[startIdx + r]!;
        const safeW =
          Number.isFinite(f.width) && f.width > 0 ? f.width : maxWidth;
        const halfW = safeW * 0.5;
        const vCoord = f.s / uvTileV;
        // Tangent points along +U (left -> right = -binormal)
        const tan: Vec3 = scale3(f.binormal, -1);

        for (let c = 0; c <= cols; c++) {
          const uCoord = c / cols;
          // Sweep strictly LEFT (+halfW) -> RIGHT (-halfW) for upward (+N) CCW winding
          const lat = halfW * (1 - 2 * uCoord);
          let pos = addScaled3(f.position, f.binormal, lat);
          if (heightOffset !== 0) {
            pos = addScaled3(pos, f.normal, heightOffset);
          }
          builder.addVertex(pos, f.normal, uCoord, vCoord, tan);
        }
      }

      for (let r = 0; r < rowCount - 1; r++) {
        const row0 = r * vertsPerRow;
        const row1 = (r + 1) * vertsPerRow;
        for (let c = 0; c < cols; c++) {
          builder.addLoftQuad(
            row0 + c,
            row0 + c + 1,
            row1 + c,
            row1 + c + 1
          );
        }
      }

      return builder.build({
        name: chunkName,
        materialId: options.materialId,
        active: true,
        isVisible: !options.isPhysics,
        isRenderable: !options.isPhysics,
        castShadows: false,
      });
    }
  );
}
