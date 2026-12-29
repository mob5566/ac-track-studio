# Project: AC Track Studio (Assetto Corsa Map Editor)

**Status**: COMPLETE — All Milestones M1–M5 & E2E Tiers 1–5 Verified (Whole-Project Forensic Audit `CLEAN`)  
**Locked Decisions**: Round 1 (`1A–7A`) + Round 2 (`Q8A–Q12A`) — see `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`  
**Phase 0 Research**: `/home/antigravity/.agents/teamwork/orchestrator_r1/survey_synthesis.md`

---

## Architecture

Local-First Web 3D Studio built as a clean TypeScript monorepo (`pnpm` workspace) with strict separation between pure framework-agnostic codecs/geometry (`packages/ac-core`) and the interactive 3D browser studio (`apps/studio`), enabling zero-rewrite Tauri desktop wrapping or Node CLI exposure later.

- **`packages/ac-core` (`@ac-studio/core`)**: Pure TypeScript, zero DOM/browser dependencies.
  - Binary codecs: `.kn5` v5/v6 parser & v5 writer (with `KN5ENC` detection, auto 65,535-vertex splitting, zero-length normal sanitization, unique node naming, bounding-sphere calculation), DX9 `.dds` decoder (DXT1/DXT3/DXT5/RGBA) & mipmapped DX9 `.dds`/`.png` encoder (NO DX10 header), `.ai` v7 (`fast_lane.ai`, `pit_lane.ai`, `ideal_line.ai`) parser & writer.
  - Config codecs: `models.ini`/`models_<layout>.ini`, `surfaces.ini`, `map.ini`, `ui_track.json`, `lighting.ini`, `cameras.ini`, `drs_zones.ini`, `sections.ini`, `ai_hints.ini`, `overlays.ini`, `groove.ini`, `crew.ini`, `audio_sources.ini`, `startinglights.ini`, and optional CSP `extension/ext_config.ini`.
  - Export/Bundle/Validation: `.glb` (glTF 2.0 binary) exporter, Content Manager `.zip` packager/unpacker (no nested `track/track/` bug), and AC Compliance Validator covering all 19 specification edge cases with auto-fix hooks.
  - Geometry & Derivation: 3D Catmull-Rom closed/A-to-B spline kernel (elevation, banking/camber, width, per-segment kerbs/barriers), linked secondary pit-lane spline with entry/exit blend, decoupled invisible high-density physics road (`1ROAD`, ~1.5 m rows, `isRenderable=0`) + UV-mapped visual road (`VIS_ROAD`), `1KERB`, `1GRASS`/`1SAND` terrain skirt, `1PIT`, single-sided boxed `1WALL`, ≤300 m road chunking (bounding-sphere radius ≤ 800 m), procedural PBR starter texture pack (diffuse + normal maps), auto-spawn/timing-gate placement, auto-`fast_lane.ai`/`pit_lane.ai` derivation (Point 0 aligned to `AC_TIME_0`), matched `map.png`/`outline.png`/`preview.png` + `map.ini` rasterizer, and 3 starter templates (*Club Circuit*, *Alpine Hillclimb*, *Banked Oval Speedway*).
- **`apps/studio` (`@ac-studio/studio`)**: React 19 + Vite + TypeScript + Three.js (WebGL2) + Zustand + Web Workers.
  - Docked dark studio UI: 3D WebGL2 viewport (orbit/fly/spline-preview camera, transform gizmos, AC material shader approximation, wireframe & physics-collider overlay mode), synchronized 2D Top-Down Plan + Elevation/Banking Profile Graph, per-segment kerb/barrier painter, linked pit-lane authoring, undo/redo, `.actrack.json`/`.actrack.zip` project save/load + IndexedDB autosave/recovery.
  - Existing track Dual-Mode editor: AC track folder (File System Access API) & `.zip`/`.kn5` import via Web Worker, full `.kn5` Scene Outliner + Mesh/Material/Shader/Texture inspector, Safe-by-default Overlay Mode (`overlay.kn5` + `models_<layout>.ini`) + explicit "Unlock Direct `.kn5` Edit" toggle + clean non-blocking `KN5ENC` banner, AC Special-Object road-snapping placer (`AC_PIT_*`, `AC_START_*`, `AC_HOTLAP_START_0`, `AC_TIME_*_L/R`, `AC_AB_*`), visual editors for `surfaces.ini`, `ui_track.json`, `models*.ini`, `fast_lane.ai`, `map.ini`, `ext_config.ini`, live AC Compliance Validator HUD with one-click auto-fix, and one-click CM `.zip` / folder / `.glb` export.
