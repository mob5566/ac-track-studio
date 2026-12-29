import { worldToMapPixel } from '../configs/map-ini.js';
import { encodePng } from '../dds/png.js';
import type { MapIniConfig } from '../types/configs.js';
import type { SplineFrame } from '../types/project.js';
import {
  blendPixelOver,
  compositeMask,
  drawDirectCapsule,
  type Point2D,
  simplifyPixelPolyline,
  stampCapsuleMask,
  stampPolylineMask,
} from './rasterizer.js';

export const OUTLINE_PNG_WIDTH = 365;
export const OUTLINE_PNG_HEIGHT = 192;
export const PREVIEW_PNG_WIDTH = 355;
export const PREVIEW_PNG_HEIGHT = 200;

export interface RenderedMinimapResult {
  mapPng: Uint8Array;
  mapIni: MapIniConfig;
  outlinePng: Uint8Array;
  previewPng: Uint8Array;
}

export interface RenderMinimapOptions {
  /** Maximum pixel dimension for map.png (default 1024). */
  maxSize?: number;
  /** Margin in pixels around track bounds in map.png (default 20). */
  margin?: number;
  /** DRAWING_SIZE in map.ini and base track stroke width in map.png (default 10). */
  drawingSize?: number;
  /** Explicit closed-loop flag; auto-detected from endpoint proximity if omitted. */
  closed?: boolean;
}

function detectClosedLoop(
  frames: readonly SplineFrame[],
  explicitClosed?: boolean
): boolean {
  if (explicitClosed !== undefined) return explicitClosed;
  if (frames.length < 3) return false;

  let stepSum = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!.position;
    const b = frames[i]!.position;
    stepSum += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const avgStep = stepSum / (frames.length - 1);
  const first = frames[0]!.position;
  const last = frames[frames.length - 1]!.position;
  const endGap = Math.hypot(
    last[0] - first[0],
    last[1] - first[1],
    last[2] - first[2]
  );

  return endGap <= Math.max(25, avgStep * 3.5);
}

function getStartPerpXZ(frames: readonly SplineFrame[]): [number, number] {
  const f0 = frames[0]!;
  let tx = f0.tangent[0];
  let tz = f0.tangent[2];
  let len = Math.hypot(tx, tz);
  if (len < 1e-5 && frames.length >= 2) {
    tx = frames[1]!.position[0] - f0.position[0];
    tz = frames[1]!.position[2] - f0.position[2];
    len = Math.hypot(tx, tz);
  }
  if (len < 1e-5) {
    return [1, 0];
  }
  const ux = tx / len;
  const uz = tz / len;
  return [-uz, ux];
}

function renderEmptyPreview(): Uint8Array {
  const w = PREVIEW_PNG_WIDTH;
  const h = PREVIEW_PNG_HEIGHT;
  const data = new Uint8ClampedArray(w * h * 4);
  fillStudioPreviewBackground(data, w, h);
  drawCardBorder(data, w, h);
  return encodePng({ width: w, height: h, data });
}

function fillStudioPreviewBackground(
  data: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const cx = w * 0.5;
  const cy = h * 0.48;
  const maxR = Math.hypot(cx, cy);

  for (let y = 0; y < h; y++) {
    const fy = y / Math.max(1, h - 1);
    const baseR = 16 + fy * 12;
    const baseG = 22 + fy * 14;
    const baseB = 33 + fy * 17;
    const isGridY = y % 24 === 0;

    for (let x = 0; x < w; x++) {
      const dist = Math.hypot(x - cx, y - cy) / maxR;
      const glow = Math.max(0, 1 - dist * 1.15);
      const g2 = glow * glow;

      let r = baseR + g2 * 18;
      let g = baseG + g2 * 24;
      let b = baseB + g2 * 32;

      if (isGridY || x % 24 === 0) {
        r = r * 0.72 + 52 * 0.28;
        g = g * 0.72 + 68 * 0.28;
        b = b * 0.72 + 92 * 0.28;
      }

      const off = (y * w + x) * 4;
      data[off] = Math.round(r);
      data[off + 1] = Math.round(g);
      data[off + 2] = Math.round(b);
      data[off + 3] = 255;
    }
  }
}

