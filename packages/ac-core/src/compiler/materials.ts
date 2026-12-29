import type { TrackMaterialIds } from '../geometry/track-geometry.js';
import type { StarterTextureSlot } from '../textures/procedural.js';
import {
  generateStarterTextures,
  getStarterTextureNames,
  type StarterTextureFormat,
} from '../textures/starter-pack.js';
import type {
  Kn5Material,
  Kn5MaterialProperty,
  Kn5Texture,
} from '../types/kn5.js';
import {
  DDS_MAGIC,
  decodeDds,
  decodePng,
  encodeDds,
  isPngSignature,
  validateDdsPayload,
} from '../dds/index.js';
import type { CustomTextureAsset } from '../types/project.js';

function isDdsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === DDS_MAGIC;
}

function sanitizeCustomTextureBytes(bytes: Uint8Array): Uint8Array | null {
  if (isDdsBytes(bytes)) {
    try {
      const payload = validateDdsPayload(bytes);
      const { info, hasTruncatedMipChain } = payload;
      const decoded = decodeDds(bytes);
      if (
        info.isDx10 ||
        hasTruncatedMipChain ||
        (info.mipCount <= 1 && (info.width > 4 || info.height > 4))
      ) {
        return encodeDds(decoded, { format: 'DXT5', mipmaps: true });
      }
      return bytes;
    } catch {
      return null;
    }
  }
  if (isPngSignature(bytes)) {
    try {
      decodePng(bytes);
      return bytes;
    } catch {
      return null;
    }
  }
  return null;
}

export interface TrackMaterialPack {
  textures: Kn5Texture[];
  materials: Kn5Material[];
  materialIds: TrackMaterialIds;
}

function makeProp(
  name: string,
  valueA: number,
  valueC: [number, number, number] = [0, 0, 0]
): Kn5MaterialProperty {
  return {
    name,
    valueA,
    valueB: [0, 0],
    valueC,
    valueD: [0, 0, 0, 0],
  };
}

function makePerPixelNmMaterial(
  name: string,
  diffuseTex: string,
  normalTex: string,
  ambient: number,
  diffuse: number,
  specular: number,
  specExp: number
): Kn5Material {
  return {
    name,
    shaderName: 'ksPerPixelNM',
    blendMode: 0,
    alphaTested: false,
    depthMode: 0,
    properties: [
      makeProp('ksAmbient', ambient),
      makeProp('ksDiffuse', diffuse),
      makeProp('ksSpecular', specular),
      makeProp('ksSpecularEXP', specExp),
      makeProp('ksEmissive', 0, [0, 0, 0]),
      makeProp('ksAlphaRef', 0),
    ],
    textureMappings: [
      { slotName: 'txDiffuse', txSlot: 0, textureName: diffuseTex },
      { slotName: 'txNormal', txSlot: 1, textureName: normalTex },
    ],
  };
}

function makePhysicsMaterial(diffuseTex: string): Kn5Material {
  return {
    name: 'MAT_PHYSICS',
    shaderName: 'ksPerPixel',
    blendMode: 0,
    alphaTested: false,
    depthMode: 0,
    properties: [
      makeProp('ksAmbient', 0.4),
      makeProp('ksDiffuse', 0.4),
      makeProp('ksSpecular', 0.1),
      makeProp('ksSpecularEXP', 25),
      makeProp('ksEmissive', 0, [0, 0, 0]),
      makeProp('ksAlphaRef', 0),
    ],
    textureMappings: [
      { slotName: 'txDiffuse', txSlot: 0, textureName: diffuseTex },
    ],
  };
}

const SLOT_TO_MATERIAL_INDEX: Readonly<Record<StarterTextureSlot, number>> = {
  road: 0,
  kerb: 1,
  grass: 2,
  sand: 3,
  pit: 4,
  wall: 5,
};

/**
 * Builds the canonical KN5 texture & material tables (`MAT_ROAD`..`MAT_PHYSICS`)
 * using `getStarterTextureNames(format)` as the single source of truth, and merges
 * any user-supplied `customTextures` cleanly.
 */
export function buildTrackMaterialPack(
  format: StarterTextureFormat,
  customTextures?: Record<string, CustomTextureAsset>
): TrackMaterialPack {
  const starterBytes = generateStarterTextures(format);
  const names = getStarterTextureNames(format);

  const textures: Kn5Texture[] = [];
  const texIndexByLower = new Map<string, number>();

  const upsertTexture = (name: string, bytes: Uint8Array): void => {
    const cleanName = name.trim();
    if (!cleanName || bytes.byteLength === 0) return;
    // Never allow overriding AC's crew texture (EC-19)
    if (cleanName.toLowerCase() === 'ac_crew.dds') return;

    const lower = cleanName.toLowerCase();
    const existingIdx = texIndexByLower.get(lower);
    const entry: Kn5Texture = {
      type: 1,
      name: cleanName,
      data: new Uint8Array(bytes),
    };
    if (existingIdx !== undefined) {
      textures[existingIdx] = entry;
    } else {
      texIndexByLower.set(lower, textures.length);
      textures.push(entry);
    }
  };

  for (const [texName, bytes] of starterBytes.entries()) {
    upsertTexture(texName, bytes);
  }

  const materials: Kn5Material[] = [
    makePerPixelNmMaterial(
      'MAT_ROAD',
      names.road.diffuse,
      names.road.normal,
      0.4,
      0.45,
      0.14,
      35
    ),
    makePerPixelNmMaterial(
      'MAT_KERB',
      names.kerb.diffuse,
      names.kerb.normal,
      0.42,
      0.48,
      0.12,
      25
    ),
    makePerPixelNmMaterial(
      'MAT_GRASS',
      names.grass.diffuse,
      names.grass.normal,
      0.45,
      0.45,
      0.04,
      10
    ),
    makePerPixelNmMaterial(
      'MAT_SAND',
      names.sand.diffuse,
      names.sand.normal,
      0.45,
      0.45,
      0.05,
      12
    ),
    makePerPixelNmMaterial(
      'MAT_PIT',
      names.pit.diffuse,
      names.pit.normal,
      0.4,
      0.42,
      0.12,
      30
    ),
    makePerPixelNmMaterial(
      'MAT_WALL',
      names.wall.diffuse,
      names.wall.normal,
      0.42,
      0.46,
      0.08,
      18
    ),
    makePhysicsMaterial(names.road.diffuse),
  ];

  // Merge user custom textures (validating DDS/PNG payloads and transcoding DX10/unmipmapped DDS)
  if (customTextures) {
    for (const asset of Object.values(customTextures)) {
      const cleanName = asset?.filename?.trim() ?? '';
      if (!cleanName || !asset?.data || asset.data.byteLength === 0) continue;
      if (cleanName.toLowerCase() === 'ac_crew.dds') continue;

      const sanitizedBytes = sanitizeCustomTextureBytes(asset.data);
      if (!sanitizedBytes) continue;

      upsertTexture(cleanName, sanitizedBytes);

      if (asset.slot !== 'custom') {
        const matIdx = SLOT_TO_MATERIAL_INDEX[asset.slot];
        const mat = materials[matIdx];
        if (mat) {
          const diffMap = mat.textureMappings.find(
            (m) => m.slotName === 'txDiffuse'
          );
          if (diffMap) {
            diffMap.textureName = cleanName;
          }
        }
      }
    }
  }

  return {
    textures,
    materials,
    materialIds: {
      road: 0,
      kerb: 1,
      grass: 2,
      sand: 3,
      pit: 4,
      wall: 5,
      physics: 6,
    },
  };
}
