# AC Track Studio

A local-first 3D Assetto Corsa track creator and dual-mode map editor built with TypeScript, React 19, Three.js (WebGL2), and pure-TS binary codecs.

## Features

- **`@ac-studio/core` (`packages/ac-core`)**: Zero-DOM TypeScript library for Assetto Corsa track formats:
  - Binary `.kn5` (v5/v6 reader & v5 writer with `KN5ENC` detection, auto 65,535-vertex mesh splitting, zero-length normal sanitization, and bounding-sphere chunking)
  - Pure-TS DX9 `.dds` decoder (DXT1/DXT3/DXT5/RGBA) & mipmapped DX9 `.dds`/`.png` encoder
  - Binary `.ai` v7 (`fast_lane.ai`, `pit_lane.ai`, `ideal_line.ai`) codec
  - AC config codecs (`models*.ini`, `surfaces.ini`, `map.ini`, `ui_track.json`, `lighting.ini`, `cameras.ini`, `drs_zones.ini`, `sections.ini`, `ai_hints.ini`, `overlays.ini`, `groove.ini`, `crew.ini`, `audio_sources.ini`, `startinglights.ini`, and CSP `extension/ext_config.ini`)
  - 3D Catmull-Rom closed & point-to-point spline kernel, linked pit-lane spline, decoupled physics (`1ROAD`, `1KERB`, `1GRASS`/`1SAND`, `1PIT`, `1WALL`) vs visual (`VIS_ROAD`) geometry lofter, procedural PBR starter textures, minimap/outline/preview rasterizer, `.glb` exporter, Content Manager flat `.zip` packager, and 19-edge-case AC Compliance Validator with auto-fixes.
- **`@ac-studio/studio` (`apps/studio`)**: Browser-based 3D WebGL2 Studio:
  - **Create Mode**: 3D WebGL2 viewport (orbit/fly/spline-preview camera + physics collider overlay), synchronized 2D Top-Down Plan & Elevation/Banking Profile Graph, per-segment kerb/barrier painter, linked pit-lane authoring, 3 starter templates (*Club Circuit*, *Alpine Hillclimb*, *Banked Oval Speedway*), undo/redo, `.actrack.json`/`.actrack.zip` project persistence, and IndexedDB autosave/recovery.
  - **Edit Mode (Dual Mode)**: Non-blocking Web Worker import for track folders (File System Access API), `.zip`, and `.kn5`; `.kn5` Scene Outliner & Material/Shader/Texture Inspector; safe-by-default additive **Overlay Mode** (`overlay_<layout>.kn5` + `models_<layout>.ini`) plus explicit **Unlock Direct `.kn5` Edit** toggle (and clean non-blocking notice for encrypted `KN5ENC` tracks); road-snapping AC special-object placer (`AC_PIT_*`, `AC_START_*`, `AC_HOTLAP_START_0`, `AC_TIME_*_L/R`, `AC_AB_*`); visual data & CSP editors; live Validator HUD; and one-click Content Manager `.zip`, folder, or `.glb` export.

## Getting Started

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm -r build

# Start the Studio preview server
pnpm --filter @ac-studio/studio preview --port 4173
```

Open `http://localhost:4173` in Chrome, Edge, or Chromium (Chromium-based browsers unlock direct local track-folder I/O via the File System Access API).

## Testing

```bash
# Unit & integration tests (core + studio)
pnpm -r test

# E2E harness self-test & Tiers 1-4 (Playwright Chromium WebGL2)
node e2e/run-e2e.mjs --self-test
node e2e/run-e2e.mjs --tier=all

# Tier 5 adversarial E2E suite
node e2e/tier5/run-tier5.mjs
```
