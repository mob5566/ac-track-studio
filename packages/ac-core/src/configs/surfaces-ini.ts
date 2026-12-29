import type { IniEntry, IniSection, SurfaceConfig } from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  getEntry,
  getSectionsByPrefix,
  getUnknownEntries,
  parseIni,
  parseIniBool,
  parseIniFloat,
  serializeIni,
} from './ini.js';

const SURFACE_KNOWN = new Set([
  'key',
  'friction',
  'damping',
  'wav',
  'wav_pitch',
  'ff_effect',
  'dirt_additive',
  'is_valid_track',
  'black_flag_time',
  'sin_height',
  'sin_length',
  'is_pitlane',
  'vibration_gain',
  'vibration_length',
  '_ext_surface_type',
  '_ext_surface_type_modifier',
]);

export function createDefaultSurfaces(): SurfaceConfig[] {
  return [
    {
      key: 'ROAD',
      friction: 0.98,
      damping: 0,
      wav: '',
      wavPitch: 0,
      ffEffect: 'NULL',
      dirtAdditive: 0,
      isValidTrack: true,
      blackFlagTime: 0,
      sinHeight: 0,
      sinLength: 0,
      isPitlane: false,
      vibrationGain: 0,
      vibrationLength: 0,
    },
    {
      key: 'KERB',
      friction: 0.92,
      damping: 0,
      wav: 'kerb.wav',
      wavPitch: 1.3,
      ffEffect: 1,
      dirtAdditive: 0,
      isValidTrack: true,
      blackFlagTime: 0,
      sinHeight: 0.015,
      sinLength: 0.5,
      isPitlane: false,
      vibrationGain: 0.15,
      vibrationLength: 0.3,
    },
    {
      key: 'GRASS',
      friction: 0.6,
      damping: 0.1,
      wav: 'grass.wav',
      wavPitch: 0,
      ffEffect: 0,
      dirtAdditive: 1,
      isValidTrack: false,
      blackFlagTime: 5,
      sinHeight: 0.03,
      sinLength: 0.5,
      isPitlane: false,
      vibrationGain: 0.1,
      vibrationLength: 0.5,
    },
    {
      key: 'SAND',
      friction: 0.55,
      damping: 0.35,
      wav: 'sand.wav',
      wavPitch: 0,
      ffEffect: 0,
      dirtAdditive: 1,
      isValidTrack: false,
      blackFlagTime: 5,
      sinHeight: 0.04,
      sinLength: 0.6,
      isPitlane: false,
      vibrationGain: 0.2,
      vibrationLength: 0.5,
    },
    {
      // Placed strictly AFTER ROAD so higher [SURFACE_N] wins overlap priority
      key: 'PIT',
      friction: 0.96,
      damping: 0,
      wav: '',
      wavPitch: 0,
      ffEffect: 'NULL',
      dirtAdditive: 0,
      isValidTrack: true,
      blackFlagTime: 0,
      sinHeight: 0,
      sinLength: 0,
      isPitlane: true,
      vibrationGain: 0,
      vibrationLength: 0,
    },
  ];
}

