import {
  KN5_MAGIC,
  type Kn5BlendMode,
  type Kn5Bone,
  type Kn5DepthMode,
  type Kn5DummyNode,
  type Kn5Material,
  type Kn5MaterialProperty,
  type Kn5MeshNode,
  type Kn5Node,
  type Kn5ParseResult,
  type Kn5Scene,
  type Kn5SkinnedMeshNode,
  type Kn5Texture,
  type Kn5TextureMapping,
  type Kn5TextureType,
} from '../types/index.js';
import { BinaryCodecError, BinaryReader } from './binary.js';
import { computeBoundingSphere } from './sanitizer.js';

const KN5ENC_MARKERS = [
  '__AC_SHADERS_PATCH_KN5ENC_v1__',
  'AC_SHADERS_PATCH_KN5ENC',
  'KN5ENC',
] as const;

const MAX_TEXTURES = 100_000;
const MAX_MATERIALS = 100_000;
const MAX_PROPS_PER_MAT = 10_000;
const MAX_MAPPINGS_PER_MAT = 1_000;
const MAX_NODE_DEPTH = 256;
const MAX_VERTICES_READ = 2_000_000;
const MAX_INDICES_READ = 12_000_000;
const MAX_BONES = 4_096;

function bytesToAsciiWindow(bytes: Uint8Array, start: number, end: number): string {
  const s = Math.max(0, start);
  const e = Math.min(bytes.byteLength, end);
  let out = '';
  for (let i = s; i < e; i++) {
    const b = bytes[i]!;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '\0';
  }
  return out;
}

function findKn5EncMarker(bytes: Uint8Array, start = 0, end = bytes.byteLength): string | null {
  // For large slices, check tail 256 bytes first (where CSP appends __AC_SHADERS_PATCH_KN5ENC_v1__),
  // then check prefix 256 bytes, then scan up to 64 KiB if still not found.
  const s = Math.max(0, start);
  const e = Math.min(bytes.byteLength, end);
  if (e <= s) {
    return null;
  }

  const tailStart = Math.max(s, e - 256);
  const tailStr = bytesToAsciiWindow(bytes, tailStart, e);
  for (const marker of KN5ENC_MARKERS) {
    if (tailStr.includes(marker)) {
      return marker;
    }
  }

  const headEnd = Math.min(e, s + 256);
  const headStr = bytesToAsciiWindow(bytes, s, headEnd);
  for (const marker of KN5ENC_MARKERS) {
    if (headStr.includes(marker)) {
      return marker;
    }
  }

  if (e - s <= 65536) {
    const fullStr = bytesToAsciiWindow(bytes, s, e);
    for (const marker of KN5ENC_MARKERS) {
      if (fullStr.includes(marker)) {
        return marker;
      }
    }
  }

  return null;
}

/**
 * Inspects a KN5 byte buffer for CSP KN5ENC encryption signatures without throwing.
 */
export function detectKn5Encryption(bytes: Uint8Array): { encrypted: boolean; marker?: string } {
  if (bytes.byteLength < 6) {
    return { encrypted: false };
  }
  const magic = bytesToAsciiWindow(bytes, 0, 6);
  if (magic !== KN5_MAGIC) {
    const marker =
      findKn5EncMarker(bytes, 0, Math.min(bytes.byteLength, 256)) ??
      findKn5EncMarker(bytes, Math.max(0, bytes.byteLength - 256), bytes.byteLength);
    if (marker) {
      return { encrypted: true, marker };
    }
    return { encrypted: false };
  }

  // O(1) fast path for sc6969 files: scan only tail 256B and head 256B (after magic).
  // Normal unencrypted KN5 files have no KN5ENC marker in either window and return immediately.
  const candidateMarker =
    findKn5EncMarker(bytes, Math.max(6, bytes.byteLength - 256), bytes.byteLength) ??
    findKn5EncMarker(bytes, 6, Math.min(bytes.byteLength, 256));
  if (!candidateMarker) {
    return { encrypted: false };
  }

  // Exact verification path: parseKn5 never calls detectKn5Encryption (zero recursion),
  // guaranteeing zero false positives on valid unencrypted KN5s whose names contain KN5ENC
  // and 100% parity with parseKn5 on head/tail-tagged v5/v6/v7/v99 KN5ENC payloads.
  const parsed = parseKn5(bytes);
  if (parsed.ok) {
    return { encrypted: false };
  }
  if (parsed.encrypted) {
    return { encrypted: true, marker: candidateMarker };
  }
  return { encrypted: false };
}

function isPrintableAsciiBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i]!;
    if (b < 0x20 || b > 0x7e) {
      return false;
    }
  }
  return true;
}

type ZeroTextureMode = 'actools' | 'short4' | 'auto';

function readTexture(
  reader: BinaryReader,
  zeroMode: ZeroTextureMode,
  onSawZero?: () => void
): Kn5Texture {
  const rawType = reader.readI32();
  if (rawType !== 0 && rawType !== 1 && rawType !== 2) {
    throw new BinaryCodecError(`Unsupported KN5 texture type: ${rawType}`);
  }
  const type = rawType as Kn5TextureType;

  if (type === 0) {
    onSawZero?.();
    if (zeroMode === 'short4') {
      return { type: 0, name: '', data: new Uint8Array(0) };
    }
    if (zeroMode === 'actools') {
      const name = reader.readString();
      const dataLength = reader.readU32();
      if (dataLength > reader.remaining) {
        throw new BinaryCodecError(
          `Texture "${name}" data length ${dataLength} exceeds remaining ${reader.remaining} bytes`
        );
      }
      const data = dataLength > 0 ? reader.readBytes(dataLength) : new Uint8Array(0);
      return { type, name, data };
    }

    // 'auto' heuristic for mixed files (supports both AcTools and assetto-ts empty-slot layouts)
    const nextLen = reader.peekU32(0);
    if (nextLen !== null && nextLen <= 256 && reader.remaining >= 4 + nextLen + 4) {
      const savedOffset = reader.offset;
      let looksLikeAcToolsEmpty = false;
      if (nextLen === 0) {
        const peekDataLen = reader.peekU32(4);
        if (peekDataLen === 0) {
          looksLikeAcToolsEmpty = true;
        }
      } else {
        reader.offset = savedOffset + 4;
        const nameBytes = reader.readBytesView(nextLen);
        const peekDataLen = reader.peekU32(0);
        if (isPrintableAsciiBytes(nameBytes) && peekDataLen !== null && peekDataLen <= reader.remaining - 4) {
          looksLikeAcToolsEmpty = true;
        }
        reader.offset = savedOffset;
      }

      if (looksLikeAcToolsEmpty) {
        const name = reader.readString();
        const dataLength = reader.readU32();
        const data = dataLength > 0 ? reader.readBytes(dataLength) : new Uint8Array(0);
        return { type, name, data };
      }
    }
    return { type: 0, name: '', data: new Uint8Array(0) };
  }

  const name = reader.readString();
  const dataLength = reader.readU32();
  if (dataLength > reader.remaining) {
    throw new BinaryCodecError(
      `Texture "${name}" data length ${dataLength} exceeds remaining ${reader.remaining} bytes`
    );
  }
  const data = reader.readBytes(dataLength);
  return { type, name, data };
}

