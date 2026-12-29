import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const DEC = new TextDecoder('utf-8');

/* ============================================================================
 * Local Opaque-Box Binary & Scene Helpers
 * ========================================================================== */

function allIssues(report) {
  return [...(report?.errors ?? []), ...(report?.warnings ?? [])];
}

function hasIssueMatching(issues, re) {
  return issues.some((i) => re.test(`${i.code ?? ''} ${i.message ?? ''} ${i.path ?? ''}`));
}

function makeRgbaImage(width, height, fillFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fillFn(x, y);
      const off = (y * width + x) * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
  }
  return { width, height, data };
}

/**
 * Clean-room AC1 KN5 v5/v6 mesh geometry reader (strictly following frozen spec).
 * Extracts vertices (44B / 76B) and uint16 indices directly from serialized bytes
 * without coupling to private Kn5Scene TypeScript field names.
 */
function readKn5MeshGeometries(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;

  const readInt32 = () => {
    const v = dv.getInt32(off, true);
    off += 4;
    return v;
  };
  const readUint8 = () => u8[off++];
  const readUint16 = () => {
    const v = dv.getUint16(off, true);
    off += 2;
    return v;
  };
  const readFloat32 = () => {
    const v = dv.getFloat32(off, true);
    off += 4;
    return v;
  };
  const readStr = () => {
    const len = readInt32();
    const s = DEC.decode(u8.subarray(off, off + len));
    off += len;
    return s;
  };

  const magic = DEC.decode(u8.subarray(off, off + 6));
  off += 6;
  if (magic !== AC_LIMITS.KN5_MAGIC) {
    throw new Error(`Invalid KN5 magic "${magic}"`);
  }
  const version = readInt32();
  if (version === 6) {
    readInt32(); // v6 extra int32
  }

  // Skip textures
  const texCount = readInt32();
  for (let i = 0; i < texCount; i++) {
    readInt32(); // type
    readStr(); // name
    const dataLen = readInt32();
    off += dataLen;
  }

  // Skip materials
  const matCount = readInt32();
  for (let i = 0; i < matCount; i++) {
    readStr(); // name
    readStr(); // shaderName
    readUint8(); // blendMode
    readUint8(); // alphaTested
    readInt32(); // depthMode
    const propCount = readInt32();
    for (let p = 0; p < propCount; p++) {
      readStr();
      off += 40; // valueA(4) + valueB(8) + valueC(12) + valueD(16)
    }
    const mapCount = readInt32();
    for (let m = 0; m < mapCount; m++) {
      readStr(); // slotName
      readInt32(); // txSlot
      readStr(); // textureName
    }
  }

  const meshes = [];
  function walkNode() {
    const nodeClass = readInt32();
    const name = readStr();
    const childrenCount = readInt32();
    const active = readUint8();

    if (nodeClass === 1) {
      off += 64; // 16 * float32 transform
    } else if (nodeClass === 2 || nodeClass === 3) {
      readUint8(); // castShadows
      readUint8(); // isVisible
      readUint8(); // isTransparent
      if (nodeClass === 3) {
        const boneCount = readInt32();
        for (let b = 0; b < boneCount; b++) {
          readStr();
          off += 64;
        }
      }
      const vertexCount = readInt32();
      const vertices = new Array(vertexCount);
      for (let v = 0; v < vertexCount; v++) {
        const pos = [readFloat32(), readFloat32(), readFloat32()];
        const normal = [readFloat32(), readFloat32(), readFloat32()];
        const uv = [readFloat32(), readFloat32()];
        const tangent = [readFloat32(), readFloat32(), readFloat32()];
        if (nodeClass === 3) {
          off += 32; // weights(16) + boneIndices(16)
        }
        vertices[v] = { pos, normal, uv, tangent };
      }
      const indexCount = readInt32();
      const indices = new Array(indexCount);
      for (let idx = 0; idx < indexCount; idx++) {
        indices[idx] = readUint16();
      }
      readInt32(); // materialId
      readInt32(); // layer
      readFloat32(); // lodIn
      readFloat32(); // lodOut
      let bsCenter;
      let bsRadius;
      let isRenderable = 1;
      if (nodeClass === 2) {
        // Static Mesh (nodeClass === 2) has a 33-byte trailer (+17B boundingSphere + isRenderable).
        // SkinnedMesh (nodeClass === 3) has a 16-byte trailer ONLY and omits these 17 bytes on the wire.
        bsCenter = [readFloat32(), readFloat32(), readFloat32()];
        bsRadius = readFloat32();
        isRenderable = readUint8();
      }
      meshes.push({
        name,
        nodeClass,
        active,
        isRenderable,
        vertexCount,
        indexCount,
        vertices,
        indices,
        boundingSphereCenter: bsCenter,
        boundingSphereRadius: bsRadius,
      });
    } else {
      throw new Error(`Unsupported KN5 nodeClass=${nodeClass}`);
    }

    for (let c = 0; c < childrenCount; c++) {
      walkNode();
    }
  }

  walkNode();
  return { meshes, bytesRead: off, totalBytes: u8.byteLength };
}

function findNodeInParsedScene(scene, targetName) {
  const root = scene?.rootNode ?? scene?.root;
  if (!root) throw new Error('Parsed Kn5Scene has neither rootNode nor root');
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.name === targetName) return node;
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }
  return null;
}

/**
 * Dynamically expands a parsed mesh node to `vertexCount` vertices and `triCount`
 * non-degenerate triangles covering every single vertex 0..vertexCount-1, adapting to
 * whatever live vertex/index container layout the parsed Kn5Scene uses.
 */
