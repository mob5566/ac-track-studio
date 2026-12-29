import type React from 'react';
import type * as THREE from 'three';
import type {
  Kn5Scene,
  OverlayObject,
  PlacedAcObjectType,
  RoadSpline,
  TrackBundle,
  TrackProject,
  ValidationReport,
} from '@ac-studio/core';

export type StudioMode = 'create' | 'edit';

export type StudioTabId =
  | 'spline'
  | 'outliner'
  | 'surfaces'
  | 'ui-meta'
  | 'models'
  | 'ai'
  | 'csp'
  | 'validator';

export type CameraMode = 'orbit' | 'fly' | 'flythrough';

export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export type EditTrackMode = 'overlay' | 'direct' | 'encrypted-readonly';

export interface HistoryState {
  past: TrackProject[];
  future: TrackProject[];
}

export interface CommitMutationOptions {
  coalesce?: boolean;
}

export interface IoFeedback {
  kind: 'info' | 'error';
  message: string;
}

export interface RoadHitInfo {
  point: [number, number, number];
  normal: [number, number, number];
  meshName: string;
}

export type AcPlacementSelectType =
  | 'AC_PIT'
  | 'AC_START'
  | 'AC_HOTLAP_START'
  | 'AC_TIME_0'
  | 'AC_TIME_1'
  | 'AC_TIME_2'
  | 'AC_AB_START'
  | 'AC_AB_FINISH';

export type CustomTextureSlot = 'road' | 'kerb' | 'grass' | 'sand' | 'pit' | 'wall' | 'custom';

export interface ViewportExtensionHooks {
  externalSceneGroup?: THREE.Group | null;
  markerOverlayGroup?: THREE.Group | null;
  externalFlythroughSpline?: RoadSpline | null;
  externalRenderVersion?: number;
  hideCreateTrack?: boolean;
  isPlacementActive?: boolean;
  onRoadSurfaceClick?: (hit: RoadHitInfo) => void;
  onSceneObjectClick?: (meshName: string) => void;
}

export interface StudioExtensions {
  renderHeaderRight?: () => React.ReactNode;
  renderToolbarActions?: () => React.ReactNode;
  renderToolbarSubBar?: () => React.ReactNode;
  renderViewportOverlays?: () => React.ReactNode;
  panelSlots?: Partial<Record<Exclude<StudioTabId, 'spline'>, () => React.ReactNode>>;
  viewportHooks?: ViewportExtensionHooks;
}

export const ROOT_LAYOUT_KEY = '__root__';

export function getOverlayLayoutKey(layoutId?: string | null): string {
  const trimmed = layoutId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : ROOT_LAYOUT_KEY;
}

export interface M4ExtensionState {
  existingBundle: TrackBundle | null;
  kn5Scene: Kn5Scene | null;
  kn5Encrypted: boolean;
  editMode: EditTrackMode;
  selectedSceneNodeName: string | null;
  selectedMaterialIndex: number | null;
  overlayObjects: OverlayObject[];
  overlayObjectsByLayout: Record<string, OverlayObject[]>;
  placementMode: PlacedAcObjectType | null;
  validationReport: ValidationReport | null;
  exportTextureFormat: 'dds' | 'png';
  isWorkerBusy: boolean;
  // M4 dual-mode & data-panel state
  baseKn5Path: string | null;
  baseKn5OriginalBytes: Uint8Array | null;
  availableLayouts: string[];
  kn5Dirty: boolean;
  bundleRevision: number;
  kn5Revision: number;
  selectedPlacementType: AcPlacementSelectType;
  isPlacementActive: boolean;
  validationTarget: 'vanilla' | 'csp';
  compiledCreateBundle: TrackBundle | null;
  createBundleFileOverrides: Record<string, Uint8Array>;
  customTextureSlot: CustomTextureSlot;
  activeAutoFixId: string | null;
}

export interface ViewportStats {
  trackLengthMeters: number;
  nodeCount: number;
  physicsTriangles: number;
  visualTriangles: number;
  roadChunks: number;
}

export interface PitLanePatch {
  enabled?: boolean;
  side?: 'left' | 'right';
  entryT?: number;
  exitT?: number;
  width?: number;
  lateralOffset?: number;
  stallCount?: number;
  stallSpacing?: number;
}

export interface SplineNodePatch {
  x?: number;
  y?: number;
  z?: number;
  width?: number;
  bankingDeg?: number;
}

export interface SegmentRangePatch {
  startT?: number;
  endT?: number;
  side?: 'left' | 'right' | 'both';
  width?: number;
  height?: number;
  style?: string;
}

export const DOMAIN_BOUNDS = {
  coordXZ: { min: -10000, max: 10000 },
  coordY: { min: -1000, max: 5000 },
  width: { min: 3, max: 60 },
  bankingDeg: { min: -45, max: 45 },
  t: { min: 0, max: 1 },
  kerbWidth: { min: 0.3, max: 4.0 },
  kerbHeight: { min: 0.02, max: 0.25 },
  wallHeight: { min: 0.5, max: 6.0 },
  wallSetback: { min: 0.5, max: 25.0 },
  pitWidth: { min: 3, max: 30 },
  pitStallCount: { min: 1, max: 64 },
  pitStallSpacing: { min: 6, max: 30 },
  pitLateralOffset: { min: 4, max: 40 },
} as const;

export const MAX_HISTORY = 100;

export const STUDIO_TABS: readonly { id: StudioTabId; label: string; m4Description: string }[] = [
  { id: 'spline', label: 'Spline', m4Description: 'Parametric road, pit lane, kerb & wall authoring.' },
  { id: 'outliner', label: 'Outliner', m4Description: 'KN5 Scene Outliner, Mesh/Material/Shader/Texture inspector & Dual-Mode Overlay/Direct edit.' },
  { id: 'surfaces', label: 'Surfaces', m4Description: 'Visual data/surfaces.ini editor with grip, damping, dirt & black-flag parameters.' },
  { id: 'ui-meta', label: 'UI Meta', m4Description: 'Track ui/ui_track.json metadata, pitboxes parity & preview/minimap controls.' },
  { id: 'models', label: 'Models', m4Description: 'Multi-KN5 models.ini / models_<layout>.ini composition & AC Special-Object placer.' },
  { id: 'ai', label: 'AI / Map', m4Description: 'Binary fast_lane.ai / pit_lane.ai inspector, ai_hints.ini & map.ini alignment.' },
  { id: 'csp', label: 'CSP', m4Description: 'Optional Custom Shaders Patch extension/ext_config.ini GrassFX, RainFX & Lights.' },
  { id: 'validator', label: 'Validator', m4Description: 'Live AC Compliance Validator HUD covering all 19 specification checks with auto-fix.' },
] as const;
