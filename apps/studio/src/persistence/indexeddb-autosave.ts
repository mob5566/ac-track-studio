import { useEffect, useRef } from 'react';
import {
  parseActrackProject,
  serializeActrackProject,
  type TrackProject,
} from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import { sanitizeTrackProject } from '../store/validation';

export const AUTOSAVE_DB_NAME = 'ac_track_studio_db';
export const AUTOSAVE_DB_VERSION = 1;
export const AUTOSAVE_STORE_NAME = 'projects';
export const AUTOSAVE_RECORD_KEY = 'autosave_latest';

interface AutosaveRecord {
  id: string;
  projectId?: string;
  projectName?: string;
  savedAt: string;
  payload: string | Uint8Array | ArrayBuffer;
}

function getIndexedDbFactory(): IDBFactory | null {
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  return indexedDB;
}

export function openStudioDb(dbName = AUTOSAVE_DB_NAME): Promise<IDBDatabase> {
  const idb = getIndexedDbFactory();
  if (!idb) {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment'));
  }

  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(dbName, AUTOSAVE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(AUTOSAVE_STORE_NAME)) {
        db.createObjectStore(AUTOSAVE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB open request was blocked'));
  });
}

/**
 * Persists the current TrackProject into real browser IndexedDB.
 * Resolves EXCLUSIVELY inside `tx.oncomplete` so callers can safely transition
 * autosave status to "Saved" only after durable transaction commit.
 */
export async function saveAutosaveProject(
  project: TrackProject,
  dbName = AUTOSAVE_DB_NAME,
): Promise<void> {
  const rawBytes = serializeActrackProject(project);
  const isZipPayload =
    rawBytes.byteLength >= 2 && rawBytes[0] === 0x50 && rawBytes[1] === 0x4b;
  const payload: string | Uint8Array = isZipPayload
    ? rawBytes
    : new TextDecoder('utf-8').decode(rawBytes);
  const projectName = project.uiMeta?.name?.trim() ? project.uiMeta.name : project.name;
  const db = await openStudioDb(dbName);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUTOSAVE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(AUTOSAVE_STORE_NAME);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write transaction aborted'));

      const record: AutosaveRecord = {
        id: AUTOSAVE_RECORD_KEY,
        projectId: project.id,
        projectName,
        savedAt: new Date().toISOString(),
        payload,
      };
      store.put(record, AUTOSAVE_RECORD_KEY);
    });
  } finally {
    db.close();
  }
}

export async function clearAutosaveProject(dbName = AUTOSAVE_DB_NAME): Promise<void> {
  const idb = getIndexedDbFactory();
  if (!idb) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openStudioDb(dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(AUTOSAVE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(AUTOSAVE_STORE_NAME);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear autosave'));
      tx.onabort = () => reject(tx.error ?? new Error('Clear autosave aborted'));
      store.delete(AUTOSAVE_RECORD_KEY);
    });
  } catch {
    // Best-effort silent cleanup
  } finally {
    db?.close();
  }
}

function isArrayBufferLike(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}

function extractRecordBytes(raw: unknown): Uint8Array | null {
  if (!raw) return null;
  if (typeof raw === 'string') return new TextEncoder().encode(raw);
  if (raw instanceof Uint8Array) return raw;
  if (isArrayBufferLike(raw)) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (typeof raw === 'object' && 'payload' in raw) {
    const payload = (raw as { payload?: unknown }).payload;
    if (typeof payload === 'string') return new TextEncoder().encode(payload);
    if (payload instanceof Uint8Array) return payload;
    if (isArrayBufferLike(payload)) return new Uint8Array(payload);
    if (ArrayBuffer.isView(payload)) {
      return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    }
  }
  return null;
}

/**
 * Loads and validates the last autosaved project from IndexedDB.
 * Returns `null` silently on empty DB, corrupted record, or unavailable IndexedDB,
 * clearing invalid data so the app can cleanly fall back to a starter template.
 */
export async function loadAutosaveProject(
  dbName = AUTOSAVE_DB_NAME,
): Promise<TrackProject | null> {
  const idb = getIndexedDbFactory();
  if (!idb) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openStudioDb(dbName);
    const rawRecord = await new Promise<unknown>((resolve, reject) => {
      const tx = db!.transaction(AUTOSAVE_STORE_NAME, 'readonly');
      const store = tx.objectStore(AUTOSAVE_STORE_NAME);
      const req = store.get(AUTOSAVE_RECORD_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to read autosave record'));
      tx.onabort = () => reject(tx.error ?? new Error('Read autosave transaction aborted'));
    });

    if (rawRecord === undefined || rawRecord === null) {
      return null;
    }

    const bytes = extractRecordBytes(rawRecord);
    if (!bytes || bytes.byteLength === 0) {
      db.close();
      db = null;
      await clearAutosaveProject(dbName);
      return null;
    }

    const parsed = parseActrackProject(bytes);
    const minNodes = parsed.mainSpline.closed ? 3 : 2;
    if (!Array.isArray(parsed.mainSpline.nodes) || parsed.mainSpline.nodes.length < minNodes) {
      db.close();
      db = null;
      await clearAutosaveProject(dbName);
      return null;
    }

    return sanitizeTrackProject(parsed);
  } catch {
    if (db) {
      db.close();
      db = null;
    }
    await clearAutosaveProject(dbName);
    return null;
  } finally {
    db?.close();
  }
}

/**
 * React lifecycle hook synchronizing store edits with real IndexedDB persistence.
 * - On mount: hydrates from IndexedDB if a valid autosaved project exists and no edits occurred yet.
 * - On edits (`projectRevision` increments): debounces writes and updates status to `'saved'`
 *   strictly after `tx.oncomplete` resolves.
 */
export function useAutosavePersistence(debounceMs = 150): void {
  const projectRevision = useStudioStore((s) => s.projectRevision);
  const writeSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    let cancelled = false;
    mountedRef.current = true;

    void loadAutosaveProject().then((savedProject) => {
      if (cancelled || !mountedRef.current || !savedProject) return;
      const state = useStudioStore.getState();
      if (state.projectRevision === 0) {
        state.hydrateProject(savedProject);
      }
    });

    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (projectRevision === 0) {
      return;
    }

    const seq = ++writeSeqRef.current;
    const timer = window.setTimeout(() => {
      const latestProject = useStudioStore.getState().project;
      void saveAutosaveProject(latestProject)
        .then(() => {
          if (!mountedRef.current) return;
          if (writeSeqRef.current === seq) {
            useStudioStore.getState().setAutosaveStatus('saved', null);
          }
        })
        .catch((err) => {
          if (!mountedRef.current) return;
          if (writeSeqRef.current === seq) {
            const message = err instanceof Error ? err.message : 'Autosave failed';
            useStudioStore.getState().setAutosaveStatus('error', message);
          }
        });
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [projectRevision, debounceMs]);
}
