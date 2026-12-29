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

function issueText(issue) {
  return `${issue?.code ?? ''} ${issue?.message ?? ''} ${issue?.path ?? ''}`;
}

function findIssues(report, regex, severity) {
  const list =
    severity === 'error'
      ? (report?.errors ?? [])
      : severity === 'warning'
        ? (report?.warnings ?? [])
        : allIssues(report);
  return list.filter((i) => regex.test(issueText(i)));
}

function getSceneRoot(scene) {
  const root = scene?.rootNode ?? scene?.root;
  if (!root) {
    throw new Error('Parsed Kn5Scene has neither rootNode nor root');
  }
  return root;
}

function walkKn5Nodes(scene) {
  const out = [];
  const stack = [getSceneRoot(scene)];
  while (stack.length > 0) {
    const n = stack.pop();
    out.push(n);
    if (Array.isArray(n.children)) {
      for (let i = n.children.length - 1; i >= 0; i--) {
        stack.push(n.children[i]);
      }
    }
  }
  return out;
}

function removeNodesMatching(root, predicate) {
  let removed = 0;
  function prune(node) {
    if (!Array.isArray(node.children)) return;
    const next = [];
    for (const child of node.children) {
      if (predicate(child)) {
        removed += 1;
      } else {
        prune(child);
        next.push(child);
      }
    }
    node.children = next;
  }
  prune(root);
  return removed;
}

function getDummyMatrix(node) {
  const mat = node?.transform ?? node?.matrix;
  if (!mat || mat.length < 16) {
    throw new Error(`Dummy node "${node?.name}" does not expose a 16-element transform/matrix`);
  }
  return mat;
}

function setDummyMatrix(node, values16) {
  if ('transform' in node && node.transform) {
    if (ArrayBuffer.isView(node.transform)) {
      node.transform.set(values16);
    } else {
      node.transform = [...values16];
    }
  } else if ('matrix' in node && node.matrix) {
    if (ArrayBuffer.isView(node.matrix)) {
      node.matrix.set(values16);
    } else {
      node.matrix = [...values16];
    }
  } else {
    throw new Error(`Dummy node "${node?.name}" has neither transform nor matrix`);
  }
}

function cloneDummyFromTemplate(templateDummy, name, pos) {
  const copy = {
    ...templateDummy,
    name,
    children: [],
  };
  if ('transform' in templateDummy && templateDummy.transform) {
    const mat = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      pos[0], pos[1], pos[2], 1,
    ];
    copy.transform = ArrayBuffer.isView(templateDummy.transform)
      ? new Float32Array(mat)
      : mat;
  } else if ('matrix' in templateDummy && templateDummy.matrix) {
    const mat = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      pos[0], pos[1], pos[2], 1,
    ];
    copy.matrix = ArrayBuffer.isView(templateDummy.matrix)
      ? new Float32Array(mat)
      : mat;
  }
  return copy;
}

function mutateBundleKn5(assert, core, bundle, mutatorFn) {
  const kn5Key = `${bundle.trackId}.kn5`;
  const raw = bundle.files.get(kn5Key);
  assert.ok(raw instanceof Uint8Array, `Bundle missing primary KN5 "${kn5Key}"`);
  const parsed = core.parseKn5(raw);
  assert.equal(parsed.ok, true, `Failed to parse "${kn5Key}": ${parsed.error}`);
  mutatorFn(parsed.scene);
  const rewritten = core.writeKn5(parsed.scene);
  bundle.files.set(kn5Key, rewritten);
  return rewritten;
}

function getSurfaceField(surface, candidates) {
  for (const k of candidates) {
    if (surface && k in surface && surface[k] !== undefined) return surface[k];
  }
  return undefined;
}

