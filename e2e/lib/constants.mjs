import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = '/home/antigravity';
export const E2E_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CORE_DIST_ENTRY = '/home/antigravity/packages/ac-core/dist/index.js';
export const CORE_DIST_ENTRY_MJS = '/home/antigravity/packages/ac-core/dist/index.mjs';
export const STUDIO_DIST_DIR = '/home/antigravity/apps/studio/dist';

export const VALID_TIERS = Object.freeze([1, 2, 3, 4, 5]);
export const DEFAULT_TIERS = Object.freeze([1, 2, 3, 4]);
export const VALID_KINDS = Object.freeze(['core', 'ui', 'hybrid']);

export const DEFAULT_TIMEOUTS = Object.freeze({
  core: 30_000,
  ui: 60_000,
  hybrid: 60_000,
});

export const TEST_ID_PATTERNS = Object.freeze({
  tier12: /^T[12]-F(0[1-9]|1\d|2[0-3])-\d{2}$/,
  tier34: /^T[34]-\d{2}$/,
  tier5: /^T5-[A-Za-z0-9_-]+$/,
});

export const FEATURES = Object.freeze([
  Object.freeze({ id: 1, slug: 'layout_spec', name: 'Single & Multi-Layout Track Folder Spec' }),
  Object.freeze({ id: 2, slug: 'models_ini', name: 'models.ini / models_<layout>.ini Codec' }),
  Object.freeze({ id: 3, slug: 'kn5_codec', name: 'KN5 Binary v5/v6 Reader & v5 Writer' }),
  Object.freeze({ id: 4, slug: 'dds_png_codec', name: 'DX9 DDS Decoder & Mipmapped DDS/PNG Encoder' }),
  Object.freeze({ id: 5, slug: 'ac_shaders', name: 'Vanilla AC Shaders Support' }),
  Object.freeze({ id: 6, slug: 'space_physics', name: 'Metric Right-Handed Y-Up Space & Physics Naming' }),
  Object.freeze({ id: 7, slug: 'ac_empties', name: 'AC Spawn, Timing & Special Empties' }),
  Object.freeze({ id: 8, slug: 'ai_spline', name: 'Binary .ai v7 Codec & Generator' }),
  Object.freeze({ id: 9, slug: 'core_configs', name: 'Core Track Config Codecs (data/*.ini, ui_track.json)' }),
  Object.freeze({ id: 10, slug: 'csp_ext_config', name: 'Optional CSP extension/ext_config.ini Codec & Editor' }),
  Object.freeze({ id: 11, slug: 'glb_exporter', name: 'Optional .glb (glTF 2.0) Exporter' }),
  Object.freeze({ id: 12, slug: 'validator_autofix', name: 'AC Compliance Validator & Auto-Fix Engine' }),
  Object.freeze({ id: 13, slug: 'cm_zip_folder_io', name: 'Content Manager .zip & Track Folder Bundle I/O' }),
  Object.freeze({ id: 14, slug: 'spline_road', name: '3D Spline Road Creator (Closed & Point-to-Point)' }),
  Object.freeze({ id: 15, slug: 'pit_lane_spline', name: 'Linked Secondary Pit-Lane Spline' }),
  Object.freeze({ id: 16, slug: 'geometry_lofter', name: 'Decoupled Physics/Visual Road & Chunked Geometry Lofter' }),
  Object.freeze({ id: 17, slug: 'starter_textures', name: 'Procedural PBR Starter Texture Pack & Custom Upload' }),
  Object.freeze({ id: 18, slug: 'minimap_ui_art', name: 'Matched Minimap & UI Art Generator' }),
  Object.freeze({ id: 19, slug: 'starter_templates', name: '3 Built-In Starter Templates' }),
  Object.freeze({ id: 20, slug: 'studio_3d_2d_ui', name: '3D WebGL2 Studio Shell, 2D Plan & Elevation/Banking Graph' }),
  Object.freeze({ id: 21, slug: 'actrack_indexeddb', name: 'Native .actrack Project Format & IndexedDB Autosave' }),
  Object.freeze({ id: 22, slug: 'existing_dualmode', name: 'Existing Track Loader & Dual-Mode .kn5 Inspector' }),
  Object.freeze({ id: 23, slug: 'ac_placer_panels', name: 'AC Special-Object Road-Snapping Placer & Visual Data/CSP Editors' }),
]);

export const FEATURE_IDS = Object.freeze(FEATURES.map((f) => f.id));
export const FEATURE_BY_ID = new Map(FEATURES.map((f) => [f.id, f]));

export const COVERAGE_MINIMUMS = Object.freeze({
  tier1PerFeature: 5,
  tier1Total: 115,
  tier2PerFeature: 5,
  tier2Total: 115,
  tier3Total: 23,
  tier3MinPerFeature: 1,
  tier4Total: 12,
  tier4MinUiOrHybrid: 6,
});

export const VANILLA_AC_SHADERS = Object.freeze([
  'ksPerPixel',
  'ksPerPixelAT',
  'ksPerPixelAB',
  'ksPerPixelNM',
  'ksPerPixelMultiMap',
  'ksMultilayer',
  'ksMultilayer_fresnel_nm',
  'ksTree',
  'ksGrass',
  'ksPerPixelReflection',
]);

export const STARTER_TEMPLATE_IDS = Object.freeze([
  'club_circuit',
  'alpine_hillclimb',
  'banked_oval',
]);

export const AC_LIMITS = Object.freeze({
  MAX_KN5_VERTICES: 65535,
  MAX_BOUNDING_SPHERE_RADIUS_M: 800,
  MAX_ROAD_CHUNK_LENGTH_M: 300,
  MIN_AI_BORDER_M: 1.5,
  MAX_AI_POINTS_HARD: 15000,
  MAX_AI_POINTS_TARGET: 10000,
  KN5_MAGIC: 'sc6969',
  KN5ENC_MARKER: 'AC_SHADERS_PATCH_KN5ENC',
  DDS_MAGIC: 0x20534444,
  GLB_MAGIC: 0x46546c67,
  TRACK_ID_REGEX: /^[a-z0-9_]+$/,
});
