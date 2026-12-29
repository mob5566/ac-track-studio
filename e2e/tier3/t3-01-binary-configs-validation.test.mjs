import { createHash } from 'node:crypto';
import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const UTF8_DECODER = new TextDecoder('utf-8');
const UTF8_ENCODER = new TextEncoder();

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function asFilesMap(bundle) {
  return bundle.files instanceof Map ? bundle.files : new Map(Object.entries(bundle.files));
}

function readUtf8(files, relPath) {
  const raw = files.get(relPath);
  if (!raw) throw new Error(`Expected bundle file "${relPath}" to exist`);
  return UTF8_DECODER.decode(raw);
}

function writeUtf8(files, relPath, text) {
  files.set(relPath, UTF8_ENCODER.encode(text));
}

function extractModelsIniFiles(modelsIniText) {
  const files = [];
  for (const match of modelsIniText.matchAll(/^\s*FILE\s*=\s*(.+?)\s*$/gim)) {
    files.push(match[1].trim());
  }
  return files;
}

function makePatternRgba(width, height, pixelFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const off = (y * width + x) * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
  }
  return { width, height, data };
}

function makeIdentityTransform(tx = 0, ty = 0, tz = 0) {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ];
}

function makeQuadMeshNode(name, materialId, { xOffset = 0, zOffset = 0, isRenderable = 1, isVisible = 1 } = {}) {
  const verts = [
    { pos: [xOffset - 4, 0, zOffset - 4], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
    { pos: [xOffset + 4, 0, zOffset - 4], normal: [0, 1, 0], uv: [1, 0], tangent: [1, 0, 0] },
    { pos: [xOffset - 4, 0, zOffset + 4], normal: [0, 1, 0], uv: [0, 1], tangent: [1, 0, 0] },
    { pos: [xOffset + 4, 0, zOffset + 4], normal: [0, 1, 0], uv: [1, 1], tangent: [1, 0, 0] },
  ];
  return {
    nodeClass: 2,
    name,
    active: 1,
    castShadows: isRenderable ? 1 : 0,
    isVisible,
    isTransparent: 0,
    vertices: verts,
    indices: [0, 1, 2, 1, 3, 2],
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [xOffset, 0, zOffset],
    boundingSphereRadius: 6,
    isRenderable,
    children: [],
  };
}

/**
 * Clean-room binary KN5 v5/v6 parser reading full material properties,
 * texture mappings, dummy transforms, and mesh vertex/index buffers.
 */
function inspectKn5Deep(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;

  const need = (n) => {
    if (!Number.isFinite(n) || n < 0 || off + n > u8.byteLength) {
      throw new Error(`KN5 invalid/unexpected EOF at ${off} (need ${n}, total ${u8.byteLength})`);
    }
  };
  const readI32 = () => {
    need(4);
    const v = dv.getInt32(off, true);
    off += 4;
    return v;
  };
  const readNonNegI32 = (label) => {
    const v = readI32();
    if (v < 0) throw new Error(`Invalid negative KN5 ${label}: ${v}`);
    return v;
  };
  const readU16 = () => {
    need(2);
    const v = dv.getUint16(off, true);
    off += 2;
    return v;
  };
  const readU8 = () => {
    need(1);
    const v = dv.getUint8(off);
    off += 1;
    return v;
  };
  const readF32 = () => {
    need(4);
    const v = dv.getFloat32(off, true);
    off += 4;
    return v;
  };
  const readStr = () => {
    const len = readNonNegI32('string length');
    need(len);
    const s = UTF8_DECODER.decode(u8.subarray(off, off + len));
    off += len;
    return s;
  };

  need(6);
  const magic = UTF8_DECODER.decode(u8.subarray(0, 6));
  off = 6;
  if (magic !== 'sc6969') {
    throw new Error(`Invalid KN5 magic "${magic}"`);
  }
  const version = readI32();
  let v6Unknown = null;
  if (version > 5) {
    v6Unknown = readI32();
  }

  const texCount = readNonNegI32('texture count');
  const textures = [];
  for (let i = 0; i < texCount; i++) {
    const type = readI32();
    const name = readStr();
    const dataLen = readNonNegI32('texture dataLen');
    need(dataLen);
    const data = u8.subarray(off, off + dataLen);
    off += dataLen;
    textures.push({ type, name, data });
  }

  const matCount = readNonNegI32('material count');
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const name = readStr();
    const shaderName = readStr();
    const blendMode = readU8();
    const alphaTested = readU8();
    const depthMode = version >= 5 ? readI32() : 0;

    const propCount = readNonNegI32('material property count');
    const properties = [];
    for (let p = 0; p < propCount; p++) {
      const propName = readStr();
      const valueA = readF32();
      const valueB = [readF32(), readF32()];
      const valueC = [readF32(), readF32(), readF32()];
      const valueD = [readF32(), readF32(), readF32(), readF32()];
      properties.push({ name: propName, valueA, valueB, valueC, valueD });
    }

    const mapCount = readNonNegI32('material texture mapping count');
    const textureMappings = [];
    for (let m = 0; m < mapCount; m++) {
      const slotName = readStr();
      const txSlot = readI32();
      const textureName = readStr();
      textureMappings.push({ slotName, txSlot, textureName });
    }

    materials.push({
      name,
      shaderName,
      blendMode,
      alphaTested,
      depthMode,
      properties,
      textureMappings,
    });
  }

  const dummies = [];
  const meshes = [];
  const nodeNames = [];

  const readNode = () => {
    const nodeClass = readI32();
    const name = readStr();
    const childrenCount = readNonNegI32('children count');
    const active = readU8();
    nodeNames.push(name);

    if (nodeClass === 1) {
      const transform = [];
      for (let i = 0; i < 16; i++) transform.push(readF32());
      dummies.push({ name, active, transform });
    } else if (nodeClass === 2 || nodeClass === 3) {
      const castShadows = readU8();
      const isVisible = readU8();
      const isTransparent = readU8();
      if (nodeClass === 3) {
        const boneCount = readNonNegI32('bone count');
        for (let b = 0; b < boneCount; b++) {
          readStr();
          for (let k = 0; k < 16; k++) readF32();
        }
      }
      const vertexCount = readNonNegI32('vertex count');
      const positions = new Float32Array(vertexCount * 3);
      const normals = new Float32Array(vertexCount * 3);
      const uvs = new Float32Array(vertexCount * 2);
      for (let v = 0; v < vertexCount; v++) {
        positions[v * 3] = readF32();
        positions[v * 3 + 1] = readF32();
        positions[v * 3 + 2] = readF32();
        normals[v * 3] = readF32();
        normals[v * 3 + 1] = readF32();
        normals[v * 3 + 2] = readF32();
        uvs[v * 2] = readF32();
        uvs[v * 2 + 1] = readF32();
        // tangent (3 floats)
        readF32();
        readF32();
        readF32();
        if (nodeClass === 3) {
          // weights (4 floats) + boneIndices (4 floats)
          for (let k = 0; k < 8; k++) readF32();
        }
      }
      const indexCount = readNonNegI32('index count');
      const indices = new Uint16Array(indexCount);
      for (let i = 0; i < indexCount; i++) {
        indices[i] = readU16();
      }
      const materialId = readI32();
      const layer = readI32();
      const lodIn = readF32();
      const lodOut = readF32();
      let boundingSphereCenter;
      let boundingSphereRadius;
      let isRenderable;
      if (nodeClass === 2) {
        boundingSphereCenter = [readF32(), readF32(), readF32()];
        boundingSphereRadius = readF32();
        isRenderable = readU8();
      } else {
        // SkinnedMesh (nodeClass === 3) uses a 16-byte trailer ONLY (omits 17B boundingSphere + isRenderable);
        // isRenderable is implicitly 1 (true).
        isRenderable = 1;
      }

      meshes.push({
        nodeClass,
        name,
        active,
        castShadows,
        isVisible,
        isTransparent,
        isRenderable,
        materialId,
        layer,
        lodIn,
        lodOut,
        boundingSphereCenter,
        boundingSphereRadius,
        vertexCount,
        indexCount,
        positions,
        normals,
        uvs,
        indices,
      });
    } else {
      throw new Error(`Unsupported KN5 nodeClass ${nodeClass}`);
    }

    for (let c = 0; c < childrenCount; c++) {
      readNode();
    }
  };

  readNode();

  return {
    version,
    v6Unknown,
    exactEof: off === u8.byteLength,
    bytesRead: off,
    totalBytes: u8.byteLength,
    textures,
    materials,
    dummies,
    meshes,
    nodeNames,
  };
}

