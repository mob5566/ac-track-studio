export type Point2D = [number, number];

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Simplifies a projected pixel-space polyline by dropping points closer than `minDistPx`
 * to the previously kept point while preserving start and end points.
 */
export function simplifyPixelPolyline(
  pts: readonly Point2D[],
  minDistPx = 1.25
): Point2D[] {
  if (pts.length <= 2) {
    return pts.map((p) => [p[0], p[1]]);
  }
  const minDistSq = minDistPx * minDistPx;
  const out: Point2D[] = [pts[0]!];
  let last = pts[0]!;

  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const dx = p[0] - last[0];
    const dy = p[1] - last[1];
    if (dx * dx + dy * dy >= minDistSq) {
      out.push(p);
      last = p;
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/**
 * Stamps an anti-aliased circle SDF into a coverage mask (max-blend).
 */
export function stampCircleMask(
  mask: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  aa = 1.0
): void {
  const pad = radius + aa;
  const minX = Math.max(0, Math.floor(cx - pad));
  const maxX = Math.min(width - 1, Math.ceil(cx + pad));
  const minY = Math.max(0, Math.floor(cy - pad));
  const maxY = Math.min(height - 1, Math.ceil(cy + pad));

  for (let py = minY; py <= maxY; py++) {
    const dy = py + 0.5 - cy;
    const rowOff = py * width;
    for (let px = minX; px <= maxX; px++) {
      const dx = px + 0.5 - cx;
      const d = Math.hypot(dx, dy);
      const cov = clamp01((radius + aa * 0.5 - d) / aa);
      const idx = rowOff + px;
      if (cov > mask[idx]!) {
        mask[idx] = cov;
      }
    }
  }
}

/**
 * Stamps an anti-aliased line segment capsule SDF into a coverage mask (max-blend).
 */
export function stampCapsuleMask(
  mask: Float32Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  aa = 1.0
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) {
    stampCircleMask(mask, width, height, x0, y0, radius, aa);
    return;
  }

  const invLenSq = 1 / lenSq;
  const pad = radius + aa;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + pad));

  for (let py = minY; py <= maxY; py++) {
    const qy = py + 0.5 - y0;
    const rowOff = py * width;
    for (let px = minX; px <= maxX; px++) {
      const qx = px + 0.5 - x0;
      const t = clamp01((qx * dx + qy * dy) * invLenSq);
      const cx = x0 + t * dx;
      const cy = y0 + t * dy;
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
      const cov = clamp01((radius + aa * 0.5 - d) / aa);
      const idx = rowOff + px;
      if (cov > mask[idx]!) {
        mask[idx] = cov;
      }
    }
  }
}

/**
 * Stamps a full polyline into a coverage mask with smooth round joins.
 */
export function stampPolylineMask(
  mask: Float32Array,
  width: number,
  height: number,
  pts: readonly Point2D[],
  radius: number,
  closed: boolean,
  aa = 1.0
): void {
  if (pts.length === 0) return;
  if (pts.length === 1) {
    const p = pts[0]!;
    stampCircleMask(mask, width, height, p[0], p[1], radius, aa);
    return;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    stampCapsuleMask(mask, width, height, a[0], a[1], b[0], b[1], radius, aa);
  }
  if (closed) {
    const last = pts[pts.length - 1]!;
    const first = pts[0]!;
    stampCapsuleMask(
      mask,
      width,
      height,
      last[0],
      last[1],
      first[0],
      first[1],
      radius,
      aa
    );
  }
}

/**
 * Composites a single RGBA pixel with Porter-Duff source-over blending.
 */
export function blendPixelOver(
  buf: Uint8ClampedArray,
  pixelIndex: number,
  r: number,
  g: number,
  b: number,
  alpha01: number
): void {
  if (alpha01 <= 0) return;
  const off = pixelIndex * 4;
  if (alpha01 >= 0.999) {
    buf[off] = clampByte(r);
    buf[off + 1] = clampByte(g);
    buf[off + 2] = clampByte(b);
    buf[off + 3] = 255;
    return;
  }

  const da = buf[off + 3]! / 255;
  const invSa = 1 - alpha01;
  const outA = alpha01 + da * invSa;
  if (outA <= 1e-6) return;

  const invOutA = 1 / outA;
  const outR = (r * alpha01 + buf[off]! * da * invSa) * invOutA;
  const outG = (g * alpha01 + buf[off + 1]! * da * invSa) * invOutA;
  const outB = (b * alpha01 + buf[off + 2]! * da * invSa) * invOutA;

  buf[off] = clampByte(outR);
  buf[off + 1] = clampByte(outG);
  buf[off + 2] = clampByte(outB);
  buf[off + 3] = clampByte(outA * 255);
}

/**
 * Composites a Float32 coverage mask onto an RGBA8888 buffer in a single color.
 */
export function compositeMask(
  buf: Uint8ClampedArray,
  mask: Float32Array,
  r: number,
  g: number,
  b: number,
  alpha255: number
): void {
  const aScale = alpha255 / 255;
  for (let i = 0; i < mask.length; i++) {
    const cov = mask[i]!;
    if (cov <= 0) continue;
    blendPixelOver(buf, i, r, g, b, cov * aScale);
  }
}

/**
 * Draws an anti-aliased colored line capsule directly onto an RGBA buffer.
 */
export function drawDirectCapsule(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  r: number,
  g: number,
  b: number,
  alpha255: number,
  aa = 1.0
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  const invLenSq = lenSq > 1e-8 ? 1 / lenSq : 0;
  const pad = radius + aa;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + pad));
  const aScale = alpha255 / 255;

  for (let py = minY; py <= maxY; py++) {
    const qy = py + 0.5 - y0;
    const rowOff = py * width;
    for (let px = minX; px <= maxX; px++) {
      const qx = px + 0.5 - x0;
      const t = invLenSq > 0 ? clamp01((qx * dx + qy * dy) * invLenSq) : 0;
      const cx = x0 + t * dx;
      const cy = y0 + t * dy;
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
      const cov = clamp01((radius + aa * 0.5 - d) / aa);
      if (cov > 0) {
        blendPixelOver(buf, rowOff + px, r, g, b, cov * aScale);
      }
    }
  }
}
