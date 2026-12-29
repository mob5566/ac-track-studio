import type { DdsEncodeOptions, RgbaImage } from '../types/index.js';
import {
  DDPF_ALPHAPIXELS,
  DDPF_FOURCC,
  DDPF_RGB,
  DDSCAPS_COMPLEX,
  DDSCAPS_MIPMAP,
  DDSCAPS_TEXTURE,
  DDSD_CAPS,
  DDSD_HEIGHT,
  DDSD_LINEARSIZE,
  DDSD_MIPMAPCOUNT,
  DDSD_PITCH,
  DDSD_PIXELFORMAT,
  DDSD_WIDTH,
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_PIXELFORMAT_SIZE,
  DDS_TOTAL_HEADER_SIZE,
  FOURCC_DXT1,
  FOURCC_DXT5,
} from './dds-constants.js';

interface MipLevel {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Alpha-weighted 2x2 box filter downsampling to avoid dark halos on alpha-tested textures.
 */
function downsampleMip(src: MipLevel): MipLevel {
  const dstW = Math.max(1, src.width >>> 1);
  const dstH = Math.max(1, src.height >>> 1);
  const dst = new Uint8ClampedArray(dstW * dstH * 4);

  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.min(src.height - 1, y * 2);
    const sy1 = Math.min(src.height - 1, y * 2 + 1);
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.min(src.width - 1, x * 2);
      const sx1 = Math.min(src.width - 1, x * 2 + 1);

      const coords = [
        (sy0 * src.width + sx0) * 4,
        (sy0 * src.width + sx1) * 4,
        (sy1 * src.width + sx0) * 4,
        (sy1 * src.width + sx1) * 4,
      ];

      let sumA = 0;
      let sumRW = 0;
      let sumGW = 0;
      let sumBW = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;

      for (const idx of coords) {
        const r = src.data[idx]!;
        const g = src.data[idx + 1]!;
        const b = src.data[idx + 2]!;
        const a = src.data[idx + 3]!;
        sumA += a;
        sumRW += r * a;
        sumGW += g * a;
        sumBW += b * a;
        sumR += r;
        sumG += g;
        sumB += b;
      }

      const outIdx = (y * dstW + x) * 4;
      if (sumA > 0) {
        dst[outIdx] = Math.round(sumRW / sumA);
        dst[outIdx + 1] = Math.round(sumGW / sumA);
        dst[outIdx + 2] = Math.round(sumBW / sumA);
      } else {
        dst[outIdx] = Math.round(sumR / 4);
        dst[outIdx + 1] = Math.round(sumG / 4);
        dst[outIdx + 2] = Math.round(sumB / 4);
      }
      dst[outIdx + 3] = Math.round(sumA / 4);
    }
  }

  return { width: dstW, height: dstH, data: dst };
}

function buildMipChain(image: RgbaImage, generateMipmaps: boolean): MipLevel[] {
  const levels: MipLevel[] = [{ width: image.width, height: image.height, data: image.data }];
  if (!generateMipmaps) {
    return levels;
  }
  let cur = levels[0]!;
  while (cur.width > 1 || cur.height > 1) {
    cur = downsampleMip(cur);
    levels.push(cur);
  }
  return levels;
}

function packRgb565(r: number, g: number, b: number): number {
  const r5 = (Math.max(0, Math.min(255, Math.round(r))) * 31 + 127) / 255 | 0;
  const g6 = (Math.max(0, Math.min(255, Math.round(g))) * 63 + 127) / 255 | 0;
  const b5 = (Math.max(0, Math.min(255, Math.round(b))) * 31 + 127) / 255 | 0;
  return ((r5 & 0x1f) << 11) | ((g6 & 0x3f) << 5) | (b5 & 0x1f);
}

function unpackRgb565(c: number): [number, number, number] {
  const r5 = (c >>> 11) & 0x1f;
  const g6 = (c >>> 5) & 0x3f;
  const b5 = c & 0x1f;
  return [
    (r5 << 3) | (r5 >>> 2),
    (g6 << 2) | (g6 >>> 4),
    (b5 << 3) | (b5 >>> 2),
  ];
}

