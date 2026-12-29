import { defineTest } from '../lib/registry.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const ENC = new TextEncoder();

/* ============================================================================
 * Local Opaque-Box Studio UI & Binary Helpers
 * ========================================================================== */

async function bootStudio(ui) {
  await ui.goto('/');
  await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
  await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });
  await ui.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="viewport-canvas"]');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 100 && r.height >= 100;
    },
    undefined,
    { timeoutMs: 15_000 }
  );
}

async function loadStarterTemplate(ui, templateId) {
  await ui.clickTestId('mode-create-btn');
  await ui.selectTestId('template-select', templateId);
  await ui.clickTestId('template-load-btn');
  await ui.waitForTimeout(300);
}

async function getToggleState(ui, testId) {
  return ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) throw new Error(`Toggle element [data-testid="${id}"] not found`);
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      return Boolean(el.checked);
    }
    const nested = el.querySelector('input[type="checkbox"], input[type="radio"]');
    if (nested) return Boolean(nested.checked);
    const ariaPressed = el.getAttribute('aria-pressed');
    if (ariaPressed === 'true' || ariaPressed === 'false') return ariaPressed === 'true';
    const ariaChecked = el.getAttribute('aria-checked');
    if (ariaChecked === 'true' || ariaChecked === 'false') return ariaChecked === 'true';
    if (el.dataset.active === 'true' || el.dataset.active === 'false') return el.dataset.active === 'true';
    if (el.dataset.checked === 'true' || el.dataset.checked === 'false') return el.dataset.checked === 'true';
    return /\b(on|enabled|active|yes|closed|true)\b/i.test(el.textContent || '');
  }, testId);
}

async function setToggleState(ui, testId, desired) {
  const current = await getToggleState(ui, testId);
  if (current === Boolean(desired)) return;

  const isNativeCheck = await ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    return Boolean(el && el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio'));
  }, testId);

  if (isNativeCheck) {
    await ui.setCheckedTestId(testId, Boolean(desired));
  } else {
    await ui.clickTestId(testId);
  }
  await ui.waitForTimeout(150);
}

async function isButtonDisabled(ui, testId) {
  return ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) return true;
    return Boolean(el.disabled) || el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true';
  }, testId);
}

async function setInputValueRaw(ui, testId, rawStr) {
  const inputType = await ui.getAttributeTestId(testId, 'type');
  const isNumericStr = /^-?\d+(\.\d+)?$/.test(rawStr);

  if (isNumericStr || inputType !== 'number') {
    await ui.fillTestId(testId, rawStr);
    await ui.press(testId, 'Enter');
    await ui.evaluate((id) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (el) el.blur();
    }, testId);
    await ui.waitForTimeout(120);
    return;
  }

  // Non-numeric input on <input type="number">: dispatch native setter + input/change/blur
  await ui.evaluate(
    ({ id, val }) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!el) throw new Error(`Missing [data-testid="${id}"]`);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    },
    { id: testId, val: rawStr }
  );
  await ui.waitForTimeout(120);
}

