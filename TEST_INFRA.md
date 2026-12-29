# E2E Test Infrastructure — AC Track Studio (`TEST_INFRA.md`)

**Owner**: E2E Testing Orchestrator (`sub_orch_e2e`)  
**Status**: Active Specification (Frozen Contracts for E1–E4 + M5)  
**Sources**: `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`, `/home/antigravity/PROJECT.md`, Phase 0 AC Specifications (`spec_miner_survey_1`, `spec_miner_survey_2`, `explorer_survey_3`), Phase A E2E Exploration (`e2e_spec_miner_r1`, `e2e_explorer_r1_1`, `e2e_explorer_r1_2`)

---

## 1. Test Philosophy & Opaque-Box Isolation

1. **Strictly Opaque-Box & Requirement-Driven**: Every E2E test is derived exclusively from `ORIGINAL_REQUEST.md`, `PROJECT.md` (`§ Feature Inventory` — all 23 features — and `§ Interface Contracts`), and Assetto Corsa public binary/INI specifications. Tests NEVER import internal files under `packages/ac-core/src/**` or `apps/studio/src/**`.
   - Core binary/config/compiler tests import ONLY the built public entrypoint `/home/antigravity/packages/ac-core/dist/index.js`.
   - Studio UI/WebGL2 tests interact ONLY with the built `/home/antigravity/apps/studio/dist` served on an ephemeral `127.0.0.1` port via the contracted `data-testid` attributes in `PROJECT.md § Interface Contracts 2`.
2. **Zero `node_modules` Contention**: `e2e/` has **no `package.json` and no `node_modules/`**. It runs exclusively on **Node 22 built-ins** (`.mjs` ESM, `node:assert/strict`, `node:http`, `node:child_process`, `node:zlib`, `node:fs/promises`, `node:path`, `node:net`, `node:os`, `node:url`) plus pre-installed **Python 3.12 `playwright` + `PIL`** launching headless Chromium with WebGL2 SwiftShader (`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`, `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`).
3. **Zero Fake Passes / Fail-Loudly Discipline**:
   - No `skip()` helper exists in `TestContext`.
   - Normal execution (`--tier=1|2|3|4|all`) fails loudly (exit `1`) with actionable diagnostics (`CoreBuildMissingError` / `StudioBuildMissingError`) if `packages/ac-core/dist/index.js` or `apps/studio/dist/index.html` is missing.
   - Zero-test runs exit `1`.
   - Exit `0` is returned ONLY when `total > 0 && failed === 0 && skipped === 0`.
4. **Dynamic Contract Discovery**:
   - Validator assertions inspect `ValidationReport` (`valid`, `errors`, `warnings`, `severity`, `path`, semantic message/code patterns) and dynamically feed `issue.autoFixId` into `applyValidationAutoFix(bundle, issue.autoFixId)` (and in UI, `[data-testid^="validator-autofix-btn-"]` inside `[data-testid="validator-issue-list"]`) rather than hardcoding private internal error code strings.
   - File System Access API (`window.showDirectoryPicker`) UI tests inject a clean in-memory `FileSystemDirectoryHandle` via `ui.addInitScript(...)` because headless Chromium has no native OS folder picker.

---

## 2. 23-Feature Inventory & Coverage Threshold Matrix (`N = 23`)

