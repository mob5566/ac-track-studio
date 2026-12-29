import type {
  CspBasicConfig,
  CspGrassFxConfig,
  CspLight,
  CspLightSeries,
  CspMaterialAdjustment,
  CspModelReplacement,
  CspRainFxConfig,
  CspShaderReplacement,
  ExtConfigIni,
  IniEntry,
  IniSection,
} from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  formatIniVec,
  getAllEntries,
  getEntry,
  getUnknownEntries,
  parseIni,
  parseIniBool,
  parseIniCsv,
  parseIniFloat,
  parseIniVec3,
  serializeIni,
} from './ini.js';

const BASIC_KNOWN = new Set(['supports_wind', 'ignore_other_configs']);
const GRASS_KNOWN = new Set([
  'grass_materials',
  'occluding_materials',
  'occluding_materials_alpha',
  'original_grass_materials',
  'mask_main_threshold',
  'shape_size',
  'shape_tidy',
  'shape_cut',
]);
const RAIN_KNOWN = new Set([
  'puddles_materials',
  'soaking_materials',
  'smooth_materials',
  'rough_materials',
  'lines_materials',
  'puddles_meshes',
  'soaking_meshes',
  'smooth_meshes',
  'rough_meshes',
]);
const LIGHT_SERIES_KNOWN = new Set([
  'materials',
  'meshes',
  'position',
  'offset',
  'direction',
  'color',
  'spot',
  'spot_sharpness',
  'range',
  'cluster_threshold',
  'condition',
]);
const LIGHT_KNOWN = new Set(['position', 'direction', 'color', 'range', 'spot', 'condition']);
const MAT_ADJ_KNOWN = new Set(['materials', 'meshes', 'condition']);
const SHADER_REP_KNOWN = new Set(['materials', 'meshes', 'shader']);
const MODEL_REP_KNOWN = new Set(['file', 'hide', 'insert', 'insert_after']);
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseOptionalNumberOrString(val: string | undefined): number | string | undefined {
  if (val === undefined || val.trim() === '') return undefined;
  const n = Number(val.trim());
  return Number.isFinite(n) ? n : val.trim();
}

