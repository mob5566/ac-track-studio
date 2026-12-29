import type { Vec3 } from './math.js';
import type { Kn5Scene } from './kn5.js';
import type { TrackBundle, ValidationReport } from './bundle.js';
import type {
  AiHintsIniConfig,
  CamerasIniConfig,
  DrsZoneConfig,
  ExtConfigIni,
  LightingIniConfig,
  SurfaceConfig,
  TrackSectionConfig,
  UiTrackJson,
} from './configs.js';

export type StarterTemplateId = 'club_circuit' | 'alpine_hillclimb' | 'banked_oval';

export interface SplineNode {
  id: string;
  x: number;
  y: number;
  z: number;
  width: number;      // Total drivable road width in meters (e.g. 12)
  bankingDeg: number; // Road banking/camber in degrees (+ right-side up)
}

export interface SegmentRange {
  id: string;
  startT: number; // Normalized spline t in [0, 1]
  endT: number;   // Normalized spline t in [0, 1] (wrap-around ok on closed circuit)
  side: 'left' | 'right' | 'both';
  width?: number;
  height?: number;
  style?: string;
}

export interface RoadSpline {
  closed: boolean;
  tension?: number; // Catmull-Rom centripetal alpha/tension (default 0.5)
  nodes: SplineNode[];
  kerbRanges: SegmentRange[];
  wallRanges: SegmentRange[];
}

export interface PitLaneSpline {
  enabled: boolean;
  entryT: number;       // Branch point on main spline [0, 1]
  exitT: number;        // Rejoin point on main spline [0, 1]
  side: 'left' | 'right';
  width: number;        // Pit lane road width (e.g. 8 m)
  stallCount: number;   // Number of AC_PIT_0..N-1 stalls
  stallSpacing: number; // Longitudinal meters between pit stalls
  nodes: SplineNode[];
}

export type PlacedAcObjectType =
  | 'AC_PIT'
  | 'AC_START'
  | 'AC_HOTLAP_START'
  | 'AC_TIME'
  | 'AC_AB_START'
  | 'AC_AB_FINISH'
  | 'AC_CREW'
  | 'PROP';

export interface PlacedAcObject {
  id: string;
  name: string;
  type: PlacedAcObjectType;
  position: Vec3;
  rotationYDeg: number;
  pitchDeg?: number;
  rollDeg?: number;
}

export interface CustomTextureAsset {
  filename: string;
  slot: 'road' | 'kerb' | 'grass' | 'sand' | 'pit' | 'wall' | 'custom';
  mimeType: 'image/png' | 'image/vnd-ms.dds';
  data: Uint8Array;
}

export interface TrackExportSettings {
  textureFormat: 'dds' | 'png';
  includeCspConfig: boolean;
  physicsStepMeters?: number;  // default 1.5
  visualStepMeters?: number;   // default 3.0
  chunkLengthMeters?: number;  // default 250 (keeps bounding sphere <= 800 m)
}

export interface TrackProject {
  schemaVersion: 1;
  id: string; // Lowercase ASCII [a-z0-9_]+
  name: string;
  mode: 'circuit' | 'point-to-point';
  createdAt: string;
  updatedAt: string;
  templateSource?: StarterTemplateId;
  mainSpline: RoadSpline;
  pitLane?: PitLaneSpline;
  surfaces: SurfaceConfig[];
  uiMeta: UiTrackJson;
  lighting: LightingIniConfig;
  drsZones: DrsZoneConfig[];
  sections: TrackSectionConfig[];
  cameras?: CamerasIniConfig;
  aiHints?: AiHintsIniConfig;
  cspConfig?: ExtConfigIni;
  placedObjects?: PlacedAcObject[];
  customTextures?: Record<string, CustomTextureAsset>;
  exportSettings?: TrackExportSettings;
}

// Forward-compatible M2 Geometry & Compiler interface contracts
export interface SplineFrame {
  position: Vec3;
  tangent: Vec3;  // Unit forward vector (+Z local)
  normal: Vec3;   // Unit up vector including banking (+Y local)
  binormal: Vec3; // Unit left vector = normal x tangent (+X local)
  width: number;
  bankingRad: number;
  s: number;      // Cumulative arc length in meters
  t: number;      // Normalized parameter in [0, 1]
}

export interface OverlayObject {
  id: string;
  name: string;
  kind: 'dummy' | 'mesh' | 'ac_object';
  acObjectType?: PlacedAcObjectType;
  position: Vec3;
  rotationDeg: Vec3;
  scale?: Vec3;
  materialName?: string;
  primitive?: 'box' | 'barrier' | 'cone' | 'gantry' | 'grandstand';
  dimensions?: Vec3;
}

export interface CompileOptions {
  textureFormat?: 'dds' | 'png';
  includeCspConfig?: boolean;
  physicsStepMeters?: number;
  visualStepMeters?: number;
  chunkLengthMeters?: number;
  target?: 'vanilla' | 'csp';
}

export interface CompileStats {
  trackLengthMeters: number;
  physicsTriangles: number;
  visualTriangles: number;
  roadChunks: number;
  aiPointCount: number;
  pitAiPointCount: number;
  pitBoxes: number;
  startPositions: number;
  kn5ByteLength: number;
}

export interface CompiledTrackResult {
  bundle: TrackBundle;
  mainScene: Kn5Scene;
  validation: ValidationReport;
  stats: CompileStats;
}
