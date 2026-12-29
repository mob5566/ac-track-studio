import type { GrooveConfig, IniEntry, IniSection } from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  getEntry,
  getSectionsByPrefix,
  getUnknownEntries,
  parseIni,
  parseIniFloat,
  serializeIni,
} from './ini.js';

const GROOVE_KNOWN = new Set(['name', 'min', 'max', 'mult']);

export function parseGrooveIni(text: string): GrooveConfig[] {
  const doc = parseIni(text);
  const sections = getSectionsByPrefix(doc, 'GROOVE_');
  return sections.map((sec) => {
    const extras = getUnknownEntries(sec, GROOVE_KNOWN);
    return {
      name: getEntry(sec, 'NAME') ?? '',
      min: parseIniFloat(getEntry(sec, 'MIN'), 0),
      max: parseIniFloat(getEntry(sec, 'MAX'), 1),
      mult: parseIniFloat(getEntry(sec, 'MULT'), 1),
      ...(extras ? { extras } : {}),
    };
  });
}

export function serializeGrooveIni(grooves: GrooveConfig[]): string {
  const sections: IniSection[] = grooves.map((g, idx) => {
    const entries: IniEntry[] = [
      { key: 'NAME', value: g.name },
      { key: 'MIN', value: formatIniNumber(g.min) },
      { key: 'MAX', value: formatIniNumber(g.max) },
      { key: 'MULT', value: formatIniNumber(g.mult) },
    ];
    appendExtraEntries(entries, g.extras);
    return { name: `GROOVE_${idx}`, entries };
  });
  return serializeIni({ rootEntries: [], sections });
}
