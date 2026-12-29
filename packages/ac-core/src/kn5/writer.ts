import {
  KN5_MAGIC,
  KN5_MAX_VERTICES,
  type Kn5Material,
  type Kn5Node,
  type Kn5Scene,
  type Kn5Texture,
  type Kn5WriteOptions,
} from '../types/index.js';
import { BinaryCodecError, BinaryWriter } from './binary.js';
import { sanitizeKn5Scene } from './sanitizer.js';

function writeTexture(writer: BinaryWriter, tex: Kn5Texture): void {
  // Per verified spec, writer ONLY emits active embedded textures (type 1 or 2).
  const emitType = tex.type === 2 ? 2 : 1;
  writer.writeI32(emitType);
  writer.writeString(tex.name);
  writer.writeU32(tex.data.byteLength);
  writer.writeBytes(tex.data);
}

function writeMaterial(writer: BinaryWriter, mat: Kn5Material): void {
  writer.writeString(mat.name);
  writer.writeString(mat.shaderName);
  writer.writeU8(mat.blendMode);
  writer.writeBool(mat.alphaTested);
  // Confirmed present in both KN5 v5 and v6
  writer.writeI32(mat.depthMode);

  writer.writeI32(mat.properties.length);
  for (const prop of mat.properties) {
    writer.writeString(prop.name);
    writer.writeF32(prop.valueA);
    writer.writeF32(prop.valueB[0]);
    writer.writeF32(prop.valueB[1]);
    writer.writeF32(prop.valueC[0]);
    writer.writeF32(prop.valueC[1]);
    writer.writeF32(prop.valueC[2]);
    writer.writeF32(prop.valueD[0]);
    writer.writeF32(prop.valueD[1]);
    writer.writeF32(prop.valueD[2]);
    writer.writeF32(prop.valueD[3]);
  }

  writer.writeI32(mat.textureMappings.length);
  for (const mapping of mat.textureMappings) {
    writer.writeString(mapping.slotName);
    writer.writeI32(mapping.txSlot);
    writer.writeString(mapping.textureName);
  }
}

