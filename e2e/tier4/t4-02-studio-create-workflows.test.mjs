import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const UTF8_DECODER = new TextDecoder('utf-8');

function asFilesMap(bundle) {
  return bundle.files instanceof Map ? bundle.files : new Map(Object.entries(bundle.files));
}

function readUtf8(files, relPath) {
  const raw = files.get(relPath);
  if (!raw) throw new Error(`Expected bundle file "${relPath}" to exist`);
  return UTF8_DECODER.decode(raw);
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

// ============================================================================
// T4-06 (hybrid): Club Circuit Studio Authoring -> Fly-Through -> Validator -> CM ZIP
// ============================================================================
defineTest({
  id: 'T4-06',
  tier: 4,
  features: [12, 13, 14, 15, 16, 19, 20],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Club Circuit Studio authoring + fly-through preview + Validator + CM ZIP Node binary verification',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'parseAiSpline', 'validateTrackBundle']);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.waitForTestId('plan-2d-canvas', { state: 'visible', timeoutMs: 10_000 });
    await ui.waitForTestId('elevation-profile-canvas', { state: 'visible', timeoutMs: 10_000 });
    assert.equal((await ui.inspectCanvas('viewport-canvas')).isBlank, false);
    assert.equal((await ui.inspectCanvas('plan-2d-canvas')).isBlank, false);
    assert.equal((await ui.inspectCanvas('elevation-profile-canvas')).isBlank, false);

    // Spline authoring edits (small relative offsets preserve valid circuit geometry)
    await ui.clickTestId('btn-add-node');
    await waitTwoFrames(ui);
    const curX = Number(await ui.getValueTestId('node-inspector-x'));
    const curY = Number(await ui.getValueTestId('node-inspector-y'));
    const curZ = Number(await ui.getValueTestId('node-inspector-z'));
    assert.ok(
      Number.isFinite(curX) && Number.isFinite(curY) && Number.isFinite(curZ),
      `Expected finite coordinates for newly added node, got (${curX}, ${curY}, ${curZ})`
    );
    await ui.fillTestId('node-inspector-x', String(Number((curX + 4).toFixed(2))));
    await ui.press('node-inspector-x', 'Enter');
    await ui.fillTestId('node-inspector-y', String(Number((curY + 3).toFixed(2))));
    await ui.press('node-inspector-y', 'Enter');
    await ui.fillTestId('node-inspector-z', String(Number((curZ + 4).toFixed(2))));
    await ui.press('node-inspector-z', 'Enter');
    await ui.fillTestId('node-inspector-width', '13');
    await ui.press('node-inspector-width', 'Enter');
    await ui.fillTestId('node-inspector-banking', '4');
    await ui.press('node-inspector-banking', 'Enter');
    await ui.clickTestId('btn-add-kerb-range');
    await ui.clickTestId('btn-add-wall-range');
    await waitTwoFrames(ui);

    // Physics overlay toggle verification
    await setToggleState(ui, 'toggle-physics-overlay', true);
    assert.equal((await ui.inspectCanvas('viewport-canvas')).isBlank, false);
    await setToggleState(ui, 'toggle-physics-overlay', false);

    // Spline fly-through preview camera animation check
    const frameA = await ui.inspectCanvas('viewport-canvas');
    await ui.clickTestId('btn-flythrough-preview');
    await ui.waitForTimeout(600);
    const frameB = await ui.inspectCanvas('viewport-canvas');
    await ui.clickTestId('btn-flythrough-preview');
    const flyDiff = await ui.compareCanvasPngs(frameA.pngBytes, frameB.pngBytes);
    assert.ok(
      flyDiff.changedPixelRatio > 0.001,
      `Fly-through preview must animate 3D camera (changedPixelRatio=${flyDiff.changedPixelRatio})`
    );

    // Validator HUD check
    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-status-badge', { state: 'visible', timeoutMs: 10_000 });
    assert.equal(await readValidatorErrorCount(ui, assert), 0, 'Authored Club Circuit must have 0 validator errors');
    assert.equal(await readValidatorStatusValid(ui), true);

    // Export CM .zip and perform full Node binary verification
    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const rawZip = fixtures.inspectZip(dl.bytes);
    const bundle = core.unpackTrackZip(dl.bytes);
    const tid = bundle.trackId;

    for (const p of rawZip.paths) {
      assert.equal(p.includes('\\'), false);
      assert.ok(p.startsWith(`${tid}/`), `ZIP entry must be under ${tid}/: ${p}`);
      assert.equal(p.startsWith(`${tid}/${tid}/`), false, `Nested track/track/ detected: ${p}`);
    }

    const files = asFilesMap(bundle);
    for (const reqFile of [
      `${tid}.kn5`,
      'ai/fast_lane.ai',
      'ai/pit_lane.ai',
      'data/surfaces.ini',
      'data/map.ini',
      'map.png',
      'ui/ui_track.json',
      'ui/outline.png',
      'ui/preview.png',
    ]) {
      assert.ok(files.has(reqFile), `Exported CM ZIP missing required file "${reqFile}"`);
    }

    const kn5Bytes = files.get(`${tid}.kn5`);
    const kn5Bin = fixtures.inspectKn5Binary(kn5Bytes);
    const kn5Core = core.parseKn5(kn5Bytes);
    assert.equal(kn5Bin.valid, true, `KN5 binary invalid: ${kn5Bin.error}`);
    assert.equal(kn5Bin.exactEof, true);
    assert.equal(kn5Bin.version, 5);
    assert.equal(kn5Core.ok, true);
    assert.equal(kn5Core.bytesRead, kn5Bytes.byteLength);

    for (const node of kn5Bin.nodes) {
      if (node.nodeClass === 2 || node.nodeClass === 3) {
        assert.ok(node.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES);
      }
      if (node.nodeClass === 2) {
        assert.ok(node.boundingSphereRadius <= AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M);
      }
    }
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]ROAD/i.test(n)));
    assert.ok(kn5Bin.nodeNames.some((n) => /^(VIS_ROAD|0ROAD)/i.test(n)));
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]KERB/i.test(n)));
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]WALL/i.test(n)));
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]PIT/i.test(n)));
    for (const reqDummy of ['AC_PIT_0', 'AC_START_0', 'AC_HOTLAP_START_0', 'AC_TIME_0_L', 'AC_TIME_0_R']) {
      assert.ok(kn5Bin.nodeNames.includes(reqDummy), `Exported KN5 missing ${reqDummy}`);
    }

    const aiBytes = files.get('ai/fast_lane.ai');
    assert.ok(core.parseAiSpline(aiBytes));
    const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(aiBin.valid, true, `fast_lane.ai invalid: ${aiBin.error}`);
    assert.equal(aiBin.version, 7);
    assert.equal(aiBin.extraCountMatches, true);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Node validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-07 (hybrid): Alpine Hillclimb A-to-B -> PNG Toggle -> CM ZIP & GLB Verify
