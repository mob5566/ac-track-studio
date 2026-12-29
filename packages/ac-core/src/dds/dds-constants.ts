export const DDS_MAGIC = 0x20534444; // "DDS "
export const DDS_HEADER_SIZE = 124;
export const DDS_PIXELFORMAT_SIZE = 32;
export const DDS_TOTAL_HEADER_SIZE = 128;
export const DDS_DX10_HEADER_SIZE = 20;

export function makeFourCC(code: string): number {
  return (
    (code.charCodeAt(0) & 0xff) |
    ((code.charCodeAt(1) & 0xff) << 8) |
    ((code.charCodeAt(2) & 0xff) << 16) |
    ((code.charCodeAt(3) & 0xff) << 24)
  ) >>> 0;
}

export function fourCCToString(value: number): string {
  if (value === 0) {
    return '';
  }
  return String.fromCharCode(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  );
}

export const FOURCC_DXT1 = makeFourCC('DXT1');
export const FOURCC_DXT3 = makeFourCC('DXT3');
export const FOURCC_DXT5 = makeFourCC('DXT5');
export const FOURCC_DX10 = makeFourCC('DX10');

// DDS_HEADER dwFlags
export const DDSD_CAPS = 0x1;
export const DDSD_HEIGHT = 0x2;
export const DDSD_WIDTH = 0x4;
export const DDSD_PITCH = 0x8;
export const DDSD_PIXELFORMAT = 0x1000;
export const DDSD_MIPMAPCOUNT = 0x20000;
export const DDSD_LINEARSIZE = 0x80000;

// DDS_PIXELFORMAT dwFlags
export const DDPF_ALPHAPIXELS = 0x1;
export const DDPF_FOURCC = 0x4;
export const DDPF_RGB = 0x40;
export const DDPF_LUMINANCE = 0x20000;

// DDS_HEADER dwCaps
export const DDSCAPS_COMPLEX = 0x8;
export const DDSCAPS_TEXTURE = 0x1000;
export const DDSCAPS_MIPMAP = 0x400000;