| # | Feature | Slug | Tier 1 (Happy Path) | Tier 2 (Boundary/Negative) | Tier 3 (Combos) | Tier 4 (Journeys) | Primary Kind |
|---:|---|---|---:|---:|---:|---:|---|
| 1 | Single & Multi-Layout Track Folder Spec | `layout_spec` | 5 (`>=5`) | 5 (`>=5`) | 2 | T4-01, T4-04 | `core` |
| 2 | `models.ini` / `models_<layout>.ini` Codec | `models_ini` | 5 (`>=5`) | 5 (`>=5`) | 3 | T4-04, T4-10, T4-12 | `core`, `hybrid` |
| 3 | KN5 Binary v5/v6 Reader & v5 Writer | `kn5_codec` | 6 (`>=5`) | 6 (`>=5`) | 7 | T4-01, T4-05, T4-11, T4-12 | `core` |
| 4 | DX9 DDS Decoder & Mipmapped DDS/PNG Encoder | `dds_png_codec` | 5 (`>=5`) | 5 (`>=5`) | 3 | T4-01, T4-07 | `core` |
| 5 | Vanilla AC Shaders Support | `ac_shaders` | 5 (`>=5`) | 5 (`>=5`) | 4 | T4-01, T4-11 | `core`, `hybrid` |
| 6 | Metric Right-Handed Y-Up Space & Physics Naming | `space_physics` | 5 (`>=5`) | 5 (`>=5`) | 2 | T4-01, T4-03 | `core` |
| 7 | AC Spawn, Timing & Special Empties | `ac_empties` | 5 (`>=5`) | 5 (`>=5`) | 5 | T4-01, T4-02, T4-10, T4-13 | `core`, `hybrid` |
| 8 | Binary `.ai` v7 (`fast_lane.ai`, `pit_lane.ai`, `ideal_line.ai`) | `ai_spline` | 5 (`>=5`) | 6 (`>=5`) | 4 | T4-01, T4-02, T4-03, T4-05 | `core` |
| 9 | Core Track Config Codecs (`data/*.ini`, `ui/ui_track.json`) | `core_configs` | 6 (`>=5`) | 6 (`>=5`) | 5 | T4-01, T4-05, T4-10, T4-13 | `core`, `hybrid` |
| 10 | Optional CSP `extension/ext_config.ini` Codec & Editor | `csp_ext_config` | 5 (`>=5`) | 5 (`>=5`) | 5 | T4-01, T4-10, T4-12, T4-14 | `core`, `hybrid` |
| 11 | Optional `.glb` (glTF 2.0) Exporter | `glb_exporter` | 5 (`>=5`) | 5 (`>=5`) | 4 | T4-01, T4-07 | `core`, `hybrid` |
| 12 | AC Compliance Validator & Auto-Fix Engine | `validator_autofix` | 6 (`>=5`) | 6 (`>=5`) | 6 | T4-01, T4-05, T4-06, T4-13 | `core`, `hybrid` |
| 13 | Content Manager `.zip` & Track Folder Bundle I/O | `cm_zip_folder_io` | 5 (`>=5`) | 5 (`>=5`) | 6 | T4-01..T4-14 | `core`, `hybrid` |
| 14 | 3D Spline Road Creator (Closed & Point-to-Point) | `spline_road` | 5 (`>=5`) | 5 (`>=5`) | 7 | T4-01, T4-02, T4-06, T4-07 | `core`, `ui` |
| 15 | Linked Secondary Pit-Lane Spline | `pit_lane_spline` | 5 (`>=5`) | 5 (`>=5`) | 3 | T4-01, T4-03, T4-06, T4-08 | `core`, `ui` |
| 16 | Decoupled Physics/Visual Road & Chunked Geometry Lofter | `geometry_lofter` | 5 (`>=5`) | 5 (`>=5`) | 5 | T4-01, T4-03, T4-06 | `core` |
| 17 | Procedural PBR Starter Texture Pack & Custom Upload | `starter_textures` | 5 (`>=5`) | 5 (`>=5`) | 4 | T4-01, T4-07, T4-08, T4-11 | `core`, `hybrid` |
| 18 | Matched Minimap & UI Art Generator | `minimap_ui_art` | 5 (`>=5`) | 5 (`>=5`) | 3 | T4-01, T4-02 | `core` |
| 19 | 3 Built-In Starter Templates | `starter_templates` | 5 (`>=5`) | 5 (`>=5`) | 4 | T4-01, T4-02, T4-03, T4-06..T4-08 | `core`, `ui` |
| 20 | 3D WebGL2 Studio Shell, 2D Plan & Elevation/Banking Graph | `studio_3d_2d_ui` | 6 (`>=5`) | 5 (`>=5`) | 4 | T4-06..T4-09 | `ui`, `hybrid` |
| 21 | Native `.actrack` Project Format & IndexedDB Autosave | `actrack_indexeddb` | 5 (`>=5`) | 5 (`>=5`) | 4 | T4-09 | `core`, `ui`, `hybrid` |
| 22 | Existing Track Loader & Dual-Mode `.kn5` Inspector | `existing_dualmode` | 6 (`>=5`) | 6 (`>=5`) | 5 | T4-10, T4-11, T4-12, T4-14 | `ui`, `hybrid` |
| 23 | AC Special-Object Road-Snapping Placer & Visual Data/CSP Editors | `ac_placer_panels` | 5 (`>=5`) | 5 (`>=5`) | 4 | T4-10, T4-12, T4-13, T4-14 | `ui`, `hybrid` |
| **TOTAL** | **All 23 Features** | — | **120** (`>=115`) | **120** (`>=115`) | **26** (`>=23`) | **14** (`>=12`) | **280 Tests** |

