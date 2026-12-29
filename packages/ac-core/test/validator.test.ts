import { describe, expect, it } from 'vitest';
import { strToU8 } from 'fflate';
import {
  AI_SPLINE_VERSION,
  DDS_TOTAL_HEADER_SIZE,
  FOURCC_DX10,
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  applyValidationAutoFix,
  cloneTrackBundle,
  computeBoundingSphere,
  createDefaultSurfaces,
  encodeDds,
  encodePng,
  parseKn5,
  serializeCameraFacingIni,
  serializeMapIni,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  validateTrackBundle,
  writeAiSpline,
  writeKn5,
  type AiSpline,
  type Kn5MeshNode,
  type Kn5Scene,
  type TrackBundle,
} from '../src/index.js';

function makeIdentity(tx = 0, ty = 0, tz = 0, scale = 1): Float32Array {
  return new Float32Array([
    scale, 0, 0, 0,
    0, scale, 0, 0,
    0, 0, scale, 0,
    tx, ty, tz, 1,
  ]);
}

function makeDds(w = 8, h = 8, mipmaps = true): Uint8Array {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 90;
    data[i * 4 + 1] = 95;
    data[i * 4 + 2] = 100;
    data[i * 4 + 3] = 255;
  }
  return encodeDds({ width: w, height: h, data }, { format: 'DXT5', mipmaps });
}

function makeFineRoadMesh(name = '1ROAD_0', rows = 20, step = 1.5, width = 10): Kn5MeshNode {
  const cols = 3; // 5m wide quads -> max edge hypot(5, 1.5) = 5.22m <= 6.0m
  const vCount = (rows + 1) * cols;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const tangents = new Float32Array(vCount * 3);

  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      positions[idx * 3] = (c / (cols - 1) - 0.5) * width;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = r * step;
      normals[idx * 3] = 0;
      normals[idx * 3 + 1] = 1;
      normals[idx * 3 + 2] = 0;
      uvs[idx * 2] = c / (cols - 1);
      uvs[idx * 2 + 1] = r * 0.25;
      tangents[idx * 3] = 1;
      tangents[idx * 3 + 1] = 0;
      tangents[idx * 3 + 2] = 0;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const sphere = computeBoundingSphere(positions);
  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: true,
    isTransparent: false,
    vertexCount: vCount,
    positions,
    normals,
    uvs,
    tangents,
    indices: Uint16Array.from(indices),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: sphere.center,
    boundingSphereRadius: sphere.radius,
    isRenderable: true,
    children: [],
  };
}

function makeAiSpline(count = 20, step = 1.5, side = 5): AiSpline {
  const idealPoints = [];
  const detailPoints = [];
  for (let i = 0; i < count; i++) {
    const z = i * step;
    idealPoints.push({ x: 0, y: 0, z, length: z, id: i });
    detailPoints.push({
      speed: 40,
      gas: 1,
      brake: 0,
      obsoleteLatG: 0,
      radius: 0,
      sideLeft: side,
      sideRight: side,
      camber: 0,
      direction: 0,
      normal: [0, 1, 0] as [number, number, number],
      length: z,
      forwardVector: [0, 0, 1] as [number, number, number],
      tag: 0,
      grade: 0,
    });
  }
  return { version: AI_SPLINE_VERSION, lapTime: 30000, sampleCount: count, idealPoints, detailPoints };
}

function makeBaselineScene(): Kn5Scene {
  return {
    version: 5,
    textures: [{ type: 1, name: 'road_d.dds', data: makeDds(8, 8, true) }],
    materials: [
      {
        name: 'MAT_ROAD',
        shaderName: 'ksPerPixel',
        blendMode: 0,
        alphaTested: false,
        depthMode: 0,
        properties: [],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'road_d.dds' }],
      },
    ],
    root: {
      nodeClass: 1,
      name: 'ROOT',
      active: true,
      transform: makeIdentity(),
      children: [
        makeFineRoadMesh('1ROAD_0', 20, 1.5, 10),
        { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(0, 0.5, 2), children: [] },
        { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.5, 5), children: [] },
        { nodeClass: 1, name: 'AC_TIME_0_L', active: true, transform: makeIdentity(-5, 0.5, 0), children: [] },
        { nodeClass: 1, name: 'AC_TIME_0_R', active: true, transform: makeIdentity(5, 0.5, 0), children: [] },
      ],
    },
  };
}

