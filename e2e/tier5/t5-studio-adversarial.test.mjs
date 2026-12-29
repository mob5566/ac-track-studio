/**
 * Tier 5 White-Box Adversarial E2E Suite — @ac-studio/studio (Real Chromium WebGL2 Playwright)
 * Reuses read-only helpers from ../lib/ without modifying any Phase-1 E2E files.
 */

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');

async function waitTwoFrames(ui) {
  await ui.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
}

async function bootStudio(ui, assert) {
  await ui.goto('/', { waitUntil: 'networkidle', timeoutMs: 25_000 });
  await ui.waitForTestId('studio-app', { state: 'visible', timeoutMs: 15_000 });
  await ui.waitForTestId('viewport-canvas', { state: 'visible', timeoutMs: 15_000 });
  const gl = await ui.probeWebGL2();
  assert.equal(gl.supported, true, 'WebGL2 must be active in headless Chromium');
  await waitTwoFrames(ui);
}

function decodeGlbJson(assert, glb) {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(dv.getUint32(0, true), 0x46546c67, 'Expected glTF magic');
  assert.equal(dv.getUint32(4, true), 2, 'Expected glTF version 2');
  const jsonLen = dv.getUint32(12, true);
  return JSON.parse(DEC.decode(glb.subarray(20, 20 + jsonLen)).trim());
}