- **`e2e/`**: Opaque-box requirement-driven E2E test suite (Tiers 1–4 + Tier 5 adversarial hardening), exercising both `@ac-studio/core` binary/compilation contracts and live headless Playwright Chromium WebGL2 studio workflows.

### Canonical Commands
- Install workspace deps: `pnpm install`
- Build all packages: `pnpm -r build`
- Unit/integration tests:
  - Core package: `pnpm --filter @ac-studio/core test`
  - Studio package: `pnpm --filter @ac-studio/studio test`
  - Full workspace unit tests: `pnpm -r test`
- Studio dev/preview server: `pnpm --filter @ac-studio/studio preview --host 127.0.0.1 --port 4173`
- E2E test runner (defined & owned by E2E Testing Track): `node e2e/run-e2e.mjs` (supports `--tier=1|2|3|4|all`)

---

## Code Layout & Exclusive Milestone Ownership

To guarantee zero write conflicts across milestones and tracks:

```text
/home/antigravity/
├── package.json                        # Root workspace scripts (Owner: M1; M3 may add studio scripts if needed)
├── pnpm-workspace.yaml                 # Workspace manifest: packages/*, apps/* (Owner: M1)
├── tsconfig.base.json                  # Shared strict TS config (Owner: M1)
├── PROJECT.md                          # Shared living architecture & milestone index (Owner: Project Orchestrator)
├── TEST_INFRA.md                       # E2E test architecture & feature matrix (Owner: E2E Testing Orchestrator)
├── TEST_READY.md                       # E2E suite completion signal (Owner: E2E Testing Orchestrator)
├── packages/ac-core/
│   ├── package.json                    # @ac-studio/core manifest (Owner: M1; M2 may add pure-TS deps if needed)
│   ├── tsconfig.json                   # (Owner: M1)
│   ├── vitest.config.ts                # (Owner: M1)
│   └── src/
│       ├── types/                      # Shared domain & project schemas (.actrack, Kn5, Ai, TrackBundle) (Owner: M1)
│       ├── kn5/                        # KN5 v5/v6 reader, v5 writer, KN5ENC detector, mesh sanitizer/splitter (Owner: M1)
│       ├── dds/                        # DX9 DDS decoder (BC1/2/3/RGBA) & mipmapped DX9 DDS + PNG encoder (Owner: M1)
│       ├── ai/                         # Binary fast_lane.ai / pit_lane.ai v7 reader & writer (Owner: M1)
│       ├── configs/                    # All AC INI/JSON/CSP ext_config.ini codecs (Owner: M1)
│       ├── glb/                        # glTF 2.0 binary (.glb) exporter (Owner: M1)
│       ├── validator/                  # AC Compliance Validator (19 edge cases + auto-fix hooks) (Owner: M1)
│       ├── bundle/                     # Virtual TrackBundle, CM .zip packager/unpacker, .actrack codec (Owner: M1)
│       ├── spline/                     # 3D Catmull-Rom closed/A-to-B spline + linked pit-lane spline (Owner: M2)
│       ├── geometry/                   # Dual physics/visual road lofter, kerbs, terrain skirt, walls, chunking (Owner: M2)
│       ├── textures/                   # Procedural PBR starter texture pack (diffuse + normal) (Owner: M2)
│       ├── minimap/                    # Pure-TS PNG rasterizer for map.png, outline.png, preview.png + map.ini (Owner: M2)
│       ├── templates/                  # 3 starter templates: Club Circuit, Alpine Hillclimb, Banked Oval (Owner: M2)
│       ├── compiler/                   # End-to-end TrackProject -> playable TrackBundle & overlay.kn5 compiler (Owner: M2)
│       └── index.ts                    # Public package barrel (Owner: M1, extended by M2)
├── apps/studio/
│   ├── package.json                    # @ac-studio/studio manifest (Owner: M3)
│   ├── index.html                      # (Owner: M3)
│   ├── vite.config.ts                  # (Owner: M3)
│   ├── tsconfig.json                   # (Owner: M3)
│   ├── vitest.config.ts                # (Owner: M3)
│   └── src/
│       ├── main.tsx                    # Entrypoint (Owner: M3)
│       ├── App.tsx                     # Root Studio shell & panel routing (Owner: M3, integrated with M4 panels)
│       ├── store/                      # Zustand state, undo/redo history, project + existing-track slices (Owner: M3, extended by M4)
│       ├── styles/                     # Dark studio CSS/tokens (Owner: M3)
│       ├── viewport/                   # Three.js WebGL2 viewport, gizmos, shaders, spline fly-through, raycast snapping (Owner: M3, extended by M4)
│       ├── editors/                    # 2D top-down plan, elevation/banking profile graph, kerb/wall/pit editors (Owner: M3)
│       ├── persistence/                # .actrack save/load + IndexedDB autosave/recovery (Owner: M3)
│       ├── workers/                    # Web Worker bridge for KN5/ZIP/compile offload (Owner: M4)
│       ├── import-export/              # File System Access API folder bridge, CM .zip / .kn5 / .glb I/O (Owner: M4)
│       ├── inspector/                  # Scene Outliner, Mesh/Material/Shader/Texture inspector, Dual-Mode Overlay/Direct UX (Owner: M4)
│       ├── data-panels/                # Visual editors: surfaces.ini, ui_track.json, models*.ini, fast_lane.ai, map.ini, ext_config.ini (Owner: M4)
│       ├── objects/                    # AC Special-Object placer (AC_PIT, AC_START, AC_HOTLAP, AC_TIME, AC_AB) (Owner: M4)
│       └── validator-hud/              # Live AC Compliance Validator HUD + one-click auto-fix actions (Owner: M4)
└── e2e/                                # Opaque-box E2E test harness & Tiers 1-4 (+ Tier 5) suites (Owner: E2E Testing Track)
```

