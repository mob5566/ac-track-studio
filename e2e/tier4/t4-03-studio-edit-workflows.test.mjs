import { createHash } from 'node:crypto';
import { defineTest } from '../lib/registry.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const UTF8_DECODER = new TextDecoder('utf-8');
const UTF8_ENCODER = new TextEncoder();

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function asFilesMap(bundle) {
  return bundle.files instanceof Map ? bundle.files : new Map(Object.entries(bundle.files));
}

function readUtf8(files, relPath) {
  const raw = files.get(relPath);
  if (!raw) throw new Error(`Expected bundle file "${relPath}" to exist`);
  return UTF8_DECODER.decode(raw);
}

function writeUtf8(files, relPath, text) {
  files.set(relPath, UTF8_ENCODER.encode(text));
}

function extractModelsIniFiles(modelsIniText) {
  const files = [];
  for (const match of modelsIniText.matchAll(/^\s*FILE\s*=\s*(.+?)\s*$/gim)) {
    files.push(match[1].trim());
  }
  return files;
}

function assertBaseKn5Unchanged(assert, originalBytes, exportedBytes, label = 'base .kn5') {
  assert.ok(exportedBytes instanceof Uint8Array && exportedBytes.byteLength > 0, `${label} must exist in export`);
  assert.equal(exportedBytes.byteLength, originalBytes.byteLength, `${label} byte length changed`);
  assert.equal(sha256Hex(exportedBytes), sha256Hex(originalBytes), `${label} SHA-256 must remain byte-identical`);
}

function collectAllUnencryptedKn5Info(bundle, core, fixtures) {
  const files = asFilesMap(bundle);
  const allNodeNames = new Set();
  const parsedKn5s = new Map();
  const encryptedKn5s = [];
  for (const [relPath, bytes] of files.entries()) {
    if (!relPath.toLowerCase().endsWith('.kn5')) continue;
    const coreRes = core.parseKn5(bytes);
    const binRes = fixtures.inspectKn5Binary(bytes);
    if (coreRes.ok) {
      parsedKn5s.set(relPath, { coreRes, binRes, bytes });
      for (const n of binRes.nodeNames) allNodeNames.add(n);
    } else if (coreRes.encrypted) {
      encryptedKn5s.push(relPath);
    } else {
      throw new Error(`Unexpected unparseable KN5 "${relPath}": ${coreRes.error}`);
    }
  }
  return { allNodeNames, parsedKn5s, encryptedKn5s };
}

function makeTransform(tx = 0, ty = 0, tz = 0) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1];
}

function makeDummy(name, [x, y, z], children = []) {
  return { nodeClass: 1, name, active: 1, transform: makeTransform(x, y, z), children };
}

function makeRoadRingMesh(name, materialId, { radius = 80, innerOffset = -6, outerOffset = 6, segments = 320, y = 0, isVisible = 1, isRenderable = 1 } = {}) {
  const vertices = [];
  const indices = [];
  const centerX = -radius;
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const rIn = radius + innerOffset;
    const rOut = radius + outerOffset;
    vertices.push(
      { pos: [centerX + cos * rIn, y, sin * rIn], normal: [0, 1, 0], uv: [0, i * 0.5], tangent: [-sin, 0, cos] },
      { pos: [centerX + cos * rOut, y, sin * rOut], normal: [0, 1, 0], uv: [1, i * 0.5], tangent: [-sin, 0, cos] }
    );
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }
  return {
    nodeClass: 2,
    name,
    active: 1,
    castShadows: isRenderable ? 1 : 0,
    isVisible,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [centerX, y, 0],
    boundingSphereRadius: radius + Math.abs(outerOffset) + 4,
    isRenderable,
    children: [],
  };
}

function makePitStripMesh(
  name = '1PIT',
  materialId = 2,
  { xCenter = -13, halfWidth = 5.0, zStart = -40, rows = 40, rowLength = 2.0, y = 0.0, isVisible = 1, isRenderable = 1 } = {}
) {
  const vertices = [];
  const indices = [];
  for (let i = 0; i <= rows; i++) {
    const z = zStart + i * rowLength;
    const vCoord = i / rows;
    vertices.push(
      { pos: [xCenter - halfWidth, y, z], normal: [0, 1, 0], uv: [0, vCoord], tangent: [1, 0, 0] },
      { pos: [xCenter + halfWidth, y, z], normal: [0, 1, 0], uv: [1, vCoord], tangent: [1, 0, 0] }
    );
  }
  for (let i = 0; i < rows; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const zCenter = zStart + (rows * rowLength) / 2;
  const radius = Math.hypot(halfWidth, (rows * rowLength) / 2);
  return {
    nodeClass: 2,
    name,
    active: 1,
    castShadows: 0,
    isVisible,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [xCenter, y, zCenter],
    boundingSphereRadius: radius,
    isRenderable,
    children: [],
  };
}

function assertEmbeddedCustomTexture(
  assert,
  kn5Bytes,
  kn5Bin,
  core,
  { namePattern, width, height, rgb, tolerance = 30, label }
) {
  const verifyTexture = (tex, strict) => {
    if (tex.type === 0 || !(tex.dataLength > 0)) {
      if (strict) {
        assert.fail(
          `${label}: matched texture "${tex.name}" must be active with dataLength > 0 (type=${tex.type}, dataLength=${tex.dataLength})`
        );
      }
      return false;
    }
    const raw = kn5Bytes.subarray(tex.dataOffset, tex.dataOffset + tex.dataLength);
    const isPng =
      raw.byteLength >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47;
    const isDds =
      raw.byteLength >= 4 && raw[0] === 0x44 && raw[1] === 0x44 && raw[2] === 0x53 && raw[3] === 0x20;
    if (!isPng && !isDds) {
      if (strict) {
        assert.fail(
          `${label}: matched texture "${tex.name}" has unrecognized/corrupt magic bytes (${Array.from(raw.subarray(0, 8))})`
        );
      }
      return false;
    }
    const dec = isPng ? core.decodePng(raw) : core.decodeDds(raw);
    if (strict) {
      assert.equal(dec.width, width, `${label}: texture "${tex.name}" width mismatch`);
      assert.equal(dec.height, height, `${label}: texture "${tex.name}" height mismatch`);
    }
    if (dec.width !== width || dec.height !== height) return false;
    const mid = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const r = dec.data[mid];
    const g = dec.data[mid + 1];
    const b = dec.data[mid + 2];
    const colorOk =
      Math.abs(r - rgb[0]) <= tolerance &&
      Math.abs(g - rgb[1]) <= tolerance &&
      Math.abs(b - rgb[2]) <= tolerance;
    if (strict) {
      assert.equal(
        colorOk,
        true,
        `${label}: texture "${tex.name}" center pixel RGB (${r},${g},${b}) must match (${rgb.join(',')}) ±${tolerance}`
      );
    }
    return colorOk;
  };

  const namedMatches = kn5Bin.textures.filter((t) => namePattern.test(t.name));
  if (namedMatches.length > 0) {
    let verified = false;
    for (const tex of namedMatches) {
      if (verifyTexture(tex, namedMatches.length === 1)) {
        verified = true;
        break;
      }
    }
    assert.equal(
      verified,
      true,
      `${label}: named texture(s) [${namedMatches.map((t) => t.name).join(', ')}] failed deep decode/dimension/RGB check`
    );
    return;
  }

  let verified = false;
  for (const tex of kn5Bin.textures) {
    if (verifyTexture(tex, false)) {
      verified = true;
      break;
    }
  }
  assert.equal(
    verified,
    true,
    `${label}: uploaded ${width}x${height} RGB(${rgb.join(',')}) texture must be embedded and decodable in KN5 (textures: [${kn5Bin.textures.map((t) => t.name).join(', ')}])`
  );
}

async function installWebglLossMonitor(ui) {
  await ui.addInitScript(() => {
    window.__e2eWebglContextLost = 0;
    window.addEventListener(
      'webglcontextlost',
      () => {
        window.__e2eWebglContextLost = (window.__e2eWebglContextLost || 0) + 1;
      },
      true
    );
  });
}

async function waitTwoFrames(ui) {
  await ui.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
}

async function bootStudio(ui, assert, { installMonitor = true } = {}) {
  if (installMonitor) await installWebglLossMonitor(ui);
  await ui.goto('/', { waitUntil: 'networkidle', timeoutMs: 25_000 });
  await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
  await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });
  const glInfo = await ui.probeWebGL2();
  assert.equal(glInfo.supported, true, 'Headless Chromium WebGL2 must be supported');
  await waitTwoFrames(ui);
}

