import {
  createDefaultSurfaces,
  createSplineEvaluator,
  type CustomTextureAsset,
  type PitLaneSpline,
  type RoadSpline,
  type SegmentRange,
  type SplineNode,
  type TrackProject,
} from '@ac-studio/core';
import { DOMAIN_BOUNDS } from './types';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clampFinite(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

export function clampIntFinite(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  const clamped = clampFinite(value, min, max, fallback);
  return Math.round(clamped);
}

export function sanitizeSide(side: unknown, fallback: 'left' | 'right' | 'both' = 'right'): 'left' | 'right' | 'both' {
  if (side === 'left' || side === 'right' || side === 'both') {
    return side;
  }
  return fallback;
}

export function sanitizePitSide(side: unknown, fallback: 'left' | 'right' = 'right'): 'left' | 'right' {
  if (side === 'left' || side === 'right') {
    return side;
  }
  return fallback;
}

export function sanitizeSplineNode(node: SplineNode, fallbackIndex: number): SplineNode {
  return {
    id: typeof node.id === 'string' && node.id.trim().length > 0 ? node.id : `node_${fallbackIndex}`,
    x: clampFinite(node.x, DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, 0),
    y: clampFinite(node.y, DOMAIN_BOUNDS.coordY.min, DOMAIN_BOUNDS.coordY.max, 0),
    z: clampFinite(node.z, DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, fallbackIndex * 40),
    width: clampFinite(node.width, DOMAIN_BOUNDS.width.min, DOMAIN_BOUNDS.width.max, 12),
    bankingDeg: clampFinite(node.bankingDeg, DOMAIN_BOUNDS.bankingDeg.min, DOMAIN_BOUNDS.bankingDeg.max, 0),
  };
}

export function sanitizeSegmentRange(
  range: SegmentRange,
  kind: 'kerb' | 'wall',
  fallbackIndex: number,
): SegmentRange {
  const id =
    typeof range.id === 'string' && range.id.trim().length > 0
      ? range.id
      : `${kind}_${fallbackIndex}`;
  const startT = clampFinite(range.startT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, 0);
  const endT = clampFinite(range.endT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, 0.08);
  const side = sanitizeSide(range.side, kind === 'kerb' ? 'right' : 'left');

  const result: SegmentRange = {
    id,
    startT,
    endT,
    side,
  };

  if (kind === 'kerb') {
    result.width = clampFinite(
      range.width ?? 1.2,
      DOMAIN_BOUNDS.kerbWidth.min,
      DOMAIN_BOUNDS.kerbWidth.max,
      1.2,
    );
    if (range.height !== undefined) {
      result.height = clampFinite(
        range.height,
        DOMAIN_BOUNDS.kerbHeight.min,
        DOMAIN_BOUNDS.kerbHeight.max,
        0.08,
      );
    }
  } else {
    result.height = clampFinite(
      range.height ?? 1.2,
      DOMAIN_BOUNDS.wallHeight.min,
      DOMAIN_BOUNDS.wallHeight.max,
      1.2,
    );
    if (range.width !== undefined) {
      result.width = clampFinite(
        range.width,
        DOMAIN_BOUNDS.wallSetback.min,
        DOMAIN_BOUNDS.wallSetback.max,
        2.4,
      );
    }
  }

  if (typeof range.style === 'string' && range.style.length > 0) {
    result.style = range.style;
  }

  return result;
}

export function createDefaultPitLane(closed: boolean): PitLaneSpline {
  return {
    enabled: false,
    entryT: closed ? 0.91 : 0.05,
    exitT: closed ? 0.09 : 0.22,
    side: 'right',
    width: 8,
    stallCount: 8,
    stallSpacing: 14,
    nodes: [],
  };
}

export function sanitizePitLane(pitLane: PitLaneSpline | undefined, closed: boolean): PitLaneSpline {
  const base = pitLane ?? createDefaultPitLane(closed);
  return {
    enabled: Boolean(base.enabled),
    entryT: clampFinite(base.entryT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, closed ? 0.91 : 0.05),
    exitT: clampFinite(base.exitT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, closed ? 0.09 : 0.22),
    side: sanitizePitSide(base.side, 'right'),
    width: clampFinite(base.width, DOMAIN_BOUNDS.pitWidth.min, DOMAIN_BOUNDS.pitWidth.max, 8),
    stallCount: clampIntFinite(
      base.stallCount,
      DOMAIN_BOUNDS.pitStallCount.min,
      DOMAIN_BOUNDS.pitStallCount.max,
      8,
    ),
    stallSpacing: clampFinite(
      base.stallSpacing,
      DOMAIN_BOUNDS.pitStallSpacing.min,
      DOMAIN_BOUNDS.pitStallSpacing.max,
      14,
    ),
    nodes: Array.isArray(base.nodes)
      ? base.nodes
          .filter((node): node is SplineNode => isPlainObject(node))
          .map((node, i) => sanitizeSplineNode(node, i))
      : [],
  };
}

/**
 * Computes the effective lateral offset (meters from main spline centerline)
 * for a pit lane, either from its interior nodes or from default clearance.
 */
export function computePitLateralOffset(mainSpline: RoadSpline, pitLane?: PitLaneSpline): number {
  const fallbackWidth = mainSpline.nodes[0]?.width ?? 12;
  const pitWidth = pitLane?.width ?? 8;
  const defaultOffset = clampFinite(
    fallbackWidth * 0.5 + pitWidth * 0.5 + 4.0,
    DOMAIN_BOUNDS.pitLateralOffset.min,
    DOMAIN_BOUNDS.pitLateralOffset.max,
    14,
  );

  if (!pitLane || pitLane.nodes.length < 3) {
    return Number(defaultOffset.toFixed(1));
  }

  const evaluator = createSplineEvaluator(mainSpline);
  if (evaluator.totalLength <= 1e-4) {
    return Number(defaultOffset.toFixed(1));
  }

  const spanT = computePitSpanT(mainSpline.closed, pitLane.entryT, pitLane.exitT);
  const baseT = mainSpline.closed ? pitLane.entryT : Math.min(pitLane.entryT, pitLane.exitT);
  const midT = wrapOrClampT(baseT + spanT * 0.5, mainSpline.closed);
  const midFrame = evaluator.atT(midT);
  const midNode = pitLane.nodes[Math.floor(pitLane.nodes.length / 2)];
  if (!midNode) {
    return Number(defaultOffset.toFixed(1));
  }

  const dx = midNode.x - midFrame.position[0];
  const dz = midNode.z - midFrame.position[2];
  const dist = Math.hypot(dx, dz);
  return Number(
    clampFinite(
      dist,
      DOMAIN_BOUNDS.pitLateralOffset.min,
      DOMAIN_BOUNDS.pitLateralOffset.max,
      defaultOffset,
    ).toFixed(1),
  );
}

function computePitSpanT(closed: boolean, entryT: number, exitT: number): number {
  if (closed) {
    const raw = exitT >= entryT ? exitT - entryT : 1 - entryT + exitT;
    return clampFinite(raw, 0.04, 0.65, 0.16);
  }
  const raw = Math.abs(exitT - entryT);
  return clampFinite(raw, 0.04, 0.65, 0.16);
}

function wrapOrClampT(t: number, closed: boolean): number {
  if (closed) {
    const mod = t % 1;
    return mod < 0 ? mod + 1 : mod;
  }
  return clampFinite(t, 0, 1, 0);
}

/**
 * Synthesizes 5 smooth parallel pit-lane control nodes anchored at entryT and exitT
 * and offset laterally by `lateralOffset` meters along the chosen side.
 */
export function synthesizePitLaneNodes(
  mainSpline: RoadSpline,
  pitLane: PitLaneSpline,
  lateralOffset: number,
): SplineNode[] {
  const evaluator = createSplineEvaluator(mainSpline);
  if (evaluator.totalLength <= 1e-4) {
    return [];
  }

  let entryT = clampFinite(pitLane.entryT, 0, 1, 0.91);
  let exitT = clampFinite(pitLane.exitT, 0, 1, 0.09);
  if (!mainSpline.closed && exitT < entryT) {
    const tmp = entryT;
    entryT = exitT;
    exitT = tmp;
  }

  const spanT = computePitSpanT(mainSpline.closed, entryT, exitT);
  const clampedOffset = clampFinite(
    lateralOffset,
    DOMAIN_BOUNDS.pitLateralOffset.min,
    DOMAIN_BOUNDS.pitLateralOffset.max,
    14,
  );
  const sideSign = pitLane.side === 'left' ? 1 : -1;
  const pitWidth = clampFinite(pitLane.width, DOMAIN_BOUNDS.pitWidth.min, DOMAIN_BOUNDS.pitWidth.max, 8);

  const fractions = [0, 0.22, 0.5, 0.78, 1];
  const blendWeights = [0, 1, 1, 1, 0];

  return fractions.map((frac, idx) => {
    const t = wrapOrClampT(entryT + spanT * frac, mainSpline.closed);
    const frame = evaluator.atT(t);
    // Project binormal to XZ plane for clean horizontal pit apron offset
    let bx = frame.binormal[0];
    let bz = frame.binormal[2];
    const bLen = Math.hypot(bx, bz);
    if (bLen > 1e-5) {
      bx /= bLen;
      bz /= bLen;
    } else {
      bx = 1;
      bz = 0;
    }

    const offset = clampedOffset * (blendWeights[idx] ?? 1) * sideSign;
    return {
      id: `pit_${idx}`,
      x: clampFinite(
        Number((frame.position[0] + bx * offset).toFixed(2)),
        DOMAIN_BOUNDS.coordXZ.min,
        DOMAIN_BOUNDS.coordXZ.max,
        frame.position[0],
      ),
      y: clampFinite(
        Number(frame.position[1].toFixed(2)),
        DOMAIN_BOUNDS.coordY.min,
        DOMAIN_BOUNDS.coordY.max,
        frame.position[1],
      ),
      z: clampFinite(
        Number((frame.position[2] + bz * offset).toFixed(2)),
        DOMAIN_BOUNDS.coordXZ.min,
        DOMAIN_BOUNDS.coordXZ.max,
        frame.position[2],
      ),
      width: pitWidth,
      bankingDeg: 0,
    };
  });
}

function deepCloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value) as unknown as T;
  }
  if (value instanceof Uint8ClampedArray) {
    return new Uint8ClampedArray(value) as unknown as T;
  }
  if (value instanceof Float32Array) {
    return new Float32Array(value) as unknown as T;
  }
  if (value instanceof Uint16Array) {
    return new Uint16Array(value) as unknown as T;
  }
  if (value instanceof Uint32Array) {
    return new Uint32Array(value) as unknown as T;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as unknown as T;
  }
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepCloneValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = deepCloneValue(v);
    }
  }
  return out as T;
}

