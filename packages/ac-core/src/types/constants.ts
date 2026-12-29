export const KN5_MAGIC = 'sc6969';
export const KN5_MAX_VERTICES = 65535;
export const KN5_MAX_BOUNDING_SPHERE_RADIUS = 800;

export const AI_SPLINE_VERSION = 7;
export const AI_MIN_BORDER_METERS = 1.5;
export const AI_WARN_POINT_COUNT = 10000;
export const AI_MAX_POINT_COUNT = 15000;

export const TRACK_ID_REGEX = /^[a-z0-9_]+$/;

export const VANILLA_AC_SHADERS = [
  'ksPerPixel',
  'ksPerPixelAT',
  'ksPerPixelAB',
  'ksPerPixelNM',
  'ksPerPixelNM_UVMult',
  'ksPerPixelMultiMap',
  'ksPerPixelMultiMap_NMDetail',
  'ksPerPixelMultiMap_AT',
  'ksMultilayer',
  'ksMultilayer_fresnel_nm',
  'ksMultilayer_objsp',
  'ksTree',
  'ksGrass',
  'ksPerPixelReflection',
  'ksOrenNayar',
  'ksSky',
  'ksSkyBox',
  'ksFlags',
] as const;

export type VanillaAcShader = (typeof VANILLA_AC_SHADERS)[number];

export interface VanillaShaderPropertyDefault {
  name: string;
  valueA: number;
  valueB?: [number, number];
  valueC?: [number, number, number];
  valueD?: [number, number, number, number];
}

export interface VanillaShaderDef {
  shaderName: VanillaAcShader;
  textureSlots: readonly string[];
  defaultProperties: readonly VanillaShaderPropertyDefault[];
}

export const VANILLA_SHADER_DEFS: Readonly<Record<string, VanillaShaderDef>> = {
  ksPerPixel: {
    shaderName: 'ksPerPixel',
    textureSlots: ['txDiffuse'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.1 },
      { name: 'ksSpecularEXP', valueA: 25 },
      { name: 'ksEmissive', valueA: 0, valueC: [0, 0, 0] },
      { name: 'ksAlphaRef', valueA: 0 },
    ],
  },
  ksPerPixelAT: {
    shaderName: 'ksPerPixelAT',
    textureSlots: ['txDiffuse'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.05 },
      { name: 'ksSpecularEXP', valueA: 15 },
      { name: 'ksEmissive', valueA: 0, valueC: [0, 0, 0] },
      { name: 'ksAlphaRef', valueA: 0.5 },
    ],
  },
  ksPerPixelAB: {
    shaderName: 'ksPerPixelAB',
    textureSlots: ['txDiffuse'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.1 },
      { name: 'ksSpecularEXP', valueA: 25 },
      { name: 'ksEmissive', valueA: 0, valueC: [0, 0, 0] },
      { name: 'ksAlphaRef', valueA: 0 },
    ],
  },
  ksPerPixelNM: {
    shaderName: 'ksPerPixelNM',
    textureSlots: ['txDiffuse', 'txNormal'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.15 },
      { name: 'ksSpecularEXP', valueA: 35 },
      { name: 'ksEmissive', valueA: 0, valueC: [0, 0, 0] },
      { name: 'ksAlphaRef', valueA: 0 },
    ],
  },
  ksPerPixelNM_UVMult: {
    shaderName: 'ksPerPixelNM_UVMult',
    textureSlots: ['txDiffuse', 'txNormal'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.15 },
      { name: 'ksSpecularEXP', valueA: 35 },
      { name: 'diffuseMult', valueA: 1 },
      { name: 'normalMult', valueA: 1 },
    ],
  },
  ksPerPixelMultiMap: {
    shaderName: 'ksPerPixelMultiMap',
    textureSlots: ['txDiffuse', 'txNormal', 'txMaps'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.2 },
      { name: 'ksSpecularEXP', valueA: 50 },
      { name: 'ksEmissive', valueA: 0, valueC: [0, 0, 0] },
      { name: 'fresnelC', valueA: 0.05 },
      { name: 'fresnelEXP', valueA: 5 },
      { name: 'fresnelMaxLevel', valueA: 0.3 },
    ],
  },
  ksMultilayer: {
    shaderName: 'ksMultilayer',
    textureSlots: ['txDiffuse', 'txMask', 'txDetailR', 'txDetailG', 'txDetailB', 'txDetailA'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.1 },
      { name: 'ksSpecularEXP', valueA: 25 },
      { name: 'multR', valueA: 1 },
      { name: 'multG', valueA: 1 },
      { name: 'multB', valueA: 1 },
      { name: 'multA', valueA: 1 },
    ],
  },
  ksMultilayer_fresnel_nm: {
    shaderName: 'ksMultilayer_fresnel_nm',
    textureSlots: ['txDiffuse', 'txMask', 'txDetailR', 'txDetailG', 'txDetailB', 'txDetailA', 'txDetailNM'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.15 },
      { name: 'ksSpecularEXP', valueA: 30 },
      { name: 'multR', valueA: 1 },
      { name: 'multG', valueA: 1 },
      { name: 'multB', valueA: 1 },
      { name: 'multA', valueA: 1 },
      { name: 'fresnelC', valueA: 0.04 },
      { name: 'fresnelEXP', valueA: 5 },
      { name: 'fresnelMaxLevel', valueA: 0.25 },
    ],
  },
  ksTree: {
    shaderName: 'ksTree',
    textureSlots: ['txDiffuse'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.45 },
      { name: 'ksDiffuse', valueA: 0.45 },
      { name: 'ksSpecular', valueA: 0.0 },
      { name: 'ksSpecularEXP', valueA: 1 },
      { name: 'ksAlphaRef', valueA: 0.5 },
    ],
  },
  ksGrass: {
    shaderName: 'ksGrass',
    textureSlots: ['txDiffuse', 'txVariation'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.45 },
      { name: 'ksDiffuse', valueA: 0.45 },
      { name: 'ksSpecular', valueA: 0.0 },
      { name: 'ksSpecularEXP', valueA: 1 },
    ],
  },
  ksPerPixelReflection: {
    shaderName: 'ksPerPixelReflection',
    textureSlots: ['txDiffuse'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.4 },
      { name: 'ksSpecular', valueA: 0.3 },
      { name: 'ksSpecularEXP', valueA: 60 },
      { name: 'fresnelC', valueA: 0.1 },
      { name: 'fresnelEXP', valueA: 4 },
      { name: 'fresnelMaxLevel', valueA: 0.6 },
    ],
  },
  ksOrenNayar: {
    shaderName: 'ksOrenNayar',
    textureSlots: ['txDiffuse'],
    defaultProperties: [
      { name: 'ksAmbient', valueA: 0.4 },
      { name: 'ksDiffuse', valueA: 0.45 },
      { name: 'ksSpecular', valueA: 0.05 },
      { name: 'ksSpecularEXP', valueA: 10 },
    ],
  },
};