function applyAllAutoFixes(core, initialBundle, options = { target: 'vanilla' }, maxPasses = 25) {
  let bundle = initialBundle;
  const applied = [];
  for (let pass = 0; pass < maxPasses; pass++) {
    const report = core.validateTrackBundle(bundle, options);
    const candidate =
      report.errors.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0) ??
      report.warnings.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    if (!candidate) return { bundle, report, applied };
    bundle = core.applyValidationAutoFix(bundle, candidate.autoFixId);
    applied.push(candidate.autoFixId);
  }
  return { bundle, report: core.validateTrackBundle(bundle, options), applied };
}

function makeProp(name, valueA) {
  return { name, valueA, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] };
}

// ============================================================================
// T3-01: KN5 round-trip preserves mipmapped DX9 DDS/PNG textures & AC shaders
// ============================================================================
defineTest({
  id: 'T3-01',
  tier: 3,
  features: [3, 4, 5],
  kind: 'core',
  title: 'KN5 round-trip preserves mipmapped DX9 DDS/PNG textures across vanilla AC shaders',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'encodeDds',
      'encodePng',
      'writeKn5',
      'parseKn5',
      'decodeDds',
      'decodePng',
    ]);

    const imgRoad = makePatternRgba(32, 32, (x, y) => [
      60 + ((x * 3) & 63),
      64 + ((y * 3) & 63),
      70 + (((x + y) * 2) & 63),
      255,
    ]);
    const imgNormal = makePatternRgba(32, 32, () => [128, 128, 255, 255]);
    const imgFence = makePatternRgba(32, 32, (x, y) => [
      180,
      190,
      200,
      y < 10 ? 0 : y < 22 ? 128 : 255,
    ]);
    const imgFoliage = makePatternRgba(32, 32, (x, y) => [
      30 + ((x * 5) % 40),
      110 + ((y * 3) % 60),
      35,
      (x + y) % 3 === 0 ? 0 : 255,
    ]);

    const roadDxt1 = core.encodeDds(imgRoad, { format: 'DXT1', mipmaps: true });
    const roadNmDxt1 = core.encodeDds(imgNormal, { format: 'DXT1', mipmaps: true });
    const fenceDxt5 = core.encodeDds(imgFence, { format: 'DXT5', mipmaps: true });
    const foliagePng = core.encodePng(imgFoliage);

    for (const [label, buf] of [
      ['road_dxt1.dds', roadDxt1],
      ['road_nm_dxt1.dds', roadNmDxt1],
      ['fence_dxt5.dds', fenceDxt5],
    ]) {
      const info = fixtures.inspectDds(buf);
      assert.equal(info.valid, true, `${label} must be valid DDS: ${info.error}`);
      assert.equal(info.isDx10, false, `${label} must be strict DX9 (no DX10 header)`);
      assert.equal(info.mipCount, 6, `${label} 32x32 mipmapped DDS must have 6 mip levels`);
    }
    const pngInfo = fixtures.inspectPng(foliagePng);
    assert.equal(pngInfo.valid, true, 'foliage.png must be valid PNG');

    const rawKn5 = fixtures.buildKn5({
      version: 5,
      customTextures: [
        { type: 1, name: 'road_dxt1.dds', data: roadDxt1 },
        { type: 1, name: 'road_nm_dxt1.dds', data: roadNmDxt1 },
        { type: 1, name: 'fence_dxt5.dds', data: fenceDxt5 },
        { type: 1, name: 'foliage.png', data: foliagePng },
      ],
      customMaterials: [
        {
          name: 'mat_road',
          shaderName: 'ksPerPixelNM',
          blendMode: 0,
          alphaTested: 0,
          depthMode: 0,
          properties: [
            makeProp('ksAmbient', 0.4),
            makeProp('ksDiffuse', 0.45),
            makeProp('ksSpecular', 0.15),
            makeProp('ksSpecularEXP', 30.0),
          ],
          textureMappings: [
            { slotName: 'txDiffuse', txSlot: 0, textureName: 'road_dxt1.dds' },
            { slotName: 'txNormal', txSlot: 1, textureName: 'road_nm_dxt1.dds' },
          ],
        },
        {
          name: 'mat_fence',
          shaderName: 'ksPerPixelAT',
          blendMode: 0,
          alphaTested: 1,
          depthMode: 0,
          properties: [makeProp('ksAmbient', 0.35), makeProp('ksAlphaRef', 0.5)],
          textureMappings: [
            { slotName: 'txDiffuse', txSlot: 0, textureName: 'fence_dxt5.dds' },
          ],
        },
        {
          name: 'mat_terrain',
          shaderName: 'ksMultilayer_fresnel_nm',
          blendMode: 0,
          alphaTested: 0,
          depthMode: 0,
          properties: [
            makeProp('multR', 12.0),
            makeProp('multG', 14.0),
            makeProp('multB', 16.0),
            makeProp('multA', 18.0),
            makeProp('detailNMMult', 0.65),
            makeProp('fresnelC', 0.05),
            makeProp('fresnelEXP', 4.0),
            makeProp('fresnelMaxLevel', 0.3),
          ],
          textureMappings: [
            { slotName: 'txDiffuse', txSlot: 0, textureName: 'road_dxt1.dds' },
            { slotName: 'txMask', txSlot: 1, textureName: 'fence_dxt5.dds' },
            { slotName: 'txDetailR', txSlot: 2, textureName: 'road_dxt1.dds' },
            { slotName: 'txDetailG', txSlot: 3, textureName: 'road_dxt1.dds' },
            { slotName: 'txDetailB', txSlot: 4, textureName: 'road_dxt1.dds' },
            { slotName: 'txDetailA', txSlot: 5, textureName: 'road_dxt1.dds' },
            { slotName: 'txDetailNM', txSlot: 6, textureName: 'road_nm_dxt1.dds' },
          ],
        },
        {
          name: 'mat_tree',
          shaderName: 'ksTree',
          blendMode: 0,
          alphaTested: 1,
          depthMode: 0,
          properties: [makeProp('ksAmbient', 0.4), makeProp('ksAlphaRef', 0.45)],
          textureMappings: [
            { slotName: 'txDiffuse', txSlot: 0, textureName: 'foliage.png' },
          ],
        },
      ],
      rootNode: {
        nodeClass: 1,
        name: 'ROOT',
        active: 1,
        transform: makeIdentityTransform(),
        children: [
          makeQuadMeshNode('1ROAD', 0, { xOffset: 0 }),
          makeQuadMeshNode('FENCE_0', 1, { xOffset: 10 }),
          makeQuadMeshNode('1GRASS', 2, { xOffset: 20 }),
          makeQuadMeshNode('TREE_0', 3, { xOffset: 30 }),
        ],
      },
    });

    const p1 = core.parseKn5(rawKn5);
    assert.equal(p1.ok, true, `parseKn5(raw) failed: ${p1.error}`);
    assert.equal(p1.bytesRead, rawKn5.byteLength, 'parseKn5(raw) must consume exact EOF');

    const written = core.writeKn5(p1.scene);
    const p2 = core.parseKn5(written);
    assert.equal(p2.ok, true, `parseKn5(written) failed: ${p2.error}`);
    assert.equal(p2.bytesRead, written.byteLength, 'parseKn5(written) must consume exact EOF');

    const deep = inspectKn5Deep(written);
    assert.equal(deep.exactEof, true, 'Written KN5 must terminate at exact EOF');
    assert.equal(deep.version, 5, 'Written KN5 version must be 5');
    assert.equal(deep.materials.length, 4, 'All 4 materials must survive round-trip');

    const matByName = new Map(deep.materials.map((m) => [m.name, m]));

    const mRoad = matByName.get('mat_road');
    assert.ok(mRoad, 'mat_road must exist');
    assert.equal(mRoad.shaderName, 'ksPerPixelNM');
    assert.equal(mRoad.blendMode, 0);
    assert.equal(mRoad.alphaTested, 0);
    assert.equal(mRoad.properties.length, 4);
    assert.ok(Math.abs(mRoad.properties.find((p) => p.name === 'ksSpecularEXP').valueA - 30.0) < 1e-4);
    assert.deepEqual(
      mRoad.textureMappings.map((m) => [m.slotName, m.txSlot, m.textureName]),
      [
        ['txDiffuse', 0, 'road_dxt1.dds'],
        ['txNormal', 1, 'road_nm_dxt1.dds'],
      ]
    );

    const mFence = matByName.get('mat_fence');
    assert.ok(mFence, 'mat_fence must exist');
    assert.equal(mFence.shaderName, 'ksPerPixelAT');
    assert.equal(mFence.alphaTested, 1);
    assert.ok(Math.abs(mFence.properties.find((p) => p.name === 'ksAlphaRef').valueA - 0.5) < 1e-4);

    const mTerrain = matByName.get('mat_terrain');
    assert.ok(mTerrain, 'mat_terrain must exist');
    assert.equal(mTerrain.shaderName, 'ksMultilayer_fresnel_nm');
    assert.equal(mTerrain.properties.length, 8);
    assert.equal(mTerrain.textureMappings.length, 7);
    assert.deepEqual(
      mTerrain.textureMappings.map((m) => [m.slotName, m.txSlot]),
      [
        ['txDiffuse', 0],
        ['txMask', 1],
        ['txDetailR', 2],
        ['txDetailG', 3],
        ['txDetailB', 4],
        ['txDetailA', 5],
        ['txDetailNM', 6],
      ]
    );

    const mTree = matByName.get('mat_tree');
    assert.ok(mTree, 'mat_tree must exist');
    assert.equal(mTree.shaderName, 'ksTree');
    assert.equal(mTree.alphaTested, 1);

    const texByName = new Map(deep.textures.map((t) => [t.name, t]));
    for (const [name, expectedFormat] of [
      ['road_dxt1.dds', 'DXT1'],
      ['road_nm_dxt1.dds', 'DXT1'],
      ['fence_dxt5.dds', 'DXT5'],
    ]) {
      const tex = texByName.get(name);
      assert.ok(tex, `Embedded texture ${name} must exist`);
      const ddsBin = fixtures.inspectDds(tex.data);
      assert.equal(ddsBin.valid, true, `Embedded ${name} must be valid DDS`);
      assert.equal(ddsBin.isDx10, false, `Embedded ${name} must be DX9`);
      assert.equal(ddsBin.mipCount, 6, `Embedded ${name} must keep 6 mip levels`);
      const decoded = core.decodeDds(tex.data);
      assert.equal(decoded.width, 32);
      assert.equal(decoded.height, 32);
      assert.equal(decoded.mipCount, 6);
      assert.equal(decoded.format, expectedFormat);
    }

    const folTex = texByName.get('foliage.png');
    assert.ok(folTex, 'Embedded foliage.png must exist');
    const decodedPng = core.decodePng(folTex.data);
    assert.equal(decodedPng.width, 32);
    assert.equal(decodedPng.height, 32);
    assert.deepEqual(Array.from(decodedPng.data), Array.from(imgFoliage.data));
  },
});

