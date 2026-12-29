import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  COVERAGE_MINIMUMS,
  E2E_ROOT,
  FEATURE_BY_ID,
  FEATURES,
  TEST_ID_PATTERNS,
  VALID_KINDS,
  VALID_TIERS,
} from './constants.mjs';

const registry = new Map();
let currentLoadingFile = null;
let importCounter = 0;

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compiles a --filter pattern (plain substring or /regex/flags) into a predicate on TestSpec.
 */
export function compileFilterMatcher(filter) {
  if (filter == null || filter === '') {
    return () => true;
  }
  if (typeof filter !== 'string') {
    throw new TypeError(`Invalid filter: expected string, received ${typeof filter}`);
  }

  const regexLiteral = /^\/(.+)\/([gimsuyv]*)$/.exec(filter);
  if (regexLiteral) {
    let re;
    try {
      // Strip stateful global/sticky flags so repeated .test() calls remain deterministic.
      const flags = regexLiteral[2].replace(/[gy]/g, '');
      re = new RegExp(regexLiteral[1], flags);
    } catch (err) {
      throw new Error(`Invalid --filter regex "${filter}": ${err.message}`);
    }
    return (test) => {
      const featureTags = test.features.map((f) => `F${String(f).padStart(2, '0')}`).join(' ');
      const featureSlugs = test.features.map((f) => FEATURE_BY_ID.get(f)?.slug ?? '').join(' ');
      return (
        re.test(test.id) ||
        re.test(test.title) ||
        re.test(featureTags) ||
        re.test(featureSlugs)
      );
    };
  }

  const needle = filter.toLowerCase();
  return (test) => {
    if (test.id.toLowerCase().includes(needle)) return true;
    if (test.title.toLowerCase().includes(needle)) return true;
    const featureTags = test.features.map((f) => `f${String(f).padStart(2, '0')}`).join(' ');
    if (featureTags.includes(needle)) return true;
    const featureSlugs = test.features.map((f) => FEATURE_BY_ID.get(f)?.slug ?? '').join(' ');
    return featureSlugs.includes(needle);
  };
}

/**
 * Registers a single opaque-box E2E test synchronously at module top level.
 * Throws immediately on invalid metadata or duplicate test ID.
 */
