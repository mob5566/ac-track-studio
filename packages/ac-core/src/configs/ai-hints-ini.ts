import type {
  AiDangerHint,
  AiHintsIniConfig,
  AiValueHint,
  IniSection,
} from '../types/index.js';
import {
  formatIniNumber,
  getEntry,
  getSectionsByPrefix,
  parseIni,
  parseIniFloat,
  serializeIni,
} from './ini.js';

export function parseAiHintsIni(text: string): AiHintsIniConfig {
  const doc = parseIni(text);
  const hintSecs = getSectionsByPrefix(doc, 'HINT_');
  const brakeSecs = getSectionsByPrefix(doc, 'BRAKEHINT_');
  const dangerSecs = getSectionsByPrefix(doc, 'DANGER_');
  const maxSpeedSecs = getSectionsByPrefix(doc, 'MAXSPEED_');
  const handled = new Set<IniSection>([
    ...hintSecs,
    ...brakeSecs,
    ...dangerSecs,
    ...maxSpeedSecs,
  ]);

  const parseValueHint = (sec: IniSection): AiValueHint => ({
    start: parseIniFloat(getEntry(sec, 'START'), 0),
    end: parseIniFloat(getEntry(sec, 'END'), 0),
    value: parseIniFloat(getEntry(sec, 'VALUE'), 1),
  });

  const hints = hintSecs.map(parseValueHint);
  const brakeHints = brakeSecs.map(parseValueHint);
  const maxSpeedHints = maxSpeedSecs.map(parseValueHint);
  const dangerHints: AiDangerHint[] = dangerSecs.map((sec) => ({
    start: parseIniFloat(getEntry(sec, 'START'), 0),
    end: parseIniFloat(getEntry(sec, 'END'), 0),
    left: parseIniFloat(getEntry(sec, 'LEFT'), 0),
    right: parseIniFloat(getEntry(sec, 'RIGHT'), 0),
  }));

  const extraSections = doc.sections.filter((s) => !handled.has(s));

  return {
    hints,
    brakeHints,
    dangerHints,
    maxSpeedHints,
    ...(extraSections.length > 0 ? { extraSections } : {}),
  };
}

export function serializeAiHintsIni(cfg: AiHintsIniConfig): string {
  const sections: IniSection[] = [];

  cfg.hints.forEach((h, idx) => {
    sections.push({
      name: `HINT_${idx}`,
      entries: [
        { key: 'START', value: formatIniNumber(h.start) },
        { key: 'END', value: formatIniNumber(h.end) },
        { key: 'VALUE', value: formatIniNumber(h.value) },
      ],
    });
  });

  cfg.brakeHints.forEach((h, idx) => {
    sections.push({
      name: `BRAKEHINT_${idx}`,
      entries: [
        { key: 'START', value: formatIniNumber(h.start) },
        { key: 'END', value: formatIniNumber(h.end) },
        { key: 'VALUE', value: formatIniNumber(h.value) },
      ],
    });
  });

  cfg.dangerHints.forEach((h, idx) => {
    sections.push({
      name: `DANGER_${idx}`,
      entries: [
        { key: 'START', value: formatIniNumber(h.start) },
        { key: 'END', value: formatIniNumber(h.end) },
        { key: 'LEFT', value: formatIniNumber(h.left) },
        { key: 'RIGHT', value: formatIniNumber(h.right) },
      ],
    });
  });

  cfg.maxSpeedHints.forEach((h, idx) => {
    sections.push({
      name: `MAXSPEED_${idx}`,
      entries: [
        { key: 'START', value: formatIniNumber(h.start) },
        { key: 'END', value: formatIniNumber(h.end) },
        { key: 'VALUE', value: formatIniNumber(h.value) },
      ],
    });
  });

  if (cfg.extraSections) {
    sections.push(...cfg.extraSections);
  }

  return serializeIni({ rootEntries: [], sections });
}