export const BUILTIN_SURFACE_KEYS = ['ROAD', 'GRASS', 'KERB', 'SAND', 'WALL'] as const;

export const AC_SPECIAL_OBJECT_PREFIXES = [
  'AC_PIT_',
  'AC_START_',
  'AC_HOTLAP_START_',
  'AC_TIME_',
  'AC_AB_START_',
  'AC_AB_FINISH_',
  'AC_CREW_',
  'AC_POBJECT_',
  'AC_AUDIO_',
  'KS_START_LIGHT_',
] as const;

export const VALIDATION_CODES = {
  // EC-1..EC-19
  KN5_VERTEX_LIMIT_EXCEEDED: 'KN5_VERTEX_LIMIT_EXCEEDED',
  KN5_DUPLICATE_NODE_NAME: 'KN5_DUPLICATE_NODE_NAME',
  KN5_PARSE_ERROR: 'KN5_PARSE_ERROR',
  KN5_ENCRYPTED: 'KN5_ENCRYPTED',
  DDS_DX10_HEADER: 'DDS_DX10_HEADER',
  DDS_MISSING_MIPMAPS: 'DDS_MISSING_MIPMAPS',
  DDS_MALFORMED_HEADER: 'DDS_MALFORMED_HEADER',
  PHYSICS_COLLIDER_INACTIVE: 'PHYSICS_COLLIDER_INACTIVE',
  PHYSICS_INVALID_PREFIX: 'PHYSICS_INVALID_PREFIX',
  MISSING_DRIVABLE_ROAD: 'MISSING_DRIVABLE_ROAD',
  WALL_DOUBLE_SIDED_STICKY: 'WALL_DOUBLE_SIDED_STICKY',
  PHYSICS_ROAD_COARSE_TRIS: 'PHYSICS_ROAD_COARSE_TRIS',
  KN5_NON_UNIT_SCALE: 'KN5_NON_UNIT_SCALE',
  SURFACE_RACE_CUT_DISABLED: 'SURFACE_RACE_CUT_DISABLED',
  SURFACE_PIT_ORDER: 'SURFACE_PIT_ORDER',
  AI_SPLINE_MALFORMED: 'AI_SPLINE_MALFORMED',
  AI_POINT0_DESYNC: 'AI_POINT0_DESYNC',
  AI_NARROW_BORDERS: 'AI_NARROW_BORDERS',
  AI_EXCESSIVE_POINTS: 'AI_EXCESSIVE_POINTS',
  AI_OUT_OF_BOUNDS: 'AI_OUT_OF_BOUNDS',
  UI_TRACK_JSON_MISSING: 'UI_TRACK_JSON_MISSING',
  UI_PITBOXES_MISMATCH: 'UI_PITBOXES_MISMATCH',
  SURFACE_CSP_EXTENDED_IN_VANILLA: 'SURFACE_CSP_EXTENDED_IN_VANILLA',
  CAMERA_FACING_DUMMY_TARGET: 'CAMERA_FACING_DUMMY_TARGET',
  KN5_AC_CREW_DDS_OVERRIDE: 'KN5_AC_CREW_DDS_OVERRIDE',
  // EX-20..EX-26
  KN5_BOUNDING_SPHERE_TOO_LARGE: 'KN5_BOUNDING_SPHERE_TOO_LARGE',
  KN5_BOUNDING_SPHERE_STALE: 'KN5_BOUNDING_SPHERE_STALE',
  KN5_ZERO_LENGTH_NORMAL: 'KN5_ZERO_LENGTH_NORMAL',
  TRACK_ID_INVALID_CHARS: 'TRACK_ID_INVALID_CHARS',
  TRACK_MAIN_KN5_MISSING: 'TRACK_MAIN_KN5_MISSING',
  MODELS_INI_MISSING_FILE: 'MODELS_INI_MISSING_FILE',
  MODELS_INI_CASE_MISMATCH: 'MODELS_INI_CASE_MISMATCH',
  MAP_DIMENSIONS_MISMATCH: 'MAP_DIMENSIONS_MISMATCH',
  SPAWN_AC_PIT_0_MISSING: 'SPAWN_AC_PIT_0_MISSING',
  SPAWN_AC_START_0_MISSING: 'SPAWN_AC_START_0_MISSING',
  TIMING_GATES_INCOMPLETE: 'TIMING_GATES_INCOMPLETE',
  TIMING_TOO_MANY_SECTORS: 'TIMING_TOO_MANY_SECTORS',
  MATERIAL_MISSING_TEXTURE: 'MATERIAL_MISSING_TEXTURE',
  MATERIAL_UNKNOWN_SHADER: 'MATERIAL_UNKNOWN_SHADER',
  MULTI_LAYOUT_ROOT_UI_CONFLICT: 'MULTI_LAYOUT_ROOT_UI_CONFLICT',
  SPAWN_INVALID_ORIENTATION: 'SPAWN_INVALID_ORIENTATION',
  SPAWN_BELOW_SURFACE: 'SPAWN_BELOW_SURFACE',
  UI_TRACK_NAME_MISSING: 'UI_TRACK_NAME_MISSING',
  DRS_ZONE_OUT_OF_RANGE: 'DRS_ZONE_OUT_OF_RANGE',
  CAMERAS_COUNT_MISMATCH: 'CAMERAS_COUNT_MISMATCH',
  CSP_GRASSFX_NO_OCCLUDERS: 'CSP_GRASSFX_NO_OCCLUDERS',
  CSP_UNKNOWN_MATERIAL: 'CSP_UNKNOWN_MATERIAL',
} as const;

