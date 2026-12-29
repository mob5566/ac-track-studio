import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  createStarterTemplate,
  detectKn5Encryption,
  encodePng,
  parseActrackProject,
  parseKn5,
  serializeActrackProject,
  writeKn5,
  type Kn5Scene,
} from '../src/index.js';

function buildHeadTaggedKn5Enc(options: {
  version?: number;
  v6Flag?: number;
  marker?: string;
  payloadLength: number;
}): Uint8Array {
  const version = options.version ?? 6;
  const v6Flag = options.v6Flag ?? 1;
  const marker = options.marker ?? '__AC_SHADERS_PATCH_KN5ENC_v1__';
  const markerBytes = strToU8(marker);
  const headerLen = version === 6 ? 14 : 10;
  const totalLen = headerLen + markerBytes.byteLength + options.payloadLength;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  // Magic 'sc6969'
  buf.set(strToU8('sc6969'), 0);
  view.setInt32(6, version, true);
  if (version === 6) {
    view.setInt32(10, v6Flag, true);
  }
  buf.set(markerBytes, headerLen);

  // Deterministic pseudo-random encrypted payload with NO marker in the tail
  const payloadStart = headerLen + markerBytes.byteLength;
  for (let i = 0; i < options.payloadLength; i++) {
    buf[payloadStart + i] = ((i * 131 + 17) & 0x7f) | 0x80;
  }
  return buf;
}

function buildMinimalScene(version: 5 | 6 = 5, unknownV6?: number): Kn5Scene {
  return {
    version,
    ...(unknownV6 !== undefined ? { unknownV6 } : {}),
    textures: [],
    materials: [],
    root: {
      nodeClass: 1,
      name: 'ROOT',
      active: true,
      transform: new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]),
      children: [],
    },
  };
}

function buildValidUnencryptedV6Kn5Bytes(unknownV6 = 673425): Uint8Array {
  const v5Bytes = writeKn5(buildMinimalScene(5));
  // Splice version=6 and 4-byte unknownV6 right after the 10-byte header
  const v6Bytes = new Uint8Array(v5Bytes.byteLength + 4);
  v6Bytes.set(v5Bytes.subarray(0, 6), 0);
  const view = new DataView(v6Bytes.buffer);
  view.setInt32(6, 6, true);
  view.setInt32(10, unknownV6, true);
  v6Bytes.set(v5Bytes.subarray(10), 14);
  return v6Bytes;
}