export function parseExtConfigIni(text: string): ExtConfigIni {
  const doc = parseIni(text);

  const includes: string[] = [];
  let basic: CspBasicConfig | undefined;
  let grassFx: CspGrassFxConfig | undefined;
  const grassConfigs: Record<string, Record<string, string>> = {};
  let rainFx: CspRainFxConfig | undefined;
  const lights: CspLight[] = [];
  const lightSeries: CspLightSeries[] = [];
  const materialAdjustments: CspMaterialAdjustment[] = [];
  const shaderReplacements: CspShaderReplacement[] = [];
  const modelReplacements: CspModelReplacement[] = [];
  const extraSections: IniSection[] = [];

  for (const sec of doc.sections) {
    const upper = sec.name.toUpperCase();

    if (upper === 'INCLUDE') {
      for (const raw of getAllEntries(sec, 'INCLUDE')) {
        for (const item of parseIniCsv(raw)) {
          includes.push(item);
        }
      }
      continue;
    }

    if (upper === 'BASIC') {
      const windRaw = getEntry(sec, 'SUPPORTS_WIND');
      const ignoreRaw = getEntry(sec, 'IGNORE_OTHER_CONFIGS');
      const extras = getUnknownEntries(sec, BASIC_KNOWN);
      basic = {
        ...(windRaw !== undefined ? { supportsWind: parseIniBool(windRaw, false) } : {}),
        ...(ignoreRaw !== undefined ? { ignoreOtherConfigs: parseIniBool(ignoreRaw, false) } : {}),
        ...(extras ? { extras } : {}),
      };
      continue;
    }

    if (upper === 'GRASS_FX') {
      const occAlpha = getEntry(sec, 'OCCLUDING_MATERIALS_ALPHA');
      const origGrass = getEntry(sec, 'ORIGINAL_GRASS_MATERIALS');
      const maskThresh = getEntry(sec, 'MASK_MAIN_THRESHOLD');
      const shapeSize = getEntry(sec, 'SHAPE_SIZE');
      const shapeTidy = parseOptionalNumberOrString(getEntry(sec, 'SHAPE_TIDY'));
      const shapeCut = parseOptionalNumberOrString(getEntry(sec, 'SHAPE_CUT'));
      const extras = getUnknownEntries(sec, GRASS_KNOWN);
      grassFx = {
        grassMaterials: parseIniCsv(getEntry(sec, 'GRASS_MATERIALS')),
        occludingMaterials: parseIniCsv(getEntry(sec, 'OCCLUDING_MATERIALS')),
        ...(occAlpha !== undefined ? { occludingMaterialsAlpha: parseIniCsv(occAlpha) } : {}),
        ...(origGrass !== undefined ? { originalGrassMaterials: parseIniCsv(origGrass) } : {}),
        ...(maskThresh !== undefined ? { maskMainThreshold: parseIniFloat(maskThresh, 0.5) } : {}),
        ...(shapeSize !== undefined ? { shapeSize: parseIniFloat(shapeSize, 1) } : {}),
        ...(shapeTidy !== undefined ? { shapeTidy } : {}),
        ...(shapeCut !== undefined ? { shapeCut } : {}),
        ...(extras ? { extras } : {}),
      };
      continue;
    }

    if (upper.startsWith('GRASS_FX_CONFIGURATION_')) {
      const cfgKey = sec.name.slice('GRASS_FX_CONFIGURATION_'.length);
      if (
        FORBIDDEN_RECORD_KEYS.has(cfgKey) ||
        Object.prototype.hasOwnProperty.call(grassConfigs, cfgKey)
      ) {
        extraSections.push({
          name: sec.name,
          entries: sec.entries.map((e) => ({ ...e })),
        });
      } else {
        const kv: Record<string, string> = {};
        for (const e of sec.entries) {
          if (FORBIDDEN_RECORD_KEYS.has(e.key)) {
            Object.defineProperty(kv, e.key, {
              value: e.value,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          } else {
            kv[e.key] = e.value;
          }
        }
        grassConfigs[cfgKey] = kv;
      }
      continue;
    }

    if (upper === 'RAIN_FX') {
      const linesMat = getEntry(sec, 'LINES_MATERIALS');
      const puddlesMesh = getEntry(sec, 'PUDDLES_MESHES');
      const soakingMesh = getEntry(sec, 'SOAKING_MESHES');
      const smoothMesh = getEntry(sec, 'SMOOTH_MESHES');
      const roughMesh = getEntry(sec, 'ROUGH_MESHES');
      const extras = getUnknownEntries(sec, RAIN_KNOWN);
      rainFx = {
        puddlesMaterials: parseIniCsv(getEntry(sec, 'PUDDLES_MATERIALS')),
        soakingMaterials: parseIniCsv(getEntry(sec, 'SOAKING_MATERIALS')),
        smoothMaterials: parseIniCsv(getEntry(sec, 'SMOOTH_MATERIALS')),
        roughMaterials: parseIniCsv(getEntry(sec, 'ROUGH_MATERIALS')),
        ...(linesMat !== undefined ? { linesMaterials: parseIniCsv(linesMat) } : {}),
        ...(puddlesMesh !== undefined ? { puddlesMeshes: parseIniCsv(puddlesMesh) } : {}),
        ...(soakingMesh !== undefined ? { soakingMeshes: parseIniCsv(soakingMesh) } : {}),
        ...(smoothMesh !== undefined ? { smoothMeshes: parseIniCsv(smoothMesh) } : {}),
        ...(roughMesh !== undefined ? { roughMeshes: parseIniCsv(roughMesh) } : {}),
        ...(extras ? { extras } : {}),
      };
      continue;
    }

    if (upper.startsWith('LIGHT_SERIES_')) {
      const sectionSuffix = sec.name.slice('LIGHT_SERIES_'.length);
      const posRaw = getEntry(sec, 'POSITION');
      const offRaw = getEntry(sec, 'OFFSET');
      const dirRaw = getEntry(sec, 'DIRECTION');
      const spotRaw = getEntry(sec, 'SPOT');
      const sharpRaw = getEntry(sec, 'SPOT_SHARPNESS');
      const rangeRaw = getEntry(sec, 'RANGE');
      const clusterRaw = getEntry(sec, 'CLUSTER_THRESHOLD');
      const extras = getUnknownEntries(sec, LIGHT_SERIES_KNOWN);

      let direction: CspLightSeries['direction'];
      if (dirRaw !== undefined) {
        const parts = dirRaw.split(',').map((s) => Number(s.trim()));
        if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
          direction = [parts[0]!, parts[1]!, parts[2]!];
        } else {
          direction = dirRaw;
        }
      }

      const materials = getEntry(sec, 'MATERIALS');
      const meshes = getEntry(sec, 'MESHES');
      const color = getEntry(sec, 'COLOR');
      const condition = getEntry(sec, 'CONDITION');

      lightSeries.push({
        sectionSuffix,
        ...(materials !== undefined ? { materials } : {}),
        ...(meshes !== undefined ? { meshes } : {}),
        ...(posRaw !== undefined ? { position: parseIniVec3(posRaw, [0, 0, 0]) } : {}),
        ...(offRaw !== undefined ? { offset: parseIniVec3(offRaw, [0, 0, 0]) } : {}),
        ...(direction !== undefined ? { direction } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(spotRaw !== undefined ? { spot: parseIniFloat(spotRaw, 120) } : {}),
        ...(sharpRaw !== undefined ? { spotSharpness: parseIniFloat(sharpRaw, 0.5) } : {}),
        ...(rangeRaw !== undefined ? { range: parseIniFloat(rangeRaw, 30) } : {}),
        ...(clusterRaw !== undefined ? { clusterThreshold: parseIniFloat(clusterRaw, 10) } : {}),
        ...(condition !== undefined ? { condition } : {}),
        ...(extras ? { extras } : {}),
      });
      continue;
    }

    if (/^LIGHT_(\.\.\.|\d+)$/.test(upper)) {
      const sectionSuffix = sec.name.slice('LIGHT_'.length);
      const posRaw = getEntry(sec, 'POSITION');
      const dirRaw = getEntry(sec, 'DIRECTION');
      const color = getEntry(sec, 'COLOR');
      const rangeRaw = getEntry(sec, 'RANGE');
      const spotRaw = getEntry(sec, 'SPOT');
      const condition = getEntry(sec, 'CONDITION');
      const extras = getUnknownEntries(sec, LIGHT_KNOWN);

      lights.push({
        sectionSuffix,
        ...(posRaw !== undefined ? { position: parseIniVec3(posRaw, [0, 0, 0]) } : {}),
        ...(dirRaw !== undefined ? { direction: parseIniVec3(dirRaw, [0, -1, 0]) } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(rangeRaw !== undefined ? { range: parseIniFloat(rangeRaw, 20) } : {}),
        ...(spotRaw !== undefined ? { spot: parseIniFloat(spotRaw, 120) } : {}),
        ...(condition !== undefined ? { condition } : {}),
        ...(extras ? { extras } : {}),
      });
      continue;
    }

    if (upper.startsWith('MATERIAL_ADJUSTMENT_')) {
      const sectionSuffix = sec.name.slice('MATERIAL_ADJUSTMENT_'.length);
      const materials = getEntry(sec, 'MATERIALS');
      const meshes = getEntry(sec, 'MESHES');
      const condition = getEntry(sec, 'CONDITION');
      const properties = getUnknownEntries(sec, MAT_ADJ_KNOWN) ?? {};

      materialAdjustments.push({
        sectionSuffix,
        ...(materials !== undefined ? { materials } : {}),
        ...(meshes !== undefined ? { meshes } : {}),
        ...(condition !== undefined ? { condition } : {}),
        properties,
      });
      continue;
    }

    if (upper.startsWith('SHADER_REPLACEMENT_')) {
      const sectionSuffix = sec.name.slice('SHADER_REPLACEMENT_'.length);
      const materials = getEntry(sec, 'MATERIALS');
      const meshes = getEntry(sec, 'MESHES');
      const shader = getEntry(sec, 'SHADER');
      const props: Record<string, string> = {};
      const resources: Record<string, string> = {};
      let extras: Record<string, string> | undefined;

      for (const e of sec.entries) {
        const kl = e.key.toLowerCase();
        if (SHADER_REP_KNOWN.has(kl)) continue;
        if (kl.startsWith('prop_')) {
          props[e.key] = e.value;
        } else if (kl.startsWith('resource_')) {
          resources[e.key] = e.value;
        } else {
          if (!extras) extras = {};
          extras[e.key] = e.value;
        }
      }

      shaderReplacements.push({
        sectionSuffix,
        ...(materials !== undefined ? { materials } : {}),
        ...(meshes !== undefined ? { meshes } : {}),
        ...(shader !== undefined ? { shader } : {}),
        props,
        resources,
        ...(extras ? { extras } : {}),
      });
      continue;
    }

    if (upper.startsWith('MODEL_REPLACEMENT_')) {
      const sectionSuffix = sec.name.slice('MODEL_REPLACEMENT_'.length);
      const file = getEntry(sec, 'FILE');
      const hideVals = getAllEntries(sec, 'HIDE').flatMap((v) => parseIniCsv(v));
      const insert = getEntry(sec, 'INSERT');
      const insertAfter = getEntry(sec, 'INSERT_AFTER');
      const extras = getUnknownEntries(sec, MODEL_REP_KNOWN);

      modelReplacements.push({
        sectionSuffix,
        ...(file !== undefined ? { file } : {}),
        ...(hideVals.length > 0 ? { hide: hideVals } : {}),
        ...(insert !== undefined ? { insert } : {}),
        ...(insertAfter !== undefined ? { insertAfter } : {}),
        ...(extras ? { extras } : {}),
      });
      continue;
    }

    extraSections.push({
      name: sec.name,
      entries: sec.entries.map((e) => ({ ...e })),
    });
  }

  if (Object.keys(grassConfigs).length > 0) {
    if (!grassFx) {
      grassFx = { grassMaterials: [], occludingMaterials: [] };
    }
    grassFx.configurations = grassConfigs;
  }

  return {
    includes,
    ...(basic ? { basic } : {}),
    ...(grassFx ? { grassFx } : {}),
    ...(rainFx ? { rainFx } : {}),
    lights,
    lightSeries,
    materialAdjustments,
    shaderReplacements,
    modelReplacements,
    extraSections,
  };
}

export function serializeExtConfigIni(cfg: ExtConfigIni): string {
  const sections: IniSection[] = [];

  if (cfg.includes.length > 0) {
    sections.push({
      name: 'INCLUDE',
      entries: [{ key: 'INCLUDE', value: cfg.includes.join(', ') }],
    });
  }

  if (cfg.basic) {
    const entries: IniEntry[] = [];
    if (cfg.basic.supportsWind !== undefined) {
      entries.push({ key: 'SUPPORTS_WIND', value: cfg.basic.supportsWind ? '1' : '0' });
    }
    if (cfg.basic.ignoreOtherConfigs !== undefined) {
      entries.push({
        key: 'IGNORE_OTHER_CONFIGS',
        value: cfg.basic.ignoreOtherConfigs ? '1' : '0',
      });
    }
    appendExtraEntries(entries, cfg.basic.extras);
    sections.push({ name: 'BASIC', entries });
  }

  if (cfg.grassFx) {
    const g = cfg.grassFx;
    const entries: IniEntry[] = [
      { key: 'GRASS_MATERIALS', value: g.grassMaterials.join(', ') },
      { key: 'OCCLUDING_MATERIALS', value: g.occludingMaterials.join(', ') },
    ];
    if (g.occludingMaterialsAlpha !== undefined) {
      entries.push({
        key: 'OCCLUDING_MATERIALS_ALPHA',
        value: g.occludingMaterialsAlpha.join(', '),
      });
    }
    if (g.originalGrassMaterials !== undefined) {
      entries.push({
        key: 'ORIGINAL_GRASS_MATERIALS',
        value: g.originalGrassMaterials.join(', '),
      });
    }
    if (g.maskMainThreshold !== undefined) {
      entries.push({ key: 'MASK_MAIN_THRESHOLD', value: formatIniNumber(g.maskMainThreshold) });
    }
    if (g.shapeSize !== undefined) {
      entries.push({ key: 'SHAPE_SIZE', value: formatIniNumber(g.shapeSize) });
    }
    if (g.shapeTidy !== undefined) {
      entries.push({
        key: 'SHAPE_TIDY',
        value: typeof g.shapeTidy === 'number' ? formatIniNumber(g.shapeTidy) : g.shapeTidy,
      });
    }
    if (g.shapeCut !== undefined) {
      entries.push({
        key: 'SHAPE_CUT',
        value: typeof g.shapeCut === 'number' ? formatIniNumber(g.shapeCut) : g.shapeCut,
      });
    }
    appendExtraEntries(entries, g.extras);
    sections.push({ name: 'GRASS_FX', entries });

    if (g.configurations) {
      for (const [suffix, kv] of Object.entries(g.configurations)) {
        sections.push({
          name: `GRASS_FX_CONFIGURATION_${suffix}`,
          entries: Object.entries(kv).map(([key, value]) => ({ key, value })),
        });
      }
    }
  }

  if (cfg.rainFx) {
    const r = cfg.rainFx;
    const entries: IniEntry[] = [
      { key: 'PUDDLES_MATERIALS', value: r.puddlesMaterials.join(', ') },
      { key: 'SOAKING_MATERIALS', value: r.soakingMaterials.join(', ') },
      { key: 'SMOOTH_MATERIALS', value: r.smoothMaterials.join(', ') },
      { key: 'ROUGH_MATERIALS', value: r.roughMaterials.join(', ') },
    ];
    if (r.linesMaterials !== undefined) {
      entries.push({ key: 'LINES_MATERIALS', value: r.linesMaterials.join(', ') });
    }
    if (r.puddlesMeshes !== undefined) {
      entries.push({ key: 'PUDDLES_MESHES', value: r.puddlesMeshes.join(', ') });
    }
    if (r.soakingMeshes !== undefined) {
      entries.push({ key: 'SOAKING_MESHES', value: r.soakingMeshes.join(', ') });
    }
    if (r.smoothMeshes !== undefined) {
      entries.push({ key: 'SMOOTH_MESHES', value: r.smoothMeshes.join(', ') });
    }
    if (r.roughMeshes !== undefined) {
      entries.push({ key: 'ROUGH_MESHES', value: r.roughMeshes.join(', ') });
    }
    appendExtraEntries(entries, r.extras);
    sections.push({ name: 'RAIN_FX', entries });
  }

  for (const l of cfg.lights) {
    const entries: IniEntry[] = [];
    if (l.position) entries.push({ key: 'POSITION', value: formatIniVec(l.position) });
    if (l.direction) entries.push({ key: 'DIRECTION', value: formatIniVec(l.direction) });
    if (l.color !== undefined) entries.push({ key: 'COLOR', value: l.color });
    if (l.range !== undefined) entries.push({ key: 'RANGE', value: formatIniNumber(l.range) });
    if (l.spot !== undefined) entries.push({ key: 'SPOT', value: formatIniNumber(l.spot) });
    if (l.condition !== undefined) entries.push({ key: 'CONDITION', value: l.condition });
    appendExtraEntries(entries, l.extras);
    sections.push({ name: `LIGHT_${l.sectionSuffix ?? '...'}`, entries });
  }

  for (const ls of cfg.lightSeries) {
    const entries: IniEntry[] = [];
    if (ls.materials !== undefined) entries.push({ key: 'MATERIALS', value: ls.materials });
    if (ls.meshes !== undefined) entries.push({ key: 'MESHES', value: ls.meshes });
    if (ls.position) entries.push({ key: 'POSITION', value: formatIniVec(ls.position) });
    if (ls.offset) entries.push({ key: 'OFFSET', value: formatIniVec(ls.offset) });
    if (ls.direction !== undefined) {
      entries.push({
        key: 'DIRECTION',
        value: Array.isArray(ls.direction) ? formatIniVec(ls.direction) : ls.direction,
      });
    }
    if (ls.color !== undefined) entries.push({ key: 'COLOR', value: ls.color });
    if (ls.spot !== undefined) entries.push({ key: 'SPOT', value: formatIniNumber(ls.spot) });
    if (ls.spotSharpness !== undefined) {
      entries.push({ key: 'SPOT_SHARPNESS', value: formatIniNumber(ls.spotSharpness) });
    }
    if (ls.range !== undefined) entries.push({ key: 'RANGE', value: formatIniNumber(ls.range) });
    if (ls.clusterThreshold !== undefined) {
      entries.push({ key: 'CLUSTER_THRESHOLD', value: formatIniNumber(ls.clusterThreshold) });
    }
    if (ls.condition !== undefined) entries.push({ key: 'CONDITION', value: ls.condition });
    appendExtraEntries(entries, ls.extras);
    sections.push({ name: `LIGHT_SERIES_${ls.sectionSuffix ?? '...'}`, entries });
  }

  for (const adj of cfg.materialAdjustments) {
    const entries: IniEntry[] = [];
    if (adj.materials !== undefined) entries.push({ key: 'MATERIALS', value: adj.materials });
    if (adj.meshes !== undefined) entries.push({ key: 'MESHES', value: adj.meshes });
    if (adj.condition !== undefined) entries.push({ key: 'CONDITION', value: adj.condition });
    appendExtraEntries(entries, adj.properties);
    sections.push({ name: `MATERIAL_ADJUSTMENT_${adj.sectionSuffix ?? '...'}`, entries });
  }

  for (const sr of cfg.shaderReplacements) {
    const entries: IniEntry[] = [];
    if (sr.materials !== undefined) entries.push({ key: 'MATERIALS', value: sr.materials });
    if (sr.meshes !== undefined) entries.push({ key: 'MESHES', value: sr.meshes });
    if (sr.shader !== undefined) entries.push({ key: 'SHADER', value: sr.shader });
    appendExtraEntries(entries, sr.props);
    appendExtraEntries(entries, sr.resources);
    appendExtraEntries(entries, sr.extras);
    sections.push({ name: `SHADER_REPLACEMENT_${sr.sectionSuffix ?? '...'}`, entries });
  }

  for (const mr of cfg.modelReplacements) {
    const entries: IniEntry[] = [];
    if (mr.file !== undefined) entries.push({ key: 'FILE', value: mr.file });
    if (mr.hide && mr.hide.length > 0) entries.push({ key: 'HIDE', value: mr.hide.join(', ') });
    if (mr.insert !== undefined) entries.push({ key: 'INSERT', value: mr.insert });
    if (mr.insertAfter !== undefined) entries.push({ key: 'INSERT_AFTER', value: mr.insertAfter });
    appendExtraEntries(entries, mr.extras);
    sections.push({ name: `MODEL_REPLACEMENT_${mr.sectionSuffix ?? '...'}`, entries });
  }

  for (const sec of cfg.extraSections) {
    sections.push({
      name: sec.name,
      entries: sec.entries.map((e) => ({ ...e })),
    });
  }

  return serializeIni({ rootEntries: [], sections });
}
