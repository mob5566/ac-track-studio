import { defineTest } from '../lib/registry.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');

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

async function readCountTestId(assert, ui, testId) {
  const raw = (await ui.getTextTestId(testId)).trim();
  const match = /-?\d+/.exec(raw);
  assert.ok(match !== null, `Could not parse integer count from [data-testid="${testId}"]: "${raw}"`);
  return Number(match[0]);
}

async function isElementDisabled(ui, testId) {
  return ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) return true;
    return Boolean(el.disabled) || el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true';
  }, testId);
}

async function readEditModeBadge(ui) {
  const text = (await ui.getTextTestId('edit-mode-badge')).trim();
  const attr = await ui.getAttributeTestId('edit-mode-badge', 'data-mode');
  return { text, attr };
}

async function importTrackZipInEditMode(ui, filename, zipBytes) {
  await ui.clickTestId('mode-edit-btn');
  await ui.uploadBytesToTestId('input-import-track-zip', {
    filename,
    bytes: zipBytes,
    mimeType: 'application/zip',
  });
}

/* ============================================================================
 * Feature F22 — Existing Track Loader & Dual-Mode .kn5 Inspector (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F22-01',
  tier: 2,
  features: [22],
  kind: 'ui',
  title: '[EDGE-07] Importing KN5ENC-encrypted track shows read-only banner and locks Direct Edit',
  async fn({ assert, ui, fixtures }) {
    await bootStudio(ui);

    for (const variant of ['magic', 'v6']) {
      const trackId = `enc_${variant}_circuit`;
      const encZip = fixtures.buildValidTrackZip({
        trackId,
        encrypted: true,
        encryptedVariant: variant,
      });

      await importTrackZipInEditMode(ui, `${trackId}.zip`, encZip);
      await ui.waitForTestId('encrypted-kn5-banner', { state: 'visible', timeoutMs: 15_000 });
      assert.equal(
        await ui.isVisibleTestId('encrypted-kn5-banner'),
        true,
        `encrypted-kn5-banner must be visible for KN5ENC (${variant})`
      );

      const badge = await readEditModeBadge(ui);
      assert.ok(
        /encrypted[-_\s]?readonly/i.test(badge.text) || badge.attr === 'encrypted-readonly',
        `edit-mode-badge must indicate encrypted-readonly for ${variant}, got text="${badge.text}" attr="${badge.attr}"`
      );

      const locked = await isElementDisabled(ui, 'btn-toggle-direct-edit');
      if (!locked) {
        await ui.clickTestId('btn-toggle-direct-edit');
        await ui.waitForTimeout(200);
        const afterBadge = await readEditModeBadge(ui);
        assert.equal(
          /\bdirect\b/i.test(afterBadge.text) || afterBadge.attr === 'direct',
          false,
          `Direct Edit must remain locked for encrypted KN5ENC (${variant})`
        );
      }
    }

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F22-02',
  tier: 2,
  features: [22],
  kind: 'ui',
  title: 'Uploading corrupted non-ZIP archive fails gracefully without breaking Studio UI',
  async fn({ assert, ui }) {
    await bootStudio(ui);
    await ui.clickTestId('mode-create-btn');
    await ui.selectTestId('template-select', 'club_circuit');
    await ui.clickTestId('template-load-btn');
    await ui.waitForTimeout(250);
    assert.equal((await ui.inspectCanvas('viewport-canvas')).isBlank, false);

    const garbage = new Uint8Array(256);
    for (let i = 0; i < garbage.length; i++) garbage[i] = (i * 37 + 13) & 0xff;

    await importTrackZipInEditMode(ui, 'not_a_zip.zip', garbage);
    await ui.waitForTimeout(500);

    assert.equal(await ui.isVisibleTestId('studio-app'), true);
    assert.equal(await ui.isVisibleTestId('mode-create-btn'), true);
    assert.equal(await ui.isVisibleTestId('mode-edit-btn'), true);

    await ui.clickTestId('mode-create-btn');
    await ui.waitForTimeout(200);
    const snap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(snap.isBlank, false, 'WebGL viewport damaged after corrupt non-ZIP import');

    await ui.assertNoPageErrors({ ignoreConsoleErrors: true });
  },
});

defineTest({
  id: 'T2-F22-03',
  tier: 2,
  features: [22],
  kind: 'ui',
  title: 'Safe Overlay Mode guards direct shader edits until Unlock Direct Edit is activated',
  async fn({ assert, ui, fixtures }) {
    const validZip = fixtures.buildValidTrackZip({ trackId: 'overlay_guard_track' });
    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'overlay_guard_track.zip', validZip);

    await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForSelector('[data-testid^="outliner-node-"]', { state: 'visible', timeoutMs: 15_000 });

    const initialBadge = await readEditModeBadge(ui);
    assert.ok(
      /overlay/i.test(initialBadge.text) || initialBadge.attr === 'overlay',
      `Unencrypted import must default to Safe Overlay Mode, got text="${initialBadge.text}" attr="${initialBadge.attr}"`
    );

    const targetNodeId = (await ui.isVisibleTestId('outliner-node-VIS_ROAD'))
      ? 'outliner-node-VIS_ROAD'
      : 'outliner-node-1ROAD';
    await ui.clickTestId(targetNodeId);
    await ui.waitForTestId('material-inspector', { state: 'visible', timeoutMs: 10_000 });
    await ui.waitForTestId('material-shader-select', { state: 'visible', timeoutMs: 10_000 });

    const shaderBefore = await ui.getValueTestId('material-shader-select');
    const shaderDisabledInOverlay = await isElementDisabled(ui, 'material-shader-select');
    if (!shaderDisabledInOverlay) {
      // If not disabled via attribute, attempting selection in overlay mode must be blocked or reverted
      let selectBlocked = false;
      try {
        await ui.selectTestId('material-shader-select', 'ksPerPixelNM');
      } catch (err) {
        assert.ok(err instanceof Error);
        selectBlocked = true;
      }
      await ui.waitForTimeout(150);
      const shaderAfterAttempt = await ui.getValueTestId('material-shader-select');
      assert.ok(
        selectBlocked || shaderAfterAttempt === shaderBefore,
        `Safe Overlay Mode must guard direct shader mutation (was "${shaderBefore}", became "${shaderAfterAttempt}")`
      );
    } else {
      assert.equal(shaderDisabledInOverlay, true);
    }

    // Explicitly unlock Direct Edit
    await ui.clickTestId('btn-toggle-direct-edit');
    await ui.waitForTimeout(250);

    const unlockedBadge = await readEditModeBadge(ui);
    assert.ok(
      /direct/i.test(unlockedBadge.text) || unlockedBadge.attr === 'direct',
      `Expected Direct Edit mode after toggle, got text="${unlockedBadge.text}" attr="${unlockedBadge.attr}"`
    );
    assert.equal(
      await isElementDisabled(ui, 'material-shader-select'),
      false,
      'material-shader-select must be enabled after unlocking Direct Edit'
    );

    await ui.selectTestId('material-shader-select', 'ksPerPixelNM');
    assert.equal(await ui.getValueTestId('material-shader-select'), 'ksPerPixelNM');
    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F22-04',
  tier: 2,
  features: [22],
  kind: 'ui',
  title: 'Uploading invalid non-image texture in Direct Edit rejects cleanly without breaking WebGL',
  async fn({ assert, ui, fixtures }) {
    const validZip = fixtures.buildValidTrackZip({ trackId: 'tex_neg_track' });
    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'tex_neg_track.zip', validZip);

    await ui.waitForTestId('outliner-node-VIS_ROAD', { state: 'visible', timeoutMs: 15_000 });
    await ui.clickTestId('btn-toggle-direct-edit');
    await ui.waitForTimeout(200);
    const badge = await readEditModeBadge(ui);
    assert.ok(/direct/i.test(badge.text) || badge.attr === 'direct');

    await ui.clickTestId('outliner-node-VIS_ROAD');
    await ui.waitForTestId('material-inspector', { state: 'visible', timeoutMs: 10_000 });

    const beforeSnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(beforeSnap.isBlank, false);

    // Upload corrupt non-image bytes
    await ui.uploadBytesToTestId('texture-upload-input', {
      filename: 'corrupt_texture.png',
      bytes: ENC.encode('THIS IS NOT A PNG OR DDS FILE'),
      mimeType: 'image/png',
    });
    await ui.waitForTimeout(400);

    const afterCorruptSnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(afterCorruptSnap.isBlank, false, 'WebGL viewport broke after corrupt texture upload');

    // Confirm texture pipeline recovers by uploading a valid 16x16 PNG
    const validPng = fixtures.buildPng({ width: 16, height: 16, color: [200, 80, 40, 255] });
    await ui.uploadBytesToTestId('texture-upload-input', {
      filename: 'valid_recovery.png',
      bytes: validPng,
      mimeType: 'image/png',
    });
    await ui.waitForTimeout(300);

    const afterRecoverySnap = await ui.inspectCanvas('viewport-canvas');
    assert.equal(afterRecoverySnap.isBlank, false, 'WebGL viewport blank after valid texture recovery');

    await ui.assertNoPageErrors({ ignoreConsoleErrors: true });
  },
});

defineTest({
  id: 'T2-F22-05',
  tier: 2,
  features: [22],
  kind: 'ui',
  title: 'Canceling File System Access folder picker with AbortError fails silently without errors',
  async fn({ assert, ui }) {
    await ui.addInitScript(() => {
      window.__pickerCalls = 0;
      window.showDirectoryPicker = async () => {
        window.__pickerCalls += 1;
        throw new DOMException('The user aborted a request.', 'AbortError');
      };
    });

    await bootStudio(ui);
    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTestId('btn-import-track-folder', { state: 'visible', timeoutMs: 10_000 });
    await ui.clickTestId('btn-import-track-folder');
    await ui.waitForTimeout(400);

    const calls = await ui.evaluate(() => window.__pickerCalls);
    assert.ok(calls >= 1, `Expected showDirectoryPicker to be invoked at least once, got ${calls}`);
    assert.equal(await ui.isVisibleTestId('studio-app'), true);
    assert.equal(await ui.isVisibleTestId('encrypted-kn5-banner'), false);

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F22-06',
  tier: 2,
  features: [22],
  kind: 'ui',
  title: 'Importing a valid KN5 v6 track zip parses cleanly in Web Worker and populates Outliner',
  async fn({ assert, ui, fixtures }) {
    const v6Zip = fixtures.buildValidTrackZip({ trackId: 'kn5_v6_circuit', kn5Version: 6 });
    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'kn5_v6_circuit.zip', v6Zip);

    await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 15_000 });
    await ui.waitForSelector('[data-testid^="outliner-node-"]', { state: 'visible', timeoutMs: 15_000 });

    assert.equal(await ui.isVisibleTestId('outliner-node-1ROAD'), true, 'Missing outliner-node-1ROAD');
    assert.equal(await ui.isVisibleTestId('outliner-node-VIS_ROAD'), true, 'Missing outliner-node-VIS_ROAD');
    assert.equal(await ui.isVisibleTestId('outliner-node-AC_PIT_0'), true, 'Missing outliner-node-AC_PIT_0');

    const totalNodes = await ui.count('[data-testid^="outliner-node-"]');
    assert.ok(totalNodes >= 6, `Expected >= 6 outliner nodes for KN5 v6 track, got ${totalNodes}`);

    const badge = await readEditModeBadge(ui);
    assert.ok(/overlay/i.test(badge.text) || badge.attr === 'overlay');
    assert.equal(await ui.isVisibleTestId('encrypted-kn5-banner'), false);
    assert.equal((await ui.inspectCanvas('viewport-canvas')).isBlank, false);

    await ui.assertNoPageErrors();
  },
});

/* ============================================================================
 * Feature F23 — Special-Object Placer & Data/CSP Editors Boundary Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F23-01',
  tier: 2,
  features: [23],
  kind: 'ui',
  title: '[EDGE-11] Invalid and oversized pitboxes in UI metadata input trigger live Validator error',
  async fn({ assert, ui, fixtures }) {
    const validZip = fixtures.buildValidTrackZip({ trackId: 'pitbox_ui_track', pitboxes: 4 });
    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'pitbox_ui_track.zip', validZip);
    await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 15_000 });

    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-error-count');
    const baseErrors = await readCountTestId(assert, ui, 'validator-error-count');
    assert.equal(baseErrors, 0, `Expected 0 baseline errors on valid track, got ${baseErrors}`);

    // Boundary checks: -5 and 0
    for (const badVal of ['-5', '0']) {
      await ui.clickTestId('tab-ui-meta');
      await ui.waitForTestId('ui-track-pitboxes-input');
      await ui.fillTestId('ui-track-pitboxes-input', badVal);
      await ui.press('ui-track-pitboxes-input', 'Enter');
      await ui.waitForTimeout(200);
      const readBack = Number(await ui.getValueTestId('ui-track-pitboxes-input'));

      await ui.clickTestId('tab-validator');
      await ui.waitForTimeout(200);
      const errCount = await readCountTestId(assert, ui, 'validator-error-count');
      assert.ok(
        (Number.isFinite(readBack) && readBack >= 1) || errCount > 0,
        `pitboxes="${badVal}" must either clamp to >= 1 (got ${readBack}) or trigger Validator error (got ${errCount})`
      );
    }

    // Oversized pitboxes ("999" > 4 AC_PIT_* spawns)
    await ui.clickTestId('tab-ui-meta');
    await ui.fillTestId('ui-track-pitboxes-input', '999');
    await ui.press('ui-track-pitboxes-input', 'Enter');
    await ui.waitForTimeout(250);

    await ui.clickTestId('tab-validator');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="validator-error-count"]');
        const m = el ? /\d+/.exec(el.textContent || '') : null;
        return m !== null && Number(m[0]) >= 1;
      },
      undefined,
      { timeoutMs: 10_000 }
    );

    const overErrors = await readCountTestId(assert, ui, 'validator-error-count');
    assert.ok(overErrors > baseErrors && overErrors >= 1);
    const issueText = await ui.getTextTestId('validator-issue-list');
    assert.match(issueText, /pit/i, `Validator issue list must mention pitboxes mismatch: "${issueText}"`);

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F23-02',
  tier: 2,
  features: [23],
  kind: 'hybrid',
  title: 'Clicking empty sky in AC object placement mode creates zero NaN-positioned dummies',
  async fn({ assert, ui, core, fixtures }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5']);

    const validZip = fixtures.buildValidTrackZip({ trackId: 'sky_click_track', pitboxes: 2 });
    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'sky_click_track.zip', validZip);
    await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 15_000 });

    await ui.selectTestId('ac-object-type-select', 'AC_PIT');
    await ui.clickTestId('btn-place-ac-object');
    await ui.clickTestId('viewport-canvas', { position: { x: 8, y: 8 } });
    await ui.waitForTimeout(250);

    assert.equal((await ui.inspectCanvas('viewport-canvas')).isBlank, false);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const unpacked = core.unpackTrackZip(dl.bytes);
    const kn5Files = [...unpacked.files.entries()].filter(([k]) => k.toLowerCase().endsWith('.kn5'));
    assert.ok(kn5Files.length >= 1);

    for (const [name, bytes] of kn5Files) {
      const parsed = core.parseKn5(bytes);
      assert.equal(parsed.ok, true, `parseKn5("${name}") failed: ${parsed.error}`);
      const bin = fixtures.inspectKn5Binary(bytes);
      assert.equal(bin.valid, true, `inspectKn5Binary("${name}") invalid: ${bin.error}`);
      assert.equal(bin.exactEof, true);

      for (const node of bin.nodes) {
        if (node.nodeClass === 1 && Array.isArray(node.transform)) {
          assert.ok(
            node.transform.every(Number.isFinite),
            `Dummy "${node.name}" in "${name}" contains NaN/Infinity transform after sky click`
          );
        }
      }
    }

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F23-03',
  tier: 2,
  features: [23],
  kind: 'hybrid',
  title: '[EDGE-04] Placing 3 consecutive AC_PIT objects auto-increments unique AC_PIT names with zero duplicates',
  async fn({ assert, ui, core, fixtures }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5']);

    const validZip = fixtures.buildValidTrackZip({ trackId: 'placer_unique_track', pitboxes: 2 });
    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'placer_unique_track.zip', validZip);
    await ui.waitForTestId('outliner-node-AC_PIT_0', { state: 'visible', timeoutMs: 15_000 });

    const listPitTestIds = () =>
      ui.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]')).map((el) =>
          el.getAttribute('data-testid')
        )
      );

    const initialPitIds = await listPitTestIds();
    assert.ok(initialPitIds.length >= 2, `Expected >= 2 initial AC_PIT_* nodes, got ${initialPitIds.length}`);

    const vpRect = await ui.evaluate(() => {
      const r = document.querySelector('[data-testid="viewport-canvas"]').getBoundingClientRect();
      return { width: r.width, height: r.height };
    });

    for (let i = 0; i < 3; i++) {
      const beforeCount = (await listPitTestIds()).length;
      await ui.selectTestId('ac-object-type-select', 'AC_PIT');
      await ui.clickTestId('btn-place-ac-object');
      await ui.waitForTimeout(150);

      // If btn-place-ac-object activates click-to-place mode rather than placing immediately, click road center
      if ((await listPitTestIds()).length === beforeCount) {
        await ui.clickTestId('viewport-canvas', {
          position: {
            x: Math.round(vpRect.width * (0.45 + i * 0.05)),
            y: Math.round(vpRect.height * 0.55),
          },
        });
        await ui.waitForTimeout(200);
      }
    }

    await ui.clickTestId('tab-outliner');
    await ui.waitForTimeout(150);

    const allNodeIds = await ui.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="outliner-node-"]')).map((el) =>
        el.getAttribute('data-testid')
      )
    );
    const finalPitIds = await listPitTestIds();

    assert.equal(
      finalPitIds.length,
      initialPitIds.length + 3,
      `Expected 3 new AC_PIT_* nodes (${initialPitIds.length} -> ${initialPitIds.length + 3}), got ${finalPitIds.length}: ${finalPitIds.join(', ')}`
    );
    assert.equal(
      new Set(allNodeIds).size,
      allNodeIds.length,
      `Duplicate outliner node testIds detected: ${allNodeIds.join(', ')}`
    );

    for (const expectedName of ['outliner-node-AC_PIT_2', 'outliner-node-AC_PIT_3', 'outliner-node-AC_PIT_4']) {
      assert.ok(
        finalPitIds.includes(expectedName),
        `Expected auto-incremented ${expectedName} in ${finalPitIds.join(', ')}`
      );
    }

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const unpacked = core.unpackTrackZip(dl.bytes);
    const kn5Files = [...unpacked.files.entries()].filter(([k]) => k.toLowerCase().endsWith('.kn5'));
    assert.ok(kn5Files.length >= 1);

    for (const [name, bytes] of kn5Files) {
      assert.equal(core.parseKn5(bytes).ok, true);
      const bin = fixtures.inspectKn5Binary(bytes);
      assert.equal(bin.valid, true);
      assert.equal(
        new Set(bin.nodeNames).size,
        bin.nodeNames.length,
        `Exported "${name}" contains duplicate nodeNames: ${bin.nodeNames.join(', ')}`
      );
    }

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F23-04',
  tier: 2,
  features: [23],
  kind: 'hybrid',
  title: '[EDGE-09] Off-track surface with BLACK_FLAG_TIME=0 is flagged in Validator HUD with working auto-fix',
  async fn({ assert, ui, core, fixtures }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseSurfacesIni']);

    const badBundle = fixtures.buildInvalidTrackBundle('OFFTRACK_BLACK_FLAG_ZERO', {
      trackId: 'bf_zero_ui_track',
    });
    const badZip = fixtures.buildValidTrackZip({ bundle: badBundle });

    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'bf_zero_ui_track.zip', badZip);
    await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 15_000 });

    // Exercise tab-surfaces and surfaces-add-btn
    await ui.clickTestId('tab-surfaces');
    await ui.waitForTestId('surfaces-add-btn', { state: 'visible', timeoutMs: 10_000 });
    await ui.clickTestId('surfaces-add-btn');
    await ui.waitForTimeout(200);

    // Open Validator HUD and verify BLACK_FLAG_TIME=0 issue + dynamic auto-fix button
    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-issue-list', { state: 'visible', timeoutMs: 10_000 });
    const issueText = await ui.getTextTestId('validator-issue-list');
    assert.match(
      issueText,
      /black.?flag|cut|off.?track|grass|surface/i,
      `Expected BLACK_FLAG_TIME issue in Validator HUD, got: "${issueText}"`
    );

    const fixBtnSelector = '[data-testid="validator-issue-list"] [data-testid^="validator-autofix-btn-"]';
    const fixCount = await ui.count(fixBtnSelector);
    assert.ok(fixCount >= 1, 'Expected at least 1 dynamic validator-autofix-btn-* inside validator-issue-list');

    for (let step = 0; step < 8 && (await ui.count(fixBtnSelector)) > 0; step++) {
      await ui.click(fixBtnSelector);
      await ui.waitForTimeout(250);
    }

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const unpacked = core.unpackTrackZip(dl.bytes);
    const surfBytes = unpacked.files.get('data/surfaces.ini');
    assert.ok(surfBytes instanceof Uint8Array, 'Exported zip missing data/surfaces.ini');

    const surfaces = core.parseSurfacesIni(DEC.decode(surfBytes));
    assert.ok(Array.isArray(surfaces) && surfaces.length >= 4);

    let offTrackChecked = 0;
    for (const s of surfaces) {
      const validTrack = s.isValidTrack ?? s.IS_VALID_TRACK;
      if (validTrack === false || validTrack === 0) {
        offTrackChecked += 1;
        const bf = Number(s.blackFlagTime ?? s.BLACK_FLAG_TIME);
        assert.ok(
          Number.isFinite(bf) && bf > 0,
          `Off-track surface ${JSON.stringify(s)} still has BLACK_FLAG_TIME=${bf} after Validator HUD auto-fix`
        );
      }
    }
    assert.ok(offTrackChecked >= 1, 'Expected at least 1 off-track surface in exported data/surfaces.ini');

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T2-F23-05',
  tier: 2,
  features: [23],
  kind: 'hybrid',
  title: '[EDGE-09][EDGE-10][EDGE-11][EDGE-17] Sequential Validator HUD auto-fix clicks monotonically drive multi-error track to zero errors',
  async fn({ assert, ui, core, fixtures }) {
    requireCoreExports(core, ['unpackTrackZip', 'validateTrackBundle']);

    // Build multi-error track combining 4 auto-fixable defects
    const bundle = fixtures.buildInvalidTrackBundle('SURFACE_PIT_BEFORE_ROAD', {
      trackId: 'multi_fix_track',
      pitboxes: 4,
    });
    let surfText = DEC.decode(bundle.files.get('data/surfaces.ini'));
    surfText = surfText.replace(/BLACK_FLAG_TIME=5/g, 'BLACK_FLAG_TIME=0');
    surfText = surfText.replace(/(KEY=ROAD[\s\S]*?WAV_PITCH=)0/, '$1extended-0');
    bundle.files.set('data/surfaces.ini', ENC.encode(surfText));

    const uiObj = JSON.parse(DEC.decode(bundle.files.get('ui/ui_track.json')));
    uiObj.pitboxes = '24';
    bundle.files.set('ui/ui_track.json', ENC.encode(JSON.stringify(uiObj, null, 2)));

    const badZip = fixtures.buildValidTrackZip({ bundle });

    await bootStudio(ui);
    await importTrackZipInEditMode(ui, 'multi_fix_track.zip', badZip);
    await ui.waitForTestId('scene-outliner', { state: 'visible', timeoutMs: 15_000 });

    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-error-count', { state: 'visible', timeoutMs: 10_000 });

    const initialErrors = await readCountTestId(assert, ui, 'validator-error-count');
    assert.ok(initialErrors >= 2, `Expected >= 2 concurrent errors on multi-defect track, got ${initialErrors}`);

    const fixBtnSelector = '[data-testid="validator-issue-list"] [data-testid^="validator-autofix-btn-"]';
    for (let step = 0; step < 12; step++) {
      const btnCount = await ui.count(fixBtnSelector);
      if (btnCount === 0) break;

      const prevErr = await readCountTestId(assert, ui, 'validator-error-count');
      const prevWarn = await readCountTestId(assert, ui, 'validator-warning-count');
      const prevTotal = prevErr + prevWarn;

      await ui.click(fixBtnSelector);
      await ui.waitForTimeout(300);

      const nextErr = await readCountTestId(assert, ui, 'validator-error-count');
      const nextWarn = await readCountTestId(assert, ui, 'validator-warning-count');
      const nextTotal = nextErr + nextWarn;

      assert.ok(
        nextErr <= prevErr,
        `Validator error count increased after auto-fix step ${step}: ${prevErr} -> ${nextErr}`
      );
      assert.ok(
        nextTotal <= prevTotal,
        `Total validator issues increased after auto-fix step ${step}: ${prevTotal} -> ${nextTotal}`
      );

      if (nextErr === 0 && (await ui.count(fixBtnSelector)) === 0) break;
    }

    const finalErrors = await readCountTestId(assert, ui, 'validator-error-count');
    assert.equal(finalErrors, 0, `Expected 0 errors after sequential auto-fixes, got ${finalErrors}`);

    const finalBadge = (await ui.getTextTestId('validator-status-badge')).trim();
    assert.match(
      finalBadge,
      /valid|pass|ok|clean/i,
      `Validator status badge must report valid/pass state after auto-fixes, got "${finalBadge}"`
    );

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const unpacked = core.unpackTrackZip(dl.bytes);
    const report = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(report.valid, true, `Exported zip failed vanilla validation: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);

    await ui.assertNoPageErrors();
  },
});
