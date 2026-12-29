import { describe, expect, it } from 'vitest';
import {
  createStarterTemplate,
  decodePng,
  inspectPngDimensions,
  OUTLINE_PNG_HEIGHT,
  OUTLINE_PNG_WIDTH,
  parseMapIni,
  PREVIEW_PNG_HEIGHT,
  PREVIEW_PNG_WIDTH,
  renderTrackMinimap,
  samplePitLaneSpline,
  sampleTrackSpline,
  serializeMapIni,
  worldToMapPixel,
} from '../src/index.js';

describe('M2 Pure-TS Minimap & UI Rasterizer', () => {
  it('renders synchronized map.png + map.ini + 365x192 outline.png + 355x200 preview.png for closed circuit', () => {
    const club = createStarterTemplate('club_circuit');
    const frames = sampleTrackSpline(club.mainSpline, 3.0);
    const pitFrames = samplePitLaneSpline(club.mainSpline, club.pitLane!, 3.0);

    const res = renderTrackMinimap(frames, pitFrames);

    // map.ini round-trip & exact PNG dimension match
    const mapDims = inspectPngDimensions(res.mapPng);
    expect(mapDims.width).toBe(res.mapIni.width);
    expect(mapDims.height).toBe(res.mapIni.height);
    expect(res.mapIni.scaleFactor).toBeGreaterThan(0);

    const parsedIni = parseMapIni(serializeMapIni(res.mapIni));
    expect(parsedIni.width).toBe(res.mapIni.width);
    expect(parsedIni.height).toBe(res.mapIni.height);
    expect(parsedIni.scaleFactor).toBeCloseTo(res.mapIni.scaleFactor, 4);

    // Every sampled track frame must project inside margins onto opaque white track pixels!
    const decodedMap = decodePng(res.mapPng);
    // Corner pixel is transparent
    expect(decodedMap.data[3]).toBe(0);

    const stride = Math.max(1, Math.floor(frames.length / 40));
    for (let i = 0; i < frames.length; i += stride) {
      const f = frames[i]!;
      const px = worldToMapPixel(f.position[0], f.position[2], res.mapIni);
      expect(px.px).toBeGreaterThanOrEqual(res.mapIni.margin - 2);
      expect(px.px).toBeLessThanOrEqual(res.mapIni.width - res.mapIni.margin + 2);
      expect(px.py).toBeGreaterThanOrEqual(res.mapIni.margin - 2);
      expect(px.py).toBeLessThanOrEqual(res.mapIni.height - res.mapIni.margin + 2);

      const ix = Math.max(0, Math.min(decodedMap.width - 1, Math.round(px.px)));
      const iy = Math.max(0, Math.min(decodedMap.height - 1, Math.round(px.py)));
      const off = (iy * decodedMap.width + ix) * 4;
      expect(decodedMap.data[off]).toBeGreaterThan(220);
      expect(decodedMap.data[off + 1]).toBeGreaterThan(220);
      expect(decodedMap.data[off + 2]).toBeGreaterThan(220);
      expect(decodedMap.data[off + 3]).toBeGreaterThan(220);
    }

    // ui/outline.png exact 365x192 transparent RGBA with white outline pixels
    const outDecoded = decodePng(res.outlinePng);
    expect(outDecoded.width).toBe(OUTLINE_PNG_WIDTH);
    expect(outDecoded.height).toBe(OUTLINE_PNG_HEIGHT);
    expect(outDecoded.data[3]).toBe(0); // transparent corner
    let whiteOutPixels = 0;
    for (let i = 0; i < outDecoded.width * outDecoded.height; i++) {
      const off = i * 4;
      if (
        outDecoded.data[off]! > 230 &&
        outDecoded.data[off + 1]! > 230 &&
        outDecoded.data[off + 2]! > 230 &&
        outDecoded.data[off + 3]! > 200
      ) {
        whiteOutPixels++;
      }
    }
    expect(whiteOutPixels).toBeGreaterThan(400);

    // ui/preview.png exact 355x200 fully opaque stylized image
    const prevDecoded = decodePng(res.previewPng);
    expect(prevDecoded.width).toBe(PREVIEW_PNG_WIDTH);
    expect(prevDecoded.height).toBe(PREVIEW_PNG_HEIGHT);
    let minAlpha = 255;
    let brightPixels = 0;
    for (let i = 0; i < prevDecoded.width * prevDecoded.height; i++) {
      const off = i * 4;
      if (prevDecoded.data[off + 3]! < minAlpha) minAlpha = prevDecoded.data[off + 3]!;
      if (prevDecoded.data[off]! > 180 || prevDecoded.data[off + 1]! > 180) {
        brightPixels++;
      }
    }
    expect(minAlpha).toBe(255);
    expect(brightPixels).toBeGreaterThan(500);
  });

  it('does not draw a false closing line on open point-to-point splines and handles empty frames safely', () => {
    const hill = createStarterTemplate('alpine_hillclimb');
    const frames = sampleTrackSpline(hill.mainSpline, 4.0);
    const res = renderTrackMinimap(frames, undefined, { closed: false });
    const decoded = decodePng(res.mapPng);

    // Midpoint on straight chord between start (0,0) and summit (320,1605) is well off-track
    // Check a point clearly off the switchbacks (start=(0,0), end=(320,1605) -> x=160, z=200)
    const offTrack = worldToMapPixel(-120, 150, res.mapIni);
    const ix = Math.max(0, Math.min(decoded.width - 1, Math.round(offTrack.px)));
    const iy = Math.max(0, Math.min(decoded.height - 1, Math.round(offTrack.py)));
    expect(decoded.data[(iy * decoded.width + ix) * 4 + 3]).toBe(0);

    // Empty input must not throw and emits valid PNGs + scaleFactor > 0
    const empty = renderTrackMinimap([]);
    expect(empty.mapIni.scaleFactor).toBeGreaterThan(0);
    expect(inspectPngDimensions(empty.mapPng).width).toBe(empty.mapIni.width);
    expect(inspectPngDimensions(empty.outlinePng).width).toBe(OUTLINE_PNG_WIDTH);
    expect(inspectPngDimensions(empty.previewPng).width).toBe(PREVIEW_PNG_WIDTH);
  });
});
