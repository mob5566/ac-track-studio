import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  VALIDATION_AUTOFIX_IDS,
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  getBundleTextFile,
  parseKn5,
  parseMapIni,
  parseModelsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeMapIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
  unpackTrackZip,
  validateTrackBundle,
  writeKn5,
  type Kn5DummyNode,
  type Kn5Node,
  type TrackBundle,
} from '@ac-studio/core';
import { App } from '../src/App';
import { clearAutosaveProject } from '../src/persistence';
import { useStudioStore } from '../src/store';
import {
  buildExportBundleForCurrentMode,
  exportTrackAsCmZip,
  exportTrackAsGlb,
  importTrackBundleIntoStore,
  switchActiveEditLayout,
} from '../src/import-export';
import { placeAcObjectAtHit, removeOverlayObjectById } from '../src/objects';
import {
  invalidatePendingValidation,
  runValidationAutoFix,
  runValidationForCurrentState,
} from '../src/validator-hud';

function makeFakeEncryptedKn5(): Uint8Array {
  const header = new TextEncoder().encode('sc6969');
  const marker = new TextEncoder().encode('__AC_SHADERS_PATCH_KN5ENC_v1__');
  const out = new Uint8Array(256);
  out.set(header, 0);
  out[6] = 6;
  out.set(marker, out.byteLength - marker.byteLength);
  return out;
}

