import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import { E2E_ROOT } from './constants.mjs';
import {
  clearRegistry,
  defineTest,
  discoverAndLoadTiers,
  formatCoverageMatrix,
  getRegisteredTests,
  validateRegistryCoverage,
} from './registry.mjs';
import {
  CoreBuildMissingError,
  CoreContractError,
  loadCore,
  requireCoreExports,
} from './core-loader.mjs';
import * as fixtures from './fixtures.mjs';
import {
  StudioBuildMissingError,
  startMemoryServer,
  startStudioServer,
} from './studio-server.mjs';
import { createUiBridge } from './ui-bridge.mjs';

const execFileAsync = promisify(execFile);

function buildAllFiveFilterPng() {
  // 4x5 RGBA PNG where row y uses PNG filter type y (0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth)
  const w = 4;
  const h = 5;
  const bpp = 4;
  const stride = w * bpp;
  const expectedRgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      expectedRgba[i] = (x * 47 + y * 29 + 17) & 0xff;
      expectedRgba[i + 1] = (x * 19 + y * 53 + 81) & 0xff;
      expectedRgba[i + 2] = (x * 71 + y * 13 + 43) & 0xff;
      expectedRgba[i + 3] = 255;
    }
  }

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  const raw = new Uint8Array(h * (1 + stride));
  for (let y = 0; y < h; y++) {
    const filterType = y; // 0, 1, 2, 3, 4
    const rowOut = y * (1 + stride);
    raw[rowOut] = filterType;
    for (let i = 0; i < stride; i++) {
      const cur = expectedRgba[y * stride + i];
      const a = i >= bpp ? expectedRgba[y * stride + i - bpp] : 0;
      const b = y > 0 ? expectedRgba[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= bpp ? expectedRgba[(y - 1) * stride + i - bpp] : 0;
      let enc;
      if (filterType === 0) enc = cur;
      else if (filterType === 1) enc = (cur - a) & 0xff;
      else if (filterType === 2) enc = (cur - b) & 0xff;
      else if (filterType === 3) enc = (cur - ((a + b) >>> 1)) & 0xff;
      else enc = (cur - paeth(a, b, c)) & 0xff;
      raw[rowOut + 1 + i] = enc;
    }
  }

  const encAscii = (s) => new TextEncoder().encode(s);
  const makeChunk = (type, data) => {
    const typeBytes = encAscii(type);
    const out = new Uint8Array(12 + data.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.byteLength, false);
    out.set(typeBytes, 4);
    out.set(data, 8);
    const crc = fixtures.crc32(data, fixtures.crc32(typeBytes));
    dv.setUint32(8 + data.byteLength, crc, false);
    return out;
  };

  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, w, false);
  ihdrDv.setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = makeChunk('IHDR', ihdr);
  const c2 = makeChunk('IDAT', new Uint8Array(idat.buffer, idat.byteOffset, idat.byteLength));
  const c3 = makeChunk('IEND', new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    png.set(part, off);
    off += part.length;
  }
  return { png, expectedRgba };
}

function buildWebGL2ProbeHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>AC E2E WebGL2 SwiftShader Probe</title>
  <style>
    html, body { margin: 0; padding: 0; background: #000; }
    canvas { display: block; width: 256px; height: 192px; }
  </style>
</head>
<body>
  <canvas id="probe" width="256" height="192"></canvas>
  <script>
    const canvas = document.getElementById('probe');
    const gl = canvas.getContext('webgl2');
    if (!gl) {
      window.__webglError = 'WebGL2 unavailable';
    } else {
      const vsSrc = \`#version 300 es
        in vec2 aPos;
        void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
      \`;
      const fsSrc = \`#version 300 es
        precision mediump float;
        uniform vec4 uColor;
        out vec4 outColor;
        void main() { outColor = uColor; }
      \`;
      function compile(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(s));
        }
        return s;
      }
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      gl.useProgram(prog);

      const verts = new Float32Array([
         0.0,  0.65,
        -0.65, -0.65,
         0.65, -0.65,
      ]);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const uColor = gl.getUniformLocation(prog, 'uColor');
      function render(r, g, b) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0.1, 0.2, 0.4, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform4f(uColor, r, g, b, 1.0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.finish();
      }
      render(0.95, 0.35, 0.1);
      window.__redrawGreen = () => render(0.15, 0.85, 0.25);
    }
    window.__emitTestEvents = () => {
      console.warn('SELFTEST_WARN');
      setTimeout(() => { throw new Error('SELFTEST_PAGEERROR'); }, 0);
    };
  </script>
</body>
</html>`;
}

function assertRgbClose(actual, expected, tol, label) {
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= tol,
      `${label} channel[${i}] mismatch: got ${actual[i]}, expected ${expected[i]} (±${tol})`
    );
  }
}

async function runGate(gate, name, log, fn) {
  const start = Date.now();
  const errors = [];
  let details = {};
  try {
    const out = await fn(errors);
    if (out && typeof out === 'object') details = out;
  } catch (err) {
    errors.push(err?.stack || err?.message || String(err));
  }
  const durationMs = Date.now() - start;
  const status = errors.length === 0 ? 'pass' : 'fail';
  log(`[self-test] Gate ${gate} (${name}): ${status.toUpperCase()} (${durationMs}ms)`);
  for (const e of errors) {
    log(`  ! ${e}`);
  }
  return { gate, name, status, durationMs, details, errors };
}