function makeValidBundle(trackId = 'test_track'): TrackBundle {
  const files = new Map<string, Uint8Array>();
  files.set(`${trackId}.kn5`, writeKn5(makeBaselineScene()));
  files.set('data/surfaces.ini', strToU8(serializeSurfacesIni(createDefaultSurfaces())));
  files.set('ai/fast_lane.ai', writeAiSpline(makeAiSpline(20, 1.5, 5)));
  const mapPng = encodePng({ width: 64, height: 48, data: new Uint8ClampedArray(64 * 48 * 4).fill(255) });
  files.set('map.png', mapPng);
  files.set(
    'data/map.ini',
    strToU8(
      serializeMapIni({
        width: 64,
        height: 48,
        margin: 20,
        scaleFactor: 1,
        maxSize: 1600,
        xOffset: 30,
        zOffset: 20,
        drawingSize: 10,
      })
    )
  );
  files.set(
    'ui/ui_track.json',
    strToU8(
      serializeUiTrackJson({
        name: 'Test Track',
        description: 'Baseline valid track',
        tags: ['circuit'],
        geotags: ['0', '0'],
        country: 'Italy',
        city: 'Monza',
        length: '30',
        width: '10',
        pitboxes: '1',
        run: 'clockwise',
      })
    )
  );
  return { trackId, files };
}