describe('M5-T4 Core Regressions (D2 & T4-R4)', () => {
  it('D2: detects head-tagged v6 KN5ENC payloads >= 1024B and 4096B in both detectKn5Encryption and parseKn5', () => {
    const enc1k = buildHeadTaggedKn5Enc({
      version: 6,
      marker: '__AC_SHADERS_PATCH_KN5ENC_v1__',
      payloadLength: 1024,
    });
    expect(enc1k.byteLength).toBeGreaterThan(1024);

    const detect1k = detectKn5Encryption(enc1k);
    expect(detect1k.encrypted).toBe(true);
    expect(detect1k.marker).toBe('__AC_SHADERS_PATCH_KN5ENC_v1__');

    const parse1k = parseKn5(enc1k);
    expect(parse1k.ok).toBe(false);
    if (!parse1k.ok) {
      expect(parse1k.encrypted).toBe(true);
    }

    const enc4k = buildHeadTaggedKn5Enc({
      version: 6,
      marker: 'AC_SHADERS_PATCH_KN5ENC',
      payloadLength: 4096,
    });
    expect(enc4k.byteLength).toBeGreaterThan(4096);

    const detect4k = detectKn5Encryption(enc4k);
    expect(detect4k.encrypted).toBe(true);
    expect(detect4k.marker).toBe('AC_SHADERS_PATCH_KN5ENC');

    const parse4k = parseKn5(enc4k);
    expect(parse4k.ok).toBe(false);
    if (!parse4k.ok) {
      expect(parse4k.encrypted).toBe(true);
    }

    // Unsupported version with head KN5ENC marker and >256B payload must report encrypted: true in BOTH functions
    const encBadVer = buildHeadTaggedKn5Enc({
      version: 99,
      marker: 'KN5ENC',
      payloadLength: 1024,
    });
    expect(detectKn5Encryption(encBadVer).encrypted).toBe(true);
    const parseBadVer = parseKn5(encBadVer);
    expect(parseBadVer.ok).toBe(false);
    if (!parseBadVer.ok) {
      expect(parseBadVer.encrypted).toBe(true);
    }

    // Head-tagged v6 / v7 / v99 short 'KN5ENC' with 512B and 4096B payloads -> parity between detectKn5Encryption and parseKn5
    for (const version of [6, 7, 99]) {
      for (const payloadLength of [512, 4096]) {
        const buf = buildHeadTaggedKn5Enc({ version, marker: 'KN5ENC', payloadLength });
        const det = detectKn5Encryption(buf);
        const parsed = parseKn5(buf);
        expect(det.encrypted).toBe(true);
        expect(det.marker).toBe('KN5ENC');
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.encrypted).toBe(true);
        }
      }
    }

    // 6-byte raw 'KN5ENC' buffer -> encrypted: true in BOTH detectKn5Encryption and parseKn5
    const raw6 = strToU8('KN5ENC');
    expect(detectKn5Encryption(raw6)).toEqual({ encrypted: true, marker: 'KN5ENC' });
    const parsedRaw6 = parseKn5(raw6);
    expect(parsedRaw6.ok).toBe(false);
    if (!parsedRaw6.ok) {
      expect(parsedRaw6.encrypted).toBe(true);
    }
  });

  it('D2: valid unencrypted v5 and v6 KN5 files remain encrypted: false even with KN5ENC strings in texture/material/node names', () => {
    const v5Bytes = writeKn5(buildMinimalScene(5));
    expect(detectKn5Encryption(v5Bytes).encrypted).toBe(false);
    const parsedV5 = parseKn5(v5Bytes);
    expect(parsedV5.ok).toBe(true);

    const v6Bytes = buildValidUnencryptedV6Kn5Bytes(673425);
    expect(detectKn5Encryption(v6Bytes).encrypted).toBe(false);
    const parsedV6 = parseKn5(v6Bytes);
    expect(parsedV6.ok).toBe(true);
    if (parsedV6.ok) {
      expect(parsedV6.scene.version).toBe(6);
      expect(parsedV6.scene.unknownV6).toBe(673425);
    }

    // Helper to splice a v5 buffer into a valid v6 buffer with non-zero unknownV6
    const toV6 = (v5: Uint8Array, unknownV6 = 673425): Uint8Array => {
      const out = new Uint8Array(v5.byteLength + 4);
      out.set(v5.subarray(0, 6), 0);
      const view = new DataView(out.buffer);
      view.setInt32(6, 6, true);
      view.setInt32(10, unknownV6, true);
      out.set(v5.subarray(10), 14);
      return out;
    };

    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);

    const edgeScenes: Kn5Scene[] = [
      // First texture named __AC_SHADERS_PATCH_KN5ENC_v1__.dds (sits inside head 256B)
      {
        version: 5,
        textures: [
          {
            type: 1,
            name: '__AC_SHADERS_PATCH_KN5ENC_v1__.dds',
            data: new Uint8Array(512).fill(0x42),
          },
        ],
        materials: [],
        root: { nodeClass: 1, name: 'ROOT', active: true, transform: identity, children: [] },
      },
      // First material named __AC_SHADERS_PATCH_KN5ENC_v1__
      {
        version: 5,
        textures: [],
        materials: [
          {
            name: '__AC_SHADERS_PATCH_KN5ENC_v1__',
            shaderName: 'ksPerPixel',
            blendMode: 0,
            alphaTested: false,
            depthMode: 0,
            properties: [],
            textureMappings: [],
          },
        ],
        root: { nodeClass: 1, name: 'ROOT', active: true, transform: identity, children: [] },
      },
      // Root node named __AC_SHADERS_PATCH_KN5ENC_v1__ and last node named SIGN_KN5ENC (sits in tail 256B)
      {
        version: 5,
        textures: [],
        materials: [],
        root: {
          nodeClass: 1,
          name: '__AC_SHADERS_PATCH_KN5ENC_v1__',
          active: true,
          transform: identity,
          children: [
            { nodeClass: 1, name: 'SIGN_KN5ENC', active: true, transform: identity, children: [] },
          ],
        },
      },
    ];

    for (const scene of edgeScenes) {
      const bytesV5 = writeKn5(scene);
      expect(detectKn5Encryption(bytesV5).encrypted).toBe(false);
      expect(parseKn5(bytesV5).ok).toBe(true);

      const bytesV6 = toV6(bytesV5);
      expect(detectKn5Encryption(bytesV6).encrypted).toBe(false);
      expect(parseKn5(bytesV6).ok).toBe(true);
    }
  });

  it('T4-R4: parseActrackProject rejects Object.prototype assetPath names like "toString" and "constructor"', () => {
    const baseProject = createStarterTemplate('club_circuit');

    for (const protoProp of ['toString', 'constructor', 'valueOf']) {
      const payload = {
        ...baseProject,
        customTextures: {
          road: {
            filename: 'malicious.png',
            slot: 'road',
            mimeType: 'image/png',
            assetPath: protoProp,
          },
        },
      };
      const zipBytes = zipSync({
        'project.json': strToU8(JSON.stringify(payload)),
      });

      expect(() => parseActrackProject(zipBytes)).toThrow(/Missing texture asset/i);
    }

    // Genuine .actrack.zip with real custom PNG texture still round-trips cleanly
    const pngBytes = encodePng({
      width: 2,
      height: 2,
      data: new Uint8ClampedArray(16).fill(200),
    });
    baseProject.customTextures = {
      road: {
        filename: 'road_custom.png',
        slot: 'road',
        mimeType: 'image/png',
        data: pngBytes,
      },
    };
    const roundTripBytes = serializeActrackProject(baseProject, { format: 'zip' });
    const hydrated = parseActrackProject(roundTripBytes);
    expect(hydrated.customTextures?.road?.filename).toBe('road_custom.png');
    expect(Array.from(hydrated.customTextures?.road?.data ?? [])).toEqual(Array.from(pngBytes));
  });

  it('T4-R4: parseActrackProject rejects prototype-polluting customTextures keys, null meta, and malformed ZIP project.json', () => {
    const baseProject = createStarterTemplate('club_circuit');
    const pngBytes = encodePng({
      width: 2,
      height: 2,
      data: new Uint8ClampedArray(16).fill(180),
    });

    // Reject "__proto__", "constructor", and "prototype" in BOTH .actrack.zip and .actrack.json
    for (const badKey of ['__proto__', 'constructor', 'prototype']) {
      const rawZipJson = JSON.stringify(baseProject).replace(
        /\}$/,
        `,"customTextures":{${JSON.stringify(badKey)}:{"filename":"p.png","slot":"road","mimeType":"image/png","assetPath":"assets/p.png"},"road":{"filename":"r.png","slot":"road","mimeType":"image/png","assetPath":"assets/r.png"}}}`,
      );
      const zipBytes = zipSync({
        'project.json': strToU8(rawZipJson),
        'assets/p.png': pngBytes,
        'assets/r.png': pngBytes,
      });
      expect(() => parseActrackProject(zipBytes)).toThrow(
        new RegExp(`Invalid texture key "${badKey}"`, 'i'),
      );

      const rawPlainJson = JSON.stringify(baseProject).replace(
        /\}$/,
        `,"customTextures":{${JSON.stringify(badKey)}:{"filename":"p.png","slot":"road","mimeType":"image/png","dataBase64":"AAAA"}}}`,
      );
      expect(() => parseActrackProject(strToU8(rawPlainJson))).toThrow(
        new RegExp(`Invalid texture key "${badKey}"`, 'i'),
      );
    }

    // Reject null / non-object custom texture meta cleanly in BOTH .actrack.zip and .actrack.json
    const nullMetaJson = JSON.stringify({
      ...baseProject,
      customTextures: { road: null },
    });
    const nullMetaZip = zipSync({ 'project.json': strToU8(nullMetaJson) });
    expect(() => parseActrackProject(nullMetaZip)).toThrow(/Invalid custom texture entry/i);
    expect(() => parseActrackProject(strToU8(nullMetaJson))).toThrow(
      /Invalid custom texture entry/i,
    );

    // Reject malformed JSON in .actrack.zip project.json with a clean descriptive error
    const badJsonZip = zipSync({ 'project.json': strToU8('{not valid json!!!') });
    expect(() => parseActrackProject(badJsonZip)).toThrow(/Invalid \.actrack\.zip project\.json/i);
  });
});
