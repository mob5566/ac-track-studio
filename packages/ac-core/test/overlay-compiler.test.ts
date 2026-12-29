import { describe, expect, it } from 'vitest';
import {
  cloneTrackBundle,
  compileOverlayKn5,
  compileTrackProject,
  createStarterTemplate,
  parseKn5,
  parseModelsIni,
  setBundleTextFile,
  validateTrackBundle,
  type OverlayObject,
} from '../src/index.js';

describe('M2 Non-Destructive Overlay KN5 Compiler', () => {
  it('compiles mixed AC objects, dummies, and scaled primitives into overlay_<layout>.kn5 without breaking base track validation', () => {
    const baseProject = createStarterTemplate('club_circuit');
    const baseCompiled = compileTrackProject(baseProject);
    const baseKn5Before = new Uint8Array(
      baseCompiled.bundle.files.get('club_circuit.kn5')!
    );

    const overlayObjects: OverlayObject[] = [
      {
        id: 'ov_pit',
        name: 'AC_PIT_8',
        kind: 'ac_object',
        acObjectType: 'AC_PIT',
        position: [-22, 0.6, 100],
        rotationDeg: [0, 0, 0],
      },
      {
        id: 'ov_dummy',
        name: 'CUSTOM_MARKER_0',
        kind: 'dummy',
        position: [15, 1, 20],
        rotationDeg: [0, 45, 0],
      },
      {
        id: 'ov_wall',
        name: '1WALL_OVL_0',
        kind: 'mesh',
        primitive: 'barrier',
        position: [12, 0, 40],
        rotationDeg: [0, 90, 0],
        scale: [2.0, 1.2, 1.5],
      },
      {
        id: 'ov_gantry',
        name: 'VIS_GANTRY_0',
        kind: 'mesh',
        primitive: 'gantry',
        position: [0, 0, 15],
        rotationDeg: [0, 0, 0],
        dimensions: [15, 6.5, 1.2],
      },
      {
        id: 'ov_stand',
        name: 'VIS_GRANDSTAND_0',
        kind: 'mesh',
        primitive: 'grandstand',
        position: [26, 0, 0],
        rotationDeg: [0, -90, 0],
      },
      {
        id: 'ov_cone',
        name: 'VIS_CONE_0',
        kind: 'mesh',
        primitive: 'cone',
        position: [-14, 0, -120],
        rotationDeg: [0, 0, 0],
      },
    ];

    const res1 = compileOverlayKn5(
      overlayObjects,
      'club_circuit',
      'sprint_overlay'
    );

    // Overlay KN5 parses cleanly with exact EOF
    const parsedOverlay = parseKn5(res1.overlayKn5);
    expect(parsedOverlay.ok).toBe(true);
    if (!parsedOverlay.ok) throw new Error(parsedOverlay.error);
    expect(parsedOverlay.bytesRead).toBe(res1.overlayKn5.byteLength);
    expect(parsedOverlay.scene.root.children.length).toBe(overlayObjects.length);

    // models.ini preserves base KN5 untouched and appends overlay KN5
    const modelsCfg = parseModelsIni(res1.modelsIniText);
    expect(modelsCfg.models.length).toBe(2);
    expect(modelsCfg.models[0]!.file).toBe('club_circuit.kn5');
    expect(modelsCfg.models[1]!.file).toBe('overlay_sprint_overlay.kn5');

    // Re-compiling with existingModelsIni updates idempotently (no duplicate [MODEL_n])
    const res2 = compileOverlayKn5(
      overlayObjects,
      'club_circuit',
      'sprint_overlay',
      modelsCfg
    );
    const modelsCfg2 = parseModelsIni(res2.modelsIniText);
    expect(modelsCfg2.models.length).toBe(2);

    // Attaching overlay KN5 + updated models.ini onto base bundle passes validation with 0 errors AND 0 warnings!
    const bundleWithOverlay = cloneTrackBundle(baseCompiled.bundle);
    bundleWithOverlay.files.set('overlay_sprint_overlay.kn5', res1.overlayKn5);
    setBundleTextFile(bundleWithOverlay, 'models.ini', res1.modelsIniText);

    // Base KN5 bytes are byte-for-byte untouched
    const baseKn5After = bundleWithOverlay.files.get('club_circuit.kn5')!;
    expect(baseKn5After.byteLength).toBe(baseKn5Before.byteLength);
    let byteDiffs = 0;
    for (let i = 0; i < baseKn5Before.byteLength; i++) {
      if (baseKn5After[i] !== baseKn5Before[i]) {
        byteDiffs++;
        break;
      }
    }
    expect(byteDiffs).toBe(0);

    const validation = validateTrackBundle(bundleWithOverlay, { target: 'vanilla' });
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
    expect(validation.valid).toBe(true);
  });

  it('produces a valid parseable KN5 v5 even when overlayObjects is empty', () => {
    const emptyRes = compileOverlayKn5([], 'my_track', 'clean');
    const parsed = parseKn5(emptyRes.overlayKn5);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.scene.root.children.length).toBe(0);
  });
});