describe('AC Compliance Validator (EC-1..EC-19 + EX-20..EX-26) & Auto-Fix Engine', () => {
  it('passes clean baseline bundle with zero errors and zero warnings', () => {
    const report = validateTrackBundle(makeValidBundle());
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it('EC-1 & EC-2 & EX-21: detects vertex limit / bad index, duplicate names, zero normals, and auto-fixes cleanly', () => {
    // EC-2 Duplicate node names + EX-21 Zero normals written with sanitize: false
    const scene = makeBaselineScene();
    const road = scene.root.children[0] as Kn5MeshNode;
    road.normals[0] = 0;
    road.normals[1] = 0;
    road.normals[2] = 0;
    scene.root.children.push({
      nodeClass: 1,
      name: 'AC_PIT_0', // duplicate!
      active: true,
      transform: makeIdentity(2, 0.5, 2),
      children: [],
    });

    const bundle = makeValidBundle();
    bundle.files.set('test_track.kn5', writeKn5(scene, { sanitize: false }));

    const report = validateTrackBundle(bundle);
    expect(report.errors.some((e) => e.code === VALIDATION_CODES.KN5_DUPLICATE_NODE_NAME)).toBe(true);
    expect(report.errors.some((e) => e.code === VALIDATION_CODES.KN5_ZERO_LENGTH_NORMAL)).toBe(true);

    // Immutability check + auto-fix
    const origBytes = new Uint8Array(bundle.files.get('test_track.kn5')!);
    const fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_DEDUPE_NAMES);
    expect(Array.from(bundle.files.get('test_track.kn5')!)).toEqual(Array.from(origBytes));

    const after = validateTrackBundle(fixed);
    expect(after.errors.some((e) => e.code === VALIDATION_CODES.KN5_DUPLICATE_NODE_NAME)).toBe(false);
    expect(after.errors.some((e) => e.code === VALIDATION_CODES.KN5_ZERO_LENGTH_NORMAL)).toBe(false);

    // EC-1 Out-of-range index on wire
    const sceneBadIdx = makeBaselineScene();
    const r2 = sceneBadIdx.root.children[0] as Kn5MeshNode;
    r2.indices[0] = 9999; // >= vertexCount
    const b1 = makeValidBundle();
    b1.files.set('test_track.kn5', writeKn5(sceneBadIdx, { sanitize: false }));
    const rep1 = validateTrackBundle(b1);
    expect(rep1.errors.some((e) => e.code === VALIDATION_CODES.KN5_VERTEX_LIMIT_EXCEEDED)).toBe(true);
    const fixed1 = applyValidationAutoFix(b1, VALIDATION_AUTOFIX_IDS.FIX_KN5_SPLIT_MESHES);
    expect(validateTrackBundle(fixed1).errors.some((e) => e.code === VALIDATION_CODES.KN5_VERTEX_LIMIT_EXCEEDED)).toBe(false);
  });

  it('EC-3: reports KN5_ENCRYPTED warning (non-blocking) for KN5ENC and KN5_PARSE_ERROR for corrupt KN5', () => {
    const bundle = makeValidBundle();
    const validKn5 = bundle.files.get('test_track.kn5')!;
    const enc = new Uint8Array(validKn5.byteLength + 48);
    enc.set(validKn5, 0);
    const marker = '__AC_SHADERS_PATCH_KN5ENC_v1__';
    for (let i = 0; i < marker.length; i++) enc[validKn5.byteLength + 8 + i] = marker.charCodeAt(i);
    bundle.files.set('test_track.kn5', enc);

    const repEnc = validateTrackBundle(bundle);
    expect(repEnc.valid).toBe(true); // Non-blocking!
    expect(repEnc.warnings.some((w) => w.code === VALIDATION_CODES.KN5_ENCRYPTED)).toBe(true);

    const corrupt = makeValidBundle();
    corrupt.files.set('test_track.kn5', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    const repCorrupt = validateTrackBundle(corrupt);
    expect(repCorrupt.valid).toBe(false);
    expect(repCorrupt.errors.some((e) => e.code === VALIDATION_CODES.KN5_PARSE_ERROR)).toBe(true);
  });

  it('EC-4: detects DX10 DDS header (vanilla error / csp warning) and missing mipmaps, and auto-fixes to DX9 mipmapped', () => {
    const noMipDds = makeDds(16, 16, false);
    const dx10 = new Uint8Array(DDS_TOTAL_HEADER_SIZE + 20 + (noMipDds.byteLength - DDS_TOTAL_HEADER_SIZE));
    dx10.set(noMipDds.subarray(0, DDS_TOTAL_HEADER_SIZE), 0);
    const dv = new DataView(dx10.buffer);
    dv.setUint32(84, FOURCC_DX10, true);
    dv.setUint32(128, 77, true); // BC3_UNORM
    dx10.set(noMipDds.subarray(DDS_TOTAL_HEADER_SIZE), 148);

    const scene = makeBaselineScene();
    scene.textures[0]!.data = dx10;
    const bundle = makeValidBundle();
    bundle.files.set('test_track.kn5', writeKn5(scene));

    expect(validateTrackBundle(bundle, { target: 'vanilla' }).errors.some((e) => e.code === VALIDATION_CODES.DDS_DX10_HEADER)).toBe(true);
    expect(validateTrackBundle(bundle, { target: 'csp' }).warnings.some((w) => w.code === VALIDATION_CODES.DDS_DX10_HEADER)).toBe(true);

    const fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS);
    const repAfter = validateTrackBundle(fixed, { target: 'vanilla' });
    expect(repAfter.errors.some((e) => e.code === VALIDATION_CODES.DDS_DX10_HEADER)).toBe(false);
    expect(repAfter.warnings.some((w) => w.code === VALIDATION_CODES.DDS_MISSING_MIPMAPS)).toBe(false);

    // Missing mipmaps alone
    const sceneNoMip = makeBaselineScene();
    sceneNoMip.textures[0]!.data = noMipDds;
    const bNoMip = makeValidBundle();
    bNoMip.files.set('test_track.kn5', writeKn5(sceneNoMip));
    expect(validateTrackBundle(bNoMip).warnings.some((w) => w.code === VALIDATION_CODES.DDS_MISSING_MIPMAPS)).toBe(true);
    const fixedNoMip = applyValidationAutoFix(bNoMip, VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS);
    expect(validateTrackBundle(fixedNoMip).warnings.some((w) => w.code === VALIDATION_CODES.DDS_MISSING_MIPMAPS)).toBe(false);
  });

  it('EC-5, EC-6, EC-7, EC-8, EC-9: physics colliders, prefixes, sticky walls, coarse road, non-unit scales', () => {
    // EC-5: inactive physics collider
    const s5 = makeBaselineScene();
    (s5.root.children[0] as Kn5MeshNode).active = false;
    const b5 = makeValidBundle();
    b5.files.set('test_track.kn5', writeKn5(s5));
    expect(validateTrackBundle(b5).errors.some((e) => e.code === VALIDATION_CODES.PHYSICS_COLLIDER_INACTIVE)).toBe(true);
    const f5 = applyValidationAutoFix(b5, VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_COLLIDERS);
    expect(validateTrackBundle(f5).errors.some((e) => e.code === VALIDATION_CODES.PHYSICS_COLLIDER_INACTIVE)).toBe(false);

    // EC-6: 0ROAD invalid prefix + MISSING_DRIVABLE_ROAD
    const s6 = makeBaselineScene();
    (s6.root.children[0] as Kn5MeshNode).name = '0ROAD_0';
    const b6 = makeValidBundle();
    b6.files.set('test_track.kn5', writeKn5(s6));
    const rep6 = validateTrackBundle(b6);
    expect(rep6.warnings.some((w) => w.code === VALIDATION_CODES.PHYSICS_INVALID_PREFIX)).toBe(true);
    expect(rep6.errors.some((e) => e.code === VALIDATION_CODES.MISSING_DRIVABLE_ROAD)).toBe(true);
    const f6 = applyValidationAutoFix(b6, VALIDATION_AUTOFIX_IDS.FIX_KN5_FIX_PHYSICS_PREFIX);
    const rep6After = validateTrackBundle(f6);
    expect(rep6After.warnings.some((w) => w.code === VALIDATION_CODES.PHYSICS_INVALID_PREFIX)).toBe(false);
    expect(rep6After.errors.some((e) => e.code === VALIDATION_CODES.MISSING_DRIVABLE_ROAD)).toBe(false);

    // EC-7: double-sided sticky wall triangles
    const s7 = makeBaselineScene();
    const wallPos = new Float32Array([0, 0, 0, 0, 2, 0, 0, 0, 5]);
    const wallSphere = computeBoundingSphere(wallPos);
    s7.root.children.push({
      nodeClass: 2,
      name: '1WALL_LEFT',
      active: true,
      castShadows: false,
      isVisible: true,
      isTransparent: false,
      vertexCount: 3,
      positions: wallPos,
      normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
      uvs: new Float32Array([0, 0, 0, 1, 1, 0]),
      tangents: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 1]), // opposite winding coincident pair!
      materialId: 0,
      layer: 0,
      lodIn: 0,
      lodOut: 0,
      boundingSphereCenter: wallSphere.center,
      boundingSphereRadius: wallSphere.radius,
      isRenderable: true,
      children: [],
    });
    const b7 = makeValidBundle();
    b7.files.set('test_track.kn5', writeKn5(s7));
    expect(validateTrackBundle(b7).warnings.some((w) => w.code === VALIDATION_CODES.WALL_DOUBLE_SIDED_STICKY)).toBe(true);
    const f7 = applyValidationAutoFix(b7, VALIDATION_AUTOFIX_IDS.FIX_KN5_STRIP_WALL_BACKFACES);
    expect(validateTrackBundle(f7).warnings.some((w) => w.code === VALIDATION_CODES.WALL_DOUBLE_SIDED_STICKY)).toBe(false);

    // EC-8: coarse 1ROAD triangles (> 6m edge)
    const s8 = makeBaselineScene();
    s8.root.children[0] = makeFineRoadMesh('1ROAD_0', 3, 10, 10);
    const b8 = makeValidBundle();
    b8.files.set('test_track.kn5', writeKn5(s8));
    expect(validateTrackBundle(b8).warnings.some((w) => w.code === VALIDATION_CODES.PHYSICS_ROAD_COARSE_TRIS)).toBe(true);

    // EC-9: non-unit scale on AC_PIT_0 dummy
    const s9 = makeBaselineScene();
    s9.root.children[1] = {
      nodeClass: 1,
      name: 'AC_PIT_0',
      active: true,
      transform: makeIdentity(0, 0.5, 2, 100), // 100x scale bug!
      children: [],
    };
    const b9 = makeValidBundle();
    b9.files.set('test_track.kn5', writeKn5(s9));
    expect(validateTrackBundle(b9).errors.some((e) => e.code === VALIDATION_CODES.KN5_NON_UNIT_SCALE)).toBe(true);
    const f9 = applyValidationAutoFix(b9, VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES);
    expect(validateTrackBundle(f9).errors.some((e) => e.code === VALIDATION_CODES.KN5_NON_UNIT_SCALE)).toBe(false);
  });

  it('EC-10, EC-11, EC-17: surfaces.ini race-cut bug, PIT before ROAD, and CSP WAV_PITCH toggle + auto-fixes', () => {
    const badSurfaces = createDefaultSurfaces();
    // Move PIT before ROAD (EC-11), set GRASS blackFlagTime=0 (EC-10), set ROAD wavPitch=extended-0 (EC-17)
    const pit = badSurfaces.pop()!;
    badSurfaces.unshift(pit);
    const grass = badSurfaces.find((s) => s.key === 'GRASS')!;
    grass.blackFlagTime = 0;
    const road = badSurfaces.find((s) => s.key === 'ROAD')!;
    road.wavPitch = 'extended-0';

    const bundle = makeValidBundle();
    bundle.files.set('data/surfaces.ini', strToU8(serializeSurfacesIni(badSurfaces)));

    const repVanilla = validateTrackBundle(bundle, { target: 'vanilla' });
    expect(repVanilla.errors.some((e) => e.code === VALIDATION_CODES.SURFACE_RACE_CUT_DISABLED)).toBe(true);
    expect(repVanilla.errors.some((e) => e.code === VALIDATION_CODES.SURFACE_PIT_ORDER)).toBe(true);
    expect(repVanilla.errors.some((e) => e.code === VALIDATION_CODES.SURFACE_CSP_EXTENDED_IN_VANILLA)).toBe(true);

    const repCsp = validateTrackBundle(bundle, { target: 'csp' });
    expect(repCsp.warnings.some((w) => w.code === VALIDATION_CODES.SURFACE_CSP_EXTENDED_IN_VANILLA)).toBe(true);

    let fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_SURFACE_PIT_ORDER);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_SURFACE_VANILLA_WAV_PITCH);
    const repAfter = validateTrackBundle(fixed, { target: 'vanilla' });
    expect(repAfter.valid).toBe(true);
  });

  it('EC-12, EC-13, EC-14, EC-15: AI malformed, Point 0 desync, narrow borders, excessive points, out-of-bounds + auto-fixes', () => {
    // EC-12 Malformed
    const b12 = makeValidBundle();
    b12.files.set('ai/fast_lane.ai', new Uint8Array([1, 2, 3, 4]));
    expect(validateTrackBundle(b12).errors.some((e) => e.code === VALIDATION_CODES.AI_SPLINE_MALFORMED)).toBe(true);

    // EC-13 Point 0 desynced (rotated by 10 points -> 15m away -> warning; 22 points -> >30m -> error)
    const b13 = makeValidBundle();
    const s13 = makeAiSpline(25, 1.5, 5);
    // Rotate points so index 0 is at z = 33m (far from AC_TIME_0 at z = 0)
    const rotated = {
      ...s13,
      idealPoints: [...s13.idealPoints.slice(22), ...s13.idealPoints.slice(0, 22)].map((p, i) => ({ ...p, id: i })),
      detailPoints: [...s13.detailPoints.slice(22), ...s13.detailPoints.slice(0, 22)],
    };
    b13.files.set('ai/fast_lane.ai', writeAiSpline(rotated));
    expect(validateTrackBundle(b13).errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(true);
    const f13 = applyValidationAutoFix(b13, VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0);
    expect(validateTrackBundle(f13).errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(false);
    expect(validateTrackBundle(f13).warnings.some((w) => w.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(false);

    // EC-14 Narrow borders & excessive points
    const b14 = makeValidBundle();
    b14.files.set('ai/fast_lane.ai', writeAiSpline(makeAiSpline(15_050, 0.002, 0.5)));
    const rep14 = validateTrackBundle(b14);
    expect(rep14.warnings.some((w) => w.code === VALIDATION_CODES.AI_NARROW_BORDERS)).toBe(true);
    expect(rep14.errors.some((e) => e.code === VALIDATION_CODES.AI_EXCESSIVE_POINTS)).toBe(true);
    let f14 = applyValidationAutoFix(b14, VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS);
    f14 = applyValidationAutoFix(f14, VALIDATION_AUTOFIX_IDS.FIX_AI_DOWNSAMPLE);
    const rep14After = validateTrackBundle(f14);
    expect(rep14After.warnings.some((w) => w.code === VALIDATION_CODES.AI_NARROW_BORDERS)).toBe(false);
    expect(rep14After.errors.some((e) => e.code === VALIDATION_CODES.AI_EXCESSIVE_POINTS)).toBe(false);

    // EC-15 Out of bounds stale AI
    const b15 = makeValidBundle();
    const farAi = makeAiSpline(10, 2, 5);
    farAi.idealPoints.forEach((p) => {
      p.x += 500;
      p.z += 500;
    });
    b15.files.set('ai/fast_lane.ai', writeAiSpline(farAi));
    expect(validateTrackBundle(b15).errors.some((e) => e.code === VALIDATION_CODES.AI_OUT_OF_BOUNDS)).toBe(true);
  });

  it('EC-16, EC-18, EC-19: ui_track.json pitboxes, camera_facing dummy target, ac_crew.dds + auto-fixes', () => {
    // EC-16 missing ui_track.json
    const b16 = makeValidBundle();
    b16.files.delete('ui/ui_track.json');
    expect(validateTrackBundle(b16).errors.some((e) => e.code === VALIDATION_CODES.UI_TRACK_JSON_MISSING)).toBe(true);
    const f16 = applyValidationAutoFix(b16, VALIDATION_AUTOFIX_IDS.FIX_UI_CREATE_DEFAULT);
    expect(validateTrackBundle(f16).valid).toBe(true);

    // EC-16 pitboxes mismatch
    const b16b = makeValidBundle();
    b16b.files.set(
      'ui/ui_track.json',
      strToU8(
        serializeUiTrackJson({
          name: 'T',
          description: '',
          tags: [],
          geotags: [],
          country: '',
          city: '',
          length: '100',
          width: '10',
          pitboxes: '12',
          run: 'clockwise',
        })
      )
    );
    expect(validateTrackBundle(b16b).errors.some((e) => e.code === VALIDATION_CODES.UI_PITBOXES_MISMATCH)).toBe(true);
    const f16b = applyValidationAutoFix(b16b, VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES);
    expect(validateTrackBundle(f16b).valid).toBe(true);

    // EC-18 camera_facing targeting Dummy
    const b18 = makeValidBundle();
    b18.files.set(
      'data/camera_facing.ini',
      strToU8(
        serializeCameraFacingIni([
          { surface: 'AC_PIT_0', elements: 10, size: [1, 2], texture: 'crowd.dds' },
        ])
      )
    );
    expect(validateTrackBundle(b18, { target: 'vanilla' }).errors.some((e) => e.code === VALIDATION_CODES.CAMERA_FACING_DUMMY_TARGET)).toBe(true);
    expect(validateTrackBundle(b18, { target: 'csp' }).warnings.some((w) => w.code === VALIDATION_CODES.CAMERA_FACING_DUMMY_TARGET)).toBe(true);
    const f18 = applyValidationAutoFix(b18, VALIDATION_AUTOFIX_IDS.FIX_CAMERA_FACING_DUMMY);
    expect(validateTrackBundle(f18).valid).toBe(true);

    // EC-19 ac_crew.dds embedded
    const s19 = makeBaselineScene();
    s19.textures.push({ type: 1, name: 'ac_crew.dds', data: makeDds(4, 4, true) });
    const b19 = makeValidBundle();
    b19.files.set('test_track.kn5', writeKn5(s19));
    expect(validateTrackBundle(b19).warnings.some((w) => w.code === VALIDATION_CODES.KN5_AC_CREW_DDS_OVERRIDE)).toBe(true);
    const f19 = applyValidationAutoFix(b19, VALIDATION_AUTOFIX_IDS.FIX_KN5_REMOVE_AC_CREW_DDS);
    expect(validateTrackBundle(f19).warnings.some((w) => w.code === VALIDATION_CODES.KN5_AC_CREW_DDS_OVERRIDE)).toBe(false);
  });

  it('EX-20..EX-26: bounds, trackId/models case, map.ini sync, spawns/gates, missing texture/shader, multi-layout conflict', () => {
    // EX-20 stale bounding sphere + large bounding sphere
    const s20 = makeBaselineScene();
    const road20 = s20.root.children[0] as Kn5MeshNode;
    road20.boundingSphereRadius = 0.1;
    const b20 = makeValidBundle();
    b20.files.set('test_track.kn5', writeKn5(s20, { sanitize: false }));
    expect(validateTrackBundle(b20).warnings.some((w) => w.code === VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE)).toBe(true);
    const f20 = applyValidationAutoFix(b20, VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS);
    expect(validateTrackBundle(f20).warnings.some((w) => w.code === VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE)).toBe(false);

    // EX-22 invalid trackId + models.ini case mismatch
    const b22 = makeValidBundle('Bad Track!');
    expect(validateTrackBundle(b22).errors.some((e) => e.code === VALIDATION_CODES.TRACK_ID_INVALID_CHARS)).toBe(true);
    const f22 = applyValidationAutoFix(b22, VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID);
    expect(f22.trackId).toBe('bad_track');
    expect(validateTrackBundle(f22).valid).toBe(true);

    const b22case = makeValidBundle();
    b22case.files.set(
      'models.ini',
      strToU8(serializeModelsIni({ models: [{ file: 'TEST_TRACK.KN5', position: [0, 0, 0], rotation: [0, 0, 0] }], dynamicObjects: [] }))
    );
    expect(validateTrackBundle(b22case).errors.some((e) => e.code === VALIDATION_CODES.MODELS_INI_CASE_MISMATCH)).toBe(true);
    const f22case = applyValidationAutoFix(b22case, VALIDATION_AUTOFIX_IDS.FIX_MODELS_FIX_CASE);
    expect(validateTrackBundle(f22case).valid).toBe(true);

    // EX-23 map.ini dimension mismatch
    const b23 = makeValidBundle();
    b23.files.set(
      'data/map.ini',
      strToU8(serializeMapIni({ width: 999, height: 999, margin: 20, scaleFactor: 1, maxSize: 1600, xOffset: 30, zOffset: 20, drawingSize: 10 }))
    );
    expect(validateTrackBundle(b23).errors.some((e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH)).toBe(true);
    const f23 = applyValidationAutoFix(b23, VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
    expect(validateTrackBundle(f23).valid).toBe(true);

    // EX-24 inactive spawns + incomplete timing gate + >2 sectors
    const s24 = makeBaselineScene();
    s24.root.children[1]!.active = false; // AC_PIT_0 inactive
    s24.root.children.push(
      { nodeClass: 1, name: 'AC_TIME_1_L', active: true, transform: makeIdentity(-5, 0.5, 10), children: [] }, // missing _R!
      { nodeClass: 1, name: 'AC_TIME_3_L', active: true, transform: makeIdentity(-5, 0.5, 20), children: [] } // >2 sectors!
    );
    const b24 = makeValidBundle();
    b24.files.set('test_track.kn5', writeKn5(s24));
    const rep24 = validateTrackBundle(b24);
    expect(rep24.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_AC_PIT_0_MISSING)).toBe(true);
    expect(rep24.warnings.some((w) => w.code === VALIDATION_CODES.TIMING_GATES_INCOMPLETE)).toBe(true);
    expect(rep24.warnings.some((w) => w.code === VALIDATION_CODES.TIMING_TOO_MANY_SECTORS)).toBe(true);
    const f24 = applyValidationAutoFix(b24, VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_SPAWNS);
    expect(validateTrackBundle(f24).errors.some((e) => e.code === VALIDATION_CODES.SPAWN_AC_PIT_0_MISSING)).toBe(false);

    // EX-25 missing material texture + unknown shader
    const s25 = makeBaselineScene();
    s25.materials[0]!.textureMappings = [];
    s25.materials[0]!.shaderName = 'cspCustomWeirdShader';
    const b25 = makeValidBundle();
    b25.files.set('test_track.kn5', writeKn5(s25));
    const rep25 = validateTrackBundle(b25);
    expect(rep25.errors.some((e) => e.code === VALIDATION_CODES.MATERIAL_MISSING_TEXTURE)).toBe(true);
    expect(rep25.warnings.some((w) => w.code === VALIDATION_CODES.MATERIAL_UNKNOWN_SHADER)).toBe(true);
    const f25 = applyValidationAutoFix(b25, VALIDATION_AUTOFIX_IDS.FIX_KN5_ATTACH_FALLBACK_TEXTURE);
    expect(validateTrackBundle(f25).errors.some((e) => e.code === VALIDATION_CODES.MATERIAL_MISSING_TEXTURE)).toBe(false);
    // Verify the rewritten KN5 parses cleanly
    expect(parseKn5(f25.files.get('test_track.kn5')!).ok).toBe(true);

    // EX-26 Multi-layout bundle + stray root ui/ui_track.json conflict
    const base = makeValidBundle();
    const multiFiles = new Map<string, Uint8Array>();
    multiFiles.set('test_track.kn5', base.files.get('test_track.kn5')!);
    multiFiles.set(
      'models_gp.ini',
      strToU8(serializeModelsIni({ models: [{ file: 'test_track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }], dynamicObjects: [] }))
    );
    multiFiles.set('gp/data/surfaces.ini', base.files.get('data/surfaces.ini')!);
    multiFiles.set('gp/ai/fast_lane.ai', base.files.get('ai/fast_lane.ai')!);
    multiFiles.set('gp/map.png', base.files.get('map.png')!);
    multiFiles.set('gp/data/map.ini', base.files.get('data/map.ini')!);
    multiFiles.set('ui/gp/ui_track.json', base.files.get('ui/ui_track.json')!);
    multiFiles.set('ui/ui_track.json', base.files.get('ui/ui_track.json')!); // stray!

    const multi: TrackBundle = { trackId: 'test_track', layoutId: 'gp', files: multiFiles };
    const repMulti = validateTrackBundle(multi);
    expect(repMulti.valid).toBe(true);
    expect(repMulti.warnings.some((w) => w.code === VALIDATION_CODES.MULTI_LAYOUT_ROOT_UI_CONFLICT)).toBe(true);

    const fixedMulti = applyValidationAutoFix(multi, VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_REMOVE_ROOT_UI);
    expect(validateTrackBundle(fixedMulti).warnings).toEqual([]);

    // Unknown fixId returns untouched deep clone
    const noop = applyValidationAutoFix(cloneTrackBundle(base), 'non-existent-fix');
    expect(noop.files.size).toBe(base.files.size);
  });
});
