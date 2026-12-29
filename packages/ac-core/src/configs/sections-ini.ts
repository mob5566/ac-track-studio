import type { IniSection, TrackSectionConfig } from '../types/index.js';
import {
  formatIniNumber,
  getEntry,
  getSectionsByPrefix,
  parseIni,
  parseIniFloat,
  serializeIni,
} from './ini.js';

export function parseSectionsIni(text: string): TrackSectionConfig[] {
  const doc = parseIni(text);
  const sections = getSectionsByPrefix(doc, 'SECTION_');
  return sections.map((sec) => ({
    in: parseIniFloat(getEntry(sec, 'IN'), 0),
    out: parseIniFloat(getEntry(sec, 'OUT'), 0),
    text: getEntry(sec, 'TEXT') ?? '',
  }));
}

export function serializeSectionsIni(items: TrackSectionConfig[]): string {
  const sections: IniSection[] = items.map((s, idx) => ({
    name: `SECTION_${idx}`,
    entries: [
      { key: 'IN', value: formatIniNumber(s.in) },
      { key: 'OUT', value: formatIniNumber(s.out) },
      { key: 'TEXT', value: s.text },
    ],
  }));
  return serializeIni({ rootEntries: [], sections });
}
