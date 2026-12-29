import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync, zlibSync } from 'fflate';
import {
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_PIXELFORMAT_SIZE,
  DDS_TOTAL_HEADER_SIZE,
  VALIDATION_AUTOFIX_IDS,
  VALIDATION_CODES,
  applyValidationAutoFix,
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  decodeDds,
  decodePng,
  encodeDds,
  encodePng,
  exportKn5ToGlb,
  getBundleTextFile,
  inspectDdsHeader,
  packTrackZip,
  parseAiSpline,
  parseExtConfigIni,
  parseKn5,
  parseMapIni,
  parseUiTrackJson,
  sanitizeKn5Scene,
  serializeExtConfigIni,
  serializeMapIni,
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
  type Kn5MeshNode,
  type Kn5Scene,
  type TrackBundle,
} from '../src/index.js';

function makeIdentity(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function makeTranslated(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

function makeDummy(name: string, transform = makeIdentity(), children: Kn5DummyNode['children'] = []): Kn5DummyNode {
  return {
    nodeClass: 1,
    name,
    active: true,
    transform,
    children,
  };
}

function makePng(w: number, h: number, r = 128, g = 140, b = 160): Uint8Array {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return encodePng({ width: w, height: h, data });
}

function makeDx10Bc1Dds(w = 16, h = 16): Uint8Array {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(180);
  const dx9 = encodeDds({ width: w, height: h, data: rgba }, { format: 'DXT1', mipmaps: false });
  const payload = dx9.subarray(DDS_TOTAL_HEADER_SIZE);
  const out = new Uint8Array(DDS_TOTAL_HEADER_SIZE + 20 + payload.byteLength);
  out.set(dx9.subarray(0, DDS_TOTAL_HEADER_SIZE), 0);
  const dv = new DataView(out.buffer);
  // FourCC = 'DX10'
  dv.setUint32(84, 0x30315844, true);
  // DXGI_FORMAT_BC1_UNORM = 71, resourceDimension = 3 (2D), arraySize = 1
  dv.setUint32(128, 71, true);
  dv.setUint32(132, 3, true);
  dv.setUint32(136, 0, true);
  dv.setUint32(140, 1, true);
  dv.setUint32(144, 0, true);
  out.set(payload, DDS_TOTAL_HEADER_SIZE + 20);
  return out;
}

function decodeGlbChunks(glb: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array } {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  expect(dv.getUint32(0, true)).toBe(0x46546c67); // 'glTF'
  expect(dv.getUint32(4, true)).toBe(2);
  const jsonLen = dv.getUint32(12, true);
  const jsonText = strFromU8(glb.subarray(20, 20 + jsonLen)).trim();
  const json = JSON.parse(jsonText) as Record<string, unknown>;
  const binStart = 20 + jsonLen;
  let bin = new Uint8Array(0);
  if (binStart + 8 <= glb.byteLength) {
    const binLen = dv.getUint32(binStart, true);
    bin = glb.subarray(binStart + 8, binStart + 8 + binLen);
  }
  return { json, bin };
}

function makeCraftedPngWithDimensions(width: number, height: number): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array, start: number, len: number): number => {
    let c = 0xffffffff;
    for (let i = start; i < start + len; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.byteLength, crc32(out, 4, 4 + data.byteLength), false);
    return out;
  };
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlibSync(new Uint8Array(64));
  const c1 = chunk('IHDR', ihdr);
  const c2 = chunk('IDAT', idat);
  const c3 = chunk('IEND', new Uint8Array(0));
  const full = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const p of [sig, c1, c2, c3]) {
    full.set(p, off);
    off += p.length;
  }
  return full;
}