function readMaterial(reader: BinaryReader, version: number): Kn5Material {
  const name = reader.readString();
  const shaderName = reader.readString();
  const rawBlend = reader.readU8();
  const blendMode = (rawBlend <= 2 ? rawBlend : 0) as Kn5BlendMode;
  const alphaTested = reader.readBool();

  let depthMode: Kn5DepthMode = 0;
  if (version > 4) {
    const rawDepth = reader.readI32();
    depthMode = (rawDepth >= 0 && rawDepth <= 2 ? rawDepth : 0) as Kn5DepthMode;
  }

  const propertyCount = reader.readI32();
  if (propertyCount < 0 || propertyCount > MAX_PROPS_PER_MAT) {
    throw new BinaryCodecError(`Invalid material property count: ${propertyCount}`);
  }
  const properties: Kn5MaterialProperty[] = [];
  for (let i = 0; i < propertyCount; i++) {
    const propName = reader.readString();
    const valueA = reader.readF32();
    const bx = reader.readF32();
    const by = reader.readF32();
    const cx = reader.readF32();
    const cy = reader.readF32();
    const cz = reader.readF32();
    const dx = reader.readF32();
    const dy = reader.readF32();
    const dz = reader.readF32();
    const dw = reader.readF32();
    properties.push({
      name: propName,
      valueA,
      valueB: [bx, by],
      valueC: [cx, cy, cz],
      valueD: [dx, dy, dz, dw],
    });
  }

  const mappingCount = reader.readI32();
  if (mappingCount < 0 || mappingCount > MAX_MAPPINGS_PER_MAT) {
    throw new BinaryCodecError(`Invalid material texture mapping count: ${mappingCount}`);
  }
  const textureMappings: Kn5TextureMapping[] = [];
  for (let i = 0; i < mappingCount; i++) {
    const slotName = reader.readString();
    const txSlot = reader.readI32();
    const textureName = reader.readString();
    textureMappings.push({ slotName, txSlot, textureName });
  }

  return {
    name,
    shaderName,
    blendMode,
    alphaTested,
    depthMode,
    properties,
    textureMappings,
  };
}

