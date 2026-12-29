import { describe, expect, it } from 'vitest';
import {
  BinaryWriter,
  KN5_MAGIC,
  computeBoundingSphere,
  detectKn5Encryption,
  encodeDds,
  parseKn5,
  sanitizeKn5Scene,
  writeKn5,
  type Kn5DummyNode,
  type Kn5Material,
  type Kn5MeshNode,
  type Kn5Scene,
  type Kn5SkinnedMeshNode,
} from '../src/index.js';

function makeIdentity(tx = 0, ty = 0, tz = 0): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ]);
}

function makeSampleDds(w = 8, h = 8): Uint8Array {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 100;
    data[i * 4 + 1] = 120;
    data[i * 4 + 2] = 140;
    data[i * 4 + 3] = 255;
  }
  return encodeDds({ width: w, height: h, data }, { format: 'DXT5', mipmaps: true });
}

function makeQuadMesh(name: string, materialId = 0): Kn5MeshNode {
  const positions = new Float32Array([
    0, 0, 0,
    10, 0, 0,
    10, 0, 10,
    0, 0, 10,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const tangents = new Float32Array([
    1, 0, 0,
    1, 0, 0,
    1, 0, 0,
    1, 0, 0,
  ]);
  const indices = new Uint16Array([0, 2, 1, 0, 3, 2]);
  const sphere = computeBoundingSphere(positions);
  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: true,
    isTransparent: false,
    vertexCount: 4,
    positions,
    normals,
    uvs,
    tangents,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: sphere.center,
    boundingSphereRadius: sphere.radius,
    isRenderable: true,
    children: [],
  };
}

function makeBasicScene(): Kn5Scene {
  const mat: Kn5Material = {
    name: 'MAT_ROAD',
    shaderName: 'ksPerPixelNM',
    blendMode: 0,
    alphaTested: false,
    depthMode: 0,
    properties: [
      {
        name: 'ksAmbient',
        valueA: 0.4,
        valueB: [0.1, 0.2],
        valueC: [0.3, 0.4, 0.5],
        valueD: [0.6, 0.7, 0.8, 0.9],
      },
      {
        name: 'ksDiffuse',
        valueA: 0.5,
        valueB: [0, 0],
        valueC: [0, 0, 0],
        valueD: [0, 0, 0, 0],
      },
    ],
    textureMappings: [
      { slotName: 'txDiffuse', txSlot: 0, textureName: 'road_d.dds' },
    ],
  };

  const skinned: Kn5SkinnedMeshNode = {
    nodeClass: 3,
    name: 'FLAG_SKINNED',
    active: true,
    castShadows: true,
    isVisible: true,
    isTransparent: false,
    bones: [
      { name: 'BONE_0', transform: makeIdentity(1, 2, 3) },
      { name: 'BONE_1', transform: makeIdentity(4, 5, 6) },
    ],
    vertexCount: 3,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
    weights: new Float32Array([
      1, 0, 0, 0,
      0.5, 0.5, 0, 0,
      0, 1, 0, 0,
    ]),
    boneIndices: new Float32Array([
      0, -1, -1, -1,
      0, 1, -1, -1,
      1, -1, -1, -1,
    ]),
    indices: new Uint16Array([0, 1, 2]),
    materialId: 0,
    layer: 1,
    lodIn: 5.5,
    lodOut: 250.25,
    boundingSphereCenter: [0, 0, 0],
    boundingSphereRadius: 1,
    isRenderable: true,
    children: [],
  };

  const spawnDummy: Kn5DummyNode = {
    nodeClass: 1,
    name: 'AC_PIT_0',
    active: true,
    transform: makeIdentity(12.5, 0.75, -42.25),
    children: [],
  };

  return {
    version: 5,
    textures: [{ type: 1, name: 'road_d.dds', data: makeSampleDds(8, 8) }],
    materials: [mat],
    root: {
      nodeClass: 1,
      name: 'ROOT',
      active: true,
      transform: makeIdentity(),
      children: [makeQuadMesh('1ROAD_0', 0), spawnDummy, skinned],
    },
  };
}

describe('KN5 v5/v6 binary codec & sanitizer', () => {
  it('round-trips Dummies, StaticMeshes, and SkinnedMeshes (exact 16B trailer) to exact EOF', () => {
    const scene = makeBasicScene();
    const bytes = writeKn5(scene);
    const parsed = parseKn5(bytes);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.bytesRead).toBe(bytes.byteLength);
    expect(parsed.scene.version).toBe(5);
    expect(parsed.scene.textures).toHaveLength(1);
    expect(parsed.scene.textures[0]!.name).toBe('road_d.dds');
    expect(parsed.scene.materials).toHaveLength(1);

    const mat = parsed.scene.materials[0]!;
    expect(mat.shaderName).toBe('ksPerPixelNM');
    expect(mat.depthMode).toBe(0);
    expect(mat.properties[0]!.valueA).toBeCloseTo(0.4, 5);
    expect(mat.properties[0]!.valueB[1]).toBeCloseTo(0.2, 5);
    expect(mat.properties[0]!.valueC[2]).toBeCloseTo(0.5, 5);
    expect(mat.properties[0]!.valueD[3]).toBeCloseTo(0.9, 5);

    const road = parsed.scene.root.children[0] as Kn5MeshNode;
    expect(road.nodeClass).toBe(2);
    expect(road.vertexCount).toBe(4);
    expect(Array.from(road.indices)).toEqual([0, 2, 1, 0, 3, 2]);

    const pit = parsed.scene.root.children[1] as Kn5DummyNode;
    expect(pit.nodeClass).toBe(1);
    expect(pit.transform[12]).toBeCloseTo(12.5, 5);
    expect(pit.transform[13]).toBeCloseTo(0.75, 5);
    expect(pit.transform[14]).toBeCloseTo(-42.25, 5);

    const skin = parsed.scene.root.children[2] as Kn5SkinnedMeshNode;
    expect(skin.nodeClass).toBe(3);
    expect(skin.bones).toHaveLength(2);
    expect(skin.bones[1]!.transform[12]).toBeCloseTo(4, 5);
    expect(skin.boneIndices[1]).toBe(-1);
    expect(skin.boneIndices[5]).toBe(1);
    expect(skin.weights[4]).toBeCloseTo(0.5, 5);
    expect(skin.lodIn).toBeCloseTo(5.5, 5);
    expect(skin.lodOut).toBeCloseTo(250.25, 5);
    expect(skin.skinnedExtraBytes?.byteLength).toBe(8);
  });

  it('parses synthetic KN5 v6 files with zero AND non-zero unknownV6 cleanly without false encryption flag', () => {
    const v5Bytes = writeKn5(makeBasicScene());

    for (const unknownVal of [0, 673425]) {
      // Splice version=6 + int32(unknownVal) after "sc6969"
      const v6Bytes = new Uint8Array(v5Bytes.byteLength + 4);
      v6Bytes.set(v5Bytes.subarray(0, 6), 0);
      const view = new DataView(v6Bytes.buffer);
      view.setInt32(6, 6, true);
      view.setInt32(10, unknownVal, true);
      v6Bytes.set(v5Bytes.subarray(10), 14);

      const parsed = parseKn5(v6Bytes);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.scene.version).toBe(6);
      expect(parsed.scene.unknownV6).toBe(unknownVal);
      expect(parsed.bytesRead).toBe(v6Bytes.byteLength);
    }
  });

  it('detects CSP KN5ENC trailing marker and header marker without throwing', () => {
    const v5Bytes = writeKn5(makeBasicScene());
    const marker = '__AC_SHADERS_PATCH_KN5ENC_v1__';
    const encBlob = new Uint8Array(v5Bytes.byteLength + 64);
    encBlob.set(v5Bytes, 0);
    for (let i = 0; i < marker.length; i++) {
      encBlob[v5Bytes.byteLength + 16 + i] = marker.charCodeAt(i);
    }

    expect(detectKn5Encryption(encBlob).encrypted).toBe(true);
    const parsed = parseKn5(encBlob);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.encrypted).toBe(true);
    }

    // Also test non-sc6969 header with KN5ENC marker
    const hdrMarker = new Uint8Array(32);
    const prefix = 'KN5ENC_LOCKED_FILE';
    for (let i = 0; i < prefix.length; i++) hdrMarker[i] = prefix.charCodeAt(i);
    expect(detectKn5Encryption(hdrMarker).encrypted).toBe(true);
    const parsedHdr = parseKn5(hdrMarker);
    expect(parsedHdr.ok).toBe(false);
    if (!parsedHdr.ok) {
      expect(parsedHdr.encrypted).toBe(true);
    }
  });

  it('rejects corrupt, truncated, or unexpected trailing bytes without throwing', () => {
    const v5Bytes = writeKn5(makeBasicScene());

    const truncated = parseKn5(v5Bytes.subarray(0, Math.floor(v5Bytes.byteLength / 2)));
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.encrypted).toBe(false);

    const trailing = new Uint8Array(v5Bytes.byteLength + 5);
    trailing.set(v5Bytes, 0);
    trailing.set([1, 2, 3, 4, 5], v5Bytes.byteLength);
    const trailingRes = parseKn5(trailing);
    expect(trailingRes.ok).toBe(false);
    if (!trailingRes.ok) {
      expect(trailingRes.encrypted).toBe(false);
      expect(trailingRes.error).toContain('trailing bytes');
    }

    const badMagic = parseKn5(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(badMagic.ok).toBe(false);
    if (!badMagic.ok) expect(badMagic.encrypted).toBe(false);
  });

  it('reads type=0 inactive texture slots in both AcTools and empty-slot layouts', () => {
    const w = new BinaryWriter(512);
    w.writeAscii(KN5_MAGIC);
    w.writeI32(5);
    w.writeI32(2); // 2 textures: 1 AcTools empty type=0, 1 active type=1
    w.writeI32(0);
    w.writeString('empty.dds');
    w.writeU32(0);
    w.writeI32(1);
    w.writeString('real.dds');
    const dds = makeSampleDds(4, 4);
    w.writeU32(dds.byteLength);
    w.writeBytes(dds);
    w.writeI32(0); // 0 materials
    // Root dummy
    w.writeI32(1);
    w.writeString('ROOT');
    w.writeI32(0);
    w.writeBool(true);
    w.writeF32Array(makeIdentity());

    const parsed = parseKn5(w.toUint8Array());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.scene.textures).toHaveLength(2);
      expect(parsed.scene.textures[0]!.type).toBe(0);
      expect(parsed.scene.textures[1]!.name).toBe('real.dds');
    }
  });

  it('auto-splits >65,535-vertex meshes, repairs zero normals, strips degenerate tris, and dedupes names', () => {
    // Build a 70,000-vertex mesh (35,000 triangles sharing pairs of vertices)
    const vCount = 70_000;
    const positions = new Float32Array(vCount * 3);
    const normals = new Float32Array(vCount * 3); // Leave ALL normals zero to test repair!
    const uvs = new Float32Array(vCount * 2);
    const tangents = new Float32Array(vCount * 3);

    for (let i = 0; i < vCount; i++) {
      positions[i * 3] = (i % 100) * 1.0;
      positions[i * 3 + 1] = 0;
      positions[i * 3 + 2] = Math.floor(i / 100) * 1.0;
      uvs[i * 2] = (i % 100) / 100;
      uvs[i * 2 + 1] = Math.floor(i / 100) / 700;
    }

    // Build triangles covering all 70,000 vertices + 2 degenerate triangles
    const idxList: number[] = [];
    for (let v = 0; v + 2 < vCount; v += 3) {
      // Slightly offset vertex 2 in Z/X so triangle is non-degenerate
      const z2 = positions[(v + 2) * 3 + 2]!;
      positions[(v + 2) * 3 + 2] = z2 + 0.5;
      idxList.push(v, v + 2, v + 1);
    }
    // Add degenerate triangles (repeated index + zero area)
    idxList.push(0, 0, 1, 1, 2, 1);

    const bigMesh: Kn5MeshNode = {
      nodeClass: 2,
      name: '1ROAD',
      active: true,
      castShadows: false,
      isVisible: true,
      isTransparent: false,
      vertexCount: vCount,
      positions,
      normals,
      uvs,
      tangents,
      indices: Uint32Array.from(idxList),
      materialId: 0,
      layer: 0,
      lodIn: 0,
      lodOut: 0,
      boundingSphereCenter: [0, 0, 0],
      boundingSphereRadius: 0,
      isRenderable: true,
      children: [],
    };

    const scene: Kn5Scene = {
      version: 5,
      textures: [{ type: 1, name: 'road.dds', data: makeSampleDds(4, 4) }],
      materials: [
        {
          name: 'MAT_ROAD',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'road.dds' }],
        },
      ],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: makeIdentity(),
        children: [
          bigMesh,
          // Duplicate node name test
          { nodeClass: 1, name: 'DUP_NODE', active: true, transform: makeIdentity(), children: [] },
          { nodeClass: 1, name: 'DUP_NODE', active: true, transform: makeIdentity(), children: [] },
        ],
      },
    };

    const { scene: sanitized, warnings } = sanitizeKn5Scene(scene);
    expect(warnings.some((w) => w.includes('Split oversized mesh'))).toBe(true);
    expect(warnings.some((w) => w.includes('degenerate triangle'))).toBe(true);
    expect(warnings.some((w) => w.includes('zero/non-finite normal'))).toBe(true);
    expect(warnings.some((w) => w.includes('Deduplicated'))).toBe(true);

    const roadParts = sanitized.root.children.filter(
      (n): n is Kn5MeshNode => n.nodeClass === 2 && n.name.startsWith('1ROAD_part')
    );
    expect(roadParts.length).toBeGreaterThanOrEqual(2);
    for (const part of roadParts) {
      expect(part.vertexCount).toBeLessThanOrEqual(65535);
      expect(part.indices).toBeInstanceOf(Uint16Array);
      expect(part.boundingSphereRadius).toBeGreaterThan(0);
      // Every repaired normal must be unit length
      for (let v = 0; v < Math.min(200, part.vertexCount); v++) {
        const len = Math.hypot(
          part.normals[v * 3]!,
          part.normals[v * 3 + 1]!,
          part.normals[v * 3 + 2]!
        );
        expect(len).toBeCloseTo(1, 4);
      }
    }

    // Verify full write + parse round-trip of the split scene
    const bytes = writeKn5(scene);
    const reparsed = parseKn5(bytes);
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      expect(reparsed.bytesRead).toBe(bytes.byteLength);
      const names = new Set<string>();
      const collect = (n: Kn5Scene['root'] | Kn5Scene['root']['children'][number]): void => {
        expect(names.has(n.name)).toBe(false);
        names.add(n.name);
        n.children.forEach(collect);
      };
      collect(reparsed.scene.root);
    }
  });
});
