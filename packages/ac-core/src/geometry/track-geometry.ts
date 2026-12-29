import type { Kn5MeshNode } from '../types/kn5.js';
import type { RoadSpline, SplineFrame } from '../types/project.js';
import { createSplineEvaluator } from '../spline/catmull-rom.js';
import { clamp } from '../spline/vec3.js';
import { buildKerbMeshes } from './kerbs.js';
import { buildRoadChunks } from './road.js';
import { buildTerrainSkirtMeshes } from './terrain.js';
import { buildWallMeshes } from './walls.js';

export interface TrackMaterialIds {
  road: number;
  kerb: number;
  grass: number;
  sand: number;
  pit: number;
  wall: number;
  physics: number;
}

export interface TrackGeometryOptions {
  mainSpline: RoadSpline;
  physicsFrames: readonly SplineFrame[];
  visualFrames: readonly SplineFrame[];
  pitPhysicsFrames?: readonly SplineFrame[];
  pitVisualFrames?: readonly SplineFrame[];
  materialIds: TrackMaterialIds;
  chunkLengthMeters?: number;
  kerbStepMeters?: number;
  wallStepMeters?: number;
  /** When true (point-to-point without a linked pit lane), emit 1PIT_START and 1PIT_FINISH strips. */
  pointToPointPitZones?: {
    startEndS: number;
    finishStartS: number;
  };
}

export interface GeneratedTrackGeometry {
  physicsRoadMeshes: Kn5MeshNode[];
  visualRoadMeshes: Kn5MeshNode[];
  kerbMeshes: Kn5MeshNode[];
  sandMeshes: Kn5MeshNode[];
  grassMeshes: Kn5MeshNode[];
  wallMeshes: Kn5MeshNode[];
  physicsPitMeshes: Kn5MeshNode[];
  visualPitMeshes: Kn5MeshNode[];
  allMeshes: Kn5MeshNode[];
  physicsTriangles: number;
  visualTriangles: number;
  roadChunks: number;
}

function countTriangles(meshes: readonly Kn5MeshNode[]): number {
  let total = 0;
  for (let i = 0; i < meshes.length; i++) {
    total += Math.floor(meshes[i]!.indices.length / 3);
  }
  return total;
}

/**
 * Generates all decoupled physics (`1ROAD`, `1PIT`) and visual/hybrid (`VIS_ROAD`,
 * `VIS_PIT`, `1KERB`, `1SAND`, `1GRASS`, `1WALL`) track meshes from sampled splines.
 */
