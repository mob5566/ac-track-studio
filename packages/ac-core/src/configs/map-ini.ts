import type { MapIniConfig } from '../types/index.js';
import {
  formatIniNumber,
  getEntry,
  getSection,
  parseIni,
  parseIniFloat,
  parseIniInt,
  serializeIni,
} from './ini.js';

export function parseMapIni(text: string): MapIniConfig {
  const doc = parseIni(text);
  const sec = getSection(doc, 'PARAMETERS');
  return {
    width: parseIniInt(getEntry(sec, 'WIDTH'), 0),
    height: parseIniInt(getEntry(sec, 'HEIGHT'), 0),
    margin: parseIniFloat(getEntry(sec, 'MARGIN'), 20),
    scaleFactor: parseIniFloat(getEntry(sec, 'SCALE_FACTOR'), 1),
    maxSize: parseIniInt(getEntry(sec, 'MAX_SIZE'), 1600),
    xOffset: parseIniFloat(getEntry(sec, 'X_OFFSET'), 0),
    zOffset: parseIniFloat(getEntry(sec, 'Z_OFFSET'), 0),
    drawingSize: parseIniFloat(getEntry(sec, 'DRAWING_SIZE'), 10),
  };
}

export function serializeMapIni(cfg: MapIniConfig): string {
  const formatInt = (v: number): string => (Number.isFinite(v) ? String(Math.round(v)) : '0');
  return serializeIni({
    rootEntries: [],
    sections: [
      {
        name: 'PARAMETERS',
        entries: [
          { key: 'WIDTH', value: formatInt(cfg.width) },
          { key: 'HEIGHT', value: formatInt(cfg.height) },
          { key: 'MARGIN', value: formatIniNumber(cfg.margin) },
          { key: 'SCALE_FACTOR', value: formatIniNumber(cfg.scaleFactor) },
          { key: 'MAX_SIZE', value: formatInt(cfg.maxSize) },
          { key: 'X_OFFSET', value: formatIniNumber(cfg.xOffset) },
          { key: 'Z_OFFSET', value: formatIniNumber(cfg.zOffset) },
          { key: 'DRAWING_SIZE', value: formatIniNumber(cfg.drawingSize) },
        ],
      },
    ],
  });
}

export function worldToMapPixel(
  worldX: number,
  worldZ: number,
  cfg: MapIniConfig
): { px: number; py: number } {
  const scale = cfg.scaleFactor > 0 ? cfg.scaleFactor : 1;
  return {
    px: (worldX + cfg.xOffset) / scale,
    py: (worldZ + cfg.zOffset) / scale,
  };
}

export function mapPixelToWorld(
  px: number,
  py: number,
  cfg: MapIniConfig
): { x: number; z: number } {
  const scale = cfg.scaleFactor > 0 ? cfg.scaleFactor : 1;
  return {
    x: px * scale - cfg.xOffset,
    z: py * scale - cfg.zOffset,
  };
}