/**
 * Deeply clones a TrackProject while preserving Uint8Array buffers inside customTextures.
 */
export function cloneProject(project: TrackProject): TrackProject {
  let clonedCustomTextures: Record<string, CustomTextureAsset> | undefined;
  if (isPlainObject(project.customTextures)) {
    const validSlots = new Set<CustomTextureAsset['slot']>([
      'road',
      'kerb',
      'grass',
      'sand',
      'pit',
      'wall',
      'custom',
    ]);
    const validEntries: [string, CustomTextureAsset][] = [];
    for (const [key, asset] of Object.entries(project.customTextures)) {
      if (!isPlainObject(asset) || !ArrayBuffer.isView(asset.data)) {
        continue;
      }
      const rawSlot = asset.slot;
      const slot: CustomTextureAsset['slot'] =
        typeof rawSlot === 'string' && validSlots.has(rawSlot as CustomTextureAsset['slot'])
          ? (rawSlot as CustomTextureAsset['slot'])
          : 'custom';
      const mimeType: CustomTextureAsset['mimeType'] =
        asset.mimeType === 'image/vnd-ms.dds' ? 'image/vnd-ms.dds' : 'image/png';
      const srcView = new Uint8Array(
        asset.data.buffer,
        asset.data.byteOffset,
        asset.data.byteLength,
      );
      const copiedData = new Uint8Array(srcView.byteLength);
      copiedData.set(srcView);
      validEntries.push([
        key,
        {
          filename: typeof asset.filename === 'string' && asset.filename.length > 0 ? asset.filename : key,
          slot,
          mimeType,
          data: copiedData,
        },
      ]);
    }
    clonedCustomTextures = Object.fromEntries(validEntries);
  }

  const cloned = deepCloneValue(project);
  if (clonedCustomTextures !== undefined) {
    cloned.customTextures = clonedCustomTextures;
  } else if ('customTextures' in cloned) {
    delete cloned.customTextures;
  }
  return cloned;
}