export function buildTrackGeometry(
  options: TrackGeometryOptions
): GeneratedTrackGeometry {
  const chunkLen =
    options.chunkLengthMeters !== undefined &&
    Number.isFinite(options.chunkLengthMeters) &&
    options.chunkLengthMeters > 0
      ? clamp(options.chunkLengthMeters, 25, 300)
      : 250;
  const kerbStep =
    options.kerbStepMeters !== undefined &&
    Number.isFinite(options.kerbStepMeters) &&
    options.kerbStepMeters > 0
      ? clamp(options.kerbStepMeters, 0.5, 5.0)
      : 1.5;
  const wallStep =
    options.wallStepMeters !== undefined &&
    Number.isFinite(options.wallStepMeters) &&
    options.wallStepMeters > 0
      ? clamp(options.wallStepMeters, 0.5, 10.0)
      : 3.0;
  const mats = options.materialIds;

  const evaluator = createSplineEvaluator(options.mainSpline);

  // 1. Invisible high-density physics road (1ROAD_*)
  const physicsRoadMeshes = buildRoadChunks(options.physicsFrames, {
    namePrefix: '1ROAD',
    materialId: mats.physics,
    chunkLengthMeters: chunkLen,
    isPhysics: true,
    heightOffset: 0,
    uvTileV: 12.0,
    maxLateralStep: 3.0,
    minCols: 4,
  });

  // 2. Visible UV-mapped visual road (VIS_ROAD_*)
  const visualRoadMeshes = buildRoadChunks(options.visualFrames, {
    namePrefix: 'VIS_ROAD',
    materialId: mats.road,
    chunkLengthMeters: chunkLen,
    isPhysics: false,
    heightOffset: 0,
    uvTileV: 12.0,
    maxLateralStep: 4.0,
    minCols: 4,
  });

  // 3. 3D chamfered kerbs (1KERB_L/R_*)
  const kerbMeshes = buildKerbMeshes(
    evaluator,
    options.mainSpline.kerbRanges,
    mats.kerb,
    kerbStep,
    chunkLen
  );

  // 4. Gravel shoulder (1SAND_L/R_*) + Grass runoff skirt (1GRASS_L/R_*)
  const { sandMeshes, grassMeshes } = buildTerrainSkirtMeshes(
    options.visualFrames,
    {
      sandMaterialId: mats.sand,
      grassMaterialId: mats.grass,
      chunkLengthMeters: chunkLen,
    }
  );

  // 5. Boxed single-sided barriers/retaining walls (1WALL_L/R_*)
  const wallMeshes = buildWallMeshes(
    evaluator,
    options.mainSpline.wallRanges,
    mats.wall,
    wallStep,
    chunkLen
  );

  // 6. Linked pit lane (1PIT_* invisible physics + VIS_PIT_* visual)
  //    OR point-to-point staging/summit 1PIT strips
  let physicsPitMeshes: Kn5MeshNode[] = [];
  let visualPitMeshes: Kn5MeshNode[] = [];

  if (options.pitPhysicsFrames && options.pitPhysicsFrames.length >= 2) {
    physicsPitMeshes = buildRoadChunks(options.pitPhysicsFrames, {
      namePrefix: '1PIT',
      materialId: mats.physics,
      chunkLengthMeters: chunkLen,
      isPhysics: true,
      heightOffset: 0.002,
      uvTileV: 10.0,
      maxLateralStep: 3.0,
      minCols: 4,
    });
    const pitVisSrc =
      options.pitVisualFrames && options.pitVisualFrames.length >= 2
        ? options.pitVisualFrames
        : options.pitPhysicsFrames;
    visualPitMeshes = buildRoadChunks(pitVisSrc, {
      namePrefix: 'VIS_PIT',
      materialId: mats.pit,
      chunkLengthMeters: chunkLen,
      isPhysics: false,
      heightOffset: 0.015,
      uvTileV: 10.0,
      maxLateralStep: 4.0,
      minCols: 4,
    });
  } else if (options.pointToPointPitZones && options.physicsFrames.length >= 2) {
    const { startEndS, finishStartS } = options.pointToPointPitZones;
    const startZone = options.physicsFrames.filter((f) => f.s <= startEndS);
    const finishZone = options.physicsFrames.filter((f) => f.s >= finishStartS);

    if (startZone.length >= 2) {
      physicsPitMeshes.push(
        ...buildRoadChunks(startZone, {
          namePrefix: '1PIT_START',
          materialId: mats.physics,
          chunkLengthMeters: chunkLen,
          isPhysics: true,
          heightOffset: 0.002,
          uvTileV: 10.0,
          maxLateralStep: 3.0,
          minCols: 4,
        })
      );
    }
    if (finishZone.length >= 2) {
      physicsPitMeshes.push(
        ...buildRoadChunks(finishZone, {
          namePrefix: '1PIT_FINISH',
          materialId: mats.physics,
          chunkLengthMeters: chunkLen,
          isPhysics: true,
          heightOffset: 0.002,
          uvTileV: 10.0,
          maxLateralStep: 3.0,
          minCols: 4,
        })
      );
    }
  }

  const allMeshes: Kn5MeshNode[] = [
    ...physicsRoadMeshes,
    ...visualRoadMeshes,
    ...kerbMeshes,
    ...sandMeshes,
    ...grassMeshes,
    ...wallMeshes,
    ...physicsPitMeshes,
    ...visualPitMeshes,
  ];

  const physicsTriangles =
    countTriangles(physicsRoadMeshes) +
    countTriangles(physicsPitMeshes) +
    countTriangles(kerbMeshes) +
    countTriangles(sandMeshes) +
    countTriangles(grassMeshes) +
    countTriangles(wallMeshes);

  const visualTriangles =
    countTriangles(visualRoadMeshes) +
    countTriangles(visualPitMeshes) +
    countTriangles(kerbMeshes) +
    countTriangles(sandMeshes) +
    countTriangles(grassMeshes) +
    countTriangles(wallMeshes);

  return {
    physicsRoadMeshes,
    visualRoadMeshes,
    kerbMeshes,
    sandMeshes,
    grassMeshes,
    wallMeshes,
    physicsPitMeshes,
    visualPitMeshes,
    allMeshes,
    physicsTriangles,
    visualTriangles,
    roadChunks: physicsRoadMeshes.length,
  };
}
