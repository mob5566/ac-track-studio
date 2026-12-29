import { createDefaultSurfaces } from '../configs/surfaces-ini.js';
import type { ExtConfigIni } from '../types/configs.js';
import type { StarterTemplateId, TrackProject } from '../types/project.js';

export const STARTER_TEMPLATES = [
  'club_circuit',
  'alpine_hillclimb',
  'banked_oval',
] as const;

export interface StarterTemplateMeta {
  id: StarterTemplateId;
  name: string;
  mode: 'circuit' | 'point-to-point';
  description: string;
  approxLengthMeters: number;
}

const TEMPLATE_META: Readonly<Record<StarterTemplateId, StarterTemplateMeta>> = {
  club_circuit: {
    id: 'club_circuit',
    name: 'Silverbrook Club Circuit',
    mode: 'circuit',
    description:
      '2.2 km technical closed club circuit with elevation changes, subtle corner banking, kerbs, barriers, and a linked 8-stall pit lane.',
    approxLengthMeters: 2200,
  },
  alpine_hillclimb: {
    id: 'alpine_hillclimb',
    name: 'Col du Vent Alpine Hillclimb',
    mode: 'point-to-point',
    description:
      '2.5 km point-to-point mountain climb with 124 m vertical ascent, cambered switchbacks, retaining barriers, and A-to-B timing gates.',
    approxLengthMeters: 2500,
  },
  banked_oval: {
    id: 'banked_oval',
    name: 'Highbanked Superspeedway Oval',
    mode: 'circuit',
    description:
      '1.6 km counter-clockwise superspeedway with 20° banked turns, inside apron kerbs, unobstructed inner pit lane, and outer retaining wall.',
    approxLengthMeters: 1600,
  },
};

