import { writeAiSpline } from '../ai/spline-codec.js';
import { setBundleTextFile } from '../bundle/track-bundle.js';
import { serializeAiHintsIni } from '../configs/ai-hints-ini.js';
import { serializeCamerasIni } from '../configs/cameras-ini.js';
import { serializeCrewIni } from '../configs/crew-ini.js';
import { serializeDrsZonesIni } from '../configs/drs-zones-ini.js';
import { serializeExtConfigIni } from '../configs/ext-config-ini.js';
import { serializeLightingIni } from '../configs/lighting-ini.js';
import { serializeMapIni } from '../configs/map-ini.js';
import { serializeModelsIni } from '../configs/models-ini.js';
import { serializeSectionsIni } from '../configs/sections-ini.js';
import {
  createDefaultSurfaces,
  serializeSurfacesIni,
} from '../configs/surfaces-ini.js';
import { serializeUiTrackJson } from '../configs/ui-track-json.js';
import { buildTrackGeometry } from '../geometry/track-geometry.js';
import { sanitizeKn5Scene } from '../kn5/sanitizer.js';
import { writeKn5 } from '../kn5/writer.js';
import { renderTrackMinimap } from '../minimap/render.js';
import {
  createSplineEvaluator,
  sampleTrackSpline,
} from '../spline/catmull-rom.js';
import { samplePitLaneSpline } from '../spline/pit-lane.js';
import { clamp } from '../spline/vec3.js';
import type { TrackBundle } from '../types/bundle.js';
import type {
  ExtConfigIni,
  TrackSectionConfig,
  UiTrackJson,
} from '../types/configs.js';
import { TRACK_ID_REGEX } from '../types/constants.js';
import type { Kn5DummyNode, Kn5Scene } from '../types/kn5.js';
import type {
  CompiledTrackResult,
  CompileOptions,
  TrackProject,
} from '../types/project.js';
import { validateTrackBundle } from '../validator/validate.js';
import { generateMainFastLaneAi, generatePitLaneAi } from './ai-generator.js';
import { generateDefaultCameras } from './cameras.js';
import { buildTrackMaterialPack } from './materials.js';
import {
  buildTrackSpawnsAndGates,
  createIdentityMatrix,
} from './spawns.js';

function sanitizeTrackId(rawId: string): string {
  const cleaned = rawId
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned.length > 0 && TRACK_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return 'custom_track';
}

function buildFallbackCspConfig(): ExtConfigIni {
  return {
    includes: ['common/conditions.ini'],
    basic: { supportsWind: true },
    grassFx: {
      grassMaterials: ['MAT_GRASS'],
      occludingMaterials: ['MAT_ROAD', 'MAT_KERB', 'MAT_PIT', 'MAT_SAND'],
    },
    rainFx: {
      puddlesMaterials: ['MAT_ROAD', 'MAT_PIT'],
      soakingMaterials: ['MAT_ROAD', 'MAT_PIT', 'MAT_KERB', 'MAT_WALL'],
      smoothMaterials: ['MAT_KERB'],
      roughMaterials: ['MAT_GRASS', 'MAT_SAND'],
    },
    lights: [],
    lightSeries: [],
    materialAdjustments: [],
    shaderReplacements: [],
    modelReplacements: [],
    extraSections: [],
  };
}

/**
 * End-to-end pure-TS compiler transforming a parametric `TrackProject` into a
 * complete, playable, validated Assetto Corsa `TrackBundle` (KN5 v5 + AI v7 +
 * all data/*.ini + synchronized map.png/outline.png/preview.png + optional CSP ext_config.ini).
 */