// ============================================================================
// T3-02: KN5 with DXT1/DXT5/RGBA DX9 DDS textures exports valid GLB with PNGs
// ============================================================================
defineTest({
  id: 'T3-02',
  tier: 3,
  features: [3, 4, 11],
  kind: 'core',
  title: 'KN5 with DXT1/DXT5/RGBA DX9 DDS textures exports valid GLB with decoded PNG images',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, ['encodeDds', 'writeKn5', 'parseKn5', 'exportKn5ToGlb', 'decodePng']);

    const dxt1 = core.encodeDds(
      makePatternRgba(32, 32, (x, y) => [80 + x * 4, 90 + y * 4, 120, 255]),
      { format: 'DXT1', mipmaps: true }
    );
    const dxt5 = core.encodeDds(
      makePatternRgba(16, 16, (x, y) => [200, 80 + x * 8, 60, y < 8 ? 64 : 240]),
      { format: 'DXT5', mipmaps: true }
    );
    const rgba = core.encodeDds(
      makePatternRgba(16, 16, (x, y) => [40, 160 + y * 5, 220, 255]),
      { format: 'RGBA', mipmaps: true }
    );

    const rawKn5 = fixtures.buildKn5({
      version: 5,
      customTextures: [
        { type: 1, name: 'dxt1_32.dds', data: dxt1 },
        { type: 1, name: 'dxt5_16.dds', data: dxt5 },
        { type: 1, name: 'rgba_16.dds', data: rgba },
      ],
      customMaterials: [
        {
          name: 'mat_dxt1',
          shaderName: 'ksPerPixel',
          properties: [makeProp('ksAmbient', 0.4)],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'dxt1_32.dds' }],
        },
        {
          name: 'mat_dxt5',
          shaderName: 'ksPerPixelAT',
          alphaTested: 1,
          properties: [makeProp('ksAlphaRef', 0.5)],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'dxt5_16.dds' }],
        },
        {
          name: 'mat_rgba',
          shaderName: 'ksPerPixel',
          properties: [makeProp('ksAmbient', 0.4)],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'rgba_16.dds' }],
        },
      ],
      rootNode: {
        nodeClass: 1,
        name: 'ROOT',
        active: 1,
        transform: makeIdentityTransform(),
        children: [
          makeQuadMeshNode('MESH_DXT1', 0, { xOffset: 0 }),
          makeQuadMeshNode('MESH_DXT5', 1, { xOffset: 12 }),
          makeQuadMeshNode('MESH_RGBA', 2, { xOffset: 24 }),
        ],
      },
    });

    const p1 = core.parseKn5(rawKn5);
    assert.equal(p1.ok, true, `parseKn5 failed: ${p1.error}`);
    const written = core.writeKn5(p1.scene);
    const p2 = core.parseKn5(written);
    assert.equal(p2.ok, true, `re-parseKn5 failed: ${p2.error}`);
    assert.equal(p2.bytesRead, written.byteLength);

    const glbBytes = core.exportKn5ToGlb(p2.scene);
    const glb = fixtures.inspectGlb(glbBytes);
    assert.equal(glb.valid, true, `Exported GLB must be valid: ${glb.error}`);
    assert.equal(glb.magicString, 'glTF');
    assert.equal(glb.version, 2);
    assert.equal(glb.exactLength, true);
    assert.equal(glb.aligned4, true);
    assert.equal(glb.hasBinChunk, true);
    assert.ok(glb.images.length >= 3, `Expected >= 3 images in GLB, got ${glb.images.length}`);

    const dims = [];
    for (const img of glb.images) {
      assert.equal(img.mimeType, 'image/png', 'GLB images must be decoded to image/png');
      assert.equal(img.isPng, true, 'GLB image bytes must have PNG magic');
      assert.equal(img.isDds, false, 'GLB must NOT embed raw DDS bytes');
      assert.equal(img.pngValid, true, 'GLB embedded PNG must decode cleanly');
      dims.push(`${img.width}x${img.height}`);
    }
    assert.ok(dims.includes('32x32'), `Expected a 32x32 decoded PNG in GLB, got ${dims.join(',')}`);
    assert.ok(
      dims.filter((d) => d === '16x16').length >= 2,
      `Expected two 16x16 decoded PNGs in GLB, got ${dims.join(',')}`
    );

    // Unconditionally cross-decode first BIN bufferView PNG via @ac-studio/core decodePng
    const firstImgDef = glb.gltfJson.images?.[0];
    assert.ok(
      firstImgDef && typeof firstImgDef.bufferView === 'number',
      'First GLB image definition must reference a BIN bufferView'
    );
    const bv = glb.gltfJson.bufferViews[firstImgDef.bufferView];
    assert.ok(bv && bv.byteLength > 0, 'First GLB image bufferView must have positive byteLength');
    const bvOff = bv.byteOffset ?? 0;
    const pngSlice = glb.binData.subarray(bvOff, bvOff + bv.byteLength);
    const coreDecoded = core.decodePng(pngSlice);
    assert.ok(coreDecoded.width > 0 && coreDecoded.height > 0);
    assert.equal(coreDecoded.data.length, coreDecoded.width * coreDecoded.height * 4);
  },
});

