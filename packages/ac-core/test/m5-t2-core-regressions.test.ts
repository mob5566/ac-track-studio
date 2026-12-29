import { describe, expect, it } from 'vitest';
import {
  AI_SPLINE_VERSION,
  BinaryCodecError,
  BinaryWriter,
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  applyValidationAutoFix,
  cloneTrackBundle,
  compileOverlayKn5,
  compileTrackProject,
  createStarterTemplate,
  getBundleTextFile,
  getStarterTemplateMeta,
  parseAiSpline,
  parseCamerasIni,
  parseKn5,
  parseUiTrackJson,
  setBundleTextFile,
  validateTrackBundle,
  writeKn5,
  type Kn5DummyNode,
  type Kn5MeshNode,
  type Kn5Scene,
  type StarterTemplateId,
  type TrackBundle,
} from '../src/index.js';

function makeRoadStripMesh(
  name: string,
  rows: number,
  cols: number,
  rowLength: number,
  roadWidth: number
): Kn5MeshNode {
  const vertsPerRow = cols + 1;
  const vertexCount = (rows + 1) * vertsPerRow;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const tangents = new Float32Array(vertexCount * 3);

  for (let r = 0; r <= rows; r++) {
    const z = r * rowLength;
    for (let c = 0; c <= cols; c++) {
      const idx = r * vertsPerRow + c;
      const x = -roadWidth * 0.5 + (c / cols) * roadWidth;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = z;
      normals[idx * 3] = 0;
      normals[idx * 3 + 1] = 1;
      normals[idx * 3 + 2] = 0;
      uvs[idx * 2] = c / cols;
      uvs[idx * 2 + 1] = r;
      tangents[idx * 3] = 1;
      tangents[idx * 3 + 1] = 0;
      tangents[idx * 3 + 2] = 0;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * vertsPerRow + c;
      const b = a + 1;
      const d = (r + 1) * vertsPerRow + c;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: false,
    isTransparent: false,
    vertexCount,
    positions,
    normals,
    uvs,
    tangents,
    indices: new Uint16Array(indices),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [0, 0, (rows * rowLength) * 0.5],
    boundingSphereRadius: Math.hypot(roadWidth * 0.5, rows * rowLength * 0.5) + 1,
    isRenderable: false,
    children: [],
  };
}

function makeDenseTwoColRingRoadMesh(name = '1ROAD', segments = 320, radius = 80, width = 12): Kn5MeshNode {
  const halfW = width * 0.5;
  const vertexCount = (segments + 1) * 2;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const tangents = new Float32Array(vertexCount * 3);

  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const rInner = radius - halfW;
    const rOuter = radius + halfW;

    const i0 = i * 2;
    const i1 = i * 2 + 1;
    positions[i0 * 3] = cos * rInner;
    positions[i0 * 3 + 1] = 0;
    positions[i0 * 3 + 2] = sin * rInner;

    positions[i1 * 3] = cos * rOuter;
    positions[i1 * 3 + 1] = 0;
    positions[i1 * 3 + 2] = sin * rOuter;

    for (const vi of [i0, i1]) {
      normals[vi * 3 + 1] = 1;
      tangents[vi * 3] = 1;
    }
    uvs[i0 * 2] = 0;
    uvs[i0 * 2 + 1] = i;
    uvs[i1 * 2] = 1;
    uvs[i1 * 2 + 1] = i;
  }

  const indices: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2;
    const d = c + 1;
    indices.push(a, c, b, b, c, d);
  }

  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: false,
    isTransparent: false,
    vertexCount,
    positions,
    normals,
    uvs,
    tangents,
    indices: new Uint16Array(indices),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [0, 0, 0],
    boundingSphereRadius: radius + halfW + 1,
    isRenderable: false,
    children: [],
  };
}

