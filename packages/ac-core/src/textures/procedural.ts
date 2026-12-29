import type { RgbaImage } from '../types/dds.js';
import {
  clamp01,
  clampByte,
  hash2DPeriodic,
  heightToNormalMap,
  mix,
  periodicFbm,
  periodicValueNoise,
  periodicWorley,
} from './noise.js';

export const STARTER_TEXTURE_SLOTS = [
  'road',
  'kerb',
  'grass',
  'sand',
  'pit',
  'wall',
] as const;

export type StarterTextureSlot = (typeof STARTER_TEXTURE_SLOTS)[number];

export interface GeneratedTexturePair {
  diffuse: RgbaImage;
  normal: RgbaImage;
}

function periodicGaussian(u: number, center: number, sigma: number): number {
  let d = u - center;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return Math.exp(-(d * d) / (sigma * sigma));
}

function generateRoadAsphalt(size: number): GeneratedTexturePair {
  const data = new Uint8ClampedArray(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 4, 4, 3, 0.5, 101);
      const streak = periodicValueNoise(u, v, 16, 2, 102);
      const agg1 = periodicValueNoise(u, v, 32, 32, 103);
      const agg2 = periodicValueNoise(u, v, 64, 64, 104);
      const micro = hash2DPeriodic(x, y, size, size, 105);
      const agg = 0.55 * agg1 + 0.3 * agg2 + 0.15 * micro;

      const tireLane =
        periodicGaussian(u, 0.28, 0.11) + periodicGaussian(u, 0.72, 0.11);
      const quartzFleck = micro > 0.96 ? 18 : 0;

      const delta =
        (macro - 0.5) * 20 +
        (streak - 0.5) * 10 +
        (agg - 0.5) * 34 -
        tireLane * 11 +
        quartzFleck;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(58 + delta);
      data[idx + 1] = clampByte(60 + delta);
      data[idx + 2] = clampByte(65 + delta * 1.02);
      data[idx + 3] = 255;

      heights[y * size + x] = clamp01(
        0.25 * macro + 0.45 * agg + 0.3 * micro - 0.08 * tireLane
      );
    }
  }

  return {
    diffuse: { width: size, height: size, data },
    normal: heightToNormalMap(heights, size, 2.2),
  };
}

function generateKerbRedWhite(size: number): GeneratedTexturePair {
  const data = new Uint8ClampedArray(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Phase-shift by +0.5 stripe so v=0 and v=1 lie cleanly in the middle of a red stripe
    const shifted = v * 4 + 0.5;
    const stripePhase = shifted % 2;
    const isRed = stripePhase < 1.0;
    const inStripe = shifted % 1;
    const seamDist = Math.min(inStripe, 1 - inStripe);
    const seamMask = seamDist < 0.045 ? clamp01(1 - seamDist / 0.045) : 0;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const concrete = periodicFbm(u, v, 8, 8, 3, 0.5, 201);
      const grain = hash2DPeriodic(x, y, size, size, 202);
      const rib = 0.5 + 0.5 * Math.cos(u * Math.PI * 16);
      const scuff = Math.pow(Math.max(0, Math.sin(u * Math.PI)), 2) * 0.12;

      const baseR = isRed ? 192 : 228;
      const baseG = isRed ? 40 : 225;
      const baseB = isRed ? 36 : 219;

      const variation = (concrete - 0.5) * 24 + (grain - 0.5) * 14;
      const scuffedR = (baseR + variation) * (1 - scuff);
      const scuffedG = (baseG + variation) * (1 - scuff);
      const scuffedB = (baseB + variation) * (1 - scuff);

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(mix(scuffedR, 70, seamMask));
      data[idx + 1] = clampByte(mix(scuffedG, 72, seamMask));
      data[idx + 2] = clampByte(mix(scuffedB, 75, seamMask));
      data[idx + 3] = 255;

      const blockHeight = mix(0.82, 0.15, seamMask);
      heights[y * size + x] = clamp01(
        blockHeight + 0.08 * rib * (1 - seamMask) + 0.08 * grain
      );
    }
  }

  return {
    diffuse: { width: size, height: size, data },
    normal: heightToNormalMap(heights, size, 3.2),
  };
}