function expandMeshInParsedScene(scene, targetName, vertexCount, triCount) {
  const node = findNodeInParsedScene(scene, targetName);
  if (!node) {
    throw new Error(`Could not find node "${targetName}" in parsed Kn5Scene`);
  }

  // Generate non-degenerate triangles covering all vertices 0..vertexCount-1.
  // Each triangle t uses 3 distinct vertices forming a non-collinear right triangle on y=0.
  const indexCount = triCount * 3;
  const indicesArr = new Array(indexCount);
  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const start = base + 2 < vertexCount ? base : vertexCount - 3;
    indicesArr[base] = start;
    indicesArr[base + 1] = start + 1;
    indicesArr[base + 2] = start + 2;
  }

  const computeVertex = (i) => {
    const triIdx = Math.floor(i / 3);
    const corner = i % 3;
    const zBase = triIdx * 0.05;
    let x = -5;
    let z = zBase;
    if (corner === 1) {
      x = 5;
      z = zBase;
    } else if (corner === 2) {
      x = 0;
      z = zBase + 0.04;
    }
    return {
      pos: [x, 0, z],
      normal: [0, 1, 0],
      uv: [corner === 1 ? 1 : corner === 2 ? 0.5 : 0, triIdx * 0.001],
      tangent: [1, 0, 0],
    };
  };

  if (Array.isArray(node.vertices)) {
    const sample = node.vertices[0] ?? {};
    const posKey = 'position' in sample ? 'position' : 'pos';
    const normKey = 'normal' in sample ? 'normal' : 'norm';
    const uvKey = 'uv' in sample ? 'uv' : 'texCoord';
    const tanKey = 'tangent' in sample ? 'tangent' : 'tan';
    const posIsObj = sample[posKey] && !Array.isArray(sample[posKey]) && !ArrayBuffer.isView(sample[posKey]);

    const wrapVec3 = (arr, isObj) => (isObj ? { x: arr[0], y: arr[1], z: arr[2] } : arr);
    const wrapVec2 = (arr, isObj) => (isObj ? { u: arr[0], v: arr[1], x: arr[0], y: arr[1] } : arr);

    const verts = new Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      const v = computeVertex(i);
      verts[i] = {
        [posKey]: wrapVec3(v.pos, posIsObj),
        [normKey]: wrapVec3(v.normal, posIsObj),
        [uvKey]: wrapVec2(v.uv, posIsObj),
        [tanKey]: wrapVec3(v.tangent, posIsObj),
      };
    }
    node.vertices = verts;
  } else if (node.vertices instanceof Float32Array) {
    const buf = new Float32Array(vertexCount * 11);
    for (let i = 0; i < vertexCount; i++) {
      const v = computeVertex(i);
      const o = i * 11;
      buf[o] = v.pos[0];
      buf[o + 1] = v.pos[1];
      buf[o + 2] = v.pos[2];
      buf[o + 3] = v.normal[0];
      buf[o + 4] = v.normal[1];
      buf[o + 5] = v.normal[2];
      buf[o + 6] = v.uv[0];
      buf[o + 7] = v.uv[1];
      buf[o + 8] = v.tangent[0];
      buf[o + 9] = v.tangent[1];
      buf[o + 10] = v.tangent[2];
    }
    node.vertices = buf;
    if ('vertexCount' in node) node.vertexCount = vertexCount;
  } else if (node.positions instanceof Float32Array || Array.isArray(node.positions)) {
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const tangents = new Float32Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      const v = computeVertex(i);
      positions[i * 3] = v.pos[0];
      positions[i * 3 + 1] = v.pos[1];
      positions[i * 3 + 2] = v.pos[2];
      normals[i * 3] = v.normal[0];
      normals[i * 3 + 1] = v.normal[1];
      normals[i * 3 + 2] = v.normal[2];
      uvs[i * 2] = v.uv[0];
      uvs[i * 2 + 1] = v.uv[1];
      tangents[i * 3] = v.tangent[0];
      tangents[i * 3 + 1] = v.tangent[1];
      tangents[i * 3 + 2] = v.tangent[2];
    }
    node.positions = positions;
    node.normals = normals;
    node.uvs = uvs;
    node.tangents = tangents;
    if ('vertexCount' in node) node.vertexCount = vertexCount;
  } else {
    throw new Error(`Unsupported vertex container on node "${targetName}"`);
  }

  // Must use Uint32Array or number[] so indices >= 65536 are NOT truncated modulo 65536!
  if (node.indices instanceof Uint16Array || node.indices instanceof Uint32Array) {
    node.indices = new Uint32Array(indicesArr);
  } else {
    node.indices = indicesArr;
  }
}

function makeDummy(name, children = []) {
  return {
    nodeClass: 1,
    name,
    active: 1,
    transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    children,
  };
}

function makeSimpleMesh(name, vertices, indices, extra = {}) {
  return {
    nodeClass: 2,
    name,
    active: extra.active ?? 1,
    castShadows: extra.castShadows ?? 0,
    isVisible: extra.isVisible ?? 1,
    isTransparent: extra.isTransparent ?? 0,
    vertices,
    indices,
    materialId: extra.materialId ?? 0,
    layer: extra.layer ?? 0,
    lodIn: extra.lodIn ?? 0,
    lodOut: extra.lodOut ?? 0,
    boundingSphereCenter: extra.boundingSphereCenter ?? [0, 0, 0],
    boundingSphereRadius: extra.boundingSphereRadius ?? 10,
    isRenderable: extra.isRenderable ?? 1,
    children: extra.children ?? [],
  };
}

function gltfComponentByteSize(componentType) {
  if (componentType === 5120 || componentType === 5121) return 1;
  if (componentType === 5122 || componentType === 5123) return 2;
  if (componentType === 5125 || componentType === 5126) return 4;
  return 1;
}

function computeGltfMaxDepth(gltfJson) {
  const nodes = gltfJson?.nodes ?? [];
  if (nodes.length === 0) return 0;
  const childSet = new Set();
  for (const n of nodes) {
    for (const c of n.children ?? []) childSet.add(c);
  }
  const roots = [];
  for (let i = 0; i < nodes.length; i++) {
    if (!childSet.has(i)) roots.push(i);
  }
  const visit = (idx, seen) => {
    if (seen.has(idx)) return 0;
    const nextSeen = new Set(seen);
    nextSeen.add(idx);
    const children = nodes[idx]?.children ?? [];
    if (children.length === 0) return 1;
    let best = 0;
    for (const c of children) {
      best = Math.max(best, visit(c, nextSeen));
    }
    return 1 + best;
  };
  let maxDepth = 0;
  for (const r of roots) {
    maxDepth = Math.max(maxDepth, visit(r, new Set()));
  }
  return maxDepth;
}

