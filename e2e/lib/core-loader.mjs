import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CORE_DIST_ENTRY, CORE_DIST_ENTRY_MJS } from './constants.mjs';

export class CoreBuildMissingError extends Error {
  constructor(message, { attemptedPaths = [], cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CoreBuildMissingError';
    this.code = 'CORE_BUILD_MISSING';
    this.attemptedPaths = attemptedPaths;
  }
}

export class CoreContractError extends Error {
  constructor(message, { missingExports = [], cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CoreContractError';
    this.code = 'CORE_CONTRACT_ERROR';
    this.missingExports = missingExports;
  }
}

export const CORE_M1_EXPORTS = Object.freeze([
  'parseKn5',
  'writeKn5',
  'sanitizeKn5Scene',
  'decodeDds',
  'encodeDds',
  'encodePng',
  'decodePng',
  'parseAiSpline',
  'writeAiSpline',
  'parseSurfacesIni',
  'serializeSurfacesIni',
  'parseModelsIni',
  'serializeModelsIni',
  'parseMapIni',
  'serializeMapIni',
  'parseUiTrackJson',
  'serializeUiTrackJson',
  'parseLightingIni',
  'serializeLightingIni',
  'parseCamerasIni',
  'serializeCamerasIni',
  'parseDrsZonesIni',
  'serializeDrsZonesIni',
  'parseSectionsIni',
  'serializeSectionsIni',
  'parseAiHintsIni',
  'serializeAiHintsIni',
  'parseExtConfigIni',
  'serializeExtConfigIni',
  'exportKn5ToGlb',
  'validateTrackBundle',
  'applyValidationAutoFix',
  'packTrackZip',
  'unpackTrackZip',
  'serializeActrackProject',
  'parseActrackProject',
]);

export const CORE_M2_EXPORTS = Object.freeze([
  'sampleTrackSpline',
  'compileTrackProject',
  'compileOverlayKn5',
  'generateStarterTextures',
  'renderTrackMinimap',
  'STARTER_TEMPLATES',
  'createStarterTemplate',
]);

export const CORE_ALL_EXPORTS = Object.freeze([...CORE_M1_EXPORTS, ...CORE_M2_EXPORTS]);

let cachedDefaultCore = null;
let reloadNonce = 0;

async function isReadableFile(filePath) {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) return false;
    await fs.access(filePath, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Dynamically imports built @ac-studio/core entrypoint (packages/ac-core/dist/index.js
 * or index.mjs fallback). Rejects loudly with CoreBuildMissingError if absent.
 */
export async function loadCore({ coreEntryPath, nocache = false } = {}) {
  const isCustomPath = coreEntryPath !== undefined && coreEntryPath !== null;

  if (!isCustomPath && !nocache && cachedDefaultCore !== null) {
    return cachedDefaultCore;
  }

  const candidates = isCustomPath
    ? [path.resolve(String(coreEntryPath))]
    : [CORE_DIST_ENTRY, CORE_DIST_ENTRY_MJS];

  let resolvedPath = null;
  for (const candidate of candidates) {
    if (await isReadableFile(candidate)) {
      resolvedPath = candidate;
      break;
    }
  }

  if (!resolvedPath) {
    throw new CoreBuildMissingError(
      `@ac-studio/core built output not found (checked: ${candidates.join(', ')}). Run 'pnpm -r build' before executing E2E tests.`,
      { attemptedPaths: candidates }
    );
  }

  let importUrl = pathToFileURL(resolvedPath).href;
  if (nocache) {
    importUrl += `?nocache=${Date.now()}_${++reloadNonce}`;
  }

  let mod;
  try {
    mod = await import(importUrl);
  } catch (err) {
    throw new CoreContractError(
      `Failed to import @ac-studio/core from ${resolvedPath}: ${err.message}`,
      { cause: err }
    );
  }

  if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) {
    throw new CoreContractError(`@ac-studio/core module at ${resolvedPath} exported a non-object`);
  }

  // Unwrap CJS default-only interop if applicable.
  const keys = Object.keys(mod);
  const nonMetaKeys = keys.filter((k) => k !== 'default' && k !== '__esModule');
  const resolved =
    nonMetaKeys.length === 0 &&
    mod.default !== null &&
    typeof mod.default === 'object'
      ? mod.default
      : mod;

  if (Object.keys(resolved).length === 0) {
    throw new CoreContractError(`@ac-studio/core module at ${resolvedPath} has 0 exports`);
  }

  if (!isCustomPath) {
    cachedDefaultCore = resolved;
  }
  return resolved;
}

/**
 * Verifies every contracted export name exists on `core` (not undefined).
 */
export function requireCoreExports(core, names) {
  if (!core || (typeof core !== 'object' && typeof core !== 'function')) {
    throw new CoreContractError('requireCoreExports() received invalid core module');
  }
  if (!Array.isArray(names)) {
    throw new TypeError('requireCoreExports(core, names) requires names to be an array');
  }

  const missing = names.filter((name) => !(name in core) || core[name] === undefined);
  if (missing.length > 0) {
    throw new CoreContractError(
      `@ac-studio/core is missing required public exports: ${missing.join(', ')}`,
      { missingExports: missing }
    );
  }
  return core;
}
