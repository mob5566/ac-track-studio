import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import {
  AI_SPLINE_VERSION,
  BinaryWriter,
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_PIXELFORMAT_SIZE,
  FOURCC_DX10,
  FOURCC_DXT5,
  KN5_MAGIC,
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  applyValidationAutoFix,
  createDefaultSurfaces,
  decodeBase64,
  decodeDds,
  decodePng,
  encodeDds,
  encodePng,
  exportKn5ToGlb,
  packTrackZip,
  parseActrackProject,
  parseAiSpline,
  parseAudioSourcesIni,
  parseExtConfigIni,
  parseIni,
  parseKn5,
  parseModelsIni,
  parseUiTrackJson,
  sanitizeKn5Scene,
  serializeActrackProject,
  serializeAudioSourcesIni,
  serializeExtConfigIni,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  setBundleTextFile,
  validateTrackBundle,
  writeKn5,
  type Kn5DummyNode,
  type Kn5MeshNode,
  type Kn5Scene,
  type TrackBundle,
  type TrackProject,
} from '../src/index.js';

function identityMat4(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function makeSimpleRoadMesh(name = '1ROAD', active = true): Kn5MeshNode {
  // 2m x 2m fine quad subdivided into 2 triangles (edge <= 2.83m, passes coarse road check)
  return {
    nodeClass: 2,
    name,
    active,
    castShadows: false,
    isVisible: false,
    isTransparent: false,
    vertexCount: 4,
    positions: new Float32Array([
      -10, 0, -10,
      10, 0, -10,
      10, 0, 10,
      -10, 0, 10,
    ]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [0, 0, 0],
    boundingSphereRadius: 14.2,
    isRenderable: false,
    children: [],
  };
}

function makeValidTexture(): Uint8Array {
  const data = new Uint8ClampedArray(8 * 8 * 4).fill(180);
  return encodeDds({ width: 8, height: 8, data }, { format: 'DXT5', mipmaps: true });
}

function makeMinimalValidScene(extraChildren: Kn5DummyNode['children'] = []): Kn5Scene {
  const fineRoad: Kn5MeshNode = {
    ...makeSimpleRoadMesh('1ROAD', true),
    positions: new Float32Array([
      0, 0, 0,
      2, 0, 0,
      2, 0, 2,
      0, 0, 2,
    ]),
    boundingSphereCenter: [1, 0, 1],
    boundingSphereRadius: 1.5,
  };
  return {
    version: 5,
    textures: [{ type: 1, name: 'road.dds', data: makeValidTexture() }],
    materials: [
      {
        name: 'MAT_ROAD',
        shaderName: 'ksPerPixel',
        blendMode: 0,
        alphaTested: false,
        depthMode: 0,
        properties: [{ name: 'ksDiffuse', valueA: 0.4, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] }],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'road.dds' }],
      },
    ],
    root: {
      nodeClass: 1,
      name: 'ROOT',
      active: true,
      transform: identityMat4(),
      children: [
        fineRoad,
        { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: identityMat4(), children: [] },
        { nodeClass: 1, name: 'AC_START_0', active: true, transform: identityMat4(), children: [] },
        ...extraChildren,
      ],
    },
  };
}

function makeMinimalValidBundle(trackId = 'test_track', scene: Kn5Scene = makeMinimalValidScene()): TrackBundle {
  const bundle: TrackBundle = {
    trackId,
    files: new Map<string, Uint8Array>(),
  };
  bundle.files.set(`${trackId}.kn5`, writeKn5(scene, { sanitize: false }));
  setBundleTextFile(bundle, 'data/surfaces.ini', serializeSurfacesIni(createDefaultSurfaces()));
  setBundleTextFile(
    bundle,
    'ui/ui_track.json',
    serializeUiTrackJson({
      name: 'Test Track',
      description: 'Regression test track',
      tags: ['circuit'],
      geotags: ['0', '0'],
      country: 'Test',
      city: 'Test',
      length: '1000',
      width: '12',
      pitboxes: '1',
      run: 'clockwise',
    })
  );
  return bundle;
}