function bytesIdentical(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function collectAllNodeNames(node: Kn5Node, out: string[] = []): string[] {
  out.push(node.name);
  for (const child of node.children) {
    collectAllNodeNames(child, out);
  }
  return out;
}

function buildTwoLayoutBundle(baseTemplateId: 'club_circuit' = 'club_circuit'): {
  bundle: TrackBundle;
  baseKn5Bytes: Uint8Array;
} {
  const compiled = compileTrackProject(createStarterTemplate(baseTemplateId));
  const baseKn5Bytes = new Uint8Array(compiled.bundle.files.get(`${baseTemplateId}.kn5`)!);
  const bundle: TrackBundle = {
    trackId: 'multi_circuit',
    files: new Map<string, Uint8Array>(),
  };
  bundle.files.set('multi_circuit.kn5', new Uint8Array(baseKn5Bytes));

  for (const layout of ['gp', 'national'] as const) {
    setBundleTextFile(
      bundle,
      `models_${layout}.ini`,
      '[MODEL_0]\nFILE=multi_circuit.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n',
    );
    const ui = parseUiTrackJson(getBundleTextFile(compiled.bundle, 'ui/ui_track.json')!);
    ui.name = layout === 'gp' ? 'Multi Circuit GP' : 'Multi Circuit National';
    setBundleTextFile(bundle, `ui/${layout}/ui_track.json`, serializeUiTrackJson(ui));

    for (const [rel, data] of compiled.bundle.files.entries()) {
      if (rel.startsWith('data/')) {
        bundle.files.set(`${layout}/${rel}`, new Uint8Array(data));
      } else if (rel.startsWith('ai/')) {
        bundle.files.set(`${layout}/${rel}`, new Uint8Array(data));
      } else if (rel === 'map.png') {
        bundle.files.set(`${layout}/map.png`, new Uint8Array(data));
      }
    }
  }

  return { bundle, baseKn5Bytes };
}

describe('M4 Iteration 2 Regression Suite (Fixes #1-#7 + Polish)', () => {
  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    await clearAutosaveProject();
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Fix #1: isolates Edit Mode KN5/KN5ENC/overlay UI when switching back to Create Mode', async () => {
    render(<App />);

    // 1. Encrypted KN5ENC track: banner visible in Edit Mode, hidden upon switching to Create Mode
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const encryptedBundle = cloneTrackBundle(compiled.bundle);
    encryptedBundle.files.set('club_circuit.kn5', makeFakeEncryptedKn5());

    await importTrackBundleIntoStore(encryptedBundle);
    expect(screen.getByTestId('encrypted-kn5-banner')).toBeTruthy();

    fireEvent.click(screen.getByTestId('mode-create-btn'));
    expect(screen.queryByTestId('encrypted-kn5-banner')).toBeNull();

    // 2. Unencrypted Edit track + Edit overlay object -> switch to Create Mode
    await importTrackBundleIntoStore(compiled.bundle);
    act(() => {
      placeAcObjectAtHit({ point: [10, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    });
    const editOverlayName = useStudioStore.getState().m4.overlayObjects[0]!.name;
    expect(screen.getByTestId('outliner-node-ROOT')).toBeTruthy();
    expect(screen.getByTestId(`outliner-node-${editOverlayName}`)).toBeTruthy();

    // Switch back to Create Mode and place a Create Mode AC object
    fireEvent.click(screen.getByTestId('mode-create-btn'));
    act(() => {
      useStudioStore.getState().setSelectedPlacementType('AC_HOTLAP_START');
      placeAcObjectAtHit({ point: [0, 0, 0], normal: [0, 1, 0], meshName: '1ROAD_0' });
    });

    // Open Outliner in Create Mode: MUST show Create Mode placed object & Custom Texture Pack UI,
    // NEVER Edit Mode KN5 tree or Edit overlayObjects
    fireEvent.click(screen.getByTestId('tab-outliner'));
    expect(screen.queryByTestId('outliner-node-ROOT')).toBeNull();
    expect(screen.queryByTestId(`outliner-node-${editOverlayName}`)).toBeNull();
    expect(screen.getByTestId('outliner-node-AC_HOTLAP_START_0')).toBeTruthy();
    expect(screen.getByText(/Custom Texture Target Slot/i)).toBeTruthy();

    // Open Models tab in Create Mode: MUST NOT show Edit Mode Placed Overlay Objects section
    fireEvent.click(screen.getByTestId('tab-models'));
    expect(screen.queryByText('Placed Overlay Objects')).toBeNull();

    // Open AI/Map tab in Create Mode: MUST NOT compare Create fast_lane.ai against Edit kn5Scene
    await runValidationForCurrentState();
    fireEvent.click(screen.getByTestId('tab-ai'));
    expect(screen.queryByText('Point 0 → AC_TIME_0')).toBeNull();
  });

  it('Fix #2: Direct -> Overlay toggle restores pristine kn5Scene, clears kn5Dirty, re-syncs pitboxes, and keeps .glb & CM .zip consistent', async () => {
    render(<App />);
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const originalBaseBytes = new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!);
    const originalUi = parseUiTrackJson(getBundleTextFile(compiled.bundle, 'ui/ui_track.json')!);

    await importTrackBundleIntoStore(compiled.bundle);
    const originalShader = useStudioStore.getState().m4.kn5Scene!.materials[0]!.shaderName;

    // Unlock Direct Edit
    fireEvent.click(screen.getByTestId('btn-toggle-direct-edit'));
    expect(screen.getByTestId('edit-mode-badge').getAttribute('data-mode')).toBe('direct');

    // Mutate material shader AND place an AC_PIT directly in .kn5
    const shaderSelect = screen.getByTestId('material-shader-select') as HTMLSelectElement;
    fireEvent.change(shaderSelect, { target: { value: 'ksPerPixelReflection' } });
    expect(useStudioStore.getState().m4.kn5Scene!.materials[0]!.shaderName).toBe(
      'ksPerPixelReflection',
    );

    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    const directPlaced = placeAcObjectAtHit({
      point: [12, 0, 4],
      normal: [0, 1, 0],
      meshName: '1ROAD_0',
    });
    const directPitName = directPlaced[0]!.name;
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(true);
    expect(
      parseUiTrackJson(
        getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
      ).pitboxes,
    ).toBe(String(Number(originalUi.pitboxes) + 1));

    // Click Lock Overlay Mode -> restores pristine kn5Scene, resets kn5Dirty, re-syncs pitboxes
    fireEvent.click(screen.getByTestId('btn-toggle-direct-edit'));
    await waitFor(() => {
      expect(useStudioStore.getState().m4.editMode).toBe('overlay');
      expect(useStudioStore.getState().m4.kn5Dirty).toBe(false);
    });

    const restoredScene = useStudioStore.getState().m4.kn5Scene!;
    expect(restoredScene.materials[0]!.shaderName).toBe(originalShader);
    expect(collectAllNodeNames(restoredScene.root)).not.toContain(directPitName);

    const restoredUi = parseUiTrackJson(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
    );
    expect(restoredUi.pitboxes).toBe(originalUi.pitboxes);

    // Exported CM .zip has byte-identical base .kn5 and passes validation with 0 errors
    const zipBytes = await exportTrackAsCmZip();
    expect(zipBytes).not.toBeNull();
    const unpacked = unpackTrackZip(zipBytes!);
    expect(bytesIdentical(unpacked.files.get('club_circuit.kn5')!, originalBaseBytes)).toBe(true);
    expect(validateTrackBundle(unpacked, { target: 'vanilla' }).errors).toHaveLength(0);

    // .glb exports from pristine scene cleanly
    const glbBytes = await exportTrackAsGlb();
    expect(glbBytes).not.toBeNull();
    expect(String.fromCharCode(glbBytes![0]!, glbBytes![1]!, glbBytes![2]!, glbBytes![3]!)).toBe(
      'glTF',
    );
  });

  it('Fix #3: preserves per-layout overlays, dirty Direct KN5 across layout switches, and keeps active tab on tab-ui-meta', async () => {
    render(<App />);
    const { bundle: twoLayout, baseKn5Bytes } = buildTwoLayoutBundle();
    await importTrackBundleIntoStore(twoLayout);

    expect(useStudioStore.getState().m4.existingBundle?.layoutId).toBe('gp');

    // Place AC_PIT on `gp`
    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    const gpPlaced = placeAcObjectAtHit({
      point: [14, 0, 6],
      normal: [0, 1, 0],
      meshName: '1ROAD_0',
    });
    const gpPitName = gpPlaced[0]!.name;

    // Open UI Meta tab and switch layout-selector from `gp` -> `national`
    fireEvent.click(screen.getByTestId('tab-ui-meta'));
    expect(useStudioStore.getState().activeTab).toBe('ui-meta');

    const selector = screen.getByTestId('layout-selector') as HTMLSelectElement;
    fireEvent.change(selector, { target: { value: 'national' } });

    await waitFor(() => {
      expect(useStudioStore.getState().m4.existingBundle?.layoutId).toBe('national');
    });

    // MUST stay on tab-ui-meta (NOT forcibly kicked back to tab-outliner!)
    expect(useStudioStore.getState().activeTab).toBe('ui-meta');
    const nameInput = screen.getByTestId('ui-track-name-input') as HTMLInputElement;
    expect(nameInput.value).toBe('Multi Circuit National');

    // Edit `national` name and export CM .zip while on `national`
    fireEvent.change(nameInput, { target: { value: 'Multi Circuit National Edited' } });
    const exportedZip = await exportTrackAsCmZip();
    expect(exportedZip).not.toBeNull();
    const unpacked = unpackTrackZip(exportedZip!);

    // Base .kn5 is 100% byte-for-byte identical
    expect(bytesIdentical(unpacked.files.get('multi_circuit.kn5')!, baseKn5Bytes)).toBe(true);

    // BOTH `gp` overlay AND `national` metadata edit are exported cleanly
    expect(unpacked.files.has('overlay_gp.kn5')).toBe(true);
    const gpModels = parseModelsIni(getBundleTextFile(unpacked, 'models_gp.ini')!);
    expect(gpModels.models.map((m) => m.file)).toContain('overlay_gp.kn5');
    const gpOverlayParsed = parseKn5(unpacked.files.get('overlay_gp.kn5')!);
    expect(gpOverlayParsed.ok).toBe(true);
    if (gpOverlayParsed.ok) {
      expect(collectAllNodeNames(gpOverlayParsed.scene.root)).toContain(gpPitName);
    }

    const natUi = parseUiTrackJson(getBundleTextFile(unpacked, 'ui/national/ui_track.json')!);
    expect(natUi.name).toBe('Multi Circuit National Edited');

    // BOTH layouts validate with 0 errors!
    const gpReport = validateTrackBundle(
      { ...unpacked, layoutId: 'gp' },
      { target: 'vanilla' },
    );
    const natReport = validateTrackBundle(
      { ...unpacked, layoutId: 'national' },
      { target: 'vanilla' },
    );
    expect(gpReport.errors).toHaveLength(0);
    expect(natReport.errors).toHaveLength(0);

    // Switch back to `gp`: stays on tab-ui-meta, retains `gpPitName` in outliner, and next AC_PIT increments!
    fireEvent.change(screen.getByTestId('layout-selector'), { target: { value: 'gp' } });
    await waitFor(() => {
      expect(useStudioStore.getState().m4.existingBundle?.layoutId).toBe('gp');
    });
    expect(useStudioStore.getState().activeTab).toBe('ui-meta');

    fireEvent.click(screen.getByTestId('tab-outliner'));
    expect(screen.getByTestId(`outliner-node-${gpPitName}`)).toBeTruthy();

    const gpPlaced2 = placeAcObjectAtHit({
      point: [18, 0, 8],
      normal: [0, 1, 0],
      meshName: '1ROAD_0',
    });
    expect(gpPlaced2[0]!.name).not.toBe(gpPitName);
    expect(useStudioStore.getState().m4.overlayObjects.map((o) => o.name)).toContain(gpPitName);
    expect(useStudioStore.getState().m4.overlayObjects.map((o) => o.name)).toContain(
      gpPlaced2[0]!.name,
    );

    // Also test flushing dirty Direct Edit KN5 when switching to a layout with a DIFFERENT base .kn5
    const diffKn5Bundle = cloneTrackBundle(twoLayout);
    diffKn5Bundle.files.set('gp_only.kn5', new Uint8Array(baseKn5Bytes));
    diffKn5Bundle.files.set('nat_only.kn5', new Uint8Array(baseKn5Bytes));
    diffKn5Bundle.files.delete('multi_circuit.kn5');
    setBundleTextFile(
      diffKn5Bundle,
      'models_gp.ini',
      '[MODEL_0]\nFILE=gp_only.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n',
    );
    setBundleTextFile(
      diffKn5Bundle,
      'models_national.ini',
      '[MODEL_0]\nFILE=nat_only.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n',
    );

    await importTrackBundleIntoStore(diffKn5Bundle);
    useStudioStore.getState().patchM4State({ editMode: 'direct' });
    const gpScene = useStudioStore.getState().m4.kn5Scene!;
    useStudioStore.getState().patchM4State({
      kn5Scene: {
        ...gpScene,
        materials: gpScene.materials.map((m, i) =>
          i === 0 ? { ...m, shaderName: 'ksPerPixelReflection' } : m,
        ),
      },
      kn5Dirty: true,
    });

    await switchActiveEditLayout('national');
    expect(useStudioStore.getState().m4.baseKn5Path).toBe('nat_only.kn5');
    const flushedGpKn5 = parseKn5(
      useStudioStore.getState().m4.existingBundle!.files.get('gp_only.kn5')!,
    );
    expect(flushedGpKn5.ok).toBe(true);
    if (flushedGpKn5.ok) {
      expect(flushedGpKn5.scene.materials[0]!.shaderName).toBe('ksPerPixelReflection');
    }
  });

  it('Fix #4: matches overlay filename case-insensitively and never overwrites trailing non-overlay [MODEL_n] files', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const bundle = cloneTrackBundle(compiled.bundle);
    const sentinelTreesBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4, 5, 6]);
    bundle.files.set('trees.kn5', new Uint8Array(sentinelTreesBytes));
    bundle.files.set('overlay_overlay.kn5', new Uint8Array([0x01, 0x02]));
    setBundleTextFile(
      bundle,
      'models.ini',
      [
        '[MODEL_0]',
        'FILE=club_circuit.kn5',
        'POSITION=0,0,0',
        'ROTATION=0,0,0',
        '',
        '[MODEL_1]',
        'FILE=overlay_overlay.kn5',
        'POSITION=0,0,0',
        'ROTATION=0,0,0',
        '',
        '[MODEL_2]',
        'FILE=trees.kn5',
        'POSITION=0,0,0',
        'ROTATION=0,0,0',
        '',
      ].join('\n'),
    );

    await importTrackBundleIntoStore(bundle);
    placeAcObjectAtHit({ point: [15, 0, 5], normal: [0, 1, 0], meshName: '1ROAD_0' });

    const { bundle: exported } = await buildExportBundleForCurrentMode();
    expect(bytesIdentical(exported.files.get('trees.kn5')!, sentinelTreesBytes)).toBe(true);
    const parsedOverlay = parseKn5(exported.files.get('overlay_overlay.kn5')!);
    expect(parsedOverlay.ok).toBe(true);
  });

  it('Fix #5: recursively replaces nested AC_HOTLAP_START_0 and AC_TIME_0_L/R in Direct Edit without _1 duplicates', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const parsedBase = parseKn5(compiled.bundle.files.get('club_circuit.kn5')!);
    expect(parsedBase.ok).toBe(true);
    if (!parsedBase.ok) throw new Error('Expected base KN5 to parse');

    // Move AC_HOTLAP_START_0, AC_TIME_0_L, AC_TIME_0_R inside a nested SPAWNS_GROUP dummy
    const nestedTargets = new Set(['AC_HOTLAP_START_0', 'AC_TIME_0_L', 'AC_TIME_0_R']);
    const movedNodes: Kn5Node[] = [];
    const remainingChildren: Kn5Node[] = [];
    for (const child of parsedBase.scene.root.children) {
      if (nestedTargets.has(child.name.toUpperCase())) {
        movedNodes.push(child);
      } else {
        remainingChildren.push(child);
      }
    }
    const spawnsGroup: Kn5DummyNode = {
      nodeClass: 1,
      name: 'SPAWNS_GROUP',
      active: true,
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      children: movedNodes,
    };
    const nestedScene = {
      ...parsedBase.scene,
      root: {
        ...parsedBase.scene.root,
        children: [...remainingChildren, spawnsGroup],
      },
    };

    const nestedBundle = cloneTrackBundle(compiled.bundle);
    nestedBundle.files.set('club_circuit.kn5', writeKn5(nestedScene));

    await importTrackBundleIntoStore(nestedBundle);
    useStudioStore.getState().patchM4State({ editMode: 'direct' });

    // Replace AC_HOTLAP_START_0 and AC_TIME_0_L/R directly
    useStudioStore.getState().setSelectedPlacementType('AC_HOTLAP_START');
    placeAcObjectAtHit({ point: [20, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    useStudioStore.getState().setSelectedPlacementType('AC_TIME_0');
    placeAcObjectAtHit({ point: [25, 0, 12], normal: [0, 1, 0], meshName: '1ROAD_0' });

    const { bundle: exported } = await buildExportBundleForCurrentMode();
    const repacked = parseKn5(exported.files.get('club_circuit.kn5')!);
    expect(repacked.ok).toBe(true);
    if (!repacked.ok) throw new Error('Expected repacked KN5 to parse');

    const names = collectAllNodeNames(repacked.scene.root);
    expect(names.filter((n) => n === 'AC_HOTLAP_START_0')).toHaveLength(1);
    expect(names.filter((n) => n.startsWith('AC_HOTLAP_START_0_'))).toHaveLength(0);
    expect(names.filter((n) => n === 'AC_TIME_0_L')).toHaveLength(1);
    expect(names.filter((n) => n === 'AC_TIME_0_R')).toHaveLength(1);
    expect(names.filter((n) => n.startsWith('AC_TIME_0_L_'))).toHaveLength(0);
    expect(names.filter((n) => n.startsWith('AC_TIME_0_R_'))).toHaveLength(0);
  });

  it('Fix #6: drops stale validation via generation guard, serializes concurrent auto-fixes, and bumps bundleRevision on Create-mode override fixes', async () => {
    // Part A: Stale validation race dropped via invalidatePendingValidation()
    useStudioStore.getState().setValidationReport(null);
    const stalePromise = runValidationForCurrentState();
    invalidatePendingValidation();
    const staleResult = await stalePromise;
    expect(staleResult).toBeNull();
    expect(useStudioStore.getState().m4.validationReport).toBeNull();

    // Part B: Concurrent auto-fix serialization on Edit bundle with 2 surface errors
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const broken = cloneTrackBundle(compiled.bundle);
    const surfaces = parseSurfacesIni(getBundleTextFile(broken, 'data/surfaces.ini')!);
    const grass = surfaces.find((s) => s.key === 'GRASS')!;
    grass.blackFlagTime = 0;
    const pitIdx = surfaces.findIndex((s) => s.key === 'PIT');
    const [pitSurf] = surfaces.splice(pitIdx, 1);
    surfaces.unshift(pitSurf!);
    setBundleTextFile(broken, 'data/surfaces.ini', serializeSurfacesIni(surfaces));

    await importTrackBundleIntoStore(broken);
    const [r1, r2] = await Promise.all([
      runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME),
      runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_SURFACE_PIT_ORDER),
    ]);
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r2!.errors).toHaveLength(0);

    const fixedSurfaces = parseSurfacesIni(
      getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'data/surfaces.ini')!,
    );
    expect(fixedSurfaces.find((s) => s.key === 'GRASS')!.blackFlagTime).toBeGreaterThan(0);
    const fixedPitIdx = fixedSurfaces.findIndex((s) => s.key === 'PIT');
    const fixedRoadIdx = fixedSurfaces.findIndex((s) => s.key === 'ROAD');
    expect(fixedPitIdx).toBeGreaterThan(fixedRoadIdx);

    // Part C: Create-mode file-override auto-fix bumps bundleRevision
    useStudioStore.getState().resetStudio('club_circuit');
    const badMap = serializeMapIni({
      width: 123,
      height: 456,
      margin: 20,
      scaleFactor: 1,
      maxSize: 1600,
      xOffset: 0,
      zOffset: 0,
      drawingSize: 10,
    });
    useStudioStore.getState().patchM4State({
      createBundleFileOverrides: {
        'data/map.ini': new TextEncoder().encode(badMap),
      },
    });
    const revBefore = useStudioStore.getState().m4.bundleRevision;
    const mapFixReport = await runValidationAutoFix(
      VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS,
    );
    expect(mapFixReport).not.toBeNull();
    expect(mapFixReport!.errors).toHaveLength(0);
    expect(useStudioStore.getState().m4.bundleRevision).toBeGreaterThan(revBefore);
    const syncedMapIni = parseMapIni(
      new TextDecoder('utf-8').decode(
        useStudioStore.getState().m4.createBundleFileOverrides['data/map.ini']!,
      ),
    );
    expect(syncedMapIni.width).not.toBe(123);
    expect(syncedMapIni.height).not.toBe(456);
  });

  it('Fix #7: Edit-mode auto-fix never bakes ephemeral overlay into existingBundle and removing AC_PIT overlay re-syncs pitboxes', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const broken = cloneTrackBundle(compiled.bundle);
    const originalPitboxes = parseUiTrackJson(
      getBundleTextFile(broken, 'ui/ui_track.json')!,
    ).pitboxes;

    const surfaces = parseSurfacesIni(getBundleTextFile(broken, 'data/surfaces.ini')!);
    surfaces.find((s) => s.key === 'GRASS')!.blackFlagTime = 0;
    setBundleTextFile(broken, 'data/surfaces.ini', serializeSurfacesIni(surfaces));

    await importTrackBundleIntoStore(broken);

    // Place an overlay AC_PIT
    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    placeAcObjectAtHit({ point: [15, 0, 5], normal: [0, 1, 0], meshName: '1ROAD_0' });
    const placedOverlay = useStudioStore.getState().m4.overlayObjects[0]!;
    expect(
      parseUiTrackJson(
        getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
      ).pitboxes,
    ).toBe(String(Number(originalPitboxes) + 1));

    // Apply Edit-mode auto-fix while ephemeral overlay is present
    const report = await runValidationAutoFix(VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME);
    expect(report).not.toBeNull();
    expect(report!.errors).toHaveLength(0);

    // existingBundle MUST NOT have baked overlay_overlay.kn5 or injected it into models.ini
    const existingAfterFix = useStudioStore.getState().m4.existingBundle!;
    expect(existingAfterFix.files.has('overlay_overlay.kn5')).toBe(false);
    const rawModelsText = getBundleTextFile(existingAfterFix, 'models.ini');
    if (rawModelsText) {
      expect(parseModelsIni(rawModelsText).models.map((m) => m.file)).not.toContain(
        'overlay_overlay.kn5',
      );
    }

    // Remove the AC_PIT overlay -> ui_track.json pitboxes decrements back to original
    removeOverlayObjectById(placedOverlay.id);
    expect(useStudioStore.getState().m4.overlayObjects).toHaveLength(0);
    expect(
      parseUiTrackJson(
        getBundleTextFile(useStudioStore.getState().m4.existingBundle!, 'ui/ui_track.json')!,
      ).pitboxes,
    ).toBe(originalPitboxes);

    // Exported CM .zip contains NO stale overlay_overlay.kn5 and validates with 0 errors
    const zipBytes = await exportTrackAsCmZip();
    expect(zipBytes).not.toBeNull();
    const unpacked = unpackTrackZip(zipBytes!);
    expect(unpacked.files.has('overlay_overlay.kn5')).toBe(false);
    const exportedModels = getBundleTextFile(unpacked, 'models.ini');
    if (exportedModels) {
      expect(parseModelsIni(exportedModels).models.map((m) => m.file)).not.toContain(
        'overlay_overlay.kn5',
      );
    }
    expect(validateTrackBundle(unpacked, { target: 'vanilla' }).errors).toHaveLength(0);
  });

  it('Polish #1 & #2: shows (root) + sub-layout selector in UiMetaPanel and previews non-Grass/Rain/Lights ext_config.ini in CspPanel', async () => {
    render(<App />);
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const hybrid = cloneTrackBundle(compiled.bundle);

    // Add 1 named sub-layout (`short`) alongside the existing root layout
    setBundleTextFile(
      hybrid,
      'models_short.ini',
      '[MODEL_0]\nFILE=club_circuit.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n',
    );
    const shortUi = parseUiTrackJson(getBundleTextFile(hybrid, 'ui/ui_track.json')!);
    shortUi.name = 'Club Circuit Short';
    setBundleTextFile(hybrid, 'ui/short/ui_track.json', serializeUiTrackJson(shortUi));

    // Add a CSP ext_config.ini with ONLY [INCLUDE] and [MATERIAL_ADJUSTMENT_0]
    setBundleTextFile(
      hybrid,
      'extension/ext_config.ini',
      [
        '[INCLUDE]',
        'INCLUDE=common/conditions.ini',
        '',
        '[MATERIAL_ADJUSTMENT_0]',
        'MATERIALS=MAT_ROAD',
        'KEY_0=ksDiffuse',
        'VALUE_0=0.45',
        '',
      ].join('\n'),
    );

    await importTrackBundleIntoStore(hybrid);

    // Polish #1: layout-selector appears with (root) + short
    fireEvent.click(screen.getByTestId('tab-ui-meta'));
    const selector = screen.getByTestId('layout-selector') as HTMLSelectElement;
    expect(Array.from(selector.options).map((o) => o.value)).toEqual(['', 'short']);

    fireEvent.change(selector, { target: { value: 'short' } });
    await waitFor(() => {
      expect((screen.getByTestId('ui-track-name-input') as HTMLInputElement).value).toBe(
        'Club Circuit Short',
      );
    });
    expect(useStudioStore.getState().activeTab).toBe('ui-meta');

    // Polish #2: CspPanel displays Active badge and preview text for [INCLUDE]/[MATERIAL_ADJUSTMENT_0]
    fireEvent.click(screen.getByTestId('tab-csp'));
    expect(screen.getByText('Active')).toBeTruthy();
    expect(screen.getByText(/\[MATERIAL_ADJUSTMENT_0\]/)).toBeTruthy();
  });

  it('M5-T1 Fix #1: emits deterministic unique overlay data-testid on base-KN5 name collision with zero duplicates', async () => {
    const { container } = render(<App />);
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    await importTrackBundleIntoStore(compiled.bundle);

    // Base club_circuit.kn5 already contains AC_HOTLAP_START_0
    expect(screen.getByTestId('outliner-node-AC_HOTLAP_START_0')).toBeTruthy();

    // Place a non-colliding AC_PIT overlay -> keeps exact outliner-node-AC_PIT_N
    act(() => {
      useStudioStore.getState().setSelectedPlacementType('AC_PIT');
      placeAcObjectAtHit({ point: [10, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    });
    const pitOverlayName = useStudioStore
      .getState()
      .m4.overlayObjects.find((o) => o.name.startsWith('AC_PIT_'))!.name;
    expect(screen.getByTestId(`outliner-node-${pitOverlayName}`)).toBeTruthy();

    // Place AC_HOTLAP_START in Safe Overlay Mode -> collides with base AC_HOTLAP_START_0
    act(() => {
      useStudioStore.getState().setSelectedPlacementType('AC_HOTLAP_START');
      placeAcObjectAtHit({ point: [12, 0, 12], normal: [0, 1, 0], meshName: '1ROAD_0' });
    });

    expect(screen.getByTestId('outliner-node-AC_HOTLAP_START_0')).toBeTruthy();
    expect(screen.getByTestId('outliner-node-AC_HOTLAP_START_0-overlay')).toBeTruthy();

    // Verify additional collision disambiguates to -overlay-2
    act(() => {
      const currentOverlays = useStudioStore.getState().m4.overlayObjects;
      useStudioStore.getState().setOverlayObjects([
        ...currentOverlays,
        {
          id: 'ovl_dup_hotlap_2',
          name: 'AC_HOTLAP_START_0',
          kind: 'ac_object',
          acObjectType: 'AC_HOTLAP_START',
          position: [14, 0.6, 14],
          rotationDeg: [0, 0, 0],
        },
      ]);
    });
    expect(screen.getByTestId('outliner-node-AC_HOTLAP_START_0-overlay-2')).toBeTruthy();

    // Assert every single data-testid in the rendered DOM is strictly unique
    const allTestIds = Array.from(container.querySelectorAll('[data-testid]')).map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(new Set(allTestIds).size).toBe(allTestIds.length);
  });

  it('M5-T1 Fix #2: populates m4.validationReport atomically on import and renders data-valid and AC PASS in ValidatorStatusBadge', async () => {
    render(<App />);
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // Reset report to null prior to import to prove importTrackBundleIntoStore populates it atomically
    act(() => {
      useStudioStore.getState().setValidationReport(null);
    });
    expect(screen.getByTestId('validator-status-badge').getAttribute('data-status')).toBe('pending');
    expect(screen.getByTestId('validator-status-badge').getAttribute('data-valid')).toBeNull();
    expect(screen.getByTestId('validator-status-badge').textContent).not.toContain('AC PASS');

    // Import compliant track -> report MUST be immediately non-null and valid right after await
    await act(async () => {
      await importTrackBundleIntoStore(compiled.bundle);
    });
    const immediateReport = useStudioStore.getState().m4.validationReport;
    expect(immediateReport).not.toBeNull();
    expect(immediateReport!.valid).toBe(true);
    expect(immediateReport!.errors).toHaveLength(0);

    const badge = screen.getByTestId('validator-status-badge');
    expect(badge.getAttribute('data-status')).toBe('valid');
    expect(badge.getAttribute('data-valid')).toBe('true');
    expect(badge.textContent).toContain('AC PASS');

    // Valid track WITH warnings -> keeps data-status="warnings", sets data-valid="true" and AC PASS
    act(() => {
      useStudioStore.getState().setValidationReport({
        valid: true,
        errors: [],
        warnings: [
          {
            code: 'TEST_WARNING',
            severity: 'warning',
            message: 'Non-fatal advisory warning',
          },
        ],
      });
    });
    expect(badge.getAttribute('data-status')).toBe('warnings');
    expect(badge.getAttribute('data-valid')).toBe('true');
    expect(badge.textContent).toContain('AC PASS');

    // Invalid track WITH errors -> data-status="errors", data-valid="false", label "AC" (not AC PASS)
    act(() => {
      useStudioStore.getState().setValidationReport({
        valid: false,
        errors: [
          {
            code: 'TEST_ERROR',
            severity: 'error',
            message: 'Blocking compliance error',
          },
        ],
        warnings: [],
      });
    });
    expect(badge.getAttribute('data-status')).toBe('errors');
    expect(badge.getAttribute('data-valid')).toBe('false');
    expect(badge.textContent).not.toContain('AC PASS');
  });

  it('M5-T1 Fix #3: auto-disarms isPlacementActive and placementMode after placement in Overlay, Direct, and Create modes', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // 1. Edit Overlay Mode
    await importTrackBundleIntoStore(compiled.bundle);
    useStudioStore.getState().setSelectedPlacementType('AC_PIT');
    useStudioStore.getState().setIsPlacementActive(true);
    expect(useStudioStore.getState().m4.isPlacementActive).toBe(true);
    expect(useStudioStore.getState().m4.placementMode).toBe('AC_PIT');

    placeAcObjectAtHit({ point: [10, 0, 10], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(useStudioStore.getState().m4.isPlacementActive).toBe(false);
    expect(useStudioStore.getState().m4.placementMode).toBeNull();

    // 2. Edit Direct Mode
    useStudioStore.getState().patchM4State({ editMode: 'direct' });
    useStudioStore.getState().setSelectedPlacementType('AC_START');
    useStudioStore.getState().setIsPlacementActive(true);
    expect(useStudioStore.getState().m4.isPlacementActive).toBe(true);
    expect(useStudioStore.getState().m4.placementMode).toBe('AC_START');

    placeAcObjectAtHit({ point: [12, 0, 12], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(useStudioStore.getState().m4.isPlacementActive).toBe(false);
    expect(useStudioStore.getState().m4.placementMode).toBeNull();

    // 3. Create Mode
    useStudioStore.getState().setMode('create');
    useStudioStore.getState().setSelectedPlacementType('AC_HOTLAP_START');
    useStudioStore.getState().setIsPlacementActive(true);
    expect(useStudioStore.getState().m4.isPlacementActive).toBe(true);
    expect(useStudioStore.getState().m4.placementMode).toBe('AC_HOTLAP_START');

    placeAcObjectAtHit({ point: [14, 0, 14], normal: [0, 1, 0], meshName: '1ROAD_0' });
    expect(useStudioStore.getState().m4.isPlacementActive).toBe(false);
    expect(useStudioStore.getState().m4.placementMode).toBeNull();
  });

  it('M5-T1 Fix #4: useLiveValidation re-runs after hydrateProject bumps templateLoadVersion without mutating projectRevision or autosaveStatus', async () => {
    render(<App />);

    // Wait for initial default club_circuit validation to settle with 0 errors
    await waitFor(
      () => {
        expect(screen.getByTestId('validator-status-badge').getAttribute('data-status')).toBe(
          'valid',
        );
      },
      { timeout: 3000 },
    );

    const revBefore = useStudioStore.getState().projectRevision;
    expect(useStudioStore.getState().autosaveStatus).toBe('idle');

    // Hydrate a recovered project whose off-track GRASS surface has blackFlagTime=0
    const hydratedProject = createStarterTemplate('club_circuit');
    const grassSurface = hydratedProject.surfaces.find((s) => s.key === 'GRASS')!;
    grassSurface.blackFlagTime = 0;

    act(() => {
      useStudioStore.getState().hydrateProject(hydratedProject);
    });

    // Validation MUST re-trigger due to templateLoadVersion change and report the error
    await waitFor(
      () => {
        expect(Number(screen.getByTestId('validator-error-count').textContent)).toBeGreaterThan(0);
      },
      { timeout: 3000 },
    );

    // Strictly preserves projectRevision, history, and autosaveStatus ('saved' from hydrateProject, never dirtied to 'saving')
    expect(useStudioStore.getState().projectRevision).toBe(revBefore);
    expect(useStudioStore.getState().autosaveStatus).toBe('saved');
    expect(useStudioStore.getState().history.past).toHaveLength(0);
  });
});
