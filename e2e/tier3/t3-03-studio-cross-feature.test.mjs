import { createHash } from 'node:crypto';
import { defineTest } from '../lib/registry.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const UTF8_DECODER = new TextDecoder('utf-8');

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

function extractModelsIniFiles(modelsIniText) {
  const files = [];
  for (const match of modelsIniText.matchAll(/^\s*FILE\s*=\s*(.+?)\s*$/gim)) {
    files.push(match[1].trim());
  }
  return files;
}

function readMapParams(mapIni) {
  const p = mapIni?.parameters ?? mapIni?.PARAMETERS ?? mapIni ?? {};
  return {
    WIDTH: Number(p.WIDTH ?? p.width),
    HEIGHT: Number(p.HEIGHT ?? p.height),
    SCALE_FACTOR: Number(p.SCALE_FACTOR ?? p.scaleFactor),
  };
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

async function bootStudio(ui, assert) {
  await installWebglLossMonitor(ui);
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

function assertBaseKn5Unchanged(assert, originalBytes, exportedBytes, label = 'base .kn5') {
  assert.ok(exportedBytes instanceof Uint8Array && exportedBytes.byteLength > 0, `${label} must exist in export`);
  assert.equal(exportedBytes.byteLength, originalBytes.byteLength, `${label} byte length changed`);
  assert.equal(sha256Hex(exportedBytes), sha256Hex(originalBytes), `${label} SHA-256 must remain byte-identical`);
}

async function armAutosaveObserver(ui) {
  await ui.evaluate(() => {
    const el = document.querySelector('[data-testid="autosave-status"]');
    window.__e2eAutosaveMutations = 0;
    window.__e2eAutosaveSawPending = false;
    window.__e2eAutosaveInitialText = (el?.textContent || '').trim();
    window.__e2eAutosaveInitialAttr = el?.getAttribute('data-saved-at') || el?.getAttribute('data-status') || '';
    if (window.__e2eAutosaveObs) window.__e2eAutosaveObs.disconnect();
    if (el) {
      const obs = new MutationObserver(() => {
        window.__e2eAutosaveMutations += 1;
        const txt = (el.textContent || '').trim().toLowerCase();
        if (/(saving|pending|dirty|unsaved)/.test(txt)) window.__e2eAutosaveSawPending = true;
      });
      obs.observe(el, { childList: true, characterData: true, subtree: true, attributes: true });
      window.__e2eAutosaveObs = obs;
    }
  });
}

async function waitForAutosaveCommitted(ui, { markerText = null, timeoutMs = 15_000, pollIntervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'no poll completed';

  while (Date.now() <= deadline) {
    const res = await ui.evaluate(
      async ({ marker }) => {
        const el = document.querySelector('[data-testid="autosave-status"]');
        if (!el) return { committed: false, reason: 'autosave-status element not found' };
        const txt = (el.textContent || '').trim();
        const lower = txt.toLowerCase();
        const attrStatus = (el.getAttribute('data-status') || '').toLowerCase();
        const isPending =
          /(saving|pending|dirty|unsaved|error|failed)/.test(lower) ||
          attrStatus === 'saving' ||
          attrStatus === 'error';
        const isSaved = !isPending && (/(saved|synced|persisted|ok)/.test(lower) || attrStatus === 'saved');
        if (!isSaved) {
          return { committed: false, reason: `status not saved (text="${txt}", data-status="${attrStatus}")` };
        }

        const curAttr = el.getAttribute('data-saved-at') || attrStatus;
        const domObservedCommit =
          window.__e2eAutosaveMutations > 0 ||
          window.__e2eAutosaveSawPending ||
          txt !== window.__e2eAutosaveInitialText ||
          curAttr !== window.__e2eAutosaveInitialAttr;

        if (!marker && domObservedCommit) {
          return { committed: true, reason: 'dom-observed-no-marker' };
        }

        let idbAvailable = false;
        let idbHasAnyRecords = false;
        let idbHasInspectableRecords = false;
        let idbMatchedMarker = false;

        const checkValue = (v, target) => {
          if (v == null) return { inspectable: false, matched: false };
          if (typeof v === 'string') {
            return { inspectable: true, matched: v.includes(target) };
          }
          if (v instanceof Uint8Array || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) {
            const u8 = v instanceof ArrayBuffer
              ? new Uint8Array(v)
              : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
            const isCompressed =
              (u8.length >= 2 && u8[0] === 0x50 && u8[1] === 0x4b) ||
              (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b);
            if (!isCompressed) {
              try {
                const decoded = new TextDecoder('utf-8', { fatal: false }).decode(u8);
                if (decoded.includes(target)) return { inspectable: true, matched: true };
                if (decoded.trim().startsWith('{') || decoded.trim().startsWith('[')) {
                  return { inspectable: true, matched: false };
                }
              } catch {
                // Opaque binary
              }
            }
            return { inspectable: false, matched: false };
          }
          if (typeof Blob !== 'undefined' && v instanceof Blob) {
            return { inspectable: false, matched: false };
          }
          if (typeof v === 'object') {
            try {
              const s = JSON.stringify(v);
              if (typeof s === 'string' && s.length > 2) {
                return { inspectable: true, matched: s.includes(target) };
              }
            } catch {
              // Non-JSON object
            }
          }
          return { inspectable: false, matched: false };
        };

        if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
          idbAvailable = true;
          const dbs = await indexedDB.databases();
          for (const info of dbs) {
            if (!info.name) continue;
            const dbRes = await new Promise((resolve) => {
              const req = indexedDB.open(info.name);
              req.onerror = () => resolve({ hasRecords: false, inspectable: false, matched: false });
              req.onsuccess = () => {
                const db = req.result;
                const stores = Array.from(db.objectStoreNames);
                if (stores.length === 0) {
                  db.close();
                  resolve({ hasRecords: false, inspectable: false, matched: false });
                  return;
                }
                try {
                  const tx = db.transaction(stores, 'readonly');
                  let hasRecords = false;
                  let inspectable = false;
                  let matched = false;
                  let remaining = stores.length;
                  for (const sName of stores) {
                    const getAllReq = tx.objectStore(sName).getAll();
                    getAllReq.onsuccess = () => {
                      const vals = getAllReq.result || [];
                      if (vals.length > 0) {
                        hasRecords = true;
                        if (!marker) {
                          matched = true;
                        } else {
                          for (const v of vals) {
                            const r = checkValue(v, marker);
                            if (r.inspectable) inspectable = true;
                            if (r.matched) matched = true;
                          }
                        }
                      }
                      remaining -= 1;
                      if (remaining === 0) {
                        db.close();
                        resolve({ hasRecords, inspectable, matched });
                      }
                    };
                    getAllReq.onerror = () => {
                      remaining -= 1;
                      if (remaining === 0) {
                        db.close();
                        resolve({ hasRecords, inspectable, matched });
                      }
                    };
                  }
                } catch {
                  db.close();
                  resolve({ hasRecords: false, inspectable: false, matched: false });
                }
              };
            });
            if (dbRes.hasRecords) idbHasAnyRecords = true;
            if (dbRes.inspectable) idbHasInspectableRecords = true;
            if (dbRes.matched) {
              idbMatchedMarker = true;
              break;
            }
          }
        }

        if (idbMatchedMarker) {
          return { committed: true, reason: 'idb-marker-matched' };
        }

        if (marker) {
          // NEVER fall back to domObservedCommit when IDB has inspectable records lacking marker
          if (idbAvailable && idbHasInspectableRecords) {
            return {
              committed: false,
              reason: `IDB has inspectable records but marker "${marker}" not yet persisted`,
            };
          }
          if (idbAvailable && idbHasAnyRecords && !idbHasInspectableRecords && domObservedCommit) {
            return { committed: true, reason: 'idb-opaque-binary+dom-observed' };
          }
          if (!idbAvailable && domObservedCommit) {
            return { committed: true, reason: 'no-idb-databases-api+dom-observed' };
          }
          return {
            committed: false,
            reason: `waiting for IDB persistence of "${marker}" (hasRecords=${idbHasAnyRecords}, domObserved=${domObservedCommit})`,
          };
        }

        return {
          committed: domObservedCommit || idbHasAnyRecords,
          reason: `no-marker (domObserved=${domObservedCommit}, hasRecords=${idbHasAnyRecords})`,
        };
      },
      { marker: markerText }
    );

    if (res && res.committed) return;
    lastReason = res?.reason || 'unknown';
    if (Date.now() + pollIntervalMs > deadline) break;
    await ui.waitForTimeout(pollIntervalMs);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for autosave commit` +
      (markerText ? ` (marker="${markerText}")` : '') +
      `: ${lastReason}`
  );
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

async function readValidatorErrorCount(ui, assert) {
  const text = await ui.getTextTestId('validator-error-count');
  const m = /\d+/.exec(text);
  assert.ok(m, `Expected numeric validator-error-count, got "${text}"`);
  return Number(m[0]);
}

async function readValidatorWarningCount(ui, assert) {
  const text = await ui.getTextTestId('validator-warning-count');
  const m = /\d+/.exec(text);
  assert.ok(m, `Expected numeric validator-warning-count, got "${text}"`);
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

// ============================================================================
// T3-18 (ui): Template load + pit toggle + node elevation/banking syncs canvases
// ============================================================================
defineTest({
  id: 'T3-18',
  tier: 3,
  features: [14, 15, 19, 20],
  kind: 'ui',
  timeoutMs: 60_000,
  title: 'Template load + pit lane toggle + spline node elevation/banking syncs 2D, profile & 3D canvases',
  fn: async ({ assert, ui }) => {
    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.waitForTestId('plan-2d-canvas', { state: 'visible', timeoutMs: 10_000 });
    await ui.waitForTestId('elevation-profile-canvas', { state: 'visible', timeoutMs: 10_000 });

    const vpBefore = await ui.inspectCanvas('viewport-canvas');
    const planBefore = await ui.inspectCanvas('plan-2d-canvas');
    const profBefore = await ui.inspectCanvas('elevation-profile-canvas');
    assert.equal(vpBefore.isBlank, false, '3D viewport-canvas must render non-blank');
    assert.equal(planBefore.isBlank, false, '2D plan-2d-canvas must render non-blank');
    assert.equal(profBefore.isBlank, false, 'elevation-profile-canvas must render non-blank');

    await setToggleState(ui, 'toggle-pit-lane', false);
    await setToggleState(ui, 'toggle-pit-lane', true);

    await ui.clickTestId('btn-add-node');
    await ui.fillTestId('node-inspector-y', '18');
    await ui.press('node-inspector-y', 'Enter');
    await ui.fillTestId('node-inspector-banking', '12');
    await ui.press('node-inspector-banking', 'Enter');
    await waitTwoFrames(ui);

    const yVal = Number(await ui.getValueTestId('node-inspector-y'));
    const bankVal = Number(await ui.getValueTestId('node-inspector-banking'));
    assert.ok(Math.abs(yVal - 18) < 0.2, `Expected node-inspector-y ~18, got ${yVal}`);
    assert.ok(Math.abs(bankVal - 12) < 0.2, `Expected node-inspector-banking ~12, got ${bankVal}`);

    const vpAfter = await ui.inspectCanvas('viewport-canvas');
    const planAfter = await ui.inspectCanvas('plan-2d-canvas');
    const profAfter = await ui.inspectCanvas('elevation-profile-canvas');
    assert.equal(vpAfter.isBlank, false);
    assert.equal(planAfter.isBlank, false);
    assert.equal(profAfter.isBlank, false);

    const vpDiff = await ui.compareCanvasPngs(vpBefore.pngBytes, vpAfter.pngBytes);
    const planDiff = await ui.compareCanvasPngs(planBefore.pngBytes, planAfter.pngBytes);
    const profDiff = await ui.compareCanvasPngs(profBefore.pngBytes, profAfter.pngBytes);
    assert.ok(
      vpDiff.changedPixelRatio > 0 || planDiff.changedPixelRatio > 0 || profDiff.changedPixelRatio > 0,
      'Editing node elevation/banking must update rendered Studio canvases'
    );

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-19 (ui): Kerb/wall ranges + physics overlay + undo/redo + IndexedDB reload
// ============================================================================
defineTest({
  id: 'T3-19',
  tier: 3,
  features: [14, 16, 20, 21],
  kind: 'ui',
  timeoutMs: 60_000,
  title: 'Kerb & wall ranges + physics overlay + undo/redo persist through IndexedDB autosave reload',
  fn: async ({ assert, fixtures, ui }) => {
    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.clickTestId('btn-add-kerb-range');
    await ui.clickTestId('btn-add-wall-range');
    await waitTwoFrames(ui);

    const vpNoOverlay = await ui.inspectCanvas('viewport-canvas');
    await setToggleState(ui, 'toggle-physics-overlay', true);
    const vpOverlay = await ui.inspectCanvas('viewport-canvas');
    assert.equal(vpOverlay.isBlank, false, 'Viewport with physics overlay must remain non-blank');
    const overlayDiff = await ui.compareCanvasPngs(vpNoOverlay.pngBytes, vpOverlay.pngBytes);
    assert.ok(overlayDiff.changedPixelRatio > 0, 'Toggling physics overlay must visibly change 3D viewport');
    await setToggleState(ui, 'toggle-physics-overlay', false);

    const initialWidth = Number(await ui.getValueTestId('node-inspector-width'));
    await ui.fillTestId('node-inspector-width', '16.5');
    await ui.press('node-inspector-width', 'Enter');
    await waitTwoFrames(ui);

    await ui.clickTestId('btn-undo');
    await waitTwoFrames(ui);
    const afterUndo = Number(await ui.getValueTestId('node-inspector-width'));
    assert.ok(
      Math.abs(afterUndo - initialWidth) < 0.2,
      `Undo must revert width to ${initialWidth}, got ${afterUndo}`
    );

    await ui.clickTestId('btn-redo');
    await waitTwoFrames(ui);
    const afterRedo = Number(await ui.getValueTestId('node-inspector-width'));
    assert.ok(Math.abs(afterRedo - 16.5) < 0.2, `Redo must restore width to 16.5, got ${afterRedo}`);

    await ui.clickTestId('tab-ui-meta');
    await armAutosaveObserver(ui);
    await ui.fillTestId('ui-track-name-input', 'T319 Kerb Wall Recovery');
    await ui.press('ui-track-name-input', 'Enter');
    await waitForAutosaveCommitted(ui, { markerText: 'T319 Kerb Wall Recovery' });

    await ui.reload({ waitUntil: 'networkidle', timeoutMs: 25_000 });
    await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForFunction(
      ({ expected }) => {
        const el = document.querySelector('[data-testid="ui-track-name-input"]');
        return Boolean(el && el.value === expected);
      },
      { expected: 'T319 Kerb Wall Recovery' },
      { timeoutMs: 10_000 }
    );
    const recoveredName = await ui.getValueTestId('ui-track-name-input');
    assert.equal(recoveredName, 'T319 Kerb Wall Recovery', 'IndexedDB autosave must recover track name after reload');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const rawZip = fixtures.inspectZip(dl.bytes);
    const kn5EntryPath = rawZip.paths.find((p) => p.toLowerCase().endsWith('.kn5'));
    assert.ok(kn5EntryPath, 'Exported CM ZIP must contain a .kn5 binary');
    const kn5Bin = fixtures.inspectKn5Binary(rawZip.entries.get(kn5EntryPath));
    assert.equal(kn5Bin.valid, true, `Exported KN5 invalid: ${kn5Bin.error}`);
    assert.equal(kn5Bin.exactEof, true);
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]ROAD/i.test(n)), 'Exported KN5 must include 1ROAD*');
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]KERB/i.test(n)), 'Exported KN5 must include 1KERB*');
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]WALL/i.test(n)), 'Exported KN5 must include 1WALL*');

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-20 (hybrid): Starter template CM ZIP switches KN5 textures DDS vs PNG
// ============================================================================
defineTest({
  id: 'T3-20',
  tier: 3,
  features: [13, 17, 19, 20],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'Starter template CM ZIP export switches embedded KN5 textures cleanly between DX9 DDS and PNG',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'validateTrackBundle']);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.selectTestId('export-texture-format-select', 'dds');
    const dlDds = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });

    await ui.selectTestId('export-texture-format-select', 'png');
    const dlPng = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });

    const ddsBundle = core.unpackTrackZip(dlDds.bytes);
    const ddsFiles = asFilesMap(ddsBundle);
    const ddsKn5 = ddsFiles.get(`${ddsBundle.trackId}.kn5`);
    assert.equal(core.parseKn5(ddsKn5).ok, true);
    const ddsBin = fixtures.inspectKn5Binary(ddsKn5);
    assert.equal(ddsBin.exactEof, true);
    const ddsActiveTextures = ddsBin.textures.filter((t) => t.type !== 0);
    assert.ok(ddsActiveTextures.length >= 2, 'DDS export must embed >= 2 active textures');
    for (const tex of ddsActiveTextures) {
      const raw = ddsKn5.subarray(tex.dataOffset, tex.dataOffset + tex.dataLength);
      const info = fixtures.inspectDds(raw);
      assert.equal(info.valid, true, `DDS export texture "${tex.name}" invalid: ${info.error}`);
      assert.equal(info.isDx10, false, `DDS export texture "${tex.name}" must be DX9`);
      assert.ok(info.mipCount > 1, `DDS export texture "${tex.name}" must have mipmaps`);
    }
    assert.equal(core.validateTrackBundle(ddsBundle, { target: 'vanilla' }).valid, true);

    const pngBundle = core.unpackTrackZip(dlPng.bytes);
    const pngFiles = asFilesMap(pngBundle);
    const pngKn5 = pngFiles.get(`${pngBundle.trackId}.kn5`);
    assert.equal(core.parseKn5(pngKn5).ok, true);
    const pngBin = fixtures.inspectKn5Binary(pngKn5);
    assert.equal(pngBin.exactEof, true);
    const pngActiveTextures = pngBin.textures.filter((t) => t.type !== 0);
    assert.ok(pngActiveTextures.length >= 2, 'PNG export must embed >= 2 active textures');
    for (const tex of pngActiveTextures) {
      const raw = pngKn5.subarray(tex.dataOffset, tex.dataOffset + tex.dataLength);
      const info = fixtures.inspectPng(raw);
      assert.equal(info.valid, true, `PNG export texture "${tex.name}" invalid: ${info.error}`);
    }
    assert.equal(core.validateTrackBundle(pngBundle, { target: 'vanilla' }).valid, true);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-21 (hybrid): Existing track Safe Overlay + CSP GrassFX/RainFX/Lights preserves SHA-256
// ============================================================================
defineTest({
  id: 'T3-21',
  tier: 3,
  features: [2, 10, 13, 22],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'Existing track Safe Overlay mode + CSP GrassFX/RainFX/Lights preserves base KN5 SHA-256',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'parseModelsIni', 'parseExtConfigIni']);

    const origBundle = fixtures.buildValidTrackBundle({ trackId: 't321_overlay', pitboxes: 4 });
    const origKn5 = asFilesMap(origBundle).get('t321_overlay.kn5');
    const zipBytes = fixtures.buildValidTrackZip({ bundle: origBundle });

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't321_overlay.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await waitForOutlinerNodes(ui);
    assert.equal(await readEditMode(ui), 'overlay', 'Existing track must open in Safe Overlay mode by default');

    await placeAcObjectOnRoad(ui, assert, 'AC_PIT', 'AC_PIT');

    await ui.clickTestId('tab-csp');
    await setToggleState(ui, 'csp-enable-grassfx', true);
    await setToggleState(ui, 'csp-enable-rainfx', true);
    await setToggleState(ui, 'csp-enable-lights', true);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const rawZip = fixtures.inspectZip(dl.bytes);
    assert.ok(rawZip.paths.every((p) => p.startsWith('t321_overlay/') && !p.startsWith('t321_overlay/t321_overlay/')));

    const unpacked = core.unpackTrackZip(dl.bytes);
    const uFiles = asFilesMap(unpacked);
    assertBaseKn5Unchanged(assert, origKn5, uFiles.get('t321_overlay.kn5'), 't321_overlay.kn5');

    const extText = readUtf8(uFiles, 'extension/ext_config.ini');
    assert.ok(core.parseExtConfigIni(extText));
    assert.match(extText, /\[GRASS_FX\]/i);
    assert.match(extText, /\[RAIN_FX\]/i);
    assert.match(extText, /\[LIGHT_SERIES/i);

    const modelsPath = Array.from(uFiles.keys()).find((k) => /^models(_[a-z0-9_]+)?\.ini$/i.test(k));
    assert.ok(modelsPath, 'Safe Overlay export must emit models.ini or models_<layout>.ini');
    const modelsText = readUtf8(uFiles, modelsPath);
    assert.ok(core.parseModelsIni(modelsText));
    const refs = extractModelsIniFiles(modelsText);
    assert.ok(refs.includes('t321_overlay.kn5'), `${modelsPath} must reference base t321_overlay.kn5`);
    const overlayRef = refs.find((r) => r !== 't321_overlay.kn5');
    assert.ok(overlayRef && uFiles.has(overlayRef), `${modelsPath} must reference existing additive overlay .kn5`);
    const ovBytes = uFiles.get(overlayRef);
    assert.equal(core.parseKn5(ovBytes).ok, true);
    assert.equal(fixtures.inspectKn5Binary(ovBytes).exactEof, true);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-22 (hybrid): Direct KN5 unlock + outliner shader + custom PNG -> GLB & repacked KN5
// ============================================================================
defineTest({
  id: 'T3-22',
  tier: 3,
  features: [5, 11, 17, 22],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'Direct KN5 unlock + outliner shader switch + custom PNG upload exports valid GLB & repacked KN5',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'decodePng', 'decodeDds']);

    const zipBytes = fixtures.buildValidTrackZip({ trackId: 't322_direct', pitboxes: 4 });

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't322_direct.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await waitForOutlinerNodes(ui);
    assert.equal(await readEditMode(ui), 'overlay');

    await ui.clickTestId('btn-toggle-direct-edit');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="edit-mode-badge"]');
        const raw = ((el?.getAttribute('data-mode') || el?.textContent || '')).toLowerCase();
        return raw.includes('direct');
      },
      undefined,
      { timeoutMs: 10_000 }
    );

    const hasVisRoad = (await ui.count('[data-testid="outliner-node-VIS_ROAD"]')) > 0;
    await ui.clickTestId(hasVisRoad ? 'outliner-node-VIS_ROAD' : 'outliner-node-1ROAD');
    await ui.waitForTestId('material-inspector', { state: 'visible', timeoutMs: 10_000 });

    await ui.selectTestId('material-shader-select', 'ksPerPixelNM');

    const customPng = fixtures.buildPng({ width: 32, height: 32, color: [20, 210, 235, 255] });
    await ui.uploadBytesToTestId('texture-upload-input', {
      filename: 't322_custom.png',
      bytes: customPng,
      mimeType: 'image/png',
    });
    await waitTwoFrames(ui);

    const glbDl = await ui.expectDownloadByTestId('btn-export-glb', { timeoutMs: 30_000 });
    const glb = fixtures.inspectGlb(glbDl.bytes);
    assert.equal(glb.valid, true, `GLB export invalid: ${glb.error}`);
    assert.equal(glb.magicString, 'glTF');
    assert.equal(glb.version, 2);
    assert.equal(glb.aligned4, true);
    assert.equal(glb.exactLength, true);
    assert.equal(glb.hasBinChunk, true);
    assert.ok(Array.isArray(glb.gltfJson.meshes) && glb.gltfJson.meshes.length > 0);
    assert.ok(glb.images.length >= 1, 'GLB export must embed >= 1 decoded PNG image');
    for (const img of glb.images) {
      assert.equal(img.isPng, true);
      assert.equal(img.pngValid, true);
      assert.equal(img.isDds, false);
    }

    const zipDl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const unpacked = core.unpackTrackZip(zipDl.bytes);
    const kn5Bytes = asFilesMap(unpacked).get('t322_direct.kn5');
    assert.equal(core.parseKn5(kn5Bytes).ok, true);
    const kn5Bin = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(kn5Bin.exactEof, true);
    assert.ok(
      kn5Bin.materials.some((m) => m.shaderName === 'ksPerPixelNM'),
      'Repacked KN5 must contain ksPerPixelNM shader'
    );

    assertEmbeddedCustomTexture(assert, kn5Bytes, kn5Bin, core, {
      namePattern: /t322_custom/i,
      width: 32,
      height: 32,
      rgb: [20, 210, 235],
      label: 'T3-22 custom 32x32 cyan PNG',
    });

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-23 (hybrid): Missing AC_START_0 & AC_HOTLAP_START_0 drops Validator HUD live via placer
// ============================================================================
defineTest({
  id: 'T3-23',
  tier: 3,
  features: [7, 12, 22, 23],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'Importing track missing AC_START_0 & AC_HOTLAP_START_0 drops Validator HUD errors live via placer',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['parseKn5', 'validateTrackBundle', 'packTrackZip']);

    const b = fixtures.buildValidTrackBundle({ trackId: 't323_missing_spawns', pitboxes: 2 });
    const files = asFilesMap(b);

    // Build KN5 cleanly omitting AC_START_* and AC_HOTLAP_START_0 while keeping road, pit & timing gate
    const missingSpawnsKn5 = fixtures.buildKn5({
      version: 5,
      layout: 'circuit',
      rootNode: makeDummy('ROOT', [0, 0, 0], [
        makeRoadRingMesh('1ROAD', 0, { isVisible: 0, isRenderable: 0 }),
        makeRoadRingMesh('VIS_ROAD', 0, { y: 0.01, isVisible: 1, isRenderable: 1 }),
        makeRoadRingMesh('1GRASS', 1, { innerOffset: 6, outerOffset: 16, y: -0.02 }),
        makePitStripMesh('1PIT', 2),
        makeDummy('AC_PIT_0', [-13, 0.5, -20]),
        makeDummy('AC_PIT_1', [-13, 0.5, -12]),
        makeDummy('AC_TIME_0_L', [6, 0.5, 0]),
        makeDummy('AC_TIME_0_R', [-6, 0.5, 0]),
      ]),
    });
    assert.equal(core.parseKn5(missingSpawnsKn5).ok, true);
    files.set('t323_missing_spawns.kn5', missingSpawnsKn5);

    const coreCheck = core.validateTrackBundle(b, { target: 'vanilla' });
    assert.ok(
      coreCheck.errors.length + coreCheck.warnings.length > 0,
      'Missing AC_START_0 & AC_HOTLAP_START_0 must produce validation issues'
    );

    const zipBytes = core.packTrackZip(b);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't323_missing_spawns.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await waitForOutlinerNodes(ui);
    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-issue-list', { state: 'visible', timeoutMs: 10_000 });

    const beforeErrors = await readValidatorErrorCount(ui, assert);
    const beforeWarnings = await readValidatorWarningCount(ui, assert);
    assert.ok(beforeErrors + beforeWarnings > 0, 'Validator HUD must report missing spawns before placement');

    await placeAcObjectOnRoad(ui, assert, 'AC_START', 'AC_START');
    await placeAcObjectOnRoad(ui, assert, 'AC_HOTLAP_START', 'AC_HOTLAP_START');

    await ui.clickTestId('tab-validator');
    await ui.waitForFunction(
      ({ prevTotal }) => {
        const eEl = document.querySelector('[data-testid="validator-error-count"]');
        const wEl = document.querySelector('[data-testid="validator-warning-count"]');
        const e = Number((/\d+/.exec(eEl?.textContent || '') || ['999'])[0]);
        const w = Number((/\d+/.exec(wEl?.textContent || '') || ['999'])[0]);
        return e + w < prevTotal;
      },
      { prevTotal: beforeErrors + beforeWarnings },
      { timeoutMs: 10_000 }
    );

    const afterErrors = await readValidatorErrorCount(ui, assert);
    const afterWarnings = await readValidatorWarningCount(ui, assert);
    assert.ok(afterErrors <= beforeErrors);
    assert.ok(
      afterErrors + afterWarnings < beforeErrors + beforeWarnings,
      `Validator issues must decrease after placing spawns (before=${beforeErrors}e/${beforeWarnings}w, after=${afterErrors}e/${afterWarnings}w)`
    );

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-24 (hybrid): UI metadata + pitboxes mismatch + surfaces + Validator HUD auto-fix
// ============================================================================
defineTest({
  id: 'T3-24',
  tier: 3,
  features: [9, 12, 18, 23],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'UI metadata + pitboxes mismatch + surfaces edit + Validator HUD auto-fix exports consistent bundle',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, [
      'unpackTrackZip',
      'parseUiTrackJson',
      'parseSurfacesIni',
      'parseMapIni',
      'validateTrackBundle',
    ]);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.clickTestId('tab-ui-meta');
    await ui.fillTestId('ui-track-name-input', 'T324 Validated Circuit');
    await ui.press('ui-track-name-input', 'Enter');
    await ui.fillTestId('ui-track-pitboxes-input', '99');
    await ui.press('ui-track-pitboxes-input', 'Enter');

    await ui.clickTestId('tab-surfaces');
    await ui.clickTestId('surfaces-add-btn');

    await ui.clickTestId('tab-validator');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="validator-error-count"]');
        const m = /\d+/.exec(el?.textContent || '');
        return m && Number(m[0]) > 0;
      },
      undefined,
      { timeoutMs: 10_000 }
    );

    const fixRes = await runValidatorAutoFixLoop(ui, assert);
    assert.ok(fixRes.clickedFixIds.length >= 1, 'Expected >= 1 Validator HUD auto-fix click');
    assert.equal(fixRes.finalErrorCount, 0, 'Validator HUD errors must drop to 0 after auto-fix loop');
    assert.equal(fixRes.statusValid, true, 'Validator HUD badge must report valid');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const files = asFilesMap(bundle);

    const kn5Bin = fixtures.inspectKn5Binary(files.get(`${bundle.trackId}.kn5`));
    const acPitCount = kn5Bin.nodeNames.filter((n) => /^AC_PIT_\d+$/.test(n)).length;

    const uiObj = core.parseUiTrackJson(readUtf8(files, 'ui/ui_track.json'));
    assert.equal(uiObj.name, 'T324 Validated Circuit');
    assert.ok(Number(uiObj.pitboxes) >= 1 && Number(uiObj.pitboxes) <= acPitCount);

    const surfaces = core.parseSurfacesIni(readUtf8(files, 'data/surfaces.ini'));
    assert.ok(Array.isArray(surfaces) && surfaces.length >= 4, 'Added surface must persist in surfaces.ini');

    const mapParams = readMapParams(core.parseMapIni(readUtf8(files, 'data/map.ini')));
    const mapPng = fixtures.inspectPng(files.get('map.png'));
    assert.equal(mapPng.valid, true);
    assert.equal(mapParams.WIDTH, mapPng.width);
    assert.equal(mapParams.HEIGHT, mapPng.height);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Exported bundle failed validation: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-25 (hybrid): Encrypted KN5ENC track shows read-only notice yet permits overlay + CSP RainFX
// ============================================================================
defineTest({
  id: 'T3-25',
  tier: 3,
  features: [3, 10, 22, 23],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'Encrypted KN5ENC track shows read-only notice yet permits overlay spawn + CSP RainFX export',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'parseExtConfigIni', 'parseModelsIni']);

    const baseBundle = fixtures.buildValidTrackBundle({ trackId: 't325_enc', pitboxes: 4 });
    const encKn5 = fixtures.buildKn5Enc({ variant: 'magic' });
    asFilesMap(baseBundle).set('t325_enc.kn5', encKn5);
    const zipBytes = fixtures.buildValidTrackZip({ bundle: baseBundle });

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't325_enc.zip',
      bytes: zipBytes,
      mimeType: 'application/zip',
    });

    await ui.waitForTestId('encrypted-kn5-banner', { state: 'visible', timeoutMs: 15_000 });
    assert.equal(await readEditMode(ui), 'encrypted-readonly');

    const disabledAttr = await ui.getAttributeTestId('btn-toggle-direct-edit', 'disabled');
    if (disabledAttr === null) {
      await ui.clickTestId('btn-toggle-direct-edit');
      await waitTwoFrames(ui);
      assert.equal(await readEditMode(ui), 'encrypted-readonly', 'Direct edit must stay locked on KN5ENC');
    }

    await placeAcObjectOnRoad(ui, assert, 'AC_PIT', 'AC_PIT');

    await ui.clickTestId('tab-csp');
    await setToggleState(ui, 'csp-enable-rainfx', true);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const unpacked = core.unpackTrackZip(dl.bytes);
    const uFiles = asFilesMap(unpacked);

    assertBaseKn5Unchanged(assert, encKn5, uFiles.get('t325_enc.kn5'), 'encrypted KN5ENC');
    const encParse = core.parseKn5(uFiles.get('t325_enc.kn5'));
    assert.equal(encParse.ok, false);
    assert.equal(encParse.encrypted, true);

    const extText = readUtf8(uFiles, 'extension/ext_config.ini');
    assert.ok(core.parseExtConfigIni(extText));
    assert.match(extText, /\[RAIN_FX\]/i);

    const modelsPath = Array.from(uFiles.keys()).find((k) => /^models(_[a-z0-9_]+)?\.ini$/i.test(k));
    assert.ok(modelsPath, 'Encrypted track overlay export must include models*.ini');
    const modelsText = readUtf8(uFiles, modelsPath);
    assert.ok(core.parseModelsIni(modelsText));
    const refs = extractModelsIniFiles(modelsText);
    assert.ok(
      refs.includes('t325_enc.kn5'),
      `${modelsPath} must reference encrypted base t325_enc.kn5 (found: ${JSON.stringify(refs)})`
    );
    const overlayRef = refs.find((r) => r !== 't325_enc.kn5');
    assert.ok(overlayRef && uFiles.has(overlayRef), 'Encrypted track overlay export must include additive overlay .kn5');
    assert.equal(core.parseKn5(uFiles.get(overlayRef)).ok, true);
    assert.equal(fixtures.inspectKn5Binary(uFiles.get(overlayRef)).exactEof, true);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T3-26 (hybrid): Mode switching Create -> .actrack -> Edit import -> Create .actrack reload
// ============================================================================
defineTest({
  id: 'T3-26',
  tier: 3,
  features: [20, 21, 22, 23],
  kind: 'hybrid',
  timeoutMs: 60_000,
  title: 'Mode switching Create -> .actrack -> Edit import -> Create .actrack reload has zero cross-mode bleed',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['parseActrackProject']);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'alpine_hillclimb');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.clickTestId('tab-ui-meta');
    await ui.fillTestId('ui-track-name-input', 'T326 Alpine Original');
    await ui.press('ui-track-name-input', 'Enter');

    await ui.clickTestId('tab-spline');
    await ui.fillTestId('node-inspector-y', '33.5');
    await ui.press('node-inspector-y', 'Enter');
    await waitTwoFrames(ui);

    const actrackDl = await ui.expectDownloadByTestId('btn-save-actrack', { timeoutMs: 20_000 });
    const parsedProj = core.parseActrackProject(actrackDl.bytes);
    assert.ok(parsedProj && typeof parsedProj === 'object', 'Saved .actrack must parse via core.parseActrackProject');

    // Switch to Edit Mode and import an unrelated existing circuit
    await ui.clickTestId('mode-edit-btn');
    const existingZip = fixtures.buildValidTrackZip({ trackId: 't326_other_existing', pitboxes: 4 });
    await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-import-track-zip', {
      filename: 't326_other_existing.zip',
      bytes: existingZip,
      mimeType: 'application/zip',
    });
    await waitForOutlinerNodes(ui);
    assert.ok((await ui.count('[data-testid^="outliner-node-"]')) > 0);

    // Switch back to Create Mode and reload saved .actrack
    await ui.clickTestId('mode-create-btn');
    await ui.waitForTestId('input-load-actrack', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-load-actrack', {
      filename: actrackDl.suggestedFilename || 't326.actrack.json',
      bytes: actrackDl.bytes,
      mimeType: 'application/json',
    });

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="ui-track-name-input"]');
        return el && el.value === 'T326 Alpine Original';
      },
      undefined,
      { timeoutMs: 10_000 }
    );
    assert.equal(await ui.getValueTestId('ui-track-name-input'), 'T326 Alpine Original');

    await ui.clickTestId('tab-spline');
    assert.equal(
      await getToggleState(ui, 'toggle-closed-loop'),
      false,
      'Reloaded Alpine Hillclimb must remain open A-to-B with zero Edit-mode contamination'
    );

    await assertStudioHealthy(ui, assert);
  },
});
