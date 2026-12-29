import type { CameraConfig, CamerasIniConfig, IniEntry, IniSection } from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  formatIniVec,
  getEntry,
  getSection,
  getSectionsByPrefix,
  getUnknownEntries,
  parseIni,
  parseIniBool,
  parseIniFloat,
  parseIniInt,
  parseIniVec3,
  serializeIni,
} from './ini.js';

const CAMERA_KNOWN = new Set([
  'name',
  'position',
  'forward',
  'up',
  'min_fov',
  'max_fov',
  'in_point',
  'out_point',
  'shadow_split0',
  'shadow_split1',
  'shadow_split2',
  'near_plane',
  'far_plane',
  'min_exposure',
  'max_exposure',
  'dof_factor',
  'dof_range',
  'dof_focus',
  'dof_manual',
  'spline',
  'spline_rotation',
  'fov_gamma',
  'spline_animation_length',
  'is_fixed',
  'is_static',
]);

export function parseCamerasIni(text: string): CamerasIniConfig {
  const doc = parseIni(text);
  const header = getSection(doc, 'HEADER');
  const camSections = getSectionsByPrefix(doc, 'CAMERA_');

  const cameras: CameraConfig[] = camSections.map((sec, idx) => {
    const isFixedRaw = getEntry(sec, 'IS_FIXED') ?? getEntry(sec, 'IS_STATIC');
    const extras = getUnknownEntries(sec, CAMERA_KNOWN);
    return {
      name: getEntry(sec, 'NAME') ?? String(idx + 1),
      position: parseIniVec3(getEntry(sec, 'POSITION'), [0, 5, 0]),
      forward: parseIniVec3(getEntry(sec, 'FORWARD'), [0, 0, 1]),
      up: parseIniVec3(getEntry(sec, 'UP'), [0, 1, 0]),
      minFov: parseIniFloat(getEntry(sec, 'MIN_FOV'), 10),
      maxFov: parseIniFloat(getEntry(sec, 'MAX_FOV'), 60),
      inPoint: parseIniFloat(getEntry(sec, 'IN_POINT'), 0),
      outPoint: parseIniFloat(getEntry(sec, 'OUT_POINT'), 1),
      shadowSplit0: parseIniFloat(getEntry(sec, 'SHADOW_SPLIT0'), 1.8),
      shadowSplit1: parseIniFloat(getEntry(sec, 'SHADOW_SPLIT1'), 20),
      shadowSplit2: parseIniFloat(getEntry(sec, 'SHADOW_SPLIT2'), 180),
      nearPlane: parseIniFloat(getEntry(sec, 'NEAR_PLANE'), 0.1),
      farPlane: parseIniFloat(getEntry(sec, 'FAR_PLANE'), 5000),
      minExposure: parseIniFloat(getEntry(sec, 'MIN_EXPOSURE'), 0),
      maxExposure: parseIniFloat(getEntry(sec, 'MAX_EXPOSURE'), 10000),
      dofFactor: parseIniFloat(getEntry(sec, 'DOF_FACTOR'), 10),
      dofRange: parseIniFloat(getEntry(sec, 'DOF_RANGE'), 10000),
      dofFocus: parseIniFloat(getEntry(sec, 'DOF_FOCUS'), 0),
      dofManual: parseIniFloat(getEntry(sec, 'DOF_MANUAL'), 0),
      spline: getEntry(sec, 'SPLINE') ?? '',
      splineRotation: parseIniFloat(getEntry(sec, 'SPLINE_ROTATION'), 0),
      fovGamma: parseIniFloat(getEntry(sec, 'FOV_GAMMA'), 1),
      splineAnimationLength: parseIniFloat(getEntry(sec, 'SPLINE_ANIMATION_LENGTH'), 15),
      isFixed: parseIniBool(isFixedRaw, false),
      ...(extras ? { extras } : {}),
    };
  });

  return {
    version: parseIniInt(getEntry(header, 'VERSION'), 3),
    setName: getEntry(header, 'SET_NAME') ?? 'TV 1',
    cameras,
  };
}

export function serializeCamerasIni(cfg: CamerasIniConfig): string {
  const sections: IniSection[] = [
    {
      name: 'HEADER',
      entries: [
        { key: 'VERSION', value: String(Math.trunc(cfg.version || 3)) },
        { key: 'CAMERA_COUNT', value: String(cfg.cameras.length) },
        { key: 'SET_NAME', value: cfg.setName },
      ],
    },
  ];

  cfg.cameras.forEach((cam, idx) => {
    const entries: IniEntry[] = [
      { key: 'NAME', value: cam.name },
      { key: 'POSITION', value: formatIniVec(cam.position) },
      { key: 'FORWARD', value: formatIniVec(cam.forward) },
      { key: 'UP', value: formatIniVec(cam.up) },
      { key: 'MIN_FOV', value: formatIniNumber(cam.minFov) },
      { key: 'MAX_FOV', value: formatIniNumber(cam.maxFov) },
      { key: 'IN_POINT', value: formatIniNumber(cam.inPoint) },
      { key: 'OUT_POINT', value: formatIniNumber(cam.outPoint) },
      { key: 'SHADOW_SPLIT0', value: formatIniNumber(cam.shadowSplit0) },
      { key: 'SHADOW_SPLIT1', value: formatIniNumber(cam.shadowSplit1) },
      { key: 'SHADOW_SPLIT2', value: formatIniNumber(cam.shadowSplit2) },
      { key: 'NEAR_PLANE', value: formatIniNumber(cam.nearPlane) },
      { key: 'FAR_PLANE', value: formatIniNumber(cam.farPlane) },
      { key: 'MIN_EXPOSURE', value: formatIniNumber(cam.minExposure) },
      { key: 'MAX_EXPOSURE', value: formatIniNumber(cam.maxExposure) },
      { key: 'DOF_FACTOR', value: formatIniNumber(cam.dofFactor) },
      { key: 'DOF_RANGE', value: formatIniNumber(cam.dofRange) },
      { key: 'DOF_FOCUS', value: formatIniNumber(cam.dofFocus) },
      { key: 'DOF_MANUAL', value: formatIniNumber(cam.dofManual) },
      { key: 'SPLINE', value: cam.spline },
      { key: 'SPLINE_ROTATION', value: formatIniNumber(cam.splineRotation) },
      { key: 'FOV_GAMMA', value: formatIniNumber(cam.fovGamma) },
      { key: 'SPLINE_ANIMATION_LENGTH', value: formatIniNumber(cam.splineAnimationLength) },
      { key: 'IS_FIXED', value: cam.isFixed ? '1' : '0' },
    ];
    appendExtraEntries(entries, cam.extras);
    sections.push({ name: `CAMERA_${idx}`, entries });
  });

  return serializeIni({ rootEntries: [], sections });
}