---

## Feature Inventory

Every Phase 0 Survey feature and Round 1/Round 2 locked requirement is assigned a milestone below (zero unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Single & Multi-Layout Track Folder Spec | Strict lowercase `[a-z0-9_]+` layout (`<track_id>.kn5`, `data/`, `ai/`, `ui/`, `map.png`, `models_<layout>.ini`, `<layout>/`, `ui/<layout>/`) | M1, M4 | survey_1, 1A, 4A |
| 2 | `models.ini` / `models_<layout>.ini` Codec | Multi-KN5 `[MODEL_n]` composition (`FILE`, `POSITION`, `ROTATION`) + `[DYNAMIC_OBJECT_n]` | M1, M4 | survey_1, 4A |
| 3 | KN5 Binary v5/v6 Reader & v5 Writer | Magic `sc6969`, v6 conditional int32, textures, materials, 40B properties, pre-order tree, 44B/76B verts, `uint16` indices, auto-split ≤ 65,535 verts, unique names, zero-normal sanitization, bounding spheres, `KN5ENC` detection | M1 | survey_1, 3A, 4A |
| 4 | DX9 DDS Decoder & Mipmapped DDS/PNG Encoder | Pure-TS DX9 DDS decode (DXT1/BC1, DXT3/BC2, DXT5/BC3, RGBA/BGRA) & DX9 DDS (BC1/BC3/RGBA + full mip chain, no DX10 header) + PNG encode | M1 | survey_1, Q9A |
| 5 | Vanilla AC Shaders Support | `ksPerPixel`, `ksPerPixelAT`, `ksPerPixelAB`, `ksPerPixelNM`, `ksPerPixelMultiMap`, `ksMultilayer`, `ksMultilayer_fresnel_nm`, `ksTree`, `ksGrass`, `ksPerPixelReflection` | M1, M4 | survey_1, 7A |
| 6 | Metric Right-Handed Y-Up Space & Physics Naming | `1.0 = 1m`, `+Y` up, `+Z` fwd, `+X` left/East; `<ID><KEY>*` (`ID>=1`, `active=1`: `1ROAD`, `1KERB`, `1GRASS`, `1SAND`, `1PIT`, `1WALL`) | M1, M2 | survey_1, survey_2 |
| 7 | AC Spawn, Timing & Special Empties | `AC_PIT_0..N`, `AC_START_0..N`, `AC_HOTLAP_START_0`, `AC_TIME_0..2_L/R`, `AC_AB_START/FINISH_L/R`, `AC_CREW_0..N`, `AC_POBJECT_*`, `AC_AUDIO_*`, `KS_START_LIGHT_0..4` | M1, M2, M4 | survey_1, 5A |
| 8 | Binary `.ai` v7 (`fast_lane.ai`, `pit_lane.ai`, `ideal_line.ai`) Codec & Generator | 16B header, `N×20B` ideal pts, `int32 extraCount`, `N×72B` 18-float detail pts (`sideLeft`/`sideRight` ≥ 1.5 m at `[5],[6]`), Point 0 aligned to `AC_TIME_0`, plus `ai_hints.ini` | M1, M2, M4 | survey_1, 3A, Q10A |
| 9 | Core Track Config Codecs (`data/*.ini`, `ui/ui_track.json`) | `surfaces.ini` (`BLACK_FLAG_TIME=5` off-track, `PIT` after `ROAD`, vanilla-safe numeric `WAV_PITCH`), `map.ini`, `cameras.ini`, `drs_zones.ini` (wrap-around ok), `lighting.ini`, `sections.ini`, `overlays.ini`, `groove.ini`, `crew.ini`, `audio_sources.ini`, `startinglights.ini`, `ui_track.json` | M1, M4 | survey_1, 7A |
| 10 | Optional CSP `extension/ext_config.ini` Codec & Editor | `[INCLUDE]`, `[BASIC]`, `[GRASS_FX]`, `[RAIN_FX]`, `[LIGHT_SERIES_...]`, `[MATERIAL_ADJUSTMENT_...]`, `[SHADER_REPLACEMENT_...]`, `[MODEL_REPLACEMENT_...]` using wildcard `...` suffix safety | M1, M4 | survey_1, survey_2, 7A |
| 11 | Optional `.glb` (glTF 2.0) Exporter | Binary `.glb` export of compiled track or loaded `.kn5` scene for Blender escape hatch | M1, M4 | 3A |
| 12 | AC Compliance Validator & Auto-Fix Engine | Validates all 19 spec edge cases (65k verts, 800m radius, zero normals, duplicate names, `active=1`, `ID>=1`, sticky walls, `BLACK_FLAG_TIME`, surface order, `pitboxes` parity, Point-0 sync, AI borders/size, lowercase ASCII, vanilla `WAV_PITCH`, `map.ini`/`map.png` match) + auto-fixes | M1, M4 | survey_1, Q12A |
| 13 | Content Manager `.zip` & Track Folder Bundle I/O | Flat CM-ready `.zip` (no nested `track/track/`), track folder read/write via Chromium File System Access API, fallback upload/download | M1, M4 | 2A, 6A |
| 14 | 3D Spline Road Creator (Closed & Point-to-Point) | Catmull-Rom 3D centerline with elevation, banking/camber, variable width, per-segment left/right kerb & barrier ranges | M2, M3 | 5A, Q10A |
| 15 | Linked Secondary Pit-Lane Spline | Branching pit spline with smooth entry/exit blend, `1PIT` physics surface, auto `AC_PIT_0..N` stalls, generated `ai/pit_lane.ai` | M2, M3 | 5A, Q10A |
| 16 | Decoupled Physics/Visual Road & Chunked Geometry Lofter | Invisible smooth `1ROAD` (~1.5 m rows, `isRenderable=0`), UV-mapped `VIS_ROAD`, 3D `1KERB`, `1GRASS`/`1SAND` terrain skirt, single-sided boxed `1WALL`, chunked ≤ 300 m / ≤ 800 m radius | M2 | survey_1, survey_2, Q10A |
| 17 | Procedural PBR Starter Texture Pack & Custom Upload | Built-in tileable asphalt, kerbs, grass, gravel, pit asphalt, concrete wall (diffuse + normal) exported as mipmapped DX9 DDS (or PNG toggle) + custom PNG/DDS upload | M2, M3, M4 | Q9A |
| 18 | Matched Minimap & UI Art Generator | Pure-TS rasterization of synchronized `map.png` + `data/map.ini` + transparent `ui/outline.png` + `ui/preview.png` | M2, M4 | survey_1, 6A |
| 19 | 3 Built-In Starter Templates | One-click *Club Circuit* (closed + pit lane), *Alpine Hillclimb* (A-to-B), *Banked Oval Speedway* | M2, M3 | Q12A |
| 20 | 3D WebGL2 Studio Shell, 2D Plan & Elevation/Banking Graph | Docked dark UI, Three.js WebGL2 viewport, orbit/fly/spline-preview camera, transform gizmos, physics overlay mode, synchronized 2D plan + elevation/banking graph, undo/redo | M3 | 2A, Q10A, Q12A |
| 21 | Native `.actrack` Project Format & IndexedDB Autosave | Save/load `.actrack.json`/`.actrack.zip` editable spline projects + automatic browser IndexedDB autosave/recovery | M1, M3 | Q8A |
| 22 | Existing Track Loader & Dual-Mode `.kn5` Inspector | Web Worker `.kn5`/`.zip`/folder loader, Scene Outliner, Mesh/Material/Shader/Texture inspector, Safe-by-default Overlay Mode (`overlay.kn5` + `models_<layout>.ini`) + "Unlock Direct `.kn5` Edit" toggle + graceful `KN5ENC` banner | M4 | 1A, 4A, Q11A |
| 23 | AC Special-Object Road-Snapping Placer & Visual Data/CSP Editors | Click-to-snap spawns/timing gates onto road mesh, visual editors for `surfaces.ini`, `ui_track.json`, `models*.ini`, `fast_lane.ai`, `map.ini`, `ext_config.ini`, live Validator HUD w/ auto-fix | M4 | 4A, 6A, 7A, Q12A |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|--------------|--------|
| M1 | Core Binary Codecs, Configs & Validator | Monorepo scaffold + `packages/ac-core` binary `.kn5` v5/v6 reader & v5 writer (first cross-verifying `[VERIFY-BINARY]` offsets), DX9 DDS/PNG codec, `.ai` v7 codec, all INI/JSON/CSP codecs, `.glb` exporter, CM `.zip`/`.actrack` bundle codec, AC Compliance Validator | none | DONE (9/9 test files, 47/47 tests, 96 exports, Auditor CLEAN) |
| M2 | Parametric Track Geometry, Textures & Compiler | `packages/ac-core` 3D Catmull-Rom closed/A-to-B spline & linked pit-lane kernel, decoupled physics/visual lofter + chunking, procedural PBR textures, minimap/UI PNG rasterizer, 3 starter templates, full `TrackProject -> TrackBundle` & overlay compiler | M1 | DONE (16/16 test files, 77/77 tests, 131 exports, 0 bad CCW tris across 131,770 tris, 5/5 PASS, Auditor CLEAN) |
| M3 | 3D WebGL2 Studio & Spline Track Creator | `apps/studio` Vite/React/Three.js/Zustand shell, WebGL2 viewport + gizmos + physics overlay + spline fly-through preview, synchronized 2D plan + elevation/banking profile graph, kerb/wall/pit authoring, 3 starter templates, undo/redo, `.actrack` & IndexedDB autosave | M2 | DONE (20/20 test files, 103/103 workspace tests, SwiftShader WebGL2 45+ scenarios 0 errors, 5/5 PASS, Auditor CLEAN) |
| M4 | Existing Track Dual-Mode Editor, Data/CSP Panels & Export | `apps/studio` Web Worker `.kn5`/folder/`.zip` loader, File System Access API bridge, Scene Outliner & Material/Texture inspector, Safe Overlay + Unlock Direct `.kn5` Edit + `KN5ENC` handling, AC Special-Object road snapper, visual `surfaces.ini`/`ui_track.json`/`models*.ini`/`fast_lane.ai`/`map.ini`/`ext_config.ini` editors, live Validator HUD + one-click auto-fix, CM `.zip`/folder/`.glb` export | M3 | DONE (25/25 test files, 127/127 workspace tests, 41 live Chromium scenarios 0 errors, 5/5 PASS, Auditor CLEAN) |
| E2E | E2E Testing Track (Parallel) | Opaque-box requirement-driven test suite under `e2e/` (`TEST_INFRA.md`, Tiers 1–4 covering all 23 features, `node e2e/run-e2e.mjs`, publishes `TEST_READY.md`) | none (parallel) | DONE (`TEST_READY.md` published — 27 files, 280 tests across 23/23 features & 19/19 edge cases, 5/5 gates & 5/5 Track-Wide PASS, Auditor CLEAN) |
| M5 | Final Milestone (E2E Pass + Tier 5 Hardening) | Phase 1: pass 100% E2E tests sequentially (Tier 1 → 2 → 3 → 4); Phase 2: white-box adversarial coverage hardening (Tier 5 Challenger loop) | M4, E2E (`TEST_READY.md`) | DONE (Phase 1: 280/280 `--tier=all`, 5/5 `--self-test`, 5/5 PASS; Phase 2: 35 white-box bugs fixed `23→9→3→0`, 228/228 unit, 21/21 Tier 5 E2E, `ZERO_MATERIAL_GAPS` ×2, Whole-Project Forensic Audit `CLEAN`) |

---

## Interface Contracts

### 1. `@ac-studio/core` Public Exports (`packages/ac-core/src/index.ts`)

All pure TypeScript (`Uint8Array` / `ArrayBuffer`, zero DOM APIs):

- **KN5 Codec (`kn5/`)**:
  - `parseKn5(bytes: Uint8Array): Kn5ParseResult` — returns `{ ok: true, scene: Kn5Scene, bytesRead: number }` or `{ ok: false, encrypted: boolean, error: string }`. Strictly verifies exact EOF consumption and detects `AC_SHADERS_PATCH_KN5ENC` / encrypted v5/v6 cleanly without throwing unhandled exceptions.
  - `writeKn5(scene: Kn5Scene, options?: Kn5WriteOptions): Uint8Array` — emits KN5 v5 (`sc6969`, version `5`), auto-splits any mesh exceeding 65,535 vertices, strips degenerate triangles & zero-length normals, enforces unique node names, recomputes bounding spheres.
  - `sanitizeKn5Scene(scene: Kn5Scene): { scene: Kn5Scene; warnings: string[] }`
- **DX9 DDS & PNG Codec (`dds/`)**:
  - `decodeDds(bytes: Uint8Array): RgbaImage` (`{ width, height, data: Uint8ClampedArray, format: 'DXT1'|'DXT3'|'DXT5'|'RGBA'|'BGRA', mipCount }`)
  - `encodeDds(image: RgbaImage, options?: { format?: 'DXT1'|'DXT5'|'RGBA'; mipmaps?: boolean }): Uint8Array` (strict DX9 header, NO DX10 FourCC)
  - `encodePng(image: RgbaImage): Uint8Array` / `decodePng(bytes: Uint8Array): RgbaImage` (pure TS zlib/CRC PNG)
- **AI Spline Codec (`ai/`)**:
  - `parseAiSpline(bytes: Uint8Array): AiSpline` (v7: header, `idealPoints`, `extraCount`, `detailPoints` with named fields including `sideLeft`, `sideRight`, `radius`, `speed`, `camber`, `normal`, `forwardVector`, `grade`)
  - `writeAiSpline(spline: AiSpline): Uint8Array`
- **Config Codecs (`configs/`)**:
  - `parseSurfacesIni(text: string): SurfaceConfig[]` / `serializeSurfacesIni(surfaces: SurfaceConfig[]): string`
  - `parseModelsIni(text: string): ModelsIniConfig` / `serializeModelsIni(cfg: ModelsIniConfig): string`
  - `parseMapIni(text: string): MapIniConfig` / `serializeMapIni(cfg: MapIniConfig): string`
  - `parseUiTrackJson(text: string): UiTrackJson` / `serializeUiTrackJson(ui: UiTrackJson): string`
  - `parseLightingIni` / `serializeLightingIni`, `parseCamerasIni` / `serializeCamerasIni`, `parseDrsZonesIni` / `serializeDrsZonesIni`, `parseSectionsIni` / `serializeSectionsIni`, `parseAiHintsIni` / `serializeAiHintsIni`, `parseExtConfigIni` / `serializeExtConfigIni` (CSP)
- **GLB Exporter (`glb/`)**:
  - `exportKn5ToGlb(scene: Kn5Scene): Uint8Array` (valid glTF 2.0 binary magic `glTF`, version `2`, decodes DDS/PNG textures to PNG for Blender compatibility)
- **Validator (`validator/`)**:
  - `validateTrackBundle(bundle: TrackBundle, options?: { target?: 'vanilla'|'csp' }): ValidationReport`
  - `ValidationReport`: `{ valid: boolean, errors: ValidationIssue[], warnings: ValidationIssue[] }`, where each `ValidationIssue` has `{ code: string, severity: 'error'|'warning', message: string, path?: string, autoFixId?: string }`.
  - `applyValidationAutoFix(bundle: TrackBundle, fixId: string): TrackBundle`
- **Bundle & `.actrack` I/O (`bundle/`)**:
  - `TrackBundle`: `{ trackId: string, layoutId?: string, files: Map<string, Uint8Array> }` (paths relative to track root, e.g., `my_track.kn5`, `data/surfaces.ini`, `ai/fast_lane.ai`, `ui/ui_track.json`, `map.png`, `extension/ext_config.ini`).
  - `packTrackZip(bundle: TrackBundle, options?: { includeRootFolder?: boolean }): Uint8Array` (default `includeRootFolder: true` → `<trackId>/...` flat CM-installable zip, NEVER nested `<trackId>/<trackId>/`).
  - `unpackTrackZip(bytes: Uint8Array): TrackBundle`
  - `serializeActrackProject(project: TrackProject): Uint8Array` / `parseActrackProject(bytes: Uint8Array): TrackProject`
- **Spline, Geometry, Textures, Minimap, Templates & Compiler (`M2`)**:
  - `sampleTrackSpline(spline: RoadSpline, stepMeters: number): SplineFrame[]` (right-handed Y-up: `position`, `tangent`, `normal`, `binormal`, `width`, `bankingRad`, `s`, `t`)
  - `compileTrackProject(project: TrackProject, options?: CompileOptions): CompiledTrackResult` — returns `{ bundle: TrackBundle, mainScene: Kn5Scene, validation: ValidationReport, stats: CompileStats }`.
  - `compileOverlayKn5(overlayObjects: OverlayObject[], baseTrackId: string, layoutId: string, existingModelsIni?: ModelsIniConfig): { overlayKn5: Uint8Array, modelsIniText: string, scene: Kn5Scene }`
  - `generateStarterTextures(format: 'dds'|'png'): Map<string, Uint8Array>`
  - `renderTrackMinimap(frames: SplineFrame[], pitFrames?: SplineFrame[]): { mapPng: Uint8Array, mapIni: MapIniConfig, outlinePng: Uint8Array, previewPng: Uint8Array }`
  - `STARTER_TEMPLATES`: `['club_circuit', 'alpine_hillclimb', 'banked_oval']` via `createStarterTemplate(id: StarterTemplateId): TrackProject`

### 2. `apps/studio` Stable UI Contracts (for Opaque-Box E2E Tests)

All major interactive Studio controls expose deterministic `data-testid` attributes:
- Root & Mode Switcher:
  - `studio-app`, `viewport-canvas`, `mode-create-btn`, `mode-edit-btn`
  - `template-select`, `template-load-btn` (`club_circuit`, `alpine_hillclimb`, `banked_oval`)
- Project & Track I/O:
  - `btn-save-actrack`, `input-load-actrack`, `btn-import-track-zip`, `input-import-track-zip`, `btn-import-track-folder`
  - `btn-export-cm-zip`, `btn-export-folder`, `btn-export-glb`, `export-texture-format-select` (`dds` | `png`)
  - `autosave-status`
- Spline & Authoring Controls:
  - `plan-2d-canvas`, `elevation-profile-canvas`, `btn-add-node`, `btn-delete-node`, `toggle-closed-loop`, `toggle-pit-lane`, `toggle-physics-overlay`, `btn-flythrough-preview`, `btn-undo`, `btn-redo`
  - `node-inspector-x`, `node-inspector-y`, `node-inspector-z`, `node-inspector-width`, `node-inspector-banking`
  - `btn-add-kerb-range`, `btn-add-wall-range`
- Dual-Mode Existing Track & Inspector:
  - `edit-mode-badge` (`overlay` | `direct` | `encrypted-readonly`), `btn-toggle-direct-edit`, `encrypted-kn5-banner`
  - `scene-outliner`, `outliner-node-<name>`, `material-inspector`, `material-shader-select`, `texture-upload-input`
  - `btn-place-ac-object`, `ac-object-type-select` (`AC_PIT`, `AC_START`, `AC_HOTLAP_START`, `AC_TIME_0`, `AC_TIME_1`, `AC_TIME_2`, `AC_AB_START`, `AC_AB_FINISH`)
- Data & CSP Panels (Tabs):
  - `tab-spline`, `tab-outliner`, `tab-surfaces`, `tab-ui-meta`, `tab-models`, `tab-ai`, `tab-csp`, `tab-validator`
  - `surfaces-add-btn`, `ui-track-name-input`, `ui-track-pitboxes-input`, `csp-enable-grassfx`, `csp-enable-rainfx`, `csp-enable-lights`
- Validator HUD:
  - `validator-status-badge`, `validator-error-count`, `validator-warning-count`, `validator-issue-list`, `validator-autofix-btn-<code_or_id>`

### 3. Critical Binary Verification Gate (M1 Step 0)

Before finalizing `packages/ac-core/src/kn5/` and `packages/ac-core/src/ai/` writers, M1's Explorers / Spec Miner MUST cross-verify all `[VERIFY-BINARY]` details from Phase 0 (`spec_miner_survey_1`):
1. Exact KN5 v5 vs v6 `depthMode` (`int32`) presence/position and 40-byte material property struct (`valueA: f32`, `valueB: f32[2]`, `valueC: f32[3]`, `valueD: f32[4]`).
2. Exact KN5 Dummy 4×4 matrix layout (row-major DirectX style, translation at `[12, 13, 14]`), Mesh vertex 44B layout (`pos`, `normal`, `uv`, `tangent`), SkinnedMesh 76B layout, UV V-axis convention, and DX11 front-face triangle winding.
3. Exact 18-float ordering in `fast_lane.ai` v7 extra detail records (including `int32 extraCount` prefix and `sideLeft`/`sideRight` at indices `[5]` & `[6]`).
4. Exact `data/crew.ini` and `data/overlays.ini` section/key names.
