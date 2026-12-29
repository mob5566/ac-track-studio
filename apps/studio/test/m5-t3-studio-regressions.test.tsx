import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import {
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  compileTrackProject,
  createStarterTemplate,
  getBundleTextFile,
  parseUiTrackJson,
  serializeActrackProject,
  serializeUiTrackJson,
} from '@ac-studio/core';
import { UiMetaPanel } from '../src/data-panels/UiMetaPanel';
import { writeUiMeta } from '../src/data-panels/track-data-adapter';
import { buildEffectiveCreateBundle } from '../src/import-export/bundle-helpers';
import {
  AUTOSAVE_RECORD_KEY,
  AUTOSAVE_STORE_NAME,
  clearAutosaveProject,
  loadAutosaveProject,
  openStudioDb,
  saveAutosaveProject,
} from '../src/persistence/indexeddb-autosave';
import { useStudioStore } from '../src/store/studioStore';
import { useLiveValidation } from '../src/validator-hud/useLiveValidation';
import * as validationService from '../src/validator-hud/validation-service';
import { workerClient } from '../src/workers';

const TEST_DB_NAME = 'ac_track_studio_m5_t3_regressions_db';

async function readRawAutosaveRecord(dbName: string): Promise<unknown> {
  const db = await openStudioDb(dbName);
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(AUTOSAVE_STORE_NAME, 'readonly');
      const req = tx.objectStore(AUTOSAVE_STORE_NAME).get(AUTOSAVE_RECORD_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

describe('M5-T3 Studio Regressions (B1, B3, S-L1, S-L2)', () => {
  beforeEach(async () => {
    await clearAutosaveProject(TEST_DB_NAME);
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('B1: stores JSON-string payload + readable projectId/projectName in IndexedDB, keeps .actrack.zip binary with metadata, and hydrates legacy Uint8Array records', async () => {
    // 1. Plain .actrack.json project -> payload stored as UTF-8 string + readable metadata
    const jsonProj = createStarterTemplate('club_circuit');
    jsonProj.uiMeta.name = 'T319 Kerb Wall Recovery';
    jsonProj.name = 'T319 Kerb Wall Recovery';
    await saveAutosaveProject(jsonProj, TEST_DB_NAME);

    const rawJsonRecord = (await readRawAutosaveRecord(TEST_DB_NAME)) as Record<string, unknown>;
    expect(rawJsonRecord.projectId).toBe('club_circuit');
    expect(rawJsonRecord.projectName).toBe('T319 Kerb Wall Recovery');
    expect(typeof rawJsonRecord.payload).toBe('string');
    expect(JSON.stringify(rawJsonRecord)).toContain('T319 Kerb Wall Recovery');

    const hydratedJson = await loadAutosaveProject(TEST_DB_NAME);
    expect(hydratedJson).not.toBeNull();
    expect(hydratedJson!.uiMeta.name).toBe('T319 Kerb Wall Recovery');

    // 2. Binary .actrack.zip project (with custom texture) -> binary Uint8Array payload + readable projectId/projectName
    const zipProj = createStarterTemplate('banked_oval');
    zipProj.uiMeta.name = 'Zip Custom Texture Oval';
    zipProj.customTextures = {
      road_custom: {
        filename: 'road_custom.png',
        slot: 'road',
        mimeType: 'image/png',
        data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
      },
    };
    await saveAutosaveProject(zipProj, TEST_DB_NAME);

    const rawZipRecord = (await readRawAutosaveRecord(TEST_DB_NAME)) as Record<string, unknown>;
    expect(rawZipRecord.projectId).toBe('banked_oval');
    expect(rawZipRecord.projectName).toBe('Zip Custom Texture Oval');
    expect(ArrayBuffer.isView(rawZipRecord.payload)).toBe(true);
    const zipView = rawZipRecord.payload as ArrayBufferView;
    const zipBytes = new Uint8Array(zipView.buffer, zipView.byteOffset, zipView.byteLength);
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(JSON.stringify(rawZipRecord)).toContain('Zip Custom Texture Oval');

    const hydratedZip = await loadAutosaveProject(TEST_DB_NAME);
    expect(hydratedZip).not.toBeNull();
    expect(hydratedZip!.uiMeta.name).toBe('Zip Custom Texture Oval');
    expect(Array.from(hydratedZip!.customTextures?.road_custom?.data ?? [])).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3,
    ]);

    // 3. Backward-compatible legacy Uint8Array record hydration
    const legacyProj = createStarterTemplate('alpine_hillclimb');
    legacyProj.uiMeta.name = 'Legacy Binary Record';
    const legacyBytes = serializeActrackProject(legacyProj);
    const db = await openStudioDb(TEST_DB_NAME);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUTOSAVE_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore(AUTOSAVE_STORE_NAME).put(
        { id: AUTOSAVE_RECORD_KEY, savedAt: new Date().toISOString(), payload: legacyBytes },
        AUTOSAVE_RECORD_KEY,
      );
    });
    db.close();

    const hydratedLegacy = await loadAutosaveProject(TEST_DB_NAME);
    expect(hydratedLegacy).not.toBeNull();
    expect(hydratedLegacy!.uiMeta.name).toBe('Legacy Binary Record');
  });

  it('B3: Create-mode pitboxes="99" does not clamp stallCount to 64, surfaces UI_PITBOXES_MISMATCH, and auto-fix restores valid state', async () => {
    const initial = useStudioStore.getState();
    expect(initial.project.pitLane?.stallCount).toBe(8);

    // Valid integer in [1..64] still syncs pitLane.stallCount
    writeUiMeta({ ...initial.project.uiMeta, pitboxes: '12' }, { syncPitLaneStalls: true });
    expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(12);

    // Malformed integer ('12abc') must NOT mutate stallCount
    writeUiMeta({ ...useStudioStore.getState().project.uiMeta, pitboxes: '12abc' }, { syncPitLaneStalls: true });
    expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(12);

    // Reset back to club_circuit (8 stalls) and set pitboxes = '99'
    useStudioStore.getState().resetStudio('club_circuit');
    writeUiMeta(
      { ...useStudioStore.getState().project.uiMeta, name: 'T324 Regression Circuit', pitboxes: '99' },
      { syncPitLaneStalls: true },
    );
    expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);
    expect(useStudioStore.getState().project.uiMeta.pitboxes).toBe('99');

    // buildEffectiveCreateBundle preserves divergent pitboxes='99' and surfaces UI_PITBOXES_MISMATCH
    const stateBefore = useStudioStore.getState();
    const compiledBefore = await buildEffectiveCreateBundle(
      stateBefore.project,
      stateBefore.m4,
      workerClient,
    );
    expect(compiledBefore.validation.valid).toBe(false);
    expect(
      compiledBefore.validation.errors.some(
        (e) =>
          e.code === VALIDATION_CODES.UI_PITBOXES_MISMATCH &&
          e.autoFixId === VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
      ),
    ).toBe(true);
    const uiBefore = parseUiTrackJson(getBundleTextFile(compiledBefore.bundle, 'ui/ui_track.json')!);
    expect(uiBefore.pitboxes).toBe('99');

    // Running Create-mode auto-fix restores pitboxes='8' and validates clean (0 errors)
    const afterReport = await validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    expect(afterReport).not.toBeNull();
    expect(afterReport!.valid).toBe(true);
    expect(afterReport!.errors).toEqual([]);
    expect(useStudioStore.getState().project.uiMeta.pitboxes).toBe('8');
    expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);
  });

  it('S-L1: useLiveValidation triggers debounced re-validation on in-place overlay object replacement (unchanged length)', () => {
    vi.useFakeTimers();
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    useStudioStore.getState().setMode('edit');
    useStudioStore.getState().setExistingTrackData({
      bundle: compiled.bundle,
      kn5Scene: compiled.mainScene,
      encrypted: false,
      editMode: 'overlay',
      baseKn5Path: 'club_circuit.kn5',
      overlayObjects: [
        {
          id: 'ov_1',
          kind: 'ac_object',
          acObjectType: 'AC_HOTLAP_START',
          name: 'AC_HOTLAP_START_0',
          position: [0, 1, 0],
          rotationDeg: [0, 0, 0],
        },
      ],
    });

    const runSpy = vi
      .spyOn(validationService, 'runValidationForCurrentState')
      .mockResolvedValue({ valid: true, errors: [], warnings: [] });

    function Harness() {
      useLiveValidation(true, 200);
      return null;
    }

    render(<Harness />);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(runSpy).toHaveBeenCalledTimes(1);

    // Replace existing overlay object in-place (length stays 1, bundleRevision unchanged)
    act(() => {
      useStudioStore.getState().setOverlayObjects([
        {
          id: 'ov_1',
          kind: 'ac_object',
          acObjectType: 'AC_HOTLAP_START',
          name: 'AC_HOTLAP_START_0',
          position: [12, 1, 4],
          rotationDeg: [0, 90, 0],
        },
      ]);
    });

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(runSpy).toHaveBeenCalledTimes(2);
  });

  it('S-L2: setMode("create") disarms active Edit-mode AC object placement cleanly', () => {
    const store = useStudioStore.getState();
    store.setMode('edit');
    store.setSelectedPlacementType('AC_START');
    store.setIsPlacementActive(true);

    expect(useStudioStore.getState().m4.isPlacementActive).toBe(true);
    expect(useStudioStore.getState().m4.placementMode).toBe('AC_START');

    useStudioStore.getState().setMode('create');

    const after = useStudioStore.getState();
    expect(after.mode).toBe('create');
    expect(after.activeTab).toBe('spline');
    expect(after.m4.isPlacementActive).toBe(false);
    expect(after.m4.placementMode).toBeNull();
  });

  it('T3-19 blob-race fix: UiMetaPanel renders map/outline/preview as race-free data URLs without creating/revoking blob URLs', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    useStudioStore.getState().patchM4State({ compiledCreateBundle: compiled.bundle });

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createMock = vi.fn(() => 'blob:unexpected');
    const revokeMock = vi.fn();
    URL.createObjectURL = createMock;
    URL.revokeObjectURL = revokeMock;

    try {
      const { container, unmount } = render(<UiMetaPanel />);
      const imgs = Array.from(container.querySelectorAll('img'));
      expect(imgs.length).toBe(3);
      for (const img of imgs) {
        expect(img.getAttribute('src')?.startsWith('data:image/png;base64,')).toBe(true);
      }

      unmount();
      expect(createMock).not.toHaveBeenCalled();
      expect(revokeMock).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('STUDIO-BLOCKING-1: FIX_UI_SET_DEFAULT_NAME does not clamp or corrupt pitLane.stallCount when uiMeta.pitboxes is "99" or "12abc"', async () => {
    for (const badPitboxes of ['99', '12abc']) {
      useStudioStore.getState().resetStudio('club_circuit');
      expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);

      writeUiMeta(
        { ...useStudioStore.getState().project.uiMeta, name: '', pitboxes: badPitboxes },
        { syncPitLaneStalls: true },
      );
      expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);

      // Step 1: Fix ONLY Track Name -> stallCount must remain 8 (never clamped to 64 or 12)
      const afterNameFix = await validationService.runValidationAutoFix(
        VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME,
      );
      expect(afterNameFix).not.toBeNull();
      expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);
      expect(useStudioStore.getState().project.uiMeta.pitboxes).toBe(badPitboxes);
      expect(useStudioStore.getState().project.uiMeta.name.trim().length).toBeGreaterThan(0);
      expect(afterNameFix!.errors.map((e) => e.code)).toEqual([VALIDATION_CODES.UI_PITBOXES_MISMATCH]);

      // Step 2: Fix pitboxes -> restores pitboxes='8', stallCount=8, valid=true
      const afterPitFix = await validationService.runValidationAutoFix(
        VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
      );
      expect(afterPitFix).not.toBeNull();
      expect(afterPitFix!.valid).toBe(true);
      expect(afterPitFix!.errors).toEqual([]);
      expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);
      expect(useStudioStore.getState().project.uiMeta.pitboxes).toBe('8');
    }
  });

  it('STUDIO-BLOCKING-2: hydrates cross-realm wrapped and raw ArrayBuffer autosave records without destructive auto-clear', async () => {
    const proj = createStarterTemplate('club_circuit');
    proj.uiMeta.name = 'Cross Realm Buffer Circuit';
    proj.name = 'Cross Realm Buffer Circuit';
    const bytes = serializeActrackProject(proj);
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    // 1. Wrapped ArrayBuffer record (structured-cloned by fake-indexeddb across jsdom/Node realms)
    {
      const db = await openStudioDb(TEST_DB_NAME);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(AUTOSAVE_STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(AUTOSAVE_STORE_NAME).put(
          { id: AUTOSAVE_RECORD_KEY, savedAt: new Date().toISOString(), payload: ab },
          AUTOSAVE_RECORD_KEY,
        );
      });
      db.close();

      const loaded = await loadAutosaveProject(TEST_DB_NAME);
      expect(loaded).not.toBeNull();
      expect(loaded!.uiMeta.name).toBe('Cross Realm Buffer Circuit');
      // Must NOT have destructively cleared the autosave record
      expect(await readRawAutosaveRecord(TEST_DB_NAME)).toBeDefined();
    }

    // 2. Raw top-level ArrayBuffer record
    {
      const db = await openStudioDb(TEST_DB_NAME);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(AUTOSAVE_STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(AUTOSAVE_STORE_NAME).put(ab, AUTOSAVE_RECORD_KEY);
      });
      db.close();

      const loaded = await loadAutosaveProject(TEST_DB_NAME);
      expect(loaded).not.toBeNull();
      expect(loaded!.uiMeta.name).toBe('Cross Realm Buffer Circuit');
      expect(await readRawAutosaveRecord(TEST_DB_NAME)).toBeDefined();
    }
  });

  it('STUDIO-MODERATE-1: Create-mode FIX_UI_SYNC_PITBOXES clears stale createBundleFileOverrides["ui/ui_track.json"] so validation resolves clean', async () => {
    const store = useStudioStore.getState();
    const staleUiBytes = new TextEncoder().encode(
      serializeUiTrackJson({
        ...store.project.uiMeta,
        pitboxes: '99',
      }),
    );
    store.patchM4State({
      createBundleFileOverrides: {
        'ui/ui_track.json': staleUiBytes,
      },
    });

    const before = await buildEffectiveCreateBundle(
      useStudioStore.getState().project,
      useStudioStore.getState().m4,
      workerClient,
    );
    expect(before.validation.valid).toBe(false);
    expect(before.validation.errors.some((e) => e.code === VALIDATION_CODES.UI_PITBOXES_MISMATCH)).toBe(true);

    const after = await validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    expect(after).not.toBeNull();
    expect(after!.valid).toBe(true);
    expect(after!.errors).toEqual([]);
    expect(useStudioStore.getState().m4.createBundleFileOverrides['ui/ui_track.json']).toBeUndefined();
    expect(useStudioStore.getState().project.uiMeta.pitboxes).toBe('8');
    expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(8);
  });

  it('STUDIO-MINOR-1: whitespace-only uiMeta.name falls back to project.name in IndexedDB autosave record metadata', async () => {
    const proj = createStarterTemplate('club_circuit');
    proj.name = 'Real Track Name';
    proj.uiMeta.name = '   ';
    await saveAutosaveProject(proj, TEST_DB_NAME);

    const raw = (await readRawAutosaveRecord(TEST_DB_NAME)) as Record<string, unknown>;
    expect(raw.projectName).toBe('Real Track Name');
  });
});
