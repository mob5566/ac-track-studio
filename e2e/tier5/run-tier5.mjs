#!/usr/bin/env node
/**
 * Standalone Tier 5 White-Box Adversarial E2E Runner (M5-T5).
 * Strictly isolated under e2e/tier5/ — reuses read-only helpers from ../lib/
 * without modifying any Phase-1 E2E files.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadCore } from '../lib/core-loader.mjs';
import * as fixtures from '../lib/fixtures.mjs';
import { startStudioServer } from '../lib/studio-server.mjs';
import { createUiBridge } from '../lib/ui-bridge.mjs';

const TIER5_DIR = path.dirname(fileURLToPath(import.meta.url));

async function discoverTier5TestFiles() {
  const entries = await fs.readdir(TIER5_DIR, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /^t5-.*\.test\.mjs$/.test(e.name))
    .map((e) => path.join(TIER5_DIR, e.name))
    .sort((a, b) => a.localeCompare(b));
}

async function main() {
  const startMs = Date.now();
  const files = await discoverTier5TestFiles();
  if (files.length === 0) {
    console.error('[Tier 5] ERROR: No t5-*.test.mjs test files found under e2e/tier5/');
    process.exit(1);
  }

  const allTests = [];
  const seenIds = new Set();
  for (const filePath of files) {
    const mod = await import(pathToFileURL(filePath).href);
    const list = Array.isArray(mod.tests) ? mod.tests : [];
    for (const t of list) {
      if (!t || typeof t.id !== 'string' || typeof t.fn !== 'function') {
        throw new Error(`Invalid Tier 5 test definition in ${path.basename(filePath)}`);
      }
      if (seenIds.has(t.id)) {
        throw new Error(`Duplicate Tier 5 test id "${t.id}"`);
      }
      seenIds.add(t.id);
      allTests.push({ ...t, file: path.basename(filePath) });
    }
  }

  if (allTests.length === 0) {
    console.error('[Tier 5] ERROR: Zero Tier 5 tests registered');
    process.exit(1);
  }

  console.log(`[Tier 5] Discovered ${allTests.length} adversarial tests across ${files.length} files.`);

  const core = await loadCore();
  const needsBrowser = allTests.some((t) => t.kind === 'hybrid' || t.kind === 'ui');

  let studioServer = null;
  let uiBridge = null;
  let passed = 0;
  let failed = 0;
  const skipped = 0;
  const failures = [];

  try {
    if (needsBrowser) {
      studioServer = await startStudioServer();
      uiBridge = await createUiBridge();
    }

    for (const test of allTests) {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ac-studio-t5-'));
      let session = null;
      const t0 = Date.now();
      try {
        if (test.kind === 'hybrid' || test.kind === 'ui') {
          session = await uiBridge.newSession({
            baseUrl: studioServer.url,
            downloadsDir: tmpDir,
          });
        }
        await test.fn({
          assert,
          core,
          fixtures,
          tmpDir,
          baseUrl: studioServer ? studioServer.url : null,
          ui: session,
        });
        const elapsed = Date.now() - t0;
        passed += 1;
        console.log(`  PASS  ${test.id} (${elapsed}ms) — ${test.title}`);
      } catch (err) {
        const elapsed = Date.now() - t0;
        failed += 1;
        const msg = err instanceof Error ? err.stack || err.message : String(err);
        failures.push({ id: test.id, title: test.title, error: msg });
        console.error(`  FAIL  ${test.id} (${elapsed}ms) — ${test.title}\n    ${msg}`);
      } finally {
        if (session) {
          await session.close();
        }
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  } finally {
    if (uiBridge) {
      await uiBridge.close();
    }
    if (studioServer) {
      await studioServer.close();
    }
  }

  const totalMs = Date.now() - startMs;
  console.log('');
  console.log(
    `[Tier 5] Summary: ${passed}/${allTests.length} passed, ${failed} failed, ${skipped} skipped (${totalMs}ms)`
  );

  if (failures.length > 0 || passed !== allTests.length || skipped > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('[Tier 5] Fatal runner error:', err);
  process.exit(1);
});
