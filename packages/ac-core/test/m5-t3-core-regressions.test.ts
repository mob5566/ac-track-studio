import { describe, expect, it } from 'vitest';
import {
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  applyValidationAutoFix,
  cloneTrackBundle,
  compileOverlayKn5,
  compileTrackProject,
  createDefaultSurfaces,
  createStarterTemplate,
  encodePng,
  getBundleTextFile,
  packTrackZip,
  parseAiSpline,
  parseKn5,
  parseModelsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeMapIni,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
  unpackTrackZip,
  validateTrackBundle,
  writeAiSpline,
  writeKn5,
  type Kn5DummyNode,
  type Kn5MeshNode,
  type Kn5Scene,
  type TrackBundle,
} from '../src/index.js';

function makeIdentity(x = 0, y = 0, z = 0): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1,
  ]);
}

function makeFineRoadMesh(name: string, rows = 12, rowSpacing = 1.5, halfWidth = 5): Kn5MeshNode {
  const cols = 2;
  const vertexCount = (rows + 1) * cols;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const tangents = new Float32Array(vertexCount * 3);

  for (let r = 0; r <= rows; r++) {
    const z = r * rowSpacing;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const x = c === 0 ? -halfWidth : halfWidth;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = z;
      normals[idx * 3] = 0;
      normals[idx * 3 + 1] = 1;
      normals[idx * 3 + 2] = 0;
      uvs[idx * 2] = c;
      uvs[idx * 2 + 1] = r;
      tangents[idx * 3] = 1;
      tangents[idx * 3 + 1] = 0;
      tangents[idx * 3 + 2] = 0;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows; r++) {
    const a = r * cols;
    const b = a + 1;
    const c = (r + 1) * cols;
    const d = c + 1;
    indices.push(a, c, b, b, c, d);
  }

  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: true,
    isTransparent: false,
    vertexCount,
    positions,
    normals,
    uvs,
    tangents,
    indices: Uint16Array.from(indices),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [0, 0, (rows * rowSpacing) / 2],
    boundingSphereRadius: Math.hypot(halfWidth, (rows * rowSpacing) / 2),
    isRenderable: false,
    children: [],
  };
}

function makeMinimalCleanScene(spawns: Kn5DummyNode[]): Kn5Scene {
  return {
    version: 5,
    textures: [],
    materials: [
      {
        name: 'MAT_ROAD',
        shaderName: 'ksPerPixel',
        blendMode: 0,
        alphaTested: false,
        depthMode: 0,
        properties: [],
        textureMappings: [],
      },
    ],
    root: {
      nodeClass: 1,
      name: 'ROOT',
      active: true,
      transform: makeIdentity(),
      children: [
        makeFineRoadMesh('1ROAD_0'),
        { nodeClass: 1, name: 'AC_TIME_0_L', active: true, transform: makeIdentity(-5, 0.5, 0), children: [] },
        { nodeClass: 1, name: 'AC_TIME_0_R', active: true, transform: makeIdentity(5, 0.5, 0), children: [] },
        ...spawns,
      ],
    },
  };
}

function makeCleanBundleWithScene(scene: Kn5Scene, pitboxes: string): TrackBundle {
  const trackId = 'm5_t3_track';
  const files = new Map<string, Uint8Array>();
  files.set(`${trackId}.kn5`, writeKn5(scene));
  const bundle: TrackBundle = { trackId, files };
  setBundleTextFile(bundle, 'data/surfaces.ini', serializeSurfacesIni(createDefaultSurfaces()));
  setBundleTextFile(
    bundle,
    'ui/ui_track.json',
    serializeUiTrackJson({
      name: 'M5 T3 Test Track',
      description: 'Regression test track',
      tags: ['circuit'],
      geotags: ['0', '0'],
      country: 'Test',
      city: 'Test',
      length: '500',
      width: '10',
      pitboxes,
      run: 'clockwise',
    })
  );
  const mapPng = encodePng({
    width: 32,
    height: 32,
    data: new Uint8ClampedArray(32 * 32 * 4).fill(255),
  });
  bundle.files.set('map.png', mapPng);
  setBundleTextFile(
    bundle,
    'data/map.ini',
    serializeMapIni({
      width: 32,
      height: 32,
      margin: 10,
      scaleFactor: 1,
      maxSize: 1600,
      xOffset: 16,
      zOffset: 16,
      drawingSize: 10,
    })
  );
  // Minimal valid fast_lane.ai aligned to AC_TIME_0 at (0, 0, 0)
  const idealPoints = [];
  const detailPoints = [];
  for (let i = 0; i < 12; i++) {
    const z = i * 1.5;
    idealPoints.push({ x: 0, y: 0, z, length: z, id: i });
    detailPoints.push({
      speed: 40,
      gas: 1,
      brake: 0,
      obsoleteLatG: 0,
      radius: 1000,
      sideLeft: 5,
      sideRight: 5,
      camber: 0,
      direction: 0,
      normal: [0, 1, 0] as [number, number, number],
      length: z,
      forwardVector: [0, 0, 1] as [number, number, number],
      tag: 0,
      grade: 0,
    });
  }
  bundle.files.set(
    'ai/fast_lane.ai',
    writeAiSpline({ version: 7, hasGrid: false, idealPoints, detailPoints })
  );
  return bundle;
}

