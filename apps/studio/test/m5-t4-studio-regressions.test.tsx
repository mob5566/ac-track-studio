import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  VALIDATION_AUTOFIX_IDS,
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  encodePng,
  getBundleTextFile,
  parseKn5,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
  writeKn5,
  type Kn5DummyNode,
  type Kn5Scene,
  type TrackBundle,
} from '@ac-studio/core';
import { ModelsPanel } from '../src/data-panels/ModelsPanel';
import { SurfacesPanel } from '../src/data-panels/SurfacesPanel';
import {
  buildEffectiveEditBundle,
  buildExportBundleForCurrentMode,
  handleTextureUploadFile,
  importTrackBundleIntoStore,
  importTrackZipOrKn5File,
  switchActiveEditLayout,
  writeTrackBundleToDirectory,
  type StudioFileSystemDirectoryHandle,
  type StudioFileSystemFileHandle,
} from '../src/import-export';
import { toggleDirectEditMode } from '../src/inspector/DualModeBar';
import { placeAcObjectAtHit, removeOverlayObjectById } from '../src/objects';
import { cloneProject, useStudioStore } from '../src/store';
import { ValidatorHudPanel } from '../src/validator-hud/ValidatorHudPanel';
import { useLiveValidation } from '../src/validator-hud/useLiveValidation';
import * as validationService from '../src/validator-hud/validation-service';
import { StudioWorkerClient, executeWorkerOp, workerClient } from '../src/workers';

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function makePngBytes(r: number, g: number, b: number, size = 4): Uint8Array {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return encodePng({ width: size, height: size, data });
}

function makeFile(bytes: Uint8Array, name: string, type = 'image/png'): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, { type });
}

function makeDummy(name: string, x = 0): Kn5DummyNode {
  return {
    nodeClass: 1,
    name,
    active: true,
    transform: new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      x, 0.6, 0, 1,
    ]),
    children: [],
  };
}

function makeMinimalKn5WithDummies(dummyNames: string[]): Uint8Array {
  const scene: Kn5Scene = {
    version: 5,
    textures: [],
    materials: [],
    root: {
      nodeClass: 1,
      name: 'ROOT',
      active: true,
      transform: new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]),
      children: dummyNames.map((n, idx) => makeDummy(n, idx * 8)),
    },
  };
  return writeKn5(scene);
}