function drawCardBorder(data: Uint8ClampedArray, w: number, h: number): void {
  for (let x = 0; x < w; x++) {
    const topOff = x * 4;
    const botOff = ((h - 1) * w + x) * 4;
    data[topOff] = 62;
    data[topOff + 1] = 76;
    data[topOff + 2] = 98;
    data[topOff + 3] = 255;
    data[botOff] = 62;
    data[botOff + 1] = 76;
    data[botOff + 2] = 98;
    data[botOff + 3] = 255;
  }
  for (let y = 0; y < h; y++) {
    const leftOff = (y * w) * 4;
    const rightOff = (y * w + w - 1) * 4;
    data[leftOff] = 62;
    data[leftOff + 1] = 76;
    data[leftOff + 2] = 98;
    data[leftOff + 3] = 255;
    data[rightOff] = 62;
    data[rightOff + 1] = 76;
    data[rightOff + 2] = 98;
    data[rightOff + 3] = 255;
  }
}

function elevationColor(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.5) {
    const u = c * 2;
    // Cyan (#38bdf8) -> Emerald (#34d399)
    return [
      Math.round(56 + (52 - 56) * u),
      Math.round(189 + (211 - 189) * u),
      Math.round(248 + (153 - 248) * u),
    ];
  }
  const u = (c - 0.5) * 2;
  // Emerald (#34d399) -> Amber (#f59e0b)
  return [
    Math.round(52 + (245 - 52) * u),
    Math.round(211 + (158 - 211) * u),
    Math.round(153 + (11 - 153) * u),
  ];
}

/**
 * Pure-TS software rasterizer producing synchronized `map.png`, `data/map.ini`,
 * `ui/outline.png` (365x192 transparent), and `ui/preview.png` (355x200 stylized).
 */