export const tests = [
  {
    id: 'T5-STUDIO-M02-OVERLAY-GLB-EXPORT',
    kind: 'hybrid',
    title: 'Edit-Mode .glb export includes placed AC overlay objects without dropping them',
    async fn({ assert, core, ui }) {
      await bootStudio(ui, assert);

      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const zipBytes = core.packTrackZip(compiled.bundle, { includeRootFolder: true });

      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'club_circuit.zip',
        bytes: zipBytes,
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => {
          const badge = document.querySelector('[data-testid="edit-mode-badge"]');
          const outliner = document.querySelector('[data-testid="scene-outliner"]');
          return Boolean(badge && outliner && outliner.querySelectorAll('[data-testid^="outliner-node-"]').length > 0);
        },
        null,
        { timeoutMs: 20_000 }
      );

      // Count existing AC_PIT_* nodes before placing a new one
      const pitsBefore = await ui.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]')).map(
          (el) => el.getAttribute('data-testid')
        )
      );

      // Arm AC_PIT placement in Overlay Mode and click center of viewport canvas
      await ui.selectTestId('ac-object-type-select', 'AC_PIT');
      await ui.clickTestId('btn-place-ac-object');
      await ui.click('[data-testid="viewport-canvas"]');

      await ui.waitForFunction(
        (prevCount) =>
          document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]').length > prevCount,
        pitsBefore.length,
        { timeoutMs: 10_000 }
      );

      // Export .glb and verify the newly placed AC_PIT_* overlay node exists inside glTF JSON
      const dl = await ui.expectDownloadByTestId('btn-export-glb', { timeoutMs: 25_000 });
      assert.ok(dl.bytes.byteLength > 256, 'Downloaded .glb must be non-empty');
      const gltf = decodeGlbJson(assert, dl.bytes);
      const glbPitNames = gltf.nodes
        .map((n) => n.name)
        .filter((name) => typeof name === 'string' && /^AC_PIT_\d+$/i.test(name));
      assert.ok(
        glbPitNames.length > pitsBefore.length,
        `Exported .glb must contain newly placed AC_PIT overlay (before=${pitsBefore.length}, inGlb=${glbPitNames.length})`
      );
      await ui.assertNoPageErrors();
    },
  },
  {
    id: 'T5-STUDIO-M04-ENCRYPTED-BANNER-CLICKTHROUGH',
    kind: 'hybrid',
    title: 'Encrypted KN5ENC banner has pointer-events: none and allows click-through overlay placement',
    async fn({ assert, core, fixtures, ui }) {
      await bootStudio(ui, assert);

      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const encFiles = new Map(compiled.bundle.files);
      encFiles.delete('club_circuit.kn5');
      encFiles.set('enc_demo.kn5', fixtures.buildKn5Enc());
      encFiles.delete('models.ini');
      const encZip = core.packTrackZip({ trackId: 'enc_demo', files: encFiles });

      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'enc_demo.zip',
        bytes: encZip,
        mimeType: 'application/zip',
      });
      await ui.waitForTestId('encrypted-kn5-banner', { state: 'visible', timeoutMs: 15_000 });
      await waitTwoFrames(ui);

      // Verify CSS pointer-events === 'none' and elementFromPoint at banner center hits viewport-canvas
      const hitCheck = await ui.evaluate(() => {
        const banner = document.querySelector('[data-testid="encrypted-kn5-banner"]');
        const canvas = document.querySelector('[data-testid="viewport-canvas"]');
        if (!banner || !canvas) return { ok: false, reason: 'missing banner or canvas' };
        const style = window.getComputedStyle(banner);
        const rect = banner.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const topEl = document.elementFromPoint(cx, cy);
        return {
          ok: true,
          pointerEvents: style.pointerEvents,
          hitsCanvas: topEl === canvas,
          topTag: topEl ? topEl.tagName : null,
          cx,
          cy,
        };
      });
      assert.equal(hitCheck.ok, true);
      assert.equal(hitCheck.pointerEvents, 'none', '.encrypted-kn5-banner must have pointer-events: none');
      assert.equal(hitCheck.hitsCanvas, true, `Click through banner must hit viewport-canvas, hit ${hitCheck.topTag}`);

      // Arm AC_PIT placement and click directly at the banner's center coordinates
      await ui.selectTestId('ac-object-type-select', 'AC_PIT');
      await ui.clickTestId('btn-place-ac-object');
      await ui.click('[data-testid="viewport-canvas"]');
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]').length >= 1,
        null,
        { timeoutMs: 10_000 }
      );
      await ui.assertNoPageErrors();
    },
  },
  {
    id: 'T5-STUDIO-M08-CSV-INTERACTIVE-TYPING',
    kind: 'hybrid',
    title: 'Manual comma and multi-word space typing works cleanly in CspPanel and UiMetaPanel CSV inputs',
    async fn({ assert, ui }) {
      await bootStudio(ui, assert);

      // 1. CspPanel GRASS_MATERIALS typing with comma + space
      await ui.clickTestId('tab-csp');
      await ui.setCheckedTestId('csp-enable-grassfx', true);

      const grassSel = 'input.studio-input';
      await ui.waitForSelector(grassSel, { state: 'visible', timeoutMs: 10_000 });
      await ui.click(grassSel);
      await ui.press(grassSel, 'End');
      await ui.press(grassSel, ',');
      const afterComma = await ui.evaluate(
        (sel) => document.querySelector(sel)?.value ?? '',
        grassSel
      );
      assert.equal(afterComma, 'MAT_GRASS,', 'Trailing comma must NOT be eaten while typing');

      await ui.press(grassSel, 'Space');
      const afterSpace = await ui.evaluate(
        (sel) => document.querySelector(sel)?.value ?? '',
        grassSel
      );
      assert.equal(afterSpace, 'MAT_GRASS, ', 'Trailing space after comma must NOT be eaten while typing');

      for (const ch of 'MAT_ROAD') {
        await ui.press(grassSel, ch);
      }
      const preview = await ui.evaluate(
        () => document.querySelector('.csp-preview-code')?.textContent ?? ''
      );
      assert.ok(preview.includes('GRASS_MATERIALS=MAT_GRASS, MAT_ROAD'), `Preview must include both materials: ${preview}`);

      // 2. UiMetaPanel Tags multi-word typing
      await ui.clickTestId('tab-ui-meta');
      const tagsValue = await ui.evaluate(() => {
        const labels = Array.from(document.querySelectorAll('label.field-label'));
        const tagLabel = labels.find((l) => /Tags/i.test(l.textContent || ''));
        const input = tagLabel?.parentElement?.querySelector('input');
        if (!input) return null;
        input.setAttribute('data-t5-tags', '1');
        return input.value;
      });
      assert.ok(tagsValue !== null, 'Tags input must exist in UiMetaPanel');
      await ui.click('[data-t5-tags="1"]');
      await ui.press('[data-t5-tags="1"]', 'End');
      for (const ch of [',', 'Space', 'h', 'i', 'l', 'l', 'Space', 'c', 'l', 'i', 'm', 'b']) {
        await ui.press('[data-t5-tags="1"]', ch);
      }
      const finalTags = await ui.evaluate(
        () => document.querySelector('[data-t5-tags="1"]')?.value ?? ''
      );
      assert.ok(
        finalTags.includes('hill climb'),
        `Multi-word tag must preserve internal space (got "${finalTags}")`
      );
      await ui.assertNoPageErrors();
    },
  },
  {
    id: 'T5-STUDIO-M03-M10-UPPERCASE-WINDOWS-ARCHIVE',
    kind: 'hybrid',
    title: 'Uppercase Windows ZIP displays all 3 UI thumbnails, AiMapPanel stats + Point 0 readout, and Validator auto-fix',
    async fn({ assert, core, ui }) {
      await bootStudio(ui, assert);

      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
      const upperFiles = new Map();
      for (const [k, v] of compiled.bundle.files.entries()) {
        upperFiles.set(k.toUpperCase(), new Uint8Array(v));
      }
      // Inject a real EC-10 BLACK_FLAG_TIME=0 error in uppercase DATA/SURFACES.INI
      const surfText = core.getBundleTextFile(compiled.bundle, 'data/surfaces.ini');
      const parsedSurfs = core.parseSurfacesIni(surfText).map((s) =>
        !s.isValidTrack && !s.isPitlane ? { ...s, blackFlagTime: 0 } : s
      );
      upperFiles.set('DATA/SURFACES.INI', ENC.encode(core.serializeSurfacesIni(parsedSurfs)));

      const upperZip = core.packTrackZip({ trackId: 'club_circuit', files: upperFiles });
      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'club_circuit_upper.zip',
        bytes: upperZip,
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-"]').length > 0,
        null,
        { timeoutMs: 20_000 }
      );

      // 1. UiMetaPanel renders all 3 thumbnails from MAP.PNG / UI/OUTLINE.PNG / UI/PREVIEW.PNG
      await ui.clickTestId('tab-ui-meta');
      await ui.waitForFunction(
        () => document.querySelectorAll('.ui-art-grid img').length === 3,
        null,
        { timeoutMs: 10_000 }
      );

      // 2. AiMapPanel reads AI/FAST_LANE.AI and shows Point 0 -> AC_TIME_0 alignment readout
      await ui.clickTestId('tab-ai');
      const aiText = await ui.evaluate(() => document.body.innerText);
      assert.equal(aiText.includes('No fast_lane.ai detected'), false, 'AiMapPanel must read uppercase AI/FAST_LANE.AI');
      assert.ok(aiText.includes('Point 0 → AC_TIME_0'), 'AiMapPanel must display Point 0 -> AC_TIME_0 readout');

      // 3. Validator HUD detects the uppercase DATA/SURFACES.INI error (not false UI_TRACK_JSON_MISSING) and auto-fixes to 0 errors
      await ui.clickTestId('tab-validator');
      await ui.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="validator-error-count"]');
          return el && Number(el.textContent?.replace(/[^\d]/g, '') || '0') >= 1;
        },
        null,
        { timeoutMs: 15_000 }
      );
      const issueListText = await ui.getTextTestId('validator-issue-list');
      assert.equal(issueListText.includes('UI_TRACK_JSON_MISSING'), false, 'Must not report false UI_TRACK_JSON_MISSING');
      assert.ok(issueListText.includes('BLACK_FLAG_TIME') || issueListText.includes('SURFACE_RACE_CUT_DISABLED'));

      // Click each available auto-fix button (e.g. DATA/SURFACES.INI BLACK_FLAG_TIME and MODELS.INI case) until 0 errors remain
      for (let step = 0; step < 5; step++) {
        const errCount = await ui.evaluate(() => {
          const el = document.querySelector('[data-testid="validator-error-count"]');
          return el ? Number(el.textContent?.replace(/[^\d]/g, '') || '0') : 0;
        });
        if (errCount === 0) break;
        const btnSel = '[data-testid="validator-issue-list"] [data-testid^="validator-autofix-btn-"]:not([disabled])';
        await ui.waitForSelector(btnSel, { state: 'visible', timeoutMs: 10_000 });
        await ui.click(btnSel);
        await ui.waitForFunction(
          (prevErrs) => {
            const el = document.querySelector('[data-testid="validator-error-count"]');
            const cur = el ? Number(el.textContent?.replace(/[^\d]/g, '') || '99') : 99;
            return cur < prevErrs;
          },
          errCount,
          { timeoutMs: 15_000 }
        );
      }

      const finalErrs = await ui.evaluate(() => {
        const el = document.querySelector('[data-testid="validator-error-count"]');
        return el ? Number(el.textContent?.replace(/[^\d]/g, '') || '99') : 99;
      });
      assert.equal(finalErrs, 0, `Expected 0 validation errors after auto-fix loop, got ${finalErrs}`);
      await ui.assertNoPageErrors();
    },
  },
  {
    id: 'T5-STUDIO-I2-M03-MODEL0-OFFSET-PARITY',
    kind: 'hybrid',
    title: 'ST-I2-03 live Studio: [MODEL_0] POSITION=100,0,0 shows exact world offset in AiMapPanel and aligns to 0.00 m + 0 validator errors after auto-fix',
    async fn({ assert, core, ui }) {
      await bootStudio(ui, assert);
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));

      // Bundle A: [MODEL_0] shifted +100m X with unshifted AI -> AiMapPanel MUST show 100.00 m
      const unshiftedAiBundle = core.cloneTrackBundle(compiled.bundle);
      core.setBundleTextFile(
        unshiftedAiBundle,
        'models.ini',
        core.serializeModelsIni({
          models: [{ file: 'club_circuit.kn5', position: [100, 0, 0], rotation: [0, 0, 0] }],
          dynamicObjects: [],
        })
      );

      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'model0_offset_unshifted_ai.zip',
        bytes: core.packTrackZip(unshiftedAiBundle),
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-"]').length > 0,
        null,
        { timeoutMs: 20_000 }
      );

      await ui.clickTestId('tab-ai');
      await ui.waitForFunction(
        () => document.body.innerText.includes('100.00 m'),
        null,
        { timeoutMs: 10_000 }
      );

      // Bundle B: [MODEL_0] shifted +100m X AND fast_lane.ai shifted +100m X & rotated by 20 pts -> auto-fix aligns to 0.00 m & 0 errors
      const shiftedAiBundle = core.cloneTrackBundle(unshiftedAiBundle);
      const ai = core.parseAiSpline(shiftedAiBundle.files.get('ai/fast_lane.ai'));
      const n = ai.idealPoints.length;
      const shiftIdx = Math.min(20, Math.floor(n / 4));
      const rotIdeal = [];
      const rotDetail = [];
      let accLen = 0;
      for (let i = 0; i < n; i++) {
        const src = (shiftIdx + i) % n;
        const p = ai.idealPoints[src];
        const d = ai.detailPoints[src];
        const x = p.x + 100;
        if (i > 0) {
          const prev = rotIdeal[i - 1];
          accLen += Math.hypot(x - prev.x, p.y - prev.y, p.z - prev.z);
        }
        rotIdeal.push({ x, y: p.y, z: p.z, length: accLen, id: i });
        rotDetail.push({ ...d, length: accLen });
      }
      ai.idealPoints = rotIdeal;
      ai.detailPoints = rotDetail;
      shiftedAiBundle.files.set('ai/fast_lane.ai', core.writeAiSpline(ai));

      // Give Bundle B a distinct trackId so we can deterministically await its import completion
      shiftedAiBundle.trackId = 'club_offset_aligned';
      const origKn5 = shiftedAiBundle.files.get('club_circuit.kn5');
      shiftedAiBundle.files.delete('club_circuit.kn5');
      shiftedAiBundle.files.set('club_offset_aligned.kn5', new Uint8Array(origKn5));
      core.setBundleTextFile(
        shiftedAiBundle,
        'models.ini',
        core.serializeModelsIni({
          models: [{ file: 'club_offset_aligned.kn5', position: [100, 0, 0], rotation: [0, 0, 0] }],
          dynamicObjects: [],
        })
      );

      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'club_offset_aligned.zip',
        bytes: core.packTrackZip(shiftedAiBundle),
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => document.body.innerText.includes('club_offset_aligned'),
        null,
        { timeoutMs: 20_000 }
      );
      await ui.clickTestId('tab-validator');
      await ui.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="validator-error-count"]');
          return el && Number(el.textContent?.replace(/[^\d]/g, '') || '0') >= 1;
        },
        null,
        { timeoutMs: 15_000 }
      );
      const btnSel = '[data-testid="validator-issue-list"] [data-testid^="validator-autofix-btn-"]:not([disabled])';
      await ui.waitForSelector(btnSel, { state: 'visible', timeoutMs: 10_000 });
      await ui.click(btnSel);
      await ui.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="validator-error-count"]');
          return el && Number(el.textContent?.replace(/[^\d]/g, '') || '99') === 0;
        },
        null,
        { timeoutMs: 15_000 }
      );

      await ui.clickTestId('tab-ai');
      await ui.waitForFunction(
        () => document.body.innerText.includes('0.00 m'),
        null,
        { timeoutMs: 10_000 }
      );
      await ui.assertNoPageErrors();
    },
  },
  {
    id: 'T5-STUDIO-I3-OVERLAY-ROUNDTRIP-AND-SIBLING-AI',
    kind: 'hybrid',
    title: 'ST-I3-01 & ST-I3-02 live Studio: Overlay Mode round-trip preserves AC_PIT_8+AC_PIT_9 with 0 errors and AiMapPanel reflects sibling [MODEL_1] AC_TIME_0 offset',
    async fn({ assert, core, ui }) {
      await bootStudio(ui, assert);
      const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));

      // 1. ST-I3-01: Import club_circuit -> place AC_PIT_8 -> export CM .zip -> re-import -> place AC_PIT_9 -> export CM .zip
      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'club_circuit.zip',
        bytes: core.packTrackZip(compiled.bundle),
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]').length === 8,
        null,
        { timeoutMs: 20_000 }
      );

      await ui.selectTestId('ac-object-type-select', 'AC_PIT');
      await ui.clickTestId('btn-place-ac-object');
      await ui.click('[data-testid="viewport-canvas"]');
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]').length === 9,
        null,
        { timeoutMs: 10_000 }
      );

      const dl1 = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
      const unpacked1 = core.unpackTrackZip(dl1.bytes);
      assert.equal(core.validateTrackBundle(unpacked1).errors.length, 0, 'First Overlay export must have 0 errors');

      // Re-import first Overlay export and place AC_PIT_9
      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'club_circuit_round2.zip',
        bytes: dl1.bytes,
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => document.querySelectorAll('[data-testid^="outliner-node-AC_PIT_"]').length === 8,
        null,
        { timeoutMs: 20_000 }
      );
      await waitTwoFrames(ui);

      await ui.selectTestId('ac-object-type-select', 'AC_PIT');
      await ui.clickTestId('btn-place-ac-object');
      await ui.click('[data-testid="viewport-canvas"]');
      await ui.waitForFunction(
        () => Boolean(document.querySelector('[data-testid="outliner-node-AC_PIT_9"]')),
        null,
        { timeoutMs: 10_000 }
      );

      const dl2 = await ui.expectDownloadByTestId('btn-export-cm-zip', { timeoutMs: 25_000 });
      const unpacked2 = core.unpackTrackZip(dl2.bytes);
      const ovlParsed = core.parseKn5(unpacked2.files.get('overlay_overlay.kn5'));
      assert.equal(ovlParsed.ok, true);
      const ovlChildNames = ovlParsed.scene.root.children.map((c) => c.name);
      assert.ok(ovlChildNames.includes('AC_PIT_8'), `Prior AC_PIT_8 must survive round-trip (got ${JSON.stringify(ovlChildNames)})`);
      assert.ok(ovlChildNames.includes('AC_PIT_9'), `New AC_PIT_9 must exist (got ${JSON.stringify(ovlChildNames)})`);
      assert.equal(
        core.parseUiTrackJson(core.getBundleTextFile(unpacked2, 'ui/ui_track.json')).pitboxes,
        '10'
      );
      assert.equal(core.validateTrackBundle(unpacked2).errors.length, 0, 'Second Overlay export must have 0 errors');

      // 2. ST-I3-02: Import bundle with [MODEL_1] overlay_overlay.kn5 relocating AC_TIME_0_L/R -> verify AiMapPanel matches validator before & after auto-fix
      const ai = core.parseAiSpline(compiled.bundle.files.get('ai/fast_lane.ai'));
      const p0 = ai.idealPoints[0];
      const targetPt = ai.idealPoints[Math.min(40, Math.floor(ai.idealPoints.length / 3))];
      const expectedDist = Math.hypot(p0.x - targetPt.x, p0.z - targetPt.z);

      const siblingBundle = core.cloneTrackBundle(compiled.bundle);
      siblingBundle.trackId = 'sibling_ai_parity';
      const origKn5 = siblingBundle.files.get('club_circuit.kn5');
      siblingBundle.files.delete('club_circuit.kn5');
      siblingBundle.files.set('sibling_ai_parity.kn5', new Uint8Array(origKn5));
      siblingBundle.files.set(
        'overlay_overlay.kn5',
        core.writeKn5({
          version: 5,
          textures: [],
          materials: [],
          root: {
            nodeClass: 1,
            name: 'OVERLAY_ROOT',
            active: true,
            transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
            children: [
              {
                nodeClass: 1,
                name: 'AC_TIME_0_L',
                active: true,
                transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, targetPt.x - 6, targetPt.y + 0.6, targetPt.z, 1]),
                children: [],
              },
              {
                nodeClass: 1,
                name: 'AC_TIME_0_R',
                active: true,
                transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, targetPt.x + 6, targetPt.y + 0.6, targetPt.z, 1]),
                children: [],
              },
            ],
          },
        })
      );
      core.setBundleTextFile(
        siblingBundle,
        'models.ini',
        core.serializeModelsIni({
          models: [
            { file: 'sibling_ai_parity.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
            { file: 'overlay_overlay.kn5', position: [0, 0, 0], rotation: [0, 0, 0] },
          ],
          dynamicObjects: [],
        })
      );

      await ui.uploadBytesToTestId('input-import-track-zip', {
        filename: 'sibling_ai_parity.zip',
        bytes: core.packTrackZip(siblingBundle),
        mimeType: 'application/zip',
      });
      await ui.waitForFunction(
        () => document.body.innerText.includes('sibling_ai_parity'),
        null,
        { timeoutMs: 20_000 }
      );

      await ui.clickTestId('tab-ai');
      const expectedStr = `${expectedDist.toFixed(2)} m`;
      await ui.waitForFunction(
        (needle) => document.body.innerText.includes(needle),
        expectedStr,
        { timeoutMs: 10_000 }
      );

      // Auto-fix via Validator HUD -> 0 errors and AiMapPanel updates to 0.00 m
      await ui.clickTestId('tab-validator');
      const btnSel = '[data-testid="validator-issue-list"] [data-testid^="validator-autofix-btn-"]:not([disabled])';
      await ui.waitForSelector(btnSel, { state: 'visible', timeoutMs: 10_000 });
      await ui.click(btnSel);
      await ui.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="validator-error-count"]');
          return el && Number(el.textContent?.replace(/[^\d]/g, '') || '99') === 0;
        },
        null,
        { timeoutMs: 15_000 }
      );

      await ui.clickTestId('tab-ai');
      await ui.waitForFunction(
        () => document.body.innerText.includes('0.00 m'),
        null,
        { timeoutMs: 10_000 }
      );
      await ui.assertNoPageErrors();
    },
  },
];