// ============================================================================
// T3-03: Multi-layout track with shared KN5, compileOverlayKn5 & CM ZIP
// ============================================================================
defineTest({
  id: 'T3-03',
  tier: 3,
  features: [1, 2, 3, 13],
  kind: 'core',
  title: 'Multi-layout track with shared KN5, compileOverlayKn5, models_<layout>.ini & CM ZIP round-trip',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'compileOverlayKn5',
      'packTrackZip',
      'unpackTrackZip',
      'parseModelsIni',
      'parseKn5',
      'validateTrackBundle',
    ]);

    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const baseFiles = asFilesMap(compiled.bundle);
    const baseTrackId = compiled.bundle.trackId;
    const baseKn5Name = `${baseTrackId}.kn5`;
    const baseKn5Bytes = baseFiles.get(baseKn5Name);
    assert.ok(baseKn5Bytes instanceof Uint8Array && baseKn5Bytes.byteLength > 0);

    const gpOverlayObjs = [
      { id: 'ov_gp_0', name: 'AC_POBJECT_GP_0', kind: 'dummy', position: [6, 0.5, 60], rotationDeg: [0, 0, 0] },
      { id: 'ov_gp_1', name: 'GP_CHICANE_MARKER', kind: 'dummy', position: [-6, 0.5, 60], rotationDeg: [0, 0, 0] },
    ];
    const shortOverlayObjs = [
      { id: 'ov_short_0', name: 'AC_POBJECT_SHORT_0', kind: 'dummy', position: [6, 0.5, 30], rotationDeg: [0, 0, 0] },
      { id: 'ov_short_1', name: 'SHORT_CHICANE_MARKER', kind: 'dummy', position: [-6, 0.5, 30], rotationDeg: [0, 0, 0] },
    ];
    const gpOverlay = core.compileOverlayKn5(gpOverlayObjs, baseTrackId, 'gp');
    const shortOverlay = core.compileOverlayKn5(shortOverlayObjs, baseTrackId, 'short');

    for (const [label, ov, expectedObjs] of [
      ['gp', gpOverlay, gpOverlayObjs],
      ['short', shortOverlay, shortOverlayObjs],
    ]) {
      const parsedOv = core.parseKn5(ov.overlayKn5);
      assert.equal(parsedOv.ok, true, `${label} overlay KN5 must parse: ${parsedOv.error}`);
      assert.equal(parsedOv.bytesRead, ov.overlayKn5.byteLength);
      const binOv = fixtures.inspectKn5Binary(ov.overlayKn5);
      assert.equal(binOv.valid, true, `${label} overlay KN5 binary invalid: ${binOv.error}`);
      assert.equal(binOv.exactEof, true);
      for (const exp of expectedObjs) {
        const node = binOv.nodes.find((n) => n.name === exp.name);
        assert.ok(node, `${label} overlay KN5 missing "${exp.name}"`);
        assert.equal(node.nodeClass, 1, `${label} overlay "${exp.name}" must be Dummy (nodeClass=1)`);
        assert.equal(node.active, 1, `${label} overlay "${exp.name}" must have active=1`);
      }
    }

    const gpFilesListed = extractModelsIniFiles(gpOverlay.modelsIniText);
    const shortFilesListed = extractModelsIniFiles(shortOverlay.modelsIniText);
    assert.ok(gpFilesListed.includes(baseKn5Name), `models_gp.ini must list ${baseKn5Name}`);
    assert.ok(shortFilesListed.includes(baseKn5Name), `models_short.ini must list ${baseKn5Name}`);

    const gpOverlayFile = gpFilesListed.find((f) => f !== baseKn5Name);
    const shortOverlayFile = shortFilesListed.find((f) => f !== baseKn5Name);
    assert.ok(gpOverlayFile, 'models_gp.ini must list an overlay .kn5');
    assert.ok(shortOverlayFile, 'models_short.ini must list an overlay .kn5');
    assert.notEqual(
      gpOverlayFile,
      shortOverlayFile,
      `Multi-layout overlay filenames must be distinct (got "${gpOverlayFile}" for both)`
    );

    const multiFiles = new Map();
    multiFiles.set(baseKn5Name, baseKn5Bytes);
    multiFiles.set(gpOverlayFile, gpOverlay.overlayKn5);
    multiFiles.set(shortOverlayFile, shortOverlay.overlayKn5);
    writeUtf8(multiFiles, 'models_gp.ini', gpOverlay.modelsIniText);
    writeUtf8(multiFiles, 'models_short.ini', shortOverlay.modelsIniText);

    for (const layout of ['gp', 'short']) {
      for (const [relPath, bytes] of baseFiles.entries()) {
        if (relPath === baseKn5Name || relPath === 'models.ini') continue;
        if (relPath.startsWith('ui/')) {
          multiFiles.set(`ui/${layout}/${relPath.slice(3)}`, bytes);
        } else {
          multiFiles.set(`${layout}/${relPath}`, bytes);
        }
      }
    }
    assert.equal(multiFiles.has('ui/ui_track.json'), false, 'Multi-layout bundle must NOT have root ui/ui_track.json');

    const zipBytes = core.packTrackZip({ trackId: baseTrackId, files: multiFiles });
    const rawZip = fixtures.inspectZip(zipBytes);
    assert.ok(rawZip.paths.length >= 10, 'Multi-layout ZIP must contain layout files');
    for (const p of rawZip.paths) {
      assert.equal(p.includes('\\'), false, `ZIP path must use POSIX slashes: ${p}`);
      assert.ok(p.startsWith(`${baseTrackId}/`), `ZIP path must start with ${baseTrackId}/: ${p}`);
      assert.equal(
        p.startsWith(`${baseTrackId}/${baseTrackId}/`),
        false,
        `ZIP must not have nested track/track/ folder: ${p}`
      );
    }

    const unpacked = core.unpackTrackZip(zipBytes);
    const unpackedFiles = asFilesMap(unpacked);
    assert.equal(unpacked.trackId, baseTrackId);
    assert.equal(unpackedFiles.has('ui/ui_track.json'), false);

    for (const iniName of ['models_gp.ini', 'models_short.ini']) {
      const iniText = readUtf8(unpackedFiles, iniName);
      const parsedIni = core.parseModelsIni(iniText);
      assert.ok(parsedIni, `${iniName} must parse cleanly`);
      for (const f of extractModelsIniFiles(iniText)) {
        assert.ok(unpackedFiles.has(f), `${iniName} references missing file "${f}"`);
        const kBytes = unpackedFiles.get(f);
        const kParsed = core.parseKn5(kBytes);
        assert.equal(kParsed.ok, true, `Referenced KN5 "${f}" failed parseKn5: ${kParsed.error}`);
        assert.equal(kParsed.bytesRead, kBytes.byteLength);
      }
    }

    for (const layoutId of ['gp', 'short']) {
      const layoutReport = core.validateTrackBundle({ ...unpacked, layoutId }, { target: 'vanilla' });
      assert.equal(
        layoutReport.valid,
        true,
        `Explicit layout "${layoutId}" validation failed: ${JSON.stringify(layoutReport.errors)}`
      );
      assert.equal(layoutReport.errors.length, 0);
    }

    const report = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(
      report.valid,
      true,
      `Multi-layout bundle validation failed: ${JSON.stringify(report.errors)}`
    );
    assert.equal(report.errors.length, 0);
  },
});