export function renderTrackMinimap(
  frames: readonly SplineFrame[],
  pitFrames?: readonly SplineFrame[],
  options?: RenderMinimapOptions
): RenderedMinimapResult {
  const rawMaxSize = options?.maxSize;
  const maxSize =
    typeof rawMaxSize === 'number' && Number.isFinite(rawMaxSize)
      ? Math.max(128, Math.min(4096, Math.round(rawMaxSize)))
      : 1024;
  const rawMargin = options?.margin;
  const parsedMargin =
    typeof rawMargin === 'number' && Number.isFinite(rawMargin)
      ? Math.max(8, Math.min(256, Math.round(rawMargin)))
      : 20;
  const margin = Math.min(parsedMargin, Math.max(8, Math.floor(maxSize / 3)));
  const rawDrawingSize = options?.drawingSize;
  const drawingSize =
    typeof rawDrawingSize === 'number' && Number.isFinite(rawDrawingSize)
      ? Math.max(2, Math.min(100, rawDrawingSize))
      : 10;

  const sanitizeFrameList = (list?: readonly SplineFrame[]): SplineFrame[] => {
    if (!list || list.length === 0) return [];
    const out: SplineFrame[] = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i]!;
      if (
        !f ||
        !Number.isFinite(f.position[0]) ||
        !Number.isFinite(f.position[2])
      ) {
        continue;
      }
      const y = Number.isFinite(f.position[1]) ? f.position[1] : 0;
      const width =
        Number.isFinite(f.width) && f.width > 0 ? f.width : 12;
      const tx = Number.isFinite(f.tangent[0]) ? f.tangent[0] : 0;
      const ty = Number.isFinite(f.tangent[1]) ? f.tangent[1] : 0;
      const tz = Number.isFinite(f.tangent[2]) ? f.tangent[2] : 1;
      out.push({
        ...f,
        position: [f.position[0], y, f.position[2]],
        tangent: [tx, ty, tz],
        width,
      });
    }
    return out;
  };

  const cleanFrames = sanitizeFrameList(frames);
  const cleanPitFrames = sanitizeFrameList(pitFrames);

  if (cleanFrames.length === 0) {
    const mapIni: MapIniConfig = {
      width: 64,
      height: 64,
      margin,
      scaleFactor: 1,
      maxSize: Math.max(1600, maxSize),
      xOffset: 32,
      zOffset: 32,
      drawingSize,
    };
    return {
      mapPng: encodePng({
        width: 64,
        height: 64,
        data: new Uint8ClampedArray(64 * 64 * 4),
      }),
      mapIni,
      outlinePng: encodePng({
        width: OUTLINE_PNG_WIDTH,
        height: OUTLINE_PNG_HEIGHT,
        data: new Uint8ClampedArray(OUTLINE_PNG_WIDTH * OUTLINE_PNG_HEIGHT * 4),
      }),
      previewPng: renderEmptyPreview(),
    };
  }

  const isClosed = detectClosedLoop(cleanFrames, options?.closed);
  const hasPit = cleanPitFrames.length >= 2;

  // 1. Compute combined world XZ & Y bounds
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let widthSum = 0;

  const includeBounds = (list: readonly SplineFrame[], countWidth: boolean): void => {
    for (let i = 0; i < list.length; i++) {
      const f = list[i]!;
      const halfW = Math.max(2, f.width * 0.5);
      const x = f.position[0];
      const y = f.position[1];
      const z = f.position[2];
      if (x - halfW < minX) minX = x - halfW;
      if (x + halfW > maxX) maxX = x + halfW;
      if (z - halfW < minZ) minZ = z - halfW;
      if (z + halfW > maxZ) maxZ = z + halfW;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (countWidth) widthSum += f.width;
    }
  };

  includeBounds(cleanFrames, true);
  if (hasPit) {
    includeBounds(cleanPitFrames, false);
  }

  const avgWidth = widthSum / cleanFrames.length;
  const worldW = Math.max(10, maxX - minX);
  const worldH = Math.max(10, maxZ - minZ);
  const elevSpan = Math.max(0, maxY - minY);

  // 2. Compute exact synchronized map.ini parameters
  const avail = Math.max(32, maxSize - 2 * margin);
  const rawScale = Math.max(worldW, worldH) / avail;
  const scaleFactor = Math.max(0.25, Math.ceil(rawScale * 10000) / 10000);

  const mapW = Math.max(
    64,
    Math.min(maxSize, Math.ceil(worldW / scaleFactor) + 2 * margin)
  );
  const mapH = Math.max(
    64,
    Math.min(maxSize, Math.ceil(worldH / scaleFactor) + 2 * margin)
  );

  const padX = (mapW - worldW / scaleFactor) * 0.5;
  const padZ = (mapH - worldH / scaleFactor) * 0.5;
  const xOffset = Math.round((-minX + padX * scaleFactor) * 10000) / 10000;
  const zOffset = Math.round((-minZ + padZ * scaleFactor) * 10000) / 10000;

  const mapIni: MapIniConfig = {
    width: mapW,
    height: mapH,
    margin,
    scaleFactor,
    maxSize: Math.max(1600, maxSize),
    xOffset,
    zOffset,
    drawingSize,
  };

  const [perpX, perpZ] = getStartPerpXZ(cleanFrames);

  // 3. Rasterize map.png using M1's exact worldToMapPixel formula
  const mapPtsRaw: Point2D[] = new Array(cleanFrames.length);
  for (let i = 0; i < cleanFrames.length; i++) {
    const f = cleanFrames[i]!;
    const p = worldToMapPixel(f.position[0], f.position[2], mapIni);
    mapPtsRaw[i] = [p.px, p.py];
  }
  const mapPts = simplifyPixelPolyline(mapPtsRaw, 1.25);

  const pitMapPts: Point2D[] = [];
  if (hasPit) {
    const rawPit: Point2D[] = new Array(cleanPitFrames.length);
    for (let i = 0; i < cleanPitFrames.length; i++) {
      const f = cleanPitFrames[i]!;
      const p = worldToMapPixel(f.position[0], f.position[2], mapIni);
      rawPit[i] = [p.px, p.py];
    }
    pitMapPts.push(...simplifyPixelPolyline(rawPit, 1.25));
  }

  const mapBuf = new Uint8ClampedArray(mapW * mapH * 4);
  const mapMask = new Float32Array(mapW * mapH);
  const mainRadius = Math.max(
    3.0,
    Math.min(10.0, Math.max(drawingSize * 0.45, (avgWidth / scaleFactor) * 0.5))
  );
  const pitRadius = Math.max(2.0, mainRadius * 0.62);

  // Layer 1: dark outer halo for HUD contrast
  stampPolylineMask(mapMask, mapW, mapH, mapPts, mainRadius + 1.75, isClosed);
  compositeMask(mapBuf, mapMask, 18, 22, 28, 175);

  // Layer 2: pit lane (if enabled)
  if (pitMapPts.length >= 2) {
    mapMask.fill(0);
    stampPolylineMask(mapMask, mapW, mapH, pitMapPts, pitRadius + 1.25, false);
    compositeMask(mapBuf, mapMask, 18, 22, 28, 160);

    mapMask.fill(0);
    stampPolylineMask(mapMask, mapW, mapH, pitMapPts, pitRadius, false);
    compositeMask(mapBuf, mapMask, 212, 220, 232, 235);
  }

  // Layer 3: main track body in pure white
  mapMask.fill(0);
  stampPolylineMask(mapMask, mapW, mapH, mapPts, mainRadius, isClosed);
  compositeMask(mapBuf, mapMask, 255, 255, 255, 255);

  // Layer 4: flanking start/finish red accent ticks outside the white track centerline
  const sfMap = mapPtsRaw[0]!;
  const tickIn = mainRadius + 1.2;
  const tickOut = mainRadius + 5.2;
  drawDirectCapsule(
    mapBuf,
    mapW,
    mapH,
    sfMap[0] + perpX * tickIn,
    sfMap[1] + perpZ * tickIn,
    sfMap[0] + perpX * tickOut,
    sfMap[1] + perpZ * tickOut,
    1.25,
    235,
    58,
    52,
    255
  );
  drawDirectCapsule(
    mapBuf,
    mapW,
    mapH,
    sfMap[0] - perpX * tickIn,
    sfMap[1] - perpZ * tickIn,
    sfMap[0] - perpX * tickOut,
    sfMap[1] - perpZ * tickOut,
    1.25,
    235,
    58,
    52,
    255
  );

  const mapPng = encodePng({ width: mapW, height: mapH, data: mapBuf });

  // 4. Rasterize ui/outline.png (EXACT 365x192 transparent RGBA)
  const outW = OUTLINE_PNG_WIDTH;
  const outH = OUTLINE_PNG_HEIGHT;
  const outBuf = new Uint8ClampedArray(outW * outH * 4);
  const outMask = new Float32Array(outW * outH);
  const outPad = 16;
  const outScale = Math.min(
    (outW - 2 * outPad) / worldW,
    (outH - 2 * outPad) / worldH
  );
  const midX = (minX + maxX) * 0.5;
  const midZ = (minZ + maxZ) * 0.5;

  const projectOutline = (x: number, z: number): Point2D => [
    outW * 0.5 + (x - midX) * outScale,
    outH * 0.5 + (z - midZ) * outScale,
  ];

  const outPtsRaw: Point2D[] = cleanFrames.map((f) =>
    projectOutline(f.position[0], f.position[2])
  );
  const outPts = simplifyPixelPolyline(outPtsRaw, 1.0);

  if (hasPit) {
    const pitOutPts = simplifyPixelPolyline(
      cleanPitFrames.map((f) => projectOutline(f.position[0], f.position[2])),
      1.0
    );
    stampPolylineMask(outMask, outW, outH, pitOutPts, 1.8, false);
    compositeMask(outBuf, outMask, 215, 220, 228, 215);
    outMask.fill(0);
  }

  stampPolylineMask(outMask, outW, outH, outPts, 3.2, isClosed);
  // Start/finish perpendicular tick
  const sfOut = outPtsRaw[0]!;
  stampCapsuleMask(
    outMask,
    outW,
    outH,
    sfOut[0] - perpX * 7.5,
    sfOut[1] - perpZ * 7.5,
    sfOut[0] + perpX * 7.5,
    sfOut[1] + perpZ * 7.5,
    1.1
  );
  compositeMask(outBuf, outMask, 255, 255, 255, 255);

  const outlinePng = encodePng({ width: outW, height: outH, data: outBuf });

  // 5. Rasterize ui/preview.png (EXACT 355x200 opaque stylized preview)
  const prevW = PREVIEW_PNG_WIDTH;
  const prevH = PREVIEW_PNG_HEIGHT;
  const prevBuf = new Uint8ClampedArray(prevW * prevH * 4);
  const prevMask = new Float32Array(prevW * prevH);
  fillStudioPreviewBackground(prevBuf, prevW, prevH);

  // Subtle 2.5D projection with Z tilt and elevation lift
  const zTilt = 0.86;
  const elevLiftPx = elevSpan > 1.0 ? 14.0 : 0.0;
  const prevPadX = 24;
  const prevPadY = 22;
  const availPrevW = prevW - 2 * prevPadX;
  const availPrevH = prevH - 2 * prevPadY - elevLiftPx;
  const prevScale = Math.min(availPrevW / worldW, availPrevH / (worldH * zTilt));

  const projectPreview = (x: number, y: number, z: number): Point2D => {
    const elevNorm = elevSpan > 1e-3 ? (y - minY) / elevSpan : 0;
    return [
      prevW * 0.5 + (x - midX) * prevScale,
      prevH * 0.5 + elevLiftPx * 0.35 + (z - midZ) * zTilt * prevScale - elevNorm * elevLiftPx,
    ];
  };

  const prevPtsRaw: Point2D[] = cleanFrames.map((f) =>
    projectPreview(f.position[0], f.position[1], f.position[2])
  );
  const prevPts = simplifyPixelPolyline(prevPtsRaw, 1.0);

  // Layer 1: muted terrain runoff halo
  stampPolylineMask(prevMask, prevW, prevH, prevPts, 10.5, isClosed);
  compositeMask(prevBuf, prevMask, 44, 74, 54, 105);

  // Layer 2: soft drop shadow
  prevMask.fill(0);
  const shadowPts: Point2D[] = prevPts.map((p) => [p[0] + 2.5, p[1] + 4.0]);
  stampPolylineMask(prevMask, prevW, prevH, shadowPts, 5.8, isClosed);
  compositeMask(prevBuf, prevMask, 6, 9, 14, 175);

  // Layer 3: pit lane (if enabled)
  if (hasPit) {
    const pitPrevPts = simplifyPixelPolyline(
      cleanPitFrames.map((f) =>
        projectPreview(f.position[0], f.position[1], f.position[2])
      ),
      1.0
    );
    prevMask.fill(0);
    stampPolylineMask(prevMask, prevW, prevH, pitPrevPts, 4.2, false);
    compositeMask(prevBuf, prevMask, 20, 24, 32, 230);

    prevMask.fill(0);
    stampPolylineMask(prevMask, prevW, prevH, pitPrevPts, 2.6, false);
    compositeMask(prevBuf, prevMask, 124, 152, 186, 245);
  }

  // Layer 4: outer kerb/edge casing + dark asphalt tarmac
  prevMask.fill(0);
  stampPolylineMask(prevMask, prevW, prevH, prevPts, 5.4, isClosed);
  compositeMask(prevBuf, prevMask, 228, 234, 242, 255);

  prevMask.fill(0);
  stampPolylineMask(prevMask, prevW, prevH, prevPts, 3.8, isClosed);
  compositeMask(prevBuf, prevMask, 48, 54, 64, 255);

  // Layer 4b: elevation-tinted racing centerline
  const stepStride = Math.max(1, Math.floor(cleanFrames.length / 240));
  for (let i = 0; i < cleanFrames.length - 1; i += stepStride) {
    const nextIdx = Math.min(cleanFrames.length - 1, i + stepStride);
    const p0 = prevPtsRaw[i]!;
    const p1 = prevPtsRaw[nextIdx]!;
    const elevNorm =
      elevSpan > 1.0
        ? ((cleanFrames[i]!.position[1] + cleanFrames[nextIdx]!.position[1]) * 0.5 - minY) /
          elevSpan
        : 0;
    const [cr, cg, cb] = elevationColor(elevNorm);
    drawDirectCapsule(prevBuf, prevW, prevH, p0[0], p0[1], p1[0], p1[1], 1.3, cr, cg, cb, 235);
  }

  // Layer 5: Start/Finish red+white bar
  const sfPrev = prevPtsRaw[0]!;
  drawDirectCapsule(
    prevBuf,
    prevW,
    prevH,
    sfPrev[0] - perpX * 8,
    sfPrev[1] - perpZ * 8,
    sfPrev[0] + perpX * 8,
    sfPrev[1] + perpZ * 8,
    1.8,
    239,
    68,
    68,
    255
  );
  drawDirectCapsule(
    prevBuf,
    prevW,
    prevH,
    sfPrev[0] - perpX * 5,
    sfPrev[1] - perpZ * 5,
    sfPrev[0] + perpX * 5,
    sfPrev[1] + perpZ * 5,
    0.95,
    255,
    255,
    255,
    255
  );

  // Layer 6: crisp 1px card border & guarantee full opacity everywhere
  drawCardBorder(prevBuf, prevW, prevH);
  for (let i = 3; i < prevBuf.length; i += 4) {
    prevBuf[i] = 255;
  }

  // Suppress unused import warning if blendPixelOver wasn't needed directly
  void blendPixelOver;

  const previewPng = encodePng({ width: prevW, height: prevH, data: prevBuf });

  return {
    mapPng,
    mapIni,
    outlinePng,
    previewPng,
  };
}
