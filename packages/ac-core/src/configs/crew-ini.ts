import type { CrewIniConfig, IniEntry } from '../types/index.js';
import {
  appendExtraEntries,
  getEntry,
  getSection,
  getUnknownEntries,
  parseIni,
  parseIniInt,
  serializeIni,
} from './ini.js';

const CREW_KNOWN = new Set(['side']);

export function parseCrewIni(text: string): CrewIniConfig {
  const doc = parseIni(text);
  const sec = getSection(doc, 'HEADER') ?? getSection(doc, 'CREW') ?? doc.sections[0];
  const rawSide = parseIniInt(getEntry(sec, 'SIDE'), 1);
  const side: 1 | -1 = rawSide < 0 ? -1 : 1;
  const sectionName = sec?.name ?? 'HEADER';
  const extras = sec ? getUnknownEntries(sec, CREW_KNOWN) : undefined;
  return {
    side,
    sectionName,
    ...(extras ? { extras } : {}),
  };
}

export function serializeCrewIni(cfg: CrewIniConfig): string {
  const entries: IniEntry[] = [{ key: 'SIDE', value: cfg.side < 0 ? '-1' : '1' }];
  appendExtraEntries(entries, cfg.extras);
  return serializeIni({
    rootEntries: [],
    sections: [{ name: cfg.sectionName || 'HEADER', entries }],
  });
}