function generateGrassTurf(size: number): GeneratedTexturePair {
  const data = new Uint8ClampedArray(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 4, 4, 4, 0.52, 301);
      const patch = periodicFbm(u, v, 8, 8, 3, 0.5, 302);
      const blade =
        0.6 * periodicValueNoise(u, v, 64, 32, 303) +
        0.4 * periodicValueNoise(u, v, 32, 64, 304);

      // Blend lush meadow green -> warm olive
      let r = mix(62, 108, patch);
      let g = mix(100, 124, patch);
      let b = mix(40, 54, patch);

      // Blend subtle thatch/soil where macro is low
      if (macro < 0.35) {
        const soilMix = clamp01((0.35 - macro) / 0.35) * 0.55;
        r = mix(r, 82, soilMix);
        g = mix(g, 74, soilMix);
        b = mix(b, 48, soilMix);
      }

      const bladeDelta = (blade - 0.5) * 32;
      const idx = (y * size + x) * 4;
      data[idx] = clampByte(r + bladeDelta * 0.8);
      data[idx + 1] = clampByte(g + bladeDelta);
      data[idx + 2] = clampByte(b + bladeDelta * 0.65);
      data[idx + 3] = 255;

      heights[y * size + x] = clamp01(0.35 * macro + 0.25 * patch + 0.4 * blade);
    }
  }

  return {
    diffuse: { width: size, height: size, data },
    normal: heightToNormalMap(heights, size, 2.8),
  };
}

function generateSandGravel(size: number): GeneratedTexturePair {
  const data = new Uint8ClampedArray(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 4, 4, 3, 0.5, 401);
      const warp = periodicFbm(u, v, 4, 4, 2, 0.5, 402);
      const rake = 0.5 + 0.5 * Math.sin(u * Math.PI * 16 + warp * 1.2);
      const w1 = periodicWorley(u, v, 24, 24, 403);
      const w2 = periodicWorley(u, v, 48, 48, 404);

      const pebble1 = 1 - clamp01(w1.f1 * 1.4);
      const pebble2 = 1 - clamp01(w2.f1 * 1.4);

      // Mix between dark pebble, warm sand, and pale quartz
      let r: number;
      let g: number;
      let b: number;
      if (w1.cellVal < 0.33) {
        r = mix(136, 178, w1.cellVal * 3);
        g = mix(124, 158, w1.cellVal * 3);
        b = mix(100, 122, w1.cellVal * 3);
      } else {
        const t = (w1.cellVal - 0.33) / 0.67;
        r = mix(178, 214, t);
        g = mix(158, 200, t);
        b = mix(122, 172, t);
      }

      const shade = (macro - 0.5) * 26 + (rake - 0.5) * 14 + (pebble1 - 0.5) * 18;
      const idx = (y * size + x) * 4;
      data[idx] = clampByte(r + shade);
      data[idx + 1] = clampByte(g + shade * 0.96);
      data[idx + 2] = clampByte(b + shade * 0.88);
      data[idx + 3] = 255;

      heights[y * size + x] = clamp01(0.3 * rake + 0.45 * pebble1 + 0.25 * pebble2);
    }
  }

  return {
    diffuse: { width: size, height: size, data },
    normal: heightToNormalMap(heights, size, 3.0),
  };
}