### All 19 AC Engine Edge Cases Covered in Tier 2
1. Mesh `> 65,535` vertices (`uint16` overflow / auto-split) — `T2-F03-01`, `T2-F16-01`, `T2-F12-01`
2. Bounding-sphere radius `> 800 m` (frustum culling / `<=300 m` chunking) — `T2-F16-02`, `T2-F12-01`
3. Zero-length / `NaN` vertex normals & degenerate triangles — `T2-F03-02`, `T2-F12-02`
4. Duplicate node names in a single `.kn5` — `T2-F03-03`, `T2-F12-02`
5. Physics collider `active=0` or leading `0`/missing digit (`0ROAD`, `ROAD_01`) — `T2-F06-01`, `T2-F06-02`, `T2-F12-03`
6. Sticky double-sided `1WALL` colliders (coincident opposing triangles) — `T2-F16-03`, `T2-F06-03`
7. `KN5ENC` CSP-encrypted `.kn5` non-blocking read-only detection — `T2-F03-04`, `T2-F22-01`
8. DX10 extended DDS header (`DX10` FourCC) rejection & missing mipmaps — `T2-F04-01`, `T2-F04-02`, `T2-F17-01`
9. Off-track `surfaces.ini` `BLACK_FLAG_TIME=0` (breaks Race cut detection) — `T2-F09-01`, `T2-F12-04`
10. `surfaces.ini` `PIT` defined before `ROAD` (overlap priority bug) — `T2-F09-02`, `T2-F12-04`
11. `ui_track.json` `pitboxes` exceeding actual `AC_PIT_*` spawn count / missing `AC_PIT_0` — `T2-F07-01`, `T2-F09-03`, `T2-F12-05`
12. `fast_lane.ai` Point `0` desynced from `AC_TIME_0_L/R` plane — `T2-F08-01`, `T2-F12-05`
13. `fast_lane.ai` narrow borders (`sideLeft` or `sideRight < 1.5 m`) — `T2-F08-02`, `T2-F12-06`
14. `fast_lane.ai` excessive size (`> 15,000` points) + `extraCount` corruption & stale AI bounds — `T2-F08-03`, `T2-F08-04`, `T2-F08-06`, `T2-F12-06`
15. Nested `track/track/` Content Manager ZIP rejection — `T2-F13-01`, `T2-F13-02`
16. Non-lowercase ASCII track IDs (`[a-z0-9_]+`) & `<trackId>.kn5` mismatch — `T2-F01-01`, `T2-F01-02`, `T2-F12-03`
17. Vanilla AC `WAV_PITCH=extended-0` crash vs CSP target allowance — `T2-F09-04`, `T2-F10-01`
18. Wrap-around DRS zones (`END < START`, valid!) vs out-of-range `[0,1]` — `T2-F09-05`
19. `map.ini` / `map.png` dimension mismatch, `SCALE_FACTOR <= 0`, plus `camera_facing.ini` Dummy target (`T2-F12-06`), `ac_crew.dds` override (`T2-F05-05`), low-poly staircase road (`T2-F06-04`), and 100× scale bug (`T2-F06-05`) — `T2-F18-01`, `T2-F18-02`, `T2-F09-06`