// ============================================================================
defineTest({
  id: 'T4-07',
  tier: 4,
  features: [4, 7, 11, 13, 14, 17, 19, 20],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Alpine Hillclimb A-to-B Studio authoring + PNG texture toggle + CM ZIP & GLB binary verification',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'validateTrackBundle']);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'alpine_hillclimb');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    assert.equal(
      await getToggleState(ui, 'toggle-closed-loop'),
      false,
      'Alpine Hillclimb must load as open Point-to-Point (closed loop = false)'
    );

    await ui.fillTestId('node-inspector-y', '45');
    await ui.press('node-inspector-y', 'Enter');
    await ui.waitForTestId('elevation-profile-canvas', { state: 'visible', timeoutMs: 10_000 });
    await ui.dragOnElement('elevation-profile-canvas', {
      fromFrac: [0.5, 0.5],
      toFrac: [0.5, 0.35],
      steps: 6,
    });
    await waitTwoFrames(ui);
    assert.equal((await ui.inspectCanvas('elevation-profile-canvas')).isBlank, false);

    await ui.selectTestId('export-texture-format-select', 'png');

    const zipDl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const glbDl = await ui.expectDownloadByTestId('btn-export-glb', { timeoutMs: 30_000 });

    // Node CM .zip verification
    const bundle = core.unpackTrackZip(zipDl.bytes);
    const files = asFilesMap(bundle);
    const kn5Bytes = files.get(`${bundle.trackId}.kn5`);
    const kn5Bin = fixtures.inspectKn5Binary(kn5Bytes);
    const kn5Core = core.parseKn5(kn5Bytes);
    assert.equal(kn5Bin.valid, true);
    assert.equal(kn5Bin.exactEof, true);
    assert.equal(kn5Core.ok, true);
    assert.equal(kn5Core.bytesRead, kn5Bytes.byteLength);

    for (const gate of ['AC_AB_START_L', 'AC_AB_START_R', 'AC_AB_FINISH_L', 'AC_AB_FINISH_R']) {
      assert.ok(kn5Bin.nodeNames.includes(gate), `Hillclimb KN5 must include ${gate}`);
    }

    const activeTextures = kn5Bin.textures.filter((t) => t.type !== 0);
    assert.ok(activeTextures.length >= 2, 'PNG-mode KN5 must embed >= 2 active textures');
    for (const tex of activeTextures) {
      const raw = kn5Bytes.subarray(tex.dataOffset, tex.dataOffset + tex.dataLength);
      const pngInfo = fixtures.inspectPng(raw);
      assert.equal(pngInfo.valid, true, `PNG-mode KN5 texture "${tex.name}" must be valid PNG: ${pngInfo.error}`);
    }

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Hillclimb CM ZIP validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);

    // Node .glb verification
    const glb = fixtures.inspectGlb(glbDl.bytes);
    assert.equal(glb.valid, true, `GLB export invalid: ${glb.error}`);
    assert.equal(glb.magicString, 'glTF');
    assert.equal(glb.version, 2);
    assert.equal(glb.aligned4, true);
    assert.equal(glb.exactLength, true);
    assert.equal(glb.hasBinChunk, true);
    assert.equal(glb.gltfJson.asset.version, '2.0');
    assert.ok(Array.isArray(glb.gltfJson.meshes) && glb.gltfJson.meshes.length > 0);
    assert.ok(glb.images.length >= 1, 'GLB export must embed >= 1 decoded PNG image');
    for (const img of glb.images) {
      assert.equal(img.isPng, true);
      assert.equal(img.pngValid, true);
      assert.equal(img.isDds, false);
    }

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-08 (hybrid): Banked Oval -> Banking Edit + Pit Lane + Custom 64x64 PNG -> CM ZIP
// ============================================================================
defineTest({
  id: 'T4-08',
  tier: 4,
  features: [12, 13, 14, 15, 17, 19, 20],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Banked Oval Studio authoring + banking edit + pit lane + custom 64x64 PNG upload + CM ZIP verify',
  fn: async ({ assert, fixtures, core, ui }) => {
    requireCoreExports(core, [
      'unpackTrackZip',
      'parseKn5',
      'parseAiSpline',
      'decodePng',
      'decodeDds',
      'validateTrackBundle',
    ]);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'banked_oval');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.fillTestId('node-inspector-banking', '22');
    await ui.press('node-inspector-banking', 'Enter');
    await setToggleState(ui, 'toggle-pit-lane', true);

    const customPng = fixtures.buildPng({ width: 64, height: 64, color: [240, 20, 210, 255] });

    // Locate texture-upload-input (either visible in current tab or via outliner -> material-inspector)
    let hasUploadInput = (await ui.count('[data-testid="texture-upload-input"]')) > 0;
    if (!hasUploadInput) {
      await ui.clickTestId('tab-outliner');
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-"]').length > 0,
        undefined,
        { timeoutMs: 10_000 }
      );
      const candidateSelectors = [
        '[data-testid^="outliner-node-VIS_ROAD"]',
        '[data-testid^="outliner-node-1ROAD"]',
        '[data-testid^="outliner-node-1GRASS"]',
        '[data-testid^="outliner-node-"]',
      ];
      let targetNode = '[data-testid^="outliner-node-"]';
      for (const sel of candidateSelectors) {
        if ((await ui.count(sel)) > 0) {
          targetNode = sel;
          break;
        }
      }
      await ui.click(targetNode);
      await ui.waitForTestId('texture-upload-input', { state: 'attached', timeoutMs: 10_000 });
    }

    await ui.uploadBytesToTestId('texture-upload-input', {
      filename: 'oval_custom_64.png',
      bytes: customPng,
      mimeType: 'image/png',
    });
    await waitTwoFrames(ui);

    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-error-count', { state: 'visible', timeoutMs: 10_000 });
    assert.equal(await readValidatorErrorCount(ui, assert), 0, 'Banked Oval must have 0 validator errors');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const files = asFilesMap(bundle);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Banked Oval CM ZIP validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);

    const kn5Bytes = files.get(`${bundle.trackId}.kn5`);
    const kn5Bin = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(kn5Bin.valid, true);
    assert.equal(kn5Bin.exactEof, true);
    assert.equal(core.parseKn5(kn5Bytes).ok, true);
    assert.ok(kn5Bin.nodeNames.some((n) => /^[1-9]PIT/i.test(n)), 'Banked Oval KN5 must include 1PIT*');

    const pitAiBytes = files.get('ai/pit_lane.ai');
    assert.ok(pitAiBytes instanceof Uint8Array, 'ai/pit_lane.ai must exist when pit lane is enabled');
    assert.ok(core.parseAiSpline(pitAiBytes));
    assert.equal(fixtures.inspectAiSplineBinary(pitAiBytes).valid, true);

    assertEmbeddedCustomTexture(assert, kn5Bytes, kn5Bin, core, {
      namePattern: /oval_custom_64/i,
      width: 64,
      height: 64,
      rgb: [240, 20, 210],
      label: 'T4-08 custom 64x64 magenta PNG',
    });

    await assertStudioHealthy(ui, assert);
  },
});

