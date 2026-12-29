import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  encodePng,
  getBundleTextFile,
  parseExtConfigIni,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
} from '@ac-studio/core';
import { App } from '../src/App';
import { clearAutosaveProject } from '../src/persistence';
import { useStudioStore } from '../src/store';
import { importTrackBundleIntoStore } from '../src/import-export';

describe('M4 Studio UI Contracts, Data/CSP Editors & Live Validator HUD Auto-Fix', () => {
  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    await clearAutosaveProject();
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('mounts all M4 controls with unique testids, preserves idle autosave on mount, and supports Create-mode texture format & upload', async () => {
    render(<App />);

    // Verify all M4 toolbar & overlay controls
    expect(screen.getByTestId('btn-import-track-zip')).toBeTruthy();
    expect(screen.getByTestId('input-import-track-zip')).toBeTruthy();
    expect(screen.getByTestId('btn-import-track-folder')).toBeTruthy();
    expect(screen.getByTestId('btn-export-cm-zip')).toBeTruthy();
    expect(screen.getByTestId('btn-export-folder')).toBeTruthy();
    expect(screen.getByTestId('btn-export-glb')).toBeTruthy();
    expect(screen.getByTestId('export-texture-format-select')).toBeTruthy();
    expect(screen.getByTestId('edit-mode-badge').getAttribute('data-mode')).toBe('overlay');
    expect(screen.getByTestId('btn-toggle-direct-edit')).toBeTruthy();
    expect(screen.getByTestId('ac-object-type-select')).toBeTruthy();
    expect(screen.getByTestId('btn-place-ac-object')).toBeTruthy();
    expect(screen.getByTestId('validator-status-badge')).toBeTruthy();

    // Strictly unique testids (zero duplicates)
    expect(screen.getAllByTestId('texture-upload-input')).toHaveLength(1);
    expect(screen.getAllByTestId('validator-error-count')).toHaveLength(1);
    expect(screen.getAllByTestId('validator-warning-count')).toHaveLength(1);

    // Wait for debounced live validation to settle -> 0 errors, autosave STILL idle!
    await waitFor(
      () => {
        expect(screen.getByTestId('validator-status-badge').getAttribute('data-status')).toBe(
          'valid',
        );
      },
      { timeout: 3000 },
    );
    expect(screen.getByTestId('validator-error-count').textContent).toBe('0');
    expect(screen.getByTestId('validator-warning-count').textContent).toBe('0');
    expect(screen.getByTestId('autosave-status').getAttribute('data-status')).toBe('idle');

    // AC placer select has all 8 required options
    const placerSelect = screen.getByTestId('ac-object-type-select') as HTMLSelectElement;
    expect(Array.from(placerSelect.options).map((o) => o.value)).toEqual([
      'AC_PIT',
      'AC_START',
      'AC_HOTLAP_START',
      'AC_TIME_0',
      'AC_TIME_1',
      'AC_TIME_2',
      'AC_AB_START',
      'AC_AB_FINISH',
    ]);

    // Toggle texture format dds -> png
    const texFormatSelect = screen.getByTestId('export-texture-format-select') as HTMLSelectElement;
    fireEvent.change(texFormatSelect, { target: { value: 'png' } });
    expect(useStudioStore.getState().m4.exportTextureFormat).toBe('png');

    // Upload custom PNG texture in Create Mode via the single texture-upload-input
    const pngBytes = encodePng({
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(64).fill(180),
    });
    const file = new File([new Uint8Array(pngBytes)], 'road_override.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('texture-upload-input'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      expect(useStudioStore.getState().project.customTextures?.road?.filename).toBe(
        'road_override.png',
      );
    });
  });

  it('edits surfaces.ini, ui_track.json, models.ini, AI/Map, and CSP ext_config.ini across Create Mode tabs', () => {
    render(<App />);

    // Surfaces tab: add surface keeps PIT at end & sets vanilla-safe wavPitch=0 and blackFlagTime=5
    fireEvent.click(screen.getByTestId('tab-surfaces'));
    const countBefore = useStudioStore.getState().project.surfaces.length;
    fireEvent.click(screen.getByTestId('surfaces-add-btn'));
    const surfacesAfter = useStudioStore.getState().project.surfaces;
    expect(surfacesAfter.length).toBe(countBefore + 1);
    const lastSurface = surfacesAfter[surfacesAfter.length - 1]!;
    expect(lastSurface.isPitlane || lastSurface.key === 'PIT').toBe(true);
    const added = surfacesAfter.find((s) => s.key === 'CUSTOM_1')!;
    expect(added.wavPitch).toBe(0);
    expect(added.blackFlagTime).toBe(5);

    // UI Meta tab: edit track name & pitboxes (syncs pitLane.stallCount in Create Mode)
    fireEvent.click(screen.getByTestId('tab-ui-meta'));
    fireEvent.change(screen.getByTestId('ui-track-name-input'), {
      target: { value: 'Monza Custom Club' },
    });
    fireEvent.change(screen.getByTestId('ui-track-pitboxes-input'), {
      target: { value: '12' },
    });
    expect(useStudioStore.getState().project.uiMeta.name).toBe('Monza Custom Club');
    expect(useStudioStore.getState().project.uiMeta.pitboxes).toBe('12');
    expect(useStudioStore.getState().project.pitLane?.stallCount).toBe(12);

    // CSP tab: enable GrassFX, RainFX, Lights -> generates wildcard [LIGHT_SERIES_...] & enables includeCspConfig
    fireEvent.click(screen.getByTestId('tab-csp'));
    fireEvent.click(screen.getByTestId('csp-enable-grassfx'));
    fireEvent.click(screen.getByTestId('csp-enable-rainfx'));
    fireEvent.click(screen.getByTestId('csp-enable-lights'));

    const csp = useStudioStore.getState().project.cspConfig!;
    expect(csp.grassFx).toBeDefined();
    expect(csp.rainFx).toBeDefined();
    expect(csp.lightSeries[0]?.sectionSuffix).toBe('...');
    expect(useStudioStore.getState().project.exportSettings?.includeCspConfig).toBe(true);

    // Models & AI/Map tabs render without errors
    fireEvent.click(screen.getByTestId('tab-models'));
    fireEvent.click(screen.getByTestId('tab-ai'));
  });

  it('displays outliner nodes, material inspector shaders, and resolves broken Edit-mode track errors to 0 via one-click Validator HUD auto-fix', async () => {
    render(<App />);

    // Build an Edit-mode bundle with 3 deliberate AC compliance errors:
    // 1. Off-track GRASS has blackFlagTime=0 (SURFACE_RACE_CUT_DISABLED)
    // 2. PIT placed before ROAD (SURFACE_PIT_ORDER)
    // 3. ui_track.json pitboxes=99 mismatch (UI_PITBOXES_MISMATCH)
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const broken = cloneTrackBundle(compiled.bundle);

    const surfaces = parseSurfacesIni(getBundleTextFile(broken, 'data/surfaces.ini')!);
    const grass = surfaces.find((s) => s.key === 'GRASS')!;
    grass.blackFlagTime = 0;
    const pitIdx = surfaces.findIndex((s) => s.key === 'PIT');
    const [pitSurf] = surfaces.splice(pitIdx, 1);
    surfaces.unshift(pitSurf!); // Put PIT before ROAD!
    setBundleTextFile(broken, 'data/surfaces.ini', serializeSurfacesIni(surfaces));

    const ui = parseUiTrackJson(getBundleTextFile(broken, 'ui/ui_track.json')!);
    ui.pitboxes = '99';
    setBundleTextFile(broken, 'ui/ui_track.json', serializeUiTrackJson(ui));

    await importTrackBundleIntoStore(broken);

    // Outliner & Material Inspector should be active and show real KN5 nodes & 10 shaders
    expect(screen.getByTestId('scene-outliner')).toBeTruthy();
    expect(screen.getByTestId('outliner-node-ROOT')).toBeTruthy();
    expect(screen.getByTestId('material-inspector')).toBeTruthy();
    const shaderSelect = screen.getByTestId('material-shader-select') as HTMLSelectElement;
    expect(shaderSelect.disabled).toBe(true); // Locked in Overlay Mode
    expect(shaderSelect.options.length).toBeGreaterThanOrEqual(10);

    // Toggle Direct Edit -> shader select unlocks
    fireEvent.click(screen.getByTestId('btn-toggle-direct-edit'));
    expect(screen.getByTestId('edit-mode-badge').getAttribute('data-mode')).toBe('direct');
    expect(shaderSelect.disabled).toBe(false);

    // Switch back to Overlay Mode
    fireEvent.click(screen.getByTestId('btn-toggle-direct-edit'));
    expect(screen.getByTestId('edit-mode-badge').getAttribute('data-mode')).toBe('overlay');

    // Open Validator HUD via header badge and wait for live errors
    fireEvent.click(screen.getByTestId('validator-status-badge'));
    await waitFor(
      () => {
        expect(Number(screen.getByTestId('validator-error-count').textContent)).toBeGreaterThan(0);
      },
      { timeout: 3000 },
    );

    expect(screen.getByTestId('validator-issue-list')).toBeTruthy();

    // Apply each one-click auto-fix button sequentially until 0 errors remain
    const fixBlackFlagBtn = await screen.findByTestId(
      'validator-autofix-btn-fix-surface-black-flag-time',
    );
    fireEvent.click(fixBlackFlagBtn);
    await waitFor(() => {
      expect(
        screen.queryByTestId('validator-autofix-btn-fix-surface-black-flag-time'),
      ).toBeNull();
    });

    const fixPitOrderBtn = await screen.findByTestId('validator-autofix-btn-fix-surface-pit-order');
    fireEvent.click(fixPitOrderBtn);
    await waitFor(() => {
      expect(screen.queryByTestId('validator-autofix-btn-fix-surface-pit-order')).toBeNull();
    });

    const fixPitboxesBtn = await screen.findByTestId('validator-autofix-btn-fix-ui-sync-pitboxes');
    fireEvent.click(fixPitboxesBtn);

    await waitFor(
      () => {
        expect(screen.getByTestId('validator-error-count').textContent).toBe('0');
      },
      { timeout: 3000 },
    );

    // Also verify CSP toggle in Edit Mode writes extension/ext_config.ini into existingBundle
    fireEvent.click(screen.getByTestId('tab-csp'));
    fireEvent.click(screen.getByTestId('csp-enable-lights'));
    const extText = getBundleTextFile(
      useStudioStore.getState().m4.existingBundle!,
      'extension/ext_config.ini',
    )!;
    expect(extText).toContain('[LIGHT_SERIES_...]');
    expect(parseExtConfigIni(extText).lightSeries.length).toBe(1);
  });
});
