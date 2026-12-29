import type { Vec2, Vec3, Vec4 } from './math.js';

export type Kn5TextureType = 0 | 1 | 2; // 0 = inactive/empty, 1 = 2D texture, 2 = cubemap

export interface Kn5Texture {
  type: Kn5TextureType;
  name: string;
  data: Uint8Array;
}

export type Kn5BlendMode = 0 | 1 | 2; // 0 = Opaque, 1 = AlphaBlend, 2 = AlphaToCoverage
export type Kn5DepthMode = 0 | 1 | 2; // 0 = DepthNormal, 1 = DepthNoWrite, 2 = DepthOff

export interface Kn5MaterialProperty {
  name: string;
  valueA: number;
  valueB: Vec2;
  valueC: Vec3;
  valueD: Vec4;
}

export interface Kn5TextureMapping {
  slotName: string;
  txSlot: number;
  textureName: string;
}

export interface Kn5Material {
  name: string;
  shaderName: string;
  blendMode: Kn5BlendMode;
  alphaTested: boolean;
  depthMode: Kn5DepthMode;
  properties: Kn5MaterialProperty[];
  textureMappings: Kn5TextureMapping[];
}

export interface Kn5DummyNode {
  nodeClass: 1;
  name: string;
  active: boolean;
  transform: Float32Array; // length 16 (DirectX row-major; translation at [12..14])
  children: Kn5Node[];
}

export interface Kn5MeshBase {
  name: string;
  active: boolean;
  castShadows: boolean;
  isVisible: boolean;
  isTransparent: boolean;
  vertexCount: number;
  positions: Float32Array; // 3 * vertexCount
  normals: Float32Array;   // 3 * vertexCount
  uvs: Float32Array;       // 2 * vertexCount
  tangents: Float32Array;  // 3 * vertexCount
  indices: Uint16Array | Uint32Array;
  materialId: number;
  layer: number;
  lodIn: number;
  lodOut: number;
  boundingSphereCenter: Vec3;
  boundingSphereRadius: number;
  isRenderable: boolean;
  children: Kn5Node[];
}

export interface Kn5MeshNode extends Kn5MeshBase {
  nodeClass: 2;
}

export interface Kn5Bone {
  name: string;
  transform: Float32Array; // length 16
}

export interface Kn5SkinnedMeshNode extends Kn5MeshBase {
  nodeClass: 3;
  bones: Kn5Bone[];
  weights: Float32Array;     // 4 * vertexCount
  boneIndices: Float32Array; // 4 * vertexCount (float32[4] on wire, -1.0 = unbound)
  /**
   * Optional preserved raw 8-byte trailer (lodIn/lodOut / AcTools MisteryBytes)
   * for exact SkinnedMesh wire round-trip. On wire, SkinnedMesh has a 16-byte
   * trailer (materialId u32, layer u32, 8 bytes) and OMITS boundingSphere & isRenderable.
   */
  skinnedExtraBytes?: Uint8Array;
}

export type Kn5Node = Kn5DummyNode | Kn5MeshNode | Kn5SkinnedMeshNode;

export interface Kn5Scene {
  version: 5 | 6;
  unknownV6?: number;
  textures: Kn5Texture[];
  materials: Kn5Material[];
  root: Kn5DummyNode;
}

export type Kn5ParseResult =
  | { ok: true; scene: Kn5Scene; bytesRead: number }
  | { ok: false; encrypted: boolean; error: string };

export interface Kn5WriteOptions {
  sanitize?: boolean;                 // default: true
  maxVerticesPerMesh?: number;        // default: 65535
  recomputeBoundingSpheres?: boolean; // default: true
}

export interface Kn5SanitizeResult {
  scene: Kn5Scene;
  warnings: string[];
}
