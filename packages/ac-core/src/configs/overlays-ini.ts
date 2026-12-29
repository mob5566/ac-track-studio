import type {
  IniEntry,
  IniSection,
  OverlayCheckpoint,
  OverlaysIniConfig,
} from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  formatIniVec,
  getEntry,
  getSection,
  getSectionsByPrefix,
  getUnknownEntries,
  parseIni,
  parseIniFloat,
  parseIniVec3,
  serializeIni,
} from './ini.js';

const CHECKPOINT_KNOWN = new Set([
  'name',
  'world_position',
  'normalized_position',
  'pos',
  'start',
  'end',
  'time',
]);

export function parseOverlaysIni(text: string): OverlaysIniConfig {
  const doc = parseIni(text);
  const headerSec = getSection(doc, 'HEADER');
  const cpSecs = getSectionsByPrefix(doc, 'CHECKPOINT_');
  const handled = new Set<IniSection>(cpSecs);
  if (headerSec) handled.add(headerSec);

  let header: Record<string, string> | undefined;
  if (headerSec && headerSec.entries.length > 0) {
    header = {};
    for (const e of headerSec.entries) {
      header[e.key] = e.value;
    }
  }

  const checkpoints: OverlayCheckpoint[] = cpSecs.map((sec) => {
    const name = getEntry(sec, 'NAME');
    const worldPosRaw = getEntry(sec, 'WORLD_POSITION');
    const normPosRaw = getEntry(sec, 'NORMALIZED_POSITION');
    const posRaw = getEntry(sec, 'POS');
    const startRaw = getEntry(sec, 'START');
    const endRaw = getEntry(sec, 'END');
    const timeRaw = getEntry(sec, 'TIME');
    const extras = getUnknownEntries(sec, CHECKPOINT_KNOWN);

    return {
      ...(name !== undefined ? { name } : {}),
      ...(worldPosRaw !== undefined ? { worldPosition: parseIniVec3(worldPosRaw, [0, 0, 0]) } : {}),
      ...(normPosRaw !== undefined ? { normalizedPosition: parseIniFloat(normPosRaw, 0) } : {}),
      ...(posRaw !== undefined ? { position: parseIniFloat(posRaw, 0) } : {}),
      ...(startRaw !== undefined ? { start: parseIniFloat(startRaw, 0) } : {}),
      ...(endRaw !== undefined ? { end: parseIniFloat(endRaw, 0) } : {}),
      ...(timeRaw !== undefined ? { time: parseIniFloat(timeRaw, 0) } : {}),
      ...(extras ? { extras } : {}),
    };
  });

  const extraSections = doc.sections.filter((s) => !handled.has(s));

  return {
    ...(header ? { header } : {}),
    checkpoints,
    ...(extraSections.length > 0 ? { extraSections } : {}),
  };
}

export function serializeOverlaysIni(cfg: OverlaysIniConfig): string {
  const sections: IniSection[] = [];

  if (cfg.header && Object.keys(cfg.header).length > 0) {
    sections.push({
      name: 'HEADER',
      entries: Object.entries(cfg.header).map(([key, value]) => ({ key, value })),
    });
  } else if (cfg.checkpoints.length > 0) {
    sections.push({
      name: 'HEADER',
      entries: [{ key: 'VERSION', value: '1' }],
    });
  }

  cfg.checkpoints.forEach((cp, idx) => {
    const entries: IniEntry[] = [];
    if (cp.name !== undefined) entries.push({ key: 'NAME', value: cp.name });
    if (cp.worldPosition !== undefined) {
      entries.push({ key: 'WORLD_POSITION', value: formatIniVec(cp.worldPosition) });
    }
    if (cp.normalizedPosition !== undefined) {
      entries.push({ key: 'NORMALIZED_POSITION', value: formatIniNumber(cp.normalizedPosition) });
    }
    if (cp.position !== undefined) {
      entries.push({ key: 'POS', value: formatIniNumber(cp.position) });
    }
    if (cp.start !== undefined) entries.push({ key: 'START', value: formatIniNumber(cp.start) });
    if (cp.end !== undefined) entries.push({ key: 'END', value: formatIniNumber(cp.end) });
    if (cp.time !== undefined) entries.push({ key: 'TIME', value: formatIniNumber(cp.time) });
    appendExtraEntries(entries, cp.extras);
    sections.push({ name: `CHECKPOINT_${idx}`, entries });
  });

  if (cfg.extraSections) {
    sections.push(...cfg.extraSections);
  }

  return serializeIni({ rootEntries: [], sections });
}
