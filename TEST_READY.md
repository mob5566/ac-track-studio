# E2E Test Suite Ready Signal — AC Track Studio (`TEST_READY.md`)

**Status**: **READY FOR M5 FINAL INTEGRATION & EXECUTION**  
**Owner**: E2E Testing Track Orchestrator (`sub_orch_e2e_r3`)  
**Specification**: [`/home/antigravity/TEST_INFRA.md`](file:///home/antigravity/TEST_INFRA.md)  
**Master Blueprint**: [`/home/antigravity/PROJECT.md`](file:///home/antigravity/PROJECT.md)  
**Final Verification Verdict**: **5 / 5 UNANIMOUS STRICT AND GATE PASS** (Phase E5 Iteration 2 — Forensic Auditor `CLEAN`, Primary & Secondary Reviewers `APPROVE`, Core & UI/Playwright Challengers `APPROVE`)

---

## 1. Canonical Runner Commands

Execute from `/home/antigravity` (zero external npm dependencies inside `e2e/`; uses Node 22 built-ins + pre-installed Python 3.12 `playwright 1.65.2` & `Pillow 13.0.0` with headless Chromium WebGL2 SwiftShader):

```bash
# 1. Verify harness, all 27 files, 280-test 23-feature coverage, binary fixtures, live WebGL2 SwiftShader & anti-fake-pass gates
node e2e/run-e2e.mjs --self-test
node e2e/run-e2e.mjs --self-test --json

# 2. List all 280 registered tests and 23-feature coverage matrix
node e2e/run-e2e.mjs --list --tier=all

# 3. Sequential M5 execution against built @ac-studio/core and apps/studio (Tier 1 -> 2 -> 3 -> 4 -> all)
node e2e/run-e2e.mjs --tier=1
node e2e/run-e2e.mjs --tier=2
node e2e/run-e2e.mjs --tier=3
node e2e/run-e2e.mjs --tier=4
node e2e/run-e2e.mjs --tier=all

# 4. Useful diagnostic flags
node e2e/run-e2e.mjs --tier=1 --filter='T1-F16-05'
node e2e/run-e2e.mjs --tier=all --json --bail --timeout=60000
```

**Fail-Loudly Guarantees**:
- `e2e/run-e2e.mjs` returns exit `0` **strictly** iff `total > 0 && failed === 0 && skipped === 0 && passed === total`.
- No `skip()` helper exists anywhere in `e2e/`.
- Missing `packages/ac-core/dist/index.js` throws `CoreBuildMissingError` (exit `1`); missing `apps/studio/dist/index.html` throws `StudioBuildMissingError` (exit `1`); empty selection throws `ZeroTestsError` (exit `1`).

---

## 2. Suite Coverage Summary

### 2.1 Per-Tier & Kind Breakdown

| Tier | Scope | Test Files | Unique Tests | `core` | `ui` | `hybrid` | Required Minimum | Gate Status |
|---|---|---:|---:|---:|---:|---:|---|---|
| **Tier 1** | Feature Happy-Path Coverage | 6 | **120** | 100 | 9 | 11 | `>= 115` (`>= 5` / feature × 23) | **PASS** |
| **Tier 2** | Boundary, Corner & Negative Cases (All 19 AC Edge Cases) | 6 | **120** | 100 | 14 | 6 | `>= 115` (`>= 5` / feature × 23) | **PASS** |
| **Tier 3** | Cross-Feature Combination Tests | 3 | **26** | 17 | 2 | 7 | `>= 23` (`>= 2` combos / feature) | **PASS** |
| **Tier 4** | Real-World End-to-End Application Scenarios | 3 | **14** | 5 | 0 | 9 | `>= 12` (`>= 6` UI/hybrid; actual **9**) | **PASS** |
| **ALL** | **Complete Opaque-Box E2E Suite (Tiers 1–4)** | **18** | **280** | **222** | **25** | **33** | **`>= 265`, 23/23 Features** | **PASS** |

### 2.2 Adversarial & Self-Test Verification Metrics
- **`node e2e/run-e2e.mjs --self-test`**: **5 / 5 gates PASS** (`Gate A` syntax/imports across all 27 files, `Gate B` 280 unique tests & 23/23 feature thresholds, `Gate C` 20 defects + 6 DDS + 5 PNG + KN5 `SkinnedMesh` 16-byte wire trailer exact-EOF regression, `Gate D` live Playwright Chromium WebGL2 SwiftShader `frameDiffRatio=0.2153` with zero Pillow deprecation warnings under `PYTHONWARNINGS=error::DeprecationWarning`, `Gate E` anti-fake-pass build-absence & server path-traversal rejection).
- **No-Op Stub Core Kill Rate (All 4 Tiers)**: **222 / 222 killed (100.0%, 0 vacuous passes)** across 3 stub variants (`noop_undefined`, `noop_empty_obj`, `empty_object`).
- **UI/Hybrid Contract & Hygiene**: **100%** `PROJECT.md § Interface Contracts 2` `data-testid` compliance (`0` unknown test IDs), **0** `waitForFunction(async ...)`, **0** hardcoded IndexedDB names or private `validator-autofix-btn-*` IDs, **0** internal `packages/`/`apps/` imports, **0** `e2e/package.json` or `e2e/node_modules`, **0** `__pycache__`/`.pyc`, **0** orphan browser/driver PIDs.

---

## 3. 23-Feature Checklist (`F01`–`F23`)

*(In Tier 2, `T2 Primary` counts tests prefixed `T2-FNN-*` summing to `120`; `T2 Tagged` counts all Tier 2 tests tagging `FNN` in `features[]`.)*

| Check | Feature | Slug | T1 (`>=5`) | T2 Primary (`>=5`) | T2 Tagged (`>=5`) | T3 (`>=2`) | T4 | Tagged Sum | T4 Scenarios |
|:---:|---|---|---:|---:|---:|---:|---:|---:|---|
| `[x]` | `F01` | `layout_spec` (Single & Multi-Layout Track Folder Spec) | 5 | 5 | 7 | 2 | 2 | 16 | `T4-01, T4-04` |
| `[x]` | `F02` | `models_ini` (`models.ini` / `models_<layout>.ini` Codec) | 5 | 5 | 5 | 3 | 3 | 16 | `T4-04, T4-10, T4-12` |
| `[x]` | `F03` | `kn5_codec` (KN5 Binary v5/v6 Reader & v5 Writer) | 6 | 6 | 10 | 7 | 5 | 28 | `T4-01, T4-04, T4-05, T4-11, T4-12` |
| `[x]` | `F04` | `dds_png_codec` (DX9 DDS Decoder & Mipmapped DDS/PNG Encoder) | 5 | 5 | 7 | 3 | 2 | 17 | `T4-01, T4-07` |
| `[x]` | `F05` | `ac_shaders` (Vanilla AC Shaders Support) | 5 | 5 | 5 | 4 | 2 | 16 | `T4-01, T4-11` |
| `[x]` | `F06` | `space_physics` (Metric Right-Handed Y-Up Space & Physics Naming) | 5 | 5 | 7 | 2 | 2 | 16 | `T4-01, T4-03` |
| `[x]` | `F07` | `ac_empties` (AC Spawn, Timing & Special Empties) | 5 | 5 | 7 | 5 | 6 | 23 | `T4-01, T4-02, T4-04, T4-07, T4-10, T4-13` |
| `[x]` | `F08` | `ai_spline` (Binary `.ai` v7 `fast_lane`/`pit_lane`/`ideal_line`) | 5 | 6 | 9 | 4 | 4 | 22 | `T4-01, T4-02, T4-03, T4-05` |
| `[x]` | `F09` | `core_configs` (Core Track Config Codecs `data/*.ini`, `ui_track.json`) | 6 | 6 | 7 | 5 | 5 | 23 | `T4-01, T4-02, T4-05, T4-10, T4-13` |
| `[x]` | `F10` | `csp_ext_config` (Optional CSP `extension/ext_config.ini` Codec & Editor) | 5 | 5 | 5 | 5 | 4 | 19 | `T4-01, T4-10, T4-12, T4-14` |
| `[x]` | `F11` | `glb_exporter` (Optional `.glb` glTF 2.0 Exporter) | 5 | 5 | 5 | 4 | 2 | 16 | `T4-01, T4-07` |
| `[x]` | `F12` | `validator_autofix` (AC Compliance Validator & Auto-Fix Engine) | 6 | 6 | 8 | 7 | 8 | 29 | `T4-01..T4-06, T4-08, T4-13` |
| `[x]` | `F13` | `cm_zip_folder_io` (Content Manager `.zip` & Track Folder Bundle I/O) | 5 | 5 | 5 | 6 | 14 | 30 | `T4-01..T4-14` (all 14) |
| `[x]` | `F14` | `spline_road` (3D Spline Road Creator — Closed & Point-to-Point) | 5 | 5 | 6 | 7 | 7 | 25 | `T4-01..T4-03, T4-06..T4-09` |
| `[x]` | `F15` | `pit_lane_spline` (Linked Secondary Pit-Lane Spline) | 5 | 5 | 5 | 3 | 4 | 17 | `T4-01, T4-03, T4-06, T4-08` |
| `[x]` | `F16` | `geometry_lofter` (Decoupled Physics/Visual Road & Chunked Lofter) | 5 | 5 | 7 | 5 | 4 | 21 | `T4-01, T4-02, T4-03, T4-06` |
| `[x]` | `F17` | `starter_textures` (Procedural PBR Starter Textures & Custom Upload) | 5 | 5 | 5 | 4 | 4 | 18 | `T4-01, T4-07, T4-08, T4-11` |
| `[x]` | `F18` | `minimap_ui_art` (Matched Minimap & UI Art Generator) | 5 | 5 | 5 | 3 | 2 | 15 | `T4-01, T4-02` |
| `[x]` | `F19` | `starter_templates` (3 Built-In Starter Templates) | 5 | 5 | 5 | 4 | 7 | 21 | `T4-01..T4-03, T4-06..T4-09` |
| `[x]` | `F20` | `studio_3d_2d_ui` (3D WebGL2 Studio Shell, 2D Plan & Elevation/Banking Graph) | 6 | 5 | 5 | 4 | 4 | 19 | `T4-06, T4-07, T4-08, T4-09` |
| `[x]` | `F21` | `actrack_indexeddb` (Native `.actrack` Project Format & IndexedDB Autosave) | 5 | 5 | 5 | 4 | 1 | 15 | `T4-09` |
| `[x]` | `F22` | `existing_dualmode` (Existing Track Loader & Dual-Mode `.kn5` Inspector) | 6 | 6 | 6 | 5 | 5 | 22 | `T4-10, T4-11, T4-12, T4-13, T4-14` |
| `[x]` | `F23` | `ac_placer_panels` (AC Special-Object Road-Snapping Placer & Data/CSP Panels) | 5 | 5 | 5 | 4 | 4 | 18 | `T4-10, T4-12, T4-13, T4-14` |

All **19 / 19 AC Engine Edge Cases** (`[EDGE-01]`..`[EDGE-19]`) from [`TEST_INFRA.md § 2`](file:///home/antigravity/TEST_INFRA.md) are verified present and covered in Tier 2.

---

## 4. Verified 27-File Suite Inventory

- **Runner (1)**: `e2e/run-e2e.mjs`
- **Harness & Fixtures (8)**: `e2e/lib/constants.mjs`, `e2e/lib/core-loader.mjs`, `e2e/lib/fixtures.mjs`, `e2e/lib/playwright_driver.py`, `e2e/lib/registry.mjs`, `e2e/lib/self-test.mjs`, `e2e/lib/studio-server.mjs`, `e2e/lib/ui-bridge.mjs`
- **Tier 1 (6 files, 120 tests)**: `t1-01-binary-kn5-dds-glb.test.mjs` (21), `t1-02-configs-csp-bundle.test.mjs` (26), `t1-03-physics-spawns-ai-validator.test.mjs` (21), `t1-04-spline-lofter-assets-templates.test.mjs` (30), `t1-05-studio-creator-persistence.test.mjs` (11), `t1-06-studio-existing-inspector-panels.test.mjs` (11)
- **Tier 2 (6 files, 120 tests)**: `t2-01-binary-kn5-dds-glb.test.mjs` (21), `t2-02-configs-csp-bundle.test.mjs` (26), `t2-03-physics-spawns-ai-validator.test.mjs` (22), `t2-04-spline-lofter-assets-templates.test.mjs` (30), `t2-05-studio-creator-persistence.test.mjs` (10), `t2-06-studio-existing-inspector-panels.test.mjs` (11)
- **Tier 3 (3 files, 26 tests)**: `t3-01-binary-configs-validation.test.mjs` (9), `t3-02-spline-compile-assets.test.mjs` (8), `t3-03-studio-cross-feature.test.mjs` (9)
- **Tier 4 (3 files, 14 tests)**: `t4-01-core-pipelines.test.mjs` (5), `t4-02-studio-create-workflows.test.mjs` (4), `t4-03-studio-edit-workflows.test.mjs` (5)

---

## 5. Phase E5 Track-Wide Verification & Forensic Audit Sign-Off (5 / 5 Unanimous)

| Verifier | Role | Verdict | Handoff Report |
|---|---|---|---|
| **`e5_auditor_r4`** *(Evaluated FIRST)* | Forensic Auditor (Intermediate Track Audit: `e2e/` & `TEST_INFRA.md`) | **`CLEAN`** | `/home/antigravity/.agents/teamwork/e5_auditor_r4/handoff.md` |
| **`e5_reviewer_1_r4`** | Primary Full-Suite Verifier | **`APPROVE`** | `/home/antigravity/.agents/teamwork/e5_reviewer_1_r4/handoff.md` |
| **`e5_reviewer_2_r4`** | Secondary Deep Cross-Tier Reviewer | **`APPROVE`** | `/home/antigravity/.agents/teamwork/e5_reviewer_2_r4/handoff.md` |
| **`e5_challenger_1_r4`** | Core, CLI & `T1-F16-05` SkinnedMesh Adversarial Challenger | **`APPROVE`** | `/home/antigravity/.agents/teamwork/e5_challenger_1_r4/handoff.md` |
| **`e5_challenger_2_r4`** | UI/Hybrid, Live Playwright WebGL2 & Hygiene Challenger | **`APPROVE`** | `/home/antigravity/.agents/teamwork/e5_challenger_2_r4/handoff.md` |

---

## 6. M5 Actionable Baseline Notes (Pre-Existing `@ac-studio/core` Spec Gaps Surfaced)

A read-only dry-run of all `222` `kind: 'core'` tests against the current built `packages/ac-core/dist/index.js` produced **210 / 222 PASS** (`100/100` Tier 1, `90/100` Tier 2, `20/22` Tier 3+4) with **zero test-side crashes** and cleanly surfaced **12 genuine `@ac-studio/core` M1/M2 spec gaps** for M5 Phase 1 remediation:
1. `T2-F06-04`: `PHYSICS_ROAD_COARSE_TRIS` false positive measuring cross-road width edge as longitudinal spacing.
2. `T2-F07-03`: Unpaired `AC_TIME_0_L` without `AC_TIME_0_R` emitted as warning instead of error (`valid: true`).
3. `T2-F07-05`: Missing upside-down (`up.y < 0`) / subterranean `AC_PIT_0` validation error.
4. `T2-F08-05`: `parseAiSpline` allows `detailCount === 0` without throwing.
5. `T2-F09-03`: Missing empty/missing `name` validation error in `ui/ui_track.json`.
6. `T2-F09-05`: Missing out-of-range `[0, 1]` check in `data/drs_zones.ini`.
7. `T2-F09-06`: Missing `CAMERA_COUNT` parity check in `data/cameras.ini`.
8. `T2-F10-02`: Missing empty `[GRASS_FX] OCCLUDING_MATERIALS` warning.
9. `T2-F10-05`: Missing unknown CSP material cross-check warning in `ext_config.ini`.
10. `T2-F19-01`: `createStarterTemplate("nonexistent_template")` returns `undefined` instead of throwing descriptive `Error`.
11. `T3-03` & `T4-04`: Multi-layout `validateTrackBundle(unpacked)` erroneously requires root `ui/ui_track.json` (`UI_TRACK_JSON_MISSING`) when `unpacked.layoutId` is `undefined` despite multiple `models_<layout>.ini` files.
