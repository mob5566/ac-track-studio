import type { DdsFormat, DdsHeaderInfo, DecodedDdsImage } from '../types/index.js';
import {
  DDPF_FOURCC,
  DDPF_LUMINANCE,
  DDPF_RGB,
  DDSD_MIPMAPCOUNT,
  DDS_DX10_HEADER_SIZE,
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_PIXELFORMAT_SIZE,
  DDS_TOTAL_HEADER_SIZE,
  FOURCC_DX10,
  FOURCC_DXT1,
  FOURCC_DXT3,
  FOURCC_DXT5,
  fourCCToString,
} from './dds-constants.js';

interface MaskChannel {
  shift: number;
  max: number;
}

function parseChannelMask(mask: number): MaskChannel | null {
  const m = mask >>> 0;
  if (m === 0) {
    return null;
  }
  let shift = 0;
  let shifted = m;
  while ((shifted & 1) === 0 && shift < 32) {
    shifted >>>= 1;
    shift++;
  }
  return { shift, max: shifted };
}

function extractMaskValue(pixel: number, ch: MaskChannel | null, defaultVal: number): number {
  if (!ch || ch.max === 0) {
    return defaultVal;
  }
  const raw = (pixel >>> ch.shift) & ch.max;
  if (ch.max === 255) {
    return raw;
  }
  return Math.round((raw * 255) / ch.max);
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

function decodeDxt1Block(
  bytes: Uint8Array,
  view: DataView,
  blockOffset: number,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bx: number,
  by: number,
  alwaysFourColor: boolean
): void {
  const c0 = view.getUint16(blockOffset, true);
  const c1 = view.getUint16(blockOffset + 2, true);
  const bits = view.getUint32(blockOffset + 4, true);

  const [r0, g0, b0] = unpackRgb565(c0);
  const [r1, g1, b1] = unpackRgb565(c1);

  let r2: number;
  let g2: number;
  let b2: number;
  let a2 = 255;
  let r3: number;
  let g3: number;
  let b3: number;
  let a3 = 255;

  if (alwaysFourColor || c0 > c1) {
    r2 = Math.floor((2 * r0 + r1 + 1) / 3);
    g2 = Math.floor((2 * g0 + g1 + 1) / 3);
    b2 = Math.floor((2 * b0 + b1 + 1) / 3);
    r3 = Math.floor((r0 + 2 * r1 + 1) / 3);
    g3 = Math.floor((g0 + 2 * g1 + 1) / 3);
    b3 = Math.floor((b0 + 2 * b1 + 1) / 3);
  } else {
    r2 = (r0 + r1) >>> 1;
    g2 = (g0 + g1) >>> 1;
    b2 = (b0 + b1) >>> 1;
    r3 = 0;
    g3 = 0;
    b3 = 0;
    a3 = 0;
  }

  const palR = [r0, r1, r2, r3];
  const palG = [g0, g1, g2, g3];
  const palB = [b0, b1, b2, b3];
  const palA = [255, 255, a2, a3];

  for (let py = 0; py < 4; py++) {
    const y = by * 4 + py;
    if (y >= height) continue;
    for (let px = 0; px < 4; px++) {
      const x = bx * 4 + px;
      if (x >= width) continue;
      const idx = (bits >>> ((py * 4 + px) * 2)) & 0x3;
      const dst = (y * width + x) * 4;
      rgba[dst] = palR[idx]!;
      rgba[dst + 1] = palG[idx]!;
      rgba[dst + 2] = palB[idx]!;
      if (!alwaysFourColor) {
        rgba[dst + 3] = palA[idx]!;
      }
    }
  }
  void bytes;
}

function decodeDxt3AlphaBlock(
  bytes: Uint8Array,
  blockOffset: number,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bx: number,
  by: number
): void {
  for (let i = 0; i < 16; i++) {
    const px = i & 3;
    const py = i >>> 2;
    const x = bx * 4 + px;
    const y = by * 4 + py;
    if (x >= width || y >= height) continue;
    const byteVal = bytes[blockOffset + (i >>> 1)]!;
    const a4 = (i & 1) === 0 ? byteVal & 0x0f : (byteVal >>> 4) & 0x0f;
    rgba[(y * width + x) * 4 + 3] = (a4 << 4) | a4;
  }
}

function decodeDxt5AlphaBlock(
  bytes: Uint8Array,
  blockOffset: number,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bx: number,
  by: number
): void {
  const a0 = bytes[blockOffset]!;
  const a1 = bytes[blockOffset + 1]!;
  const palette = new Uint8Array(8);
  palette[0] = a0;
  palette[1] = a1;

  if (a0 > a1) {
    for (let k = 1; k <= 6; k++) {
      palette[k + 1] = Math.round(((7 - k) * a0 + k * a1) / 7);
    }
  } else {
    for (let k = 1; k <= 4; k++) {
      palette[k + 1] = Math.round(((5 - k) * a0 + k * a1) / 5);
    }
    palette[6] = 0;
    palette[7] = 255;
  }

  // 48-bit little-endian bitstream split into two 24-bit words (8 texels each) to avoid 32-bit JS shift truncation
  const lo24 =
    bytes[blockOffset + 2]! |
    (bytes[blockOffset + 3]! << 8) |
    (bytes[blockOffset + 4]! << 16);
  const hi24 =
    bytes[blockOffset + 5]! |
    (bytes[blockOffset + 6]! << 8) |
    (bytes[blockOffset + 7]! << 16);

  for (let i = 0; i < 16; i++) {
    const px = i & 3;
    const py = i >>> 2;
    const x = bx * 4 + px;
    const y = by * 4 + py;
    if (x >= width || y >= height) continue;
    const aIdx = i < 8 ? (lo24 >>> (i * 3)) & 0x7 : (hi24 >>> ((i - 8) * 3)) & 0x7;
    rgba[(y * width + x) * 4 + 3] = palette[aIdx]!;
  }
}

/**
 * Inspects a DDS buffer header without decoding pixel data.
 */
export function inspectDdsHeader(bytes: Uint8Array): DdsHeaderInfo {
  if (bytes.byteLength < DDS_TOTAL_HEADER_SIZE) {
    throw new Error(`DDS buffer too short (${bytes.byteLength} bytes; expected >= 128)`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== DDS_MAGIC) {
    throw new Error('Invalid DDS magic (expected "DDS ")');
  }
  const dwSize = view.getUint32(4, true);
  if (dwSize !== DDS_HEADER_SIZE) {
    throw new Error(`Invalid DDS header size ${dwSize} (expected 124)`);
  }
  const dwFlags = view.getUint32(8, true);
  const height = view.getUint32(12, true);
  const width = view.getUint32(16, true);
  const rawMipCount = view.getUint32(28, true);
  const hasMipmapsFlag = (dwFlags & DDSD_MIPMAPCOUNT) !== 0;
  const mipCount = hasMipmapsFlag && rawMipCount > 0 ? rawMipCount : 1;

  const pfSize = view.getUint32(76, true);
  if (pfSize !== DDS_PIXELFORMAT_SIZE) {
    throw new Error(`Invalid DDS_PIXELFORMAT size ${pfSize} (expected 32)`);
  }
  const pfFlags = view.getUint32(80, true);
  const pfFourCC = view.getUint32(84, true);
  const rgbBitCount = view.getUint32(88, true);
  const rMask = view.getUint32(92, true);

  let format: DdsFormat | 'DX10' | 'UNKNOWN' = 'UNKNOWN';
  let isDx10 = false;
  let dxgiFormat: number | undefined;
  let fourCC = '';

  if ((pfFlags & DDPF_FOURCC) !== 0) {
    fourCC = fourCCToString(pfFourCC);
    if (pfFourCC === FOURCC_DXT1) {
      format = 'DXT1';
    } else if (pfFourCC === FOURCC_DXT3) {
      format = 'DXT3';
    } else if (pfFourCC === FOURCC_DXT5) {
      format = 'DXT5';
    } else if (pfFourCC === FOURCC_DX10) {
      isDx10 = true;
      format = 'DX10';
      if (bytes.byteLength >= DDS_TOTAL_HEADER_SIZE + DDS_DX10_HEADER_SIZE) {
        dxgiFormat = view.getUint32(DDS_TOTAL_HEADER_SIZE, true);
      }
    }
  } else if ((pfFlags & DDPF_RGB) !== 0) {
    format = rMask === 0x00ff0000 ? 'BGRA' : 'RGBA';
  } else if ((pfFlags & DDPF_LUMINANCE) !== 0) {
    format = 'RGBA';
  }

  return {
    width,
    height,
    mipCount,
    fourCC,
    format,
    isDx10,
    ...(dxgiFormat !== undefined ? { dxgiFormat } : {}),
    rgbBitCount,
    hasMipmapsFlag,
  };
}

export interface DdsPayloadValidation {
  info: DdsHeaderInfo;
  dataOffset: number;
  mip0Bytes: number;
  fullChainBytes: number;
  hasTruncatedMipChain: boolean;
}

/**
 * Validates DDS header fields (non-zero dimensions, known pixel format, full DX10 header)
 * and verifies that pixel payload bytes cover mip level 0 and any declared mipmap chain.
 */
export function validateDdsPayload(bytes: Uint8Array): DdsPayloadValidation {
  const info = inspectDdsHeader(bytes);
  const { width, height, mipCount } = info;
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid DDS dimensions ${width}x${height}`);
  }
  if (info.format === 'UNKNOWN') {
    throw new Error(
      `Unsupported DDS pixel format (FourCC="${info.fourCC}", bpp=${info.rgbBitCount})`
    );
  }

  let dataOffset = DDS_TOTAL_HEADER_SIZE;
  let blockBytes: number | null = null;
  let bytesPerPixel: number | null = null;

  if (info.isDx10) {
    if (bytes.byteLength < DDS_TOTAL_HEADER_SIZE + DDS_DX10_HEADER_SIZE) {
      throw new Error('Truncated DX10 DDS header');
    }
    dataOffset = DDS_TOTAL_HEADER_SIZE + DDS_DX10_HEADER_SIZE;
    const dxgi = info.dxgiFormat ?? 0;
    if (dxgi === 71 || dxgi === 72 || dxgi === 80 || dxgi === 81) {
      // BC1 / BC4 (8 bytes per 4x4 block)
      blockBytes = 8;
    } else if (
      dxgi === 74 ||
      dxgi === 75 ||
      dxgi === 77 ||
      dxgi === 78 ||
      dxgi === 83 ||
      dxgi === 84 ||
      dxgi === 95 ||
      dxgi === 96 ||
      dxgi === 98 ||
      dxgi === 99
    ) {
      // BC2 / BC3 / BC5 / BC6H / BC7 (16 bytes per 4x4 block)
      blockBytes = 16;
    } else if (dxgi === 28 || dxgi === 29 || dxgi === 87 || dxgi === 91) {
      // RGBA8 / BGRA8
      bytesPerPixel = 4;
    } else {
      throw new Error(`Unsupported DX10 DDS DXGI format: ${dxgi}`);
    }
  } else if (info.format === 'DXT1') {
    blockBytes = 8;
  } else if (info.format === 'DXT3' || info.format === 'DXT5') {
    blockBytes = 16;
  } else {
    const bpp = info.rgbBitCount;
    if (bpp !== 8 && bpp !== 16 && bpp !== 24 && bpp !== 32) {
      throw new Error(`Unsupported uncompressed DDS bit count: ${bpp}`);
    }
    bytesPerPixel = bpp / 8;
  }

  const levelSize = (w: number, h: number): number => {
    if (blockBytes !== null) {
      return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * blockBytes;
    }
    return w * h * bytesPerPixel!;
  };

  const mip0Bytes = levelSize(width, height);
  if (bytes.byteLength < dataOffset + mip0Bytes) {
    throw new Error(
      `Truncated DDS pixel payload: needed ${mip0Bytes} bytes for mip 0 at offset ${dataOffset}, buffer is ${bytes.byteLength} bytes`
    );
  }

  const maxPossibleMips = Math.floor(Math.log2(Math.max(width, height))) + 1;
  let hasTruncatedMipChain = false;
  let fullChainBytes = 0;

  if (info.hasMipmapsFlag && mipCount > 1) {
    if (mipCount > maxPossibleMips) {
      hasTruncatedMipChain = true;
    }
    const levelsToCheck = Math.min(mipCount, maxPossibleMips);
    let lw = width;
    let lh = height;
    for (let level = 0; level < levelsToCheck; level++) {
      fullChainBytes += levelSize(lw, lh);
      if (dataOffset + fullChainBytes > bytes.byteLength) {
        hasTruncatedMipChain = true;
        break;
      }
      lw = Math.max(1, lw >>> 1);
      lh = Math.max(1, lh >>> 1);
    }
  } else {
    fullChainBytes = mip0Bytes;
  }

  return {
    info,
    dataOffset,
    mip0Bytes,
    fullChainBytes,
    hasTruncatedMipChain,
  };
}


/**
 * Decodes top mip level (level 0) of a DX9 DDS (DXT1, DXT3, DXT5, RGBA, BGRA, RGB24, L8/A8L8)
 * or DX10-wrapped BC1/BC2/BC3/RGBA/BGRA image into RGBA8888 Uint8ClampedArray.
 */
export function decodeDds(bytes: Uint8Array): DecodedDdsImage {
  const info = inspectDdsHeader(bytes);
  const { width, height, mipCount } = info;
  if (width === 0 || height === 0) {
    throw new Error(`Invalid DDS dimensions ${width}x${height}`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dataOffset = DDS_TOTAL_HEADER_SIZE;
  let effectiveFormat: DdsFormat | null = null;
  let isDx10 = false;

  if (info.isDx10) {
    isDx10 = true;
    if (bytes.byteLength < DDS_TOTAL_HEADER_SIZE + DDS_DX10_HEADER_SIZE) {
      throw new Error('Truncated DX10 DDS header');
    }
    dataOffset = DDS_TOTAL_HEADER_SIZE + DDS_DX10_HEADER_SIZE;
    const dxgi = info.dxgiFormat ?? 0;
    // DXGI_FORMAT_BC1_UNORM (71) / SRGB (72)
    if (dxgi === 71 || dxgi === 72) effectiveFormat = 'DXT1';
    // DXGI_FORMAT_BC2_UNORM (74) / SRGB (75)
    else if (dxgi === 74 || dxgi === 75) effectiveFormat = 'DXT3';
    // DXGI_FORMAT_BC3_UNORM (77) / SRGB (78)
    else if (dxgi === 77 || dxgi === 78) effectiveFormat = 'DXT5';
    // DXGI_FORMAT_R8G8B8A8_UNORM (28) / SRGB (29)
    else if (dxgi === 28 || dxgi === 29) effectiveFormat = 'RGBA';
    // DXGI_FORMAT_B8G8R8A8_UNORM (87) / SRGB (91)
    else if (dxgi === 87 || dxgi === 91) effectiveFormat = 'BGRA';
    else {
      throw new Error(`Unsupported DX10 DDS DXGI format: ${dxgi}`);
    }
  } else if (info.format !== 'UNKNOWN' && info.format !== 'DX10') {
    effectiveFormat = info.format;
  } else {
    throw new Error(`Unsupported DDS pixel format (FourCC="${info.fourCC}", bpp=${info.rgbBitCount})`);
  }

  const MAX_DDS_DIMENSION = 65536;
  const MAX_DDS_PIXELS = 268_435_456; // 16384 * 16384
  const assertSafeAllocation = (): Uint8ClampedArray => {
    if (
      width > MAX_DDS_DIMENSION ||
      height > MAX_DDS_DIMENSION ||
      width * height > MAX_DDS_PIXELS
    ) {
      throw new Error(`DDS dimensions ${width}x${height} exceed maximum supported size`);
    }
    return new Uint8ClampedArray(width * height * 4);
  };

  if (effectiveFormat === 'DXT1' || effectiveFormat === 'DXT3' || effectiveFormat === 'DXT5') {
    const blocksX = Math.max(1, Math.ceil(width / 4));
    const blocksY = Math.max(1, Math.ceil(height / 4));
    const blockBytes = effectiveFormat === 'DXT1' ? 8 : 16;
    const needed = blocksX * blocksY * blockBytes;
    if (dataOffset + needed > bytes.byteLength) {
      throw new Error(
        `Truncated DDS ${effectiveFormat} payload: needed ${needed} bytes at offset ${dataOffset}, file is ${bytes.byteLength} bytes`
      );
    }

    const rgba = assertSafeAllocation();

    let cursor = dataOffset;
    for (let by = 0; by < blocksY; by++) {
      for (let bx = 0; bx < blocksX; bx++) {
        if (effectiveFormat === 'DXT1') {
          decodeDxt1Block(bytes, view, cursor, rgba, width, height, bx, by, false);
          cursor += 8;
        } else if (effectiveFormat === 'DXT3') {
          decodeDxt3AlphaBlock(bytes, cursor, rgba, width, height, bx, by);
          decodeDxt1Block(bytes, view, cursor + 8, rgba, width, height, bx, by, true);
          cursor += 16;
        } else {
          decodeDxt5AlphaBlock(bytes, cursor, rgba, width, height, bx, by);
          decodeDxt1Block(bytes, view, cursor + 8, rgba, width, height, bx, by, true);
          cursor += 16;
        }
      }
    }

    return {
      width,
      height,
      data: rgba,
      format: effectiveFormat,
      mipCount,
      isDx10,
    };
  }

  // Uncompressed pixel data
  if (isDx10) {
    const needed = width * height * 4;
    if (dataOffset + needed > bytes.byteLength) {
      throw new Error(`Truncated DX10 uncompressed DDS payload: needed ${needed} bytes`);
    }
    const rgba = assertSafeAllocation();
    const isBgra = effectiveFormat === 'BGRA';
    for (let i = 0; i < width * height; i++) {
      const src = dataOffset + i * 4;
      const dst = i * 4;
      if (isBgra) {
        rgba[dst] = bytes[src + 2]!;
        rgba[dst + 1] = bytes[src + 1]!;
        rgba[dst + 2] = bytes[src]!;
        rgba[dst + 3] = bytes[src + 3]!;
      } else {
        rgba[dst] = bytes[src]!;
        rgba[dst + 1] = bytes[src + 1]!;
        rgba[dst + 2] = bytes[src + 2]!;
        rgba[dst + 3] = bytes[src + 3]!;
      }
    }
    return {
      width,
      height,
      data: rgba,
      format: effectiveFormat,
      mipCount,
      isDx10: true,
    };
  }

  // DX9 mask-driven uncompressed decoding (supports 32bpp RGBA/BGRA/RGBX/BGRX, 24bpp RGB, 16bpp A8L8, 8bpp L8)
  const pfFlags = view.getUint32(80, true);
  const bpp = info.rgbBitCount;
  if (bpp !== 8 && bpp !== 16 && bpp !== 24 && bpp !== 32) {
    throw new Error(`Unsupported uncompressed DDS bit count: ${bpp}`);
  }
  const bytesPerPixel = bpp / 8;
  const needed = width * height * bytesPerPixel;
  if (dataOffset + needed > bytes.byteLength) {
    throw new Error(`Truncated uncompressed DDS payload: needed ${needed} bytes`);
  }

  const rgba = assertSafeAllocation();

  const rMask = view.getUint32(92, true);
  const gMask = view.getUint32(96, true);
  const bMask = view.getUint32(100, true);
  const aMask = view.getUint32(104, true);

  const isLum = (pfFlags & DDPF_LUMINANCE) !== 0 && (pfFlags & DDPF_RGB) === 0;
  const rCh = parseChannelMask(rMask);
  const gCh = parseChannelMask(gMask);
  const bCh = parseChannelMask(bMask);
  const aCh = parseChannelMask(aMask);

  for (let i = 0; i < width * height; i++) {
    const src = dataOffset + i * bytesPerPixel;
    let pixel = 0;
    if (bytesPerPixel === 4) {
      pixel = view.getUint32(src, true);
    } else if (bytesPerPixel === 3) {
      pixel = bytes[src]! | (bytes[src + 1]! << 8) | (bytes[src + 2]! << 16);
    } else if (bytesPerPixel === 2) {
      pixel = view.getUint16(src, true);
    } else {
      pixel = bytes[src]!;
    }

    const dst = i * 4;
    if (isLum) {
      const lum = extractMaskValue(pixel, rCh, pixel & 0xff);
      rgba[dst] = lum;
      rgba[dst + 1] = lum;
      rgba[dst + 2] = lum;
      rgba[dst + 3] = extractMaskValue(pixel, aCh, 255);
    } else {
      rgba[dst] = extractMaskValue(pixel, rCh, 0);
      rgba[dst + 1] = extractMaskValue(pixel, gCh, 0);
      rgba[dst + 2] = extractMaskValue(pixel, bCh, 0);
      rgba[dst + 3] = extractMaskValue(pixel, aCh, 255);
    }
  }

  return {
    width,
    height,
    data: rgba,
    format: effectiveFormat,
    mipCount,
    isDx10: false,
  };
}
