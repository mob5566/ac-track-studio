import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const DEC = new TextDecoder('utf-8');
const ENC = new TextEncoder();

/* ============================================================================
 * Pure Clean-Room Helpers (zero import-time side effects)
 * ========================================================================== */

function parseRawIniSections(text) {
  const sections = [];
  let current = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('//') || line.startsWith('#')) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      current = { name: secMatch[1].trim(), entries: new Map() };
      sections.push(current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0 && current) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      current.entries.set(k, v);
    }
  }
  return sections;
}

function getSection(sections, name) {
  const target = name.toUpperCase();
  return sections.find((s) => s.name.toUpperCase() === target) ?? null;
}

function getSections(sections, name) {
  const target = name.toUpperCase();
  return sections.filter((s) => s.name.toUpperCase() === target);
}

function getIniKey(sec, key) {
  if (!sec) return undefined;
  const target = key.toUpperCase();
  for (const [k, v] of sec.entries.entries()) {
    if (k.toUpperCase() === target) return v;
  }
  return undefined;
}

function parseCsvFloats(str) {
  return String(str)
    .split(',')
    .map((s) => Number(s.trim()));
}

function parseCsvList(str) {
  return String(str)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function assertClose(assert, actual, expected, tol, label) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`
  );
}

function assertVecClose(assert, str, expectedVec, tol, label) {
  const got = parseCsvFloats(str);
  assert.equal(got.length, expectedVec.length, `${label}: expected ${expectedVec.length} values, got "${str}"`);
  for (let i = 0; i < expectedVec.length; i++) {
    assertClose(assert, got[i], expectedVec[i], tol, `${label}[${i}]`);
  }
}

function assertBytesEqual(assert, actual, expected, label) {
  assert.ok(actual instanceof Uint8Array, `${label}: actual must be Uint8Array`);
  assert.ok(expected instanceof Uint8Array, `${label}: expected must be Uint8Array`);
  assert.equal(
    Buffer.compare(Buffer.from(actual), Buffer.from(expected)),
    0,
    `${label}: byte mismatch (actual=${actual.byteLength}B, expected=${expected.byteLength}B)`
  );
}

function unzipToTrackBundle(fixtures, zipBytes, trackId) {
  const info = fixtures.inspectZip(zipBytes);
  const files = new Map();
  const prefix = `${trackId}/`;
  for (const [p, data] of info.entries.entries()) {
    const rel = p.startsWith(prefix) ? p.slice(prefix.length) : p;
    files.set(rel, data);
  }
  return { trackId, files };
}

/* ============================================================================
 * Feature 01 — Single & Multi-Layout Track Folder Spec (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F01-01',
  tier: 1,
  features: [1],
  kind: 'core',
  title: 'Single-layout compiled Club Circuit contains all required AC folder files and passes validation',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'validateTrackBundle']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    assert.ok(AC_LIMITS.TRACK_ID_REGEX.test(bundle.trackId), `Invalid trackId "${bundle.trackId}"`);
    assert.ok(bundle.files instanceof Map);

    const requiredPaths = [
      `${bundle.trackId}.kn5`,
      'map.png',
      'ai/fast_lane.ai',
      'data/surfaces.ini',
      'data/map.ini',
      'ui/ui_track.json',
      'ui/preview.png',
      'ui/outline.png',
    ];
    for (const rel of requiredPaths) {
      const bytes = bundle.files.get(rel);
      assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 0, `Missing or empty required file "${rel}"`);
    }

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);
  },
});

defineTest({
  id: 'T1-F01-02',
  tier: 1,
  features: [1],
  kind: 'core',
  title: 'Multi-layout TrackBundle with models_<layout>.ini and per-layout subfolders passes validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['compileOverlayKn5', 'parseModelsIni', 'validateTrackBundle']);
    const zipBytes = fixtures.buildMultiLayoutTrackZip({
      trackId: 'grand_circuit',
      layouts: ['gp', 'short'],
      includeStrayRootUi: false,
    });
    const bundle = unzipToTrackBundle(fixtures, zipBytes, 'grand_circuit');
    assert.equal(bundle.files.has('ui/ui_track.json'), false, 'Multi-layout bundle must not have root ui/ui_track.json');

    // Validate both layouts before patching models_gp.ini
    for (const layoutId of ['gp', 'short']) {
      const preReport = core.validateTrackBundle({ ...bundle, layoutId }, { target: 'vanilla' });
      assert.equal(
        preReport.valid,
        true,
        `Multi-layout "${layoutId}" pre-overlay validation failed: ${JSON.stringify(preReport.errors)}`
      );
      assert.equal(preReport.errors.length, 0);
    }

    const gpModelsText = DEC.decode(bundle.files.get('models_gp.ini'));
    const existingModels = core.parseModelsIni(gpModelsText);
    const overlayResult = core.compileOverlayKn5(
      [{ id: 'ov_0', name: 'AC_CREW_0', type: 'AC_CREW', position: [2, 0.5, 0], rotation: [0, 0, 0] }],
      'grand_circuit',
      'gp',
      existingModels
    );
    assert.ok(overlayResult.overlayKn5 instanceof Uint8Array && overlayResult.overlayKn5.byteLength > 0);
    const modelSecs = parseRawIniSections(overlayResult.modelsIniText).filter((s) => /^MODEL_\d+$/i.test(s.name));
    assert.ok(modelSecs.length >= 2, 'Updated models_gp.ini must list base + overlay models');
    const overlayFileName = getIniKey(modelSecs[modelSecs.length - 1], 'FILE');
    assert.ok(overlayFileName && overlayFileName.endsWith('.kn5'));

    bundle.files.set(overlayFileName, overlayResult.overlayKn5);
    bundle.files.set('models_gp.ini', ENC.encode(overlayResult.modelsIniText));

    const gpReport = core.validateTrackBundle({ ...bundle, layoutId: 'gp' }, { target: 'vanilla' });
    assert.equal(gpReport.valid, true, `Multi-layout "gp" validation failed: ${JSON.stringify(gpReport.errors)}`);
    assert.equal(gpReport.errors.length, 0);

    const shortReport = core.validateTrackBundle({ ...bundle, layoutId: 'short' }, { target: 'vanilla' });
    assert.equal(shortReport.valid, true, `Multi-layout "short" validation failed: ${JSON.stringify(shortReport.errors)}`);
    assert.equal(shortReport.errors.length, 0);
  },
});

defineTest({
  id: 'T1-F01-03',
  tier: 1,
  features: [1],
  kind: 'core',
  title: 'Lowercase ASCII track IDs with digits and underscores pass validateTrackBundle cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);
    for (const trackId of ['my_track_01', 'circuit_v2', 'a1_b2_c3']) {
      assert.ok(AC_LIMITS.TRACK_ID_REGEX.test(trackId));
      const bundle = fixtures.buildValidTrackBundle({ trackId });
      const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
      assert.equal(report.valid, true, `Track "${trackId}" validation failed: ${JSON.stringify(report.errors)}`);
      assert.equal(report.errors.length, 0);
    }

    // Negative controls: validator must reject empty bundles and invalid/non-ASCII track IDs
    const emptyReport = core.validateTrackBundle({ trackId: 'my_track_01', files: new Map() }, { target: 'vanilla' });
    assert.equal(emptyReport.valid, false, 'Empty TrackBundle must fail validateTrackBundle');
    assert.ok(Array.isArray(emptyReport.errors) && emptyReport.errors.length > 0, 'Empty TrackBundle must report errors');

    const badIdBundle = fixtures.buildValidTrackBundle({ trackId: 'my_track_01' });
    const badIdReport = core.validateTrackBundle({ ...badIdBundle, trackId: 'Invalid-Track!' }, { target: 'vanilla' });
    assert.equal(badIdReport.valid, false, 'Non-lowercase/non-ASCII trackId must fail validateTrackBundle');
    assert.ok(Array.isArray(badIdReport.errors) && badIdReport.errors.length > 0, 'Invalid trackId must report errors');
  },
});

defineTest({
  id: 'T1-F01-04',
  tier: 1,
  features: [1],
  kind: 'core',
  title: 'Single-layout packTrackZip and unpackTrackZip preserve <trackId>/ root prefix and subfolders',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'packTrackZip', 'unpackTrackZip']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const zipBytes = core.packTrackZip(bundle);

    const zipInfo = fixtures.inspectZip(zipBytes);
    const rootPrefix = `${bundle.trackId}/`;
    const nestedPrefix = `${bundle.trackId}/${bundle.trackId}/`;
    assert.ok(zipInfo.paths.length >= bundle.files.size);
    for (const p of zipInfo.paths) {
      assert.ok(p.startsWith(rootPrefix), `ZIP path "${p}" must start with "${rootPrefix}"`);
      assert.equal(p.startsWith(nestedPrefix), false, `ZIP path "${p}" must not double-nest "${nestedPrefix}"`);
    }
    assert.ok(zipInfo.entries.has(`${bundle.trackId}/${bundle.trackId}.kn5`));
    assert.ok(zipInfo.entries.has(`${bundle.trackId}/data/surfaces.ini`));
    assert.ok(zipInfo.entries.has(`${bundle.trackId}/ai/fast_lane.ai`));
    assert.ok(zipInfo.entries.has(`${bundle.trackId}/ui/ui_track.json`));

    const unpacked = core.unpackTrackZip(zipBytes);
    assert.equal(unpacked.trackId, bundle.trackId);
    assert.equal(unpacked.files.size, bundle.files.size);
    for (const [rel, expected] of bundle.files.entries()) {
      assertBytesEqual(assert, unpacked.files.get(rel), expected, rel);
    }
  },
});

defineTest({
  id: 'T1-F01-05',
  tier: 1,
  features: [1],
  kind: 'core',
  title: 'Multi-layout packTrackZip and unpackTrackZip preserve per-layout subdirectories losslessly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['packTrackZip', 'unpackTrackZip']);
    const seedZip = fixtures.buildMultiLayoutTrackZip({ trackId: 'multi_circuit', layouts: ['gp', 'short'] });
    const bundle = unzipToTrackBundle(fixtures, seedZip, 'multi_circuit');

    const packed = core.packTrackZip(bundle);
    const zipInfo = fixtures.inspectZip(packed);
    for (const expectedPath of [
      'multi_circuit/models_gp.ini',
      'multi_circuit/gp/data/surfaces.ini',
      'multi_circuit/ui/gp/ui_track.json',
      'multi_circuit/short/ai/fast_lane.ai',
      'multi_circuit/ui/short/ui_track.json',
    ]) {
      assert.ok(zipInfo.entries.has(expectedPath), `Missing "${expectedPath}" in packed multi-layout ZIP`);
    }

    const unpacked = core.unpackTrackZip(packed);
    assert.equal(unpacked.trackId, 'multi_circuit');
    assert.equal(unpacked.files.size, bundle.files.size);
    for (const [rel, expected] of bundle.files.entries()) {
      assertBytesEqual(assert, unpacked.files.get(rel), expected, rel);
    }
  },
});

/* ============================================================================
 * Feature 02 — models.ini / models_<layout>.ini Codec (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F02-01',
  tier: 1,
  features: [2],
  kind: 'core',
  title: 'models.ini multi-model [MODEL_0]/[MODEL_1] FILE, POSITION, and ROTATION round-trip',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseModelsIni', 'serializeModelsIni']);
    const ini = `[MODEL_0]
FILE=base_track.kn5
POSITION=0,0,0
ROTATION=0,0,0

[MODEL_1]
FILE=props_gp.kn5
POSITION=10,2,5
ROTATION=0,90,0
`;
    const parsed = core.parseModelsIni(ini);
    const out = core.serializeModelsIni(parsed);
    const secs = parseRawIniSections(out);
    const m0 = getSection(secs, 'MODEL_0');
    const m1 = getSection(secs, 'MODEL_1');
    assert.ok(m0 && m1, 'Serialized models.ini must contain MODEL_0 and MODEL_1');
    assert.equal(getIniKey(m0, 'FILE'), 'base_track.kn5');
    assertVecClose(assert, getIniKey(m0, 'POSITION'), [0, 0, 0], 1e-4, 'MODEL_0.POSITION');
    assertVecClose(assert, getIniKey(m0, 'ROTATION'), [0, 0, 0], 1e-4, 'MODEL_0.ROTATION');
    assert.equal(getIniKey(m1, 'FILE'), 'props_gp.kn5');
    assertVecClose(assert, getIniKey(m1, 'POSITION'), [10, 2, 5], 1e-4, 'MODEL_1.POSITION');
    assertVecClose(assert, getIniKey(m1, 'ROTATION'), [0, 90, 0], 1e-4, 'MODEL_1.ROTATION');

    assert.deepEqual(core.parseModelsIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F02-02',
  tier: 1,
  features: [2],
  kind: 'core',
  title: 'models_<layout>.ini [DYNAMIC_OBJECT_0] ambient model fields round-trip losslessly',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseModelsIni', 'serializeModelsIni']);
    const ini = `[MODEL_0]
FILE=base_track.kn5
POSITION=0,0,0
ROTATION=0,0,0

[DYNAMIC_OBJECT_0]
PROBABILITY=100
MULT=1,1
FILE=balloon.kn5
POS_MODE=RANDOM
RND_POS_CENTER=0,50,0
RND_POS_RANGE=100,10,100
VEL_MODE=RANDOM
RND_VEL_BASE=0,0,0
RND_VEL_RANGE=1,0,1
`;
    const parsed = core.parseModelsIni(ini);
    const out = core.serializeModelsIni(parsed);
    const secs = parseRawIniSections(out);
    const dyn = getSection(secs, 'DYNAMIC_OBJECT_0');
    assert.ok(dyn, 'Serialized models.ini must preserve [DYNAMIC_OBJECT_0]');
    assertClose(assert, Number(getIniKey(dyn, 'PROBABILITY')), 100, 1e-4, 'PROBABILITY');
    assertVecClose(assert, getIniKey(dyn, 'MULT'), [1, 1], 1e-4, 'MULT');
    assert.equal(getIniKey(dyn, 'FILE'), 'balloon.kn5');
    assert.equal(getIniKey(dyn, 'POS_MODE'), 'RANDOM');
    assertVecClose(assert, getIniKey(dyn, 'RND_POS_CENTER'), [0, 50, 0], 1e-4, 'RND_POS_CENTER');
    assertVecClose(assert, getIniKey(dyn, 'RND_POS_RANGE'), [100, 10, 100], 1e-4, 'RND_POS_RANGE');
    assert.equal(getIniKey(dyn, 'VEL_MODE'), 'RANDOM');
    assertVecClose(assert, getIniKey(dyn, 'RND_VEL_BASE'), [0, 0, 0], 1e-4, 'RND_VEL_BASE');
    assertVecClose(assert, getIniKey(dyn, 'RND_VEL_RANGE'), [1, 0, 1], 1e-4, 'RND_VEL_RANGE');

    assert.deepEqual(core.parseModelsIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F02-03',
  tier: 1,
  features: [2],
  kind: 'core',
  title: 'compileOverlayKn5 emits valid overlay KN5 v5 and models_<layout>.ini referencing base + overlay',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['compileOverlayKn5', 'parseModelsIni', 'parseKn5']);
    const result = core.compileOverlayKn5(
      [{ id: 'ov_pit_0', name: 'AC_PIT_0', type: 'AC_PIT', position: [0, 0.5, 0], rotation: [0, 0, 0] }],
      'my_track',
      'gp'
    );
    assert.ok(result.overlayKn5 instanceof Uint8Array && result.overlayKn5.byteLength > 20);
    const binInfo = fixtures.inspectKn5Binary(result.overlayKn5);
    assert.equal(binInfo.valid, true, `overlayKn5 invalid: ${binInfo.error ?? ''}`);
    assert.equal(binInfo.version, 5);
    assert.equal(binInfo.exactEof, true);
    assert.equal(core.parseKn5(result.overlayKn5).ok, true);

    const secs = parseRawIniSections(result.modelsIniText);
    const m0 = getSection(secs, 'MODEL_0');
    const m1 = getSection(secs, 'MODEL_1');
    assert.ok(m0 && m1, 'modelsIniText must define MODEL_0 and MODEL_1');
    assert.equal(getIniKey(m0, 'FILE'), 'my_track.kn5');
    const ovFile = getIniKey(m1, 'FILE');
    assert.ok(ovFile && ovFile.endsWith('.kn5') && ovFile !== 'my_track.kn5');
    assert.ok(core.parseModelsIni(result.modelsIniText) != null);
  },
});

defineTest({
  id: 'T1-F02-04',
  tier: 1,
  features: [2],
  kind: 'core',
  title: 'compileOverlayKn5 preserves existing [MODEL_0]/[MODEL_1] and appends overlay as [MODEL_2]',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseModelsIni', 'compileOverlayKn5']);
    const existing = core.parseModelsIni(`[MODEL_0]
FILE=my_track.kn5
POSITION=0,0,0
ROTATION=0,0,0

[MODEL_1]
FILE=grandstands.kn5
POSITION=10,0,-5
ROTATION=0,45,0
`);
    const result = core.compileOverlayKn5(
      [{ id: 'ov_start_0', name: 'AC_START_0', type: 'AC_START', position: [0, 0.5, -6], rotation: [0, 0, 0] }],
      'my_track',
      'gp',
      existing
    );

    const binInfo = fixtures.inspectKn5Binary(result.overlayKn5);
    assert.equal(binInfo.valid, true);
    assert.equal(binInfo.version, 5);
    assert.equal(binInfo.exactEof, true);

    const secs = parseRawIniSections(result.modelsIniText);
    const m0 = getSection(secs, 'MODEL_0');
    const m1 = getSection(secs, 'MODEL_1');
    const m2 = getSection(secs, 'MODEL_2');
    assert.ok(m0 && m1 && m2, 'Must preserve MODEL_0, MODEL_1 and append MODEL_2');
    assert.equal(getIniKey(m0, 'FILE'), 'my_track.kn5');
    assert.equal(getIniKey(m1, 'FILE'), 'grandstands.kn5');
    assertVecClose(assert, getIniKey(m1, 'POSITION'), [10, 0, -5], 1e-4, 'MODEL_1.POSITION');
    assertVecClose(assert, getIniKey(m1, 'ROTATION'), [0, 45, 0], 1e-4, 'MODEL_1.ROTATION');
    const ovFile = getIniKey(m2, 'FILE');
    assert.ok(ovFile && ovFile.endsWith('.kn5') && ovFile !== 'my_track.kn5' && ovFile !== 'grandstands.kn5');
    assertVecClose(assert, getIniKey(m2, 'POSITION'), [0, 0, 0], 1e-4, 'MODEL_2.POSITION');
    assertVecClose(assert, getIniKey(m2, 'ROTATION'), [0, 0, 0], 1e-4, 'MODEL_2.ROTATION');
  },
});

defineTest({
  id: 'T1-F02-05',
  tier: 1,
  features: [2],
  kind: 'core',
  title: 'models.ini preserves fractional POSITION and non-zero ROTATION vectors within 1e-4',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseModelsIni', 'serializeModelsIni']);
    const ini = `[MODEL_0]
FILE=sector_a.kn5
POSITION=12.5,-0.25,104.75
ROTATION=0,180,0

[MODEL_1]
FILE=sector_b.kn5
POSITION=-3.125,4.875,0.5
ROTATION=1.5,-45.25,0.75
`;
    const parsed = core.parseModelsIni(ini);
    const out = core.serializeModelsIni(parsed);
    const secs = parseRawIniSections(out);
    assertVecClose(assert, getIniKey(getSection(secs, 'MODEL_0'), 'POSITION'), [12.5, -0.25, 104.75], 1e-4, 'M0.POS');
    assertVecClose(assert, getIniKey(getSection(secs, 'MODEL_0'), 'ROTATION'), [0, 180, 0], 1e-4, 'M0.ROT');
    assertVecClose(assert, getIniKey(getSection(secs, 'MODEL_1'), 'POSITION'), [-3.125, 4.875, 0.5], 1e-4, 'M1.POS');
    assertVecClose(assert, getIniKey(getSection(secs, 'MODEL_1'), 'ROTATION'), [1.5, -45.25, 0.75], 1e-4, 'M1.ROT');
    assert.deepEqual(core.parseModelsIni(out), parsed);
  },
});

/* ============================================================================
 * Feature 09 — Core Track Config Codecs (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F09-01',
  tier: 1,
  features: [9],
  kind: 'core',
  title: 'surfaces.ini codec preserves contiguous [SURFACE_0..3] ordering and physics fields',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseSurfacesIni', 'serializeSurfacesIni']);
    const ini = `[SURFACE_0]
KEY=ROAD
FRICTION=0.98
DAMPING=0
WAV=
WAV_PITCH=0
FF_EFFECT=NULL
DIRT_ADDITIVE=0
IS_VALID_TRACK=1
BLACK_FLAG_TIME=0
SIN_HEIGHT=0
SIN_LENGTH=0
IS_PITLANE=0
VIBRATION_GAIN=0
VIBRATION_LENGTH=0

[SURFACE_1]
KEY=GRASS
FRICTION=0.6
DAMPING=0.1
WAV=grass.wav
WAV_PITCH=0
FF_EFFECT=NULL
DIRT_ADDITIVE=1
IS_VALID_TRACK=0
BLACK_FLAG_TIME=5
SIN_HEIGHT=0.03
SIN_LENGTH=2
IS_PITLANE=0
VIBRATION_GAIN=0.2
VIBRATION_LENGTH=0.6

[SURFACE_2]
KEY=KERB
FRICTION=0.92
DAMPING=0
WAV=kerb.wav
WAV_PITCH=1.3
FF_EFFECT=1
DIRT_ADDITIVE=0
IS_VALID_TRACK=1
BLACK_FLAG_TIME=0
SIN_HEIGHT=0.015
SIN_LENGTH=0.5
IS_PITLANE=0
VIBRATION_GAIN=0.25
VIBRATION_LENGTH=0.4

[SURFACE_3]
KEY=PIT
FRICTION=0.96
DAMPING=0
WAV=
WAV_PITCH=0
FF_EFFECT=NULL
DIRT_ADDITIVE=0
IS_VALID_TRACK=1
BLACK_FLAG_TIME=0
SIN_HEIGHT=0
SIN_LENGTH=0
IS_PITLANE=1
VIBRATION_GAIN=0
VIBRATION_LENGTH=0
`;
    const parsed = core.parseSurfacesIni(ini);
    assert.ok(Array.isArray(parsed) && parsed.length === 4);

    const out = core.serializeSurfacesIni(parsed);
    const secs = parseRawIniSections(out);
    assert.deepEqual(secs.map((s) => s.name), ['SURFACE_0', 'SURFACE_1', 'SURFACE_2', 'SURFACE_3']);
    assert.equal(getIniKey(secs[0], 'KEY'), 'ROAD');
    assert.equal(getIniKey(secs[1], 'KEY'), 'GRASS');
    assertClose(assert, Number(getIniKey(secs[1], 'BLACK_FLAG_TIME')), 5, 1e-4, 'GRASS.BLACK_FLAG_TIME');
    assertClose(assert, Number(getIniKey(secs[1], 'IS_VALID_TRACK')), 0, 1e-4, 'GRASS.IS_VALID_TRACK');
    assertClose(assert, Number(getIniKey(secs[1], 'DIRT_ADDITIVE')), 1, 1e-4, 'GRASS.DIRT_ADDITIVE');
    assert.equal(getIniKey(secs[2], 'KEY'), 'KERB');
    assertClose(assert, Number(getIniKey(secs[2], 'SIN_HEIGHT')), 0.015, 1e-4, 'KERB.SIN_HEIGHT');
    assertClose(assert, Number(getIniKey(secs[2], 'SIN_LENGTH')), 0.5, 1e-4, 'KERB.SIN_LENGTH');
    assertClose(assert, Number(getIniKey(secs[2], 'VIBRATION_GAIN')), 0.25, 1e-4, 'KERB.VIBRATION_GAIN');
    assert.equal(getIniKey(secs[2], 'WAV'), 'kerb.wav');
    assertClose(assert, Number(getIniKey(secs[2], 'WAV_PITCH')), 1.3, 1e-4, 'KERB.WAV_PITCH');
    assert.equal(getIniKey(secs[3], 'KEY'), 'PIT');
    assertClose(assert, Number(getIniKey(secs[3], 'IS_PITLANE')), 1, 1e-4, 'PIT.IS_PITLANE');

    assert.deepEqual(core.parseSurfacesIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F09-02',
  tier: 1,
  features: [9],
  kind: 'core',
  title: 'map.ini codec round-trips all [PARAMETERS] projection keys accurately',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseMapIni', 'serializeMapIni']);
    const ini = `[PARAMETERS]
WIDTH=512
HEIGHT=384
MARGIN=20
SCALE_FACTOR=2.5
MAX_SIZE=1600
X_OFFSET=640.5
Z_OFFSET=412.25
DRAWING_SIZE=10
`;
    const parsed = core.parseMapIni(ini);
    const out = core.serializeMapIni(parsed);
    const sec = getSection(parseRawIniSections(out), 'PARAMETERS');
    assert.ok(sec, 'Serialized map.ini must have [PARAMETERS]');
    const expected = {
      WIDTH: 512,
      HEIGHT: 384,
      MARGIN: 20,
      SCALE_FACTOR: 2.5,
      MAX_SIZE: 1600,
      X_OFFSET: 640.5,
      Z_OFFSET: 412.25,
      DRAWING_SIZE: 10,
    };
    for (const [k, v] of Object.entries(expected)) {
      assertClose(assert, Number(getIniKey(sec, k)), v, 1e-4, `map.ini.${k}`);
    }
    assert.deepEqual(core.parseMapIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F09-03',
  tier: 1,
  features: [9],
  kind: 'core',
  title: 'ui_track.json codec round-trips full AC launcher metadata schema losslessly',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseUiTrackJson', 'serializeUiTrackJson']);
    const seed = {
      name: 'Studio Grand Circuit',
      description: 'Technical FIA Grade 2 circuit created in AC Track Studio',
      tags: ['circuit', 'original', 'gt3'],
      geotags: ['45.6156 N', '9.2811 E'],
      country: 'Italy',
      city: 'Monza',
      length: '4250',
      width: '12',
      pitboxes: '12',
      run: 'clockwise',
      author: 'AC Track Studio',
      version: '1.0',
      year: 2026,
      url: 'https://example.invalid/studio-circuit',
    };
    const parsed = core.parseUiTrackJson(JSON.stringify(seed, null, 2));
    assert.equal(parsed.name, seed.name);
    assert.equal(String(parsed.pitboxes), '12');
    assert.deepEqual(parsed.tags, seed.tags);

    const serialized = core.serializeUiTrackJson(parsed);
    const reparsedJson = JSON.parse(serialized);
    assert.equal(reparsedJson.name, seed.name);
    assert.equal(reparsedJson.country, seed.country);
    assert.equal(reparsedJson.city, seed.city);
    assert.equal(reparsedJson.run, 'clockwise');
    assert.equal(String(reparsedJson.pitboxes), '12');
    assert.equal(reparsedJson.year, 2026);
    assert.deepEqual(core.parseUiTrackJson(serialized), parsed);
  },
});

defineTest({
  id: 'T1-F09-04',
  tier: 1,
  features: [9],
  kind: 'core',
  title: 'cameras.ini and lighting.ini codecs round-trip header, camera vectors, and sun angles',
  async fn({ assert, core }) {
    requireCoreExports(core, [
      'parseCamerasIni',
      'serializeCamerasIni',
      'parseLightingIni',
      'serializeLightingIni',
    ]);
    const camIni = `[HEADER]
VERSION=3
CAMERA_COUNT=2
SET_NAME=TV1

[CAMERA_0]
NAME=Cam_Start
POSITION=12.5,8.0,-20.0
FORWARD=0.0,-0.2,0.98
UP=0.0,0.98,0.2
MIN_FOV=10
MAX_FOV=45
IN_POINT=0.0
OUT_POINT=0.5
SHADOW_SPLIT0=1.8
SHADOW_SPLIT1=20
SHADOW_SPLIT2=180
NEAR_PLANE=0.1
FAR_PLANE=5000
MIN_EXPOSURE=0
MAX_EXPOSURE=10000
DOF_FACTOR=10
DOF_RANGE=10000
DOF_FOCUS=0
DOF_MANUAL=0
SPLINE=
SPLINE_ROTATION=0
FOV_GAMMA=0
SPLINE_ANIMATION_LENGTH=15
IS_FIXED=0

[CAMERA_1]
NAME=Cam_Apex
POSITION=-60.0,14.5,45.0
FORWARD=0.7,-0.15,-0.7
UP=0.0,1.0,0.0
MIN_FOV=15
MAX_FOV=55
IN_POINT=0.5
OUT_POINT=1.0
SHADOW_SPLIT0=1.8
SHADOW_SPLIT1=20
SHADOW_SPLIT2=180
NEAR_PLANE=0.1
FAR_PLANE=5000
MIN_EXPOSURE=0
MAX_EXPOSURE=10000
DOF_FACTOR=10
DOF_RANGE=10000
DOF_FOCUS=0
DOF_MANUAL=0
SPLINE=
SPLINE_ROTATION=0
FOV_GAMMA=0
SPLINE_ANIMATION_LENGTH=15
IS_FIXED=1
`;
    const parsedCam = core.parseCamerasIni(camIni);
    const outCam = core.serializeCamerasIni(parsedCam);
    const camSecs = parseRawIniSections(outCam);
    assert.equal(getIniKey(getSection(camSecs, 'HEADER'), 'SET_NAME'), 'TV1');
    assertClose(assert, Number(getIniKey(getSection(camSecs, 'HEADER'), 'CAMERA_COUNT')), 2, 1e-4, 'CAMERA_COUNT');
    assertVecClose(assert, getIniKey(getSection(camSecs, 'CAMERA_0'), 'POSITION'), [12.5, 8.0, -20.0], 1e-4, 'CAM0.POS');
    assertClose(assert, Number(getIniKey(getSection(camSecs, 'CAMERA_1'), 'IS_FIXED')), 1, 1e-4, 'CAM1.IS_FIXED');
    assert.deepEqual(core.parseCamerasIni(outCam), parsedCam);

    const lightIni = `[LIGHTING]
SUN_PITCH_ANGLE=42.5
SUN_HEADING_ANGLE=135.0
`;
    const parsedLight = core.parseLightingIni(lightIni);
    const outLight = core.serializeLightingIni(parsedLight);
    const lightSec = getSection(parseRawIniSections(outLight), 'LIGHTING');
    assert.ok(lightSec);
    assertClose(assert, Number(getIniKey(lightSec, 'SUN_PITCH_ANGLE')), 42.5, 1e-4, 'SUN_PITCH_ANGLE');
    assertClose(assert, Number(getIniKey(lightSec, 'SUN_HEADING_ANGLE')), 135.0, 1e-4, 'SUN_HEADING_ANGLE');
    assert.deepEqual(core.parseLightingIni(outLight), parsedLight);
  },
});

defineTest({
  id: 'T1-F09-05',
  tier: 1,
  features: [9],
  kind: 'core',
  title: 'drs_zones.ini, sections.ini, and ai_hints.ini codecs round-trip normalized ranges and labels',
  async fn({ assert, core }) {
    requireCoreExports(core, [
      'parseDrsZonesIni',
      'serializeDrsZonesIni',
      'parseSectionsIni',
      'serializeSectionsIni',
      'parseAiHintsIni',
      'serializeAiHintsIni',
    ]);

    const drsIni = `[ZONE_0]
DETECTION=0.45
START=0.52
END=0.71

[ZONE_1]
DETECTION=0.88
START=0.9275
END=0.064
`;
    const parsedDrs = core.parseDrsZonesIni(drsIni);
    const outDrs = core.serializeDrsZonesIni(parsedDrs);
    const drsSecs = parseRawIniSections(outDrs);
    assertClose(assert, Number(getIniKey(getSection(drsSecs, 'ZONE_0'), 'DETECTION')), 0.45, 1e-4, 'Z0.DET');
    assertClose(assert, Number(getIniKey(getSection(drsSecs, 'ZONE_1'), 'START')), 0.9275, 1e-4, 'Z1.START');
    assertClose(assert, Number(getIniKey(getSection(drsSecs, 'ZONE_1'), 'END')), 0.064, 1e-4, 'Z1.END');
    assert.deepEqual(core.parseDrsZonesIni(outDrs), parsedDrs);

    const secIni = `[SECTION_0]
IN=0.0
OUT=0.35
TEXT=Main Straight

[SECTION_1]
IN=0.35
OUT=1.0
TEXT=Technical Esses
`;
    const parsedSec = core.parseSectionsIni(secIni);
    const outSec = core.serializeSectionsIni(parsedSec);
    const secSecs = parseRawIniSections(outSec);
    assert.equal(getIniKey(getSection(secSecs, 'SECTION_0'), 'TEXT'), 'Main Straight');
    assert.equal(getIniKey(getSection(secSecs, 'SECTION_1'), 'TEXT'), 'Technical Esses');
    assertClose(assert, Number(getIniKey(getSection(secSecs, 'SECTION_1'), 'IN')), 0.35, 1e-4, 'SEC1.IN');
    assert.deepEqual(core.parseSectionsIni(outSec), parsedSec);

    const hintsIni = `[HINT_0]
START=0.12
END=0.18
VALUE=0.85

[BRAKEHINT_0]
START=0.40
END=0.44
VALUE=0.9

[DANGER_0]
START=0.60
END=0.65
LEFT=0.5
RIGHT=0.8

[MAXSPEED_0]
START=0.75
END=0.82
VALUE=140
`;
    const parsedHints = core.parseAiHintsIni(hintsIni);
    const outHints = core.serializeAiHintsIni(parsedHints);
    const hintSecs = parseRawIniSections(outHints);
    assertClose(assert, Number(getIniKey(getSection(hintSecs, 'HINT_0'), 'VALUE')), 0.85, 1e-4, 'HINT_0.VALUE');
    assertClose(assert, Number(getIniKey(getSection(hintSecs, 'BRAKEHINT_0'), 'VALUE')), 0.9, 1e-4, 'BRAKEHINT_0.VALUE');
    assertClose(assert, Number(getIniKey(getSection(hintSecs, 'DANGER_0'), 'RIGHT')), 0.8, 1e-4, 'DANGER_0.RIGHT');
    assertClose(assert, Number(getIniKey(getSection(hintSecs, 'MAXSPEED_0'), 'VALUE')), 140, 1e-4, 'MAXSPEED_0.VALUE');
    assert.deepEqual(core.parseAiHintsIni(outHints), parsedHints);
  },
});

defineTest({
  id: 'T1-F09-06',
  tier: 1,
  features: [9],
  kind: 'core',
  title: 'Compiled Club Circuit generates parseable core data/*.ini and ui/ui_track.json configs',
  async fn({ assert, core }) {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'parseSurfacesIni',
      'parseMapIni',
      'parseLightingIni',
      'parseCamerasIni',
      'parseUiTrackJson',
    ]);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));

    const surfaces = core.parseSurfacesIni(DEC.decode(bundle.files.get('data/surfaces.ini')));
    assert.ok(Array.isArray(surfaces) && surfaces.length >= 1, 'Compiled surfaces.ini must have >= 1 surface');
    assert.ok(core.parseMapIni(DEC.decode(bundle.files.get('data/map.ini'))) != null);
    assert.ok(core.parseLightingIni(DEC.decode(bundle.files.get('data/lighting.ini'))) != null);
    assert.ok(core.parseCamerasIni(DEC.decode(bundle.files.get('data/cameras.ini'))) != null);

    const ui = core.parseUiTrackJson(DEC.decode(bundle.files.get('ui/ui_track.json')));
    assert.ok(typeof ui.name === 'string' && ui.name.length > 0);
    assert.ok(Number.parseInt(String(ui.pitboxes), 10) >= 1);

    const optionalInis = [
      'data/crew.ini',
      'data/groove.ini',
      'data/sections.ini',
      'data/drs_zones.ini',
      'data/overlays.ini',
      'data/startinglights.ini',
      'data/audio_sources.ini',
      'data/ai_hints.ini',
    ];
    for (const rel of optionalInis) {
      if (bundle.files.has(rel)) {
        const secs = parseRawIniSections(DEC.decode(bundle.files.get(rel)));
        assert.ok(secs.length > 0, `Optional config "${rel}" must contain valid INI sections`);
      }
    }
  },
});

/* ============================================================================
 * Feature 10 — Optional CSP extension/ext_config.ini Codec & Editor (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F10-01',
  tier: 1,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini [INCLUDE] and [BASIC] sections round-trip losslessly',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);
    const ini = `[INCLUDE]
INCLUDE=common/conditions.ini, common/materials_track.ini

[BASIC]
SUPPORTS_WIND=1
`;
    const parsed = core.parseExtConfigIni(ini);
    const out = core.serializeExtConfigIni(parsed);
    const secs = parseRawIniSections(out);
    const inc = getSection(secs, 'INCLUDE');
    const basic = getSection(secs, 'BASIC');
    assert.ok(inc && basic, 'Serialized ext_config.ini must retain [INCLUDE] and [BASIC]');
    assert.deepEqual(parseCsvList(getIniKey(inc, 'INCLUDE')), [
      'common/conditions.ini',
      'common/materials_track.ini',
    ]);
    assert.equal(getIniKey(basic, 'SUPPORTS_WIND'), '1');
    assert.deepEqual(core.parseExtConfigIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F10-02',
  tier: 1,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini [GRASS_FX] and [GRASS_FX_CONFIGURATION_A] sections round-trip',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);
    const ini = `[GRASS_FX]
GRASS_MATERIALS=mat_grass, mat_verge
OCCLUDING_MATERIALS=mat_asphalt, mat_kerb
ORIGINAL_GRASS_MATERIALS=mat_grass_old
SHAPE_SIZE=1.2
SHAPE_TIDY=0.8
SHAPE_CUT=0.35

[GRASS_FX_CONFIGURATION_A]
TRIM_PERIOD=365
SHAPE_SIZE=0.9
`;
    const parsed = core.parseExtConfigIni(ini);
    const out = core.serializeExtConfigIni(parsed);
    const secs = parseRawIniSections(out);
    const gfx = getSection(secs, 'GRASS_FX');
    const cfgA = getSection(secs, 'GRASS_FX_CONFIGURATION_A');
    assert.ok(gfx && cfgA);
    assert.deepEqual(parseCsvList(getIniKey(gfx, 'GRASS_MATERIALS')), ['mat_grass', 'mat_verge']);
    assert.deepEqual(parseCsvList(getIniKey(gfx, 'OCCLUDING_MATERIALS')), ['mat_asphalt', 'mat_kerb']);
    assert.deepEqual(parseCsvList(getIniKey(gfx, 'ORIGINAL_GRASS_MATERIALS')), ['mat_grass_old']);
    assertClose(assert, Number(getIniKey(gfx, 'SHAPE_SIZE')), 1.2, 1e-4, 'GRASS_FX.SHAPE_SIZE');
    assertClose(assert, Number(getIniKey(gfx, 'SHAPE_TIDY')), 0.8, 1e-4, 'GRASS_FX.SHAPE_TIDY');
    assertClose(assert, Number(getIniKey(gfx, 'SHAPE_CUT')), 0.35, 1e-4, 'GRASS_FX.SHAPE_CUT');
    assertClose(assert, Number(getIniKey(cfgA, 'TRIM_PERIOD')), 365, 1e-4, 'CFG_A.TRIM_PERIOD');
    assertClose(assert, Number(getIniKey(cfgA, 'SHAPE_SIZE')), 0.9, 1e-4, 'CFG_A.SHAPE_SIZE');
    assert.deepEqual(core.parseExtConfigIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F10-03',
  tier: 1,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini [RAIN_FX] puddle, soaking, smooth, rough, and lines materials round-trip',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);
    const ini = `[RAIN_FX]
PUDDLES_MATERIALS=mat_asphalt, mat_pit
SOAKING_MATERIALS=mat_asphalt, mat_kerb
SMOOTH_MATERIALS=mat_glass, mat_paint
ROUGH_MATERIALS=mat_grass, mat_sand
LINES_MATERIALS=mat_lines
`;
    const parsed = core.parseExtConfigIni(ini);
    const out = core.serializeExtConfigIni(parsed);
    const rfx = getSection(parseRawIniSections(out), 'RAIN_FX');
    assert.ok(rfx);
    assert.deepEqual(parseCsvList(getIniKey(rfx, 'PUDDLES_MATERIALS')), ['mat_asphalt', 'mat_pit']);
    assert.deepEqual(parseCsvList(getIniKey(rfx, 'SOAKING_MATERIALS')), ['mat_asphalt', 'mat_kerb']);
    assert.deepEqual(parseCsvList(getIniKey(rfx, 'SMOOTH_MATERIALS')), ['mat_glass', 'mat_paint']);
    assert.deepEqual(parseCsvList(getIniKey(rfx, 'ROUGH_MATERIALS')), ['mat_grass', 'mat_sand']);
    assert.deepEqual(parseCsvList(getIniKey(rfx, 'LINES_MATERIALS')), ['mat_lines']);
    assert.deepEqual(core.parseExtConfigIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F10-04',
  tier: 1,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini numbered light, material, shader, and model replacement sections round-trip',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);
    const ini = `[LIGHT_SERIES_0]
MATERIALS=mat_lamp
COLOR=255,210,160,0.05
RANGE=35
SPOT=120

[MATERIAL_ADJUSTMENT_0]
MATERIALS=mat_asphalt
KEY_0=ksDiffuse
VALUE_0=0.45

[SHADER_REPLACEMENT_0]
MATERIALS=mat_glass
SHADER=ksPerPixelReflection

[MODEL_REPLACEMENT_0]
FILE=base_track.kn5
HIDE=OLD_SIGN_0
INSERT=new_signs.kn5
`;
    const parsed = core.parseExtConfigIni(ini);
    const out = core.serializeExtConfigIni(parsed);
    const secs = parseRawIniSections(out);
    assert.equal(getIniKey(getSection(secs, 'LIGHT_SERIES_0'), 'MATERIALS'), 'mat_lamp');
    assertClose(assert, Number(getIniKey(getSection(secs, 'LIGHT_SERIES_0'), 'RANGE')), 35, 1e-4, 'RANGE');
    assert.equal(getIniKey(getSection(secs, 'MATERIAL_ADJUSTMENT_0'), 'KEY_0'), 'ksDiffuse');
    assert.equal(getIniKey(getSection(secs, 'SHADER_REPLACEMENT_0'), 'SHADER'), 'ksPerPixelReflection');
    assert.equal(getIniKey(getSection(secs, 'MODEL_REPLACEMENT_0'), 'FILE'), 'base_track.kn5');
    assert.equal(getIniKey(getSection(secs, 'MODEL_REPLACEMENT_0'), 'HIDE'), 'OLD_SIGN_0');
    assert.equal(getIniKey(getSection(secs, 'MODEL_REPLACEMENT_0'), 'INSERT'), 'new_signs.kn5');
    assert.deepEqual(core.parseExtConfigIni(out), parsed);
  },
});

defineTest({
  id: 'T1-F10-05',
  tier: 1,
  features: [10],
  kind: 'core',
  title: 'CSP ext_config.ini preserves multiple wildcard [...] section headers without collision',
  async fn({ assert, core }) {
    requireCoreExports(core, ['parseExtConfigIni', 'serializeExtConfigIni']);
    const ini = `[LIGHT_SERIES_...]
MATERIALS=mat_lamp_a
RANGE=30

[LIGHT_SERIES_...]
MATERIALS=mat_lamp_b
RANGE=45

[MATERIAL_ADJUSTMENT_...]
MATERIALS=mat_kerb
KEY_0=ksAmbient
VALUE_0=0.4

[SHADER_REPLACEMENT_...]
MATERIALS=mat_wall
SHADER=ksPerPixelNM

[MODEL_REPLACEMENT_...]
FILE=base_track.kn5
INSERT=csp_props.kn5
`;
    const parsed = core.parseExtConfigIni(ini);
    const out = core.serializeExtConfigIni(parsed);
    const secs = parseRawIniSections(out);

    const lights = getSections(secs, 'LIGHT_SERIES_...');
    assert.equal(lights.length, 2, 'Both wildcard [LIGHT_SERIES_...] sections must survive without collision');
    const lightMats = lights.map((s) => getIniKey(s, 'MATERIALS')).sort();
    assert.deepEqual(lightMats, ['mat_lamp_a', 'mat_lamp_b']);

    assert.ok(getSection(secs, 'MATERIAL_ADJUSTMENT_...') != null);
    assert.ok(getSection(secs, 'SHADER_REPLACEMENT_...') != null);
    assert.ok(getSection(secs, 'MODEL_REPLACEMENT_...') != null);
    assert.deepEqual(core.parseExtConfigIni(out), parsed);
  },
});

/* ============================================================================
 * Feature 13 — Content Manager .zip & Track Folder Bundle I/O (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F13-01',
  tier: 1,
  features: [13],
  kind: 'core',
  title: 'packTrackZip emits valid PKZIP with root folder and unpackTrackZip restores exact bytes',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'packTrackZip', 'unpackTrackZip']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const zip = core.packTrackZip(bundle);
    assert.ok(zip instanceof Uint8Array && zip.byteLength > 64);
    assert.deepEqual([...zip.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'PKZIP Local File Header magic required');

    const info = fixtures.inspectZip(zip);
    for (const p of info.paths) {
      assert.ok(p.startsWith(`${bundle.trackId}/`));
      assert.equal(p.startsWith(`${bundle.trackId}/${bundle.trackId}/`), false);
    }

    const restored = core.unpackTrackZip(zip);
    assert.equal(restored.trackId, bundle.trackId);
    assert.equal(restored.files.size, bundle.files.size);
    for (const [k, v] of bundle.files.entries()) {
      assertBytesEqual(assert, restored.files.get(k), v, k);
    }
  },
});

defineTest({
  id: 'T1-F13-02',
  tier: 1,
  features: [13],
  kind: 'core',
  title: 'packTrackZip with includeRootFolder: false emits flat-root ZIP that unpacks cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['packTrackZip', 'unpackTrackZip']);
    const bundle = fixtures.buildValidTrackBundle({ trackId: 'flat_circuit' });
    const zip = core.packTrackZip(bundle, { includeRootFolder: false });

    const info = fixtures.inspectZip(zip);
    for (const p of info.paths) {
      assert.equal(p.startsWith('flat_circuit/'), false, `Flat ZIP must not include root folder prefix: "${p}"`);
    }
    assert.ok(info.entries.has('flat_circuit.kn5'));
    assert.ok(info.entries.has('data/surfaces.ini'));
    assert.ok(info.entries.has('ai/fast_lane.ai'));
    assert.ok(info.entries.has('ui/ui_track.json'));

    const restored = core.unpackTrackZip(zip);
    assert.equal(restored.files.size, bundle.files.size);
    for (const [k, v] of bundle.files.entries()) {
      assertBytesEqual(assert, restored.files.get(k), v, k);
    }
  },
});

defineTest({
  id: 'T1-F13-03',
  tier: 1,
  features: [13],
  kind: 'core',
  title: 'packTrackZip and unpackTrackZip preserve binary KN5/AI/PNG/DDS and UTF-8 configs bit-exact',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['packTrackZip', 'unpackTrackZip']);
    const bundle = fixtures.buildValidTrackBundle({ trackId: 'binary_test', includeCsp: true });
    bundle.files.set(
      'skins/custom.dds',
      fixtures.buildDds({ width: 32, height: 32, format: 'DXT5', mipmaps: true, color: [190, 90, 45, 200] })
    );
    bundle.files.set(
      'ui/banner.png',
      fixtures.buildPng({ width: 64, height: 64, color: [40, 120, 220, 255] })
    );
    const uiObj = JSON.parse(DEC.decode(bundle.files.get('ui/ui_track.json')));
    uiObj.name = 'Autodromo Nazionale — Monza';
    bundle.files.set('ui/ui_track.json', ENC.encode(JSON.stringify(uiObj, null, 2)));

    const zip = core.packTrackZip(bundle);
    fixtures.inspectZip(zip); // Validates all ZIP CRCs & EOCD

    const restored = core.unpackTrackZip(zip);
    assert.equal(restored.files.size, bundle.files.size);
    for (const [k, expected] of bundle.files.entries()) {
      const actual = restored.files.get(k);
      assert.ok(actual instanceof Uint8Array, `Missing entry "${k}"`);
      assert.equal(fixtures.crc32(actual), fixtures.crc32(expected), `CRC32 mismatch for "${k}"`);
      assertBytesEqual(assert, actual, expected, k);
    }
    const restoredUi = JSON.parse(DEC.decode(restored.files.get('ui/ui_track.json')));
    assert.equal(restoredUi.name, 'Autodromo Nazionale — Monza');
  },
});

defineTest({
  id: 'T1-F13-04',
  tier: 1,
  features: [13],
  kind: 'core',
  title: 'packTrackZip emits strictly POSIX forward-slash entry paths without leading slashes or dot prefixes',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['packTrackZip', 'unpackTrackZip']);
    const bundle = fixtures.buildValidTrackBundle({ trackId: 'posix_circuit', includeCsp: true });
    const zip = core.packTrackZip(bundle);
    const info = fixtures.inspectZip(zip);
    assert.ok(info.paths.length >= bundle.files.size);
    for (const p of info.paths) {
      assert.equal(p.includes('\\'), false, `Backslash in ZIP path: "${p}"`);
      assert.equal(p.startsWith('/'), false, `Leading slash in ZIP path: "${p}"`);
      assert.equal(p.startsWith('./'), false, `Dot-slash prefix in ZIP path: "${p}"`);
      assert.equal(p.includes('..'), false, `Parent traversal in ZIP path: "${p}"`);
      assert.equal(p.includes('//'), false, `Double slash in ZIP path: "${p}"`);
      assert.ok(p.startsWith('posix_circuit/'), `Missing trackId root prefix: "${p}"`);
    }

    const restored = core.unpackTrackZip(zip);
    assert.equal(restored.trackId, 'posix_circuit');
    assert.equal(restored.files.size, bundle.files.size);
  },
});

defineTest({
  id: 'T1-F13-05',
  tier: 1,
  features: [13],
  kind: 'core',
  title: 'unpackTrackZip strips Content Manager content/tracks/<track_id>/ install prefix cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['unpackTrackZip', 'validateTrackBundle']);
    const cmZip = fixtures.buildValidTrackZip({
      trackId: 'monza_mod',
      contentTracksPrefix: true,
      includeCsp: true,
    });
    const rawInfo = fixtures.inspectZip(cmZip);
    assert.ok(rawInfo.paths.every((p) => p.startsWith('content/tracks/monza_mod/')));

    const bundle = core.unpackTrackZip(cmZip);
    assert.equal(bundle.trackId, 'monza_mod');
    for (const key of bundle.files.keys()) {
      assert.equal(key.startsWith('content/'), false, `Unstripped content/ prefix in "${key}"`);
      assert.equal(key.startsWith('monza_mod/'), false, `Unstripped monza_mod/ prefix in "${key}"`);
    }
    for (const required of [
      'monza_mod.kn5',
      'data/surfaces.ini',
      'ai/fast_lane.ai',
      'ui/ui_track.json',
      'map.png',
      'extension/ext_config.ini',
    ]) {
      assert.ok(bundle.files.has(required), `Missing expected entry "${required}" after unpackTrackZip`);
    }

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Unpacked CM track validation failed: ${JSON.stringify(report.errors)}`);
  },
});