// ============================================================================
// T3-04: Compiled Club Circuit synchronizes 1ROAD, AC empties, AI Point 0 & pitboxes
// ============================================================================
defineTest({
  id: 'T3-04',
  tier: 3,
  features: [6, 7, 8, 12],
  kind: 'core',
  title: 'Compiled Club Circuit synchronizes 1ROAD physics, AC empties, fast_lane.ai Point 0 & pitboxes',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'parseAiSpline',
      'parseUiTrackJson',
      'validateTrackBundle',
    ]);

    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const files = asFilesMap(compiled.bundle);
    const kn5Bytes = files.get(`${compiled.bundle.trackId}.kn5`);
    assert.ok(kn5Bytes instanceof Uint8Array);

    const deep = inspectKn5Deep(kn5Bytes);
    assert.equal(deep.exactEof, true);

    const roadMeshes = deep.meshes.filter((m) => /^[1-9]ROAD/i.test(m.name));
    assert.ok(roadMeshes.length >= 1, 'Expected >= 1 active 1ROAD physics mesh');
    for (const rm of roadMeshes) {
      assert.equal(rm.active, 1, `Physics road "${rm.name}" must be active=1`);
      assert.equal(rm.isRenderable, 0, `Physics road "${rm.name}" must be invisible (isRenderable=0)`);
      assert.ok(rm.vertexCount > 0 && rm.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES);
      for (let i = 0; i < rm.positions.length; i++) {
        assert.ok(Number.isFinite(rm.positions[i]), `Non-finite vertex coord in ${rm.name}`);
      }
    }

    const dummyByName = new Map(deep.dummies.map((d) => [d.name, d]));
    const timeL = dummyByName.get('AC_TIME_0_L');
    const timeR = dummyByName.get('AC_TIME_0_R');
    assert.ok(timeL && timeL.active === 1, 'Active AC_TIME_0_L dummy required');
    assert.ok(timeR && timeR.active === 1, 'Active AC_TIME_0_R dummy required');

    for (const reqDummy of ['AC_PIT_0', 'AC_START_0', 'AC_HOTLAP_START_0']) {
      const d = dummyByName.get(reqDummy);
      assert.ok(d && d.active === 1, `Active ${reqDummy} dummy required`);
    }

    const pitDummies = deep.dummies.filter((d) => /^AC_PIT_\d+$/.test(d.name) && d.active === 1);
    assert.ok(pitDummies.length >= 1, 'Expected >= 1 active AC_PIT_* dummy');

    const gateMidX = (timeL.transform[12] + timeR.transform[12]) / 2;
    const gateMidZ = (timeL.transform[14] + timeR.transform[14]) / 2;

    const aiBytes = files.get('ai/fast_lane.ai');
    assert.ok(aiBytes instanceof Uint8Array, 'ai/fast_lane.ai must exist');
    const coreAi = core.parseAiSpline(aiBytes);
    assert.ok(coreAi, 'core.parseAiSpline must succeed');
    const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(aiBin.valid, true, `fast_lane.ai binary invalid: ${aiBin.error}`);
    assert.equal(aiBin.version, 7);
    assert.equal(aiBin.extraCountMatches, true);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M, `minSideLeft=${aiBin.minSideLeft} < 1.5m`);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M, `minSideRight=${aiBin.minSideRight} < 1.5m`);

    const distToGate = Math.hypot(aiBin.point0.x - gateMidX, aiBin.point0.z - gateMidZ);
    assert.ok(
      distToGate <= 2.5,
      `fast_lane.ai Point 0 (${aiBin.point0.x.toFixed(2)}, ${aiBin.point0.z.toFixed(2)}) must lie within 2.5m of AC_TIME_0 midpoint (${gateMidX.toFixed(2)}, ${gateMidZ.toFixed(2)}); got ${distToGate.toFixed(2)}m`
    );

    const uiText = readUtf8(files, 'ui/ui_track.json');
    const uiObj = core.parseUiTrackJson(uiText);
    const rawUi = JSON.parse(uiText);
    const pitboxes = Number(uiObj.pitboxes ?? rawUi.pitboxes);
    assert.equal(
      pitboxes,
      pitDummies.length,
      `ui_track.json pitboxes (${pitboxes}) must match compiled AC_PIT_* count (${pitDummies.length})`
    );

    const report = core.validateTrackBundle(compiled.bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);
  },
});

