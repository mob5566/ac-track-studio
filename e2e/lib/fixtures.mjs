import zlib from 'node:zlib';

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KN5ENC_MARKER = 'AC_SHADERS_PATCH_KN5ENC';
const KN5ENC_MAGIC_V1 = 'AC_SHADERS_PATCH_KN5ENC_v1';

// Deterministic DOS timestamp: 2022-01-01 00:00:00 (date=0x5421, time=0x0000).
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = 0x5421;

let fallbackCrcTable = null;
function getFallbackCrcTable() {
  if (fallbackCrcTable) return fallbackCrcTable;
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  fallbackCrcTable = tbl;
  return tbl;
}

function toU8(input) {
  if (input instanceof Uint8Array && !(Buffer.isBuffer(input))) {
    return input;
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  throw new TypeError('Expected Uint8Array, ArrayBufferView, or ArrayBuffer');
}

function encodeUtf8(str) {
  return ENC.encode(String(str));
}

function deterministicBytes(len, seed = 0x5a17c3d1) {
  const out = new Uint8Array(len);
  let s = seed >>> 0;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 24) & 0xff;
  }
  return out;
}

class BinaryWriter {
  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(Math.max(64, initialCapacity));
    this.dv = new DataView(this.buf.buffer);
    this.offset = 0;
  }

  ensure(extra) {
    const needed = this.offset + extra;
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.offset), 0);
    this.buf = next;
    this.dv = new DataView(this.buf.buffer);
  }

  writeBytes(bytes) {
    const u8 = toU8(bytes);
    this.ensure(u8.byteLength);
    this.buf.set(u8, this.offset);
    this.offset += u8.byteLength;
  }

  writeAscii(str) {
    this.writeBytes(ENC.encode(str));
  }

  writeUint8(v) {
    this.ensure(1);
    this.buf[this.offset++] = v & 0xff;
  }

  writeUint16LE(v) {
    this.ensure(2);
    this.dv.setUint16(this.offset, v & 0xffff, true);
    this.offset += 2;
  }

  writeInt32LE(v) {
    this.ensure(4);
    this.dv.setInt32(this.offset, v | 0, true);
    this.offset += 4;
  }

  writeUint32LE(v) {
    this.ensure(4);
    this.dv.setUint32(this.offset, v >>> 0, true);
    this.offset += 4;
  }

  writeUint32BE(v) {
    this.ensure(4);
    this.dv.setUint32(this.offset, v >>> 0, false);
    this.offset += 4;
  }

  writeFloat32LE(v) {
    this.ensure(4);
    this.dv.setFloat32(this.offset, v, true);
    this.offset += 4;
  }

  writeKn5String(str) {
    const bytes = encodeUtf8(str);
    this.writeInt32LE(bytes.byteLength);
    this.writeBytes(bytes);
  }

  toUint8Array() {
    return this.buf.slice(0, this.offset);
  }
}

