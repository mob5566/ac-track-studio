import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_PIXELFORMAT_SIZE,
  FOURCC_DX10,
  VALIDATION_CODES,
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  encodePng,
  parseKn5,
  validateTrackBundle,
  writeKn5,
} from '@ac-studio/core';
import { CspPanel, resolveDefaultCspMaterials } from '../src/data-panels/CspPanel';
import { SceneOutlinerPanel } from '../src/inspector/SceneOutlinerPanel';
import {
  handleTextureUploadFile,
  importTrackBundleIntoStore,
  importTrackFromFolder,
  pickAndReadTrackFolder,
} from '../src/import-export';
import { computeOrthonormalAcTransform } from '../src/objects';
import { useStudioStore } from '../src/store';
import { useLiveValidation } from '../src/validator-hud/useLiveValidation';
import * as validationService from '../src/validator-hud/validation-service';
import { workerClient } from '../src/workers';

function toFile(bytes: Uint8Array, name: string, type?: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, type ? { type } : undefined);
}

function createValidPngBytes(): Uint8Array {
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 200;
    data[i + 1] = 100;
    data[i + 2] = 50;
    data[i + 3] = 255;
  }
  return encodePng({ width: 4, height: 4, data });
}

function createDx10DdsBytes(): Uint8Array {
  const buf = new Uint8Array(4 + DDS_HEADER_SIZE + 20 + 64);
  const view = new DataView(buf.buffer);
  view.setUint32(0, DDS_MAGIC, true);
  view.setUint32(4, DDS_HEADER_SIZE, true);
  view.setUint32(8, 0x1007, true);
  view.setUint32(12, 4, true); // height
  view.setUint32(16, 4, true); // width
  view.setUint32(76, DDS_PIXELFORMAT_SIZE, true);
  view.setUint32(80, 0x4, true); // DDPF_FOURCC
  view.setUint32(84, FOURCC_DX10, true);
  return buf;
}

