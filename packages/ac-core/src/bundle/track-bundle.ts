import { strFromU8, strToU8 } from 'fflate';
import type { LayoutPaths, TrackBundle } from '../types/index.js';

/**
 * Normalizes a relative track bundle path to forward slashes, rejecting path traversal (`..`).
 */
export function normalizeRelPath(rawPath: string): string {
  let p = rawPath.replace(/\\/g, '/').trim();
  while (p.startsWith('./')) {
    p = p.slice(2);
  }
  while (p.startsWith('/')) {
    p = p.slice(1);
  }
  p = p.replace(/\/+/g, '/');
  if (p.endsWith('/')) {
    p = p.slice(0, -1);
  }
  if (p.length === 0) {
    return '';
  }

  const segments = p.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`Invalid path traversal segment in "${rawPath}"`);
    }
  }
  return segments.filter((s) => s !== '.' && s.length > 0).join('/');
}

/**
 * Creates a deep-cloned TrackBundle with independent file buffers.
 */
export function cloneTrackBundle(bundle: TrackBundle): TrackBundle {
  const files = new Map<string, Uint8Array>();
  for (const [k, v] of bundle.files.entries()) {
    files.set(k, new Uint8Array(v));
  }
  return {
    trackId: bundle.trackId,
    ...(bundle.layoutId !== undefined ? { layoutId: bundle.layoutId } : {}),
    files,
  };
}

/**
 * Resolves single-layout vs multi-layout AC track directory paths.
 */
export function resolveLayoutPaths(bundle: TrackBundle): LayoutPaths {
  if (bundle.layoutId && bundle.layoutId.trim().length > 0) {
    const layout = bundle.layoutId.trim();
    return {
      dataDir: `${layout}/data`,
      aiDir: `${layout}/ai`,
      uiDir: `ui/${layout}`,
      mapPath: `${layout}/map.png`,
      modelsIniPath: `models_${layout}.ini`,
    };
  }
  return {
    dataDir: 'data',
    aiDir: 'ai',
    uiDir: 'ui',
    mapPath: 'map.png',
    modelsIniPath: 'models.ini',
  };
}

export function getBundleTextFile(bundle: TrackBundle, relPath: string): string | undefined {
  const found = findBundleFileCaseInsensitive(bundle, relPath);
  if (!found) return undefined;
  return strFromU8(found.data);
}

export function setBundleTextFile(bundle: TrackBundle, relPath: string, text: string): void {
  const norm = normalizeRelPath(relPath);
  const bytes = strToU8(text);
  const lower = norm.toLowerCase();

  let targetKey = norm;
  const toDelete: string[] = [];
  if (bundle.files.has(norm)) {
    for (const key of bundle.files.keys()) {
      if (key !== norm && key.toLowerCase() === lower) {
        toDelete.push(key);
      }
    }
  } else {
    let matchedExisting = false;
    for (const key of bundle.files.keys()) {
      if (key.toLowerCase() === lower) {
        if (!matchedExisting) {
          targetKey = key;
          matchedExisting = true;
        } else {
          toDelete.push(key);
        }
      }
    }
  }
  for (const key of toDelete) {
    bundle.files.delete(key);
  }
  bundle.files.set(targetKey, bytes);
}

export function findBundleFileCaseInsensitive(
  bundle: TrackBundle,
  targetPath: string
): { exactMatch: boolean; actualPath: string; data: Uint8Array } | undefined {
  let norm: string;
  try {
    norm = normalizeRelPath(targetPath);
  } catch {
    return undefined;
  }
  const exact = bundle.files.get(norm);
  if (exact) {
    return { exactMatch: true, actualPath: norm, data: exact };
  }
  const lower = norm.toLowerCase();
  for (const [key, data] of bundle.files.entries()) {
    if (key.toLowerCase() === lower) {
      return { exactMatch: false, actualPath: key, data };
    }
  }
  return undefined;
}