function readNode(reader: BinaryReader, depth: number): Kn5Node {
  if (depth > MAX_NODE_DEPTH) {
    throw new BinaryCodecError(`KN5 node hierarchy exceeded max depth (${MAX_NODE_DEPTH})`);
  }

  const nodeClass = reader.readI32();
  const name = reader.readString();
  const childrenCount = reader.readI32();
  if (childrenCount < 0 || childrenCount > 100_000) {
    throw new BinaryCodecError(`Invalid childrenCount ${childrenCount} on node "${name}"`);
  }
  const active = reader.readBool();

  if (nodeClass === 1) {
    const transform = reader.readF32Array(16);
    const children: Kn5Node[] = [];
    for (let i = 0; i < childrenCount; i++) {
      children.push(readNode(reader, depth + 1));
    }
    const dummy: Kn5DummyNode = {
      nodeClass: 1,
      name,
      active,
      transform,
      children,
    };
    return dummy;
  }

  if (nodeClass === 2) {
    const castShadows = reader.readBool();
    const isVisible = reader.readBool();
    const isTransparent = reader.readBool();

    const vertexCount = reader.readU32();
    if (vertexCount > MAX_VERTICES_READ) {
      throw new BinaryCodecError(`Excessive vertexCount ${vertexCount} on mesh "${name}"`);
    }
    if (vertexCount * 44 > reader.remaining) {
      throw new BinaryCodecError(
        `Unexpected EOF on mesh "${name}": vertexCount ${vertexCount} requires ${vertexCount * 44} bytes, only ${reader.remaining} remaining`
      );
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const tangents = new Float32Array(vertexCount * 3);

    for (let v = 0; v < vertexCount; v++) {
      const p = v * 3;
      const u = v * 2;
      positions[p] = reader.readF32();
      positions[p + 1] = reader.readF32();
      positions[p + 2] = reader.readF32();
      normals[p] = reader.readF32();
      normals[p + 1] = reader.readF32();
      normals[p + 2] = reader.readF32();
      uvs[u] = reader.readF32();
      uvs[u + 1] = reader.readF32();
      tangents[p] = reader.readF32();
      tangents[p + 1] = reader.readF32();
      tangents[p + 2] = reader.readF32();
    }

    const indexCount = reader.readU32();
    if (indexCount > MAX_INDICES_READ) {
      throw new BinaryCodecError(`Excessive indexCount ${indexCount} on mesh "${name}"`);
    }
    if (indexCount * 2 > reader.remaining) {
      throw new BinaryCodecError(
        `Unexpected EOF on mesh "${name}": indexCount ${indexCount} requires ${indexCount * 2} bytes, only ${reader.remaining} remaining`
      );
    }
    const indices = reader.readU16Array(indexCount);

    // 33-byte static mesh trailer
    const materialId = reader.readU32();
    const layer = reader.readU32();
    const lodIn = reader.readF32();
    const lodOut = reader.readF32();
    const bsx = reader.readF32();
    const bsy = reader.readF32();
    const bsz = reader.readF32();
    const boundingSphereRadius = reader.readF32();
    const isRenderable = reader.readBool();

    const children: Kn5Node[] = [];
    for (let i = 0; i < childrenCount; i++) {
      children.push(readNode(reader, depth + 1));
    }

    const mesh: Kn5MeshNode = {
      nodeClass: 2,
      name,
      active,
      castShadows,
      isVisible,
      isTransparent,
      vertexCount,
      positions,
      normals,
      uvs,
      tangents,
      indices,
      materialId,
      layer,
      lodIn,
      lodOut,
      boundingSphereCenter: [bsx, bsy, bsz],
      boundingSphereRadius,
      isRenderable,
      children,
    };
    return mesh;
  }

  if (nodeClass === 3) {
    const castShadows = reader.readBool();
    const isVisible = reader.readBool();
    const isTransparent = reader.readBool();

    const boneCount = reader.readU32();
    if (boneCount > MAX_BONES) {
      throw new BinaryCodecError(`Excessive boneCount ${boneCount} on skinned mesh "${name}"`);
    }
    if (boneCount * 68 > reader.remaining) {
      throw new BinaryCodecError(
        `Unexpected EOF on skinned mesh "${name}": boneCount ${boneCount} requires at least ${boneCount * 68} bytes, only ${reader.remaining} remaining`
      );
    }
    const bones: Kn5Bone[] = [];
    for (let i = 0; i < boneCount; i++) {
      const boneName = reader.readString();
      const boneTransform = reader.readF32Array(16);
      bones.push({ name: boneName, transform: boneTransform });
    }

    const vertexCount = reader.readU32();
    if (vertexCount > MAX_VERTICES_READ) {
      throw new BinaryCodecError(`Excessive vertexCount ${vertexCount} on skinned mesh "${name}"`);
    }
    if (vertexCount * 76 > reader.remaining) {
      throw new BinaryCodecError(
        `Unexpected EOF on skinned mesh "${name}": vertexCount ${vertexCount} requires ${vertexCount * 76} bytes, only ${reader.remaining} remaining`
      );
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const tangents = new Float32Array(vertexCount * 3);
    const weights = new Float32Array(vertexCount * 4);
    const boneIndices = new Float32Array(vertexCount * 4);

    for (let v = 0; v < vertexCount; v++) {
      const p = v * 3;
      const u = v * 2;
      const w = v * 4;
      positions[p] = reader.readF32();
      positions[p + 1] = reader.readF32();
      positions[p + 2] = reader.readF32();
      normals[p] = reader.readF32();
      normals[p + 1] = reader.readF32();
      normals[p + 2] = reader.readF32();
      uvs[u] = reader.readF32();
      uvs[u + 1] = reader.readF32();
      tangents[p] = reader.readF32();
      tangents[p + 1] = reader.readF32();
      tangents[p + 2] = reader.readF32();
      weights[w] = reader.readF32();
      weights[w + 1] = reader.readF32();
      weights[w + 2] = reader.readF32();
      weights[w + 3] = reader.readF32();
      boneIndices[w] = reader.readF32();
      boneIndices[w + 1] = reader.readF32();
      boneIndices[w + 2] = reader.readF32();
      boneIndices[w + 3] = reader.readF32();
    }

    const indexCount = reader.readU32();
    if (indexCount > MAX_INDICES_READ) {
      throw new BinaryCodecError(`Excessive indexCount ${indexCount} on skinned mesh "${name}"`);
    }
    if (indexCount * 2 > reader.remaining) {
      throw new BinaryCodecError(
        `Unexpected EOF on skinned mesh "${name}": indexCount ${indexCount} requires ${indexCount * 2} bytes, only ${reader.remaining} remaining`
      );
    }
    const indices = reader.readU16Array(indexCount);

    // Exact 16-byte SkinnedMesh trailer: materialId (u32), layer (u32), 8 bytes (lodIn, lodOut / extraBytes).
    // OMITS boundingSphereCenter, boundingSphereRadius, and isRenderable on the wire!
    const materialId = reader.readU32();
    const layer = reader.readU32();
    const skinnedExtraBytes = reader.readBytes(8);
    const extraView = new DataView(
      skinnedExtraBytes.buffer,
      skinnedExtraBytes.byteOffset,
      skinnedExtraBytes.byteLength
    );
    const lodIn = extraView.getFloat32(0, true);
    const lodOut = extraView.getFloat32(4, true);

    const sphere = computeBoundingSphere(positions);

    const children: Kn5Node[] = [];
    for (let i = 0; i < childrenCount; i++) {
      children.push(readNode(reader, depth + 1));
    }

    const skinned: Kn5SkinnedMeshNode = {
      nodeClass: 3,
      name,
      active,
      castShadows,
      isVisible,
      isTransparent,
      bones,
      vertexCount,
      positions,
      normals,
      uvs,
      tangents,
      weights,
      boneIndices,
      indices,
      materialId,
      layer,
      lodIn,
      lodOut,
      skinnedExtraBytes,
      boundingSphereCenter: sphere.center,
      boundingSphereRadius: sphere.radius,
      isRenderable: true,
      children,
    };
    return skinned;
  }

  throw new BinaryCodecError(`Unknown KN5 nodeClass ${nodeClass} on node "${name}"`);
}

/**
 * Parses a binary Assetto Corsa KN5 (v5 / v6) file without throwing unhandled exceptions.
 * Strictly checks exact EOF consumption and detects CSP KN5ENC encryption cleanly.
 */
export function parseKn5(bytes: Uint8Array): Kn5ParseResult {
  try {
    if (bytes.byteLength >= 6 && bytesToAsciiWindow(bytes, 0, 6) !== KN5_MAGIC) {
      const marker =
        findKn5EncMarker(bytes, 0, Math.min(bytes.byteLength, 256)) ??
        findKn5EncMarker(bytes, Math.max(0, bytes.byteLength - 256), bytes.byteLength);
      if (marker) {
        return {
          ok: false,
          encrypted: true,
          error: `Encrypted CSP KN5 detected (${marker}); read-only overlay mode only.`,
        };
      }
    }

    if (bytes.byteLength < 10) {
      return {
        ok: false,
        encrypted: false,
        error: `KN5 file too short (${bytes.byteLength} bytes; expected at least 10)`,
      };
    }

    const reader = new BinaryReader(bytes);
    const magic = reader.readAscii(6);
    if (magic !== KN5_MAGIC) {
      const marker = findKn5EncMarker(bytes, 0, Math.min(bytes.byteLength, 256))
        ?? findKn5EncMarker(bytes, Math.max(0, bytes.byteLength - 256), bytes.byteLength);
      if (marker) {
        return {
          ok: false,
          encrypted: true,
          error: `Encrypted CSP KN5 detected (${marker}); read-only overlay mode only.`,
        };
      }
      return {
        ok: false,
        encrypted: false,
        error: `Invalid KN5 magic "${magic}" (expected "${KN5_MAGIC}")`,
      };
    }

    const rawVersion = reader.readI32();
    if (rawVersion !== 5 && rawVersion !== 6) {
      const marker =
        findKn5EncMarker(bytes, Math.max(0, bytes.byteLength - 256), bytes.byteLength) ??
        findKn5EncMarker(bytes, 0, Math.min(bytes.byteLength, 256));
      if (marker) {
        return {
          ok: false,
          encrypted: true,
          error: `Encrypted CSP KN5 detected (${marker}); read-only overlay mode only.`,
        };
      }
      return {
        ok: false,
        encrypted: false,
        error: `Unsupported KN5 version: ${rawVersion} (supported: 5, 6)`,
      };
    }

    let unknownV6: number | undefined;
    if (rawVersion === 6) {
      // Legitimate Kunos v6 files can have non-zero unknownV6 (e.g. 673425); preserve without flagging encrypted.
      unknownV6 = reader.readI32();
    }

    const textureCount = reader.readI32();
    if (textureCount < 0 || textureCount > MAX_TEXTURES) {
      throw new BinaryCodecError(`Invalid KN5 textureCount: ${textureCount}`);
    }

    const bodyStartOffset = reader.offset;
    const modesToTry: ZeroTextureMode[] = ['actools', 'short4', 'auto'];
    let firstFailure: Kn5ParseResult | null = null;
    let firstError: unknown = null;
    let sawZeroAny = false;

    for (let modeIdx = 0; modeIdx < modesToTry.length; modeIdx++) {
      const mode = modesToTry[modeIdx]!;
      if (modeIdx > 0 && !sawZeroAny) {
        break;
      }
      reader.offset = bodyStartOffset;

      try {
        const textures: Kn5Texture[] = [];
        for (let i = 0; i < textureCount; i++) {
          textures.push(
            readTexture(reader, mode, () => {
              sawZeroAny = true;
            })
          );
        }

        const materialCount = reader.readI32();
        if (materialCount < 0 || materialCount > MAX_MATERIALS) {
          throw new BinaryCodecError(`Invalid KN5 materialCount: ${materialCount}`);
        }
        const materials: Kn5Material[] = [];
        for (let i = 0; i < materialCount; i++) {
          materials.push(readMaterial(reader, rawVersion));
        }

        const rootNode = readNode(reader, 0);
        if (rootNode.nodeClass !== 1) {
          const failure: Kn5ParseResult = {
            ok: false,
            encrypted: false,
            error: `Expected KN5 root node to be Dummy (nodeClass 1), found nodeClass ${rootNode.nodeClass}`,
          };
          if (!firstFailure) firstFailure = failure;
          continue;
        }

        // Check trailing bytes BEFORE rejecting as trailing-bytes error: CSP KN5ENC appends encrypted blob after readable tree!
        if (reader.offset < bytes.byteLength) {
          const trailingMarker = findKn5EncMarker(bytes, reader.offset, bytes.byteLength);
          if (trailingMarker) {
            const encResult: Kn5ParseResult = {
              ok: false,
              encrypted: true,
              error: `Encrypted CSP KN5 (${trailingMarker}); read-only overlay mode only.`,
            };
            if (!sawZeroAny) return encResult;
            if (!firstFailure) firstFailure = encResult;
            continue;
          }
          const trailFailure: Kn5ParseResult = {
            ok: false,
            encrypted: false,
            error: `KN5 trailing bytes: consumed ${reader.offset} of ${bytes.byteLength} bytes`,
          };
          if (!firstFailure) firstFailure = trailFailure;
          continue;
        }

        const scene: Kn5Scene = {
          version: rawVersion,
          ...(unknownV6 !== undefined ? { unknownV6 } : {}),
          textures,
          materials,
          root: rootNode,
        };

        return {
          ok: true,
          scene,
          bytesRead: reader.offset,
        };
      } catch (err) {
        if (firstError === null) {
          firstError = err;
        }
      }
    }

    if (firstFailure) {
      return firstFailure;
    }
    throw firstError ?? new BinaryCodecError('Failed to parse KN5 body');
  } catch (err) {
    // Check if an encrypted payload caused mid-stream binary corruption
    const marker =
      findKn5EncMarker(bytes, Math.max(0, bytes.byteLength - 256), bytes.byteLength) ??
      findKn5EncMarker(bytes, 0, Math.min(bytes.byteLength, 256));
    if (marker) {
      return {
        ok: false,
        encrypted: true,
        error: `Encrypted CSP KN5 (${marker}); read-only overlay mode only.`,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      encrypted: false,
      error: `KN5 parse error: ${message}`,
    };
  }
}
