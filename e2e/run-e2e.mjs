#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TIERS,
  DEFAULT_TIMEOUTS,
  VALID_TIERS,
} from './lib/constants.mjs';
import {
  clearRegistry,
  compileFilterMatcher,
  discoverAndLoadTiers,
  formatCoverageMatrix,
  getRegisteredTests,
  validateRegistryCoverage,
} from './lib/registry.mjs';
import { loadCore } from './lib/core-loader.mjs';
import * as fixtures from './lib/fixtures.mjs';
import { startStudioServer } from './lib/studio-server.mjs';
import { createUiBridge } from './lib/ui-bridge.mjs';
import { runSelfTest } from './lib/self-test.mjs';

export class ZeroTestsError extends Error {
  constructor(message = 'Zero tests selected for execution.') {
    super(message);
    this.name = 'ZeroTestsError';
    this.code = 'ZERO_TESTS';
  }
}

export class CliUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliUsageError';
    this.code = 'CLI_USAGE_ERROR';
  }
}

function printUsage(stream = console.log) {
  stream(
    [
      'Usage: node e2e/run-e2e.mjs [options]',
      '',
      'Options:',
      '  --tier=1|2|3|4|5|all   Tiers to load/run (comma-separated allowed, default: all = 1..4)',
      '  --self-test            Run 5-gate harness & suite integrity self-test',
      '  --harness-only         With --self-test: verify harness gates without tier1..tier4 files',
      '  --filter=<pattern>     Filter tests by substring or /regex/flags (matches id, title, FNN, slug)',
      '  --json                 Emit machine-readable JSON report to stdout (diagnostics to stderr)',
      '  --list                 List discovered tests & coverage matrix without executing tests',
      '  --timeout=<ms>         Override per-test execution timeout (positive integer ms)',
      '  --bail                 Stop after the first failing test',
      '  -h, --help             Show this help message',
    ].join('\n')
  );
}

function parseTierValue(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new CliUsageError('Invalid --tier value: must not be empty');
  }
  const value = raw.trim().toLowerCase();
  if (value === 'all') {
    return [...DEFAULT_TIERS];
  }

  const parts = value.split(',');
  const tiers = new Set();
  for (const part of parts) {
    if (part === '') {
      throw new CliUsageError(`Invalid --tier value "${raw}": empty comma segment`);
    }
    if (part === 'all') {
      throw new CliUsageError(`Invalid --tier value "${raw}": cannot mix "all" with tier numbers`);
    }
    if (!/^\d+$/.test(part)) {
      throw new CliUsageError(`Invalid --tier value "${raw}": "${part}" is not a valid tier`);
    }
    const num = Number(part);
    if (!VALID_TIERS.includes(num)) {
      throw new CliUsageError(
        `Invalid --tier value "${raw}": tier ${num} out of range (valid: ${VALID_TIERS.join(', ')})`
      );
    }
    tiers.add(num);
  }
  return [...tiers].sort((a, b) => a - b);
}

export function parseCliArgs(argv) {
  const opts = {
    tiers: [...DEFAULT_TIERS],
    selfTest: false,
    harnessOnly: false,
    filter: null,
    json: false,
    list: false,
    timeoutMs: null,
    bail: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--self-test') {
      opts.selfTest = true;
    } else if (arg === '--harness-only') {
      opts.harnessOnly = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--bail') {
      opts.bail = true;
    } else if (arg === '--tier' || arg.startsWith('--tier=')) {
      const val = arg === '--tier' ? argv[++i] : arg.slice('--tier='.length);
      if (val === undefined) throw new CliUsageError('--tier requires a value');
      opts.tiers = parseTierValue(val);
    } else if (arg === '--filter' || arg.startsWith('--filter=')) {
      const val = arg === '--filter' ? argv[++i] : arg.slice('--filter='.length);
      if (val === undefined || val === '') {
        throw new CliUsageError('--filter requires a non-empty pattern');
      }
      compileFilterMatcher(val); // Eager regex validation
      opts.filter = val;
    } else if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const val = arg === '--timeout' ? argv[++i] : arg.slice('--timeout='.length);
      if (val === undefined || !/^\d+$/.test(val) || Number(val) <= 0) {
        throw new CliUsageError(
          `Invalid --timeout value "${String(val)}": must be a positive integer`
        );
      }
      opts.timeoutMs = Number(val);
    } else {
      throw new CliUsageError(`Unknown CLI argument: "${arg}"`);
    }
  }

  if (opts.harnessOnly && !opts.selfTest) {
    throw new CliUsageError('--harness-only requires --self-test');
  }
  if (opts.list && opts.selfTest) {
    throw new CliUsageError('--list cannot be combined with --self-test');
  }

  return opts;
}

function withTimeout(promise, ms, label) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    timerId.unref?.();
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

/**
 * Executes a list of TestSpec objects sequentially with strict lazy resource
 * provisioning, isolated temp dirs & BrowserContexts, and signal-safe cleanup.
 */
