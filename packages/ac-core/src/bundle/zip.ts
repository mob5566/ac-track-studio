import { strFromU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { PackZipOptions, TrackBundle } from '../types/index.js';
import { parseModelsIni } from '../configs/models-ini.js';
import { normalizeRelPath } from './track-bundle.js';

const KNOWN_TRACK_SUBDIRS = new Set(['data', 'ai', 'ui', 'extension', 'skins', 'sfx']);
const STORE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const JUNK_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

function isJunkZipEntry(normPath: string): boolean {
  const parts = normPath.split('/');
  for (const seg of parts) {
    if (seg === '__MACOSX') return true;
  }
  const base = parts[parts.length - 1] ?? '';
  const lowerBase = base.toLowerCase();
  if (JUNK_BASENAMES.has(lowerBase) || base.startsWith('._')) {
    return true;
  }
  return false;
}

function getFileExtension(path: string): string {
  const dot = path.lastIndexOf('.');
  if (dot < 0) return '';
  return path.slice(dot).toLowerCase();
}

/**
 * Packs a TrackBundle into a Content Manager-ready `.zip` archive.
 * Guarantees flat `<trackId>/<relPath>` layout when `includeRootFolder: true` (default)
 * and NEVER emits accidental double-nested `<trackId>/<trackId>/...` paths.
 */
export function packTrackZip(bundle: TrackBundle, options?: PackZipOptions): Uint8Array {
  const includeRootFolder = options?.includeRootFolder ?? true;
  const level = options?.compressionLevel ?? 6;
  const rawTrackId = bundle.trackId.trim();
  if (
    rawTrackId === '.' ||
    rawTrackId.includes('..') ||
    rawTrackId.includes('/') ||
    rawTrackId.includes('\\') ||
    rawTrackId.includes('\0')
  ) {
    throw new Error(
      `Invalid trackId "${bundle.trackId}" for ZIP export: path separators and ".." are not allowed`
    );
  }
  const rootPrefix = rawTrackId;

  const preserveSingleRootPrefix =
    rootPrefix.length > 0 &&
    (bundle.layoutId?.trim().toLowerCase() === rootPrefix.toLowerCase() ||
      KNOWN_TRACK_SUBDIRS.has(rootPrefix.toLowerCase()) ||
      Array.from(bundle.files.keys()).some(
        (k) => normalizeRelPath(k).toLowerCase() === `models_${rootPrefix.toLowerCase()}.ini`
      ));

  const normalizedEntries: [string, Uint8Array][] = [];
  for (const [rawRel, data] of bundle.files.entries()) {
    let rel = normalizeRelPath(rawRel);
    if (rel.length === 0) continue;

    // Anti-nesting guard: strip accidental leading "<trackId>/" prefixes case-insensitively before emitting,
    // while preserving a valid single "<trackId>/" subdirectory when a layout matches trackId or trackId
    // collides with a standard AC track directory (data/ui/ai/extension/skins/sfx).
    if (rootPrefix.length > 0) {
      const prefixLower = `${rootPrefix.toLowerCase()}/`;
      if (preserveSingleRootPrefix) {
        const doublePrefixLower = `${prefixLower}${prefixLower}`;
        while (rel.toLowerCase().startsWith(doublePrefixLower)) {
          rel = rel.slice(prefixLower.length);
        }
      } else {
        while (rel.toLowerCase().startsWith(prefixLower)) {
          rel = rel.slice(prefixLower.length);
        }
      }
    }
    if (rel.length === 0) continue;

    const finalPath =
      includeRootFolder && rootPrefix.length > 0 ? `${rootPrefix}/${rel}` : rel;
    normalizedEntries.push([finalPath, data]);
  }

  // Deterministic lexicographic ordering
  normalizedEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const zipInput: Zippable = {};
  for (const [entryPath, data] of normalizedEntries) {
    const ext = getFileExtension(entryPath);
    const entryLevel = STORE_EXTENSIONS.has(ext) ? 0 : level;
    zipInput[entryPath] = [data, { level: entryLevel }];
  }

  return zipSync(zipInput);
}

function getSingleTopDir(paths: string[]): string | null {
  if (paths.length === 0) return null;
  let shared: string | null = null;
  for (const p of paths) {
    const slash = p.indexOf('/');
    if (slash <= 0) return null;
    const top = p.slice(0, slash);
    if (shared === null) {
      shared = top;
    } else if (shared !== top) {
      return null;
    }
  }
  return shared;
}

function looksLikeTrackRootEntries(paths: string[], candidateDir: string): boolean {
  const lowerDir = candidateDir.toLowerCase();
  for (const p of paths) {
    const lower = p.toLowerCase();
    if (
      lower.startsWith('data/') ||
      lower.startsWith('ui/') ||
      lower.startsWith('ai/') ||
      lower === 'models.ini' ||
      lower.startsWith('models_') ||
      lower === `${lowerDir}.kn5`
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Unpacks a TrackBundle from a `.zip` archive, handling all 4 real-world AC archive layouts:
 * 1. Full install archive: `[prefix/]content/tracks/<trackId>/...`
 * 2. Flat CM archive: `<trackId>/...`
 * 3. Double-nested archive: `<trackId>/<trackId>/...`
 * 4. Root-less archive: `<trackId>.kn5`, `data/...`, `ui/...`
 *
 * Strips macOS/Windows junk files and strictly rejects `..` Zip Slip traversal.
 */
export function unpackTrackZip(bytes: Uint8Array): TrackBundle {
  let rawEntries: Record<string, Uint8Array>;
  try {
    rawEntries = unzipSync(bytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid track ZIP archive: ${msg}`);
  }

  const cleaned: [string, Uint8Array][] = [];
  for (const [rawKey, data] of Object.entries(rawEntries)) {
    const slashNorm = rawKey.replace(/\\/g, '/').trim();
    if (slashNorm.endsWith('/')) {
      continue; // Directory entry
    }
    // Check traversal BEFORE filtering junk so malicious entries cannot slip through
    const norm = normalizeRelPath(slashNorm);
    if (norm.length === 0) continue;
    if (isJunkZipEntry(norm)) continue;
    cleaned.push([norm, data]);
  }

  if (cleaned.length === 0) {
    throw new Error('Track ZIP archive contains no files');
  }

  let trackId: string | null = null;
  let working = cleaned;

  // Case A: Full AC install path `[prefix/]content/tracks/<trackId>/...`
  const contentTracksRe = /(?:^|\/)content\/tracks\/([^/]+)\/(.+)$/i;
  const matchedFull = working
    .map(([p, d]) => ({ match: contentTracksRe.exec(p), data: d }))
    .filter((item): item is { match: RegExpExecArray; data: Uint8Array } => item.match !== null);

  if (matchedFull.length > 0) {
    trackId = matchedFull[0]!.match[1]!;
    const targetLower = trackId.toLowerCase();
    working = matchedFull
      .filter((item) => item.match[1]!.toLowerCase() === targetLower)
      .map((item) => [item.match[2]!, item.data]);
  } else {
    // Case B: Flat `<trackId>/...` or accidental double-nested `<trackId>/<trackId>/...`
    const top0 = getSingleTopDir(working.map(([p]) => p));
    if (top0) {
      const stripped0: [string, Uint8Array][] = working.map(([p, d]) => [
        p.slice(top0.length + 1),
        d,
      ]);
      const stripped0Paths = stripped0.map(([p]) => p);
      const shouldUnwrapTop0 =
        !KNOWN_TRACK_SUBDIRS.has(top0.toLowerCase()) ||
        looksLikeTrackRootEntries(stripped0Paths, top0);

      if (shouldUnwrapTop0) {
        trackId = top0;
        working = stripped0;

        // Double-nesting repair check
        const top1 = getSingleTopDir(working.map(([p]) => p));
        if (top1) {
          const stripped1Paths = working.map(([p]) => p.slice(top1.length + 1));
          const shouldUnwrapTop1 = !KNOWN_TRACK_SUBDIRS.has(top1.toLowerCase())
            ? top1.toLowerCase() === top0.toLowerCase() ||
              looksLikeTrackRootEntries(stripped1Paths, top1)
            : looksLikeTrackRootEntries(stripped1Paths, top1);
          if (shouldUnwrapTop1) {
            trackId = top1;
            working = working.map(([p, d]) => [p.slice(top1.length + 1), d]);
          }
        }
      }
    }
  }

  const files = new Map<string, Uint8Array>();
  for (const [rel, data] of working) {
    const normRel = normalizeRelPath(rel);
    if (normRel.length > 0) {
      files.set(normRel, data);
    }
  }

  // Case C: Root-less archive trackId inference
  if (!trackId) {
    const modelsEntry = Array.from(files.entries()).find(
      ([k]) => k.toLowerCase() === 'models.ini'
    );
    const modelsBytes = modelsEntry?.[1];
    if (modelsBytes) {
      try {
        const models = parseModelsIni(strFromU8(modelsBytes));
        const firstFile = models.models[0]?.file;
        if (firstFile && firstFile.toLowerCase().endsWith('.kn5')) {
          const inferred = firstFile.slice(0, -4).replace(/^.*[/\\]/, '').trim();
          if (
            inferred.length > 0 &&
            inferred !== '.' &&
            !inferred.includes('..') &&
            !inferred.includes('\0')
          ) {
            trackId = inferred;
          }
        }
      } catch {
        // Ignore parse failure during inference
      }
    }
    if (!trackId) {
      const rootKn5s = Array.from(files.keys()).filter(
        (k) => !k.includes('/') && k.toLowerCase().endsWith('.kn5')
      );
      if (rootKn5s.length > 0) {
        trackId = rootKn5s[0]!.slice(0, -4);
      } else {
        trackId = 'imported_track';
      }
    }
  }

  // Multi-layout auto-detection when no root data/ directory exists
  const hasRootData = Array.from(files.keys()).some((k) => k.toLowerCase().startsWith('data/'));
  let layoutId: string | undefined;
  if (!hasRootData) {
    const layoutModels = Array.from(files.keys())
      .map((k) => /^models_([^/]+)\.ini$/i.exec(k))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => m[1]!);
    if (layoutModels.length === 1) {
      layoutId = layoutModels[0]!;
    }
  }

  return {
    trackId,
    ...(layoutId ? { layoutId } : {}),
    files,
  };
}
