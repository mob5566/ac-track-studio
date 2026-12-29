import type { DrsZoneConfig, IniSection } from '../types/index.js';
import {
  formatIniNumber,
  getEntry,
  getSectionsByPrefix,
  parseIni,
  parseIniFloat,
  serializeIni,
} from './ini.js';

export function parseDrsZonesIni(text: string): DrsZoneConfig[] {
  const doc = parseIni(text);
  const sections = getSectionsByPrefix(doc, 'ZONE_');
  return sections.map((sec) => ({
    detection: parseIniFloat(getEntry(sec, 'DETECTION'), 0),
    start: parseIniFloat(getEntry(sec, 'START'), 0),
    end: parseIniFloat(getEntry(sec, 'END'), 0),
  }));
}

export function serializeDrsZonesIni(zones: DrsZoneConfig[]): string {
  const sections: IniSection[] = zones.map((z, idx) => ({
    name: `ZONE_${idx}`,
    entries: [
      { key: 'DETECTION', value: formatIniNumber(z.detection) },
      { key: 'START', value: formatIniNumber(z.start) },
      { key: 'END', value: formatIniNumber(z.end) },
    ],
  }));
  return serializeIni({ rootEntries: [], sections });
}
