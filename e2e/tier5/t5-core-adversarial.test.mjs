/**
 * Tier 5 White-Box Adversarial E2E Suite — @ac-studio/core (dist/index.js)
 * Exercises CORE-M1 through CORE-M10 against the built core package.
 */
import zlib from 'node:zlib';

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');

function makeIdentity() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function makeTranslated(x, y, z) {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

function makeDummy(name, transform = makeIdentity(), children = []) {
  return { nodeClass: 1, name, active: true, transform, children };
}

function makeSolidPng(core, w, h, r = 120, g = 160, b = 200) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return core.encodePng({ width: w, height: h, data });
}

function decodeGlb(assert, glb) {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(dv.getUint32(0, true), 0x46546c67, 'GLB magic must be glTF');
  assert.equal(dv.getUint32(4, true), 2, 'GLB version must be 2');
  const jsonLen = dv.getUint32(12, true);
  const jsonText = DEC.decode(glb.subarray(20, 20 + jsonLen)).trim();
  const json = JSON.parse(jsonText);
  const binStart = 20 + jsonLen;
  const bin = binStart + 8 <= glb.byteLength
    ? glb.subarray(binStart + 8, binStart + 8 + dv.getUint32(binStart, true))
    : new Uint8Array(0);
  return { json, bin };
}

function makeCraftedOversizedPng(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf, start, len) => {
    let c = 0xffffffff;
    for (let i = start; i < start + len; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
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
  const idat = new Uint8Array(zlib.deflateSync(Buffer.alloc(64)));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]);
}