export function defineTest(spec) {
  if (typeof spec !== 'object' || spec === null) {
    throw new Error('defineTest(spec) requires a non-null specification object');
  }

  const { id, tier, features, kind, title, timeoutMs, fn } = spec;

  if (!Number.isInteger(tier) || !VALID_TIERS.includes(tier)) {
    throw new Error(`Invalid test tier "${String(tier)}" for test "${String(id)}": must be integer in 1..5`);
  }

  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`Invalid test id: expected non-empty string (tier=${tier})`);
  }

  let encodedFeature = null;
  if (tier === 1 || tier === 2) {
    const match = TEST_ID_PATTERNS.tier12.exec(id);
    if (!match) {
      throw new Error(
        `Invalid Tier ${tier} test id "${id}": must match ${TEST_ID_PATTERNS.tier12} (e.g. T${tier}-F03-01)`
      );
    }
    if (!id.startsWith(`T${tier}-`)) {
      throw new Error(`Test id "${id}" prefix does not match declared tier=${tier}`);
    }
    encodedFeature = Number(match[1]);
  } else if (tier === 3 || tier === 4) {
    if (!TEST_ID_PATTERNS.tier34.test(id)) {
      throw new Error(
        `Invalid Tier ${tier} test id "${id}": must match ${TEST_ID_PATTERNS.tier34} (e.g. T${tier}-01)`
      );
    }
    if (!id.startsWith(`T${tier}-`)) {
      throw new Error(`Test id "${id}" prefix does not match declared tier=${tier}`);
    }
  } else if (tier === 5) {
    if (!TEST_ID_PATTERNS.tier5.test(id)) {
      throw new Error(
        `Invalid Tier 5 test id "${id}": must match ${TEST_ID_PATTERNS.tier5}`
      );
    }
  }

  if (registry.has(id)) {
    const existing = registry.get(id);
    throw new Error(
      `Duplicate test id "${id}" (already registered from ${existing.file ?? 'unknown'})`
    );
  }

  if (!Array.isArray(features) || features.length === 0) {
    throw new Error(`Test "${id}" must declare a non-empty features array (integers 1..23)`);
  }

  const featureSet = new Set();
  for (const f of features) {
    if (!Number.isInteger(f) || f < 1 || f > 23) {
      throw new Error(`Test "${id}" has invalid feature id "${String(f)}": must be integer 1..23`);
    }
    if (featureSet.has(f)) {
      throw new Error(`Test "${id}" has duplicate feature id ${f}`);
    }
    featureSet.add(f);
  }

  if (encodedFeature !== null && !featureSet.has(encodedFeature)) {
    const tag = `F${String(encodedFeature).padStart(2, '0')}`;
    throw new Error(
      `Test "${id}" encodes feature ${tag} in its ID, which must be included in spec.features`
    );
  }

  if (typeof kind !== 'string' || !VALID_KINDS.includes(kind)) {
    throw new Error(
      `Test "${id}" has invalid kind "${String(kind)}": must be one of ${VALID_KINDS.join(', ')}`
    );
  }

  if (typeof title !== 'string' || title.trim().length < 8) {
    throw new Error(
      `Test "${id}" has invalid title: must be a string with at least 8 non-whitespace characters`
    );
  }

  if (timeoutMs !== undefined && timeoutMs !== null) {
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error(
        `Test "${id}" has invalid timeoutMs "${String(timeoutMs)}": must be a positive integer`
      );
    }
  }

  if (typeof fn !== 'function') {
    throw new Error(`Test "${id}" must provide a function for spec.fn`);
  }

  const record = Object.freeze({
    id,
    tier,
    features: Object.freeze([...features]),
    kind,
    title: title.trim(),
    timeoutMs: timeoutMs ?? null,
    fn,
    file: currentLoadingFile,
  });

  registry.set(record.id, record);
  return record;
}

/**
 * Returns registered tests filtered by tier(s) and optional filter pattern,
 * sorted deterministically by (tier, ASCII id).
 */
export function getRegisteredTests({ tiers, filter } = {}) {
  const tierSet = tiers != null ? new Set(tiers) : null;
  const matcher = compileFilterMatcher(filter);

  const selected = [];
  for (const test of registry.values()) {
    if (tierSet && !tierSet.has(test.tier)) continue;
    if (!matcher(test)) continue;
    selected.push(test);
  }

  selected.sort((a, b) => (a.tier - b.tier) || compareAscii(a.id, b.id));
  return selected;
}

/**
 * Clears all registered tests (used by --self-test isolation).
 */
export function clearRegistry() {
  registry.clear();
  currentLoadingFile = null;
}

/**
 * Dynamically discovers and imports e2e/tier{N}/*.test.mjs files in deterministic ASCII order.
 */