// ============================================================================
// T3-05: CSP ext_config.ini + WAV_PITCH=extended-0 vanilla fail / CSP pass / auto-fix
// ============================================================================
defineTest({
  id: 'T3-05',
  tier: 3,
  features: [9, 10, 12],
  kind: 'core',
  title: 'CSP ext_config.ini with WAV_PITCH=extended-0 fails vanilla, passes CSP, and auto-fixes cleanly',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'parseSurfacesIni',
      'serializeSurfacesIni',
      'parseExtConfigIni',
      'serializeExtConfigIni',
      'validateTrackBundle',
      'applyValidationAutoFix',
    ]);

    const bundle = fixtures.buildInvalidTrackBundle('VANILLA_WAV_PITCH_EXTENDED', { includeCsp: true });
    const files = asFilesMap(bundle);

    // Round-trip both surfaces.ini and extension/ext_config.ini through @ac-studio/core codecs
    const surfacesRt = core.serializeSurfacesIni(
      core.parseSurfacesIni(readUtf8(files, 'data/surfaces.ini'))
    );
    assert.match(surfacesRt, /WAV_PITCH\s*=\s*extended-0/i, 'surfaces.ini round-trip must preserve WAV_PITCH=extended-0');
    writeUtf8(files, 'data/surfaces.ini', surfacesRt);

    const extRt = core.serializeExtConfigIni(
      core.parseExtConfigIni(readUtf8(files, 'extension/ext_config.ini'))
    );
    assert.match(extRt, /\[GRASS_FX\]/i);
    assert.match(extRt, /\[RAIN_FX\]/i);
    writeUtf8(files, 'extension/ext_config.ini', extRt);

    const vanillaBefore = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(vanillaBefore.valid, false, 'WAV_PITCH=extended-0 must fail vanilla validation');
    const wavIssue = vanillaBefore.errors.find(
      (e) =>
        typeof e.autoFixId === 'string' &&
        e.autoFixId.length > 0 &&
        /wav_pitch|extended|surface/i.test(`${e.code} ${e.message} ${e.path ?? ''}`)
    );
    assert.ok(
      wavIssue,
      `Expected auto-fixable WAV_PITCH vanilla error, got: ${JSON.stringify(vanillaBefore.errors)}`
    );

    const cspBefore = core.validateTrackBundle(bundle, { target: 'csp' });
    assert.equal(
      cspBefore.valid,
      true,
      `WAV_PITCH=extended-0 must pass CSP validation, got errors: ${JSON.stringify(cspBefore.errors)}`
    );
    assert.equal(cspBefore.errors.length, 0);

    const fixedBundle = core.applyValidationAutoFix(bundle, wavIssue.autoFixId);
    const fixedFiles = asFilesMap(fixedBundle);

    const vanillaAfter = core.validateTrackBundle(fixedBundle, { target: 'vanilla' });
    assert.equal(vanillaAfter.valid, true, `Auto-fixed bundle must pass vanilla: ${JSON.stringify(vanillaAfter.errors)}`);
    assert.equal(vanillaAfter.errors.length, 0);

    const cspAfter = core.validateTrackBundle(fixedBundle, { target: 'csp' });
    assert.equal(cspAfter.valid, true, `Auto-fixed bundle must also pass CSP: ${JSON.stringify(cspAfter.errors)}`);

    const fixedSurfaces = readUtf8(fixedFiles, 'data/surfaces.ini');
    assert.equal(/extended-0/i.test(fixedSurfaces), false, 'Auto-fixed surfaces.ini must remove extended-0');

    const fixedExt = readUtf8(fixedFiles, 'extension/ext_config.ini');
    assert.equal(fixedExt, extRt, 'Auto-fix on surfaces.ini must preserve extension/ext_config.ini intact');
    assert.ok(core.parseExtConfigIni(fixedExt), 'Preserved ext_config.ini must still parse cleanly');
  },
});

// ============================================================================
// T3-06: Non-destructive overlay spawns + CSP ext_config preserve base KN5 SHA-256
// ============================================================================
defineTest({
  id: 'T3-06',
  tier: 3,
  features: [2, 7, 10, 13],
  kind: 'core',
  title: 'Non-destructive overlay spawns + CSP ext_config preserve base KN5 SHA-256 across CM ZIP round-trip',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'compileOverlayKn5',
      'parseExtConfigIni',
      'serializeExtConfigIni',
      'packTrackZip',
      'unpackTrackZip',
      'parseModelsIni',
      'parseKn5',
    ]);

    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const files = asFilesMap(compiled.bundle);
    const trackId = compiled.bundle.trackId;
    const baseKn5Name = `${trackId}.kn5`;
    const baseKn5Bytes = files.get(baseKn5Name);
    const baseSha = sha256Hex(baseKn5Bytes);

    const overlayObjects = [
      { id: 'ov_pit_20', name: 'AC_PIT_20', kind: 'dummy', position: [-14, 0.5, -10], rotationDeg: [0, 0, 0] },
      { id: 'ov_start_20', name: 'AC_START_20', kind: 'dummy', position: [2, 0.5, -40], rotationDeg: [0, 0, 0] },
      { id: 'ov_marker_0', name: 'OVERLAY_MARKER_0', kind: 'dummy', position: [10, 1.0, 15], rotationDeg: [0, 0, 0] },
    ];

    const ov = core.compileOverlayKn5(overlayObjects, trackId, 'default');
    const listedFiles = extractModelsIniFiles(ov.modelsIniText);
    assert.ok(listedFiles.includes(baseKn5Name), `Overlay models.ini must reference base ${baseKn5Name}`);
    const overlayFile = listedFiles.find((f) => f !== baseKn5Name);
    assert.ok(overlayFile, 'Overlay models.ini must reference an additive overlay .kn5');

    files.set(overlayFile, ov.overlayKn5);
    writeUtf8(files, 'models.ini', ov.modelsIniText);

    const cspText = [
      '[GRASS_FX]',
      'GRASS_MATERIALS=mat_grass',
      'OCCLUDING_MATERIALS=mat_asphalt',
      '',
      '[RAIN_FX]',
      'PUDDLES_MATERIALS=mat_asphalt',
      '',
      '[LIGHT_SERIES_0]',
      'MATERIALS=mat_asphalt',
      'COLOR=1,0.95,0.85,10',
      '',
    ].join('\n');
    const cspSerialized = core.serializeExtConfigIni(core.parseExtConfigIni(cspText));
    writeUtf8(files, 'extension/ext_config.ini', cspSerialized);

    const zipBytes = core.packTrackZip({ trackId, files });
    const unpacked = core.unpackTrackZip(zipBytes);
    const unpackedFiles = asFilesMap(unpacked);

    const unpackedBase = unpackedFiles.get(baseKn5Name);
    assert.ok(unpackedBase instanceof Uint8Array);
    assert.equal(
      sha256Hex(unpackedBase),
      baseSha,
      'Base KN5 SHA-256 must remain byte-for-byte identical in non-destructive overlay mode'
    );

    const parsedModels = core.parseModelsIni(readUtf8(unpackedFiles, 'models.ini'));
    assert.ok(parsedModels, 'Unpacked models.ini must parse cleanly');

    const unpackedOverlay = unpackedFiles.get(overlayFile);
    assert.ok(unpackedOverlay instanceof Uint8Array, `Expected overlay file "${overlayFile}" in unpacked bundle`);
    const parsedOv = core.parseKn5(unpackedOverlay);
    assert.equal(parsedOv.ok, true, `Overlay KN5 parseKn5 failed: ${parsedOv.error}`);
    assert.equal(parsedOv.bytesRead, unpackedOverlay.byteLength);

    const ovBin = fixtures.inspectKn5Binary(unpackedOverlay);
    assert.equal(ovBin.valid, true);
    assert.equal(ovBin.exactEof, true);
    for (const expectedName of ['AC_PIT_20', 'AC_START_20', 'OVERLAY_MARKER_0']) {
      const node = ovBin.nodes.find((n) => n.name === expectedName);
      assert.ok(
        node,
        `Overlay KN5 must include node "${expectedName}"; found: ${ovBin.nodeNames.join(', ')}`
      );
      assert.equal(
        node.nodeClass,
        1,
        `Overlay "${expectedName}" must be Dummy (nodeClass=1), got ${node.nodeClass}`
      );
      assert.equal(node.active, 1, `Overlay "${expectedName}" must have active=1`);
    }

    const parsedCsp = core.parseExtConfigIni(readUtf8(unpackedFiles, 'extension/ext_config.ini'));
    assert.ok(parsedCsp, 'Unpacked extension/ext_config.ini must parse cleanly');
  },
});

