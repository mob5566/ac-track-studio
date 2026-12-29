import type { IniEntry, LightingIniConfig } from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  getEntry,
  getSection,
  getUnknownEntries,
  parseIni,
  parseIniFloat,
  serializeIni,
} from './ini.js';

const LIGHTING_KNOWN = new Set(['sun_pitch_angle', 'sun_heading_angle']);

export function parseLightingIni(text: string): LightingIniConfig {
  const doc = parseIni(text);
  const sec = getSection(doc, 'LIGHTING');
  const extras = sec ? getUnknownEntries(sec, LIGHTING_KNOWN) : undefined;
  return {
    sunPitchAngle: parseIniFloat(getEntry(sec, 'SUN_PITCH_ANGLE'), 40),
    sunHeadingAngle: parseIniFloat(getEntry(sec, 'SUN_HEADING_ANGLE'), 0),
    ...(extras ? { extras } : {}),
  };
}

export function serializeLightingIni(cfg: LightingIniConfig): string {
  const entries: IniEntry[] = [
    { key: 'SUN_PITCH_ANGLE', value: formatIniNumber(cfg.sunPitchAngle) },
    { key: 'SUN_HEADING_ANGLE', value: formatIniNumber(cfg.sunHeadingAngle) },
  ];
  appendExtraEntries(entries, cfg.extras);
  return serializeIni({
    rootEntries: [],
    sections: [{ name: 'LIGHTING', entries }],
  });
}
