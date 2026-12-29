import { defineTest } from '../lib/registry.mjs';
import { VANILLA_AC_SHADERS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const DEC = new TextDecoder('utf-8');

/* ============================================================================
 * Pure Local Helpers (zero import-time side effects)
 * ========================================================================== */

async function waitAnimationFrames(ui, count = 3) {
  await ui.evaluate(
    (n) =>
      new Promise((resolve) => {
        let left = n;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    count
  );
}

async function readToggleState(ui, testId) {
  return ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid=${JSON.stringify(id)}]`);
    if (!el) return null;
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      return el.checked;
    }
    const nested = el.querySelector('input[type="checkbox"], input[type="radio"]');
    if (nested instanceof HTMLInputElement) return nested.checked;
    const ariaChecked = el.getAttribute('aria-checked');
    if (ariaChecked === 'true' || ariaChecked === 'false') return ariaChecked === 'true';
    const ariaPressed = el.getAttribute('aria-pressed');
    if (ariaPressed === 'true' || ariaPressed === 'false') return ariaPressed === 'true';
    const dataActive = el.getAttribute('data-active') ?? el.getAttribute('data-checked');
    if (dataActive === 'true' || dataActive === 'false') return dataActive === 'true';
    return null;
  }, testId);
}

async function setToggleState(ui, testId, desired) {
  await ui.waitForTestId(testId, { state: 'visible' });
  const kind = await ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid=${JSON.stringify(id)}]`);
    if (!el) return 'missing';
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return 'input';
    const role = el.getAttribute('role');
    if (role === 'checkbox' || role === 'switch') return 'aria';
    if (el.querySelector('input[type="checkbox"]')) return 'wrapped';
    return 'button';
  }, testId);
  if (kind === 'input' || kind === 'aria') {
    await ui.setCheckedTestId(testId, Boolean(desired));
  } else {
    const current = await readToggleState(ui, testId);
    if (current === null || current !== Boolean(desired)) {
      await ui.clickTestId(testId);
    }
  }
}

async function ensureOutlinerVisible(ui) {
  if (!(await ui.isVisibleTestId('scene-outliner'))) {
    await ui.clickTestId('tab-outliner');
    await ui.waitForTestId('scene-outliner', { state: 'visible' });
  }
}

async function importTrackZipIntoStudio(ui, zipBytes, filename = 'edit_track.zip') {
  await ui.goto('/');
  await ui.waitForTestId('studio-app');
  await ui.clickTestId('mode-edit-btn');
  await ui.waitForTestId('input-import-track-zip', { state: 'attached', timeoutMs: 10_000 });
  await ui.uploadBytesToTestId('input-import-track-zip', {
    filename,
    bytes: zipBytes,
    mimeType: 'application/zip',
  });
  await ui.waitForTimeout(200);
  if (!(await ui.isVisibleTestId('scene-outliner')) && (await ui.isVisibleTestId('tab-outliner'))) {
    await ui.clickTestId('tab-outliner');
  }
  await ui.waitForSelector('[data-testid^="outliner-node-"]', { state: 'visible', timeoutMs: 25_000 });
  await waitAnimationFrames(ui, 3);
}

async function readEditMode(ui) {
  const attr =
    (await ui.getAttributeTestId('edit-mode-badge', 'data-mode')) ||
    (await ui.getAttributeTestId('edit-mode-badge', 'data-state'));
  const raw = (attr || (await ui.getTextTestId('edit-mode-badge')) || '').trim().toLowerCase();
  if (raw.includes('encrypt') || raw.includes('readonly') || raw.includes('read-only')) {
    return 'encrypted-readonly';
  }
  if (raw.includes('direct')) return 'direct';
  if (raw.includes('overlay')) return 'overlay';
  return raw;
}