/**
 * Sanitizes an incoming TrackProject (from starter template, .actrack upload, or IndexedDB)
 * guaranteeing finite coordinates, valid ranges, and consistent topology.
 */
export function sanitizeTrackProject(raw: TrackProject): TrackProject {
  const cloned = cloneProject(raw);
  const rawSpline = isPlainObject(cloned.mainSpline) ? cloned.mainSpline : ({} as Partial<RoadSpline>);
  const closed = Boolean(rawSpline.closed);

  const rawNodes = Array.isArray(rawSpline.nodes)
    ? rawSpline.nodes.filter((node): node is SplineNode => isPlainObject(node))
    : [];
  const nodes = rawNodes.map((node, index) => sanitizeSplineNode(node, index));
  const minNodes = closed ? 3 : 2;
  if (nodes.length < minNodes) {
    while (nodes.length < minNodes) {
      const idx = nodes.length;
      const angle = (idx / minNodes) * Math.PI * 2;
      nodes.push({
        id: `node_${idx}`,
        x: Math.round(Math.cos(angle) * 120),
        y: 0,
        z: Math.round(Math.sin(angle) * 120),
        width: 12,
        bankingDeg: 0,
      });
    }
  }

  const kerbRanges = Array.isArray(rawSpline.kerbRanges)
    ? rawSpline.kerbRanges
        .filter((r): r is SegmentRange => isPlainObject(r))
        .map((r, i) => sanitizeSegmentRange(r, 'kerb', i))
    : [];

  const wallRanges = Array.isArray(rawSpline.wallRanges)
    ? rawSpline.wallRanges
        .filter((r): r is SegmentRange => isPlainObject(r))
        .map((r, i) => sanitizeSegmentRange(r, 'wall', i))
    : [];

  cloned.mainSpline = {
    closed,
    tension: clampFinite(rawSpline.tension ?? 0.5, 0, 1, 0.5),
    nodes,
    kerbRanges,
    wallRanges,
  };

  cloned.id =
    typeof cloned.id === 'string' && cloned.id.trim().length > 0 ? cloned.id.trim() : 'custom_track';
  cloned.name =
    typeof cloned.name === 'string' && cloned.name.trim().length > 0 ? cloned.name : cloned.id;
  cloned.mode = closed ? 'circuit' : 'point-to-point';
  cloned.pitLane = sanitizePitLane(
    isPlainObject(cloned.pitLane) ? (cloned.pitLane as PitLaneSpline) : undefined,
    closed,
  );

  const validSurfaces = Array.isArray(cloned.surfaces)
    ? cloned.surfaces
        .filter(
          (s): s is TrackProject['surfaces'][number] =>
            isPlainObject(s) && typeof s.key === 'string' && s.key.trim().length > 0,
        )
        .map((s) => {
          const isPit = Boolean(s.isPitlane) || s.key.trim().toUpperCase() === 'PIT';
          const isValidTrack =
            typeof s.isValidTrack === 'boolean'
              ? s.isValidTrack
              : s.key.trim().toUpperCase() === 'ROAD' ||
                s.key.trim().toUpperCase() === 'KERB' ||
                isPit;
          return {
            ...s,
            key: s.key.trim().toUpperCase(),
            friction: clampFinite(s.friction, 0.05, 2.0, isValidTrack ? 0.96 : 0.65),
            damping: clampFinite(s.damping, 0, 5.0, isValidTrack ? 0 : 0.05),
            wav: typeof s.wav === 'string' ? s.wav : '',
            wavPitch:
              typeof s.wavPitch === 'number' && Number.isFinite(s.wavPitch)
                ? s.wavPitch
                : typeof s.wavPitch === 'string'
                  ? s.wavPitch
                  : 0,
            ffEffect:
              s.ffEffect === 'NULL' || (typeof s.ffEffect === 'number' && Number.isFinite(s.ffEffect))
                ? s.ffEffect
                : 'NULL',
            dirtAdditive: clampFinite(s.dirtAdditive, 0, 10, 0),
            isValidTrack,
            blackFlagTime: clampFinite(
              s.blackFlagTime,
              0,
              60,
              !isValidTrack && !isPit ? 5 : 0,
            ),
            sinHeight: clampFinite(s.sinHeight, 0, 1, 0),
            sinLength: clampFinite(s.sinLength, 0, 100, 0),
            isPitlane: isPit,
            vibrationGain: clampFinite(s.vibrationGain, 0, 5, 0),
            vibrationLength: clampFinite(s.vibrationLength, 0, 50, 0),
          };
        })
    : [];
  cloned.surfaces = validSurfaces.length > 0 ? validSurfaces : createDefaultSurfaces();

  const rawUi: Record<string, unknown> = isPlainObject(cloned.uiMeta) ? cloned.uiMeta : {};
  const sanitizeStringList = (value: unknown, fallback: string[]): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : fallback;
  const avgWidth = nodes.reduce((sum, nd) => sum + nd.width, 0) / Math.max(1, nodes.length);

  cloned.uiMeta = {
    ...rawUi,
    name:
      typeof rawUi.name === 'string' && rawUi.name.trim().length > 0 ? rawUi.name : cloned.name,
    description: typeof rawUi.description === 'string' ? rawUi.description : '',
    tags: sanitizeStringList(rawUi.tags, [closed ? 'circuit' : 'point-to-point']),
    geotags: sanitizeStringList(rawUi.geotags, []),
    country: typeof rawUi.country === 'string' ? rawUi.country : 'Unknown',
    city: typeof rawUi.city === 'string' ? rawUi.city : 'Unknown',
    length:
      typeof rawUi.length === 'string' && rawUi.length.length > 0 ? rawUi.length : '0 m',
    width:
      typeof rawUi.width === 'string' && rawUi.width.length > 0
        ? rawUi.width
        : `${Math.round(avgWidth)}m`,
    pitboxes:
      typeof rawUi.pitboxes === 'string' && rawUi.pitboxes.length > 0
        ? rawUi.pitboxes
        : String(cloned.pitLane.stallCount),
    run:
      typeof rawUi.run === 'string' && rawUi.run.length > 0
        ? rawUi.run
        : closed
          ? 'clockwise'
          : 'point-to-point',
  };

  if (!isPlainObject(cloned.lighting)) {
    cloned.lighting = { sunPitchAngle: 35, sunHeadingAngle: 120 };
  }
  if (!Array.isArray(cloned.drsZones)) {
    cloned.drsZones = [];
  }
  if (!Array.isArray(cloned.sections)) {
    cloned.sections = [];
  }

  return cloned;
}

