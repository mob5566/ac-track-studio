import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  encodePng,
  getBundleTextFile,
  packTrackZip,
  parseAiSpline,
  parseKn5,
  parseModelsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
  unpackTrackZip,
  validateTrackBundle,
  writeAiSpline,
  writeKn5,
  type AiSpline,
  type Kn5DummyNode,
  type Kn5Scene,
  type OverlayObject,
  type TrackBundle,
} from '@ac-studio/core';
import { AiMapPanel } from '../src/data-panels/AiMapPanel';
import { CspPanel } from '../src/data-panels/CspPanel';
import { CsvListInput } from '../src/data-panels/CsvListInput';
import { UiMetaPanel } from '../src/data-panels/UiMetaPanel';
import {
  createEmptyExtConfig,
  readMapIni,
  readUiMeta,
  writeExtConfig,
  writeMapIni,
  writeModelsIni,
  writeUiMeta,
} from '../src/data-panels/track-data-adapter';
import {
  buildEffectiveCreateBundle,
  buildEffectiveEditBundle,
  buildExportBundleForCurrentMode,
  exportTrackAsCmZip,
  exportTrackAsGlb,
  importTrackBundleIntoStore,
  importTrackFromFolder,
  importTrackZipOrKn5File,
  mergeKn5SceneWithOverlay,
  switchActiveEditLayout,
} from '../src/import-export';
import * as fsAccess from '../src/import-export/fs-access';
import { EncryptedKn5Banner, toggleDirectEditMode } from '../src/inspector/DualModeBar';
import {
  computeOrthonormalAcTransform,
  deriveRoadForwardDirection,
  placeAcObjectAtHit,
} from '../src/objects';
import { getEditSessionGeneration, useStudioStore } from '../src/store/studioStore';
import {
  runValidationAutoFix,
  runValidationForCurrentState,
} from '../src/validator-hud/validation-service';
import { workerClient } from '../src/workers';

function makePngBytes(size = 8, r = 90, g = 140, b = 210): Uint8Array {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return encodePng({ width: size, height: size, data });
}

function makeFile(bytes: Uint8Array, name: string, type = 'application/zip'): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, { type });
}