function verifyExportedKn5FiniteAndUnique(assert, core, fixtures, zipBytes) {
  const bundle = core.unpackTrackZip(zipBytes);
  assert.ok(bundle && bundle.files instanceof Map && bundle.files.size > 0, 'Unpacked CM zip must contain files');

  const kn5Entries = [...bundle.files.entries()].filter(([k]) => k.toLowerCase().endsWith('.kn5'));
  assert.ok(kn5Entries.length >= 1, 'Exported CM zip must contain at least one .kn5 file');

  for (const [name, kn5Bytes] of kn5Entries) {
    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true, `parseKn5("${name}") failed: ${parsed.error}`);
    assert.equal(parsed.bytesRead, kn5Bytes.byteLength);

    const binInfo = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(binInfo.valid, true, `inspectKn5Binary("${name}") invalid: ${binInfo.error}`);
    assert.equal(binInfo.exactEof, true);
    assert.equal(
      new Set(binInfo.nodeNames).size,
      binInfo.nodeNames.length,
      `"${name}" contains duplicate node names`
    );

    for (const node of binInfo.nodes) {
      if (node.nodeClass === 1 && Array.isArray(node.transform)) {
        assert.equal(node.transform.length, 16);
        assert.ok(
          node.transform.every(Number.isFinite),
          `Dummy "${node.name}" in "${name}" has non-finite transform`
        );
      }
      if (node.nodeClass === 2) {
        assert.ok(
          Array.isArray(node.boundingSphereCenter) && node.boundingSphereCenter.every(Number.isFinite),
          `Mesh "${node.name}" in "${name}" has non-finite boundingSphereCenter`
        );
        assert.ok(
          Number.isFinite(node.boundingSphereRadius),
          `Mesh "${node.name}" in "${name}" has non-finite boundingSphereRadius`
        );
      }
    }
  }
  return bundle;
}