/* ============================================================================
 * Feature F06 — Metric Right-Handed Y-Up Space & Physics Naming (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F06-01',
  tier: 2,
  features: [6],
  kind: 'core',
  title: '[EDGE-05] Inactive physics collider 1ROAD (active=0) fails compliance validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('INACTIVE_COLLIDER');
    const kn5Info = fixtures.inspectKn5Binary(bundle.files.get(`${bundle.trackId}.kn5`));
    assert.equal(kn5Info.valid, true);
    const road = kn5Info.nodes.find((n) => n.name === '1ROAD');
    assert.ok(road, 'Fixture must contain 1ROAD node');
    assert.equal(road.active, 0, 'Fixture 1ROAD must have active=0');

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false, 'active=0 1ROAD must fail compliance validation');
    assert.ok(report.errors.length >= 1, 'Expected at least 1 validation error for active=0 1ROAD');

    const matches = findIssues(report, /active|inactive|collider|1road|physics/i, 'error');
    assert.ok(
      matches.length >= 1,
      `Expected error specifically referencing inactive collider / 1ROAD; got: ${JSON.stringify(report.errors)}`
    );

    assert.ok(
      typeof matches[0].autoFixId === 'string' && matches[0].autoFixId.length > 0,
      `Inactive collider error must provide autoFixId; got: ${JSON.stringify(matches[0])}`
    );
    const fixed = core.applyValidationAutoFix(bundle, matches[0].autoFixId);
    const after = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(
      findIssues(after, /active|inactive|collider/i, 'error').length,
      0,
      `Inactive collider error persisted after auto-fix: ${JSON.stringify(after.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F06-02',
  tier: 2,
  features: [6],
  kind: 'core',
  title: '[EDGE-05] Road mesh named 0ROAD or ROAD_01 (missing 1..9 digit) fails validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundleZero = fixtures.buildInvalidTrackBundle('LEADING_ZERO_PHYSICS');
    const bundleNoDigit = fixtures.buildValidTrackBundle({ kn5Opts: { noDigitRoad: true } });

    for (const [label, bundle] of [
      ['0ROAD', bundleZero],
      ['ROAD_01', bundleNoDigit],
    ]) {
      const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
      assert.equal(report.valid, false, `${label}: expected valid=false`);
      assert.ok(report.errors.length >= 1, `${label}: expected >= 1 error`);
      assert.ok(
        findIssues(report, /0road|road_01|road|physics|prefix|digit|collid/i, 'error').length >= 1,
        `${label}: expected physics road naming error; got: ${JSON.stringify(report.errors)}`
      );
    }

    // Control check: valid bundle with active 1ROAD passes without road-prefix errors
    const control = fixtures.buildValidTrackBundle();
    const controlReport = core.validateTrackBundle(control, { target: 'vanilla' });
    assert.equal(
      findIssues(controlReport, /0road|road_01|prefix|digit|missing.*road/i, 'error').length,
      0,
      `Control valid bundle must have 0 road-prefix errors: ${JSON.stringify(controlReport.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F06-03',
  tier: 2,
  features: [6],
  kind: 'core',
  title: '[EDGE-06] Double-sided coincident-triangle 1WALL collider flagged as sticky wall hazard',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('DOUBLE_SIDED_WALL');
    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });

    const wallIssues = findIssues(report, /wall|double[-_\s]?sided|sticky|coincident|oppos|1wall/i);
    assert.ok(
      wallIssues.length >= 1,
      `Expected validator error or warning flagging double-sided sticky 1WALL; got: ${JSON.stringify(allIssues(report))}`
    );
    for (const issue of wallIssues) {
      assert.ok(issue.severity === 'error' || issue.severity === 'warning');
      assert.ok(typeof issue.message === 'string' && issue.message.trim().length > 0);
    }
  },
});

defineTest({
  id: 'T2-F06-04',
  tier: 2,
  features: [6],
  kind: 'core',
  title: '[EDGE-19] Low-poly coarse 1ROAD physics mesh (20 m triangles) triggers staircase warning',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('LOW_POLY_PHYSICS_ROAD');
    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });

    const lowPolyIssues = findIssues(
      report,
      /staircase|low[-_\s]?poly|coarse|subdiv|triangle|segment|edge|length|1road|physics/i
    );
    assert.ok(
      lowPolyIssues.length >= 1,
      `Expected warning or error for coarse 20 m 1ROAD physics triangles; got: ${JSON.stringify(allIssues(report))}`
    );

    // Control check: dense ~1.57 m ring segments do NOT trigger staircase issue
    const validReport = core.validateTrackBundle(fixtures.buildValidTrackBundle(), { target: 'vanilla' });
    assert.equal(
      findIssues(validReport, /staircase|low[-_\s]?poly|coarse/i).length,
      0,
      `Valid dense road should not trigger coarse-road warning: ${JSON.stringify(allIssues(validReport))}`
    );
  },
});

defineTest({
  id: 'T2-F06-05',
  tier: 2,
  features: [6],
  kind: 'core',
  title: '[EDGE-19] Non-unit 100x transform scale on ROOT and AC_PIT_0 dummy fails validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({ kn5Opts: { scale100x: true } });
    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });

    const scaleIssues = findIssues(
      report,
      /scale|100|matrix|transform|unit|metric|identity|non[-_\s]?unit/i
    );
    assert.ok(
      scaleIssues.length >= 1,
      `Expected error or warning flagging 100x non-unit transform scale; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(report.errors.length + report.warnings.length >= 1);
  },
});

/* ============================================================================
 * Feature F07 — AC Spawn, Timing & Special Empties (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F07-01',
  tier: 2,
  features: [7],
  kind: 'core',
  title: '[EDGE-11] Removing AC_PIT_0 from track KN5 fails validation cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5', 'validateTrackBundle']);

    // Sub-check A: remove only AC_PIT_0
    const bundleA = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, bundleA, (scene) => {
      const removed = removeNodesMatching(getSceneRoot(scene), (n) => n.name === 'AC_PIT_0');
      assert.equal(removed, 1, 'Expected to remove AC_PIT_0');
    });
    const reportA = core.validateTrackBundle(bundleA, { target: 'vanilla' });
    assert.equal(reportA.valid, false, 'Missing AC_PIT_0 must fail validation');
    assert.ok(reportA.errors.length >= 1);
    assert.ok(
      findIssues(reportA, /ac_pit|pit_0|pitbox|pit\s*spawn|missing\s*pit/i, 'error').length >= 1,
      `Expected AC_PIT_0 error; got: ${JSON.stringify(reportA.errors)}`
    );

    // Sub-check B: remove ALL AC_PIT_* nodes
    const bundleB = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, bundleB, (scene) => {
      const removed = removeNodesMatching(getSceneRoot(scene), (n) => /^AC_PIT_\d+$/.test(n.name));
      assert.ok(removed >= 1, 'Expected to remove AC_PIT_* nodes');
    });
    const reportB = core.validateTrackBundle(bundleB, { target: 'vanilla' });
    assert.equal(reportB.valid, false, 'Removing all AC_PIT_* nodes must fail validation');
    assert.ok(
      findIssues(reportB, /ac_pit|pit_0|pitbox|pit\s*spawn|missing\s*pit/i, 'error').length >= 1
    );
  },
});

defineTest({
  id: 'T2-F07-02',
  tier: 2,
  features: [7],
  kind: 'core',
  title: 'Missing AC_START_0 standing grid spawn on race circuit fails validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5', 'validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, bundle, (scene) => {
      const removed = removeNodesMatching(getSceneRoot(scene), (n) => /^AC_START_\d+$/.test(n.name));
      assert.ok(removed >= 1, 'Expected to remove AC_START_* nodes');
    });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const startIssues = findIssues(report, /ac_start|start_0|grid|standing|spawn/i);
    assert.ok(
      startIssues.length >= 1,
      `Expected error or warning flagging missing AC_START_0; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(report.valid === false || report.warnings.length >= 1);
  },
});

defineTest({
  id: 'T2-F07-03',
  tier: 2,
  features: [7],
  kind: 'core',
  title: 'Unpaired AC_TIME_0_L without AC_TIME_0_R fails start/finish gate validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5', 'validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, bundle, (scene) => {
      const removed = removeNodesMatching(getSceneRoot(scene), (n) => n.name === 'AC_TIME_0_R');
      assert.equal(removed, 1, 'Expected to remove AC_TIME_0_R');
    });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false, 'Unpaired AC_TIME_0_L without AC_TIME_0_R must fail validation');
    assert.ok(
      findIssues(report, /ac_time_0|time_0|timing|gate|start\/?finish|pair/i, 'error').length >= 1,
      `Expected AC_TIME_0 pair error; got: ${JSON.stringify(report.errors)}`
    );
  },
});

defineTest({
  id: 'T2-F07-04',
  tier: 2,
  features: [7],
  kind: 'core',
  title: 'Excess intermediate sector gate AC_TIME_3_L/R triggers AC1 sector-limit warning',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5', 'validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, bundle, (scene) => {
      const root = getSceneRoot(scene);
      const template = walkKn5Nodes(scene).find((n) => n.name === 'AC_TIME_0_L');
      assert.ok(template, 'Expected AC_TIME_0_L template dummy in fixture');
      root.children.push(
        cloneDummyFromTemplate(template, 'AC_TIME_1_L', [6, 0.5, 40]),
        cloneDummyFromTemplate(template, 'AC_TIME_1_R', [-6, 0.5, 40]),
        cloneDummyFromTemplate(template, 'AC_TIME_2_L', [-80, 0.5, 86]),
        cloneDummyFromTemplate(template, 'AC_TIME_2_R', [-80, 0.5, 74]),
        cloneDummyFromTemplate(template, 'AC_TIME_3_L', [6, 0.5, -10]),
        cloneDummyFromTemplate(template, 'AC_TIME_3_R', [-6, 0.5, -10])
      );
    });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const sectorIssues = findIssues(report, /ac_time_3|time_3|sector|intermediate|timing|gate/i);
    assert.ok(
      sectorIssues.length >= 1,
      `Expected warning/error that AC_TIME_3 exceeds AC1 3-sector limit; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F07-05',
  tier: 2,
  features: [7],
  kind: 'core',
  title: 'Inverted upside-down or subterranean (-50 m) AC_PIT_0 dummy triggers validation issue',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5', 'validateTrackBundle']);

    // Case A: Upside-down AC_PIT_0 (180° X rotation: up.y = -1)
    const invertedBundle = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, invertedBundle, (scene) => {
      const pit0 = walkKn5Nodes(scene).find((n) => n.name === 'AC_PIT_0');
      assert.ok(pit0, 'Expected AC_PIT_0');
      const m = getDummyMatrix(pit0);
      setDummyMatrix(pit0, [
        1, 0, 0, 0,
        0, -1, 0, 0,
        0, 0, -1, 0,
        m[12], m[13], m[14], 1,
      ]);
    });
    const reportInverted = core.validateTrackBundle(invertedBundle, { target: 'vanilla' });
    assert.ok(
      findIssues(reportInverted, /ac_pit|invert|upside|up\.y|normal\.y|orient|flip|spawn/i).length >= 1,
      `Expected warning/error for upside-down AC_PIT_0; got: ${JSON.stringify(allIssues(reportInverted))}`
    );

    // Case B: Subterranean AC_PIT_0 at y = -50.0 m
    const belowBundle = fixtures.buildValidTrackBundle();
    mutateBundleKn5(assert, core, belowBundle, (scene) => {
      const pit0 = walkKn5Nodes(scene).find((n) => n.name === 'AC_PIT_0');
      assert.ok(pit0, 'Expected AC_PIT_0');
      const m = Array.from(getDummyMatrix(pit0));
      m[13] = -50.0;
      setDummyMatrix(pit0, m);
    });
    const reportBelow = core.validateTrackBundle(belowBundle, { target: 'vanilla' });
    assert.ok(
      findIssues(reportBelow, /ac_pit|below|surface|ground|height|elev|off[-_\s]?surface|spawn|bound|pit/i).length >= 1,
      `Expected warning/error for AC_PIT_0 50 m below road; got: ${JSON.stringify(allIssues(reportBelow))}`
    );
  },
});

/* ============================================================================
 * Feature F08 — Binary .ai v7 (fast_lane.ai, pit_lane.ai, ideal_line.ai) (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F08-01',
  tier: 2,
  features: [8],
  kind: 'core',
  title: '[EDGE-12] fast_lane.ai Point 0 shifted 40 m from AC_TIME_0 midpoint is flagged',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseAiSpline', 'validateTrackBundle']);

    // Case A: Fixture AI_POINT0_DESYNC (+50 m shift)
    const bundleA = fixtures.buildInvalidTrackBundle('AI_POINT0_DESYNC');
    const parsedA = core.parseAiSpline(bundleA.files.get('ai/fast_lane.ai'));
    assert.ok(parsedA && Array.isArray(parsedA.idealPoints) && parsedA.idealPoints.length >= 10);
    const reportA = core.validateTrackBundle(bundleA, { target: 'vanilla' });
    assert.ok(
      findIssues(reportA, /point\s*0|point0|desync|ac_time_0|start\/?finish|fast_lane|\bai\b|ai.?spline/i).length >= 1,
      `Expected Point-0 desync issue (Case A); got: ${JSON.stringify(allIssues(reportA))}`
    );

    // Case B: Only Point 0 shifted +40 m in X
    const bundleB = fixtures.buildValidTrackBundle();
    const shiftedAi = fixtures.buildAiSpline({
      version: 7,
      pointCount: 320,
      radiusMeters: 80,
      closed: true,
      sideLeft: 5.5,
      sideRight: 5.5,
      point0Offset: [40, 0, 0],
    });
    assert.ok(core.parseAiSpline(shiftedAi));
    bundleB.files.set('ai/fast_lane.ai', shiftedAi);
    const reportB = core.validateTrackBundle(bundleB, { target: 'vanilla' });
    assert.ok(
      findIssues(reportB, /point\s*0|point0|desync|ac_time_0|start\/?finish|fast_lane|\bai\b|ai.?spline/i).length >= 1,
      `Expected Point-0 desync issue (Case B); got: ${JSON.stringify(allIssues(reportB))}`
    );

    // Control check: aligned Point 0 has zero desync issues
    const validReport = core.validateTrackBundle(fixtures.buildValidTrackBundle(), { target: 'vanilla' });
    assert.equal(
      findIssues(validReport, /point\s*0|point0|desync/i).length,
      0,
      `Valid bundle should have 0 Point-0 desync issues: ${JSON.stringify(allIssues(validReport))}`
    );
  },
});

defineTest({
  id: 'T2-F08-02',
  tier: 2,
  features: [8],
  kind: 'core',
  title: '[EDGE-13] fast_lane.ai narrow borders (sideLeft/sideRight < 1.5 m) flagged & auto-fixed',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseAiSpline', 'validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('AI_NARROW_BORDERS');
    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });

    const borderIssue = findIssues(report, /border|sideleft|sideright|narrow|\bai\b|ai.?spline|fast_lane/i)[0];
    assert.ok(
      borderIssue,
      `Expected validator issue for AI borders < 1.5 m; got: ${JSON.stringify(allIssues(report))}`
    );

    assert.ok(
      typeof borderIssue.autoFixId === 'string' && borderIssue.autoFixId.length > 0,
      `AI narrow borders issue must provide autoFixId; got: ${JSON.stringify(borderIssue)}`
    );
    const fixed = core.applyValidationAutoFix(bundle, borderIssue.autoFixId);
    const fixedAiBytes = fixed.files.get('ai/fast_lane.ai');
    assert.ok(fixedAiBytes instanceof Uint8Array);

    const inspected = fixtures.inspectAiSplineBinary(fixedAiBytes);
    assert.equal(inspected.valid, true, `Auto-fixed fast_lane.ai binary invalid: ${inspected.error}`);
    assert.ok(
      inspected.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M - 1e-4,
      `Auto-fixed minSideLeft=${inspected.minSideLeft} < ${AC_LIMITS.MIN_AI_BORDER_M}`
    );
    assert.ok(
      inspected.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M - 1e-4,
      `Auto-fixed minSideRight=${inspected.minSideRight} < ${AC_LIMITS.MIN_AI_BORDER_M}`
    );

    const reparsed = core.parseAiSpline(fixedAiBytes);
    assert.ok(Array.isArray(reparsed.detailPoints) && reparsed.detailPoints.length > 0);
    for (const pt of reparsed.detailPoints) {
      assert.ok(pt.sideLeft >= AC_LIMITS.MIN_AI_BORDER_M - 1e-4);
      assert.ok(pt.sideRight >= AC_LIMITS.MIN_AI_BORDER_M - 1e-4);
    }

    const after = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(
      findIssues(after, /border|sideleft|sideright|narrow/i).length,
      0,
      `Narrow border issue persisted after auto-fix: ${JSON.stringify(allIssues(after))}`
    );
  },
});

defineTest({
  id: 'T2-F08-03',
  tier: 2,
  features: [8],
  kind: 'core',
  title: '[EDGE-14] fast_lane.ai exceeding 15,000 points (16,000 pts) triggers AI size issue',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('AI_TOO_MANY_POINTS');
    const inspected = fixtures.inspectAiSplineBinary(bundle.files.get('ai/fast_lane.ai'));
    assert.equal(inspected.valid, true);
    assert.equal(inspected.detailCount, 16_000);
    assert.equal(inspected.extraCountMatches, true);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const sizeIssues = findIssues(
      report,
      /15000|15,000|10000|too\s*many|excess|point\s*count|length|size|fast_lane|\bai\b|ai.?spline/i
    );
    assert.ok(
      sizeIssues.length >= 1,
      `Expected error or warning for fast_lane.ai with 16,000 points; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F08-04',
  tier: 2,
  features: [8],
  kind: 'core',
  title: '[EDGE-14] Corrupted or omitted int32 extraCount in binary .ai v7 is rejected cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseAiSpline']);

    const badExtra = fixtures.buildAiSpline({ version: 7, pointCount: 32, wrongExtraCount: 999 });
    const omittedExtra = fixtures.buildAiSpline({ version: 7, pointCount: 32, omitExtraCount: true });

    assert.throws(
      () => core.parseAiSpline(badExtra),
      (err) =>
        err instanceof Error &&
        /extra|count|trunc|length|size|mismatch|invalid|corrupt/i.test(err.message),
      'parseAiSpline must throw descriptive Error when extraCount !== detailCount'
    );

    assert.throws(
      () => core.parseAiSpline(omittedExtra),
      (err) =>
        err instanceof Error &&
        /extra|count|trunc|length|size|mismatch|invalid|corrupt/i.test(err.message),
      'parseAiSpline must throw descriptive Error when 4-byte extraCount prefix is omitted'
    );

    // Control check: valid 32-point v7 AI spline parses cleanly
    const valid = core.parseAiSpline(fixtures.buildAiSpline({ version: 7, pointCount: 32 }));
    assert.equal(valid.idealPoints.length, 32);
    assert.equal(valid.detailPoints.length, 32);
  },
});

defineTest({
  id: 'T2-F08-05',
  tier: 2,
  features: [8],
  kind: 'core',
  title: 'Malformed .ai binaries (version=6, truncated payload, detailCount=0, empty) throw cleanly',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseAiSpline']);

    const wrongVersion = fixtures.buildAiSpline({ version: 6, pointCount: 16 });
    const truncated = fixtures.buildAiSpline({ version: 7, pointCount: 32, truncateBytes: 120 });

    const zeroCount = new Uint8Array(20);
    const dv = new DataView(zeroCount.buffer);
    dv.setInt32(0, 7, true); // version
    dv.setInt32(4, 0, true); // detailCount=0
    dv.setInt32(8, 0, true); // lapTime
    dv.setInt32(12, 0, true); // sampleCount
    dv.setInt32(16, 0, true); // extraCount=0

    const tooShort = new Uint8Array(8);

    for (const [label, buf] of [
      ['version=6', wrongVersion],
      ['truncated-120B', truncated],
      ['detailCount=0', zeroCount],
      ['too-short-8B', tooShort],
    ]) {
      assert.throws(
        () => core.parseAiSpline(buf),
        (err) => err instanceof Error && err.message.trim().length > 0,
        `${label}: parseAiSpline must throw Error with non-empty message`
      );
    }
  },
});

defineTest({
  id: 'T2-F08-06',
  tier: 2,
  features: [8],
  kind: 'core',
  title: '[EDGE-14] Stale template fast_lane.ai shifted 5,000 m outside KN5 bounds is flagged',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle();
    const staleAi = fixtures.buildAiSpline({
      version: 7,
      pointCount: 120,
      radiusMeters: 80,
      closed: true,
      sideLeft: 5.5,
      sideRight: 5.5,
      startOffset: [5000, 0, 5000],
    });
    bundle.files.set('ai/fast_lane.ai', staleAi);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const staleIssues = findIssues(
      report,
      /stale|bound|outside|mismatch|distance|desync|point\s*0|fast_lane|\bai\b|ai.?spline/i
    );
    assert.ok(
      staleIssues.length >= 1,
      `Expected validator issue flagging AI spline 5,000 m outside KN5 road bounds; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

/* ============================================================================
 * Feature F12 — AC Compliance Validator & Auto-Fix Engine (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F12-01',
  tier: 2,
  features: [12, 3, 16],
  kind: 'core',
  title: '[EDGE-01][EDGE-02] Raw KN5 with >65,535 vertices and 1200 m bounding radius reports both issues',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({
      kn5Opts: { over65kVerts: true, boundingRadiusOverride: 1200.0 },
    });
    const kn5Info = fixtures.inspectKn5Binary(bundle.files.get(`${bundle.trackId}.kn5`));
    assert.equal(kn5Info.valid, true);
    const road = kn5Info.nodes.find((n) => n.name === '1ROAD');
    const visRoad = kn5Info.nodes.find((n) => n.name === 'VIS_ROAD');
    assert.equal(road.vertexCount, 70_000);
    assert.equal(visRoad.boundingSphereRadius, 1200);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false);

    const vertIssues = findIssues(report, /65535|65,535|vertex|vertices|uint16|split/i);
    const radiusIssues = findIssues(report, /800|radius|bounding|sphere|frustum|cull/i);
    assert.ok(
      vertIssues.length >= 1,
      `Expected issue flagging >65,535 vertices; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(
      radiusIssues.length >= 1,
      `Expected issue flagging boundingSphereRadius > 800 m; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F12-02',
  tier: 2,
  features: [12, 3],
  kind: 'core',
  title: '[EDGE-03][EDGE-04] Raw KN5 with zero-length normal and duplicate node names reports both issues in one pass',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildValidTrackBundle({
      kn5Opts: { zeroNormal: true, duplicateNodeNames: true },
    });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false);

    const normalIssues = findIssues(report, /normal|zero[-_\s]?length|degenerate/i);
    const dupIssues = findIssues(report, /duplicate|unique|node\s*name/i);
    assert.ok(
      normalIssues.length >= 1,
      `Expected issue flagging zero-length normal; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(
      dupIssues.length >= 1,
      `Expected issue flagging duplicate node names; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(
      new Set([...normalIssues, ...dupIssues]).size >= 2,
      'Expected distinct issue objects for zero-length normal and duplicate node names'
    );
  },
});

defineTest({
  id: 'T2-F12-03',
  tier: 2,
  features: [12, 1, 6],
  kind: 'core',
  title: '[EDGE-05][EDGE-16] Invalid trackId + inactive 1ROAD both reported; unknown autoFixId handled safely',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('INACTIVE_COLLIDER', { trackId: 'BadTrack!' });

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false);
    assert.ok(
      findIssues(report, /track.?id|lowercase|ascii|invalid.*id|naming/i, 'error').length >= 1,
      `Expected trackId error; got: ${JSON.stringify(report.errors)}`
    );
    assert.ok(
      findIssues(report, /active|inactive|collider|1road/i, 'error').length >= 1,
      `Expected inactive collider error; got: ${JSON.stringify(report.errors)}`
    );

    const snapSize = bundle.files.size;
    const snapId = bundle.trackId;
    let threw = false;
    let caughtErr = null;
    let returned = null;
    try {
      returned = core.applyValidationAutoFix(bundle, '__nonexistent_fix_id_9999__');
    } catch (err) {
      threw = true;
      caughtErr = err;
    }

    if (threw) {
      assert.ok(
        caughtErr instanceof Error && caughtErr.message.trim().length > 0,
        'Unknown fixId rejection must be a descriptive Error'
      );
    } else {
      assert.ok(returned && typeof returned === 'object', 'Returned value must be a TrackBundle');
      assert.ok(returned.files instanceof Map, 'Returned TrackBundle must keep files Map');
      assert.equal(returned.files.size, snapSize, 'Unknown fixId must not drop files');
      assert.equal(returned.trackId, snapId, 'Unknown fixId must not corrupt trackId');
    }
  },
});

defineTest({
  id: 'T2-F12-04',
  tier: 2,
  features: [12, 9],
  kind: 'core',
  title: '[EDGE-09][EDGE-10] Sequential auto-fixes for BLACK_FLAG_TIME=0 and PIT-before-ROAD are idempotent and reach valid=true',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseSurfacesIni', 'validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildValidTrackBundle();
    const brokenSurfaces = [
      '[SURFACE_0]',
      'KEY=PIT',
      'FRICTION=0.96',
      'DAMPING=0',
      'WAV=',
      'WAV_PITCH=0',
      'FF_EFFECT=NULL',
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
      'FF_EFFECT=NULL',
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
      'DAMPING=0.2',
      'WAV=grass.wav',
      'WAV_PITCH=0',
      'FF_EFFECT=NULL',
      'DIRT_ADDITIVE=0.5',
      'IS_VALID_TRACK=0',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0.03',
      'SIN_LENGTH=1.5',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0.2',
      'VIBRATION_LENGTH=1.0',
      '',
      '[SURFACE_3]',
      'KEY=SAND',
      'FRICTION=0.55',
      'DAMPING=0.35',
      'WAV=gravel.wav',
      'WAV_PITCH=0',
      'FF_EFFECT=NULL',
      'DIRT_ADDITIVE=0.8',
      'IS_VALID_TRACK=0',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0.04',
      'SIN_LENGTH=1.2',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0.3',
      'VIBRATION_LENGTH=0.8',
      '',
    ].join('\n');
    bundle.files.set('data/surfaces.ini', ENC.encode(brokenSurfaces));

    const r0 = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const bfIssues = findIssues(r0, /black_flag|cut|off.?track|grass|sand/i);
    const orderIssues = findIssues(r0, /pit.*road|order|priority|overlap|surface/i);
    assert.ok(bfIssues.length >= 1, `Expected BLACK_FLAG_TIME=0 issue; got: ${JSON.stringify(allIssues(r0))}`);
    assert.ok(orderIssues.length >= 1, `Expected PIT-before-ROAD issue; got: ${JSON.stringify(allIssues(r0))}`);

    const initialFixable = allIssues(r0).filter((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    assert.ok(initialFixable.length >= 1, 'Expected at least 1 autoFixId on surface defects');

    let current = bundle;
    let lastFixId = null;
    for (let step = 0; step < 10; step++) {
      const rep = core.validateTrackBundle(current, { target: 'vanilla' });
      const nextIssue = allIssues(rep).find(
        (i) =>
          typeof i.autoFixId === 'string' &&
          i.autoFixId.length > 0 &&
          /black_flag|cut|off.?track|pit.*road|order|priority|overlap|surface/i.test(issueText(i))
      );
      if (!nextIssue) break;
      lastFixId = nextIssue.autoFixId;
      current = core.applyValidationAutoFix(current, lastFixId);
    }

    assert.ok(lastFixId, 'Expected at least one surface auto-fix to execute');
    const parsedSurfaces = core.parseSurfacesIni(DEC.decode(current.files.get('data/surfaces.ini')));
    assert.ok(Array.isArray(parsedSurfaces) && parsedSurfaces.length >= 4);

    const keys = parsedSurfaces.map((s) => String(getSurfaceField(s, ['key', 'KEY', 'name']) ?? '').toUpperCase());
    const idxRoad = keys.indexOf('ROAD');
    const idxPit = keys.indexOf('PIT');
    assert.ok(idxRoad >= 0 && idxPit >= 0, `Expected ROAD and PIT in surfaces: ${keys.join(', ')}`);
    assert.ok(idxPit > idxRoad, `Expected PIT (${idxPit}) defined AFTER ROAD (${idxRoad})`);

    for (const s of parsedSurfaces) {
      const validTrack = getSurfaceField(s, ['isValidTrack', 'IS_VALID_TRACK']);
      const isOffTrack = validTrack === 0 || validTrack === false;
      if (isOffTrack) {
        const bf = Number(getSurfaceField(s, ['blackFlagTime', 'BLACK_FLAG_TIME']));
        assert.ok(
          Number.isFinite(bf) && bf > 0,
          `Off-track surface ${JSON.stringify(s)} must have BLACK_FLAG_TIME > 0 after auto-fix`
        );
      }
    }

    const finalReport = core.validateTrackBundle(current, { target: 'vanilla' });
    assert.equal(finalReport.valid, true, `Final bundle still invalid: ${JSON.stringify(finalReport.errors)}`);
    assert.equal(finalReport.errors.length, 0);

    // Idempotence check: re-applying last fixId keeps bundle valid & surfaces intact
    const idempotent = core.applyValidationAutoFix(current, lastFixId);
    const idempReport = core.validateTrackBundle(idempotent, { target: 'vanilla' });
    assert.equal(idempReport.valid, true, 'Re-applying auto-fix must be idempotent');
    assert.equal(idempReport.errors.length, 0);
  },
});

defineTest({
  id: 'T2-F12-05',
  tier: 2,
  features: [12, 7, 8],
  kind: 'core',
  title: '[EDGE-11][EDGE-12] Concurrent pitboxes overflow and AI Point-0 desync report distinct issues and pitbox auto-fix',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseUiTrackJson', 'validateTrackBundle', 'applyValidationAutoFix']);

    const bundle = fixtures.buildInvalidTrackBundle('AI_POINT0_DESYNC');
    const uiObj = JSON.parse(DEC.decode(bundle.files.get('ui/ui_track.json')));
    uiObj.pitboxes = '24';
    bundle.files.set('ui/ui_track.json', ENC.encode(JSON.stringify(uiObj, null, 2)));

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false);

    const pitIssues = findIssues(report, /pitbox|ac_pit|spawn\s*count|pit/i);
    const p0Issues = findIssues(report, /point\s*0|point0|desync|ac_time_0|fast_lane/i);
    assert.ok(pitIssues.length >= 1, `Expected pitbox overflow issue; got: ${JSON.stringify(allIssues(report))}`);
    assert.ok(p0Issues.length >= 1, `Expected AI Point-0 desync issue; got: ${JSON.stringify(allIssues(report))}`);

    for (const iss of [...pitIssues, ...p0Issues]) {
      assert.ok(typeof iss.code === 'string' && iss.code.trim().length > 0);
      assert.ok(typeof iss.message === 'string' && iss.message.trim().length > 0);
    }
    assert.notEqual(
      pitIssues[0].code,
      p0Issues[0].code,
      'Pitbox overflow and AI Point-0 desync must report distinct issue codes'
    );

    const fixablePit = pitIssues.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    assert.ok(fixablePit, 'Expected autoFixId on pitbox overflow issue');

    const fixed = core.applyValidationAutoFix(bundle, fixablePit.autoFixId);
    const fixedUi = core.parseUiTrackJson(DEC.decode(fixed.files.get('ui/ui_track.json')));
    const pitCount = Number(fixedUi.pitboxes);
    assert.ok(
      Number.isFinite(pitCount) && pitCount >= 1 && pitCount <= 4,
      `Auto-fixed ui_track.json pitboxes must be in [1..4], got ${fixedUi.pitboxes}`
    );
  },
});

defineTest({
  id: 'T2-F12-06',
  tier: 2,
  features: [12, 8],
  kind: 'core',
  title: '[EDGE-13][EDGE-14][EDGE-19] Narrow AI borders, >15,000 AI points, and camera_facing.ini Dummy target all reported in vanilla target',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('CAMERA_FACING_DUMMY');
    const badAi = fixtures.buildAiSpline({
      version: 7,
      pointCount: 16_000,
      radiusMeters: 80,
      closed: true,
      sideLeft: 0.5,
      sideRight: 0.8,
    });
    bundle.files.set('ai/fast_lane.ai', badAi);

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, false);

    assert.ok(
      findIssues(report, /border|sideleft|sideright|narrow/i).length >= 1,
      `Expected narrow AI borders issue; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(
      findIssues(report, /15000|15,000|10000|too\s*many|excess|point\s*count|size/i).length >= 1,
      `Expected >15,000 AI points issue; got: ${JSON.stringify(allIssues(report))}`
    );
    assert.ok(
      findIssues(report, /camera_facing|dummy|ac_pit_0|surface.*mesh/i).length >= 1,
      `Expected camera_facing.ini Dummy-target issue; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});