describe('M5-T2 Studio Tier 2 Regressions (S1-S5)', () => {
  beforeEach(() => {
    useStudioStore.getState().loadTemplate('club_circuit');
    useStudioStore.getState().resetM4State();
    useStudioStore.getState().setMode('create');
    useStudioStore.getState().setIoFeedback(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if ('showDirectoryPicker' in window) {
      delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
    }
  });

  it('S1: Edit Mode gates scene-outliner until track loads and async import completion does not steal user-selected tab', async () => {
    useStudioStore.getState().setMode('edit');
    render(<SceneOutlinerPanel />);

    // Empty Edit Mode must NOT mount data-testid="scene-outliner"
    expect(screen.queryByTestId('scene-outliner')).toBeNull();

    // Defer parseKn5 so we can simulate user switching tabs mid-import
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const realParse = workerClient.parseKn5.bind(workerClient);
    let resolveGate!: () => void;
    const gate = new Promise<void>((res) => {
      resolveGate = res;
    });
    vi.spyOn(workerClient, 'parseKn5').mockImplementation(async (bytes) => {
      await gate;
      return realParse(bytes);
    });

    const importPromise = importTrackBundleIntoStore(compiled.bundle);

    // User switches to Surfaces tab while async import is in flight
    useStudioStore.getState().setActiveTab('surfaces');
    resolveGate();
    await importPromise;

    // Import completed: scene-outliner is now mounted AND activeTab was NOT yanked back to 'outliner'
    expect(screen.getByTestId('scene-outliner')).toBeTruthy();
    expect(useStudioStore.getState().activeTab).toBe('surfaces');
  });

  it('S2: handleTextureUploadFile rejects corrupt .png, truncated PNG, and DX10 DDS without mutating state', async () => {
    // --- Edit Direct Mode ---
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    await importTrackBundleIntoStore(compiled.bundle);
    useStudioStore.getState().patchM4State({ editMode: 'direct', kn5Dirty: false });

    const beforeScene = useStudioStore.getState().m4.kn5Scene!;
    const beforeTexCount = beforeScene.textures.length;
    const beforeDiffuse = beforeScene.materials[0]!.textureMappings.find(
      (tm) => tm.slotName.toLowerCase() === 'txdiffuse',
    )?.textureName;

    // 1. Plain ASCII text disguised as .png
    const fakePng = toFile(
      new TextEncoder().encode('THIS IS NOT A PNG OR DDS FILE'),
      'corrupt_texture.png',
      'image/png',
    );
    await handleTextureUploadFile(fakePng);
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(false);
    expect(useStudioStore.getState().m4.kn5Scene!.textures.length).toBe(beforeTexCount);

    // 2. Valid 8-byte PNG signature followed by garbage
    const truncatedPngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
    const truncPng = toFile(truncatedPngBytes, 'truncated.png', 'image/png');
    await handleTextureUploadFile(truncPng);
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(false);
    expect(useStudioStore.getState().m4.kn5Scene!.textures.length).toBe(beforeTexCount);

    // 3. DX10 DDS header
    const dx10File = toFile(createDx10DdsBytes(), 'dx10_bad.dds');
    await handleTextureUploadFile(dx10File);
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(false);
    expect(
      useStudioStore
        .getState()
        .m4.kn5Scene!.materials[0]!.textureMappings.find(
          (tm) => tm.slotName.toLowerCase() === 'txdiffuse',
        )?.textureName,
    ).toBe(beforeDiffuse);

    // 4. Subsequent valid PNG succeeds cleanly
    const validPng = toFile(createValidPngBytes(), 'valid_custom.png', 'image/png');
    await handleTextureUploadFile(validPng);
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('info');
    expect(useStudioStore.getState().m4.kn5Dirty).toBe(true);
    expect(
      useStudioStore
        .getState()
        .m4.kn5Scene!.materials[0]!.textureMappings.find(
          (tm) => tm.slotName.toLowerCase() === 'txdiffuse',
        )?.textureName,
    ).toBe('valid_custom.png');

    // --- Create Mode ---
    useStudioStore.getState().setMode('create');
    useStudioStore.getState().loadTemplate('club_circuit');
    await handleTextureUploadFile(fakePng);
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');
    expect(useStudioStore.getState().project.customTextures).toBeUndefined();
  });

  it('S3: CspPanel generates zero unknown-material and zero missing-occluder warnings in Create and Edit modes', async () => {
    // --- Create Mode ---
    const { unmount } = render(<CspPanel />);
    fireEvent.click(screen.getByTestId('csp-enable-grassfx'));
    fireEvent.click(screen.getByTestId('csp-enable-rainfx'));
    fireEvent.click(screen.getByTestId('csp-enable-lights'));

    const createProject = useStudioStore.getState().project;
    expect(createProject.cspConfig?.grassFx?.grassMaterials).toEqual(['MAT_GRASS']);
    expect(createProject.cspConfig?.grassFx?.grassMaterials).not.toContain('GRASS');

    const compiledCreate = compileTrackProject({
      ...createProject,
      exportSettings: {
        textureFormat: createProject.exportSettings?.textureFormat ?? 'dds',
        ...createProject.exportSettings,
        includeCspConfig: true,
      },
    });
    const createReport = validateTrackBundle(compiledCreate.bundle, { target: 'csp' });
    expect(createReport.errors).toHaveLength(0);
    expect(
      createReport.warnings.filter(
        (w) =>
          w.code === VALIDATION_CODES.CSP_UNKNOWN_MATERIAL ||
          w.code === VALIDATION_CODES.CSP_GRASSFX_NO_OCCLUDERS,
      ),
    ).toHaveLength(0);
    unmount();

    // --- Edit Mode with custom imported material names (mat_asphalt, mat_grass, mat_pit) ---
    const baseCompiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const editBundle = cloneTrackBundle(baseCompiled.bundle);
    const parsedKn5 = parseKn5(editBundle.files.get('club_circuit.kn5')!);
    if (!parsedKn5.ok) throw new Error('Expected club_circuit.kn5 to parse');
    const renameMap: Record<string, string> = {
      MAT_ROAD: 'mat_asphalt',
      MAT_GRASS: 'mat_grass',
      MAT_PIT: 'mat_pit',
      MAT_KERB: 'mat_kerb',
      MAT_SAND: 'mat_gravel',
      MAT_WALL: 'mat_barrier',
    };
    for (const mat of parsedKn5.scene.materials) {
      if (renameMap[mat.name]) mat.name = renameMap[mat.name]!;
    }
    editBundle.files.set(
      'club_circuit.kn5',
      writeKn5(parsedKn5.scene, { sanitize: false, recomputeBoundingSpheres: true }),
    );
    editBundle.files.delete('extension/ext_config.ini');

    await importTrackBundleIntoStore(editBundle);

    const resolved = resolveDefaultCspMaterials(useStudioStore.getState().m4.kn5Scene, true);
    expect(resolved.grassMaterials).toContain('mat_grass');
    expect(resolved.occludingMaterials.length).toBeGreaterThan(0);

    render(<CspPanel />);
    fireEvent.click(screen.getByTestId('csp-enable-grassfx'));
    fireEvent.click(screen.getByTestId('csp-enable-rainfx'));
    fireEvent.click(screen.getByTestId('csp-enable-lights'));

    const updatedEditBundle = useStudioStore.getState().m4.existingBundle!;
    const editReport = validateTrackBundle(updatedEditBundle, { target: 'csp' });
    expect(editReport.errors).toHaveLength(0);
    expect(
      editReport.warnings.filter(
        (w) =>
          w.code === VALIDATION_CODES.CSP_UNKNOWN_MATERIAL ||
          w.code === VALIDATION_CODES.CSP_GRASSFX_NO_OCCLUDERS,
      ),
    ).toHaveLength(0);
  });

  it('S4: computeOrthonormalAcTransform sanitizes NaN/Infinity inputs to finite upright transform', () => {
    const tf = computeOrthonormalAcTransform(
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      [0, 0, 0],
      [Number.NaN, 0, Number.POSITIVE_INFINITY],
      Number.NaN,
    );
    expect(tf.position.every(Number.isFinite)).toBe(true);
    expect(tf.rotationDeg.every(Number.isFinite)).toBe(true);
    expect(Array.from(tf.matrix).every(Number.isFinite)).toBe(true);
    expect(tf.up[1]).toBeGreaterThan(0);
  });

  it('S5: cross-realm plain { name: AbortError } cancels folder import cleanly without error feedback', async () => {
    const pickerSpy = vi.fn().mockRejectedValue({
      name: 'AbortError',
      message: 'User cancelled directory selection',
    });
    (window as unknown as Record<string, unknown>).showDirectoryPicker = pickerSpy;

    const result = await pickAndReadTrackFolder();
    expect(result).toEqual({ status: 'cancelled' });
    expect(pickerSpy).toHaveBeenCalledTimes(1);

    useStudioStore.getState().setIoFeedback(null);
    await importTrackFromFolder();
    expect(useStudioStore.getState().ioFeedback).toBeNull();
  });

  it('Iteration 2: useLiveValidation uses 200ms debounce in Create Mode (>150ms autosave) and 120ms in Edit Mode with loaded bundle', () => {
    const spy = vi
      .spyOn(validationService, 'runValidationForCurrentState')
      .mockResolvedValue(null);

    function Harness() {
      useLiveValidation(true, 200);
      return null;
    }

    vi.useFakeTimers();

    // 1. Create Mode -> full 200ms debounce (strictly > 150ms autosave)
    useStudioStore.getState().setMode('create');
    const { unmount } = render(<Harness />);
    vi.advanceTimersByTime(180);
    expect(spy).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(25);
    expect(spy).toHaveBeenCalledTimes(1);
    unmount();

    // 2. Edit Mode with loaded bundle -> fast 120ms debounce
    spy.mockClear();
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    useStudioStore.getState().setMode('edit');
    useStudioStore.getState().patchM4State({ existingBundle: compiled.bundle });

    const editRender = render(<Harness />);
    vi.advanceTimersByTime(110);
    expect(spy).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(15);
    expect(spy).toHaveBeenCalledTimes(1);
    editRender.unmount();
  });

  it('Iteration 2: computeOrthonormalAcTransform falls back to upright +Y on vertical wall normal [1, 0, 0]', () => {
    const tf = computeOrthonormalAcTransform([10, 2, -5], [1, 0, 0], [0, 0, 1]);
    expect(tf.up[1]).toBeGreaterThan(1e-4);
    expect(tf.matrix[5]).toBeGreaterThan(1e-4);
    expect(tf.position.every(Number.isFinite)).toBe(true);
    expect(Array.from(tf.matrix).every(Number.isFinite)).toBe(true);
  });
});