class BinaryReader {
  constructor(bytes) {
    this.u8 = toU8(bytes);
    this.dv = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength);
    this.offset = 0;
    this.length = this.u8.byteLength;
  }

  get remaining() {
    return this.length - this.offset;
  }

  ensure(n) {
    if (n < 0 || this.offset + n > this.length) {
      throw new Error(
        `Unexpected EOF at offset ${this.offset}, needed ${n} bytes (len=${this.length})`
      );
    }
  }

  readUint8() {
    this.ensure(1);
    return this.u8[this.offset++];
  }

  readUint16LE() {
    this.ensure(2);
    const v = this.dv.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readInt32LE() {
    this.ensure(4);
    const v = this.dv.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readUint32LE() {
    this.ensure(4);
    const v = this.dv.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readUint32BE() {
    this.ensure(4);
    const v = this.dv.getUint32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readFloat32LE() {
    this.ensure(4);
    const v = this.dv.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readBytes(n) {
    this.ensure(n);
    const slice = this.u8.subarray(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }

  readAscii(n) {
    return DEC.decode(this.readBytes(n));
  }

  readKn5String() {
    const len = this.readInt32LE();
    if (len < 0 || len > this.remaining) {
      throw new Error(
        `Invalid KN5 string length ${len} at offset ${this.offset - 4} (remaining=${this.remaining})`
      );
    }
    return DEC.decode(this.readBytes(len));
  }
}

/* ============================================================================
 * 1. IEEE 802.3 CRC32
 * ========================================================================== */

export function crc32(bytes, initial = 0) {
  const u8 = toU8(bytes);
  if (u8.byteLength === 0) return initial >>> 0;
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(u8, initial >>> 0) >>> 0;
  }
  const tbl = getFallbackCrcTable();
  let c = (initial ^ 0xffffffff) >>> 0;
  for (let i = 0; i < u8.byteLength; i++) {
    c = tbl[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/* ============================================================================
 * 2 & 3. PNG Builder & Full 5-Filter Inspector
 * ========================================================================== */

function writePngChunk(writer, type, data, corruptCrc = false) {
  const typeBytes = ENC.encode(type);
  const dataU8 = toU8(data);
  writer.writeUint32BE(dataU8.byteLength);
  writer.writeBytes(typeBytes);
  writer.writeBytes(dataU8);
  let checksum = crc32(dataU8, crc32(typeBytes));
  if (corruptCrc) checksum = (checksum ^ 1) >>> 0;
  writer.writeUint32BE(checksum);
}

export function buildPng(opts = {}) {
  const width = opts.width ?? 4;
  const height = opts.height ?? 4;
  const colorType = opts.colorType ?? 6;
  const corruptCrc = Boolean(opts.corruptCrc);
  const truncateBytes = opts.truncateBytes ?? 0;

  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`);
  }
  if (colorType !== 6 && colorType !== 2) {
    throw new RangeError(`Unsupported PNG colorType=${colorType} (expected 6 or 2)`);
  }

  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const rawScanlines = new Uint8Array(height * (1 + stride));

  if (colorType === 6) {
    let pixels;
    if (opts.rgba) {
      pixels = toU8(opts.rgba);
      if (pixels.byteLength !== width * height * 4) {
        throw new RangeError(
          `buildPng rgba length ${pixels.byteLength} !== expected ${width * height * 4}`
        );
      }
    } else if (opts.color) {
      const [r, g, b, a = 255] = opts.color;
      pixels = new Uint8Array(width * height * 4);
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = r & 0xff;
        pixels[i + 1] = g & 0xff;
        pixels[i + 2] = b & 0xff;
        pixels[i + 3] = a & 0xff;
      }
    } else {
      pixels = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          pixels[i] = (x * 63 + 32) & 0xff;
          pixels[i + 1] = (y * 63 + 48) & 0xff;
          pixels[i + 2] = ((x + y) * 31 + 96) & 0xff;
          pixels[i + 3] = 255;
        }
      }
    }

    for (let y = 0; y < height; y++) {
      const rowOut = y * (1 + stride);
      rawScanlines[rowOut] = 0;
      rawScanlines.set(pixels.subarray(y * stride, (y + 1) * stride), rowOut + 1);
    }
  } else {
    let rgb;
    if (opts.rgb) {
      rgb = toU8(opts.rgb);
      if (rgb.byteLength !== width * height * 3) {
        throw new RangeError(
          `buildPng rgb length ${rgb.byteLength} !== expected ${width * height * 3}`
        );
      }
    } else if (opts.rgba) {
      const src = toU8(opts.rgba);
      if (src.byteLength !== width * height * 4) {
        throw new RangeError(
          `buildPng rgba length ${src.byteLength} !== expected ${width * height * 4}`
        );
      }
      rgb = new Uint8Array(width * height * 3);
      for (let p = 0; p < width * height; p++) {
        rgb[p * 3] = src[p * 4];
        rgb[p * 3 + 1] = src[p * 4 + 1];
        rgb[p * 3 + 2] = src[p * 4 + 2];
      }
    } else if (opts.color) {
      const [r, g, b] = opts.color;
      rgb = new Uint8Array(width * height * 3);
      for (let i = 0; i < rgb.length; i += 3) {
        rgb[i] = r & 0xff;
        rgb[i + 1] = g & 0xff;
        rgb[i + 2] = b & 0xff;
      }
    } else {
      rgb = new Uint8Array(width * height * 3);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 3;
          rgb[i] = (x * 63 + 32) & 0xff;
          rgb[i + 1] = (y * 63 + 48) & 0xff;
          rgb[i + 2] = ((x + y) * 31 + 96) & 0xff;
        }
      }
    }

    for (let y = 0; y < height; y++) {
      const rowOut = y * (1 + stride);
      rawScanlines[rowOut] = 0;
      rawScanlines.set(rgb.subarray(y * stride, (y + 1) * stride), rowOut + 1);
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idatPayload = zlib.deflateSync(rawScanlines);

  const w = new BinaryWriter(64 + idatPayload.byteLength);
  w.writeBytes(PNG_SIG);
  writePngChunk(w, 'IHDR', ihdr, false);
  writePngChunk(w, 'IDAT', idatPayload, corruptCrc);
  writePngChunk(w, 'IEND', new Uint8Array(0), false);

  const out = w.toUint8Array();
  if (truncateBytes > 0) {
    return out.slice(0, Math.max(0, out.byteLength - truncateBytes));
  }
  return out;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function inspectPng(bytes) {
  const fail = (error, partial = {}) => ({
    valid: false,
    width: partial.width ?? 0,
    height: partial.height ?? 0,
    bitDepth: partial.bitDepth ?? 0,
    colorType: partial.colorType ?? -1,
    interlace: partial.interlace ?? -1,
    chunkTypes: partial.chunkTypes ?? [],
    rgba: null,
    error,
  });

  let u8;
  try {
    u8 = toU8(bytes);
  } catch (err) {
    return fail(err.message);
  }

  if (u8.byteLength < 33) {
    return fail(`PNG too short (${u8.byteLength} bytes < 33)`);
  }

  for (let i = 0; i < 8; i++) {
    if (u8[i] !== PNG_SIG[i]) {
      return fail(`Invalid PNG signature at byte ${i}`);
    }
  }

  const reader = new BinaryReader(u8);
  reader.offset = 8;

  const chunkTypes = [];
  const idatChunks = [];
  let ihdr = null;
  let plte = null;
  let trns = null;
  let sawIend = false;

  try {
    while (reader.remaining > 0) {
      const length = reader.readUint32BE();
      const typeBytes = reader.readBytes(4);
      const type = DEC.decode(typeBytes);
      const data = reader.readBytes(length);
      const storedCrc = reader.readUint32BE();

      const computedCrc = crc32(data, crc32(typeBytes));
      if (computedCrc !== storedCrc) {
        return fail(
          `CRC mismatch in chunk "${type}": expected 0x${computedCrc.toString(16)}, got 0x${storedCrc.toString(16)}`,
          { ...(ihdr || {}), chunkTypes }
        );
      }

      chunkTypes.push(type);

      if (chunkTypes.length === 1) {
        if (type !== 'IHDR' || length !== 13) {
          return fail(`First chunk must be 13-byte IHDR, got "${type}" (${length}B)`, {
            chunkTypes,
          });
        }
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        ihdr = {
          width: dv.getUint32(0, false),
          height: dv.getUint32(4, false),
          bitDepth: data[8],
          colorType: data[9],
          compression: data[10],
          filter: data[11],
          interlace: data[12],
        };
        if (
          ihdr.width === 0 ||
          ihdr.height === 0 ||
          ihdr.bitDepth !== 8 ||
          ihdr.compression !== 0 ||
          ihdr.filter !== 0 ||
          ihdr.interlace !== 0
        ) {
          return fail(
            `Unsupported or invalid IHDR: ${ihdr.width}x${ihdr.height}, depth=${ihdr.bitDepth}, colorType=${ihdr.colorType}, interlace=${ihdr.interlace}`,
            { ...ihdr, chunkTypes }
          );
        }
      } else if (type === 'IDAT') {
        idatChunks.push(data);
      } else if (type === 'PLTE') {
        plte = data;
      } else if (type === 'tRNS') {
        trns = data;
      } else if (type === 'IEND') {
        if (length !== 0) {
          return fail(`IEND chunk must have length 0, got ${length}`, { ...ihdr, chunkTypes });
        }
        sawIend = true;
        if (reader.remaining > 0) {
          return fail(`Trailing ${reader.remaining} bytes after IEND`, { ...ihdr, chunkTypes });
        }
        break;
      }
    }
  } catch (err) {
    return fail(err.message, { ...(ihdr || {}), chunkTypes });
  }

  if (!ihdr || !sawIend) {
    return fail('PNG missing IHDR or IEND terminator', { ...(ihdr || {}), chunkTypes });
  }
  if (idatChunks.length === 0) {
    return fail('PNG contains no IDAT chunks', { ...ihdr, chunkTypes });
  }

  const totalIdatLen = idatChunks.reduce((acc, c) => acc + c.byteLength, 0);
  const idatAll = new Uint8Array(totalIdatLen);
  let pos = 0;
  for (const chunk of idatChunks) {
    idatAll.set(chunk, pos);
    pos += chunk.byteLength;
  }

  let raw;
  try {
    raw = toU8(zlib.inflateSync(idatAll));
  } catch (err) {
    return fail(`Failed to inflate PNG IDAT: ${err.message}`, { ...ihdr, chunkTypes });
  }

  const channelsByColorType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByColorType[ihdr.colorType];
  if (!channels) {
    return fail(`Unsupported PNG colorType=${ihdr.colorType}`, { ...ihdr, chunkTypes });
  }

  const stride = ihdr.width * channels;
  const expectedRawLen = ihdr.height * (1 + stride);
  if (raw.byteLength !== expectedRawLen) {
    return fail(
      `Inflated scanline length ${raw.byteLength} !== expected ${expectedRawLen}`,
      { ...ihdr, chunkTypes }
    );
  }

  if (ihdr.colorType === 3 && !plte) {
    return fail('Indexed PNG (colorType=3) missing PLTE chunk', { ...ihdr, chunkTypes });
  }

  const rgba = new Uint8Array(ihdr.width * ihdr.height * 4);
  let prevRow = new Uint8Array(stride);
  let currRow = new Uint8Array(stride);
  const bpp = channels;

  for (let y = 0; y < ihdr.height; y++) {
    const rowIn = y * (1 + stride);
    const filterType = raw[rowIn];
    if (filterType > 4) {
      return fail(`Invalid PNG filter type ${filterType} on scanline ${y}`, {
        ...ihdr,
        chunkTypes,
      });
    }

    for (let i = 0; i < stride; i++) {
      const x = raw[rowIn + 1 + i];
      const a = i >= bpp ? currRow[i - bpp] : 0;
      const b = y > 0 ? prevRow[i] : 0;
      const c = (y > 0 && i >= bpp) ? prevRow[i - bpp] : 0;

      if (filterType === 0) {
        currRow[i] = x;
      } else if (filterType === 1) {
        currRow[i] = (x + a) & 0xff;
      } else if (filterType === 2) {
        currRow[i] = (x + b) & 0xff;
      } else if (filterType === 3) {
        currRow[i] = (x + ((a + b) >>> 1)) & 0xff;
      } else {
        currRow[i] = (x + paethPredictor(a, b, c)) & 0xff;
      }
    }

    const rowRgba = y * ihdr.width * 4;
    if (ihdr.colorType === 6) {
      rgba.set(currRow, rowRgba);
    } else if (ihdr.colorType === 2) {
      for (let x = 0; x < ihdr.width; x++) {
        const s = x * 3;
        const d = rowRgba + x * 4;
        rgba[d] = currRow[s];
        rgba[d + 1] = currRow[s + 1];
        rgba[d + 2] = currRow[s + 2];
        rgba[d + 3] = 255;
      }
    } else if (ihdr.colorType === 0) {
      for (let x = 0; x < ihdr.width; x++) {
        const g = currRow[x];
        const d = rowRgba + x * 4;
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = 255;
      }
    } else if (ihdr.colorType === 4) {
      for (let x = 0; x < ihdr.width; x++) {
        const g = currRow[x * 2];
        const a = currRow[x * 2 + 1];
        const d = rowRgba + x * 4;
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = a;
      }
    } else if (ihdr.colorType === 3) {
      for (let x = 0; x < ihdr.width; x++) {
        const idx = currRow[x];
        const d = rowRgba + x * 4;
        rgba[d] = plte[idx * 3] ?? 0;
        rgba[d + 1] = plte[idx * 3 + 1] ?? 0;
        rgba[d + 2] = plte[idx * 3 + 2] ?? 0;
        rgba[d + 3] = (trns && idx < trns.byteLength) ? trns[idx] : 255;
      }
    }

    const tmp = prevRow;
    prevRow = currRow;
    currRow = tmp;
  }

  return {
    valid: true,
    width: ihdr.width,
    height: ihdr.height,
    bitDepth: ihdr.bitDepth,
    colorType: ihdr.colorType,
    interlace: ihdr.interlace,
    chunkTypes,
    rgba,
  };
}

/* ============================================================================
 * 4 & 5. DX9 / DX10 DDS Builder & Inspector
 * ========================================================================== */

const FOURCC_MAP = Object.freeze({
  DXT1: 0x31545844,
  DXT3: 0x33545844,
  DXT5: 0x35545844,
  DX10: 0x30315844,
});

function fourCCToString(code) {
  if (code === 0) return null;
  return String.fromCharCode(
    code & 0xff,
    (code >>> 8) & 0xff,
    (code >>> 16) & 0xff,
    (code >>> 24) & 0xff
  );
}

function ddsMipByteSize(mw, mh, format, dxgiFormat = 71) {
  const bx = Math.max(1, Math.floor((mw + 3) / 4));
  const by = Math.max(1, Math.floor((mh + 3) / 4));
  if (format === 'DXT1') return bx * by * 8;
  if (format === 'DXT3' || format === 'DXT5') return bx * by * 16;
  if (format === 'RGBA' || format === 'BGRA') return mw * mh * 4;
  if (format === 'DX10') {
    // BC1 (70..72), BC4 (79..81): 8 bytes/block
    if (
      (dxgiFormat >= 70 && dxgiFormat <= 72) ||
      (dxgiFormat >= 79 && dxgiFormat <= 81)
    ) {
      return bx * by * 8;
    }
    // BC2 (73..75), BC3 (76..78), BC5 (82..84), BC6H (94..96), BC7 (97..99): 16 bytes/block
    if (
      (dxgiFormat >= 73 && dxgiFormat <= 78) ||
      (dxgiFormat >= 82 && dxgiFormat <= 84) ||
      (dxgiFormat >= 94 && dxgiFormat <= 99)
    ) {
      return bx * by * 16;
    }
    // R8G8B8A8 (27..32), B8G8R8A8/X8 (87..88, 90..93): 4 bytes/pixel
    if (
      (dxgiFormat >= 27 && dxgiFormat <= 32) ||
      dxgiFormat === 87 ||
      dxgiFormat === 88 ||
      (dxgiFormat >= 90 && dxgiFormat <= 93)
    ) {
      return mw * mh * 4;
    }
    return null;
  }
  return null;
}

function packRgb565(r, g, b) {
  const r5 = Math.round((r * 31) / 255) & 0x1f;
  const g6 = Math.round((g * 63) / 255) & 0x3f;
  const b5 = Math.round((b * 31) / 255) & 0x1f;
  return (r5 << 11) | (g6 << 5) | b5;
}

export function buildDds(opts = {}) {
  const width = opts.width ?? 4;
  const height = opts.height ?? 4;
  const format = opts.format ?? 'DXT1';
  const mipmaps = opts.mipmaps ?? true;
  const color = opts.color ?? [120, 130, 140, 255];
  const dx10Format = opts.dx10Format ?? 71;
  const truncateBytes = opts.truncateBytes ?? 0;

  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError(`Invalid DDS dimensions: ${width}x${height}`);
  }
  const allowedFormats = ['DXT1', 'DXT3', 'DXT5', 'RGBA', 'BGRA', 'DX10'];
  if (!allowedFormats.includes(format)) {
    throw new RangeError(`Unsupported DDS format "${format}"`);
  }

  const [r, g, b, a = 255] = color;
  const mipCount = mipmaps ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
  const isCompressedOrDx10 = format !== 'RGBA' && format !== 'BGRA';
  const isDx10 = format === 'DX10';

  const headerBytes = isDx10 ? 148 : 128;
  let payloadBytes = 0;
  for (let m = 0; m < mipCount; m++) {
    const divisor = 2 ** m;
    const mw = Math.max(1, Math.floor(width / divisor));
    const mh = Math.max(1, Math.floor(height / divisor));
    const mipSz = ddsMipByteSize(mw, mh, format, dx10Format);
    if (mipSz === null) {
      throw new RangeError(`Unsupported DDS format="${format}" dx10Format=${dx10Format}`);
    }
    payloadBytes += mipSz;
  }

  const out = new Uint8Array(headerBytes + payloadBytes);
  const dv = new DataView(out.buffer);

  const mip0Size = ddsMipByteSize(width, height, format, dx10Format);
  const dwFlags =
    0x1007 |
    (mipCount > 1 ? 0x20000 : 0) |
    (isCompressedOrDx10 ? 0x80000 : 0x8);

  dv.setUint32(0, 0x20534444, true); // "DDS "
  dv.setUint32(4, 124, true); // dwSize
  dv.setUint32(8, dwFlags, true);
  dv.setUint32(12, height, true);
  dv.setUint32(16, width, true);
  dv.setUint32(20, isCompressedOrDx10 ? mip0Size : width * 4, true);
  dv.setUint32(24, 0, true); // dwDepth
  dv.setUint32(28, mipCount, true);
  // 32..75 reserved zeros
  dv.setUint32(76, 32, true); // ddspf.dwSize
  dv.setUint32(80, isCompressedOrDx10 ? 0x04 : 0x41, true);
  dv.setUint32(84, isCompressedOrDx10 ? FOURCC_MAP[format] : 0, true);
  dv.setUint32(88, isCompressedOrDx10 ? 0 : 32, true);
  dv.setUint32(92, format === 'RGBA' ? 0x000000ff : format === 'BGRA' ? 0x00ff0000 : 0, true);
  dv.setUint32(96, format === 'RGBA' || format === 'BGRA' ? 0x0000ff00 : 0, true);
  dv.setUint32(100, format === 'RGBA' ? 0x00ff0000 : format === 'BGRA' ? 0x000000ff : 0, true);
  dv.setUint32(104, format === 'RGBA' || format === 'BGRA' ? 0xff000000 : 0, true);
  dv.setUint32(108, mipCount > 1 ? 0x401008 : 0x1000, true);

  if (isDx10) {
    dv.setUint32(128, dx10Format, true);
    dv.setUint32(132, 3, true); // D3D10_RESOURCE_DIMENSION_TEXTURE2D
    dv.setUint32(136, 0, true);
    dv.setUint32(140, 1, true); // arraySize
    dv.setUint32(144, 0, true);
  }

  const rgb565 = packRgb565(r, g, b);
  const a4 = Math.round((a * 15) / 255) & 0x0f;
  const a4Byte = (a4 << 4) | a4;
  let off = headerBytes;

  for (let m = 0; m < mipCount; m++) {
    const divisor = 2 ** m;
    const mw = Math.max(1, Math.floor(width / divisor));
    const mh = Math.max(1, Math.floor(height / divisor));
    const bx = Math.max(1, Math.floor((mw + 3) / 4));
    const by = Math.max(1, Math.floor((mh + 3) / 4));
    const blockCount = bx * by;

    if (format === 'DXT1' || (format === 'DX10' && (dx10Format === 71 || dx10Format === 72))) {
      for (let bi = 0; bi < blockCount; bi++) {
        if (a < 128 && format === 'DXT1') {
          dv.setUint16(off, 0x0000, true);
          dv.setUint16(off + 2, 0xffff, true);
          dv.setUint32(off + 4, 0xffffffff, true);
        } else {
          dv.setUint16(off, rgb565, true);
          dv.setUint16(off + 2, 0x0000, true);
          dv.setUint32(off + 4, 0x00000000, true);
        }
        off += 8;
      }
    } else if (format === 'DXT3') {
      for (let bi = 0; bi < blockCount; bi++) {
        for (let k = 0; k < 8; k++) out[off + k] = a4Byte;
        dv.setUint16(off + 8, rgb565, true);
        dv.setUint16(off + 10, 0x0000, true);
        dv.setUint32(off + 12, 0x00000000, true);
        off += 16;
      }
    } else if (format === 'DXT5') {
      for (let bi = 0; bi < blockCount; bi++) {
        out[off] = a & 0xff;
        out[off + 1] = 0;
        // 6 index bytes zero -> all pixels select alpha0
        dv.setUint16(off + 8, rgb565, true);
        dv.setUint16(off + 10, 0x0000, true);
        dv.setUint32(off + 12, 0x00000000, true);
        off += 16;
      }
    } else if (format === 'RGBA' || (format === 'DX10' && (dx10Format === 28 || dx10Format === 29))) {
      const pxCount = mw * mh;
      for (let p = 0; p < pxCount; p++) {
        out[off++] = r & 0xff;
        out[off++] = g & 0xff;
        out[off++] = b & 0xff;
        out[off++] = a & 0xff;
      }
    } else if (format === 'BGRA') {
      const pxCount = mw * mh;
      for (let p = 0; p < pxCount; p++) {
        out[off++] = b & 0xff;
        out[off++] = g & 0xff;
        out[off++] = r & 0xff;
        out[off++] = a & 0xff;
      }
    } else {
      // Fallback 16B/block for other DX10 formats
      off += blockCount * 16;
    }
  }

  if (truncateBytes > 0) {
    return out.slice(0, Math.max(0, out.byteLength - truncateBytes));
  }
  return out;
}

export function inspectDds(bytes) {
  let u8;
  try {
    u8 = toU8(bytes);
  } catch (err) {
    return { valid: false, error: err.message, totalBytes: 0 };
  }

  if (u8.byteLength < 128) {
    return {
      valid: false,
      magic: DEC.decode(u8.subarray(0, Math.min(4, u8.byteLength))),
      headerSize: 0,
      flags: 0,
      width: 0,
      height: 0,
      pitchOrLinearSize: 0,
      mipCount: 0,
      pixelFormatFlags: 0,
      fourCC: null,
      rgbBitCount: 0,
      rMask: 0,
      gMask: 0,
      bMask: 0,
      aMask: 0,
      caps: 0,
      isDx10: false,
      dxgiFormat: null,
      format: 'UNKNOWN',
      headerBytes: 128,
      expectedBytes: null,
      totalBytes: u8.byteLength,
      exactSize: false,
      error: `DDS buffer too short (${u8.byteLength} < 128 bytes)`,
    };
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = DEC.decode(u8.subarray(0, 4));
  const headerSize = dv.getUint32(4, true);
  const flags = dv.getUint32(8, true);
  const height = dv.getUint32(12, true);
  const width = dv.getUint32(16, true);
  const pitchOrLinearSize = dv.getUint32(20, true);
  const mipCount = dv.getUint32(28, true);
  const pfSize = dv.getUint32(76, true);
  const pixelFormatFlags = dv.getUint32(80, true);
  const fourCCCode = dv.getUint32(84, true);
  const fourCC = (pixelFormatFlags & 0x04) !== 0 ? fourCCToString(fourCCCode) : null;
  const rgbBitCount = dv.getUint32(88, true);
  const rMask = dv.getUint32(92, true);
  const gMask = dv.getUint32(96, true);
  const bMask = dv.getUint32(100, true);
  const aMask = dv.getUint32(104, true);
  const caps = dv.getUint32(108, true);

  const isDx10 = fourCC === 'DX10';
  const headerBytes = isDx10 ? 148 : 128;
  let dxgiFormat = null;

  if (isDx10) {
    if (u8.byteLength < 148) {
      return {
        valid: false,
        magic,
        headerSize,
        flags,
        width,
        height,
        pitchOrLinearSize,
        mipCount,
        pixelFormatFlags,
        fourCC,
        rgbBitCount,
        rMask,
        gMask,
        bMask,
        aMask,
        caps,
        isDx10: true,
        dxgiFormat: null,
        format: 'DX10',
        headerBytes: 148,
        expectedBytes: null,
        totalBytes: u8.byteLength,
        exactSize: false,
        error: `DX10 DDS truncated before 148-byte extended header (${u8.byteLength} bytes)`,
      };
    }
    dxgiFormat = dv.getUint32(128, true);
  }

  let format = 'UNKNOWN';
  if (fourCC === 'DXT1' || fourCC === 'DXT3' || fourCC === 'DXT5' || fourCC === 'DX10') {
    format = fourCC;
  } else if ((pixelFormatFlags & 0x04) === 0 && (pixelFormatFlags & 0x40) !== 0 && rgbBitCount === 32) {
    if (rMask === 0x000000ff && gMask === 0x0000ff00 && bMask === 0x00ff0000) format = 'RGBA';
    else if (rMask === 0x00ff0000 && gMask === 0x0000ff00 && bMask === 0x000000ff) format = 'BGRA';
  }

  let error = null;
  if (magic !== 'DDS ') {
    error = `Invalid DDS magic "${magic}" (expected "DDS ")`;
  } else if (headerSize !== 124) {
    error = `Invalid DDS header size ${headerSize} (expected 124)`;
  } else if (pfSize !== 32) {
    error = `Invalid DDS pixel format size ${pfSize} (expected 32)`;
  } else if (width === 0 || height === 0) {
    error = `Invalid DDS dimensions ${width}x${height} (must be > 0)`;
  } else if (format === 'UNKNOWN') {
    if ((pixelFormatFlags & 0x04) !== 0) {
      error = `Unsupported or unknown DDS FourCC "${fourCC ?? `0x${fourCCCode.toString(16)}`}"`;
    } else {
      error =
        `Unsupported DDS pixel format (flags=0x${pixelFormatFlags.toString(16)}, ` +
        `rgbBitCount=${rgbBitCount}, masks=0x${rMask.toString(16)}/0x${gMask.toString(16)}/` +
        `0x${bMask.toString(16)}/0x${aMask.toString(16)})`;
    }
  }

  const maxPossibleMips =
    width > 0 && height > 0 ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 0;

  let expectedBytes = null;
  if (width > 0 && height > 0 && format !== 'UNKNOWN') {
    if (mipCount > maxPossibleMips) {
      if (error === null) {
        error = `Invalid DDS mipCount=${mipCount} exceeds maximum ${maxPossibleMips} for ${width}x${height}`;
      }
    } else {
      const effectiveMips = mipCount === 0 ? 1 : mipCount;
      let payload = 0;
      for (let m = 0; m < effectiveMips; m++) {
        const divisor = 2 ** m;
        const mw = Math.max(1, Math.floor(width / divisor));
        const mh = Math.max(1, Math.floor(height / divisor));
        const sz = ddsMipByteSize(mw, mh, format, dxgiFormat);
        if (sz == null) {
          payload = null;
          if (error === null) {
            error = isDx10
              ? `Unsupported DX10 dxgiFormat=${dxgiFormat}`
              : `Unsupported DDS format "${format}"`;
          }
          break;
        }
        payload += sz;
      }
      if (payload !== null) expectedBytes = headerBytes + payload;
    }
  }

  if (error === null && expectedBytes !== null && u8.byteLength < expectedBytes) {
    error = `Truncated DDS payload: got ${u8.byteLength} bytes, expected at least ${expectedBytes} bytes`;
  }

  const exactSize = expectedBytes !== null && u8.byteLength === expectedBytes;
  const valid =
    error === null &&
    magic === 'DDS ' &&
    headerSize === 124 &&
    pfSize === 32 &&
    width > 0 &&
    height > 0 &&
    format !== 'UNKNOWN' &&
    mipCount <= maxPossibleMips &&
    expectedBytes !== null &&
    u8.byteLength >= expectedBytes;

  return {
    valid,
    magic,
    headerSize,
    flags,
    width,
    height,
    pitchOrLinearSize,
    mipCount,
    pixelFormatFlags,
    fourCC,
    rgbBitCount,
    rMask,
    gMask,
    bMask,
    aMask,
    caps,
    isDx10,
    dxgiFormat,
    format,
    headerBytes,
    expectedBytes,
    totalBytes: u8.byteLength,
    exactSize,
    ...(valid ? {} : { error: error ?? 'Invalid DDS header or truncated payload' }),
  };
}

/* ============================================================================
 * 6, 7 & 8. KN5 v5/v6 Builder, KN5ENC Builder, and Clean-Room Inspector
 * ========================================================================== */

function identityMatrix(tx = 0, ty = 0, tz = 0, scale = 1) {
  return [
    scale, 0, 0, 0,
    0, scale, 0, 0,
    0, 0, scale, 0,
    tx, ty, tz, 1,
  ];
}

function makeDummyNode(name, pos = [0, 0, 0], children = [], { active = 1, scale = 1 } = {}) {
  return {
    nodeClass: 1,
    name,
    active,
    transform: identityMatrix(pos[0], pos[1], pos[2], scale),
    children,
  };
}

function computeBoundingSphere(vertices) {
  if (!vertices.length) return { center: [0, 0, 0], radius: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of vertices) {
    const [x, y, z] = v.pos;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  let maxR2 = 0;
  for (const v of vertices) {
    const dx = v.pos[0] - cx;
    const dy = v.pos[1] - cy;
    const dz = v.pos[2] - cz;
    const r2 = dx * dx + dy * dy + dz * dz;
    if (r2 > maxR2) maxR2 = r2;
  }
  return { center: [cx, cy, cz], radius: Math.sqrt(maxR2) };
}

function buildStripMesh({
  name,
  rows = 16,
  rowLength = 1.5,
  halfWidth = 5.0,
  xCenter = 0,
  y = 0,
  zStart = -12,
  materialId = 0,
  active = 1,
  isVisible = 1,
  isRenderable = 1,
  castShadows = 0,
}) {
  const vertices = [];
  const indices = [];
  for (let i = 0; i <= rows; i++) {
    const z = zStart + i * rowLength;
    const vCoord = i / rows;
    vertices.push({
      pos: [xCenter - halfWidth, y, z],
      normal: [0, 1, 0],
      uv: [0, vCoord],
      tangent: [1, 0, 0],
    });
    vertices.push({
      pos: [xCenter + halfWidth, y, z],
      normal: [0, 1, 0],
      uv: [1, vCoord],
      tangent: [1, 0, 0],
    });
  }
  for (let i = 0; i < rows; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const bs = computeBoundingSphere(vertices);
  return {
    nodeClass: 2,
    name,
    active,
    castShadows,
    isVisible,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: bs.center,
    boundingSphereRadius: bs.radius,
    isRenderable,
    children: [],
  };
}

function buildCircleRingMesh({
  name,
  centerX = -80,
  centerZ = 0,
  radius = 80,
  innerOffset = -6,
  outerOffset = 6,
  segments = 320,
  y = 0,
  materialId = 0,
  active = 1,
  isVisible = 1,
  isRenderable = 1,
  castShadows = 0,
}) {
  const vertices = [];
  const indices = [];
  const rInner = radius + innerOffset;
  const rOuter = radius + outerOffset;
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const vCoord = i / 8;
    const tx = -sin;
    const tz = cos;
    vertices.push({
      pos: [centerX + rInner * cos, y, centerZ + rInner * sin],
      normal: [0, 1, 0],
      uv: [0, vCoord],
      tangent: [tx, 0, tz],
    });
    vertices.push({
      pos: [centerX + rOuter * cos, y, centerZ + rOuter * sin],
      normal: [0, 1, 0],
      uv: [1, vCoord],
      tangent: [tx, 0, tz],
    });
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const bs = computeBoundingSphere(vertices);
  return {
    nodeClass: 2,
    name,
    active,
    castShadows,
    isVisible,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: bs.center,
    boundingSphereRadius: bs.radius,
    isRenderable,
    children: [],
  };
}

function buildDoubleSidedWallMesh(materialId = 0) {
  // Combines BOTH shared-vertex opposing-winding faces AND duplicate-vertex coincident
  // opposing-normal faces so any double-sided wall detector catches it reliably.
  const vertices = [
    // Shared-vertex opposing-winding quad at x = 8, z in [-5, 5], y in [0, 2]
    { pos: [8, 0, -5], normal: [-1, 0, 0], uv: [0, 0], tangent: [0, 0, 1] },
    { pos: [8, 2, -5], normal: [-1, 0, 0], uv: [0, 1], tangent: [0, 0, 1] },
    { pos: [8, 2, 5], normal: [-1, 0, 0], uv: [1, 1], tangent: [0, 0, 1] },
    { pos: [8, 0, 5], normal: [-1, 0, 0], uv: [1, 0], tangent: [0, 0, 1] },
    // Duplicate-vertex coincident front face at x = 8, z in [6, 12], y in [0, 2], normal (-1,0,0)
    { pos: [8, 0, 6], normal: [-1, 0, 0], uv: [0, 0], tangent: [0, 0, 1] },
    { pos: [8, 2, 6], normal: [-1, 0, 0], uv: [0, 1], tangent: [0, 0, 1] },
    { pos: [8, 2, 12], normal: [-1, 0, 0], uv: [1, 1], tangent: [0, 0, 1] },
    { pos: [8, 0, 12], normal: [-1, 0, 0], uv: [1, 0], tangent: [0, 0, 1] },
    // Duplicate-vertex coincident back face at identical positions, normal (+1,0,0)
    { pos: [8, 0, 6], normal: [1, 0, 0], uv: [0, 0], tangent: [0, 0, -1] },
    { pos: [8, 2, 6], normal: [1, 0, 0], uv: [0, 1], tangent: [0, 0, -1] },
    { pos: [8, 2, 12], normal: [1, 0, 0], uv: [1, 1], tangent: [0, 0, -1] },
    { pos: [8, 0, 12], normal: [1, 0, 0], uv: [1, 0], tangent: [0, 0, -1] },
  ];
  const indices = [
    // Shared-vertex opposing triangles
    0, 1, 2, 0, 2, 1,
    0, 2, 3, 0, 3, 2,
    // Coincident duplicate-vertex opposing triangles
    4, 5, 6, 4, 6, 7,
    8, 10, 9, 8, 11, 10,
  ];
  const bs = computeBoundingSphere(vertices);
  return {
    nodeClass: 2,
    name: '1WALL',
    active: 1,
    castShadows: 0,
    isVisible: 1,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: bs.center,
    boundingSphereRadius: bs.radius,
    isRenderable: 1,
    children: [],
  };
}

function buildSkinnedFlagMesh(materialId = 0) {
  const vertices = [
    {
      pos: [10, 0, 0],
      normal: [0, 0, 1],
      uv: [0, 0],
      tangent: [1, 0, 0],
      weights: [1, 0, 0, 0],
      boneIndices: [0, 0, 0, 0],
    },
    {
      pos: [12, 0, 0],
      normal: [0, 0, 1],
      uv: [1, 0],
      tangent: [1, 0, 0],
      weights: [1, 0, 0, 0],
      boneIndices: [0, 0, 0, 0],
    },
    {
      pos: [11, 2, 0],
      normal: [0, 0, 1],
      uv: [0.5, 1],
      tangent: [1, 0, 0],
      weights: [1, 0, 0, 0],
      boneIndices: [0, 0, 0, 0],
    },
  ];
  return {
    nodeClass: 3,
    name: 'SKINNED_FLAG',
    active: 1,
    castShadows: 0,
    isVisible: 1,
    isTransparent: 0,
    bones: [{ name: 'BONE_0', matrix: identityMatrix() }],
    vertices,
    indices: [0, 1, 2],
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    // SkinnedMesh (nodeClass === 3) uses a 16-byte trailer only (no boundingSphere/isRenderable on the wire).
    children: [],
  };
}

function makeDefaultMaterial(name, textureName, shaderName = 'ksPerPixel') {
  return {
    name,
    shaderName,
    blendMode: 0,
    alphaTested: 0,
    depthMode: 0,
    properties: [
      { name: 'ksAmbient', valueA: 0.4, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksDiffuse', valueA: 0.4, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksSpecular', valueA: 0.1, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksSpecularEXP', valueA: 25.0, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
    ],
    textureMappings: [{ slotName: 'txDiffuse', txSlot: 0, textureName }],
  };
}

function writeKn5Node(w, node) {
  const children = node.children || [];
  w.writeInt32LE(node.nodeClass);
  w.writeKn5String(node.name);
  w.writeInt32LE(children.length);
  w.writeUint8(node.active ?? 1);

  if (node.nodeClass === 1) {
    const m = node.transform || identityMatrix();
    for (let i = 0; i < 16; i++) w.writeFloat32LE(m[i]);
  } else if (node.nodeClass === 2 || node.nodeClass === 3) {
    w.writeUint8(node.castShadows ?? 0);
    w.writeUint8(node.isVisible ?? 1);
    w.writeUint8(node.isTransparent ?? 0);

    if (node.nodeClass === 3) {
      const bones = node.bones || [];
      w.writeInt32LE(bones.length);
      for (const bone of bones) {
        w.writeKn5String(bone.name);
        const bm = bone.matrix || identityMatrix();
        for (let i = 0; i < 16; i++) w.writeFloat32LE(bm[i]);
      }
    }

    if (node.syntheticVertexCount != null) {
      // Fast streaming path for 70k+ vertex defect fixtures without allocating 70k JS objects.
      const vCount = node.syntheticVertexCount;
      w.writeInt32LE(vCount);
      const strideBytes = node.nodeClass === 3 ? 76 : 44;
      w.ensure(vCount * strideBytes);
      for (let i = 0; i < vCount; i++) {
        const col = i & 1;
        const row = i >>> 1;
        w.writeFloat32LE(col === 0 ? -5 : 5);
        w.writeFloat32LE(0);
        w.writeFloat32LE(row * 0.01);
        w.writeFloat32LE(0);
        w.writeFloat32LE(1);
        w.writeFloat32LE(0);
        w.writeFloat32LE(col);
        w.writeFloat32LE(row * 0.001);
        w.writeFloat32LE(1);
        w.writeFloat32LE(0);
        w.writeFloat32LE(0);
        if (node.nodeClass === 3) {
          w.writeFloat32LE(1);
          w.writeFloat32LE(0);
          w.writeFloat32LE(0);
          w.writeFloat32LE(0);
          w.writeFloat32LE(0);
          w.writeFloat32LE(0);
          w.writeFloat32LE(0);
          w.writeFloat32LE(0);
        }
      }
    } else {
      const verts = node.vertices || [];
      w.writeInt32LE(verts.length);
      for (const v of verts) {
        w.writeFloat32LE(v.pos[0]);
        w.writeFloat32LE(v.pos[1]);
        w.writeFloat32LE(v.pos[2]);
        w.writeFloat32LE(v.normal[0]);
        w.writeFloat32LE(v.normal[1]);
        w.writeFloat32LE(v.normal[2]);
        w.writeFloat32LE(v.uv[0]);
        w.writeFloat32LE(v.uv[1]);
        w.writeFloat32LE(v.tangent[0]);
        w.writeFloat32LE(v.tangent[1]);
        w.writeFloat32LE(v.tangent[2]);
        if (node.nodeClass === 3) {
          const weights = v.weights || [1, 0, 0, 0];
          const bIdx = v.boneIndices || [0, 0, 0, 0];
          for (let k = 0; k < 4; k++) w.writeFloat32LE(weights[k]);
          for (let k = 0; k < 4; k++) w.writeFloat32LE(bIdx[k]);
        }
      }
    }

    const indices = node.indices || [];
    w.writeInt32LE(indices.length);
    for (let i = 0; i < indices.length; i++) {
      w.writeUint16LE(indices[i]);
    }

    w.writeInt32LE(node.materialId ?? 0);
    w.writeInt32LE(node.layer ?? 0);
    w.writeFloat32LE(node.lodIn ?? 0);
    w.writeFloat32LE(node.lodOut ?? 0);
    if (node.nodeClass === 2) {
      // Static Mesh (nodeClass === 2) has a 33-byte trailer (+17B boundingSphere + isRenderable).
      // SkinnedMesh (nodeClass === 3) has a 16-byte trailer ONLY and omits these 17 bytes on the wire.
      const bsc = node.boundingSphereCenter || [0, 0, 0];
      w.writeFloat32LE(bsc[0]);
      w.writeFloat32LE(bsc[1]);
      w.writeFloat32LE(bsc[2]);
      w.writeFloat32LE(node.boundingSphereRadius ?? 10);
      w.writeUint8(node.isRenderable ?? 1);
    }
  } else {
    throw new Error(`Unsupported KN5 nodeClass=${node.nodeClass}`);
  }

  for (const child of children) {
    writeKn5Node(w, child);
  }
}

export function buildKn5(opts = {}) {
  const version = opts.version ?? 5;
  const omitV6ExtraInt = Boolean(opts.omitV6ExtraInt);
  const layout = opts.layout ?? 'minimal';
  const includePitLane = opts.includePitLane ?? (layout === 'circuit');
  const pitCount = opts.pitCount ?? (layout === 'circuit' ? 4 : 1);
  const startCount = opts.startCount ?? (layout === 'circuit' ? 4 : 1);
  const includeSpawns = opts.includeSpawns ?? true;
  const includeRoad = opts.includeRoad ?? true;
  const scale = opts.scale100x ? 100 : 1;

  const asphaltBytes = buildDds({
    width: 4,
    height: 4,
    format: opts.useDx10Texture ? 'DX10' : 'DXT1',
    mipmaps: true,
    color: [72, 74, 78, 255],
  });

  const textures = opts.customTextures || opts.textures
    ? [...(opts.customTextures || opts.textures)]
    : [{ type: 1, name: 'asphalt.dds', data: asphaltBytes }];

  const materials = opts.customMaterials || opts.materials
    ? [...(opts.customMaterials || opts.materials)]
    : [makeDefaultMaterial('mat_asphalt', 'asphalt.dds')];

  if (layout === 'circuit' && !opts.customTextures && !opts.textures) {
    const grassBytes = buildDds({
      width: 4,
      height: 4,
      format: 'DXT1',
      mipmaps: true,
      color: [56, 118, 48, 255],
    });
    const pitBytes = buildDds({
      width: 4,
      height: 4,
      format: 'DXT1',
      mipmaps: true,
      color: [96, 98, 102, 255],
    });
    textures.push(
      { type: 1, name: 'grass.dds', data: grassBytes },
      { type: 1, name: 'pit.dds', data: pitBytes }
    );
    if (!opts.customMaterials && !opts.materials) {
      materials.push(
        makeDefaultMaterial('mat_grass', 'grass.dds'),
        makeDefaultMaterial('mat_pit', 'pit.dds')
      );
    }
  }

  let crewMatId = null;
  if (opts.includeAcCrewDds) {
    const crewBytes = buildDds({
      width: 4,
      height: 4,
      format: 'DXT1',
      mipmaps: true,
      color: [200, 40, 40, 255],
    });
    textures.push({ type: 1, name: 'ac_crew.dds', data: crewBytes });
    crewMatId = materials.length;
    materials.push(makeDefaultMaterial('mat_crew', 'ac_crew.dds'));
  }

  let rootNode = opts.rootNode;
  if (!rootNode) {
    const children = [];

    if (includeRoad) {
      let roadMesh;
      if (opts.lowPolyRoad) {
        roadMesh = buildStripMesh({
          name: '1ROAD',
          rows: 1,
          rowLength: 20.0,
          halfWidth: 6.0,
          zStart: -10,
          materialId: 0,
          isRenderable: layout === 'circuit' ? 0 : 1,
        });
      } else if (layout === 'circuit') {
        roadMesh = buildCircleRingMesh({
          name: '1ROAD',
          centerX: -80,
          centerZ: 0,
          radius: 80,
          innerOffset: -6,
          outerOffset: 6,
          segments: 320,
          y: 0,
          materialId: 0,
          isVisible: 0,
          isRenderable: 0,
        });
      } else {
        roadMesh = buildStripMesh({
          name: '1ROAD',
          rows: 16,
          rowLength: 1.5,
          halfWidth: 5.0,
          zStart: -12,
          materialId: 0,
          isVisible: 1,
          isRenderable: 1,
        });
      }

      if (opts.leadingZeroRoad) roadMesh.name = '0ROAD';
      else if (opts.noDigitRoad) roadMesh.name = 'ROAD_01';

      if (opts.inactiveCollider) roadMesh.active = 0;

      if (opts.over65kVerts || opts.vertexCountOverride != null) {
        roadMesh.syntheticVertexCount = opts.vertexCountOverride ?? 70000;
        roadMesh.indices = [0, 1, 2, 1, 3, 2];
      } else {
        if (opts.zeroNormal && roadMesh.vertices.length > 0) {
          roadMesh.vertices[0].normal = [0, 0, 0];
        }
        if (opts.nanNormal && roadMesh.vertices.length > 0) {
          roadMesh.vertices[0].normal = [Number.NaN, 0, 0];
        }
        if (opts.degenerateTri) {
          roadMesh.indices = [...roadMesh.indices, 0, 0, 1];
        }
      }

      if (opts.boundingRadiusOverride != null) {
        roadMesh.boundingSphereRadius = opts.boundingRadiusOverride;
      }

      children.push(roadMesh);

      if (layout === 'circuit') {
        const visRoad = buildCircleRingMesh({
          name: 'VIS_ROAD',
          centerX: -80,
          centerZ: 0,
          radius: 80,
          innerOffset: -6,
          outerOffset: 6,
          segments: 320,
          y: 0.005,
          materialId: 0,
          isVisible: 1,
          isRenderable: 1,
        });
        if (opts.boundingRadiusOverride != null) {
          visRoad.boundingSphereRadius = opts.boundingRadiusOverride;
        }
        children.push(visRoad);

        const grassMat = materials.length > 1 ? 1 : 0;
        const grassOuter = buildCircleRingMesh({
          name: '1GRASS',
          centerX: -80,
          centerZ: 0,
          radius: 80,
          innerOffset: 6,
          outerOffset: 16,
          segments: 160,
          y: -0.02,
          materialId: grassMat,
          isVisible: 1,
          isRenderable: 1,
        });
        children.push(grassOuter);

        if (includePitLane) {
          const pitMat = materials.length > 2 ? 2 : 0;
          const pitMesh = buildStripMesh({
            name: '1PIT',
            rows: 40,
            rowLength: 2.0,
            halfWidth: 5.0,
            xCenter: -13,
            y: 0.0,
            zStart: -40,
            materialId: pitMat,
            isVisible: 1,
            isRenderable: 1,
          });
          children.push(pitMesh);
        }
      }

      if (opts.duplicateNodeNames) {
        children.push(
          buildStripMesh({
            name: roadMesh.name,
            rows: 2,
            rowLength: 1.5,
            halfWidth: 5.0,
            zStart: 20,
            materialId: 0,
          })
        );
      }
    }

    if (opts.doubleSidedWall) {
      children.push(buildDoubleSidedWallMesh(0));
    }

    if (opts.includeSkinnedMesh) {
      children.push(buildSkinnedFlagMesh(0));
    }

    if (opts.includeAcCrewDds && crewMatId !== null) {
      children.push(
        buildStripMesh({
          name: 'Pannello_Skin_00',
          rows: 1,
          rowLength: 1.0,
          halfWidth: 0.5,
          xCenter: -14,
          y: 1.0,
          zStart: 0,
          materialId: crewMatId,
        })
      );
    }

    if (includeSpawns) {
      for (let i = 0; i < pitCount; i++) {
        const px = layout === 'circuit' ? -13 : 0;
        const pz = layout === 'circuit' ? -20 + i * 8 : -6 + i * 4;
        children.push(makeDummyNode(`AC_PIT_${i}`, [px, 0.5, pz], [], { scale }));
      }
      for (let i = 0; i < startCount; i++) {
        const sx = i % 2 === 0 ? -2.2 : 2.2;
        const sz = -6 - i * 4;
        children.push(makeDummyNode(`AC_START_${i}`, [sx, 0.5, sz]));
      }
      children.push(makeDummyNode('AC_HOTLAP_START_0', [0, 0.5, -24]));
      children.push(makeDummyNode('AC_TIME_0_L', [6, 0.5, 0]));
      children.push(makeDummyNode('AC_TIME_0_R', [-6, 0.5, 0]));
    }

    rootNode = makeDummyNode('ROOT', [0, 0, 0], children, { scale });
  }

  const writer = new BinaryWriter(8192);
  writer.writeAscii('sc6969');
  writer.writeInt32LE(version);
  if (version === 6 && !omitV6ExtraInt) {
    writer.writeInt32LE(0);
  }

  writer.writeInt32LE(textures.length);
  for (const tex of textures) {
    const texData = toU8(tex.data);
    writer.writeInt32LE(tex.type ?? 1);
    writer.writeKn5String(tex.name);
    writer.writeInt32LE(texData.byteLength);
    writer.writeBytes(texData);
  }

  writer.writeInt32LE(materials.length);
  for (const mat of materials) {
    writer.writeKn5String(mat.name);
    writer.writeKn5String(mat.shaderName);
    writer.writeUint8(mat.blendMode ?? 0);
    writer.writeUint8(mat.alphaTested ?? 0);
    writer.writeInt32LE(mat.depthMode ?? 0);

    const props = mat.properties || [];
    writer.writeInt32LE(props.length);
    for (const prop of props) {
      writer.writeKn5String(prop.name);
      writer.writeFloat32LE(prop.valueA ?? 0);
      const vb = prop.valueB || [0, 0];
      writer.writeFloat32LE(vb[0] ?? 0);
      writer.writeFloat32LE(vb[1] ?? 0);
      const vc = prop.valueC || [0, 0, 0];
      writer.writeFloat32LE(vc[0] ?? 0);
      writer.writeFloat32LE(vc[1] ?? 0);
      writer.writeFloat32LE(vc[2] ?? 0);
      const vd = prop.valueD || [0, 0, 0, 0];
      writer.writeFloat32LE(vd[0] ?? 0);
      writer.writeFloat32LE(vd[1] ?? 0);
      writer.writeFloat32LE(vd[2] ?? 0);
      writer.writeFloat32LE(vd[3] ?? 0);
    }

    const maps = mat.textureMappings || [];
    writer.writeInt32LE(maps.length);
    for (const mp of maps) {
      writer.writeKn5String(mp.slotName);
      writer.writeInt32LE(mp.txSlot ?? 0);
      writer.writeKn5String(mp.textureName);
    }
  }

  writeKn5Node(writer, rootNode);

  let out = writer.toUint8Array();
  if (opts.truncateBytes > 0) {
    out = out.slice(0, Math.max(0, out.byteLength - opts.truncateBytes));
  }
  if (opts.trailingJunkBytes > 0) {
    const junk = deterministicBytes(opts.trailingJunkBytes, 0xdeadbeef);
    const extended = new Uint8Array(out.byteLength + junk.byteLength);
    extended.set(out, 0);
    extended.set(junk, out.byteLength);
    out = extended;
  }
  return out;
}

export function buildKn5Enc(opts = {}) {
  const variant = opts.variant ?? 'magic';
  const payloadLength = opts.payloadLength ?? 64;
  const v6Flag = opts.v6Flag ?? 0;
  const payload = deterministicBytes(payloadLength, 0x5a17c3d1);

  const w = new BinaryWriter(128 + payloadLength);
  if (variant === 'v6') {
    w.writeAscii('sc6969');
    w.writeInt32LE(6);
    w.writeInt32LE(v6Flag);
    w.writeAscii(KN5ENC_MAGIC_V1);
    w.writeBytes(payload);
    return w.toUint8Array();
  }
  // Default 'magic' variant
  w.writeAscii(KN5ENC_MAGIC_V1);
  w.writeUint8(0);
  w.writeUint8(0);
  w.writeBytes(payload);
  return w.toUint8Array();
}

export function inspectKn5Binary(bytes) {
  let u8;
  try {
    u8 = toU8(bytes);
  } catch (err) {
    return {
      valid: false,
      encrypted: false,
      magic: '',
      version: null,
      v6Unknown: null,
      textureCount: 0,
      textures: [],
      materialCount: 0,
      materials: [],
      nodeNames: [],
      nodes: [],
      bytesRead: 0,
      totalBytes: 0,
      exactEof: false,
      error: err.message,
    };
  }

  const headAscii = DEC.decode(u8.subarray(0, Math.min(64, u8.byteLength)));
  if (headAscii.includes(KN5ENC_MARKER)) {
    return {
      valid: false,
      encrypted: true,
      magic: headAscii.slice(0, 6),
      version: null,
      v6Unknown: null,
      textureCount: 0,
      textures: [],
      materialCount: 0,
      materials: [],
      nodeNames: [],
      nodes: [],
      bytesRead: 0,
      totalBytes: u8.byteLength,
      exactEof: false,
      error: 'CSP encrypted KN5 (AC_SHADERS_PATCH_KN5ENC)',
    };
  }

  const reader = new BinaryReader(u8);
  const textures = [];
  const materials = [];
  const nodeNames = [];
  const nodes = [];
  let magic = '';
  let version = null;
  let v6Unknown = null;
  let textureCount = 0;
  let materialCount = 0;

  try {
    magic = reader.readAscii(6);
    if (magic !== 'sc6969') {
      throw new Error(`Invalid KN5 magic "${magic}" (expected "sc6969")`);
    }
    version = reader.readInt32LE();
    if (version !== 5 && version !== 6) {
      throw new Error(`Unsupported KN5 version ${version} (expected 5 or 6)`);
    }
    if (version === 6) {
      v6Unknown = reader.readInt32LE();
    }

    textureCount = reader.readInt32LE();
    if (textureCount < 0 || textureCount > 100_000) {
      throw new Error(`Invalid KN5 textureCount=${textureCount}`);
    }
    for (let i = 0; i < textureCount; i++) {
      const type = reader.readInt32LE();
      const name = reader.readKn5String();
      const dataLength = reader.readInt32LE();
      if (dataLength < 0 || dataLength > reader.remaining) {
        throw new Error(`Invalid texture dataLength=${dataLength} for "${name}"`);
      }
      const dataOffset = reader.offset;
      reader.readBytes(dataLength);
      textures.push({ type, name, dataLength, dataOffset });
    }

    materialCount = reader.readInt32LE();
    if (materialCount < 0 || materialCount > 100_000) {
      throw new Error(`Invalid KN5 materialCount=${materialCount}`);
    }
    for (let i = 0; i < materialCount; i++) {
      const name = reader.readKn5String();
      const shaderName = reader.readKn5String();
      const blendMode = reader.readUint8();
      const alphaTested = reader.readUint8();
      const depthMode = reader.readInt32LE();
      const propertyCount = reader.readInt32LE();
      if (propertyCount < 0 || propertyCount > 10_000) {
        throw new Error(`Invalid propertyCount=${propertyCount} on material "${name}"`);
      }
      for (let p = 0; p < propertyCount; p++) {
        reader.readKn5String();
        reader.readBytes(40); // valueA(4) + valueB(8) + valueC(12) + valueD(16)
      }
      const textureMappingCount = reader.readInt32LE();
      if (textureMappingCount < 0 || textureMappingCount > 1000) {
        throw new Error(`Invalid textureMappingCount=${textureMappingCount} on material "${name}"`);
      }
      for (let t = 0; t < textureMappingCount; t++) {
        reader.readKn5String();
        reader.readInt32LE();
        reader.readKn5String();
      }
      materials.push({
        name,
        shaderName,
        blendMode,
        alphaTested,
        depthMode,
        propertyCount,
        textureMappingCount,
      });
    }

    const walkNode = (depth) => {
      if (depth > 128) {
        throw new Error('KN5 node hierarchy exceeds maximum depth 128');
      }
      const nodeClass = reader.readInt32LE();
      const name = reader.readKn5String();
      const childrenCount = reader.readInt32LE();
      if (childrenCount < 0 || childrenCount > 100_000) {
        throw new Error(`Invalid childrenCount=${childrenCount} on node "${name}"`);
      }
      const active = reader.readUint8();
      nodeNames.push(name);

      if (nodeClass === 1) {
        const transform = new Array(16);
        for (let k = 0; k < 16; k++) transform[k] = reader.readFloat32LE();
        nodes.push({ nodeClass, name, active, childrenCount, transform });
      } else if (nodeClass === 2 || nodeClass === 3) {
        const castShadows = reader.readUint8();
        const isVisible = reader.readUint8();
        const isTransparent = reader.readUint8();
        let boneCount = 0;
        if (nodeClass === 3) {
          boneCount = reader.readInt32LE();
          if (boneCount < 0 || boneCount > 10_000) {
            throw new Error(`Invalid boneCount=${boneCount} on SkinnedMesh "${name}"`);
          }
          for (let b = 0; b < boneCount; b++) {
            reader.readKn5String();
            reader.readBytes(64);
          }
        }
        const vertexCount = reader.readInt32LE();
        if (vertexCount < 0) {
          throw new Error(`Negative vertexCount=${vertexCount} on mesh "${name}"`);
        }
        const vertStride = nodeClass === 3 ? 76 : 44;
        reader.readBytes(vertexCount * vertStride);

        const indexCount = reader.readInt32LE();
        if (indexCount < 0) {
          throw new Error(`Negative indexCount=${indexCount} on mesh "${name}"`);
        }
        reader.readBytes(indexCount * 2);

        const materialId = reader.readInt32LE();
        const layer = reader.readInt32LE();
        const lodIn = reader.readFloat32LE();
        const lodOut = reader.readFloat32LE();
        let boundingSphereCenter;
        let boundingSphereRadius;
        let isRenderable;
        if (nodeClass === 2) {
          boundingSphereCenter = [
            reader.readFloat32LE(),
            reader.readFloat32LE(),
            reader.readFloat32LE(),
          ];
          boundingSphereRadius = reader.readFloat32LE();
          isRenderable = reader.readUint8();
        } else {
          // SkinnedMesh (nodeClass === 3) omits the 17-byte boundingSphere + isRenderable trailer;
          // isRenderable is implicitly true.
          isRenderable = true;
        }

        nodes.push({
          nodeClass,
          name,
          active,
          childrenCount,
          castShadows,
          isVisible,
          isTransparent,
          boneCount: nodeClass === 3 ? boneCount : undefined,
          vertexCount,
          indexCount,
          materialId,
          layer,
          lodIn,
          lodOut,
          boundingSphereCenter,
          boundingSphereRadius,
          isRenderable,
        });
      } else {
        throw new Error(`Unknown KN5 nodeClass=${nodeClass} on node "${name}"`);
      }

      for (let c = 0; c < childrenCount; c++) {
        walkNode(depth + 1);
      }
    };

    walkNode(0);

    const exactEof = reader.offset === u8.byteLength;
    return {
      valid: exactEof,
      encrypted: false,
      magic,
      version,
      v6Unknown,
      textureCount,
      textures,
      materialCount,
      materials,
      nodeNames,
      nodes,
      bytesRead: reader.offset,
      totalBytes: u8.byteLength,
      exactEof,
      ...(exactEof ? {} : { error: `Trailing ${u8.byteLength - reader.offset} unread bytes` }),
    };
  } catch (err) {
    return {
      valid: false,
      encrypted: false,
      magic,
      version,
      v6Unknown,
      textureCount,
      textures,
      materialCount,
      materials,
      nodeNames,
      nodes,
      bytesRead: reader.offset,
      totalBytes: u8.byteLength,
      exactEof: false,
      error: err.message,
    };
  }
}

/* ============================================================================
 * 9 & 10. Binary AI v7 Builder & Inspector
 * ========================================================================== */

export function buildAiSpline(opts = {}) {
  const version = opts.version ?? 7;
  const N = opts.pointCount ?? 64;
  const radiusMeters = opts.radiusMeters ?? 120;
  const closed = opts.closed ?? true;
  const sideLeft = opts.sideLeft ?? 6.0;
  const sideRight = opts.sideRight ?? 6.0;
  const startOffset = opts.startOffset ?? [0, 0, 0];
  const point0Offset = opts.point0Offset ?? [0, 0, 0];
  const lapTime = opts.lapTime ?? 45000;
  const sampleCount = opts.sampleCount ?? 0;
  const omitExtraCount = Boolean(opts.omitExtraCount);
  const wrongExtraCount = opts.wrongExtraCount ?? null;
  const truncateBytes = opts.truncateBytes ?? 0;
  const trailingBytes = opts.trailingBytes ?? 0;

  if (!Number.isInteger(N) || N < 1) {
    throw new RangeError(`Invalid AI spline pointCount=${N}`);
  }

  const headerSize = 16;
  const idealSize = N * 20;
  const extraHeaderSize = omitExtraCount ? 0 : 4;
  const detailSize = N * 72;
  const totalSize = headerSize + idealSize + extraHeaderSize + detailSize + trailingBytes;

  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);

  dv.setInt32(0, version, true);
  dv.setInt32(4, N, true);
  dv.setInt32(8, lapTime, true);
  dv.setInt32(12, sampleCount, true);

  const [ox, oy, oz] = startOffset;
  const cx = ox - radiusMeters;
  const cz = oz;

  const detailBase = headerSize + idealSize + extraHeaderSize;
  if (!omitExtraCount) {
    dv.setInt32(headerSize + idealSize, wrongExtraCount ?? N, true);
  }

  let prevX = 0;
  let prevY = 0;
  let prevZ = 0;
  let cumLen = 0;

  for (let i = 0; i < N; i++) {
    let x, y, z, fx, fy, fz, dir;
    if (closed) {
      const theta = (i / N) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      x = cx + radiusMeters * cos;
      y = oy;
      z = cz + radiusMeters * sin;
      fx = -sin;
      fy = 0;
      fz = cos;
      dir = Math.atan2(fx, fz);
    } else {
      const step = 2.0;
      x = ox;
      y = oy;
      z = oz + i * step;
      fx = 0;
      fy = 0;
      fz = 1;
      dir = 0;
    }

    if (i === 0) {
      x += point0Offset[0];
      y += point0Offset[1];
      z += point0Offset[2];
    } else {
      const dx = x - prevX;
      const dy = y - prevY;
      const dz = z - prevZ;
      cumLen += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    prevX = x;
    prevY = y;
    prevZ = z;

    const idealOff = headerSize + i * 20;
    dv.setFloat32(idealOff, x, true);
    dv.setFloat32(idealOff + 4, y, true);
    dv.setFloat32(idealOff + 8, z, true);
    dv.setFloat32(idealOff + 12, cumLen, true);
    dv.setInt32(idealOff + 16, i, true);

    const dOff = detailBase + i * 72;
    dv.setFloat32(dOff + 0, 35.0, true); // [0] speed
    dv.setFloat32(dOff + 4, 0.85, true); // [1] gas
    dv.setFloat32(dOff + 8, 0.0, true); // [2] brake
    dv.setFloat32(dOff + 12, 0.0, true); // [3] obsoleteLatG
    dv.setFloat32(dOff + 16, closed ? radiusMeters : 9999.0, true); // [4] radius
    dv.setFloat32(dOff + 20, sideLeft, true); // [5] sideLeft
    dv.setFloat32(dOff + 24, sideRight, true); // [6] sideRight
    dv.setFloat32(dOff + 28, 0.0, true); // [7] camber
    dv.setFloat32(dOff + 32, dir, true); // [8] direction
    dv.setFloat32(dOff + 36, 0.0, true); // [9] normal.x
    dv.setFloat32(dOff + 40, 1.0, true); // [10] normal.y
    dv.setFloat32(dOff + 44, 0.0, true); // [11] normal.z
    dv.setFloat32(dOff + 48, cumLen, true); // [12] length
    dv.setFloat32(dOff + 52, fx, true); // [13] forwardVector.x
    dv.setFloat32(dOff + 56, fy, true); // [14] forwardVector.y
    dv.setFloat32(dOff + 60, fz, true); // [15] forwardVector.z
    dv.setFloat32(dOff + 64, 0.0, true); // [16] tag
    dv.setFloat32(dOff + 68, 0.0, true); // [17] grade
  }

  if (truncateBytes > 0) {
    return out.slice(0, Math.max(0, out.byteLength - truncateBytes));
  }
  return out;
}

export function inspectAiSplineBinary(bytes) {
  let u8;
  try {
    u8 = toU8(bytes);
  } catch (err) {
    return { valid: false, error: err.message, totalBytes: 0 };
  }

  if (u8.byteLength < 16) {
    return {
      valid: false,
      version: null,
      detailCount: 0,
      lapTime: 0,
      sampleCount: 0,
      extraCount: null,
      extraCountMatches: false,
      point0: null,
      minSideLeft: null,
      minSideRight: null,
      sideLeft: null,
      sideRight: null,
      firstDetail: null,
      monotonicLength: false,
      bounds: null,
      totalBytes: u8.byteLength,
      expectedMinBytes: null,
      exactLength: false,
      error: `AI spline buffer too short (${u8.byteLength} < 16 bytes)`,
    };
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = dv.getInt32(0, true);
  const detailCount = dv.getInt32(4, true);
  const lapTime = dv.getInt32(8, true);
  const sampleCount = dv.getInt32(12, true);

  if (detailCount <= 0 || detailCount > 1_000_000) {
    return {
      valid: false,
      version,
      detailCount,
      lapTime,
      sampleCount,
      extraCount: null,
      extraCountMatches: false,
      point0: null,
      minSideLeft: null,
      minSideRight: null,
      sideLeft: null,
      sideRight: null,
      firstDetail: null,
      monotonicLength: false,
      bounds: null,
      totalBytes: u8.byteLength,
      expectedMinBytes: null,
      exactLength: false,
      error: `Invalid AI detailCount=${detailCount}`,
    };
  }

  const expectedMinBytes = 20 + 92 * detailCount;
  const exactLength = u8.byteLength === expectedMinBytes;
  const extraOffset = 16 + 20 * detailCount;

  if (u8.byteLength < expectedMinBytes) {
    const extraCount =
      u8.byteLength >= extraOffset + 4 ? dv.getInt32(extraOffset, true) : null;
    return {
      valid: false,
      version,
      detailCount,
      lapTime,
      sampleCount,
      extraCount,
      extraCountMatches: extraCount === detailCount,
      point0: null,
      minSideLeft: null,
      minSideRight: null,
      sideLeft: null,
      sideRight: null,
      firstDetail: null,
      monotonicLength: false,
      bounds: null,
      totalBytes: u8.byteLength,
      expectedMinBytes,
      exactLength: false,
      error: `AI spline truncated (${u8.byteLength} < expected minimum ${expectedMinBytes} bytes)`,
    };
  }

  let point0 = null;
  let monotonicLength = true;
  let prevLen = -Infinity;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < detailCount; i++) {
    const off = 16 + i * 20;
    const x = dv.getFloat32(off, true);
    const y = dv.getFloat32(off + 4, true);
    const z = dv.getFloat32(off + 8, true);
    const len = dv.getFloat32(off + 12, true);
    const id = dv.getInt32(off + 16, true);
    if (i === 0) point0 = { x, y, z, length: len, id };
    if (len < prevLen) monotonicLength = false;
    prevLen = len;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const extraCount = dv.getInt32(extraOffset, true);
  const extraCountMatches = extraCount === detailCount;

  const detailBase = extraOffset + 4;
  let minSideLeft = Infinity;
  let minSideRight = Infinity;
  let firstDetail = null;

  for (let i = 0; i < detailCount; i++) {
    const dOff = detailBase + i * 72;
    const sl = dv.getFloat32(dOff + 20, true);
    const sr = dv.getFloat32(dOff + 24, true);
    if (sl < minSideLeft) minSideLeft = sl;
    if (sr < minSideRight) minSideRight = sr;
    if (i === 0) {
      firstDetail = {
        speed: dv.getFloat32(dOff + 0, true),
        gas: dv.getFloat32(dOff + 4, true),
        brake: dv.getFloat32(dOff + 8, true),
        obsoleteLatG: dv.getFloat32(dOff + 12, true),
        radius: dv.getFloat32(dOff + 16, true),
        sideLeft: sl,
        sideRight: sr,
        camber: dv.getFloat32(dOff + 28, true),
        direction: dv.getFloat32(dOff + 32, true),
        normal: [
          dv.getFloat32(dOff + 36, true),
          dv.getFloat32(dOff + 40, true),
          dv.getFloat32(dOff + 44, true),
        ],
        length: dv.getFloat32(dOff + 48, true),
        forwardVector: [
          dv.getFloat32(dOff + 52, true),
          dv.getFloat32(dOff + 56, true),
          dv.getFloat32(dOff + 60, true),
        ],
        tag: dv.getFloat32(dOff + 64, true),
        grade: dv.getFloat32(dOff + 68, true),
      };
    }
  }

  const valid = version === 7 && detailCount > 0 && extraCountMatches && u8.byteLength >= expectedMinBytes;
  return {
    valid,
    version,
    detailCount,
    lapTime,
    sampleCount,
    extraCount,
    extraCountMatches,
    point0,
    minSideLeft,
    minSideRight,
    sideLeft: firstDetail.sideLeft,
    sideRight: firstDetail.sideRight,
    firstDetail,
    monotonicLength,
    bounds: { minX, maxX, minY, maxY, minZ, maxZ },
    totalBytes: u8.byteLength,
    expectedMinBytes,
    exactLength,
    ...(valid
      ? {}
      : {
          error: !extraCountMatches
            ? `AI extraCount=${extraCount} !== detailCount=${detailCount}`
            : `Invalid AI version=${version}`,
        }),
  };
}

/* ============================================================================
 * 11 & 12. Pure-JS ZIP Builder & Inspector
 * ========================================================================== */

function normalizeZipEntries(entries) {
  const list = [];
  if (entries instanceof Map) {
    for (const [name, data] of entries.entries()) {
      list.push([String(name), typeof data === 'string' ? encodeUtf8(data) : toU8(data)]);
    }
  } else if (Array.isArray(entries)) {
    for (const [name, data] of entries) {
      list.push([String(name), typeof data === 'string' ? encodeUtf8(data) : toU8(data)]);
    }
  } else if (entries && typeof entries === 'object') {
    for (const [name, data] of Object.entries(entries)) {
      list.push([String(name), typeof data === 'string' ? encodeUtf8(data) : toU8(data)]);
    }
  } else {
    throw new TypeError('buildZip(entries) expects a Map, Array<[name, data]>, or plain object');
  }
  return list;
}

export function buildZip(entries, opts = {}) {
  const compression = opts.compression ?? 'deflate';
  if (compression !== 'store' && compression !== 'deflate') {
    throw new RangeError(`Unsupported ZIP compression="${compression}"`);
  }

  const normalized = normalizeZipEntries(entries);
  const method = compression === 'deflate' ? 8 : 0;
  const w = new BinaryWriter(8192);
  const centralRecords = [];

  for (const [name, raw] of normalized) {
    const nameBytes = encodeUtf8(name);
    const checksum = crc32(raw);
    const compressed = method === 8 ? toU8(zlib.deflateRawSync(raw)) : raw;
    const lfhOffset = w.offset;

    // Local File Header (30B + name)
    w.writeUint32LE(0x04034b50);
    w.writeUint16LE(20); // version needed
    w.writeUint16LE(0x0800); // UTF-8 filename flag
    w.writeUint16LE(method);
    w.writeUint16LE(FIXED_DOS_TIME);
    w.writeUint16LE(FIXED_DOS_DATE);
    w.writeUint32LE(checksum);
    w.writeUint32LE(compressed.byteLength);
    w.writeUint32LE(raw.byteLength);
    w.writeUint16LE(nameBytes.byteLength);
    w.writeUint16LE(0); // extra length
    w.writeBytes(nameBytes);
    w.writeBytes(compressed);

    centralRecords.push({
      nameBytes,
      method,
      checksum,
      compressedSize: compressed.byteLength,
      uncompressedSize: raw.byteLength,
      lfhOffset,
    });
  }

  const cdOffset = w.offset;
  for (const rec of centralRecords) {
    w.writeUint32LE(0x02014b50);
    w.writeUint16LE(20); // version made by
    w.writeUint16LE(20); // version needed
    w.writeUint16LE(0x0800); // UTF-8 flag
    w.writeUint16LE(rec.method);
    w.writeUint16LE(FIXED_DOS_TIME);
    w.writeUint16LE(FIXED_DOS_DATE);
    w.writeUint32LE(rec.checksum);
    w.writeUint32LE(rec.compressedSize);
    w.writeUint32LE(rec.uncompressedSize);
    w.writeUint16LE(rec.nameBytes.byteLength);
    w.writeUint16LE(0); // extra len
    w.writeUint16LE(0); // comment len
    w.writeUint16LE(0); // disk number start
    w.writeUint16LE(0); // internal file attrs
    w.writeUint32LE(0); // external file attrs
    w.writeUint32LE(rec.lfhOffset);
    w.writeBytes(rec.nameBytes);
  }
  const cdSize = w.offset - cdOffset;

  // End of Central Directory (22B)
  w.writeUint32LE(0x06054b50);
  w.writeUint16LE(0); // disk number
  w.writeUint16LE(0); // disk with CD
  w.writeUint16LE(centralRecords.length);
  w.writeUint16LE(centralRecords.length);
  w.writeUint32LE(cdSize);
  w.writeUint32LE(cdOffset);
  w.writeUint16LE(0); // comment length

  return w.toUint8Array();
}

export function inspectZip(bytes) {
  const u8 = toU8(bytes);
  const len = u8.byteLength;
  if (len < 22) {
    throw new Error(`Invalid ZIP: buffer too short (${len} < 22 bytes)`);
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, len);

  // Locate EOCD scanning backwards from len - 22
  const minPos = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let pos = len - 22; pos >= minPos; pos--) {
    if (dv.getUint32(pos, true) === 0x06054b50) {
      const commentLen = dv.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === len) {
        eocdPos = pos;
        break;
      }
    }
  }
  if (eocdPos === -1) {
    throw new Error('Invalid ZIP: End of Central Directory (EOCD) signature not found');
  }

  const totalEntries = dv.getUint16(eocdPos + 10, true);
  const cdSize = dv.getUint32(eocdPos + 12, true);
  const cdOffset = dv.getUint32(eocdPos + 16, true);
  if (cdOffset + cdSize > eocdPos) {
    throw new Error(`Invalid ZIP: Central Directory out of bounds (offset=${cdOffset}, size=${cdSize})`);
  }

  const entries = new Map();
  const paths = [];
  const directories = [];

  let cdPos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cdPos + 46 > len) {
      throw new Error(`Invalid ZIP: truncated Central Directory entry #${i}`);
    }
    const sig = dv.getUint32(cdPos, true);
    if (sig !== 0x02014b50) {
      throw new Error(`Invalid ZIP: bad Central Directory signature 0x${sig.toString(16)} at ${cdPos}`);
    }
    const method = dv.getUint16(cdPos + 10, true);
    const cdCrc = dv.getUint32(cdPos + 16, true);
    const compressedSize = dv.getUint32(cdPos + 20, true);
    const uncompressedSize = dv.getUint32(cdPos + 24, true);
    const nameLen = dv.getUint16(cdPos + 28, true);
    const extraLen = dv.getUint16(cdPos + 30, true);
    const commentLen = dv.getUint16(cdPos + 32, true);
    const lfhOffset = dv.getUint32(cdPos + 42, true);

    const nameStart = cdPos + 46;
    if (nameStart + nameLen + extraLen + commentLen > len) {
      throw new Error(`Invalid ZIP: Central Directory record #${i} exceeds buffer`);
    }
    const name = DEC.decode(u8.subarray(nameStart, nameStart + nameLen));
    cdPos = nameStart + nameLen + extraLen + commentLen;

    // Validate Local File Header (also supports streaming bit-3 ZIPs by trusting CD sizes/CRC)
    if (lfhOffset + 30 > len) {
      throw new Error(`Invalid ZIP: Local File Header out of bounds for "${name}"`);
    }
    const lfhSig = dv.getUint32(lfhOffset, true);
    if (lfhSig !== 0x04034b50) {
      throw new Error(`Invalid ZIP: bad LFH signature 0x${lfhSig.toString(16)} for "${name}"`);
    }
    const lfhNameLen = dv.getUint16(lfhOffset + 26, true);
    const lfhExtraLen = dv.getUint16(lfhOffset + 28, true);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    if (dataStart + compressedSize > len) {
      throw new Error(`Invalid ZIP: compressed payload truncated for "${name}"`);
    }

    const compressedSlice = u8.subarray(dataStart, dataStart + compressedSize);
    let raw;
    if (method === 0) {
      raw = compressedSlice.slice();
    } else if (method === 8) {
      raw = toU8(zlib.inflateRawSync(compressedSlice));
    } else {
      throw new Error(`Invalid ZIP: unsupported compression method ${method} for "${name}"`);
    }

    if (raw.byteLength !== uncompressedSize) {
      throw new Error(
        `Invalid ZIP: size mismatch for "${name}" (got ${raw.byteLength}, expected ${uncompressedSize})`
      );
    }
    const actualCrc = crc32(raw);
    if (actualCrc !== cdCrc) {
      throw new Error(
        `Invalid ZIP: CRC32 mismatch for "${name}" (got 0x${actualCrc.toString(16)}, expected 0x${cdCrc.toString(16)})`
      );
    }

    if (name.endsWith('/') && uncompressedSize === 0) {
      directories.push(name);
    } else {
      entries.set(name, raw);
      paths.push(name);
    }
  }

  return { entries, paths, directories };
}

/* ============================================================================
 * 13, 14, 15, 16. Track Bundles, Defects, CM ZIPs & Multi-Layout ZIPs
 * ========================================================================== */

function rasterizeCircleMapPng(width, height, { bgRgba, fgRgba, cx = 128, cy = 128, r = 80, halfThick = 6 }) {
  const rgba = new Uint8Array(width * height * 4);
  const rMin2 = (r - halfThick) * (r - halfThick);
  const rMax2 = (r + halfThick) * (r + halfThick);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      const c = (d2 >= rMin2 && d2 <= rMax2) ? fgRgba : bgRgba;
      const off = (y * width + x) * 4;
      rgba[off] = c[0];
      rgba[off + 1] = c[1];
      rgba[off + 2] = c[2];
      rgba[off + 3] = c[3];
    }
  }
  return buildPng({ width, height, rgba });
}

function buildValidSurfacesIni({
  offtrackBlackFlag = 5,
  pitBeforeRoad = false,
  roadWavPitch = '0',
} = {}) {
  const roadBlock = (idx) => `[SURFACE_${idx}]
KEY=ROAD
FRICTION=0.98
DAMPING=0
WAV=
WAV_PITCH=${roadWavPitch}
FF_EFFECT=NULL
DIRT_ADDITIVE=0
IS_VALID_TRACK=1
BLACK_FLAG_TIME=0
SIN_HEIGHT=0
SIN_LENGTH=0
IS_PITLANE=0
VIBRATION_GAIN=0
VIBRATION_LENGTH=0`;

  const kerbBlock = (idx) => `[SURFACE_${idx}]
KEY=KERB
FRICTION=0.92
DAMPING=0
WAV=kerb.wav
WAV_PITCH=1.3
FF_EFFECT=1
DIRT_ADDITIVE=0
IS_VALID_TRACK=1
BLACK_FLAG_TIME=0
SIN_HEIGHT=0.015
SIN_LENGTH=0.5
IS_PITLANE=0
VIBRATION_GAIN=0.25
VIBRATION_LENGTH=0.6`;

  const grassBlock = (idx) => `[SURFACE_${idx}]
KEY=GRASS
FRICTION=0.60
DAMPING=0.05
WAV=grass.wav
WAV_PITCH=0
FF_EFFECT=NULL
DIRT_ADDITIVE=0.5
IS_VALID_TRACK=0
BLACK_FLAG_TIME=${offtrackBlackFlag}
SIN_HEIGHT=0.04
SIN_LENGTH=1.2
IS_PITLANE=0
VIBRATION_GAIN=0.15
VIBRATION_LENGTH=1.0`;

  const sandBlock = (idx) => `[SURFACE_${idx}]
KEY=SAND
FRICTION=0.72
DAMPING=0.35
WAV=sand.wav
WAV_PITCH=0
FF_EFFECT=NULL
DIRT_ADDITIVE=0.8
IS_VALID_TRACK=0
BLACK_FLAG_TIME=${offtrackBlackFlag}
SIN_HEIGHT=0.05
SIN_LENGTH=0.8
IS_PITLANE=0
VIBRATION_GAIN=0.2
VIBRATION_LENGTH=0.8`;

  const pitBlock = (idx) => `[SURFACE_${idx}]
KEY=PIT
FRICTION=0.95
DAMPING=0
WAV=
WAV_PITCH=0
FF_EFFECT=NULL
DIRT_ADDITIVE=0
IS_VALID_TRACK=1
BLACK_FLAG_TIME=0
SIN_HEIGHT=0
SIN_LENGTH=0
IS_PITLANE=1
VIBRATION_GAIN=0
VIBRATION_LENGTH=0`;

  const blocks = pitBeforeRoad
    ? [pitBlock(0), roadBlock(1), kerbBlock(2), grassBlock(3), sandBlock(4)]
    : [roadBlock(0), kerbBlock(1), grassBlock(2), sandBlock(3), pitBlock(4)];
  return blocks.join('\n\n') + '\n';
}

function buildValidMapIni({ width = 256, height = 256 } = {}) {
  return `[PARAMETERS]
WIDTH=${width}
HEIGHT=${height}
MARGIN=20
SCALE_FACTOR=1.0
MAX_SIZE=1600
X_OFFSET=208.0
Z_OFFSET=128.0
DRAWING_SIZE=10
`;
}

function buildValidLightingIni() {
  return `[LIGHTING]
SUN_PITCH_ANGLE=45
SUN_HEADING_ANGLE=0
`;
}

function buildValidCamerasIni() {
  return `[HEADER]
VERSION=3
CAMERA_COUNT=2
SET_NAME=TV1

[CAMERA_0]
NAME=CAM_0
POSITION=25.0,6.0,10.0
FORWARD=-0.8,-0.1,0.5
UP=0.0,1.0,0.0
MIN_FOV=15
MAX_FOV=35
IN_POINT=0.0
OUT_POINT=0.5
SHADOW_SPLIT0=1.8
SHADOW_SPLIT1=20
SHADOW_SPLIT2=180
NEAR_PLANE=0.1
FAR_PLANE=5000
MIN_EXPOSURE=0
MAX_EXPOSURE=10000
DOF_FACTOR=10
DOF_RANGE=10000
DOF_FOCUS=0
DOF_MANUAL=0
SPLINE=
SPLINE_ROTATION=0
FOV_GAMMA=0
SPLINE_ANIMATION_LENGTH=15
IS_FIXED=0

[CAMERA_1]
NAME=CAM_1
POSITION=-180.0,8.0,0.0
FORWARD=0.9,-0.1,0.1
UP=0.0,1.0,0.0
MIN_FOV=15
MAX_FOV=35
IN_POINT=0.5
OUT_POINT=1.0
SHADOW_SPLIT0=1.8
SHADOW_SPLIT1=20
SHADOW_SPLIT2=180
NEAR_PLANE=0.1
FAR_PLANE=5000
MIN_EXPOSURE=0
MAX_EXPOSURE=10000
DOF_FACTOR=10
DOF_RANGE=10000
DOF_FOCUS=0
DOF_MANUAL=0
SPLINE=
SPLINE_ROTATION=0
FOV_GAMMA=0
SPLINE_ANIMATION_LENGTH=15
IS_FIXED=0
`;
}

function buildValidUiTrackJson({ trackId = 'test_circuit', name = 'Test Circuit', pitboxes = 4 } = {}) {
  return JSON.stringify(
    {
      name,
      description: `Synthetic AC Track Studio validation fixture (${trackId}).`,
      tags: ['circuit'],
      geotags: ['45.6156', '9.2811'],
      country: 'Italy',
      city: 'Monza',
      length: '503',
      width: '12',
      pitboxes: String(pitboxes),
      run: 'clockwise',
      author: 'AC Track Studio',
      version: '1.0',
      year: 2026,
      url: '',
    },
    null,
    2
  ) + '\n';
}

function buildValidExtConfigIni() {
  return `[INCLUDE]
INCLUDE=common/conditions.ini, common/materials_track.ini

[BASIC]
SUPPORTS_WIND=1

[GRASS_FX]
GRASS_MATERIALS=mat_grass
OCCLUDING_MATERIALS=mat_asphalt, mat_pit
SHAPE_SIZE=1.0
SHAPE_TIDY=0.5
SHAPE_CUT=0.2

[RAIN_FX]
PUDDLES_MATERIALS=mat_asphalt, mat_pit
SOAKING_MATERIALS=mat_asphalt, mat_pit
SMOOTH_MATERIALS=mat_asphalt
ROUGH_MATERIALS=mat_grass

[LIGHT_SERIES_...]
MATERIALS=mat_asphalt
DIRECTION=0,-1,0
COLOR=255,220,180,1.0
SPOT=120
RANGE=40
CONDITION=NIGHT_SMOOTH
`;
}

export function buildValidTrackBundle(opts = {}) {
  const trackId = opts.trackId ?? 'test_circuit';
  const layoutId = opts.layoutId ?? undefined;
  const kn5Version = opts.kn5Version ?? 5;
  const includeCsp = Boolean(opts.includeCsp);
  const includePitLane = opts.includePitLane ?? true;
  const pitboxes = opts.pitboxes ?? 4;

  const kn5Bytes = buildKn5({
    version: kn5Version,
    layout: 'circuit',
    includePitLane,
    pitCount: pitboxes,
    startCount: pitboxes,
    ...(opts.kn5Opts || {}),
  });

  const fastLaneBytes = buildAiSpline({
    version: 7,
    pointCount: 320,
    radiusMeters: 80,
    closed: true,
    sideLeft: 5.5,
    sideRight: 5.5,
    startOffset: [0, 0, 0],
  });

  const mapPng = rasterizeCircleMapPng(256, 256, {
    bgRgba: [0, 0, 0, 0],
    fgRgba: [255, 255, 255, 255],
    cx: 128,
    cy: 128,
    r: 80,
    halfThick: 6,
  });

  const previewPng = rasterizeCircleMapPng(355, 200, {
    bgRgba: [28, 32, 38, 255],
    fgRgba: [240, 244, 248, 255],
    cx: 177,
    cy: 100,
    r: 62,
    halfThick: 5,
  });

  const files = new Map();
  files.set(`${trackId}.kn5`, kn5Bytes);
  files.set('data/surfaces.ini', encodeUtf8(buildValidSurfacesIni()));
  files.set('data/map.ini', encodeUtf8(buildValidMapIni()));
  files.set('data/lighting.ini', encodeUtf8(buildValidLightingIni()));
  files.set('data/cameras.ini', encodeUtf8(buildValidCamerasIni()));
  files.set('map.png', mapPng);
  files.set('ai/fast_lane.ai', fastLaneBytes);

  if (includePitLane) {
    const pitLaneBytes = buildAiSpline({
      version: 7,
      pointCount: 48,
      closed: false,
      sideLeft: 4.0,
      sideRight: 4.0,
      startOffset: [-13, 0, -40],
    });
    files.set('ai/pit_lane.ai', pitLaneBytes);
  }

  files.set('ui/ui_track.json', encodeUtf8(buildValidUiTrackJson({ trackId, pitboxes })));
  files.set('ui/outline.png', mapPng.slice());
  files.set('ui/preview.png', previewPng);

  if (includeCsp) {
    files.set('extension/ext_config.ini', encodeUtf8(buildValidExtConfigIni()));
  }

  return { trackId, layoutId, files };
}

export const INVALID_TRACK_DEFECTS = Object.freeze([
  'OVER_65K_VERTS',
  'DUPLICATE_NODE_NAME',
  'ZERO_NORMAL',
  'INACTIVE_COLLIDER',
  'LEADING_ZERO_PHYSICS',
  'DOUBLE_SIDED_WALL',
  'LOW_POLY_PHYSICS_ROAD',
  'OVERSIZED_BOUNDING_SPHERE',
  'OFFTRACK_BLACK_FLAG_ZERO',
  'SURFACE_PIT_BEFORE_ROAD',
  'AI_POINT0_DESYNC',
  'AI_NARROW_BORDERS',
  'AI_TOO_MANY_POINTS',
  'PITBOX_SPAWN_MISMATCH',
  'VANILLA_WAV_PITCH_EXTENDED',
  'UPPERCASE_TRACK_ID',
  'MAP_DIMENSION_MISMATCH',
  'CAMERA_FACING_DUMMY',
  'AC_CREW_DDS_OVERRIDE',
  'DX10_DDS_TEXTURE',
]);

export function buildInvalidTrackBundle(defect, opts = {}) {
  if (!INVALID_TRACK_DEFECTS.includes(defect)) {
    throw new Error(
      `Unknown invalid track defect "${String(defect)}". Expected one of: ${INVALID_TRACK_DEFECTS.join(', ')}`
    );
  }

  const kn5Override = {};
  switch (defect) {
    case 'OVER_65K_VERTS':
      kn5Override.over65kVerts = true;
      break;
    case 'DUPLICATE_NODE_NAME':
      kn5Override.duplicateNodeNames = true;
      break;
    case 'ZERO_NORMAL':
      kn5Override.zeroNormal = true;
      break;
    case 'INACTIVE_COLLIDER':
      kn5Override.inactiveCollider = true;
      break;
    case 'LEADING_ZERO_PHYSICS':
      kn5Override.leadingZeroRoad = true;
      break;
    case 'DOUBLE_SIDED_WALL':
      kn5Override.doubleSidedWall = true;
      break;
    case 'LOW_POLY_PHYSICS_ROAD':
      kn5Override.lowPolyRoad = true;
      break;
    case 'OVERSIZED_BOUNDING_SPHERE':
      kn5Override.boundingRadiusOverride = 1200.0;
      break;
    case 'AC_CREW_DDS_OVERRIDE':
      kn5Override.includeAcCrewDds = true;
      break;
    case 'DX10_DDS_TEXTURE':
      kn5Override.useDx10Texture = true;
      break;
    default:
      break;
  }

  const bundle = buildValidTrackBundle({
    ...opts,
    kn5Opts: { ...(opts.kn5Opts || {}), ...kn5Override },
  });

  switch (defect) {
    case 'OFFTRACK_BLACK_FLAG_ZERO':
      bundle.files.set(
        'data/surfaces.ini',
        encodeUtf8(buildValidSurfacesIni({ offtrackBlackFlag: 0 }))
      );
      break;
    case 'SURFACE_PIT_BEFORE_ROAD':
      bundle.files.set(
        'data/surfaces.ini',
        encodeUtf8(buildValidSurfacesIni({ pitBeforeRoad: true }))
      );
      break;
    case 'AI_POINT0_DESYNC':
      bundle.files.set(
        'ai/fast_lane.ai',
        buildAiSpline({
          version: 7,
          pointCount: 320,
          radiusMeters: 80,
          closed: true,
          sideLeft: 5.5,
          sideRight: 5.5,
          startOffset: [50, 0, 0],
        })
      );
      break;
    case 'AI_NARROW_BORDERS':
      bundle.files.set(
        'ai/fast_lane.ai',
        buildAiSpline({
          version: 7,
          pointCount: 320,
          radiusMeters: 80,
          closed: true,
          sideLeft: 0.5,
          sideRight: 0.8,
          startOffset: [0, 0, 0],
        })
      );
      break;
    case 'AI_TOO_MANY_POINTS':
      bundle.files.set(
        'ai/fast_lane.ai',
        buildAiSpline({
          version: 7,
          pointCount: 16000,
          radiusMeters: 80,
          closed: true,
          sideLeft: 5.5,
          sideRight: 5.5,
          startOffset: [0, 0, 0],
        })
      );
      break;
    case 'PITBOX_SPAWN_MISMATCH':
      bundle.files.set(
        'ui/ui_track.json',
        encodeUtf8(buildValidUiTrackJson({ trackId: bundle.trackId, pitboxes: 24 }))
      );
      break;
    case 'VANILLA_WAV_PITCH_EXTENDED':
      bundle.files.set(
        'data/surfaces.ini',
        encodeUtf8(buildValidSurfacesIni({ roadWavPitch: 'extended-0' }))
      );
      break;
    case 'UPPERCASE_TRACK_ID':
      bundle.trackId = 'My_Bad Track!';
      break;
    case 'MAP_DIMENSION_MISMATCH':
      bundle.files.set(
        'data/map.ini',
        encodeUtf8(buildValidMapIni({ width: 512, height: 512 }))
      );
      break;
    case 'CAMERA_FACING_DUMMY':
      bundle.files.set(
        'data/camera_facing.ini',
        encodeUtf8(`[CAMERA_FACING_0]
SURFACE=AC_PIT_0
ELEMENTS=120
SIZE=0.6,1.7
TEXTURE=content/tracks/${bundle.trackId}/crowd.png
`)
      );
      break;
    default:
      break;
  }

  return bundle;
}

export function buildValidTrackZip(opts = {}) {
  const bundle = opts.bundle ?? buildValidTrackBundle(opts);
  const trackId = bundle.trackId;
  const nestedBug = Boolean(opts.nestedBug);
  const encrypted = Boolean(opts.encrypted);
  const encryptedVariant = opts.encryptedVariant ?? 'magic';
  const includeRootFolder = opts.includeRootFolder ?? true;
  const contentTracksPrefix = Boolean(opts.contentTracksPrefix);
  const windowsBackslashes = Boolean(opts.windowsBackslashes);
  const compression = opts.compression ?? 'deflate';

  let prefix = '';
  if (nestedBug) {
    prefix = `${trackId}/${trackId}/`;
  } else if (contentTracksPrefix) {
    prefix = `content/tracks/${trackId}/`;
  } else if (includeRootFolder) {
    prefix = `${trackId}/`;
  }

  const zipEntries = new Map();
  for (const [relPath, data] of bundle.files.entries()) {
    let payload = data;
    if (encrypted && relPath === `${trackId}.kn5`) {
      payload = buildKn5Enc({ variant: encryptedVariant });
    }
    let fullPath = `${prefix}${relPath}`;
    if (windowsBackslashes) {
      fullPath = fullPath.replaceAll('/', '\\');
    }
    zipEntries.set(fullPath, payload);
  }

  return buildZip(zipEntries, { compression });
}

export function buildMultiLayoutTrackZip(opts = {}) {
  const trackId = opts.trackId ?? 'multi_circuit';
  const layouts = opts.layouts ?? ['gp', 'short'];
  const includeStrayRootUi = Boolean(opts.includeStrayRootUi);
  const compression = opts.compression ?? 'deflate';

  const entries = new Map();

  // Shared base geometry KN5 without layout-specific spawns
  const baseKn5 = buildKn5({
    version: 5,
    layout: 'circuit',
    includeRoad: true,
    includeSpawns: false,
    includePitLane: true,
  });
  entries.set(`${trackId}/${trackId}.kn5`, baseKn5);

  const mapPng = rasterizeCircleMapPng(256, 256, {
    bgRgba: [0, 0, 0, 0],
    fgRgba: [255, 255, 255, 255],
    cx: 128,
    cy: 128,
    r: 80,
    halfThick: 6,
  });
  const previewPng = rasterizeCircleMapPng(355, 200, {
    bgRgba: [24, 28, 34, 255],
    fgRgba: [235, 240, 245, 255],
    cx: 177,
    cy: 100,
    r: 60,
    halfThick: 5,
  });

  for (const layout of layouts) {
    const layoutObjectsKn5 = buildKn5({
      version: 5,
      layout: 'minimal',
      includeRoad: false,
      includeSpawns: true,
      pitCount: 4,
      startCount: 4,
    });
    const objectsFile = `layout_${layout}_objects.kn5`;
    entries.set(`${trackId}/${objectsFile}`, layoutObjectsKn5);

    const modelsIni = `[MODEL_0]
FILE=${trackId}.kn5
POSITION=0,0,0
ROTATION=0,0,0

[MODEL_1]
FILE=${objectsFile}
POSITION=0,0,0
ROTATION=0,0,0
`;
    entries.set(`${trackId}/models_${layout}.ini`, encodeUtf8(modelsIni));
    entries.set(`${trackId}/${layout}/map.png`, mapPng.slice());
    entries.set(`${trackId}/${layout}/data/surfaces.ini`, encodeUtf8(buildValidSurfacesIni()));
    entries.set(`${trackId}/${layout}/data/map.ini`, encodeUtf8(buildValidMapIni()));
    entries.set(`${trackId}/${layout}/data/lighting.ini`, encodeUtf8(buildValidLightingIni()));
    entries.set(`${trackId}/${layout}/data/cameras.ini`, encodeUtf8(buildValidCamerasIni()));
    entries.set(
      `${trackId}/${layout}/ai/fast_lane.ai`,
      buildAiSpline({ version: 7, pointCount: 320, radiusMeters: 80, closed: true, sideLeft: 5.5, sideRight: 5.5 })
    );
    entries.set(
      `${trackId}/${layout}/ai/pit_lane.ai`,
      buildAiSpline({ version: 7, pointCount: 48, closed: false, sideLeft: 4.0, sideRight: 4.0, startOffset: [-13, 0, -40] })
    );
    entries.set(
      `${trackId}/ui/${layout}/ui_track.json`,
      encodeUtf8(
        buildValidUiTrackJson({
          trackId,
          name: `${trackId} (${layout.toUpperCase()})`,
          pitboxes: 4,
        })
      )
    );
    entries.set(`${trackId}/ui/${layout}/outline.png`, mapPng.slice());
    entries.set(`${trackId}/ui/${layout}/preview.png`, previewPng.slice());
  }

  if (includeStrayRootUi) {
    entries.set(
      `${trackId}/ui/ui_track.json`,
      encodeUtf8(buildValidUiTrackJson({ trackId, name: 'Stray Root UI', pitboxes: 4 }))
    );
  }

  return buildZip(entries, { compression });
}

/* ============================================================================
 * 17. Native .actrack.json Project Builder
 * ========================================================================== */

export function buildActrackJson(opts = {}) {
  const trackId = opts.trackId ?? 'studio_circuit';
  const name = opts.name ?? 'Studio Circuit';
  const closed = opts.closed ?? true;
  const includePitLane = opts.includePitLane ?? true;
  const nodeCount = opts.nodeCount ?? 8;

  const nodes = [];
  const radius = 80;
  for (let i = 0; i < nodeCount; i++) {
    if (closed) {
      const theta = (i / nodeCount) * Math.PI * 2;
      nodes.push({
        id: `n${i}`,
        x: Number((-radius + radius * Math.cos(theta)).toFixed(3)),
        y: Number((Math.sin(theta * 2) * 3.0).toFixed(3)),
        z: Number((radius * Math.sin(theta)).toFixed(3)),
        width: 12,
        bankingDeg: i % 2 === 1 ? 4.0 : 0.0,
      });
    } else {
      nodes.push({
        id: `n${i}`,
        x: Number((Math.sin(i * 0.7) * 25.0).toFixed(3)),
        y: Number((i * 8.0).toFixed(3)),
        z: Number((i * 55.0).toFixed(3)),
        width: 9,
        bankingDeg: 2.0,
      });
    }
  }

  const project = {
    format: 'actrack',
    schemaVersion: 1,
    trackId,
    meta: {
      name,
      description: 'Deterministic AC Track Studio synthetic project.',
      country: 'Italy',
      city: 'Monza',
      author: 'AC Track Studio',
      version: '1.0',
      year: 2026,
      tags: closed ? ['circuit'] : ['a2b', 'hillclimb'],
      pitboxes: 6,
      run: closed ? 'clockwise' : 'point-to-point',
    },
    spline: {
      closed,
      nodes,
      kerbs: [
        { startT: 0.1, endT: 0.25, side: 'left', width: 1.2 },
        { startT: 0.55, endT: 0.7, side: 'right', width: 1.2 },
      ],
      walls: [
        { startT: 0.0, endT: 1.0, side: 'left', offset: 8.0, height: 1.5 },
        { startT: 0.0, endT: 1.0, side: 'right', offset: 8.0, height: 1.5 },
      ],
    },
    pitLane: includePitLane
      ? {
          enabled: true,
          entryT: 0.88,
          exitT: 0.12,
          offsetMeters: -13.0,
          width: 8.0,
          pitStallCount: 6,
        }
      : {
          enabled: false,
          entryT: 0.88,
          exitT: 0.12,
          offsetMeters: -13.0,
          width: 8.0,
          pitStallCount: 0,
        },
  };

  return encodeUtf8(JSON.stringify(project, null, 2) + '\n');
}

/* ============================================================================
 * 18. glTF 2.0 Binary (.glb) Inspector & Minimal Test GLB Builder
 * ========================================================================== */

function inspectEmbeddedImageBytes(imgBytes, source, mimeType) {
  const isPng =
    imgBytes.byteLength >= 8 &&
    PNG_SIG.every((b, idx) => imgBytes[idx] === b);
  const isDds =
    imgBytes.byteLength >= 4 &&
    imgBytes[0] === 0x44 &&
    imgBytes[1] === 0x44 &&
    imgBytes[2] === 0x53 &&
    imgBytes[3] === 0x20;
  const pngInfo = isPng ? inspectPng(imgBytes) : null;
  return {
    source,
    mimeType: mimeType ?? null,
    byteLength: imgBytes.byteLength,
    isPng,
    isDds,
    pngValid: pngInfo ? pngInfo.valid : false,
    width: pngInfo ? pngInfo.width : null,
    height: pngInfo ? pngInfo.height : null,
  };
}

export function inspectGlb(bytes) {
  const fail = (error, partial = {}) => ({
    valid: false,
    magic: partial.magic ?? 0,
    magicString: partial.magicString ?? '',
    version: partial.version ?? 0,
    length: partial.length ?? 0,
    aligned4: partial.aligned4 ?? false,
    exactLength: partial.exactLength ?? false,
    jsonChunkLength: partial.jsonChunkLength ?? 0,
    jsonChunkType: partial.jsonChunkType ?? 0,
    gltfJson: partial.gltfJson ?? null,
    hasBinChunk: partial.hasBinChunk ?? false,
    binChunkLength: partial.binChunkLength ?? 0,
    binByteLength: partial.binByteLength ?? 0,
    binData: partial.binData ?? null,
    images: partial.images ?? [],
    error,
  });

  let u8;
  try {
    u8 = toU8(bytes);
  } catch (err) {
    return fail(err.message);
  }

  if (u8.byteLength < 20) {
    return fail(`GLB too short (${u8.byteLength} < 20 bytes)`);
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = dv.getUint32(0, true);
  const magicString = DEC.decode(u8.subarray(0, 4));
  const version = dv.getUint32(4, true);
  const length = dv.getUint32(8, true);
  const aligned4 = length % 4 === 0 && u8.byteLength % 4 === 0;
  const exactLength = length === u8.byteLength;

  if (magic !== 0x46546c67) {
    return fail(`Invalid GLB magic 0x${magic.toString(16)} ("${magicString}")`, {
      magic,
      magicString,
      version,
      length,
      aligned4,
      exactLength,
    });
  }
  if (version !== 2) {
    return fail(`Unsupported GLB version ${version} (expected 2)`, {
      magic,
      magicString,
      version,
      length,
      aligned4,
      exactLength,
    });
  }
  if (!exactLength || !aligned4) {
    return fail(
      `GLB length mismatch or unaligned (header=${length}, actual=${u8.byteLength})`,
      { magic, magicString, version, length, aligned4, exactLength }
    );
  }

  const jsonChunkLength = dv.getUint32(12, true);
  const jsonChunkType = dv.getUint32(16, true);
  if (jsonChunkType !== 0x4e4f534a) {
    return fail(`First GLB chunk is not JSON (0x${jsonChunkType.toString(16)})`, {
      magic,
      magicString,
      version,
      length,
      aligned4,
      exactLength,
      jsonChunkLength,
      jsonChunkType,
    });
  }
  if (jsonChunkLength % 4 !== 0 || 20 + jsonChunkLength > u8.byteLength) {
    return fail(`Invalid JSON chunk length ${jsonChunkLength}`, {
      magic,
      magicString,
      version,
      length,
      aligned4,
      exactLength,
      jsonChunkLength,
      jsonChunkType,
    });
  }

  let gltfJson;
  try {
    const jsonText = DEC.decode(u8.subarray(20, 20 + jsonChunkLength));
    gltfJson = JSON.parse(jsonText);
  } catch (err) {
    return fail(`Failed to parse GLB JSON chunk: ${err.message}`, {
      magic,
      magicString,
      version,
      length,
      aligned4,
      exactLength,
      jsonChunkLength,
      jsonChunkType,
    });
  }

  if (!gltfJson || typeof gltfJson !== 'object' || Array.isArray(gltfJson)) {
    return fail('GLB JSON chunk must be a JSON object', {
      magic,
      magicString,
      version,
      length,
      aligned4,
      exactLength,
      jsonChunkLength,
      jsonChunkType,
    });
  }

  let hasBinChunk = false;
  let binChunkLength = 0;
  let binData = null;
  const binOffset = 20 + jsonChunkLength;

  if (binOffset < u8.byteLength) {
    if (binOffset + 8 > u8.byteLength) {
      return fail('Truncated GLB BIN chunk header', {
        magic,
        magicString,
        version,
        length,
        aligned4,
        exactLength,
        jsonChunkLength,
        jsonChunkType,
        gltfJson,
      });
    }
    binChunkLength = dv.getUint32(binOffset, true);
    const binChunkType = dv.getUint32(binOffset + 4, true);
    if (binChunkType !== 0x004e4942) {
      return fail(`Second GLB chunk is not BIN (0x${binChunkType.toString(16)})`, {
        magic,
        magicString,
        version,
        length,
        aligned4,
        exactLength,
        jsonChunkLength,
        jsonChunkType,
        gltfJson,
      });
    }
    if (binChunkLength % 4 !== 0 || binOffset + 8 + binChunkLength !== u8.byteLength) {
      return fail(
        `GLB BIN chunk length ${binChunkLength} unaligned or does not reach exact EOF`,
        {
          magic,
          magicString,
          version,
          length,
          aligned4,
          exactLength,
          jsonChunkLength,
          jsonChunkType,
          gltfJson,
        }
      );
    }
    hasBinChunk = true;
    binData = u8.subarray(binOffset + 8, binOffset + 8 + binChunkLength);
  }

  const images = [];
  if (Array.isArray(gltfJson.images)) {
    const bufferViews = Array.isArray(gltfJson.bufferViews) ? gltfJson.bufferViews : [];
    for (let i = 0; i < gltfJson.images.length; i++) {
      const img = gltfJson.images[i];
      if (!img || typeof img !== 'object') continue;
      if (
        typeof img.bufferView === 'number' &&
        Number.isInteger(img.bufferView) &&
        img.bufferView >= 0 &&
        binData
      ) {
        const bv = bufferViews[img.bufferView];
        if (bv && typeof bv === 'object') {
          const start = bv.byteOffset === undefined ? 0 : bv.byteOffset;
          const byteLen = bv.byteLength;
          if (
            typeof start === 'number' &&
            typeof byteLen === 'number' &&
            Number.isInteger(start) &&
            Number.isInteger(byteLen) &&
            start >= 0 &&
            byteLen >= 0 &&
            start + byteLen <= binData.byteLength
          ) {
            images.push(
              inspectEmbeddedImageBytes(
                binData.subarray(start, start + byteLen),
                `bufferView:${img.bufferView}`,
                typeof img.mimeType === 'string' ? img.mimeType : null
              )
            );
          }
        }
      } else if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
        const match = /^data:([^;]+);base64,(.+)$/.exec(img.uri);
        if (match) {
          const decoded = toU8(Buffer.from(match[2], 'base64'));
          images.push(inspectEmbeddedImageBytes(decoded, 'dataUri', match[1]));
        }
      }
    }
  }

  const assetVersion =
    gltfJson.asset && typeof gltfJson.asset === 'object' ? gltfJson.asset.version : undefined;
  const valid = assetVersion === '2.0';
  return {
    valid,
    magic,
    magicString,
    version,
    length,
    aligned4,
    exactLength,
    jsonChunkLength,
    jsonChunkType,
    gltfJson,
    hasBinChunk,
    binChunkLength,
    binByteLength: binChunkLength,
    binData,
    images,
    ...(valid
      ? {}
      : {
          error: `Expected glTF asset.version="2.0", got ${
            assetVersion === undefined ? 'undefined' : JSON.stringify(assetVersion)
          }`,
        }),
  };
}

export function buildMinimalGlb() {
  const pngBytes = buildPng({ width: 4, height: 4 });
  const binPad = (4 - (pngBytes.byteLength % 4)) % 4;
  const binChunkLen = pngBytes.byteLength + binPad;

  const gltf = {
    asset: { version: '2.0', generator: 'ac-e2e-fixtures' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'ROOT' }],
    buffers: [{ byteLength: pngBytes.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pngBytes.byteLength }],
    images: [{ bufferView: 0, mimeType: 'image/png' }],
  };

  const jsonRaw = encodeUtf8(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonChunkLen = jsonRaw.byteLength + jsonPad;

  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const w = new BinaryWriter(totalLen);
  w.writeUint32LE(0x46546c67); // "glTF"
  w.writeUint32LE(2);
  w.writeUint32LE(totalLen);

  // JSON chunk
  w.writeUint32LE(jsonChunkLen);
  w.writeUint32LE(0x4e4f534a); // "JSON"
  w.writeBytes(jsonRaw);
  for (let i = 0; i < jsonPad; i++) w.writeUint8(0x20);

  // BIN chunk
  w.writeUint32LE(binChunkLen);
  w.writeUint32LE(0x004e4942); // "BIN\0"
  w.writeBytes(pngBytes);
  for (let i = 0; i < binPad; i++) w.writeUint8(0x00);

  return w.toUint8Array();
}