export function compileTrackProject(
  project: TrackProject,
  options?: CompileOptions
): CompiledTrackResult {
  const trackId = sanitizeTrackId(project.id);
  const textureFormat =
    options?.textureFormat ?? project.exportSettings?.textureFormat ?? 'dds';
  const rawPhysStep =
    options?.physicsStepMeters ?? project.exportSettings?.physicsStepMeters;
  const physicsStepMeters =
    typeof rawPhysStep === 'number' &&
    Number.isFinite(rawPhysStep) &&
    rawPhysStep > 0
      ? clamp(rawPhysStep, 0.5, 4.0)
      : 1.5;
  const rawVisStep =
    options?.visualStepMeters ?? project.exportSettings?.visualStepMeters;
  const visualStepMeters =
    typeof rawVisStep === 'number' &&
    Number.isFinite(rawVisStep) &&
    rawVisStep > 0
      ? clamp(rawVisStep, 0.5, 8.0)
      : 3.0;
  const rawChunkLen =
    options?.chunkLengthMeters ?? project.exportSettings?.chunkLengthMeters;
  const chunkLengthMeters =
    typeof rawChunkLen === 'number' &&
    Number.isFinite(rawChunkLen) &&
    rawChunkLen > 0
      ? clamp(rawChunkLen, 50, 300)
      : 250;
  const includeCspConfig =
    options?.includeCspConfig ??
    project.exportSettings?.includeCspConfig ??
    false;
  const target = options?.target ?? 'vanilla';

  // 1. Sample main & optional pit-lane splines
  const evaluator = createSplineEvaluator(project.mainSpline);
  if (evaluator.totalLength <= 1e-3) {
    throw new Error(
      `Cannot compile TrackProject "${project.id}": mainSpline has fewer than 2 distinct nodes`
    );
  }

  const isClosedCircuit = project.mode === 'circuit' && evaluator.closed;
  const physicsFrames = sampleTrackSpline(project.mainSpline, physicsStepMeters);
  const visualFrames = sampleTrackSpline(project.mainSpline, visualStepMeters);

  const hasPitLane = Boolean(project.pitLane?.enabled);
  const pitPhysicsFrames =
    hasPitLane && project.pitLane
      ? samplePitLaneSpline(project.mainSpline, project.pitLane, physicsStepMeters)
      : [];
  const pitVisualFrames =
    hasPitLane && project.pitLane
      ? samplePitLaneSpline(project.mainSpline, project.pitLane, visualStepMeters)
      : [];

  // 2. Build materials & procedural PBR starter textures (+ custom texture merge)
  const materialPack = buildTrackMaterialPack(
    textureFormat,
    project.customTextures
  );

  // 3. Build AC spawns, timing gates & user-placed objects
  const spawnResult = buildTrackSpawnsAndGates(
    project,
    evaluator,
    pitPhysicsFrames
  );

  // 4. Build decoupled physics & visual track geometry
  const pointToPointPitZones =
    !isClosedCircuit &&
    pitPhysicsFrames.length < 2 &&
    spawnResult.abStartS !== undefined &&
    spawnResult.abFinishS !== undefined
      ? {
          startEndS: Math.max(
            Math.min(10, spawnResult.abStartS),
            spawnResult.abStartS - Math.min(2, spawnResult.abStartS * 0.2)
          ),
          finishStartS: Math.min(
            evaluator.totalLength -
              Math.min(4, (evaluator.totalLength - spawnResult.abFinishS) * 0.5),
            spawnResult.abFinishS +
              Math.min(2, (evaluator.totalLength - spawnResult.abFinishS) * 0.25)
          ),
        }
      : undefined;

  const geometry = buildTrackGeometry({
    mainSpline: project.mainSpline,
    physicsFrames,
    visualFrames,
    pitPhysicsFrames: pitPhysicsFrames.length >= 2 ? pitPhysicsFrames : undefined,
    pitVisualFrames: pitVisualFrames.length >= 2 ? pitVisualFrames : undefined,
    materialIds: materialPack.materialIds,
    chunkLengthMeters,
    kerbStepMeters: physicsStepMeters,
    wallStepMeters: visualStepMeters,
    pointToPointPitZones,
  });

  // 5. Assemble KN5 v5 scene & sanitize once before writing
  const root: Kn5DummyNode = {
    nodeClass: 1,
    name: 'ROOT',
    active: true,
    transform: createIdentityMatrix(),
    children: [...geometry.allMeshes, ...spawnResult.dummies],
  };

  const rawScene: Kn5Scene = {
    version: 5,
    textures: materialPack.textures,
    materials: materialPack.materials,
    root,
  };

  const sanitized = sanitizeKn5Scene(rawScene, {
    recomputeBoundingSpheres: true,
  });
  const mainScene = sanitized.scene;
  const kn5Bytes = writeKn5(mainScene, {
    sanitize: false,
    recomputeBoundingSpheres: false,
  });

  // 6. Generate AI v7 splines (fast_lane.ai + optional pit_lane.ai)
  const fastLaneAi = generateMainFastLaneAi(
    evaluator,
    isClosedCircuit,
    isClosedCircuit ? 0 : (spawnResult.abStartS ?? 0),
    isClosedCircuit ? evaluator.totalLength : (spawnResult.abFinishS ?? evaluator.totalLength)
  );
  const fastLaneBytes = writeAiSpline(fastLaneAi);

  let pitAiPointCount = 0;
  let pitLaneBytes: Uint8Array | undefined;
  if (pitPhysicsFrames.length >= 2) {
    const pitAi = generatePitLaneAi(pitPhysicsFrames);
    pitAiPointCount = pitAi.idealPoints.length;
    pitLaneBytes = writeAiSpline(pitAi);
  }

  // 7. Render synchronized minimap & UI art
  const minimap = renderTrackMinimap(
    visualFrames,
    pitVisualFrames.length >= 2 ? pitVisualFrames : undefined,
    { closed: isClosedCircuit }
  );

  // 8. Compute average road width & build synchronized metadata/configs
  let widthSum = 0;
  for (let i = 0; i < visualFrames.length; i++) {
    widthSum += visualFrames[i]!.width;
  }
  const avgWidth = visualFrames.length > 0 ? widthSum / visualFrames.length : 12;

  const surfaces =
    project.surfaces.length > 0
      ? project.surfaces.map((s) => ({ ...s }))
      : createDefaultSurfaces();

  const sections: TrackSectionConfig[] =
    project.sections.length > 0
      ? project.sections
      : [
          { in: 0.0, out: 0.333, text: 'Sector 1' },
          { in: 0.333, out: 0.666, text: 'Sector 2' },
          { in: 0.666, out: 1.0, text: 'Sector 3' },
        ];

  const cameras =
    project.cameras && project.cameras.cameras.length > 0
      ? project.cameras
      : generateDefaultCameras(visualFrames);

  const effectivePitBoxes = Math.max(
    1,
    Math.min(
      spawnResult.pitBoxes,
      spawnResult.startPositions > 0 ? spawnResult.startPositions : spawnResult.pitBoxes
    )
  );

  const uiTrack: UiTrackJson = {
    ...project.uiMeta,
    name: project.uiMeta.name || project.name || trackId,
    length: String(Math.round(evaluator.totalLength)),
    width: String(Math.round(avgWidth)),
    pitboxes: String(effectivePitBoxes),
    run:
      project.uiMeta.run ||
      (isClosedCircuit ? 'clockwise' : 'point-to-point'),
  };

  // 9. Assemble TrackBundle
  const bundle: TrackBundle = {
    trackId,
    files: new Map<string, Uint8Array>(),
  };

  bundle.files.set(`${trackId}.kn5`, kn5Bytes);
  setBundleTextFile(
    bundle,
    'models.ini',
    serializeModelsIni({
      models: [{ file: `${trackId}.kn5`, position: [0, 0, 0], rotation: [0, 0, 0] }],
      dynamicObjects: [],
    })
  );
  setBundleTextFile(bundle, 'data/surfaces.ini', serializeSurfacesIni(surfaces));
  setBundleTextFile(bundle, 'data/map.ini', serializeMapIni(minimap.mapIni));
  bundle.files.set('map.png', minimap.mapPng);
  setBundleTextFile(
    bundle,
    'data/lighting.ini',
    serializeLightingIni(project.lighting)
  );
  setBundleTextFile(bundle, 'data/cameras.ini', serializeCamerasIni(cameras));
  setBundleTextFile(bundle, 'data/sections.ini', serializeSectionsIni(sections));
  setBundleTextFile(
    bundle,
    'data/crew.ini',
    serializeCrewIni({ side: project.pitLane?.side === 'right' ? -1 : 1 })
  );

  if (project.drsZones.length > 0) {
    setBundleTextFile(
      bundle,
      'data/drs_zones.ini',
      serializeDrsZonesIni(project.drsZones)
    );
  }
  if (project.aiHints) {
    setBundleTextFile(
      bundle,
      'data/ai_hints.ini',
      serializeAiHintsIni(project.aiHints)
    );
  }

  bundle.files.set('ai/fast_lane.ai', fastLaneBytes);
  if (pitLaneBytes) {
    bundle.files.set('ai/pit_lane.ai', pitLaneBytes);
  }

  setBundleTextFile(bundle, 'ui/ui_track.json', serializeUiTrackJson(uiTrack));
  bundle.files.set('ui/outline.png', minimap.outlinePng);
  bundle.files.set('ui/preview.png', minimap.previewPng);

  if (includeCspConfig) {
    const cspCfg = project.cspConfig ?? buildFallbackCspConfig();
    setBundleTextFile(
      bundle,
      'extension/ext_config.ini',
      serializeExtConfigIni(cspCfg)
    );
  }

  // 10. Validate compiled TrackBundle
  const validation = validateTrackBundle(bundle, { target });

  return {
    bundle,
    mainScene,
    validation,
    stats: {
      trackLengthMeters: Math.round(evaluator.totalLength * 100) / 100,
      physicsTriangles: geometry.physicsTriangles,
      visualTriangles: geometry.visualTriangles,
      roadChunks: geometry.roadChunks,
      aiPointCount: fastLaneAi.idealPoints.length,
      pitAiPointCount,
      pitBoxes: spawnResult.pitBoxes,
      startPositions: spawnResult.startPositions,
      kn5ByteLength: kn5Bytes.byteLength,
    },
  };
}
