import {
  normalizeRelPath,
  parseModelsIni,
  type TrackBundle,
} from '@ac-studio/core';

export interface StudioFileSystemWritableFileStream {
  write(data: Uint8Array | ArrayBuffer | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface StudioFileSystemFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<StudioFileSystemWritableFileStream>;
}

export interface StudioFileSystemDirectoryHandle {
  kind: 'directory';
  name: string;
  entries?: () => AsyncIterableIterator<[string, StudioFileSystemHandle]>;
  values?: () => AsyncIterableIterator<StudioFileSystemHandle>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<StudioFileSystemDirectoryHandle>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<StudioFileSystemFileHandle>;
}

export type StudioFileSystemHandle =
  | StudioFileSystemFileHandle
  | StudioFileSystemDirectoryHandle;

export interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
    id?: string;
  }) => Promise<StudioFileSystemDirectoryHandle>;
}

const IGNORED_NAMES = new Set(['__MACOSX', '.git', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

function isIgnoredEntry(name: string): boolean {
  return !name || IGNORED_NAMES.has(name) || name.startsWith('._');
}

export function isDirectoryPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithDirectoryPicker).showDirectoryPicker === 'function'
  );
}

export function sanitizeTrackIdFromName(raw: string, fallback = 'imported_track'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.kn5$/i, '')
    .replace(/\.zip$/i, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

async function iterateDirectoryEntries(
  dirHandle: StudioFileSystemDirectoryHandle,
): Promise<Array<[string, StudioFileSystemHandle]>> {
  const results: Array<[string, StudioFileSystemHandle]> = [];
  if (typeof dirHandle.entries === 'function') {
    for await (const [name, handle] of dirHandle.entries()) {
      results.push([name, handle]);
    }
    return results;
  }
  if (typeof dirHandle.values === 'function') {
    for await (const handle of dirHandle.values()) {
      results.push([handle.name, handle]);
    }
    return results;
  }
  throw new Error('Directory handle does not support entries() or values() iteration.');
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Failed to read file bytes'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('File read error'));
    reader.readAsArrayBuffer(file);
  });
}

async function walkDirectory(
  dirHandle: StudioFileSystemDirectoryHandle,
  prefix: string,
  files: Map<string, Uint8Array>,
): Promise<void> {
  const entries = await iterateDirectoryEntries(dirHandle);
  for (const [entryName, handle] of entries) {
    if (isIgnoredEntry(entryName)) continue;
    const relRaw = prefix ? `${prefix}/${entryName}` : entryName;
    if (handle.kind === 'directory') {
      await walkDirectory(handle, relRaw, files);
    } else if (handle.kind === 'file') {
      const normalized = normalizeRelPath(relRaw);
      const file = await handle.getFile();
      const bytes = await readFileBytes(file);
      files.set(normalized, bytes);
    }
  }
}

function inferTrackIdFromFiles(dirName: string, files: Map<string, Uint8Array>): string {
  const fromDir = sanitizeTrackIdFromName(dirName, '');
  if (fromDir) return fromDir;

  const modelsBytes = files.get('models.ini');
  if (modelsBytes) {
    try {
      const text = new TextDecoder('utf-8').decode(modelsBytes);
      const parsed = parseModelsIni(text);
      const firstFile = parsed.models[0]?.file;
      if (firstFile) {
        return sanitizeTrackIdFromName(firstFile);
      }
    } catch {
      // fall through
    }
  }

  for (const relPath of files.keys()) {
    if (!relPath.includes('/') && relPath.toLowerCase().endsWith('.kn5')) {
      return sanitizeTrackIdFromName(relPath);
    }
  }
  return 'imported_track';
}

export async function readDirectoryToTrackBundle(
  dirHandle: StudioFileSystemDirectoryHandle,
): Promise<TrackBundle> {
  const files = new Map<string, Uint8Array>();
  await walkDirectory(dirHandle, '', files);
  const trackId = inferTrackIdFromFiles(dirHandle.name || '', files);
  return { trackId, files };
}

export async function writeTrackBundleToDirectory(
  dirHandle: StudioFileSystemDirectoryHandle,
  bundle: TrackBundle,
): Promise<number> {
  let written = 0;
  const sortedEntries = Array.from(bundle.files.entries()).sort(([a], [b]) => a.localeCompare(b));

  for (const [rawRel, bytes] of sortedEntries) {
    const rel = normalizeRelPath(rawRel);
    const segments = rel.split('/').filter((s) => s.length > 0);
    if (segments.length === 0) continue;

    let currentDir = dirHandle;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const dirSegment = segments[i]!;
      currentDir = await currentDir.getDirectoryHandle(dirSegment, { create: true });
    }

    const filename = segments[segments.length - 1]!;
    const fileHandle = await currentDir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    let writeSucceeded = false;
    try {
      await writable.write(new Uint8Array(bytes));
      writeSucceeded = true;
    } catch (err) {
      if (typeof writable.abort === 'function') {
        try {
          await writable.abort(err);
        } catch {
          // ignore abort failure so original write error propagates
        }
      }
      throw err;
    } finally {
      if (writeSucceeded) {
        await writable.close();
      }
    }
    written += 1;
  }

  return written;
}

export type FolderIoResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'cancelled' }
  | { status: 'unsupported'; error: string }
  | { status: 'error'; error: string };

function isAbortError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const maybeName = (err as { name?: unknown }).name;
  if (typeof maybeName === 'string' && maybeName === 'AbortError') {
    return true;
  }
  const maybeMessage = (err as { message?: unknown }).message;
  if (typeof maybeMessage === 'string' && maybeMessage.toLowerCase().includes('aborted')) {
    return true;
  }
  return false;
}

export async function pickAndReadTrackFolder(): Promise<FolderIoResult<TrackBundle>> {
  if (!isDirectoryPickerSupported()) {
    return {
      status: 'unsupported',
      error: 'File System Access API (showDirectoryPicker) is not supported in this browser. Use Import .zip instead.',
    };
  }

  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker!;
  try {
    let dirHandle: StudioFileSystemDirectoryHandle;
    try {
      dirHandle = await picker({ mode: 'read' });
    } catch (err) {
      if (isAbortError(err)) return { status: 'cancelled' };
      dirHandle = await picker();
    }
    const bundle = await readDirectoryToTrackBundle(dirHandle);
    return { status: 'ok', value: bundle };
  } catch (err) {
    if (isAbortError(err)) {
      return { status: 'cancelled' };
    }
    return {
      status: 'error',
      error: err instanceof Error ? err.message : 'Failed to import track folder.',
    };
  }
}

export async function pickAndWriteTrackFolder(
  bundle: TrackBundle,
): Promise<FolderIoResult<{ fileCount: number; folderName: string }>> {
  if (!isDirectoryPickerSupported()) {
    return {
      status: 'unsupported',
      error: 'File System Access API (showDirectoryPicker) is not supported in this browser. Use Export CM .zip instead.',
    };
  }

  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker!;
  try {
    let dirHandle: StudioFileSystemDirectoryHandle;
    try {
      dirHandle = await picker({ mode: 'readwrite' });
    } catch (err) {
      if (isAbortError(err)) return { status: 'cancelled' };
      dirHandle = await picker();
    }
    const fileCount = await writeTrackBundleToDirectory(dirHandle, bundle);
    return {
      status: 'ok',
      value: { fileCount, folderName: dirHandle.name || bundle.trackId },
    };
  } catch (err) {
    if (isAbortError(err)) {
      return { status: 'cancelled' };
    }
    return {
      status: 'error',
      error: err instanceof Error ? err.message : 'Failed to export track folder.',
    };
  }
}