function decodeGlbJson(glb: Uint8Array): Record<string, unknown> {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  expect(dv.getUint32(0, true)).toBe(0x46546c67);
  const jsonLen = dv.getUint32(12, true);
  const jsonStr = new TextDecoder('utf-8').decode(glb.subarray(20, 20 + jsonLen)).trim();
  return JSON.parse(jsonStr) as Record<string, unknown>;
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('M5-T5 Studio Hardening Regressions (ST-M01..ST-M12 + STUDIO-LEAD-1)', () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('ST-M01: failed importTrackZipOrKn5File bumps createSessionGeneration so mid-import Create auto-fix cannot clobber state or error banner', async () => {
    useStudioStore.getState().replaceProjectWithHistory((draft) => {
      draft.uiMeta.name = '';
    });

    const unpackDef = deferred<TrackBundle>();
    const unpackStarted = deferred<void>();
    const compileDef = deferred<ReturnType<typeof compileTrackProject>>();
    const compileStarted = deferred<void>();
    vi.spyOn(workerClient, 'unpackTrackZip').mockImplementation(() => {
      unpackStarted.resolve();
      return unpackDef.promise;
    });
    vi.spyOn(workerClient, 'compileTrackProject').mockImplementation(() => {
      compileStarted.resolve();
      return compileDef.promise;
    });

    const importPromise = importTrackZipOrKn5File(makeFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'broken.zip'));
    await unpackStarted.promise;

    const fixPromise = runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME);
    await compileStarted.promise;

    unpackDef.reject(new Error('Corrupt ZIP archive'));
    await importPromise;

    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().ioFeedback?.message).toContain('Corrupt ZIP archive');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();

    // Release Create compile now — must be discarded as stale!
    compileDef.resolve(compileTrackProject(useStudioStore.getState().project));
    const fixRes = await fixPromise;

    expect(fixRes).toBeNull();
    expect(useStudioStore.getState().project.uiMeta.name).toBe('');
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
  });

  it('ST-M02: exportTrackAsGlb in Edit Overlay Mode merges placed overlayObjects (AC dummies + mesh primitives) without mutating kn5Scene', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    await importTrackBundleIntoStore(compiled.bundle);

    const baseSceneBefore = useStudioStore.getState().m4.kn5Scene!;
    const baseRootChildCount = baseSceneBefore.root.children.length;
    const baseMatCount = baseSceneBefore.materials.length;

    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_PIT' });
    const placed = placeAcObjectAtHit({ point: [10, 0, 20], normal: [0, 1, 0], meshName: '1ROAD_0' });
    const placedPitName = placed[0]!.name;

    const meshOverlay: OverlayObject = {
      id: 'ovl_box_1',
      name: 'OVL_BARRIER_BOX',
      kind: 'mesh',
      primitive: 'box',
      position: [15, 1, 35],
      rotationDeg: [0, 45, 0],
      scale: [2, 1, 4],
    };
    useStudioStore.getState().patchM4State({
      overlayObjects: [...useStudioStore.getState().m4.overlayObjects, meshOverlay],
    });

    const glb = await exportTrackAsGlb();
    expect(glb).not.toBeNull();
    const gltf = decodeGlbJson(glb!);
    const nodes = gltf['nodes'] as Array<Record<string, unknown>>;
    const meshes = gltf['meshes'] as Array<Record<string, unknown>>;

    expect(nodes.some((n) => n['name'] === placedPitName)).toBe(true);
    expect(nodes.some((n) => n['name'] === 'OVL_BARRIER_BOX')).toBe(true);
    expect(meshes.some((m) => m['name'] === 'OVL_BARRIER_BOX')).toBe(true);

    // Base kn5Scene in store must remain 100% unmutated
    expect(useStudioStore.getState().m4.kn5Scene!.root.children).toHaveLength(baseRootChildCount);
    expect(useStudioStore.getState().m4.kn5Scene!.materials).toHaveLength(baseMatCount);

    // Direct pure helper check: materialId remapping
    const ovCompiled = await workerClient.compileOverlayKn5([meshOverlay], 'club_circuit', 'overlay');
    const merged = mergeKn5SceneWithOverlay(baseSceneBefore, ovCompiled.scene);
    expect(merged.materials.length).toBe(baseMatCount + ovCompiled.scene.materials.length);
  });

  it('ST-M03: AiMapPanel composes ancestor transforms, skips inactive dummies, reads overlay AC_TIME_0_L/R, and reads uppercase AI/FAST_LANE.AI', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const aiBytes = compiled.bundle.files.get('ai/fast_lane.ai')!;
    const p0 = parseAiSpline(aiBytes).idealPoints[0]!;

    // Build KN5 with inactive AC_TIME_0_L far away + nested translated parent holding active AC_TIME_0_L/R centered on p0
    const parsedBase = parseKn5(compiled.bundle.files.get('club_circuit.kn5')!);
    expect(parsedBase.ok).toBe(true);
    if (!parsedBase.ok) return;
    parsedBase.scene.root.children = parsedBase.scene.root.children.filter(
      (c) => !/^AC_TIME_0_(L|R)$/i.test(c.name)
    );
    const inactiveLeft: Kn5DummyNode = {
      nodeClass: 1,
      name: 'AC_TIME_0_L',
      active: false,
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 500, 0, 0, 1]),
      children: [],
    };
    const timingParent: Kn5DummyNode = {
      nodeClass: 1,
      name: 'TIMING_PARENT',
      active: true,
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, p0.x + 100, p0.y, p0.z + 50, 1]),
      children: [
        {
          nodeClass: 1,
          name: 'AC_TIME_0_L',
          active: true,
          transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -105, 0, -50, 1]),
          children: [],
        },
        {
          nodeClass: 1,
          name: 'AC_TIME_0_R',
          active: true,
          transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -95, 0, -50, 1]),
          children: [],
        },
      ],
    };
    parsedBase.scene.root.children.push(inactiveLeft, timingParent);

    const upperBundle = cloneTrackBundle(compiled.bundle);
    upperBundle.files.set('club_circuit.kn5', writeKn5(parsedBase.scene, { sanitize: false }));
    upperBundle.files.delete('ai/fast_lane.ai');
    upperBundle.files.set('AI/FAST_LANE.AI', aiBytes);

    await importTrackBundleIntoStore(upperBundle);

    const { rerender } = render(<AiMapPanel />);
    expect(screen.queryByText(/No fast_lane\.ai detected/i)).toBeNull();
    expect(screen.getByText('Point 0 → AC_TIME_0')).toBeDefined();
    expect(screen.getByText('0.00 m')).toBeDefined();

    // Overlay AC_TIME_0_L/R overrides base scene and updates live readout
    useStudioStore.getState().patchM4State({
      overlayObjects: [
        { id: 'ov_l', name: 'AC_TIME_0_L', kind: 'ac_object', acObjectType: 'AC_TIME', position: [p0.x + 10, p0.y, p0.z], rotationDeg: [0, 0, 0] },
        { id: 'ov_r', name: 'AC_TIME_0_R', kind: 'ac_object', acObjectType: 'AC_TIME', position: [p0.x + 10, p0.y, p0.z], rotationDeg: [0, 0, 0] },
      ],
    });
    rerender(<AiMapPanel />);
    expect(screen.getByText('10.00 m')).toBeDefined();
  });

  it('ST-M04: .encrypted-kn5-banner uses pointer-events: none and contains zero interactive descendants', async () => {
    const fsSpec = 'node:fs';
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (file: string, encoding: string) => string;
    };
    const cssText = fsMod.readFileSync('src/styles/studio.css', 'utf-8');
    const match = /\.encrypted-kn5-banner\s*\{([^}]+)\}/.exec(cssText);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/pointer-events:\s*none\s*;/);

    useStudioStore.getState().patchM4State({
      existingBundle: { trackId: 'enc_track', files: new Map() },
      kn5Encrypted: true,
      editMode: 'encrypted-readonly',
    });
    useStudioStore.getState().setMode('edit');
    const { container } = render(<EncryptedKn5Banner />);
    const banner = container.querySelector('[data-testid="encrypted-kn5-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.querySelectorAll('button, a, input, select, textarea')).toHaveLength(0);
  });

  it('ST-M05: buildEffectiveCreateBundle evicts case-insensitive duplicate keys when applying createBundleFileOverrides', async () => {
    const project = createStarterTemplate('club_circuit');
    const m4 = {
      ...useStudioStore.getState().m4,
      createBundleFileOverrides: {
        'DATA/MAP.INI': new TextEncoder().encode('[PARAMETERS]\nWIDTH=999\nHEIGHT=512\nSCALE_FACTOR=1\n'),
      },
    };
    const res = await buildEffectiveCreateBundle(project, m4, workerClient);
    const mapKeys = Array.from(res.bundle.files.keys()).filter((k) => k.toLowerCase() === 'data/map.ini');
    expect(mapKeys).toHaveLength(1);
    const text = getBundleTextFile(res.bundle, 'data/map.ini');
    expect(text).toContain('WIDTH=999');
  });

  it('ST-M06: stale Create-Mode buildExportBundleForCurrentMode does not clobber newly imported Edit-Mode or switched template state', async () => {
    const compileDef = deferred<ReturnType<typeof compileTrackProject>>();
    const realCompiled = compileTrackProject(createStarterTemplate('club_circuit'));
    vi.spyOn(workerClient, 'compileTrackProject').mockImplementationOnce(() => compileDef.promise);

    const exportPromise = buildExportBundleForCurrentMode();
    await Promise.resolve();

    // Switch to Edit Mode with a broken bundle while Create compile is in-flight
    const broken = cloneTrackBundle(realCompiled.bundle);
    broken.trackId = 'INVALID TRACK ID!';
    setBundleTextFile(
      broken,
      'ui/ui_track.json',
      serializeUiTrackJson({
        name: '',
        description: '',
        tags: [],
        geotags: [],
        country: '',
        city: '',
        length: '1000',
        width: '12',
        pitboxes: '1',
        run: 'clockwise',
      })
    );
    await importTrackBundleIntoStore(broken);
    expect(useStudioStore.getState().mode).toBe('edit');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);

    compileDef.resolve(realCompiled);
    await exportPromise;

    // Must NOT overwrite Edit Mode's invalid report with Create Mode's valid report!
    expect(useStudioStore.getState().mode).toBe('edit');
    expect(useStudioStore.getState().m4.validationReport?.valid).toBe(false);

    // Second check: template switch in Create Mode
    useStudioStore.getState().resetStudio('club_circuit');
    const compileDef2 = deferred<ReturnType<typeof compileTrackProject>>();
    vi.spyOn(workerClient, 'compileTrackProject').mockImplementationOnce(() => compileDef2.promise);
    const exportPromise2 = buildExportBundleForCurrentMode();
    await Promise.resolve();

    useStudioStore.getState().loadTemplate('alpine_hillclimb');
    expect(useStudioStore.getState().m4.compiledCreateBundle).toBeNull();

    compileDef2.resolve(realCompiled);
    await exportPromise2;
    expect(useStudioStore.getState().m4.compiledCreateBundle).toBeNull();
  });

  it('ST-M07: importTrackFromFolder guards against concurrent imports and does not bump editSessionGeneration on cancel', async () => {
    const alpine = compileTrackProject(createStarterTemplate('alpine_hillclimb')).bundle;
    const oval = compileTrackProject(createStarterTemplate('banked_oval')).bundle;
    const ovalZip = packTrackZip(oval);

    // 1. Cancel leaves editSessionGeneration untouched
    const genBeforeCancel = getEditSessionGeneration();
    vi.spyOn(fsAccess, 'pickAndReadTrackFolder').mockResolvedValueOnce({ status: 'cancelled' });
    await importTrackFromFolder();
    expect(getEditSessionGeneration()).toBe(genBeforeCancel);

    // 2. Slow folder import superseded by newer .zip import is discarded
    const folderDef = deferred<{ status: 'ok'; value: TrackBundle }>();
    vi.spyOn(fsAccess, 'pickAndReadTrackFolder').mockImplementationOnce(() => folderDef.promise);
    const folderPromise = importTrackFromFolder();
    await Promise.resolve();

    await importTrackZipOrKn5File(makeFile(ovalZip, 'banked_oval.zip'));
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('banked_oval');

    folderDef.resolve({ status: 'ok', value: alpine });
    await folderPromise;
    expect(useStudioStore.getState().m4.existingBundle?.trackId).toBe('banked_oval');
  });

  it('ST-M08: CspPanel and UiMetaPanel CSV inputs preserve intermediate commas and spaces while typing', () => {
    // 1. CspPanel GRASS_MATERIALS manual typing
    const { unmount } = render(<CspPanel />);
    const grassToggle = screen.getByTestId('csp-enable-grassfx') as HTMLInputElement;
    fireEvent.click(grassToggle);

    const grassInput = screen.getByDisplayValue('MAT_GRASS') as HTMLInputElement;
    fireEvent.focus(grassInput);
    fireEvent.change(grassInput, { target: { value: 'MAT_GRASS,' } });
    expect(grassInput.value).toBe('MAT_GRASS,');
    fireEvent.change(grassInput, { target: { value: 'MAT_GRASS, ' } });
    expect(grassInput.value).toBe('MAT_GRASS, ');
    fireEvent.change(grassInput, { target: { value: 'MAT_GRASS, MAT_2' } });
    expect(grassInput.value).toBe('MAT_GRASS, MAT_2');
    expect(useStudioStore.getState().project.cspConfig?.grassFx?.grassMaterials).toEqual([
      'MAT_GRASS',
      'MAT_2',
    ]);
    fireEvent.blur(grassInput);
    unmount();

    // 2. UiMetaPanel Tags multi-word typing
    render(<UiMetaPanel />);
    const tagsInput = screen.getByDisplayValue('circuit, club, ac-track-studio') as HTMLInputElement;
    fireEvent.focus(tagsInput);
    fireEvent.change(tagsInput, { target: { value: 'circuit, hill ' } });
    expect(tagsInput.value).toBe('circuit, hill ');
    fireEvent.change(tagsInput, { target: { value: 'circuit, hill climb' } });
    expect(tagsInput.value).toBe('circuit, hill climb');
    expect(useStudioStore.getState().project.uiMeta.tags).toEqual(['circuit', 'hill climb']);
  });

  it('ST-M09: deriveRoadForwardDirection uses prev->curr at open A-to-B finish, wraps closed circuits, and reads uppercase AI/FAST_LANE.AI', () => {
    const hillProject = createStarterTemplate('alpine_hillclimb');
    const hillCompiled = compileTrackProject(hillProject);
    const hillBundle = cloneTrackBundle(hillCompiled.bundle);
    const aiBytes = hillBundle.files.get('ai/fast_lane.ai')!;
    const spline = parseAiSpline(aiBytes);
    const n = spline.idealPoints.length;
    const prev = spline.idealPoints[n - 2]!;
    const last = spline.idealPoints[n - 1]!;
    const trueLen = Math.hypot(last.x - prev.x, last.y - prev.y, last.z - prev.z);
    const trueDir: [number, number, number] = [
      (last.x - prev.x) / trueLen,
      (last.y - prev.y) / trueLen,
      (last.z - prev.z) / trueLen,
    ];

    // Rename fast_lane.ai to uppercase AI/FAST_LANE.AI to verify case-insensitive lookup too
    hillBundle.files.delete('ai/fast_lane.ai');
    hillBundle.files.set('AI/FAST_LANE.AI', aiBytes);

    const derived = deriveRoadForwardDirection([last.x, last.y, last.z], 'edit', hillProject, hillBundle);
    const dot = derived[0] * trueDir[0] + derived[1] * trueDir[1] + derived[2] * trueDir[2];
    expect(dot).toBeGreaterThan(0.98);

    // Closed circuit wraps last -> first cleanly
    const clubProject = createStarterTemplate('club_circuit');
    const clubCompiled = compileTrackProject(clubProject);
    const clubAi = parseAiSpline(clubCompiled.bundle.files.get('ai/fast_lane.ai')!);
    const cFirst = clubAi.idealPoints[0]!;
    const cLast = clubAi.idealPoints[clubAi.idealPoints.length - 1]!;
    const wrapLen = Math.hypot(cFirst.x - cLast.x, cFirst.y - cLast.y, cFirst.z - cLast.z);
    const wrapDir: [number, number, number] = [
      (cFirst.x - cLast.x) / wrapLen,
      (cFirst.y - cLast.y) / wrapLen,
      (cFirst.z - cLast.z) / wrapLen,
    ];
    const derivedClosed = deriveRoadForwardDirection(
      [cLast.x, cLast.y, cLast.z],
      'edit',
      clubProject,
      clubCompiled.bundle
    );
    const closedDot =
      derivedClosed[0] * wrapDir[0] +
      derivedClosed[1] * wrapDir[1] +
      derivedClosed[2] * wrapDir[2];
    expect(closedDot).toBeGreaterThan(0.95);
  });

  it('ST-M10: UiMetaPanel renders thumbnails for uppercase MAP.PNG/UI/OUTLINE.PNG/UI/PREVIEW.PNG and writeExtConfig deletes uppercase EXTENSION/EXT_CONFIG.INI', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const upper = cloneTrackBundle(compiled.bundle);
    const png = makePngBytes(8);
    upper.files.delete('map.png');
    upper.files.delete('ui/outline.png');
    upper.files.delete('ui/preview.png');
    upper.files.set('MAP.PNG', png);
    upper.files.set('UI/OUTLINE.PNG', png);
    upper.files.set('UI/PREVIEW.PNG', png);
    upper.files.set('EXTENSION/EXT_CONFIG.INI', new TextEncoder().encode('[GRASS_FX]\nGRASS_MATERIALS=MAT_GRASS\n'));

    await importTrackBundleIntoStore(upper);

    const { container } = render(<UiMetaPanel />);
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(3);

    writeExtConfig(createEmptyExtConfig());
    const afterKeys = Array.from(useStudioStore.getState().m4.existingBundle!.files.keys());
    expect(afterKeys.some((k) => k.toLowerCase() === 'extension/ext_config.ini')).toBe(false);
  });

  it('ST-M11: Direct Edit placement of replaceable AC_TIME_0 strips stale overlayObjects so export has no duplicate timing gates', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    await importTrackBundleIntoStore(compiled.bundle);

    // 1. Place AC_TIME_0 in Overlay Mode
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_TIME_0' });
    placeAcObjectAtHit({ point: [10, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(useStudioStore.getState().m4.overlayObjects.map((o) => o.name)).toEqual([
      'AC_TIME_0_L',
      'AC_TIME_0_R',
    ]);

    // 2. Unlock Direct Edit and re-place AC_TIME_0 at [200, 0, 200]
    await toggleDirectEditMode();
    expect(useStudioStore.getState().m4.editMode).toBe('direct');
    placeAcObjectAtHit({ point: [200, 0, 200], normal: [0, 1, 0], meshName: '1ROAD_0' });

    // Stale AC_TIME_0_L/R must be stripped from overlayObjects
    expect(useStudioStore.getState().m4.overlayObjects).toHaveLength(0);

    // Effective bundle should NOT mount an overlay KN5 with duplicate AC_TIME_0
    const eff = await buildEffectiveEditBundle(useStudioStore.getState().m4, workerClient);
    const modelsText = getBundleTextFile(eff, 'models.ini');
    if (modelsText) {
      const cfg = parseModelsIni(modelsText);
      expect(cfg.models.some((m) => m.file.includes('overlay'))).toBe(false);
    }
    const reparsed = parseKn5(eff.files.get('club_circuit.kn5')!);
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      const timeL = reparsed.scene.root.children.filter((c) => c.name === 'AC_TIME_0_L');
      expect(timeL).toHaveLength(1);
    }
  });

  it('ST-M12: manual runValidationForCurrentState drops stale result on template switch or mode switch', async () => {
    const clubCompiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const compileDef = deferred<ReturnType<typeof compileTrackProject>>();
    vi.spyOn(workerClient, 'compileTrackProject').mockImplementationOnce(() => compileDef.promise);

    const valPromise = runValidationForCurrentState();
    await Promise.resolve();

    useStudioStore.getState().loadTemplate('alpine_hillclimb');
    expect(useStudioStore.getState().project.id).toBe('alpine_hillclimb');
    expect(useStudioStore.getState().m4.compiledCreateBundle).toBeNull();

    compileDef.resolve(clubCompiled);
    const res = await valPromise;
    expect(res).toBeNull();
    expect(useStudioStore.getState().m4.compiledCreateBundle).toBeNull();

    // Second check: mode switch from Create to Edit mid-validation
    const compileDef2 = deferred<ReturnType<typeof compileTrackProject>>();
    vi.spyOn(workerClient, 'compileTrackProject').mockImplementationOnce(() => compileDef2.promise);
    const valPromise2 = runValidationForCurrentState();
    await Promise.resolve();

    useStudioStore.getState().setMode('edit');
    compileDef2.resolve(clubCompiled);
    const res2 = await valPromise2;
    expect(res2).toBeNull();
  });

  it('STUDIO-LEAD-1: computeOrthonormalAcTransform snaps Float32 ULP sliver normal [1, 1.00000001e-4, 0] to upright and passes SPAWN_INVALID_ORIENTATION', () => {
    const tf = computeOrthonormalAcTransform([0, 0, 0], [1, 1.00000001e-4, 0], [0, 0, 1]);
    expect(Math.fround(tf.matrix[5]!)).toBeGreaterThan(1e-4);
    expect(tf.up).toEqual([0, 1, 0]);

    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const bundle = cloneTrackBundle(compiled.bundle);
    const parsed = parseKn5(bundle.files.get('club_circuit.kn5')!);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    parsed.scene.root.children.push({
      nodeClass: 1,
      name: 'AC_PIT_99',
      active: true,
      transform: tf.matrix,
      children: [],
    });
    bundle.files.set('club_circuit.kn5', writeKn5(parsed.scene, { sanitize: false }));
    const report = validateTrackBundle(bundle);
    expect(report.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_INVALID_ORIENTATION)).toBe(false);
  });

  it('ST-I2-01: executeValidationAutoFix preserves concurrent user edits in Edit Overlay, Edit Direct, and Create modes', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // (a) Edit Overlay Mode: concurrent writeUiMeta + writeExtConfig survive while BLACK_FLAG_TIME auto-fix runs
    const brokenOverlay = cloneTrackBundle(compiled.bundle);
    const surfs = parseSurfacesIni(getBundleTextFile(brokenOverlay, 'data/surfaces.ini')!);
    const grass = surfs.find((s) => s.key === 'GRASS');
    if (grass) grass.blackFlagTime = 0;
    setBundleTextFile(brokenOverlay, 'data/surfaces.ini', serializeSurfacesIni(surfs));
    await importTrackBundleIntoStore(brokenOverlay);

    const holdOverlayFix = deferred<TrackBundle>();
    const origApplyFix = workerClient.applyValidationAutoFix.bind(workerClient);
    let capturedArgs: [TrackBundle, string] | null = null;
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce((b, id) => {
      capturedArgs = [b, id];
      return holdOverlayFix.promise;
    });

    const fixPromiseOverlay = runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME);
    await new Promise((r) => setTimeout(r, 10));
    expect(capturedArgs).not.toBeNull();

    // Concurrent user edits while auto-fix is awaiting worker
    const curUi = readUiMeta(useStudioStore.getState());
    writeUiMeta({ ...curUi, name: 'USER_CONCURRENT_EDIT_NAME' });
    const extCfg = createEmptyExtConfig();
    extCfg.grassFx = { grassMaterials: ['MAT_GRASS'], occludingMaterials: ['MAT_ROAD'] };
    writeExtConfig(extCfg);

    const fixedOverlayRes = await origApplyFix(capturedArgs![0], capturedArgs![1]);
    holdOverlayFix.resolve(fixedOverlayRes);
    await fixPromiseOverlay;

    const afterOverlayBundle = useStudioStore.getState().m4.existingBundle!;
    expect(parseUiTrackJson(getBundleTextFile(afterOverlayBundle, 'ui/ui_track.json')!).name).toBe(
      'USER_CONCURRENT_EDIT_NAME',
    );
    expect(getBundleTextFile(afterOverlayBundle, 'extension/ext_config.ini')).toContain('[GRASS_FX]');
    const fixedGrass = parseSurfacesIni(getBundleTextFile(afterOverlayBundle, 'data/surfaces.ini')!).find(
      (s) => s.key === 'GRASS',
    );
    expect(fixedGrass?.blackFlagTime).toBeGreaterThan(0);

    // (b) Edit Direct Mode: concurrent placeAcObjectAtHit (AC_START_8) survives a non-KN5 INI auto-fix
    const brokenDirect = cloneTrackBundle(compiled.bundle);
    const surfs2 = parseSurfacesIni(getBundleTextFile(brokenDirect, 'data/surfaces.ini')!);
    const grass2 = surfs2.find((s) => s.key === 'GRASS');
    if (grass2) grass2.blackFlagTime = 0;
    setBundleTextFile(brokenDirect, 'data/surfaces.ini', serializeSurfacesIni(surfs2));
    await importTrackBundleIntoStore(brokenDirect);
    await toggleDirectEditMode();
    expect(useStudioStore.getState().m4.editMode).toBe('direct');

    const holdDirectFix = deferred<TrackBundle>();
    let capturedDirectArgs: [TrackBundle, string] | null = null;
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce((b, id) => {
      capturedDirectArgs = [b, id];
      return holdDirectFix.promise;
    });

    const fixPromiseDirect = runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME);
    await new Promise((r) => setTimeout(r, 10));
    expect(capturedDirectArgs).not.toBeNull();

    // Place AC_START in Direct Edit while INI auto-fix is awaiting
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_START' });
    const placedDirect = placeAcObjectAtHit({ point: [15, 0, 25], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(placedDirect.length).toBeGreaterThan(0);
    const placedName = placedDirect[0]!.name;

    const fixedDirectRes = await origApplyFix(capturedDirectArgs![0], capturedDirectArgs![1]);
    holdDirectFix.resolve(fixedDirectRes);
    await fixPromiseDirect;

    const directChildren = useStudioStore.getState().m4.kn5Scene!.root.children;
    expect(directChildren.some((c) => c.name === placedName)).toBe(true);

    // (c) Create Mode: concurrent map.ini override + uiMeta.country edit are preserved (auto-fix aborts cleanly)
    useStudioStore.getState().loadTemplate('club_circuit');
    useStudioStore.getState().setMode('create');
    useStudioStore.getState().replaceProjectWithHistory((draft) => {
      draft.uiMeta.name = '';
    });

    const holdCreateFix = deferred<TrackBundle>();
    let capturedCreateArgs: [TrackBundle, string] | null = null;
    vi.spyOn(workerClient, 'applyValidationAutoFix').mockImplementationOnce((b, id) => {
      capturedCreateArgs = [b, id];
      return holdCreateFix.promise;
    });

    const fixPromiseCreate = runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME);
    await new Promise((r) => setTimeout(r, 25));
    expect(capturedCreateArgs).not.toBeNull();

    writeMapIni({ ...readMapIni(useStudioStore.getState()), width: 777 });
    useStudioStore.getState().replaceProjectWithHistory((draft) => {
      draft.uiMeta.country = 'Japan';
    });

    const fixedCreateRes = await origApplyFix(capturedCreateArgs![0], capturedCreateArgs![1]);
    holdCreateFix.resolve(fixedCreateRes);
    const createResult = await fixPromiseCreate;

    expect(createResult).toBeNull();
    expect(useStudioStore.getState().project.uiMeta.country).toBe('Japan');
    expect(useStudioStore.getState().m4.createBundleFileOverrides['data/map.ini']).toBeDefined();
    expect(readMapIni(useStudioStore.getState()).width).toBe(777);
    expect(useStudioStore.getState().m4.activeAutoFixId).toBeNull();
  });

  it('ST-I2-02: catches worker crashes cleanly in importTrackZipOrKn5File, importTrackFromFolder, switchActiveEditLayout, and toggleDirectEditMode with error ioFeedback', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const zipBytes = packTrackZip(compiled.bundle);
    const zipFile = new File([new Uint8Array(zipBytes)], 'club_circuit.zip', { type: 'application/zip' });

    // 1. importTrackZipOrKn5File when parseKn5 rejects
    vi.spyOn(workerClient, 'parseKn5').mockRejectedValueOnce(new Error('Studio Web Worker crashed'));
    useStudioStore.getState().setIoFeedback(null);
    await expect(importTrackZipOrKn5File(zipFile)).resolves.toBeUndefined();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().ioFeedback?.message).toContain('Studio Web Worker crashed');

    // 2. importTrackFromFolder when parseKn5 rejects
    vi.spyOn(fsAccess, 'pickAndReadTrackFolder').mockResolvedValueOnce({
      status: 'ok',
      value: cloneTrackBundle(compiled.bundle),
    });
    vi.spyOn(workerClient, 'parseKn5').mockRejectedValueOnce(new Error('Folder parse worker crashed'));
    useStudioStore.getState().setIoFeedback(null);
    await expect(importTrackFromFolder()).resolves.toBeUndefined();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().ioFeedback?.message).toContain('Folder parse worker crashed');

    // 3. toggleDirectEditMode rollback when parseKn5 rejects
    await importTrackBundleIntoStore(compiled.bundle);
    await toggleDirectEditMode();
    useStudioStore.getState().patchM4State({ kn5Dirty: true });
    vi.spyOn(workerClient, 'parseKn5').mockRejectedValueOnce(new Error('Rollback parse worker crashed'));
    useStudioStore.getState().setIoFeedback(null);
    await expect(toggleDirectEditMode()).resolves.toBeUndefined();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().ioFeedback?.message).toContain('Rollback parse worker crashed');

    // 4. switchActiveEditLayout when writeKn5 rejects while flushing dirty Direct KN5
    const multiBundle = cloneTrackBundle(compiled.bundle);
    multiBundle.layoutId = 'gp';
    multiBundle.files.set('short.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!));
    setBundleTextFile(
      multiBundle,
      'models_gp.ini',
      serializeModelsIni({
        models: [{ file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      }),
    );
    setBundleTextFile(
      multiBundle,
      'models_short.ini',
      serializeModelsIni({
        models: [{ file: 'short.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      }),
    );
    await importTrackBundleIntoStore(multiBundle);
    await toggleDirectEditMode();
    useStudioStore.getState().patchM4State({ kn5Dirty: true });
    vi.spyOn(workerClient, 'writeKn5').mockRejectedValueOnce(new Error('Layout writeKn5 worker crashed'));
    useStudioStore.getState().setIoFeedback(null);
    await expect(switchActiveEditLayout('short')).resolves.toBeUndefined();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().ioFeedback?.message).toContain('Layout writeKn5 worker crashed');
  });

  it('ST-I2-03: AiMapPanel composes [MODEL_0] POSITION/ROTATION/SCALE world matrix matching validateTrackBundle & FIX_AI_ALIGN_POINT0', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    await importTrackBundleIntoStore(compiled.bundle);

    // 1. Offset [MODEL_0] by +100m on X with unshifted AI -> AiMapPanel MUST show 100.00 m (not 0.00 m)
    writeModelsIni({
      models: [{ file: 'club_circuit.kn5', position: [100, 0, 0], rotation: [0, 0, 0] }],
      dynamicObjects: [],
    });

    const { rerender } = render(<AiMapPanel />);
    expect(screen.getByText(/100\.00 m/)).toBeTruthy();

    // 2. Shift fast_lane.ai by +100m X (matching [MODEL_0]) and rotate Point 0 away from AC_TIME_0
    const shiftedBundle = cloneTrackBundle(useStudioStore.getState().m4.existingBundle!);
    const ai = parseAiSpline(shiftedBundle.files.get('ai/fast_lane.ai')!);
    const shiftIdx = Math.min(20, Math.floor(ai.idealPoints.length / 4));
    const n = ai.idealPoints.length;
    const rotatedIdeal = [];
    const rotatedDetail = [];
    let accLen = 0;
    for (let i = 0; i < n; i++) {
      const src = (shiftIdx + i) % n;
      const p = ai.idealPoints[src]!;
      const d = ai.detailPoints[src]!;
      const x = p.x + 100;
      if (i > 0) {
        const prev = rotatedIdeal[i - 1]!;
        accLen += Math.hypot(x - prev.x, p.y - prev.y, p.z - prev.z);
      }
      rotatedIdeal.push({ x, y: p.y, z: p.z, length: accLen, id: i });
      rotatedDetail.push({ ...d, length: accLen });
    }
    ai.idealPoints = rotatedIdeal;
    ai.detailPoints = rotatedDetail;
    shiftedBundle.files.set('ai/fast_lane.ai', writeAiSpline(ai));
    await importTrackBundleIntoStore(shiftedBundle);

    rerender(<AiMapPanel />);
    // Before auto-fix, Point 0 is desynced from shifted AC_TIME_0 (non-zero distance)
    expect(screen.queryByText(/Point 0 → AC_TIME_0: 0\.00 m/)).toBeNull();
    expect(validateTrackBundle(shiftedBundle).errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(true);

    // Run FIX_AI_ALIGN_POINT0 -> both validator and AiMapPanel agree on 0.00 m and 0 errors
    const report = await runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0);
    expect(report?.errors.length).toBe(0);
    rerender(<AiMapPanel />);
    expect(screen.getByText(/0\.00 m/)).toBeTruthy();
  });

  it('ST-I2-04: buildEffectiveEditBundle and Create-Mode auto-fix evict case-variant duplicate keys (OVERLAY_OVERLAY.KN5 and DATA/MAP.INI)', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // (a) Edit Mode: uppercase OVERLAY_OVERLAY.KN5 evicted when compiling overlay_overlay.kn5
    const upperOvl = cloneTrackBundle(compiled.bundle);
    upperOvl.files.set('OVERLAY_OVERLAY.KN5', new Uint8Array([1, 2, 3, 4]));
    await importTrackBundleIntoStore(upperOvl);
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_PIT' });
    placeAcObjectAtHit({ point: [0, 0, 0], normal: [0, 1, 0], meshName: '1ROAD_0' });

    const effEdit = await buildEffectiveEditBundle(useStudioStore.getState().m4, workerClient);
    const ovlKeys = Array.from(effEdit.files.keys()).filter(
      (k) => k.toLowerCase() === 'overlay_overlay.kn5',
    );
    expect(ovlKeys).toHaveLength(1);
    expect(effEdit.files.get(ovlKeys[0]!)!.byteLength).toBeGreaterThan(4);

    // (b) Create Mode: pre-seeded uppercase DATA/MAP.INI evicted when FIX_MAP_SYNC_DIMENSIONS writes data/map.ini
    useStudioStore.getState().loadTemplate('club_circuit');
    useStudioStore.getState().setMode('create');
    useStudioStore.getState().patchM4State({
      createBundleFileOverrides: {
        'DATA/MAP.INI': new TextEncoder().encode('[PARAMETERS]\nWIDTH=12.5\nHEIGHT=12.5\nSCALE_FACTOR=1\n'),
      },
    });
    await runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
    const mapKeys = Object.keys(useStudioStore.getState().m4.createBundleFileOverrides).filter(
      (k) => k.toLowerCase() === 'data/map.ini',
    );
    expect(mapKeys).toHaveLength(1);
  });

  it('ST-I2-05: deriveRoadForwardDirection handles 2-point, 3-point 1km, 10-point 18m open AI splines and coincident-endpoint closed loops without 180-deg flip', () => {
    const proj = createStarterTemplate('club_circuit');
    const makeAiBundle = (pts: [number, number, number][]): TrackBundle => {
      let dist = 0;
      const idealPoints = pts.map(([x, y, z], i) => {
        if (i > 0) {
          const [px, py, pz] = pts[i - 1]!;
          dist += Math.hypot(x - px, y - py, z - pz);
        }
        return { x, y, z, length: dist, id: i };
      });
      const detailPoints = idealPoints.map((p) => ({
        speed: 30,
        gas: 1,
        brake: 0,
        obsoleteLatG: 0,
        radius: 999,
        sideLeft: 5,
        sideRight: 5,
        camber: 0,
        direction: 0,
        normal: [0, 1, 0] as [number, number, number],
        length: p.length,
        forwardVector: [0, 0, 1] as [number, number, number],
        tag: 0,
        grade: 0,
      }));
      const spline: AiSpline = {
        version: 7,
        lapTime: 0,
        sampleCount: idealPoints.length,
        idealPoints,
        detailPoints,
        hasGrid: false,
      };
      return {
        trackId: 'test_ai',
        files: new Map<string, Uint8Array>([['ai/fast_lane.ai', writeAiSpline(spline)]]),
      };
    };

    // 1. 2-point open spline
    const dir2 = deriveRoadForwardDirection([0, 0, 10], 'edit', proj, makeAiBundle([[0, 0, 0], [0, 0, 10]]));
    expect(dir2[2]).toBeGreaterThan(0.99);

    // 2. 3-point 1km open spline
    const dir3 = deriveRoadForwardDirection(
      [0, 0, 1000],
      'edit',
      proj,
      makeAiBundle([[0, 0, 0], [0, 0, 500], [0, 0, 1000]]),
    );
    expect(dir3[2]).toBeGreaterThan(0.99);

    // 3. 10-point 18m short open spline
    const pts10: [number, number, number][] = Array.from({ length: 10 }, (_, i) => [0, 0, i * 2]);
    const dir10 = deriveRoadForwardDirection([0, 0, 18], 'edit', proj, makeAiBundle(pts10));
    expect(dir10[2]).toBeGreaterThan(0.99);

    // 4. Coincident-endpoint closed circle loop at last point falls back cleanly to forward tangent
    const circlePts: [number, number, number][] = [];
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      circlePts.push([Math.sin(a) * 50, 0, Math.cos(a) * 50]);
    }
    const dirCircleLast = deriveRoadForwardDirection(
      [circlePts[16]![0], 0, circlePts[16]![2]],
      'edit',
      proj,
      makeAiBundle(circlePts),
    );
    expect(dirCircleLast[0]).toBeGreaterThan(0.8);
  });

  it('Polish: CsvListInput Enter skips redundant history commit and mergeKn5SceneWithOverlay preserves root transform & negative materialId', () => {
    const onCommit = vi.fn();
    render(<CsvListInput values={['circuit']} onCommit={onCommit} testId="csv-polish-input" />);
    const input = screen.getByTestId('csv-polish-input') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'circuit, trackday' } });
    expect(onCommit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: 'Enter' });
    // Already committed on change -> Enter must NOT fire a duplicate commit
    expect(onCommit).toHaveBeenCalledTimes(1);

    // mergeKn5SceneWithOverlay preserves negative materialId and copies overlayScene.root.transform
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const ovScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 42, 0, 0, 1]),
        children: [
          {
            nodeClass: 2,
            name: 'NEG_MAT_MESH',
            active: true,
            castShadows: false,
            isVisible: true,
            isTransparent: false,
            vertexCount: 0,
            positions: new Float32Array(0),
            normals: new Float32Array(0),
            uvs: new Float32Array(0),
            tangents: new Float32Array(0),
            indices: new Uint16Array(0),
            materialId: -1,
            layer: 0,
            lodIn: 0,
            lodOut: 0,
            boundingSphereCenter: [0, 0, 0],
            boundingSphereRadius: 0,
            isRenderable: false,
            children: [],
          },
        ],
      },
    };
    const merged = mergeKn5SceneWithOverlay(compiled.mainScene, ovScene);
    const ovRoot = merged.root.children.find((c) => c.name.startsWith('OVERLAY_ROOT')) as Kn5DummyNode;
    expect(ovRoot.transform[12]).toBe(42);
    const negMesh = ovRoot.children[0]!;
    expect(negMesh.nodeClass === 2 && negMesh.materialId).toBe(-1);
  });

  it('ST-I3-01: buildEffectiveEditBundle & exportTrackAsGlb preserve prior persisted overlay KN5 across single-layout round-trip, multi-layout, replaceable timing gates, and corrupt fallback', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // 1. Single-layout round-trip: place AC_PIT_8 -> export CM .zip -> re-import -> place AC_PIT_9 -> export & validate
    await importTrackBundleIntoStore(compiled.bundle);
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_PIT' });
    const placed8 = placeAcObjectAtHit({ point: [10, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(placed8[0]?.name).toBe('AC_PIT_8');

    const zip1 = await exportTrackAsCmZip();
    expect(zip1).not.toBeNull();
    const unpacked1 = unpackTrackZip(zip1!);
    expect(validateTrackBundle(unpacked1).errors).toHaveLength(0);
    expect(unpacked1.files.has('overlay_overlay.kn5')).toBe(true);

    // Re-import exported bundle -> place AC_PIT_9 -> buildEffectiveEditBundle
    await importTrackBundleIntoStore(unpacked1);
    expect(useStudioStore.getState().m4.overlayObjects).toHaveLength(0);
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_PIT' });
    const placed9 = placeAcObjectAtHit({ point: [20, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(placed9[0]?.name).toBe('AC_PIT_9');

    const eff2 = await buildEffectiveEditBundle(useStudioStore.getState().m4, workerClient);
    const ovl2Parsed = parseKn5(eff2.files.get('overlay_overlay.kn5')!);
    expect(ovl2Parsed.ok).toBe(true);
    if (ovl2Parsed.ok) {
      const childNames = ovl2Parsed.scene.root.children.map((c) => c.name);
      expect(childNames).toContain('AC_PIT_8');
      expect(childNames).toContain('AC_PIT_9');
      expect(childNames.some((n) => n.toUpperCase().startsWith('OVERLAY_ROOT'))).toBe(false);
    }
    const ui2 = parseUiTrackJson(getBundleTextFile(eff2, 'ui/ui_track.json')!);
    expect(ui2.pitboxes).toBe('10');
    expect(validateTrackBundle(eff2).errors).toHaveLength(0);

    // Also verify exportTrackAsGlb preserves BOTH persisted AC_PIT_8 and live AC_PIT_9 without mutating store scene
    const baseChildrenBeforeGlb = useStudioStore.getState().m4.kn5Scene!.root.children.length;
    const glbBytes = await exportTrackAsGlb();
    expect(glbBytes).not.toBeNull();
    const dv = new DataView(glbBytes!.buffer, glbBytes!.byteOffset, glbBytes!.byteLength);
    const jsonLen = dv.getUint32(12, true);
    const gltf = JSON.parse(new TextDecoder().decode(glbBytes!.subarray(20, 20 + jsonLen))) as {
      nodes: { name?: string }[];
    };
    const glbNames = gltf.nodes.map((n) => n.name);
    expect(glbNames).toContain('AC_PIT_8');
    expect(glbNames).toContain('AC_PIT_9');
    expect(useStudioStore.getState().m4.kn5Scene!.root.children.length).toBe(baseChildrenBeforeGlb);

    // 2. Multi-layout gp: existing overlay_gp.kn5 with AC_PIT_8 + prior AC_TIME_0_L/R; place AC_START_8 + override AC_TIME_0
    const gpBundle: TrackBundle = {
      trackId: 'multi_ovl',
      layoutId: 'gp',
      files: new Map<string, Uint8Array>([
        ['multi_ovl.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!)],
        [
          'overlay_gp.kn5',
          writeKn5({
            version: 5,
            textures: [],
            materials: [],
            root: {
              nodeClass: 1,
              name: 'OVERLAY_ROOT',
              active: true,
              transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
              children: [
                {
                  nodeClass: 1,
                  name: 'AC_PIT_8',
                  active: true,
                  transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0.6, 5, 1]),
                  children: [],
                },
                {
                  nodeClass: 1,
                  name: 'AC_TIME_0_L',
                  active: true,
                  transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -7, 0.6, 0, 1]),
                  children: [],
                },
                {
                  nodeClass: 1,
                  name: 'AC_TIME_0_R',
                  active: true,
                  transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 0.6, 0, 1]),
                  children: [],
                },
              ],
            },
          }),
        ],
        [
          'models_gp.ini',
          new TextEncoder().encode(
            '[MODEL_0]\nFILE=multi_ovl.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n\n[MODEL_1]\nFILE=overlay_gp.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n',
          ),
        ],
        ['gp/data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini')!)],
        ['ui/gp/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json')!)],
      ]),
    };

    await importTrackBundleIntoStore(gpBundle);
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_START' });
    const placedStart = placeAcObjectAtHit({ point: [30, 0, 30], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(placedStart[0]?.name).toBe('AC_START_8');

    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_TIME_0' });
    placeAcObjectAtHit({ point: [40, 0, 50], normal: [0, 1, 0], meshName: '1ROAD_0' });

    const effGp = await buildEffectiveEditBundle(useStudioStore.getState().m4, workerClient);
    const gpParsed = parseKn5(effGp.files.get('overlay_gp.kn5')!);
    expect(gpParsed.ok).toBe(true);
    if (gpParsed.ok) {
      const gpChildren = gpParsed.scene.root.children;
      const names = gpChildren.map((c) => c.name);
      expect(names).toContain('AC_PIT_8');
      expect(names).toContain('AC_START_8');
      // Overridden AC_TIME_0_L/R must appear exactly once each at the new coordinates (~40, 50)
      const timeLNodes = gpChildren.filter((c) => c.name.toUpperCase() === 'AC_TIME_0_L');
      const timeRNodes = gpChildren.filter((c) => c.name.toUpperCase() === 'AC_TIME_0_R');
      expect(timeLNodes).toHaveLength(1);
      expect(timeRNodes).toHaveLength(1);
      const lNode = timeLNodes[0] as Kn5DummyNode;
      const rNode = timeRNodes[0] as Kn5DummyNode;
      const midX = (lNode.transform[12]! + rNode.transform[12]!) * 0.5;
      const midZ = (lNode.transform[14]! + rNode.transform[14]!) * 0.5;
      expect(Math.hypot(midX - 40, midZ - 50)).toBeLessThan(0.1);
    }

    // 3. Corrupt uppercase OVERLAY_OVERLAY.KN5 still cleanly falls back and evicts case variant
    const corruptOvl = cloneTrackBundle(compiled.bundle);
    corruptOvl.files.set('OVERLAY_OVERLAY.KN5', new Uint8Array([1, 2, 3, 4]));
    await importTrackBundleIntoStore(corruptOvl);
    useStudioStore.getState().patchM4State({ selectedPlacementType: 'AC_PIT' });
    placeAcObjectAtHit({ point: [0, 0, 0], normal: [0, 1, 0], meshName: '1ROAD_0' });
    const effCorrupt = await buildEffectiveEditBundle(useStudioStore.getState().m4, workerClient);
    const keys = Array.from(effCorrupt.files.keys()).filter((k) => k.toLowerCase() === 'overlay_overlay.kn5');
    expect(keys).toHaveLength(1);
    expect(parseKn5(effCorrupt.files.get(keys[0]!)!).ok).toBe(true);
  });

  it('ST-I3-02: AiMapPanel iterates persisted sibling [MODEL_1..k] KN5s with buildModelEntryMatrix matching validateTrackBundle & FIX_AI_ALIGN_POINT0', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const ai = parseAiSpline(compiled.bundle.files.get('ai/fast_lane.ai')!);
    const p0 = ai.idealPoints[0]!;
    const targetIdx = Math.min(40, Math.floor(ai.idealPoints.length / 3));
    const targetPt = ai.idealPoints[targetIdx]!;
    const expectedDist = Math.hypot(p0.x - targetPt.x, p0.z - targetPt.z);
    expect(expectedDist).toBeGreaterThan(20);

    // Case A: Re-imported Overlay track where [MODEL_1] overlay_overlay.kn5 relocates AC_TIME_0_L/R
    const relocatedOverlayKn5 = writeKn5({
      version: 5,
      textures: [],
      materials: [],
      root: {
        nodeClass: 1,
        name: 'OVERLAY_ROOT',
        active: true,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        children: [
          {
            nodeClass: 1,
            name: 'AC_TIME_0_L',
            active: true,
            transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, targetPt.x - 6, targetPt.y + 0.6, targetPt.z, 1]),
            children: [],
          },
          {
            nodeClass: 1,
            name: 'AC_TIME_0_R',
            active: true,
            transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, targetPt.x + 6, targetPt.y + 0.6, targetPt.z, 1]),
            children: [],
          },
        ],
      },
    });

    const bundleA = cloneTrackBundle(compiled.bundle);
    bundleA.files.set('overlay_overlay.kn5', relocatedOverlayKn5);
    setBundleTextFile(
      bundleA,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'overlay_overlay.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      }),
    );

    expect(
      validateTrackBundle(bundleA).errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC),
    ).toBe(true);

    await importTrackBundleIntoStore(bundleA);
    const { rerender } = render(<AiMapPanel />);
    expect(screen.getByText(`${expectedDist.toFixed(2)} m`)).toBeTruthy();

    // Run FIX_AI_ALIGN_POINT0 -> both validator and AiMapPanel agree on 0.00 m and 0 errors
    const reportAfterFix = await runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0);
    expect(reportAfterFix?.errors).toHaveLength(0);
    rerender(<AiMapPanel />);
    expect(screen.getByText('0.00 m')).toBeTruthy();

    // Case B: AC_TIME_0_L/R exists ONLY in [MODEL_1] with non-zero [MODEL_1] POSITION offset
    const bundleB = cloneTrackBundle(compiled.bundle);
    const baseParsed = parseKn5(bundleB.files.get('club_circuit.kn5')!);
    expect(baseParsed.ok).toBe(true);
    if (!baseParsed.ok) return;
    baseParsed.scene.root.children = baseParsed.scene.root.children.filter(
      (c) => !/^AC_TIME_0_(L|R)$/i.test(c.name),
    );
    bundleB.files.set('club_circuit.kn5', writeKn5(baseParsed.scene, { sanitize: false }));

    const localGateKn5 = writeKn5({
      version: 5,
      textures: [],
      materials: [],
      root: {
        nodeClass: 1,
        name: 'OVERLAY_ROOT',
        active: true,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        children: [
          {
            nodeClass: 1,
            name: 'AC_TIME_0_L',
            active: true,
            transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -6, 0.6, 0, 1]),
            children: [],
          },
          {
            nodeClass: 1,
            name: 'AC_TIME_0_R',
            active: true,
            transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 6, 0.6, 0, 1]),
            children: [],
          },
        ],
      },
    });
    bundleB.files.set('layout_gp_objects.kn5', localGateKn5);
    setBundleTextFile(
      bundleB,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          {
            file: 'layout_gp_objects.kn5',
            position: [targetPt.x, targetPt.y, targetPt.z],
            rotation: [0, 0, 0],
          },
        ],
        dynamicObjects: [],
      }),
    );

    expect(
      validateTrackBundle(bundleB).errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC),
    ).toBe(true);

    await importTrackBundleIntoStore(bundleB);
    rerender(<AiMapPanel />);
    expect(screen.getByText(`${expectedDist.toFixed(2)} m`)).toBeTruthy();
  });
});
