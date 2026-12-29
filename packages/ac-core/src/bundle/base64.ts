const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_CHARS.length; i++) {
    table[B64_CHARS.charCodeAt(i)] = i;
  }
  return table;
})();

export function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) return '';
  const parts: string[] = [];
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    parts.push(
      B64_CHARS[(n >>> 18) & 63]! +
        B64_CHARS[(n >>> 12) & 63]! +
        B64_CHARS[(n >>> 6) & 63]! +
        B64_CHARS[n & 63]!
    );
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i]!;
    parts.push(B64_CHARS[(n >>> 2) & 63]! + B64_CHARS[(n << 4) & 63]! + '==');
  } else if (rem === 2) {
    const n = (bytes[i]! << 8) | bytes[i + 1]!;
    parts.push(
      B64_CHARS[(n >>> 10) & 63]! +
        B64_CHARS[(n >>> 4) & 63]! +
        B64_CHARS[(n << 2) & 63]! +
        '='
    );
  }
  return parts.join('');
}

export function decodeBase64(input: string): Uint8Array {
  const cleaned = input.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64 string length');
  }

  const firstEq = cleaned.indexOf('=');
  if (firstEq !== -1) {
    if (
      firstEq < cleaned.length - 2 ||
      (firstEq === cleaned.length - 2 && cleaned[cleaned.length - 1] !== '=')
    ) {
      throw new Error('Invalid Base64 padding position');
    }
  }

  let pad = 0;
  if (cleaned.endsWith('==')) pad = 2;
  else if (cleaned.endsWith('=')) pad = 1;

  const outLen = (cleaned.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let outPos = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const isLastQuantum = i === cleaned.length - 4;
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const v0 = c0 < 128 ? B64_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? B64_LOOKUP[c1]! : -1;
    const v2 = isLastQuantum && pad === 2 && c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2]! : -1;
    const v3 = isLastQuantum && pad >= 1 && c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3]! : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid Base64 character encountered');
    }

    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outPos < outLen) out[outPos++] = (n >>> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (n >>> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = n & 0xff;
  }

  return out;
}
