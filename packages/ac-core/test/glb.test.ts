import { describe, expect, it } from 'vitest';
import { strFromU8 } from 'fflate';
import {
  computeBoundingSphere,
  decodePng,
  encodeDds,
  exportKn5ToGlb,
  isPngSignature,
  type Kn5MeshNode,
  type Kn5Scene,
} from '../src/index.js';

function makeIdentity(tx = 0, ty = 0, tz = 0): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ]);
}

describe('glTF 2.0 binary (.glb) exporter', () => {
  it('emits valid GLB header, 4-byte aligned JSON/BIN chunks, POSITION min/max, and DDS->PNG texture conversion', () => {
    const texData = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < 64; i++) {
      texData[i * 4] = 200;
      texData[i * 4 + 1] = 50;
      texData[i * 4 + 2] = 30;
      texData[i * 4 + 3] = 255;
    }
    const ddsBytes = encodeDds({ width: 8, height: 8, data: texData }, { format: 'DXT5', mipmaps: true });

    const positions = new Float32Array([-5, 0, -2, 5, 0, -2, 5, 1, 8, -5, 1, 8]);
    const sphere = computeBoundingSphere(positions);
    const roadMesh: Kn5MeshNode = {
      nodeClass: 2,
      name: 'VIS_ROAD_0',
      active: true,
      castShadows: false,
      isVisible: true,
      isTransparent: false,
      vertexCount: 4,
      positions,
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
      indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
      materialId: 0,
      layer: 0,
      lodIn: 0,
      lodOut: 0,
      boundingSphereCenter: sphere.center,
      boundingSphereRadius: sphere.radius,
      isRenderable: true,
      children: [],
    };

    const emptyMesh: Kn5MeshNode = {
      ...roadMesh,
      name: 'EMPTY_MESH',
      vertexCount: 0,
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      tangents: new Float32Array(0),
      indices: new Uint16Array(0),
    };

    const scene: Kn5Scene = {
      version: 5,
      textures: [{ type: 1, name: 'asphalt.dds', data: ddsBytes }],
      materials: [
        {
          name: 'MAT_ASPHALT',
          shaderName: 'ksPerPixel',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [
            {
              name: 'ksSpecularEXP',
              valueA: 50,
              valueB: [0, 0],
              valueC: [0, 0, 0],
              valueD: [0, 0, 0, 0],
            },
          ],
          textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName: 'ASPHALT.DDS' }],
        },
      ],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: makeIdentity(),
        children: [
          roadMesh,
          emptyMesh,
          { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(10, 0.5, 20), children: [] },
        ],
      },
    };

    const glb = exportKn5ToGlb(scene);
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);

    // 12-byte GLB header
    expect(view.getUint32(0, true)).toBe(0x46546c67); // "glTF"
    expect(view.getUint32(4, true)).toBe(2);
    expect(view.getUint32(8, true)).toBe(glb.byteLength);

    // Chunk 0: JSON
    const jsonLen = view.getUint32(12, true);
    expect(jsonLen % 4).toBe(0);
    expect(view.getUint32(16, true)).toBe(0x4e4f534a); // "JSON"
    const jsonStr = strFromU8(glb.subarray(20, 20 + jsonLen)).trim();
    const gltf = JSON.parse(jsonStr) as {
      asset: { version: string };
      nodes: { name: string; matrix?: number[]; mesh?: number }[];
      meshes: { name: string; primitives: { attributes: { POSITION: number }; material?: number }[] }[];
      accessors: { min?: number[]; max?: number[]; count: number }[];
      bufferViews: { byteOffset: number; byteLength: number }[];
      images: { bufferView: number; mimeType: string }[];
      materials: { pbrMetallicRoughness: { baseColorTexture?: { index: number } } }[];
    };

    expect(gltf.asset.version).toBe('2.0');
    expect(gltf.meshes).toHaveLength(1); // Empty mesh omitted cleanly!
    expect(gltf.nodes.find((n) => n.name === 'EMPTY_MESH')?.mesh).toBeUndefined();
    const pitNode = gltf.nodes.find((n) => n.name === 'AC_PIT_0');
    expect(pitNode?.matrix?.[12]).toBeCloseTo(10, 5);
    expect(pitNode?.matrix?.[14]).toBeCloseTo(20, 5);

    const posAccIdx = gltf.meshes[0]!.primitives[0]!.attributes.POSITION;
    const posAcc = gltf.accessors[posAccIdx]!;
    expect(posAcc.min).toEqual([-5, 0, -2]);
    expect(posAcc.max).toEqual([5, 1, 8]);

    // Chunk 1: BIN
    const binStart = 20 + jsonLen;
    const binLen = view.getUint32(binStart, true);
    expect(binLen % 4).toBe(0);
    expect(view.getUint32(binStart + 4, true)).toBe(0x004e4942); // "BIN\0"
    const binData = glb.subarray(binStart + 8, binStart + 8 + binLen);

    // Verify embedded DDS was converted to valid PNG inside BIN
    expect(gltf.images).toHaveLength(1);
    expect(gltf.images[0]!.mimeType).toBe('image/png');
    expect(gltf.materials[0]!.pbrMetallicRoughness.baseColorTexture?.index).toBe(0);
    const imgBv = gltf.bufferViews[gltf.images[0]!.bufferView]!;
    const pngBytes = binData.subarray(imgBv.byteOffset, imgBv.byteOffset + imgBv.byteLength);
    expect(isPngSignature(pngBytes)).toBe(true);
    const decodedPng = decodePng(pngBytes);
    expect(decodedPng.width).toBe(8);
    expect(decodedPng.height).toBe(8);
  });
});
