import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS, VANILLA_AC_SHADERS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const DEC = new TextDecoder('utf-8');

/* ============================================================================
 * Pure Clean-Room Helpers (zero import-time side effects)
 * ========================================================================== */

function assertClose(assert, actual, expected, tol, label) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`
  );
}

function identityMat(tx = 0, ty = 0, tz = 0) {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ];
}

function makeProp(name, valueA = 0, valueB = [0, 0], valueC = [0, 0, 0], valueD = [0, 0, 0, 0]) {
  return { name, valueA, valueB, valueC, valueD };
}

function makeMat(name, shaderName, opts = {}) {
  return {
    name,
    shaderName,
    blendMode: opts.blendMode ?? 0,
    alphaTested: opts.alphaTested ?? 0,
    depthMode: opts.depthMode ?? 0,
    properties: opts.properties ?? [
      makeProp('ksAmbient', 0.4),
      makeProp('ksDiffuse', 0.4),
      makeProp('ksSpecular', 0.1),
      makeProp('ksSpecularEXP', 25.0),
    ],
    textureMappings: opts.textureMappings ?? [
      { slotName: 'txDiffuse', txSlot: 0, textureName: opts.textureName ?? 'asphalt.dds' },
    ],
  };
}

function makeQuadMesh(name, materialId = 0, opts = {}) {
  const w = opts.halfWidth ?? 4.0;
  const l = opts.halfLength ?? 6.0;
  const y = opts.y ?? 0.0;
  const vertices = opts.vertices ?? [
    { pos: [-w, y, -l], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
    { pos: [w, y, -l], normal: [0, 1, 0], uv: [1, 0], tangent: [1, 0, 0] },
    { pos: [-w, y, l], normal: [0, 1, 0], uv: [0, 1], tangent: [1, 0, 0] },
    { pos: [w, y, l], normal: [0, 1, 0], uv: [1, 1], tangent: [1, 0, 0] },
  ];
  const indices = opts.indices ?? [0, 2, 1, 1, 2, 3];
  const radius = Math.hypot(w, l);
  return {
    nodeClass: 2,
    name,
    active: opts.active ?? 1,
    castShadows: opts.castShadows ?? 1,
    isVisible: opts.isVisible ?? 1,
    isTransparent: opts.isTransparent ?? 0,
    vertices,
    indices,
    materialId,
    layer: opts.layer ?? 0,
    lodIn: opts.lodIn ?? 0,
    lodOut: opts.lodOut ?? 0,
    boundingSphereCenter: opts.boundingSphereCenter ?? [0, y, 0],
    boundingSphereRadius: opts.boundingSphereRadius ?? radius,
    isRenderable: opts.isRenderable ?? 1,
    children: opts.children ?? [],
  };
}

function makeRgbaImage(width, height, fillFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fillFn(x, y);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return { width, height, data };
}

/**
 * Clean-room KN5 v5/v6 binary reader following AC's public KN5 format specification.
 * Captures material 40B properties, texture slot mappings, Dummy matrices, SkinnedMesh bones,
 * 44B/76B vertices, uint16 indices, and exact EOF consumption.
 */
function readKn5Details(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;

  const ensure = (n) => {
    if (n < 0 || off + n > u8.byteLength) {
      throw new Error(`KN5 unexpected EOF at offset ${off} needing ${n}B (total=${u8.byteLength})`);
    }
  };
  const readU8 = () => {
    ensure(1);
    return u8[off++];
  };
  const readU16 = () => {
    ensure(2);
    const v = dv.getUint16(off, true);
    off += 2;
    return v;
  };
  const readI32 = () => {
    ensure(4);
    const v = dv.getInt32(off, true);
    off += 4;
    return v;
  };
  const readF32 = () => {
    ensure(4);
    const v = dv.getFloat32(off, true);
    off += 4;
    return v;
  };
  const readStr = () => {
    const len = readI32();
    ensure(len);
    const s = DEC.decode(u8.subarray(off, off + len));
    off += len;
    return s;
  };

  ensure(10);
  const magic = DEC.decode(u8.subarray(0, 6));
  off = 6;
  const version = readI32();
  const v6Unknown = version >= 6 ? readI32() : null;

  const texCount = readI32();
  const textures = [];
  for (let i = 0; i < texCount; i++) {
    const type = readI32();
    const name = readStr();
    const dataLen = readI32();
    ensure(dataLen);
    const data = u8.slice(off, off + dataLen);
    off += dataLen;
    textures.push({ type, name, data });
  }

  const matCount = readI32();
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const name = readStr();
    const shaderName = readStr();
    const blendMode = readU8();
    const alphaTested = readU8();
    const depthMode = readI32();

    const propCount = readI32();
    const properties = [];
    for (let p = 0; p < propCount; p++) {
      const propName = readStr();
      const valueA = readF32();
      const valueB = [readF32(), readF32()];
      const valueC = [readF32(), readF32(), readF32()];
      const valueD = [readF32(), readF32(), readF32(), readF32()];
      properties.push({ name: propName, valueA, valueB, valueC, valueD });
    }

    const mapCount = readI32();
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

  const flatNodes = [];
  function readNode(parentName) {
    const nodeClass = readI32();
    const name = readStr();
    const childrenCount = readI32();
    const active = readU8();

    const node = { nodeClass, name, active, parentName, children: [] };

    if (nodeClass === 1) {
      const transform = [];
      for (let i = 0; i < 16; i++) transform.push(readF32());
      node.transform = transform;
    } else if (nodeClass === 2 || nodeClass === 3) {
      node.castShadows = readU8();
      node.isVisible = readU8();
      node.isTransparent = readU8();

      if (nodeClass === 3) {
        const boneCount = readI32();
        const bones = [];
        for (let b = 0; b < boneCount; b++) {
          const boneName = readStr();
          const matrix = [];
          for (let k = 0; k < 16; k++) matrix.push(readF32());
          bones.push({ name: boneName, matrix });
        }
        node.bones = bones;
      }

      const vertexCount = readI32();
      const vertices = [];
      for (let v = 0; v < vertexCount; v++) {
        const vert = {
          pos: [readF32(), readF32(), readF32()],
          normal: [readF32(), readF32(), readF32()],
          uv: [readF32(), readF32()],
          tangent: [readF32(), readF32(), readF32()],
        };
        if (nodeClass === 3) {
          vert.weights = [readF32(), readF32(), readF32(), readF32()];
          vert.boneIndices = [readF32(), readF32(), readF32(), readF32()];
        }
        vertices.push(vert);
      }
      node.vertices = vertices;

      const indexCount = readI32();
      const indices = new Uint16Array(indexCount);
      for (let idx = 0; idx < indexCount; idx++) indices[idx] = readU16();
      node.indices = indices;

      node.materialId = readI32();
      node.layer = readI32();
      node.lodIn = readF32();
      node.lodOut = readF32();
      if (nodeClass === 2) {
        // Static Mesh (nodeClass === 2) has a 33-byte trailer (+17B boundingSphere + isRenderable).
        node.boundingSphereCenter = [readF32(), readF32(), readF32()];
        node.boundingSphereRadius = readF32();
        node.isRenderable = readU8();
      } else {
        // SkinnedMesh (nodeClass === 3) uses a 16-byte trailer ONLY (omits 17B boundingSphere + isRenderable on the wire).
        node.boundingSphereCenter = undefined;
        node.boundingSphereRadius = undefined;
        node.isRenderable = 1;
      }
    } else {
      throw new Error(`Unknown KN5 nodeClass=${nodeClass}`);
    }

    flatNodes.push(node);
    for (let c = 0; c < childrenCount; c++) {
      node.children.push(readNode(name));
    }
    return node;
  }

  const root = readNode(null);
  return {
    magic,
    version,
    v6Unknown,
    textures,
    materials,
    root,
    flatNodes,
    bytesRead: off,
    exactEof: off === u8.byteLength,
  };
}

function extractGlbImageBytes(glbInfo, index) {
  const img = glbInfo.gltfJson?.images?.[index];
  if (!img) return null;
  if (typeof img.bufferView === 'number') {
    const bv = glbInfo.gltfJson.bufferViews?.[img.bufferView];
    if (!bv || !glbInfo.binData) return null;
    const offset = bv.byteOffset ?? 0;
    return glbInfo.binData.slice(offset, offset + bv.byteLength);
  }
  if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
    const comma = img.uri.indexOf(',');
    if (comma < 0) return null;
    return new Uint8Array(Buffer.from(img.uri.slice(comma + 1), 'base64'));
  }
  return null;
}

function readGlbIndices(glbInfo, accessorIndex) {
  const acc = glbInfo.gltfJson?.accessors?.[accessorIndex];
  if (!acc || typeof acc.bufferView !== 'number') return null;
  const bv = glbInfo.gltfJson.bufferViews?.[acc.bufferView];
  if (!bv || !glbInfo.binData) return null;
  const bin = glbInfo.binData;
  const byteOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset + byteOffset, bin.byteLength - byteOffset);
  const out = new Array(acc.count);
  if (acc.componentType === 5121) {
    for (let i = 0; i < acc.count; i++) out[i] = dv.getUint8(i);
  } else if (acc.componentType === 5123) {
    for (let i = 0; i < acc.count; i++) out[i] = dv.getUint16(i * 2, true);
  } else if (acc.componentType === 5125) {
    for (let i = 0; i < acc.count; i++) out[i] = dv.getUint32(i * 4, true);
  } else {
    throw new Error(`Unsupported GLB index componentType=${acc.componentType}`);
  }
  return out;
}

/* ============================================================================
 * Feature 03 — KN5 Binary v5/v6 Reader & v5 Writer (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F03-01',
  tier: 1,
  features: [3],
  kind: 'core',
  title: 'KN5 v5 write & parse round-trip from compiled Club Circuit with exact EOF',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'writeKn5', 'parseKn5']);
    const project = core.createStarterTemplate('club_circuit');
    const compiled = core.compileTrackProject(project);
    assert.ok(compiled && compiled.mainScene, 'compileTrackProject must return mainScene');

    const bytes = core.writeKn5(compiled.mainScene);
    assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 20, 'writeKn5 must return non-empty Uint8Array');

    const magic = DEC.decode(bytes.subarray(0, 6));
    assert.equal(magic, AC_LIMITS.KN5_MAGIC, 'KN5 header magic must be sc6969');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(dv.getInt32(6, true), 5, 'writeKn5 must emit version 5');

    const binInfo = fixtures.inspectKn5Binary(bytes);
    assert.equal(binInfo.valid, true, `inspectKn5Binary failed: ${binInfo.error ?? ''}`);
    assert.equal(binInfo.version, 5);
    assert.equal(binInfo.exactEof, true);
    assert.equal(binInfo.bytesRead, bytes.byteLength);
    assert.ok(binInfo.textureCount > 0, 'compiled Club Circuit KN5 must contain textures');
    assert.ok(binInfo.materialCount > 0, 'compiled Club Circuit KN5 must contain materials');
    assert.ok(binInfo.nodes.length > 0, 'compiled Club Circuit KN5 must contain scene nodes');

    const parsed = core.parseKn5(bytes);
    assert.equal(parsed.ok, true, `parseKn5 failed: ${parsed.error ?? ''}`);
    assert.equal(parsed.bytesRead, bytes.byteLength);
    assert.ok(parsed.scene != null, 'parseKn5 must return scene');
  },
});

defineTest({
  id: 'T1-F03-02',
  tier: 1,
  features: [3],
  kind: 'core',
  title: 'KN5 v6 binary reader parses extra int32 header to exact EOF and preserves counts',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    const v6Bytes = fixtures.buildKn5({ version: 6, layout: 'minimal' });
    const srcInfo = fixtures.inspectKn5Binary(v6Bytes);
    assert.equal(srcInfo.valid, true);
    assert.equal(srcInfo.version, 6);
    assert.equal(srcInfo.v6Unknown, 0);

    const parsed = core.parseKn5(v6Bytes);
    assert.equal(parsed.ok, true, `parseKn5(v6) failed: ${parsed.error ?? ''}`);
    assert.equal(parsed.bytesRead, v6Bytes.byteLength);

    const v5Bytes = core.writeKn5(parsed.scene);
    const outInfo = fixtures.inspectKn5Binary(v5Bytes);
    assert.equal(outInfo.valid, true, `writeKn5 output invalid: ${outInfo.error ?? ''}`);
    assert.equal(outInfo.version, 5);
    assert.equal(outInfo.exactEof, true);
    assert.equal(outInfo.textureCount, srcInfo.textureCount);
    assert.equal(outInfo.materialCount, srcInfo.materialCount);

    const srcMeshCount = srcInfo.nodes.filter((n) => n.nodeClass === 2 || n.nodeClass === 3).length;
    const outMeshCount = outInfo.nodes.filter((n) => n.nodeClass === 2 || n.nodeClass === 3).length;
    assert.equal(outMeshCount, srcMeshCount);

    for (const expectedName of [
      'ROOT',
      '1ROAD',
      'AC_PIT_0',
      'AC_START_0',
      'AC_HOTLAP_START_0',
      'AC_TIME_0_L',
      'AC_TIME_0_R',
    ]) {
      assert.ok(
        outInfo.nodeNames.includes(expectedName),
        `Expected node "${expectedName}" in round-tripped v5 KN5`
      );
    }
  },
});

defineTest({
  id: 'T1-F03-03',
  tier: 1,
  features: [3],
  kind: 'core',
  title: 'KN5 nested Dummy hierarchy, transform translation, and Mesh 44B metadata round-trip',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    const bridgeMesh = makeQuadMesh('VIS_BRIDGE_01', 0, {
      castShadows: 1,
      isVisible: 1,
      isRenderable: 1,
      layer: 2,
      lodIn: 5,
      lodOut: 250,
    });
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(0, 0, 0),
      children: [
        {
          nodeClass: 1,
          name: 'SECTOR_GROUP',
          active: 1,
          transform: identityMat(12.5, 3.25, -48.75),
          children: [bridgeMesh],
        },
        {
          nodeClass: 1,
          name: 'AC_PIT_0',
          active: 1,
          transform: identityMat(-4.0, 0.5, 10.0),
          children: [],
        },
      ],
    };

    const seedBytes = fixtures.buildKn5({ version: 5, rootNode });
    const parsed1 = core.parseKn5(seedBytes);
    assert.equal(parsed1.ok, true);
    const outBytes = core.writeKn5(parsed1.scene);
    const parsed2 = core.parseKn5(outBytes);
    assert.equal(parsed2.ok, true);
    assert.equal(parsed2.bytesRead, outBytes.byteLength);

    const details = readKn5Details(outBytes);
    assert.equal(details.exactEof, true);
    assert.equal(details.root.name, 'ROOT');

    const sector = details.flatNodes.find((n) => n.name === 'SECTOR_GROUP');
    const bridge = details.flatNodes.find((n) => n.name === 'VIS_BRIDGE_01');
    const pit0 = details.flatNodes.find((n) => n.name === 'AC_PIT_0');
    assert.ok(sector && bridge && pit0, 'All hierarchy nodes must survive round-trip');
    assert.equal(sector.parentName, 'ROOT');
    assert.equal(bridge.parentName, 'SECTOR_GROUP');
    assert.equal(pit0.parentName, 'ROOT');

    assertClose(assert, sector.transform[12], 12.5, 1e-5, 'SECTOR_GROUP.tx');
    assertClose(assert, sector.transform[13], 3.25, 1e-5, 'SECTOR_GROUP.ty');
    assertClose(assert, sector.transform[14], -48.75, 1e-5, 'SECTOR_GROUP.tz');

    assert.equal(bridge.castShadows, 1);
    assert.equal(bridge.isVisible, 1);
    assert.equal(bridge.isRenderable, 1);
    assert.equal(bridge.layer, 2);
    assertClose(assert, bridge.lodIn, 5, 1e-5, 'VIS_BRIDGE_01.lodIn');
    assertClose(assert, bridge.lodOut, 250, 1e-5, 'VIS_BRIDGE_01.lodOut');
    assert.equal(bridge.vertices.length, 4);
    assert.equal(bridge.indices.length, 6);

    for (let i = 0; i < 4; i++) {
      for (let k = 0; k < 3; k++) {
        assertClose(assert, bridge.vertices[i].pos[k], bridgeMesh.vertices[i].pos[k], 1e-5, `v[${i}].pos[${k}]`);
        assertClose(assert, bridge.vertices[i].normal[k], bridgeMesh.vertices[i].normal[k], 1e-5, `v[${i}].normal[${k}]`);
      }
      for (let k = 0; k < 2; k++) {
        assertClose(assert, bridge.vertices[i].uv[k], bridgeMesh.vertices[i].uv[k], 1e-5, `v[${i}].uv[${k}]`);
      }
    }
    assert.deepEqual([...bridge.indices], bridgeMesh.indices);
  },
});

defineTest({
  id: 'T1-F03-04',
  tier: 1,
  features: [3],
  kind: 'core',
  title: 'KN5 multi-texture pool (DDS & PNG) and 40B material properties and slots round-trip',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    const ddsDiffuse = fixtures.buildDds({ width: 4, height: 4, format: 'DXT1', mipmaps: true, color: [80, 82, 85, 255] });
    const ddsNormal = fixtures.buildDds({ width: 4, height: 4, format: 'DXT5', mipmaps: true, color: [128, 128, 255, 255] });
    const pngMaps = fixtures.buildPng({ width: 4, height: 4, color: [200, 100, 50, 255] });

    const customTextures = [
      { type: 1, name: 'asphalt_d.dds', data: ddsDiffuse },
      { type: 1, name: 'asphalt_nm.dds', data: ddsNormal },
      { type: 1, name: 'detail_maps.png', data: pngMaps },
    ];
    const customMaterials = [
      makeMat('mat_road', 'ksPerPixelMultiMap', {
        properties: [
          makeProp('ksAmbient', 0.35, [1.25, -2.5], [0.1, 0.2, 0.3], [0.4, 0.5, 0.6, 0.7]),
          makeProp('ksDiffuse', 0.55, [0.5, 0.75], [0.9, 0.8, 0.7], [1.0, 2.0, 3.0, 4.0]),
        ],
        textureMappings: [
          { slotName: 'txDiffuse', txSlot: 0, textureName: 'asphalt_d.dds' },
          { slotName: 'txNormal', txSlot: 1, textureName: 'asphalt_nm.dds' },
          { slotName: 'txMaps', txSlot: 2, textureName: 'detail_maps.png' },
        ],
      }),
      makeMat('mat_sign', 'ksPerPixel', {
        properties: [makeProp('ksAmbient', 0.6)],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'detail_maps.png' }],
      }),
    ];

    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [makeQuadMesh('VIS_ROAD_0', 0), makeQuadMesh('VIS_SIGN_0', 1)],
    };

    const seedBytes = fixtures.buildKn5({ version: 5, customTextures, customMaterials, rootNode });
    const parsed = core.parseKn5(seedBytes);
    assert.equal(parsed.ok, true);
    const outBytes = core.writeKn5(parsed.scene);
    const details = readKn5Details(outBytes);
    assert.equal(details.exactEof, true);

    assert.equal(details.textures.length, 3);
    for (let i = 0; i < 3; i++) {
      assert.equal(details.textures[i].type, 1);
      assert.equal(details.textures[i].name, customTextures[i].name);
      assert.equal(
        Buffer.compare(Buffer.from(details.textures[i].data), Buffer.from(customTextures[i].data)),
        0,
        `Texture "${customTextures[i].name}" bytes must round-trip bit-exact`
      );
    }

    assert.equal(details.materials.length, 2);
    const roadMat = details.materials.find((m) => m.name === 'mat_road');
    const signMat = details.materials.find((m) => m.name === 'mat_sign');
    assert.ok(roadMat && signMat);

    const pAmb = roadMat.properties.find((p) => p.name === 'ksAmbient');
    assert.ok(pAmb, 'ksAmbient property must survive round-trip');
    assertClose(assert, pAmb.valueA, 0.35, 1e-5, 'valueA');
    assertClose(assert, pAmb.valueB[0], 1.25, 1e-5, 'valueB[0]');
    assertClose(assert, pAmb.valueB[1], -2.5, 1e-5, 'valueB[1]');
    assertClose(assert, pAmb.valueC[0], 0.1, 1e-5, 'valueC[0]');
    assertClose(assert, pAmb.valueC[1], 0.2, 1e-5, 'valueC[1]');
    assertClose(assert, pAmb.valueC[2], 0.3, 1e-5, 'valueC[2]');
    assertClose(assert, pAmb.valueD[0], 0.4, 1e-5, 'valueD[0]');
    assertClose(assert, pAmb.valueD[1], 0.5, 1e-5, 'valueD[1]');
    assertClose(assert, pAmb.valueD[2], 0.6, 1e-5, 'valueD[2]');
    assertClose(assert, pAmb.valueD[3], 0.7, 1e-5, 'valueD[3]');

    assert.deepEqual(roadMat.textureMappings, customMaterials[0].textureMappings);
    assert.deepEqual(signMat.textureMappings, customMaterials[1].textureMappings);
  },
});

defineTest({
  id: 'T1-F03-05',
  tier: 1,
  features: [3],
  kind: 'core',
  title: 'KN5 SkinnedMesh (nodeClass 3) bones and 76B vertices round-trip with exact EOF',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    const boneRootMat = identityMat(0, 0, 0);
    const boneTipMat = identityMat(0, 3.5, 0.25);
    const skinnedMesh = {
      nodeClass: 3,
      name: 'SKINNED_BANNER',
      active: 1,
      castShadows: 0,
      isVisible: 1,
      isTransparent: 0,
      bones: [
        { name: 'BONE_ROOT', matrix: boneRootMat },
        { name: 'BONE_TIP', matrix: boneTipMat },
      ],
      vertices: [
        { pos: [0, 0, 0], normal: [0, 0, 1], uv: [0, 0], tangent: [1, 0, 0], weights: [1.0, 0.0, 0.0, 0.0], boneIndices: [0, 0, 0, 0] },
        { pos: [2, 0, 0], normal: [0, 0, 1], uv: [1, 0], tangent: [1, 0, 0], weights: [0.75, 0.25, 0.0, 0.0], boneIndices: [0, 1, 0, 0] },
        { pos: [1, 3, 0], normal: [0, 0, 1], uv: [0.5, 1], tangent: [1, 0, 0], weights: [0.25, 0.75, 0.0, 0.0], boneIndices: [0, 1, 0, 0] },
      ],
      indices: [0, 1, 2],
      materialId: 0,
      layer: 0,
      lodIn: 0,
      lodOut: 0,
      // SkinnedMesh (nodeClass === 3) uses a 16-byte trailer ONLY (no 17B boundingSphere + isRenderable on the wire).
      children: [],
    };
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [skinnedMesh],
    };

    const seedBytes = fixtures.buildKn5({ version: 5, rootNode });
    const seedBinInfo = fixtures.inspectKn5Binary(seedBytes);
    assert.equal(seedBinInfo.valid, true, `Seed SkinnedMesh fixture invalid: ${seedBinInfo.error ?? ''}`);
    assert.equal(seedBinInfo.exactEof, true);

    const parsed1 = core.parseKn5(seedBytes);
    assert.equal(parsed1.ok, true, `parseKn5(SkinnedMesh) failed: ${parsed1.error ?? ''}`);
    assert.equal(parsed1.bytesRead, seedBytes.byteLength);
    const outBytes = core.writeKn5(parsed1.scene);
    assert.equal(
      outBytes.byteLength,
      seedBytes.byteLength,
      `SkinnedMesh round-trip byte length drifted (expected ${seedBytes.byteLength}B with 16B trailer, got ${outBytes.byteLength}B)`
    );

    const binInfo = fixtures.inspectKn5Binary(outBytes);
    assert.equal(binInfo.valid, true, `Written SkinnedMesh binary invalid: ${binInfo.error ?? ''}`);
    assert.equal(binInfo.exactEof, true);
    assert.equal(binInfo.bytesRead, outBytes.byteLength);
    const binBanner = binInfo.nodes.find((n) => n.name === 'SKINNED_BANNER');
    assert.ok(binBanner, 'SKINNED_BANNER missing from inspectKn5Binary output');
    assert.equal(binBanner.nodeClass, 3);
    assert.equal(binBanner.boneCount, 2);
    assert.equal(binBanner.boundingSphereCenter, undefined, 'SkinnedMesh must not emit Mesh boundingSphereCenter');
    assert.equal(binBanner.boundingSphereRadius, undefined, 'SkinnedMesh must not emit Mesh boundingSphereRadius');
    assert.equal(binBanner.isRenderable, true, 'SkinnedMesh isRenderable must be implicitly true');

    const parsed2 = core.parseKn5(outBytes);
    assert.equal(parsed2.ok, true);
    assert.equal(parsed2.bytesRead, outBytes.byteLength);

    const details = readKn5Details(outBytes);
    assert.equal(details.exactEof, true);
    assert.equal(details.bytesRead, outBytes.byteLength);
    const outBanner = details.flatNodes.find((n) => n.name === 'SKINNED_BANNER');
    assert.ok(outBanner, 'SKINNED_BANNER must exist after round-trip');
    assert.equal(outBanner.nodeClass, 3);
    assert.equal(outBanner.boundingSphereCenter, undefined);
    assert.equal(outBanner.boundingSphereRadius, undefined);
    assert.equal(outBanner.bones.length, 2);
    assert.equal(outBanner.bones[0].name, 'BONE_ROOT');
    assert.equal(outBanner.bones[1].name, 'BONE_TIP');
    for (let k = 0; k < 16; k++) {
      assertClose(assert, outBanner.bones[0].matrix[k], boneRootMat[k], 1e-5, `BONE_ROOT.m[${k}]`);
      assertClose(assert, outBanner.bones[1].matrix[k], boneTipMat[k], 1e-5, `BONE_TIP.m[${k}]`);
    }
    assert.equal(outBanner.vertices.length, 3);
    assertClose(assert, outBanner.vertices[1].weights[0], 0.75, 1e-5, 'v1.weights[0]');
    assertClose(assert, outBanner.vertices[1].weights[1], 0.25, 1e-5, 'v1.weights[1]');
    assertClose(assert, outBanner.vertices[1].boneIndices[0], 0, 1e-5, 'v1.boneIndices[0]');
    assertClose(assert, outBanner.vertices[1].boneIndices[1], 1, 1e-5, 'v1.boneIndices[1]');
    assertClose(assert, outBanner.vertices[2].weights[0], 0.25, 1e-5, 'v2.weights[0]');
    assertClose(assert, outBanner.vertices[2].weights[1], 0.75, 1e-5, 'v2.weights[1]');
  },
});

defineTest({
  id: 'T1-F03-06',
  tier: 1,
  features: [3],
  kind: 'core',
  title: 'sanitizeKn5Scene and writeKn5 recompute stale zero boundingSphereRadius tightly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'sanitizeKn5Scene', 'writeKn5']);
    const seedBytes = fixtures.buildKn5({ version: 5, layout: 'minimal', boundingRadiusOverride: 0 });
    const seedInfo = fixtures.inspectKn5Binary(seedBytes);
    const seedRoad = seedInfo.nodes.find((n) => n.name === '1ROAD');
    assert.ok(seedRoad, 'Fixture must contain 1ROAD');
    assert.equal(seedRoad.boundingSphereRadius, 0, 'Fixture input must have stale zero boundingSphereRadius');

    const parsed = core.parseKn5(seedBytes);
    assert.equal(parsed.ok, true);
    const sanitized = core.sanitizeKn5Scene(parsed.scene);
    assert.ok(sanitized && sanitized.scene, 'sanitizeKn5Scene must return { scene, warnings }');
    assert.ok(Array.isArray(sanitized.warnings), 'sanitizeKn5Scene.warnings must be an array');

    const outBytes = core.writeKn5(sanitized.scene);
    assert.equal(core.parseKn5(outBytes).ok, true);
    const details = readKn5Details(outBytes);
    assert.equal(details.exactEof, true);

    const outRoad = details.flatNodes.find((n) => n.name === '1ROAD');
    assert.ok(outRoad, '1ROAD must exist after sanitize & write');
    const [cx, cy, cz] = outRoad.boundingSphereCenter;
    const r = outRoad.boundingSphereRadius;
    // Minimal 1ROAD spans x in [-5, 5], y=0, z in [-12, 12] -> AABB enclosing radius = 13.0 m (Ritter ~14.93 m)
    assert.ok(r >= 13.0 - 1e-3 && r <= 16.0, `Expected tight enclosing radius in [13, 16], got ${r}`);

    for (const v of outRoad.vertices) {
      const dist = Math.hypot(v.pos[0] - cx, v.pos[1] - cy, v.pos[2] - cz);
      assert.ok(dist <= r + 1e-3, `Vertex dist ${dist} exceeds recomputed boundingSphereRadius ${r}`);
    }
  },
});

/* ============================================================================
 * Feature 04 — DX9 DDS Decoder & Mipmapped DDS/PNG Encoder (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F04-01',
  tier: 1,
  features: [4],
  kind: 'core',
  title: 'DX9 DXT1 mipmapped DDS encode & decode preserves header, mip chain, and RGB fidelity',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodeDds', 'decodeDds']);
    // 8x8 solid-color tiles aligned to 4x4 BC1 blocks for deterministic quantization accuracy.
    const palette = [
      [200, 40, 40, 255],
      [40, 180, 50, 255],
      [45, 75, 210, 255],
      [220, 200, 60, 255],
    ];
    const src = makeRgbaImage(64, 64, (x, y) => {
      const tile = ((x >> 3) + (y >> 3)) & 3;
      return palette[tile];
    });

    const dds = core.encodeDds(src, { format: 'DXT1', mipmaps: true });
    assert.ok(dds instanceof Uint8Array && dds.byteLength > 128);
    assert.equal(DEC.decode(dds.subarray(0, 4)), 'DDS ');
    const dv = new DataView(dds.buffer, dds.byteOffset, dds.byteLength);
    assert.equal(dv.getUint32(4, true), 124);
    assert.equal(DEC.decode(dds.subarray(0, 128)).includes('DX10'), false, 'DX9 DDS must not contain DX10 header');

    const info = fixtures.inspectDds(dds);
    assert.equal(info.valid, true, `inspectDds failed: ${info.error ?? ''}`);
    assert.equal(info.fourCC, 'DXT1');
    assert.equal(info.isDx10, false);
    assert.equal(info.mipCount, 7);
    assert.equal(info.exactSize, true);

    const decoded = core.decodeDds(dds);
    assert.equal(decoded.width, 64);
    assert.equal(decoded.height, 64);
    assert.equal(decoded.format, 'DXT1');
    assert.equal(decoded.mipCount, 7);

    let errR = 0, errG = 0, errB = 0;
    const nPx = 64 * 64;
    for (let i = 0; i < nPx * 4; i += 4) {
      errR += Math.abs(decoded.data[i] - src.data[i]);
      errG += Math.abs(decoded.data[i + 1] - src.data[i + 1]);
      errB += Math.abs(decoded.data[i + 2] - src.data[i + 2]);
    }
    assert.ok(errR / nPx < 12, `Mean R error ${errR / nPx} >= 12`);
    assert.ok(errG / nPx < 12, `Mean G error ${errG / nPx} >= 12`);
    assert.ok(errB / nPx < 12, `Mean B error ${errB / nPx} >= 12`);
  },
});

defineTest({
  id: 'T1-F04-02',
  tier: 1,
  features: [4],
  kind: 'core',
  title: 'DX9 DXT5 mipmapped DDS encode & decode preserves transparent, mid, and opaque alpha',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodeDds', 'decodeDds']);
    // 4px-aligned alpha bands: rows 0..19 -> 0, rows 20..43 -> 128, rows 44..63 -> 255
    const src = makeRgbaImage(64, 64, (x, y) => {
      const a = y < 20 ? 0 : y < 44 ? 128 : 255;
      return [140, 160, 180, a];
    });

    const dds = core.encodeDds(src, { format: 'DXT5', mipmaps: true });
    const info = fixtures.inspectDds(dds);
    assert.equal(info.valid, true, `inspectDds failed: ${info.error ?? ''}`);
    assert.equal(info.fourCC, 'DXT5');
    assert.equal(info.isDx10, false);
    assert.equal(info.mipCount, 7);
    assert.equal(info.exactSize, true);

    const decoded = core.decodeDds(dds);
    assert.equal(decoded.width, 64);
    assert.equal(decoded.height, 64);
    assert.equal(decoded.format, 'DXT5');

    const meanAlpha = (yStart, yEnd) => {
      let sum = 0;
      let count = 0;
      for (let y = yStart; y <= yEnd; y++) {
        for (let x = 0; x < 64; x++) {
          sum += decoded.data[(y * 64 + x) * 4 + 3];
          count++;
        }
      }
      return sum / count;
    };

    const a0 = meanAlpha(4, 15);
    const a1 = meanAlpha(24, 39);
    const a2 = meanAlpha(48, 59);
    assert.ok(a0 <= 8, `Transparent band mean alpha expected <= 8, got ${a0}`);
    assert.ok(a1 >= 113 && a1 <= 143, `Mid alpha band expected in [113, 143], got ${a1}`);
    assert.ok(a2 >= 247, `Opaque band mean alpha expected >= 247, got ${a2}`);
  },
});

defineTest({
  id: 'T1-F04-03',
  tier: 1,
  features: [4],
  kind: 'core',
  title: 'DX9 uncompressed RGBA mipmapped DDS encode & decode round-trips bit-exact',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodeDds', 'decodeDds']);
    const src = makeRgbaImage(32, 32, (x, y) => [
      (x * 7 + 13) & 0xff,
      (y * 11 + 29) & 0xff,
      ((x ^ y) * 5 + 41) & 0xff,
      (x * 3 + y * 5) & 0xff,
    ]);

    const dds = core.encodeDds(src, { format: 'RGBA', mipmaps: true });
    const info = fixtures.inspectDds(dds);
    assert.equal(info.valid, true, `inspectDds failed: ${info.error ?? ''}`);
    assert.equal(info.isDx10, false);
    assert.equal(info.fourCC, null);
    assert.equal(info.mipCount, 6);
    assert.equal(info.exactSize, true);

    const decoded = core.decodeDds(dds);
    assert.equal(decoded.width, 32);
    assert.equal(decoded.height, 32);
    assert.equal(decoded.mipCount, 6);
    assert.equal(decoded.data.byteLength, src.data.byteLength);
    for (let i = 0; i < src.data.length; i++) {
      assert.equal(decoded.data[i], src.data[i], `Byte mismatch at index ${i}`);
    }
  },
});

defineTest({
  id: 'T1-F04-04',
  tier: 1,
  features: [4],
  kind: 'core',
  title: 'DX9 DDS decoder handles synthetic DXT3 (BC2) and BGRA (A8R8G8B8) with channel unswizzle',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['decodeDds']);

    const dxt3Bytes = fixtures.buildDds({
      width: 8,
      height: 8,
      format: 'DXT3',
      mipmaps: true,
      color: [220, 60, 40, 136],
    });
    const dec3 = core.decodeDds(dxt3Bytes);
    assert.equal(dec3.width, 8);
    assert.equal(dec3.height, 8);
    assert.equal(dec3.format, 'DXT3');
    assert.equal(dec3.mipCount, 4);
    assertClose(assert, dec3.data[0], 220, 12, 'DXT3 R');
    assertClose(assert, dec3.data[1], 60, 12, 'DXT3 G');
    assertClose(assert, dec3.data[2], 40, 12, 'DXT3 B');
    assertClose(assert, dec3.data[3], 136, 18, 'DXT3 A');

    const bgraBytes = fixtures.buildDds({
      width: 8,
      height: 8,
      format: 'BGRA',
      mipmaps: true,
      color: [210, 80, 30, 190],
    });
    const decBgra = core.decodeDds(bgraBytes);
    assert.equal(decBgra.width, 8);
    assert.equal(decBgra.height, 8);
    assert.ok(decBgra.format === 'BGRA' || decBgra.format === 'RGBA', `Unexpected format: ${decBgra.format}`);
    assert.equal(decBgra.mipCount, 4);
    assert.deepEqual(
      [decBgra.data[0], decBgra.data[1], decBgra.data[2], decBgra.data[3]],
      [210, 80, 30, 190],
      'BGRA decoder must unswizzle R and B channels cleanly'
    );
  },
});

defineTest({
  id: 'T1-F04-05',
  tier: 1,
  features: [4],
  kind: 'core',
  title: 'PNG encode & decode round-trips non-square NPOT RGBA image with alpha bit-exact',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodePng', 'decodePng']);
    const alphas = [0, 85, 170, 255];
    const src = makeRgbaImage(48, 32, (x, y) => [
      (x * 5 + y) & 0xff,
      (y * 7 + 19) & 0xff,
      (x * 3 + y * 9) & 0xff,
      alphas[(x + y) & 3],
    ]);

    const png = core.encodePng(src);
    assert.ok(png instanceof Uint8Array && png.byteLength > 33);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const info = fixtures.inspectPng(png);
    assert.equal(info.valid, true, `inspectPng failed: ${info.error ?? ''}`);
    assert.equal(info.width, 48);
    assert.equal(info.height, 32);
    assert.ok(info.chunkTypes.includes('IHDR') && info.chunkTypes.includes('IDAT') && info.chunkTypes.includes('IEND'));
    assert.equal(Buffer.compare(Buffer.from(info.rgba), Buffer.from(src.data)), 0, 'inspectPng RGBA must be bit-exact');

    const decoded = core.decodePng(png);
    assert.equal(decoded.width, 48);
    assert.equal(decoded.height, 32);
    assert.equal(Buffer.compare(Buffer.from(decoded.data), Buffer.from(src.data)), 0, 'decodePng RGBA must be bit-exact');
  },
});

/* ============================================================================
 * Feature 05 — Vanilla AC Shaders Support (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F05-01',
  tier: 1,
  features: [5],
  kind: 'core',
  title: 'Vanilla shaders ksPerPixel and ksPerPixelNM preserve opaque flags, uniforms, and slots',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    assert.ok(VANILLA_AC_SHADERS.includes('ksPerPixel'));
    assert.ok(VANILLA_AC_SHADERS.includes('ksPerPixelNM'));

    const texD = fixtures.buildDds({ width: 4, height: 4, format: 'DXT1', color: [90, 90, 95, 255] });
    const texN = fixtures.buildDds({ width: 4, height: 4, format: 'DXT5', color: [128, 128, 255, 255] });
    const customTextures = [
      { type: 1, name: 'road_d.dds', data: texD },
      { type: 1, name: 'road_nm.dds', data: texN },
    ];
    const customMaterials = [
      makeMat('m_basic', 'ksPerPixel', {
        blendMode: 0,
        alphaTested: 0,
        properties: [
          makeProp('ksAmbient', 0.32),
          makeProp('ksDiffuse', 0.48),
          makeProp('ksSpecular', 0.12),
          makeProp('ksSpecularEXP', 30.0),
        ],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'road_d.dds' }],
      }),
      makeMat('m_nm', 'ksPerPixelNM', {
        blendMode: 0,
        alphaTested: 0,
        properties: [
          makeProp('ksAmbient', 0.4),
          makeProp('ksDiffuse', 0.5),
          makeProp('ksSpecular', 0.2),
          makeProp('ksSpecularEXP', 45.0),
        ],
        textureMappings: [
          { slotName: 'txDiffuse', txSlot: 0, textureName: 'road_d.dds' },
          { slotName: 'txNormal', txSlot: 1, textureName: 'road_nm.dds' },
        ],
      }),
    ];
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [makeQuadMesh('MESH_A', 0), makeQuadMesh('MESH_B', 1)],
    };

    const seed = fixtures.buildKn5({ version: 5, customTextures, customMaterials, rootNode });
    const out = core.writeKn5(core.parseKn5(seed).scene);
    assert.equal(core.parseKn5(out).ok, true);
    const details = readKn5Details(out);

    const mBasic = details.materials.find((m) => m.name === 'm_basic');
    const mNm = details.materials.find((m) => m.name === 'm_nm');
    assert.ok(mBasic && mNm);
    assert.equal(mBasic.shaderName, 'ksPerPixel');
    assert.equal(mBasic.blendMode, 0);
    assert.equal(mBasic.alphaTested, 0);
    assert.deepEqual(mBasic.textureMappings, customMaterials[0].textureMappings);
    assertClose(assert, mBasic.properties.find((p) => p.name === 'ksSpecularEXP').valueA, 30.0, 1e-5, 'm_basic.ksSpecularEXP');

    assert.equal(mNm.shaderName, 'ksPerPixelNM');
    assert.equal(mNm.blendMode, 0);
    assert.equal(mNm.alphaTested, 0);
    assert.deepEqual(mNm.textureMappings, customMaterials[1].textureMappings);
    assertClose(assert, mNm.properties.find((p) => p.name === 'ksSpecular').valueA, 0.2, 1e-5, 'm_nm.ksSpecular');
  },
});

defineTest({
  id: 'T1-F05-02',
  tier: 1,
  features: [5],
  kind: 'core',
  title: 'Alpha-cutout shaders ksPerPixelAT, ksTree, and ksGrass preserve alphaTested and ksAlphaRef',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    const shaders = ['ksPerPixelAT', 'ksTree', 'ksGrass'];
    for (const s of shaders) assert.ok(VANILLA_AC_SHADERS.includes(s));

    const tex = fixtures.buildDds({ width: 4, height: 4, format: 'DXT5', color: [60, 140, 50, 255] });
    const customTextures = [{ type: 1, name: 'foliage.dds', data: tex }];
    const customMaterials = shaders.map((sh, i) =>
      makeMat(`mat_${i}`, sh, {
        blendMode: 0,
        alphaTested: 1,
        properties: [makeProp('ksAmbient', 0.4), makeProp('ksDiffuse', 0.5), makeProp('ksAlphaRef', 0.5)],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'foliage.dds' }],
      })
    );
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: shaders.map((_, i) => makeQuadMesh(`FOLIAGE_${i}`, i)),
    };

    const out = core.writeKn5(core.parseKn5(fixtures.buildKn5({ version: 5, customTextures, customMaterials, rootNode })).scene);
    assert.equal(core.parseKn5(out).ok, true);
    const details = readKn5Details(out);

    for (let i = 0; i < shaders.length; i++) {
      const m = details.materials.find((mat) => mat.name === `mat_${i}`);
      assert.ok(m, `Material mat_${i} missing`);
      assert.equal(m.shaderName, shaders[i]);
      assert.equal(m.alphaTested, 1);
      assert.equal(m.blendMode, 0);
      assertClose(assert, m.properties.find((p) => p.name === 'ksAlphaRef').valueA, 0.5, 1e-5, `${shaders[i]}.ksAlphaRef`);
      assert.deepEqual(m.textureMappings, [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'foliage.dds' }]);
    }
  },
});

defineTest({
  id: 'T1-F05-03',
  tier: 1,
  features: [5],
  kind: 'core',
  title: 'Alpha-blended ksPerPixelAB and reflective ksPerPixelReflection preserve blend and Fresnel uniforms',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    assert.ok(VANILLA_AC_SHADERS.includes('ksPerPixelAB'));
    assert.ok(VANILLA_AC_SHADERS.includes('ksPerPixelReflection'));

    const tex = fixtures.buildDds({ width: 4, height: 4, format: 'DXT5', color: [200, 210, 220, 128] });
    const customTextures = [{ type: 1, name: 'glass.dds', data: tex }];
    const customMaterials = [
      makeMat('mat_ab', 'ksPerPixelAB', {
        blendMode: 1,
        alphaTested: 0,
        properties: [makeProp('ksAmbient', 0.4), makeProp('ksDiffuse', 0.4)],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'glass.dds' }],
      }),
      makeMat('mat_refl', 'ksPerPixelReflection', {
        blendMode: 0,
        alphaTested: 0,
        properties: [
          makeProp('ksAmbient', 0.35),
          makeProp('fresnelC', 0.05),
          makeProp('fresnelEXP', 5.0),
          makeProp('fresnelMaxLevel', 0.8),
        ],
        textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'glass.dds' }],
      }),
    ];
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [
        makeQuadMesh('GLASS_PANEL', 0, { isTransparent: 1 }),
        makeQuadMesh('METAL_PANEL', 1, { isTransparent: 0 }),
      ],
    };

    const out = core.writeKn5(core.parseKn5(fixtures.buildKn5({ version: 5, customTextures, customMaterials, rootNode })).scene);
    const reparsed = core.parseKn5(out);
    assert.equal(reparsed.ok, true);
    const details = readKn5Details(out);

    const mAb = details.materials.find((m) => m.name === 'mat_ab');
    const mRefl = details.materials.find((m) => m.name === 'mat_refl');
    const glassNode = details.flatNodes.find((n) => n.name === 'GLASS_PANEL');
    assert.ok(mAb && mRefl && glassNode);
    assert.equal(mAb.shaderName, 'ksPerPixelAB');
    assert.equal(mAb.blendMode, 1);
    assert.equal(glassNode.isTransparent, 1);
    assert.deepEqual(
      mAb.textureMappings,
      [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'glass.dds' }],
      'mat_ab must retain txDiffuse -> glass.dds after KN5 round-trip'
    );

    assert.equal(mRefl.shaderName, 'ksPerPixelReflection');
    assertClose(assert, mRefl.properties.find((p) => p.name === 'fresnelC').valueA, 0.05, 1e-5, 'fresnelC');
    assertClose(assert, mRefl.properties.find((p) => p.name === 'fresnelEXP').valueA, 5.0, 1e-5, 'fresnelEXP');
    assertClose(assert, mRefl.properties.find((p) => p.name === 'fresnelMaxLevel').valueA, 0.8, 1e-5, 'fresnelMaxLevel');
    assert.deepEqual(
      mRefl.textureMappings,
      [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'glass.dds' }],
      'mat_refl must retain txDiffuse -> glass.dds after KN5 round-trip'
    );

    const parsedAb = reparsed.scene.materials.find((m) => m.name === 'mat_ab');
    const parsedRefl = reparsed.scene.materials.find((m) => m.name === 'mat_refl');
    assert.ok(parsedAb && parsedRefl);
    assert.ok(
      parsedAb.textureMappings.some((tm) => tm.slotName === 'txDiffuse' && tm.textureName === 'glass.dds'),
      'Parsed mat_ab missing txDiffuse -> glass.dds'
    );
    assert.ok(
      parsedRefl.textureMappings.some((tm) => tm.slotName === 'txDiffuse' && tm.textureName === 'glass.dds'),
      'Parsed mat_refl missing txDiffuse -> glass.dds'
    );
  },
});

defineTest({
  id: 'T1-F05-04',
  tier: 1,
  features: [5],
  kind: 'core',
  title: 'ksPerPixelMultiMap preserves 3 texture slots (txDiffuse, txNormal, txMaps) and detail uniforms',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    assert.ok(VANILLA_AC_SHADERS.includes('ksPerPixelMultiMap'));

    const dds = fixtures.buildDds({ width: 4, height: 4, format: 'DXT1', color: [100, 100, 100, 255] });
    const customTextures = [
      { type: 1, name: 'mm_diff.dds', data: dds },
      { type: 1, name: 'mm_nm.dds', data: dds },
      { type: 1, name: 'mm_maps.dds', data: dds },
    ];
    const expectedSlots = [
      { slotName: 'txDiffuse', txSlot: 0, textureName: 'mm_diff.dds' },
      { slotName: 'txNormal', txSlot: 1, textureName: 'mm_nm.dds' },
      { slotName: 'txMaps', txSlot: 2, textureName: 'mm_maps.dds' },
    ];
    const customMaterials = [
      makeMat('mat_multimap', 'ksPerPixelMultiMap', {
        properties: [
          makeProp('useDetail', 1.0),
          makeProp('detailUVMultiplier', 12.0),
          makeProp('fresnelC', 0.04),
          makeProp('fresnelEXP', 4.0),
          makeProp('fresnelMaxLevel', 0.7),
        ],
        textureMappings: expectedSlots,
      }),
    ];
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [makeQuadMesh('VIS_MM', 0)],
    };

    const out = core.writeKn5(core.parseKn5(fixtures.buildKn5({ version: 5, customTextures, customMaterials, rootNode })).scene);
    assert.equal(core.parseKn5(out).ok, true);
    const details = readKn5Details(out);

    const m = details.materials[0];
    assert.equal(m.shaderName, 'ksPerPixelMultiMap');
    assert.deepEqual(m.textureMappings, expectedSlots);
    assertClose(assert, m.properties.find((p) => p.name === 'useDetail').valueA, 1.0, 1e-5, 'useDetail');
    assertClose(assert, m.properties.find((p) => p.name === 'detailUVMultiplier').valueA, 12.0, 1e-5, 'detailUVMultiplier');
    assertClose(assert, m.properties.find((p) => p.name === 'fresnelC').valueA, 0.04, 1e-5, 'fresnelC');
    assertClose(assert, m.properties.find((p) => p.name === 'fresnelEXP').valueA, 4.0, 1e-5, 'fresnelEXP');
    assertClose(assert, m.properties.find((p) => p.name === 'fresnelMaxLevel').valueA, 0.7, 1e-5, 'fresnelMaxLevel');
  },
});

defineTest({
  id: 'T1-F05-05',
  tier: 1,
  features: [5],
  kind: 'core',
  title: 'ksMultilayer (6 slots) and ksMultilayer_fresnel_nm (7 slots) preserve all detail slots and multipliers',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);
    assert.ok(VANILLA_AC_SHADERS.includes('ksMultilayer'));
    assert.ok(VANILLA_AC_SHADERS.includes('ksMultilayer_fresnel_nm'));

    const dds = fixtures.buildDds({ width: 4, height: 4, format: 'DXT1', color: [80, 120, 70, 255] });
    const texNames = [
      'ml_diff.dds',
      'ml_mask.dds',
      'ml_det_r.dds',
      'ml_det_g.dds',
      'ml_det_b.dds',
      'ml_det_a.dds',
      'ml_det_nm.dds',
    ];
    const customTextures = texNames.map((name) => ({ type: 1, name, data: dds }));
    const slots6 = [
      { slotName: 'txDiffuse', txSlot: 0, textureName: 'ml_diff.dds' },
      { slotName: 'txMask', txSlot: 1, textureName: 'ml_mask.dds' },
      { slotName: 'txDetailR', txSlot: 2, textureName: 'ml_det_r.dds' },
      { slotName: 'txDetailG', txSlot: 3, textureName: 'ml_det_g.dds' },
      { slotName: 'txDetailB', txSlot: 4, textureName: 'ml_det_b.dds' },
      { slotName: 'txDetailA', txSlot: 5, textureName: 'ml_det_a.dds' },
    ];
    const slots7 = [
      ...slots6,
      { slotName: 'txDetailNM', txSlot: 6, textureName: 'ml_det_nm.dds' },
    ];

    const customMaterials = [
      makeMat('mat_ml6', 'ksMultilayer', {
        properties: [
          makeProp('multR', 16.0),
          makeProp('multG', 24.0),
          makeProp('multB', 32.0),
          makeProp('multA', 40.0),
          makeProp('magicMult', 1.5),
        ],
        textureMappings: slots6,
      }),
      makeMat('mat_ml7', 'ksMultilayer_fresnel_nm', {
        properties: [
          makeProp('multR', 18.0),
          makeProp('detailNMMult', 14.0),
          makeProp('detailNMMultV', 14.0),
          makeProp('fresnelC', 0.03),
        ],
        textureMappings: slots7,
      }),
    ];
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [makeQuadMesh('TERRAIN_6', 0), makeQuadMesh('TERRAIN_7', 1)],
    };

    const out = core.writeKn5(core.parseKn5(fixtures.buildKn5({ version: 5, customTextures, customMaterials, rootNode })).scene);
    assert.equal(core.parseKn5(out).ok, true);
    const details = readKn5Details(out);

    const m6 = details.materials.find((m) => m.name === 'mat_ml6');
    const m7 = details.materials.find((m) => m.name === 'mat_ml7');
    assert.ok(m6 && m7);
    assert.equal(m6.shaderName, 'ksMultilayer');
    assert.deepEqual(m6.textureMappings, slots6);
    assertClose(assert, m6.properties.find((p) => p.name === 'multR').valueA, 16.0, 1e-5, 'multR');
    assertClose(assert, m6.properties.find((p) => p.name === 'multG').valueA, 24.0, 1e-5, 'multG');
    assertClose(assert, m6.properties.find((p) => p.name === 'multB').valueA, 32.0, 1e-5, 'multB');
    assertClose(assert, m6.properties.find((p) => p.name === 'multA').valueA, 40.0, 1e-5, 'multA');
    assertClose(assert, m6.properties.find((p) => p.name === 'magicMult').valueA, 1.5, 1e-5, 'magicMult');

    assert.equal(m7.shaderName, 'ksMultilayer_fresnel_nm');
    assert.deepEqual(m7.textureMappings, slots7);
    assertClose(assert, m7.properties.find((p) => p.name === 'detailNMMult').valueA, 14.0, 1e-5, 'detailNMMult');
    assertClose(assert, m7.properties.find((p) => p.name === 'detailNMMultV').valueA, 14.0, 1e-5, 'detailNMMultV');
    assertClose(assert, m7.properties.find((p) => p.name === 'fresnelC').valueA, 0.03, 1e-5, 'fresnelC');
  },
});

/* ============================================================================
 * Feature 11 — Optional .glb (glTF 2.0) Exporter (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F11-01',
  tier: 1,
  features: [11],
  kind: 'core',
  title: 'exportKn5ToGlb emits valid glTF 2.0 binary header, JSON chunk, and BIN chunk',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'exportKn5ToGlb']);
    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const glb = core.exportKn5ToGlb(compiled.mainScene);
    assert.ok(glb instanceof Uint8Array && glb.byteLength >= 28);

    const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    assert.equal(dv.getUint32(0, true), AC_LIMITS.GLB_MAGIC);
    assert.equal(dv.getUint32(4, true), 2);
    assert.equal(dv.getUint32(8, true), glb.byteLength);

    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `inspectGlb failed: ${info.error ?? ''}`);
    assert.equal(info.magicString, 'glTF');
    assert.equal(info.version, 2);
    assert.equal(info.exactLength, true);
    assert.equal(info.aligned4, true);
    assert.equal(info.jsonChunkType, 0x4e4f534a);
    assert.equal(info.hasBinChunk, true);
    assert.ok(info.binChunkLength > 0);
  },
});

defineTest({
  id: 'T1-F11-02',
  tier: 1,
  features: [11],
  kind: 'core',
  title: 'GLB JSON chunk defines glTF 2.0 scene graph and primitives with finite POSITION/NORMAL/TEXCOORD_0',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'exportKn5ToGlb']);
    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const glb = core.exportKn5ToGlb(compiled.mainScene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true);

    const j = info.gltfJson;
    assert.equal(j.asset?.version, '2.0');
    assert.ok(Array.isArray(j.scenes) && j.scenes.length >= 1);
    assert.ok(Array.isArray(j.nodes) && j.nodes.length >= 1);
    assert.ok(Array.isArray(j.meshes) && j.meshes.length >= 1);
    assert.ok(Array.isArray(j.accessors) && j.accessors.length >= 3);
    assert.ok(Array.isArray(j.bufferViews) && j.bufferViews.length >= 1);
    assert.ok(Array.isArray(j.buffers) && j.buffers.length >= 1);

    for (const mesh of j.meshes) {
      assert.ok(Array.isArray(mesh.primitives) && mesh.primitives.length >= 1);
      for (const prim of mesh.primitives) {
        const posAcc = j.accessors[prim.attributes?.POSITION];
        const normAcc = j.accessors[prim.attributes?.NORMAL];
        const uvAcc = j.accessors[prim.attributes?.TEXCOORD_0];
        assert.ok(posAcc, `Mesh "${mesh.name}" primitive missing POSITION accessor`);
        assert.ok(normAcc, `Mesh "${mesh.name}" primitive missing NORMAL accessor`);
        assert.ok(uvAcc, `Mesh "${mesh.name}" primitive missing TEXCOORD_0 accessor`);
        assert.ok(posAcc.count > 0);
        assert.equal(normAcc.count, posAcc.count);
        assert.equal(uvAcc.count, posAcc.count);
        assert.ok(Array.isArray(posAcc.min) && posAcc.min.length === 3);
        assert.ok(Array.isArray(posAcc.max) && posAcc.max.length === 3);
        for (let k = 0; k < 3; k++) {
          assert.ok(Number.isFinite(posAcc.min[k]) && Number.isFinite(posAcc.max[k]));
          assert.ok(posAcc.min[k] <= posAcc.max[k]);
        }
      }
    }
  },
});

defineTest({
  id: 'T1-F11-03',
  tier: 1,
  features: [11],
  kind: 'core',
  title: 'exportKn5ToGlb transcodes embedded DX9 DXT1 DDS textures to valid PNG images for Blender',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodeDds', 'parseKn5', 'exportKn5ToGlb', 'decodePng']);
    const ddsImg = makeRgbaImage(16, 16, (x, y) => [
      ((x >> 2) & 1) ? 200 : 60,
      ((y >> 2) & 1) ? 180 : 80,
      100,
      255,
    ]);
    const ddsBytes = core.encodeDds(ddsImg, { format: 'DXT1', mipmaps: true });
    const kn5Bytes = fixtures.buildKn5({
      version: 5,
      customTextures: [{ type: 1, name: 'track_dds.dds', data: ddsBytes }],
      customMaterials: [makeMat('mat_dds', 'ksPerPixel', { textureName: 'track_dds.dds' })],
      rootNode: {
        nodeClass: 1,
        name: 'ROOT',
        active: 1,
        transform: identityMat(),
        children: [makeQuadMesh('VIS_DDS_QUAD', 0)],
      },
    });

    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);
    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `inspectGlb failed: ${info.error ?? ''}`);
    assert.ok(info.images.length >= 1, 'GLB must embed transcoded texture image');

    for (let i = 0; i < info.images.length; i++) {
      const im = info.images[i];
      assert.equal(im.mimeType, 'image/png');
      assert.equal(im.isPng, true);
      assert.equal(im.isDds, false, 'GLB must transcode DDS to PNG, not embed raw DDS');
      assert.equal(im.pngValid, true);
      assert.equal(im.width, 16);
      assert.equal(im.height, 16);

      const rawPng = extractGlbImageBytes(info, i);
      assert.ok(rawPng instanceof Uint8Array && rawPng.byteLength > 33);
      const decoded = core.decodePng(rawPng);
      assert.equal(decoded.width, 16);
      assert.equal(decoded.height, 16);
    }
  },
});

defineTest({
  id: 'T1-F11-04',
  tier: 1,
  features: [11],
  kind: 'core',
  title: 'exportKn5ToGlb preserves embedded PNG texture, PBR baseColorTexture, and Dummy hierarchy',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodePng', 'parseKn5', 'exportKn5ToGlb']);
    const pngBytes = core.encodePng(makeRgbaImage(8, 8, () => [180, 70, 50, 255]));
    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: [
        {
          nodeClass: 1,
          name: 'PARENT_DUMMY',
          active: 1,
          transform: identityMat(5, 2, -3),
          children: [makeQuadMesh('CHILD_MESH', 0)],
        },
      ],
    };
    const kn5Bytes = fixtures.buildKn5({
      version: 5,
      customTextures: [{ type: 1, name: 'albedo.png', data: pngBytes }],
      customMaterials: [makeMat('mat_png', 'ksPerPixel', { textureName: 'albedo.png' })],
      rootNode,
    });

    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);
    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true);

    const nodes = info.gltfJson.nodes || [];
    const rootIdx = nodes.findIndex((n) => n.name === 'ROOT');
    const parentIdx = nodes.findIndex((n) => n.name === 'PARENT_DUMMY');
    const childIdx = nodes.findIndex((n) => n.name === 'CHILD_MESH');
    assert.ok(rootIdx >= 0 && parentIdx >= 0 && childIdx >= 0, 'ROOT, PARENT_DUMMY, CHILD_MESH must exist in GLB nodes');
    assert.ok((nodes[rootIdx].children || []).includes(parentIdx), 'ROOT must reference PARENT_DUMMY');
    assert.ok((nodes[parentIdx].children || []).includes(childIdx), 'PARENT_DUMMY must reference CHILD_MESH');

    const pNode = nodes[parentIdx];
    const t = Array.isArray(pNode.translation)
      ? pNode.translation
      : Array.isArray(pNode.matrix)
        ? [pNode.matrix[12], pNode.matrix[13], pNode.matrix[14]]
        : null;
    assert.ok(t !== null, 'PARENT_DUMMY must carry translation or matrix');
    assertClose(assert, t[0], 5, 1e-4, 'PARENT_DUMMY.tx');
    assertClose(assert, t[1], 2, 1e-4, 'PARENT_DUMMY.ty');
    assertClose(assert, t[2], -3, 1e-4, 'PARENT_DUMMY.tz');

    const mats = info.gltfJson.materials || [];
    assert.ok(mats.some((m) => m.pbrMetallicRoughness?.baseColorTexture != null), 'Material must define baseColorTexture');
    assert.ok(info.images.some((im) => im.isPng && im.pngValid && im.width === 8 && im.height === 8));
  },
});

defineTest({
  id: 'T1-F11-05',
  tier: 1,
  features: [11],
  kind: 'core',
  title: 'exportKn5ToGlb emits 4-byte aligned chunks and strictly in-bounds triangle indices for multi-mesh scene',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'exportKn5ToGlb']);
    const kn5Bytes = fixtures.buildKn5({ version: 5, layout: 'circuit', includePitLane: true });
    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);

    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `inspectGlb failed: ${info.error ?? ''}`);
    assert.equal(info.aligned4, true);
    assert.equal(info.jsonChunkLength % 4, 0);
    assert.equal(info.binChunkLength % 4, 0);

    const meshes = info.gltfJson.meshes || [];
    assert.ok(meshes.length >= 2, `Expected >= 2 meshes in multi-mesh GLB, got ${meshes.length}`);

    for (const mesh of meshes) {
      for (const prim of mesh.primitives || []) {
        const posAcc = info.gltfJson.accessors[prim.attributes.POSITION];
        assert.ok(posAcc && posAcc.count > 0);
        if (typeof prim.indices === 'number') {
          const indices = readGlbIndices(info, prim.indices);
          assert.ok(Array.isArray(indices) && indices.length > 0);
          assert.equal(indices.length % 3, 0, `Mesh "${mesh.name}" index count must be a multiple of 3`);
          for (let i = 0; i < indices.length; i++) {
            assert.ok(
              indices[i] >= 0 && indices[i] < posAcc.count,
              `Mesh "${mesh.name}" index ${indices[i]} out of bounds [0, ${posAcc.count})`
            );
          }
        }
      }
    }
  },
});