---

## 3. Test Architecture & File Layout

```text
/home/antigravity/e2e/
├── run-e2e.mjs                                        # [E1] Canonical CLI runner
├── lib/                                               # [E1] Zero-dependency harness & fixtures
│   ├── constants.mjs                                  # 23 features, coverage minimums, AC constants
│   ├── registry.mjs                                   # defineTest(), dynamic tier discovery, coverage audit
│   ├── core-loader.mjs                                # Dynamic import of packages/ac-core/dist/index.js
│   ├── fixtures.mjs                                   # Deterministic binary fixtures (KN5 v5/v6, KN5ENC, DX9/DX10 DDS, PNG, AI v7, GLB, ZIP, .actrack, TrackBundles)
│   ├── studio-server.mjs                              # Pure-Node ephemeral HTTP SPA server for apps/studio/dist
│   ├── ui-bridge.mjs                                  # Persistent NDJSON Node <-> Python Playwright bridge & UiSession
│   ├── playwright_driver.py                           # Python 3.12 Chromium WebGL2 SwiftShader daemon (Pillow tobytes() pixel probes)
│   └── self-test.mjs                                  # 5-gate --self-test implementation
├── tier1/                                             # [E2] 6 files, 120 tests (5–6 per feature × 23)
│   ├── t1-01-binary-kn5-dds-glb.test.mjs              # F03, F04, F05, F11 (21)
│   ├── t1-02-configs-csp-bundle.test.mjs              # F01, F02, F09, F10, F13 (26)
│   ├── t1-03-physics-spawns-ai-validator.test.mjs     # F06, F07, F08, F12 (21)
│   ├── t1-04-spline-lofter-assets-templates.test.mjs  # F14, F15, F16, F17, F18, F19 (30)
│   ├── t1-05-studio-creator-persistence.test.mjs      # F20, F21 (11)
│   └── t1-06-studio-existing-inspector-panels.test.mjs# F22, F23 (11)
├── tier2/                                             # [E3] 6 files, 120 tests (5–6 per feature × 23)
│   ├── t2-01-binary-kn5-dds-glb.test.mjs              # F03, F04, F05, F11 (21)
│   ├── t2-02-configs-csp-bundle.test.mjs              # F01, F02, F09, F10, F13 (26)
│   ├── t2-03-physics-spawns-ai-validator.test.mjs     # F06, F07, F08, F12 (22)
│   ├── t2-04-spline-lofter-assets-templates.test.mjs  # F14, F15, F16, F17, F18, F19 (30)
│   ├── t2-05-studio-creator-persistence.test.mjs      # F20, F21 (10)
│   └── t2-06-studio-existing-inspector-panels.test.mjs# F22, F23 (11)
├── tier3/                                             # [E4] 3 files, 26 cross-feature combination tests
│   ├── t3-01-binary-configs-validation.test.mjs       # T3-01..T3-09 (9)
│   ├── t3-02-spline-compile-assets.test.mjs           # T3-10..T3-17 (8)
│   └── t3-03-studio-cross-feature.test.mjs            # T3-18..T3-26 (9)
└── tier4/                                             # [E4] 3 files, 14 real-world end-to-end scenarios
    ├── t4-01-core-pipelines.test.mjs                  # T4-01..T4-05 (5)
    ├── t4-02-studio-create-workflows.test.mjs         # T4-06..T4-09 (4)
    └── t4-03-studio-edit-workflows.test.mjs           # T4-10..T4-14 (5)
```