function createDefaultCspConfig(): ExtConfigIni {
  return {
    includes: ['common/conditions.ini'],
    basic: {
      supportsWind: true,
    },
    grassFx: {
      grassMaterials: ['MAT_GRASS'],
      occludingMaterials: ['MAT_ROAD', 'MAT_KERB', 'MAT_PIT', 'MAT_SAND'],
      maskMainThreshold: 0.5,
      shapeSize: 1.0,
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

export function getStarterTemplateMeta(
  id: StarterTemplateId
): StarterTemplateMeta {
  if (!Object.prototype.hasOwnProperty.call(TEMPLATE_META, id)) {
    throw new Error(
      `Unknown starter template ID "${String(id)}". Expected one of: ${STARTER_TEMPLATES.join(', ')}`
    );
  }
  return { ...TEMPLATE_META[id] };
}

function createClubCircuitTemplate(): TrackProject {
  const isoNow = '2026-01-01T00:00:00.000Z';
  return {
    schemaVersion: 1,
    id: 'club_circuit',
    name: 'Silverbrook Club Circuit',
    mode: 'circuit',
    createdAt: isoNow,
    updatedAt: isoNow,
    templateSource: 'club_circuit',
    mainSpline: {
      closed: true,
      tension: 0.5,
      nodes: [
        { id: 'cc_0', x: 0, y: 0, z: 0, width: 12, bankingDeg: 0 },
        { id: 'cc_1', x: 0, y: 0, z: 215, width: 12, bankingDeg: 0 },
        { id: 'cc_2', x: -60, y: 3, z: 320, width: 12, bankingDeg: -3 },
        { id: 'cc_3', x: -195, y: 9, z: 345, width: 12, bankingDeg: -4 },
        { id: 'cc_4', x: -335, y: 15, z: 270, width: 12, bankingDeg: -2 },
        { id: 'cc_5', x: -420, y: 18, z: 130, width: 12, bankingDeg: -4 },
        { id: 'cc_6', x: -385, y: 14, z: -20, width: 12, bankingDeg: 3 },
        { id: 'cc_7', x: -270, y: 9, z: -75, width: 12, bankingDeg: 4 },
        { id: 'cc_8', x: -305, y: 6, z: -210, width: 12, bankingDeg: -3 },
        { id: 'cc_9', x: -405, y: 4, z: -320, width: 12, bankingDeg: -4 },
        { id: 'cc_10', x: -320, y: 2, z: -420, width: 12, bankingDeg: -3 },
        { id: 'cc_11', x: -155, y: 1, z: -400, width: 12, bankingDeg: -2 },
        { id: 'cc_12', x: -40, y: 0, z: -315, width: 12, bankingDeg: -3 },
        { id: 'cc_13', x: 0, y: 0, z: -180, width: 12, bankingDeg: 0 },
      ],
      kerbRanges: [
        { id: 'cc_k1', startT: 0.11, endT: 0.21, side: 'right', width: 1.2 },
        { id: 'cc_k2', startT: 0.21, endT: 0.26, side: 'left', width: 1.2 },
        { id: 'cc_k3', startT: 0.34, endT: 0.41, side: 'right', width: 1.2 },
        { id: 'cc_k4', startT: 0.45, endT: 0.54, side: 'left', width: 1.2 },
        { id: 'cc_k5', startT: 0.62, endT: 0.72, side: 'right', width: 1.2 },
        { id: 'cc_k6', startT: 0.84, endT: 0.91, side: 'right', width: 1.2 },
      ],
      wallRanges: [
        { id: 'cc_w1', startT: 0.08, endT: 0.42, side: 'left', height: 1.2 },
        { id: 'cc_w2', startT: 0.58, endT: 0.92, side: 'left', height: 1.2 },
        { id: 'cc_w3', startT: 0.94, endT: 0.06, side: 'left', height: 1.2 },
      ],
    },
    pitLane: {
      enabled: true,
      entryT: 0.915,
      exitT: 0.085,
      side: 'right',
      width: 8,
      stallCount: 8,
      stallSpacing: 14,
      nodes: [
        { id: 'cc_p0', x: -16, y: 0, z: -135, width: 8, bankingDeg: 0 },
        { id: 'cc_p1', x: -22, y: 0, z: -75, width: 8, bankingDeg: 0 },
        { id: 'cc_p2', x: -22, y: 0, z: 0, width: 8, bankingDeg: 0 },
        { id: 'cc_p3', x: -22, y: 0, z: 75, width: 8, bankingDeg: 0 },
        { id: 'cc_p4', x: -16, y: 0, z: 135, width: 8, bankingDeg: 0 },
      ],
    },
    surfaces: createDefaultSurfaces(),
    uiMeta: {
      name: 'Silverbrook Club Circuit',
      description:
        'Flowing technical club racing circuit featuring elevation changes, fast esses, and a linked 8-stall pit lane.',
      tags: ['circuit', 'club', 'ac-track-studio'],
      geotags: ['lat', 'lon'],
      country: 'United Kingdom',
      city: 'Silverbrook',
      length: '2200',
      width: '12',
      pitboxes: '8',
      run: 'clockwise',
      author: 'AC Track Studio',
      version: '1.0',
    },
    lighting: {
      sunPitchAngle: 38,
      sunHeadingAngle: 42,
    },
    drsZones: [{ detection: 0.85, start: 0.95, end: 0.08 }],
    sections: [
      { in: 0.0, out: 0.14, text: 'Main Straight' },
      { in: 0.14, out: 0.35, text: 'Ridge Climb' },
      { in: 0.35, out: 0.56, text: 'Forest Esses' },
      { in: 0.56, out: 0.78, text: 'South Hairpin' },
      { in: 0.78, out: 1.0, text: 'Club Sweepers' },
    ],
    cspConfig: createDefaultCspConfig(),
    exportSettings: {
      textureFormat: 'dds',
      includeCspConfig: false,
      physicsStepMeters: 1.5,
      visualStepMeters: 3.0,
      chunkLengthMeters: 250,
    },
  };
}

function createAlpineHillclimbTemplate(): TrackProject {
  const isoNow = '2026-01-01T00:00:00.000Z';
  return {
    schemaVersion: 1,
    id: 'alpine_hillclimb',
    name: 'Col du Vent Alpine Hillclimb',
    mode: 'point-to-point',
    createdAt: isoNow,
    updatedAt: isoNow,
    templateSource: 'alpine_hillclimb',
    mainSpline: {
      closed: false,
      tension: 0.5,
      nodes: [
        { id: 'ah_0', x: 0, y: 0, z: 0, width: 10.5, bankingDeg: 0 },
        { id: 'ah_1', x: 0, y: 2, z: 170, width: 10.0, bankingDeg: 0 },
        { id: 'ah_2', x: 70, y: 10, z: 335, width: 9.5, bankingDeg: 3 },
        { id: 'ah_3', x: 200, y: 22, z: 450, width: 9.5, bankingDeg: 4 },
        { id: 'ah_4', x: 340, y: 34, z: 535, width: 9.5, bankingDeg: -3 },
        { id: 'ah_5', x: 395, y: 43, z: 650, width: 10.0, bankingDeg: -4 },
        { id: 'ah_6', x: 270, y: 53, z: 745, width: 9.5, bankingDeg: -2 },
        { id: 'ah_7', x: 95, y: 63, z: 805, width: 9.5, bankingDeg: 3 },
        { id: 'ah_8', x: -75, y: 74, z: 875, width: 9.5, bankingDeg: 4 },
        { id: 'ah_9', x: -155, y: 82, z: 990, width: 10.0, bankingDeg: 5 },
        { id: 'ah_10', x: -35, y: 92, z: 1095, width: 9.5, bankingDeg: 2 },
        { id: 'ah_11', x: 135, y: 102, z: 1170, width: 9.5, bankingDeg: -3 },
        { id: 'ah_12', x: 275, y: 111, z: 1280, width: 9.5, bankingDeg: -4 },
        { id: 'ah_13', x: 320, y: 118, z: 1435, width: 10.0, bankingDeg: 0 },
        { id: 'ah_14', x: 320, y: 124, z: 1605, width: 10.5, bankingDeg: 0 },
      ],
      kerbRanges: [
        { id: 'ah_k1', startT: 0.31, endT: 0.39, side: 'right', width: 1.0 },
        { id: 'ah_k2', startT: 0.57, endT: 0.65, side: 'left', width: 1.0 },
      ],
      wallRanges: [
        {
          id: 'ah_w1',
          startT: 0.08,
          endT: 0.48,
          side: 'left',
          height: 1.1,
          style: 'guardrail',
        },
        {
          id: 'ah_w2',
          startT: 0.48,
          endT: 0.92,
          side: 'right',
          height: 1.1,
          style: 'guardrail',
        },
      ],
    },
    pitLane: {
      enabled: false,
      entryT: 0,
      exitT: 0.04,
      side: 'right',
      width: 8,
      stallCount: 6,
      stallSpacing: 8,
      nodes: [],
    },
    surfaces: createDefaultSurfaces(),
    uiMeta: {
      name: 'Col du Vent Alpine Hillclimb',
      description:
        'Point-to-point alpine tarmac climb ascending 124 meters through cambered mountain switchbacks.',
      tags: ['hillclimb', 'point-to-point', 'touge', 'ac-track-studio'],
      geotags: ['lat', 'lon'],
      country: 'France',
      city: 'Col du Vent',
      length: '2500',
      width: '10',
      pitboxes: '6',
      run: 'point-to-point',
      author: 'AC Track Studio',
      version: '1.0',
    },
    lighting: {
      sunPitchAngle: 32,
      sunHeadingAngle: 120,
    },
    drsZones: [],
    sections: [
      { in: 0.0, out: 0.25, text: 'Lower Valley' },
      { in: 0.25, out: 0.5, text: 'Switchback 1' },
      { in: 0.5, out: 0.78, text: 'Gorge & Switchback 2' },
      { in: 0.78, out: 1.0, text: 'Summit Ridge' },
    ],
    cspConfig: createDefaultCspConfig(),
    exportSettings: {
      textureFormat: 'dds',
      includeCspConfig: false,
      physicsStepMeters: 1.5,
      visualStepMeters: 3.0,
      chunkLengthMeters: 250,
    },
  };
}

function createBankedOvalTemplate(): TrackProject {
  const isoNow = '2026-01-01T00:00:00.000Z';
  return {
    schemaVersion: 1,
    id: 'banked_oval',
    name: 'Highbanked Superspeedway Oval',
    mode: 'circuit',
    createdAt: isoNow,
    updatedAt: isoNow,
    templateSource: 'banked_oval',
    mainSpline: {
      closed: true,
      tension: 0.5,
      nodes: [
        { id: 'bo_0', x: 0, y: 0.0, z: 0, width: 16, bankingDeg: 3 },
        { id: 'bo_1', x: 0, y: 0.3, z: 180, width: 16, bankingDeg: 8 },
        { id: 'bo_2', x: 41, y: 1.5, z: 279, width: 16, bankingDeg: 18 },
        { id: 'bo_3', x: 140, y: 2.0, z: 320, width: 16, bankingDeg: 20 },
        { id: 'bo_4', x: 239, y: 1.5, z: 279, width: 16, bankingDeg: 18 },
        { id: 'bo_5', x: 280, y: 0.3, z: 180, width: 16, bankingDeg: 8 },
        { id: 'bo_6', x: 280, y: 0.0, z: 0, width: 16, bankingDeg: 3 },
        { id: 'bo_7', x: 280, y: 0.3, z: -180, width: 16, bankingDeg: 8 },
        { id: 'bo_8', x: 239, y: 1.5, z: -279, width: 16, bankingDeg: 18 },
        { id: 'bo_9', x: 140, y: 2.0, z: -320, width: 16, bankingDeg: 20 },
        { id: 'bo_10', x: 41, y: 1.5, z: -279, width: 16, bankingDeg: 18 },
        { id: 'bo_11', x: 0, y: 0.3, z: -180, width: 16, bankingDeg: 8 },
      ],
      kerbRanges: [
        { id: 'bo_k1', startT: 0.11, endT: 0.39, side: 'left', width: 1.4 },
        { id: 'bo_k2', startT: 0.61, endT: 0.89, side: 'left', width: 1.4 },
      ],
      // Outer concrete retaining wall on right (outside of CCW oval);
      // inside left apron remains completely unobstructed for pit entry/exit!
      wallRanges: [
        {
          id: 'bo_w1',
          startT: 0.0,
          endT: 1.0,
          side: 'right',
          width: 1.5,
          height: 1.4,
          style: 'concrete_close',
        },
      ],
    },
    pitLane: {
      enabled: true,
      entryT: 0.88,
      exitT: 0.12,
      side: 'left',
      width: 9,
      stallCount: 10,
      stallSpacing: 13,
      nodes: [
        { id: 'bo_p0', x: 18, y: 0, z: -135, width: 9, bankingDeg: 0 },
        { id: 'bo_p1', x: 24, y: 0, z: -75, width: 9, bankingDeg: 0 },
        { id: 'bo_p2', x: 24, y: 0, z: 0, width: 9, bankingDeg: 0 },
        { id: 'bo_p3', x: 24, y: 0, z: 75, width: 9, bankingDeg: 0 },
        { id: 'bo_p4', x: 18, y: 0, z: 135, width: 9, bankingDeg: 0 },
      ],
    },
    surfaces: createDefaultSurfaces(),
    uiMeta: {
      name: 'Highbanked Superspeedway Oval',
      description:
        'High-speed 1.6 km counter-clockwise banked oval with 20° corners, inner apron pit road, and outer concrete retaining wall.',
      tags: ['oval', 'speedway', 'banked', 'ac-track-studio'],
      geotags: ['lat', 'lon'],
      country: 'USA',
      city: 'Speedway',
      length: '1600',
      width: '16',
      pitboxes: '10',
      run: 'counter-clockwise',
      author: 'AC Track Studio',
      version: '1.0',
    },
    lighting: {
      sunPitchAngle: 44,
      sunHeadingAngle: 20,
    },
    drsZones: [],
    sections: [
      { in: 0.0, out: 0.15, text: 'Front Stretch' },
      { in: 0.15, out: 0.45, text: 'Turns 1 & 2' },
      { in: 0.45, out: 0.65, text: 'Back Stretch' },
      { in: 0.65, out: 1.0, text: 'Turns 3 & 4' },
    ],
    cspConfig: createDefaultCspConfig(),
    exportSettings: {
      textureFormat: 'dds',
      includeCspConfig: false,
      physicsStepMeters: 1.5,
      visualStepMeters: 3.0,
      chunkLengthMeters: 250,
    },
  };
}

/**
 * Instantiates a fresh, ready-to-compile starter TrackProject by template ID.
 */
export function createStarterTemplate(id: StarterTemplateId): TrackProject {
  switch (id) {
    case 'club_circuit':
      return createClubCircuitTemplate();
    case 'alpine_hillclimb':
      return createAlpineHillclimbTemplate();
    case 'banked_oval':
      return createBankedOvalTemplate();
    default:
      throw new Error(
        `Unknown starter template ID "${String(id)}". Expected one of: ${STARTER_TEMPLATES.join(', ')}`
      );
  }
}