export const VALIDATION_AUTOFIX_IDS = {
  FIX_KN5_SPLIT_MESHES: 'fix-kn5-split-meshes',
  FIX_KN5_DEDUPE_NAMES: 'fix-kn5-dedupe-names',
  FIX_DDS_DX9_MIPMAPS: 'fix-dds-dx9-mipmaps',
  FIX_KN5_ACTIVATE_COLLIDERS: 'fix-kn5-activate-colliders',
  FIX_KN5_FIX_PHYSICS_PREFIX: 'fix-kn5-fix-physics-prefix',
  FIX_KN5_STRIP_WALL_BACKFACES: 'fix-kn5-strip-wall-backfaces',
  FIX_KN5_NORMALIZE_SCALES: 'fix-kn5-normalize-scales',
  FIX_SURFACE_BLACK_FLAG_TIME: 'fix-surface-black-flag-time',
  FIX_SURFACE_PIT_ORDER: 'fix-surface-pit-order',
  FIX_AI_ALIGN_POINT0: 'fix-ai-align-point0',
  FIX_AI_CLAMP_BORDERS: 'fix-ai-clamp-borders',
  FIX_AI_DOWNSAMPLE: 'fix-ai-downsample',
  FIX_UI_CREATE_DEFAULT: 'fix-ui-create-default',
  FIX_UI_SET_DEFAULT_NAME: 'fix-ui-set-default-name',
  FIX_UI_SYNC_PITBOXES: 'fix-ui-sync-pitboxes',
  FIX_SURFACE_VANILLA_WAV_PITCH: 'fix-surface-vanilla-wav-pitch',
  FIX_CAMERA_FACING_DUMMY: 'fix-camera-facing-dummy',
  FIX_CAMERAS_SYNC_COUNT: 'fix-cameras-sync-count',
  FIX_KN5_REMOVE_AC_CREW_DDS: 'fix-kn5-remove-ac-crew-dds',
  FIX_KN5_RECOMPUTE_BOUNDS: 'fix-kn5-recompute-bounds',
  FIX_KN5_SANITIZE_NORMALS: 'fix-kn5-sanitize-normals',
  FIX_BUNDLE_NORMALIZE_TRACK_ID: 'fix-bundle-normalize-track-id',
  FIX_MODELS_FIX_CASE: 'fix-models-fix-case',
  FIX_MAP_SYNC_DIMENSIONS: 'fix-map-sync-dimensions',
  FIX_KN5_ACTIVATE_SPAWNS: 'fix-kn5-activate-spawns',
  FIX_KN5_ATTACH_FALLBACK_TEXTURE: 'fix-kn5-attach-fallback-texture',
  FIX_BUNDLE_REMOVE_ROOT_UI: 'fix-bundle-remove-root-ui',
} as const;