function getCompiledClubBundle(): { bundle: TrackBundle; scene: Kn5Scene } {
  const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
  const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`)!;
  const parsed = parseKn5(kn5Bytes);
  if (!parsed.ok) throw new Error('Expected compiled club_circuit KN5 to parse');
  return { bundle: cloneTrackBundle(compiled.bundle), scene: parsed.scene };
}

function replaceMainKn5(bundle: TrackBundle, scene: Kn5Scene): TrackBundle {
  const out = cloneTrackBundle(bundle);
  out.files.set(
    `${out.trackId}.kn5`,
    writeKn5(scene, { sanitize: false, recomputeBoundingSpheres: true })
  );
  return out;
}

function findDummyByName(root: Kn5Scene['root'], name: string): Kn5DummyNode | undefined {
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.nodeClass === 1 && cur.name === name) return cur;
    for (const ch of cur.children) stack.push(ch);
  }
  return undefined;
}

describe('M5-T2 Core Tier 2 Regressions (Gaps 1-10 + H1-H3)', () => {
  it('T2-F06-04: PHYSICS_ROAD_COARSE_TRIS passes dense 2-col 12m-wide ring and flags coarse 2-col & multi-col roads', () => {
    const { bundle, scene } = getCompiledClubBundle();

    // Replace existing 1ROAD chunks with a single dense 2-col 12m-wide ring (~1.57m longitudinal spacing)
    scene.root.children = scene.root.children.filter((n) => !/^[1-9]\d*ROAD/i.test(n.name));
    scene.root.children.push(makeDenseTwoColRingRoadMesh('1ROAD', 320, 80, 12));
    const denseReport = validateTrackBundle(replaceMainKn5(bundle, scene));
    expect(
      [...denseReport.errors, ...denseReport.warnings].filter(
        (i) => i.code === VALIDATION_CODES.PHYSICS_ROAD_COARSE_TRIS
      )
    ).toHaveLength(0);

    // Coarse 2-column road (20m rows, 12m wide) -> MUST emit PHYSICS_ROAD_COARSE_TRIS
    scene.root.children = scene.root.children.filter((n) => !/^[1-9]\d*ROAD/i.test(n.name));
    scene.root.children.push(makeRoadStripMesh('1ROAD', 1, 1, 20, 12));
    const coarse2ColReport = validateTrackBundle(replaceMainKn5(bundle, scene));
    expect(
      coarse2ColReport.warnings.some((w) => w.code === VALIDATION_CODES.PHYSICS_ROAD_COARSE_TRIS)
    ).toBe(true);

    // Coarse multi-column road (5 cols, 15m rows, 12m wide) -> MUST emit PHYSICS_ROAD_COARSE_TRIS
    scene.root.children = scene.root.children.filter((n) => !/^[1-9]\d*ROAD/i.test(n.name));
    scene.root.children.push(makeRoadStripMesh('1ROAD', 20, 4, 15, 12));
    const coarseMultiColReport = validateTrackBundle(replaceMainKn5(bundle, scene));
    expect(
      coarseMultiColReport.warnings.some(
        (w) => w.code === VALIDATION_CODES.PHYSICS_ROAD_COARSE_TRIS
      )
    ).toBe(true);
  });

  it('T2-F07-03: Unpaired primary timing gates are errors while optional intermediate sector gates remain warnings', () => {
    // 1. Unpaired AC_TIME_0_L (remove AC_TIME_0_R) -> error & valid: false
    {
      const { bundle, scene } = getCompiledClubBundle();
      scene.root.children = scene.root.children.filter((n) => n.name !== 'AC_TIME_0_R');
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(report.valid).toBe(false);
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.TIMING_GATES_INCOMPLETE)
      ).toBe(true);
    }

    // 2. Unpaired AC_AB_START_L / AC_AB_FINISH_L -> error & valid: false
    {
      const compiledHill = compileTrackProject(createStarterTemplate('alpine_hillclimb'));
      const parsed = parseKn5(compiledHill.bundle.files.get(`${compiledHill.bundle.trackId}.kn5`)!);
      if (!parsed.ok) throw new Error('Expected hillclimb KN5 to parse');
      parsed.scene.root.children = parsed.scene.root.children.filter(
        (n) => n.name !== 'AC_AB_START_R' && n.name !== 'AC_AB_FINISH_R'
      );
      const report = validateTrackBundle(replaceMainKn5(compiledHill.bundle, parsed.scene));
      expect(report.valid).toBe(false);
      const incompleteErrors = report.errors.filter(
        (e) => e.code === VALIDATION_CODES.TIMING_GATES_INCOMPLETE
      );
      expect(incompleteErrors.length).toBeGreaterThanOrEqual(2);
    }

    // 3. Regression guard (validator.test.ts:567): Unpaired intermediate AC_TIME_1_L -> warning, NOT error
    {
      const { bundle, scene } = getCompiledClubBundle();
      scene.root.children = scene.root.children.filter((n) => n.name !== 'AC_TIME_1_R');
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.TIMING_GATES_INCOMPLETE)
      ).toBe(false);
      expect(
        report.warnings.some((w) => w.code === VALIDATION_CODES.TIMING_GATES_INCOMPLETE)
      ).toBe(true);
    }
  });

  it('T2-F07-05: Inverted (up.y <= 0) and subterranean (-50m) AC_PIT_0 trigger errors while upright banked spawns pass', () => {
    // Baseline upright & mildly banked spawn passes with 0 spawn orientation/elevation errors
    {
      const { bundle, scene } = getCompiledClubBundle();
      const pit0 = findDummyByName(scene.root, 'AC_PIT_0')!;
      // Bank ~30 deg around Z: up = [-0.5, 0.866, 0] (up.y > 0)
      pit0.transform[0] = 0.866;
      pit0.transform[1] = 0.5;
      pit0.transform[4] = -0.5;
      pit0.transform[5] = 0.866;
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(
        report.errors.filter(
          (e) =>
            e.code === VALIDATION_CODES.SPAWN_INVALID_ORIENTATION ||
            e.code === VALIDATION_CODES.SPAWN_BELOW_SURFACE
        )
      ).toHaveLength(0);
    }

    // Inverted AC_PIT_0 (180 deg around X -> up = [0, -1, 0])
    {
      const { bundle, scene } = getCompiledClubBundle();
      const pit0 = findDummyByName(scene.root, 'AC_PIT_0')!;
      pit0.transform[5] = -1;
      pit0.transform[10] = -1;
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(report.valid).toBe(false);
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_INVALID_ORIENTATION)
      ).toBe(true);
    }

    // Subterranean AC_PIT_0 (y = -50m)
    {
      const { bundle, scene } = getCompiledClubBundle();
      const pit0 = findDummyByName(scene.root, 'AC_PIT_0')!;
      pit0.transform[13] = -50.0;
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(report.valid).toBe(false);
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_BELOW_SURFACE)
      ).toBe(true);
    }
  });

  it('T2-F08-05: parseAiSpline throws BinaryCodecError when detailCount === 0', () => {
    const w = new BinaryWriter(20);
    w.writeI32(AI_SPLINE_VERSION);
    w.writeI32(0); // detailCount = 0
    w.writeI32(0);
    w.writeI32(0);
    w.writeI32(0); // extraCount = 0
    const bytes = w.toUint8Array();

    expect(() => parseAiSpline(bytes)).toThrow(BinaryCodecError);
    expect(() => parseAiSpline(bytes)).toThrow(/point count.*0/i);
  });

  it('T2-F09-03: Missing or whitespace-only ui_track.json name fails validation and auto-fixes without altering pitboxes', () => {
    const { bundle } = getCompiledClubBundle();
    setBundleTextFile(bundle, 'ui/ui_track.json', JSON.stringify({ name: '   ', pitboxes: '8' }));

    const report = validateTrackBundle(bundle);
    expect(report.valid).toBe(false);
    const issue = report.errors.find((e) => e.code === VALIDATION_CODES.UI_TRACK_NAME_MISSING);
    expect(issue).toBeDefined();
    expect(issue?.autoFixId).toBe(VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME);

    const fixed = applyValidationAutoFix(bundle, issue!.autoFixId!);
    const fixedUi = parseUiTrackJson(getBundleTextFile(fixed, 'ui/ui_track.json')!);
    expect(fixedUi.name.trim().length).toBeGreaterThan(0);
    expect(fixedUi.pitboxes).toBe('8');
    expect(
      validateTrackBundle(fixed).errors.some(
        (e) => e.code === VALIDATION_CODES.UI_TRACK_NAME_MISSING
      )
    ).toBe(false);
  });

  it('T2-F09-05: DRS zones allow wrap-around (END < START) and reject out-of-range values outside [0, 1]', () => {
    const { bundle } = getCompiledClubBundle();

    // Wrap-around within [0, 1] -> valid
    setBundleTextFile(
      bundle,
      'data/drs_zones.ini',
      '[ZONE_0]\nDETECTION=0.880\nSTART=0.950\nEND=0.120\n'
    );
    const wrapReport = validateTrackBundle(bundle);
    expect(wrapReport.valid).toBe(true);
    expect(
      [...wrapReport.errors, ...wrapReport.warnings].filter(
        (i) => i.code === VALIDATION_CODES.DRS_ZONE_OUT_OF_RANGE
      )
    ).toHaveLength(0);

    // Out of [0, 1] -> error
    setBundleTextFile(
      bundle,
      'data/drs_zones.ini',
      '[ZONE_0]\nDETECTION=0.80\nSTART=-0.10\nEND=1.25\n'
    );
    const badReport = validateTrackBundle(bundle);
    expect(badReport.valid).toBe(false);
    expect(
      badReport.errors.some((e) => e.code === VALIDATION_CODES.DRS_ZONE_OUT_OF_RANGE)
    ).toBe(true);
  });

  it('T2-F09-06 & H2: cameras.ini CAMERA_COUNT mismatch auto-fixes and map.ini WIDTH <= 0 fails independently of map.png & SCALE_FACTOR', () => {
    const { bundle } = getCompiledClubBundle();

    // cameras.ini CAMERA_COUNT=5 with only 2 cameras
    const rawCam = getBundleTextFile(bundle, 'data/cameras.ini')!;
    const brokenCam = rawCam.replace(/CAMERA_COUNT=\d+/i, 'CAMERA_COUNT=99');
    setBundleTextFile(bundle, 'data/cameras.ini', brokenCam);

    const camReport = validateTrackBundle(bundle);
    expect(camReport.valid).toBe(false);
    const camIssue = camReport.errors.find(
      (e) => e.code === VALIDATION_CODES.CAMERAS_COUNT_MISMATCH
    );
    expect(camIssue).toBeDefined();
    expect(camIssue?.autoFixId).toBe(VALIDATION_AUTOFIX_IDS.FIX_CAMERAS_SYNC_COUNT);

    const fixedCamBundle = applyValidationAutoFix(bundle, camIssue!.autoFixId!);
    const fixedCamText = getBundleTextFile(fixedCamBundle, 'data/cameras.ini')!;
    const parsedCam = parseCamerasIni(fixedCamText);
    expect(fixedCamText).toContain(`CAMERA_COUNT=${parsedCam.cameras.length}`);
    expect(
      validateTrackBundle(fixedCamBundle).errors.some(
        (e) => e.code === VALIDATION_CODES.CAMERAS_COUNT_MISMATCH
      )
    ).toBe(false);

    // H2: map.ini with SCALE_FACTOR=0 AND WIDTH=-256 AND missing map.png flags BOTH independently
    const mapBundle = cloneTrackBundle(fixedCamBundle);
    mapBundle.files.delete('map.png');
    setBundleTextFile(
      mapBundle,
      'data/map.ini',
      '[PARAMETERS]\nWIDTH=-256\nHEIGHT=512\nMARGIN=20\nSCALE_FACTOR=0\nDRAWING_SIZE=10\nX_OFFSET=0\nZ_OFFSET=0\n'
    );
    const mapReport = validateTrackBundle(mapBundle);
    const mapErrors = mapReport.errors.filter(
      (e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH
    );
    expect(mapErrors.length).toBeGreaterThanOrEqual(2);
    expect(mapErrors.some((e) => /SCALE_FACTOR/i.test(e.message))).toBe(true);
    expect(mapErrors.some((e) => /WIDTH/i.test(e.message))).toBe(true);

    const fixedMapBundle = applyValidationAutoFix(
      mapBundle,
      VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS
    );
    expect(
      validateTrackBundle(fixedMapBundle).errors.some(
        (e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH
      )
    ).toBe(false);
  });

  it('T2-F10-02 & T2-F10-05: CSP ext_config.ini warns on empty GRASS_FX occluders and unknown materials only when target === csp', () => {
    const { bundle } = getCompiledClubBundle();

    // 1. Empty OCCLUDING_MATERIALS -> CSP_GRASSFX_NO_OCCLUDERS warning under csp
    setBundleTextFile(
      bundle,
      'extension/ext_config.ini',
      '[GRASS_FX]\nGRASS_MATERIALS=MAT_GRASS\nOCCLUDING_MATERIALS=\nSHAPE_SIZE=1.0\n'
    );
    const noOccCsp = validateTrackBundle(bundle, { target: 'csp' });
    expect(
      noOccCsp.warnings.some((w) => w.code === VALIDATION_CODES.CSP_GRASSFX_NO_OCCLUDERS)
    ).toBe(true);

    // 2. Unknown materials in RAIN_FX / MATERIAL_ADJUSTMENT -> non-fatal warning (valid: true, errors: [])
    setBundleTextFile(
      bundle,
      'extension/ext_config.ini',
      [
        '[RAIN_FX]',
        'PUDDLES_MATERIALS=mat_nonexistent_puddle',
        '',
        '[MATERIAL_ADJUSTMENT_0]',
        'MATERIALS=mat_ghost_surface',
        'KEY_0=ksDiffuse',
        'VALUE_0=0.5',
      ].join('\n')
    );
    const unknownCsp = validateTrackBundle(bundle, { target: 'csp' });
    expect(unknownCsp.valid).toBe(true);
    expect(unknownCsp.errors).toHaveLength(0);
    const unknownWarn = unknownCsp.warnings.find(
      (w) => w.code === VALIDATION_CODES.CSP_UNKNOWN_MATERIAL
    );
    expect(unknownWarn).toBeDefined();
    expect(unknownWarn?.message).toContain('mat_nonexistent_puddle');
    expect(unknownWarn?.message).toContain('mat_ghost_surface');

    // 3. Regression guard (m1-integration.test.ts:308): under target === 'vanilla', CSP ext_config warnings do NOT fire
    const vanillaReport = validateTrackBundle(bundle, { target: 'vanilla' });
    expect(
      vanillaReport.warnings.filter(
        (w) =>
          w.code === VALIDATION_CODES.CSP_GRASSFX_NO_OCCLUDERS ||
          w.code === VALIDATION_CODES.CSP_UNKNOWN_MATERIAL
      )
    ).toHaveLength(0);

    // 4. Wildcard & CSP dynamic selector prefixes do NOT false-positive
    setBundleTextFile(
      bundle,
      'extension/ext_config.ini',
      [
        '[GRASS_FX]',
        'GRASS_MATERIALS=MAT_*, shader:ksGrass',
        'OCCLUDING_MATERIALS=MAT_ROAD, texture:road_diff.dds',
        '',
        '[MATERIAL_ADJUSTMENT_0]',
        'MATERIALS=MAT_ROA?, mesh:VIS_ROAD_0',
      ].join('\n')
    );
    const wildcardCsp = validateTrackBundle(bundle, { target: 'csp' });
    expect(
      wildcardCsp.warnings.filter(
        (w) =>
          w.code === VALIDATION_CODES.CSP_GRASSFX_NO_OCCLUDERS ||
          w.code === VALIDATION_CODES.CSP_UNKNOWN_MATERIAL
      )
    ).toHaveLength(0);
  });

  it('T2-F19-01 & H3: createStarterTemplate and getStarterTemplateMeta throw descriptive Error on unknown IDs', () => {
    for (const badId of ['nonexistent_template', '', 'CLUB_CIRCUIT']) {
      expect(() => createStarterTemplate(badId as StarterTemplateId)).toThrow(/Unknown starter template ID/i);
      expect(() => getStarterTemplateMeta(badId as StarterTemplateId)).toThrow(/Unknown starter template ID/i);
    }
  });

  it('H1: Pure multi-layout bundles with layoutId === undefined validate across discovered layouts and flag/fix stray root ui/ui_track.json', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const baseKn5 = compiled.bundle.files.get('club_circuit.kn5')!;
    const surfaces = getBundleTextFile(compiled.bundle, 'data/surfaces.ini')!;
    const mapIni = getBundleTextFile(compiled.bundle, 'data/map.ini')!;
    const mapPng = compiled.bundle.files.get('map.png')!;
    const uiJson = getBundleTextFile(compiled.bundle, 'ui/ui_track.json')!;
    const fastLane = compiled.bundle.files.get('ai/fast_lane.ai')!;

    const gpOverlay = compileOverlayKn5([], 'club_circuit', 'gp');
    const shortOverlay = compileOverlayKn5([], 'club_circuit', 'short');

    const multi: TrackBundle = {
      trackId: 'club_circuit',
      files: new Map<string, Uint8Array>([
        ['club_circuit.kn5', baseKn5],
        ['overlay_gp.kn5', gpOverlay.overlayKn5],
        ['overlay_short.kn5', shortOverlay.overlayKn5],
        ['gp/map.png', mapPng],
        ['short/map.png', mapPng],
        ['gp/ai/fast_lane.ai', fastLane],
        ['short/ai/fast_lane.ai', fastLane],
      ]),
    };
    setBundleTextFile(multi, 'models_gp.ini', gpOverlay.modelsIniText);
    setBundleTextFile(multi, 'models_short.ini', shortOverlay.modelsIniText);
    setBundleTextFile(multi, 'gp/data/surfaces.ini', surfaces);
    setBundleTextFile(multi, 'short/data/surfaces.ini', surfaces);
    setBundleTextFile(multi, 'gp/data/map.ini', mapIni);
    setBundleTextFile(multi, 'short/data/map.ini', mapIni);
    setBundleTextFile(multi, 'ui/gp/ui_track.json', uiJson);
    setBundleTextFile(multi, 'ui/short/ui_track.json', uiJson);

    // Clean pure multi-layout bundle with layoutId === undefined passes with 0 errors
    const cleanReport = validateTrackBundle(multi, { target: 'vanilla' });
    expect(cleanReport.valid).toBe(true);
    expect(cleanReport.errors).toHaveLength(0);

    // Adding stray root ui/ui_track.json genuinely emits MULTI_LAYOUT_ROOT_UI_CONFLICT
    setBundleTextFile(multi, 'ui/ui_track.json', uiJson);
    const conflictReport = validateTrackBundle(multi, { target: 'vanilla' });
    const conflictWarn = conflictReport.warnings.find(
      (w) => w.code === VALIDATION_CODES.MULTI_LAYOUT_ROOT_UI_CONFLICT
    );
    expect(conflictWarn).toBeDefined();
    expect(conflictWarn?.autoFixId).toBe(VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_REMOVE_ROOT_UI);

    // Applying FIX_BUNDLE_REMOVE_ROOT_UI works even when layoutId === undefined
    const repaired = applyValidationAutoFix(multi, conflictWarn!.autoFixId!);
    expect(repaired.files.has('ui/ui_track.json')).toBe(false);
    expect(
      validateTrackBundle(repaired, { target: 'vanilla' }).warnings.some(
        (w) => w.code === VALIDATION_CODES.MULTI_LAYOUT_ROOT_UI_CONFLICT
      )
    ).toBe(false);
  });

  it('Iteration 2: drs_zones.ini rejects NaN, Infinity, non-numeric, and missing values while allowing [0, 1] boundaries and wrap-around', () => {
    const cases = [
      '[ZONE_0]\nDETECTION=NaN\nSTART=0.5\nEND=0.8\n',
      '[ZONE_0]\nDETECTION=0.2\nSTART=Infinity\nEND=0.8\n',
      '[ZONE_0]\nDETECTION=0.2\nSTART=0.4\nEND=abc\n',
      '[ZONE_0]\nDETECTION=0.2\nSTART=\nEND=0.8\n',
      '[ZONE_0]\nDETECTION=0.2\nEND=0.8\n',
    ];
    for (const content of cases) {
      const { bundle } = getCompiledClubBundle();
      setBundleTextFile(bundle, 'data/drs_zones.ini', content);
      const report = validateTrackBundle(bundle);
      expect(report.valid).toBe(false);
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.DRS_ZONE_OUT_OF_RANGE)
      ).toBe(true);
    }

    // Exact [0, 1] boundaries and wrap-around remain valid
    const { bundle: validBundle } = getCompiledClubBundle();
    setBundleTextFile(
      validBundle,
      'data/drs_zones.ini',
      '[ZONE_0]\nDETECTION=0\nSTART=1\nEND=0\n'
    );
    const validReport = validateTrackBundle(validBundle);
    expect(validReport.valid).toBe(true);
    expect(
      validReport.errors.some((e) => e.code === VALIDATION_CODES.DRS_ZONE_OUT_OF_RANGE)
    ).toBe(false);
  });

  it('Iteration 2: map.ini rejects non-finite/non-numeric SCALE_FACTOR, WIDTH, and HEIGHT and auto-fixes cleanly', () => {
    const cases = [
      '[PARAMETERS]\nWIDTH=512\nHEIGHT=512\nSCALE_FACTOR=NaN\n',
      '[PARAMETERS]\nWIDTH=512\nHEIGHT=512\nSCALE_FACTOR=Infinity\n',
      '[PARAMETERS]\nWIDTH=512\nHEIGHT=512\nSCALE_FACTOR=abc\n',
      '[PARAMETERS]\nWIDTH=NaN\nHEIGHT=512\nSCALE_FACTOR=1\n',
      '[PARAMETERS]\nWIDTH=512\nHEIGHT=abc\nSCALE_FACTOR=1\n',
    ];
    for (const content of cases) {
      const { bundle } = getCompiledClubBundle();
      bundle.files.delete('map.png');
      setBundleTextFile(bundle, 'data/map.ini', content);
      const report = validateTrackBundle(bundle);
      expect(report.valid).toBe(false);
      const mapIssue = report.errors.find(
        (e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH
      );
      expect(mapIssue).toBeDefined();
      expect(mapIssue?.autoFixId).toBe(VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);

      const repaired = applyValidationAutoFix(bundle, mapIssue!.autoFixId!);
      expect(
        validateTrackBundle(repaired).errors.some(
          (e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH
        )
      ).toBe(false);
    }
  });

  it('Iteration 2: 90-degree Math.cos(Math.PI/2) spawn is rejected while 89-degree spawn is accepted', () => {
    // 90 deg rotation around X -> up.y = Math.cos(Math.PI / 2) ≈ 6.123e-17 -> MUST be rejected
    {
      const { bundle, scene } = getCompiledClubBundle();
      const pit0 = findDummyByName(scene.root, 'AC_PIT_0')!;
      const c90 = Math.cos(Math.PI / 2);
      const s90 = Math.sin(Math.PI / 2);
      pit0.transform[4] = 0;
      pit0.transform[5] = c90;
      pit0.transform[6] = s90;
      pit0.transform[8] = 0;
      pit0.transform[9] = -s90;
      pit0.transform[10] = c90;
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(report.valid).toBe(false);
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_INVALID_ORIENTATION)
      ).toBe(true);
    }

    // 89 deg rotation around X -> up.y = Math.cos(89 deg) ≈ 0.01745 -> MUST be accepted
    {
      const { bundle, scene } = getCompiledClubBundle();
      const pit0 = findDummyByName(scene.root, 'AC_PIT_0')!;
      const rad89 = (89 * Math.PI) / 180;
      const c89 = Math.cos(rad89);
      const s89 = Math.sin(rad89);
      pit0.transform[4] = 0;
      pit0.transform[5] = c89;
      pit0.transform[6] = s89;
      pit0.transform[8] = 0;
      pit0.transform[9] = -s89;
      pit0.transform[10] = c89;
      const report = validateTrackBundle(replaceMainKn5(bundle, scene));
      expect(
        report.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_INVALID_ORIENTATION)
      ).toBe(false);
    }
  });

  it('Iteration 2: FIX_UI_SET_DEFAULT_NAME and FIX_UI_CREATE_DEFAULT fallback to Untitled Track for underscore-only trackId', () => {
    // 1. FIX_UI_SET_DEFAULT_NAME
    {
      const { bundle } = getCompiledClubBundle();
      bundle.trackId = '___';
      setBundleTextFile(bundle, 'ui/ui_track.json', JSON.stringify({ name: '   ', pitboxes: '4' }));
      const fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_UI_SET_DEFAULT_NAME);
      const ui = parseUiTrackJson(getBundleTextFile(fixed, 'ui/ui_track.json')!);
      expect(ui.name).toBe('Untitled Track');
      expect(ui.pitboxes).toBe('4');
      expect(
        validateTrackBundle(fixed).errors.some(
          (e) => e.code === VALIDATION_CODES.UI_TRACK_NAME_MISSING
        )
      ).toBe(false);
    }

    // 2. FIX_UI_CREATE_DEFAULT
    {
      const { bundle } = getCompiledClubBundle();
      bundle.trackId = '___';
      bundle.files.delete('ui/ui_track.json');
      const fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT);
      const ui = parseUiTrackJson(getBundleTextFile(fixed, 'ui/ui_track.json')!);
      expect(ui.name).toBe('Untitled Track');
      expect(
        validateTrackBundle(fixed).errors.some(
          (e) => e.code === VALIDATION_CODES.UI_TRACK_NAME_MISSING
        )
      ).toBe(false);
    }
  });

  it('Iteration 2: cameras.ini missing CAMERA_COUNT when [CAMERA_0] exists emits CAMERAS_COUNT_MISMATCH and auto-fixes', () => {
    const { bundle } = getCompiledClubBundle();
    const rawCam = getBundleTextFile(bundle, 'data/cameras.ini')!;
    const stripped = rawCam.replace(/^CAMERA_COUNT=.*\r?\n?/im, '');
    setBundleTextFile(bundle, 'data/cameras.ini', stripped);

    const report = validateTrackBundle(bundle);
    expect(report.valid).toBe(false);
    const issue = report.errors.find((e) => e.code === VALIDATION_CODES.CAMERAS_COUNT_MISMATCH);
    expect(issue).toBeDefined();
    expect(issue?.autoFixId).toBe(VALIDATION_AUTOFIX_IDS.FIX_CAMERAS_SYNC_COUNT);

    const repaired = applyValidationAutoFix(bundle, issue!.autoFixId!);
    expect(
      validateTrackBundle(repaired).errors.some(
        (e) => e.code === VALIDATION_CODES.CAMERAS_COUNT_MISMATCH
      )
    ).toBe(false);
  });
});