function encodeBc1ColorBlock(
  blockRgba: Uint8Array,
  out: Uint8Array,
  view: DataView,
  offset: number,
  allowPunchThroughAlpha: boolean
): void {
  let hasTransparent = false;
  let minR = 255;
  let minG = 255;
  let minB = 255;
  let maxR = 0;
  let maxG = 0;
  let maxB = 0;
  let opaqueCount = 0;

  for (let i = 0; i < 16; i++) {
    const a = blockRgba[i * 4 + 3]!;
    if (allowPunchThroughAlpha && a < 128) {
      hasTransparent = true;
      continue;
    }
    opaqueCount++;
    const r = blockRgba[i * 4]!;
    const g = blockRgba[i * 4 + 1]!;
    const b = blockRgba[i * 4 + 2]!;
    if (r < minR) minR = r;
    if (g < minG) minG = g;
    if (b < minB) minB = b;
    if (r > maxR) maxR = r;
    if (g > maxG) maxG = g;
    if (b > maxB) maxB = b;
  }

  if (opaqueCount === 0) {
    // Fully transparent DXT1 block (c0 = c1 = 0, all indices = 3)
    view.setUint16(offset, 0, true);
    view.setUint16(offset + 2, 0, true);
    view.setUint32(offset + 4, 0xffffffff, true);
    return;
  }

  // Compute mean and principal axis (covariance power iteration) over opaque pixels
  // so negatively-correlated channels (e.g., red-vs-green or normal maps) pick optimal endpoints.
  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  for (let i = 0; i < 16; i++) {
    if (allowPunchThroughAlpha && blockRgba[i * 4 + 3]! < 128) continue;
    meanR += blockRgba[i * 4]!;
    meanG += blockRgba[i * 4 + 1]!;
    meanB += blockRgba[i * 4 + 2]!;
  }
  meanR /= opaqueCount;
  meanG /= opaqueCount;
  meanB /= opaqueCount;

  let covRR = 0, covRG = 0, covRB = 0, covGG = 0, covGB = 0, covBB = 0;
  for (let i = 0; i < 16; i++) {
    if (allowPunchThroughAlpha && blockRgba[i * 4 + 3]! < 128) continue;
    const dr = blockRgba[i * 4]! - meanR;
    const dg = blockRgba[i * 4 + 1]! - meanG;
    const db = blockRgba[i * 4 + 2]! - meanB;
    covRR += dr * dr;
    covRG += dr * dg;
    covRB += dr * db;
    covGG += dg * dg;
    covGB += dg * db;
    covBB += db * db;
  }

  let axR = maxR - minR;
  let axG = maxG - minG;
  let axB = maxB - minB;
  if (axR === 0 && axG === 0 && axB === 0) {
    axR = 1;
  }
  // 4 iterations of power iteration converge rapidly on 3x3 symmetric covariance
  for (let iter = 0; iter < 4; iter++) {
    const nr = covRR * axR + covRG * axG + covRB * axB;
    const ng = covRG * axR + covGG * axG + covGB * axB;
    const nb = covRB * axR + covGB * axG + covBB * axB;
    const len = Math.hypot(nr, ng, nb);
    if (len < 1e-6) break;
    axR = nr / len;
    axG = ng / len;
    axB = nb / len;
  }

  let minProj = Infinity;
  let maxProj = -Infinity;
  let epMinR = minR, epMinG = minG, epMinB = minB;
  let epMaxR = maxR, epMaxG = maxG, epMaxB = maxB;
  for (let i = 0; i < 16; i++) {
    if (allowPunchThroughAlpha && blockRgba[i * 4 + 3]! < 128) continue;
    const r = blockRgba[i * 4]!;
    const g = blockRgba[i * 4 + 1]!;
    const b = blockRgba[i * 4 + 2]!;
    const proj = (r - meanR) * axR + (g - meanG) * axG + (b - meanB) * axB;
    if (proj < minProj) {
      minProj = proj;
      epMinR = r;
      epMinG = g;
      epMinB = b;
    }
    if (proj > maxProj) {
      maxProj = proj;
      epMaxR = r;
      epMaxG = g;
      epMaxB = b;
    }
  }

  let c0 = packRgb565(epMaxR, epMaxG, epMaxB);
  let c1 = packRgb565(epMinR, epMinG, epMinB);

  if (hasTransparent) {
    // 3-color + transparent mode requires c0 <= c1
    if (c0 > c1) {
      const tmp = c0;
      c0 = c1;
      c1 = tmp;
    }
  } else {
    // 4-color opaque mode requires c0 > c1 (unless block is uniform color, where index 0 is always opaque)
    if (c0 < c1) {
      const tmp = c0;
      c0 = c1;
      c1 = tmp;
    } else if (c0 === c1 && (maxR !== minR || maxG !== minG || maxB !== minB)) {
      if (c0 < 0xffff) c0++;
      else c1--;
    }
  }

  const [r0, g0, b0] = unpackRgb565(c0);
  const [r1, g1, b1] = unpackRgb565(c1);

  const pal: [number, number, number][] = [];
  if (hasTransparent) {
    pal.push(
      [r0, g0, b0],
      [r1, g1, b1],
      [(r0 + r1) >>> 1, (g0 + g1) >>> 1, (b0 + b1) >>> 1]
    );
  } else if (c0 > c1) {
    pal.push(
      [r0, g0, b0],
      [r1, g1, b1],
      [Math.floor((2 * r0 + r1 + 1) / 3), Math.floor((2 * g0 + g1 + 1) / 3), Math.floor((2 * b0 + b1 + 1) / 3)],
      [Math.floor((r0 + 2 * r1 + 1) / 3), Math.floor((g0 + 2 * g1 + 1) / 3), Math.floor((b0 + 2 * b1 + 1) / 3)]
    );
  } else {
    // Uniform block: always select index 0 (opaque in both DXT1 and DXT5)
    pal.push([r0, g0, b0]);
  }

  let bits = 0;
  for (let i = 0; i < 16; i++) {
    let bestIdx = 0;
    if (hasTransparent && blockRgba[i * 4 + 3]! < 128) {
      bestIdx = 3;
    } else if (pal.length > 1) {
      const r = blockRgba[i * 4]!;
      const g = blockRgba[i * 4 + 1]!;
      const b = blockRgba[i * 4 + 2]!;
      let bestErr = Infinity;
      for (let p = 0; p < pal.length; p++) {
        const dr = r - pal[p]![0];
        const dg = g - pal[p]![1];
        const db = b - pal[p]![2];
        const err = dr * dr + dg * dg + db * db;
        if (err < bestErr) {
          bestErr = err;
          bestIdx = p;
        }
      }
    }
    bits |= bestIdx << (i * 2);
  }

  view.setUint16(offset, c0, true);
  view.setUint16(offset + 2, c1, true);
  view.setUint32(offset + 4, bits >>> 0, true);
  void out;
}

