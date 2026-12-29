import { strToU8 } from 'fflate';
import type { Kn5Material, Kn5MeshNode, Kn5Node, Kn5Scene, Kn5SkinnedMeshNode } from '../types/index.js';
import { DDS_MAGIC, decodeDds, decodePng, encodePng, isPngSignature } from '../dds/index.js';

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

const TARGET_ARRAY_BUFFER = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER = 34963;
const COMP_UNSIGNED_SHORT = 5123;
const COMP_UNSIGNED_INT = 5125;
const COMP_FLOAT = 5126;

class GlbBufferBuilder {
  private chunks: Uint8Array[] = [];
  private offset = 0;

  append(bytes: Uint8Array): { byteOffset: number; byteLength: number } {
    const pad = (4 - (this.offset & 3)) & 3;
    if (pad > 0) {
      this.chunks.push(new Uint8Array(pad));
      this.offset += pad;
    }
    const byteOffset = this.offset;
    this.chunks.push(bytes);
    this.offset += bytes.byteLength;
    return { byteOffset, byteLength: bytes.byteLength };
  }

  appendFloat32(arr: Float32Array): { byteOffset: number; byteLength: number } {
    // Copy to tightly packed little-endian buffer
    const bytes = new Uint8Array(arr.length * 4);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < arr.length; i++) {
      view.setFloat32(i * 4, arr[i]!, true);
    }
    return this.append(bytes);
  }

  appendUint16(arr: Uint16Array): { byteOffset: number; byteLength: number } {
    const bytes = new Uint8Array(arr.length * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < arr.length; i++) {
      view.setUint16(i * 2, arr[i]!, true);
    }
    return this.append(bytes);
  }

  appendUint32(arr: Uint32Array): { byteOffset: number; byteLength: number } {
    const bytes = new Uint8Array(arr.length * 4);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < arr.length; i++) {
      view.setUint32(i * 4, arr[i]!, true);
    }
    return this.append(bytes);
  }

  finish(): Uint8Array {
    const pad = (4 - (this.offset & 3)) & 3;
    const total = this.offset + pad;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of this.chunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return out;
  }
}

function isDdsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === DDS_MAGIC;
}

function getMatProp(mat: Kn5Material, name: string): Kn5Material['properties'][number] | undefined {
  const target = name.toLowerCase();
  return mat.properties.find((p) => p.name.toLowerCase() === target);
}

function findMatTextureSlot(mat: Kn5Material, slotName: string): string | undefined {
  const target = slotName.toLowerCase();
  const mapping = mat.textureMappings.find((m) => m.slotName.toLowerCase() === target);
  return mapping?.textureName;
}

const IDENTITY_MAT4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;

function sanitizeTransformMatrix(m: Float32Array): number[] {
  const out = new Array<number>(16);
  for (let i = 0; i < 16; i++) {
    const v = i < m.length ? m[i]! : IDENTITY_MAT4[i]!;
    out[i] = Number.isFinite(v) ? v : IDENTITY_MAT4[i]!;
  }
  return out;
}

function isIdentityMatrix(m: readonly number[] | Float32Array): boolean {
  if (m.length !== 16) return true;
  for (let i = 0; i < 16; i++) {
    const v = m[i]!;
    if (!Number.isFinite(v) || Math.abs(v - IDENTITY_MAT4[i]!) > 1e-6) return false;
  }
  return true;
}

/**
 * Exports a Kn5Scene to a strictly valid glTF 2.0 binary (`.glb`) file for Blender / Three.js.
 * Decodes embedded DX9 DDS textures into PNG (`image/png`) for universal tool compatibility.
 */