export async function discoverAndLoadTiers(tiers = [1, 2, 3, 4], options = {}) {
  const { e2eRoot = E2E_ROOT, collectErrors = false, forceReload = false } = options;
  const uniqueTiers = [...new Set(tiers)].sort((a, b) => a - b);

  for (const tier of uniqueTiers) {
    if (!Number.isInteger(tier) || !VALID_TIERS.includes(tier)) {
      throw new Error(`Invalid tier "${String(tier)}" passed to discoverAndLoadTiers()`);
    }
  }

  const filesLoaded = [];
  const filesByTier = {};
  const missingDirs = [];
  const fileErrors = [];

  for (const tier of uniqueTiers) {
    const tierDir = path.join(e2eRoot, `tier${tier}`);
    filesByTier[tier] = [];

    let entries;
    try {
      entries = await fs.readdir(tierDir, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        missingDirs.push(tierDir);
        continue;
      }
      throw err;
    }

    const testFileNames = entries
      .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.test.mjs'))
      .map((entry) => entry.name)
      .sort(compareAscii);

    for (const fileName of testFileNames) {
      const filePath = path.join(tierDir, fileName);
      const beforeIds = new Set(registry.keys());
      currentLoadingFile = filePath;

      const fileUrl =
        pathToFileURL(filePath).href + (forceReload ? `?reload=${++importCounter}` : '');

      let loadFailed = false;
      try {
        await import(fileUrl);
      } catch (err) {
        loadFailed = true;
        currentLoadingFile = null;
        if (collectErrors) {
          fileErrors.push({
            file: filePath,
            tier,
            error: err?.stack || err?.message || String(err),
          });
          continue;
        }
        const wrapped = new Error(`Failed to load E2E test file ${filePath}: ${err.message}`, {
          cause: err,
        });
        throw wrapped;
      } finally {
        currentLoadingFile = null;
      }

      if (loadFailed) continue;

      filesLoaded.push(filePath);
      filesByTier[tier].push(filePath);

      const added = [];
      for (const test of registry.values()) {
        if (!beforeIds.has(test.id)) {
          added.push(test);
        }
      }

      if (added.length === 0) {
        const msg = `Test file ${filePath} registered 0 tests`;
        if (collectErrors) {
          fileErrors.push({ file: filePath, tier, error: msg });
        } else {
          throw new Error(msg);
        }
        continue;
      }

      for (const test of added) {
        if (test.tier !== tier) {
          const msg = `Test "${test.id}" in ${filePath} declares tier=${test.tier}, expected tier=${tier}`;
          if (collectErrors) {
            fileErrors.push({ file: filePath, tier, error: msg });
          } else {
            throw new Error(msg);
          }
        }
      }
    }
  }

  return {
    filesLoaded,
    filesByTier,
    missingDirs,
    fileErrors,
    tests: getRegisteredTests({ tiers: uniqueTiers }),
  };
}

/**
 * Audits registered tests against the frozen 23-feature coverage thresholds.
 */
export function validateRegistryCoverage(tests = getRegisteredTests(), minimums = COVERAGE_MINIMUMS) {
  const byTier = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const byKind = { core: 0, ui: 0, hybrid: 0 };
  const byTierKind = {
    1: { core: 0, ui: 0, hybrid: 0 },
    2: { core: 0, ui: 0, hybrid: 0 },
    3: { core: 0, ui: 0, hybrid: 0 },
    4: { core: 0, ui: 0, hybrid: 0 },
    5: { core: 0, ui: 0, hybrid: 0 },
  };
  const byFeatureByTier = {};
  for (const feat of FEATURES) {
    byFeatureByTier[feat.id] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  }

  const errors = [];
  const seenIds = new Set();

  for (const t of tests) {
    if (seenIds.has(t.id)) {
      errors.push(`Duplicate test id "${t.id}" detected during coverage audit`);
      continue;
    }
    seenIds.add(t.id);

    if (byTier[t.tier] !== undefined) {
      byTier[t.tier] += 1;
    }
    if (byKind[t.kind] !== undefined) {
      byKind[t.kind] += 1;
    }
    if (byTierKind[t.tier]?.[t.kind] !== undefined) {
      byTierKind[t.tier][t.kind] += 1;
    }

    const distinctFeats = new Set(t.features);
    for (const f of distinctFeats) {
      if (byFeatureByTier[f] && byFeatureByTier[f][t.tier] !== undefined) {
        byFeatureByTier[f][t.tier] += 1;
      }
    }
  }

  if (byTier[1] < minimums.tier1Total) {
    errors.push(`Tier 1 total count ${byTier[1]} < minimum ${minimums.tier1Total}`);
  }
  for (const feat of FEATURES) {
    const c = byFeatureByTier[feat.id][1];
    if (c < minimums.tier1PerFeature) {
      errors.push(
        `Tier 1 feature F${String(feat.id).padStart(2, '0')} (${feat.slug}) has ${c} tests < minimum ${minimums.tier1PerFeature}`
      );
    }
  }

  if (byTier[2] < minimums.tier2Total) {
    errors.push(`Tier 2 total count ${byTier[2]} < minimum ${minimums.tier2Total}`);
  }
  for (const feat of FEATURES) {
    const c = byFeatureByTier[feat.id][2];
    if (c < minimums.tier2PerFeature) {
      errors.push(
        `Tier 2 feature F${String(feat.id).padStart(2, '0')} (${feat.slug}) has ${c} tests < minimum ${minimums.tier2PerFeature}`
      );
    }
  }

  if (byTier[3] < minimums.tier3Total) {
    errors.push(`Tier 3 total count ${byTier[3]} < minimum ${minimums.tier3Total}`);
  }
  for (const feat of FEATURES) {
    const c = byFeatureByTier[feat.id][3];
    if (c < minimums.tier3MinPerFeature) {
      errors.push(
        `Tier 3 feature F${String(feat.id).padStart(2, '0')} (${feat.slug}) has ${c} tests < minimum ${minimums.tier3MinPerFeature}`
      );
    }
  }

  if (byTier[4] < minimums.tier4Total) {
    errors.push(`Tier 4 total count ${byTier[4]} < minimum ${minimums.tier4Total}`);
  }
  const t4UiHybrid = byTierKind[4].ui + byTierKind[4].hybrid;
  if (t4UiHybrid < minimums.tier4MinUiOrHybrid) {
    errors.push(
      `Tier 4 UI/hybrid journey count ${t4UiHybrid} < minimum ${minimums.tier4MinUiOrHybrid}`
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      total: tests.length,
      byTier,
      byKind,
      byTierKind,
      byFeatureByTier,
    },
  };
}