function encodeDxt5AlphaBlock(blockRgba: Uint8Array, out: Uint8Array, offset: number): void {
  let minA = 255;
  let maxA = 0;
  for (let i = 0; i < 16; i++) {
    const a = blockRgba[i * 4 + 3]!;
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
  }

  const a0 = maxA;
  const a1 = minA;
  out[offset] = a0;
  out[offset + 1] = a1;

  if (a0 === a1) {
    out[offset + 2] = 0;
    out[offset + 3] = 0;
    out[offset + 4] = 0;
    out[offset + 5] = 0;
    out[offset + 6] = 0;
    out[offset + 7] = 0;
    return;
  }

  // a0 > a1 -> 8-level smooth interpolation
  const palette = new Uint8Array(8);
  palette[0] = a0;
  palette[1] = a1;
  for (let k = 1; k <= 6; k++) {
    palette[k + 1] = Math.round(((7 - k) * a0 + k * a1) / 7);
  }

  let lo24 = 0;
  let hi24 = 0;
  for (let i = 0; i < 16; i++) {
    const a = blockRgba[i * 4 + 3]!;
    let bestIdx = 0;
    let bestDist = 256;
    for (let p = 0; p < 8; p++) {
      const dist = Math.abs(a - palette[p]!);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = p;
      }
    }
    if (i < 8) {
      lo24 |= bestIdx << (i * 3);
    } else {
      hi24 |= bestIdx << ((i - 8) * 3);
    }
  }

  out[offset + 2] = lo24 & 0xff;
  out[offset + 3] = (lo24 >>> 8) & 0xff;
  out[offset + 4] = (lo24 >>> 16) & 0xff;
  out[offset + 5] = hi24 & 0xff;
  out[offset + 6] = (hi24 >>> 8) & 0xff;
  out[offset + 7] = (hi24 >>> 16) & 0xff;
}

function extractBlock4x4(mip: MipLevel, bx: number, by: number, blockRgba: Uint8Array): void {
  for (let py = 0; py < 4; py++) {
    const y = Math.min(mip.height - 1, by * 4 + py);
    for (let px = 0; px < 4; px++) {
      const x = Math.min(mip.width - 1, bx * 4 + px);
      const src = (y * mip.width + x) * 4;
      const dst = (py * 4 + px) * 4;
      blockRgba[dst] = mip.data[src]!;
      blockRgba[dst + 1] = mip.data[src + 1]!;
      blockRgba[dst + 2] = mip.data[src + 2]!;
      blockRgba[dst + 3] = mip.data[src + 3]!;
    }
  }
}

/**
 * Encodes an RGBA8888 image strictly into a 128-byte DX9 DDS buffer (NEVER DX10 FourCC).
 * Supports DXT1, DXT5, and uncompressed A8R8G8B8 (RGBA), with optional full mipmap chain.
 */