/* ============================================================================
 * Feature F20 — 3D WebGL2 Studio Shell & Spline Editor Boundary Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F20-01',
  tier: 2,
  features: [20],
  kind: 'ui',
  title: 'Clean history stack guards repeated Undo and Redo without errors or corruption',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await ui.clickTestId('mode-create-btn');
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-x');
    await ui.waitForTestId('btn-undo');
    await ui.waitForTestId('btn-redo');

    const beforeCanvas = await ui.inspectCanvas('viewport-canvas');
    assert.equal(beforeCanvas.isBlank, false, 'Initial 3D viewport canvas must not be blank');

    const x0 = await ui.getValueTestId('node-inspector-x');
    const y0 = await ui.getValueTestId('node-inspector-y');

    for (const btnId of ['btn-undo', 'btn-redo']) {
      const disabled = await isButtonDisabled(ui, btnId);
      if (!disabled) {
        for (let i = 0; i < 3; i++) {
          await ui.clickTestId(btnId);
          await ui.waitForTimeout(50);
        }
      } else {
        assert.equal(disabled, true, `${btnId} cleanly disabled on empty history stack`);
      }
    }

    await ui.waitForTimeout(150);
    const x1 = await ui.getValueTestId('node-inspector-x');
    const y1 = await ui.getValueTestId('node-inspector-y');
    const afterCanvas = await ui.inspectCanvas('viewport-canvas');

    assert.equal(afterCanvas.isBlank, false, '3D viewport canvas became blank after repeated Undo/Redo');
    assert.equal(x1, x0, 'Node X changed unexpectedly on empty history stack');
    assert.equal(y1, y0, 'Node Y changed unexpectedly on empty history stack');
    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F20-02',
  tier: 2,
  features: [20],
  kind: 'ui',
  title: 'Deleting spline nodes enforces minimum valid topology for closed and open tracks',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('btn-delete-node');
    await ui.waitForTestId('plan-2d-canvas');

    assert.equal(await getToggleState(ui, 'toggle-closed-loop'), true, 'club_circuit must start closed');

    let unchangedStreak = 0;
    let lastPosKey = '';
    for (let i = 0; i < 30; i++) {
      if (await isButtonDisabled(ui, 'btn-delete-node')) break;
      await ui.clickTestId('btn-delete-node');
      await ui.waitForTimeout(45);
      const posKey = `${await ui.getValueTestId('node-inspector-x')}|${await ui.getValueTestId('node-inspector-z')}`;
      if (posKey === lastPosKey) {
        unchangedStreak += 1;
        if (unchangedStreak >= 3) break;
      } else {
        unchangedStreak = 0;
        lastPosKey = posKey;
      }
    }

    const closedViewport = await ui.inspectCanvas('viewport-canvas');
    const closedPlan = await ui.inspectCanvas('plan-2d-canvas');
    const closedX = await ui.getValueTestId('node-inspector-x');
    assert.equal(closedViewport.isBlank, false, 'Closed circuit 3D viewport must stay non-blank at min node count');
    assert.equal(closedPlan.isBlank, false, 'Closed circuit 2D plan must stay non-blank at min node count');
    assert.ok(
      closedX.trim().length > 0 && Number.isFinite(Number(closedX)),
      `Expected valid finite remaining node X on closed track, got "${closedX}"`
    );

    // Now test open point-to-point template (minimum 2 nodes)
    await loadStarterTemplate(ui, 'alpine_hillclimb');
    await ui.clickTestId('tab-spline');
    assert.equal(await getToggleState(ui, 'toggle-closed-loop'), false, 'alpine_hillclimb must start open');

    unchangedStreak = 0;
    lastPosKey = '';
    for (let i = 0; i < 30; i++) {
      if (await isButtonDisabled(ui, 'btn-delete-node')) break;
      await ui.clickTestId('btn-delete-node');
      await ui.waitForTimeout(45);
      const posKey = `${await ui.getValueTestId('node-inspector-x')}|${await ui.getValueTestId('node-inspector-z')}`;
      if (posKey === lastPosKey) {
        unchangedStreak += 1;
        if (unchangedStreak >= 3) break;
      } else {
        unchangedStreak = 0;
        lastPosKey = posKey;
      }
    }

    const openViewport = await ui.inspectCanvas('viewport-canvas');
    const openPlan = await ui.inspectCanvas('plan-2d-canvas');
    const openX = await ui.getValueTestId('node-inspector-x');
    assert.equal(openViewport.isBlank, false, 'Open track 3D viewport must stay non-blank at min node count');
    assert.equal(openPlan.isBlank, false, 'Open track 2D plan must stay non-blank at min node count');
    assert.ok(
      openX.trim().length > 0 && Number.isFinite(Number(openX)),
      `Expected valid finite remaining node X on open track, got "${openX}"`
    );

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F20-03',
  tier: 2,
  features: [20],
  kind: 'hybrid',
  title: 'Extreme and non-numeric node inspector inputs clamp safely without NaN corruption',
  async fn({ assert, ui, core, fixtures }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5']);

    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-width');
    await ui.waitForTestId('node-inspector-banking');
    await ui.waitForTestId('node-inspector-y');

    await setInputValueRaw(ui, 'node-inspector-width', '-50');
    const wVal = Number(await ui.getValueTestId('node-inspector-width'));
    assert.ok(Number.isFinite(wVal) && wVal > 0, `Negative road width must clamp/reject to > 0, got ${wVal}`);

    await setInputValueRaw(ui, 'node-inspector-banking', '999');
    const bVal = Number(await ui.getValueTestId('node-inspector-banking'));
    assert.ok(
      Number.isFinite(bVal) && Math.abs(bVal) <= 90,
      `Absurd banking 999 must clamp/reject to <= 90 deg, got ${bVal}`
    );

    await setInputValueRaw(ui, 'node-inspector-y', 'abc');
    await setInputValueRaw(ui, 'node-inspector-y', 'NaN');
    const yRaw = await ui.getValueTestId('node-inspector-y');
    assert.notEqual(yRaw, 'NaN', 'node-inspector-y must never retain literal "NaN"');
    assert.ok(
      yRaw === '' || Number.isFinite(Number(yRaw)),
      `node-inspector-y must remain finite or empty after non-numeric input, got "${yRaw}"`
    );

    const vpSnap = await ui.inspectCanvas('viewport-canvas');
    const planSnap = await ui.inspectCanvas('plan-2d-canvas');
    assert.equal(vpSnap.isBlank, false, '3D viewport must stay non-blank after extreme inputs');
    assert.equal(planSnap.isBlank, false, '2D plan canvas must stay non-blank after extreme inputs');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    assert.ok(dl.bytes instanceof Uint8Array && dl.bytes.byteLength > 0);
    verifyExportedKn5FiniteAndUnique(assert, core, fixtures, dl.bytes);

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F20-04',
  tier: 2,
  features: [20],
  kind: 'ui',
  title: 'Switching template mid-flythrough cleanly cancels animation without WebGL errors',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.waitForTestId('btn-flythrough-preview');

    await ui.clickTestId('btn-flythrough-preview');
    await ui.waitForTimeout(150);

    const midSnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(midSnap.isBlank, false, 'Mid-flythrough viewport must not be blank');

    // Immediately switch template while flythrough is running
    await ui.selectTestId('template-select', 'alpine_hillclimb');
    await ui.clickTestId('template-load-btn');
    await ui.waitForTimeout(400);

    await ui.clickTestId('tab-spline');
    const vpAfter = await ui.inspectCanvas('viewport-canvas');
    const planAfter = await ui.inspectCanvas('plan-2d-canvas');
    const elevAfter = await ui.inspectCanvas('elevation-profile-canvas');

    assert.ok(vpAfter.width > 0 && vpAfter.height > 0 && vpAfter.isBlank === false);
    assert.ok(planAfter.width > 0 && planAfter.height > 0 && planAfter.isBlank === false);
    assert.ok(elevAfter.width > 0 && elevAfter.height > 0 && elevAfter.isBlank === false);
    assert.equal(
      await getToggleState(ui, 'toggle-closed-loop'),
      false,
      'alpine_hillclimb open-loop state must be active after mid-flythrough switch'
    );

    // Wait another 300ms to confirm no dangling rAF timer crashes after template switch
    await ui.waitForTimeout(300);
    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F20-05',
  tier: 2,
  features: [20],
  kind: 'ui',
  title: 'Resizing Studio between 1440x900 and compact 1024x640 preserves all canvases and controls',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('plan-2d-canvas');
    await ui.waitForTestId('elevation-profile-canvas');

    const measureRects = () =>
      ui.evaluate(() => {
        const ids = [
          'viewport-canvas',
          'plan-2d-canvas',
          'elevation-profile-canvas',
          'mode-create-btn',
          'mode-edit-btn',
          'btn-export-cm-zip',
        ];
        const out = {};
        for (const id of ids) {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (!el) {
            out[id] = null;
          } else {
            const r = el.getBoundingClientRect();
            out[id] = { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
          }
        }
        return out;
      });

    const initialRects = await measureRects();
    for (const cId of ['viewport-canvas', 'plan-2d-canvas', 'elevation-profile-canvas']) {
      assert.ok(initialRects[cId] && initialRects[cId].width > 0 && initialRects[cId].height > 0, `${cId} missing at 1440x900`);
      const snap = await ui.inspectCanvas(cId);
      assert.equal(snap.isBlank, false, `${cId} blank at 1440x900`);
    }

    // Apply compact 1024x640 container constraint and dispatch resize event
    await ui.evaluate(() => {
      for (const el of [
        document.documentElement,
        document.body,
        document.getElementById('root'),
        document.querySelector('[data-testid="studio-app"]'),
      ]) {
        if (!el) continue;
        el.style.width = '1024px';
        el.style.height = '640px';
        el.style.maxWidth = '1024px';
        el.style.maxHeight = '640px';
        el.style.overflow = 'hidden';
      }
      window.dispatchEvent(new Event('resize'));
    });
    await ui.waitForTimeout(300);

    const compactRects = await measureRects();
    for (const cId of ['viewport-canvas', 'plan-2d-canvas', 'elevation-profile-canvas']) {
      assert.ok(compactRects[cId] && compactRects[cId].width > 0 && compactRects[cId].height > 0, `${cId} collapsed at 1024x640`);
      const snap = await ui.inspectCanvas(cId);
      assert.equal(snap.isBlank, false, `${cId} blank at 1024x640`);
    }

    assert.ok(
      compactRects['viewport-canvas'].width < initialRects['viewport-canvas'].width ||
        compactRects['viewport-canvas'].height < initialRects['viewport-canvas'].height,
      'viewport-canvas must respond to compact 1024x640 resize'
    );

    for (const ctrlId of ['mode-create-btn', 'mode-edit-btn', 'btn-export-cm-zip']) {
      assert.equal(await ui.isVisibleTestId(ctrlId), true, `${ctrlId} hidden at 1024x640`);
      const r = compactRects[ctrlId];
      assert.ok(
        r && r.width > 0 && r.height > 0 && r.x >= -2 && r.y >= -2 && r.right <= 1028 && r.bottom <= 644,
        `${ctrlId} clipped outside 1024x640 bounds: ${JSON.stringify(r)}`
      );
    }

    // Restore 1440x900
    await ui.evaluate(() => {
      for (const el of [
        document.documentElement,
        document.body,
        document.getElementById('root'),
        document.querySelector('[data-testid="studio-app"]'),
      ]) {
        if (!el) continue;
        el.style.width = '';
        el.style.height = '';
        el.style.maxWidth = '';
        el.style.maxHeight = '';
        el.style.overflow = '';
      }
      window.dispatchEvent(new Event('resize'));
    });
    await ui.waitForTimeout(300);

    const restoredRects = await measureRects();
    assert.ok(
      restoredRects['viewport-canvas'].width > compactRects['viewport-canvas'].width ||
        restoredRects['viewport-canvas'].height > compactRects['viewport-canvas'].height,
      'viewport-canvas must expand back when restored to 1440x900'
    );
    const restoredSnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(restoredSnap.isBlank, false, 'viewport-canvas blank after restoring 1440x900');

    await ui.assertNoPageErrors();
  },
});

/* ============================================================================
 * Feature F21 — Native .actrack Project Format & IndexedDB Autosave (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F21-01',
  tier: 2,
  features: [21],
  kind: 'core',
  title: 'parseActrackProject rejects empty, truncated, garbage, and bad-schema-version payloads',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseActrackProject', 'serializeActrackProject', 'createStarterTemplate']);

    const emptyBytes = new Uint8Array(0);
    const garbageBytes = new Uint8Array([0xff, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x13, 0x37]);
    const truncatedJson = fixtures.buildActrackJson().slice(0, 48);
    const wrongSchemaBytes = ENC.encode(
      JSON.stringify({
        format: 'actrack',
        schemaVersion: 9999,
        version: 9999,
        trackId: 'bad_schema_track',
      })
    );

    for (const [label, payload] of [
      ['empty', emptyBytes],
      ['garbage', garbageBytes],
      ['truncated-json', truncatedJson],
      ['wrong-schema-version-9999', wrongSchemaBytes],
    ]) {
      assert.throws(
        () => core.parseActrackProject(payload),
        (err) => err instanceof Error && err.message.trim().length > 0,
        `${label}: parseActrackProject must throw Error with non-empty message`
      );
    }

    // Verify no poisoned module state: valid serialized starter project still parses cleanly
    const validBytes = core.serializeActrackProject(core.createStarterTemplate('club_circuit'));
    const validParsed = core.parseActrackProject(validBytes);
    assert.ok(validParsed && typeof validParsed === 'object');
  },
});

defineTest({
  id: 'T2-F21-02',
  tier: 2,
  features: [21],
  kind: 'ui',
  title: 'Uploading corrupted .actrack.json fails gracefully and preserves active track state',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForTestId('ui-track-name-input');
    await ui.fillTestId('ui-track-name-input', 'Intact Track Sentinel');
    await ui.press('ui-track-name-input', 'Enter');

    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-y');
    const beforeY = await ui.getValueTestId('node-inspector-y');
    const beforeSnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(beforeSnap.isBlank, false);

    const corruptBytes = ENC.encode('{"format":"actrack","spline":CORRUPT_TRUNCATED');
    await ui.uploadBytesToTestId('input-load-actrack', {
      filename: 'corrupt_project.actrack.json',
      bytes: corruptBytes,
      mimeType: 'application/json',
    });
    await ui.waitForTimeout(400);

    const afterSnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(afterSnap.isBlank, false, 'Viewport became blank after corrupt .actrack upload');

    const afterY = await ui.getValueTestId('node-inspector-y');
    assert.equal(afterY, beforeY, 'Active spline state was altered by failed corrupt .actrack upload');

    await ui.clickTestId('tab-ui-meta');
    const preservedName = await ui.getValueTestId('ui-track-name-input');
    assert.equal(preservedName, 'Intact Track Sentinel', 'Active track name was lost after corrupt .actrack upload');

    await ui.assertNoPageErrors({ ignoreConsoleErrors: true });
  },
});

defineTest({
  id: 'T2-F21-03',
  tier: 2,
  features: [21],
  kind: 'ui',
  title: 'Corrupted IndexedDB autosave record falls back cleanly to default track on reload',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-y');

    await setInputValueRaw(ui, 'node-inspector-y', '19.5');

    // Wait for IndexedDB autosave to persist at least 1 database via bounded Node-side polling
    // (Playwright's wait_for_function does not await Promises returned by async predicates).
    const idbDeadline = Date.now() + 10_000;
    let idbReady = false;
    while (Date.now() < idbDeadline) {
      const dbs = await ui.evaluate(async () => {
        if (!indexedDB || typeof indexedDB.databases !== 'function') return [];
        return await indexedDB.databases();
      });
      if (Array.isArray(dbs) && dbs.length >= 1) {
        idbReady = true;
        break;
      }
      await ui.waitForTimeout(150);
    }
    if (!idbReady) {
      throw new Error('Timed out after 10000ms waiting for Studio IndexedDB autosave database');
    }
    await ui.waitForTimeout(600);

    const corruptionReport = await ui.evaluate(async () => {
      const dbs = await indexedDB.databases();
      let corruptedStores = 0;
      for (const info of dbs) {
        if (!info.name) continue;
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open(info.name);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const storeNames = Array.from(db.objectStoreNames);
        if (storeNames.length > 0) {
          const tx = db.transaction(storeNames, 'readwrite');
          for (const storeName of storeNames) {
            const store = tx.objectStore(storeName);
            const keys = await new Promise((resolve, reject) => {
              const r = store.getAllKeys();
              r.onsuccess = () => resolve(r.result || []);
              r.onerror = () => reject(r.error);
            });
            const keyPath = store.keyPath;
            const targetKeys = keys.length > 0 ? keys : ['autosave', 'current'];
            for (const k of targetKeys) {
              if (keyPath && typeof keyPath === 'string') {
                store.put({ [keyPath]: k, __corrupt: true, schemaVersion: -99, spline: null, payload: '{{{CORRUPT' });
              } else {
                store.put('{{{CORRUPT_AUTOSAVE_BLOB', k);
              }
              corruptedStores += 1;
            }
          }
          await new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
          });
        }
        db.close();
      }
      return { dbCount: dbs.length, corruptedStores };
    });

    assert.ok(corruptionReport.dbCount >= 1, 'Expected >= 1 IndexedDB database created by Studio autosave');
    assert.ok(corruptionReport.corruptedStores >= 1, 'Expected to corrupt >= 1 IndexedDB store record');

    await ui.reload();
    await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForTestId('autosave-status', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForTimeout(400);

    const snap = await ui.inspectCanvas('viewport-canvas');
    assert.ok(snap.width > 0 && snap.height > 0 && snap.isBlank === false, 'Viewport must recover non-blank after corrupted IndexedDB');

    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-x');
    const recoveredX = await ui.getValueTestId('node-inspector-x');
    assert.ok(
      recoveredX.trim().length > 0 && Number.isFinite(Number(recoveredX)),
      `Recovered default track must expose finite node X, got "${recoveredX}"`
    );

    await ui.assertNoPageErrors({ ignoreConsoleErrors: true });
  },
});

defineTest({
  id: 'T2-F21-04',
  tier: 2,
  features: [21],
  kind: 'hybrid',
  title: 'Saving and reloading .actrack preserves explicit false booleans for open-loop and pit-lane',
  async fn({ assert, ui, core }) {
    requireCoreExports(core, ['parseActrackProject']);

    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');

    await setToggleState(ui, 'toggle-closed-loop', false);
    await setToggleState(ui, 'toggle-pit-lane', false);
    assert.equal(await getToggleState(ui, 'toggle-closed-loop'), false);
    assert.equal(await getToggleState(ui, 'toggle-pit-lane'), false);

    const dl = await ui.expectDownloadByTestId('btn-save-actrack', { timeoutMs: 20_000 });
    assert.ok(dl.bytes instanceof Uint8Array && dl.bytes.byteLength > 0);

    const parsed = core.parseActrackProject(dl.bytes);
    assert.ok(parsed && typeof parsed === 'object');
    const parsedClosed = parsed.mainSpline?.closed ?? parsed.spline?.closed ?? parsed.roadSpline?.closed ?? parsed.closed;
    const parsedPit = parsed.pitLane?.enabled ?? parsed.pitSpline?.enabled ?? parsed.pitLaneEnabled;
    assert.equal(parsedClosed, false, `Saved .actrack closed flag must be false, got ${String(parsedClosed)}`);
    assert.equal(parsedPit, false, `Saved .actrack pitLane enabled flag must be false, got ${String(parsedPit)}`);

    // Switch back to club_circuit (both toggles default to true)
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');
    assert.equal(await getToggleState(ui, 'toggle-closed-loop'), true, 'club_circuit default closed must be true');
    assert.equal(await getToggleState(ui, 'toggle-pit-lane'), true, 'club_circuit default pitLane must be true');

    // Re-upload saved .actrack and verify explicit false booleans survive reload
    await ui.uploadBytesToTestId('input-load-actrack', {
      filename: dl.suggestedFilename || 'open_nopit.actrack.json',
      bytes: dl.bytes,
      mimeType: 'application/json',
    });

    await ui.waitForTimeout(400);
    assert.equal(
      await getToggleState(ui, 'toggle-closed-loop'),
      false,
      'Reloaded .actrack must restore explicit toggle-closed-loop=false'
    );
    assert.equal(
      await getToggleState(ui, 'toggle-pit-lane'),
      false,
      'Reloaded .actrack must restore explicit toggle-pit-lane=false'
    );

    const snap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(snap.isBlank, false);
    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F21-05',
  tier: 2,
  features: [21],
  kind: 'ui',
  title: 'Rapid consecutive node edits debounce cleanly to IndexedDB and survive page reload',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await loadStarterTemplate(ui, 'club_circuit');
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-x');

    const values = ['11', '22', '33', '44', '55', '66', '71', '73', '75', '77.5'];
    for (const v of values) {
      await ui.fillTestId('node-inspector-x', v);
      await ui.waitForTimeout(20);
    }
    await ui.press('node-inspector-x', 'Enter');

    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="autosave-status"]');
        if (!el) return false;
        const txt = (el.textContent || '').trim();
        return /saved|synced|ok|auto/i.test(txt) && !/saving|pending|error/i.test(txt);
      },
      undefined,
      { timeoutMs: 10_000 }
    );
    await ui.waitForTimeout(350);
    await ui.assertNoPageErrors();

    await ui.reload();
    await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });
    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-x', { state: 'visible', timeoutMs: 15_000 });

    const recoveredX = Number(await ui.getValueTestId('node-inspector-x'));
    assert.ok(
      Number.isFinite(recoveredX) && Math.abs(recoveredX - 77.5) < 1e-2,
      `Expected final debounced value 77.5 to survive reload, got ${recoveredX}`
    );

    const snap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(snap.isBlank, false);
    await ui.assertNoPageErrors();
  },
});
