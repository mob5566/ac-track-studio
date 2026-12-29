import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type {
  ActrackSerializeOptions,
  CustomTextureAsset,
  TrackProject,
} from '../types/index.js';
import { decodeBase64, encodeBase64 } from './base64.js';

interface SerializedTextureJson {
  filename: string;
  slot: CustomTextureAsset['slot'];
  mimeType: CustomTextureAsset['mimeType'];
  dataBase64?: string;
  assetPath?: string;
}

interface SerializedProjectJson extends Omit<TrackProject, 'customTextures'> {
  customTextures?: Record<string, SerializedTextureJson>;
}

const FORBIDDEN_TEXTURE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isZipSignature(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function validateCustomTextureEntry(
  key: string,
  meta: unknown
): asserts meta is SerializedTextureJson {
  if (FORBIDDEN_TEXTURE_KEYS.has(key)) {
    throw new Error(`Invalid texture key "${key}"`);
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error(`Invalid custom texture entry for key "${key}": expected object`);
  }
}

function validateProjectObject(obj: unknown): TrackProject {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Invalid .actrack project: expected JSON object');
  }
  const rec = obj as Record<string, unknown>;
  if (rec['schemaVersion'] !== 1) {
    throw new Error(`Unsupported .actrack schemaVersion: ${String(rec['schemaVersion'])}`);
  }
  if (typeof rec['id'] !== 'string' || rec['id'].trim().length === 0) {
    throw new Error('Invalid .actrack project: missing string "id"');
  }
  const mainSpline = rec['mainSpline'] as Record<string, unknown> | undefined;
  if (!mainSpline || typeof mainSpline !== 'object' || !Array.isArray(mainSpline['nodes'])) {
    throw new Error('Invalid .actrack project: missing "mainSpline.nodes" array');
  }
  return obj as TrackProject;
}

/**
 * Serializes a TrackProject into `.actrack.json` (UTF-8 JSON) or `.actrack.zip`
 * (ZIP archive with `project.json` + `assets/*` binary custom textures).
 * Default `format: 'auto'` uses ZIP whenever binary `customTextures` are present, else JSON.
 */
export function serializeActrackProject(
  project: TrackProject,
  options?: ActrackSerializeOptions
): Uint8Array {
  const format = options?.format ?? 'auto';
  const texEntries = project.customTextures ? Object.entries(project.customTextures) : [];
  const hasBinaryTextures = texEntries.length > 0;
  const useZip = format === 'zip' || (format === 'auto' && hasBinaryTextures);

  if (useZip) {
    const serializedTextures: Record<string, SerializedTextureJson> = {};
    const zipInput: Zippable = {};
    const usedAssetPaths = new Set<string>();

    for (const [key, asset] of texEntries) {
      const rawBase = asset.filename.replace(/\\/g, '/').replace(/^.*\//, '').trim();
      const sanitizedKey = key.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '') || 'tex';
      let safeName = rawBase;
      if (
        safeName.length === 0 ||
        safeName === '.' ||
        safeName === '..' ||
        safeName.includes('..') ||
        safeName.includes('\0')
      ) {
        safeName = `${sanitizedKey}.bin`;
      }

      const dotIdx = safeName.lastIndexOf('.');
      const stem = dotIdx > 0 ? safeName.slice(0, dotIdx) : safeName;
      const ext = dotIdx > 0 ? safeName.slice(dotIdx) : '';

      let assetPath = `assets/${safeName}`;
      let suffix = 1;
      while (usedAssetPaths.has(assetPath.toLowerCase())) {
        assetPath = `assets/${stem}_${suffix}${ext}`;
        suffix++;
      }
      usedAssetPaths.add(assetPath.toLowerCase());

      serializedTextures[key] = {
        filename: asset.filename,
        slot: asset.slot,
        mimeType: asset.mimeType,
        assetPath,
      };
      zipInput[assetPath] = [asset.data, { level: 0 }];
    }

    const { customTextures: _omit, ...rest } = project;
    const jsonPayload: SerializedProjectJson = {
      ...rest,
      ...(hasBinaryTextures ? { customTextures: serializedTextures } : {}),
    };
    zipInput['project.json'] = [strToU8(`${JSON.stringify(jsonPayload, null, 2)}\n`), { level: 6 }];
    return zipSync(zipInput);
  }

  // JSON format (encode any customTextures as pure-TS Base64)
  const serializedTextures: Record<string, SerializedTextureJson> = {};
  for (const [key, asset] of texEntries) {
    serializedTextures[key] = {
      filename: asset.filename,
      slot: asset.slot,
      mimeType: asset.mimeType,
      dataBase64: encodeBase64(asset.data),
    };
  }

  const { customTextures: _omit, ...rest } = project;
  const jsonPayload: SerializedProjectJson = {
    ...rest,
    ...(hasBinaryTextures ? { customTextures: serializedTextures } : {}),
  };

  return strToU8(`${JSON.stringify(jsonPayload, null, 2)}\n`);
}

