// Constants & shared domain types
export * from './types/constants.js';
export type * from './types/index.js';

// KN5 v5/v6 binary codec & sanitizer
export {
  BinaryCodecError,
  BinaryReader,
  BinaryWriter,
  computeBoundingSphere,
  detectKn5Encryption,
  parseKn5,
  sanitizeKn5Scene,
  writeKn5,
} from './kn5/index.js';

// DX9 DDS & pure-TS PNG codecs
export {
  DDS_DX10_HEADER_SIZE,
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_PIXELFORMAT_SIZE,
  DDS_TOTAL_HEADER_SIZE,
  FOURCC_DX10,
  FOURCC_DXT1,
  FOURCC_DXT3,
  FOURCC_DXT5,
  decodeDds,
  decodePng,
  encodeDds,
  encodePng,
  fourCCToString,
  inspectDdsHeader,
  inspectPngDimensions,
  isPngSignature,
  makeFourCC,
  validateDdsPayload,
  validatePngStructure,
} from './dds/index.js';
export type { DdsPayloadValidation } from './dds/index.js';

// AI v7 spline binary codec
export { getAiSplineStats, parseAiSpline, writeAiSpline } from './ai/index.js';

// AC / CSP config codecs (all 15 + 1)
export {
  appendOverlayModel,
  createDefaultSurfaces,
  mapPixelToWorld,
  parseAiHintsIni,
  parseAudioSourcesIni,
  parseCameraFacingIni,
  parseCamerasIni,
  parseCrewIni,
  parseDrsZonesIni,
  parseExtConfigIni,
  parseGrooveIni,
  parseIni,
  parseLightingIni,
  parseMapIni,
  parseModelsIni,
  parseOverlaysIni,
  parseSectionsIni,
  parseStartingLightsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeAiHintsIni,
  serializeAudioSourcesIni,
  serializeCameraFacingIni,
  serializeCamerasIni,
  serializeCrewIni,
  serializeDrsZonesIni,
  serializeExtConfigIni,
  serializeGrooveIni,
  serializeIni,
  serializeLightingIni,
  serializeMapIni,
  serializeModelsIni,
  serializeOverlaysIni,
  serializeSectionsIni,
  serializeStartingLightsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  worldToMapPixel,
} from './configs/index.js';

// glTF 2.0 binary (.glb) exporter
export { exportKn5ToGlb } from './glb/index.js';

// AC Compliance Validator & auto-fix engine
export { applyValidationAutoFix, buildModelEntryMatrix, validateTrackBundle } from './validator/index.js';

// TrackBundle, Content Manager .zip & native .actrack project codecs
export {
  cloneTrackBundle,
  decodeBase64,
  encodeBase64,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  normalizeRelPath,
  packTrackZip,
  parseActrackProject,
  resolveLayoutPaths,
  serializeActrackProject,
  setBundleTextFile,
  unpackTrackZip,
} from './bundle/index.js';

// === M2 EXTENSION POINT (spline/, geometry/, textures/, minimap/, templates/, compiler/) ===

// 3D Catmull-Rom closed/A-to-B spline kernel & linked pit-lane spline
export {
  computeTrackSplineLength,
  createSplineEvaluator,
  evaluateTrackSplineAtS,
  evaluateTrackSplineAtT,
  extractRangeFrames,
  samplePitLaneSpline,
  sampleTrackSpline,
} from './spline/index.js';
export type {
  SplineEndpointTangents,
  TrackSplineEvaluator,
} from './spline/index.js';

// Decoupled physics/visual road lofter, kerbs, terrain skirt, walls & primitives
export {
  buildKerbMeshes,
  buildPrimitiveMesh,
  buildRoadChunks,
  buildTerrainSkirtMeshes,
  buildTrackGeometry,
  buildWallMeshes,
} from './geometry/index.js';
export type {
  GeneratedTrackGeometry,
  OverlayPrimitiveKind,
  PrimitiveMeshOptions,
  RoadChunkBuildOptions,
  TerrainSkirtOptions,
  TrackGeometryOptions,
  TrackMaterialIds,
} from './geometry/index.js';

// Procedural PBR starter texture pack (mipmapped DX9 DDS & PNG)
export {
  STARTER_TEXTURE_SLOTS,
  generateStarterTextureRgba,
  generateStarterTextures,
  getStarterTextureNames,
} from './textures/index.js';
export type {
  GeneratedTexturePair,
  StarterTextureFormat,
  StarterTextureOptions,
  StarterTexturePairNames,
  StarterTextureSlot,
} from './textures/index.js';

// Pure-TS minimap, map.ini, outline.png & preview.png rasterizer
export {
  OUTLINE_PNG_HEIGHT,
  OUTLINE_PNG_WIDTH,
  PREVIEW_PNG_HEIGHT,
  PREVIEW_PNG_WIDTH,
  renderTrackMinimap,
} from './minimap/index.js';
export type {
  RenderMinimapOptions,
  RenderedMinimapResult,
} from './minimap/index.js';

// Built-in starter track templates
export {
  STARTER_TEMPLATES,
  createStarterTemplate,
  getStarterTemplateMeta,
} from './templates/index.js';
export type { StarterTemplateMeta } from './templates/index.js';

// End-to-end TrackProject compiler & non-destructive overlay.kn5 compiler
export {
  buildDummyMatrixFromEuler,
  buildDummyMatrixFromFrame,
  buildTrackMaterialPack,
  buildTrackSpawnsAndGates,
  compileOverlayKn5,
  compileTrackProject,
  generateAiSplineFromFrames,
  generateDefaultCameras,
  generateMainFastLaneAi,
  generatePitLaneAi,
} from './compiler/index.js';
export type {
  AiGeneratorOptions,
  OverlayCompileResult,
  SpawnGenerationResult,
  TrackMaterialPack,
} from './compiler/index.js';