// ============================================================================
// T4-09 (hybrid): Full Persistence Lifecycle (Undo/Redo, .actrack, IndexedDB)
// ============================================================================
defineTest({
  id: 'T4-09',
  tier: 4,
  features: [13, 14, 19, 20, 21],
  kind: 'hybrid',
  timeoutMs: 90_000,
  title: 'Full project persistence lifecycle: Undo/Redo + .actrack save + IndexedDB reload + .actrack restore',
  fn: async ({ assert, core, ui }) => {
    requireCoreExports(core, [
      'parseActrackProject',
      'unpackTrackZip',
      'parseUiTrackJson',
      'validateTrackBundle',
    ]);

    await bootStudio(ui, assert);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);

    await ui.clickTestId('tab-spline');
    const initialY = Number(await ui.getValueTestId('node-inspector-y'));
    await ui.fillTestId('node-inspector-y', '27.5');
    await ui.press('node-inspector-y', 'Enter');
    await waitTwoFrames(ui);

    await ui.clickTestId('btn-undo');
    await waitTwoFrames(ui);
    const undoneY = Number(await ui.getValueTestId('node-inspector-y'));
    assert.ok(Math.abs(undoneY - initialY) < 0.2, `Undo must revert Y to ${initialY}, got ${undoneY}`);

    await ui.clickTestId('btn-redo');
    await waitTwoFrames(ui);
    const redoneY = Number(await ui.getValueTestId('node-inspector-y'));
    assert.ok(Math.abs(redoneY - 27.5) < 0.2, `Redo must restore Y to 27.5, got ${redoneY}`);

    await ui.fillTestId('node-inspector-width', '15');
    await ui.press('node-inspector-width', 'Enter');
    await ui.clickTestId('btn-add-kerb-range');

    await ui.clickTestId('tab-ui-meta');
    await armAutosaveObserver(ui);
    await ui.fillTestId('ui-track-name-input', 'T409 Persistence Master');
    await ui.press('ui-track-name-input', 'Enter');

    const actrackDl = await ui.expectDownloadByTestId('btn-save-actrack', { timeoutMs: 20_000 });
    const parsedProject = core.parseActrackProject(actrackDl.bytes);
    assert.ok(parsedProject && typeof parsedProject === 'object', 'Downloaded .actrack must parse cleanly');

    await waitForAutosaveCommitted(ui, { markerText: 'T409 Persistence Master' });

    // Simulate reload and verify IndexedDB automatic recovery
    await ui.reload({ waitUntil: 'networkidle', timeoutMs: 25_000 });
    await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForFunction(
      ({ expected }) => {
        const el = document.querySelector('[data-testid="ui-track-name-input"]');
        return Boolean(el && el.value === expected);
      },
      { expected: 'T409 Persistence Master' },
      { timeoutMs: 10_000 }
    );
    const recoveredName = await ui.getValueTestId('ui-track-name-input');
    assert.equal(recoveredName, 'T409 Persistence Master', 'IndexedDB autosave must recover project after reload');

    // Switch away to banked_oval
    await ui.selectTestId('template-select', 'banked_oval');
    await ui.clickTestId('template-load-btn');
    await waitTwoFrames(ui);
    await ui.clickTestId('tab-ui-meta');
    assert.notEqual(
      await ui.getValueTestId('ui-track-name-input'),
      'T409 Persistence Master',
      'Loading banked_oval must replace previous project state'
    );

    // Re-upload saved .actrack file and confirm full restoration
    await ui.waitForTestId('input-load-actrack', { state: 'attached', timeoutMs: 10_000 });
    await ui.uploadBytesToTestId('input-load-actrack', {
      filename: actrackDl.suggestedFilename || 't409.actrack.json',
      bytes: actrackDl.bytes,
      mimeType: 'application/json',
    });

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="ui-track-name-input"]');
        return el && el.value === 'T409 Persistence Master';
      },
      undefined,
      { timeoutMs: 10_000 }
    );
    assert.equal(await ui.getValueTestId('ui-track-name-input'), 'T409 Persistence Master');

    const zipDl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    const bundle = core.unpackTrackZip(zipDl.bytes);
    const files = asFilesMap(bundle);
    const uiJson = core.parseUiTrackJson(readUtf8(files, 'ui/ui_track.json'));
    assert.equal(uiJson.name, 'T409 Persistence Master');
    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Restored project CM ZIP validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);

    await assertStudioHealthy(ui, assert);
  },
});