function writeNode(writer: BinaryWriter, node: Kn5Node): void {
  writer.writeI32(node.nodeClass);
  writer.writeString(node.name);
  writer.writeI32(node.children.length);
  writer.writeBool(node.active);

  if (node.nodeClass === 1) {
    if (node.transform.length !== 16) {
      throw new BinaryCodecError(`Dummy node "${node.name}" transform must have 16 floats`);
    }
    writer.writeF32Array(node.transform);
    for (const child of node.children) {
      writeNode(writer, child);
    }
    return;
  }

  if (node.vertexCount > KN5_MAX_VERTICES) {
    throw new BinaryCodecError(
      `Mesh "${node.name}" has ${node.vertexCount} vertices, exceeding KN5 uint16 limit (${KN5_MAX_VERTICES}). Enable sanitize or split mesh first.`
    );
  }

  if (node.nodeClass === 2) {
    writer.writeBool(node.castShadows);
    writer.writeBool(node.isVisible);
    writer.writeBool(node.isTransparent);

    const vCount = node.vertexCount;
    writer.writeU32(vCount);
    for (let v = 0; v < vCount; v++) {
      const p = v * 3;
      const u = v * 2;
      writer.writeF32(node.positions[p]!);
      writer.writeF32(node.positions[p + 1]!);
      writer.writeF32(node.positions[p + 2]!);
      writer.writeF32(node.normals[p]!);
      writer.writeF32(node.normals[p + 1]!);
      writer.writeF32(node.normals[p + 2]!);
      writer.writeF32(node.uvs[u]!);
      writer.writeF32(node.uvs[u + 1]!);
      writer.writeF32(node.tangents[p]!);
      writer.writeF32(node.tangents[p + 1]!);
      writer.writeF32(node.tangents[p + 2]!);
    }

    writer.writeU32(node.indices.length);
    for (let i = 0; i < node.indices.length; i++) {
      const idx = node.indices[i]!;
      if (idx > KN5_MAX_VERTICES) {
        throw new BinaryCodecError(`Mesh "${node.name}" index ${idx} exceeds uint16 max`);
      }
      writer.writeU16(idx);
    }

    // 33-byte static mesh trailer
    writer.writeU32(node.materialId);
    writer.writeU32(node.layer);
    writer.writeF32(node.lodIn);
    writer.writeF32(node.lodOut);
    writer.writeF32(node.boundingSphereCenter[0]);
    writer.writeF32(node.boundingSphereCenter[1]);
    writer.writeF32(node.boundingSphereCenter[2]);
    writer.writeF32(node.boundingSphereRadius);
    writer.writeBool(node.isRenderable);

    for (const child of node.children) {
      writeNode(writer, child);
    }
    return;
  }

  // nodeClass === 3 (SkinnedMesh)
  writer.writeBool(node.castShadows);
  writer.writeBool(node.isVisible);
  writer.writeBool(node.isTransparent);

  writer.writeU32(node.bones.length);
  for (const bone of node.bones) {
    writer.writeString(bone.name);
    if (bone.transform.length !== 16) {
      throw new BinaryCodecError(`Bone "${bone.name}" transform must have 16 floats`);
    }
    writer.writeF32Array(bone.transform);
  }

  const vCount = node.vertexCount;
  writer.writeU32(vCount);
  for (let v = 0; v < vCount; v++) {
    const p = v * 3;
    const u = v * 2;
    const w = v * 4;
    writer.writeF32(node.positions[p]!);
    writer.writeF32(node.positions[p + 1]!);
    writer.writeF32(node.positions[p + 2]!);
    writer.writeF32(node.normals[p]!);
    writer.writeF32(node.normals[p + 1]!);
    writer.writeF32(node.normals[p + 2]!);
    writer.writeF32(node.uvs[u]!);
    writer.writeF32(node.uvs[u + 1]!);
    writer.writeF32(node.tangents[p]!);
    writer.writeF32(node.tangents[p + 1]!);
    writer.writeF32(node.tangents[p + 2]!);
    writer.writeF32(node.weights[w]!);
    writer.writeF32(node.weights[w + 1]!);
    writer.writeF32(node.weights[w + 2]!);
    writer.writeF32(node.weights[w + 3]!);
    writer.writeF32(node.boneIndices[w]!);
    writer.writeF32(node.boneIndices[w + 1]!);
    writer.writeF32(node.boneIndices[w + 2]!);
    writer.writeF32(node.boneIndices[w + 3]!);
  }

  writer.writeU32(node.indices.length);
  for (let i = 0; i < node.indices.length; i++) {
    const idx = node.indices[i]!;
    if (idx > KN5_MAX_VERTICES) {
      throw new BinaryCodecError(`SkinnedMesh "${node.name}" index ${idx} exceeds uint16 max`);
    }
    writer.writeU16(idx);
  }

  // Exact 16-byte SkinnedMesh trailer (OMITS boundingSphereCenter, boundingSphereRadius, isRenderable)
  writer.writeU32(node.materialId);
  writer.writeU32(node.layer);
  if (node.skinnedExtraBytes && node.skinnedExtraBytes.byteLength === 8) {
    writer.writeBytes(node.skinnedExtraBytes);
  } else {
    writer.writeF32(node.lodIn);
    writer.writeF32(node.lodOut);
  }

  for (const child of node.children) {
    writeNode(writer, child);
  }
}

/**
 * Serializes a Kn5Scene to KN5 v5 binary format (`sc6969`, version `5`).
 * Sanitizes by default (unique names, normal repair, degenerate triangle removal,
 * 65,535-vertex auto-splitting, bounding sphere recomputation).
 */
export function writeKn5(scene: Kn5Scene, options?: Kn5WriteOptions): Uint8Array {
  const shouldSanitize = options?.sanitize ?? true;
  const targetScene = shouldSanitize ? sanitizeKn5Scene(scene, options).scene : scene;

  const writer = new BinaryWriter(65536);

  // KN5 v5 Header (universal AC 1.16.4 + CM + CSP compatibility)
  writer.writeAscii(KN5_MAGIC);
  writer.writeI32(5);

  // Textures: emit only active embedded textures (never emit type=0 empty slots)
  const activeTextures = targetScene.textures.filter(
    (t) => t.type !== 0 && t.data.byteLength > 0
  );
  writer.writeI32(activeTextures.length);
  for (const tex of activeTextures) {
    writeTexture(writer, tex);
  }

  // Materials
  writer.writeI32(targetScene.materials.length);
  for (const mat of targetScene.materials) {
    writeMaterial(writer, mat);
  }

  // Node Tree (pre-order DFS starting at root Dummy)
  writeNode(writer, targetScene.root);

  return writer.toUint8Array();
}
