import type {
  DynamicObjectEntry,
  IniEntry,
  IniSection,
  ModelEntry,
  ModelsIniConfig,
} from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  formatIniVec,
  getEntry,
  getSectionsByPrefix,
  getUnknownEntries,
  parseIni,
  parseIniFloat,
  parseIniVec2,
  parseIniVec3,
  serializeIni,
} from './ini.js';

const MODEL_KNOWN = new Set(['file', 'position', 'rotation', 'scale']);
const DYN_KNOWN = new Set([
  'probability',
  'mult',
  'file',
  'pos_mode',
  'rnd_pos_center',
  'rnd_pos_range',
  'vel_mode',
  'rnd_vel_base',
  'rnd_vel_range',
]);

export function parseModelsIni(text: string): ModelsIniConfig {
  const doc = parseIni(text);

  const modelSections = getSectionsByPrefix(doc, 'MODEL_');
  const dynSections = getSectionsByPrefix(doc, 'DYNAMIC_OBJECT_');
  const handled = new Set<IniSection>([...modelSections, ...dynSections]);

  const models: ModelEntry[] = modelSections.map((sec) => {
    const scaleRaw = getEntry(sec, 'SCALE');
    const extras = getUnknownEntries(sec, MODEL_KNOWN);
    return {
      file: getEntry(sec, 'FILE') ?? '',
      position: parseIniVec3(getEntry(sec, 'POSITION'), [0, 0, 0]),
      rotation: parseIniVec3(getEntry(sec, 'ROTATION'), [0, 0, 0]),
      ...(scaleRaw !== undefined ? { scale: parseIniVec3(scaleRaw, [1, 1, 1]) } : {}),
      ...(extras ? { extras } : {}),
    };
  });

  const dynamicObjects: DynamicObjectEntry[] = dynSections.map((sec) => {
    const probRaw = getEntry(sec, 'PROBABILITY');
    const multRaw = getEntry(sec, 'MULT');
    const posMode = getEntry(sec, 'POS_MODE');
    const rndPosCenterRaw = getEntry(sec, 'RND_POS_CENTER');
    const rndPosRangeRaw = getEntry(sec, 'RND_POS_RANGE');
    const velMode = getEntry(sec, 'VEL_MODE');
    const rndVelBaseRaw = getEntry(sec, 'RND_VEL_BASE');
    const rndVelRangeRaw = getEntry(sec, 'RND_VEL_RANGE');
    const extras = getUnknownEntries(sec, DYN_KNOWN);

    let mult: DynamicObjectEntry['mult'];
    if (multRaw !== undefined) {
      if (multRaw.includes(',')) {
        mult = parseIniVec2(multRaw, [1, 1]);
      } else {
        const n = Number(multRaw.trim());
        mult = Number.isFinite(n) ? n : multRaw;
      }
    }

    return {
      file: getEntry(sec, 'FILE') ?? '',
      ...(probRaw !== undefined ? { probability: parseIniFloat(probRaw, 1) } : {}),
      ...(mult !== undefined ? { mult } : {}),
      ...(posMode !== undefined ? { posMode } : {}),
      ...(rndPosCenterRaw !== undefined ? { rndPosCenter: parseIniVec3(rndPosCenterRaw, [0, 0, 0]) } : {}),
      ...(rndPosRangeRaw !== undefined ? { rndPosRange: parseIniVec3(rndPosRangeRaw, [0, 0, 0]) } : {}),
      ...(velMode !== undefined ? { velMode } : {}),
      ...(rndVelBaseRaw !== undefined ? { rndVelBase: parseIniVec3(rndVelBaseRaw, [0, 0, 0]) } : {}),
      ...(rndVelRangeRaw !== undefined ? { rndVelRange: parseIniVec3(rndVelRangeRaw, [0, 0, 0]) } : {}),
      ...(extras ? { extras } : {}),
    };
  });

  const extraSections = doc.sections.filter((s) => !handled.has(s));
  return {
    models,
    dynamicObjects,
    ...(extraSections.length > 0 ? { extraSections } : {}),
  };
}

export function serializeModelsIni(cfg: ModelsIniConfig): string {
  const sections: IniSection[] = [];

  cfg.models.forEach((m, idx) => {
    const entries: IniEntry[] = [
      { key: 'FILE', value: m.file },
      { key: 'POSITION', value: formatIniVec(m.position) },
      { key: 'ROTATION', value: formatIniVec(m.rotation) },
    ];
    if (m.scale) {
      entries.push({ key: 'SCALE', value: formatIniVec(m.scale) });
    }
    appendExtraEntries(entries, m.extras);
    sections.push({ name: `MODEL_${idx}`, entries });
  });

  cfg.dynamicObjects.forEach((d, idx) => {
    const entries: IniEntry[] = [];
    if (d.probability !== undefined) {
      entries.push({ key: 'PROBABILITY', value: formatIniNumber(d.probability) });
    }
    if (d.mult !== undefined) {
      const multStr = Array.isArray(d.mult)
        ? formatIniVec(d.mult)
        : typeof d.mult === 'number'
          ? formatIniNumber(d.mult)
          : d.mult;
      entries.push({ key: 'MULT', value: multStr });
    }
    entries.push({ key: 'FILE', value: d.file });
    if (d.posMode !== undefined) entries.push({ key: 'POS_MODE', value: d.posMode });
    if (d.rndPosCenter) entries.push({ key: 'RND_POS_CENTER', value: formatIniVec(d.rndPosCenter) });
    if (d.rndPosRange) entries.push({ key: 'RND_POS_RANGE', value: formatIniVec(d.rndPosRange) });
    if (d.velMode !== undefined) entries.push({ key: 'VEL_MODE', value: d.velMode });
    if (d.rndVelBase) entries.push({ key: 'RND_VEL_BASE', value: formatIniVec(d.rndVelBase) });
    if (d.rndVelRange) entries.push({ key: 'RND_VEL_RANGE', value: formatIniVec(d.rndVelRange) });
    appendExtraEntries(entries, d.extras);
    sections.push({ name: `DYNAMIC_OBJECT_${idx}`, entries });
  });

  if (cfg.extraSections) {
    sections.push(...cfg.extraSections);
  }

  return serializeIni({ rootEntries: [], sections });
}

/**
 * Pure helper for Overlay Mode: updates an existing [MODEL_n] matching `entry.file`
 * (case-insensitive) or appends a new [MODEL_N] entry.
 */
export function appendOverlayModel(
  cfg: ModelsIniConfig,
  entry: ModelEntry
): ModelsIniConfig {
  const targetLower = entry.file.toLowerCase();
  const existingIdx = cfg.models.findIndex((m) => m.file.toLowerCase() === targetLower);
  const nextModels = cfg.models.map((m) => ({
    ...m,
    position: [...m.position] as [number, number, number],
    rotation: [...m.rotation] as [number, number, number],
    ...(m.scale ? { scale: [...m.scale] as [number, number, number] } : {}),
    ...(m.extras ? { extras: { ...m.extras } } : {}),
  }));

  const clonedEntry: ModelEntry = {
    ...entry,
    position: [...entry.position] as [number, number, number],
    rotation: [...entry.rotation] as [number, number, number],
    ...(entry.scale ? { scale: [...entry.scale] as [number, number, number] } : {}),
    ...(entry.extras ? { extras: { ...entry.extras } } : {}),
  };

  if (existingIdx >= 0) {
    nextModels[existingIdx] = clonedEntry;
  } else {
    nextModels.push(clonedEntry);
  }

  return {
    ...cfg,
    models: nextModels,
    dynamicObjects: [...cfg.dynamicObjects],
  };
}