### Canonical Runner Commands
- **Full harness & suite self-test (safe before M1–M4 finish building)**:
  ```bash
  node e2e/run-e2e.mjs --self-test
  ```
  Runs all 5 mandatory gates: (A) syntax & clean dynamic import of all `tier1..tier4/*.test.mjs`, (B) unique test IDs & exact coverage thresholds across all 23 features (`T1 >= 5/feature & >= 115`, `T2 >= 5/feature & >= 115`, `T3 >= 23 & all 23 features covered`, `T4 >= 12 & >= 6 UI/hybrid`), (C) byte-level self-integrity of all binary fixtures (KN5 v5/v6, KN5ENC, DX9/DX10 DDS, PNG, AI v7, ZIP, `.actrack`, TrackBundle), (D) live headless Playwright Chromium WebGL2 SwiftShader render & Pillow pixel readback probe, and (E) anti-fake-pass verification that `loadCore()` and `startStudioServer()` reject with `CoreBuildMissingError` / `StudioBuildMissingError` when built paths are absent.
  *(Pre-suite harness-only check during E1: `node e2e/run-e2e.mjs --self-test --harness-only`.)*
- **Run specific tier or full suite against built `@ac-studio/core` and `apps/studio`**:
  ```bash
  node e2e/run-e2e.mjs --tier=1
  node e2e/run-e2e.mjs --tier=2
  node e2e/run-e2e.mjs --tier=3
  node e2e/run-e2e.mjs --tier=4
  node e2e/run-e2e.mjs --tier=all
  ```
- **Additional flags**: `--filter=<pattern>`, `--json`, `--list`, `--timeout=<ms>`, `--bail`.

### Test Registration & Context Contract (`e2e/lib/registry.mjs`)
- Every test file calls `defineTest({ id, tier, features, kind, title, timeoutMs?, fn })` synchronously at top level with ZERO import-time side effects.
- Valid `kind`:
  - `'core'`: receives `{ assert, fixtures, core, tmpDir, baseUrl: null, ui: null }` (never launches Chromium or Studio HTTP server).
  - `'ui'`: receives `{ assert, fixtures, core: null, tmpDir, baseUrl, ui }` (fresh `BrowserContext` per test).
  - `'hybrid'`: receives `{ assert, fixtures, core, tmpDir, baseUrl, ui }` (BOTH `@ac-studio/core` and fresh Playwright `UiSession` — used for UI tests that generate/unpack/verify `.zip`, `.kn5`, `.ai`, `.actrack`, `.glb` via `@ac-studio/core`).
- Valid `id` patterns:
  - Tier 1/2: `/^T[12]-F(0[1-9]|1\d|2[0-3])-\d{2}$/` (e.g., `T1-F03-01`, `T2-F12-06`)
  - Tier 3/4: `/^T[34]-\d{2}$/` (e.g., `T3-01`, `T4-14`)
  - Tier 5 (M5 reserved): `/^T5-[A-Za-z0-9_-]+$/`

---

## 4. Tier 4 Real-World Application Scenarios (14 End-to-End Workloads)