export function encodeDds(image: RgbaImage, options?: DdsEncodeOptions): Uint8Array {
  const { width, height, data } = image;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length !== width * height * 4
  ) {
    throw new Error(`Invalid RGBA image dimensions ${width}x${height} (data length ${data.length})`);
  }

  const format = options?.format ?? 'DXT5';
  const generateMipmaps = options?.mipmaps ?? true;
  const mips = buildMipChain(image, generateMipmaps);

  const isCompressed = format === 'DXT1' || format === 'DXT5';
  const blockBytes = format === 'DXT1' ? 8 : 16;

  let totalPayloadBytes = 0;
  for (const mip of mips) {
    if (isCompressed) {
      const bx = Math.max(1, Math.ceil(mip.width / 4));
      const by = Math.max(1, Math.ceil(mip.height / 4));
      totalPayloadBytes += bx * by * blockBytes;
    } else {
      totalPayloadBytes += mip.width * mip.height * 4;
    }
  }

  const out = new Uint8Array(DDS_TOTAL_HEADER_SIZE + totalPayloadBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // 128-byte DX9 DDS header (strictly NO DX10 extension)
  view.setUint32(0, DDS_MAGIC, true);
  view.setUint32(4, DDS_HEADER_SIZE, true);

  let dwFlags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT;
  if (mips.length > 1) {
    dwFlags |= DDSD_MIPMAPCOUNT;
  }
  dwFlags |= isCompressed ? DDSD_LINEARSIZE : DDSD_PITCH;
  view.setUint32(8, dwFlags, true);

  view.setUint32(12, height, true);
  view.setUint32(16, width, true);

  const pitchOrLinear = isCompressed
    ? Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * blockBytes
    : width * 4;
  view.setUint32(20, pitchOrLinear, true);
  view.setUint32(24, 0, true); // dwDepth
  view.setUint32(28, mips.length, true); // dwMipMapCount

  // DDS_PIXELFORMAT (offset 76..107)
  view.setUint32(76, DDS_PIXELFORMAT_SIZE, true);
  if (format === 'DXT1') {
    view.setUint32(80, DDPF_FOURCC, true);
    view.setUint32(84, FOURCC_DXT1, true);
  } else if (format === 'DXT5') {
    view.setUint32(80, DDPF_FOURCC, true);
    view.setUint32(84, FOURCC_DXT5, true);
  } else {
    // Standard DX9 A8R8G8B8 (BGRA byte order on little-endian)
    view.setUint32(80, DDPF_RGB | DDPF_ALPHAPIXELS, true);
    view.setUint32(84, 0, true);
    view.setUint32(88, 32, true);
    view.setUint32(92, 0x00ff0000, true); // R
    view.setUint32(96, 0x0000ff00, true); // G
    view.setUint32(100, 0x000000ff, true); // B
    view.setUint32(104, 0xff000000, true); // A
  }

  let dwCaps = DDSCAPS_TEXTURE;
  if (mips.length > 1) {
    dwCaps |= DDSCAPS_COMPLEX | DDSCAPS_MIPMAP;
  }
  view.setUint32(108, dwCaps, true);

  // Encode mip levels sequentially
  let cursor = DDS_TOTAL_HEADER_SIZE;
  const blockRgba = new Uint8Array(64);

  for (const mip of mips) {
    if (format === 'RGBA') {
      const count = mip.width * mip.height;
      for (let i = 0; i < count; i++) {
        const src = i * 4;
        // A8R8G8B8 little-endian byte order: B, G, R, A
        out[cursor] = mip.data[src + 2]!;
        out[cursor + 1] = mip.data[src + 1]!;
        out[cursor + 2] = mip.data[src]!;
        out[cursor + 3] = mip.data[src + 3]!;
        cursor += 4;
      }
    } else {
      const blocksX = Math.max(1, Math.ceil(mip.width / 4));
      const blocksY = Math.max(1, Math.ceil(mip.height / 4));
      for (let by = 0; by < blocksY; by++) {
        for (let bx = 0; bx < blocksX; bx++) {
          extractBlock4x4(mip, bx, by, blockRgba);
          if (format === 'DXT1') {
            encodeBc1ColorBlock(blockRgba, out, view, cursor, true);
            cursor += 8;
          } else {
            encodeDxt5AlphaBlock(blockRgba, out, cursor);
            encodeBc1ColorBlock(blockRgba, out, view, cursor + 8, false);
            cursor += 16;
          }
        }
      }
    }
  }

  return out;
}