/**
 * Auto-detects and parses both `.actrack.json` and `.actrack.zip` project files.
 */
export function parseActrackProject(bytes: Uint8Array): TrackProject {
  if (bytes.byteLength === 0) {
    throw new Error('Empty .actrack project buffer');
  }

  if (isZipSignature(bytes)) {
    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = unzipSync(bytes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid .actrack.zip archive: ${msg}`);
    }

    const projectJsonBytes = Object.prototype.hasOwnProperty.call(unzipped, 'project.json')
      ? unzipped['project.json']
      : undefined;
    if (!projectJsonBytes) {
      throw new Error('Invalid .actrack.zip archive: missing project.json');
    }

    let rawJsonText = strFromU8(projectJsonBytes);
    if (rawJsonText.startsWith('\uFEFF')) rawJsonText = rawJsonText.slice(1);
    let parsed: SerializedProjectJson;
    try {
      parsed = JSON.parse(rawJsonText) as SerializedProjectJson;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid .actrack.zip project.json: ${msg}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid .actrack project: expected JSON object');
    }

    const hydratedTextures: Record<string, CustomTextureAsset> = {};
    if (parsed.customTextures !== undefined) {
      if (
        parsed.customTextures === null ||
        typeof parsed.customTextures !== 'object' ||
        Array.isArray(parsed.customTextures)
      ) {
        throw new Error('Invalid .actrack project: "customTextures" must be an object');
      }
      for (const [key, rawMeta] of Object.entries(parsed.customTextures)) {
        validateCustomTextureEntry(key, rawMeta);
        const meta = rawMeta;
        let data: Uint8Array;
        if (
          typeof meta.assetPath === 'string' &&
          meta.assetPath.length > 0 &&
          Object.prototype.hasOwnProperty.call(unzipped, meta.assetPath) &&
          unzipped[meta.assetPath]
        ) {
          data = new Uint8Array(unzipped[meta.assetPath]!);
        } else if (typeof meta.dataBase64 === 'string') {
          data = decodeBase64(meta.dataBase64);
        } else {
          throw new Error(`Missing texture asset "${meta.assetPath ?? key}" in .actrack.zip`);
        }
        hydratedTextures[key] = {
          filename: meta.filename,
          slot: meta.slot,
          mimeType: meta.mimeType,
          data,
        };
      }
    }

    const { customTextures: _omit, ...rest } = parsed;
    const project: unknown = {
      ...rest,
      ...(Object.keys(hydratedTextures).length > 0 ? { customTextures: hydratedTextures } : {}),
    };
    return validateProjectObject(project);
  }

  // Plain UTF-8 JSON (.actrack.json)
  let rawText = strFromU8(bytes);
  if (rawText.startsWith('\uFEFF')) rawText = rawText.slice(1);

  let parsed: SerializedProjectJson;
  try {
    parsed = JSON.parse(rawText) as SerializedProjectJson;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid .actrack.json payload: ${msg}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid .actrack project: expected JSON object');
  }

  const hydratedTextures: Record<string, CustomTextureAsset> = {};
  if (parsed.customTextures !== undefined) {
    if (
      parsed.customTextures === null ||
      typeof parsed.customTextures !== 'object' ||
      Array.isArray(parsed.customTextures)
    ) {
      throw new Error('Invalid .actrack project: "customTextures" must be an object');
    }
    for (const [key, rawMeta] of Object.entries(parsed.customTextures)) {
      validateCustomTextureEntry(key, rawMeta);
      const meta = rawMeta;
      const data =
        typeof meta.dataBase64 === 'string' ? decodeBase64(meta.dataBase64) : new Uint8Array(0);
      hydratedTextures[key] = {
        filename: meta.filename,
        slot: meta.slot,
        mimeType: meta.mimeType,
        data,
      };
    }
  }

  const { customTextures: _omit, ...rest } = parsed;
  const project: unknown = {
    ...rest,
    ...(Object.keys(hydratedTextures).length > 0 ? { customTextures: hydratedTextures } : {}),
  };
  return validateProjectObject(project);
}
