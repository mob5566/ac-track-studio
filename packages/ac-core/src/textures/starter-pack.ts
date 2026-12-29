import { encodeDds } from '../dds/dds-encoder.js';
import { encodePng } from '../dds/png.js';
import type { DdsEncodeFormat } from '../types/dds.js';
import {
  generateStarterTextureRgba,
  STARTER_TEXTURE_SLOTS,
  type StarterTextureSlot,
} from './procedural.js';

export type StarterTextureFormat = 'dds' | 'png';

export interface StarterTexturePairNames {
  diffuse: string;
  normal: string;
}

export interface StarterTextureOptions {
  /** Power-of-two texture resolution in pixels (default 256; allowed 16..1024). */
  size?: number;
  /** DX9 DDS format when format === 'dds' (default 'DXT1' — opaque 4-color BC1 + full mip chain). */
  ddsFormat?: DdsEncodeFormat;
  /** Enable deterministic module-level cache (default true). */
  useCache?: boolean;
}

const SLOT_BASE_NAMES: Readonly<Record<StarterTextureSlot, string>> = {
  road: 'road_asphalt',
  kerb: 'kerb_redwhite',
  grass: 'grass_turf',
  sand: 'sand_gravel',
  pit: 'pit_asphalt',
  wall: 'wall_concrete',
};

const texturePackCache = new Map<string, Map<string, Uint8Array>>();

/**
 * Single source of truth for canonical starter texture filenames (diffuse + normal).
 */
export function getStarterTextureNames(
  format: StarterTextureFormat
): Record<StarterTextureSlot, StarterTexturePairNames> {
  const ext = format === 'dds' ? 'dds' : 'png';
  return {
    road: {
      diffuse: `${SLOT_BASE_NAMES.road}_d.${ext}`,
      normal: `${SLOT_BASE_NAMES.road}_nm.${ext}`,
    },
    kerb: {
      diffuse: `${SLOT_BASE_NAMES.kerb}_d.${ext}`,
      normal: `${SLOT_BASE_NAMES.kerb}_nm.${ext}`,
    },
    grass: {
      diffuse: `${SLOT_BASE_NAMES.grass}_d.${ext}`,
      normal: `${SLOT_BASE_NAMES.grass}_nm.${ext}`,
    },
    sand: {
      diffuse: `${SLOT_BASE_NAMES.sand}_d.${ext}`,
      normal: `${SLOT_BASE_NAMES.sand}_nm.${ext}`,
    },
    pit: {
      diffuse: `${SLOT_BASE_NAMES.pit}_d.${ext}`,
      normal: `${SLOT_BASE_NAMES.pit}_nm.${ext}`,
    },
    wall: {
      diffuse: `${SLOT_BASE_NAMES.wall}_d.${ext}`,
      normal: `${SLOT_BASE_NAMES.wall}_nm.${ext}`,
    },
  };
}

function cloneTextureMap(src: Map<string, Uint8Array>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const [key, bytes] of src.entries()) {
    out.set(key, new Uint8Array(bytes));
  }
  return out;
}

/**
 * Generates all 12 built-in procedural PBR starter textures (6 materials x diffuse & normal),
 * encoded as mipmapped DX9 DDS (`format === 'dds'`) or 8-bit RGBA PNG (`format === 'png'`).
 */
export function generateStarterTextures(
  format: StarterTextureFormat,
  options?: StarterTextureOptions
): Map<string, Uint8Array> {
  const size = options?.size ?? 256;
  const ddsFormat: DdsEncodeFormat = options?.ddsFormat ?? 'DXT1';
  const useCache = options?.useCache ?? true;

  if (!Number.isInteger(size) || size < 16 || size > 1024 || (size & (size - 1)) !== 0) {
    throw new Error(
      `Starter texture size must be a power of two between 16 and 1024 (got ${size})`
    );
  }

  const cacheKey = `${format}:${size}:${format === 'dds' ? ddsFormat : 'png'}`;
  if (useCache) {
    const cached = texturePackCache.get(cacheKey);
    if (cached) {
      return cloneTextureMap(cached);
    }
  }

  const names = getStarterTextureNames(format);
  const generated = new Map<string, Uint8Array>();

  for (const slot of STARTER_TEXTURE_SLOTS) {
    const pair = generateStarterTextureRgba(slot, size);
    const pairNames = names[slot];

    if (format === 'dds') {
      generated.set(
        pairNames.diffuse,
        encodeDds(pair.diffuse, { format: ddsFormat, mipmaps: true })
      );
      generated.set(
        pairNames.normal,
        encodeDds(pair.normal, { format: ddsFormat, mipmaps: true })
      );
    } else {
      generated.set(pairNames.diffuse, encodePng(pair.diffuse));
      generated.set(pairNames.normal, encodePng(pair.normal));
    }
  }

  if (useCache) {
    texturePackCache.set(cacheKey, generated);
    return cloneTextureMap(generated);
  }

  return generated;
}