1. **`T4-01` (Core)** — Club Circuit Production Pipeline: customize spline elevations/banking/kerbs/walls/pit lane + DRS/sections/cameras/CSP → compile DDS → pack/unpack CM `.zip` → binary re-parse `.kn5`/DDS/`.ai`/PNG/INIs → vanilla & CSP validation → `.glb` export.
2. **`T4-02` (Core)** — Alpine Hillclimb Point-to-Point Stage: uphill switchbacks, guardrails, A-to-B `AC_AB_START/FINISH_L/R`, non-looping `fast_lane.ai`, matched minimap, CM `.zip` round-trip.
3. **`T4-03` (Core)** — Banked Oval Speedway: steep `>=18°` banking, inner apron pit lane, outer single-sided `1WALL`, dense `1ROAD` (`<=2.2 m` rows), `<=800 m` chunks, AI camber & borders.
4. **`T4-04` (Core)** — Multi-Layout Track Authoring (`gp` + `short`): shared base `.kn5` + additive `compileOverlayKn5` + `models_gp.ini`/`models_short.ini` + per-layout `data/`/`ai/`/`ui/<layout>/` (no root `ui/ui_track.json`).
5. **`T4-05` (Core)** — Broken Legacy Mod Remediation: unpack defective KN5 v6 mod (>65k verts, zero normals, dup names, `BLACK_FLAG_TIME=0`, `PIT` before `ROAD`, `WAV_PITCH=extended-0`, `pitboxes > AC_PIT`, narrow AI borders) → sanitize + iterate auto-fixes → clean vanilla CM `.zip`.
6. **`T4-06` (Hybrid UI)** — Club Circuit Studio Authoring → Spline Fly-Through Preview → Live Validator → CM `.zip` Download & Node Binary Verification.
7. **`T4-07` (Hybrid UI)** — Alpine Hillclimb Studio A-to-B Authoring → PNG Texture Format Toggle → CM `.zip` + `.glb` Blender Download & Binary Verification.
8. **`T4-08` (Hybrid UI)** — Banked Oval Studio Authoring → Banking Edit + Pit Lane + Custom PNG Upload → Validator → CM `.zip` Binary Verification.
9. **`T4-09` (Hybrid UI)** — Full Project Persistence Lifecycle: `.actrack` save/download + Undo/Redo + IndexedDB autosave recovery across `page.reload()` + `.actrack` re-upload restoration.
10. **`T4-10` (Hybrid UI)** — Existing Track Safe Overlay Mode: import `.zip` (`overlay` default) → snap `AC_PIT`/`AC_START` → edit `surfaces.ini` → enable CSP GrassFX/RainFX/Lights → export CM `.zip` keeping base `.kn5` byte-identical.
11. **`T4-11` (Hybrid UI)** — Direct `.kn5` Unlock → Outliner/Shader (`ksPerPixelNM`) & Custom Texture Replacement → Repack CM `.zip` & Node Binary `parseKn5` Verification.
12. **`T4-12` (Hybrid UI)** — Encrypted `KN5ENC` Track Workflow: graceful `encrypted-kn5-banner` + `encrypted-readonly` badge + locked Direct Edit + non-destructive overlay spawns + CSP RainFX/Lights export preserving encrypted `.kn5` byte-for-byte.
13. **`T4-13` (Hybrid UI)** — Special-Object Road-Snapping Placer + Live Validator HUD One-Click Auto-Fix Loop until `validator-error-count === 0` + clean CM `.zip` export.
14. **`T4-14` (Hybrid UI)** — Direct Track Folder Read/Write via mocked `window.showDirectoryPicker` (`btn-import-track-folder` → edit metadata & CSP GrassFX → `btn-export-folder` → verify written directory tree).

---

## 5. Coverage Thresholds & Acceptance Gate

| Gate Criterion | Requirement |
|---|---|
| Tier 1 Feature Coverage | `>= 5` happy-path tests per feature × 23 features (`>= 115`, target `120`) |
| Tier 2 Boundary & Corner Cases | `>= 5` edge/negative tests per feature × 23 features (`>= 115`, target `120`), covering all 19 AC edge cases |
| Tier 3 Cross-Feature Combinations | `>= 23` combination tests (target `26`), every feature `F01..F23` participating in `>= 2` combos |
| Tier 4 Real-World Scenarios | `>= 12` end-to-end workloads (target `14`, including `9` Playwright WebGL2 Studio workflows) |
| Self-Test Gate (`--self-test`) | All 5 gates pass 100% (syntax, counts/coverage, binary fixtures, WebGL2 SwiftShader pixel probe, anti-fake-pass build-missing rejection) |
| Forensic Audit Gate | Independent `CLEAN` verdict (intermediate track audit scoped to `e2e/` and `TEST_INFRA.md`) |