// ============================================================================
// T3-07: Synchronized fast_lane.ai with wrap-around DRS, cameras, sections & ai_hints
// ============================================================================
defineTest({
  id: 'T3-07',
  tier: 3,
  features: [8, 9, 12],
  kind: 'core',
  title: 'Synchronized fast_lane.ai with wrap-around DRS, cameras, sections & ai_hints validates clean',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'parseAiSpline',
      'parseDrsZonesIni',
      'serializeDrsZonesIni',
      'parseCamerasIni',
      'serializeCamerasIni',
      'parseSectionsIni',
      'serializeSectionsIni',
      'parseAiHintsIni',
      'serializeAiHintsIni',
      'validateTrackBundle',
    ]);

    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const files = asFilesMap(compiled.bundle);

    const aiBytes = files.get('ai/fast_lane.ai');
    assert.ok(core.parseAiSpline(aiBytes));
    assert.equal(fixtures.inspectAiSplineBinary(aiBytes).valid, true);

    const drsText = [
      '[ZONE_0]',
      'DETECTION=0.88',
      'START=0.92',
      'END=0.10',
      '',
    ].join('\n');
    const drsRt = core.serializeDrsZonesIni(core.parseDrsZonesIni(drsText));
    assert.ok(core.parseDrsZonesIni(drsRt), 'Wrap-around DRS must round-trip cleanly');
    writeUtf8(files, 'data/drs_zones.ini', drsRt);

    const camText = [
      '[HEADER]',
      'VERSION=3',
      'CAMERA_COUNT=2',
      'SET_NAME=TV1',
      '',
      '[CAMERA_0]',
      'NAME=MainStraight',
      'POSITION=15,6,0',
      'FORWARD=0,0,1',
      'UP=0,1,0',
      'MIN_FOV=20',
      'MAX_FOV=45',
      'IN_POINT=0.0',
      'OUT_POINT=0.5',
      '',
      '[CAMERA_1]',
      'NAME=BackStraight',
      'POSITION=-90,8,0',
      'FORWARD=0,0,-1',
      'UP=0,1,0',
      'MIN_FOV=20',
      'MAX_FOV=45',
      'IN_POINT=0.5',
      'OUT_POINT=1.0',
      '',
    ].join('\n');
    const camRt = core.serializeCamerasIni(core.parseCamerasIni(camText));
    assert.ok(core.parseCamerasIni(camRt));
    writeUtf8(files, 'data/cameras.ini', camRt);

    const secText = [
      '[SECTION_0]',
      'IN=0.0',
      'OUT=0.45',
      'TEXT=Main Straight',
      '',
      '[SECTION_1]',
      'IN=0.45',
      'OUT=1.0',
      'TEXT=Back Complex',
      '',
    ].join('\n');
    const secRt = core.serializeSectionsIni(core.parseSectionsIni(secText));
    assert.ok(core.parseSectionsIni(secRt));
    writeUtf8(files, 'data/sections.ini', secRt);

    const hintsText = [
      '[HINT_0]',
      'START=0.15',
      'END=0.25',
      'VALUE=0.95',
      '',
      '[BRAKEHINT_0]',
      'START=0.35',
      'END=0.42',
      'VALUE=0.9',
      '',
      '[DANGER_0]',
      'START=0.50',
      'END=0.60',
      'LEFT=0.5',
      'RIGHT=0.5',
      '',
      '[MAXSPEED_0]',
      'START=0.70',
      'END=0.78',
      'VALUE=140',
      '',
    ].join('\n');
    const hintsRt = core.serializeAiHintsIni(core.parseAiHintsIni(hintsText));
    assert.ok(core.parseAiHintsIni(hintsRt));
    writeUtf8(files, 'data/ai_hints.ini', hintsRt);

    const report = core.validateTrackBundle(compiled.bundle, { target: 'vanilla' });
    assert.equal(
      report.valid,
      true,
      `Bundle with wrap-around DRS & auxiliary INIs must validate clean: ${JSON.stringify(report.errors)}`
    );
    assert.equal(report.errors.length, 0);
  },
});

