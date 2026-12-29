import { unzlibSync, zlibSync } from 'fflate';
import type { RgbaImage } from '../types/index.js';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_DIMENSION = 65536;
const MAX_PNG_PIXELS = 268_435_456; // 16384 * 16384

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, length = bytes.byteLength - start): number {
  let c = 0xffffffff;
  const end = start + length;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.byteLength, false);
  chunk[4] = type.charCodeAt(0) & 0xff;
  chunk[5] = type.charCodeAt(1) & 0xff;
  chunk[6] = type.charCodeAt(2) & 0xff;
  chunk[7] = type.charCodeAt(3) & 0xff;
  chunk.set(data, 8);
  const crc = crc32(chunk, 4, 4 + data.byteLength);
  view.setUint32(8 + data.byteLength, crc, false);
  return chunk;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Fast PNG IHDR dimension inspection without full zlib decompression.
 */
export function inspectPngDimensions(bytes: Uint8Array): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
} {
  if (!isPngSignature(bytes) || bytes.byteLength < 33) {
    throw new Error('Invalid PNG signature or truncated IHDR chunk');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLen = view.getUint32(8, false);
  const chunkType = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (chunkType !== 'IHDR' || ihdrLen < 13) {
    throw new Error(`Expected IHDR chunk at PNG start, found "${chunkType}"`);
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  const bitDepth = bytes[24]!;
  const colorType = bytes[25]!;
  return { width, height, bitDepth, colorType };
}

/**
 * Validates PNG chunk structure (signature, IHDR dimensions/fields, in-bounds chunk lengths,
 * at least one IDAT chunk, and terminating IEND chunk) without full zlib decompression.
 */
export function validatePngStructure(bytes: Uint8Array): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
} {
  if (!isPngSignature(bytes) || bytes.byteLength < 33) {
    throw new Error('Invalid PNG signature or truncated PNG');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let seenIhdr = false;
  let idatCount = 0;
  let seenIend = false;

  while (pos + 12 <= bytes.byteLength) {
    const length = view.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4]!,
      bytes[pos + 5]!,
      bytes[pos + 6]!,
      bytes[pos + 7]!
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.byteLength) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${pos}`);
    }

    if (!seenIhdr) {
      if (type !== 'IHDR' || length < 13) {
        throw new Error(`Expected IHDR chunk at PNG start, found "${type}"`);
      }
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      const compression = bytes[dataStart + 10]!;
      const filter = bytes[dataStart + 11]!;
      if (
        width === 0 ||
        height === 0 ||
        width > MAX_PNG_DIMENSION ||
        height > MAX_PNG_DIMENSION ||
        width * height > MAX_PNG_PIXELS
      ) {
        throw new Error(`Invalid PNG dimensions ${width}x${height}`);
      }
      if (compression !== 0 || filter !== 0) {
        throw new Error(`Unsupported PNG compression/filter (${compression}/${filter})`);
      }
      if (bitDepth !== 1 && bitDepth !== 2 && bitDepth !== 4 && bitDepth !== 8 && bitDepth !== 16) {
        throw new Error(`Unsupported PNG bit depth ${bitDepth}`);
      }
      if (colorType !== 0 && colorType !== 2 && colorType !== 3 && colorType !== 4 && colorType !== 6) {
        throw new Error(`Unsupported PNG color type ${colorType}`);
      }
      seenIhdr = true;
    } else if (type === 'IDAT') {
      idatCount++;
    } else if (type === 'IEND') {
      if (length !== 0) {
        throw new Error(`Invalid PNG IEND chunk length ${length}`);
      }
      seenIend = true;
      break;
    }

    pos = dataEnd + 4;
  }

  if (!seenIhdr || idatCount === 0 || !seenIend) {
    throw new Error('Incomplete PNG stream (missing IHDR, IDAT, or IEND chunk)');
  }

  return { width, height, bitDepth, colorType };
}

/**
 * Pure-TS PNG encoder emitting 8-bit RGBA (colorType 6) with Sub scanline filtering and zlib compression.
 */
export function encodePng(image: RgbaImage): Uint8Array {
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

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));

  // Apply PNG Sub filter (type 1) per scanline for better compression on procedural tracks/minimaps
  for (let y = 0; y < height; y++) {
    const rowOut = y * (1 + stride);
    const rowIn = y * stride;
    raw[rowOut] = 1; // Filter type 1 = Sub
    for (let x = 0; x < stride; x++) {
      const cur = data[rowIn + x]!;
      const left = x >= 4 ? data[rowIn + x - 4]! : 0;
      raw[rowOut + 1 + x] = (cur - left) & 0xff;
    }
  }

  const compressed = zlibSync(raw, { level: 6 });

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.byteLength + ihdrChunk.byteLength + idatChunk.byteLength + iendChunk.byteLength
  );
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.byteLength;
  out.set(ihdrChunk, pos);
  pos += ihdrChunk.byteLength;
  out.set(idatChunk, pos);
  pos += idatChunk.byteLength;
  out.set(iendChunk, pos);
  return out;
}

/**
 * Pure-TS PNG decoder supporting color types 0 (Gray), 2 (RGB), 3 (Indexed + tRNS),
 * 4 (Gray+Alpha), and 6 (RGBA), 8-bit & 16-bit depth, CRC-32 validation, and all 5 RFC 2083 scanline filters.
 */
export function decodePng(bytes: Uint8Array): RgbaImage {
  if (!isPngSignature(bytes)) {
    throw new Error('Invalid PNG file signature');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let seenIhdr = false;
  let seenIend = false;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdatLen = 0;

  while (pos + 12 <= bytes.byteLength) {
    const length = view.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4]!,
      bytes[pos + 5]!,
      bytes[pos + 6]!,
      bytes[pos + 7]!
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.byteLength) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${pos}`);
    }

    const expectedCrc = view.getUint32(dataEnd, false);
    const actualCrc = crc32(bytes, pos + 4, 4 + length);
    if (expectedCrc !== actualCrc) {
      throw new Error(
        `PNG CRC-32 mismatch in chunk "${type}" (expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)})`
      );
    }

    const chunkData = bytes.subarray(dataStart, dataEnd);
    pos = dataEnd + 4;

    if (type === 'IHDR') {
      if (length < 13) throw new Error('Invalid IHDR chunk length');
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      if (
        width === 0 ||
        height === 0 ||
        width > MAX_PNG_DIMENSION ||
        height > MAX_PNG_DIMENSION ||
        width * height > MAX_PNG_PIXELS
      ) {
        throw new Error(`PNG dimensions ${width}x${height} exceed maximum supported size`);
      }
      bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      const compression = bytes[dataStart + 10]!;
      const filter = bytes[dataStart + 11]!;
      const interlace = bytes[dataStart + 12]!;
      if (compression !== 0 || filter !== 0) {
        throw new Error(`Unsupported PNG compression/filter method (${compression}/${filter})`);
      }
      if (interlace !== 0) {
        throw new Error('Interlaced PNG images are not supported');
      }
      if (bitDepth !== 8 && bitDepth !== 16) {
        throw new Error(`Unsupported PNG bit depth: ${bitDepth} (supported: 8, 16)`);
      }
      if (colorType !== 0 && colorType !== 2 && colorType !== 3 && colorType !== 4 && colorType !== 6) {
        throw new Error(`Unsupported PNG color type: ${colorType}`);
      }
      if (colorType === 3 && bitDepth !== 8) {
        throw new Error(`Indexed PNG (colorType 3) only supports 8-bit depth (got ${bitDepth}-bit)`);
      }
      seenIhdr = true;
    } else if (type === 'PLTE') {
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
      totalIdatLen += chunkData.byteLength;
    } else if (type === 'IEND') {
      seenIend = true;
      break;
    }
  }

  if (!seenIhdr || !seenIend || width === 0 || height === 0) {
    throw new Error('Incomplete or invalid PNG image (missing IHDR/IEND)');
  }

  const combinedIdat = new Uint8Array(totalIdatLen);
  let idatPos = 0;
  for (const c of idatChunks) {
    combinedIdat.set(c, idatPos);
    idatPos += c.byteLength;
  }

  const inflated = unzlibSync(combinedIdat);

  const channels =
    colorType === 0 ? 1 :
    colorType === 2 ? 3 :
    colorType === 3 ? 1 :
    colorType === 4 ? 2 : 4;
  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  const expectedInflated = height * (1 + stride);
  if (inflated.byteLength < expectedInflated) {
    throw new Error(
      `Truncated PNG scanline stream: got ${inflated.byteLength} bytes, expected ${expectedInflated}`
    );
  }

  const unfiltered = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const inRow = y * (1 + stride);
    const outRow = y * stride;
    const prevRow = (y - 1) * stride;
    const filterType = inflated[inRow]!;

    for (let x = 0; x < stride; x++) {
      const rawByte = inflated[inRow + 1 + x]!;
      const left = x >= bpp ? unfiltered[outRow + x - bpp]! : 0;
      const up = y > 0 ? unfiltered[prevRow + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? unfiltered[prevRow + x - bpp]! : 0;

      let recon: number;
      if (filterType === 0) {
        recon = rawByte;
      } else if (filterType === 1) {
        recon = (rawByte + left) & 0xff;
      } else if (filterType === 2) {
        recon = (rawByte + up) & 0xff;
      } else if (filterType === 3) {
        recon = (rawByte + ((left + up) >>> 1)) & 0xff;
      } else if (filterType === 4) {
        recon = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
      } else {
        throw new Error(`Invalid PNG scanline filter type: ${filterType}`);
      }
      unfiltered[outRow + x] = recon;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixelCount = width * height;

  for (let i = 0; i < pixelCount; i++) {
    const src = i * bpp;
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = unfiltered[src]!;
      rgba[dst + 1] = unfiltered[src + bytesPerSample]!;
      rgba[dst + 2] = unfiltered[src + 2 * bytesPerSample]!;
      rgba[dst + 3] = unfiltered[src + 3 * bytesPerSample]!;
    } else if (colorType === 2) {
      const r = unfiltered[src]!;
      const g = unfiltered[src + bytesPerSample]!;
      const b = unfiltered[src + 2 * bytesPerSample]!;
      let a = 255;
      if (trns && trns.byteLength >= 6) {
        const tr = trns[bitDepth === 16 ? 0 : 1]!;
        const tg = trns[bitDepth === 16 ? 2 : 3]!;
        const tb = trns[bitDepth === 16 ? 4 : 5]!;
        if (r === tr && g === tg && b === tb) a = 0;
      }
      rgba[dst] = r;
      rgba[dst + 1] = g;
      rgba[dst + 2] = b;
      rgba[dst + 3] = a;
    } else if (colorType === 0) {
      const g = unfiltered[src]!;
      let a = 255;
      if (trns && trns.byteLength >= 2) {
        const tg = trns[bitDepth === 16 ? 0 : 1]!;
        if (g === tg) a = 0;
      }
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = a;
    } else if (colorType === 4) {
      const g = unfiltered[src]!;
      const a = unfiltered[src + bytesPerSample]!;
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = a;
    } else if (colorType === 3) {
      if (!palette) {
        throw new Error('Indexed PNG missing PLTE chunk');
      }
      const pIdx = unfiltered[src]!;
      const pOff = pIdx * 3;
      if (pOff + 2 >= palette.byteLength) {
        throw new Error(`Indexed PNG palette index ${pIdx} out of bounds`);
      }
      rgba[dst] = palette[pOff]!;
      rgba[dst + 1] = palette[pOff + 1]!;
      rgba[dst + 2] = palette[pOff + 2]!;
      rgba[dst + 3] = trns && pIdx < trns.byteLength ? trns[pIdx]! : 255;
    }
  }

  return {
    width,
    height,
    data: rgba,
    format: 'PNG',
  };
}