describe('M5-T5 Core Hardening Regressions (CORE-M1..CORE-M10)', () => {
  it('CORE-M1: exportKn5ToGlb sanitizes non-finite/short normals & UVs, Dummy matrices, indices (incl. 0xFFFF -> U32), and corrupt PNGs', () => {
    const validPng = makePng(4, 4, 200, 100, 50);
    const corruptPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);

    const badMesh: Kn5MeshNode = {
      nodeClass: 2,
      name: 'BAD_ATTRS',
      active: true,
      castShadows: true,
      isVisible: true,
      isTransparent: false,
      vertexCount: 3,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
      normals: new Float32Array([Number.NaN, Number.POSITIVE_INFINITY, 0, 0, 0, 0, 0, 5, 0]),
      uvs: new Float32Array([Number.NaN, Number.NEGATIVE_INFINITY, 1, 0, 0, 1]),
      tangents: new Float32Array(9),
      indices: new Uint16Array([0, 1, 2, 99]), // stray trailing out-of-range index
      materialId: 0,
      layer: 0,
      lodIn: 0,
      lodOut: 0,
      boundingSphereCenter: [0, 0, 0],
      boundingSphereRadius: 1,
      isRenderable: true,
      children: [],
    };

    const shortAttrMesh: Kn5MeshNode = {
      ...badMesh,
      name: 'SHORT_ATTRS',
      normals: new Float32Array([0, 1, 0]), // truncated: 12 bytes instead of 36
      uvs: new Float32Array([0.5]), // truncated: 4 bytes instead of 24
      indices: new Uint16Array([0, 1, 2]),
    };

    const allOobMesh: Kn5MeshNode = {
      ...badMesh,
      name: 'ALL_OOB',
      indices: new Uint16Array([50, 51, 52]),
    };

    // 65,536 vertices referencing index 65535 (0xFFFF) -> glTF 2.0 requires UNSIGNED_INT (5125)
    const restartVertCount = 65536;
    const restartPos = new Float32Array(restartVertCount * 3);
    const restartNorm = new Float32Array(restartVertCount * 3);
    const restartUv = new Float32Array(restartVertCount * 2);
    restartPos[65535 * 3] = 10;
    restartNorm[65535 * 3 + 1] = 1;
    const restartMesh: Kn5MeshNode = {
      ...badMesh,
      name: 'RESTART_INDEX_65535',
      vertexCount: restartVertCount,
      positions: restartPos,
      normals: restartNorm,
      uvs: restartUv,
      tangents: new Float32Array(restartVertCount * 3),
      indices: new Uint32Array([0, 1, 65535]),
    };

    const poisonedDummy = makeDummy(
      'POISON_DUMMY',
      new Float32Array([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, Number.NaN, Number.POSITIVE_INFINITY, 0, 1]),
      [badMesh, shortAttrMesh, allOobMesh, restartMesh]
    );

    const scene: Kn5Scene = {
      version: 5,
      textures: [
        { type: 1, name: 'corrupt.png', data: corruptPng },
        { type: 1, name: 'valid.png', data: validPng },
      ],
      materials: [
        {
          name: 'MAT_0',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'valid.png' }],
        },
      ],
      root: makeDummy('ROOT', makeIdentity(), [poisonedDummy]),
    };

    const glb = exportKn5ToGlb(scene);
    const { json, bin } = decodeGlbChunks(glb);

    const nodes = json['nodes'] as Array<Record<string, unknown>>;
    const meshes = json['meshes'] as Array<Record<string, unknown>>;
    const accessors = json['accessors'] as Array<Record<string, unknown>>;
    const bufferViews = json['bufferViews'] as Array<Record<string, unknown>>;
    const images = json['images'] as Array<Record<string, unknown>>;

    // Corrupt PNG omitted; only valid.png embedded
    expect(images).toHaveLength(1);
    expect(images[0]!['name']).toBe('valid.png');

    // No null / non-finite in Dummy matrix
    const poisonNode = nodes.find((n) => n['name'] === 'POISON_DUMMY');
    expect(poisonNode).toBeDefined();
    const mat = poisonNode!['matrix'] as number[];
    expect(mat).toHaveLength(16);
    expect(mat.every((v) => typeof v === 'number' && Number.isFinite(v))).toBe(true);
    expect(mat[0]).toBe(2);
    expect(mat[12]).toBe(0);
    expect(mat[13]).toBe(0);

    // ALL_OOB mesh omitted cleanly
    expect(meshes.find((m) => m['name'] === 'ALL_OOB')).toBeUndefined();

    // Check every mesh primitive's accessors & bufferViews strictly
    const binDv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (const mesh of meshes) {
      const prim = (mesh['primitives'] as Array<Record<string, unknown>>)[0]!;
      const attrs = prim['attributes'] as Record<string, number>;

      const posAcc = accessors[attrs['POSITION']!]!;
      const normAcc = accessors[attrs['NORMAL']!]!;
      const uvAcc = accessors[attrs['TEXCOORD_0']!]!;
      const idxAcc = accessors[prim['indices'] as number]!;

      const vCount = posAcc['count'] as number;
      const normBv = bufferViews[normAcc['bufferView'] as number]!;
      const uvBv = bufferViews[uvAcc['bufferView'] as number]!;
      expect(normBv['byteLength']).toBe(vCount * 12);
      expect(uvBv['byteLength']).toBe(vCount * 8);

      // Verify normals finite & unit-length (sample up to 100 + last vertex for 65536 mesh)
      const normOff = normBv['byteOffset'] as number;
      const checkVerts = vCount <= 32 ? Array.from({ length: vCount }, (_, i) => i) : [0, 1, vCount - 1];
      for (const v of checkVerts) {
        const nx = binDv.getFloat32(normOff + v * 12, true);
        const ny = binDv.getFloat32(normOff + v * 12 + 4, true);
        const nz = binDv.getFloat32(normOff + v * 12 + 8, true);
        expect(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)).toBe(true);
        const len = Math.hypot(nx, ny, nz);
        expect(Math.abs(len - 1)).toBeLessThan(1e-4);
      }

      // Verify UVs finite
      const uvOff = uvBv['byteOffset'] as number;
      for (const v of checkVerts) {
        const u = binDv.getFloat32(uvOff + v * 8, true);
        const vv = binDv.getFloat32(uvOff + v * 8 + 4, true);
        expect(Number.isFinite(u) && Number.isFinite(vv)).toBe(true);
      }

      // Verify indices divisible by 3 and in bounds
      const idxCount = idxAcc['count'] as number;
      expect(idxCount % 3).toBe(0);
      expect(idxCount).toBeGreaterThan(0);

      if (mesh['name'] === 'RESTART_INDEX_65535') {
        expect(idxAcc['componentType']).toBe(5125); // UNSIGNED_INT
      }
    }
  });

  it('CORE-M2: validateTrackBundle and FIX_AI_ALIGN_POINT0 honor [MODEL_n] POSITION, ROTATION, and SCALE', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // Case 1: Subterranean, inverted, and 5x-scaled overlay KN5 via models.ini
    const badBundle = cloneTrackBundle(compiled.bundle);
    const badOverlayScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: makeDummy('OVL_ROOT', makeIdentity(), [makeDummy('AC_PIT_99', makeTranslated(0, 0.6, 5))]),
    };
    badBundle.files.set('overlay_bad.kn5', writeKn5(badOverlayScene));
    setBundleTextFile(
      badBundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          {
            file: 'overlay_bad.kn5',
            position: [0, -100, 0],
            rotation: [180, 0, 0],
            scale: [5, 5, 5],
          },
        ],
        dynamicObjects: [],
      })
    );
    const report1 = validateTrackBundle(badBundle);
    expect(report1.valid).toBe(false);
    const errCodes1 = new Set(report1.errors.map((e) => e.code));
    expect(errCodes1.has(VALIDATION_CODES.SPAWN_BELOW_SURFACE)).toBe(true);
    expect(errCodes1.has(VALIDATION_CODES.SPAWN_INVALID_ORIENTATION)).toBe(true);
    expect(errCodes1.has(VALIDATION_CODES.KN5_NON_UNIT_SCALE)).toBe(true);

    // Case 2: AC_TIME_0_L/R placed in a positioned overlay KN5 (POSITION=200,0,0) matching AI Point 0
    const shiftedBundle = cloneTrackBundle(compiled.bundle);
    const aiBytes = shiftedBundle.files.get('ai/fast_lane.ai')!;
    const aiSpline = parseAiSpline(aiBytes);
    const midPt = aiSpline.idealPoints[Math.floor(aiSpline.idealPoints.length / 2)]!;
    const p0 = aiSpline.idealPoints[0]!;

    // Strip AC_TIME_0_L/R from base KN5
    const baseParsed = parseKn5(shiftedBundle.files.get('club_circuit.kn5')!);
    expect(baseParsed.ok).toBe(true);
    if (!baseParsed.ok) return;
    baseParsed.scene.root.children = baseParsed.scene.root.children.filter(
      (c) => !/^AC_TIME_0_(L|R)$/i.test(c.name)
    );
    shiftedBundle.files.set('club_circuit.kn5', writeKn5(baseParsed.scene, { sanitize: false }));

    // Mount AC_TIME_0_L/R at local [±6, 0.6, 0] shifted by POSITION = p0 -> true world midpoint === p0
    const timeOverlayScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: makeDummy('TIME_ROOT', makeIdentity(), [
        makeDummy('AC_TIME_0_L', makeTranslated(-6, 0.6, 0)),
        makeDummy('AC_TIME_0_R', makeTranslated(6, 0.6, 0)),
      ]),
    };
    shiftedBundle.files.set('ovl_time.kn5', writeKn5(timeOverlayScene));
    setBundleTextFile(
      shiftedBundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'ovl_time.kn5', position: [p0.x, p0.y, p0.z], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      })
    );
    const report2 = validateTrackBundle(shiftedBundle);
    expect(report2.errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(false);

    // Case 3: Move ovl_time.kn5 to midPt -> AI_POINT0_DESYNC triggers, and FIX_AI_ALIGN_POINT0 aligns to midPt
    setBundleTextFile(
      shiftedBundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'ovl_time.kn5', position: [midPt.x, midPt.y, midPt.z], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      })
    );
    const report3 = validateTrackBundle(shiftedBundle);
    expect(report3.errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(true);
    const aligned = applyValidationAutoFix(shiftedBundle, VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0);
    const alignedSpline = parseAiSpline(aligned.files.get('ai/fast_lane.ai')!);
    expect(Math.hypot(alignedSpline.idealPoints[0]!.x - midPt.x, alignedSpline.idealPoints[0]!.z - midPt.z)).toBeLessThan(5);
    expect(validateTrackBundle(aligned).errors.some((e) => e.code === VALIDATION_CODES.AI_POINT0_DESYNC)).toBe(false);
  });

  it('CORE-M3: handles case-insensitive Models_gp.ini and all-uppercase Windows track archives in validate & autofix', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // Part 1: Multi-layout Models_gp.ini mixed casing
    const multiFiles = new Map<string, Uint8Array>();
    multiFiles.set('base_mesh.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!));
    multiFiles.set(
      'Models_gp.ini',
      strToU8(
        serializeModelsIni({
          models: [{ file: 'base_mesh.kn5', position: [0, 0, 0], rotation: [0, 0, 0] }],
          dynamicObjects: [],
        })
      )
    );
    multiFiles.set('gp/data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini')!));
    multiFiles.set('ui/gp/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json')!));
    const multiReport = validateTrackBundle({ trackId: 'multi_case', files: multiFiles });
    expect(multiReport.errors.some((e) => e.code === VALIDATION_CODES.TRACK_MAIN_KN5_MISSING)).toBe(false);
    expect(multiReport.valid).toBe(true);

    // Part 2: Uppercase Windows single-layout archive with 5 real errors
    const upperFiles = new Map<string, Uint8Array>();
    upperFiles.set('CLUB_CIRCUIT.KN5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!));
    upperFiles.set(
      'DATA/SURFACES.INI',
      strToU8(
        serializeSurfacesIni([
          {
            key: 'GRASS',
            friction: 0.6,
            damping: 0,
            wav: '',
            wavPitch: 0,
            ffEffect: 'NULL',
            dirtAdditive: 0,
            isValidTrack: false,
            blackFlagTime: 0, // EC-10 error!
            sinHeight: 0,
            sinLength: 0,
            isPitlane: false,
            vibrationGain: 0,
            vibrationLength: 0,
          },
        ])
      )
    );
    const ai = parseAiSpline(compiled.bundle.files.get('ai/fast_lane.ai')!);
    ai.detailPoints[0]!.sideLeft = 0; // EC-14 error!
    upperFiles.set('AI/FAST_LANE.AI', writeAiSpline(ai));
    upperFiles.set('DATA/MAP.INI', strToU8('[PARAMETERS]\nWIDTH=512\nHEIGHT=512\nSCALE_FACTOR=1\n'));
    upperFiles.set('MAP.PNG', makePng(16, 16));
    upperFiles.set('DATA/DRS_ZONES.INI', strToU8('[ZONE_0]\nDETECTION=0.1\nSTART=2.5\nEND=0.5\n'));
    upperFiles.set('DATA/CAMERAS.INI', strToU8('[HEADER]\nVERSION=3\nCAMERA_COUNT=99\nSET_NAME=MAIN\n'));
    upperFiles.set('UI/UI_TRACK.JSON', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json')!));

    const upperBundle: TrackBundle = { trackId: 'club_circuit', files: upperFiles };
    const report = validateTrackBundle(upperBundle);
    const codes = new Set(report.errors.map((e) => e.code));
    expect(codes.has(VALIDATION_CODES.UI_TRACK_JSON_MISSING)).toBe(false);
    expect(codes.has(VALIDATION_CODES.SURFACE_RACE_CUT_DISABLED)).toBe(true);
    expect(codes.has(VALIDATION_CODES.AI_NARROW_BORDERS)).toBe(true);
    expect(codes.has(VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH)).toBe(true);
    expect(codes.has(VALIDATION_CODES.DRS_ZONE_OUT_OF_RANGE)).toBe(true);
    expect(codes.has(VALIDATION_CODES.CAMERAS_COUNT_MISMATCH)).toBe(true);

    // Auto-fixes mutate actual uppercase keys without creating duplicate case-variant entries
    let fixed = applyValidationAutoFix(upperBundle, VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
    fixed = applyValidationAutoFix(fixed, VALIDATION_AUTOFIX_IDS.FIX_CAMERAS_SYNC_COUNT);

    const surfKeys = Array.from(fixed.files.keys()).filter((k) => k.toLowerCase() === 'data/surfaces.ini');
    expect(surfKeys).toHaveLength(1);
    const aiKeys = Array.from(fixed.files.keys()).filter((k) => k.toLowerCase() === 'ai/fast_lane.ai');
    expect(aiKeys).toHaveLength(1);
    expect(parseAiSpline(fixed.files.get(aiKeys[0]!)!).detailPoints[0]!.sideLeft).toBeGreaterThanOrEqual(1.5);
    expect(parseMapIni(getBundleTextFile(fixed, 'data/map.ini')!).width).toBe(16);

    const afterCodes = new Set(validateTrackBundle(fixed).errors.map((e) => e.code));
    expect(afterCodes.has(VALIDATION_CODES.SURFACE_RACE_CUT_DISABLED)).toBe(false);
    expect(afterCodes.has(VALIDATION_CODES.AI_NARROW_BORDERS)).toBe(false);
    expect(afterCodes.has(VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH)).toBe(false);
    expect(afterCodes.has(VALIDATION_CODES.CAMERAS_COUNT_MISMATCH)).toBe(false);
  });

  it('CORE-M4: packTrackZip preserves <trackId>/ layout subdirectory when multi-layout layoutId === trackId', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const kn5 = compiled.bundle.files.get('club_circuit.kn5')!;
    const surf = compiled.bundle.files.get('data/surfaces.ini')!;
    const ui = compiled.bundle.files.get('ui/ui_track.json')!;

    const files = new Map<string, Uint8Array>([
      ['gp_base.kn5', new Uint8Array(kn5)],
      ['models_gp.ini', strToU8('[MODEL_0]\nFILE=gp_base.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
      ['models_short.ini', strToU8('[MODEL_0]\nFILE=gp_base.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
      ['gp/data/surfaces.ini', new Uint8Array(surf)],
      ['short/data/surfaces.ini', new Uint8Array(surf)],
      ['ui/gp/ui_track.json', new Uint8Array(ui)],
      ['ui/short/ui_track.json', new Uint8Array(ui)],
    ]);

    const orig: TrackBundle = { trackId: 'gp', files };
    expect(validateTrackBundle(orig).valid).toBe(true);

    const zipBytes = packTrackZip(orig, { includeRootFolder: true });
    const rawKeys = Object.keys(unzipSync(zipBytes));
    expect(rawKeys).toContain('gp/gp/data/surfaces.ini');
    expect(rawKeys).toContain('gp/short/data/surfaces.ini');

    const unpacked = unpackTrackZip(zipBytes);
    expect(unpacked.files.has('gp/data/surfaces.ini')).toBe(true);
    expect(unpacked.files.has('data/surfaces.ini')).toBe(false);
    expect(validateTrackBundle(unpacked).valid).toBe(true);
  });

  it('CORE-M5: buildTrackMaterialPack transcodes DX10/unmipmapped DDS, skips corrupt customTextures, and validateTrackBundle flags malformed DDS headers', () => {
    // (a) DX10 custom DDS transcoded to mipmapped DX9 DDS
    const pDx10 = createStarterTemplate('club_circuit');
    pDx10.customTextures = {
      road: {
        filename: 'custom_dx10.dds',
        slot: 'road',
        mimeType: 'image/vnd-ms.dds',
        data: makeDx10Bc1Dds(16, 16),
      },
    };
    const cDx10 = compileTrackProject(pDx10);
    expect(cDx10.validation.valid).toBe(true);
    expect(cDx10.validation.warnings).toEqual([]);
    const embeddedDx10 = cDx10.mainScene.textures.find((t) => t.name === 'custom_dx10.dds');
    expect(embeddedDx10).toBeDefined();
    const dx10Info = inspectDdsHeader(embeddedDx10!.data);
    expect(dx10Info.isDx10).toBe(false);
    expect(dx10Info.mipCount).toBeGreaterThan(1);

    // (b) Unmipmapped DX9 custom DDS transcoded to mipmapped DX9 DDS
    const pNoMip = createStarterTemplate('club_circuit');
    pNoMip.customTextures = {
      road: {
        filename: 'custom_nomip.dds',
        slot: 'road',
        mimeType: 'image/vnd-ms.dds',
        data: encodeDds(
          { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(120) },
          { format: 'DXT5', mipmaps: false }
        ),
      },
    };
    const cNoMip = compileTrackProject(pNoMip);
    expect(cNoMip.validation.valid).toBe(true);
    expect(cNoMip.validation.warnings).toEqual([]);
    const embeddedNoMip = cNoMip.mainScene.textures.find((t) => t.name === 'custom_nomip.dds');
    expect(embeddedNoMip).toBeDefined();
    expect(inspectDdsHeader(embeddedNoMip!.data).mipCount).toBeGreaterThan(1);

    // (c) & (d) Truncated DDS and arbitrary garbage bytes fall back to procedural starter texture
    const pCorrupt = createStarterTemplate('club_circuit');
    const truncDds = new Uint8Array(24);
    truncDds.set([0x44, 0x44, 0x53, 0x20], 0); // "DDS "
    pCorrupt.customTextures = {
      road: { filename: 'trunc.dds', slot: 'road', mimeType: 'image/vnd-ms.dds', data: truncDds },
      grass: {
        filename: 'garbage.dds',
        slot: 'grass',
        mimeType: 'image/vnd-ms.dds',
        data: strToU8('NOT_A_REAL_TEXTURE_AT_ALL'),
      },
    };
    const cCorrupt = compileTrackProject(pCorrupt);
    expect(cCorrupt.validation.valid).toBe(true);
    expect(cCorrupt.mainScene.textures.some((t) => t.name === 'trunc.dds')).toBe(false);
    expect(cCorrupt.mainScene.textures.some((t) => t.name === 'garbage.dds')).toBe(false);

    // Independently validate a KN5 with a truncated "DDS " texture -> MUST fail validation
    const bundleWithBadDds = cloneTrackBundle(cCorrupt.bundle);
    const parsedKn5 = parseKn5(bundleWithBadDds.files.get('club_circuit.kn5')!);
    expect(parsedKn5.ok).toBe(true);
    if (!parsedKn5.ok) return;
    parsedKn5.scene.textures.push({ type: 1, name: 'broken_header.dds', data: truncDds });
    bundleWithBadDds.files.set('club_circuit.kn5', writeKn5(parsedKn5.scene, { sanitize: false }));
    const badDdsReport = validateTrackBundle(bundleWithBadDds);
    expect(badDdsReport.valid).toBe(false);
    expect(badDdsReport.errors.some((e) => e.code === VALIDATION_CODES.DDS_MALFORMED_HEADER)).toBe(true);
  });

  it('CORE-M6: catches and repairs NaN/Infinity in AI detailPoints, Dummy transforms, and sanitizeKn5Scene maxVerticesPerMesh', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // 1. NaN in AI detailPoints
    const nanAiBundle = cloneTrackBundle(compiled.bundle);
    const ai = parseAiSpline(nanAiBundle.files.get('ai/fast_lane.ai')!);
    ai.detailPoints[0]!.sideLeft = Number.NaN;
    ai.detailPoints[0]!.sideRight = Number.POSITIVE_INFINITY;
    nanAiBundle.files.set('ai/fast_lane.ai', writeAiSpline(ai));
    const aiReport = validateTrackBundle(nanAiBundle);
    expect(aiReport.valid).toBe(false);
    expect(aiReport.errors.some((e) => e.code === VALIDATION_CODES.AI_SPLINE_MALFORMED)).toBe(true);

    const clampedBundle = applyValidationAutoFix(nanAiBundle, VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS);
    const clampedAi = parseAiSpline(clampedBundle.files.get('ai/fast_lane.ai')!);
    expect(clampedAi.detailPoints[0]!.sideLeft).toBe(1.5);
    expect(clampedAi.detailPoints[0]!.sideRight).toBe(1.5);

    // 2. NaN in Dummy transform
    const nanDummyBundle = cloneTrackBundle(compiled.bundle);
    const parsed = parseKn5(nanDummyBundle.files.get('club_circuit.kn5')!);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const badDummy = makeDummy(
      'DECOR_DUMMY',
      new Float32Array([Number.NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, Number.POSITIVE_INFINITY, 0, 0, 1])
    );
    parsed.scene.root.children.push(badDummy);
    nanDummyBundle.files.set('club_circuit.kn5', writeKn5(parsed.scene, { sanitize: false }));
    const dummyReport = validateTrackBundle(nanDummyBundle);
    expect(dummyReport.valid).toBe(false);
    expect(dummyReport.errors.some((e) => e.code === VALIDATION_CODES.KN5_NON_UNIT_SCALE)).toBe(true);

    // Repaired by FIX_KN5_NORMALIZE_SCALES
    const normBundle = applyValidationAutoFix(nanDummyBundle, VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES);
    expect(validateTrackBundle(normBundle).valid).toBe(true);

    // Repaired by sanitizeKn5Scene with warning
    const sanitized = sanitizeKn5Scene(parsed.scene);
    const sanDummy = sanitized.scene.root.children.find((c) => c.name === 'DECOR_DUMMY') as Kn5DummyNode;
    expect(Array.from(sanDummy.transform).every((v) => Number.isFinite(v))).toBe(true);
    expect(sanitized.warnings.some((w) => w.includes('DECOR_DUMMY'))).toBe(true);

    // 3. writeKn5 with maxVerticesPerMesh: NaN still splits >65535 mesh cleanly
    const bigV = 66000;
    const bigPos = new Float32Array(bigV * 3);
    const bigNorm = new Float32Array(bigV * 3);
    for (let i = 0; i < bigV; i++) {
      const tri = Math.floor(i / 3);
      const corner = i % 3;
      bigPos[i * 3] = tri * 0.1 + (corner === 1 ? 0.5 : 0);
      bigPos[i * 3 + 1] = 0;
      bigPos[i * 3 + 2] = corner === 2 ? 0.5 : 0;
      bigNorm[i * 3 + 1] = 1;
    }
    const bigIdx = new Uint32Array(bigV);
    for (let i = 0; i < bigV; i++) bigIdx[i] = i;
    const oversizedScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [{ name: 'M', shaderName: 'ksPerPixel', blendMode: 0, alphaTested: false, depthMode: 0, properties: [], textureMappings: [] }],
      root: makeDummy('ROOT', makeIdentity(), [
        {
          nodeClass: 2,
          name: 'HUGE_MESH',
          active: true,
          castShadows: true,
          isVisible: true,
          isTransparent: false,
          vertexCount: bigV,
          positions: bigPos,
          normals: bigNorm,
          uvs: new Float32Array(bigV * 2),
          tangents: new Float32Array(bigV * 3),
          indices: bigIdx,
          materialId: 0,
          layer: 0,
          lodIn: 0,
          lodOut: 0,
          boundingSphereCenter: [0, 0, 0],
          boundingSphereRadius: 100,
          isRenderable: true,
          children: [],
        },
      ]),
    };
    const splitBytes = writeKn5(oversizedScene, { maxVerticesPerMesh: Number.NaN });
    const reparsed = parseKn5(splitBytes);
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      expect(reparsed.scene.root.children.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('CORE-M7: rejects fractional map.ini WIDTH/HEIGHT and auto-fixes to positive integers', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // WIDTH=0.5, HEIGHT=0.5 without map.png
    const b1 = cloneTrackBundle(compiled.bundle);
    b1.files.delete('map.png');
    setBundleTextFile(b1, 'data/map.ini', '[PARAMETERS]\nWIDTH=0.5\nHEIGHT=0.5\nSCALE_FACTOR=1\n');
    const r1 = validateTrackBundle(b1);
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH)).toBe(true);
    const f1 = applyValidationAutoFix(b1, VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
    expect(validateTrackBundle(f1).errors.some((e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH)).toBe(false);

    // WIDTH=16.7, HEIGHT=16.3 with 16x16 map.png
    const b2 = cloneTrackBundle(compiled.bundle);
    b2.files.set('map.png', makePng(16, 16));
    setBundleTextFile(b2, 'data/map.ini', '[PARAMETERS]\nWIDTH=16.7\nHEIGHT=16.3\nSCALE_FACTOR=1\n');
    const r2 = validateTrackBundle(b2);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.code === VALIDATION_CODES.MAP_DIMENSIONS_MISMATCH)).toBe(true);
    const f2 = applyValidationAutoFix(b2, VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
    expect(validateTrackBundle(f2).valid).toBe(true);
    expect(parseMapIni(getBundleTextFile(f2, 'data/map.ini')!).width).toBe(16);
  });

  it('CORE-M8: FIX_BUNDLE_NORMALIZE_TRACK_ID renames drifted sole root KN5 and prevents case-duplicate KN5s', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const kn5 = compiled.bundle.files.get('club_circuit.kn5')!;

    // 1. Drifted sole root KN5
    const driftedFiles = new Map<string, Uint8Array>([
      ['legacy_mod_mesh.kn5', new Uint8Array(kn5)],
      ['data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini')!)],
      ['ui/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json')!)],
    ]);
    const drifted: TrackBundle = { trackId: 'My Track!', files: driftedFiles };
    const fixedDrifted = applyValidationAutoFix(drifted, VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID);
    expect(fixedDrifted.trackId).toBe('my_track');
    expect(fixedDrifted.files.has('my_track.kn5')).toBe(true);
    expect(fixedDrifted.files.has('legacy_mod_mesh.kn5')).toBe(false);
    expect(validateTrackBundle(fixedDrifted).valid).toBe(true);

    // 2. Case collision: my_track_.kn5 + MY_TRACK.KN5 -> must not emit duplicate case-variant KN5
    const collidingFiles = new Map<string, Uint8Array>([
      ['my_track_.kn5', new Uint8Array(kn5)],
      ['MY_TRACK.KN5', new Uint8Array(kn5)],
      ['data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini')!)],
      ['ui/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json')!)],
    ]);
    const fixedCollide = applyValidationAutoFix(
      { trackId: 'my_track_', files: collidingFiles },
      VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID
    );
    const myTrackKn5Matches = Array.from(fixedCollide.files.keys()).filter(
      (k) => k.toLowerCase() === 'my_track.kn5'
    );
    expect(myTrackKn5Matches).toHaveLength(1);
  });

  it('CORE-M9: deduplicates AC_PIT_* and AC_START_* across multiple KN5s in validateTrackBundle and FIX_UI_SYNC_PITBOXES', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const bundle = cloneTrackBundle(compiled.bundle);

    // Keep only AC_PIT_0 and AC_START_0 in base KN5, and duplicate AC_PIT_0 in overlay KN5
    const baseParsed = parseKn5(bundle.files.get('club_circuit.kn5')!);
    expect(baseParsed.ok).toBe(true);
    if (!baseParsed.ok) return;
    baseParsed.scene.root.children = baseParsed.scene.root.children.filter(
      (c) => !/^AC_(PIT|START)_[1-9]\d*$/i.test(c.name)
    );
    bundle.files.set('club_circuit.kn5', writeKn5(baseParsed.scene, { sanitize: false }));

    const dupOverlay: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: makeDummy('OVL', makeIdentity(), [
        makeDummy('AC_PIT_0', makeTranslated(0, 0.6, 0)),
        makeDummy('AC_START_0', makeTranslated(0, 0.6, 10)),
      ]),
    };
    bundle.files.set('overlay_dup.kn5', writeKn5(dupOverlay));
    setBundleTextFile(
      bundle,
      'models.ini',
      serializeModelsIni({
        models: [
          { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          { file: 'overlay_dup.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
        ],
        dynamicObjects: [],
      })
    );

    const ui = parseUiTrackJson(getBundleTextFile(bundle, 'ui/ui_track.json')!);
    ui.pitboxes = '2';
    setBundleTextFile(bundle, 'ui/ui_track.json', serializeUiTrackJson(ui));

    const rep = validateTrackBundle(bundle);
    expect(rep.valid).toBe(false);
    expect(rep.errors.some((e) => e.code === VALIDATION_CODES.UI_PITBOXES_MISMATCH)).toBe(true);

    const synced = applyValidationAutoFix(bundle, VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES);
    expect(parseUiTrackJson(getBundleTextFile(synced, 'ui/ui_track.json')!).pitboxes).toBe('1');
  });

  it('CORE-M10: enforces binary & config codec boundaries (writeAiSpline(0), fractional PNG/DDS, decodePng cap, DDS mip flag, map.ini NaN, ext_config __proto__)', () => {
    // 1. writeAiSpline rejects 0 points
    const emptyAi: AiSpline = {
      version: 7,
      lapTime: 0,
      sampleCount: 0,
      idealPoints: [],
      detailPoints: [],
      hasGrid: false,
    };
    expect(() => writeAiSpline(emptyAi)).toThrow(/0 points/i);

    // 2. encodePng & encodeDds reject fractional dimensions
    const fracImg = { width: 1.5, height: 2, data: new Uint8ClampedArray(12) };
    expect(() => encodePng(fracImg)).toThrow(/Invalid RGBA image dimensions/i);
    expect(() => encodeDds(fracImg)).toThrow(/Invalid RGBA image dimensions/i);

    // 3. decodePng rejects oversized IHDR before decompression
    const bomb70k = makeCraftedPngWithDimensions(70000, 1);
    expect(() => decodePng(bomb70k)).toThrow(/exceed maximum/i);
    const bombPixels = makeCraftedPngWithDimensions(20000, 20000);
    expect(() => decodePng(bombPixels)).toThrow(/exceed maximum/i);

    // 4. inspectDdsHeader reports mipCount=1 when DDSD_MIPMAPCOUNT flag is cleared despite garbage dwMipMapCount
    const dds = encodeDds(
      { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(100) },
      { format: 'DXT5', mipmaps: false }
    );
    const dv = new DataView(dds.buffer, dds.byteOffset, dds.byteLength);
    dv.setUint32(8, dv.getUint32(8, true) & ~0x20000, true); // clear DDSD_MIPMAPCOUNT
    dv.setUint32(28, 5, true); // garbage dwMipMapCount = 5
    const hdr = inspectDdsHeader(dds);
    expect(hdr.hasMipmapsFlag).toBe(false);
    expect(hdr.mipCount).toBe(1);
    expect(decodeDds(dds).mipCount).toBe(1);

    // 5. serializeMapIni sanitizes NaN / Infinity
    const mapText = serializeMapIni({
      width: Number.NaN,
      height: Number.POSITIVE_INFINITY,
      margin: 20,
      scaleFactor: 1,
      maxSize: Number.NaN,
      xOffset: 0,
      zOffset: 0,
      drawingSize: 10,
    });
    expect(mapText).not.toContain('NaN');
    expect(mapText).not.toContain('Infinity');
    expect(mapText).toContain('WIDTH=0');
    expect(mapText).toContain('HEIGHT=0');
    expect(mapText).toContain('MAX_SIZE=0');

    // 6. parseExtConfigIni + serializeExtConfigIni preserves [GRASS_FX_CONFIGURATION___proto__] safely
    const rawExt = '[GRASS_FX]\nGRASS_MATERIALS=MAT_GRASS\nOCCLUDING_MATERIALS=MAT_ROAD\n\n[GRASS_FX_CONFIGURATION___proto__]\nSHAPE_SIZE=2\n';
    const parsedExt = parseExtConfigIni(rawExt);
    expect(({} as Record<string, unknown>)['SHAPE_SIZE']).toBeUndefined();
    const reserialized = serializeExtConfigIni(parsedExt);
    expect(reserialized).toContain('[GRASS_FX_CONFIGURATION___proto__]');
    expect(reserialized).toContain('SHAPE_SIZE=2');
  });

  it('CORE-I2-M1: empty or [DYNAMIC_OBJECT_0]-only models.ini / models_<layout>.ini fails validateTrackBundle with TRACK_MAIN_KN5_MISSING', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const baseSurfaces = compiled.bundle.files.get('data/surfaces.ini')!;
    const baseUi = compiled.bundle.files.get('ui/ui_track.json')!;

    // 1. Empty / comments-only models.ini with zero .kn5 files
    const emptyModelsBundle: TrackBundle = {
      trackId: 'empty_models_track',
      files: new Map<string, Uint8Array>([
        ['models.ini', strToU8('; empty models ini\n')],
        ['data/surfaces.ini', new Uint8Array(baseSurfaces)],
        ['ui/ui_track.json', new Uint8Array(baseUi)],
      ]),
    };
    const repEmpty = validateTrackBundle(emptyModelsBundle);
    expect(repEmpty.valid).toBe(false);
    expect(repEmpty.errors.some((e) => e.code === VALIDATION_CODES.TRACK_MAIN_KN5_MISSING)).toBe(true);

    // 2. [DYNAMIC_OBJECT_0]-only models.ini with zero [MODEL_n] entries
    const dynOnlyBundle: TrackBundle = {
      trackId: 'dyn_only_track',
      files: new Map<string, Uint8Array>([
        ['models.ini', strToU8('[DYNAMIC_OBJECT_0]\nFILE=balloon.kn5\nPROBABILITY=1\n')],
        ['data/surfaces.ini', new Uint8Array(baseSurfaces)],
        ['ui/ui_track.json', new Uint8Array(baseUi)],
      ]),
    };
    const repDyn = validateTrackBundle(dynOnlyBundle);
    expect(repDyn.valid).toBe(false);
    expect(repDyn.errors.some((e) => e.code === VALIDATION_CODES.TRACK_MAIN_KN5_MISSING)).toBe(true);

    // 3. Multi-layout empty models_gp.ini
    const emptyLayoutBundle: TrackBundle = {
      trackId: 'empty_layout_track',
      layoutId: 'gp',
      files: new Map<string, Uint8Array>([
        ['models_gp.ini', strToU8('; no models\n')],
        ['gp/data/surfaces.ini', new Uint8Array(baseSurfaces)],
        ['ui/gp/ui_track.json', new Uint8Array(baseUi)],
      ]),
    };
    const repLayout = validateTrackBundle(emptyLayoutBundle);
    expect(repLayout.valid).toBe(false);
    expect(repLayout.errors.some((e) => e.code === VALIDATION_CODES.TRACK_MAIN_KN5_MISSING)).toBe(true);
  });

  it('CORE-I2-M2: rejects garbage/0-byte textures, header-only/0x0/unknown-FourCC/truncated-mip DDS, and IHDR-only PNGs; re-encodes truncated-mip custom DDS', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    const withInjectedTex = (name: string, data: Uint8Array): TrackBundle => {
      const b = cloneTrackBundle(compiled.bundle);
      const parsed = parseKn5(b.files.get('club_circuit.kn5')!);
      if (!parsed.ok) throw new Error('expected ok');
      parsed.scene.textures.push({ type: 1, name, data });
      b.files.set('club_circuit.kn5', writeKn5(parsed.scene, { sanitize: false }));
      return b;
    };

    // (a) Non-DDS/non-PNG garbage bytes & raw KN5 0-byte active texture
    const repGarbage = validateTrackBundle(withInjectedTex('garbage.dds', strToU8('NOT_A_REAL_TEXTURE_AT_ALL')));
    expect(repGarbage.valid).toBe(false);
    expect(repGarbage.errors.some((e) => e.code === VALIDATION_CODES.DDS_MALFORMED_HEADER)).toBe(true);

    // Craft a raw KN5 binary containing an active (type=1) 0-byte texture (writeKn5 strips 0-byte textures)
    const oneByteBundle = withInjectedTex('empty_zero.dds', new Uint8Array([0x42]));
    const oneByteKn5 = oneByteBundle.files.get('club_circuit.kn5')!;
    const markerName = strToU8('empty_zero.dds');
    let markerIdx = -1;
    for (let i = 0; i <= oneByteKn5.byteLength - markerName.byteLength; i++) {
      let ok = true;
      for (let j = 0; j < markerName.byteLength; j++) {
        if (oneByteKn5[i + j] !== markerName[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        markerIdx = i;
        break;
      }
    }
    expect(markerIdx).toBeGreaterThan(0);
    const lenOffset = markerIdx + markerName.byteLength;
    const zeroByteKn5 = new Uint8Array(oneByteKn5.byteLength - 1);
    zeroByteKn5.set(oneByteKn5.subarray(0, lenOffset + 4), 0);
    new DataView(zeroByteKn5.buffer).setUint32(lenOffset, 0, true);
    zeroByteKn5.set(oneByteKn5.subarray(lenOffset + 5), lenOffset + 4);
    oneByteBundle.files.set('club_circuit.kn5', zeroByteKn5);
    const repEmpty = validateTrackBundle(oneByteBundle);
    expect(repEmpty.valid).toBe(false);
    expect(repEmpty.errors.some((e) => e.code === VALIDATION_CODES.DDS_MALFORMED_HEADER)).toBe(true);

    // (b) Valid 128-byte DDS header (16x16 DXT5 mipCount=5) with 0 pixel bytes
    const fullMipped = encodeDds(
      { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(140) },
      { format: 'DXT5', mipmaps: true }
    );
    expect(fullMipped.byteLength).toBe(496);
    const headerOnlyDds = fullMipped.slice(0, DDS_TOTAL_HEADER_SIZE);
    const repHeaderOnly = validateTrackBundle(withInjectedTex('hdr_only.dds', headerOnlyDds));
    expect(repHeaderOnly.valid).toBe(false);
    expect(repHeaderOnly.errors.some((e) => e.code === VALIDATION_CODES.DDS_MALFORMED_HEADER)).toBe(true);

    // (c) 0x0 DDS header
    const zeroDimDds = new Uint8Array(fullMipped);
    const dvZero = new DataView(zeroDimDds.buffer, zeroDimDds.byteOffset, zeroDimDds.byteLength);
    dvZero.setUint32(12, 0, true);
    dvZero.setUint32(16, 0, true);
    expect(validateTrackBundle(withInjectedTex('zero.dds', zeroDimDds)).valid).toBe(false);

    // (d) Unknown FourCC "XXXX" DDS
    const unknownFourCc = new Uint8Array(fullMipped);
    const dvFour = new DataView(unknownFourCc.buffer, unknownFourCc.byteOffset, unknownFourCc.byteLength);
    dvFour.setUint32(0, DDS_MAGIC, true);
    dvFour.setUint32(4, DDS_HEADER_SIZE, true);
    dvFour.setUint32(76, DDS_PIXELFORMAT_SIZE, true);
    dvFour.setUint32(84, 0x58585858, true); // 'XXXX'
    expect(validateTrackBundle(withInjectedTex('unknown.dds', unknownFourCc)).valid).toBe(false);

    // (e) 33-byte IHDR-only PNG (missing IDAT and IEND)
    const validPng = makePng(8, 8);
    const ihdrOnlyPng = validPng.slice(0, 33);
    const repIhdrOnly = validateTrackBundle(withInjectedTex('ihdr_only.png', ihdrOnlyPng));
    expect(repIhdrOnly.valid).toBe(false);
    expect(repIhdrOnly.errors.some((e) => e.code === VALIDATION_CODES.DDS_MALFORMED_HEADER)).toBe(true);

    // (f) Truncated mipmap chain DDS: 384 bytes (128 header + 256 mip0) claiming mipCount=5
    const truncMipDds = fullMipped.slice(0, 384);
    const truncBundle = withInjectedTex('trunc_mips.dds', truncMipDds);
    const repTruncMip = validateTrackBundle(truncBundle);
    expect(repTruncMip.valid).toBe(false);
    expect(repTruncMip.errors.some((e) => e.code === VALIDATION_CODES.DDS_MALFORMED_HEADER)).toBe(true);

    const autoFixedTrunc = applyValidationAutoFix(truncBundle, VALIDATION_AUTOFIX_IDS.FIX_DDS_DX9_MIPMAPS);
    expect(validateTrackBundle(autoFixedTrunc).valid).toBe(true);

    // (g) compileTrackProject re-encodes truncated-mip 384B custom DDS into full 496B mipmapped DX9 DDS
    const proj = createStarterTemplate('club_circuit');
    proj.customTextures = {
      road: {
        filename: 'trunc_custom.dds',
        slot: 'road',
        mimeType: 'image/vnd-ms.dds',
        data: truncMipDds,
      },
    };
    const recompiled = compileTrackProject(proj);
    expect(recompiled.validation.valid).toBe(true);
    expect(recompiled.validation.warnings).toHaveLength(0);
    const embedded = recompiled.mainScene.textures.find((t) => t.name === 'trunc_custom.dds');
    expect(embedded).toBeDefined();
    expect(embedded!.data.byteLength).toBe(496);
  });

  it('CORE-I2-M3: catches and repairs Dummy m[3]/m[15] NaN, mesh NaN positions/UVs, out-of-range materialId, fractional GLB vertexCount, and AI obsoleteLatG NaN', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));

    // 1. Dummy m[15] = NaN on child Dummy & m[3] = NaN on ROOT
    const bHomog = cloneTrackBundle(compiled.bundle);
    const pHomog = parseKn5(bHomog.files.get('club_circuit.kn5')!);
    expect(pHomog.ok).toBe(true);
    if (!pHomog.ok) return;
    pHomog.scene.root.transform[3] = Number.NaN;
    const decor = makeDummy('DECOR_GROUP', makeIdentity());
    decor.transform[15] = Number.NaN;
    pHomog.scene.root.children.push(decor);
    bHomog.files.set('club_circuit.kn5', writeKn5(pHomog.scene, { sanitize: false }));

    const repHomog = validateTrackBundle(bHomog);
    expect(repHomog.valid).toBe(false);
    expect(repHomog.errors.some((e) => e.code === VALIDATION_CODES.KN5_NON_UNIT_SCALE)).toBe(true);

    const fixedHomog = applyValidationAutoFix(bHomog, VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES);
    const repFixedHomog = validateTrackBundle(fixedHomog);
    expect(repFixedHomog.valid).toBe(true);
    const pAfterHomog = parseKn5(fixedHomog.files.get('club_circuit.kn5')!);
    expect(pAfterHomog.ok).toBe(true);
    if (pAfterHomog.ok) {
      expect(pAfterHomog.scene.root.transform[3]).toBe(0);
      expect(pAfterHomog.scene.root.transform[15]).toBe(1);
      const fixedDecor = pAfterHomog.scene.root.children.find((c) => c.name === 'DECOR_GROUP') as Kn5DummyNode;
      expect(fixedDecor.transform[15]).toBe(1);
    }

    // 2. Mesh with NaN positions and NaN/Infinity UVs (with finite normals & stored sphere)
    const bVerts = cloneTrackBundle(compiled.bundle);
    const pVerts = parseKn5(bVerts.files.get('club_circuit.kn5')!);
    expect(pVerts.ok).toBe(true);
    if (!pVerts.ok) return;
    const roadMesh = pVerts.scene.root.children.find(
      (c): c is Kn5MeshNode => c.nodeClass === 2 && c.name.startsWith('1ROAD')
    )!;
    roadMesh.positions[0] = Number.NaN;
    roadMesh.uvs[0] = Number.NaN;
    roadMesh.uvs[1] = Number.POSITIVE_INFINITY;
    bVerts.files.set('club_circuit.kn5', writeKn5(pVerts.scene, { sanitize: false, recomputeBoundingSpheres: false }));

    const repVerts = validateTrackBundle(bVerts);
    expect(repVerts.valid).toBe(false);
    expect(repVerts.errors.some((e) => e.code === VALIDATION_CODES.KN5_ZERO_LENGTH_NORMAL)).toBe(true);

    const fixedVerts = applyValidationAutoFix(bVerts, VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS);
    expect(validateTrackBundle(fixedVerts).valid).toBe(true);

    // 3. Renderable mesh referencing out-of-range materialId = 99
    const bMat = cloneTrackBundle(compiled.bundle);
    const pMat = parseKn5(bMat.files.get('club_circuit.kn5')!);
    expect(pMat.ok).toBe(true);
    if (!pMat.ok) return;
    const visMesh = pMat.scene.root.children.find(
      (c): c is Kn5MeshNode => c.nodeClass === 2 && c.isRenderable
    )!;
    visMesh.materialId = 99;
    bMat.files.set('club_circuit.kn5', writeKn5(pMat.scene, { sanitize: false }));
    const repMat = validateTrackBundle(bMat);
    expect(repMat.valid).toBe(false);
    expect(repMat.errors.some((e) => e.code === VALIDATION_CODES.MATERIAL_MISSING_TEXTURE)).toBe(true);

    // 4. Cosmetic: AI detail obsoleteLatG = NaN fails validation & GLB exporter floors fractional vertexCount
    const bAiLatG = cloneTrackBundle(compiled.bundle);
    const ai = parseAiSpline(bAiLatG.files.get('ai/fast_lane.ai')!);
    ai.detailPoints[0]!.obsoleteLatG = Number.NaN;
    bAiLatG.files.set('ai/fast_lane.ai', writeAiSpline(ai));
    expect(validateTrackBundle(bAiLatG).valid).toBe(false);

    const fracMesh: Kn5MeshNode = {
      nodeClass: 2,
      name: 'FRAC_MESH',
      active: true,
      castShadows: false,
      isVisible: true,
      isTransparent: false,
      vertexCount: 3.7,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
      indices: new Uint16Array([0, 1, 2]),
      materialId: 0,
      layer: 0,
      lodIn: 0,
      lodOut: 0,
      boundingSphereCenter: [0.5, 0, 0.5],
      boundingSphereRadius: 1,
      isRenderable: true,
      children: [],
    };
    const glb = exportKn5ToGlb({
      version: 5,
      textures: [{ type: 1, name: 'tex.png', data: makePng(4, 4) }],
      materials: [
        {
          name: 'M0',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'tex.png' }],
        },
      ],
      root: makeDummy('ROOT', makeIdentity(), [fracMesh]),
    });
    const glbView = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    const jsonLen = glbView.getUint32(12, true);
    const gltf = JSON.parse(strFromU8(glb.subarray(20, 20 + jsonLen))) as { accessors: { count: number }[] };
    expect(gltf.accessors.every((a) => Number.isInteger(a.count))).toBe(true);
  });

  it('CORE-I2-M4: unpackTrackZip looks up MODELS.INI case-insensitively and round-trips trackId === "data" without corrupting data/ subdir', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const kn5Bytes = compiled.bundle.files.get('club_circuit.kn5')!;

    // 1. Root-less ZIP with uppercase MODELS.INI referencing custom_name.kn5 alongside aaa_other.kn5
    const rootlessZip = zipSync({
      'MODELS.INI': strToU8('[MODEL_0]\nFILE=custom_name.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n'),
      'aaa_other.kn5': new Uint8Array(kn5Bytes),
      'custom_name.kn5': new Uint8Array(kn5Bytes),
      'data/surfaces.ini': compiled.bundle.files.get('data/surfaces.ini')!,
    });
    const unpackedRootless = unpackTrackZip(rootlessZip);
    expect(unpackedRootless.trackId).toBe('custom_name');

    // 2. Valid track bundle with trackId === 'data' round-trips pack -> unpack cleanly
    const dataTrackBundle = cloneTrackBundle(compiled.bundle);
    dataTrackBundle.trackId = 'data';
    dataTrackBundle.files.delete('club_circuit.kn5');
    dataTrackBundle.files.set('data.kn5', new Uint8Array(kn5Bytes));
    dataTrackBundle.files.delete('models.ini');

    const packedDataZip = packTrackZip(dataTrackBundle);
    const rawZipKeys = Object.keys(unzipSync(packedDataZip));
    expect(rawZipKeys).toContain('data/data.kn5');
    expect(rawZipKeys).toContain('data/data/surfaces.ini');
    expect(rawZipKeys).toContain('data/ui/ui_track.json');

    const unpackedData = unpackTrackZip(packedDataZip);
    expect(unpackedData.trackId).toBe('data');
    expect(unpackedData.files.has('data.kn5')).toBe(true);
    expect(unpackedData.files.has('data/surfaces.ini')).toBe(true);
    expect(unpackedData.files.has('ui/ui_track.json')).toBe(true);
    expect(validateTrackBundle(unpackedData).valid).toBe(true);

    // 3. Partial root-less archive with ONLY data/surfaces.ini & data/map.ini stays unwrapped
    const partialDataZip = zipSync({
      'data/surfaces.ini': compiled.bundle.files.get('data/surfaces.ini')!,
      'data/map.ini': compiled.bundle.files.get('data/map.ini')!,
    });
    const unpackedPartial = unpackTrackZip(partialDataZip);
    expect(unpackedPartial.files.has('data/surfaces.ini')).toBe(true);
    expect(unpackedPartial.files.has('data/map.ini')).toBe(true);
  });

  it('CORE-I3-M1: read-only traversal lookups never crash validateTrackBundle/autofix, and root-less Windows models.ini infers clean trackId', () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const kn5Bytes = compiled.bundle.files.get('club_circuit.kn5')!;

    // 1. Valid ZIP whose models.ini references FILE=../shared.kn5 unpacks cleanly and fails validation without throwing
    const zipEntries: Record<string, Uint8Array> = {};
    for (const [k, v] of compiled.bundle.files.entries()) {
      zipEntries[`my_track/${k}`] = new Uint8Array(v);
    }
    zipEntries['my_track/models.ini'] = strToU8(
      '[MODEL_0]\nFILE=../shared.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n'
    );
    const unpackedTrav = unpackTrackZip(zipSync(zipEntries));
    expect(unpackedTrav.trackId).toBe('my_track');
    const repTrav = validateTrackBundle(unpackedTrav);
    expect(repTrav.valid).toBe(false);
    expect(repTrav.errors.some((e) => e.code === VALIDATION_CODES.MODELS_INI_MISSING_FILE)).toBe(true);
    expect(() =>
      applyValidationAutoFix(unpackedTrav, VALIDATION_AUTOFIX_IDS.FIX_MODELS_FIX_CASE)
    ).not.toThrow();
    expect(() =>
      applyValidationAutoFix(unpackedTrav, VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0)
    ).not.toThrow();

    // 2. trackId: "../bad_id", "bad/../id", and layoutId: "../bad_layout" report TRACK_ID_INVALID_CHARS without throwing
    const badTrackIdBundle = cloneTrackBundle(compiled.bundle);
    badTrackIdBundle.trackId = '../bad_id';
    const repBadTrack = validateTrackBundle(badTrackIdBundle);
    expect(repBadTrack.valid).toBe(false);
    expect(repBadTrack.errors.some((e) => e.code === VALIDATION_CODES.TRACK_ID_INVALID_CHARS)).toBe(true);
    const fixedBadTrack = applyValidationAutoFix(
      badTrackIdBundle,
      VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID
    );
    expect(fixedBadTrack.trackId).toBe('bad_id');

    const badTrackIdMid = cloneTrackBundle(compiled.bundle);
    badTrackIdMid.trackId = 'bad/../id';
    const fixedBadMid = applyValidationAutoFix(
      badTrackIdMid,
      VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID
    );
    expect(fixedBadMid.trackId).toBe('bad_id');

    const badLayoutBundle = cloneTrackBundle(compiled.bundle);
    badLayoutBundle.layoutId = '../bad_layout';
    const repBadLayout = validateTrackBundle(badLayoutBundle);
    expect(repBadLayout.valid).toBe(false);
    expect(repBadLayout.errors.some((e) => e.code === VALIDATION_CODES.TRACK_ID_INVALID_CHARS)).toBe(true);

    // 3. Root-less Windows ZIPs with backslashes in models.ini infer clean trackId and round-trip packTrackZip
    const winSubdirZip = zipSync({
      'models.ini': strToU8('[MODEL_0]\nFILE=sub\\my_track.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n'),
      'sub/my_track.kn5': new Uint8Array(kn5Bytes),
      'data/surfaces.ini': compiled.bundle.files.get('data/surfaces.ini')!,
    });
    const unpackedWinSub = unpackTrackZip(winSubdirZip);
    expect(unpackedWinSub.trackId).toBe('my_track');
    expect(() => packTrackZip(unpackedWinSub)).not.toThrow();

    const winParentZip = zipSync({
      'models.ini': strToU8('[MODEL_0]\nFILE=..\\shared.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n'),
      'data/surfaces.ini': compiled.bundle.files.get('data/surfaces.ini')!,
    });
    const unpackedWinParent = unpackTrackZip(winParentZip);
    expect(unpackedWinParent.trackId).toBe('shared');
    expect(() => packTrackZip(unpackedWinParent)).not.toThrow();
  });
});