// ============================================================================
// T3-08: Multi-defect bundle resolves all 5 simultaneous errors via auto-fix loop
// ============================================================================
defineTest({
  id: 'T3-08',
  tier: 3,
  features: [1, 9, 12, 13],
  kind: 'core',
  title: 'Multi-defect bundle resolves all 5 simultaneous errors via auto-fix loop and CM ZIP round-trip',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'validateTrackBundle',
      'applyValidationAutoFix',
      'packTrackZip',
      'unpackTrackZip',
      'parseSurfacesIni',
      'parseUiTrackJson',
      'parseAiSpline',
    ]);

    const bundle = fixtures.buildValidTrackBundle({ trackId: 'test_circuit', pitboxes: 4 });
    const files = asFilesMap(bundle);

    // Defect 1: Uppercase trackId (normalizes to lowercase "test_circuit" matching test_circuit.kn5)
    bundle.trackId = 'Test_Circuit';

    // Defects 2 & 3: PIT before ROAD + off-track BLACK_FLAG_TIME=0
    const brokenSurfaces = [
      '[SURFACE_0]',
      'KEY=PIT',
      'FRICTION=0.96',
      'DAMPING=0',
      'WAV=',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0',
      'IS_VALID_TRACK=1',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0',
      'SIN_LENGTH=0',
      'IS_PITLANE=1',
      'VIBRATION_GAIN=0',
      'VIBRATION_LENGTH=0',
      '',
      '[SURFACE_1]',
      'KEY=ROAD',
      'FRICTION=0.98',
      'DAMPING=0',
      'WAV=',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0',
      'IS_VALID_TRACK=1',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0',
      'SIN_LENGTH=0',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0',
      'VIBRATION_LENGTH=0',
      '',
      '[SURFACE_2]',
      'KEY=GRASS',
      'FRICTION=0.6',
      'DAMPING=0.1',
      'WAV=grass.wav',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0.5',
      'IS_VALID_TRACK=0',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0.02',
      'SIN_LENGTH=0.5',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0.2',
      'VIBRATION_LENGTH=0.5',
      '',
    ].join('\n');
    writeUtf8(files, 'data/surfaces.ini', brokenSurfaces);

    // Defect 4: ui_track.json pitboxes=24 exceeding 4 AC_PIT_* dummies
    const uiObj = JSON.parse(readUtf8(files, 'ui/ui_track.json'));
    uiObj.pitboxes = '24';
    writeUtf8(files, 'ui/ui_track.json', JSON.stringify(uiObj, null, 2));

    // Defect 5: fast_lane.ai narrow borders (< 1.5m)
    files.set(
      'ai/fast_lane.ai',
      fixtures.buildAiSpline({
        version: 7,
        pointCount: 320,
        radiusMeters: 80,
        closed: true,
        sideLeft: 0.5,
        sideRight: 0.8,
      })
    );

    const before = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(before.valid, false, 'Multi-defect bundle must fail validation');
    assert.ok(
      before.errors.length + before.warnings.length >= 4,
      `Expected >= 4 validation issues, got ${before.errors.length} errors and ${before.warnings.length} warnings`
    );

    const { bundle: fixed, report: afterFix, applied } = applyAllAutoFixes(core, bundle, { target: 'vanilla' });
    assert.ok(applied.length >= 4, `Expected >= 4 auto-fixes applied, got ${applied.length} (${applied.join(', ')})`);
    assert.equal(afterFix.valid, true, `Auto-fixed bundle must be valid: ${JSON.stringify(afterFix.errors)}`);
    assert.equal(afterFix.errors.length, 0);
    assert.match(fixed.trackId, AC_LIMITS.TRACK_ID_REGEX, `Fixed trackId "${fixed.trackId}" must be lowercase ASCII`);

    const fixedFiles = asFilesMap(fixed);
    const aiBin = fixtures.inspectAiSplineBinary(fixedFiles.get('ai/fast_lane.ai'));
    assert.equal(aiBin.valid, true);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M, `Fixed minSideLeft=${aiBin.minSideLeft}`);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M, `Fixed minSideRight=${aiBin.minSideRight}`);
    assert.ok(core.parseAiSpline(fixedFiles.get('ai/fast_lane.ai')));
    assert.ok(core.parseSurfacesIni(readUtf8(fixedFiles, 'data/surfaces.ini')));

    const fixedUi = core.parseUiTrackJson(readUtf8(fixedFiles, 'ui/ui_track.json'));
    assert.ok(Number(fixedUi.pitboxes) <= 4 && Number(fixedUi.pitboxes) >= 1);

    const zipBytes = core.packTrackZip(fixed);
    const unpacked = core.unpackTrackZip(zipBytes);
    const finalReport = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(finalReport.valid, true, `Unpacked CM ZIP must remain valid: ${JSON.stringify(finalReport.errors)}`);
    assert.equal(finalReport.errors.length, 0);
  },
});

// ============================================================================
// T3-09: Vanilla AC shader material names survive KN5 repack & GLB export for CSP
// ============================================================================
defineTest({
  id: 'T3-09',
  tier: 3,
  features: [3, 5, 10, 11],
  kind: 'core',
  title: 'Vanilla AC shader material names survive KN5 repack & GLB export keeping CSP ext_config bindings valid',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'writeKn5',
      'parseKn5',
      'parseExtConfigIni',
      'serializeExtConfigIni',
      'exportKn5ToGlb',
    ]);

    const texBytes = fixtures.buildDds({ width: 8, height: 8, format: 'DXT1', mipmaps: true });
    const rawKn5 = fixtures.buildKn5({
      version: 5,
      customTextures: [{ type: 1, name: 'shared.dds', data: texBytes }],
      customMaterials: [
        {
          name: 'mat_asphalt',
          shaderName: 'ksPerPixelNM',
          properties: [makeProp('ksAmbient', 0.4), makeProp('ksDiffuse', 0.45)],
          textureMappings: [
            { slotName: 'txDiffuse', txSlot: 0, textureName: 'shared.dds' },
            { slotName: 'txNormal', txSlot: 1, textureName: 'shared.dds' },
          ],
        },
        {
          name: 'mat_kerb',
          shaderName: 'ksPerPixel',
          properties: [makeProp('ksAmbient', 0.4)],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'shared.dds' }],
        },
        {
          name: 'mat_grass',
          shaderName: 'ksGrass',
          alphaTested: 1,
          properties: [makeProp('ksAmbient', 0.4), makeProp('ksAlphaRef', 0.5)],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'shared.dds' }],
        },
      ],
      rootNode: {
        nodeClass: 1,
        name: 'ROOT',
        active: 1,
        transform: makeIdentityTransform(),
        children: [
          makeQuadMeshNode('1ROAD', 0, { xOffset: 0 }),
          makeQuadMeshNode('1KERB', 1, { xOffset: 10 }),
          makeQuadMeshNode('1GRASS', 2, { xOffset: 20 }),
        ],
      },
    });

    const extConfigText = [
      '[GRASS_FX]',
      'GRASS_MATERIALS=mat_grass',
      'OCCLUDING_MATERIALS=mat_asphalt, mat_kerb',
      '',
      '[SHADER_REPLACEMENT_0]',
      'MATERIALS=mat_asphalt',
      'SHADER=ksPerPixelMultiMap',
      '',
    ].join('\n');

    const parsedCsp1 = core.parseExtConfigIni(extConfigText);
    const serializedCsp = core.serializeExtConfigIni(parsedCsp1);
    const parsedCsp2 = core.parseExtConfigIni(serializedCsp);
    assert.ok(parsedCsp2);

    const p1 = core.parseKn5(rawKn5);
    assert.equal(p1.ok, true);
    const repacked = core.writeKn5(p1.scene);
    const p2 = core.parseKn5(repacked);
    assert.equal(p2.ok, true);
    assert.equal(p2.bytesRead, repacked.byteLength);

    const kn5Bin = fixtures.inspectKn5Binary(repacked);
    assert.equal(kn5Bin.valid, true);
    assert.equal(kn5Bin.exactEof, true);

    const kn5MatShaders = new Map(kn5Bin.materials.map((m) => [m.name, m.shaderName]));
    assert.equal(kn5MatShaders.get('mat_asphalt'), 'ksPerPixelNM');
    assert.equal(kn5MatShaders.get('mat_kerb'), 'ksPerPixel');
    assert.equal(kn5MatShaders.get('mat_grass'), 'ksGrass');

    const glbBytes = core.exportKn5ToGlb(p2.scene);
    const glb = fixtures.inspectGlb(glbBytes);
    assert.equal(glb.valid, true, `GLB export invalid: ${glb.error}`);

    const glbMatNames = new Set((glb.gltfJson.materials || []).map((m) => m.name));
    for (const matName of ['mat_asphalt', 'mat_kerb', 'mat_grass']) {
      assert.ok(glbMatNames.has(matName), `GLB must preserve material name "${matName}"`);
      assert.ok(
        serializedCsp.includes(matName),
        `Serialized CSP ext_config.ini must still bind material name "${matName}"`
      );
    }
  },
});