async function selectVisRoadInOutliner(ui) {
  await ensureOutlinerVisible(ui);
  if (await ui.isVisibleTestId('outliner-node-VIS_ROAD')) {
    await ui.clickTestId('outliner-node-VIS_ROAD');
  } else if (await ui.isVisibleTestId('outliner-node-1ROAD')) {
    await ui.clickTestId('outliner-node-1ROAD');
  } else {
    await ui.click('[data-testid^="outliner-node-"]');
  }
  await waitAnimationFrames(ui, 2);
}

async function placeAcObjectOnRoad(ui, objectType) {
  await ensureOutlinerVisible(ui);
  const beforeTotal = await ui.count('[data-testid^="outliner-node-"]');
  const beforeTyped = await ui.count(`[data-testid^="outliner-node-${objectType}"]`);

  await ui.selectTestId('ac-object-type-select', objectType);
  await ui.clickTestId('btn-place-ac-object');
  await waitAnimationFrames(ui, 2);

  const box = await ui.evaluate(() => {
    const el = document.querySelector('[data-testid="viewport-canvas"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error('viewport-canvas has zero bounding box during AC object placement');
  }

  const probes = [
    [0.5, 0.5],
    [0.5, 0.58],
    [0.5, 0.42],
    [0.42, 0.5],
    [0.58, 0.5],
    [0.5, 0.72],
    [0.5, 0.28],
    [0.72, 0.5],
    [0.28, 0.5],
    [0.66, 0.66],
    [0.34, 0.34],
    [0.66, 0.34],
    [0.34, 0.66],
  ];

  for (let i = 0; i < probes.length; i++) {
    const [fx, fy] = probes[i];
    await ui.clickTestId('viewport-canvas', {
      position: { x: Math.round(box.width * fx), y: Math.round(box.height * fy) },
    });
    await waitAnimationFrames(ui, 2);
    const afterTotal = await ui.count('[data-testid^="outliner-node-"]');
    const afterTyped = await ui.count(`[data-testid^="outliner-node-${objectType}"]`);
    if (afterTotal > beforeTotal || afterTyped > beforeTyped) {
      return { beforeTotal, afterTotal, beforeTyped, afterTyped };
    }
    if (i < probes.length - 1) {
      const armed = await readToggleState(ui, 'btn-place-ac-object');
      if (armed !== true) {
        const looksArmed =
          armed === null &&
          (await ui.evaluate(() => {
            const el = document.querySelector('[data-testid="btn-place-ac-object"]');
            if (!el) return false;
            const da = el.getAttribute('data-armed') ?? el.getAttribute('data-placing');
            if (da === 'true') return true;
            return /\b(cancel|placing|armed)\b/i.test(el.textContent || '');
          }));
        if (!looksArmed) {
          await ui.clickTestId('btn-place-ac-object');
        }
      }
    }
  }

  return {
    beforeTotal,
    afterTotal: await ui.count('[data-testid^="outliner-node-"]'),
    beforeTyped,
    afterTyped: await ui.count(`[data-testid^="outliner-node-${objectType}"]`),
  };
}

/* ============================================================================
 * Feature 22 — Existing Track Loader & Dual-Mode .kn5 Inspector (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F22-01',
  tier: 1,
  features: [22],
  kind: 'hybrid',
  title: 'Importing a CM .zip in Edit Mode populates scene-outliner and defaults to Safe Overlay Mode',
  async fn({ assert, core, ui }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'packTrackZip']);
    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const zipBytes = core.packTrackZip(compiled.bundle);

    await importTrackZipIntoStudio(ui, zipBytes, 'club_circuit.zip');
    await ensureOutlinerVisible(ui);

    const nodeCount = await ui.count('[data-testid^="outliner-node-"]');
    assert.ok(nodeCount >= 3, `Expected >= 3 outliner nodes, found ${nodeCount}`);
    assert.equal(await readEditMode(ui), 'overlay', 'Existing track import must default to Safe Overlay Mode');
    assert.equal(await ui.isVisibleTestId('encrypted-kn5-banner'), false, 'Unencrypted track must not show encrypted banner');

    const vp = await ui.inspectCanvas('viewport-canvas');
    assert.ok(vp.width > 100 && vp.height > 100);
    assert.equal(vp.isBlank, false, 'Imported track did not render in viewport');

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F22-02',
  tier: 1,
  features: [22],
  kind: 'ui',
  title: 'Selecting a mesh in scene-outliner shows material-inspector and current vanilla AC shader',
  async fn({ assert, fixtures, ui }) {
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'inspect_track' });
    await importTrackZipIntoStudio(ui, zipBytes, 'inspect_track.zip');
    await selectVisRoadInOutliner(ui);

    await ui.waitForTestId('material-inspector', { state: 'visible' });
    await ui.waitForTestId('material-shader-select', { state: 'visible' });

    const shader = await ui.getValueTestId('material-shader-select');
    assert.equal(shader, 'ksPerPixel', `Expected VIS_ROAD shader ksPerPixel, got "${shader}"`);
    assert.ok(VANILLA_AC_SHADERS.includes(shader));

    const inspectorText = (await ui.getTextTestId('material-inspector')).trim();
    assert.ok(inspectorText.length > 0, 'material-inspector must render material details');
    assert.ok(
      /mat_asphalt|asphalt\.dds|ksPerPixel/i.test(inspectorText),
      `material-inspector text missing material/texture info: "${inspectorText}"`
    );

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F22-03',
  tier: 1,
  features: [22],
  kind: 'ui',
  title: 'Unlocking Direct KN5 Edit switches edit-mode-badge to direct and enables shader switching',
  async fn({ assert, fixtures, ui }) {
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'direct_shader_track' });
    await importTrackZipIntoStudio(ui, zipBytes, 'direct_shader_track.zip');
    assert.equal(await readEditMode(ui), 'overlay');

    await ui.clickTestId('btn-toggle-direct-edit');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="edit-mode-badge"]');
        if (!el) return false;
        const raw = `${el.getAttribute('data-mode') || ''} ${el.getAttribute('data-state') || ''} ${el.textContent || ''}`;
        return raw.toLowerCase().includes('direct');
      },
      undefined,
      { timeoutMs: 8_000 }
    );
    assert.equal(await readEditMode(ui), 'direct');

    await selectVisRoadInOutliner(ui);
    await ui.waitForTestId('material-shader-select', { state: 'visible' });
    assert.equal(await ui.getAttributeTestId('material-shader-select', 'disabled'), null);

    await ui.selectTestId('material-shader-select', 'ksPerPixelNM');
    assert.equal(await ui.getValueTestId('material-shader-select'), 'ksPerPixelNM');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const zipInfo = fixtures.inspectZip(dl.bytes);
    const kn5Key = zipInfo.paths.find((p) => p.endsWith('direct_shader_track.kn5'));
    assert.ok(kn5Key, 'Exported ZIP missing direct_shader_track.kn5');

    const kn5Info = fixtures.inspectKn5Binary(zipInfo.entries.get(kn5Key));
    assert.equal(kn5Info.valid, true, `Repacked KN5 invalid: ${kn5Info.error ?? ''}`);
    assert.ok(
      kn5Info.materials.some((m) => m.shaderName === 'ksPerPixelNM'),
      `Repacked KN5 materials do not contain updated ksPerPixelNM shader: ${JSON.stringify(kn5Info.materials)}`
    );

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F22-04',
  tier: 1,
  features: [22],
  kind: 'hybrid',
  title: 'Uploading a custom PNG texture in Direct Edit mode updates material and persists in exported KN5',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'decodePng', 'decodeDds']);
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'tex_replace_track' });
    const customPng = fixtures.buildPng({ width: 32, height: 32, color: [220, 48, 24, 255] });

    await importTrackZipIntoStudio(ui, zipBytes, 'tex_replace_track.zip');
    await ui.clickTestId('btn-toggle-direct-edit');
    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="edit-mode-badge"]');
        if (!el) return false;
        const raw = `${el.getAttribute('data-mode') || ''} ${el.getAttribute('data-state') || ''} ${el.textContent || ''}`;
        return raw.toLowerCase().includes('direct');
      },
      undefined,
      { timeoutMs: 8_000 }
    );
    assert.equal(await readEditMode(ui), 'direct');

    await selectVisRoadInOutliner(ui);
    await ui.waitForTestId('material-inspector', { state: 'visible' });
    await ui.waitForTestId('texture-upload-input', { state: 'attached' });
    await ui.uploadBytesToTestId('texture-upload-input', {
      filename: 'custom_asphalt.png',
      bytes: customPng,
      mimeType: 'image/png',
    });
    await waitAnimationFrames(ui, 3);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const kn5Bytes = bundle.files.get('tex_replace_track.kn5');
    assert.ok(kn5Bytes instanceof Uint8Array);
    assert.equal(core.parseKn5(kn5Bytes).ok, true);

    const kn5Info = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(kn5Info.valid, true);
    let found32x32 = false;
    for (const tex of kn5Info.textures) {
      const slice = kn5Bytes.subarray(tex.dataOffset, tex.dataOffset + tex.dataLength);
      const isDds = slice.byteLength >= 4 && DEC.decode(slice.subarray(0, 4)) === 'DDS ';
      const isPng = slice.byteLength >= 8 && slice[0] === 0x89 && slice[1] === 0x50 && slice[2] === 0x4e && slice[3] === 0x47;
      if (isPng) {
        const img = core.decodePng(slice);
        if (img.width === 32 && img.height === 32) {
          found32x32 = true;
          break;
        }
      } else if (isDds) {
        const img = core.decodeDds(slice);
        if (img.width === 32 && img.height === 32) {
          found32x32 = true;
          break;
        }
      }
    }
    assert.equal(found32x32, true, 'Uploaded 32x32 custom texture did not persist in repacked KN5');

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F22-05',
  tier: 1,
  features: [22],
  kind: 'hybrid',
  title: 'Safe Overlay Mode export emits models.ini plus overlay KN5 while keeping base KN5 byte-identical',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseModelsIni', 'parseKn5']);
    const origBundle = fixtures.buildValidTrackBundle({ trackId: 'overlay_preserve_track' });
    const origBaseKn5 = origBundle.files.get('overlay_preserve_track.kn5').slice();
    const zipBytes = fixtures.buildValidTrackZip({ bundle: origBundle });

    await importTrackZipIntoStudio(ui, zipBytes, 'overlay_preserve_track.zip');
    assert.equal(await readEditMode(ui), 'overlay');

    const placement = await placeAcObjectOnRoad(ui, 'AC_PIT');
    assert.ok(
      placement.afterTotal > placement.beforeTotal || placement.afterTyped > placement.beforeTyped,
      'Overlay AC_PIT placement must add an overlay node'
    );

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const outBundle = core.unpackTrackZip(dl.bytes);
    const outBaseKn5 = outBundle.files.get('overlay_preserve_track.kn5');
    assert.ok(outBaseKn5 instanceof Uint8Array, 'Base KN5 missing from Safe Overlay export');
    assert.equal(
      Buffer.compare(Buffer.from(outBaseKn5), Buffer.from(origBaseKn5)),
      0,
      'Safe Overlay Mode must preserve base .kn5 byte-for-byte!'
    );

    const modelsKey = [...outBundle.files.keys()].find((k) => /^models(_[a-z0-9_]+)?\.ini$/i.test(k));
    assert.ok(modelsKey, 'Safe Overlay Mode export must emit models.ini or models_<layout>.ini');
    const modelsText = DEC.decode(outBundle.files.get(modelsKey));
    assert.ok(core.parseModelsIni(modelsText) != null);
    assert.ok(modelsText.includes('overlay_preserve_track.kn5'), 'models*.ini must reference base .kn5');

    const overlayKn5Key = [...outBundle.files.keys()].find(
      (k) => k.endsWith('.kn5') && k !== 'overlay_preserve_track.kn5'
    );
    assert.ok(overlayKn5Key, 'Safe Overlay Mode export must include an additive overlay .kn5 file');
    assert.ok(modelsText.includes(overlayKn5Key), `models*.ini must reference overlay file "${overlayKn5Key}"`);
    assert.equal(core.parseKn5(outBundle.files.get(overlayKn5Key)).ok, true);

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F22-06',
  tier: 1,
  features: [22],
  kind: 'ui',
  title: 'Exporting a loaded existing track to .glb downloads a valid glTF 2.0 binary',
  async fn({ assert, fixtures, ui }) {
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'glb_export_track' });
    await importTrackZipIntoStudio(ui, zipBytes, 'glb_export_track.zip');

    const dl = await ui.expectDownloadByTestId('btn-export-glb', { timeoutMs: 25_000 });
    assert.ok(dl.size > 20, 'Downloaded GLB file too small');
    assert.match(dl.suggestedFilename, /\.glb$/i);

    const glb = fixtures.inspectGlb(dl.bytes);
    assert.equal(glb.valid, true, `inspectGlb failed: ${glb.error ?? ''}`);
    assert.equal(glb.magic, 0x46546c67);
    assert.equal(glb.magicString, 'glTF');
    assert.equal(glb.version, 2);
    assert.equal(glb.aligned4, true);
    assert.equal(glb.exactLength, true);
    assert.equal(glb.gltfJson.asset?.version, '2.0');
    assert.ok(Array.isArray(glb.gltfJson.meshes) && glb.gltfJson.meshes.length >= 1);

    for (const im of glb.images) {
      assert.equal(im.isDds, false, 'GLB must not embed raw DDS');
      assert.equal(im.isPng, true);
      assert.equal(im.pngValid, true);
    }

    await ui.assertNoPageErrors();
  },
});

/* ============================================================================
 * Feature 23 — AC Special-Object Placer & Visual Data/CSP Editors (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F23-01',
  tier: 1,
  features: [23],
  kind: 'hybrid',
  title: 'AC Special-Object Placer snaps AC_PIT, AC_START, and AC_HOTLAP_START onto road elevation',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5']);
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'placer_track', pitboxes: 1 });
    await importTrackZipIntoStudio(ui, zipBytes, 'placer_track.zip');

    for (const objType of ['AC_PIT', 'AC_START', 'AC_HOTLAP_START']) {
      const res = await placeAcObjectOnRoad(ui, objType);
      assert.ok(
        res.afterTotal > res.beforeTotal || res.afterTyped > res.beforeTyped,
        `Placing ${objType} did not add a node to scene-outliner`
      );
    }

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const outBundle = core.unpackTrackZip(dl.bytes);
    const kn5Keys = [...outBundle.files.keys()].filter((k) => k.endsWith('.kn5'));
    assert.ok(kn5Keys.length >= 1);

    const allDummies = [];
    for (const k of kn5Keys) {
      const kn5Bytes = outBundle.files.get(k);
      assert.equal(core.parseKn5(kn5Bytes).ok, true, `Exported ${k} failed parseKn5`);
      const info = fixtures.inspectKn5Binary(kn5Bytes);
      assert.equal(info.valid, true);
      for (const n of info.nodes) {
        if (n.nodeClass === 1) allDummies.push(n);
      }
    }

    const pitDummies = allDummies.filter((d) => /^AC_PIT_\d+$/i.test(d.name));
    const startDummies = allDummies.filter((d) => /^AC_START_\d+$/i.test(d.name));
    const hotlapDummies = allDummies.filter((d) => /^AC_HOTLAP_START_\d+$/i.test(d.name));
    assert.ok(pitDummies.length >= 2, `Expected >= 2 AC_PIT dummies after placement, got ${pitDummies.length}`);
    assert.ok(startDummies.length >= 2, `Expected >= 2 AC_START dummies after placement, got ${startDummies.length}`);
    assert.ok(hotlapDummies.length >= 1, `Expected >= 1 AC_HOTLAP_START dummy after placement`);

    for (const d of [...pitDummies, ...startDummies, ...hotlapDummies]) {
      assert.equal(d.active, 1, `Placed dummy "${d.name}" must be active=1`);
      assert.ok(d.transform.every(Number.isFinite), `Placed dummy "${d.name}" has non-finite transform`);
      const y = d.transform[13];
      assert.ok(y >= -0.5 && y <= 3.0, `Placed dummy "${d.name}" snapped elevation y=${y} out of [-0.5, 3.0]m`);
    }

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F23-02',
  tier: 1,
  features: [23],
  kind: 'hybrid',
  title: 'Visual surfaces.ini panel lists existing surfaces and adds a new surface into exported INI',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseSurfacesIni']);
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'surfaces_edit_track' });
    await importTrackZipIntoStudio(ui, zipBytes, 'surfaces_edit_track.zip');

    await ui.clickTestId('tab-surfaces');
    await ui.waitForTestId('surfaces-add-btn', { state: 'visible' });

    const pageSurfaceText = await ui.evaluate(() => {
      const inputs = [...document.querySelectorAll('input, textarea, select')].map((el) => el.value || '');
      return `${document.body.innerText} ${inputs.join(' ')}`;
    });
    assert.ok(/ROAD/i.test(pageSurfaceText), 'Surfaces panel must display ROAD');
    assert.ok(/GRASS/i.test(pageSurfaceText), 'Surfaces panel must display GRASS');
    assert.ok(/KERB/i.test(pageSurfaceText), 'Surfaces panel must display KERB');

    await ui.clickTestId('surfaces-add-btn');
    await ui.waitForTimeout(200);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const surfaces = core.parseSurfacesIni(DEC.decode(bundle.files.get('data/surfaces.ini')));
    assert.ok(surfaces.length >= 6, `Expected >= 6 surfaces after adding one, got ${surfaces.length}`);
    const keys = surfaces.map((s) => String(s.key ?? s.KEY ?? '').toUpperCase());
    assert.ok(keys.includes('ROAD') && keys.includes('GRASS') && keys.includes('KERB'));

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F23-03',
  tier: 1,
  features: [23],
  kind: 'hybrid',
  title: 'Visual ui_track.json panel edits track name and pitboxes and persists them into exported JSON',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseUiTrackJson']);
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'ui_meta_track', pitboxes: 4 });
    await importTrackZipIntoStudio(ui, zipBytes, 'ui_meta_track.zip');

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForTestId('ui-track-name-input', { state: 'visible' });
    await ui.waitForTestId('ui-track-pitboxes-input', { state: 'visible' });

    await ui.fillTestId('ui-track-name-input', 'Monza Test');
    await ui.press('ui-track-name-input', 'Enter');
    await ui.fillTestId('ui-track-pitboxes-input', '12');
    await ui.press('ui-track-pitboxes-input', 'Enter');

    assert.equal(await ui.getValueTestId('ui-track-name-input'), 'Monza Test');
    assert.equal(await ui.getValueTestId('ui-track-pitboxes-input'), '12');

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    const uiMeta = core.parseUiTrackJson(DEC.decode(bundle.files.get('ui/ui_track.json')));
    assert.equal(uiMeta.name, 'Monza Test');
    assert.equal(String(uiMeta.pitboxes), '12');

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F23-04',
  tier: 1,
  features: [23],
  kind: 'hybrid',
  title: 'Visual CSP, models, and AI panels render cleanly and export enabled GrassFX, RainFX, and Lights',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseExtConfigIni']);
    const zipBytes = fixtures.buildValidTrackZip({ trackId: 'csp_panels_track', includeCsp: false });
    await importTrackZipIntoStudio(ui, zipBytes, 'csp_panels_track.zip');

    await ui.clickTestId('tab-csp');
    await ui.waitForTestId('csp-enable-grassfx', { state: 'visible' });
    await ui.waitForTestId('csp-enable-rainfx', { state: 'visible' });
    await ui.waitForTestId('csp-enable-lights', { state: 'visible' });

    await setToggleState(ui, 'csp-enable-grassfx', true);
    await setToggleState(ui, 'csp-enable-rainfx', true);
    await setToggleState(ui, 'csp-enable-lights', true);

    await ui.clickTestId('tab-models');
    await ui.waitForTimeout(150);
    await ui.clickTestId('tab-ai');
    await ui.waitForTimeout(150);

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
    const bundle = core.unpackTrackZip(dl.bytes);
    assert.equal(bundle.files.has('extension/ext_config.ini'), true, 'Expected extension/ext_config.ini in exported ZIP');

    const extText = DEC.decode(bundle.files.get('extension/ext_config.ini'));
    assert.ok(extText.includes('[GRASS_FX]'), 'Exported ext_config.ini missing [GRASS_FX]');
    assert.ok(extText.includes('[RAIN_FX]'), 'Exported ext_config.ini missing [RAIN_FX]');
    assert.match(extText, /\[LIGHT_SERIES_[^\]]+\]/, 'Exported ext_config.ini missing [LIGHT_SERIES_*]');
    assert.ok(core.parseExtConfigIni(extText) != null);

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F23-05',
  tier: 1,
  features: [23],
  kind: 'hybrid',
  title: 'Live Validator HUD displays valid status and zero errors on a compliant loaded track',
  async fn({ assert, core, ui }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'packTrackZip']);
    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    assert.equal(compiled.validation.valid, true);
    const zipBytes = core.packTrackZip(compiled.bundle);

    await importTrackZipIntoStudio(ui, zipBytes, 'club_circuit.zip');
    await ui.clickTestId('tab-validator');
    await ui.waitForTestId('validator-status-badge', { state: 'visible' });
    await ui.waitForTestId('validator-error-count', { state: 'visible' });
    await ui.waitForTestId('validator-warning-count', { state: 'visible' });
    await ui.waitForTestId('validator-issue-list', { state: 'visible' });

    const statusAttr =
      (await ui.getAttributeTestId('validator-status-badge', 'data-status')) ||
      (await ui.getAttributeTestId('validator-status-badge', 'data-valid')) ||
      '';
    const statusText = (await ui.getTextTestId('validator-status-badge')).trim();
    const combinedStatus = `${statusAttr} ${statusText}`.toLowerCase();
    const cleanedStatus = combinedStatus.replace(/\b0\s+errors?\b/g, '');
    assert.ok(
      /valid|pass|ok|clean|ready|true/.test(combinedStatus) &&
        !/\b(invalid|fail(?:ed)?|errors?|false)\b/.test(cleanedStatus),
      `Expected valid validator status badge, got attr="${statusAttr}" text="${statusText}"`
    );

    const errText = (await ui.getTextTestId('validator-error-count')).trim();
    const errMatch = /\d+/.exec(errText);
    assert.ok(errMatch, `validator-error-count missing digits: "${errText}"`);
    assert.equal(Number(errMatch[0]), 0, `Expected 0 validation errors on compliant track, got "${errText}"`);

    const warnText = (await ui.getTextTestId('validator-warning-count')).trim();
    assert.match(warnText, /\d+/, `validator-warning-count missing digits: "${warnText}"`);
    assert.equal(await ui.isVisibleTestId('validator-issue-list'), true);

    await ui.assertNoPageErrors();
  },
});
