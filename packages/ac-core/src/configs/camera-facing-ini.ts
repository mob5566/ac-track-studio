import type { CameraFacingConfig, IniEntry, IniSection } from '../types/index.js';
import {
  appendExtraEntries,
  formatIniVec,
  getEntry,
  getSectionsByPrefix,
  getUnknownEntries,
  parseIni,
  parseIniInt,
  parseIniVec2,
  serializeIni,
} from './ini.js';

const CAMERA_FACING_KNOWN = new Set(['surface', 'elements', 'size', 'texture']);

export function parseCameraFacingIni(text: string): CameraFacingConfig[] {
  const doc = parseIni(text);
  const sections = getSectionsByPrefix(doc, 'CAMERA_FACING_');
  return sections.map((sec) => {
    const extras = getUnknownEntries(sec, CAMERA_FACING_KNOWN);
    return {
      surface: getEntry(sec, 'SURFACE') ?? '',
      elements: parseIniInt(getEntry(sec, 'ELEMENTS'), 0),
      size: parseIniVec2(getEntry(sec, 'SIZE'), [1, 1]),
      texture: getEntry(sec, 'TEXTURE') ?? '',
      ...(extras ? { extras } : {}),
    };
  });
}

export function serializeCameraFacingIni(items: CameraFacingConfig[]): string {
  const sections: IniSection[] = items.map((item, idx) => {
    const entries: IniEntry[] = [
      { key: 'SURFACE', value: item.surface },
      { key: 'ELEMENTS', value: String(Math.trunc(item.elements)) },
      { key: 'SIZE', value: formatIniVec(item.size) },
      { key: 'TEXTURE', value: item.texture },
    ];
    appendExtraEntries(entries, item.extras);
    return { name: `CAMERA_FACING_${idx}`, entries };
  });
  return serializeIni({ rootEntries: [], sections });
}
