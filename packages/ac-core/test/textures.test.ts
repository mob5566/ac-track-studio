import { describe, expect, it } from 'vitest';
import {
  decodeDds,
  decodePng,
  generateStarterTextureRgba,
  generateStarterTextures,
  getStarterTextureNames,
  inspectDdsHeader,
  inspectPngDimensions,
  isPngSignature,
  STARTER_TEXTURE_SLOTS,
} from '../src/index.js';

describe('M2 Procedural PBR Starter Texture Pack', () => {
  it('generates 12 valid mipmapped DX9 DDS textures (no DX10, no ac_crew.dds)', () => {
    const names = getStarterTextureNames('dds');
    const pack = generateStarterTextures('dds');

    expect(pack.size).toBe(12);
    for (const slot of STARTER_TEXTURE_SLOTS) {
      const pair = names[slot];
      expect(pair.diffuse.toLowerCase()).not.toBe('ac_crew.dds');
      expect(pair.normal.toLowerCase()).not.toBe('ac_crew.dds');

      const diffBytes = pack.get(pair.diffuse);
      const normBytes = pack.get(pair.normal);
      expect(diffBytes).toBeDefined();
      expect(normBytes).toBeDefined();

      for (const bytes of [diffBytes!, normBytes!]) {
        const hdr = inspectDdsHeader(bytes);
        expect(hdr.isDx10).toBe(false);
        expect(hdr.width).toBe(256);
        expect(hdr.height).toBe(256);
        expect(hdr.mipCount).toBe(9);
        expect(hdr.fourCC).toBe('DXT1');

        const decoded = decodeDds(bytes);
        expect(decoded.width).toBe(256);
        expect(decoded.height).toBe(256);
        expect(decoded.data.length).toBe(256 * 256 * 4);
      }
    }
  });

  it('generates 12 valid RGBA PNG textures when format is png', () => {
    const names = getStarterTextureNames('png');
    const pack = generateStarterTextures('png');

    expect(pack.size).toBe(12);
    for (const slot of STARTER_TEXTURE_SLOTS) {
      const pair = names[slot];
      for (const filename of [pair.diffuse, pair.normal]) {
        const bytes = pack.get(filename);
        expect(bytes).toBeDefined();
        expect(isPngSignature(bytes!)).toBe(true);
        const dims = inspectPngDimensions(bytes!);
        expect(dims.width).toBe(256);
        expect(dims.height).toBe(256);
        expect(dims.bitDepth).toBe(8);
        expect(dims.colorType).toBe(6);

        const decoded = decodePng(bytes!);
        expect(decoded.data.length).toBe(256 * 256 * 4);
      }
    }
  });

  it('produces genuinely procedural, tileable diffuse and Z-dominant tangent-space normal maps', () => {
    const size = 128;
    for (const slot of STARTER_TEXTURE_SLOTS) {
      const { diffuse, normal } = generateStarterTextureRgba(slot, size);

      // Non-flat diffuse luminance variance
      let sumLum = 0;
      let sumLumSq = 0;
      const totalPx = size * size;
      for (let i = 0; i < totalPx; i++) {
        const off = i * 4;
        const lum =
          0.299 * diffuse.data[off]! +
          0.587 * diffuse.data[off + 1]! +
          0.114 * diffuse.data[off + 2]!;
        sumLum += lum;
        sumLumSq += lum * lum;
      }
      const meanLum = sumLum / totalPx;
      const stdLum = Math.sqrt(Math.max(0, sumLumSq / totalPx - meanLum * meanLum));
      expect(stdLum).toBeGreaterThan(4.0);

      // Tangent-space normal map checks: B dominant, R/G centered near 128, non-zero perturbation
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumRSq = 0;
      let sumGSq = 0;
      for (let i = 0; i < totalPx; i++) {
        const off = i * 4;
        const r = normal.data[off]!;
        const g = normal.data[off + 1]!;
        const b = normal.data[off + 2]!;
        sumR += r;
        sumG += g;
        sumB += b;
        sumRSq += r * r;
        sumGSq += g * g;
      }
      const meanR = sumR / totalPx;
      const meanG = sumG / totalPx;
      const meanB = sumB / totalPx;
      const stdR = Math.sqrt(Math.max(0, sumRSq / totalPx - meanR * meanR));
      const stdG = Math.sqrt(Math.max(0, sumGSq / totalPx - meanG * meanG));

      expect(meanB).toBeGreaterThan(205);
      expect(meanR).toBeGreaterThan(118);
      expect(meanR).toBeLessThan(138);
      expect(meanG).toBeGreaterThan(118);
      expect(meanG).toBeLessThan(138);
      expect(stdR > 3 || stdG > 3).toBe(true);

      // Seamless edge wrap check (left col vs right col, top row vs bottom row)
      let horizSeamDiff = 0;
      let vertSeamDiff = 0;
      for (let y = 0; y < size; y++) {
        const lOff = (y * size) * 4;
        const rOff = (y * size + size - 1) * 4;
        horizSeamDiff +=
          Math.abs(diffuse.data[lOff]! - diffuse.data[rOff]!) +
          Math.abs(diffuse.data[lOff + 1]! - diffuse.data[rOff + 1]!) +
          Math.abs(diffuse.data[lOff + 2]! - diffuse.data[rOff + 2]!);
      }
      for (let x = 0; x < size; x++) {
        const tOff = x * 4;
        const bOff = ((size - 1) * size + x) * 4;
        vertSeamDiff +=
          Math.abs(diffuse.data[tOff]! - diffuse.data[bOff]!) +
          Math.abs(diffuse.data[tOff + 1]! - diffuse.data[bOff + 1]!) +
          Math.abs(diffuse.data[tOff + 2]! - diffuse.data[bOff + 2]!);
      }
      expect(horizSeamDiff / (size * 3)).toBeLessThan(18);
      expect(vertSeamDiff / (size * 3)).toBeLessThan(18);
    }
  });

  it('is deterministic and protects internal cache against caller buffer mutation', () => {
    const names = getStarterTextureNames('dds');
    const a = generateStarterTextures('dds');
    const firstByte = a.get(names.road.diffuse)![0]!;

    // Mutate returned buffer
    a.get(names.road.diffuse)![0] = (firstByte + 1) & 0xff;

    const b = generateStarterTextures('dds');
    expect(b.get(names.road.diffuse)![0]).toBe(firstByte);
  });
});