export async function runTests(tests, options = {}) {
  if (!Array.isArray(tests) || tests.length === 0) {
    throw new ZeroTestsError('Zero tests selected for execution.');
  }

  const {
    tiers = [...new Set(tests.map((t) => t.tier))].sort((a, b) => a - b),
    filter = null,
    timeoutMs = null,
    bail = false,
    log = console.error,
    coreEntryPath,
    studioDistDir,
  } = options;

  const overallStart = Date.now();
  const needsCore = tests.some((t) => t.kind === 'core' || t.kind === 'hybrid');
  const needsUi = tests.some((t) => t.kind === 'ui' || t.kind === 'hybrid');

  let core = null;
  let studioServer = null;
  let uiBridge = null;
  let activeUi = null;
  let activeTmpDir = null;
  let cleanupPromise = null;

  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      if (activeUi) {
        const u = activeUi;
        activeUi = null;
        try {
          await withTimeout(u.close(), 3000, 'active UiSession close');
        } catch {
          // Ignore teardown errors during shutdown.
        }
      }
      if (uiBridge) {
        const b = uiBridge;
        uiBridge = null;
        try {
          await b.close();
        } catch {
          // Ignore.
        }
      }
      if (studioServer) {
        const s = studioServer;
        studioServer = null;
        try {
          await s.close();
        } catch {
          // Ignore.
        }
      }
      if (activeTmpDir) {
        const d = activeTmpDir;
        activeTmpDir = null;
        try {
          await fsp.rm(d, { recursive: true, force: true });
        } catch {
          // Ignore.
        }
      }
    })();
    return cleanupPromise;
  };

  let signalHandled = false;
  const onSignal = (sig) => {
    if (signalHandled) return;
    signalHandled = true;
    log(`[e2e] Received ${sig}; tearing down browser & server...`);
    cleanup()
      .catch(() => {})
      .finally(() => {
        process.exit(sig === 'SIGINT' ? 130 : 143);
      });
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const results = [];
  let passed = 0;
  let failed = 0;

  try {
    // Provision strictly in fail-fast order (never spawn Chromium if core/studio dist missing)
    if (needsCore) {
      core = await loadCore(coreEntryPath ? { coreEntryPath } : {});
    }
    if (needsUi) {
      studioServer = await startStudioServer(studioDistDir ? { distDir: studioDistDir } : {});
      uiBridge = await createUiBridge();
    }

    for (const test of tests) {
      const testStart = Date.now();
      const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ac-e2e-'));
      activeTmpDir = tmpDir;
      let ui = null;
      let status = 'pass';
      let errorInfo = null;
      let browserLogs = null;

      try {
        if (test.kind === 'ui' || test.kind === 'hybrid') {
          const downloadsDir = path.join(tmpDir, 'downloads');
          await fsp.mkdir(downloadsDir, { recursive: true });
          ui = await uiBridge.newSession({
            baseUrl: studioServer.url,
            downloadsDir,
          });
          activeUi = ui;
        }

        // Frozen TestContext — intentionally exposes NO skip() helper.
        const ctx = Object.freeze({
          assert,
          fixtures,
          core: test.kind === 'core' || test.kind === 'hybrid' ? core : null,
          tmpDir,
          baseUrl: test.kind === 'ui' || test.kind === 'hybrid' ? studioServer.url : null,
          ui,
        });

        const perTestTimeout = timeoutMs ?? test.timeoutMs ?? DEFAULT_TIMEOUTS[test.kind];
        await withTimeout(
          Promise.resolve().then(() => test.fn(ctx)),
          perTestTimeout,
          `Test ${test.id}`
        );
        passed += 1;
      } catch (err) {
        status = 'fail';
        failed += 1;
        errorInfo = {
          name: err?.name || 'Error',
          message: err?.message || String(err),
          stack: err?.stack || null,
        };
        if (ui) {
          try {
            browserLogs = await withTimeout(ui.getLogs(), 3000, 'ui.getLogs()');
          } catch {
            browserLogs = null;
          }
        }
      } finally {
        if (ui) {
          activeUi = null;
          try {
            await withTimeout(ui.close(), 5000, `UiSession close (${test.id})`);
          } catch (closeErr) {
            log(`[e2e] Warning: failed closing UiSession for ${test.id}: ${closeErr.message}`);
          }
        }
        activeTmpDir = null;
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }

      const durationMs = Date.now() - testStart;
      results.push({
        id: test.id,
        tier: test.tier,
        features: [...test.features],
        kind: test.kind,
        title: test.title,
        status,
        durationMs,
        error: errorInfo,
        browserLogs,
      });

      log(
        `[${status === 'pass' ? 'PASS' : 'FAIL'}] ${test.id} (${test.kind}, ${durationMs}ms) — ${test.title}`
      );
      if (status === 'fail' && errorInfo) {
        log(`  ${errorInfo.stack || errorInfo.message}`);
        if (browserLogs) {
          if (browserLogs.pageErrors?.length) {
            log(`  Browser pageErrors: ${JSON.stringify(browserLogs.pageErrors)}`);
          }
          const consoleErrors = (browserLogs.console || []).filter((c) => c.type === 'error');
          if (consoleErrors.length) {
            log(`  Browser console.error: ${JSON.stringify(consoleErrors)}`);
          }
          if (browserLogs.requestFailed?.length) {
            log(`  Browser requestFailed: ${JSON.stringify(browserLogs.requestFailed)}`);
          }
        }
      }

      if (bail && failed > 0) {
        log(`[e2e] --bail active; stopping after failure in ${test.id}.`);
        break;
      }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }

  const total = results.length;
  const skipped = 0;
  const durationMs = Date.now() - overallStart;
  const ok = total > 0 && failed === 0 && skipped === 0 && passed === total;

  return {
    mode: 'run',
    ok,
    tiers,
    filter,
    total,
    passed,
    failed,
    skipped,
    durationMs,
    results,
  };
}

export async function main(argv = process.argv.slice(2)) {
  const start = Date.now();
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    const wantsJson = argv.includes('--json');
    if (wantsJson) {
      process.stdout.write(
        JSON.stringify(
          {
            mode: 'run',
            ok: false,
            tiers: [],
            filter: null,
            total: 0,
            passed: 0,
            failed: 0,
            skipped: 0,
            durationMs: Date.now() - start,
            error: { name: err.name, code: err.code ?? null, message: err.message },
            results: [],
          },
          null,
          2
        ) + '\n'
      );
    } else {
      console.error(`[e2e] Error: ${err.message}`);
      printUsage(console.error);
    }
    return 1;
  }

  if (opts.help) {
    printUsage(console.log);
    return 0;
  }

  const diagLog = opts.json ? console.error : console.log;

  if (opts.selfTest) {
    const report = await runSelfTest({
      harnessOnly: opts.harnessOnly,
      json: opts.json,
      log: diagLog,
    });
    if (opts.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      console.log(
        `[self-test] Overall: ${report.ok ? 'PASS' : 'FAIL'} (${report.gates.filter((g) => g.status === 'pass').length}/${report.gates.length} gates passed in ${report.durationMs}ms)`
      );
    }
    return report.ok ? 0 : 1;
  }

  clearRegistry();
  try {
    await discoverAndLoadTiers(opts.tiers);
  } catch (err) {
    if (opts.json) {
      process.stdout.write(
        JSON.stringify(
          {
            mode: opts.list ? 'list' : 'run',
            ok: false,
            tiers: opts.tiers,
            filter: opts.filter,
            total: 0,
            passed: 0,
            failed: 0,
            skipped: 0,
            durationMs: Date.now() - start,
            error: { name: err.name, code: err.code ?? null, message: err.message },
            results: [],
          },
          null,
          2
        ) + '\n'
      );
    } else {
      console.error(`[e2e] Discovery error: ${err.stack || err.message}`);
    }
    return 1;
  }

  const selected = getRegisteredTests({ tiers: opts.tiers, filter: opts.filter });

  if (opts.list) {
    const coverage = validateRegistryCoverage(selected);
    const listPayload = {
      mode: 'list',
      tiers: opts.tiers,
      filter: opts.filter,
      total: selected.length,
      tests: selected.map((t) => ({
        id: t.id,
        tier: t.tier,
        features: [...t.features],
        kind: t.kind,
        title: t.title,
      })),
      coverage: coverage.summary,
    };

    if (opts.json) {
      process.stdout.write(JSON.stringify(listPayload, null, 2) + '\n');
    } else {
      console.log(
        `Discovered ${selected.length} test(s) for tier(s) [${opts.tiers.join(', ')}]` +
          (opts.filter ? ` matching filter "${opts.filter}"` : '')
      );
      for (const t of selected) {
        const fTags = t.features.map((f) => `F${String(f).padStart(2, '0')}`).join(',');
        console.log(`  ${t.id} [T${t.tier} ${t.kind} ${fTags}] ${t.title}`);
      }
      console.log('');
      console.log(formatCoverageMatrix(coverage.summary));
    }
    return selected.length > 0 ? 0 : 1;
  }

  try {
    const report = await runTests(selected, {
      tiers: opts.tiers,
      filter: opts.filter,
      timeoutMs: opts.timeoutMs,
      bail: opts.bail,
      log: diagLog,
    });

    if (opts.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      console.log(
        `\n[e2e] Summary: ${report.passed}/${report.total} passed, ${report.failed} failed, ${report.skipped} skipped (${report.durationMs}ms)`
      );
    }
    return report.ok ? 0 : 1;
  } catch (err) {
    if (opts.json) {
      process.stdout.write(
        JSON.stringify(
          {
            mode: 'run',
            ok: false,
            tiers: opts.tiers,
            filter: opts.filter,
            total: 0,
            passed: 0,
            failed: 0,
            skipped: 0,
            durationMs: Date.now() - start,
            error: { name: err.name, code: err.code ?? null, message: err.message },
            results: [],
          },
          null,
          2
        ) + '\n'
      );
    } else {
      console.error(`[e2e] Fatal error (${err.name}): ${err.message}`);
    }
    return 1;
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err?.stack || String(err));
      process.exitCode = 1;
    });
}
