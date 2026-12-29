import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');

/* ============================================================================
 * Local Opaque-Box Helpers
 * ========================================================================== */

function allIssues(report) {
  return [...(report?.errors ?? []), ...(report?.warnings ?? [])];
}

function findIssue(issues, re) {
  return (issues ?? []).find((i) => re.test(`${i.code ?? ''} ${i.message ?? ''} ${i.path ?? ''}`));
}

function assertNoNaNDeep(assert, value, path = '$') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Non-finite number at ${path}: ${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoNaNDeep(assert, value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    for (const [k, v] of Object.entries(value)) {
      assertNoNaNDeep(assert, v, `${path}.${k}`);
    }
  }
}

function zipToTrackBundle(inspectedZip, trackId) {
  const files = new Map();
  const prefix = `${trackId}/`;
  for (const [entryPath, data] of inspectedZip.entries) {
    const rel = entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : entryPath;
    if (rel && !rel.endsWith('/')) {
      files.set(rel, data);
    }
  }
  return { trackId, files };
}

/* ============================================================================
 * F01 — Single & Multi-Layout Folder Spec Boundary Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F01-01',
  tier: 2,
  features: [1],
  kind: 'core',
  title: '[EDGE-16] Validator rejects uppercase, spaced, hyphenated, and non-ASCII track IDs and auto-fixes them',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle', 'applyValidationAutoFix']);

    // (A) Fixture UPPERCASE_TRACK_ID ("My_Bad Track!")
    const badFixture = fixtures.buildInvalidTrackBundle('UPPERCASE_TRACK_ID');
    const reportFixture = core.validateTrackBundle(badFixture, { target: 'vanilla' });
    assert.equal(reportFixture.valid, false, 'Uppercase/spaced trackId must fail validation');
    const idIssue = findIssue(reportFixture.errors, /track.?id|lowercase|ascii|invalid.*id|\[a-z0-9_\]/i);
    assert.ok(idIssue, `Expected trackId error; got: ${JSON.stringify(reportFixture.errors)}`);
    assert.ok(
      typeof idIssue.autoFixId === 'string' && idIssue.autoFixId.length > 0,
      `trackId error must provide autoFixId; got: ${JSON.stringify(idIssue)}`
    );

    const fixed = core.applyValidationAutoFix(badFixture, idIssue.autoFixId);
    assert.ok(
      AC_LIMITS.TRACK_ID_REGEX.test(fixed.trackId),
      `Auto-fixed trackId "${fixed.trackId}" must match ${AC_LIMITS.TRACK_ID_REGEX}`
    );
    const recheck = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(
      Boolean(findIssue(recheck.errors, /track.?id|lowercase|ascii/i)),
      false,
      `Auto-fixed trackId "${fixed.trackId}" still produced trackId error: ${JSON.stringify(recheck.errors)}`
    );

    // (B) Hyphenated + spaced ID ("My Track-01")
    const hyphenBundle = fixtures.buildValidTrackBundle({ trackId: 'valid_base' });
    hyphenBundle.trackId = 'My Track-01';
    const reportHyphen = core.validateTrackBundle(hyphenBundle, { target: 'vanilla' });
    assert.equal(reportHyphen.valid, false, 'Hyphenated/spaced trackId must fail validation');
    assert.ok(
      findIssue(reportHyphen.errors, /track.?id|lowercase|ascii|invalid.*id|\[a-z0-9_\]/i),
      `Expected trackId error for "My Track-01"; got: ${JSON.stringify(reportHyphen.errors)}`
    );

    // (C) Non-ASCII trackId ("monza_é")
    const unicodeBundle = fixtures.buildValidTrackBundle({ trackId: 'valid_base' });
    unicodeBundle.trackId = 'monza_é';
    const reportUnicode = core.validateTrackBundle(unicodeBundle, { target: 'vanilla' });
    assert.equal(reportUnicode.valid, false, 'Non-ASCII trackId "monza_é" must fail validation');
    assert.ok(
      findIssue(reportUnicode.errors, /track.?id|lowercase|ascii|invalid.*id|\[a-z0-9_\]/i),
      `Expected trackId error for "monza_é"; got: ${JSON.stringify(reportUnicode.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F01-02',
  tier: 2,
  features: [1],
  kind: 'core',
  title: '[EDGE-16] Validator flags single-layout bundle whose primary KN5 filename does not match trackId',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({ trackId: 'my_track' });
    const kn5 = bundle.files.get('my_track.kn5');
    assert.ok(kn5, 'Fixture missing my_track.kn5');
    bundle.files.delete('my_track.kn5');
    bundle.files.set('wrong_name.kn5', kn5);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false, 'Mismatched primary KN5 filename without models.ini must fail validation');
    assert.ok(
      findIssue(report.errors, /my_track\.kn5|kn5|models\.ini|primary/i),
      `Expected primary KN5 mismatch error; got: ${JSON.stringify(report.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F01-03',
  tier: 2,
  features: [1],
  kind: 'core',
  title: 'Validator flags multi-layout bundle with conflicting stray root ui/ui_track.json',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const multiZip = fixtures.buildMultiLayoutTrackZip({
      trackId: 'multi_circuit',
      layouts: ['gp', 'short'],
      includeStrayRootUi: true,
    });
    const inspected = fixtures.inspectZip(multiZip);
    const bundle = zipToTrackBundle(inspected, 'multi_circuit');
    assert.equal(bundle.files.has('ui/ui_track.json'), true, 'Fixture must contain stray root ui/ui_track.json');

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.ok(
      findIssue(allIssues(report), /ui_track\.json|root.*ui|multi.?layout|conflict|stray/i),
      `Expected validator issue for stray root ui/ui_track.json in multi-layout bundle; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F01-04',
  tier: 2,
  features: [1],
  kind: 'core',
  title: 'Validator flags single-layout bundle missing required ui/ui_track.json',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle();
    assert.equal(bundle.files.delete('ui/ui_track.json'), true);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false, 'Bundle missing ui/ui_track.json must be invalid');
    assert.ok(
      findIssue(report.errors, /ui_track\.json|ui.*meta|missing/i),
      `Expected missing ui/ui_track.json error; got: ${JSON.stringify(report.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F01-05',
  tier: 2,
  features: [1],
  kind: 'core',
  title: 'Validator handles completely empty TrackBundle without throwing and reports multiple errors',
  async fn({ assert, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const emptyBundle = { trackId: 'empty_track', files: new Map() };
    const report = core.validateTrackBundle(emptyBundle, { target: 'vanilla' });

    assert.equal(report.valid, false, 'Empty TrackBundle must fail validation');
    assert.ok(
      Array.isArray(report.errors) && report.errors.length >= 2,
      `Expected >= 2 errors for empty bundle, got ${report.errors?.length}`
    );
    for (const err of report.errors) {
      assert.equal(err.severity, 'error');
      assert.ok(typeof err.code === 'string' && err.code.trim().length > 0);
      assert.ok(typeof err.message === 'string' && err.message.trim().length > 0);
    }
  },
});

/* ============================================================================
 * F02 — models.ini / models_<layout>.ini Boundary Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F02-01',
  tier: 2,
  features: [2],
  kind: 'core',
  title: 'Validator flags models.ini referencing missing KN5 file absent from bundle',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseModelsIni', 'validateTrackBundle']);

    const modelsIni = [
      '[MODEL_0]',
      'FILE=test_circuit.kn5',
      'POSITION=0,0,0',
      'ROTATION=0,0,0',
      '',
      '[MODEL_1]',
      'FILE=missing_overlay.kn5',
      'POSITION=0,0,0',
      'ROTATION=0,0,0',
      '',
    ].join('\n');

    const parsed = core.parseModelsIni(modelsIni);
    assert.ok(parsed && typeof parsed === 'object');

    const bundle = fixtures.buildValidTrackBundle({ trackId: 'test_circuit' });
    bundle.files.set('models.ini', ENC.encode(modelsIni));

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false, 'Missing KN5 referenced by models.ini must fail validation');
    assert.ok(
      findIssue(report.errors, /missing_overlay\.kn5|missing.*kn5|models\.ini|not found/i),
      `Expected missing KN5 error; got: ${JSON.stringify(report.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F02-02',
  tier: 2,
  features: [2],
  kind: 'core',
  title: 'models.ini parser handles semicolon/slash comments, CRLF endings, blank lines, and extra spaces',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseModelsIni', 'serializeModelsIni']);

    const dirtyIni = [
      '; Leading semicolon comment',
      '// Leading slash comment',
      '',
      '  [MODEL_0]  ',
      'FILE = base_track.kn5 ; inline comment should not pollute filename',
      'POSITION = 1.5 , -2.25 , 3.5',
      'ROTATION = 0 , 90 , 0',
      '',
      '[MODEL_1]',
      '  FILE = overlay_props.kn5  ',
      'POSITION = 0, 0, 0',
      'ROTATION = 0, 0, 0',
      '',
    ].join('\r\n');

    const parsed = core.parseModelsIni(dirtyIni);
    assert.ok(parsed && typeof parsed === 'object');

    const serialized = core.serializeModelsIni(parsed);
    assert.equal(typeof serialized, 'string');
    assert.ok(serialized.includes('base_track.kn5'), 'Serialized INI must include base_track.kn5');
    assert.ok(serialized.includes('overlay_props.kn5'), 'Serialized INI must include overlay_props.kn5');
    assert.ok(serialized.includes('1.5'), 'Serialized INI must preserve 1.5');
    assert.ok(serialized.includes('-2.25'), 'Serialized INI must preserve -2.25');
    assert.ok(serialized.includes('3.5'), 'Serialized INI must preserve 3.5');
    assert.ok(serialized.includes('90'), 'Serialized INI must preserve rotation 90');
    assert.equal(
      serialized.includes('inline comment'),
      false,
      'Comments must not leak into serialized values'
    );

    const reparsed = core.parseModelsIni(serialized);
    assert.deepEqual(reparsed, parsed, 'Round-trip parseModelsIni(serializeModelsIni(parsed)) must match');
  },
});

defineTest({
  id: 'T2-F02-03',
  tier: 2,
  features: [2],
  kind: 'core',
  title: 'models.ini codec handles non-contiguous indices and empty input gracefully',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseModelsIni', 'serializeModelsIni']);

    const gappedIni = [
      '[MODEL_0]',
      'FILE=track_a.kn5',
      'POSITION=0,0,0',
      'ROTATION=0,0,0',
      '',
      '[MODEL_2]',
      'FILE=track_c.kn5',
      'POSITION=1,2,3',
      'ROTATION=0,0,0',
      '',
    ].join('\n');

    const parsedGapped = core.parseModelsIni(gappedIni);
    const serializedGapped = core.serializeModelsIni(parsedGapped);
    assert.ok(serializedGapped.includes('track_a.kn5'));
    assert.ok(serializedGapped.includes('track_c.kn5'));
    assert.ok(/\[MODEL_\d+\]/.test(serializedGapped));

    const reparsedGapped = core.parseModelsIni(serializedGapped);
    const reserializedGapped = core.serializeModelsIni(reparsedGapped);
    assert.ok(reserializedGapped.includes('track_a.kn5'));
    assert.ok(reserializedGapped.includes('track_c.kn5'));

    const parsedEmpty = core.parseModelsIni('');
    assert.ok(parsedEmpty && typeof parsedEmpty === 'object');
    const serializedEmpty = core.serializeModelsIni(parsedEmpty);
    assert.equal(typeof serializedEmpty, 'string');
    const reparsedEmpty = core.parseModelsIni(serializedEmpty);
    assert.ok(reparsedEmpty && typeof reparsedEmpty === 'object');
  },
});

defineTest({
  id: 'T2-F02-04',
  tier: 2,
  features: [2],
  kind: 'core',
  title: 'compileOverlayKn5 handles empty overlayObjects array emitting valid minimal KN5 v5 and models INI',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['compileOverlayKn5', 'parseKn5', 'parseModelsIni']);

    const res = core.compileOverlayKn5([], 'base_track', 'gp');
    assert.ok(res.overlayKn5 instanceof Uint8Array && res.overlayKn5.byteLength > 0);

    const binInfo = fixtures.inspectKn5Binary(res.overlayKn5);
    assert.equal(binInfo.valid, true, `Overlay KN5 invalid: ${binInfo.error}`);
    assert.equal(binInfo.version, 5);
    assert.equal(binInfo.exactEof, true);
    assert.ok(binInfo.nodes.length >= 1, 'Overlay KN5 must contain at least a ROOT node');

    const parsedKn5 = core.parseKn5(res.overlayKn5);
    assert.equal(parsedKn5.ok, true, `parseKn5 failed on empty overlay: ${parsedKn5.error}`);

    assert.equal(typeof res.modelsIniText, 'string');
    assert.ok(
      res.modelsIniText.includes('base_track.kn5'),
      'modelsIniText must reference base_track.kn5'
    );
    const parsedModels = core.parseModelsIni(res.modelsIniText);
    assert.ok(parsedModels && typeof parsedModels === 'object');
  },
});

defineTest({
  id: 'T2-F02-05',
  tier: 2,
  features: [2],
  kind: 'core',
  title: 'models.ini parser guards malformed and missing POSITION/ROTATION vectors against NaN',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseModelsIni', 'serializeModelsIni']);

    const badVecIni = [
      '[MODEL_0]',
      'FILE=a.kn5',
      'POSITION=10,20',
      'ROTATION=abc,def,ghi',
      '',
      '[MODEL_1]',
      'FILE=b.kn5',
      '',
    ].join('\n');

    const parsed = core.parseModelsIni(badVecIni);
    assertNoNaNDeep(assert, parsed);

    const serialized = core.serializeModelsIni(parsed);
    assert.ok(serialized.includes('a.kn5'));
    assert.ok(serialized.includes('b.kn5'));
    assert.equal(serialized.includes('NaN'), false, 'Serialized models.ini must not contain "NaN"');
    assert.equal(
      serialized.includes('undefined'),
      false,
      'Serialized models.ini must not contain "undefined"'
    );
  },
});

/* ============================================================================
 * F09 — Core Track Configs Boundary & Negative Cases (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F09-01',
  tier: 2,
  features: [9],
  kind: 'core',
  title: '[EDGE-09] Validator flags off-track surfaces.ini with BLACK_FLAG_TIME=0 race cut bug',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseSurfacesIni', 'validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('OFFTRACK_BLACK_FLAG_ZERO');
    const surfaces = core.parseSurfacesIni(DEC.decode(bundle.files.get('data/surfaces.ini')));
    assert.ok(Array.isArray(surfaces) && surfaces.length >= 4);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const issue = findIssue(allIssues(report), /black_flag|cut|off.?track|grass|sand/i);
    assert.ok(
      issue,
      `Expected validator issue for BLACK_FLAG_TIME=0; got: ${JSON.stringify(allIssues(report))}`
    );

    assert.ok(
      typeof issue.autoFixId === 'string' && issue.autoFixId.length > 0,
      `BLACK_FLAG_TIME=0 issue must provide autoFixId; got: ${JSON.stringify(issue)}`
    );

    let current = core.applyValidationAutoFix(bundle, issue.autoFixId);
    for (let step = 1; step < 8; step++) {
      const stepReport = core.validateTrackBundle(current, { target: 'vanilla' });
      const nextIssue = findIssue(allIssues(stepReport), /black.?flag|cut|off.?track/i);
      if (!nextIssue) break;
      assert.ok(
        typeof nextIssue.autoFixId === 'string' && nextIssue.autoFixId.length > 0,
        `Remaining BLACK_FLAG_TIME issue at step ${step} must provide autoFixId; got: ${JSON.stringify(nextIssue)}`
      );
      current = core.applyValidationAutoFix(current, nextIssue.autoFixId);
    }

    const after = core.validateTrackBundle(current, { target: 'vanilla' });
    assert.equal(
      Boolean(findIssue(allIssues(after), /black_flag/i)),
      false,
      `BLACK_FLAG_TIME issue persisted after auto-fix: ${JSON.stringify(allIssues(after))}`
    );
  },
});

defineTest({
  id: 'T2-F09-02',
  tier: 2,
  features: [9],
  kind: 'core',
  title: '[EDGE-10] Validator flags surfaces.ini with PIT defined before ROAD overlap priority bug',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseSurfacesIni', 'validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('SURFACE_PIT_BEFORE_ROAD');
    const surfaces = core.parseSurfacesIni(DEC.decode(bundle.files.get('data/surfaces.ini')));
    assert.ok(Array.isArray(surfaces) && surfaces.length >= 2);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const issue = findIssue(allIssues(report), /pit.*road|order|priority|overlap|surface/i);
    assert.ok(
      issue,
      `Expected validator issue for PIT defined before ROAD; got: ${JSON.stringify(allIssues(report))}`
    );

    assert.ok(
      typeof issue.autoFixId === 'string' && issue.autoFixId.length > 0,
      `PIT-before-ROAD issue must provide autoFixId; got: ${JSON.stringify(issue)}`
    );
    const fixed = core.applyValidationAutoFix(bundle, issue.autoFixId);
    const after = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(
      Boolean(findIssue(allIssues(after), /pit.*road|order|priority|overlap/i)),
      false,
      `PIT-before-ROAD issue persisted after auto-fix: ${JSON.stringify(allIssues(after))}`
    );
  },
});

defineTest({
  id: 'T2-F09-03',
  tier: 2,
  features: [9],
  kind: 'core',
  title: '[EDGE-11] Validator flags ui_track.json pitboxes exceeding AC_PIT count, malformed JSON, and missing name',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseUiTrackJson', 'validateTrackBundle']);

    // (A) pitboxes="24" vs 4 AC_PIT_*
    const mismatchBundle = fixtures.buildInvalidTrackBundle('PITBOX_SPAWN_MISMATCH');
    const parsedUi = core.parseUiTrackJson(DEC.decode(mismatchBundle.files.get('ui/ui_track.json')));
    assert.ok(parsedUi && typeof parsedUi === 'object');
    const reportA = core.validateTrackBundle(mismatchBundle, { target: 'vanilla' });
    assert.equal(reportA.valid, false, 'pitboxes > AC_PIT count must fail validation');
    assert.ok(
      findIssue(reportA.errors, /pitbox|ac_pit|spawn/i),
      `Expected pitbox mismatch error; got: ${JSON.stringify(reportA.errors)}`
    );

    // (B) Malformed JSON
    assert.throws(
      () => core.parseUiTrackJson('{ bad json'),
      (err) => err instanceof Error && err.message.trim().length > 0,
      'parseUiTrackJson must throw Error on malformed JSON'
    );
    const badJsonBundle = fixtures.buildValidTrackBundle();
    badJsonBundle.files.set('ui/ui_track.json', ENC.encode('{ bad json'));
    const reportB = core.validateTrackBundle(badJsonBundle, { target: 'vanilla' });
    assert.equal(reportB.valid, false);
    assert.ok(
      findIssue(reportB.errors, /ui_track|json|parse/i),
      `Expected malformed ui_track.json error; got: ${JSON.stringify(reportB.errors)}`
    );

    // (C) Missing/empty track name
    const noNameBundle = fixtures.buildValidTrackBundle();
    noNameBundle.files.set('ui/ui_track.json', ENC.encode(JSON.stringify({ pitboxes: '4' })));
    const reportC = core.validateTrackBundle(noNameBundle, { target: 'vanilla' });
    assert.ok(
      findIssue(allIssues(reportC), /name|ui_track/i),
      `Expected missing name issue in ui_track.json; got: ${JSON.stringify(allIssues(reportC))}`
    );
  },
});

defineTest({
  id: 'T2-F09-04',
  tier: 2,
  features: [9],
  kind: 'core',
  title: '[EDGE-17] Validator rejects WAV_PITCH=extended-0 in vanilla target, allows in csp, and auto-fixes to numeric',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseSurfacesIni', 'validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('VANILLA_WAV_PITCH_EXTENDED');
    const parsed = core.parseSurfacesIni(DEC.decode(bundle.files.get('data/surfaces.ini')));
    assert.ok(Array.isArray(parsed) && parsed.length >= 1);

    const vanillaReport = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(vanillaReport.valid, false, 'Vanilla target must reject WAV_PITCH=extended-0');
    const wavIssue = findIssue(vanillaReport.errors, /wav_pitch|extended/i);
    assert.ok(wavIssue, `Expected WAV_PITCH error under vanilla; got: ${JSON.stringify(vanillaReport.errors)}`);

    const cspReport = core.validateTrackBundle(bundle, { target: 'csp' });
    assert.equal(
      Boolean(findIssue(cspReport.errors, /wav_pitch|extended/i)),
      false,
      `CSP target must allow WAV_PITCH=extended-0; got errors: ${JSON.stringify(cspReport.errors)}`
    );

    assert.ok(
      typeof wavIssue.autoFixId === 'string' && wavIssue.autoFixId.length > 0,
      'WAV_PITCH=extended-0 issue must provide autoFixId'
    );
    const fixed = core.applyValidationAutoFix(bundle, wavIssue.autoFixId);
    const fixedIniText = DEC.decode(fixed.files.get('data/surfaces.ini'));
    assert.equal(
      fixedIniText.includes('extended-0'),
      false,
      'Auto-fixed data/surfaces.ini must no longer contain extended-0'
    );
    const afterVanilla = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(
      Boolean(findIssue(afterVanilla.errors, /wav_pitch|extended/i)),
      false,
      `WAV_PITCH error persisted after auto-fix: ${JSON.stringify(afterVanilla.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F09-05',
  tier: 2,
  features: [9],
  kind: 'core',
  title: '[EDGE-18] DRS zones codec and validator accept wrap-around END < START and flag out-of-range values',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseDrsZonesIni', 'serializeDrsZonesIni', 'validateTrackBundle']);

    // (A) Valid wrap-around DRS zone across Start/Finish (END < START)
    const wrapIni = [
      '[ZONE_0]',
      'DETECTION=0.880',
      'START=0.950',
      'END=0.120',
      '',
    ].join('\n');

    const parsedWrap = core.parseDrsZonesIni(wrapIni);
    const zones = Array.isArray(parsedWrap) ? parsedWrap : parsedWrap?.zones;
    assert.ok(Array.isArray(zones) && zones.length === 1);
    const serializedWrap = core.serializeDrsZonesIni(parsedWrap);
    assert.ok(serializedWrap.includes('0.88'));
    assert.ok(serializedWrap.includes('0.95'));
    assert.ok(serializedWrap.includes('0.12'));

    const wrapBundle = fixtures.buildValidTrackBundle();
    wrapBundle.files.set('data/drs_zones.ini', ENC.encode(serializedWrap));
    const reportA = core.validateTrackBundle(wrapBundle, { target: 'vanilla' });
    assert.equal(reportA.valid, true, `Valid wrap-around DRS zone failed validation: ${JSON.stringify(reportA.errors)}`);
    assert.equal(
      Boolean(findIssue(allIssues(reportA), /drs|zone/i)),
      false,
      `Valid wrap-around DRS zone should emit zero DRS issues; got: ${JSON.stringify(allIssues(reportA))}`
    );

    // (B) Out-of-range DRS values (< 0 or > 1)
    const badDrsIni = [
      '[ZONE_0]',
      'DETECTION=0.80',
      'START=-0.10',
      'END=1.25',
      '',
    ].join('\n');
    const badBundle = fixtures.buildValidTrackBundle();
    badBundle.files.set('data/drs_zones.ini', ENC.encode(badDrsIni));
    const reportB = core.validateTrackBundle(badBundle, { target: 'vanilla' });
    assert.ok(
      findIssue(allIssues(reportB), /drs|zone|range|start|end/i),
      `Expected validator issue for out-of-range DRS zone; got: ${JSON.stringify(allIssues(reportB))}`
    );
  },
});

defineTest({
  id: 'T2-F09-06',
  tier: 2,
  features: [9],
  kind: 'core',
  title: '[EDGE-19] Validator flags cameras.ini CAMERA_COUNT mismatch and invalid map.ini SCALE_FACTOR/WIDTH',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseCamerasIni', 'parseMapIni', 'validateTrackBundle']);

    // (A) cameras.ini CAMERA_COUNT=5 with only 2 camera sections
    const badCamerasIni = [
      '[HEADER]',
      'VERSION=3',
      'CAMERA_COUNT=5',
      'SET_NAME=MAIN',
      '',
      '[CAMERA_0]',
      'NAME=CAM0',
      'POSITION=0,5,0',
      'FORWARD=0,0,1',
      'UP=0,1,0',
      'MIN_FOV=30',
      'MAX_FOV=60',
      'IN_POINT=0.0',
      'OUT_POINT=0.5',
      '',
      '[CAMERA_1]',
      'NAME=CAM1',
      'POSITION=10,5,10',
      'FORWARD=0,0,-1',
      'UP=0,1,0',
      'MIN_FOV=30',
      'MAX_FOV=60',
      'IN_POINT=0.5',
      'OUT_POINT=1.0',
      '',
    ].join('\n');
    const parsedCams = core.parseCamerasIni(badCamerasIni);
    assert.ok(parsedCams && typeof parsedCams === 'object');
    const camBundle = fixtures.buildValidTrackBundle();
    camBundle.files.set('data/cameras.ini', ENC.encode(badCamerasIni));
    const camReport = core.validateTrackBundle(camBundle, { target: 'vanilla' });
    assert.ok(
      findIssue(allIssues(camReport), /camera/i),
      `Expected cameras.ini CAMERA_COUNT mismatch issue; got: ${JSON.stringify(allIssues(camReport))}`
    );

    // (B) map.ini SCALE_FACTOR=0
    const zeroScaleMap = [
      '[PARAMETERS]',
      'WIDTH=256',
      'HEIGHT=256',
      'MARGIN=20',
      'SCALE_FACTOR=0',
      'MAX_SIZE=1024',
      'X_OFFSET=128',
      'Z_OFFSET=128',
      'DRAWING_SIZE=10',
      '',
    ].join('\n');
    assert.ok(core.parseMapIni(zeroScaleMap));
    const scaleBundle = fixtures.buildValidTrackBundle();
    scaleBundle.files.set('data/map.ini', ENC.encode(zeroScaleMap));
    const scaleReport = core.validateTrackBundle(scaleBundle, { target: 'vanilla' });
    assert.ok(
      findIssue(allIssues(scaleReport), /scale_factor|scale|map\.ini/i),
      `Expected map.ini SCALE_FACTOR=0 issue; got: ${JSON.stringify(allIssues(scaleReport))}`
    );

    // (C) map.ini WIDTH=-256
    const negWidthMap = zeroScaleMap.replace('WIDTH=256', 'WIDTH=-256').replace('SCALE_FACTOR=0', 'SCALE_FACTOR=1');
    const widthBundle = fixtures.buildValidTrackBundle();
    widthBundle.files.set('data/map.ini', ENC.encode(negWidthMap));
    const widthReport = core.validateTrackBundle(widthBundle, { target: 'vanilla' });
    assert.ok(
      findIssue(allIssues(widthReport), /width|map\.ini|dimension/i),
      `Expected map.ini WIDTH=-256 issue; got: ${JSON.stringify(allIssues(widthReport))}`
    );
  },
});

/* ============================================================================
 * F10 — Optional CSP extension/ext_config.ini Boundary Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F10-01',
  tier: 2,
  features: [10],
  kind: 'core',
  title: '[EDGE-17] Bundle with CSP ext_config.ini and WAV_PITCH=extended-0 passes csp target but fails vanilla',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('VANILLA_WAV_PITCH_EXTENDED', { includeCsp: true });
    const extBytes = bundle.files.get('extension/ext_config.ini');
    assert.ok(extBytes, 'Fixture with includeCsp=true must contain extension/ext_config.ini');
    const parsedExt = core.parseExtConfigIni(DEC.decode(extBytes));
    assert.ok(parsedExt && typeof parsedExt === 'object');

    const cspReport = core.validateTrackBundle(bundle, { target: 'csp' });
    assert.equal(cspReport.valid, true, `CSP target should pass; errors: ${JSON.stringify(cspReport.errors)}`);
    assert.equal(cspReport.errors.length, 0);

    const vanillaReport = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(vanillaReport.valid, false, 'Vanilla target must reject WAV_PITCH=extended-0');
    assert.ok(
      findIssue(vanillaReport.errors, /wav_pitch|extended/i),
      `Expected WAV_PITCH error under vanilla; got: ${JSON.stringify(vanillaReport.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F10-02',
  tier: 2,
  features: [10],
  kind: 'core',
  title: 'Validator warns when CSP GRASS_FX has empty or missing OCCLUDING_MATERIALS',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'validateTrackBundle']);

    const extText = [
      '[GRASS_FX]',
      'GRASS_MATERIALS=mat_grass',
      'OCCLUDING_MATERIALS=',
      'SHAPE_SIZE=1.0',
      '',
    ].join('\n');

    const parsed = core.parseExtConfigIni(extText);
    assert.ok(parsed && typeof parsed === 'object');

    const bundle = fixtures.buildValidTrackBundle();
    bundle.files.set('extension/ext_config.ini', ENC.encode(extText));
    const report = core.validateTrackBundle(bundle, { target: 'csp' });

    assert.ok(
      findIssue(allIssues(report), /occlud|grass_fx/i),
      `Expected warning/issue for empty GRASS_FX OCCLUDING_MATERIALS; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F10-03',
  tier: 2,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini codec preserves multiple duplicate wildcard sections and ignores comments',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);

    const iniText = [
      '; CSP lighting overrides',
      '// generated test config',
      '[LIGHT_SERIES_...]',
      'MATERIALS=mat_lamp_a',
      'COLOR=255,220,180,20',
      'RANGE=40',
      '',
      '[LIGHT_SERIES_...]',
      'MATERIALS=mat_lamp_b',
      'COLOR=200,220,255,15',
      'RANGE=25',
      '',
    ].join('\n');

    const parsed = core.parseExtConfigIni(iniText);
    const serialized = core.serializeExtConfigIni(parsed);
    const matches = serialized.match(/\[LIGHT_SERIES_\.\.\.\]/g) ?? [];
    assert.ok(
      matches.length >= 2,
      `Expected >= 2 [LIGHT_SERIES_...] wildcard sections preserved, got ${matches.length}:\n${serialized}`
    );

    const idxA = serialized.indexOf('mat_lamp_a');
    const idxB = serialized.indexOf('mat_lamp_b');
    assert.ok(idxA >= 0, 'Serialized ext_config.ini missing mat_lamp_a');
    assert.ok(idxB > idxA, 'Serialized ext_config.ini must preserve order mat_lamp_a before mat_lamp_b');

    const reparsed = core.parseExtConfigIni(serialized);
    assert.deepEqual(reparsed, parsed, 'Round-trip ext_config.ini parse must match');
  },
});

defineTest({
  id: 'T2-F10-04',
  tier: 2,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini codec handles empty string and comment-only input without throwing while preserving real sections',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);

    for (const input of ['', '; header comment\n// line 2\n\n']) {
      const parsed = core.parseExtConfigIni(input);
      assert.ok(parsed !== null && typeof parsed === 'object');
      const serialized = core.serializeExtConfigIni(parsed);
      assert.equal(typeof serialized, 'string');
      assert.equal(
        /^\[/m.test(serialized),
        false,
        `Empty/comment-only ext_config.ini must not emit spurious [SECTION] headers; got:\n${serialized}`
      );
      const reparsed = core.parseExtConfigIni(serialized);
      assert.ok(reparsed !== null && typeof reparsed === 'object');
    }

    // Non-empty sanity control (kills vacuous () => ({}) / () => '' no-op stubs)
    const controlInput = '[BASIC]\nSUPPORTS_WIND=1\n';
    const controlParsed = core.parseExtConfigIni(controlInput);
    assert.ok(controlParsed !== null && typeof controlParsed === 'object');
    const controlSerialized = core.serializeExtConfigIni(controlParsed);
    assert.equal(typeof controlSerialized, 'string');
    assert.match(
      controlSerialized,
      /\[BASIC\]/i,
      `Control ext_config.ini serialization lost [BASIC] section; got:\n${controlSerialized}`
    );
    assert.match(
      controlSerialized,
      /SUPPORTS_WIND\s*=\s*1/i,
      `Control ext_config.ini serialization lost SUPPORTS_WIND=1; got:\n${controlSerialized}`
    );
  },
});

defineTest({
  id: 'T2-F10-05',
  tier: 2,
  features: [10],
  kind: 'core',
  title: 'Validator emits non-fatal warning when CSP RAIN_FX or MATERIAL_ADJUSTMENT references unknown material',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const extText = [
      '[RAIN_FX]',
      'PUDDLES_MATERIALS=mat_nonexistent_puddle',
      '',
      '[MATERIAL_ADJUSTMENT_0]',
      'MATERIALS=mat_ghost_surface',
      'KEY_0=ksDiffuse',
      'VALUE_0=0.4',
      '',
    ].join('\n');

    const bundle = fixtures.buildValidTrackBundle();
    bundle.files.set('extension/ext_config.ini', ENC.encode(extText));
    const report = core.validateTrackBundle(bundle, { target: 'csp' });

    assert.equal(report.errors.length, 0, `Unknown CSP material should be non-fatal warning, not error: ${JSON.stringify(report.errors)}`);
    assert.equal(report.valid, true);
    assert.ok(
      findIssue(report.warnings, /mat_nonexistent_puddle|mat_ghost_surface|material|rain_fx|ext_config|unknown|unmatched/i),
      `Expected non-fatal warning for unknown CSP materials; got warnings: ${JSON.stringify(report.warnings)}`
    );
  },
});

/* ============================================================================
 * F13 — Content Manager .zip Bundle Boundary Cases (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F13-01',
  tier: 2,
  features: [13],
  kind: 'core',
  title: '[EDGE-15] packTrackZip never emits nested trackId/trackId paths even with prefixed or leading-slash keys',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['packTrackZip', 'unpackTrackZip']);

    const bundle = fixtures.buildValidTrackBundle({ trackId: 'test_circuit' });
    const surfBytes = bundle.files.get('data/surfaces.ini');
    const mapBytes = bundle.files.get('data/map.ini');
    bundle.files.delete('data/surfaces.ini');
    bundle.files.delete('data/map.ini');
    bundle.files.set('test_circuit/data/surfaces.ini', surfBytes);
    bundle.files.set('/data/map.ini', mapBytes);

    const zipBytes = core.packTrackZip(bundle, { includeRootFolder: true });
    const inspected = fixtures.inspectZip(zipBytes);
    assert.ok(inspected.paths.length >= 6);

    for (const p of inspected.paths) {
      assert.equal(p.startsWith('test_circuit/test_circuit/'), false, `Nested path emitted: "${p}"`);
      assert.equal(p.startsWith('/'), false, `Leading-slash path emitted: "${p}"`);
      assert.equal(p.includes('//'), false, `Double-slash path emitted: "${p}"`);
      assert.equal(p.includes('\\'), false, `Backslash path emitted: "${p}"`);
      assert.ok(p.startsWith('test_circuit/'), `Expected root folder prefix "test_circuit/" on "${p}"`);
    }

    const unpacked = core.unpackTrackZip(zipBytes);
    assert.equal(unpacked.trackId, 'test_circuit');
    assert.equal(unpacked.files.has('data/surfaces.ini'), true);
    assert.equal(unpacked.files.has('data/map.ini'), true);
  },
});

defineTest({
  id: 'T2-F13-02',
  tier: 2,
  features: [13],
  kind: 'core',
  title: '[EDGE-15] unpackTrackZip rejects, flags, or losslessly auto-repairs nested track/track ZIP bug without dropping files',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['unpackTrackZip', 'packTrackZip', 'validateTrackBundle']);

    const nestedZip = fixtures.buildValidTrackZip({ trackId: 'my_track', nestedBug: true });
    const inspected = fixtures.inspectZip(nestedZip);
    assert.ok(
      inspected.paths.every((p) => p.startsWith('my_track/my_track/')),
      'Fixture must produce nested my_track/my_track/ paths'
    );
    const expectedCount = inspected.paths.length;

    let threw = false;
    let caughtErr = null;
    let unpacked = null;
    try {
      unpacked = core.unpackTrackZip(nestedZip);
    } catch (err) {
      threw = true;
      caughtErr = err;
    }

    if (threw) {
      assert.ok(
        caughtErr instanceof Error && caughtErr.message.trim().length > 0,
        'Rejection error must be descriptive Error'
      );
    } else {
      assert.ok(unpacked && unpacked.files instanceof Map);
      assert.ok(
        unpacked.files.size >= expectedCount,
        `unpackTrackZip must not silently drop files: expected >= ${expectedCount}, got ${unpacked.files.size}`
      );

      const keys = [...unpacked.files.keys()];
      const autoRepaired =
        unpacked.trackId === 'my_track' &&
        unpacked.files.has('my_track.kn5') &&
        unpacked.files.has('data/surfaces.ini') &&
        !keys.some((k) => k.startsWith('my_track/'));

      if (autoRepaired) {
        const kn5Info = fixtures.inspectKn5Binary(unpacked.files.get('my_track.kn5'));
        assert.equal(
          kn5Info.valid,
          true,
          `Auto-repaired my_track.kn5 must be a valid KN5 binary: ${kn5Info.error}`
        );
        const repacked = core.packTrackZip(unpacked, { includeRootFolder: true });
        const reinspected = fixtures.inspectZip(repacked);
        assert.ok(
          reinspected.paths.length >= expectedCount,
          `Re-packed ZIP lost files: expected >= ${expectedCount}, got ${reinspected.paths.length}`
        );
        for (const p of reinspected.paths) {
          assert.ok(
            p.startsWith('my_track/'),
            `Re-packed entry must start with flat "my_track/", got "${p}"`
          );
          assert.equal(
            p.startsWith('my_track/my_track/'),
            false,
            `Re-packed ZIP must NOT re-emit nested "my_track/my_track/" path: "${p}"`
          );
        }
      } else {
        const report = core.validateTrackBundle(unpacked, { target: 'vanilla' });
        assert.equal(
          report.valid,
          false,
          'If unpackTrackZip preserves nested keys without auto-repairing, validateTrackBundle must flag broken layout'
        );
        assert.ok(
          findIssue(report.errors, /kn5|missing|surfaces|root|layout|structure|nested/i),
          `Expected broken-layout error referencing kn5/surfaces/root/nested; got: ${JSON.stringify(report.errors)}`
        );
      }
    }
  },
});

defineTest({
  id: 'T2-F13-03',
  tier: 2,
  features: [13],
  kind: 'core',
  title: 'unpackTrackZip rejects corrupted non-ZIP bytes, empty buffer, and zero-entry ZIP cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['unpackTrackZip']);

    const badInputs = [
      ['non-zip-bytes', new Uint8Array([1, 2, 3, 4])],
      ['empty-buffer', new Uint8Array(0)],
      ['zero-entry-zip', fixtures.buildZip([])],
    ];

    for (const [label, buf] of badInputs) {
      assert.throws(
        () => core.unpackTrackZip(buf),
        (err) => err instanceof Error && err.message.trim().length > 0,
        `${label}: unpackTrackZip must throw Error with non-empty message`
      );
    }
  },
});

defineTest({
  id: 'T2-F13-04',
  tier: 2,
  features: [13],
  kind: 'core',
  title: 'unpackTrackZip blocks path-traversal entries and strips macOS __MACOSX and .DS_Store junk',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['unpackTrackZip']);

    // (A) Path-traversal ZIP entries
    const traversalZip = fixtures.buildZip([
      ['../evil.txt', 'pwn'],
      ['/etc/passwd', 'root'],
      ['my_track/my_track.kn5', fixtures.buildKn5()],
    ]);

    let threw = false;
    let caughtErr = null;
    let traversedBundle = null;
    try {
      traversedBundle = core.unpackTrackZip(traversalZip);
    } catch (err) {
      threw = true;
      caughtErr = err;
    }

    if (threw) {
      assert.ok(caughtErr instanceof Error && caughtErr.message.trim().length > 0);
    } else {
      assert.ok(traversedBundle && traversedBundle.files instanceof Map);
      for (const k of traversedBundle.files.keys()) {
        assert.equal(k.includes('..'), false, `Traversal key survived: "${k}"`);
        assert.equal(k.startsWith('/'), false, `Absolute path key survived: "${k}"`);
        assert.equal(k.includes('evil.txt'), false, `evil.txt survived: "${k}"`);
        assert.equal(k.includes('passwd'), false, `/etc/passwd survived: "${k}"`);
      }
    }

    // (B) macOS __MACOSX and .DS_Store junk filtering
    const baseBundle = fixtures.buildValidTrackBundle({ trackId: 'clean_track' });
    const entries = [];
    for (const [rel, data] of baseBundle.files) {
      entries.push([`clean_track/${rel}`, data]);
    }
    entries.push(['__MACOSX/clean_track/._clean_track.kn5', new Uint8Array([0, 5, 22, 7])]);
    entries.push(['__MACOSX/._clean_track', new Uint8Array([0, 5, 22, 7])]);
    entries.push(['clean_track/.DS_Store', new Uint8Array([0, 0, 0, 1])]);

    const macZip = fixtures.buildZip(entries);
    const unpacked = core.unpackTrackZip(macZip);
    assert.equal(unpacked.trackId, 'clean_track');

    for (const k of unpacked.files.keys()) {
      assert.equal(k.startsWith('__MACOSX'), false, `__MACOSX entry leaked: "${k}"`);
      assert.equal(k.endsWith('.DS_Store'), false, `.DS_Store entry leaked: "${k}"`);
      assert.equal(/(^|\/)\._/.test(k), false, `AppleDouble ._ entry leaked: "${k}"`);
    }
    assert.equal(unpacked.files.has('clean_track.kn5'), true);
    assert.equal(unpacked.files.has('data/surfaces.ini'), true);
    assert.equal(unpacked.files.has('ui/ui_track.json'), true);
  },
});

defineTest({
  id: 'T2-F13-05',
  tier: 2,
  features: [13],
  kind: 'core',
  title: 'unpackTrackZip normalizes Windows backslash ZIP entry separators to POSIX forward slashes',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['unpackTrackZip']);

    const winZip = fixtures.buildValidTrackZip({
      trackId: 'win_track',
      windowsBackslashes: true,
    });
    const inspected = fixtures.inspectZip(winZip);
    assert.ok(
      inspected.paths.some((p) => p.includes('\\')),
      'Fixture ZIP must contain Windows backslash entry paths'
    );

    const unpacked = core.unpackTrackZip(winZip);
    assert.equal(unpacked.trackId, 'win_track');
    for (const k of unpacked.files.keys()) {
      assert.equal(k.includes('\\'), false, `Unnormalized backslash in key "${k}"`);
    }
    assert.equal(unpacked.files.has('win_track.kn5'), true);
    assert.equal(unpacked.files.has('data/surfaces.ini'), true);
    assert.equal(unpacked.files.has('ai/fast_lane.ai'), true);
    assert.equal(unpacked.files.has('ui/ui_track.json'), true);
  },
});
