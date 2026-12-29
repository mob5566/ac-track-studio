import { describe, expect, it } from 'vitest';
import { zlibSync } from 'fflate';
import {
  DDS_HEADER_SIZE,
  DDS_MAGIC,
  DDS_TOTAL_HEADER_SIZE,
  FOURCC_DX10,
  FOURCC_DXT3,
  decodeDds,
  decodePng,
  encodeDds,
  encodePng,
  inspectDdsHeader,
  inspectPngDimensions,
  type RgbaImage,
} from '../src/index.js';

function makeGradientImage(w: number, h: number, withAlpha = true): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      data[idx] = Math.round((x / Math.max(1, w - 1)) * 255);
      data[idx + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
      data[idx + 2] = Math.round(((x + y) / Math.max(1, w + h - 2)) * 255);
      data[idx + 3] = withAlpha ? Math.round((x / Math.max(1, w - 1)) * 255) : 255;
    }
  }
  return { width: w, height: h, data };
}

function buildSyntheticPng(
  width: number,
  height: number,
  colorType: number,
  rawRows: Uint8Array,
  extraChunks?: { type: string; data: Uint8Array }[]
): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b: Uint8Array, s: number, l: number): number => {
    let c = 0xffffffff;
    for (let i = s; i < s + l; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const buf = new Uint8Array(12 + data.byteLength);
    const v = new DataView(buf.buffer);
    v.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
    buf.set(data, 8);
    v.setUint32(8 + data.byteLength, crc32(buf, 4, 4 + data.byteLength), false);
    return buf;
  };

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = colorType;

  const chunks = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    ...(extraChunks ?? []).map((c) => chunk(c.type, c.data)),
    chunk('IDAT', zlibSync(rawRows)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

describe('DX9 DDS & pure-TS PNG codecs', () => {
  it('encodes strict DX9 DDS (RGBA bit-exact, DXT1, DXT5) with full mipmaps and NO DX10 header', () => {
    const img = makeGradientImage(16, 16, true);

    // 1. RGBA bit-exact round-trip
    const rgbaDds = encodeDds(img, { format: 'RGBA', mipmaps: true });
    const rgbaInfo = inspectDdsHeader(rgbaDds);
    expect(rgbaInfo.isDx10).toBe(false);
    expect(rgbaInfo.fourCC).not.toBe('DX10');
    expect(rgbaInfo.mipCount).toBe(Math.floor(Math.log2(16)) + 1); // 5 mips: 16,8,4,2,1
    const decRgba = decodeDds(rgbaDds);
    expect(decRgba.width).toBe(16);
    expect(decRgba.height).toBe(16);
    expect(decRgba.mipCount).toBe(5);
    expect(decRgba.isDx10).toBe(false);
    expect(Array.from(decRgba.data)).toEqual(Array.from(img.data));

    // 2. DXT5 smooth color + alpha round-trip
    const dxt5Bytes = encodeDds(img, { format: 'DXT5', mipmaps: true });
    const dxt5Info = inspectDdsHeader(dxt5Bytes);
    expect(dxt5Info.format).toBe('DXT5');
    expect(dxt5Info.isDx10).toBe(false);
    expect(dxt5Info.mipCount).toBe(5);
    const decDxt5 = decodeDds(dxt5Bytes);
    expect(decDxt5.format).toBe('DXT5');
    let sqErrSum = 0;
    let maxAlphaErr = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      const dr = decDxt5.data[i]! - img.data[i]!;
      const dg = decDxt5.data[i + 1]! - img.data[i + 1]!;
      const db = decDxt5.data[i + 2]! - img.data[i + 2]!;
      sqErrSum += dr * dr + dg * dg + db * db;
      maxAlphaErr = Math.max(maxAlphaErr, Math.abs(decDxt5.data[i + 3]! - img.data[i + 3]!));
    }
    const rmse = Math.sqrt(sqErrSum / ((img.data.length / 4) * 3));
    const psnr = 20 * Math.log10(255 / Math.max(1e-6, rmse));
    expect(psnr).toBeGreaterThan(26);
    expect(maxAlphaErr).toBeLessThanOrEqual(8);

    // Verify PCA endpoint selection achieves tight per-channel accuracy on negatively-correlated R/G gradients
    const antiCorrData = new Uint8ClampedArray(16 * 16 * 4);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const idx = (y * 16 + x) * 4;
        const t = x / 15;
        antiCorrData[idx] = Math.round(t * 255);
        antiCorrData[idx + 1] = Math.round((1 - t) * 255);
        antiCorrData[idx + 2] = Math.round(64 + t * 128);
        antiCorrData[idx + 3] = 255;
      }
    }
    const decAntiCorr = decodeDds(
      encodeDds({ width: 16, height: 16, data: antiCorrData }, { format: 'DXT5', mipmaps: true })
    );
    let maxAntiErr = 0;
    for (let i = 0; i < antiCorrData.length; i += 4) {
      maxAntiErr = Math.max(
        maxAntiErr,
        Math.abs(decAntiCorr.data[i]! - antiCorrData[i]!),
        Math.abs(decAntiCorr.data[i + 1]! - antiCorrData[i + 1]!),
        Math.abs(decAntiCorr.data[i + 2]! - antiCorrData[i + 2]!)
      );
    }
    expect(maxAntiErr).toBeLessThanOrEqual(12);

    // 3. DXT1 opaque + punch-through alpha
    const dxt1Img = makeGradientImage(16, 8, false);
    dxt1Img.data[3] = 0; // transparent corner texel
    const dxt1Bytes = encodeDds(dxt1Img, { format: 'DXT1', mipmaps: true });
    const dxt1Info = inspectDdsHeader(dxt1Bytes);
    expect(dxt1Info.format).toBe('DXT1');
    expect(dxt1Info.mipCount).toBe(5); // driven by longer edge 16
    const decDxt1 = decodeDds(dxt1Bytes);
    expect(decDxt1.data[3]).toBe(0);
    expect(decDxt1.data[7]).toBe(255);
  });

  it('decodes synthetic DXT3 and DX10-wrapped BC3 DDS (flagging isDx10=true) and handles non-POT dims', () => {
    // Non-POT 13x9 round-trip
    const npot = makeGradientImage(13, 9, true);
    const npotDds = encodeDds(npot, { format: 'DXT5', mipmaps: true });
    const decNpot = decodeDds(npotDds);
    expect(decNpot.width).toBe(13);
    expect(decNpot.height).toBe(9);
    expect(decNpot.data.length).toBe(13 * 9 * 4);

    // Synthetic 4x4 DXT3 buffer
    const dxt3 = new Uint8Array(DDS_TOTAL_HEADER_SIZE + 16);
    const v3 = new DataView(dxt3.buffer);
    v3.setUint32(0, DDS_MAGIC, true);
    v3.setUint32(4, DDS_HEADER_SIZE, true);
    v3.setUint32(8, 0x81007, true);
    v3.setUint32(12, 4, true);
    v3.setUint32(16, 4, true);
    v3.setUint32(20, 16, true);
    v3.setUint32(28, 1, true);
    v3.setUint32(76, 32, true);
    v3.setUint32(80, 0x4, true);
    v3.setUint32(84, FOURCC_DXT3, true);
    v3.setUint32(108, 0x1000, true);
    // Explicit alpha = 0x88 (0x8 -> 0x88 = 136) for all 16 pixels
    dxt3.fill(0x88, 128, 136);
    // Solid red RGB565 (0xF800)
    v3.setUint16(136, 0xf800, true);
    v3.setUint16(138, 0x0000, true);
    v3.setUint32(140, 0x00000000, true);

    const decDxt3 = decodeDds(dxt3);
    expect(decDxt3.format).toBe('DXT3');
    expect(decDxt3.isDx10).toBe(false);
    expect(decDxt3.data[0]).toBe(255);
    expect(decDxt3.data[1]).toBe(0);
    expect(decDxt3.data[3]).toBe(136);

    // Synthetic DX10-wrapped BC3 (DXGI 77)
    const dx9Dxt5 = encodeDds(makeGradientImage(8, 8, true), { format: 'DXT5', mipmaps: false });
    const dx10Dds = new Uint8Array(DDS_TOTAL_HEADER_SIZE + 20 + (dx9Dxt5.byteLength - DDS_TOTAL_HEADER_SIZE));
    dx10Dds.set(dx9Dxt5.subarray(0, DDS_TOTAL_HEADER_SIZE), 0);
    const v10 = new DataView(dx10Dds.buffer);
    v10.setUint32(84, FOURCC_DX10, true);
    v10.setUint32(128, 77, true); // DXGI_FORMAT_BC3_UNORM
    v10.setUint32(132, 3, true);  // D3D10_RESOURCE_DIMENSION_TEXTURE2D
    v10.setUint32(140, 1, true);  // arraySize = 1
    dx10Dds.set(dx9Dxt5.subarray(DDS_TOTAL_HEADER_SIZE), 148);

    const info10 = inspectDdsHeader(dx10Dds);
    expect(info10.isDx10).toBe(true);
    expect(info10.dxgiFormat).toBe(77);
    const dec10 = decodeDds(dx10Dds);
    expect(dec10.isDx10).toBe(true);
    expect(dec10.format).toBe('DXT5');
    expect(dec10.width).toBe(8);
  });

  it('round-trips pure-TS PNG bit-exact and decodes RGB, Gray, Indexed+tRNS, and all 5 scanline filters', () => {
    const img = makeGradientImage(17, 11, true);
    const png = encodePng(img);
    const dims = inspectPngDimensions(png);
    expect(dims.width).toBe(17);
    expect(dims.height).toBe(11);
    expect(dims.colorType).toBe(6);

    const decoded = decodePng(png);
    expect(decoded.width).toBe(17);
    expect(decoded.height).toBe(11);
    expect(Array.from(decoded.data)).toEqual(Array.from(img.data));

    // Corrupt CRC byte should throw cleanly
    const corrupt = new Uint8Array(png);
    corrupt[20] = (corrupt[20]! ^ 0xff) & 0xff;
    expect(() => decodePng(corrupt)).toThrow(/CRC-32/);

    // Synthetic RGB (colorType 2) with all 5 filter types (0,1,2,3,4) on 5 rows x 2 cols
    const rgbRaw = new Uint8Array([
      0, 10, 20, 30, 40, 50, 60, // row 0: None
      1, 10, 20, 30, 30, 30, 30, // row 1: Sub -> [10,20,30], [40,50,60]
      2, 0, 0, 0, 0, 0, 0,       // row 2: Up  -> [10,20,30], [40,50,60]
      3, 5, 10, 15, 15, 15, 15,  // row 3: Avg -> [10,20,30], [40,50,60]
      4, 0, 0, 0, 0, 0, 0,       // row 4: Paeth -> [10,20,30], [40,50,60]
    ]);
    const rgbPng = buildSyntheticPng(2, 5, 2, rgbRaw);
    const decRgb = decodePng(rgbPng);
    for (let y = 0; y < 5; y++) {
      expect(Array.from(decRgb.data.subarray(y * 8, y * 8 + 8))).toEqual([
        10, 20, 30, 255, 40, 50, 60, 255,
      ]);
    }

    // Synthetic Indexed (colorType 3) with PLTE + tRNS
    const idxPng = buildSyntheticPng(
      2,
      1,
      3,
      new Uint8Array([0, 0, 1]),
      [
        { type: 'PLTE', data: new Uint8Array([255, 0, 0, 0, 255, 0]) },
        { type: 'tRNS', data: new Uint8Array([128, 255]) },
      ]
    );
    const decIdx = decodePng(idxPng);
    expect(Array.from(decIdx.data)).toEqual([255, 0, 0, 128, 0, 255, 0, 255]);

    // Synthetic Grayscale (colorType 0)
    const grayPng = buildSyntheticPng(2, 1, 0, new Uint8Array([0, 42, 200]));
    const decGray = decodePng(grayPng);
    expect(Array.from(decGray.data)).toEqual([42, 42, 42, 255, 200, 200, 200, 255]);
  });
});
