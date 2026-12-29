import type {
  IniEntry,
  IniSection,
  StartingLightObject,
  StartingLightsIniConfig,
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

const SETTINGS_KNOWN = new Set(['emissive', 'intensity', 'diffuse']);
const OBJECT_KNOWN = new Set(['type', 'name']);

export function parseStartingLightsIni(text: string): StartingLightsIniConfig {
  const doc = parseIni(text);
  const settingsSec = getSection(doc, 'SETTINGS');
  const objSecs = getSectionsByPrefix(doc, 'OBJECT_');

  const settingsExtras = settingsSec ? getUnknownEntries(settingsSec, SETTINGS_KNOWN) : undefined;
  const objects: StartingLightObject[] = objSecs.map((sec) => {
    const extras = getUnknownEntries(sec, OBJECT_KNOWN);
    return {
      type: getEntry(sec, 'TYPE') ?? 'RED',
      name: getEntry(sec, 'NAME') ?? '',
      ...(extras ? { extras } : {}),
    };
  });

  return {
    emissive: parseIniVec3(getEntry(settingsSec, 'EMISSIVE'), [10, 0, 0]),
    intensity: parseIniFloat(getEntry(settingsSec, 'INTENSITY'), 1),
    diffuse: parseIniVec3(getEntry(settingsSec, 'DIFFUSE'), [0.2, 0.2, 0.2]),
    objects,
    ...(settingsExtras ? { settingsExtras } : {}),
  };
}

export function serializeStartingLightsIni(cfg: StartingLightsIniConfig): string {
  const settingsEntries: IniEntry[] = [
    { key: 'EMISSIVE', value: formatIniVec(cfg.emissive) },
    { key: 'INTENSITY', value: formatIniNumber(cfg.intensity) },
    { key: 'DIFFUSE', value: formatIniVec(cfg.diffuse) },
  ];
  appendExtraEntries(settingsEntries, cfg.settingsExtras);

  const sections: IniSection[] = [{ name: 'SETTINGS', entries: settingsEntries }];

  cfg.objects.forEach((obj, idx) => {
    const entries: IniEntry[] = [
      { key: 'TYPE', value: obj.type },
      { key: 'NAME', value: obj.name },
    ];
    appendExtraEntries(entries, obj.extras);
    sections.push({ name: `OBJECT_${idx}`, entries });
  });

  return serializeIni({ rootEntries: [], sections });
}
