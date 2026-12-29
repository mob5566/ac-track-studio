import type { Vec2, Vec3 } from './math.js';

export interface IniEntry {
  key: string;
  value: string;
}

export interface IniSection {
  name: string;
  entries: IniEntry[];
}

export interface IniDocument {
  rootEntries: IniEntry[];
  sections: IniSection[];
}

// 1. models.ini / models_<layout>.ini
export interface ModelEntry {
  file: string;
  position: Vec3;
  rotation: Vec3;
  scale?: Vec3;
  extras?: Record<string, string>;
}

export interface DynamicObjectEntry {
  probability?: number;
  mult?: number | Vec2 | string;
  file: string;
  posMode?: string;
  rndPosCenter?: Vec3;
  rndPosRange?: Vec3;
  velMode?: string;
  rndVelBase?: Vec3;
  rndVelRange?: Vec3;
  extras?: Record<string, string>;
}

export interface ModelsIniConfig {
  models: ModelEntry[];
  dynamicObjects: DynamicObjectEntry[];
  extraSections?: IniSection[];
}

// 2. data/surfaces.ini
export interface SurfaceConfig {
  key: string;
  friction: number;
  damping: number;
  wav: string;
  wavPitch: number | string;
  ffEffect: 'NULL' | number;
  dirtAdditive: number;
  isValidTrack: boolean;
  blackFlagTime: number;
  sinHeight: number;
  sinLength: number;
  isPitlane: boolean;
  vibrationGain: number;
  vibrationLength: number;
  extSurfaceType?: string;
  extSurfaceTypeModifier?: string;
  extras?: Record<string, string>;
}

// 3. data/map.ini
export interface MapIniConfig {
  width: number;
  height: number;
  margin: number;
  scaleFactor: number;
  maxSize: number;
  xOffset: number;
  zOffset: number;
  drawingSize: number;
}

// 4. ui/ui_track.json
export interface UiTrackJson {
  name: string;
  description: string;
  tags: string[];
  geotags: string[];
  country: string;
  city: string;
  length: string;
  width: string;
  pitboxes: string;
  run: string;
  author?: string;
  version?: string;
  year?: number | string;
  url?: string;
  [extra: string]: unknown;
}

// 5. data/lighting.ini
export interface LightingIniConfig {
  sunPitchAngle: number;
  sunHeadingAngle: number;
  extras?: Record<string, string>;
}

// 6. data/cameras.ini
export interface CameraConfig {
  name: string;
  position: Vec3;
  forward: Vec3;
  up: Vec3;
  minFov: number;
  maxFov: number;
  inPoint: number;
  outPoint: number;
  shadowSplit0: number;
  shadowSplit1: number;
  shadowSplit2: number;
  nearPlane: number;
  farPlane: number;
  minExposure: number;
  maxExposure: number;
  dofFactor: number;
  dofRange: number;
  dofFocus: number;
  dofManual: number;
  spline: string;
  splineRotation: number;
  fovGamma: number;
  splineAnimationLength: number;
  isFixed: boolean;
  extras?: Record<string, string>;
}

export interface CamerasIniConfig {
  version: number;
  setName: string;
  cameras: CameraConfig[];
}

// 7. data/drs_zones.ini
export interface DrsZoneConfig {
  detection: number;
  start: number;
  end: number;
}

// 8. data/sections.ini
export interface TrackSectionConfig {
  in: number;
  out: number;
  text: string;
}

// 9. data/ai_hints.ini
export interface AiValueHint {
  start: number;
  end: number;
  value: number;
}

export interface AiDangerHint {
  start: number;
  end: number;
  left: number;
  right: number;
}

export interface AiHintsIniConfig {
  hints: AiValueHint[];
  brakeHints: AiValueHint[];
  dangerHints: AiDangerHint[];
  maxSpeedHints: AiValueHint[];
  extraSections?: IniSection[];
}

