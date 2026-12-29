export type DdsFormat = 'DXT1' | 'DXT3' | 'DXT5' | 'RGBA' | 'BGRA';
export type DdsEncodeFormat = 'DXT1' | 'DXT5' | 'RGBA';

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // length = width * height * 4 (RGBA)
  format?: DdsFormat | 'PNG';
  mipCount?: number;
  isDx10?: boolean;
}

export interface DecodedDdsImage extends RgbaImage {
  format: DdsFormat;
  mipCount: number;
  isDx10: boolean;
}

export interface DdsHeaderInfo {
  width: number;
  height: number;
  mipCount: number;
  fourCC: string;
  format: DdsFormat | 'DX10' | 'UNKNOWN';
  isDx10: boolean;
  dxgiFormat?: number;
  rgbBitCount: number;
  hasMipmapsFlag: boolean;
}

export interface DdsEncodeOptions {
  format?: DdsEncodeFormat; // default: 'DXT5'
  mipmaps?: boolean;        // default: true
}