function generatePitAsphalt(size: number): GeneratedTexturePair {
  const data = new Uint8ClampedArray(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const vShifted = v * 4 + 0.5;
    const vCell = vShifted % 1;
    const vJointDist = Math.min(vCell, 1 - vCell);
    const tileY = Math.floor(vShifted) % 4;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const uShifted = u * 2 + 0.5;
      const uCell = uShifted % 1;
      const uJointDist = Math.min(uCell, 1 - uCell);
      const tileX = Math.floor(uShifted) % 2;

      const isJoint = uJointDist < 0.024 || vJointDist < 0.024;
      const slabOffset = (hash2DPeriodic(tileX, tileY, 2, 4, 501) - 0.5) * 12;
      const smudge = periodicFbm(u, v, 4, 4, 3, 0.5, 502);
      const grit =
        0.65 * periodicValueNoise(u, v, 48, 48, 503) +
        0.35 * hash2DPeriodic(x, y, size, size, 504);

      const base = 100 + slabOffset + (smudge - 0.5) * 18 + (grit - 0.5) * 20;
      const idx = (y * size + x) * 4;
      if (isJoint) {
        data[idx] = 52;
        data[idx + 1] = 54;
        data[idx + 2] = 58;
      } else {
        data[idx] = clampByte(base);
        data[idx + 1] = clampByte(base + 2);
        data[idx + 2] = clampByte(base + 6);
      }
      data[idx + 3] = 255;

      heights[y * size + x] = clamp01(
        (isJoint ? 0.2 : 0.78) + 0.15 * grit
      );
    }
  }

  return {
    diffuse: { width: size, height: size, data },
    normal: heightToNormalMap(heights, size, 2.4),
  };
}

function generateConcreteWall(size: number): GeneratedTexturePair {
  const data = new Uint8ClampedArray(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Periodic vertical staining band (0 at both v=0 and v=1 for seamless wrap)
    const stainBand = 0.5 - 0.5 * Math.cos(v * Math.PI * 2);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const panelU = (u * 2 + 0.5) % 1;
      const jointDist = Math.min(panelU, 1 - panelU);
      const jointMask = jointDist < 0.025 ? clamp01(1 - jointDist / 0.025) : 0;

      // Two recessed form-tie bolt dimples per panel
      const dBolt1 = Math.hypot(panelU - 0.25, v - 0.5);
      const dBolt2 = Math.hypot(panelU - 0.75, v - 0.5);
      const boltDist = Math.min(dBolt1, dBolt2);
      const boltMask = boltDist < 0.032 ? clamp01(1 - boltDist / 0.032) : 0;

      const stainNoise = periodicFbm(u, v, 8, 4, 3, 0.5, 601);
      const pores = periodicFbm(u, v, 16, 16, 3, 0.55, 602);
      const fine = hash2DPeriodic(x, y, size, size, 603);

      const stainDarken = stainBand * stainNoise * 26;
      const concreteBase =
        168 + (pores - 0.5) * 24 + (fine - 0.5) * 14 - stainDarken;

      let r = concreteBase;
      let g = concreteBase + 1;
      let b = concreteBase - 2;

      r = mix(r, 76, jointMask * 0.85);
      g = mix(g, 78, jointMask * 0.85);
      b = mix(b, 76, jointMask * 0.85);

      r = mix(r, 88, boltMask * 0.75);
      g = mix(g, 90, boltMask * 0.75);
      b = mix(b, 88, boltMask * 0.75);

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(r);
      data[idx + 1] = clampByte(g);
      data[idx + 2] = clampByte(b);
      data[idx + 3] = 255;

      let h = 0.82 + 0.14 * (0.65 * pores + 0.35 * fine);
      h = mix(h, 0.18, jointMask);
      h = mix(h, 0.28, boltMask);
      heights[y * size + x] = clamp01(h);
    }
  }

  return {
    diffuse: { width: size, height: size, data },
    normal: heightToNormalMap(heights, size, 3.0),
  };
}

/**
 * Generates raw RGBA8888 diffuse and tangent-space normal maps for a single starter slot.
 */
export function generateStarterTextureRgba(
  slot: StarterTextureSlot,
  size = 256
): GeneratedTexturePair {
  if (!Number.isInteger(size) || size < 16 || size > 1024 || (size & (size - 1)) !== 0) {
    throw new Error(
      `Starter texture size must be a power of two between 16 and 1024 (got ${size})`
    );
  }

  switch (slot) {
    case 'road':
      return generateRoadAsphalt(size);
    case 'kerb':
      return generateKerbRedWhite(size);
    case 'grass':
      return generateGrassTurf(size);
    case 'sand':
      return generateSandGravel(size);
    case 'pit':
      return generatePitAsphalt(size);
    case 'wall':
      return generateConcreteWall(size);
  }
}