async function assertStudioHealthy(ui, assert) {
  await ui.assertNoPageErrors();
  const lost = await ui.evaluate(() => window.__e2eWebglContextLost || 0);
  assert.equal(lost, 0, 'WebGL2 context must not be lost during test execution');
}

async function getToggleState(ui, testId) {
  return ui.evaluate((tid) => {
    const el = document.querySelector(`[data-testid=${JSON.stringify(tid)}]`);
    if (!el) throw new Error(`Toggle [data-testid="${tid}"] not found`);
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      return Boolean(el.checked);
    }
    const aria =
      el.getAttribute('aria-checked') ??
      el.getAttribute('aria-pressed') ??
      el.getAttribute('data-active') ??
      el.getAttribute('data-checked');
    if (aria !== null) return aria === 'true' || aria === '1';
    return el.classList.contains('active') || el.classList.contains('checked');
  }, testId);
}

async function setToggleState(ui, testId, desired) {
  const isCheckbox = await ui.evaluate((tid) => {
    const el = document.querySelector(`[data-testid=${JSON.stringify(tid)}]`);
    return Boolean(el && el.tagName === 'INPUT' && el.type === 'checkbox');
  }, testId);
  if (isCheckbox) {
    await ui.setCheckedTestId(testId, Boolean(desired));
  } else {
    const cur = await getToggleState(ui, testId);
    if (cur !== Boolean(desired)) {
      await ui.clickTestId(testId);
    }
  }
  await waitTwoFrames(ui);
}

async function readEditMode(ui) {
  return ui.evaluate(() => {
    const el = document.querySelector('[data-testid="edit-mode-badge"]');
    if (!el) return null;
    const raw = (
      el.getAttribute('data-mode') ||
      el.getAttribute('data-value') ||
      el.getAttribute('data-state') ||
      el.textContent ||
      ''
    )
      .trim()
      .toLowerCase();
    if (raw.includes('encrypted') || raw.includes('readonly') || raw.includes('read-only')) {
      return 'encrypted-readonly';
    }
    if (raw.includes('direct')) return 'direct';
    if (raw.includes('overlay')) return 'overlay';
    return raw;
  });
}

async function waitForOutlinerNodes(ui, timeoutMs = 15_000) {
  await ui.clickTestId('tab-outliner');
  await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs });
  await ui.waitForFunction(
    () => document.querySelectorAll('[data-testid^="outliner-node-"]').length > 0,
    undefined,
    { timeoutMs }
  );
}