function buildMultiLayoutTestBundle(): TrackBundle {
  const club = createStarterTemplate('club_circuit');
  club.id = 'multi_demo';
  const compiled = compileTrackProject(club, { textureFormat: 'png' });
  const baseKn5 = compiled.bundle.files.get('multi_demo.kn5')!;

  const baseModels = {
    models: [{ file: 'multi_demo.kn5', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] }],
    dynamicObjects: [],
  };
  const gpOverlay = compileOverlayKn5(
    [{ id: 'ov_gp', kind: 'ac_object', acObjectType: 'AC_PIT', name: 'AC_PIT_8', position: [0, 1, 0], rotationDeg: [0, 0, 0] }],
    'multi_demo',
    'gp',
    baseModels
  );
  const shortOverlay = compileOverlayKn5(
    [{ id: 'ov_short', kind: 'ac_object', acObjectType: 'AC_PIT', name: 'AC_PIT_8', position: [2, 1, 0], rotationDeg: [0, 0, 0] }],
    'multi_demo',
    'short',
    baseModels
  );

  const files = new Map<string, Uint8Array>();
  files.set('multi_demo.kn5', new Uint8Array(baseKn5));
  files.set('overlay_gp.kn5', gpOverlay.overlayKn5);
  files.set('overlay_short.kn5', shortOverlay.overlayKn5);

  const bundle: TrackBundle = { trackId: 'multi_demo', files };
  setBundleTextFile(bundle, 'models_gp.ini', gpOverlay.modelsIniText);
  setBundleTextFile(bundle, 'models_short.ini', shortOverlay.modelsIniText);

  for (const layout of ['gp', 'short']) {
    for (const [k, v] of compiled.bundle.files.entries()) {
      if (k.startsWith('data/') || k.startsWith('ai/') || k === 'map.png') {
        bundle.files.set(`${layout}/${k}`, new Uint8Array(v));
      } else if (k === 'ui/ui_track.json') {
        const ui = parseUiTrackJson(new TextDecoder().decode(v));
        ui.name = `Multi Demo ${layout.toUpperCase()}`;
        ui.pitboxes = '9';
        setBundleTextFile(bundle, `ui/${layout}/ui_track.json`, serializeUiTrackJson(ui));
      }
    }
  }

  return bundle;
}