/**
 * Generates a unique ID not already present in `existingIds`.
 */
export function makeUniqueId(prefix: string, existingIds: Iterable<string>): string {
  const used = new Set(existingIds);
  let counter = used.size + 1;
  while (used.has(`${prefix}_${counter}`)) {
    counter += 1;
  }
  return `${prefix}_${counter}`;
}

/**
 * Finds a non-overlapping normalized [startT, endT] window of width `windowWidth`
 * preferring the area near `preferredT`.
 */
export function findNonOverlappingRange(
  existing: readonly SegmentRange[],
  preferredT: number,
  windowWidth = 0.08,
): { startT: number; endT: number } {
  const width = clampFinite(windowWidth, 0.02, 0.25, 0.08);
  const overlaps = (aStart: number, aEnd: number): boolean => {
    for (const r of existing) {
      const rStart = clampFinite(r.startT, 0, 1, 0);
      const rEnd = clampFinite(r.endT, 0, 1, 0);
      if (rStart <= rEnd) {
        if (aStart < rEnd && aEnd > rStart) {
          return true;
        }
      } else {
        // Wrap-around range [rStart, 1] U [0, rEnd]
        if (aEnd > rStart || aStart < rEnd) {
          return true;
        }
      }
    }
    return false;
  };

  const clampStart = (t: number) => clampFinite(t, 0, 1 - width, 0);
  const candidates: number[] = [clampStart(preferredT)];
  for (let step = 0; step < 20; step += 1) {
    candidates.push(clampStart((step * 0.05) % (1 - width + 1e-6)));
  }

  for (const start of candidates) {
    const end = Number(Math.min(1, start + width).toFixed(3));
    const roundedStart = Number(start.toFixed(3));
    if (!overlaps(roundedStart, end)) {
      return { startT: roundedStart, endT: end };
    }
  }

  const fallbackStart = Number(clampStart(preferredT).toFixed(3));
  return {
    startT: fallbackStart,
    endT: Number(Math.min(1, fallbackStart + width).toFixed(3)),
  };
}