export function exportKn5ToGlb(scene: Kn5Scene): Uint8Array {
  const bin = new GlbBufferBuilder();

  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const images: Record<string, unknown>[] = [];
  const textures: Record<string, unknown>[] = [];
  const materials: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [];

  // Map lowercase KN5 texture name -> glTF texture index
  const textureIndexByName = new Map<string, number>();

  for (const tex of scene.textures) {
    if (tex.type === 0 || tex.data.byteLength === 0) {
      continue;
    }
    let pngBytes: Uint8Array | null = null;
    if (isPngSignature(tex.data)) {
      try {
        decodePng(tex.data);
        pngBytes = tex.data;
      } catch {
        pngBytes = null;
      }
    } else if (isDdsBytes(tex.data)) {
      try {
        const rgba = decodeDds(tex.data);
        pngBytes = encodePng(rgba);
      } catch {
        pngBytes = null;
      }
    }
    if (!pngBytes) {
      continue;
    }

    const slice = bin.append(pngBytes);
    const bvIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: slice.byteOffset,
      byteLength: slice.byteLength,
    });

    const imgIdx = images.length;
    images.push({
      name: tex.name,
      bufferView: bvIdx,
      mimeType: 'image/png',
    });

    const texIdx = textures.length;
    textures.push({
      name: tex.name,
      sampler: 0,
      source: imgIdx,
    });
    textureIndexByName.set(tex.name.toLowerCase(), texIdx);
  }

  // Materials
  for (const mat of scene.materials) {
    const pbr: Record<string, unknown> = {
      metallicFactor: 0,
      roughnessFactor: 0.7,
    };

    const specExpProp = getMatProp(mat, 'ksSpecularEXP');
    if (specExpProp && Number.isFinite(specExpProp.valueA)) {
      const exp = Math.max(1, specExpProp.valueA);
      // Map Blinn-Phong specular exponent -> roughness in [0.1, 0.95]
      const roughness = Math.max(0.1, Math.min(0.95, 1 - Math.min(1, Math.log10(exp) / 3)));
      pbr['roughnessFactor'] = Number(roughness.toFixed(4));
    }

    const diffuseTexName = findMatTextureSlot(mat, 'txDiffuse');
    if (diffuseTexName) {
      const tIdx = textureIndexByName.get(diffuseTexName.toLowerCase());
      if (tIdx !== undefined) {
        pbr['baseColorTexture'] = { index: tIdx };
      }
    }

    const gltfMat: Record<string, unknown> = {
      name: mat.name,
      pbrMetallicRoughness: pbr,
      extras: {
        shaderName: mat.shaderName,
        blendMode: mat.blendMode,
        alphaTested: mat.alphaTested,
        depthMode: mat.depthMode,
      },
    };

    const normalTexName = findMatTextureSlot(mat, 'txNormal') ?? findMatTextureSlot(mat, 'txDetailNM');
    if (normalTexName) {
      const tIdx = textureIndexByName.get(normalTexName.toLowerCase());
      if (tIdx !== undefined) {
        gltfMat['normalTexture'] = { index: tIdx };
      }
    }

    const emissiveProp = getMatProp(mat, 'ksEmissive');
    if (emissiveProp) {
      const er = Number.isFinite(emissiveProp.valueC[0]) ? Math.max(0, emissiveProp.valueC[0]) : 0;
      const eg = Number.isFinite(emissiveProp.valueC[1]) ? Math.max(0, emissiveProp.valueC[1]) : 0;
      const eb = Number.isFinite(emissiveProp.valueC[2]) ? Math.max(0, emissiveProp.valueC[2]) : 0;
      if (er > 0 || eg > 0 || eb > 0) {
        const maxC = Math.max(1, er, eg, eb);
        gltfMat['emissiveFactor'] = [er / maxC, eg / maxC, eb / maxC];
      }
    }

    if (mat.blendMode === 1) {
      gltfMat['alphaMode'] = 'BLEND';
    } else if (mat.alphaTested || mat.blendMode === 2) {
      gltfMat['alphaMode'] = 'MASK';
      const alphaRef = getMatProp(mat, 'ksAlphaRef');
      gltfMat['alphaCutoff'] =
        alphaRef && Number.isFinite(alphaRef.valueA) && alphaRef.valueA > 0
          ? Math.min(1, Math.max(0, alphaRef.valueA))
          : 0.5;
    }

    materials.push(gltfMat);
  }

  const addMeshPrimitive = (node: Kn5MeshNode | Kn5SkinnedMeshNode): number | undefined => {
    const vCount = Number.isFinite(node.vertexCount) ? Math.max(0, Math.floor(node.vertexCount)) : 0;
    if (vCount <= 0 || node.indices.length === 0) {
      return undefined;
    }

    // Filter to complete, strictly in-bounds triangles before allocating bufferViews
    const triCount = Math.floor(node.indices.length / 3);
    const validIndices: number[] = [];
    let maxIndex = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = node.indices[t * 3]!;
      const i1 = node.indices[t * 3 + 1]!;
      const i2 = node.indices[t * 3 + 2]!;
      if (i0 < vCount && i1 < vCount && i2 < vCount) {
        validIndices.push(i0, i1, i2);
        if (i0 > maxIndex) maxIndex = i0;
        if (i1 > maxIndex) maxIndex = i1;
        if (i2 > maxIndex) maxIndex = i2;
      }
    }
    if (validIndices.length === 0) {
      return undefined;
    }

    const cleanPositions = new Float32Array(vCount * 3);
    const cleanNormals = new Float32Array(vCount * 3);
    const cleanUvs = new Float32Array(vCount * 2);

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const pOff = i * 3;
      const rawX = pOff < node.positions.length ? node.positions[pOff]! : 0;
      const rawY = pOff + 1 < node.positions.length ? node.positions[pOff + 1]! : 0;
      const rawZ = pOff + 2 < node.positions.length ? node.positions[pOff + 2]! : 0;
      const x = Number.isFinite(rawX) ? rawX : 0;
      const y = Number.isFinite(rawY) ? rawY : 0;
      const z = Number.isFinite(rawZ) ? rawZ : 0;
      cleanPositions[pOff] = x;
      cleanPositions[pOff + 1] = y;
      cleanPositions[pOff + 2] = z;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;

      const rawNx = pOff < node.normals.length ? node.normals[pOff]! : 0;
      const rawNy = pOff + 1 < node.normals.length ? node.normals[pOff + 1]! : 0;
      const rawNz = pOff + 2 < node.normals.length ? node.normals[pOff + 2]! : 0;
      const nx = Number.isFinite(rawNx) ? rawNx : 0;
      const ny = Number.isFinite(rawNy) ? rawNy : 0;
      const nz = Number.isFinite(rawNz) ? rawNz : 0;
      const nLen = Math.hypot(nx, ny, nz);
      if (Number.isFinite(nLen) && nLen >= 1e-6) {
        cleanNormals[pOff] = nx / nLen;
        cleanNormals[pOff + 1] = ny / nLen;
        cleanNormals[pOff + 2] = nz / nLen;
      } else {
        cleanNormals[pOff] = 0;
        cleanNormals[pOff + 1] = 1;
        cleanNormals[pOff + 2] = 0;
      }

      const uvOff = i * 2;
      const rawU = uvOff < node.uvs.length ? node.uvs[uvOff]! : 0;
      const rawV = uvOff + 1 < node.uvs.length ? node.uvs[uvOff + 1]! : 0;
      cleanUvs[uvOff] = Number.isFinite(rawU) ? rawU : 0;
      cleanUvs[uvOff + 1] = Number.isFinite(rawV) ? rawV : 0;
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      minZ = 0;
      maxX = 0;
      maxY = 0;
      maxZ = 0;
    }

    // POSITION
    const posSlice = bin.appendFloat32(cleanPositions);
    const posBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: posSlice.byteOffset,
      byteLength: posSlice.byteLength,
      target: TARGET_ARRAY_BUFFER,
    });
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posBv,
      componentType: COMP_FLOAT,
      count: vCount,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    // NORMAL (guaranteed finite, unit-length, exact vCount * 3 floats)
    const normSlice = bin.appendFloat32(cleanNormals);
    const normBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: normSlice.byteOffset,
      byteLength: normSlice.byteLength,
      target: TARGET_ARRAY_BUFFER,
    });
    const normAcc = accessors.length;
    accessors.push({
      bufferView: normBv,
      componentType: COMP_FLOAT,
      count: vCount,
      type: 'VEC3',
    });

    // TEXCOORD_0 (KN5 DirectX V=0 top matches glTF 2.0 V=0 top 1-to-1; guaranteed exact vCount * 2 floats)
    const uvSlice = bin.appendFloat32(cleanUvs);
    const uvBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: uvSlice.byteOffset,
      byteLength: uvSlice.byteLength,
      target: TARGET_ARRAY_BUFFER,
    });
    const uvAcc = accessors.length;
    accessors.push({
      bufferView: uvBv,
      componentType: COMP_FLOAT,
      count: vCount,
      type: 'VEC2',
    });

    // INDICES (KN5 Right-Handed Y-Up CCW winding matches glTF 2.0 1-to-1)
    // Per glTF 2.0 §3.7.2.1, 0xFFFF is reserved in UNSIGNED_SHORT index accessors -> promote to UNSIGNED_INT.
    const useU32 = vCount > 65535 || maxIndex >= 65535;
    let idxSlice: { byteOffset: number; byteLength: number };
    let idxCompType: number;
    if (useU32) {
      idxSlice = bin.appendUint32(Uint32Array.from(validIndices));
      idxCompType = COMP_UNSIGNED_INT;
    } else {
      idxSlice = bin.appendUint16(Uint16Array.from(validIndices));
      idxCompType = COMP_UNSIGNED_SHORT;
    }

    const idxBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: idxSlice.byteOffset,
      byteLength: idxSlice.byteLength,
      target: TARGET_ELEMENT_ARRAY_BUFFER,
    });
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxBv,
      componentType: idxCompType,
      count: validIndices.length,
      type: 'SCALAR',
    });

    const primitive: Record<string, unknown> = {
      attributes: {
        POSITION: posAcc,
        NORMAL: normAcc,
        TEXCOORD_0: uvAcc,
      },
      indices: idxAcc,
      mode: 4, // TRIANGLES
    };

    if (node.materialId >= 0 && node.materialId < materials.length) {
      primitive['material'] = node.materialId;
    }

    const meshIdx = meshes.length;
    meshes.push({
      name: node.name,
      primitives: [primitive],
    });
    return meshIdx;
  };

  const visitNode = (node: Kn5Node): number => {
    const nodeIdx = nodes.length;
    const gltfNode: Record<string, unknown> = {
      name: node.name,
    };
    nodes.push(gltfNode);

    if (node.nodeClass === 1) {
      // KN5 row-major DirectX matrix [12,13,14]=translation has the exact 16-float memory order as glTF 2.0 column-major matrix
      const sanitizedMatrix = sanitizeTransformMatrix(node.transform);
      if (!isIdentityMatrix(sanitizedMatrix)) {
        gltfNode['matrix'] = sanitizedMatrix;
      }
      gltfNode['extras'] = {
        nodeClass: 1,
        active: node.active,
      };
    } else {
      const meshIdx = addMeshPrimitive(node);
      if (meshIdx !== undefined) {
        gltfNode['mesh'] = meshIdx;
      }
      gltfNode['extras'] = {
        nodeClass: node.nodeClass,
        active: node.active,
        castShadows: node.castShadows,
        isVisible: node.isVisible,
        isTransparent: node.isTransparent,
        isRenderable: node.isRenderable,
        layer: node.layer,
      };
    }

    if (node.children.length > 0) {
      const childIndices: number[] = [];
      for (const child of node.children) {
        childIndices.push(visitNode(child));
      }
      gltfNode['children'] = childIndices;
    }

    return nodeIdx;
  };

  const rootIndex = visitNode(scene.root);
  const binBytes = bin.finish();

  const gltf: Record<string, unknown> = {
    asset: {
      version: '2.0',
      generator: 'AC Track Studio @ac-studio/core',
    },
    scene: 0,
    scenes: [{ nodes: [rootIndex] }],
    nodes,
  };

  if (meshes.length > 0) gltf['meshes'] = meshes;
  if (materials.length > 0) gltf['materials'] = materials;
  if (textures.length > 0) {
    gltf['samplers'] = [
      {
        magFilter: 9729, // LINEAR
        minFilter: 9987, // LINEAR_MIPMAP_LINEAR
        wrapS: 10497, // REPEAT
        wrapT: 10497, // REPEAT
      },
    ];
    gltf['textures'] = textures;
    gltf['images'] = images;
  }
  if (accessors.length > 0) gltf['accessors'] = accessors;
  if (bufferViews.length > 0) gltf['bufferViews'] = bufferViews;
  if (binBytes.byteLength > 0) {
    gltf['buffers'] = [{ byteLength: binBytes.byteLength }];
  }

  const rawJsonBytes = strToU8(JSON.stringify(gltf));
  const jsonPad = (4 - (rawJsonBytes.byteLength & 3)) & 3;
  const paddedJsonLen = rawJsonBytes.byteLength + jsonPad;

  const hasBin = binBytes.byteLength > 0;
  const totalLength = 12 + 8 + paddedJsonLen + (hasBin ? 8 + binBytes.byteLength : 0);

  const glb = new Uint8Array(totalLength);
  const view = new DataView(glb.buffer);

  // 12-byte GLB header
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLength, true);

  // Chunk 0: JSON
  view.setUint32(12, paddedJsonLen, true);
  view.setUint32(16, CHUNK_JSON, true);
  glb.set(rawJsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) {
    glb[20 + rawJsonBytes.byteLength + i] = 0x20; // ASCII space padding per glTF 2.0 spec
  }

  // Chunk 1: BIN
  if (hasBin) {
    const binChunkStart = 20 + paddedJsonLen;
    view.setUint32(binChunkStart, binBytes.byteLength, true);
    view.setUint32(binChunkStart + 4, CHUNK_BIN, true);
    glb.set(binBytes, binChunkStart + 8);
  }

  return glb;
}
