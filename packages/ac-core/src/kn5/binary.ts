import { strFromU8, strToU8 } from 'fflate';

export class BinaryCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinaryCodecError';
  }
}

export class BinaryReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get offset(): number {
    return this.pos;
  }

  set offset(value: number) {
    if (value < 0 || value > this.bytes.byteLength) {
      throw new BinaryCodecError(`Seek offset ${value} out of bounds [0, ${this.bytes.byteLength}]`);
    }
    this.pos = value;
  }

  get length(): number {
    return this.bytes.byteLength;
  }

  get remaining(): number {
    return this.bytes.byteLength - this.pos;
  }

  private ensure(size: number): void {
    if (size < 0 || this.pos + size > this.bytes.byteLength) {
      throw new BinaryCodecError(
        `Unexpected EOF at offset ${this.pos}: needed ${size} bytes, only ${this.remaining} remaining`
      );
    }
  }

  readU8(): number {
    this.ensure(1);
    const val = this.view.getUint8(this.pos);
    this.pos += 1;
    return val;
  }

  readBool(): boolean {
    return this.readU8() !== 0;
  }

  readU16(): number {
    this.ensure(2);
    const val = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return val;
  }

  readI32(): number {
    this.ensure(4);
    const val = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return val;
  }

  readU32(): number {
    this.ensure(4);
    const val = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return val;
  }

  peekU32(relativeOffset = 0): number | null {
    const at = this.pos + relativeOffset;
    if (at < 0 || at + 4 > this.bytes.byteLength) {
      return null;
    }
    return this.view.getUint32(at, true);
  }

  readF32(): number {
    this.ensure(4);
    const val = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return val;
  }

  readBytes(count: number): Uint8Array {
    this.ensure(count);
    const slice = this.bytes.slice(this.pos, this.pos + count);
    this.pos += count;
    return slice;
  }

  readBytesView(count: number): Uint8Array {
    this.ensure(count);
    const view = this.bytes.subarray(this.pos, this.pos + count);
    this.pos += count;
    return view;
  }

  readAscii(count: number): string {
    const view = this.readBytesView(count);
    let out = '';
    for (let i = 0; i < view.length; i++) {
      out += String.fromCharCode(view[i]!);
    }
    return out;
  }

  readString(): string {
    const byteLength = this.readI32();
    if (byteLength < 0 || byteLength > this.remaining) {
      throw new BinaryCodecError(
        `Invalid length-prefixed string length ${byteLength} at offset ${this.pos - 4} (remaining: ${this.remaining})`
      );
    }
    if (byteLength === 0) {
      return '';
    }
    const view = this.readBytesView(byteLength);
    return strFromU8(view);
  }

  readF32Array(count: number): Float32Array {
    this.ensure(count * 4);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = this.view.getFloat32(this.pos, true);
      this.pos += 4;
    }
    return out;
  }

  readU16Array(count: number): Uint16Array {
    this.ensure(count * 2);
    const out = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = this.view.getUint16(this.pos, true);
      this.pos += 2;
    }
    return out;
  }
}

export class BinaryWriter {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(initialCapacity = 65536) {
    const cap = Math.max(256, initialCapacity);
    this.buf = new Uint8Array(cap);
    this.view = new DataView(this.buf.buffer);
  }

  get length(): number {
    return this.pos;
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.buf.byteLength) {
      return;
    }
    let nextCap = this.buf.byteLength;
    while (nextCap < needed) {
      nextCap *= 2;
    }
    const nextBuf = new Uint8Array(nextCap);
    nextBuf.set(this.buf.subarray(0, this.pos), 0);
    this.buf = nextBuf;
    this.view = new DataView(this.buf.buffer);
  }

  writeU8(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos, value & 0xff);
    this.pos += 1;
  }

  writeBool(value: boolean): void {
    this.writeU8(value ? 1 : 0);
  }

  writeU16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, value & 0xffff, true);
    this.pos += 2;
  }

  writeI32(value: number): void {
    this.ensure(4);
    this.view.setInt32(this.pos, value | 0, true);
    this.pos += 4;
  }

  writeU32(value: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, value >>> 0, true);
    this.pos += 4;
  }

  writeF32(value: number): void {
    this.ensure(4);
    this.view.setFloat32(this.pos, value, true);
    this.pos += 4;
  }

  writeBytes(data: Uint8Array): void {
    if (data.byteLength === 0) {
      return;
    }
    this.ensure(data.byteLength);
    this.buf.set(data, this.pos);
    this.pos += data.byteLength;
  }

  writeAscii(text: string): void {
    this.ensure(text.length);
    for (let i = 0; i < text.length; i++) {
      this.buf[this.pos + i] = text.charCodeAt(i) & 0xff;
    }
    this.pos += text.length;
  }

  writeString(text: string): void {
    const encoded = strToU8(text);
    this.writeI32(encoded.byteLength);
    this.writeBytes(encoded);
  }

  writeF32Array(values: Float32Array | readonly number[]): void {
    const count = values.length;
    this.ensure(count * 4);
    for (let i = 0; i < count; i++) {
      this.view.setFloat32(this.pos, values[i]!, true);
      this.pos += 4;
    }
  }

  writeU16Array(values: Uint16Array): void {
    const count = values.length;
    this.ensure(count * 2);
    for (let i = 0; i < count; i++) {
      this.view.setUint16(this.pos, values[i]!, true);
      this.pos += 2;
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}