describe('M1 Defect Regressions (All 14 Verifier Findings)', () => {
  it('[Defect 1] rejects truncated KN5 StaticMesh/SkinnedMesh & AI v7 huge-count OOM traps before allocation', () => {
    // 1a. StaticMesh claiming 2,000,000 vertices in ~70 bytes
    const wStatic = new BinaryWriter(256);
    wStatic.writeAscii(KN5_MAGIC);
    wStatic.writeI32(5);
    wStatic.writeI32(0); // textures
    wStatic.writeI32(0); // materials
    wStatic.writeI32(1); // root Dummy
    wStatic.writeString('ROOT');
    wStatic.writeI32(1); // 1 child
    wStatic.writeBool(true);
    wStatic.writeF32Array(identityMat4());
    // Child StaticMesh
    wStatic.writeI32(2);
    wStatic.writeString('OOM_MESH');
    wStatic.writeI32(0);
    wStatic.writeBool(true);
    wStatic.writeBool(false);
    wStatic.writeBool(true);
    wStatic.writeBool(false);
    wStatic.writeU32(2_000_000); // vertexCount with 0 bytes remaining!
    const staticTrap = wStatic.toUint8Array();

    for (let i = 0; i < 20; i++) {
      const res = parseKn5(staticTrap);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.encrypted).toBe(false);
        expect(res.error).toContain('Unexpected EOF');
      }
    }

    // 1b. SkinnedMesh claiming 2,000,000 vertices in ~75 bytes
    const wSkinned = new BinaryWriter(256);
    wSkinned.writeAscii(KN5_MAGIC);
    wSkinned.writeI32(5);
    wSkinned.writeI32(0);
    wSkinned.writeI32(0);
    wSkinned.writeI32(1);
    wSkinned.writeString('ROOT');
    wSkinned.writeI32(1);
    wSkinned.writeBool(true);
    wSkinned.writeF32Array(identityMat4());
    wSkinned.writeI32(3); // SkinnedMesh
    wSkinned.writeString('OOM_SKIN');
    wSkinned.writeI32(0);
    wSkinned.writeBool(true);
    wSkinned.writeBool(false);
    wSkinned.writeBool(true);
    wSkinned.writeBool(false);
    wSkinned.writeU32(0); // 0 bones
    wSkinned.writeU32(2_000_000); // vertexCount with 0 bytes remaining!
    const skinnedRes = parseKn5(wSkinned.toUint8Array());
    expect(skinnedRes.ok).toBe(false);
    if (!skinnedRes.ok) {
      expect(skinnedRes.error).toContain('Unexpected EOF');
    }

    // 1c. AI v7 spline claiming 500,000 points in 20 bytes
    const wAi = new BinaryWriter(32);
    wAi.writeI32(AI_SPLINE_VERSION);
    wAi.writeI32(500_000);
    wAi.writeI32(0);
    wAi.writeI32(0);
    wAi.writeI32(0);
    expect(() => parseAiSpline(wAi.toUint8Array())).toThrow(/Unexpected EOF/);
  });

  it('[Defect 2] rejects truncated 200000x200000 DDS headers before Uint8ClampedArray allocation (no RangeError)', () => {
    const makeGiantHeader = (mode: 'dxt5' | 'dx10' | 'rgba'): Uint8Array => {
      const size = mode === 'dx10' ? 148 : 128;
      const buf = new Uint8Array(size);
      const view = new DataView(buf.buffer);
      view.setUint32(0, DDS_MAGIC, true);
      view.setUint32(4, DDS_HEADER_SIZE, true);
      view.setUint32(8, 0x1007, true);
      view.setUint32(12, 200_000, true); // height
      view.setUint32(16, 200_000, true); // width
      view.setUint32(76, DDS_PIXELFORMAT_SIZE, true);
      if (mode === 'dxt5') {
        view.setUint32(80, 0x4, true); // DDPF_FOURCC
        view.setUint32(84, FOURCC_DXT5, true);
      } else if (mode === 'dx10') {
        view.setUint32(80, 0x4, true);
        view.setUint32(84, FOURCC_DX10, true);
        view.setUint32(128, 28, true); // DXGI_FORMAT_R8G8B8A8_UNORM
      } else {
        view.setUint32(80, 0x41, true); // DDPF_RGB | DDPF_ALPHAPIXELS
        view.setUint32(88, 32, true);
        view.setUint32(92, 0x000000ff, true);
        view.setUint32(96, 0x0000ff00, true);
        view.setUint32(100, 0x00ff0000, true);
        view.setUint32(104, 0xff000000, true);
      }
      return buf;
    };

    for (const mode of ['dxt5', 'dx10', 'rgba'] as const) {
      let caught: unknown;
      try {
        decodeDds(makeGiantHeader(mode));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(RangeError);
      expect((caught as Error).message).toMatch(/Truncated/i);
    }
  });

  it('[Defect 3] parses 2+ consecutive 4-byte assetto-ts type===0 texture slots AND AcTools type===0 slots cleanly', () => {
    const buildKn5WithShort4Zeros = (zeroCount: number): Uint8Array => {
      const w = new BinaryWriter(256);
      w.writeAscii(KN5_MAGIC);
      w.writeI32(5);
      w.writeI32(zeroCount);
      for (let i = 0; i < zeroCount; i++) {
        w.writeI32(0); // 4-byte assetto-ts empty slot
      }
      w.writeI32(0); // materialCount = 0
      w.writeI32(1); // root Dummy
      w.writeString('ROOT');
      w.writeI32(0);
      w.writeBool(true);
      w.writeF32Array(identityMat4());
      return w.toUint8Array();
    };

    for (const count of [1, 2, 3, 4]) {
      const res = parseKn5(buildKn5WithShort4Zeros(count));
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.scene.textures).toHaveLength(count);
        expect(res.scene.materials).toHaveLength(0);
        expect(res.scene.root.name).toBe('ROOT');
      }
    }

    // AcTools layout: type=0 + name + dataLength=0 (both named and empty-named)
    const wAcTools = new BinaryWriter(256);
    wAcTools.writeAscii(KN5_MAGIC);
    wAcTools.writeI32(5);
    wAcTools.writeI32(2);
    wAcTools.writeI32(0);
    wAcTools.writeString('');
    wAcTools.writeU32(0);
    wAcTools.writeI32(0);
    wAcTools.writeString('unused_slot.dds');
    wAcTools.writeU32(0);
    wAcTools.writeI32(0); // materialCount = 0
    wAcTools.writeI32(1); // root Dummy
    wAcTools.writeString('ROOT');
    wAcTools.writeI32(0);
    wAcTools.writeBool(true);
    wAcTools.writeF32Array(identityMat4());

    const acToolsRes = parseKn5(wAcTools.toUint8Array());
    expect(acToolsRes.ok).toBe(true);
    if (acToolsRes.ok) {
      expect(acToolsRes.scene.textures).toHaveLength(2);
      expect(acToolsRes.scene.textures[0]!.name).toBe('');
      expect(acToolsRes.scene.textures[1]!.name).toBe('unused_slot.dds');
    }
  });

  it('[Defect 4] emits strictly valid glTF 2.0 JSON for negative/NaN ksEmissive and non-finite positions, and sanitizes unreferenced NaN positions', () => {
    const scene = makeMinimalValidScene();
    scene.materials[0]!.properties.push({
      name: 'ksEmissive',
      valueA: 0,
      valueB: [0, 0],
      valueC: [-0.2, 0.5, Number.NaN],
      valueD: [0, 0, 0, 0],
    });
    const nanMesh: Kn5MeshNode = {
      ...makeSimpleRoadMesh('VIS_NAN', true),
      isVisible: true,
      isRenderable: true,
      vertexCount: 3,
      positions: new Float32Array([
        Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
        Number.NaN, Number.NaN, Number.NaN,
        Number.NaN, 0, Number.NaN,
      ]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
      indices: new Uint16Array([0, 1, 2]),
    };
    scene.root.children.push(nanMesh);

    const glb = exportKn5ToGlb(scene);
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    const jsonLen = view.getUint32(12, true);
    const gltf = JSON.parse(strFromU8(glb.subarray(20, 20 + jsonLen))) as {
      materials: { emissiveFactor?: number[] }[];
      accessors: { type: string; min?: unknown[]; max?: unknown[] }[];
    };

    const ef = gltf.materials[0]!.emissiveFactor!;
    expect(ef).toHaveLength(3);
    for (const c of ef) {
      expect(Number.isFinite(c)).toBe(true);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
    expect(ef[0]).toBe(0);
    expect(ef[1]).toBeCloseTo(0.5, 5);
    expect(ef[2]).toBe(0);

    for (const acc of gltf.accessors) {
      if (acc.min) {
        expect(acc.min.every((v) => typeof v === 'number' && Number.isFinite(v))).toBe(true);
      }
      if (acc.max) {
        expect(acc.max.every((v) => typeof v === 'number' && Number.isFinite(v))).toBe(true);
      }
    }

    // Verify sanitizeKn5Scene also replaces unreferenced non-finite positions with 0
    const { scene: sanitized } = sanitizeKn5Scene(scene);
    const sanitizedNanMesh = sanitized.root.children.find((c) => c.name === 'VIS_NAN') as Kn5MeshNode;
    expect(sanitizedNanMesh.indices.length).toBe(0);
    for (let i = 0; i < sanitizedNanMesh.positions.length; i++) {
      expect(Number.isFinite(sanitizedNanMesh.positions[i]!)).toBe(true);
    }
  });

  it('[Defect 5] rejects invalid RFC 2083 indexed PNG (colorType=3) with bitDepth=16', () => {
    // Build a valid PNG then patch IHDR bitDepth=16, colorType=3 with recomputed CRC-32
    const validPng = encodePng({
      width: 2,
      height: 2,
      data: new Uint8ClampedArray(2 * 2 * 4).fill(255),
    });
    const patched = new Uint8Array(validPng);
    patched[24] = 16; // bitDepth = 16
    patched[25] = 3; // colorType = 3 (indexed)

    // Recompute IEEE CRC-32 over IHDR type + 13 data bytes (offsets 12..28)
    let crc = 0xffffffff;
    for (let i = 12; i < 29; i++) {
      crc ^= patched[i]!;
      for (let k = 0; k < 8; k++) {
        crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
      }
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    new DataView(patched.buffer).setUint32(29, crc, false);

    expect(() => decodePng(patched)).toThrow(/Indexed PNG \(colorType 3\) only supports 8-bit depth/);
  });

  it('[Defect 6] preserves distinct custom textures sharing identical basenames or unsafe names in .actrack.zip', () => {
    const dataA = new Uint8Array([1, 2, 3, 4, 5]);
    const dataB = new Uint8Array([9, 8, 7, 6, 5, 4]);
    const dataC = new Uint8Array([42, 43, 44]);
    const dataD = new Uint8Array([99, 100]);

    const project: TrackProject = {
      schemaVersion: 1,
      id: 'dup_tex_test',
      name: 'Dup Tex Test',
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
      mode: 'scratch',
      circuitType: 'circuit',
      mainSpline: { closed: true, nodes: [] },
      surfaces: createDefaultSurfaces(),
      spawns: { pitBoxes: 4, startSlots: 4, hotlapOffsetMeters: 50, sectorCount: 2 },
      lighting: { sunPitchAngle: 35, sunHeadingAngle: 45 },
      ui: {
        name: 'Dup Tex Test',
        description: '',
        tags: [],
        geotags: [],
        country: '',
        city: '',
        length: '1000',
        width: '12',
        pitboxes: '4',
        run: 'clockwise',
      },
      customTextures: {
        roadTex: { filename: 'dirA/texture.png', slot: 'txDiffuse', mimeType: 'image/png', data: dataA },
        grassTex: { filename: 'dirB/texture.png', slot: 'txDiffuse', mimeType: 'image/png', data: dataB },
        kerbTex: { filename: 'TEXTURE.PNG', slot: 'txDiffuse', mimeType: 'image/png', data: dataC },
        unsafeTex: { filename: '..', slot: 'txDiffuse', mimeType: 'image/png', data: dataD },
      },
    };

    const zipBytes = serializeActrackProject(project, { format: 'zip' });
    const rawZip = unzipSync(zipBytes);
    for (const k of Object.keys(rawZip)) {
      expect(k).not.toContain('..');
    }

    const parsed = parseActrackProject(zipBytes);
    expect(parsed.customTextures?.['roadTex']?.data).toEqual(dataA);
    expect(parsed.customTextures?.['grassTex']?.data).toEqual(dataB);
    expect(parsed.customTextures?.['kerbTex']?.data).toEqual(dataC);
    expect(parsed.customTextures?.['unsafeTex']?.data).toEqual(dataD);
  });

  it('[Defect 7] rejects Zip Slip in packTrackZip trackId and strips case-variant accidental nesting', () => {
    const baseBundle = makeMinimalValidBundle('my_track');
    for (const badId of ['../evil', 'a/b', 'a\\b', '..', '.']) {
      expect(() => packTrackZip({ ...baseBundle, trackId: badId })).toThrow(/Invalid trackId/);
    }

    const nestedBundle: TrackBundle = {
      trackId: 'my_track',
      files: new Map<string, Uint8Array>([
        ['MY_TRACK/data/surfaces.ini', strToU8('[SURFACE_0]\nKEY=ROAD\n')],
        ['My_Track/MY_TRACK/my_track.kn5', new Uint8Array([1, 2, 3])],
      ]),
    };
    const zipped = packTrackZip(nestedBundle);
    const entries = Object.keys(unzipSync(zipped)).sort();
    expect(entries).toEqual(['my_track/data/surfaces.ini', 'my_track/my_track.kn5']);
  });

  it('[Defect 8] rejects malformed mid-string Base64 padding while accepting valid padded Base64', () => {
    for (const bad of ['AA=A', '====', 'A===', 'AA==AAAA', 'AAA=AAAA']) {
      expect(() => decodeBase64(bad)).toThrow(/Base64/i);
    }
    expect(decodeBase64('AA==')).toEqual(new Uint8Array([0]));
    expect(decodeBase64('AAA=')).toEqual(new Uint8Array([0, 0]));
    expect(decodeBase64('AAAA')).toEqual(new Uint8Array([0, 0, 0]));
  });

  it('[Defect 9] FIX_BUNDLE_NORMALIZE_TRACK_ID updates models.ini and models_*.ini references', () => {
    const bundle = makeMinimalValidBundle('Broken-Track');
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [{ file: 'Broken-Track.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      })
    );
    setBundleTextFile(
      bundle,
      'models_short.ini',
      serializeModelsIni({
        models: [{ file: 'BROKEN-TRACK.KN5', position: [0, 0, 0], rotation: [0, 0, 0] }],
        dynamicObjects: [],
      })
    );

    const fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID);
    expect(fixed.trackId).toBe('broken_track');
    expect(fixed.files.has('broken_track.kn5')).toBe(true);
    expect(fixed.files.has('Broken-Track.kn5')).toBe(false);

    const mainModels = parseModelsIni(strFromU8(fixed.files.get('models.ini')!));
    expect(mainModels.models[0]!.file).toBe('broken_track.kn5');
    const shortModels = parseModelsIni(strFromU8(fixed.files.get('models_short.ini')!));
    expect(shortModels.models[0]!.file).toBe('broken_track.kn5');

    const report = validateTrackBundle(fixed);
    expect(report.errors.some((e) => e.code === VALIDATION_CODES.MODELS_INI_MISSING_FILE)).toBe(false);
    expect(report.valid).toBe(true);
  });

  it('[Defect 10] FIX_KN5_FIX_PHYSICS_PREFIX guarantees unique node names when 1ROAD/1WALL already exist', () => {
    const scene = makeMinimalValidScene([
      makeSimpleRoadMesh('0ROAD', true),
      makeSimpleRoadMesh('ROAD', true),
      makeSimpleRoadMesh('1WALL', true),
      makeSimpleRoadMesh('0WALL', true),
    ]);
    const bundle = makeMinimalValidBundle('prefix_test', scene);

    const before = validateTrackBundle(bundle);
    expect(before.warnings.some((w) => w.code === VALIDATION_CODES.PHYSICS_INVALID_PREFIX)).toBe(true);

    const fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_FIX_PHYSICS_PREFIX);
    const after = validateTrackBundle(fixed);
    expect(after.errors.some((e) => e.code === VALIDATION_CODES.KN5_DUPLICATE_NODE_NAME)).toBe(false);
    expect(after.warnings.some((w) => w.code === VALIDATION_CODES.PHYSICS_INVALID_PREFIX)).toBe(false);
    expect(after.valid).toBe(true);

    const parsed = parseKn5(fixed.files.get('prefix_test.kn5')!);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const names = parsed.scene.root.children.map((c) => c.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain('2ROAD');
      expect(names).toContain('3ROAD');
      expect(names).toContain('2WALL');
    }
  });

  it('[Defect 11] respects inherited effectiveActive across ancestor Dummy nodes and catches NaN bounding spheres', () => {
    const baseScene = makeMinimalValidScene();
    const roadMesh = baseScene.root.children[0] as Kn5MeshNode;
    const pitDummy = baseScene.root.children[1] as Kn5DummyNode;
    const startDummy = baseScene.root.children[2] as Kn5DummyNode;

    // Wrap active 1ROAD and active AC_PIT_0/AC_START_0 inside inactive parent Dummy nodes
    const disabledRoadGroup: Kn5DummyNode = {
      nodeClass: 1,
      name: 'GROUP_DISABLED_ROAD',
      active: false,
      transform: identityMat4(),
      children: [roadMesh],
    };
    const disabledSpawnGroup: Kn5DummyNode = {
      nodeClass: 1,
      name: 'GROUP_DISABLED_SPAWNS',
      active: false,
      transform: identityMat4(),
      children: [pitDummy, startDummy],
    };
    const nanBoundsMesh: Kn5MeshNode = {
      ...makeSimpleRoadMesh('VIS_NAN_BOUNDS', true),
      isVisible: true,
      isRenderable: true,
      boundingSphereCenter: [Number.NaN, 0, 0],
      boundingSphereRadius: Number.NaN,
    };

    baseScene.root.children = [disabledRoadGroup, disabledSpawnGroup, nanBoundsMesh];
    const bundle = makeMinimalValidBundle('eff_active_test', baseScene);

    const before = validateTrackBundle(bundle);
    expect(before.valid).toBe(false);
    expect(before.errors.some((e) => e.code === VALIDATION_CODES.PHYSICS_COLLIDER_INACTIVE)).toBe(true);
    expect(before.errors.some((e) => e.code === VALIDATION_CODES.MISSING_DRIVABLE_ROAD)).toBe(true);
    expect(before.errors.some((e) => e.code === VALIDATION_CODES.SPAWN_AC_PIT_0_MISSING)).toBe(true);
    expect(before.warnings.some((w) => w.code === VALIDATION_CODES.SPAWN_AC_START_0_MISSING)).toBe(true);
    expect(before.warnings.some((w) => w.code === VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE)).toBe(true);

    // Apply auto-fixes: activating colliders, spawns, and recomputing bounds resolves ALL of them!
    let fixed = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_COLLIDERS);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_KN5_ACTIVATE_SPAWNS);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_KN5_RECOMPUTE_BOUNDS);

    const after = validateTrackBundle(fixed);
    expect(after.valid).toBe(true);
    expect(after.errors).toHaveLength(0);
    expect(after.warnings.some((w) => w.code === VALIDATION_CODES.KN5_BOUNDING_SPHERE_STALE)).toBe(false);
  });

  it('[Defect 12] FIX_KN5_REMOVE_AC_CREW_DDS handles multiple duplicate ac_crew.dds textures (referenced & unreferenced)', () => {
    // 12a. Unreferenced duplicates
    const sceneUnref = makeMinimalValidScene();
    sceneUnref.textures.push(
      { type: 1, name: 'ac_crew.dds', data: makeValidTexture() },
      { type: 1, name: 'AC_CREW.DDS', data: makeValidTexture() }
    );
    const bundleUnref = makeMinimalValidBundle('crew_unref', sceneUnref);
    const fixedUnref = applyValidationAutoFix(bundleUnref, VALIDATION_AUTOFIX_IDS.FIX_KN5_REMOVE_AC_CREW_DDS);
    const reportUnref = validateTrackBundle(fixedUnref);
    expect(reportUnref.warnings.some((w) => w.code === VALIDATION_CODES.KN5_AC_CREW_DDS_OVERRIDE)).toBe(false);

    // 12b. Referenced duplicates + existing track_crew_custom.dds collision
    const sceneRef = makeMinimalValidScene();
    sceneRef.textures.push(
      { type: 1, name: 'track_crew_custom.dds', data: makeValidTexture() },
      { type: 1, name: 'ac_crew.dds', data: makeValidTexture() },
      { type: 1, name: 'AC_CREW.DDS', data: makeValidTexture() }
    );
    sceneRef.materials[0]!.textureMappings.push({
      slotName: 'txDetail',
      txSlot: 1,
      textureName: 'AC_CREW.DDS',
    });
    const bundleRef = makeMinimalValidBundle('crew_ref', sceneRef);
    const fixedRef = applyValidationAutoFix(bundleRef, VALIDATION_AUTOFIX_IDS.FIX_KN5_REMOVE_AC_CREW_DDS);
    const reportRef = validateTrackBundle(fixedRef);
    expect(reportRef.warnings.some((w) => w.code === VALIDATION_CODES.KN5_AC_CREW_DDS_OVERRIDE)).toBe(false);
    expect(reportRef.valid).toBe(true);

    const parsedRef = parseKn5(fixedRef.files.get('crew_ref.kn5')!);
    expect(parsedRef.ok).toBe(true);
    if (parsedRef.ok) {
      expect(parsedRef.scene.textures.some((t) => t.name.toLowerCase() === 'ac_crew.dds')).toBe(false);
      expect(parsedRef.scene.textures.some((t) => t.name === 'track_crew_custom_1.dds')).toBe(true);
    }
  });

  it('[Defect 13] preserves [LIGHT_POLLUTION] in extraSections and duplicate [GRASS_FX_CONFIGURATION_...] sections', () => {
    const raw = `
[GRASS_FX]
GRASS_MATERIALS = MAT_GRASS
OCCLUDING_MATERIALS = MAT_ROAD

[GRASS_FX_CONFIGURATION_...]
SHAPE_SIZE = 1.0
SHAPE_TIDY = 0.5

[GRASS_FX_CONFIGURATION_...]
SHAPE_SIZE = 2.5
SHAPE_TIDY = 0.9

[LIGHT_POLLUTION]
RELATIVE_POSITION = 0, 10, 0
DENSITY = 0.5
RADIUS_KM = 2.0

[LIGHT_0]
POSITION = 10, 5, 20
COLOR = 255, 200, 150, 1
RANGE = 25

[LIGHT_...]
POSITION = 30, 5, 40
RANGE = 15
`;
    const parsed = parseExtConfigIni(raw);
    expect(parsed.lights).toHaveLength(2);
    expect(parsed.lights.map((l) => l.sectionSuffix)).toEqual(['0', '...']);
    expect(parsed.extraSections.some((s) => s.name === 'LIGHT_POLLUTION')).toBe(true);

    const serialized = serializeExtConfigIni(parsed);
    const reparsedIni = parseIni(serialized);
    const grassConfigSections = reparsedIni.sections.filter(
      (s) => s.name === 'GRASS_FX_CONFIGURATION_...'
    );
    expect(grassConfigSections).toHaveLength(2);
    expect(grassConfigSections[0]!.entries.find((e) => e.key === 'SHAPE_SIZE')?.value).toBe('1.0');
    expect(grassConfigSections[1]!.entries.find((e) => e.key === 'SHAPE_SIZE')?.value).toBe('2.5');
    expect(reparsedIni.sections.some((s) => s.name === 'LIGHT_POLLUTION')).toBe(true);
  });

  it('[Defect 14] fixes apostrophes in INI comments, [REVERB_*] in audio_sources.ini, and raw ASCII control chars in ui_track.json', () => {
    // 14a. Apostrophes in INI values
    const iniDoc = parseIni(
      "TEXT=St. Mary's Curve ; iconic corner\n" +
      "CORNER=L'Eau Rouge // famous uphill\n" +
      'QUOTED="St. Mary\'s ; kept" ; stripped\n' +
      "SINGLE='quoted ; kept' ; stripped\n" +
      'URL=https://example.com/a?x=1 // end\n'
    );
    expect(iniDoc.rootEntries[0]!.value).toBe("St. Mary's Curve");
    expect(iniDoc.rootEntries[1]!.value).toBe("L'Eau Rouge");
    expect(iniDoc.rootEntries[2]!.value).toBe('"St. Mary\'s ; kept"');
    expect(iniDoc.rootEntries[3]!.value).toBe("'quoted ; kept'");
    expect(iniDoc.rootEntries[4]!.value).toBe('https://example.com/a?x=1');

    // 14b. audio_sources.ini with [REVERB_0]
    const rawAudio = `
[AC_AUDIO_0]
FILENAME=content/sfx/crowd.wav
VOLUME=0.8
VOLUME_SCALE=1

[REVERB_0]
NODE=TUNNEL_0
MINDISTANCE=10
MAXDISTANCE=50
PRESET=CAVE
`;
    const parsedAudio = parseAudioSourcesIni(rawAudio);
    const serializedAudio = serializeAudioSourcesIni(parsedAudio);
    const audioDoc = parseIni(serializedAudio);
    const reverbSec = audioDoc.sections.find((s) => s.name === 'REVERB_0')!;
    const reverbKeys = reverbSec.entries.map((e) => e.key);
    expect(reverbKeys).toEqual(['NODE', 'MINDISTANCE', 'MAXDISTANCE', 'PRESET']);
    expect(reverbKeys).not.toContain('FILENAME');
    expect(reverbKeys).not.toContain('VOLUME');
    expect(reverbKeys).not.toContain('VOLUME_SCALE');

    // 14c. ui_track.json with raw ASCII control chars (< 0x20)
    const rawUi =
      '{\n' +
      '  "name": "Control Char Track",\n' +
      '  "description": "Part 1\x0bPart 2\x0cPart 3\x08Part 4\x1fEnd",\n' +
      '  "tags": ["circuit"],\n' +
      '  "geotags": ["0", "0"],\n' +
      '  "country": "Test",\n' +
      '  "city": "Test",\n' +
      '  "length": "1000",\n' +
      '  "width": "12",\n' +
      '  "pitboxes": "4",\n' +
      '  "run": "clockwise"\n' +
      '}';
    const parsedUi = parseUiTrackJson(rawUi);
    expect(parsedUi.description).toBe('Part 1\x0bPart 2\x0cPart 3\x08Part 4\x1fEnd');
    // Strict JSON output must parse natively
    expect(() => JSON.parse(serializeUiTrackJson(parsedUi))).not.toThrow();
  });
});