describe('M5-T3 Core Regressions (B2, L1, L2, L3)', () => {
  it('B2: emits UI_PITBOXES_MISMATCH monotonically across 0 -> 1 -> 2 AC_START slots without adding AC_HOTLAP_START_0 noise', () => {
    const pits: Kn5DummyNode[] = [
      { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
      { nodeClass: 1, name: 'AC_PIT_1', active: true, transform: makeIdentity(0, 0.5, 6), children: [] },
    ];

    // 0 AC_START_* with pitboxes=2 -> SPAWN_AC_START_0_MISSING + UI_PITBOXES_MISMATCH (2 warnings)
    const b0 = makeCleanBundleWithScene(makeMinimalCleanScene([...pits]), '2');
    const r0 = validateTrackBundle(b0);
    expect(r0.errors).toEqual([]);
    expect(r0.warnings.map((w) => w.code).sort()).toEqual([
      VALIDATION_CODES.SPAWN_AC_START_0_MISSING,
      VALIDATION_CODES.UI_PITBOXES_MISMATCH,
    ]);

    // 1 AC_START_* (AC_START_0 placed) -> SPAWN_AC_START_0_MISSING clears, only UI_PITBOXES_MISMATCH remains (1 warning)
    const b1 = makeCleanBundleWithScene(
      makeMinimalCleanScene([
        ...pits,
        { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 10), children: [] },
      ]),
      '2'
    );
    const r1 = validateTrackBundle(b1);
    expect(r1.errors).toEqual([]);
    expect(r1.warnings.map((w) => w.code)).toEqual([VALIDATION_CODES.UI_PITBOXES_MISMATCH]);
    expect(r1.warnings.length).toBeLessThan(r0.warnings.length);

    // 2 AC_START_* (AC_START_0 & AC_START_1) without AC_HOTLAP_START_0 -> 0 errors, 0 warnings
    const b2 = makeCleanBundleWithScene(
      makeMinimalCleanScene([
        ...pits,
        { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 10), children: [] },
        { nodeClass: 1, name: 'AC_START_1', active: true, transform: makeIdentity(0, 0.5, 14), children: [] },
      ]),
      '2'
    );
    const r2 = validateTrackBundle(b2);
    expect(r2.errors).toEqual([]);
    expect(r2.warnings).toEqual([]);
  });

  it('L1: applyValidationAutoFix handles pure multi-layout bundles (layoutId: undefined) symmetrically with validateTrackBundle', () => {
    const multi = buildMultiLayoutTestBundle();
    // Round-trip through CM ZIP so unpackTrackZip returns layoutId: undefined
    const unpacked = unpackTrackZip(packTrackZip(multi));
    expect(unpacked.layoutId).toBeUndefined();
    expect(validateTrackBundle(unpacked).valid).toBe(true);

    // 1. Delete ui/short/ui_track.json -> FIX_UI_CREATE_DEFAULT must restore ONLY ui/short/ui_track.json
    // and NEVER write a stray root ui/ui_track.json or clobber ui/gp/ui_track.json
    const missingUi = cloneTrackBundle(unpacked);
    missingUi.files.delete('ui/short/ui_track.json');
    const missingRep = validateTrackBundle(missingUi);
    expect(missingRep.errors.some((e) => e.code === VALIDATION_CODES.UI_TRACK_JSON_MISSING)).toBe(true);

    const fixedUi = applyValidationAutoFix(missingUi, VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT);
    expect(fixedUi.layoutId).toBeUndefined();
    expect(fixedUi.files.has('ui/ui_track.json')).toBe(false);
    expect(fixedUi.files.has('ui/short/ui_track.json')).toBe(true);
    expect(parseUiTrackJson(getBundleTextFile(fixedUi, 'ui/gp/ui_track.json')!).name).toBe('Multi Demo GP');
    expect(validateTrackBundle(fixedUi).valid).toBe(true);

    // 2. Layout-scoped config + AI + UI pitboxes defects across both layouts
    const defective = cloneTrackBundle(unpacked);
    const gpSurfaces = parseSurfacesIni(getBundleTextFile(defective, 'gp/data/surfaces.ini')!);
    for (const s of gpSurfaces) {
      if (!s.isValidTrack && !s.isPitlane) s.blackFlagTime = 0;
    }
    setBundleTextFile(defective, 'gp/data/surfaces.ini', serializeSurfacesIni(gpSurfaces));

    const shortUi = parseUiTrackJson(getBundleTextFile(defective, 'ui/short/ui_track.json')!);
    shortUi.pitboxes = '99';
    setBundleTextFile(defective, 'ui/short/ui_track.json', serializeUiTrackJson(shortUi));

    const shortAi = parseAiSpline(defective.files.get('short/ai/fast_lane.ai')!);
    shortAi.detailPoints[0]!.sideLeft = 0.2;
    defective.files.set('short/ai/fast_lane.ai', writeAiSpline(shortAi));

    let cur = defective;
    for (let pass = 0; pass < 8; pass++) {
      const rep = validateTrackBundle(cur);
      const fixable = [...rep.errors, ...rep.warnings].find((i) => i.autoFixId);
      if (!fixable?.autoFixId) break;
      cur = applyValidationAutoFix(cur, fixable.autoFixId);
    }
    expect(cur.layoutId).toBeUndefined();
    expect(validateTrackBundle(cur).valid).toBe(true);
    expect(parseUiTrackJson(getBundleTextFile(cur, 'ui/short/ui_track.json')!).pitboxes).toBe('9');
    expect(parseAiSpline(cur.files.get('short/ai/fast_lane.ai')!).detailPoints[0]!.sideLeft).toBeGreaterThanOrEqual(1.5);
  }, 15_000);

  it('L1 + L2: FIX_KN5_DEDUPE_NAMES & FIX_KN5_SANITIZE_NORMALS repair defective overlay KN5 while keeping clean base KN5 byte-identical', () => {
    const multi = buildMultiLayoutTestBundle();
    const unpacked = unpackTrackZip(packTrackZip(multi));

    // Preserve exact original base KN5 bytes (including simulating a clean v6 header byte)
    const origBaseBytes = new Uint8Array(unpacked.files.get('multi_demo.kn5')!);

    // Inject duplicate node name + zero-length normal ONLY into overlay_short.kn5
    const parsedOverlay = parseKn5(unpacked.files.get('overlay_short.kn5')!);
    expect(parsedOverlay.ok).toBe(true);
    if (!parsedOverlay.ok) return;
    const badMesh = makeFineRoadMesh('DUP_OV_NODE', 2, 1.5, 2);
    badMesh.normals[0] = 0;
    badMesh.normals[1] = 0;
    badMesh.normals[2] = 0;
    parsedOverlay.scene.root.children.push(
      { nodeClass: 1, name: 'DUP_OV_NODE', active: true, transform: makeIdentity(0, 1, 0), children: [] },
      badMesh
    );
    unpacked.files.set('overlay_short.kn5', writeKn5(parsedOverlay.scene, { sanitize: false }));

    const beforeRep = validateTrackBundle(unpacked);
    expect(beforeRep.errors.some((e) => e.code === VALIDATION_CODES.KN5_DUPLICATE_NODE_NAME && e.path === 'overlay_short.kn5')).toBe(true);
    expect(beforeRep.errors.some((e) => e.code === VALIDATION_CODES.KN5_ZERO_LENGTH_NORMAL && e.path === 'overlay_short.kn5')).toBe(true);

    const fixed = applyValidationAutoFix(unpacked, VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES);
    const afterRep = validateTrackBundle(fixed);
    expect(afterRep.valid).toBe(true);
    expect(afterRep.errors).toEqual([]);

    // Base KN5 MUST remain byte-for-byte untouched!
    const afterBaseBytes = fixed.files.get('multi_demo.kn5')!;
    expect(afterBaseBytes.byteLength).toBe(origBaseBytes.byteLength);
    expect(Array.from(afterBaseBytes)).toEqual(Array.from(origBaseBytes));

    // Also verify single-layout overlay mode preserves clean base KN5 byte-for-byte on FIX_KN5_SANITIZE_NORMALS
    const single = makeCleanBundleWithScene(
      makeMinimalCleanScene([
        { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
        { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 5), children: [] },
      ]),
      '1'
    );
    const singleOrigBase = new Uint8Array(single.files.get('m5_t3_track.kn5')!);
    const overlayScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [
        {
          name: 'MAT_OV',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [],
          textureMappings: [],
        },
      ],
      root: {
        nodeClass: 1,
        name: 'OV_ROOT',
        active: true,
        transform: makeIdentity(),
        children: [badMesh],
      },
    };
    single.files.set('overlay.kn5', writeKn5(overlayScene, { sanitize: false }));
    setBundleTextFile(
      single,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'm5_t3_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'overlay.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      })
    );
    expect(parseModelsIni(getBundleTextFile(single, 'models.ini')!).models.length).toBe(2);
    const singleFixed = applyValidationAutoFix(single, VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS);
    expect(validateTrackBundle(singleFixed).valid).toBe(true);
    expect(Array.from(singleFixed.files.get('m5_t3_track.kn5')!)).toEqual(Array.from(singleOrigBase));
  }, 15_000);

  it('L3: disabled pitLane.stallCount does not shadow project.uiMeta.pitboxes during compilation', () => {
    const project = createStarterTemplate('alpine_hillclimb');
    expect(project.pitLane?.enabled).toBe(false);
    project.pitLane!.stallCount = 4;
    project.uiMeta.pitboxes = '10';

    const compiled = compileTrackProject(project, { textureFormat: 'png' });
    expect(compiled.validation.valid).toBe(true);
    expect(compiled.stats.pitBoxes).toBe(10);
    expect(compiled.stats.startPositions).toBe(10);
    const ui = parseUiTrackJson(getBundleTextFile(compiled.bundle, 'ui/ui_track.json')!);
    expect(ui.pitboxes).toBe('10');

    // When pitLane IS enabled, stallCount continues to govern pit/start count
    const enabledProject = createStarterTemplate('club_circuit');
    expect(enabledProject.pitLane?.enabled).toBe(true);
    enabledProject.pitLane!.stallCount = 5;
    enabledProject.uiMeta.pitboxes = '12';
    const compiledEnabled = compileTrackProject(enabledProject, { textureFormat: 'png' });
    expect(compiledEnabled.validation.valid).toBe(true);
    expect(compiledEnabled.stats.pitBoxes).toBe(5);
    expect(parseUiTrackJson(getBundleTextFile(compiledEnabled.bundle, 'ui/ui_track.json')!).pitboxes).toBe('5');
  }, 15_000);

  it('CORE-BLOCKING-1: FIX_UI_SYNC_PITBOXES skips corrupt sibling ui_track.json in pure multi-layout bundles without throwing SyntaxError', () => {
    const multi = buildMultiLayoutTestBundle();
    const unpacked = unpackTrackZip(packTrackZip(multi));

    // Corrupt ui/short/ui_track.json while ui/gp/ui_track.json has wrong pitboxes
    const gpUi = parseUiTrackJson(getBundleTextFile(unpacked, 'ui/gp/ui_track.json')!);
    gpUi.pitboxes = '99';
    setBundleTextFile(unpacked, 'ui/gp/ui_track.json', serializeUiTrackJson(gpUi));
    setBundleTextFile(unpacked, 'ui/short/ui_track.json', '{corrupt json!!!');

    const beforeRep = validateTrackBundle(unpacked);
    expect(beforeRep.errors.some((e) => e.code === VALIDATION_CODES.UI_PITBOXES_MISMATCH)).toBe(true);
    expect(beforeRep.errors.some((e) => e.code === VALIDATION_CODES.UI_TRACK_JSON_MISSING)).toBe(true);

    // Must not throw SyntaxError; must repair gp and leave corrupt short for FIX_UI_CREATE_DEFAULT
    const afterPitFix = applyValidationAutoFix(unpacked, VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES);
    expect(parseUiTrackJson(getBundleTextFile(afterPitFix, 'ui/gp/ui_track.json')!).pitboxes).toBe('9');
    expect(getBundleTextFile(afterPitFix, 'ui/short/ui_track.json')).toBe('{corrupt json!!!');

    const afterCreateFix = applyValidationAutoFix(afterPitFix, VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT);
    const afterFinalSync = applyValidationAutoFix(afterCreateFix, VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES);
    expect(validateTrackBundle(afterFinalSync).valid).toBe(true);
    expect(parseUiTrackJson(getBundleTextFile(afterFinalSync, 'ui/short/ui_track.json')!).pitboxes).toBe('9');
  }, 15_000);

  it('CORE-BLOCKING-2: FIX_KN5_RECOMPUTE_BOUNDS preserves clean v6 base KN5 at x=5000m (Float32 ULP drift) and with Ritter enclosing sphere', () => {
    const upgradeV5ToV6 = (v5Bytes: Uint8Array, unknownV6 = 673425): Uint8Array => {
      const v6 = new Uint8Array(v5Bytes.byteLength + 4);
      v6.set(v5Bytes.subarray(0, 6), 0);
      const dv = new DataView(v6.buffer, v6.byteOffset, v6.byteLength);
      dv.setInt32(6, 6, true);
      dv.setInt32(10, unknownV6, true);
      v6.set(v5Bytes.subarray(10), 14);
      return v6;
    };

    const samplePng = encodePng({
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(4 * 4 * 4).fill(180),
    });

    const attachDiffuseTexture = (scene: Kn5Scene): void => {
      scene.textures = [{ type: 1, name: 'road_diff.png', data: samplePng }];
      scene.materials[0]!.textureMappings = [
        { name: 'txDiffuse', slot: 0, textureName: 'road_diff.png' },
      ];
    };

    const makeOverlayStaleBundle = (baseScene: Kn5Scene): { bundle: TrackBundle; origBaseV6: Uint8Array } => {
      attachDiffuseTexture(baseScene);
      const baseV5 = writeKn5(baseScene, { sanitize: false, recomputeBoundingSpheres: false });
      const origBaseV6 = upgradeV5ToV6(baseV5);
      const parsedCheck = parseKn5(origBaseV6);
      expect(parsedCheck.ok).toBe(true);
      if (parsedCheck.ok) {
        expect(parsedCheck.scene.version).toBe(6);
      }

      const bundle = makeCleanBundleWithScene(baseScene, '1');
      bundle.files.set('m5_t3_track.kn5', new Uint8Array(origBaseV6));

      // Add a dirty overlay.kn5 with stale bounding sphere (radius=0.01 on a 10m mesh)
      const staleMesh = makeFineRoadMesh('VIS_OV_STALE', 2, 2, 5);
      staleMesh.isRenderable = true;
      staleMesh.boundingSphereCenter = [0, 0, 0];
      staleMesh.boundingSphereRadius = 0.01;
      const overlayScene: Kn5Scene = {
        version: 5,
        textures: [{ type: 1, name: 'ov_diff.png', data: samplePng }],
        materials: [
          {
            name: 'MAT_OV',
            shaderName: 'ksPerPixel',
            blendMode: 0,
            alphaTested: false,
            depthMode: 0,
            properties: [],
            textureMappings: [{ name: 'txDiffuse', slot: 0, textureName: 'ov_diff.png' }],
          },
        ],
        root: {
          nodeClass: 1,
          name: 'OV_ROOT',
          active: true,
          transform: makeIdentity(),
          children: [staleMesh],
        },
      };
      bundle.files.set('overlay.kn5', writeKn5(overlayScene, { sanitize: false, recomputeBoundingSpheres: false }));
      setBundleTextFile(
        bundle,
        'models.ini',
        serializeModelsIni({
          models: [
            { file: 'm5_t3_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
            { file: 'overlay.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          ],
          dynamicObjects: [],
        })
      );
      return { bundle, origBaseV6 };
    };

    // Case 1: Clean v6 base at x = 5000m where Float32 ULP (4.88e-4) > 1e-4
    const farMesh = makeFineRoadMesh('VIS_FAR_ULP', 1, 1.5, 1);
    farMesh.isRenderable = true;
    farMesh.vertexCount = 3;
    farMesh.positions = new Float32Array([
      5000.0, 0, 0,
      Math.fround(5000.0 + 4.8828125e-4), 0, 0,
      5000.0, 1.0, 0,
    ]);
    farMesh.normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    farMesh.uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    farMesh.tangents = new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]);
    farMesh.indices = Uint16Array.from([0, 1, 2]);
    // Simulate Float32-rounded stored center (cx = 5000.0 while Float64 midpoint = 5000.000244140625)
    farMesh.boundingSphereCenter = [5000.0, 0.5, 0];
    farMesh.boundingSphereRadius = 0.5005;

    const sceneUlp = makeMinimalCleanScene([
      { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
      { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 5), children: [] },
    ]);
    sceneUlp.root.children.push(farMesh);

    const ulpCase = makeOverlayStaleBundle(sceneUlp);
    const ulpBefore = validateTrackBundle(ulpCase.bundle);
    expect(ulpBefore.valid).toBe(true);
    expect(ulpBefore.warnings.some((w) => w.code === VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE && w.path === 'overlay.kn5')).toBe(true);
    expect(ulpBefore.warnings.some((w) => w.path === 'm5_t3_track.kn5')).toBe(false);

    const ulpFixed = applyValidationAutoFix(ulpCase.bundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS);
    const ulpAfter = validateTrackBundle(ulpFixed);
    expect(ulpAfter.valid).toBe(true);
    expect(ulpAfter.warnings).toEqual([]);
    expect(Array.from(ulpFixed.files.get('m5_t3_track.kn5')!)).toEqual(Array.from(ulpCase.origBaseV6));

    // Case 2: Clean external v6 base with valid Ritter enclosing sphere (+0.05m center offset, 0 warnings)
    const ritterMesh = makeFineRoadMesh('VIS_RITTER', 4, 2, 5);
    ritterMesh.isRenderable = true;
    ritterMesh.boundingSphereCenter = [0.05, 0.02, 4.03];
    ritterMesh.boundingSphereRadius = Math.hypot(5.05, 0.02, 4.03) + 0.05;

    const sceneRitter = makeMinimalCleanScene([
      { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
      { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 5), children: [] },
    ]);
    sceneRitter.root.children.push(ritterMesh);

    const ritterCase = makeOverlayStaleBundle(sceneRitter);
    const ritterBefore = validateTrackBundle(ritterCase.bundle);
    expect(ritterBefore.valid).toBe(true);
    expect(ritterBefore.warnings.some((w) => w.code === VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE && w.path === 'overlay.kn5')).toBe(true);
    expect(ritterBefore.warnings.some((w) => w.path === 'm5_t3_track.kn5')).toBe(false);

    const ritterFixed = applyValidationAutoFix(ritterCase.bundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS);
    const ritterAfter = validateTrackBundle(ritterFixed);
    expect(ritterAfter.valid).toBe(true);
    expect(ritterAfter.warnings).toEqual([]);
    expect(Array.from(ritterFixed.files.get('m5_t3_track.kn5')!)).toEqual(Array.from(ritterCase.origBaseV6));
  });

  it('CORE-BLOCKING-3: FIX_BUNDLE_REMOVE_ROOT_UI is a no-op on hybrid bundles with root data/* + models_gp.ini', () => {
    const hybrid = makeCleanBundleWithScene(
      makeMinimalCleanScene([
        { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
        { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 5), children: [] },
      ]),
      '1'
    );
    // Add an extra models_gp.ini while keeping root data/surfaces.ini and root ui/ui_track.json (no root models.ini)
    setBundleTextFile(
      hybrid,
      'models_gp.ini',
      serializeModelsIni({
        models: [{ file: 'm5_t3_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      })
    );
    expect(validateTrackBundle(hybrid).valid).toBe(true);

    const afterFix = applyValidationAutoFix(hybrid, VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_REMOVE_ROOT_UI);
    expect(afterFix.files.has('ui/ui_track.json')).toBe(true);
    expect(validateTrackBundle(afterFix).valid).toBe(true);
  });

  it('CORE-HARDEN-1: clean-validating v6 base KN5 with a harmless sliver visual triangle stays byte-identical on FIX_KN5_DEDUPE_NAMES and FIX_KN5_SANITIZE_NORMALS', () => {
    const samplePng = encodePng({
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(4 * 4 * 4).fill(180),
    });

    const sliverMesh = makeFineRoadMesh('VIS_SLIVER_BASE', 1, 1.5, 2);
    sliverMesh.isRenderable = true;
    // Append 3 collinear vertices forming 1 harmless zero-area sliver triangle with valid unit normals
    const baseVerts = sliverMesh.vertexCount;
    const nextPositions = new Float32Array((baseVerts + 3) * 3);
    nextPositions.set(sliverMesh.positions);
    nextPositions.set([0, 0, 0, 1, 0, 0, 2, 0, 0], baseVerts * 3);
    const nextNormals = new Float32Array((baseVerts + 3) * 3);
    nextNormals.set(sliverMesh.normals);
    nextNormals.set([0, 1, 0, 0, 1, 0, 0, 1, 0], baseVerts * 3);
    const nextUvs = new Float32Array((baseVerts + 3) * 2);
    nextUvs.set(sliverMesh.uvs);
    nextUvs.set([0, 0, 0.5, 0, 1, 0], baseVerts * 2);
    const nextTangents = new Float32Array((baseVerts + 3) * 3);
    nextTangents.set(sliverMesh.tangents);
    nextTangents.set([1, 0, 0, 1, 0, 0, 1, 0, 0], baseVerts * 3);
    const nextIndices = new Uint16Array(sliverMesh.indices.length + 3);
    nextIndices.set(sliverMesh.indices);
    nextIndices.set([baseVerts, baseVerts + 1, baseVerts + 2], sliverMesh.indices.length);

    sliverMesh.vertexCount = baseVerts + 3;
    sliverMesh.positions = nextPositions;
    sliverMesh.normals = nextNormals;
    sliverMesh.uvs = nextUvs;
    sliverMesh.tangents = nextTangents;
    sliverMesh.indices = nextIndices;

    const baseScene = makeMinimalCleanScene([
      { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
      { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 5), children: [] },
    ]);
    baseScene.textures = [{ type: 1, name: 'road_diff.png', data: samplePng }];
    baseScene.materials[0]!.textureMappings = [
      { name: 'txDiffuse', slot: 0, textureName: 'road_diff.png' },
    ];
    baseScene.root.children.push(sliverMesh);

    const baseV5 = writeKn5(baseScene, { sanitize: false, recomputeBoundingSpheres: true });
    const baseV6 = new Uint8Array(baseV5.byteLength + 4);
    baseV6.set(baseV5.subarray(0, 6), 0);
    const dv = new DataView(baseV6.buffer, baseV6.byteOffset, baseV6.byteLength);
    dv.setInt32(6, 6, true);
    dv.setInt32(10, 673425, true);
    baseV6.set(baseV5.subarray(10), 14);

    const bundle = makeCleanBundleWithScene(baseScene, '1');
    bundle.files.set('m5_t3_track.kn5', new Uint8Array(baseV6));
    expect(validateTrackBundle(bundle).valid).toBe(true);
    expect(validateTrackBundle(bundle).warnings).toEqual([]);

    // Overlay with duplicate name + zero normal
    const badOvMesh = makeFineRoadMesh('OV_DUP', 2, 1.5, 2);
    badOvMesh.normals[0] = 0;
    badOvMesh.normals[1] = 0;
    badOvMesh.normals[2] = 0;
    const ovScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [
        {
          name: 'MAT_OV',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [],
          textureMappings: [],
        },
      ],
      root: {
        nodeClass: 1,
        name: 'OV_ROOT',
        active: true,
        transform: makeIdentity(),
        children: [
          { nodeClass: 1, name: 'OV_DUP', active: true, transform: makeIdentity(0, 1, 0), children: [] },
          badOvMesh,
        ],
      },
    };
    bundle.files.set('overlay.kn5', writeKn5(ovScene, { sanitize: false }));
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'm5_t3_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'overlay.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      })
    );

    const afterDedupe = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES);
    expect(Array.from(afterDedupe.files.get('m5_t3_track.kn5')!)).toEqual(Array.from(baseV6));
    expect(validateTrackBundle(afterDedupe).valid).toBe(true);

    // Also test FIX_KN5_SANITIZE_NORMALS directly when overlay has only a zero-normal defect
    const normBundle = cloneTrackBundle(bundle);
    ovScene.root.children = [badOvMesh];
    normBundle.files.set('overlay.kn5', writeKn5(ovScene, { sanitize: false }));
    const afterNormFix = applyValidationAutoFix(normBundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS);
    expect(Array.from(afterNormFix.files.get('m5_t3_track.kn5')!)).toEqual(Array.from(baseV6));
    expect(validateTrackBundle(afterNormFix).valid).toBe(true);
  });

  it('CORE-HARDEN-2: rejects fractional and non-integer ui_track.json pitboxes ("1.5", "4.5", "12abc") with UI_PITBOXES_MISMATCH', () => {
    const spawns: Kn5DummyNode[] = [];
    for (let i = 0; i < 6; i++) {
      spawns.push(
        { nodeClass: 1, name: `AC_PIT_${i}`, active: true, transform: makeIdentity(0, 0.5, 2 + i * 2), children: [] },
        { nodeClass: 1, name: `AC_START_${i}`, active: true, transform: makeIdentity(2, 0.5, 2 + i * 2), children: [] }
      );
    }
    const baseScene = makeMinimalCleanScene(spawns);

    for (const invalidPitboxes of ['1.5', '4.5', '12abc', '1e1', '0', '-2', '']) {
      const b = makeCleanBundleWithScene(baseScene, invalidPitboxes);
      const rep = validateTrackBundle(b);
      expect(rep.valid).toBe(false);
      expect(
        rep.errors.some(
          (e) =>
            e.code === VALIDATION_CODES.UI_PITBOXES_MISMATCH &&
            e.message.includes('must be a positive integer >= 1') &&
            e.autoFixId === VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES
        )
      ).toBe(true);

      const fixed = applyValidationAutoFix(b, VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES);
      expect(validateTrackBundle(fixed).valid).toBe(true);
      expect(parseUiTrackJson(getBundleTextFile(fixed, 'ui/ui_track.json')!).pitboxes).toBe('6');
    }
  });
});