/**
 * Executes the 5 mandatory --self-test verification gates.
 * When harnessOnly=true, Gate A/B verify harness modules & registry rules without
 * requiring tier1..tier4 test files to exist yet.
 */
export async function runSelfTest({ harnessOnly = false, json = false, log = console.error } = {}) {
  const logger = json ? console.error : log;
  const overallStart = Date.now();
  const gates = [];
  let discovered = null;
  let coverageSummary = null;

  // --------------------------------------------------------------------------
  // Gate A — Module Syntax & Clean Import Validity
  // --------------------------------------------------------------------------
  gates.push(
    await runGate('A', 'Module Syntax & Clean Import Validity', logger, async (errors) => {
      const harnessFiles = [
        path.join(E2E_ROOT, 'lib', 'constants.mjs'),
        path.join(E2E_ROOT, 'lib', 'registry.mjs'),
        path.join(E2E_ROOT, 'lib', 'core-loader.mjs'),
        path.join(E2E_ROOT, 'lib', 'fixtures.mjs'),
        path.join(E2E_ROOT, 'lib', 'studio-server.mjs'),
        path.join(E2E_ROOT, 'lib', 'ui-bridge.mjs'),
        path.join(E2E_ROOT, 'lib', 'self-test.mjs'),
        path.join(E2E_ROOT, 'run-e2e.mjs'),
      ];

      for (const filePath of harnessFiles) {
        try {
          await import(pathToFileURL(filePath).href);
        } catch (err) {
          errors.push(`Failed importing harness module ${filePath}: ${err.message}`);
        }
      }

      // Check Python syntax in-memory with -B and PYTHONDONTWRITEBYTECODE=1 (zero __pycache__)
      const driverPath = path.join(E2E_ROOT, 'lib', 'playwright_driver.py');
      try {
        await execFileAsync(
          'python3',
          [
            '-B',
            '-c',
            "import sys; compile(open(sys.argv[1], encoding='utf-8').read(), sys.argv[1], 'exec')",
            driverPath,
          ],
          { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }
        );
      } catch (err) {
        errors.push(`Python syntax error in ${driverPath}: ${err.stderr || err.message}`);
      }

      if (!harnessOnly) {
        clearRegistry();
        discovered = await discoverAndLoadTiers([1, 2, 3, 4], {
          collectErrors: true,
          forceReload: true,
        });
        for (const fe of discovered.fileErrors) {
          errors.push(`Tier ${fe.tier} file error (${fe.file}): ${fe.error}`);
        }
        for (const tier of [1, 2, 3, 4]) {
          const count = discovered.filesByTier[tier]?.length ?? 0;
          if (count === 0) {
            errors.push(`Tier ${tier} has 0 discovered *.test.mjs files (dir: e2e/tier${tier})`);
          }
        }
      }

      return {
        harnessModulesChecked: harnessFiles.length + 1,
        harnessOnly,
        testFilesLoaded: discovered ? discovered.filesLoaded.length : 0,
      };
    })
  );

  // --------------------------------------------------------------------------
  // Gate B — Deterministic Registry Rules & Exact 23-Feature Coverage
  // --------------------------------------------------------------------------
  gates.push(
    await runGate('B', 'Registry Rules & 23-Feature Coverage', logger, async (errors) => {
      if (!harnessOnly) {
        const tests = discovered ? discovered.tests : getRegisteredTests({ tiers: [1, 2, 3, 4] });
        const coverage = validateRegistryCoverage(tests);
        coverageSummary = coverage.summary;
        logger(formatCoverageMatrix(coverage.summary));
        for (const err of coverage.errors) {
          errors.push(err);
        }
      }

      // Registry schema & filter sanity (strictly isolated via clearRegistry in try/finally)
      clearRegistry();
      try {
        const noop = async () => {};
        defineTest({
          id: 'T1-F01-01',
          tier: 1,
          features: [1],
          kind: 'core',
          title: 'Synthetic valid tier 1 test',
          fn: noop,
        });
        defineTest({
          id: 'T2-F23-99',
          tier: 2,
          features: [23],
          kind: 'ui',
          title: 'Synthetic valid tier 2 test',
          fn: noop,
        });
        defineTest({
          id: 'T3-01',
          tier: 3,
          features: [1, 2],
          kind: 'hybrid',
          title: 'Synthetic valid tier 3 combo',
          fn: noop,
        });
        defineTest({
          id: 'T4-14',
          tier: 4,
          features: [13, 22, 23],
          kind: 'hybrid',
          title: 'Synthetic valid tier 4 journey',
          fn: noop,
        });
        defineTest({
          id: 'T5-adv_fuzz-01',
          tier: 5,
          features: [3],
          kind: 'core',
          title: 'Synthetic valid tier 5 fuzz',
          fn: noop,
        });

        const invalidSpecs = [
          // Duplicate ID
          { id: 'T1-F01-01', tier: 1, features: [1], kind: 'core', title: 'Duplicate id check', fn: noop },
          // Tier/prefix mismatch
          { id: 'T1-F01-02', tier: 2, features: [1], kind: 'core', title: 'Wrong tier prefix 1', fn: noop },
          { id: 'T3-02', tier: 4, features: [1], kind: 'core', title: 'Wrong tier prefix 3', fn: noop },
          // Out-of-range feature in ID
          { id: 'T1-F00-01', tier: 1, features: [1], kind: 'core', title: 'Feature zero in id', fn: noop },
          { id: 'T1-F24-01', tier: 1, features: [1], kind: 'core', title: 'Feature 24 in id', fn: noop },
          // ID feature missing from features array
          { id: 'T1-F03-01', tier: 1, features: [4], kind: 'core', title: 'Mismatched feature list', fn: noop },
          // Invalid Tier 3/4 ID format
          { id: 'T3-INT-01', tier: 3, features: [1], kind: 'core', title: 'Legacy tier 3 format', fn: noop },
          { id: 'T4-JOURNEY-01', tier: 4, features: [1], kind: 'core', title: 'Legacy tier 4 format', fn: noop },
          { id: 'T3-1', tier: 3, features: [1], kind: 'core', title: 'Single digit tier 3', fn: noop },
          // Schema violations
          { id: 'T1-F02-01', tier: 1, features: [2], kind: 'unit', title: 'Invalid kind check', fn: noop },
          { id: 'T1-F02-02', tier: 1, features: [], kind: 'core', title: 'Empty features check', fn: noop },
          { id: 'T1-F02-03', tier: 1, features: [2, 2], kind: 'core', title: 'Duplicate features check', fn: noop },
          { id: 'T1-F02-04', tier: 1, features: [2, 24], kind: 'core', title: 'Feature > 23 check', fn: noop },
          { id: 'T1-F02-05', tier: 1, features: [2], kind: 'core', title: 'short', fn: noop },
          { id: 'T1-F02-06', tier: 1, features: [2], kind: 'core', title: 'Invalid fn type check', fn: 123 },
          { id: 'T1-F02-07', tier: 1, features: [2], kind: 'core', title: 'Invalid timeoutMs zero', timeoutMs: 0, fn: noop },
        ];

        for (const bad of invalidSpecs) {
          let threw = false;
          try {
            defineTest(bad);
          } catch {
            threw = true;
          }
          assert.ok(threw, `defineTest() should have rejected invalid spec id="${bad.id}"`);
        }

        const f23 = getRegisteredTests({ tiers: [1, 2], filter: 'F23' });
        assert.deepEqual(f23.map((t) => t.id), ['T2-F23-99']);

        const re34 = getRegisteredTests({ tiers: [1, 2, 3, 4], filter: '/^T[34]-/gi' });
        assert.deepEqual(re34.map((t) => t.id), ['T3-01', 'T4-14']);
      } finally {
        clearRegistry();
      }

      return {
        registryRulesVerified: true,
        coverageChecked: !harnessOnly,
      };
    })
  );

  // --------------------------------------------------------------------------
  // Gate C — Synthetic Binary Fixture Self-Integrity
  // --------------------------------------------------------------------------
  gates.push(
    await runGate('C', 'Synthetic Binary Fixture Self-Integrity', logger, async () => {
      // 1. CRC32
      assert.equal(fixtures.crc32(new Uint8Array(0)), 0);
      assert.equal(fixtures.crc32(Buffer.from('123456789')), 0xcbf43926);
      assert.equal(fixtures.crc32(Buffer.from('IEND')), 0xae426082);
      const padded = new Uint8Array([0xaa, 0xbb, 0x49, 0x45, 0x4e, 0x44, 0xcc]);
      assert.equal(fixtures.crc32(padded.subarray(2, 6)), 0xae426082);
      // Regression (Defect R2-1): zero-length buffers must preserve initial CRC
      assert.equal(fixtures.crc32(Buffer.alloc(0), 0xae426082), 0xae426082);
      assert.equal(fixtures.crc32(Buffer.from([]), 0xae426082), 0xae426082);
      assert.equal(fixtures.crc32(new ArrayBuffer(0), 0xae426082), 0xae426082);
      assert.equal(fixtures.crc32(new Uint8Array(0), 0xae426082), 0xae426082);

      // 2. PNG (RGBA, RGB, corrupted CRC, truncated, and all 5 filter types 0..4)
      const png8x6 = fixtures.buildPng({ width: 8, height: 6 });
      const pngInfo = fixtures.inspectPng(png8x6);
      assert.equal(pngInfo.valid, true);
      assert.equal(pngInfo.width, 8);
      assert.equal(pngInfo.height, 6);
      assert.equal(pngInfo.rgba.byteLength, 8 * 6 * 4);

      const pngRgb = fixtures.buildPng({ width: 4, height: 3, colorType: 2, color: [10, 20, 30] });
      const rgbInfo = fixtures.inspectPng(pngRgb);
      assert.equal(rgbInfo.valid, true);
      assert.equal(rgbInfo.colorType, 2);
      assert.deepEqual(Array.from(rgbInfo.rgba.subarray(0, 4)), [10, 20, 30, 255]);

      assert.equal(fixtures.inspectPng(fixtures.buildPng({ corruptCrc: true })).valid, false);
      assert.equal(fixtures.inspectPng(fixtures.buildPng({ truncateBytes: 6 })).valid, false);

      const all5 = buildAllFiveFilterPng();
      const all5Info = fixtures.inspectPng(all5.png);
      assert.equal(all5Info.valid, true);
      assert.deepEqual(all5Info.rgba, all5.expectedRgba);

      // 3. DDS (DX9 DXT1/DXT3/DXT5/RGBA/BGRA + 1x1 + DX10 negative)
      for (const format of ['DXT1', 'DXT3', 'DXT5', 'RGBA', 'BGRA']) {
        const dds = fixtures.buildDds({ width: 8, height: 8, format, mipmaps: true });
        const info = fixtures.inspectDds(dds);
        assert.equal(info.valid, true, `DDS ${format} should be valid`);
        assert.equal(info.isDx10, false, `DDS ${format} must not be DX10`);
        assert.equal(info.mipCount, 4, `8x8 ${format} should have 4 mips`);
        assert.equal(info.exactSize, true, `DDS ${format} exact byte size`);
        assert.equal(info.format, format);
      }
      const dds1x1 = fixtures.inspectDds(fixtures.buildDds({ width: 1, height: 1, format: 'DXT1' }));
      assert.equal(dds1x1.valid, true);
      assert.equal(dds1x1.mipCount, 1);

      const ddsDx10 = fixtures.inspectDds(fixtures.buildDds({ width: 8, height: 8, format: 'DX10' }));
      assert.equal(ddsDx10.valid, true);
      assert.equal(ddsDx10.isDx10, true);
      assert.equal(ddsDx10.fourCC, 'DX10');
      assert.equal(ddsDx10.headerBytes, 148);
      assert.equal(ddsDx10.exactSize, true);

      // Valid non-square, dwMipMapCount=0, and DX10 R8G8B8A8_UNORM (28)
      const ddsRect = fixtures.inspectDds(
        fixtures.buildDds({ width: 16, height: 4, format: 'DXT1', mipmaps: true })
      );
      assert.equal(ddsRect.valid, true);
      assert.equal(ddsRect.mipCount, 5);
      assert.equal(ddsRect.exactSize, true);

      const ddsDx10Rgba = fixtures.inspectDds(
        fixtures.buildDds({ width: 4, height: 4, format: 'DX10', dx10Format: 28, mipmaps: false })
      );
      assert.equal(ddsDx10Rgba.valid, true);
      assert.equal(ddsDx10Rgba.dxgiFormat, 28);
      assert.equal(ddsDx10Rgba.exactSize, true);

      const ddsMipZeroBytes = fixtures.buildDds({
        width: 4,
        height: 4,
        format: 'DXT1',
        mipmaps: false,
      });
      new DataView(ddsMipZeroBytes.buffer, ddsMipZeroBytes.byteOffset, ddsMipZeroBytes.byteLength)
        .setUint32(28, 0, true);
      const ddsMipZero = fixtures.inspectDds(ddsMipZeroBytes);
      assert.equal(ddsMipZero.valid, true);
      assert.equal(ddsMipZero.mipCount, 0);
      assert.equal(ddsMipZero.exactSize, true);

      // Regression (Defect 1): unknown FourCC 'XXXX' with 0 payload must fail with error
      const unknownFourCcBytes = fixtures
        .buildDds({ width: 4, height: 4, format: 'DXT1', mipmaps: false })
        .slice(0, 128);
      new DataView(unknownFourCcBytes.buffer).setUint32(84, 0x58585858, true); // 'XXXX'
      const unknownFourCc = fixtures.inspectDds(unknownFourCcBytes);
      assert.equal(unknownFourCc.valid, false);
      assert.equal(unknownFourCc.format, 'UNKNOWN');
      assert.equal(unknownFourCc.expectedBytes, null);
      assert.ok(typeof unknownFourCc.error === 'string' && unknownFourCc.error.length > 0);

      // Regression (Defect 1b): corrupt pixelFormatFlags=0 with 0 payload must fail
      const zeroPfBytes = unknownFourCcBytes.slice();
      new DataView(zeroPfBytes.buffer).setUint32(80, 0, true);
      new DataView(zeroPfBytes.buffer).setUint32(84, 0, true);
      const zeroPf = fixtures.inspectDds(zeroPfBytes);
      assert.equal(zeroPf.valid, false);
      assert.equal(zeroPf.format, 'UNKNOWN');
      assert.ok(typeof zeroPf.error === 'string' && zeroPf.error.length > 0);

      // Regression (Defect 1c): unsupported DX10 dxgiFormat=0 must fail
      const badDxgiBytes = fixtures.buildDds({ width: 4, height: 4, format: 'DX10', mipmaps: false });
      new DataView(badDxgiBytes.buffer).setUint32(128, 0, true);
      const badDxgi = fixtures.inspectDds(badDxgiBytes);
      assert.equal(badDxgi.valid, false);
      assert.equal(badDxgi.isDx10, true);
      assert.ok(typeof badDxgi.error === 'string' && badDxgi.error.length > 0);

      // Regression (Defect 2a): absurd dwMipMapCount=0xFFFFFFFF must fail instantaneously (<20ms)
      const absurdMipBytes = fixtures.buildDds({ width: 4, height: 4, format: 'DXT1', mipmaps: false });
      new DataView(absurdMipBytes.buffer).setUint32(28, 0xffffffff, true);
      const tMipStart = performance.now();
      const absurdMip = fixtures.inspectDds(absurdMipBytes);
      const tMipElapsed = performance.now() - tMipStart;
      assert.ok(tMipElapsed < 20, `inspectDds took ${tMipElapsed.toFixed(2)}ms on mipCount=0xFFFFFFFF`);
      assert.equal(absurdMip.valid, false);
      assert.equal(absurdMip.expectedBytes, null);
      assert.ok(typeof absurdMip.error === 'string' && absurdMip.error.length > 0);

      // Regression (Defect 2b): 16x16 DXT1 with dwMipMapCount=33 must fail (no >>> 32 wraparound)
      const wrapMipBytes = fixtures.buildDds({ width: 16, height: 16, format: 'DXT1', mipmaps: true });
      new DataView(wrapMipBytes.buffer).setUint32(28, 33, true);
      const wrapMip = fixtures.inspectDds(wrapMipBytes);
      assert.equal(wrapMip.valid, false);
      assert.equal(wrapMip.expectedBytes, null);
      assert.ok(typeof wrapMip.error === 'string' && wrapMip.error.length > 0);

      // Edge case: width=0 must fail cleanly without calling Math.log2(0)
      const zeroWidthBytes = fixtures.buildDds({ width: 4, height: 4, format: 'DXT1', mipmaps: false });
      new DataView(zeroWidthBytes.buffer).setUint32(16, 0, true);
      const zeroWidth = fixtures.inspectDds(zeroWidthBytes);
      assert.equal(zeroWidth.valid, false);
      assert.ok(typeof zeroWidth.error === 'string' && zeroWidth.error.length > 0);

      // 4. KN5 v5, v6, SkinnedMesh, >65k verts, truncated, trailing junk, KN5ENC
      const kn5v5 = fixtures.buildKn5({ version: 5 });
      const info5 = fixtures.inspectKn5Binary(kn5v5);
      assert.equal(info5.valid, true);
      assert.equal(info5.magic, 'sc6969');
      assert.equal(info5.version, 5);
      assert.equal(info5.exactEof, true);
      assert.equal(info5.bytesRead, kn5v5.byteLength);
      for (const reqNode of ['1ROAD', 'AC_PIT_0', 'AC_START_0', 'AC_TIME_0_L', 'AC_TIME_0_R']) {
        assert.ok(info5.nodeNames.includes(reqNode), `KN5 v5 missing ${reqNode}`);
      }

      const kn5v6 = fixtures.buildKn5({ version: 6 });
      const info6 = fixtures.inspectKn5Binary(kn5v6);
      assert.equal(info6.valid, true);
      assert.equal(info6.version, 6);
      assert.equal(info6.v6Unknown, 0);
      assert.equal(info6.exactEof, true);
      assert.equal(kn5v6.byteLength, kn5v5.byteLength + 4);

      const skinnedBytes = fixtures.buildKn5({ includeSkinnedMesh: true });
      const skinned = fixtures.inspectKn5Binary(skinnedBytes);
      assert.equal(skinned.valid, true);
      assert.equal(skinned.exactEof, true);
      assert.equal(skinned.bytesRead, skinnedBytes.byteLength);
      const skinnedNode = skinned.nodes.find((n) => n.nodeClass === 3);
      assert.ok(skinnedNode && skinnedNode.boneCount === 1);
      assert.equal(skinnedNode.boundingSphereCenter, undefined);
      assert.equal(skinnedNode.boundingSphereRadius, undefined);
      assert.equal(skinnedNode.isRenderable, true);
      // Regression: SkinnedMesh (nodeClass === 3) uses a 16-byte trailer ONLY (omits 17B boundingSphere + isRenderable).
      // Exact SKINNED_FLAG node size = 4(class) + 16(name) + 4(children) + 1(active) + 3(flags)
      //   + 4(boneCount) + 74(1 bone 'BONE_0') + 4(vCount) + 228(3*76B verts) + 4(iCount) + 6(3*2B indices) + 16(trailer) = 364B.
      assert.equal(
        skinnedBytes.byteLength - kn5v5.byteLength,
        364,
        'SkinnedMesh node must emit exact 16-byte trailer (364B total), not 33-byte Mesh trailer (381B)'
      );
      // Appending an erroneous 17-byte Mesh trailer to a SkinnedMesh-only KN5 must fail exactEof
      const skinnedOnlyBytes = fixtures.buildKn5({
        includeRoad: false,
        includeSpawns: false,
        includeSkinnedMesh: true,
      });
      const skinnedOnlyInfo = fixtures.inspectKn5Binary(skinnedOnlyBytes);
      assert.equal(skinnedOnlyInfo.valid, true);
      assert.equal(skinnedOnlyInfo.exactEof, true);
      const skinnedWithExtra17 = new Uint8Array(skinnedOnlyBytes.byteLength + 17);
      skinnedWithExtra17.set(skinnedOnlyBytes, 0);
      const skinnedExtra17Info = fixtures.inspectKn5Binary(skinnedWithExtra17);
      assert.equal(skinnedExtra17Info.valid, false);
      assert.equal(skinnedExtra17Info.exactEof, false);
      assert.equal(skinnedExtra17Info.bytesRead, skinnedOnlyBytes.byteLength);

      const over65k = fixtures.inspectKn5Binary(fixtures.buildKn5({ over65kVerts: true }));
      assert.equal(over65k.valid, true);
      assert.equal(over65k.exactEof, true);
      assert.equal(over65k.nodes.find((n) => n.name === '1ROAD')?.vertexCount, 70000);

      assert.equal(fixtures.inspectKn5Binary(fixtures.buildKn5({ truncateBytes: 5 })).valid, false);
      assert.equal(fixtures.inspectKn5Binary(fixtures.buildKn5({ trailingJunkBytes: 4 })).exactEof, false);

      for (const variant of ['magic', 'v6']) {
        const enc = fixtures.buildKn5Enc({ variant });
        const encInfo = fixtures.inspectKn5Binary(enc);
        assert.equal(encInfo.valid, false);
        assert.equal(encInfo.encrypted, true);
      }

      // 5. AI v7
      const aiBytes = fixtures.buildAiSpline({ pointCount: 64, sideLeft: 5.0, sideRight: 5.0 });
      const aiInfo = fixtures.inspectAiSplineBinary(aiBytes);
      assert.equal(aiInfo.valid, true);
      assert.equal(aiInfo.version, 7);
      assert.equal(aiInfo.detailCount, 64);
      assert.equal(aiInfo.extraCount, 64);
      assert.equal(aiInfo.sideLeft, 5.0);
      assert.equal(aiInfo.sideRight, 5.0);
      assert.equal(aiInfo.totalBytes, 20 + 92 * 64);
      assert.equal(aiInfo.exactLength, true);

      assert.equal(
        fixtures.inspectAiSplineBinary(fixtures.buildAiSpline({ omitExtraCount: true })).valid,
        false
      );
      const badExtra = fixtures.inspectAiSplineBinary(
        fixtures.buildAiSpline({ wrongExtraCount: 12 })
      );
      assert.equal(badExtra.extraCountMatches, false);
      assert.equal(badExtra.valid, false);
      assert.equal(
        fixtures.inspectAiSplineBinary(fixtures.buildAiSpline({ truncateBytes: 10 })).valid,
        false
      );

      // 6. ZIP + Track ZIP + Multi-layout ZIP
      for (const compression of ['store', 'deflate']) {
        const z = fixtures.buildZip(
          [
            ['hello.txt', 'assetto corsa'],
            ['bin/data.bin', new Uint8Array([1, 2, 3, 4, 5])],
          ],
          { compression }
        );
        const inspected = fixtures.inspectZip(z);
        assert.equal(new TextDecoder().decode(inspected.entries.get('hello.txt')), 'assetto corsa');
        assert.deepEqual(Array.from(inspected.entries.get('bin/data.bin')), [1, 2, 3, 4, 5]);
      }

      const flatZip = fixtures.inspectZip(fixtures.buildValidTrackZip({ trackId: 'club_test' }));
      assert.ok(flatZip.paths.includes('club_test/club_test.kn5'));
      assert.ok(!flatZip.paths.some((p) => p.startsWith('club_test/club_test/')));

      const nestedZip = fixtures.inspectZip(
        fixtures.buildValidTrackZip({ trackId: 'club_test', nestedBug: true })
      );
      assert.ok(nestedZip.paths.every((p) => p.startsWith('club_test/club_test/')));

      const encZip = fixtures.inspectZip(
        fixtures.buildValidTrackZip({ trackId: 'enc_track', encrypted: true })
      );
      assert.equal(fixtures.inspectKn5Binary(encZip.entries.get('enc_track/enc_track.kn5')).encrypted, true);

      const multiZip = fixtures.inspectZip(fixtures.buildMultiLayoutTrackZip());
      assert.ok(multiZip.paths.includes('multi_circuit/models_gp.ini'));
      assert.ok(multiZip.paths.includes('multi_circuit/models_short.ini'));
      assert.ok(multiZip.paths.includes('multi_circuit/ui/gp/ui_track.json'));
      assert.ok(multiZip.paths.includes('multi_circuit/ui/short/ui_track.json'));
      assert.ok(!multiZip.paths.includes('multi_circuit/ui/ui_track.json'));

      // 7. Valid TrackBundle, all 20 invalid defects, .actrack.json
      const validBundle = fixtures.buildValidTrackBundle({ includeCsp: true });
      for (const rel of [
        'test_circuit.kn5',
        'data/surfaces.ini',
        'data/map.ini',
        'map.png',
        'ai/fast_lane.ai',
        'ai/pit_lane.ai',
        'ui/ui_track.json',
        'ui/outline.png',
        'ui/preview.png',
        'extension/ext_config.ini',
      ]) {
        assert.ok(validBundle.files.has(rel), `Valid bundle missing ${rel}`);
      }
      const mapPngInfo = fixtures.inspectPng(validBundle.files.get('map.png'));
      assert.equal(mapPngInfo.valid, true);
      assert.equal(mapPngInfo.width, 256);
      assert.equal(mapPngInfo.height, 256);
      assert.equal(mapPngInfo.rgba[3], 0, 'map.png corner pixel must be transparent');
      const bundleAi = fixtures.inspectAiSplineBinary(validBundle.files.get('ai/fast_lane.ai'));
      assert.equal(bundleAi.valid, true);
      assert.ok(Math.abs(bundleAi.point0.x) < 1e-4 && Math.abs(bundleAi.point0.z) < 1e-4);

      assert.equal(fixtures.INVALID_TRACK_DEFECTS.length, 20);
      for (const defect of fixtures.INVALID_TRACK_DEFECTS) {
        const badBundle = fixtures.buildInvalidTrackBundle(defect);
        assert.ok(badBundle.files.size > 0, `Defect ${defect} produced empty bundle`);
      }

      const actrackParsed = JSON.parse(new TextDecoder().decode(fixtures.buildActrackJson()));
      assert.equal(actrackParsed.format, 'actrack');
      assert.ok(Array.isArray(actrackParsed.spline.nodes) && actrackParsed.spline.nodes.length >= 4);

      // 8. GLB inspector
      const glbInfo = fixtures.inspectGlb(fixtures.buildMinimalGlb());
      assert.equal(glbInfo.valid, true);
      assert.equal(glbInfo.version, 2);
      assert.equal(glbInfo.aligned4, true);
      assert.equal(glbInfo.gltfJson.asset.version, '2.0');
      assert.equal(glbInfo.hasBinChunk, true);
      assert.equal(glbInfo.images.length, 1);
      assert.equal(glbInfo.images[0].isPng, true);
      assert.equal(glbInfo.images[0].pngValid, true);
      assert.equal(glbInfo.images[0].isDds, false);

      // Regression (Defect R2-2): GLB with JSON "null" or images:[null] must not throw
      const makeRawJsonGlb = (jsonStr) => {
        const raw = new TextEncoder().encode(jsonStr);
        const pad = (4 - (raw.byteLength % 4)) % 4;
        const chunkLen = raw.byteLength + pad;
        const total = 20 + chunkLen;
        const buf = new Uint8Array(total);
        const dv = new DataView(buf.buffer);
        dv.setUint32(0, 0x46546c67, true); // "glTF"
        dv.setUint32(4, 2, true);
        dv.setUint32(8, total, true);
        dv.setUint32(12, chunkLen, true);
        dv.setUint32(16, 0x4e4f534a, true); // "JSON"
        buf.set(raw, 20);
        buf.fill(0x20, 20 + raw.byteLength);
        return buf;
      };
      const glbNullJson = fixtures.inspectGlb(makeRawJsonGlb('null'));
      assert.equal(glbNullJson.valid, false);
      assert.ok(typeof glbNullJson.error === 'string' && glbNullJson.error.length > 0);

      const glbNullImg = fixtures.inspectGlb(
        makeRawJsonGlb('{"asset":{"version":"2.0"},"images":[null]}')
      );
      assert.equal(glbNullImg.valid, true);
      assert.deepEqual(glbNullImg.images, []);

      const glbNullAsset = fixtures.inspectGlb(
        makeRawJsonGlb('{"asset":null,"buffers":[null],"bufferViews":[null]}')
      );
      assert.equal(glbNullAsset.valid, false);
      assert.ok(typeof glbNullAsset.error === 'string' && glbNullAsset.error.length > 0);

      return {
        defectsVerified: fixtures.INVALID_TRACK_DEFECTS.length,
        ddsFormatsVerified: 6,
        pngFiltersVerified: 5,
      };
    })
  );

  // --------------------------------------------------------------------------
  // Gate D — Live Playwright Chromium WebGL2 SwiftShader Probe
  // --------------------------------------------------------------------------
  gates.push(
    await runGate('D', 'Playwright Chromium WebGL2 SwiftShader Probe', logger, async () => {
      let server = null;
      let bridge = null;
      let ui = null;
      try {
        server = await startMemoryServer({
          '/': {
            contentType: 'text/html; charset=utf-8',
            body: buildWebGL2ProbeHtml(),
          },
        });
        bridge = await createUiBridge();
        const ping = await bridge.ping();
        assert.equal(ping.ok, true);
        assert.ok(typeof ping.playwrightVersion === 'string' && ping.playwrightVersion.length > 0);

        ui = await bridge.newSession({ baseUrl: server.url });
        await ui.goto('/');

        const webgl = await ui.probeWebGL2();
        assert.equal(webgl.supported, true, 'WebGL2 must be supported under SwiftShader');
        assert.ok(
          String(webgl.version).includes('WebGL 2.0'),
          `Expected WebGL 2.0 version string, got "${webgl.version}"`
        );

        const p1 = await ui.inspectCanvas('#probe');
        assert.equal(p1.width, 256);
        assert.equal(p1.height, 192);
        assert.equal(p1.isBlank, false);
        assert.ok(p1.uniqueColors >= 2, `Expected >=2 unique colors, got ${p1.uniqueColors}`);
        assert.ok(p1.nonBackgroundRatio > 0.05, `Expected nonBackgroundRatio > 0.05, got ${p1.nonBackgroundRatio}`);
        assertRgbClose(p1.cornerRgba, [26, 51, 102], 8, 'WebGL2 background corner');
        assertRgbClose(p1.centerRgba, [242, 89, 26], 8, 'WebGL2 triangle center');

        const same = await ui.compareCanvasPngs(p1.pngBytes, p1.pngBytes);
        assert.equal(same.changedPixelRatio, 0);
        assert.equal(same.meanAbsDiff, 0);

        await ui.evaluate('window.__redrawGreen()');
        const p2 = await ui.inspectCanvas('#probe');
        assertRgbClose(p2.centerRgba, [38, 217, 64], 8, 'WebGL2 redrawn green center');
        const diff = await ui.compareCanvasPngs(p1.pngBytes, p2.pngBytes);
        assert.ok(
          diff.changedPixelRatio > 0.05,
          `Expected frame diff > 0.05 after redraw, got ${diff.changedPixelRatio}`
        );

        await ui.evaluate('window.__emitTestEvents()');
        await ui.waitForTimeout(150);
        const logs = await ui.getLogs();
        assert.ok(
          logs.console.some((c) => c.type === 'warning' && c.text.includes('SELFTEST_WARN')),
          'Expected console warning SELFTEST_WARN to be captured'
        );
        assert.ok(
          logs.pageErrors.some((e) => e.message.includes('SELFTEST_PAGEERROR')),
          'Expected pageerror SELFTEST_PAGEERROR to be captured'
        );

        return {
          playwrightVersion: ping.playwrightVersion,
          pilVersion: ping.pilVersion,
          webglVersion: webgl.version,
          webglRenderer: webgl.renderer,
          maxTextureSize: webgl.maxTextureSize,
          frameDiffRatio: Number(diff.changedPixelRatio.toFixed(4)),
        };
      } finally {
        if (ui) await ui.close();
        if (bridge) await bridge.close();
        if (server) await server.close();
      }
    })
  );

  // --------------------------------------------------------------------------
  // Gate E — Anti-Fake-Pass Build-Absence, Zero-Test & Server Security Checks
  // --------------------------------------------------------------------------
  gates.push(
    await runGate('E', 'Anti-Fake-Pass Build-Absence & Zero-Test Rejection', logger, async () => {
      await assert.rejects(
        () =>
          loadCore({
            coreEntryPath: '/home/antigravity/packages/ac-core/__nonexistent_selftest__/index.js',
            nocache: true,
          }),
        (err) => err instanceof CoreBuildMissingError
      );

      assert.throws(
        () => requireCoreExports({}, ['parseKn5', 'writeKn5']),
        (err) =>
          err instanceof CoreContractError &&
          err.missingExports.includes('parseKn5') &&
          err.missingExports.includes('writeKn5')
      );

      await assert.rejects(
        () =>
          startStudioServer({
            distDir: '/home/antigravity/apps/studio/__nonexistent_selftest__',
          }),
        (err) => err instanceof StudioBuildMissingError
      );

      const runnerMod = await import('../run-e2e.mjs');
      await assert.rejects(
        () => runnerMod.runTests([]),
        (err) => err instanceof runnerMod.ZeroTestsError
      );

      // Verify Studio static server security & SPA fallback against an isolated temp directory
      const tmpDist = await fs.mkdtemp(path.join(os.tmpdir(), 'ac-e2e-dist-'));
      let srv = null;
      try {
        await fs.writeFile(path.join(tmpDist, 'index.html'), '<!doctype html><h1>SPA</h1>');
        await fs.writeFile(path.join(tmpDist, 'app.js'), 'export const ok = 1;');
        srv = await startStudioServer({ distDir: tmpDist });

        const okIndex = await fetch(`${srv.url}/`);
        assert.equal(okIndex.status, 200);
        assert.ok(okIndex.headers.get('content-type')?.includes('text/html'));

        const okJs = await fetch(`${srv.url}/app.js`);
        assert.equal(okJs.status, 200);
        assert.ok(okJs.headers.get('content-type')?.includes('application/javascript'));

        const spaFallback = await fetch(`${srv.url}/editor/tracks`);
        assert.equal(spaFallback.status, 200);
        assert.ok((await spaFallback.text()).includes('<h1>SPA</h1>'));

        const missingAsset = await fetch(`${srv.url}/assets/missing.js`);
        assert.equal(missingAsset.status, 404);

        const rawGetStatus = (reqPath) =>
          new Promise((resolve, reject) => {
            const req = http.request(
              { host: '127.0.0.1', port: srv.port, method: 'GET', path: reqPath },
              (res) => {
                res.resume();
                resolve(res.statusCode);
              }
            );
            req.on('error', reject);
            req.end();
          });

        assert.equal(await rawGetStatus('/../package.json'), 403);
        assert.equal(await rawGetStatus('/%2e%2e/package.json'), 403);
      } finally {
        if (srv) await srv.close();
        await fs.rm(tmpDist, { recursive: true, force: true });
      }

      return {
        coreBuildMissingRejected: true,
        coreContractRejected: true,
        studioBuildMissingRejected: true,
        zeroTestsRejected: true,
        studioServerSecurityVerified: true,
      };
    })
  );

  const ok = gates.every((g) => g.status === 'pass');
  const durationMs = Date.now() - overallStart;
  return {
    mode: 'self-test',
    harnessOnly,
    ok,
    durationMs,
    gates,
    coverageSummary,
  };
}