/**
 * Formats a coverage summary into a clean fixed-width ASCII table.
 */
export function formatCoverageMatrix(summary) {
  const lines = [];
  const header = 'Feat | Slug                 |  T1 |  T2 |  T3 |  T4 | Sum';
  const divider = '-----+----------------------+-----+-----+-----+-----+----';
  lines.push(header);
  lines.push(divider);

  for (const feat of FEATURES) {
    const row = summary.byFeatureByTier[feat.id] || { 1: 0, 2: 0, 3: 0, 4: 0 };
    const t1 = row[1] ?? 0;
    const t2 = row[2] ?? 0;
    const t3 = row[3] ?? 0;
    const t4 = row[4] ?? 0;
    const sum = t1 + t2 + t3 + t4;
    const tag = `F${String(feat.id).padStart(2, '0')}`;
    const slug = feat.slug.padEnd(20, ' ').slice(0, 20);
    lines.push(
      `${tag}  | ${slug} | ${String(t1).padStart(3)} | ${String(t2).padStart(3)} | ${String(t3).padStart(3)} | ${String(t4).padStart(3)} | ${String(sum).padStart(3)}`
    );
  }

  lines.push(divider);
  const bt = summary.byTier || { 1: 0, 2: 0, 3: 0, 4: 0 };
  lines.push(
    `ALL  | ${'Total Unique Tests'.padEnd(20)} | ${String(bt[1] ?? 0).padStart(3)} | ${String(bt[2] ?? 0).padStart(3)} | ${String(bt[3] ?? 0).padStart(3)} | ${String(bt[4] ?? 0).padStart(3)} | ${String(summary.total ?? 0).padStart(3)}`
  );

  const bk = summary.byKind || { core: 0, ui: 0, hybrid: 0 };
  const t4k = summary.byTierKind?.[4] || { ui: 0, hybrid: 0 };
  lines.push(
    `Kinds: core=${bk.core}, ui=${bk.ui}, hybrid=${bk.hybrid}; Tier 4 UI/hybrid=${(t4k.ui ?? 0) + (t4k.hybrid ?? 0)}`
  );

  return lines.join('\n');
}
