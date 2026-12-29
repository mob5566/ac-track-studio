import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createStarterTemplate } from '@ac-studio/core';
import {
  AUTOSAVE_RECORD_KEY,
  AUTOSAVE_STORE_NAME,
  clearAutosaveProject,
  encodeActrackDownload,
  loadAutosaveProject,
  openStudioDb,
  parseActrackBytesSafe,
  saveAutosaveProject,
} from '../src/persistence';

const TEST_DB_NAME = 'ac_track_studio_test_db';

describe('persistence: .actrack codec & IndexedDB autosave', () => {
  beforeEach(async () => {
    await clearAutosaveProject(TEST_DB_NAME);
  });

  it('round-trips .actrack.json and .actrack.zip (with binary customTextures) cleanly', () => {
    const jsonProject = createStarterTemplate('club_circuit');
    jsonProject.mainSpline.nodes[0]!.y = 11.5;

    const encodedJson = encodeActrackDownload(jsonProject);
    expect(encodedJson.isZip).toBe(false);
    expect(encodedJson.filename).toBe('club_circuit.actrack.json');
    expect(encodedJson.mimeType).toBe('application/json');

    const parsedJson = parseActrackBytesSafe(encodedJson.bytes);
    expect(parsedJson.ok).toBe(true);
    if (parsedJson.ok) {
      expect(parsedJson.project.id).toBe('club_circuit');
      expect(parsedJson.project.mainSpline.nodes[0]!.y).toBe(11.5);
    }

    // With binary custom texture -> auto-selects .actrack.zip
    const zipProject = createStarterTemplate('banked_oval');
    zipProject.customTextures = {
      custom_wall: {
        filename: 'custom_wall.png',
        slot: 'wall',
        mimeType: 'image/png',
        data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42]),
      },
    };
    const encodedZip = encodeActrackDownload(zipProject);
    expect(encodedZip.isZip).toBe(true);
    expect(encodedZip.filename).toBe('banked_oval.actrack.zip');
    expect(encodedZip.mimeType).toBe('application/zip');

    const parsedZip = parseActrackBytesSafe(encodedZip.bytes);
    expect(parsedZip.ok).toBe(true);
    if (parsedZip.ok) {
      expect(parsedZip.project.id).toBe('banked_oval');
      expect(
        Array.from(parsedZip.project.customTextures?.custom_wall?.data ?? []),
      ).toEqual([137, 80, 78, 71, 13, 10, 26, 10, 42]);
    }
  });

  it('rejects corrupted .actrack payloads safely without throwing', () => {
    const emptyRes = parseActrackBytesSafe(new Uint8Array());
    expect(emptyRes.ok).toBe(false);

    const garbageRes = parseActrackBytesSafe(new TextEncoder().encode('{not valid json'));
    expect(garbageRes.ok).toBe(false);

    const badZipRes = parseActrackBytesSafe(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 1]));
    expect(badZipRes.ok).toBe(false);
  });

  it('persists and recovers TrackProject through real IndexedDB after tx.oncomplete', async () => {
    const empty = await loadAutosaveProject(TEST_DB_NAME);
    expect(empty).toBeNull();

    const edited = createStarterTemplate('alpine_hillclimb');
    edited.name = 'Custom Alpine Recovery Test';
    edited.mainSpline.nodes[1]!.y = 42.25;
    edited.mainSpline.nodes[1]!.width = 14.5;

    await saveAutosaveProject(edited, TEST_DB_NAME);

    const recovered = await loadAutosaveProject(TEST_DB_NAME);
    expect(recovered).not.toBeNull();
    expect(recovered!.name).toBe('Custom Alpine Recovery Test');
    expect(recovered!.mainSpline.nodes[1]!.y).toBe(42.25);
    expect(recovered!.mainSpline.nodes[1]!.width).toBe(14.5);
  });

  it('silently cleans up corrupted IndexedDB records and returns null without throwing', async () => {
    const db = await openStudioDb(TEST_DB_NAME);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUTOSAVE_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore(AUTOSAVE_STORE_NAME).put(
        { id: AUTOSAVE_RECORD_KEY, savedAt: 'now', payload: new TextEncoder().encode('CORRUPT!!!') },
        AUTOSAVE_RECORD_KEY,
      );
    });
    db.close();

    // Must recover silently (return null) and purge corrupted record
    const recovered = await loadAutosaveProject(TEST_DB_NAME);
    expect(recovered).toBeNull();

    const secondRead = await loadAutosaveProject(TEST_DB_NAME);
    expect(secondRead).toBeNull();
  });
});