// 10. data/overlays.ini
export interface OverlayCheckpoint {
  name?: string;
  worldPosition?: Vec3;
  normalizedPosition?: number;
  position?: number;
  start?: number;
  end?: number;
  time?: number;
  extras?: Record<string, string>;
}

export interface OverlaysIniConfig {
  header?: Record<string, string>;
  checkpoints: OverlayCheckpoint[];
  extraSections?: IniSection[];
}

// 11. data/groove.ini
export interface GrooveConfig {
  name: string;
  min: number;
  max: number;
  mult: number;
  extras?: Record<string, string>;
}

// 12. data/crew.ini
export interface CrewIniConfig {
  side: 1 | -1;
  sectionName?: string;
  extras?: Record<string, string>;
}

// 13. data/audio_sources.ini
export interface AudioSourceConfig {
  name: string;
  filename: string;
  volume: number;
  volumeScale: number;
  extras?: Record<string, string>;
}

// 14. data/startinglights.ini
export interface StartingLightObject {
  type: string;
  name: string;
  extras?: Record<string, string>;
}

export interface StartingLightsIniConfig {
  emissive: Vec3;
  intensity: number;
  diffuse: Vec3;
  objects: StartingLightObject[];
  settingsExtras?: Record<string, string>;
}

// 15. extension/ext_config.ini (CSP)
export interface CspBasicConfig {
  supportsWind?: boolean;
  ignoreOtherConfigs?: boolean;
  extras?: Record<string, string>;
}

export interface CspGrassFxConfig {
  grassMaterials: string[];
  occludingMaterials: string[];
  occludingMaterialsAlpha?: string[];
  originalGrassMaterials?: string[];
  maskMainThreshold?: number;
  shapeSize?: number;
  shapeTidy?: number | string;
  shapeCut?: number | string;
  configurations?: Record<string, Record<string, string>>;
  extras?: Record<string, string>;
}

export interface CspRainFxConfig {
  puddlesMaterials: string[];
  soakingMaterials: string[];
  smoothMaterials: string[];
  roughMaterials: string[];
  linesMaterials?: string[];
  puddlesMeshes?: string[];
  soakingMeshes?: string[];
  smoothMeshes?: string[];
  roughMeshes?: string[];
  extras?: Record<string, string>;
}

export interface CspLightSeries {
  sectionSuffix?: string;
  materials?: string;
  meshes?: string;
  position?: Vec3;
  offset?: Vec3;
  direction?: Vec3 | string;
  color?: string;
  spot?: number;
  spotSharpness?: number;
  range?: number;
  clusterThreshold?: number;
  condition?: string;
  extras?: Record<string, string>;
}

export interface CspLight {
  sectionSuffix?: string;
  position?: Vec3;
  direction?: Vec3;
  color?: string;
  range?: number;
  spot?: number;
  condition?: string;
  extras?: Record<string, string>;
}

export interface CspMaterialAdjustment {
  sectionSuffix?: string;
  materials?: string;
  meshes?: string;
  condition?: string;
  properties: Record<string, string>;
}

export interface CspShaderReplacement {
  sectionSuffix?: string;
  materials?: string;
  meshes?: string;
  shader?: string;
  props: Record<string, string>;
  resources: Record<string, string>;
  extras?: Record<string, string>;
}

export interface CspModelReplacement {
  sectionSuffix?: string;
  file?: string;
  hide?: string[];
  insert?: string;
  insertAfter?: string;
  extras?: Record<string, string>;
}

export interface ExtConfigIni {
  includes: string[];
  basic?: CspBasicConfig;
  grassFx?: CspGrassFxConfig;
  rainFx?: CspRainFxConfig;
  lights: CspLight[];
  lightSeries: CspLightSeries[];
  materialAdjustments: CspMaterialAdjustment[];
  shaderReplacements: CspShaderReplacement[];
  modelReplacements: CspModelReplacement[];
  extraSections: IniSection[];
}

// +1. data/camera_facing.ini
export interface CameraFacingConfig {
  surface: string;
  elements: number;
  size: Vec2;
  texture: string;
  extras?: Record<string, string>;
}