async function placeAcObjectOnRoad(ui, assert, objectType, expectedPrefix) {
  await ui.clickTestId('tab-outliner');
  await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 10_000 });

  const nodeSelector = `[data-testid^="outliner-node-${expectedPrefix}"]`;
  const beforeCount = await ui.count(nodeSelector);

  const readPlacerBtnSig = () =>
    ui.evaluate(() => {
      const btn = document.querySelector('[data-testid="btn-place-ac-object"]');
      if (!btn) return null;
      return {
        ariaPressed: btn.getAttribute('aria-pressed'),
        dataActive: btn.getAttribute('data-active'),
        dataState: btn.getAttribute('data-state'),
        hasActiveClass: btn.classList.contains('active'),
        className: btn.className || '',
        text: (btn.textContent || '').trim(),
      };
    });
  const isExplicitlyArmed = (sig) =>
    Boolean(sig && (sig.ariaPressed === 'true' || sig.dataActive === 'true' || sig.hasActiveClass));

  await ui.selectTestId('ac-object-type-select', objectType);
  const beforeSig = await readPlacerBtnSig();
  await ui.clickTestId('btn-place-ac-object');
  await waitTwoFrames(ui);

  if ((await ui.count(nodeSelector)) > beforeCount) {
    return ui.count(nodeSelector);
  }

  const armedSig = await readPlacerBtnSig();
  const hasExplicitArmed = isExplicitlyArmed(armedSig);
  const beforeSigJson = JSON.stringify(beforeSig);
  const sigChangedOnArm = armedSig !== null && JSON.stringify(armedSig) !== beforeSigJson;

  const box = await ui.evaluate(() => {
    const el = document.querySelector('[data-testid="viewport-canvas"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
  assert.ok(box && box.width > 0 && box.height > 0, 'viewport-canvas must have positive dimensions');

  const probeFracs = [
    [0.5, 0.5], [0.5, 0.6], [0.5, 0.42],
    [0.45, 0.55], [0.55, 0.55], [0.4, 0.5], [0.6, 0.5],
    [0.5, 0.72], [0.5, 0.3], [0.35, 0.62], [0.65, 0.62],
    [0.3, 0.5], [0.7, 0.5],
  ];

  for (const [fx, fy] of probeFracs) {
    await ui.clickTestId('viewport-canvas', {
      position: { x: Math.round(box.width * fx), y: Math.round(box.height * fy) },
    });
    await waitTwoFrames(ui);
    const cur = await ui.count(nodeSelector);
    if (cur > beforeCount) return cur;

    if (hasExplicitArmed || sigChangedOnArm) {
      const curSig = await readPlacerBtnSig();
      const disarmed = hasExplicitArmed
        ? !isExplicitlyArmed(curSig)
        : curSig !== null && JSON.stringify(curSig) === beforeSigJson;
      if (disarmed) {
        await ui.clickTestId('btn-place-ac-object');
        await waitTwoFrames(ui);
      }
    }
  }

  const finalCount = await ui.count(nodeSelector);
  assert.ok(
    finalCount > beforeCount,
    `Placing ${objectType} must create outliner node matching ${nodeSelector} (before=${beforeCount}, after=${finalCount})`
  );
  return finalCount;
}

async function readValidatorErrorCount(ui, assert) {
  const text = await ui.getTextTestId('validator-error-count');
  const m = /\d+/.exec(text);
  assert.ok(m, `Expected numeric validator-error-count, got "${text}"`);
  return Number(m[0]);
}

async function readValidatorStatusValid(ui) {
  return ui.evaluate(() => {
    const el = document.querySelector('[data-testid="validator-status-badge"]');
    if (!el) return false;
    const attr = (el.getAttribute('data-valid') || el.getAttribute('data-status') || '').toLowerCase();
    if (attr === 'true' || attr === 'valid' || attr === 'pass' || attr === 'ok') return true;
    if (attr === 'false' || attr === 'invalid' || attr === 'error' || attr === 'fail') return false;
    const txt = (el.textContent || '').trim().toLowerCase();
    return /\b(valid|pass|passed|ok|clean|compliant)\b/.test(txt) && !/\b(invalid|fail|failed|error|errors)\b/.test(txt);
  });
}

async function runValidatorAutoFixLoop(ui, assert, { maxIterations = 25 } = {}) {
  await ui.clickTestId('tab-validator');
  await ui.waitForTestId('validator-issue-list', { state: 'visible', timeoutMs: 10_000 });

  const btnSelector = '[data-testid="validator-issue-list"] [data-testid^="validator-autofix-btn-"]';
  const clickedFixIds = [];

  for (let iter = 0; iter < maxIterations; iter++) {
    const errCount = await readValidatorErrorCount(ui, assert);
    const btnCount = await ui.count(btnSelector);
    if (errCount === 0 || btnCount === 0) break;

    const target = await ui.evaluate((sel) => {
      const btns = Array.from(document.querySelectorAll(sel));
      const actionable = btns.find((b) => !b.disabled && b.offsetParent !== null);
      return actionable ? { testId: actionable.getAttribute('data-testid') } : null;
    }, btnSelector);
    if (!target || !target.testId) break;

    clickedFixIds.push(target.testId);
    await ui.clickTestId(target.testId);

    await ui.waitForFunction(
      ({ sel, prevBtns, prevErrs, prevId }) => {
        const btns = Array.from(document.querySelectorAll(sel));
        const countEl = document.querySelector('[data-testid="validator-error-count"]');
        const m = countEl ? /\d+/.exec(countEl.textContent || '') : null;
        const curErrs = m ? Number(m[0]) : -1;
        const firstId = btns[0]?.getAttribute('data-testid') ?? null;
        return btns.length !== prevBtns || curErrs !== prevErrs || firstId !== prevId;
      },
      { sel: btnSelector, prevBtns: btnCount, prevErrs: errCount, prevId: target.testId },
      { timeoutMs: 10_000 }
    );
  }

  return {
    clickedFixIds,
    finalErrorCount: await readValidatorErrorCount(ui, assert),
    statusValid: await readValidatorStatusValid(ui),
  };
}

function buildShowDirectoryPickerMockScript(rootName, initialFilesMap) {
  const serializedFiles = {};
  for (const [relPath, raw] of initialFilesMap.entries()) {
    const clean = String(relPath).replace(/^\/+/, '');
    const buf = Buffer.isBuffer(raw)
      ? raw
      : ArrayBuffer.isView(raw)
        ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
        : Buffer.from(raw);
    serializedFiles[clean] = buf.toString('base64');
  }

  const payloadJson = JSON.stringify({ rootName: String(rootName), files: serializedFiles });

  return `(() => {
    const INIT = ${payloadJson};

    function base64ToU8(b64) {
      if (!b64) return new Uint8Array(0);
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    function u8ToBase64(u8) {
      let bin = '';
      const CHUNK = 0x2000;
      for (let i = 0; i < u8.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
      }
      return btoa(bin);
    }

    function guessMime(name) {
      const lower = String(name).toLowerCase();
      if (lower.endsWith('.json')) return 'application/json';
      if (lower.endsWith('.ini') || lower.endsWith('.txt')) return 'text/plain';
      if (lower.endsWith('.png')) return 'image/png';
      return 'application/octet-stream';
    }

    async function chunkToU8(data) {
      if (data === null || data === undefined) return new Uint8Array(0);
      if (typeof data === 'string') return new TextEncoder().encode(data);
      if (data instanceof Uint8Array) return data.slice();
      if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
      }
      if (data instanceof ArrayBuffer) return new Uint8Array(data).slice();
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        return new Uint8Array(await data.arrayBuffer());
      }
      throw new TypeError('Unsupported FileSystemWritableFileStream write payload');
    }

    class MemWritable {
      constructor(fileNode, keepExistingData) {
        this._node = fileNode;
        this._buf = keepExistingData ? fileNode.bytes.slice() : new Uint8Array(0);
        this._pos = 0;
        this._closed = false;
      }
      _assertOpen() {
        if (this._closed) {
          throw new DOMException('Writable stream is already closed', 'InvalidStateError');
        }
      }
      async seek(position) {
        this._assertOpen();
        const p = Number(position);
        if (!Number.isFinite(p) || p < 0) {
          throw new DOMException('Invalid seek position', 'SyntaxError');
        }
        this._pos = Math.floor(p);
      }
      async truncate(size) {
        this._assertOpen();
        const s = Math.max(0, Math.floor(Number(size) || 0));
        const next = new Uint8Array(s);
        next.set(this._buf.subarray(0, Math.min(s, this._buf.length)), 0);
        this._buf = next;
        if (this._pos > s) this._pos = s;
      }
      async write(data) {
        this._assertOpen();
        if (
          data &&
          typeof data === 'object' &&
          !(data instanceof Uint8Array) &&
          !ArrayBuffer.isView(data) &&
          !(data instanceof ArrayBuffer) &&
          !(typeof Blob !== 'undefined' && data instanceof Blob) &&
          typeof data.type === 'string'
        ) {
          if (data.type === 'seek') {
            await this.seek(data.position);
            return;
          }
          if (data.type === 'truncate') {
            await this.truncate(data.size);
            return;
          }
          if (data.type === 'write') {
            if (data.position !== undefined && data.position !== null) {
              await this.seek(data.position);
            }
            data = data.data;
          }
        }
        const chunk = await chunkToU8(data);
        const end = this._pos + chunk.length;
        if (end > this._buf.length) {
          const grown = new Uint8Array(end);
          grown.set(this._buf, 0);
          this._buf = grown;
        }
        this._buf.set(chunk, this._pos);
        this._pos = end;
      }
      async close() {
        this._assertOpen();
        this._node.bytes = this._buf.slice();
        this._node.lastModified = Date.now();
        this._closed = true;
      }
      async abort() {
        this._closed = true;
      }
    }

    class MemFileHandle {
      constructor(node) {
        this._node = node;
        this.kind = 'file';
        this.name = node.name;
      }
      async getFile() {
        return new File([this._node.bytes.slice()], this._node.name, {
          type: guessMime(this._node.name),
          lastModified: this._node.lastModified,
        });
      }
      async createWritable(options = {}) {
        return new MemWritable(this._node, Boolean(options && options.keepExistingData));
      }
      async queryPermission() { return 'granted'; }
      async requestPermission() { return 'granted'; }
      async isSameEntry(other) { return Boolean(other && other._node === this._node); }
    }

    class MemDirHandle {
      constructor(node) {
        this._node = node;
        this.kind = 'directory';
        this.name = node.name;
      }
      async getDirectoryHandle(name, options = {}) {
        const key = String(name);
        if (!key || key === '.' || key === '..' || key.includes('/')) {
          throw new TypeError('Invalid directory name: ' + key);
        }
        const existing = this._node.children.get(key);
        if (existing) {
          if (existing.kind !== 'directory') {
            throw new DOMException('Entry "' + key + '" is a file', 'TypeMismatchError');
          }
          return new MemDirHandle(existing);
        }
        if (options && options.create) {
          const created = { kind: 'directory', name: key, children: new Map() };
          this._node.children.set(key, created);
          return new MemDirHandle(created);
        }
        throw new DOMException('Directory "' + key + '" not found', 'NotFoundError');
      }
      async getFileHandle(name, options = {}) {
        const key = String(name);
        if (!key || key === '.' || key === '..' || key.includes('/')) {
          throw new TypeError('Invalid file name: ' + key);
        }
        const existing = this._node.children.get(key);
        if (existing) {
          if (existing.kind !== 'file') {
            throw new DOMException('Entry "' + key + '" is a directory', 'TypeMismatchError');
          }
          return new MemFileHandle(existing);
        }
        if (options && options.create) {
          const created = { kind: 'file', name: key, bytes: new Uint8Array(0), lastModified: Date.now() };
          this._node.children.set(key, created);
          return new MemFileHandle(created);
        }
        throw new DOMException('File "' + key + '" not found', 'NotFoundError');
      }
      async removeEntry(name, options = {}) {
        const key = String(name);
        const existing = this._node.children.get(key);
        if (!existing) throw new DOMException('Entry "' + key + '" not found', 'NotFoundError');
        if (existing.kind === 'directory' && existing.children.size > 0 && !(options && options.recursive)) {
          throw new DOMException('Directory "' + key + '" is not empty', 'InvalidModificationError');
        }
        this._node.children.delete(key);
      }
      async *entries() {
        for (const [k, child] of this._node.children.entries()) {
          yield [k, child.kind === 'directory' ? new MemDirHandle(child) : new MemFileHandle(child)];
        }
      }
      async *values() {
        for (const [, child] of this._node.children.entries()) {
          yield child.kind === 'directory' ? new MemDirHandle(child) : new MemFileHandle(child);
        }
      }
      async *keys() {
        for (const k of this._node.children.keys()) yield k;
      }
      [Symbol.asyncIterator]() { return this.entries(); }
      async resolve(possibleDescendant) {
        if (!possibleDescendant || !possibleDescendant._node) return null;
        const target = possibleDescendant._node;
        if (target === this._node) return [];
        const walk = (node, prefix) => {
          for (const [k, child] of node.children.entries()) {
            const next = prefix.concat(k);
            if (child === target) return next;
            if (child.kind === 'directory') {
              const found = walk(child, next);
              if (found) return found;
            }
          }
          return null;
        };
        return walk(this._node, []);
      }
      async queryPermission() { return 'granted'; }
      async requestPermission() { return 'granted'; }
      async isSameEntry(other) { return Boolean(other && other._node === this._node); }
    }

    const rootNode = { kind: 'directory', name: INIT.rootName, children: new Map() };
    for (const [relPath, b64] of Object.entries(INIT.files)) {
      const parts = relPath.split('/').filter(Boolean);
      let cur = rootNode;
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        let next = cur.children.get(seg);
        if (!next) {
          next = { kind: 'directory', name: seg, children: new Map() };
          cur.children.set(seg, next);
        }
        cur = next;
      }
      const fileName = parts[parts.length - 1];
      cur.children.set(fileName, {
        kind: 'file',
        name: fileName,
        bytes: base64ToU8(b64),
        lastModified: Date.now(),
      });
    }

    const rootHandle = new MemDirHandle(rootNode);
    window.__e2ePickerCalls = [];
    window.showDirectoryPicker = async (options) => {
      window.__e2ePickerCalls.push(options ?? null);
      return rootHandle;
    };

    window.__e2eFsSnapshot = () => {
      const out = {};
      const walk = (node, prefix) => {
        for (const [k, child] of node.children.entries()) {
          const p = prefix ? prefix + '/' + k : k;
          if (child.kind === 'directory') walk(child, p);
          else out[p] = u8ToBase64(child.bytes);
        }
      };
      walk(rootNode, '');
      return out;
    };
  })();`;
}

// ============================================================================
// T4-10 (hybrid): Existing Track Safe Overlay + Spawns + Surfaces + CSP
// ============================================================================
defineTest({
  id: 'T4-10',
  tier: 4,
  features: [2, 7, 9, 10, 13, 22, 23],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Existing track Safe Overlay + spawns + surfaces.ini + CSP GrassFX/RainFX/Lights keeps base KN5 untouched',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, [
      'unpackTrackZip',
      'parseKn5',
      'parseModelsIni',
      'parseSurfacesIni',
      'parseExtConfigIni',
    ]);

    const origBundle = fixtures.buildValidTrackBundle({ trackId: 't410_safe_overlay', pitboxes: 2 });
    const origFiles = asFilesMap(origBundle);
    const origKn5 = origFiles.get('t410_safe_overlay.kn5');
    const origSurfacesCount = core.parseSurfacesIni(readUtf8(origFiles, 'data/surfaces.ini')).length;
    const origKn5Nodes = new Set(fixtures.inspectKn5Binary(origKn5).nodeNames);
    const origPitCount = Array.from(origKn5Nodes).filter((n) => /^AC_PIT_\d+$/.test(n)).length;
    const origStartCount = Array.from(origKn5Nodes).filter((n) => /^AC_START_\d+$/.test(n)).length;
    const zipBytes = fixtures.buildValidTrackZip({ bundle: origBundle });

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't410_safe_overlay.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await waitForOutlinerNodes(ui);
    assert.equal(await readEditMode(ui), 'overlay');

    await placeAcObjectOnRoad(ui, assert, 'AC_PIT', 'AC_PIT');
    await placeAcObjectOnRoad(ui, assert, 'AC_START', 'AC_START');

    await ui.clickTestId('tab-surfaces');
    await ui.clickTestId('surfaces-add-btn');

    await ui.clickTestId('tab-csp');
    await setToggleState(ui, 'csp-enable-grassfx', true);
    await setToggleState(ui, 'csp-enable-rainfx', true);
    await setToggleState(ui, 'csp-enable-lights', true);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const rawZip = fixtures.inspectZip(dl.bytes);
    for (const p of rawZip.paths) {
      assert.ok(p.startsWith('t410_safe_overlay/'));
      assert.equal(p.startsWith('t410_safe_overlay/t410_safe_overlay/'), false);
    }

    const unpacked = core.unpackTrackZip(dl.bytes);
    const uFiles = asFilesMap(unpacked);

    assertBaseKn5Unchanged(assert, origKn5, uFiles.get('t410_safe_overlay.kn5'), 't410_safe_overlay.kn5');

    const modelsPath = Array.from(uFiles.keys()).find((k) => /^models(_[a-z0-9_]+)?\.ini$/i.test(k));
    assert.ok(modelsPath, 'Safe Overlay export must emit models.ini or models_<layout>.ini');
    const modelsText = readUtf8(uFiles, modelsPath);
    assert.ok(core.parseModelsIni(modelsText));
    const refs = extractModelsIniFiles(modelsText);
    assert.ok(refs.includes('t410_safe_overlay.kn5'));
    const overlayRef = refs.find((r) => r !== 't410_safe_overlay.kn5');
    assert.ok(overlayRef && uFiles.has(overlayRef), `${modelsPath} must reference existing additive overlay .kn5`);

    const ovBytes = uFiles.get(overlayRef);
    assert.equal(core.parseKn5(ovBytes).ok, true);
    assert.equal(fixtures.inspectKn5Binary(ovBytes).exactEof, true);

    const { allNodeNames } = collectAllUnencryptedKn5Info(unpacked, core, fixtures);
    const totalPits = Array.from(allNodeNames).filter((n) => /^AC_PIT_\d+$/.test(n)).length;
    const totalStarts = Array.from(allNodeNames).filter((n) => /^AC_START_\d+$/.test(n)).length;
    assert.ok(totalPits > origPitCount, `Expected new AC_PIT spawn in combined scene (orig=${origPitCount}, now=${totalPits})`);
    assert.ok(totalStarts > origStartCount, `Expected new AC_START spawn in combined scene (orig=${origStartCount}, now=${totalStarts})`);

    const surfaces = core.parseSurfacesIni(readUtf8(uFiles, 'data/surfaces.ini'));
    assert.ok(surfaces.length > origSurfacesCount, 'Added surface must persist in data/surfaces.ini');

    const extText = readUtf8(uFiles, 'extension/ext_config.ini');
    assert.ok(core.parseExtConfigIni(extText));
    assert.match(extText, /\[GRASS_FX\]/i);
    assert.match(extText, /\[RAIN_FX\]/i);
    assert.match(extText, /\[LIGHT_SERIES/i);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-11 (hybrid): Direct KN5 Unlock -> Shader & Custom Texture -> Repack Verify
// ============================================================================
defineTest({
  id: 'T4-11',
  tier: 4,
  features: [3, 5, 13, 17, 22],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Direct KN5 unlock -> Outliner shader (ksPerPixelNM) & custom texture replacement -> Node parseKn5 verify',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'decodePng', 'decodeDds']);

    const origBundle = fixtures.buildValidTrackBundle({ trackId: 't411_direct_edit', pitboxes: 4 });
    const origKn5 = asFilesMap(origBundle).get('t411_direct_edit.kn5');
    const origSha = sha256Hex(origKn5);
    const zipBytes = fixtures.buildValidTrackZip({ bundle: origBundle });

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't411_direct_edit.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await waitForOutlinerNodes(ui);
    assert.equal(await readEditMode(ui), 'overlay');

    await ui.clickTestId('btn-toggle-direct-edit');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="edit-mode-badge"]');
        return ((el?.getAttribute('data-mode') || el?.textContent || '')).toLowerCase().includes('direct');
      },
      undefined,
      { timeoutMs: 10_000 }
    );

    const hasVisRoad = (await ui.count('[data-testid="outliner-node-VIS_ROAD"]')) > 0;
    await ui.clickTestId(hasVisRoad ? 'outliner-node-VIS_ROAD' : 'outliner-node-1ROAD');
    await ui.waitForTestId('material-inspector', { state: 'visible', timeoutMs: 10_000 });

    await ui.selectTestId('material-shader-select', 'ksPerPixelNM');

    const customPng = fixtures.buildPng({ width: 32, height: 32, color: [25, 225, 45, 255] });
    await ui.uploadBytesToTestId('texture-upload-input', {
      filename: 't411_road_override.png',
      bytes: customPng,
      mimeType: 'image/png',
    });
    await waitTwoFrames(ui);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const repackedKn5 = asFilesMap(bundle).get('t411_direct_edit.kn5');
    assert.ok(repackedKn5 instanceof Uint8Array && repackedKn5.byteLength > 0);
    assert.notEqual(
      sha256Hex(repackedKn5),
      origSha,
      'Direct KN5 edit must actually repack and modify t411_direct_edit.kn5'
    );

    const kn5Bin = fixtures.inspectKn5Binary(repackedKn5);
    const kn5Core = core.parseKn5(repackedKn5);
    assert.equal(kn5Bin.valid, true, `Repacked KN5 invalid: ${kn5Bin.error}`);
    assert.equal(kn5Bin.exactEof, true);
    assert.equal(kn5Bin.version, 5);
    assert.equal(kn5Core.ok, true);
    assert.equal(kn5Core.bytesRead, repackedKn5.byteLength);

    assert.ok(
      kn5Bin.materials.some((m) => m.shaderName === 'ksPerPixelNM'),
      'Repacked KN5 must persist ksPerPixelNM shader'
    );

    assertEmbeddedCustomTexture(assert, repackedKn5, kn5Bin, core, {
      namePattern: /t411_road_override/i,
      width: 32,
      height: 32,
      rgb: [25, 225, 45],
      label: 'T4-11 custom 32x32 green PNG',
    });

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-12 (hybrid): Encrypted KN5ENC v6 Read-Only Workflow + Overlay/CSP Export
// ============================================================================
defineTest({
  id: 'T4-12',
  tier: 4,
  features: [2, 3, 10, 13, 22, 23],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Encrypted KN5ENC track: graceful read-only banner + locked direct edit + overlay/CSP export',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, [
      'unpackTrackZip',
      'parseKn5',
      'parseUiTrackJson',
      'parseExtConfigIni',
      'parseModelsIni',
    ]);

    const origBundle = fixtures.buildValidTrackBundle({ trackId: 't412_kn5enc', pitboxes: 4 });
    const encKn5 = fixtures.buildKn5Enc({ variant: 'v6' });
    asFilesMap(origBundle).set('t412_kn5enc.kn5', encKn5);
    const zipBytes = fixtures.buildValidTrackZip({ bundle: origBundle });

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't412_kn5enc.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await ui.waitForTestId('encrypted-kn5-banner', { state: 'visible', timeoutMs: 15_000 });
    assert.equal(await readEditMode(ui), 'encrypted-readonly');

    const disabledAttr = await ui.getAttributeTestId('btn-toggle-direct-edit', 'disabled');
    if (disabledAttr === null) {
      await ui.clickTestId('btn-toggle-direct-edit');
      await waitTwoFrames(ui);
      assert.equal(await readEditMode(ui), 'encrypted-readonly');
    }

    await ui.clickTestId('tab-ui-meta');
    await ui.fillTestId('ui-track-name-input', 'T412 Encrypted Safe Track');
    await ui.press('ui-track-name-input', 'Enter');

    await ui.clickTestId('tab-csp');
    await setToggleState(ui, 'csp-enable-rainfx', true);
    await setToggleState(ui, 'csp-enable-lights', true);

    await placeAcObjectOnRoad(ui, assert, 'AC_PIT', 'AC_PIT');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const uFiles = asFilesMap(bundle);

    assertBaseKn5Unchanged(assert, encKn5, uFiles.get('t412_kn5enc.kn5'), 'encrypted KN5ENC');
    const encRes = core.parseKn5(uFiles.get('t412_kn5enc.kn5'));
    assert.equal(encRes.ok, false);
    assert.equal(encRes.encrypted, true);

    const uiObj = core.parseUiTrackJson(readUtf8(uFiles, 'ui/ui_track.json'));
    assert.equal(uiObj.name, 'T412 Encrypted Safe Track');

    const extText = readUtf8(uFiles, 'extension/ext_config.ini');
    assert.ok(core.parseExtConfigIni(extText));
    assert.match(extText, /\[RAIN_FX\]/i);
    assert.match(extText, /\[LIGHT_SERIES/i);

    const modelsPath = Array.from(uFiles.keys()).find((k) => /^models(_[a-z0-9_]+)?\.ini$/i.test(k));
    assert.ok(modelsPath, 'Encrypted overlay export must include models*.ini');
    const modelsText = readUtf8(uFiles, modelsPath);
    assert.ok(core.parseModelsIni(modelsText));
    const refs = extractModelsIniFiles(modelsText);
    assert.ok(
      refs.includes('t412_kn5enc.kn5'),
      `${modelsPath} must reference encrypted base t412_kn5enc.kn5 (found: ${JSON.stringify(refs)})`
    );
    const overlayRef = refs.find((r) => r !== 't412_kn5enc.kn5');
    assert.ok(overlayRef && uFiles.has(overlayRef), 'Encrypted overlay export must include additive overlay .kn5');
    assert.equal(core.parseKn5(uFiles.get(overlayRef)).ok, true);
    assert.equal(fixtures.inspectKn5Binary(uFiles.get(overlayRef)).exactEof, true);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-13 (hybrid): Road-Snapping Placer + Validator HUD One-Click Auto-Fix Loop
// ============================================================================
defineTest({
  id: 'T4-13',
  tier: 4,
  features: [7, 9, 12, 13, 22, 23],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Special-object road snapper + Validator HUD one-click auto-fix loop remediates broken track to 0 errors',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, [
      'parseKn5',
      'validateTrackBundle',
      'packTrackZip',
      'unpackTrackZip',
      'parseUiTrackJson',
      'parseSurfacesIni',
    ]);

    const brokenBundle = fixtures.buildValidTrackBundle({ trackId: 't413_broken', pitboxes: 1 });
    const bFiles = asFilesMap(brokenBundle);

    // Build KN5 cleanly omitting AC_HOTLAP_START_0 while retaining road, pit, start & timing gate
    const noHotlapKn5 = fixtures.buildKn5({
      version: 5,
      layout: 'circuit',
      rootNode: makeDummy('ROOT', [0, 0, 0], [
        makeRoadRingMesh('1ROAD', 0, { isVisible: 0, isRenderable: 0 }),
        makeRoadRingMesh('VIS_ROAD', 0, { y: 0.01, isVisible: 1, isRenderable: 1 }),
        makeRoadRingMesh('1GRASS', 1, { innerOffset: 6, outerOffset: 16, y: -0.02 }),
        makePitStripMesh('1PIT', 2),
        makeDummy('AC_PIT_0', [-13, 0.5, -20]),
        makeDummy('AC_START_0', [-2.2, 0.5, -6]),
        makeDummy('AC_TIME_0_L', [6, 0.5, 0]),
        makeDummy('AC_TIME_0_R', [-6, 0.5, 0]),
      ]),
    });
    assert.equal(core.parseKn5(noHotlapKn5).ok, true);
    bFiles.set('t413_broken.kn5', noHotlapKn5);

    const brokenSurfaces = [
      '[SURFACE_0]',
      'KEY=PIT',
      'FRICTION=0.96',
      'DAMPING=0',
      'WAV=',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0',
      'IS_VALID_TRACK=1',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0',
      'SIN_LENGTH=0',
      'IS_PITLANE=1',
      'VIBRATION_GAIN=0',
      'VIBRATION_LENGTH=0',
      '',
      '[SURFACE_1]',
      'KEY=ROAD',
      'FRICTION=0.98',
      'DAMPING=0',
      'WAV=',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0',
      'IS_VALID_TRACK=1',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0',
      'SIN_LENGTH=0',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0',
      'VIBRATION_LENGTH=0',
      '',
      '[SURFACE_2]',
      'KEY=GRASS',
      'FRICTION=0.6',
      'DAMPING=0.1',
      'WAV=grass.wav',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0.5',
      'IS_VALID_TRACK=0',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0.02',
      'SIN_LENGTH=0.5',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0.2',
      'VIBRATION_LENGTH=0.5',
      '',
    ].join('\n');
    writeUtf8(bFiles, 'data/surfaces.ini', brokenSurfaces);

    const uiObj = JSON.parse(readUtf8(bFiles, 'ui/ui_track.json'));
    uiObj.pitboxes = '6';
    writeUtf8(bFiles, 'ui/ui_track.json', JSON.stringify(uiObj, null, 2));

    const preReport = core.validateTrackBundle(brokenBundle, { target: 'vanilla' });
    assert.equal(preReport.valid, false);
    assert.ok(preReport.errors.length >= 2, `Expected >= 2 initial errors, got ${preReport.errors.length}`);

    const zipBytes = core.packTrackZip(brokenBundle);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't413_broken.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await waitForOutlinerNodes(ui);
    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-error-count', { state: 'visible', timeoutMs: 10_000 });
    assert.ok((await readValidatorErrorCount(ui, assert)) > 0, 'Validator HUD must display errors for broken track');

    await placeAcObjectOnRoad(ui, assert, 'AC_HOTLAP_START', 'AC_HOTLAP_START');

    const fixRes = await runValidatorAutoFixLoop(ui, assert);
    assert.ok(fixRes.clickedFixIds.length >= 1, 'Expected >= 1 auto-fix action clicked');
    assert.equal(fixRes.finalErrorCount, 0, 'Validator HUD errors must reach 0 after auto-fix loop');
    assert.equal(fixRes.statusValid, true, 'Validator HUD status badge must report valid');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const uFiles = asFilesMap(bundle);

    const finalReport = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(finalReport.valid, true, `Exported remediated bundle failed validation: ${JSON.stringify(finalReport.errors)}`);
    assert.equal(finalReport.errors.length, 0);

    const { allNodeNames } = collectAllUnencryptedKn5Info(bundle, core, fixtures);
    assert.ok(allNodeNames.has('AC_HOTLAP_START_0'), 'Remediated bundle must include AC_HOTLAP_START_0');
    const acPitCount = Array.from(allNodeNames).filter((n) => /^AC_PIT_\d+$/.test(n)).length;

    const finalUi = core.parseUiTrackJson(readUtf8(uFiles, 'ui/ui_track.json'));
    assert.ok(Number(finalUi.pitboxes) >= 1 && Number(finalUi.pitboxes) <= acPitCount);

    const finalSurfaces = readUtf8(uFiles, 'data/surfaces.ini');
    const parsedSurfaces = core.parseSurfacesIni(finalSurfaces);
    assert.ok(Array.isArray(parsedSurfaces) && parsedSurfaces.length >= 3, 'data/surfaces.ini must parse to >= 3 surfaces');
    const roadIdx = parsedSurfaces.findIndex((s) => String(s?.key ?? s?.KEY ?? '').toUpperCase() === 'ROAD');
    const pitIdx = parsedSurfaces.findIndex((s) => String(s?.key ?? s?.KEY ?? '').toUpperCase() === 'PIT');
    const grassSurf = parsedSurfaces.find((s) => String(s?.key ?? s?.KEY ?? '').toUpperCase() === 'GRASS');
    assert.ok(roadIdx >= 0 && pitIdx >= 0, 'data/surfaces.ini must define both ROAD and PIT');
    assert.ok(pitIdx > roadIdx, `PIT (idx=${pitIdx}) must appear after ROAD (idx=${roadIdx}) in data/surfaces.ini`);
    assert.ok(grassSurf, 'data/surfaces.ini must define GRASS');
    const grassBft = Number(grassSurf.blackFlagTime ?? grassSurf.BLACK_FLAG_TIME);
    assert.ok(
      Number.isFinite(grassBft) && grassBft > 0,
      `GRASS surface BLACK_FLAG_TIME must be > 0 after auto-fix, got ${grassBft}`
    );
    assert.ok(finalSurfaces.search(/KEY\s*=\s*PIT/i) > finalSurfaces.search(/KEY\s*=\s*ROAD/i));
    assert.doesNotMatch(
      finalSurfaces,
      /KEY\s*=\s*GRASS[^\[]*BLACK_FLAG_TIME\s*=\s*0(?:\.0+)?\s*(?:\r?\n|$)/i,
      'GRASS section in data/surfaces.ini must not have BLACK_FLAG_TIME=0'
    );

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-14 (hybrid): Direct Track Folder Read/Write via Mocked showDirectoryPicker
// ============================================================================
defineTest({
  id: 'T4-14',
  tier: 4,
  features: [10, 13, 22, 23],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Direct track folder read/write via mocked window.showDirectoryPicker preserves base KN5',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['parseUiTrackJson', 'parseExtConfigIni', 'parseKn5']);

    const origBundle = fixtures.buildValidTrackBundle({ trackId: 't414_folder_track', pitboxes: 4 });
    const origFiles = asFilesMap(origBundle);
    const origKn5 = origFiles.get('t414_folder_track.kn5');

    // Inject BOTH monitors BEFORE first navigation
    await installWebglLossMonitor(ui);
    await ui.addInitScript(buildShowDirectoryPickerMockScript('t414_folder_track', origFiles));
    await bootStudio(ui, assert, { installMonitor: false });

    await ui.clickTestId('mode-edit-btn');
    await ui.clickTestId('btn-import-track-folder');

    await waitForOutlinerNodes(ui);
    const pickerCalls = await ui.evaluate(() => (window.__e2ePickerCalls || []).length);
    assert.ok(pickerCalls >= 1, 'btn-import-track-folder must invoke window.showDirectoryPicker');

    await ui.clickTestId('tab-ui-meta');
    await ui.fillTestId('ui-track-name-input', 'T414 Direct Folder Edited');
    await ui.press('ui-track-name-input', 'Enter');

    await ui.clickTestId('tab-csp');
    await setToggleState(ui, 'csp-enable-grassfx', true);

    await ui.clickTestId('btn-export-folder');

    await ui.waitForFunction(
      () => {
        if (typeof window.__e2eFsSnapshot !== 'function') return false;
        const snap = window.__e2eFsSnapshot();
        const keys = Object.keys(snap);
        for (const uiKey of keys) {
          if (uiKey !== 'ui/ui_track.json' && !uiKey.endsWith('/ui/ui_track.json')) continue;
          const prefix = uiKey.slice(0, uiKey.length - 'ui/ui_track.json'.length);
          const extKey = `${prefix}extension/ext_config.ini`;
          const kn5Key = `${prefix}t414_folder_track.kn5`;
          if (!snap[extKey] || !snap[kn5Key]) continue;
          try {
            const uiText = atob(snap[uiKey]);
            if (uiText.includes('T414 Direct Folder Edited')) return true;
          } catch {
            // Keep polling if file is mid-write
          }
        }
        return false;
      },
      undefined,
      { timeoutMs: 20_000 }
    );

    const snapB64 = await ui.evaluate(() => window.__e2eFsSnapshot());
    const snapMap = new Map();
    for (const [k, b64] of Object.entries(snapB64)) {
      snapMap.set(k, new Uint8Array(Buffer.from(b64, 'base64')));
    }

    const uiCandidates = Array.from(snapMap.keys()).filter(
      (k) => k === 'ui/ui_track.json' || k.endsWith('/ui/ui_track.json')
    );
    const uiKey = uiCandidates.find((k) => readUtf8(snapMap, k).includes('T414 Direct Folder Edited'));
    assert.ok(
      uiKey,
      `Exported virtual directory must contain updated ui/ui_track.json (candidates: ${JSON.stringify(uiCandidates)})`
    );
    const exportPrefix = uiKey.slice(0, uiKey.length - 'ui/ui_track.json'.length);
    const extKey = `${exportPrefix}extension/ext_config.ini`;
    const kn5Key = `${exportPrefix}t414_folder_track.kn5`;

    assert.ok(snapMap.has(extKey), `Exported virtual directory must contain ${extKey}`);
    assert.ok(snapMap.has(kn5Key), `Exported virtual directory must contain ${kn5Key}`);

    const uiObj = core.parseUiTrackJson(readUtf8(snapMap, uiKey));
    assert.equal(uiObj.name, 'T414 Direct Folder Edited');

    const extText = readUtf8(snapMap, extKey);
    assert.ok(core.parseExtConfigIni(extText));
    assert.match(extText, /\[GRASS_FX\]/i);

    const exportedKn5 = snapMap.get(kn5Key);
    assertBaseKn5Unchanged(assert, origKn5, exportedKn5, 't414_folder_track.kn5');
    assert.equal(core.parseKn5(exportedKn5).ok, true);
    assert.equal(fixtures.inspectKn5Binary(exportedKn5).exactEof, true);

    await assertStudioHealthy(ui, assert);
  },
});
