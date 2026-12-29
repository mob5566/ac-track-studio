import { defineTest } from '../lib/registry.mjs';
import { STARTER_TEMPLATE_IDS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

/* ============================================================================
 * Pure Local Helpers (zero import-time side effects)
 * ========================================================================== */

async function installWebGLContextLossTracker(ui) {
  await ui.addInitScript(() => {
    window.__e2eWebglContextLost = 0;
    window.addEventListener(
      'webglcontextlost',
      () => {
        window.__e2eWebglContextLost += 1;
      },
      true
    );
  });
}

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

async function setNumericInput(ui, testId, numValue) {
  await ui.waitForTestId(testId, { state: 'visible' });
  await ui.fillTestId(testId, String(numValue));
  await ui.press(testId, 'Enter');
  await ui.evaluate((id) => {
    const el = document.querySelector(`[data-testid=${JSON.stringify(id)}]`);
    if (el && typeof el.blur === 'function') el.blur();
  }, testId);
}

async function loadStarterTemplateInStudio(ui, templateId) {
  await ui.waitForTestId('studio-app');
  if (await ui.isVisibleTestId('mode-create-btn')) {
    await ui.clickTestId('mode-create-btn');
  }
  await ui.waitForTestId('template-select');
  await ui.selectTestId('template-select', templateId);
  await ui.clickTestId('template-load-btn');
  await waitAnimationFrames(ui, 4);
}

function findSplineObject(project) {
  return project?.spline ?? project?.roadSpline ?? project?.mainSpline ?? null;
}

function getProjectTrackId(project) {
  const tid = project?.trackId ?? project?.id ?? project?.meta?.trackId ?? project?.metadata?.trackId;
  return typeof tid === 'string' ? tid : null;
}

function findSplineNodes(project) {
  const sp = findSplineObject(project);
  if (sp && typeof sp === 'object') {
    for (const key of ['nodes', 'points', 'controlPoints']) {
      if (Array.isArray(sp[key]) && sp[key].length > 0) return sp[key];
    }
  }
  for (const key of ['nodes', 'controlPoints']) {
    if (Array.isArray(project?.[key]) && project[key].length > 0) return project[key];
  }
  return null;
}

function getNodePos(node) {
  if (Array.isArray(node?.position)) return [node.position[0], node.position[1], node.position[2]];
  if (node?.position && typeof node.position === 'object') {
    return [node.position.x, node.position.y, node.position.z];
  }
  return [node.x, node.y, node.z];
}

function getNodeY(node) {
  if (typeof node?.y === 'number') return node.y;
  if (Array.isArray(node?.position)) return node.position[1];
  if (node?.position && typeof node.position.y === 'number') return node.position.y;
  return undefined;
}

function setNodeY(node, value) {
  if (typeof node?.y === 'number') {
    node.y = value;
    return true;
  }
  if (Array.isArray(node?.position)) {
    node.position[1] = value;
    return true;
  }
  if (node?.position && typeof node.position.y === 'number') {
    node.position.y = value;
    return true;
  }
  return false;
}

function getNodeBanking(node) {
  if (typeof node?.bankingDeg === 'number') return { key: 'bankingDeg', val: node.bankingDeg };
  if (typeof node?.bankingRad === 'number') return { key: 'bankingRad', val: node.bankingRad };
  if (typeof node?.banking === 'number') return { key: 'banking', val: node.banking };
  return null;
}

function isSplineClosed(project) {
  const sp = findSplineObject(project);
  return Boolean(sp?.closed ?? sp?.isClosed ?? project?.closed);
}

function getKerbRanges(project) {
  const sp = findSplineObject(project);
  if (Array.isArray(sp?.kerbRanges)) return sp.kerbRanges;
  if (Array.isArray(project?.kerbRanges)) return project.kerbRanges;
  return [];
}

function getWallRanges(project) {
  const sp = findSplineObject(project);
  if (Array.isArray(sp?.wallRanges)) return sp.wallRanges;
  if (Array.isArray(project?.wallRanges)) return project.wallRanges;
  return [];
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ============================================================================
 * Feature 20 — 3D WebGL2 Studio Shell, 2D Plan & Elevation/Banking Graph (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F20-01',
  tier: 1,
  features: [20],
  kind: 'ui',
  title: 'Studio shell boots in WebGL2 with visible viewport and working mode switcher',
  async fn({ assert, ui }) {
    await installWebGLContextLossTracker(ui);
    await ui.goto('/');
    await ui.waitForTestId('studio-app');
    await ui.waitForTestId('viewport-canvas');
    await ui.waitForTestId('mode-create-btn');
    await ui.waitForTestId('mode-edit-btn');

    const gl = await ui.probeWebGL2();
    assert.equal(gl.supported, true, 'WebGL2 must be supported in headless Chromium');
    assert.ok(String(gl.version).includes('WebGL 2.0'), `Unexpected WebGL version: ${gl.version}`);

    await waitAnimationFrames(ui, 3);
    const snap = await ui.inspectCanvas('viewport-canvas');
    assert.ok(snap.width > 100 && snap.height > 100, `Viewport too small: ${snap.width}x${snap.height}`);
    assert.equal(snap.isBlank, false, '3D WebGL2 viewport canvas rendered blank');
    assert.ok(snap.uniqueColors >= 2, `Expected >= 2 colors in viewport, got ${snap.uniqueColors}`);

    await ui.clickTestId('mode-edit-btn');
    await ui.waitForTimeout(150);
    assert.equal(await ui.isVisibleTestId('studio-app'), true);
    assert.equal(await ui.isVisibleTestId('viewport-canvas'), true);

    await ui.clickTestId('mode-create-btn');
    await ui.waitForTimeout(150);
    const createControlVisible =
      (await ui.isVisibleTestId('template-select')) || (await ui.isVisibleTestId('btn-add-node'));
    assert.equal(createControlVisible, true, 'Create mode controls must be visible after switching back');

    const lostCount = await ui.evaluate(() => window.__e2eWebglContextLost ?? 0);
    assert.equal(lostCount, 0, `Detected ${lostCount} WebGL context loss events`);
    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F20-02',
  tier: 1,
  features: [20],
  kind: 'ui',
  title: 'Loading all 3 starter templates renders distinct non-blank 2D plan and elevation graphs',
  async fn({ assert, ui }) {
    await ui.goto('/');
    await ui.waitForTestId('studio-app');
    await ui.clickTestId('mode-create-btn');

    const snaps = {};
    for (const tplId of STARTER_TEMPLATE_IDS) {
      await ui.selectTestId('template-select', tplId);
      await ui.clickTestId('template-load-btn');
      await ui.waitForTestId('plan-2d-canvas');
      await ui.waitForTestId('elevation-profile-canvas');
      await waitAnimationFrames(ui, 4);
      await ui.waitForTimeout(200);

      const plan = await ui.inspectCanvas('plan-2d-canvas');
      const elev = await ui.inspectCanvas('elevation-profile-canvas');
      assert.ok(plan.width > 50 && plan.height > 50, `${tplId} plan-2d-canvas too small`);
      assert.equal(plan.isBlank, false, `${tplId} plan-2d-canvas rendered blank`);
      assert.ok(plan.uniqueColors >= 2, `${tplId} plan-2d-canvas needs >= 2 colors`);

      assert.ok(elev.width > 50 && elev.height > 50, `${tplId} elevation-profile-canvas too small`);
      assert.equal(elev.isBlank, false, `${tplId} elevation-profile-canvas rendered blank`);
      assert.ok(elev.uniqueColors >= 2, `${tplId} elevation-profile-canvas needs >= 2 colors`);

      snaps[tplId] = { plan, elev };
    }

    const pairs = [
      ['club_circuit', 'alpine_hillclimb'],
      ['club_circuit', 'banked_oval'],
      ['alpine_hillclimb', 'banked_oval'],
    ];
    for (const [a, b] of pairs) {
      let maxChange = 0;
      if (snaps[a].plan.width === snaps[b].plan.width && snaps[a].plan.height === snaps[b].plan.height) {
        const diffPlan = await ui.compareCanvasPngs(snaps[a].plan.pngBytes, snaps[b].plan.pngBytes);
        maxChange = Math.max(maxChange, diffPlan.changedPixelRatio);
      } else {
        maxChange = 1;
      }
      if (snaps[a].elev.width === snaps[b].elev.width && snaps[a].elev.height === snaps[b].elev.height) {
        const diffElev = await ui.compareCanvasPngs(snaps[a].elev.pngBytes, snaps[b].elev.pngBytes);
        maxChange = Math.max(maxChange, diffElev.changedPixelRatio);
      } else {
        maxChange = 1;
      }
      assert.ok(
        maxChange > 0.002,
        `Templates "${a}" and "${b}" rendered indistinguishable 2D plan & elevation canvases (maxChange=${maxChange})`
      );
    }

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F20-03',
  tier: 1,
  features: [20],
  kind: 'ui',
  title: 'Adding, editing X/Y/Z/width/banking, and deleting a spline node updates synchronized views',
  async fn({ assert, ui }) {
    await ui.goto('/');
    await loadStarterTemplateInStudio(ui, 'club_circuit');
    await ui.waitForTestId('plan-2d-canvas');
    await ui.waitForTestId('viewport-canvas');

    const planBefore = await ui.inspectCanvas('plan-2d-canvas');
    const vpBefore = await ui.inspectCanvas('viewport-canvas');

    await ui.clickTestId('btn-add-node');
    await waitAnimationFrames(ui, 2);

    for (const id of [
      'node-inspector-x',
      'node-inspector-y',
      'node-inspector-z',
      'node-inspector-width',
      'node-inspector-banking',
    ]) {
      await ui.waitForTestId(id, { state: 'visible' });
    }

    await setNumericInput(ui, 'node-inspector-x', 135);
    await setNumericInput(ui, 'node-inspector-y', 18.5);
    await setNumericInput(ui, 'node-inspector-z', -95);
    await setNumericInput(ui, 'node-inspector-width', 16);
    await setNumericInput(ui, 'node-inspector-banking', 7.5);
    await waitAnimationFrames(ui, 3);

    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-x')) - 135) < 0.1);
    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-y')) - 18.5) < 0.1);
    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-z')) - -95) < 0.1);
    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-width')) - 16) < 0.1);
    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-banking')) - 7.5) < 0.1);

    const planAfter = await ui.inspectCanvas('plan-2d-canvas');
    const elevAfter = await ui.inspectCanvas('elevation-profile-canvas');
    const vpAfter = await ui.inspectCanvas('viewport-canvas');
    assert.equal(planAfter.isBlank, false);
    assert.equal(elevAfter.isBlank, false);

    let viewChanged = false;
    if (planBefore.width === planAfter.width && planBefore.height === planAfter.height) {
      const dPlan = await ui.compareCanvasPngs(planBefore.pngBytes, planAfter.pngBytes);
      if (dPlan.changedPixelRatio > 0) viewChanged = true;
    }
    if (!viewChanged && vpBefore.width === vpAfter.width && vpBefore.height === vpAfter.height) {
      const dVp = await ui.compareCanvasPngs(vpBefore.pngBytes, vpAfter.pngBytes);
      if (dVp.changedPixelRatio > 0) viewChanged = true;
    }
    assert.equal(viewChanged, true, 'Adding and moving a spline node must visually update synchronized canvases');

    await ui.clickTestId('btn-delete-node');
    await waitAnimationFrames(ui, 3);

    const inspectorVisible = await ui.isVisibleTestId('node-inspector-x');
    let stillSameNode = true;
    if (inspectorVisible) {
      const curX = Number(await ui.getValueTestId('node-inspector-x'));
      const curY = Number(await ui.getValueTestId('node-inspector-y'));
      const curZ = Number(await ui.getValueTestId('node-inspector-z'));
      stillSameNode = Math.abs(curX - 135) < 0.1 && Math.abs(curY - 18.5) < 0.1 && Math.abs(curZ - -95) < 0.1;
    }
    const planPostDel = await ui.inspectCanvas('plan-2d-canvas');
    const planChangedBack =
      planAfter.width === planPostDel.width &&
      planAfter.height === planPostDel.height &&
      (await ui.compareCanvasPngs(planAfter.pngBytes, planPostDel.pngBytes)).changedPixelRatio > 0;
    assert.ok(
      inspectorVisible ? (!stillSameNode || planChangedBack) : planChangedBack,
      'Deleting the added node must remove it from inspector/plan'
    );

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F20-04',
  tier: 1,
  features: [20],
  kind: 'hybrid',
  title: 'Toggling closed-loop, pit-lane, kerb ranges, and wall ranges reflects in compiled export',
  async fn({ assert, fixtures, core, ui }) {
    requireCoreExports(core, ['unpackTrackZip', 'parseKn5', 'parseActrackProject']);
    await ui.goto('/');
    // Start from alpine_hillclimb (open-loop, pit lane disabled) so toggling ON proves real state mutation
    await loadStarterTemplateInStudio(ui, 'alpine_hillclimb');

    // Capture baseline project and compiled export BEFORE toggling/adding
    const dlActrackBefore = await ui.expectDownloadByTestId('btn-save-actrack', { timeoutMs: 20_000 });
    assert.ok(dlActrackBefore.size > 0, 'Baseline .actrack save must be non-empty');
    const projBefore = core.parseActrackProject(dlActrackBefore.bytes);
    assert.equal(isSplineClosed(projBefore), false, 'Baseline alpine_hillclimb must start open-loop');
    assert.equal(
      Boolean(projBefore.pitLane?.enabled),
      false,
      'Baseline alpine_hillclimb must start with pitLane disabled'
    );
    const kerbsBefore = getKerbRanges(projBefore).length;
    const wallsBefore = getWallRanges(projBefore).length;

    const dlZipBefore = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    assert.ok(dlZipBefore.size > 0, 'Baseline CM ZIP export must be non-empty');
    const bundleBefore = core.unpackTrackZip(dlZipBefore.bytes);
    const kn5KeyBefore = bundleBefore.files.has(`${bundleBefore.trackId}.kn5`)
      ? `${bundleBefore.trackId}.kn5`
      : [...bundleBefore.files.keys()].find((k) => k.endsWith('.kn5'));
    assert.ok(kn5KeyBefore, 'Baseline exported bundle missing .kn5 file');
    const kn5InfoBefore = fixtures.inspectKn5Binary(bundleBefore.files.get(kn5KeyBefore));
    assert.equal(kn5InfoBefore.valid, true);
    assert.equal(
      bundleBefore.files.has('ai/pit_lane.ai'),
      false,
      'Baseline alpine_hillclimb must not export ai/pit_lane.ai before pit lane is enabled'
    );

    // Enable closed-loop & pit-lane, and add kerb + wall ranges
    await ui.waitForTestId('toggle-closed-loop', { state: 'visible' });
    await ui.waitForTestId('toggle-pit-lane', { state: 'visible' });
    await setToggleState(ui, 'toggle-closed-loop', true);
    await setToggleState(ui, 'toggle-pit-lane', true);
    await ui.clickTestId('btn-add-kerb-range');
    await ui.clickTestId('btn-add-wall-range');
    await waitAnimationFrames(ui, 3);

    // Capture post-edit project and compiled export
    const dlActrackAfter = await ui.expectDownloadByTestId('btn-save-actrack', { timeoutMs: 20_000 });
    assert.ok(dlActrackAfter.size > 0, 'Post-edit .actrack save must be non-empty');
    const projAfter = core.parseActrackProject(dlActrackAfter.bytes);
    assert.equal(
      isSplineClosed(projAfter),
      true,
      'toggle-closed-loop ON did not switch project spline to closed loop'
    );
    assert.equal(
      Boolean(projAfter.pitLane?.enabled),
      true,
      'toggle-pit-lane ON did not enable project pitLane'
    );
    const kerbsAfter = getKerbRanges(projAfter).length;
    const wallsAfter = getWallRanges(projAfter).length;

    const dl = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 30_000 });
    assert.ok(dl.size > 0, 'Exported CM ZIP must be non-empty');

    const bundle = core.unpackTrackZip(dl.bytes);
    const kn5Key = bundle.files.has(`${bundle.trackId}.kn5`)
      ? `${bundle.trackId}.kn5`
      : [...bundle.files.keys()].find((k) => k.endsWith('.kn5'));
    assert.ok(kn5Key, 'Exported bundle missing .kn5 file');

    const kn5Bytes = bundle.files.get(kn5Key);
    assert.equal(core.parseKn5(kn5Bytes).ok, true);
    const kn5Info = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(kn5Info.valid, true);
    assert.ok(kn5Info.nodeNames.some((n) => /^1KERB/i.test(n)), 'Exported KN5 missing 1KERB mesh');
    assert.ok(kn5Info.nodeNames.some((n) => /^1WALL/i.test(n)), 'Exported KN5 missing 1WALL mesh');
    assert.ok(kn5Info.nodeNames.some((n) => /^1PIT/i.test(n)), 'toggle-pit-lane ON did not emit 1PIT mesh');
    assert.equal(bundle.files.has('ai/pit_lane.ai'), true, 'toggle-pit-lane ON did not generate ai/pit_lane.ai');

    assert.ok(
      kerbsAfter > kerbsBefore,
      `btn-add-kerb-range did not add a kerb range to project (ranges ${kerbsBefore}->${kerbsAfter})`
    );
    assert.ok(
      wallsAfter > wallsBefore,
      `btn-add-wall-range did not add a wall range to project (ranges ${wallsBefore}->${wallsAfter})`
    );

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F20-05',
  tier: 1,
  features: [20],
  kind: 'ui',
  title: 'Physics collider overlay and spline camera fly-through preview advance frames without WebGL errors',
  async fn({ assert, ui }) {
    await installWebGLContextLossTracker(ui);
    await ui.goto('/');
    await loadStarterTemplateInStudio(ui, 'club_circuit');
    await waitAnimationFrames(ui, 4);

    const frameNormal = await ui.inspectCanvas('viewport-canvas');
    assert.equal(frameNormal.isBlank, false);

    await setToggleState(ui, 'toggle-physics-overlay', true);
    await waitAnimationFrames(ui, 4);
    const frameOverlay = await ui.inspectCanvas('viewport-canvas');
    assert.equal(frameOverlay.isBlank, false);
    const overlayDiff = await ui.compareCanvasPngs(frameNormal.pngBytes, frameOverlay.pngBytes);
    assert.ok(
      overlayDiff.changedPixelRatio > 0.001,
      `Physics overlay toggle did not visibly alter viewport (changedPixelRatio=${overlayDiff.changedPixelRatio})`
    );

    await ui.clickTestId('btn-flythrough-preview');
    await waitAnimationFrames(ui, 2);
    const fly1 = await ui.inspectCanvas('viewport-canvas');
    await ui.waitForTimeout(550);
    const fly2 = await ui.inspectCanvas('viewport-canvas');
    assert.equal(fly1.isBlank, false);
    assert.equal(fly2.isBlank, false);
    const flyDiff = await ui.compareCanvasPngs(fly1.pngBytes, fly2.pngBytes);
    assert.ok(
      flyDiff.changedPixelRatio > 0.01,
      `Fly-through preview did not visibly advance camera (changedPixelRatio=${flyDiff.changedPixelRatio})`
    );

    await ui.clickTestId('btn-flythrough-preview');
    await ui.waitForTimeout(200);
    assert.equal(await ui.evaluate(() => window.__e2eWebglContextLost ?? 0), 0);
    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F20-06',
  tier: 1,
  features: [20],
  kind: 'ui',
  title: 'Undo and redo revert and restore node inspector elevation edits',
  async fn({ assert, ui }) {
    await ui.goto('/');
    await loadStarterTemplateInStudio(ui, 'club_circuit');
    await ui.waitForTestId('node-inspector-y', { state: 'visible' });

    const initialY = Number(await ui.getValueTestId('node-inspector-y'));
    assert.ok(Number.isFinite(initialY), `Expected finite initial node-inspector-y, got ${initialY}`);
    const targetY = Math.abs(initialY - 25) > 1 ? 25 : 35;

    await setNumericInput(ui, 'node-inspector-y', targetY);
    await waitAnimationFrames(ui, 2);
    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-y')) - targetY) < 0.01);

    await ui.clickTestId('btn-undo');
    await waitAnimationFrames(ui, 2);
    assert.ok(
      Math.abs(Number(await ui.getValueTestId('node-inspector-y')) - initialY) < 0.01,
      'btn-undo failed to restore initial elevation'
    );

    await ui.clickTestId('btn-redo');
    await waitAnimationFrames(ui, 2);
    assert.ok(
      Math.abs(Number(await ui.getValueTestId('node-inspector-y')) - targetY) < 0.01,
      'btn-redo failed to re-apply edited elevation'
    );

    await ui.assertNoPageErrors();
  },
});

/* ============================================================================
 * Feature 21 — Native .actrack Project Format & IndexedDB Autosave (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F21-01',
  tier: 1,
  features: [21],
  kind: 'core',
  title: 'Native .actrack round-trip preserves customized club_circuit spline, banking, kerbs, walls, and pit lane',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'serializeActrackProject', 'parseActrackProject']);
    const project = core.createStarterTemplate('club_circuit');
    const nodes = findSplineNodes(project);
    assert.ok(nodes && nodes.length >= 4);

    assert.equal(setNodeY(nodes[0], 17.25), true);
    nodes[0].width = 14.5;
    const bankInfo = getNodeBanking(nodes[0]);
    const targetBank = bankInfo?.key === 'bankingRad' ? 0.14 : 8.5;
    if (bankInfo) nodes[0][bankInfo.key] = targetBank;

    // Verify and customize kerbRanges, wallRanges, and pitLane so stripping any of them fails loudly
    const srcKerbs = getKerbRanges(project);
    const srcWalls = getWallRanges(project);
    assert.ok(srcKerbs.length >= 1, 'club_circuit must have >= 1 kerbRange');
    assert.ok(srcWalls.length >= 1, 'club_circuit must have >= 1 wallRange');
    assert.ok(project.pitLane && project.pitLane.enabled === true, 'club_circuit must have enabled pitLane');

    const customKerb = { id: 'e2e_custom_kerb', startT: 0.71, endT: 0.77, side: 'left', width: 1.35 };
    const customWall = { id: 'e2e_custom_wall', startT: 0.65, endT: 0.75, side: 'right', height: 1.45 };
    srcKerbs.push(customKerb);
    srcWalls.push(customWall);
    if (typeof project.pitLane.width === 'number') {
      project.pitLane.width = 11.5;
    }

    const bytes = core.serializeActrackProject(project);
    assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 0);

    const restored = core.parseActrackProject(bytes);
    const srcTid = getProjectTrackId(project);
    const dstTid = getProjectTrackId(restored);
    assert.ok(typeof srcTid === 'string' && srcTid.length > 0, 'Starter project must carry a non-empty trackId');
    assert.equal(dstTid, srcTid);
    const restoredNodes = findSplineNodes(restored);
    assert.ok(restoredNodes && restoredNodes.length === nodes.length);
    assert.ok(Math.abs(getNodeY(restoredNodes[0]) - 17.25) < 1e-4);
    assert.ok(Math.abs(restoredNodes[0].width - 14.5) < 1e-4);
    if (bankInfo) {
      assert.ok(Math.abs(restoredNodes[0][bankInfo.key] - targetBank) < 1e-4);
    }

    const restoredKerbs = getKerbRanges(restored);
    const restoredWalls = getWallRanges(restored);
    assert.equal(restoredKerbs.length, srcKerbs.length, 'kerbRanges count drifted across .actrack round-trip');
    assert.deepEqual(restoredKerbs, srcKerbs, 'kerbRanges content drifted across .actrack round-trip');
    assert.equal(restoredWalls.length, srcWalls.length, 'wallRanges count drifted across .actrack round-trip');
    assert.deepEqual(restoredWalls, srcWalls, 'wallRanges content drifted across .actrack round-trip');
    assert.ok(restored.pitLane && restored.pitLane.enabled === true, 'pitLane was stripped or disabled across .actrack round-trip');
    assert.deepEqual(restored.pitLane, project.pitLane, 'pitLane data drifted across .actrack round-trip');

    // Second round-trip confirms canonical stability
    const restored2 = core.parseActrackProject(core.serializeActrackProject(restored));
    assert.deepEqual(restored2, restored);
  },
});

defineTest({
  id: 'T1-F21-02',
  tier: 1,
  features: [21],
  kind: 'core',
  title: 'Native .actrack round-trip preserves alpine_hillclimb open topology and banked_oval banking metadata',
  async fn({ assert, core }) {
    requireCoreExports(core, [
      'createStarterTemplate',
      'serializeActrackProject',
      'parseActrackProject',
      'compileTrackProject',
    ]);
    for (const [id, expectClosed, expectPitEnabled] of [
      ['alpine_hillclimb', false, false],
      ['banked_oval', true, true],
    ]) {
      const proj = core.createStarterTemplate(id);
      const srcKerbs = getKerbRanges(proj);
      const srcWalls = getWallRanges(proj);
      assert.ok(srcKerbs.length >= 1, `${id} must have >= 1 kerbRange`);
      assert.ok(srcWalls.length >= 1, `${id} must have >= 1 wallRange`);

      const bytes = core.serializeActrackProject(proj);
      const parsed = core.parseActrackProject(bytes);
      const srcTid = getProjectTrackId(proj);
      const dstTid = getProjectTrackId(parsed);
      assert.ok(typeof srcTid === 'string' && srcTid.length > 0, `${id} must carry a non-empty trackId`);
      assert.equal(dstTid, srcTid);
      assert.equal(isSplineClosed(parsed), expectClosed, `${id} closed flag drifted across .actrack round-trip`);

      assert.deepEqual(getKerbRanges(parsed), srcKerbs, `${id} kerbRanges drifted across .actrack round-trip`);
      assert.deepEqual(getWallRanges(parsed), srcWalls, `${id} wallRanges drifted across .actrack round-trip`);
      assert.equal(
        Boolean(parsed.pitLane?.enabled),
        expectPitEnabled,
        `${id} pitLane.enabled drifted across .actrack round-trip`
      );
      assert.deepEqual(parsed.pitLane, proj.pitLane, `${id} pitLane drifted across .actrack round-trip`);

      const srcNodes = findSplineNodes(proj);
      const dstNodes = findSplineNodes(parsed);
      assert.equal(dstNodes.length, srcNodes.length);
      for (let i = 0; i < srcNodes.length; i++) {
        const a = getNodePos(srcNodes[i]);
        const b = getNodePos(dstNodes[i]);
        assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-5);
      }

      const compiled = core.compileTrackProject(parsed);
      assert.equal(compiled.validation.valid, true, `Round-tripped "${id}" failed compilation validation`);
    }
  },
});

defineTest({
  id: 'T1-F21-03',
  tier: 1,
  features: [21],
  kind: 'hybrid',
  title: 'Studio save .actrack button downloads valid project bytes parseable by parseActrackProject',
  async fn({ assert, core, ui }) {
    requireCoreExports(core, ['parseActrackProject']);
    await ui.goto('/');
    await loadStarterTemplateInStudio(ui, 'club_circuit');

    await setNumericInput(ui, 'node-inspector-y', 21.5);
    await waitAnimationFrames(ui, 2);

    const dl = await ui.expectDownloadByTestId('btn-save-actrack', { timeoutMs: 20_000 });
    assert.ok(dl.size > 0, 'Downloaded .actrack file must be non-empty');
    assert.match(dl.suggestedFilename, /\.actrack(\.json|\.zip)?$/i);

    const parsed = core.parseActrackProject(dl.bytes);
    assert.ok(parsed && typeof parsed === 'object');
    const nodes = findSplineNodes(parsed);
    assert.ok(nodes && nodes.length >= 4);
    assert.ok(
      nodes.some((n) => Math.abs(getNodeY(n) - 21.5) < 0.05),
      'Saved .actrack project did not preserve edited node elevation Y=21.5'
    );

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F21-04',
  tier: 1,
  features: [21],
  kind: 'hybrid',
  title: 'Uploading a customized .actrack file via input-load-actrack restores project state in Studio',
  async fn({ assert, core, ui }) {
    requireCoreExports(core, ['createStarterTemplate', 'serializeActrackProject']);
    const proj = core.createStarterTemplate('club_circuit');
    const nodes = findSplineNodes(proj);
    assert.ok(nodes && nodes.length >= 4);
    assert.equal(setNodeY(nodes[0], 42.5), true);

    const bytes = core.serializeActrackProject(proj);
    const isZip = bytes.byteLength >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    const filename = isZip ? 'custom_42.actrack.zip' : 'custom_42.actrack.json';
    const mimeType = isZip ? 'application/zip' : 'application/json';

    await ui.goto('/');
    await loadStarterTemplateInStudio(ui, 'banked_oval');

    await ui.waitForTestId('input-load-actrack', { state: 'attached' });
    await ui.uploadBytesToTestId('input-load-actrack', { filename, bytes, mimeType });

    await ui.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="node-inspector-y"]');
        return el && Math.abs(Number(el.value) - 42.5) < 0.1;
      },
      undefined,
      { timeoutMs: 10_000 }
    );

    assert.ok(Math.abs(Number(await ui.getValueTestId('node-inspector-y')) - 42.5) < 0.1);
    const plan = await ui.inspectCanvas('plan-2d-canvas');
    assert.equal(plan.isBlank, false);

    await ui.assertNoPageErrors();
  },
});

defineTest({
  id: 'T1-F21-05',
  tier: 1,
  features: [21],
  kind: 'ui',
  title: 'IndexedDB autosave persists edited track name and spline width across full page reload',
  async fn({ assert, ui }) {
    await ui.goto('/');
    await loadStarterTemplateInStudio(ui, 'club_circuit');

    if (await ui.isVisibleTestId('tab-spline')) {
      await ui.clickTestId('tab-spline');
    }
    await setNumericInput(ui, 'node-inspector-width', 17.5);

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForTestId('ui-track-name-input', { state: 'visible' });
    await ui.fillTestId('ui-track-name-input', 'Autosave Recovery Circuit');
    await ui.press('ui-track-name-input', 'Enter');
    await ui.evaluate(() => {
      const el = document.querySelector('[data-testid="ui-track-name-input"]');
      if (el && typeof el.blur === 'function') el.blur();
    });

    // Node-side polling with ui.evaluate(async () => ...) avoids debounced autosave race conditions
    // and never passes an async callback to ui.waitForFunction.
    const pollStart = Date.now();
    const pollTimeoutMs = 15_000;
    let lastProbe = {
      idbNames: [],
      recordCount: 0,
      hasEditedName: false,
      hasEditedWidth: false,
      statusReady: false,
      statusText: '',
    };

    while (Date.now() - pollStart < pollTimeoutMs) {
      lastProbe = await ui.evaluate(async () => {
        const el = document.querySelector('[data-testid="autosave-status"]');
        const t = (el?.textContent || '').trim().toLowerCase();
        const attr = (el?.getAttribute('data-status') || '').toLowerCase();
        const combined = `${attr} ${t}`;
        const statusReady =
          Boolean(el) &&
          /saved|synced|stored|recovered|ok/.test(combined) &&
          !/saving|pending|error|fail/.test(combined);

        const dbs =
          typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
        const idbNames = dbs.map((d) => d.name).filter(Boolean);
        let recordCount = 0;
        let hasEditedName = false;
        let hasEditedWidth = false;

        const decoder = new TextDecoder('utf-8', { fatal: false });
        const inspectVal = (val) => {
          let text = '';
          if (typeof val === 'string') {
            text = val;
          } else if (val instanceof Uint8Array) {
            text = decoder.decode(val);
          } else if (val instanceof ArrayBuffer) {
            text = decoder.decode(new Uint8Array(val));
          } else if (val && typeof val === 'object') {
            text = JSON.stringify(val, (_k, v) => {
              if (v instanceof Uint8Array) return decoder.decode(v);
              if (v instanceof ArrayBuffer) return decoder.decode(new Uint8Array(v));
              return v;
            });
          }
          if (text.includes('Autosave Recovery Circuit')) hasEditedName = true;
          if (/\b17\.5\b/.test(text)) hasEditedWidth = true;
        };

        for (const name of idbNames) {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error(`Failed to open IDB "${name}"`));
          });
          const storeNames = Array.from(db.objectStoreNames);
          for (const storeName of storeNames) {
            const records = await new Promise((resolve, reject) => {
              const tx = db.transaction(storeName, 'readonly');
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = () => resolve(req.result || []);
              req.onerror = () => reject(req.error || new Error(`Failed reading store "${storeName}"`));
            });
            recordCount += records.length;
            for (const rec of records) {
              inspectVal(rec);
            }
          }
          db.close();
        }

        return {
          idbNames,
          recordCount,
          hasEditedName,
          hasEditedWidth,
          statusReady,
          statusText: combined.trim(),
        };
      });

      const elapsed = Date.now() - pollStart;
      if (lastProbe.idbNames.length >= 1 && lastProbe.statusReady) {
        if (lastProbe.hasEditedName && lastProbe.hasEditedWidth) {
          break;
        }
        // Fallback if Studio persists compressed binary blobs in IndexedDB after debounce settles
        if (lastProbe.recordCount > 0 && elapsed >= 2_500) {
          break;
        }
      }
      await sleepMs(250);
    }

    assert.equal(
      lastProbe.statusReady,
      true,
      `autosave-status did not settle to saved state within ${pollTimeoutMs}ms (got "${lastProbe.statusText}")`
    );
    assert.ok(
      lastProbe.idbNames.length >= 1,
      `Expected >= 1 IndexedDB database for autosave, found: ${JSON.stringify(lastProbe.idbNames)}`
    );
    assert.ok(
      lastProbe.recordCount >= 1,
      `Expected >= 1 autosave record persisted in IndexedDB, found ${lastProbe.recordCount}`
    );

    await ui.reload();
    await ui.waitForTestId('studio-app');
    await ui.waitForTestId('viewport-canvas');

    await ui.clickTestId('tab-ui-meta');
    await ui.waitForTestId('ui-track-name-input', { state: 'visible' });
    assert.equal(await ui.getValueTestId('ui-track-name-input'), 'Autosave Recovery Circuit');

    await ui.clickTestId('tab-spline');
    await ui.waitForTestId('node-inspector-width', { state: 'visible' });
    assert.ok(
      Math.abs(Number(await ui.getValueTestId('node-inspector-width')) - 17.5) < 0.1,
      'Autosaved spline node width was not restored after page reload'
    );

    await ui.assertNoPageErrors();
  },
});