describe('M5-T4 Studio Regressions (D1, D3-D7, D9.3, T4-R1..R3)', () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('D1: clears activeAutoFixId atomically with validationReport so remaining auto-fix buttons are enabled on the exact same DOM commit', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const brokenBundle = cloneTrackBundle(compiled.bundle);

    // Introduce 2 distinct auto-fixable errors: GRASS BLACK_FLAG_TIME=0 and pitboxes mismatch
    const surfText = getBundleTextFile(brokenBundle, 'data/surfaces.ini')!;
    const surfaces = parseSurfacesIni(surfText);
    const grass = surfaces.find((s) => s.key === 'GRASS')!;
    grass.blackFlagTime = 0;
    setBundleTextFile(brokenBundle, 'data/surfaces.ini', serializeSurfacesIni(surfaces));

    const uiText = getBundleTextFile(brokenBundle, 'ui/ui_track.json')!;
    const ui = parseUiTrackJson(uiText);
    ui.pitboxes = '99';
    setBundleTextFile(brokenBundle, 'ui/ui_track.json', serializeUiTrackJson(ui));

    await importTrackBundleIntoStore(brokenBundle);
    const initialReport = useStudioStore.getState().m4.validationReport!;
    expect(initialReport.errors.length).toBeGreaterThanOrEqual(2);

    render(<ValidatorHudPanel />);

    // Observe every store transition during auto-fix execution:
    // the exact state commit where validationReport changes MUST already have activeAutoFixId === null.
    let sawReportChangeWithActiveAutoFix = false;
    const prevReportRef = useStudioStore.getState().m4.validationReport;
    const unsub = useStudioStore.subscribe((state) => {
      if (state.m4.validationReport !== prevReportRef && state.m4.activeAutoFixId !== null) {
        sawReportChangeWithActiveAutoFix = true;
      }
    });

    const firstFixBtn = screen.getByTestId(
      `validator-autofix-btn-${VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME}`,
    ) as HTMLButtonElement;
    expect(firstFixBtn.disabled).toBe(false);

    fireEvent.click(firstFixBtn);

    await waitFor(() => {
      expect(useStudioStore.getState().m4.validationReport?.errors.length).toBeLessThan(
        initialReport.errors.length,
      );
    });

    unsub();
    expect(sawReportChangeWithActiveAutoFix).toBe(false);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    // Remaining auto-fix button is immediately enabled
    const remainingBtn = screen.getByTestId(
      `validator-autofix-btn-${VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES}`,
    ) as HTMLButtonElement;
    expect(remainingBtn.disabled).toBe(false);
  });

  it('D3: preserves ui_track.json pitboxes on encrypted KN5ENC tracks and accounts for sibling KN5s in multi-KN5 bundles', async () => {
    // Part 1: Encrypted KN5ENC track (kn5Scene === null, ui_track.json pitboxes === "4")
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const encBundle = cloneTrackBundle(compiled.bundle);
    const encUi = parseUiTrackJson(getBundleTextFile(encBundle, 'ui/ui_track.json')!);
    encUi.pitboxes = '4';
    setBundleTextFile(encBundle, 'ui/ui_track.json', serializeUiTrackJson(encUi));

    // Replace base KN5 with >256B head-tagged v6 KN5ENC
    const encBytes = new Uint8Array(14 + 30 + 512);
    encBytes.set(new TextEncoder().encode('sc6969'), 0);
    const view = new DataView(encBytes.buffer);
    view.setInt32(6, 6, true);
    view.setInt32(10, 1, true);
    encBytes.set(new TextEncoder().encode('__AC_SHADERS_PATCH_KN5ENC_v1__'), 14);
    encBundle.files.set(`${encBundle.trackId}.kn5`, encBytes);

    await importTrackBundleIntoStore(encBundle);
    expect(useStudioStore.getState().m4.kn5Encrypted).toBe(true);
    expect(useStudioStore.getState().m4.kn5Scene).toBeNull();

    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    placeAcObjectAtHit({ point: [0, 0, 0], normal: [0, 1, 0], meshName: 'ENCRYPTED_PLACEHOLDER_GROUND' });
    const afterPlaceUi = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(afterPlaceUi.pitboxes).toBe('4');

    const placedId = useStudioStore.getState().m4.overlayObjects[0]!.id;
    removeOverlayObjectById(placedId);
    const afterRemoveUi = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(afterRemoveUi.pitboxes).toBe('4');

    // Part 2: Unencrypted multi-KN5 track (primary has AC_PIT_0, sibling has AC_PIT_1 & AC_PIT_2)
    const primaryKn5 = makeMinimalKn5WithDummies(['AC_PIT_0']);
    const siblingKn5 = makeMinimalKn5WithDummies(['AC_PIT_1', 'AC_PIT_2']);
    const multiBundle: TrackBundle = {
      trackId: 'multi_kn5_track',
      files: new Map<string, Uint8Array>([
        ['multi_kn5_track.kn5', primaryKn5],
        ['pits_extra.kn5', siblingKn5],
      ]),
    };
    setBundleTextFile(
      multiBundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'multi_kn5_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'pits_extra.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      }),
    );
    setBundleTextFile(
      multiBundle,
      'ui/ui_track.json',
      serializeUiTrackJson({
        name: 'Multi KN5 Track',
        description: 'Test',
        tags: ['circuit'],
        geotags: [],
        country: 'Italy',
        city: 'Monza',
        length: '1000',
        width: '12',
        pitboxes: '3',
        run: 'clockwise',
      }),
    );

    await importTrackBundleIntoStore(multiBundle);
    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    const placedEntries = placeAcObjectAtHit({
      point: [10, 0, 10],
      normal: [0, 1, 0],
      meshName: '1ROAD_0',
    });

    // Must allocate AC_PIT_3 (not collide with sibling AC_PIT_1/AC_PIT_2) and sync pitboxes to 4
    expect(placedEntries[0]?.name).toBe('AC_PIT_3');
    const multiUiAfter = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(multiUiAfter.pitboxes).toBe('4');
  });

  it('D4: Direct-Edit KN5 auto-fix preserves pristine baseKn5OriginalBytes for clean direct -> overlay rollback', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'), {
      textureFormat: 'png',
    });
    const bundle = cloneTrackBundle(compiled.bundle);
    const baseKn5Path = `${bundle.trackId}.kn5`;
    const parsedInitial = parseKn5(bundle.files.get(baseKn5Path)!);
    expect(parsedInitial.ok).toBe(true);
    if (!parsedInitial.ok) throw new Error('Expected valid KN5');

    // Make a 1ROAD collider inactive so FIX_KN5_ACTIVATE_COLLIDERS modifies the base KN5
    const firstRoadMesh = parsedInitial.scene.root.children.find((n) => n.name.startsWith('1ROAD'));
    expect(firstRoadMesh).toBeTruthy();
    firstRoadMesh!.active = false;
    const pristineOriginalBytes = writeKn5(parsedInitial.scene);
    bundle.files.set(baseKn5Path, pristineOriginalBytes);

    await importTrackBundleIntoStore(bundle);
    const originalShader = useStudioStore.getState().m4.kn5Scene!.materials[0]!.shaderName;

    // Unlock Direct Edit and mutate material shader
    await toggleDirectEditMode();
    expect(useStudioStore.getState().m4.editMode).toBe('direct');
    const dirtyScene = useStudioStore.getState().m4.kn5Scene!;
    const mutatedMaterials = dirtyScene.materials.map((m, i) =>
      i === 0 ? { ...m, shaderName: 'ksPerPixelNM' } : m,
    );
    useStudioStore.getState().patchM4State({
      kn5Scene: { ...dirtyScene, materials: mutatedMaterials },
      kn5Dirty: true,
      kn5Revision: useStudioStore.getState().m4.kn5Revision + 1,
    });

    // Run KN5 auto-fix in Direct Edit mode
    const report = await validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_COLLIDERS,
    );
    expect(report).not.toBeNull();

    const afterFix = useStudioStore.getState().m4;
    expect(afterFix.editMode).toBe('direct');
    expect(afterFix.kn5Dirty).toBe(true);
    // Pristine baseKn5OriginalBytes AND existingBundle's base KN5 must remain byte-for-byte untouched
    expect(bytesEqual(afterFix.baseKn5OriginalBytes!, pristineOriginalBytes)).toBe(true);
    expect(bytesEqual(afterFix.existingBundle!.files.get(baseKn5Path)!, pristineOriginalBytes)).toBe(
      true,
    );
    // Active kn5Scene has the fix applied AND keeps the Direct-Edit shader
    expect(afterFix.kn5Scene!.materials[0]!.shaderName).toBe('ksPerPixelNM');
    expect(
      afterFix.kn5Scene!.root.children.find((n) => n.name.startsWith('1ROAD'))?.active,
    ).toBe(true);

    // Lock back into Overlay Mode -> must cleanly roll back to pristine base KN5
    await toggleDirectEditMode();
    const afterRollback = useStudioStore.getState().m4;
    expect(afterRollback.editMode).toBe('overlay');
    expect(afterRollback.kn5Dirty).toBe(false);
    expect(afterRollback.kn5Scene!.materials[0]!.shaderName).toBe(originalShader);

    const exportedOverlay = await buildEffectiveEditBundle(afterRollback, workerClient);
    expect(bytesEqual(exportedOverlay.files.get(baseKn5Path)!, pristineOriginalBytes)).toBe(true);
  });

  it('D5: SurfacesPanel and ModelsPanel retain input DOM identity and focus while typing KEY / FILE', async () => {
    // SurfacesPanel focus stability
    const surfRender = render(<SurfacesPanel />);
    const row0 = screen.getByTestId('surface-row-0');
    const keyInput = row0.querySelector('input[type="text"]') as HTMLInputElement;
    expect(keyInput).toBeTruthy();
    keyInput.focus();
    expect(document.activeElement).toBe(keyInput);

    fireEvent.change(keyInput, { target: { value: 'ROAD_A' } });
    fireEvent.change(keyInput, { target: { value: 'ROAD_AB' } });

    const keyInputAfter = screen
      .getByTestId('surface-row-0')
      .querySelector('input[type="text"]') as HTMLInputElement;
    expect(keyInputAfter).toBe(keyInput);
    expect(document.activeElement).toBe(keyInput);
    expect(keyInputAfter.value).toBe('ROAD_AB');
    surfRender.unmount();

    // ModelsPanel focus stability (both [MODEL_0] and [DYNAMIC_OBJECT_0])
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const bundle = cloneTrackBundle(compiled.bundle);
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [{ file: `${bundle.trackId}.kn5`, position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [{ file: 'balloon.kn5', probability: 100 }],
      }),
    );
    await importTrackBundleIntoStore(bundle);

    const modelsRender = render(<ModelsPanel />);
    const textInputs = Array.from(
      modelsRender.container.querySelectorAll<HTMLInputElement>('input[type="text"]'),
    );
    expect(textInputs.length).toBeGreaterThanOrEqual(2);
    const modelFileInput = textInputs[0]!;
    const dynFileInput = textInputs[1]!;

    modelFileInput.focus();
    fireEvent.change(modelFileInput, { target: { value: 'renamed_base.kn5' } });
    expect(document.activeElement).toBe(modelFileInput);
    expect(modelFileInput.value).toBe('renamed_base.kn5');

    dynFileInput.focus();
    fireEvent.change(dynFileInput, { target: { value: 'blimp_v2.kn5' } });
    expect(document.activeElement).toBe(dynFileInput);
    expect(dynFileInput.value).toBe('blimp_v2.kn5');
  });

  it('T4-R1: StudioWorkerClient single-flight queue prunes aborted queued jobs before postMessage & useLiveValidation cold-start warmup is 20ms', async () => {
    const originalWorker = globalThis.Worker;
    const postedRequests: Array<{ id: number; op: string }> = [];
    const deferredResponders = new Map<number, () => void>();
    let activePostedCount = 0;
    let maxConcurrentPosted = 0;

    class DeferredMockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;

      postMessage(msg: unknown) {
        const req = msg as Parameters<typeof executeWorkerOp>[0];
        postedRequests.push({ id: req.id, op: req.op });
        activePostedCount += 1;
        maxConcurrentPosted = Math.max(maxConcurrentPosted, activePostedCount);
        deferredResponders.set(req.id, () => {
          activePostedCount -= 1;
          const result = executeWorkerOp(req);
          this.onmessage?.({
            data: { id: req.id, ok: true, op: req.op, result },
          } as MessageEvent);
        });
      }

      terminate() {
        // no-op
      }
    }

    vi.stubGlobal('Worker', DeferredMockWorker);
    try {
      const client = new StudioWorkerClient();
      const ctrl2 = new AbortController();

      const p1 = client.parseKn5(new Uint8Array([1, 2, 3, 4]));
      const p2 = client.parseKn5(new Uint8Array([5, 6, 7, 8]), { signal: ctrl2.signal });
      const p3 = client.parseKn5(new Uint8Array([9, 10, 11, 12]));

      // Single-flight: only Job 1 has been posted so far
      expect(postedRequests).toHaveLength(1);
      expect(postedRequests[0]!.id).toBe(1);

      // Abort queued Job 2 before Job 1 finishes
      ctrl2.abort();
      await expect(p2).rejects.toThrow(/abort/i);

      // Complete Job 1 -> Job 2 must NEVER be posted; Job 3 dispatches next
      deferredResponders.get(1)!();
      const r1 = await p1;
      expect(r1.ok).toBe(false);

      expect(postedRequests.map((r) => r.id)).toEqual([1, 3]);
      expect(maxConcurrentPosted).toBe(1);

      deferredResponders.get(3)!();
      const r3 = await p3;
      expect(r3.ok).toBe(false);
      expect(client.isBusy).toBe(false);
      client.dispose();
    } finally {
      vi.stubGlobal('Worker', originalWorker);
    }

    // Cold-start validation warmup (20ms at projectRevision===0 && validationReport===null vs 200ms after edit)
    const valSpy = vi
      .spyOn(validationService, 'runValidationForCurrentState')
      .mockResolvedValue(null);

    function Harness() {
      useLiveValidation(true, 200);
      return null;
    }

    vi.useFakeTimers();
    useStudioStore.getState().resetStudio('club_circuit');
    const coldRender = render(<Harness />);
    vi.advanceTimersByTime(15);
    expect(valSpy).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(10);
    expect(valSpy).toHaveBeenCalledTimes(1);
    coldRender.unmount();

    // After a user edit (projectRevision > 0), full 200ms debounce is preserved
    valSpy.mockClear();
    useStudioStore.getState().updateNode(0, { y: 3 });
    const editedRender = render(<Harness />);
    vi.advanceTimersByTime(180);
    expect(valSpy).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(25);
    expect(valSpy).toHaveBeenCalledTimes(1);
    editedRender.unmount();
  });

  it('T4-R2: cloneProject preserves cross-realm Uint8Array customTextures and exports await pendingTextureUpload', async () => {
    // Part 1: Genuine cross-realm Uint8Array via child iframe realm (fails instanceof Uint8Array, passes ArrayBuffer.isView)
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    let crossRealmBytes: Uint8Array;
    try {
      const ForeignUint8Array = (
        iframe.contentWindow as unknown as { Uint8Array: typeof Uint8Array }
      ).Uint8Array;
      crossRealmBytes = new ForeignUint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    } finally {
      document.body.removeChild(iframe);
    }
    expect(crossRealmBytes instanceof Uint8Array).toBe(false);
    expect(ArrayBuffer.isView(crossRealmBytes)).toBe(true);

    const project = createStarterTemplate('club_circuit');
    project.customTextures = {
      road: {
        filename: 'cross_realm.png',
        slot: 'road',
        mimeType: 'image/png',
        data: crossRealmBytes,
      },
    };
    const cloned = cloneProject(project);
    expect(cloned.customTextures?.road?.data).toBeInstanceOf(Uint8Array);
    expect(Array.from(cloned.customTextures?.road?.data ?? [])).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    // Part 2: Delayed texture upload serialized before buildExportBundleForCurrentMode
    useStudioStore.getState().setExportTextureFormat('png');
    const pngBytes = makePngBytes(240, 20, 200, 8);
    let resolveRead!: (buf: ArrayBuffer) => void;
    const readDeferred = new Promise<ArrayBuffer>((resolve) => {
      resolveRead = resolve;
    });
    const delayedFile = {
      name: 'delayed_road_tex.png',
      type: 'image/png',
      arrayBuffer: () => readDeferred,
    } as unknown as File;

    const uploadPromise = handleTextureUploadFile(delayedFile);
    const exportPromise = buildExportBundleForCurrentMode();

    // Release delayed file read after export was already triggered
    const ab = new ArrayBuffer(pngBytes.byteLength);
    new Uint8Array(ab).set(pngBytes);
    resolveRead(ab);

    await uploadPromise;
    const { scene } = await exportPromise;
    expect(scene).not.toBeNull();
    expect(scene!.textures.some((t) => t.name === 'delayed_road_tex.png')).toBe(true);
  });

  it('T4-R3: setExportTextureFormat syncs project.exportSettings and hydrateProject/loadProjectFromActrack clear M4 caches and restore format', () => {
    expect(useStudioStore.getState().projectRevision).toBe(0);
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    useStudioStore.getState().setExportTextureFormat('png');
    expect(useStudioStore.getState().m4.exportTextureFormat).toBe('png');
    expect(useStudioStore.getState().project.exportSettings?.textureFormat).toBe('png');
    // No spurious undo step or projectRevision bump
    expect(useStudioStore.getState().projectRevision).toBe(0);
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    // Seed stale compiledCreateBundle & createBundleFileOverrides
    const dummyBundle: TrackBundle = {
      trackId: 'stale_track',
      files: new Map([['data/map.ini', new Uint8Array([1, 2])]]),
    };
    useStudioStore.getState().patchM4State({
      compiledCreateBundle: dummyBundle,
      createBundleFileOverrides: { 'data/map.ini': new Uint8Array([3, 4]) },
      exportTextureFormat: 'dds',
    });

    // hydrateProject must clear stale caches and restore textureFormat='png'
    const recovered = createStarterTemplate('alpine_hillclimb');
    recovered.exportSettings = { textureFormat: 'png', includeCspConfig: false };
    useStudioStore.getState().hydrateProject(recovered);

    expect(useStudioStore.getState().m4.compiledCreateBundle).toBeNull();
    expect(useStudioStore.getState().m4.createBundleFileOverrides).toEqual({});
    expect(useStudioStore.getState().m4.exportTextureFormat).toBe('png');

    // loadProjectFromActrack must also sync exportTextureFormat
    const actrackProj = createStarterTemplate('banked_oval');
    actrackProj.exportSettings = { textureFormat: 'dds', includeCspConfig: true };
    useStudioStore.getState().loadProjectFromActrack(actrackProj);
    expect(useStudioStore.getState().m4.exportTextureFormat).toBe('dds');
  });

  it('D6: editSessionGeneration discards stale async import results when a newer import starts', async () => {
    const bundleA = compileTrackProject(createStarterTemplate('club_circuit')).bundle;
    bundleA.trackId = 'slow_track_a';
    const kn5A = bundleA.files.get('club_circuit.kn5')!;
    bundleA.files.delete('club_circuit.kn5');
    bundleA.files.set('slow_track_a.kn5', kn5A);

    const bundleB = compileTrackProject(createStarterTemplate('banked_oval')).bundle;
    bundleB.trackId = 'fast_track_b';
    const kn5B = bundleB.files.get('banked_oval.kn5')!;
    bundleB.files.delete('banked_oval.kn5');
    bundleB.files.set('fast_track_b.kn5', kn5B);

    const origParseKn5 = workerClient.parseKn5.bind(workerClient);
    let releaseFirstParse!: () => void;
    let callNum = 0;

    vi.spyOn(workerClient, 'parseKn5').mockImplementation(async (bytes, opts) => {
      callNum += 1;
      if (callNum === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstParse = resolve;
        });
      }
      return origParseKn5(bytes, opts);
    });

    const slowImport = importTrackBundleIntoStore(bundleA);
    // Start and complete a newer import while the first is still awaiting parseKn5
    await importTrackBundleIntoStore(bundleB);
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('fast_track_b');

    // Now let the stale first import finish -> must NOT overwrite fast_track_b
    releaseFirstParse();
    await slowImport;
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('fast_track_b');
  });

  it('D7: inserting txDiffuse onto a material without txDiffuse re-indexes txSlot sequentially (0..N-1)', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'), {
      textureFormat: 'png',
    });
    const bundle = cloneTrackBundle(compiled.bundle);
    const kn5Path = `${bundle.trackId}.kn5`;
    const parsed = parseKn5(bundle.files.get(kn5Path)!);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('Expected valid KN5');

    // Configure material 0 like ksMultilayer with txDetailR at txSlot: 0 and no txDiffuse
    parsed.scene.materials[0]!.shaderName = 'ksMultilayer';
    parsed.scene.materials[0]!.textureMappings = [
      { slotName: 'txDetailR', txSlot: 0, textureName: parsed.scene.textures[0]?.name ?? 'tex.dds' },
      { slotName: 'txDetailG', txSlot: 1, textureName: parsed.scene.textures[0]?.name ?? 'tex.dds' },
    ];
    bundle.files.set(kn5Path, writeKn5(parsed.scene));

    await importTrackBundleIntoStore(bundle);
    await toggleDirectEditMode();
    useStudioStore.getState().patchM4State({ selectedMaterialIndex: 0 });

    const pngFile = makeFile(makePngBytes(40, 220, 80, 4), 'new_diffuse.png');
    await handleTextureUploadFile(pngFile);

    const updatedMat = useStudioStore.getState().m4.kn5Scene!.materials[0]!;
    expect(updatedMat.textureMappings.map((m) => m.slotName)).toEqual([
      'txDiffuse',
      'txDetailR',
      'txDetailG',
    ]);
    expect(updatedMat.textureMappings.map((m) => m.txSlot)).toEqual([0, 1, 2]);
  });

  it('D9.3: writeTrackBundleToDirectory calls writable.abort() and skips writable.close() on write error', async () => {
    const abortSpy = vi.fn(async () => undefined);
    const closeSpy = vi.fn(async () => undefined);
    const writeError = new Error('Simulated disk full error');

    const mockFileHandle: StudioFileSystemFileHandle = {
      kind: 'file',
      name: 'ui_track.json',
      getFile: async () => new File([], 'ui_track.json'),
      createWritable: async () => ({
        write: async () => {
          throw writeError;
        },
        close: closeSpy,
        abort: abortSpy,
      }),
    };

    const mockDir: StudioFileSystemDirectoryHandle = {
      kind: 'directory',
      name: 'test_track',
      getDirectoryHandle: async () => mockDir,
      getFileHandle: async () => mockFileHandle,
    };

    const bundle: TrackBundle = {
      trackId: 'test_track',
      files: new Map([['ui/ui_track.json', new Uint8Array([123, 125])]]),
    };

    await expect(writeTrackBundleToDirectory(mockDir, bundle)).rejects.toThrow(
      'Simulated disk full error',
    );
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(abortSpy).toHaveBeenCalledWith(writeError);
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('D3-corrupt-sibling: corrupt (non-KN5ENC) sibling .kn5 in models.ini preserves ui/ui_track.json pitboxes on overlay AC_PIT placement', async () => {
    const primaryKn5 = makeMinimalKn5WithDummies(['AC_PIT_0', 'AC_PIT_1']);
    // Truncated/corrupt non-KN5ENC sibling KN5 (valid sc6969 v5 header followed by truncated garbage)
    const corruptSiblingKn5 = new Uint8Array([
      0x73, 0x63, 0x36, 0x39, 0x36, 0x39, 5, 0, 0, 0, 0xff, 0xff,
    ]);
    const corruptParsed = parseKn5(corruptSiblingKn5);
    expect(corruptParsed.ok).toBe(false);
    if (!corruptParsed.ok) {
      expect(corruptParsed.encrypted).toBe(false);
    }

    const bundle: TrackBundle = {
      trackId: 'corrupt_sibling_track',
      files: new Map<string, Uint8Array>([
        ['corrupt_sibling_track.kn5', primaryKn5],
        ['corrupt_pits.kn5', corruptSiblingKn5],
      ]),
    };
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'corrupt_sibling_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'corrupt_pits.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      }),
    );
    setBundleTextFile(
      bundle,
      'ui/ui_track.json',
      serializeUiTrackJson({
        name: 'Corrupt Sibling Track',
        description: 'Test',
        tags: ['circuit'],
        geotags: [],
        country: 'Italy',
        city: 'Monza',
        length: '1000',
        width: '12',
        pitboxes: '4',
        run: 'clockwise',
      }),
    );

    await importTrackBundleIntoStore(bundle);
    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    placeAcObjectAtHit({ point: [5, 0, 5], normal: [0, 1, 0], meshName: '1ROAD' });

    const uiAfterPlace = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(uiAfterPlace.pitboxes).toBe('4');

    const placedId = useStudioStore.getState().m4.overlayObjects[0]!.id;
    removeOverlayObjectById(placedId);
    const uiAfterRemove = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(uiAfterRemove.pitboxes).toBe('4');
  });

  it('D6-autofix: stale in-flight Edit-Mode runValidationAutoFix is discarded when a new track is imported mid-fix', async () => {
    const bundleA = cloneTrackBundle(
      compileTrackProject(createStarterTemplate('club_circuit')).bundle,
    );
    bundleA.trackId = 'track_a';
    const kn5A = bundleA.files.get('club_circuit.kn5')!;
    bundleA.files.delete('club_circuit.kn5');
    bundleA.files.set('track_a.kn5', kn5A);
    const uiA = parseUiTrackJson(getBundleTextFile(bundleA, 'ui/ui_track.json')!);
    uiA.pitboxes = '99';
    setBundleTextFile(bundleA, 'ui/ui_track.json', serializeUiTrackJson(uiA));

    const bundleB = cloneTrackBundle(
      compileTrackProject(createStarterTemplate('banked_oval')).bundle,
    );
    bundleB.trackId = 'track_b';
    const kn5B = bundleB.files.get('banked_oval.kn5')!;
    bundleB.files.delete('banked_oval.kn5');
    bundleB.files.set('track_b.kn5', kn5B);

    await importTrackBundleIntoStore(bundleA);
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('track_a');

    const origApplyFix = workerClient.applyValidationAutoFix.bind(workerClient);
    let releaseStaleFix!: () => void;
    let enteredApplyFix!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      enteredApplyFix = resolve;
    });

    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(
      async (bundle, fixId, opts) => {
        enteredApplyFix();
        await new Promise<void>((resolve) => {
          releaseStaleFix = resolve;
        });
        return origApplyFix(bundle, fixId, opts);
      },
    );

    const staleFixPromise = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await enteredPromise;

    // Import Track B while Track A's auto-fix is suspended in-flight
    await importTrackBundleIntoStore(bundleB);
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('track_b');
    const trackBFeedbackBefore = useStudioStore.getState().ioFeedback;

    // Now release Track A's suspended auto-fix -> must return null and leave Track B completely untouched
    releaseStaleFix();
    const staleResult = await staleFixPromise;
    expect(staleResult).toBeNull();
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('track_b');
    expect(useStudioStore.getState().m4.baseKn5Path).toBe('track_b.kn5');
    expect(useStudioStore.getState().ioFeedback).toEqual(trackBFeedbackBefore);

    // Also verify a stale REJECTING auto-fix does not clobber a newer session's activeAutoFixId or ioFeedback
    await importTrackBundleIntoStore(bundleA);
    let rejectStaleFix!: (err: Error) => void;
    let enteredRejectFix!: () => void;
    const enteredRejectPromise = new Promise<void>((resolve) => {
      enteredRejectFix = resolve;
    });
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(async () => {
      enteredRejectFix();
      return await new Promise<TrackBundle>((_resolve, reject) => {
        rejectStaleFix = reject;
      });
    });

    const staleRejectPromise = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await enteredRejectPromise;

    await importTrackBundleIntoStore(bundleB);
    useStudioStore.getState().patchM4State({ activeAutoFixId: 'newer-session-fix' });
    const newerFeedback = useStudioStore.getState().ioFeedback;

    rejectStaleFix(new Error('Stale track_a auto-fix failure'));
    const rejectedResult = await staleRejectPromise;
    expect(rejectedResult).toBeNull();
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('track_b');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBe('newer-session-fix');
    expect(useStudioStore.getState().ioFeedback).toEqual(newerFeedback);
  });

  it('D6-autofix-transitions: toggleDirectEditMode (both directions), switchActiveEditLayout (same base KN5), and failing importTrackZipOrKn5File clear activeAutoFixId without UI deadlock', async () => {
    const baseCompiled = compileTrackProject(createStarterTemplate('club_circuit')).bundle;
    const makeBrokenTrack = (trackId: string): TrackBundle => {
      const b = cloneTrackBundle(baseCompiled);
      b.trackId = trackId;
      const kn5 = b.files.get('club_circuit.kn5')!;
      b.files.delete('club_circuit.kn5');
      b.files.set(`${trackId}.kn5`, kn5);
      setBundleTextFile(
        b,
        'models.ini',
        serializeModelsIni({
          models: [{ file: `${trackId}.kn5`, position: [0, 0, 0], rotation: [0, 0, 0] }],
          dynamicObjects: [],
        }),
      );
      const ui = parseUiTrackJson(getBundleTextFile(b, 'ui/ui_track.json')!);
      ui.pitboxes = '99';
      setBundleTextFile(b, 'ui/ui_track.json', serializeUiTrackJson(ui));
      return b;
    };

    const origApplyFix = workerClient.applyValidationAutoFix.bind(workerClient);
    const suspendNextApplyFix = () => {
      let release!: () => void;
      let entered!: () => void;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(
        async (bundle, fixId, opts) => {
          entered();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return origApplyFix(bundle, fixId, opts);
        },
      );
      return { enteredPromise, release: () => release() };
    };

    // 1) overlay -> direct with ValidatorHudPanel mounted
    await importTrackBundleIntoStore(makeBrokenTrack('transition_a'));
    render(<ValidatorHudPanel />);
    const btnId = `validator-autofix-btn-${VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES}`;
    expect((screen.getByTestId(btnId) as HTMLButtonElement).disabled).toBe(false);

    const s1 = suspendNextApplyFix();
    const fix1 = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await s1.enteredPromise;
    expect(useStudioStore.getState().m4.activeAutoFixId).toBe(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );

    await toggleDirectEditMode();
    expect(useStudioStore.getState().m4.editMode).toBe('direct');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    s1.release();
    expect(await fix1).toBeNull();
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    await waitFor(() => {
      expect((screen.getByTestId(btnId) as HTMLButtonElement).disabled).toBe(false);
    });

    // 2) direct -> overlay
    const s2 = suspendNextApplyFix();
    const fix2 = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await s2.enteredPromise;
    await toggleDirectEditMode();
    expect(useStudioStore.getState().m4.editMode).toBe('overlay');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    s2.release();
    expect(await fix2).toBeNull();
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    // Verify subsequent auto-fix succeeds cleanly after mode toggles
    const afterToggleReport = await validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    expect(afterToggleReport).not.toBeNull();
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    const fixedUi = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(fixedUi.pitboxes).not.toBe('99');
    cleanup();

    // 3) switchActiveEditLayout sharing the same base KN5
    const multiLayout = makeBrokenTrack('multi_same_base');
    const rootModels = serializeModelsIni({
      models: [{ file: 'multi_same_base.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
      dynamicObjects: [],
    });
    const rootUi = getBundleTextFile(multiLayout, 'ui/ui_track.json')!;
    const rootSurfaces = getBundleTextFile(multiLayout, 'data/surfaces.ini')!;
    const rootAi = multiLayout.files.get('ai/fast_lane.ai')!;
    multiLayout.files.delete('models.ini');
    multiLayout.files.delete('ui/ui_track.json');
    multiLayout.files.delete('data/surfaces.ini');
    multiLayout.files.delete('ai/fast_lane.ai');
    setBundleTextFile(multiLayout, 'models_gp.ini', rootModels);
    setBundleTextFile(multiLayout, 'models_short.ini', rootModels);
    setBundleTextFile(multiLayout, 'ui/gp/ui_track.json', rootUi);
    setBundleTextFile(multiLayout, 'ui/short/ui_track.json', rootUi);
    setBundleTextFile(multiLayout, 'gp/data/surfaces.ini', rootSurfaces);
    setBundleTextFile(multiLayout, 'short/data/surfaces.ini', rootSurfaces);
    multiLayout.files.set('gp/ai/fast_lane.ai', new Uint8Array(rootAi));
    multiLayout.files.set('short/ai/fast_lane.ai', new Uint8Array(rootAi));
    multiLayout.layoutId = 'gp';

    await importTrackBundleIntoStore(multiLayout);
    expect(useStudioStore.getState().m4.existingBundle?.layoutId).toBe('gp');
    const s3 = suspendNextApplyFix();
    const fix3 = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await s3.enteredPromise;

    await switchActiveEditLayout('short');
    expect(useStudioStore.getState().m4.existingBundle?.layoutId).toBe('short');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    s3.release();
    expect(await fix3).toBeNull();
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    // 4) failing importTrackZipOrKn5File (corrupt zip)
    await importTrackBundleIntoStore(makeBrokenTrack('corrupt_interrupt_track'));
    const s4 = suspendNextApplyFix();
    const fix4 = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await s4.enteredPromise;

    const corruptZip = makeFile(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xff, 0x00]),
      'corrupt_track.zip',
      'application/zip',
    );
    await importTrackZipOrKn5File(corruptZip);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');

    s4.release();
    expect(await fix4).toBeNull();
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    const recoveryReport = await validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    expect(recoveryReport).not.toBeNull();
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
  });

  it('D6-create-autofix: stale Create-Mode auto-fix does not clobber imported Edit-Mode track or newly loaded Create-Mode template', async () => {
    const origApplyFix = workerClient.applyValidationAutoFix.bind(workerClient);

    // Case A: Create-Mode auto-fix suspended, then broken track_b imported into Edit Mode
    useStudioStore.getState().resetStudio('club_circuit');
    useStudioStore.getState().replaceProjectWithHistory((draft) => {
      draft.uiMeta.pitboxes = '99';
    });

    const brokenTrackB = cloneTrackBundle(
      compileTrackProject(createStarterTemplate('club_circuit')).bundle,
    );
    brokenTrackB.trackId = 'broken_track_b';
    const kn5B = brokenTrackB.files.get('club_circuit.kn5')!;
    brokenTrackB.files.delete('club_circuit.kn5');
    brokenTrackB.files.set('broken_track_b.kn5', kn5B);
    setBundleTextFile(
      brokenTrackB,
      'models.ini',
      serializeModelsIni({
        models: [{ file: 'broken_track_b.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      }),
    );
    const uiB = parseUiTrackJson(getBundleTextFile(brokenTrackB, 'ui/ui_track.json')!);
    uiB.pitboxes = '77';
    setBundleTextFile(brokenTrackB, 'ui/ui_track.json', serializeUiTrackJson(uiB));

    let releaseCaseA!: () => void;
    let enteredCaseA!: () => void;
    const enteredCaseAPromise = new Promise<void>((resolve) => {
      enteredCaseA = resolve;
    });
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(
      async (bundle, fixId, opts) => {
        enteredCaseA();
        await new Promise<void>((resolve) => {
          releaseCaseA = resolve;
        });
        return origApplyFix(bundle, fixId, opts);
      },
    );

    const createFixA = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    // Enqueue a 2nd Create-Mode fix behind it — must NOT adopt Edit Mode after import
    const queuedCreateFixA2 = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await enteredCaseAPromise;

    await importTrackBundleIntoStore(brokenTrackB);
    expect(useStudioStore.getState().mode).toBe('edit');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    const trackBFeedback = useStudioStore.getState().ioFeedback;

    releaseCaseA();
    expect(await createFixA).toBeNull();
    expect(await queuedCreateFixA2).toBeNull();
    expect(useStudioStore.getState().mode).toBe('edit');
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('broken_track_b');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);
    expect(
      useStudioStore.getState().m4.validationReport?.errors.some((e) => e.code === 'UI_PITBOXES_MISMATCH'),
    ).toBe(true);
    expect(useStudioStore.getState().ioFeedback).toEqual(trackBFeedback);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    // Case B: Create-Mode auto-fix suspended, then loadTemplate('alpine_hillclimb') called
    useStudioStore.getState().resetStudio('club_circuit');
    useStudioStore.getState().replaceProjectWithHistory((draft) => {
      draft.uiMeta.pitboxes = '99';
    });

    let releaseCaseB!: () => void;
    let enteredCaseB!: () => void;
    const enteredCaseBPromise = new Promise<void>((resolve) => {
      enteredCaseB = resolve;
    });
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(
      async (bundle, fixId, opts) => {
        enteredCaseB();
        await new Promise<void>((resolve) => {
          releaseCaseB = resolve;
        });
        return origApplyFix(bundle, fixId, opts);
      },
    );

    const createFixB = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await enteredCaseBPromise;

    useStudioStore.getState().loadTemplate('alpine_hillclimb');
    const alpineName = useStudioStore.getState().project.uiMeta.name;
    expect(alpineName).toContain('Alpine Hillclimb');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    releaseCaseB();
    expect(await createFixB).toBeNull();
    expect(useStudioStore.getState().project.uiMeta.name).toBe(alpineName);
    expect(useStudioStore.getState().project.id).toBe('alpine_hillclimb');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
  });

  it('D3-missing-sibling: missing non-primary sibling .kn5 file listed in models.ini preserves ui/ui_track.json pitboxes on overlay AC_PIT placement and removal', async () => {
    const primaryKn5 = makeMinimalKn5WithDummies(['AC_PIT_0', 'AC_PIT_1']);
    const bundle: TrackBundle = {
      trackId: 'missing_sib_track',
      files: new Map<string, Uint8Array>([['missing_sib_track.kn5', primaryKn5]]),
    };
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'missing_sib_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'missing_pits.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      }),
    );
    setBundleTextFile(
      bundle,
      'ui/ui_track.json',
      serializeUiTrackJson({
        name: 'Missing Sibling Track',
        description: 'Test',
        tags: ['circuit'],
        geotags: [],
        country: 'Italy',
        city: 'Monza',
        length: '1000',
        width: '12',
        pitboxes: '4',
        run: 'clockwise',
      }),
    );

    await importTrackBundleIntoStore(bundle);
    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    placeAcObjectAtHit({ point: [5, 0, 5], normal: [0, 1, 0], meshName: '1ROAD' });

    const uiAfterPlace = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(uiAfterPlace.pitboxes).toBe('4');

    const placedId = useStudioStore.getState().m4.overlayObjects[0]!.id;
    removeOverlayObjectById(placedId);
    const uiAfterRemove = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(uiAfterRemove.pitboxes).toBe('4');
  });

  it('D6-mid-import-autofix: Edit-Mode auto-fix started during in-flight importTrackBundleIntoStore resolves to null without overwriting newly committed track or its initial validationReport', async () => {
    const makeTrack = (
      template: 'club_circuit' | 'banked_oval',
      trackId: string,
      pitboxes: string,
    ): TrackBundle => {
      const compiled = compileTrackProject(createStarterTemplate(template), {
        textureFormat: 'png',
      });
      const b = cloneTrackBundle(compiled.bundle);
      const oldKn5Path = `${b.trackId}.kn5`;
      const kn5Bytes = b.files.get(oldKn5Path)!;
      b.files.delete(oldKn5Path);
      b.trackId = trackId;
      b.files.set(`${trackId}.kn5`, kn5Bytes);
      setBundleTextFile(
        b,
        'models.ini',
        serializeModelsIni({
          models: [{ file: `${trackId}.kn5`, position: [0, 0, 0], rotation: [0, 0, 0] }],
          dynamicObjects: [],
        }),
      );
      const ui = parseUiTrackJson(getBundleTextFile(b, 'ui/ui_track.json')!);
      ui.pitboxes = pitboxes;
      setBundleTextFile(b, 'ui/ui_track.json', serializeUiTrackJson(ui));
      return b;
    };

    const trackA = makeTrack('club_circuit', 'race_track_a', '99');
    const trackB = makeTrack('banked_oval', 'race_track_b', '77');

    await importTrackBundleIntoStore(trackA);
    expect(useStudioStore.getState().mode).toBe('edit');
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('race_track_a');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);

    const origParseKn5 = workerClient.parseKn5.bind(workerClient);
    let releaseParseB!: () => void;
    let enteredParseB!: () => void;
    const enteredParseBPromise = new Promise<void>((resolve) => {
      enteredParseB = resolve;
    });
    vi.spyOn(workerClient, 'parseKn5').mockImplementationOnce(async (bytes, opts) => {
      enteredParseB();
      await new Promise<void>((resolve) => {
        releaseParseB = resolve;
      });
      return origParseKn5(bytes, opts);
    });

    const origApplyFix = workerClient.applyValidationAutoFix.bind(workerClient);
    let releaseFixA!: () => void;
    let enteredFixA!: () => void;
    const enteredFixAPromise = new Promise<void>((resolve) => {
      enteredFixA = resolve;
    });
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(
      async (bundle, fixId, opts) => {
        enteredFixA();
        await new Promise<void>((resolve) => {
          releaseFixA = resolve;
        });
        return origApplyFix(bundle, fixId, opts);
      },
    );

    // Start importing race_track_b while already in Edit Mode (suspended in parseKn5)
    const importBPromise = importTrackBundleIntoStore(trackB);
    await enteredParseBPromise;

    // Trigger Edit-Mode auto-fix on still-mounted race_track_a during race_track_b's await parseKn5
    const fixAPromise = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await enteredFixAPromise;

    // Complete race_track_b import -> commits race_track_b and its own initial validationReport
    releaseParseB();
    await importBPromise;
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('race_track_b');
    expect(useStudioStore.getState().m4.baseKn5Path).toBe('race_track_b.kn5');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);
    expect(
      useStudioStore.getState().m4.validationReport?.errors.some((e) => e.code === 'UI_PITBOXES_MISMATCH'),
    ).toBe(true);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    const trackBFeedback = useStudioStore.getState().ioFeedback;
    expect(trackBFeedback?.message).toContain('race_track_b');

    // Release race_track_a's mid-import auto-fix -> must resolve to null and leave race_track_b intact
    releaseFixA();
    expect(await fixAPromise).toBeNull();
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('race_track_b');
    expect(useStudioStore.getState().m4.baseKn5Path).toBe('race_track_b.kn5');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);
    expect(
      useStudioStore.getState().m4.validationReport?.errors.some((e) => e.code === 'UI_PITBOXES_MISMATCH'),
    ).toBe(true);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    expect(useStudioStore.getState().ioFeedback).toEqual(trackBFeedback);
  });

  it('D6-mid-rollback-autofix: Edit-Mode auto-fix started during in-flight dirty direct -> overlay rollback resolves to null without resurrecting dirty kn5Scene', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'), {
      textureFormat: 'png',
    });
    const bundle = cloneTrackBundle(compiled.bundle);
    const oldKn5Path = `${bundle.trackId}.kn5`;
    const parsedInitial = parseKn5(bundle.files.get(oldKn5Path)!);
    expect(parsedInitial.ok).toBe(true);
    if (!parsedInitial.ok) throw new Error('Expected valid KN5');

    // Deterministically set pristine material 0 shader to 'ksPerPixelNM'
    parsedInitial.scene.materials[0]!.shaderName = 'ksPerPixelNM';
    const pristineBytes = writeKn5(parsedInitial.scene);
    bundle.files.delete(oldKn5Path);
    bundle.trackId = 'race_rb';
    bundle.files.set('race_rb.kn5', pristineBytes);
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [{ file: 'race_rb.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      }),
    );
    const ui = parseUiTrackJson(getBundleTextFile(bundle, 'ui/ui_track.json')!);
    ui.pitboxes = '99';
    setBundleTextFile(bundle, 'ui/ui_track.json', serializeUiTrackJson(ui));

    await importTrackBundleIntoStore(bundle);
    expect(useStudioStore.getState().m4.editMode).toBe('overlay');
    expect(useStudioStore.getState().m4.kn5Scene?.materials[0]?.shaderName).toBe('ksPerPixelNM');

    // Unlock Direct Edit and mutate material 0 shader to 'ksPerPixel' with kn5Dirty: true
    await toggleDirectEditMode();
    expect(useStudioStore.getState().m4.editMode).toBe('direct');
    const dirtyScene = useStudioStore.getState().m4.kn5Scene!;
    useStudioStore.getState().patchM4State({
      kn5Scene: {
        ...dirtyScene,
        materials: dirtyScene.materials.map((m, idx) =>
          idx === 0 ? { ...m, shaderName: 'ksPerPixel' } : m,
        ),
      },
      kn5Dirty: true,
      kn5Revision: useStudioStore.getState().m4.kn5Revision + 1,
    });
    expect(useStudioStore.getState().m4.kn5Scene?.materials[0]?.shaderName).toBe('ksPerPixel');

    const origParseKn5 = workerClient.parseKn5.bind(workerClient);
    let releaseRollbackParse!: () => void;
    let enteredRollbackParse!: () => void;
    const enteredRollbackParsePromise = new Promise<void>((resolve) => {
      enteredRollbackParse = resolve;
    });
    vi.spyOn(workerClient, 'parseKn5').mockImplementationOnce(async (bytes, opts) => {
      enteredRollbackParse();
      await new Promise<void>((resolve) => {
        releaseRollbackParse = resolve;
      });
      return origParseKn5(bytes, opts);
    });

    const origApplyFix = workerClient.applyValidationAutoFix.bind(workerClient);
    let releaseDirectFix!: () => void;
    let enteredDirectFix!: () => void;
    const enteredDirectFixPromise = new Promise<void>((resolve) => {
      enteredDirectFix = resolve;
    });
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce(
      async (b, fixId, opts) => {
        enteredDirectFix();
        await new Promise<void>((resolve) => {
          releaseDirectFix = resolve;
        });
        return origApplyFix(b, fixId, opts);
      },
    );

    // Start dirty direct -> overlay rollback (suspended in parseKn5(pristineBytes))
    const rollbackPromise = toggleDirectEditMode();
    await enteredRollbackParsePromise;

    // Trigger auto-fix while rollback is awaiting parseKn5
    const fixPromise = validationService.runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES,
    );
    await enteredDirectFixPromise;

    // Complete rollback -> pristine Overlay Mode committed
    releaseRollbackParse();
    await rollbackPromise;
    expect(useStudioStore.getState().m4.editMode).toBe('overlay');
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(false);
    expect(useStudioStore.getState().m4.kn5Scene?.materials[0]?.shaderName).toBe('ksPerPixelNM');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    const rollbackFeedback = useStudioStore.getState().ioFeedback;
    expect(rollbackFeedback?.message).toContain('Overlay Mode');

    // Release mid-rollback direct-mode auto-fix -> must resolve to null and NOT resurrect dirty state
    releaseDirectFix();
    expect(await fixPromise).toBeNull();
    expect(useStudioStore.getState().m4.editMode).toBe('overlay');
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(false);
    expect(useStudioStore.getState().m4.kn5Scene?.materials[0]?.shaderName).toBe('ksPerPixelNM');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    expect(useStudioStore.getState().ioFeedback).toEqual(rollbackFeedback);
  });
});
