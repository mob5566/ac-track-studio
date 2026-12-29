import * as THREE from 'three';
import {
  STARTER_TEXTURE_SLOTS,
  generateStarterTextureRgba,
  type RgbaImage,
  type StarterTextureSlot,
} from '@ac-studio/core';

export interface SlotTexturePair {
  diffuse: THREE.DataTexture;
  normal: THREE.DataTexture;
}

export type StarterTexturePack = Record<StarterTextureSlot, SlotTexturePair>;

function rgbaImageToDataTexture(
  image: RgbaImage,
  colorSpace: THREE.ColorSpace,
): THREE.DataTexture {
  const pixelCopy = new Uint8Array(image.data.byteLength);
  pixelCopy.set(image.data);

  const texture = new THREE.DataTexture(
    pixelCopy,
    image.width,
    image.height,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.flipY = false;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.colorSpace = colorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates and caches all 6 procedural PBR starter texture pairs (diffuse + normal)
 * from @ac-studio/core once per viewport instance.
 */
export function createStarterTexturePack(size = 256): StarterTexturePack {
  const pack = {} as StarterTexturePack;
  for (const slot of STARTER_TEXTURE_SLOTS) {
    const pair = generateStarterTextureRgba(slot, size);
    pack[slot] = {
      diffuse: rgbaImageToDataTexture(pair.diffuse, THREE.SRGBColorSpace),
      normal: rgbaImageToDataTexture(pair.normal, THREE.NoColorSpace),
    };
  }
  return pack;
}

export function disposeStarterTexturePack(pack: StarterTexturePack): void {
  for (const slot of STARTER_TEXTURE_SLOTS) {
    pack[slot].diffuse.dispose();
    pack[slot].normal.dispose();
  }
}