export const tests = [
  {
    id: 'T5-CORE-M1-GLB-SANITIZE',
    kind: 'core',
    title: 'exportKn5ToGlb emits strictly valid glTF 2.0 on poisoned normals/UVs/matrices/indices/PNGs',
    async fn({ assert, core }) {
      const validPng = makeSolidPng(core, 4, 4, 210, 120, 40);
      const corruptPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
      const baseMesh = {
        nodeClass: 2,
        name: 'POISON_MESH',
        active: true,
        castShadows: true,
        isVisible: true,
        isTransparent: false,
        vertexCount: 3,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
        normals: new Float32Array([NaN, Infinity, 0, 0, 0, 0, 0, 4, 0]),
        uvs: new Float32Array([NaN, -Infinity, 1, 0, 0, 1]),
        tangents: new Float32Array(9),
        indices: new Uint16Array([0, 1, 2, 99]),
        materialId: 0,
        layer: 0,
        lodIn: 0,
        lodOut: 0,
        boundingSphereCenter: [0, 0, 0],
        boundingSphereRadius: 1,
        isRenderable: true,
        children: [],
      };
      const shortMesh = {
        ...baseMesh,
        name: 'SHORT_MESH',
        normals: new Float32Array([0, 1, 0]),
        uvs: new Float32Array([0.25]),
        indices: new Uint16Array([0, 1, 2]),
      };
      const restartVerts = 65536;
      const restartMesh = {
        ...baseMesh,
        name: 'RESTART_65535',
        vertexCount: restartVerts,
        positions: new Float32Array(restartVerts * 3),
        normals: new Float32Array(restartVerts * 3),
        uvs: new Float32Array(restartVerts * 2),
        tangents: new Float32Array(restartVerts * 3),
        indices: new Uint32Array([0, 1, 65535]),
      };
      const scene = {
        version: 5,
        textures: [
          { type: 1, name: 'corrupt.png', data: corruptPng },
          { type: 1, name: 'ok.png', data: validPng },
        ],
        materials: [
          {
            name: 'M0',
            shaderName: 'ksPerPixel',
            blendMode: 0,
            alphaTested: false,
            depthMode: 0,
            properties: [],
            textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'ok.png' }],
          },
        ],
        root: makeDummy('ROOT', makeIdentity(), [
          makeDummy(
            'BAD_DUMMY',
            new Float32Array([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, NaN, Infinity, 0, 1]),
            [baseMesh, shortMesh, restartMesh]
          ),
        ]),
      };

      const glb = core.exportKn5ToGlb(scene);
      const { json, bin } = decodeGlb(assert, glb);
      assert.equal(json.images.length, 1, 'Corrupt PNG must be omitted');
      const badDummy = json.nodes.find((n) => n.name === 'BAD_DUMMY');
      assert.ok(badDummy && Array.isArray(badDummy.matrix));
      assert.ok(badDummy.matrix.every((v) => typeof v === 'number' && Number.isFinite(v)));

      const binDv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
      for (const mesh of json.meshes) {
        const prim = mesh.primitives[0];
        const normAcc = json.accessors[prim.attributes.NORMAL];
        const uvAcc = json.accessors[prim.attributes.TEXCOORD_0];
        const idxAcc = json.accessors[prim.indices];
        assert.equal(json.bufferViews[normAcc.bufferView].byteLength, normAcc.count * 12);
        assert.equal(json.bufferViews[uvAcc.bufferView].byteLength, uvAcc.count * 8);
        assert.equal(idxAcc.count % 3, 0);
        if (mesh.name === 'RESTART_65535') {
          assert.equal(idxAcc.componentType, 5125, '0xFFFF index must promote to UNSIGNED_INT');
        }
        const nOff = json.bufferViews[normAcc.bufferView].byteOffset;
        const len = Math.hypot(
          binDv.getFloat32(nOff, true),
          binDv.getFloat32(nOff + 4, true),
          binDv.getFloat32(nOff + 8, true)
        );
        assert.ok(Math.abs(len - 1) < 1e-4, `Normal must be unit length (got ${len})`);
      }
    },
  },
  {
    id: 'T5-CORE-M2-MODELS-INI-TRANSFORMS',
    kind: 'core',
    title: 'validateTrackBundle and FIX_AI_ALIGN_POINT0 honor [MODEL_n] POSITION, ROTATION, SCALE',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const b1 = core.cloneTrackBundle(compiled.bundle);
      b1.files.set(
        'ovl_bad.kn5',
        core.writeKn5({
          version: 5,
          textures: [],
          materials: [],
          root: makeDummy('OVL', makeIdentity(), [makeDummy('AC_PIT_77', makeTranslated(0, 0.6, 5))]),
        })
      );
      core.setBundleTextFile(
        b1,
        'models.ini',
        core.serializeModelsIni({
          models: [
            { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
            { file: 'ovl_bad.kn5', position: [0, -100, 0], rotation: [180, 0, 0], scale: [5, 5, 5] },
          ],
          dynamicObjects: [],
        })
      );
      const r1 = core.validateTrackBundle(b1);
      assert.equal(r1.valid, false);
      const c1 = new Set(r1.errors.map((e) => e.code));
      assert.ok(c1.has('SPAWN_BELOW_SURFACE'));
      assert.ok(c1.has('SPAWN_INVALID_ORIENTATION'));
      assert.ok(c1.has('KN5_NON_UNIT_SCALE'));

      // Positioned AC_TIME_0_L/R aligned with AI Point 0
      const b2 = core.cloneTrackBundle(compiled.bundle);
      const ai = core.parseAiSpline(b2.files.get('ai/fast_lane.ai'));
      const midPt = ai.idealPoints[Math.floor(ai.idealPoints.length / 2)];
      const baseParsed = core.parseKn5(b2.files.get('club_circuit.kn5'));
      assert.equal(baseParsed.ok, true);
      baseParsed.scene.root.children = baseParsed.scene.root.children.filter(
        (c) => !/^AC_TIME_0_(L|R)$/i.test(c.name)
      );
      b2.files.set('club_circuit.kn5', core.writeKn5(baseParsed.scene, { sanitize: false }));
      b2.files.set(
        'ovl_time.kn5',
        core.writeKn5({
          version: 5,
          textures: [],
          materials: [],
          root: makeDummy('TIME_OVL', makeIdentity(), [
            makeDummy('AC_TIME_0_L', makeTranslated(-6, 0.6, 0)),
            makeDummy('AC_TIME_0_R', makeTranslated(6, 0.6, 0)),
          ]),
        })
      );
      core.setBundleTextFile(
        b2,
        'models.ini',
        core.serializeModelsIni({
          models: [
            { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
            { file: 'ovl_time.kn5', position: [midPt.x, midPt.y, midPt.z], rotation: [0, 0, 0] },
          ],
          dynamicObjects: [],
        })
      );
      const r2 = core.validateTrackBundle(b2);
      assert.ok(r2.errors.some((e) => e.code === 'AI_POINT0_DESYNC'));
      const aligned = core.applyValidationAutoFix(b2, core.VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0);
      assert.equal(
        core.validateTrackBundle(aligned).errors.some((e) => e.code === 'AI_POINT0_DESYNC'),
        false
      );
    },
  },
  {
    id: 'T5-CORE-M3-CASE-INSENSITIVE-BUNDLE',
    kind: 'core',
    title: 'validateTrackBundle and autofix handle Models_gp.ini and uppercase Windows track archives',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));

      const multiFiles = new Map([
        ['base_mesh.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5'))],
        ['Models_gp.ini', ENC.encode('[MODEL_0]\nFILE=base_mesh.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
        ['gp/data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
        ['ui/gp/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json'))],
      ]);
      const multiRep = core.validateTrackBundle({ trackId: 'multi_case', files: multiFiles });
      assert.equal(multiRep.valid, true, `Models_gp.ini should validate cleanly: ${JSON.stringify(multiRep.errors)}`);

      const ai = core.parseAiSpline(compiled.bundle.files.get('ai/fast_lane.ai'));
      ai.detailPoints[0].sideLeft = 0;
      const upperFiles = new Map([
        ['CLUB_CIRCUIT.KN5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5'))],
        ['DATA/SURFACES.INI', ENC.encode('[SURFACE_0]\nKEY=GRASS\nIS_VALID_TRACK=0\nBLACK_FLAG_TIME=0\nIS_PITLANE=0\n')],
        ['AI/FAST_LANE.AI', core.writeAiSpline(ai)],
        ['DATA/MAP.INI', ENC.encode('[PARAMETERS]\nWIDTH=512\nHEIGHT=512\nSCALE_FACTOR=1\n')],
        ['MAP.PNG', makeSolidPng(core, 16, 16)],
        ['DATA/DRS_ZONES.INI', ENC.encode('[ZONE_0]\nDETECTION=0.1\nSTART=2.5\nEND=0.5\n')],
        ['DATA/CAMERAS.INI', ENC.encode('[HEADER]\nVERSION=3\nCAMERA_COUNT=99\nSET_NAME=MAIN\n')],
        ['UI/UI_TRACK.JSON', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json'))],
      ]);
      const upperBundle = { trackId: 'club_circuit', files: upperFiles };
      const rep = core.validateTrackBundle(upperBundle);
      const codes = new Set(rep.errors.map((e) => e.code));
      assert.equal(codes.has('UI_TRACK_JSON_MISSING'), false);
      assert.ok(codes.has('SURFACE_RACE_CUT_DISABLED'));
      assert.ok(codes.has('AI_NARROW_BORDERS'));
      assert.ok(codes.has('MAP_DIMENSIONS_MISMATCH'));
      assert.ok(codes.has('DRS_ZONE_OUT_OF_RANGE'));
      assert.ok(codes.has('CAMERAS_COUNT_MISMATCH'));

      let fixed = core.applyValidationAutoFix(upperBundle, core.VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME);
      fixed = core.applyValidationAutoFix(fixed, core.VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS);
      fixed = core.applyValidationAutoFix(fixed, core.VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
      assert.equal(
        Array.from(fixed.files.keys()).filter((k) => k.toLowerCase() === 'data/surfaces.ini').length,
        1
      );
      assert.equal(
        core.validateTrackBundle(fixed).errors.some((e) => e.code === 'SURFACE_RACE_CUT_DISABLED'),
        false
      );
      assert.equal(
        core.validateTrackBundle(fixed).errors.some((e) => e.code === 'AI_NARROW_BORDERS'),
        false
      );
    },
  },
  {
    id: 'T5-CORE-M4-ZIP-LAYOUT-SAME-ID',
    kind: 'core',
    title: 'packTrackZip preserves <trackId>/ layout subdirectory when multi-layout layoutId === trackId',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const bundle = {
        trackId: 'gp',
        files: new Map([
          ['gp_base.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5'))],
          ['models_gp.ini', ENC.encode('[MODEL_0]\nFILE=gp_base.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
          ['models_short.ini', ENC.encode('[MODEL_0]\nFILE=gp_base.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
          ['gp/data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
          ['short/data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
          ['ui/gp/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json'))],
          ['ui/short/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json'))],
        ]),
      };
      const zip = core.packTrackZip(bundle);
      const unpacked = core.unpackTrackZip(zip);
      assert.equal(unpacked.files.has('gp/data/surfaces.ini'), true);
      assert.equal(unpacked.files.has('data/surfaces.ini'), false);
      assert.equal(core.validateTrackBundle(unpacked).valid, true);
    },
  },
  {
    id: 'T5-CORE-M5-TEXTURE-GUARD',
    kind: 'core',
    title: 'buildTrackMaterialPack transcodes DX10/unmipmapped DDS, skips corrupt customTextures, and validator flags bad DDS headers',
    async fn({ assert, core }) {
      const dx9Raw = core.encodeDds(
        { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(180) },
        { format: 'DXT1', mipmaps: false }
      );
      const dx10Dds = new Uint8Array(128 + 20 + (dx9Raw.byteLength - 128));
      dx10Dds.set(dx9Raw.subarray(0, 128), 0);
      const ddv = new DataView(dx10Dds.buffer);
      ddv.setUint32(84, 0x30315844, true); // FourCC 'DX10'
      ddv.setUint32(128, 71, true); // DXGI_FORMAT_BC1_UNORM
      ddv.setUint32(132, 3, true); // 2D
      ddv.setUint32(140, 1, true); // arraySize=1
      dx10Dds.set(dx9Raw.subarray(128), 148);
      const p1 = core.createStarterTemplate('club_circuit');
      p1.customTextures = {
        road: { filename: 'dx10_road.dds', slot: 'road', mimeType: 'image/vnd-ms.dds', data: dx10Dds },
      };
      const c1 = core.compileTrackProject(p1);
      assert.equal(c1.validation.valid, true);
      assert.equal(c1.validation.warnings.length, 0);
      const emb = c1.mainScene.textures.find((t) => t.name === 'dx10_road.dds');
      assert.ok(emb);
      const info = core.inspectDdsHeader(emb.data);
      assert.equal(info.isDx10, false);
      assert.ok(info.mipCount > 1);

      const truncDds = new Uint8Array(24);
      truncDds.set([0x44, 0x44, 0x53, 0x20], 0);
      const p2 = core.createStarterTemplate('club_circuit');
      p2.customTextures = {
        road: { filename: 'trunc.dds', slot: 'road', mimeType: 'image/vnd-ms.dds', data: truncDds },
      };
      const c2 = core.compileTrackProject(p2);
      assert.equal(c2.validation.valid, true);
      assert.equal(c2.mainScene.textures.some((t) => t.name === 'trunc.dds'), false);

      // Direct KN5 with truncated DDS must fail validation
      const badBundle = core.cloneTrackBundle(c2.bundle);
      const parsed = core.parseKn5(badBundle.files.get('club_circuit.kn5'));
      parsed.scene.textures.push({ type: 1, name: 'trunc_in_kn5.dds', data: truncDds });
      badBundle.files.set('club_circuit.kn5', core.writeKn5(parsed.scene, { sanitize: false }));
      const rep = core.validateTrackBundle(badBundle);
      assert.equal(rep.valid, false);
      assert.ok(rep.errors.some((e) => e.code === 'DDS_MALFORMED_HEADER'));
    },
  },
  {
    id: 'T5-CORE-M6-NAN-GUARDS',
    kind: 'core',
    title: 'NaN/Infinity in AI detailPoints, Dummy transforms, and maxVerticesPerMesh are caught and repaired',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const bAi = core.cloneTrackBundle(compiled.bundle);
      const ai = core.parseAiSpline(bAi.files.get('ai/fast_lane.ai'));
      ai.detailPoints[0].sideLeft = NaN;
      bAi.files.set('ai/fast_lane.ai', core.writeAiSpline(ai));
      assert.equal(core.validateTrackBundle(bAi).valid, false);
      const clamped = core.applyValidationAutoFix(bAi, core.VALIDATION_AUTOFIX_IDS.FIX_AI_CLAMP_BORDERS);
      assert.equal(core.parseAiSpline(clamped.files.get('ai/fast_lane.ai')).detailPoints[0].sideLeft, 1.5);

      const bDummy = core.cloneTrackBundle(compiled.bundle);
      const parsed = core.parseKn5(bDummy.files.get('club_circuit.kn5'));
      parsed.scene.root.children.push(
        makeDummy('NAN_DUMMY', new Float32Array([NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]))
      );
      bDummy.files.set('club_circuit.kn5', core.writeKn5(parsed.scene, { sanitize: false }));
      assert.equal(core.validateTrackBundle(bDummy).valid, false);
      const fixedDummy = core.applyValidationAutoFix(bDummy, core.VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES);
      assert.equal(core.validateTrackBundle(fixedDummy).valid, true);
    },
  },
  {
    id: 'T5-CORE-M7-MAP-INI-FRACTIONAL',
    kind: 'core',
    title: 'Fractional map.ini WIDTH/HEIGHT fails validation and auto-fixes to integers',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const b = core.cloneTrackBundle(compiled.bundle);
      b.files.set('map.png', makeSolidPng(core, 16, 16));
      core.setBundleTextFile(b, 'data/map.ini', '[PARAMETERS]\nWIDTH=16.7\nHEIGHT=16.3\nSCALE_FACTOR=1\n');
      assert.equal(core.validateTrackBundle(b).valid, false);
      const fixed = core.applyValidationAutoFix(b, core.VALIDATION_AUTOFIX_IDS.FIX_MAP_SYNC_DIMENSIONS);
      assert.equal(core.validateTrackBundle(fixed).valid, true);
      assert.equal(core.parseMapIni(core.getBundleTextFile(fixed, 'data/map.ini')).width, 16);
    },
  },
  {
    id: 'T5-CORE-M8-TRACK-ID-DRIFT',
    kind: 'core',
    title: 'FIX_BUNDLE_NORMALIZE_TRACK_ID renames drifted sole root KN5 and prevents case duplicates',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const drifted = {
        trackId: 'My Track!',
        files: new Map([
          ['legacy_mod_mesh.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5'))],
          ['data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
          ['ui/ui_track.json', new Uint8Array(compiled.bundle.files.get('ui/ui_track.json'))],
        ]),
      };
      const fixed = core.applyValidationAutoFix(drifted, core.VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID);
      assert.equal(fixed.trackId, 'my_track');
      assert.equal(fixed.files.has('my_track.kn5'), true);
      assert.equal(core.validateTrackBundle(fixed).valid, true);
    },
  },
  {
    id: 'T5-CORE-M9-SPAWN-DEDUPE',
    kind: 'core',
    title: 'Duplicate AC_PIT_0 across multi-KN5 files counts as 1 unique pitbox',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const b = core.cloneTrackBundle(compiled.bundle);
      const parsed = core.parseKn5(b.files.get('club_circuit.kn5'));
      parsed.scene.root.children = parsed.scene.root.children.filter(
        (c) => !/^AC_(PIT|START)_[1-9]\d*$/i.test(c.name)
      );
      b.files.set('club_circuit.kn5', core.writeKn5(parsed.scene, { sanitize: false }));
      b.files.set(
        'ovl_dup.kn5',
        core.writeKn5({
          version: 5,
          textures: [],
          materials: [],
          root: makeDummy('OVL', makeIdentity(), [makeDummy('AC_PIT_0', makeTranslated(0, 0.6, 0))]),
        })
      );
      core.setBundleTextFile(
        b,
        'models.ini',
        core.serializeModelsIni({
          models: [
            { file: 'club_circuit.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
            { file: 'ovl_dup.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          ],
          dynamicObjects: [],
        })
      );
      const ui = core.parseUiTrackJson(core.getBundleTextFile(b, 'ui/ui_track.json'));
      ui.pitboxes = '2';
      core.setBundleTextFile(b, 'ui/ui_track.json', core.serializeUiTrackJson(ui));
      assert.equal(core.validateTrackBundle(b).valid, false);
      const synced = core.applyValidationAutoFix(b, core.VALIDATION_AUTOFIX_IDS.FIX_UI_SYNC_PITBOXES);
      assert.equal(core.parseUiTrackJson(core.getBundleTextFile(synced, 'ui/ui_track.json')).pitboxes, '1');
    },
  },
  {
    id: 'T5-CORE-M10-CODEC-BOUNDARIES',
    kind: 'core',
    title: 'Binary & config codecs enforce 0-point AI, integer dims, PNG bomb cap, DDS mip flag, map.ini NaN, and __proto__',
    async fn({ assert, core }) {
      assert.throws(() =>
        core.writeAiSpline({ version: 7, lapTime: 0, sampleCount: 0, idealPoints: [], detailPoints: [], hasGrid: false })
      );
      assert.throws(() => core.encodePng({ width: 1.5, height: 2, data: new Uint8ClampedArray(12) }));
      assert.throws(() => core.encodeDds({ width: 1.5, height: 2, data: new Uint8ClampedArray(12) }));
      assert.throws(() => core.decodePng(makeCraftedOversizedPng(70000, 1)));

      const dds = core.encodeDds(
        { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(90) },
        { format: 'DXT5', mipmaps: false }
      );
      const dv = new DataView(dds.buffer, dds.byteOffset, dds.byteLength);
      dv.setUint32(8, dv.getUint32(8, true) & ~0x20000, true);
      dv.setUint32(28, 7, true);
      assert.equal(core.inspectDdsHeader(dds).mipCount, 1);

      const mapIni = core.serializeMapIni({
        width: NaN,
        height: Infinity,
        margin: 20,
        scaleFactor: 1,
        maxSize: NaN,
        xOffset: 0,
        zOffset: 0,
        drawingSize: 10,
      });
      assert.equal(mapIni.includes('NaN'), false);
      assert.equal(mapIni.includes('Infinity'), false);

      const ext = core.parseExtConfigIni('[GRASS_FX]\nGRASS_MATERIALS=MAT_GRASS\nOCCLUDING_MATERIALS=MAT_ROAD\n[GRASS_FX_CONFIGURATION___proto__]\nSHAPE_SIZE=2\n');
      assert.equal(({}).SHAPE_SIZE, undefined);
      assert.ok(core.serializeExtConfigIni(ext).includes('[GRASS_FX_CONFIGURATION___proto__]'));
    },
  },
  {
    id: 'T5-CORE-I2-M1-EMPTY-MODELS-INI',
    kind: 'core',
    title: 'Empty or [DYNAMIC_OBJECT_0]-only models.ini / models_<layout>.ini fails validateTrackBundle with TRACK_MAIN_KN5_MISSING',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const surfaces = compiled.bundle.files.get('data/surfaces.ini');
      const ui = compiled.bundle.files.get('ui/ui_track.json');

      const emptyBundle = {
        trackId: 'empty_models',
        files: new Map([
          ['models.ini', new TextEncoder().encode('; empty\n')],
          ['data/surfaces.ini', new Uint8Array(surfaces)],
          ['ui/ui_track.json', new Uint8Array(ui)],
        ]),
      };
      const repEmpty = core.validateTrackBundle(emptyBundle);
      assert.equal(repEmpty.valid, false);
      assert.ok(repEmpty.errors.some((e) => e.code === 'TRACK_MAIN_KN5_MISSING'));

      const dynBundle = {
        trackId: 'dyn_only',
        files: new Map([
          ['models.ini', new TextEncoder().encode('[DYNAMIC_OBJECT_0]\nFILE=balloon.kn5\nPROBABILITY=1\n')],
          ['data/surfaces.ini', new Uint8Array(surfaces)],
          ['ui/ui_track.json', new Uint8Array(ui)],
        ]),
      };
      const repDyn = core.validateTrackBundle(dynBundle);
      assert.equal(repDyn.valid, false);
      assert.ok(repDyn.errors.some((e) => e.code === 'TRACK_MAIN_KN5_MISSING'));
    },
  },
  {
    id: 'T5-CORE-I2-M2-TEXTURE-PAYLOAD-TRUNCATION',
    kind: 'core',
    title: 'Garbage/header-only/truncated-mip DDS & IHDR-only PNG fail validation; truncated-mip custom DDS re-encodes cleanly',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const injectTex = (name, data) => {
        const b = core.cloneTrackBundle(compiled.bundle);
        const p = core.parseKn5(b.files.get('club_circuit.kn5'));
        p.scene.textures.push({ type: 1, name, data });
        b.files.set('club_circuit.kn5', core.writeKn5(p.scene, { sanitize: false }));
        return b;
      };

      const fullMipped = core.encodeDds(
        { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(120) },
        { format: 'DXT5', mipmaps: true }
      );
      const truncMips = fullMipped.slice(0, 384);

      assert.equal(core.validateTrackBundle(injectTex('bad.dds', new TextEncoder().encode('GARBAGE'))).valid, false);
      assert.equal(core.validateTrackBundle(injectTex('hdr.dds', fullMipped.slice(0, 128))).valid, false);
      assert.equal(core.validateTrackBundle(injectTex('ihdr.png', makeSolidPng(core, 8, 8).slice(0, 33))).valid, false);
      assert.equal(core.validateTrackBundle(injectTex('trunc.dds', truncMips)).valid, false);

      const proj = core.createStarterTemplate('club_circuit');
      proj.customTextures = {
        road: { filename: 'trunc_custom.dds', slot: 'road', mimeType: 'image/vnd-ms.dds', data: truncMips },
      };
      const recompiled = core.compileTrackProject(proj);
      assert.equal(recompiled.validation.valid, true);
      assert.equal(recompiled.validation.warnings.length, 0);
      const emb = recompiled.mainScene.textures.find((t) => t.name === 'trunc_custom.dds');
      assert.equal(emb.data.byteLength, 496);
    },
  },
  {
    id: 'T5-CORE-I2-M3-KN5-NAN-AND-MATID',
    kind: 'core',
    title: 'Dummy m[3]/m[15] NaN, mesh NaN positions/UVs, and out-of-range materialId fail validation and repair cleanly',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));

      const bHomog = core.cloneTrackBundle(compiled.bundle);
      const pHomog = core.parseKn5(bHomog.files.get('club_circuit.kn5'));
      pHomog.scene.root.transform[3] = NaN;
      const decor = makeDummy('DECOR_HOMOG', makeIdentity());
      decor.transform[15] = NaN;
      pHomog.scene.root.children.push(decor);
      bHomog.files.set('club_circuit.kn5', core.writeKn5(pHomog.scene, { sanitize: false }));
      const repH = core.validateTrackBundle(bHomog);
      assert.equal(repH.valid, false);
      assert.ok(repH.errors.some((e) => e.code === 'KN5_NON_UNIT_SCALE'));
      const fixedH = core.applyValidationAutoFix(bHomog, core.VALIDATION_AUTOFIX_IDS.FIX_KN5_NORMALIZE_SCALES);
      assert.equal(core.validateTrackBundle(fixedH).valid, true);

      const bVerts = core.cloneTrackBundle(compiled.bundle);
      const pVerts = core.parseKn5(bVerts.files.get('club_circuit.kn5'));
      const road = pVerts.scene.root.children.find((c) => c.nodeClass === 2 && c.name.startsWith('1ROAD'));
      road.positions[0] = NaN;
      road.uvs[0] = NaN;
      bVerts.files.set('club_circuit.kn5', core.writeKn5(pVerts.scene, { sanitize: false, recomputeBoundingSpheres: false }));
      assert.equal(core.validateTrackBundle(bVerts).valid, false);
      const fixedV = core.applyValidationAutoFix(bVerts, core.VALIDATION_AUTOFIX_IDS.FIX_KN5_SANITIZE_NORMALS);
      assert.equal(core.validateTrackBundle(fixedV).valid, true);

      const bMat = core.cloneTrackBundle(compiled.bundle);
      const pMat = core.parseKn5(bMat.files.get('club_circuit.kn5'));
      const vis = pMat.scene.root.children.find((c) => c.nodeClass === 2 && c.isRenderable);
      vis.materialId = 99;
      bMat.files.set('club_circuit.kn5', core.writeKn5(pMat.scene, { sanitize: false }));
      assert.equal(core.validateTrackBundle(bMat).valid, false);
    },
  },
  {
    id: 'T5-CORE-I2-M4-ZIP-SUBDIR-TRACKID-AND-CASE',
    kind: 'core',
    title: 'trackId === "data" round-trips packTrackZip -> unpackTrackZip cleanly and root-less MODELS.INI resolves case-insensitively',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const kn5 = compiled.bundle.files.get('club_circuit.kn5');

      const dataTrack = core.cloneTrackBundle(compiled.bundle);
      dataTrack.trackId = 'data';
      dataTrack.files.delete('club_circuit.kn5');
      dataTrack.files.set('data.kn5', new Uint8Array(kn5));
      dataTrack.files.delete('models.ini');

      const unpacked = core.unpackTrackZip(core.packTrackZip(dataTrack));
      assert.equal(unpacked.trackId, 'data');
      assert.equal(unpacked.files.has('data.kn5'), true);
      assert.equal(unpacked.files.has('data/surfaces.ini'), true);
      assert.equal(core.validateTrackBundle(unpacked).valid, true);

      // Root-less ZIP with uppercase MODELS.INI via packTrackZip(includeRootFolder: false)
      const rootlessBundle = {
        trackId: 'ignored',
        files: new Map([
          ['MODELS.INI', new TextEncoder().encode('[MODEL_0]\nFILE=custom_name.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
          ['aaa_other.kn5', new Uint8Array(kn5)],
          ['custom_name.kn5', new Uint8Array(kn5)],
          ['data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
        ]),
      };
      const unpackedRootless = core.unpackTrackZip(core.packTrackZip(rootlessBundle, { includeRootFolder: false }));
      assert.equal(unpackedRootless.trackId, 'custom_name');
    },
  },
  {
    id: 'T5-CORE-I3-M1-PATH-TRAVERSAL-AND-WIN-MODELS',
    kind: 'core',
    title: 'CORE-I3-M1: traversal paths in models.ini/trackId/layoutId never crash validation/autofix and Windows models.ini infers clean trackId',
    async fn({ assert, core }) {
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const kn5 = compiled.bundle.files.get('club_circuit.kn5');

      // 1. Valid ZIP with models.ini referencing ../shared.kn5
      const bTrav = core.cloneTrackBundle(compiled.bundle);
      bTrav.trackId = 'my_track';
      core.setBundleTextFile(
        bTrav,
        'models.ini',
        '[MODEL_0]\nFILE=../shared.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n'
      );
      const unpackedTrav = core.unpackTrackZip(core.packTrackZip(bTrav));
      const repTrav = core.validateTrackBundle(unpackedTrav);
      assert.equal(repTrav.valid, false);
      assert.ok(repTrav.errors.some((e) => e.code === 'MODELS_INI_MISSING_FILE'));
      core.applyValidationAutoFix(unpackedTrav, core.VALIDATION_AUTOFIX_IDS.FIX_MODELS_FIX_CASE);
      core.applyValidationAutoFix(unpackedTrav, core.VALIDATION_AUTOFIX_IDS.FIX_AI_ALIGN_POINT0);

      // 2. trackId: "../bad_id" & layoutId: "../bad_layout"
      const bBadId = core.cloneTrackBundle(compiled.bundle);
      bBadId.trackId = '../bad_id';
      const repBadId = core.validateTrackBundle(bBadId);
      assert.equal(repBadId.valid, false);
      assert.ok(repBadId.errors.some((e) => e.code === 'TRACK_ID_INVALID_CHARS'));
      const fixedId = core.applyValidationAutoFix(
        bBadId,
        core.VALIDATION_AUTOFIX_IDS.FIX_BUNDLE_NORMALIZE_TRACK_ID
      );
      assert.equal(fixedId.trackId, 'bad_id');

      const bBadLayout = core.cloneTrackBundle(compiled.bundle);
      bBadLayout.layoutId = '../bad_layout';
      const repBadLayout = core.validateTrackBundle(bBadLayout);
      assert.equal(repBadLayout.valid, false);
      assert.ok(repBadLayout.errors.some((e) => e.code === 'TRACK_ID_INVALID_CHARS'));

      // 3. Root-less Windows models.ini with backslashes
      const winSubBundle = {
        trackId: 'ignored',
        files: new Map([
          ['models.ini', ENC.encode('[MODEL_0]\nFILE=sub\\my_track.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
          ['sub/my_track.kn5', new Uint8Array(kn5)],
          ['data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
        ]),
      };
      const unpackedWinSub = core.unpackTrackZip(
        core.packTrackZip(winSubBundle, { includeRootFolder: false })
      );
      assert.equal(unpackedWinSub.trackId, 'my_track');
      assert.ok(core.packTrackZip(unpackedWinSub).byteLength > 0);

      const winParBundle = {
        trackId: 'ignored',
        files: new Map([
          ['models.ini', ENC.encode('[MODEL_0]\nFILE=..\\shared.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n')],
          ['data/surfaces.ini', new Uint8Array(compiled.bundle.files.get('data/surfaces.ini'))],
        ]),
      };
      const unpackedWinPar = core.unpackTrackZip(
        core.packTrackZip(winParBundle, { includeRootFolder: false })
      );
      assert.equal(unpackedWinPar.trackId, 'shared');
      assert.ok(core.packTrackZip(unpackedWinPar).byteLength > 0);
    },
  },
];