export function parseSurfacesIni(text: string): SurfaceConfig[] {
  const doc = parseIni(text);
  const sections = getSectionsByPrefix(doc, 'SURFACE_');

  return sections.map((sec) => {
    const rawPitch = getEntry(sec, 'WAV_PITCH');
    let wavPitch: number | string = 0;
    if (rawPitch !== undefined && rawPitch.trim() !== '') {
      const n = Number(rawPitch.trim());
      wavPitch = Number.isFinite(n) ? n : rawPitch.trim();
    }

    const rawFf = getEntry(sec, 'FF_EFFECT');
    let ffEffect: 'NULL' | number = 'NULL';
    if (rawFf !== undefined && rawFf.trim().toUpperCase() !== 'NULL' && rawFf.trim() !== '') {
      const n = Number(rawFf.trim());
      if (Number.isFinite(n)) {
        ffEffect = n;
      }
    }

    const extSurfaceType = getEntry(sec, '_EXT_SURFACE_TYPE');
    const extSurfaceTypeModifier = getEntry(sec, '_EXT_SURFACE_TYPE_MODIFIER');
    const extras = getUnknownEntries(sec, SURFACE_KNOWN);

    return {
      key: getEntry(sec, 'KEY') ?? '',
      friction: parseIniFloat(getEntry(sec, 'FRICTION'), 0.98),
      damping: parseIniFloat(getEntry(sec, 'DAMPING'), 0),
      wav: getEntry(sec, 'WAV') ?? '',
      wavPitch,
      ffEffect,
      dirtAdditive: parseIniFloat(getEntry(sec, 'DIRT_ADDITIVE'), 0),
      isValidTrack: parseIniBool(getEntry(sec, 'IS_VALID_TRACK'), true),
      blackFlagTime: parseIniFloat(getEntry(sec, 'BLACK_FLAG_TIME'), 0),
      sinHeight: parseIniFloat(getEntry(sec, 'SIN_HEIGHT'), 0),
      sinLength: parseIniFloat(getEntry(sec, 'SIN_LENGTH'), 0),
      isPitlane: parseIniBool(getEntry(sec, 'IS_PITLANE'), false),
      vibrationGain: parseIniFloat(getEntry(sec, 'VIBRATION_GAIN'), 0),
      vibrationLength: parseIniFloat(getEntry(sec, 'VIBRATION_LENGTH'), 0),
      ...(extSurfaceType !== undefined ? { extSurfaceType } : {}),
      ...(extSurfaceTypeModifier !== undefined ? { extSurfaceTypeModifier } : {}),
      ...(extras ? { extras } : {}),
    };
  });
}

export function serializeSurfacesIni(surfaces: SurfaceConfig[]): string {
  const sections: IniSection[] = surfaces.map((s, idx) => {
    const entries: IniEntry[] = [
      { key: 'KEY', value: s.key },
      { key: 'FRICTION', value: formatIniNumber(s.friction) },
      { key: 'DAMPING', value: formatIniNumber(s.damping) },
      { key: 'WAV', value: s.wav },
      {
        key: 'WAV_PITCH',
        value: typeof s.wavPitch === 'number' ? formatIniNumber(s.wavPitch) : s.wavPitch,
      },
      {
        key: 'FF_EFFECT',
        value: s.ffEffect === 'NULL' ? 'NULL' : formatIniNumber(s.ffEffect),
      },
      { key: 'DIRT_ADDITIVE', value: formatIniNumber(s.dirtAdditive) },
      { key: 'IS_VALID_TRACK', value: s.isValidTrack ? '1' : '0' },
      { key: 'BLACK_FLAG_TIME', value: formatIniNumber(s.blackFlagTime) },
      { key: 'SIN_HEIGHT', value: formatIniNumber(s.sinHeight) },
      { key: 'SIN_LENGTH', value: formatIniNumber(s.sinLength) },
      { key: 'IS_PITLANE', value: s.isPitlane ? '1' : '0' },
      { key: 'VIBRATION_GAIN', value: formatIniNumber(s.vibrationGain) },
      { key: 'VIBRATION_LENGTH', value: formatIniNumber(s.vibrationLength) },
    ];
    if (s.extSurfaceType !== undefined) {
      entries.push({ key: '_EXT_SURFACE_TYPE', value: s.extSurfaceType });
    }
    if (s.extSurfaceTypeModifier !== undefined) {
      entries.push({ key: '_EXT_SURFACE_TYPE_MODIFIER', value: s.extSurfaceTypeModifier });
    }
    appendExtraEntries(entries, s.extras);
    return { name: `SURFACE_${idx}`, entries };
  });

  return serializeIni({ rootEntries: [], sections });
}