/* ============================================================================
 * F03 — KN5 Binary v5/v6 Reader & v5 Writer Boundary & Negative Cases (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F03-01',
  tier: 2,
  features: [3],
  kind: 'core',
  title: '[EDGE-01] KN5 writer auto-splits 70,000-vertex mesh into <=65,535-vertex siblings',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);

    const baseBytes = fixtures.buildKn5({ version: 5, layout: 'minimal' });
    const parsed = core.parseKn5(baseBytes);
    assert.equal(parsed.ok, true, `Base KN5 parse failed: ${parsed.error}`);

    const targetVerts = 70_002;
    const targetTris = 23_334; // Exact multiple of 3 (70,002 vertices > 65,535 uint16 limit)
    expandMeshInParsedScene(parsed.scene, '1ROAD', targetVerts, targetTris);

    const outBytes = core.writeKn5(parsed.scene);
    assert.ok(outBytes instanceof Uint8Array && outBytes.byteLength > 0);

    const info = fixtures.inspectKn5Binary(outBytes);
    assert.equal(info.valid, true, `inspectKn5Binary failed: ${info.error}`);
    assert.equal(info.version, 5);
    assert.equal(info.exactEof, true, 'Serialized KN5 must terminate at exact EOF');

    const reparsed = core.parseKn5(outBytes);
    assert.equal(reparsed.ok, true, `Re-parse of split KN5 failed: ${reparsed.error}`);
    assert.equal(reparsed.bytesRead, outBytes.byteLength);

    const roadMeshes = info.nodes.filter((n) => n.nodeClass === 2 && n.name.startsWith('1ROAD'));
    assert.ok(
      roadMeshes.length >= 2,
      `Expected 70,000-vertex 1ROAD mesh to split into >= 2 siblings, got ${roadMeshes.length}`
    );

    const { meshes } = readKn5MeshGeometries(outBytes);
    let totalRoadTris = 0;
    for (const m of meshes) {
      assert.ok(
        m.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES,
        `Mesh "${m.name}" vertexCount=${m.vertexCount} exceeds uint16 max ${AC_LIMITS.MAX_KN5_VERTICES}`
      );
      assert.equal(m.indexCount % 3, 0, `Mesh "${m.name}" indexCount=${m.indexCount} not multiple of 3`);
      for (const idx of m.indices) {
        assert.ok(idx < m.vertexCount, `Mesh "${m.name}" index ${idx} >= vertexCount ${m.vertexCount}`);
      }
      if (m.name.startsWith('1ROAD')) {
        totalRoadTris += m.indexCount / 3;
      }
    }

    assert.equal(
      totalRoadTris,
      targetTris,
      `Split meshes must preserve all ${targetTris} triangles, got ${totalRoadTris}`
    );
    assert.equal(
      new Set(info.nodeNames).size,
      info.nodeNames.length,
      'All node names across split KN5 must be unique'
    );
  },
});

defineTest({
  id: 'T2-F03-02',
  tier: 2,
  features: [3],
  kind: 'core',
  title: '[EDGE-03] KN5 sanitizer and writer repair zero/NaN normals and strip degenerate triangles',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'sanitizeKn5Scene', 'writeKn5']);

    const vertices = [
      { pos: [-5, 0, 0], normal: [0, 0, 0], uv: [0, 0], tangent: [1, 0, 0] },
      { pos: [5, 0, 0], normal: [Number.NaN, 0, 0], uv: [1, 0], tangent: [1, 0, 0] },
      { pos: [-5, 0, 5], normal: [0, 1, 0], uv: [0, 0.5], tangent: [1, 0, 0] },
      { pos: [5, 0, 5], normal: [0, 1, 0], uv: [1, 0.5], tangent: [1, 0, 0] },
      { pos: [-5, 0, 10], normal: [0, 1, 0], uv: [0, 1], tangent: [1, 0, 0] },
      { pos: [5, 0, 10], normal: [0, 1, 0], uv: [1, 1], tangent: [1, 0, 0] },
    ];
    // 4 valid non-degenerate tris + 2 degenerate tris (repeated vertex indices)
    const indices = [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 0, 0, 1, 2, 3, 3];
    const rootNode = makeDummy('ROOT', [
      makeSimpleMesh('1ROAD', vertices, indices),
      makeDummy('AC_PIT_0'),
    ]);

    const rawBytes = fixtures.buildKn5({ version: 5, rootNode });
    const parsed = core.parseKn5(rawBytes);
    assert.equal(parsed.ok, true, `Failed to parse defect KN5: ${parsed.error}`);

    const sanitized = core.sanitizeKn5Scene(parsed.scene);
    assert.ok(sanitized && sanitized.scene, 'sanitizeKn5Scene must return { scene, warnings }');
    assert.ok(
      Array.isArray(sanitized.warnings) && sanitized.warnings.length >= 1,
      'Expected sanitizeKn5Scene to report >= 1 warning for zero/NaN normals & degenerate tris'
    );

    const outBytes = core.writeKn5(sanitized.scene);
    const info = fixtures.inspectKn5Binary(outBytes);
    assert.equal(info.valid, true, `inspectKn5Binary failed: ${info.error}`);
    assert.equal(info.exactEof, true);

    const reparsed = core.parseKn5(outBytes);
    assert.equal(reparsed.ok, true, `Re-parse failed: ${reparsed.error}`);
    assert.equal(reparsed.bytesRead, outBytes.byteLength);

    const { meshes } = readKn5MeshGeometries(outBytes);
    const road = meshes.find((m) => m.name === '1ROAD');
    assert.ok(road, 'Expected 1ROAD mesh in sanitized KN5');
    assert.equal(
      road.indexCount,
      12,
      `Expected 4 surviving triangles (12 indices) after stripping 2 degenerate tris, got ${road.indexCount}`
    );

    for (let i = 0; i < road.indices.length; i += 3) {
      const a = road.indices[i];
      const b = road.indices[i + 1];
      const c = road.indices[i + 2];
      assert.ok(
        a !== b && b !== c && a !== c,
        `Degenerate triangle (${a},${b},${c}) survived sanitization`
      );
    }

    for (let i = 0; i < road.vertices.length; i++) {
      const [nx, ny, nz] = road.vertices[i].normal;
      assert.ok(
        Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz),
        `Vertex ${i} normal contains non-finite component: [${nx},${ny},${nz}]`
      );
      const len = Math.hypot(nx, ny, nz);
      assert.ok(
        Math.abs(len - 1.0) < 1e-3,
        `Vertex ${i} normal is not unit length (|n|=${len})`
      );
    }
  },
});

defineTest({
  id: 'T2-F03-03',
  tier: 2,
  features: [3],
  kind: 'core',
  title: '[EDGE-04] KN5 sanitizer and writer deduplicate duplicate sibling node names preserving physics prefix',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'sanitizeKn5Scene', 'writeKn5']);

    const rawBytes = fixtures.buildKn5({ version: 5, duplicateNodeNames: true });
    const rawInfo = fixtures.inspectKn5Binary(rawBytes);
    assert.equal(rawInfo.valid, true);
    assert.equal(
      rawInfo.nodeNames.filter((n) => n === '1ROAD').length,
      2,
      'Raw fixture must contain 2 duplicate "1ROAD" nodes'
    );

    const parsed = core.parseKn5(rawBytes);
    assert.equal(parsed.ok, true, `parseKn5 failed: ${parsed.error}`);

    const sanitized = core.sanitizeKn5Scene(parsed.scene);
    assert.ok(
      Array.isArray(sanitized.warnings) && sanitized.warnings.length >= 1,
      'Expected sanitizeKn5Scene to warn about duplicate node names'
    );

    const outBytes = core.writeKn5(sanitized.scene);
    const info = fixtures.inspectKn5Binary(outBytes);
    assert.equal(info.valid, true, `inspectKn5Binary failed: ${info.error}`);
    assert.equal(info.exactEof, true);

    const reparsed = core.parseKn5(outBytes);
    assert.equal(reparsed.ok, true);
    assert.equal(reparsed.bytesRead, outBytes.byteLength);

    assert.equal(
      new Set(info.nodeNames).size,
      info.nodeNames.length,
      `Node names must be strictly unique after sanitization: ${info.nodeNames.join(', ')}`
    );

    const roadMeshes = info.nodes.filter((n) => n.nodeClass === 2 && /^1ROAD/.test(n.name));
    assert.ok(
      roadMeshes.length >= 2,
      `Expected both deduplicated road meshes to preserve "1ROAD" physics prefix, got: ${info.nodeNames.join(', ')}`
    );
  },
});

defineTest({
  id: 'T2-F03-04',
  tier: 2,
  features: [3],
  kind: 'core',
  title: '[EDGE-07] KN5 parser detects KN5ENC magic and v6 encrypted payloads without throwing',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5']);

    const magicEnc = fixtures.buildKn5Enc({ variant: 'magic', payloadLength: 96 });
    const v6Enc = fixtures.buildKn5Enc({ variant: 'v6', payloadLength: 96, v6Flag: 1 });

    for (const [label, bytes] of [
      ['magic', magicEnc],
      ['v6', v6Enc],
    ]) {
      const res = core.parseKn5(bytes);
      assert.equal(res.ok, false, `KN5ENC (${label}) must return ok=false`);
      assert.equal(res.encrypted, true, `KN5ENC (${label}) must return encrypted=true`);
      assert.ok(
        typeof res.error === 'string' && res.error.trim().length > 0,
        `KN5ENC (${label}) must include a descriptive error string`
      );
    }
  },
});

defineTest({
  id: 'T2-F03-05',
  tier: 2,
  features: [3],
  kind: 'core',
  title: 'KN5 parser rejects bad magic, unsupported version, corrupt v6, truncation, and trailing bytes',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5']);

    const badMagic = fixtures.buildKn5({ version: 5 });
    badMagic.set(new TextEncoder().encode('badmag'), 0);

    const badVersion = fixtures.buildKn5({ version: 5 });
    new DataView(badVersion.buffer, badVersion.byteOffset, badVersion.byteLength).setInt32(6, 99, true);

    const corruptV6 = fixtures.buildKn5({ version: 6, omitV6ExtraInt: true });
    const truncated = fixtures.buildKn5({ version: 5, truncateBytes: 40 });
    const trailingJunk = fixtures.buildKn5({ version: 5, trailingJunkBytes: 4 });

    const cases = [
      ['bad-magic', badMagic],
      ['unsupported-version-99', badVersion],
      ['corrupt-v6-missing-extra-int32', corruptV6],
      ['truncated-40-bytes', truncated],
      ['trailing-4-junk-bytes', trailingJunk],
    ];

    for (const [label, buf] of cases) {
      const res = core.parseKn5(buf);
      assert.equal(res.ok, false, `${label}: expected ok=false`);
      assert.equal(res.encrypted, false, `${label}: expected encrypted=false`);
      assert.ok(
        typeof res.error === 'string' && res.error.trim().length > 0,
        `${label}: expected non-empty error string`
      );
    }
  },
});

defineTest({
  id: 'T2-F03-06',
  tier: 2,
  features: [3],
  kind: 'core',
  title: 'KN5 writer preserves exact 65,535-vertex boundary mesh without splitting and keeps empty Dummy',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);

    const exactVerts = AC_LIMITS.MAX_KN5_VERTICES; // 65,535 = 21,845 * 3
    const triCount = exactVerts / 3;
    const vertices = new Array(exactVerts);
    const indices = new Array(exactVerts);

    for (let t = 0; t < triCount; t++) {
      const b = t * 3;
      const z = t * 0.04;
      vertices[b] = { pos: [-5, 0, z], normal: [0, 1, 0], uv: [0, t * 0.001], tangent: [1, 0, 0] };
      vertices[b + 1] = { pos: [5, 0, z], normal: [0, 1, 0], uv: [1, t * 0.001], tangent: [1, 0, 0] };
      vertices[b + 2] = { pos: [0, 0, z + 0.03], normal: [0, 1, 0], uv: [0.5, t * 0.001], tangent: [1, 0, 0] };
      indices[b] = b;
      indices[b + 1] = b + 1;
      indices[b + 2] = b + 2;
    }

    const rootNode = makeDummy('ROOT', [
      makeSimpleMesh('1ROAD', vertices, indices, { boundingSphereRadius: 500 }),
      makeDummy('EMPTY_GROUP', []),
      makeDummy('AC_PIT_0', []),
    ]);

    const rawBytes = fixtures.buildKn5({ version: 5, rootNode });
    const parsed = core.parseKn5(rawBytes);
    assert.equal(parsed.ok, true, `Failed to parse exact-65535 KN5: ${parsed.error}`);

    const outBytes = core.writeKn5(parsed.scene);
    const info = fixtures.inspectKn5Binary(outBytes);
    assert.equal(info.valid, true, `inspectKn5Binary failed: ${info.error}`);
    assert.equal(info.exactEof, true);

    const reparsed = core.parseKn5(outBytes);
    assert.equal(reparsed.ok, true);
    assert.equal(reparsed.bytesRead, outBytes.byteLength);

    const roadMeshes = info.nodes.filter((n) => n.nodeClass === 2 && n.name.startsWith('1ROAD'));
    assert.equal(
      roadMeshes.length,
      1,
      `Exact 65,535-vertex mesh must NOT be split, got ${roadMeshes.length} road meshes`
    );
    assert.equal(roadMeshes[0].vertexCount, exactVerts);
    assert.equal(roadMeshes[0].indexCount, exactVerts);

    const emptyGroup = info.nodes.find((n) => n.name === 'EMPTY_GROUP');
    assert.ok(emptyGroup, 'EMPTY_GROUP Dummy must survive writeKn5 round-trip');
    assert.equal(emptyGroup.nodeClass, 1);
    assert.equal(emptyGroup.childrenCount, 0);
  },
});

/* ============================================================================
 * F04 — DX9 DDS & PNG Codec Boundary & Negative Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F04-01',
  tier: 2,
  features: [4],
  kind: 'core',
  title: '[EDGE-08] DX10 extended DDS is rejected or flagged isDx10 on decode, never emitted by encoder, and fails vanilla validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['decodeDds', 'encodeDds', 'validateTrackBundle']);

    const dx10Bc1 = fixtures.buildDds({ width: 8, height: 8, format: 'DX10', dx10Format: 71 });
    const dx10Rgba = fixtures.buildDds({ width: 8, height: 8, format: 'DX10', dx10Format: 28 });

    for (const [label, buf] of [
      ['DX10-BC1', dx10Bc1],
      ['DX10-RGBA', dx10Rgba],
    ]) {
      let threw = false;
      let caughtErr = null;
      let decoded = null;
      try {
        decoded = core.decodeDds(buf);
      } catch (err) {
        threw = true;
        caughtErr = err;
      }
      if (threw) {
        assert.ok(
          caughtErr instanceof Error && caughtErr.message.trim().length > 0,
          `${label}: decodeDds rejection must throw Error with non-empty message`
        );
      } else {
        assert.ok(
          decoded && typeof decoded === 'object',
          `${label}: decodeDds must either throw or return a decoded RgbaImage object`
        );
        assert.equal(
          decoded.isDx10,
          true,
          `${label}: graceful DX10 decode must mark decoded.isDx10 === true so the Validator catches it`
        );
        assert.equal(decoded.width, 8, `${label}: decoded.width must be 8`);
        assert.equal(decoded.height, 8, `${label}: decoded.height must be 8`);
        const pixels = decoded.data ?? decoded.rgba;
        assert.ok(
          (pixels instanceof Uint8ClampedArray || pixels instanceof Uint8Array) &&
            pixels.byteLength === 8 * 8 * 4,
          `${label}: decoded pixel buffer must be Uint8ClampedArray/Uint8Array of length ${8 * 8 * 4}`
        );
      }
    }

    const img = makeRgbaImage(8, 8, (x, y) => [
      (x * 32) & 0xff,
      (y * 32) & 0xff,
      160,
      255,
    ]);

    for (const format of ['DXT1', 'DXT5', 'RGBA']) {
      const encoded = core.encodeDds(img, { format, mipmaps: true });
      const info = fixtures.inspectDds(encoded);
      assert.equal(info.valid, true, `encodeDds(${format}) invalid: ${info.error}`);
      assert.equal(info.isDx10, false, `encodeDds(${format}) must NEVER emit DX10`);
      assert.notEqual(info.fourCC, 'DX10');
      assert.equal(info.headerBytes, 128);
      assert.equal(info.exactSize, true, `encodeDds(${format}) byte length must match exact DX9 size`);
      const fourCcAscii = DEC.decode(encoded.subarray(84, 88));
      assert.notEqual(fourCcAscii, 'DX10', `encodeDds(${format}) raw bytes 84..87 must not be "DX10"`);
    }

    const dx10Bundle = fixtures.buildInvalidTrackBundle('DX10_DDS_TEXTURE');
    const report = core.validateTrackBundle(dx10Bundle, { target: 'vanilla' });
    assert.ok(
      report.valid === false && hasIssueMatching(allIssues(report), /dx10|dds|dx9/i),
      'Validator must mark bundle invalid and flag embedded DX10 DDS texture'
    );
  },
});

defineTest({
  id: 'T2-F04-02',
  tier: 2,
  features: [4],
  kind: 'core',
  title: '[EDGE-08] DDS encoder and decoder handle 1x1 and 4x4 minimal textures with and without mipmaps',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodeDds', 'decodeDds']);

    const img1x1 = makeRgbaImage(1, 1, () => [200, 100, 50, 255]);
    const img4x4 = makeRgbaImage(4, 4, () => [80, 160, 220, 255]);

    for (const format of ['DXT1', 'DXT5', 'RGBA']) {
      // 1x1
      for (const mipmaps of [true, false]) {
        const dds1 = core.encodeDds(img1x1, { format, mipmaps });
        const info1 = fixtures.inspectDds(dds1);
        assert.equal(info1.valid, true, `1x1 ${format} mip=${mipmaps}: ${info1.error}`);
        assert.equal(info1.width, 1);
        assert.equal(info1.height, 1);
        assert.ok(info1.mipCount <= 1, `1x1 mipCount must be <= 1, got ${info1.mipCount}`);
        assert.equal(info1.isDx10, false);

        const dec1 = core.decodeDds(dds1);
        assert.equal(dec1.width, 1);
        assert.equal(dec1.height, 1);
        assert.equal(dec1.data.length, 4);
      }

      // 4x4 with mipmaps (4x4 -> 2x2 -> 1x1 = 3 mips)
      const dds4Mips = core.encodeDds(img4x4, { format, mipmaps: true });
      const info4Mips = fixtures.inspectDds(dds4Mips);
      assert.equal(info4Mips.valid, true, `4x4 ${format} mip=true: ${info4Mips.error}`);
      assert.equal(info4Mips.mipCount, 3);
      assert.equal(info4Mips.exactSize, true);
      const dec4Mips = core.decodeDds(dds4Mips);
      assert.equal(dec4Mips.width, 4);
      assert.equal(dec4Mips.height, 4);
      assert.equal(dec4Mips.data.length, 64);
      assert.equal(dec4Mips.mipCount, 3);

      // 4x4 without mipmaps
      const dds4NoMips = core.encodeDds(img4x4, { format, mipmaps: false });
      const info4NoMips = fixtures.inspectDds(dds4NoMips);
      assert.equal(info4NoMips.valid, true, `4x4 ${format} mip=false: ${info4NoMips.error}`);
      assert.ok(info4NoMips.mipCount <= 1, `4x4 mip=false expected mipCount <= 1, got ${info4NoMips.mipCount}`);
      const dec4NoMips = core.decodeDds(dds4NoMips);
      assert.equal(dec4NoMips.width, 4);
      assert.equal(dec4NoMips.height, 4);
      assert.equal(dec4NoMips.data.length, 64);
    }
  },
});

defineTest({
  id: 'T2-F04-03',
  tier: 2,
  features: [4],
  kind: 'core',
  title: 'DDS encoder and decoder handle non-power-of-two 13x7 textures cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodeDds', 'decodeDds']);

    const w = 13;
    const h = 7;
    const img = makeRgbaImage(w, h, () => [64, 192, 128, 255]);

    for (const format of ['RGBA', 'DXT1']) {
      for (const mipmaps of [false, true]) {
        const dds = core.encodeDds(img, { format, mipmaps });
        const info = fixtures.inspectDds(dds);
        assert.equal(info.valid, true, `NPOT 13x7 ${format} mip=${mipmaps}: ${info.error}`);
        assert.equal(info.width, w);
        assert.equal(info.height, h);
        assert.equal(info.isDx10, false);

        const dec = core.decodeDds(dds);
        assert.equal(dec.width, w);
        assert.equal(dec.height, h);
        assert.equal(dec.data.length, w * h * 4);

        if (format === 'RGBA') {
          for (let i = 0; i < img.data.length; i++) {
            assert.equal(dec.data[i], img.data[i], `RGBA NPOT pixel mismatch at byte ${i}`);
          }
        } else {
          let sumErr = 0;
          for (let p = 0; p < w * h; p++) {
            sumErr += Math.abs(dec.data[p * 4] - 64);
            sumErr += Math.abs(dec.data[p * 4 + 1] - 192);
            sumErr += Math.abs(dec.data[p * 4 + 2] - 128);
          }
          const meanErr = sumErr / (w * h * 3);
          assert.ok(meanErr <= 24, `DXT1 NPOT mean channel error ${meanErr} > 24`);
        }
      }
    }
  },
});

defineTest({
  id: 'T2-F04-04',
  tier: 2,
  features: [4],
  kind: 'core',
  title: 'DDS decoder rejects empty buffer, wrong magic, truncated header, and truncated payload',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['decodeDds']);

    const wrongMagic = new Uint8Array(128);
    wrongMagic.set(new TextEncoder().encode('PNG '), 0);

    const validDds = fixtures.buildDds({ width: 16, height: 16, format: 'DXT1', mipmaps: true });
    const truncatedHeader = validDds.slice(0, 64);
    const truncatedPayload = fixtures.buildDds({
      width: 16,
      height: 16,
      format: 'DXT1',
      mipmaps: false,
      truncateBytes: 16,
    });

    const badInputs = [
      ['empty', new Uint8Array(0)],
      ['wrong-magic', wrongMagic],
      ['truncated-header-64B', truncatedHeader],
      ['truncated-payload-16B', truncatedPayload],
    ];

    for (const [label, buf] of badInputs) {
      assert.throws(
        () => core.decodeDds(buf),
        (err) => err instanceof Error && err.message.trim().length > 0,
        `${label}: decodeDds must throw Error with non-empty message`
      );
    }
  },
});

defineTest({
  id: 'T2-F04-05',
  tier: 2,
  features: [4],
  kind: 'core',
  title: 'PNG decoder rejects corrupted CRC, bad signature, truncated IDAT, and decodes 1x1 bit-exact',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['encodePng', 'decodePng']);

    const corruptCrc = fixtures.buildPng({ width: 4, height: 4, corruptCrc: true });
    const badSig = fixtures.buildPng({ width: 4, height: 4 });
    badSig[0] = 0x00;
    const truncatedIdat = fixtures.buildPng({ width: 8, height: 8, truncateBytes: 16 });
    const empty = new Uint8Array(0);

    for (const [label, buf] of [
      ['corrupt-crc', corruptCrc],
      ['bad-signature', badSig],
      ['truncated-idat', truncatedIdat],
      ['empty', empty],
    ]) {
      assert.throws(
        () => core.decodePng(buf),
        (err) => err instanceof Error && err.message.trim().length > 0,
        `${label}: decodePng must throw Error with non-empty message`
      );
    }

    const px1x1 = makeRgbaImage(1, 1, () => [12, 34, 56, 200]);
    const pngBytes = core.encodePng(px1x1);
    const inspected = fixtures.inspectPng(pngBytes);
    assert.equal(inspected.valid, true, `1x1 PNG invalid: ${inspected.error}`);
    assert.equal(inspected.width, 1);
    assert.equal(inspected.height, 1);

    const decoded = core.decodePng(pngBytes);
    assert.equal(decoded.width, 1);
    assert.equal(decoded.height, 1);
    assert.deepEqual(Array.from(decoded.data), [12, 34, 56, 200]);
  },
});

/* ============================================================================
 * F05 — Vanilla AC Shaders Boundary & Negative Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F05-01',
  tier: 2,
  features: [5],
  kind: 'core',
  title: 'Validator flags renderable mesh material with zero txDiffuse texture mapping',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({
      kn5Opts: {
        customMaterials: [
          {
            name: 'mat_no_diffuse',
            shaderName: 'ksPerPixel',
            blendMode: 0,
            alphaTested: 0,
            depthMode: 0,
            properties: [{ name: 'ksAmbient', valueA: 0.4 }],
            textureMappings: [],
          },
        ],
      },
    });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.ok(
      hasIssueMatching(allIssues(report), /diffuse|txdiffuse|texture|mapping|material/i),
      `Expected validator issue for renderable material missing txDiffuse; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F05-02',
  tier: 2,
  features: [5],
  kind: 'core',
  title: 'Validator flags material referencing dangling texture absent from KN5 pool',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({
      kn5Opts: {
        customMaterials: [
          {
            name: 'mat_dangling',
            shaderName: 'ksPerPixel',
            blendMode: 0,
            alphaTested: 0,
            depthMode: 0,
            properties: [{ name: 'ksAmbient', valueA: 0.4 }],
            textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'nonexistent.dds' }],
          },
        ],
      },
    });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.ok(
      hasIssueMatching(allIssues(report), /nonexistent|dangling|missing.*texture|unresolved|texture/i),
      `Expected validator issue for dangling texture "nonexistent.dds"; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F05-03',
  tier: 2,
  features: [5],
  kind: 'core',
  title: 'Validator flags non-vanilla CSP custom shader under vanilla target but tolerates under csp',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({
      kn5Opts: {
        customMaterials: [
          {
            name: 'mat_csp_only',
            shaderName: 'ksPerPixel_csp_custom',
            blendMode: 0,
            alphaTested: 0,
            depthMode: 0,
            properties: [{ name: 'ksAmbient', valueA: 0.4 }],
            textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'asphalt.dds' }],
          },
        ],
      },
    });

    const vanillaReport = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const cspReport = core.validateTrackBundle(bundle, { target: 'csp' });

    assert.ok(
      hasIssueMatching(allIssues(vanillaReport), /shader|vanilla|ksperpixel_csp_custom/i),
      `Vanilla target must flag non-vanilla shader "ksPerPixel_csp_custom"; got: ${JSON.stringify(allIssues(vanillaReport))}`
    );
    assert.equal(
      hasIssueMatching(cspReport.errors ?? [], /shader|ksperpixel_csp_custom/i),
      false,
      `CSP target must NOT emit fatal error for custom shader; errors: ${JSON.stringify(cspReport.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F05-04',
  tier: 2,
  features: [5],
  kind: 'core',
  title: 'KN5 codec round-trips zero-property zero-mapping material on invisible physics collider',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5']);

    const roadVerts = [
      { pos: [-5, 0, -5], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
      { pos: [5, 0, -5], normal: [0, 1, 0], uv: [1, 0], tangent: [1, 0, 0] },
      { pos: [-5, 0, 5], normal: [0, 1, 0], uv: [0, 1], tangent: [1, 0, 0] },
      { pos: [5, 0, 5], normal: [0, 1, 0], uv: [1, 1], tangent: [1, 0, 0] },
    ];
    const rootNode = makeDummy('ROOT', [
      makeSimpleMesh('1ROAD', roadVerts, [0, 2, 1, 1, 2, 3], {
        materialId: 0,
        active: 1,
        isVisible: 0,
        isRenderable: 0,
      }),
      makeDummy('AC_PIT_0'),
    ]);

    const rawBytes = fixtures.buildKn5({
      version: 5,
      customTextures: [],
      customMaterials: [
        {
          name: 'mat_phys_only',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: 0,
          depthMode: 0,
          properties: [],
          textureMappings: [],
        },
      ],
      rootNode,
    });

    const parsed = core.parseKn5(rawBytes);
    assert.equal(parsed.ok, true, `parseKn5 failed: ${parsed.error}`);

    const outBytes = core.writeKn5(parsed.scene);
    const info = fixtures.inspectKn5Binary(outBytes);
    assert.equal(info.valid, true, `inspectKn5Binary failed: ${info.error}`);
    assert.equal(info.exactEof, true);

    const reparsed = core.parseKn5(outBytes);
    assert.equal(reparsed.ok, true);
    assert.equal(reparsed.bytesRead, outBytes.byteLength);

    assert.equal(info.materials.length, 1);
    assert.equal(info.materials[0].name, 'mat_phys_only');
    assert.equal(info.materials[0].propertyCount, 0);
    assert.equal(info.materials[0].textureMappingCount, 0);

    const road = info.nodes.find((n) => n.name === '1ROAD');
    assert.ok(road);
    assert.equal(road.isRenderable, 0);
    assert.equal(road.active, 1);
  },
});

defineTest({
  id: 'T2-F05-05',
  tier: 2,
  features: [5],
  kind: 'core',
  title: '[EDGE-19] Validator flags embedded ac_crew.dds pit-board texture override',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('AC_CREW_DDS_OVERRIDE');
    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });

    assert.ok(
      hasIssueMatching(allIssues(report), /ac_crew|crew\.dds|pannello|pit\s*board/i),
      `Expected validator issue flagging ac_crew.dds override; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

/* ============================================================================
 * F11 — Optional .glb (glTF 2.0) Exporter Boundary & Negative Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F11-01',
  tier: 2,
  features: [11],
  kind: 'core',
  title: 'GLB exporter produces valid glTF 2.0 for Dummy-only scene with zero meshes and textures',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'exportKn5ToGlb']);

    const dummyKn5 = fixtures.buildKn5({
      version: 5,
      includeRoad: false,
      includeSpawns: true,
      customTextures: [],
      customMaterials: [],
    });

    const parsed = core.parseKn5(dummyKn5);
    assert.equal(parsed.ok, true, `Dummy-only KN5 parse failed: ${parsed.error}`);

    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `Dummy-only GLB invalid: ${info.error}`);
    assert.equal(info.magic, AC_LIMITS.GLB_MAGIC);
    assert.equal(info.version, 2);
    assert.equal(info.aligned4, true);
    assert.equal(info.exactLength, true);
    assert.equal(info.gltfJson.asset?.version, '2.0');
    assert.ok(
      Array.isArray(info.gltfJson.nodes) && info.gltfJson.nodes.length >= 1,
      'Expected >= 1 node in Dummy-only glTF JSON'
    );
  },
});

defineTest({
  id: 'T2-F11-02',
  tier: 2,
  features: [11],
  kind: 'core',
  title: 'GLB exporter degrades gracefully when material references missing or corrupted texture',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'exportKn5ToGlb']);

    const tri = [
      { pos: [0, 0, 0], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
      { pos: [4, 0, 0], normal: [0, 1, 0], uv: [1, 0], tangent: [1, 0, 0] },
      { pos: [2, 0, 4], normal: [0, 1, 0], uv: [0.5, 1], tangent: [1, 0, 0] },
    ];
    const rootNode = makeDummy('ROOT', [
      makeSimpleMesh('MESH_MISSING_TEX', tri, [0, 2, 1], { materialId: 0 }),
      makeSimpleMesh('MESH_CORRUPT_TEX', tri, [0, 2, 1], { materialId: 1 }),
    ]);

    const kn5Bytes = fixtures.buildKn5({
      version: 5,
      customTextures: [
        { type: 1, name: 'corrupt.dds', data: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4]) },
      ],
      customMaterials: [
        {
          name: 'mat_missing',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: 0,
          depthMode: 0,
          properties: [{ name: 'ksAmbient', valueA: 0.4 }],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'missing.dds' }],
        },
        {
          name: 'mat_corrupt',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: 0,
          depthMode: 0,
          properties: [{ name: 'ksAmbient', valueA: 0.4 }],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'corrupt.dds' }],
        },
      ],
      rootNode,
    });

    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);

    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `GLB invalid after degraded textures: ${info.error}`);
    assert.equal(info.aligned4, true);
    assert.equal(info.exactLength, true);
    assert.ok(
      Array.isArray(info.gltfJson.meshes) && info.gltfJson.meshes.length >= 1,
      'Expected meshes to survive degraded texture export'
    );
    assert.ok(
      info.images.every((img) => !img.isDds),
      'GLB must NEVER embed raw DDS bytes'
    );
  },
});

defineTest({
  id: 'T2-F11-03',
  tier: 2,
  features: [11],
  kind: 'core',
  title: 'GLB exporter handles >65,535 indices and odd non-4-byte-aligned index buffers with proper alignment',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'exportKn5ToGlb']);

    // Mesh A: 500 vertices, 66,000 indices (22,000 non-degenerate triangles, uint16-safe vertex indices)
    const vertsA = new Array(500);
    for (let i = 0; i < 500; i++) {
      const a = (i / 500) * Math.PI * 2;
      vertsA[i] = {
        pos: [Math.cos(a) * 20, (i % 5) * 0.2, Math.sin(a) * 20],
        normal: [0, 1, 0],
        uv: [i / 500, (i % 2)],
        tangent: [1, 0, 0],
      };
    }
    const indicesA = new Array(66_000);
    for (let t = 0; t < 22_000; t++) {
      const i0 = t % 497;
      const i1 = (i0 + 1) % 500;
      const i2 = (i0 + 2) % 500;
      indicesA[t * 3] = i0;
      indicesA[t * 3 + 1] = i1;
      indicesA[t * 3 + 2] = i2;
    }

    // Mesh B: 3 vertices, 3 indices (6 bytes uint16 -> non-4-byte aligned length!)
    const vertsB = [
      { pos: [30, 0, 0], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
      { pos: [34, 0, 0], normal: [0, 1, 0], uv: [1, 0], tangent: [1, 0, 0] },
      { pos: [32, 0, 4], normal: [0, 1, 0], uv: [0.5, 1], tangent: [1, 0, 0] },
    ];
    const indicesB = [0, 2, 1];

    const rootNode = makeDummy('ROOT', [
      makeSimpleMesh('LARGE_IDX_MESH', vertsA, indicesA, { boundingSphereRadius: 25 }),
      makeSimpleMesh('ODD_IDX_MESH', vertsB, indicesB, { boundingSphereRadius: 10 }),
    ]);

    const kn5Bytes = fixtures.buildKn5({ version: 5, rootNode });
    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);

    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `GLB invalid: ${info.error}`);
    assert.equal(info.aligned4, true);
    assert.equal(info.exactLength, true);
    assert.equal(info.hasBinChunk, true);
    assert.equal(info.binChunkLength % 4, 0, 'BIN chunk length must be 4-byte aligned');

    const bufferViews = info.gltfJson.bufferViews ?? [];
    const accessors = info.gltfJson.accessors ?? [];
    for (let i = 0; i < accessors.length; i++) {
      const acc = accessors[i];
      if (acc.bufferView == null) continue;
      const bv = bufferViews[acc.bufferView];
      const effectiveOffset = (bv?.byteOffset ?? 0) + (acc.byteOffset ?? 0);
      const compSize = gltfComponentByteSize(acc.componentType);
      assert.equal(
        effectiveOffset % compSize,
        0,
        `Accessor ${i} (componentType=${acc.componentType}) offset ${effectiveOffset} not aligned to ${compSize} bytes`
      );
    }

    let totalIndices = 0;
    for (const mesh of info.gltfJson.meshes ?? []) {
      for (const prim of mesh.primitives ?? []) {
        if (prim.indices != null) {
          const acc = accessors[prim.indices];
          assert.ok(
            acc.componentType === 5123 || acc.componentType === 5125,
            `Index accessor must be uint16 (5123) or uint32 (5125), got ${acc.componentType}`
          );
          totalIndices += acc.count;
        }
      }
    }
    assert.ok(
      totalIndices >= 66_000,
      `Expected >= 66,000 total indices in GLB, got ${totalIndices}`
    );
  },
});

defineTest({
  id: 'T2-F11-04',
  tier: 2,
  features: [11],
  kind: 'core',
  title: 'GLB exporter preserves Unicode/special node names, depth-8 hierarchy, and 0x20 JSON padding',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'exportKn5ToGlb']);

    const leafName = 'Mesh_日本語_é_"q"';
    const tri = [
      { pos: [0, 0, 0], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
      { pos: [2, 0, 0], normal: [0, 1, 0], uv: [1, 0], tangent: [1, 0, 0] },
      { pos: [1, 0, 2], normal: [0, 1, 0], uv: [0.5, 1], tangent: [1, 0, 0] },
    ];
    let current = makeSimpleMesh(leafName, tri, [0, 2, 1]);
    for (let lvl = 7; lvl >= 0; lvl--) {
      current = makeDummy(`LVL_${lvl}`, [current]);
    }

    const kn5Bytes = fixtures.buildKn5({ version: 5, rootNode: current });
    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);

    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `GLB invalid: ${info.error}`);
    assert.equal(info.aligned4, true);
    assert.equal(info.exactLength, true);
    assert.equal(info.jsonChunkLength % 4, 0);

    // glTF 2.0 §4.4.3.1: JSON chunk MUST be padded with trailing 0x20 space bytes, never 0x00
    const jsonBytes = glb.subarray(20, 20 + info.jsonChunkLength);
    for (let i = 0; i < jsonBytes.byteLength; i++) {
      assert.notEqual(jsonBytes[i], 0x00, `JSON chunk contains forbidden 0x00 byte at index ${i}`);
    }
    const lastBrace = jsonBytes.lastIndexOf(0x7d); // '}'
    assert.ok(lastBrace > 0);
    for (let i = lastBrace + 1; i < jsonBytes.byteLength; i++) {
      assert.equal(
        jsonBytes[i],
        0x20,
        `JSON chunk padding byte at ${i} must be 0x20 space, got 0x${jsonBytes[i].toString(16)}`
      );
    }

    const names = (info.gltfJson.nodes ?? []).map((n) => n.name);
    assert.ok(
      names.includes(leafName),
      `Expected Unicode leaf node "${leafName}" in glTF nodes: ${names.join(', ')}`
    );

    const maxDepth = computeGltfMaxDepth(info.gltfJson);
    assert.ok(maxDepth >= 8, `Expected glTF node hierarchy depth >= 8, got ${maxDepth}`);
  },
});

defineTest({
  id: 'T2-F11-05',
  tier: 2,
  features: [11],
  kind: 'core',
  title: 'GLB exporter sanitizes NaN vertex coordinates and zero normals so glTF accessors stay finite',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'exportKn5ToGlb']);

    const vertices = [
      { pos: [Number.NaN, 0, 0], normal: [0, 1, 0], uv: [0, 0], tangent: [1, 0, 0] },
      { pos: [5, 0, 0], normal: [0, 0, 0], uv: [1, 0], tangent: [1, 0, 0] },
      { pos: [-5, 0, 5], normal: [0, 1, 0], uv: [0, 0.5], tangent: [1, 0, 0] },
      { pos: [5, 0, 5], normal: [0, 1, 0], uv: [1, 0.5], tangent: [1, 0, 0] },
      { pos: [-5, 0, 10], normal: [0, 1, 0], uv: [0, 1], tangent: [1, 0, 0] },
      { pos: [5, 0, 10], normal: [0, 1, 0], uv: [1, 1], tangent: [1, 0, 0] },
    ];
    const indices = [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5];
    const rootNode = makeDummy('ROOT', [makeSimpleMesh('NAN_MESH', vertices, indices)]);

    const kn5Bytes = fixtures.buildKn5({ version: 5, rootNode });
    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true);

    const glb = core.exportKn5ToGlb(parsed.scene);
    const info = fixtures.inspectGlb(glb);
    assert.equal(info.valid, true, `GLB invalid after NaN sanitization: ${info.error}`);
    assert.equal(info.aligned4, true);
    assert.equal(info.exactLength, true);

    const jsonText = DEC.decode(glb.subarray(20, 20 + info.jsonChunkLength));
    assert.equal(/\bNaN\b|\bInfinity\b/.test(jsonText), false, 'glTF JSON must contain zero NaN/Infinity tokens');

    for (let i = 0; i < (info.gltfJson.accessors ?? []).length; i++) {
      const acc = info.gltfJson.accessors[i];
      for (const boundKey of ['min', 'max']) {
        if (Array.isArray(acc[boundKey])) {
          for (const val of acc[boundKey]) {
            assert.ok(
              typeof val === 'number' && Number.isFinite(val),
              `Accessor ${i}.${boundKey} contains non-finite value: ${String(val)}`
            );
          }
        }
      }
    }
  },
});
