import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS, STARTER_TEMPLATE_IDS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const DEC = new TextDecoder('utf-8');

/* ============================================================================
 * Pure Clean-Room Helpers (zero import-time side effects)
 * ========================================================================== */

function vec3(v) {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return [Number(v[0]), Number(v[1]), Number(v[2])];
  }
  if (v && typeof v === 'object') {
    return [Number(v.x), Number(v.y), Number(v.z)];
  }
  throw new TypeError(`Cannot normalize vec3 from ${typeof v}`);
}

function makeLikeVec3(template, xyz) {
  if (Array.isArray(template)) return [xyz[0], xyz[1], xyz[2]];
  if (ArrayBuffer.isView(template)) return new Float32Array(xyz);
  return { x: xyz[0], y: xyz[1], z: xyz[2] };
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function distXZ(a, b) {
  return Math.hypot(a[0] - b[0], a[2] - b[2]);
}

function getMainSpline(project) {
  return project?.spline ?? project?.roadSpline ?? project?.mainSpline;
}

function getProjectTrackId(project) {
  const tid = project?.trackId ?? project?.id ?? project?.meta?.trackId ?? project?.metadata?.trackId;
  return typeof tid === 'string' ? tid : null;
}

function getSplineNodes(spline) {
  return spline?.nodes ?? spline?.points ?? spline?.controlPoints;
}

function isSplineClosed(spline) {
  return Boolean(spline?.closed ?? spline?.isClosed);
}

function getNodePos(node) {
  if (node?.position != null) return vec3(node.position);
  return [Number(node.x), Number(node.y), Number(node.z)];
}

function setNodePos(node, xyz) {
  if (Array.isArray(node?.position)) {
    node.position = [xyz[0], xyz[1], xyz[2]];
  } else if (node?.position && typeof node.position === 'object') {
    node.position.x = xyz[0];
    node.position.y = xyz[1];
    node.position.z = xyz[2];
  } else {
    node.x = xyz[0];
    node.y = xyz[1];
    node.z = xyz[2];
  }
}

function getAiIdealPos(pt) {
  if (pt?.position != null) return vec3(pt.position);
  return [Number(pt.x), Number(pt.y), Number(pt.z)];
}

function readMapIni(m) {
  return {
    width: Number(m?.WIDTH ?? m?.width),
    height: Number(m?.HEIGHT ?? m?.height),
    margin: Number(m?.MARGIN ?? m?.margin ?? 0),
    scaleFactor: Number(m?.SCALE_FACTOR ?? m?.scaleFactor),
    xOffset: Number(m?.X_OFFSET ?? m?.xOffset),
    zOffset: Number(m?.Z_OFFSET ?? m?.zOffset),
  };
}

function readSurface(s) {
  return {
    key: String(s?.key ?? s?.KEY ?? '').toUpperCase(),
    isValidTrack:
      s?.isValidTrack === true ||
      s?.isValidTrack === 1 ||
      s?.IS_VALID_TRACK === 1 ||
      s?.IS_VALID_TRACK === true,
    isPitlane:
      s?.isPitlane === true ||
      s?.isPitlane === 1 ||
      s?.IS_PITLANE === 1 ||
      s?.IS_PITLANE === true,
  };
}

function getPrimaryKn5Bytes(assert, bundle) {
  const key = `${bundle.trackId}.kn5`;
  const bytes = bundle.files.get(key);
  assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 20, `Missing primary KN5 "${key}"`);
  return bytes;
}

function findNearestFrame(frames, pos) {
  let best = frames[0];
  let bestD = Infinity;
  for (const f of frames) {
    const d = distXZ(vec3(f.position), pos);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

function buildOffsetPitFrames(frames, lateralOffsetMeters, startIdx = 5, count = 25) {
  const end = Math.min(frames.length, startIdx + count);
  const out = [];
  for (let i = startIdx; i < end; i++) {
    const f = frames[i];
    const p = vec3(f.position);
    const b = vec3(f.binormal);
    const offsetPos = [
      p[0] + b[0] * lateralOffsetMeters,
      p[1] + b[1] * lateralOffsetMeters,
      p[2] + b[2] * lateralOffsetMeters,
    ];
    out.push({
      ...f,
      position: makeLikeVec3(f.position, offsetPos),
    });
  }
  return out;
}

/**
 * Clean-room KN5 v5/v6 binary geometry reader returning Dummies, Meshes (with full
 * vertices & uint16 indices), Textures, and Materials (with textureMappings).
 */
function extractKn5Geometry(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;

  const ensure = (n) => {
    if (n < 0 || off + n > u8.byteLength) {
      throw new Error(`KN5 unexpected EOF at offset ${off} needing ${n}B`);
    }
  };
  const readU8 = () => {
    ensure(1);
    return u8[off++];
  };
  const readU16 = () => {
    ensure(2);
    const v = dv.getUint16(off, true);
    off += 2;
    return v;
  };
  const readI32 = () => {
    ensure(4);
    const v = dv.getInt32(off, true);
    off += 4;
    return v;
  };
  const readF32 = () => {
    ensure(4);
    const v = dv.getFloat32(off, true);
    off += 4;
    return v;
  };
  const readStr = () => {
    const len = readI32();
    ensure(len);
    const s = DEC.decode(u8.subarray(off, off + len));
    off += len;
    return s;
  };

  ensure(6);
  const magic = DEC.decode(u8.subarray(0, 6));
  if (magic !== 'sc6969') {
    throw new Error(`Invalid KN5 magic "${magic}" (expected "sc6969")`);
  }
  off = 6;
  const version = readI32();
  if (version >= 6) readI32();

  const texCount = readI32();
  const textures = [];
  for (let i = 0; i < texCount; i++) {
    const type = readI32();
    const name = readStr();
    const len = readI32();
    ensure(len);
    textures.push({ type, name, bytes: u8.slice(off, off + len) });
    off += len;
  }

  const matCount = readI32();
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const name = readStr();
    const shaderName = readStr();
    readU8();
    readU8();
    readI32();
    const propCount = readI32();
    for (let p = 0; p < propCount; p++) {
      readStr();
      ensure(40);
      off += 40;
    }
    const mapCount = readI32();
    const textureMappings = [];
    for (let m = 0; m < mapCount; m++) {
      const slotName = readStr();
      const txSlot = readI32();
      const textureName = readStr();
      textureMappings.push({ slotName, txSlot, textureName });
    }
    materials.push({ name, shaderName, textureMappings });
  }

  const dummies = [];
  const meshes = [];
  function walk() {
    const nodeClass = readI32();
    const name = readStr();
    const childCount = readI32();
    const active = readU8();

    if (nodeClass === 1) {
      const transform = [];
      for (let i = 0; i < 16; i++) transform.push(readF32());
      dummies.push({ nodeClass, name, active, transform });
    } else if (nodeClass === 2 || nodeClass === 3) {
      const castShadows = readU8();
      const isVisible = readU8();
      const isTransparent = readU8();
      if (nodeClass === 3) {
        const boneCount = readI32();
        for (let b = 0; b < boneCount; b++) {
          readStr();
          ensure(64);
          off += 64;
        }
      }
      const vertexCount = readI32();
      const vertices = [];
      for (let v = 0; v < vertexCount; v++) {
        const pos = [readF32(), readF32(), readF32()];
        const normal = [readF32(), readF32(), readF32()];
        const uv = [readF32(), readF32()];
        const tangent = [readF32(), readF32(), readF32()];
        if (nodeClass === 3) {
          ensure(32);
          off += 32;
        }
        vertices.push({ pos, normal, uv, tangent });
      }
      const indexCount = readI32();
      const indices = new Uint16Array(indexCount);
      for (let i = 0; i < indexCount; i++) indices[i] = readU16();
      const materialId = readI32();
      readI32();
      readF32();
      readF32();
      let boundingSphereCenter;
      let boundingSphereRadius;
      let isRenderable;
      if (nodeClass === 2) {
        boundingSphereCenter = [readF32(), readF32(), readF32()];
        boundingSphereRadius = readF32();
        isRenderable = readU8();
      } else {
        isRenderable = 1;
      }
      meshes.push({
        nodeClass,
        name,
        active,
        castShadows,
        isVisible,
        isTransparent,
        materialId,
        boundingSphereCenter,
        boundingSphereRadius,
        isRenderable,
        vertices,
        indices,
      });
    } else {
      throw new Error(`Unknown KN5 nodeClass=${nodeClass}`);
    }

    for (let c = 0; c < childCount; c++) walk();
  }

  walk();
  return { version, textures, materials, dummies, meshes, exactEof: off === u8.byteLength };
}

/* ============================================================================
 * Feature 14 — 3D Spline Road Creator (Closed & Point-to-Point) (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F14-01',
  tier: 1,
  features: [14],
  kind: 'core',
  title: 'Closed spline samples uniform stepMeters spacing with zero-start arc length and loop closure',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    assert.ok(frames.length > 50, `Expected > 50 frames, got ${frames.length}`);
    assert.ok(Math.abs(frames[0].s) < 1e-4, `Frame 0 arc length expected 0, got ${frames[0].s}`);

    const dists = [];
    for (let i = 0; i < frames.length - 1; i++) {
      const d = dist3(vec3(frames[i].position), vec3(frames[i + 1].position));
      if (i < frames.length - 2) {
        assert.ok(d >= 0.5 && d <= 3.0, `Step distance at frame ${i} out of [0.5, 3.0]m: ${d}`);
      } else {
        assert.ok(d <= 3.0, `Final remainder step distance at frame ${i} exceeds 3.0m: ${d}`);
      }
      dists.push(d);
    }
    dists.sort((a, b) => a - b);
    const median = dists[Math.floor(dists.length / 2)];
    assert.ok(median >= 1.5 && median <= 2.5, `Median spacing ${median}m out of [1.5, 2.5]m`);

    const closeDist = dist3(vec3(frames[frames.length - 1].position), vec3(frames[0].position));
    assert.ok(closeDist <= 3.0, `Closed loop endpoint gap ${closeDist}m exceeds 3.0m`);
  },
});

defineTest({
  id: 'T1-F14-02',
  tier: 1,
  features: [14],
  kind: 'core',
  title: 'Open Point-to-Point hillclimb spline has separated endpoints, >10m climb, and monotonic t in [0,1]',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('alpine_hillclimb');
    const spline = getMainSpline(project);
    assert.equal(isSplineClosed(spline), false, 'alpine_hillclimb must be open A-to-B');

    const frames = core.sampleTrackSpline(spline, 2.0);
    assert.ok(frames.length > 50);

    const endpointSep = dist3(vec3(frames[0].position), vec3(frames[frames.length - 1].position));
    assert.ok(endpointSep > 50, `Expected open stage endpoints > 50m apart, got ${endpointSep}`);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < frames.length; i++) {
      const y = vec3(frames[i].position)[1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (i > 0) {
        assert.ok(frames[i].t >= frames[i - 1].t, `Non-monotonic t at frame ${i}`);
      }
    }
    assert.ok(maxY - minY > 10, `Expected > 10m elevation climb, got ${(maxY - minY).toFixed(2)}m`);
    assert.ok(frames[0].t >= -1e-6 && frames[0].t <= 1e-3);
    assert.ok(frames[frames.length - 1].t >= 0.99 && frames[frames.length - 1].t <= 1 + 1e-6);
  },
});

defineTest({
  id: 'T1-F14-03',
  tier: 1,
  features: [14],
  kind: 'core',
  title: 'Banked oval spline produces non-zero bankingRad that tilts frame normal and binormal around tangent',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('banked_oval');
    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    const banked = frames.filter((f) => Math.abs(f.bankingRad) >= 0.1);
    assert.ok(banked.length >= 10, `Expected >= 10 banked frames (|bankingRad| >= 0.1), got ${banked.length}`);

    for (const f of banked) {
      const N = vec3(f.normal);
      const B = vec3(f.binormal);
      const T = vec3(f.tangent);
      const tiltFromVertical = Math.acos(Math.max(-1, Math.min(1, N[1])));
      assert.ok(
        tiltFromVertical >= Math.abs(f.bankingRad) * 0.5,
        `Normal tilt ${tiltFromVertical} too small for bankingRad=${f.bankingRad}`
      );
      assert.ok(
        Math.abs(B[1]) >= Math.sin(Math.abs(f.bankingRad)) * 0.5,
        `Binormal vertical component |${B[1]}| too small for bankingRad=${f.bankingRad}`
      );
      assert.ok(Math.abs(dot3(B, T)) < 1e-2, 'Banked binormal must stay orthogonal to tangent');
    }
  },
});

defineTest({
  id: 'T1-F14-04',
  tier: 1,
  features: [14],
  kind: 'core',
  title: 'Variable control-node road widths interpolate smoothly across sampled frames without step jumps',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const spline = getMainSpline(project);
    const nodes = getSplineNodes(spline);
    assert.ok(Array.isArray(nodes) && nodes.length >= 4);

    for (const n of nodes) n.width = 10;
    const midStart = Math.floor(nodes.length / 3);
    const midEnd = Math.floor(nodes.length / 2);
    for (let i = midStart; i <= midEnd; i++) nodes[i].width = 16;

    const frames = core.sampleTrackSpline(spline, 2.0);
    const widths = frames.map((f) => f.width);
    const minW = Math.min(...widths);
    const maxW = Math.max(...widths);
    assert.ok(minW <= 10.5, `Expected minW <= 10.5m, got ${minW}`);
    assert.ok(maxW >= 15.5, `Expected maxW >= 15.5m, got ${maxW}`);

    for (let i = 1; i < widths.length; i++) {
      assert.ok(
        Math.abs(widths[i] - widths[i - 1]) <= 1.2,
        `Width discontinuity ${Math.abs(widths[i] - widths[i - 1])}m at frame ${i}`
      );
    }
  },
});

defineTest({
  id: 'T1-F14-05',
  tier: 1,
  features: [14],
  kind: 'core',
  title: 'Configured per-segment left/right kerb and barrier ranges compile into 1KERB and 1WALL meshes',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const spline = getMainSpline(project);

    // Ensure explicit left & right kerb ranges and wall ranges exist while preserving template schema
    const kerbList = spline.kerbs ?? project.kerbs ?? spline.kerbRanges;
    if (Array.isArray(kerbList)) {
      const hasLeft = kerbList.some((k) => k.side === 'left');
      const hasRight = kerbList.some((k) => k.side === 'right');
      const proto = kerbList[0] ?? { startT: 0.1, endT: 0.25, side: 'left', width: 1.0, height: 0.06 };
      if (!hasLeft) kerbList.push({ ...proto, startT: 0.1, endT: 0.25, side: 'left' });
      if (!hasRight) kerbList.push({ ...proto, startT: 0.55, endT: 0.7, side: 'right' });
    }
    const wallList = spline.walls ?? spline.barriers ?? project.walls ?? project.barriers;
    if (Array.isArray(wallList)) {
      const hasLeft = wallList.some((w) => w.side === 'left');
      const hasRight = wallList.some((w) => w.side === 'right');
      const proto = wallList[0] ?? { startT: 0.05, endT: 0.35, side: 'left', offset: 4.0, height: 1.2 };
      if (!hasLeft) wallList.push({ ...proto, startT: 0.05, endT: 0.35, side: 'left' });
      if (!hasRight) wallList.push({ ...proto, startT: 0.45, endT: 0.8, side: 'right' });
    }

    const { bundle } = core.compileTrackProject(project);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    const info = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(info.valid, true);

    const geom = extractKn5Geometry(kn5Bytes);
    const kerbMeshes = geom.meshes.filter((m) => /^[1-9]\d*KERB/i.test(m.name));
    const wallMeshes = geom.meshes.filter((m) => /^[1-9]\d*WALL/i.test(m.name));
    assert.ok(kerbMeshes.length >= 1, 'Expected >= 1 1KERB* mesh');
    assert.ok(wallMeshes.length >= 1, 'Expected >= 1 1WALL* mesh');
    for (const m of [...kerbMeshes, ...wallMeshes]) {
      assert.equal(m.active, 1);
      assert.ok(m.vertices.length > 0 && m.indices.length > 0);
    }

    const frames = core.sampleTrackSpline(spline, 2.0);
    const kerbVerts = kerbMeshes.flatMap((m) => m.vertices);
    let inShoulderBand = 0;
    const stride = Math.max(1, Math.floor(kerbVerts.length / 80));
    let tested = 0;
    for (let i = 0; i < kerbVerts.length; i += stride) {
      const v = kerbVerts[i].pos;
      const F = findNearestFrame(frames, v);
      const lat = Math.abs(dot3(sub3(v, vec3(F.position)), vec3(F.binormal)));
      const halfW = F.width * 0.5;
      if (lat >= halfW * 0.6 && lat <= halfW + 4.0) inShoulderBand++;
      tested++;
    }
    assert.ok(inShoulderBand / tested >= 0.85, `Expected >=85% kerb vertices along road edge, got ${inShoulderBand}/${tested}`);
  },
});

/* ============================================================================
 * Feature 15 — Linked Secondary Pit-Lane Spline (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F15-01',
  tier: 1,
  features: [15],
  kind: 'core',
  title: 'Compiled track with pit lane enabled emits active 1PIT physics collider mesh distinct from 1ROAD',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);

    const meshes = info.nodes.filter((n) => n.nodeClass === 2);
    const pitMeshes = meshes.filter((m) => /^[1-9]\d*PIT/i.test(m.name));
    const roadNames = new Set(meshes.filter((m) => /^[1-9]\d*ROAD/i.test(m.name)).map((m) => m.name));
    assert.ok(pitMeshes.length >= 1, 'Expected >= 1 1PIT* mesh');
    assert.ok(roadNames.size >= 1, 'Expected >= 1 1ROAD* mesh');

    for (const pm of pitMeshes) {
      assert.equal(pm.active, 1);
      assert.ok(pm.vertexCount > 0 && pm.indexCount > 0);
      assert.equal(roadNames.has(pm.name), false, '1PIT mesh must be distinct from 1ROAD');
    }
  },
});

defineTest({
  id: 'T1-F15-02',
  tier: 1,
  features: [15],
  kind: 'core',
  title: 'Pit-lane entry and exit blend smoothly with main spline without vertical step > 0.25m',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline', 'parseAiSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const frames = core.sampleTrackSpline(getMainSpline(project), 1.5);
    const pitAi = core.parseAiSpline(bundle.files.get('ai/pit_lane.ai'));

    const pEntry = getAiIdealPos(pitAi.idealPoints[0]);
    const pExit = getAiIdealPos(pitAi.idealPoints[pitAi.idealPoints.length - 1]);
    const fEntry = findNearestFrame(frames, pEntry);
    const fExit = findNearestFrame(frames, pExit);

    assert.ok(distXZ(pEntry, vec3(fEntry.position)) <= fEntry.width * 1.5, 'Pit entry horizontally too far from main road');
    assert.ok(distXZ(pExit, vec3(fExit.position)) <= fExit.width * 1.5, 'Pit exit horizontally too far from main road');
    assert.ok(Math.abs(pEntry[1] - vec3(fEntry.position)[1]) <= 0.25, 'Pit entry has abrupt vertical step');
    assert.ok(Math.abs(pExit[1] - vec3(fExit.position)[1]) <= 0.25, 'Pit exit has abrupt vertical step');
  },
});

defineTest({
  id: 'T1-F15-03',
  tier: 1,
  features: [15],
  kind: 'core',
  title: 'Auto-generated AC_PIT_0..N-1 dummies are spaced along pit lane, aligned with pit direction, above 1PIT mesh',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const geom = extractKn5Geometry(kn5Bytes);
    const pitVerts = geom.meshes.filter((m) => /^[1-9]\d*PIT/i.test(m.name)).flatMap((m) => m.vertices);
    assert.ok(pitVerts.length > 0);
    const pitAi = core.parseAiSpline(bundle.files.get('ai/pit_lane.ai'));

    const pitDummies = geom.dummies
      .filter((d) => /^AC_PIT_\d+$/.test(d.name))
      .sort((a, b) => Number(a.name.slice(7)) - Number(b.name.slice(7)));
    assert.ok(pitDummies.length >= 2, `Expected >= 2 AC_PIT stalls, got ${pitDummies.length}`);
    pitDummies.forEach((d, idx) => assert.equal(d.name, `AC_PIT_${idx}`));

    const posOf = (d) => [d.transform[12], d.transform[13], d.transform[14]];
    for (let i = 0; i < pitDummies.length - 1; i++) {
      const gap = dist3(posOf(pitDummies[i]), posOf(pitDummies[i + 1]));
      assert.ok(gap >= 4.0 && gap <= 25.0, `Consecutive pit stall gap ${gap.toFixed(2)}m out of [4, 25]m`);
    }

    for (const d of pitDummies) {
      const pos = posOf(d);
      const fwd = [d.transform[8], d.transform[9], d.transform[10]];

      let bestAiIdx = 0;
      let bestAiDist = Infinity;
      for (let i = 0; i < pitAi.idealPoints.length; i++) {
        const dist = distXZ(getAiIdealPos(pitAi.idealPoints[i]), pos);
        if (dist < bestAiDist) {
          bestAiDist = dist;
          bestAiIdx = i;
        }
      }
      assert.ok(
        dot3(fwd, vec3(pitAi.detailPoints[bestAiIdx].forwardVector)) > 0.75,
        `${d.name} not aligned with pit_lane.ai forwardVector`
      );

      let nearestV = pitVerts[0];
      let nearestD = Infinity;
      for (const v of pitVerts) {
        const dist = distXZ(v.pos, pos);
        if (dist < nearestD) {
          nearestD = dist;
          nearestV = v;
        }
      }
      assert.ok(nearestD <= 10.0, `${d.name} horizontally ${nearestD.toFixed(2)}m away from 1PIT mesh`);
      const dy = pos[1] - nearestV.pos[1];
      assert.ok(dy >= 0.2 && dy <= 1.6, `${d.name} vertical clearance ${dy.toFixed(2)}m above 1PIT out of [0.2, 1.6]m`);
    }
  },
});

defineTest({
  id: 'T1-F15-04',
  tier: 1,
  features: [15],
  kind: 'core',
  title: 'Compiled bundle emits valid v7 ai/pit_lane.ai starting and ending adjacent to ai/fast_lane.ai',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const pitBytes = bundle.files.get('ai/pit_lane.ai');
    const fastBytes = bundle.files.get('ai/fast_lane.ai');
    assert.ok(pitBytes instanceof Uint8Array && fastBytes instanceof Uint8Array);

    const pitInfo = fixtures.inspectAiSplineBinary(pitBytes);
    assert.equal(pitInfo.valid, true);
    assert.equal(pitInfo.version, 7);

    const pitAi = core.parseAiSpline(pitBytes);
    const fastAi = core.parseAiSpline(fastBytes);
    assert.ok(pitAi.idealPoints.length >= 5);
    assert.equal(pitAi.detailPoints.length, pitAi.idealPoints.length);

    const minDistToFast = (p) => {
      let best = Infinity;
      for (const fp of fastAi.idealPoints) {
        const d = distXZ(p, getAiIdealPos(fp));
        if (d < best) best = d;
      }
      return best;
    };
    const startDist = minDistToFast(getAiIdealPos(pitAi.idealPoints[0]));
    const endDist = minDistToFast(getAiIdealPos(pitAi.idealPoints[pitAi.idealPoints.length - 1]));
    assert.ok(startDist <= 20.0, `pit_lane start ${startDist}m from fast_lane`);
    assert.ok(endDist <= 20.0, `pit_lane end ${endDist}m from fast_lane`);

    let maxLateralSep = 0;
    for (const pp of pitAi.idealPoints) {
      const d = minDistToFast(getAiIdealPos(pp));
      if (d > maxLateralSep) maxLateralSep = d;
    }
    assert.ok(maxLateralSep >= 3.0, `Pit lane must laterally branch off main road (max sep=${maxLateralSep.toFixed(2)}m)`);
  },
});

defineTest({
  id: 'T1-F15-05',
  tier: 1,
  features: [15],
  kind: 'core',
  title: 'Compiled data/surfaces.ini defines PIT with IS_PITLANE=1 placed strictly after ROAD',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseSurfacesIni']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const surfaces = core.parseSurfacesIni(DEC.decode(bundle.files.get('data/surfaces.ini'))).map(readSurface);
    const roadIdx = surfaces.findIndex((s) => s.key === 'ROAD');
    const pitIdx = surfaces.findIndex((s) => s.key === 'PIT');
    assert.ok(roadIdx >= 0, 'surfaces.ini missing ROAD');
    assert.ok(pitIdx >= 0, 'surfaces.ini missing PIT');
    assert.ok(pitIdx > roadIdx, `PIT (idx=${pitIdx}) must appear strictly after ROAD (idx=${roadIdx})`);
    assert.equal(surfaces[pitIdx].isPitlane, true, 'PIT surface must have IS_PITLANE=1');
  },
});

/* ============================================================================
 * Feature 16 — Decoupled Physics/Visual Road & Chunked Geometry Lofter (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F16-01',
  tier: 1,
  features: [16],
  kind: 'core',
  title: 'Decoupled 1ROAD physics mesh is invisible/non-shadow while VIS_ROAD has renderable UV-mapped geometry',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const geom = extractKn5Geometry(kn5Bytes);
    const physRoads = geom.meshes.filter((m) => /^[1-9]\d*ROAD/i.test(m.name));
    const visRoads = geom.meshes.filter((m) => /^VIS_ROAD/i.test(m.name));
    assert.ok(physRoads.length >= 1);
    assert.ok(visRoads.length >= 1);

    for (const m of physRoads) {
      assert.equal(m.active, 1);
      assert.equal(m.isRenderable, 0);
      assert.equal(m.castShadows, 0);
      assert.ok(m.vertices.length > 0 && m.indices.length > 0);
    }

    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const m of visRoads) {
      assert.equal(m.active, 1);
      assert.equal(m.isRenderable, 1);
      assert.equal(m.isVisible, 1);
      assert.ok(m.vertices.length > 0 && m.indices.length > 0);
      for (const v of m.vertices) {
        assert.ok(Number.isFinite(v.uv[0]) && Number.isFinite(v.uv[1]));
        if (v.uv[0] < minU) minU = v.uv[0];
        if (v.uv[0] > maxU) maxU = v.uv[0];
        if (v.uv[1] < minV) minV = v.uv[1];
        if (v.uv[1] > maxV) maxV = v.uv[1];
      }
    }
    assert.ok(maxU - minU > 0.1 && maxV - minV > 0.5, `VIS_ROAD UVs appear degenerate: dU=${maxU - minU}, dV=${maxV - minV}`);
  },
});

defineTest({
  id: 'T1-F16-02',
  tier: 1,
  features: [16],
  kind: 'core',
  title: 'High-density 1ROAD physics mesh maintains median longitudinal row spacing <= 2.2m (no staircase bumps)',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    const geom = extractKn5Geometry(kn5Bytes);
    const physRoads = geom.meshes.filter((m) => /^[1-9]\d*ROAD/i.test(m.name));
    assert.ok(physRoads.length >= 1);

    const spans = [];
    for (const mesh of physRoads) {
      const triCount = Math.floor(mesh.indices.length / 3);
      const step = Math.max(1, Math.floor(triCount / 400));
      for (let t = 0; t < triCount; t += step) {
        const v0 = mesh.vertices[mesh.indices[t * 3]].pos;
        const v1 = mesh.vertices[mesh.indices[t * 3 + 1]].pos;
        const v2 = mesh.vertices[mesh.indices[t * 3 + 2]].pos;
        const centroid = [(v0[0] + v1[0] + v2[0]) / 3, (v0[1] + v1[1] + v2[1]) / 3, (v0[2] + v1[2] + v2[2]) / 3];
        const F = findNearestFrame(frames, centroid);
        const T = vec3(F.tangent);
        const p0 = dot3(v0, T);
        const p1 = dot3(v1, T);
        const p2 = dot3(v2, T);
        const span = Math.max(p0, p1, p2) - Math.min(p0, p1, p2);
        if (span > 1e-4) spans.push(span);
      }
    }
    assert.ok(spans.length >= 20, 'Insufficient non-degenerate 1ROAD triangles');
    spans.sort((a, b) => a - b);
    const medianSpan = spans[Math.floor(spans.length / 2)];
    assert.ok(
      medianSpan > 0.1 && medianSpan <= 2.2,
      `1ROAD median longitudinal row spacing ${medianSpan.toFixed(3)}m exceeds 2.2m`
    );
  },
});

defineTest({
  id: 'T1-F16-03',
  tier: 1,
  features: [16],
  kind: 'core',
  title: 'Generated 1GRASS/1SAND terrain skirt flanks both left and right road edges without vertical shoulder gaps',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const geom = extractKn5Geometry(kn5Bytes);
    const skirtMeshes = geom.meshes.filter((m) => /^[1-9]\d*(GRASS|SAND)/i.test(m.name));
    assert.ok(skirtMeshes.length >= 1, 'Expected >= 1 1GRASS*/1SAND* terrain mesh');
    for (const m of skirtMeshes) assert.equal(m.active, 1);

    const skirtVerts = skirtMeshes.flatMap((m) => m.vertices.map((v) => v.pos));
    assert.ok(skirtVerts.length > 0);

    const frames = core.sampleTrackSpline(getMainSpline(project), 4.0);
    let tested = 0;
    let leftHits = 0;
    let rightHits = 0;

    for (let i = 0; i < frames.length; i += 2) {
      const F = frames[i];
      const P = vec3(F.position);
      const B = vec3(F.binormal);
      const hw = F.width * 0.5;
      const L = [P[0] + hw * B[0], P[1] + hw * B[1], P[2] + hw * B[2]];
      const R = [P[0] - hw * B[0], P[1] - hw * B[1], P[2] - hw * B[2]];

      let minDL = Infinity, dyL = Infinity;
      let minDR = Infinity, dyR = Infinity;
      for (const sv of skirtVerts) {
        const dL = distXZ(sv, L);
        if (dL < minDL) {
          minDL = dL;
          dyL = Math.abs(sv[1] - L[1]);
        }
        const dR = distXZ(sv, R);
        if (dR < minDR) {
          minDR = dR;
          dyR = Math.abs(sv[1] - R[1]);
        }
      }
      if (minDL <= 5.0 && dyL <= 0.75) leftHits++;
      if (minDR <= 5.0 && dyR <= 0.75) rightHits++;
      tested++;
    }

    assert.ok(tested > 0, 'Expected >= 1 tested spline frame for terrain skirt coverage');
    assert.ok(leftHits / tested >= 0.65, `Left terrain skirt coverage ${leftHits}/${tested} < 65%`);
    assert.ok(rightHits / tested >= 0.65, `Right terrain skirt coverage ${rightHits}/${tested} < 65%`);
  },
});

defineTest({
  id: 'T1-F16-04',
  tier: 1,
  features: [16],
  kind: 'core',
  title: 'Generated 1WALL barrier colliders are active and free of sticky coincident opposing-winding triangles',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const geom = extractKn5Geometry(kn5Bytes);
    const wallMeshes = geom.meshes.filter((m) => /^[1-9]\d*WALL/i.test(m.name));
    assert.ok(wallMeshes.length >= 1, 'Expected >= 1 1WALL* mesh');

    const q = (v) => `${Math.round(v[0] * 1000)},${Math.round(v[1] * 1000)},${Math.round(v[2] * 1000)}`;
    const triNormals = new Map();
    let totalTris = 0;
    let stickyWallPairs = 0;

    for (const m of wallMeshes) {
      assert.equal(m.active, 1);
      for (let i = 0; i + 2 < m.indices.length; i += 3) {
        const v0 = m.vertices[m.indices[i]].pos;
        const v1 = m.vertices[m.indices[i + 1]].pos;
        const v2 = m.vertices[m.indices[i + 2]].pos;
        const rawN = cross3(sub3(v1, v0), sub3(v2, v0));
        const nLen = len3(rawN);
        if (nLen < 1e-8) continue;
        const fn = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
        totalTris++;

        const key = [q(v0), q(v1), q(v2)].sort().join('|');
        const prev = triNormals.get(key);
        if (prev) {
          for (const pn of prev) {
            if (dot3(pn, fn) < -0.9) stickyWallPairs++;
          }
          prev.push(fn);
        } else {
          triNormals.set(key, [fn]);
        }
      }
    }

    assert.ok(totalTris > 0, '1WALL must have > 0 non-degenerate triangles');
    assert.equal(stickyWallPairs, 0, `Detected ${stickyWallPairs} sticky coincident opposing-winding wall triangle pairs`);
  },
});

defineTest({
  id: 'T1-F16-05',
  tier: 1,
  features: [16],
  kind: 'core',
  title: 'Chunked geometry lofter keeps every mesh <= 65535 vertices and boundingSphereRadius <= 800m',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);

    const meshes = info.nodes.filter((n) => n.nodeClass === 2 || n.nodeClass === 3);
    assert.ok(meshes.length >= 2);
    let staticMeshCount = 0;
    for (const m of meshes) {
      assert.ok(
        m.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES,
        `Mesh "${m.name}" vertexCount=${m.vertexCount} exceeds 65535`
      );
      if (m.nodeClass === 2) {
        staticMeshCount++;
        assert.ok(Number.isFinite(m.boundingSphereRadius) && m.boundingSphereRadius >= 0);
        assert.ok(
          m.boundingSphereRadius <= AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M,
          `Mesh "${m.name}" boundingSphereRadius=${m.boundingSphereRadius}m exceeds 800m`
        );
      }
    }
    assert.ok(
      staticMeshCount >= 1,
      `Expected at least 1 static mesh (nodeClass === 2) to verify boundingSphereRadius, got ${staticMeshCount}`
    );

    const physRoads = meshes.filter((m) => m.nodeClass === 2 && /^[1-9]\d*ROAD/i.test(m.name));
    const visRoads = meshes.filter((m) => m.nodeClass === 2 && /^VIS_ROAD/i.test(m.name));
    assert.ok(physRoads.length >= 1, 'Expected at least 1 static 1ROAD mesh');
    assert.ok(visRoads.length >= 1, 'Expected at least 1 static VIS_ROAD mesh');
    assert.ok(
      physRoads.length >= 2 || physRoads.every((m) => m.boundingSphereRadius <= AC_LIMITS.MAX_ROAD_CHUNK_LENGTH_M),
      '1ROAD must be chunked to <=300m segments/radii'
    );
    assert.ok(
      visRoads.length >= 2 || visRoads.every((m) => m.boundingSphereRadius <= AC_LIMITS.MAX_ROAD_CHUNK_LENGTH_M),
      'VIS_ROAD must be chunked to <=300m segments/radii'
    );
  },
});

/* ============================================================================
 * Feature 17 — Procedural PBR Starter Texture Pack & Custom Upload (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F17-01',
  tier: 1,
  features: [17],
  kind: 'core',
  title: 'generateStarterTextures("dds") returns full mipmapped DX9 DDS pack across all starter materials',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['generateStarterTextures', 'decodeDds']);
    const texMap = core.generateStarterTextures('dds');
    assert.ok(texMap instanceof Map && texMap.size >= 6, `Expected Map with >= 6 textures, got ${texMap?.size}`);

    const keysLower = [...texMap.keys()].map((k) => k.toLowerCase());
    for (const [label, pat] of [
      ['asphalt/road', /asphalt|road/],
      ['kerb', /kerb|curb/],
      ['grass', /grass/],
      ['gravel/sand', /gravel|sand/],
      ['pit', /pit/],
      ['wall/concrete', /wall|concrete|barrier/],
      ['normal map', /norm|_nm/],
    ]) {
      assert.ok(keysLower.some((k) => pat.test(k)), `Starter DDS pack missing ${label} texture (keys=${keysLower.join(', ')})`);
    }

    for (const [name, bytes] of texMap.entries()) {
      assert.ok(name.toLowerCase().endsWith('.dds'), `Expected .dds extension, got "${name}"`);
      const info = fixtures.inspectDds(bytes);
      assert.equal(info.valid, true, `Starter DDS "${name}" invalid: ${info.error ?? ''}`);
      assert.equal(info.isDx10, false, `Starter DDS "${name}" must not use DX10 header`);
      assert.ok(info.mipCount > 1, `Starter DDS "${name}" must include full mipmap chain`);
      assert.equal(info.exactSize, true, `Starter DDS "${name}" byte length mismatch`);

      const img = core.decodeDds(bytes);
      assert.ok(img.width > 0 && img.height > 0);
      assert.equal(img.width & (img.width - 1), 0, `Starter DDS "${name}" width must be POT`);
      assert.equal(img.height & (img.height - 1), 0, `Starter DDS "${name}" height must be POT`);
      assert.ok(img.mipCount > 1);
      assert.equal(img.data.byteLength, img.width * img.height * 4);
    }
  },
});

defineTest({
  id: 'T1-F17-02',
  tier: 1,
  features: [17],
  kind: 'core',
  title: 'generateStarterTextures("png") returns matching .png starter pack decoding to valid non-blank RGBA',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['generateStarterTextures', 'decodePng']);
    const ddsMap = core.generateStarterTextures('dds');
    const pngMap = core.generateStarterTextures('png');
    assert.ok(ddsMap instanceof Map && ddsMap.size >= 6, `Expected >= 6 DDS starter textures, got ${ddsMap?.size}`);
    assert.ok(pngMap instanceof Map && pngMap.size >= 6, `Expected >= 6 PNG starter textures, got ${pngMap?.size}`);
    assert.equal(pngMap.size, ddsMap.size, 'PNG and DDS starter texture packs must have identical counts');

    const ddsStems = [...ddsMap.keys()].map((k) => k.replace(/\.dds$/i, '')).sort();
    const pngStems = [...pngMap.keys()].map((k) => k.replace(/\.png$/i, '')).sort();
    assert.deepEqual(pngStems, ddsStems, 'PNG and DDS starter texture packs must expose identical stems');

    for (const [name, bytes] of pngMap.entries()) {
      assert.ok(name.toLowerCase().endsWith('.png'));
      const info = fixtures.inspectPng(bytes);
      assert.equal(info.valid, true, `Starter PNG "${name}" invalid: ${info.error ?? ''}`);
      const img = core.decodePng(bytes);
      assert.equal(img.width, info.width);
      assert.equal(img.height, info.height);
      assert.equal(img.data.byteLength, img.width * img.height * 4);

      let nonZeroPixel = false;
      for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i] + img.data[i + 1] + img.data[i + 2] > 0 && img.data[i + 3] > 0) {
          nonZeroPixel = true;
          break;
        }
      }
      assert.equal(nonZeroPixel, true, `Starter PNG "${name}" decoded to blank image`);
    }
  },
});

defineTest({
  id: 'T1-F17-03',
  tier: 1,
  features: [17],
  kind: 'core',
  title: 'Procedural normal maps exhibit tangent-space neutral normal bias (B>180, R/G≈128)',
  async fn({ assert, core }) {
    requireCoreExports(core, ['generateStarterTextures', 'decodeDds']);
    const ddsMap = core.generateStarterTextures('dds');
    const normalEntries = [...ddsMap.entries()].filter(([name]) => /norm|_nm/i.test(name));
    assert.ok(normalEntries.length >= 1, 'Expected >= 1 procedural normal map');

    for (const [name, bytes] of normalEntries) {
      const img = core.decodeDds(bytes);
      const nPx = img.width * img.height;
      let sumR = 0, sumG = 0, sumB = 0;
      for (let i = 0; i < nPx * 4; i += 4) {
        sumR += img.data[i];
        sumG += img.data[i + 1];
        sumB += img.data[i + 2];
      }
      const meanR = sumR / nPx;
      const meanG = sumG / nPx;
      const meanB = sumB / nPx;
      assert.ok(meanB > 180, `Normal map "${name}" mean B=${meanB.toFixed(1)} must be > 180 (+Z bias)`);
      assert.ok(Math.abs(meanR - 128) <= 35, `Normal map "${name}" mean R=${meanR.toFixed(1)} too far from 128`);
      assert.ok(Math.abs(meanG - 128) <= 35, `Normal map "${name}" mean G=${meanG.toFixed(1)} too far from 128`);
    }
  },
});

defineTest({
  id: 'T1-F17-04',
  tier: 1,
  features: [17],
  kind: 'core',
  title: 'compileTrackProject embeds DX9 DDS textures in dds mode and valid PNG textures in png mode',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseKn5']);
    const resDds = core.compileTrackProject(core.createStarterTemplate('club_circuit'), { textureFormat: 'dds' });
    const resPng = core.compileTrackProject(core.createStarterTemplate('club_circuit'), { textureFormat: 'png' });

    const kn5Dds = getPrimaryKn5Bytes(assert, resDds.bundle);
    assert.equal(core.parseKn5(kn5Dds).ok, true);
    const infoDds = fixtures.inspectKn5Binary(kn5Dds);
    assert.ok(infoDds.textures.length >= 1);
    for (const t of infoDds.textures) {
      const slice = kn5Dds.subarray(t.dataOffset, t.dataOffset + t.dataLength);
      assert.equal(DEC.decode(slice.subarray(0, 4)), 'DDS ', `Expected DDS texture for "${t.name}"`);
      const ddsInfo = fixtures.inspectDds(slice);
      assert.equal(ddsInfo.valid, true);
      assert.equal(ddsInfo.isDx10, false);
    }

    const kn5Png = getPrimaryKn5Bytes(assert, resPng.bundle);
    assert.equal(core.parseKn5(kn5Png).ok, true);
    const infoPng = fixtures.inspectKn5Binary(kn5Png);
    assert.ok(infoPng.textures.length >= 1);
    for (const t of infoPng.textures) {
      const slice = kn5Png.subarray(t.dataOffset, t.dataOffset + t.dataLength);
      assert.deepEqual([...slice.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.equal(fixtures.inspectPng(slice).valid, true, `Embedded PNG "${t.name}" invalid`);
    }
  },
});

defineTest({
  id: 'T1-F17-05',
  tier: 1,
  features: [17],
  kind: 'core',
  title: 'Custom uploaded PNG texture embeds into compiled KN5 texture pool and binds to material',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'generateStarterTextures',
      'encodePng',
      'decodePng',
      'parseKn5',
    ]);
    const rgba = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 255;
      rgba[i + 1] = 0;
      rgba[i + 2] = 255;
      rgba[i + 3] = 255;
    }
    const customPng = core.encodePng({ width: 16, height: 16, data: rgba });
    assert.equal(fixtures.inspectPng(customPng).valid, true);

    const project = core.createStarterTemplate('club_circuit');
    project.customTextures = {
      road: {
        filename: 'custom_asphalt.png',
        slot: 'road',
        mimeType: 'image/png',
        data: customPng,
      },
    };

    const compiled = core.compileTrackProject(project, { textureFormat: 'png' });
    const kn5Bytes = getPrimaryKn5Bytes(assert, compiled.bundle);
    assert.equal(core.parseKn5(kn5Bytes).ok, true);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const geom = extractKn5Geometry(kn5Bytes);
    let matchedTexName = null;
    for (const tex of geom.textures) {
      if (fixtures.inspectPng(tex.bytes).valid) {
        const dec = core.decodePng(tex.bytes);
        if (dec.width === 16 && dec.height === 16) {
          const mid = (8 * 16 + 8) * 4;
          if (dec.data[mid] === 255 && dec.data[mid + 1] === 0 && dec.data[mid + 2] === 255 && dec.data[mid + 3] === 255) {
            matchedTexName = tex.name;
            break;
          }
        }
      }
    }
    assert.ok(matchedTexName, 'Custom 16x16 magenta PNG texture not found in compiled KN5 texture pool');
    const boundMaterials = geom.materials.filter((m) =>
      m.textureMappings.some((tm) => tm.textureName === matchedTexName)
    );
    assert.ok(boundMaterials.length >= 1, `Custom texture "${matchedTexName}" is not bound to any KN5 material slot`);
    assert.ok(
      boundMaterials.some((m) => /road|asphalt/i.test(m.name)),
      `Custom road texture "${matchedTexName}" was not bound to a road material (bound to: ${boundMaterials.map((m) => m.name).join(', ')})`
    );
  },
});

/* ============================================================================
 * Feature 18 — Matched Minimap & UI Art Generator (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F18-01',
  tier: 1,
  features: [18],
  kind: 'core',
  title: 'renderTrackMinimap produces valid decodable mapPng, outlinePng, and previewPng RGBA images',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap', 'decodePng']);
    const project = core.createStarterTemplate('club_circuit');
    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    const pitNodes = getSplineNodes(project.pitLane);
    const pitFrames = Array.isArray(pitNodes) && pitNodes.length >= 2
      ? core.sampleTrackSpline(project.pitLane, 2.0)
      : buildOffsetPitFrames(frames, 14.0);

    const result = core.renderTrackMinimap(frames, pitFrames);
    for (const [label, asset] of [
      ['mapPng', result.mapPng],
      ['outlinePng', result.outlinePng],
      ['previewPng', result.previewPng],
    ]) {
      assert.ok(asset instanceof Uint8Array && asset.byteLength > 33, `${label} missing or empty`);
      const bin = fixtures.inspectPng(asset);
      assert.equal(bin.valid, true, `${label} invalid PNG: ${bin.error ?? ''}`);
      const img = core.decodePng(asset);
      assert.equal(img.width, bin.width);
      assert.equal(img.height, bin.height);
      assert.ok(img.width > 0 && img.height > 0);
      assert.equal(img.data.byteLength, img.width * img.height * 4);
    }
  },
});

defineTest({
  id: 'T1-F18-02',
  tier: 1,
  features: [18],
  kind: 'core',
  title: 'renderTrackMinimap mapIni dimensions match mapPng and project every spline frame inside bounds',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap', 'decodePng']);
    const frames = core.sampleTrackSpline(getMainSpline(core.createStarterTemplate('club_circuit')), 2.0);
    const { mapPng, mapIni } = core.renderTrackMinimap(frames);
    const decoded = core.decodePng(mapPng);
    const cfg = readMapIni(mapIni);

    assert.equal(cfg.width, decoded.width);
    assert.equal(cfg.height, decoded.height);
    assert.ok(Number.isFinite(cfg.scaleFactor) && cfg.scaleFactor > 0);

    for (let i = 0; i < frames.length; i++) {
      const [x, , z] = vec3(frames[i].position);
      const px = (x + cfg.xOffset) / cfg.scaleFactor;
      const py = (z + cfg.zOffset) / cfg.scaleFactor;
      assert.ok(
        px >= 0 && px <= cfg.width && py >= 0 && py <= cfg.height,
        `Frame ${i} projected to (${px.toFixed(1)}, ${py.toFixed(1)}) outside ${cfg.width}x${cfg.height}`
      );
    }
  },
});

defineTest({
  id: 'T1-F18-03',
  tier: 1,
  features: [18],
  kind: 'core',
  title: 'Minimap mapPng has transparent background corners and opaque white pixels at projected spline coordinates',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap', 'decodePng']);
    const frames = core.sampleTrackSpline(getMainSpline(core.createStarterTemplate('club_circuit')), 2.0);
    const { mapPng, mapIni } = core.renderTrackMinimap(frames);
    const img = core.decodePng(mapPng);
    const cfg = readMapIni(mapIni);

    assert.equal(img.data[3], 0, 'mapPng corner (0,0) must be transparent (alpha=0)');

    const sampleCount = 30;
    let hits = 0;
    for (let k = 0; k < sampleCount; k++) {
      const f = frames[Math.floor((k * frames.length) / sampleCount)];
      const [x, , z] = vec3(f.position);
      const cx = Math.round((x + cfg.xOffset) / cfg.scaleFactor);
      const cy = Math.round((z + cfg.zOffset) / cfg.scaleFactor);
      let foundBright = false;
      for (let dy = -1; dy <= 1 && !foundBright; dy++) {
        for (let dx = -1; dx <= 1 && !foundBright; dx++) {
          const px = cx + dx;
          const py = cy + dy;
          if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
          const off = (py * img.width + px) * 4;
          if (img.data[off + 3] > 200 && img.data[off] > 200 && img.data[off + 1] > 200 && img.data[off + 2] > 200) {
            foundBright = true;
          }
        }
      }
      if (foundBright) hits++;
    }
    assert.ok(hits / sampleCount >= 0.9, `Only ${hits}/${sampleCount} spline frames landed on opaque white map pixels`);
  },
});

defineTest({
  id: 'T1-F18-04',
  tier: 1,
  features: [18],
  kind: 'core',
  title: 'Generated outlinePng has transparent background with drawn outline and previewPng has >=320x180 artwork',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap', 'decodePng']);
    const frames = core.sampleTrackSpline(getMainSpline(core.createStarterTemplate('club_circuit')), 2.0);
    const { outlinePng, previewPng } = core.renderTrackMinimap(frames);

    const outline = core.decodePng(outlinePng);
    assert.equal(outline.data[3], 0, 'outlinePng corner (0,0) must be transparent');
    let opaqueOutline = 0;
    const totalOutline = outline.width * outline.height;
    for (let i = 0; i < totalOutline; i++) {
      if (outline.data[i * 4 + 3] > 128) opaqueOutline++;
    }
    assert.ok(
      opaqueOutline > 10 && opaqueOutline < totalOutline * 0.9,
      `outlinePng opaque pixel count ${opaqueOutline}/${totalOutline} out of expected range`
    );

    const preview = core.decodePng(previewPng);
    assert.ok(preview.width >= 320 && preview.height >= 180, `previewPng ${preview.width}x${preview.height} < 320x180`);
    let opaquePreview = 0;
    const colors = new Set();
    const totalPreview = preview.width * preview.height;
    for (let i = 0; i < totalPreview; i += 4) {
      const off = i * 4;
      if (preview.data[off + 3] > 128) opaquePreview++;
      colors.add(`${preview.data[off] >> 4},${preview.data[off + 1] >> 4},${preview.data[off + 2] >> 4}`);
    }
    assert.ok(opaquePreview / Math.ceil(totalPreview / 4) > 0.5, 'previewPng must be predominantly opaque');
    assert.ok(colors.size >= 2, `previewPng must contain >= 2 distinct colors, got ${colors.size}`);
  },
});

defineTest({
  id: 'T1-F18-05',
  tier: 1,
  features: [18],
  kind: 'core',
  title: 'Supplying pitFrames to renderTrackMinimap rasterizes additional pit-lane pixels onto mapPng',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap', 'decodePng']);
    const frames = core.sampleTrackSpline(getMainSpline(core.createStarterTemplate('club_circuit')), 2.0);
    const pitFrames = buildOffsetPitFrames(frames, 20.0, 5, 25);

    const withoutPit = core.renderTrackMinimap(frames);
    const withPit = core.renderTrackMinimap(frames, pitFrames);
    const bytesDiffer =
      withoutPit.mapPng.byteLength !== withPit.mapPng.byteLength ||
      withoutPit.mapPng.some((b, i) => b !== withPit.mapPng[i]);
    assert.equal(bytesDiffer, true, 'Adding pitFrames must change rendered mapPng output');

    const img = core.decodePng(withPit.mapPng);
    const cfg = readMapIni(withPit.mapIni);
    let hits = 0;
    for (const pf of pitFrames) {
      const [x, , z] = vec3(pf.position);
      const cx = Math.round((x + cfg.xOffset) / cfg.scaleFactor);
      const cy = Math.round((z + cfg.zOffset) / cfg.scaleFactor);
      let hit = false;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        for (let dx = -1; dx <= 1 && !hit; dx++) {
          const px = cx + dx;
          const py = cy + dy;
          if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
          if (img.data[(py * img.width + px) * 4 + 3] > 128) hit = true;
        }
      }
      if (hit) hits++;
    }
    assert.ok(hits / pitFrames.length >= 0.85, `Only ${hits}/${pitFrames.length} pitFrames hit opaque pixels on mapPng`);
  },
});

/* ============================================================================
 * Feature 19 — 3 Built-In Starter Templates (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F19-01',
  tier: 1,
  features: [19],
  kind: 'core',
  title: 'STARTER_TEMPLATES exposes all 3 built-in IDs and createStarterTemplate returns distinct TrackProjects',
  async fn({ assert, core }) {
    requireCoreExports(core, ['STARTER_TEMPLATES', 'createStarterTemplate']);
    assert.ok(Array.isArray(core.STARTER_TEMPLATES) && core.STARTER_TEMPLATES.length === 3);
    assert.deepEqual([...core.STARTER_TEMPLATES].sort(), [...STARTER_TEMPLATE_IDS].sort());

    const seenIds = new Set();
    for (const id of STARTER_TEMPLATE_IDS) {
      const proj = core.createStarterTemplate(id);
      assert.ok(proj && typeof proj === 'object');
      const tid = getProjectTrackId(proj);
      assert.ok(
        typeof tid === 'string' && tid.length > 0 && AC_LIMITS.TRACK_ID_REGEX.test(tid),
        `Invalid template trackId "${String(tid)}" for template "${id}"`
      );
      seenIds.add(tid);
      const nodes = getSplineNodes(getMainSpline(proj));
      assert.ok(Array.isArray(nodes) && nodes.length >= 4, `Template "${id}" must have >= 4 control nodes`);
    }
    assert.equal(seenIds.size, 3, 'All 3 starter templates must have distinct trackIds');
  },
});

defineTest({
  id: 'T1-F19-02',
  tier: 1,
  features: [19],
  kind: 'core',
  title: 'Club Circuit starter template compiles as closed loop with pit lane, timing/spawn empties, and valid report',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const project = core.createStarterTemplate('club_circuit');
    assert.equal(isSplineClosed(getMainSpline(project)), true);

    const { bundle, validation } = core.compileTrackProject(project);
    assert.ok(bundle.files.has('ai/fast_lane.ai'));
    assert.ok(bundle.files.has('ai/pit_lane.ai'));

    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);
    const dummies = new Map(info.nodes.filter((n) => n.nodeClass === 1).map((d) => [d.name, d]));
    for (const req of ['AC_TIME_0_L', 'AC_TIME_0_R', 'AC_PIT_0', 'AC_START_0']) {
      const d = dummies.get(req);
      assert.ok(d && d.active === 1, `Club Circuit missing active dummy "${req}"`);
    }
    assert.equal(validation.valid, true, `Club Circuit validation errors: ${JSON.stringify(validation.errors)}`);
    assert.equal(validation.errors.length, 0);
  },
});

defineTest({
  id: 'T1-F19-03',
  tier: 1,
  features: [19],
  kind: 'core',
  title: 'Alpine Hillclimb starter template compiles as open A-to-B climb with >20m elevation and AB gates',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline', 'parseUiTrackJson']);
    const project = core.createStarterTemplate('alpine_hillclimb');
    assert.equal(isSplineClosed(getMainSpline(project)), false);

    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    const ys = frames.map((f) => vec3(f.position)[1]);
    assert.ok(Math.max(...ys) - Math.min(...ys) > 20, 'Alpine Hillclimb must climb > 20m');

    const { bundle, validation } = core.compileTrackProject(project);
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);
    const dummies = new Map(info.nodes.filter((n) => n.nodeClass === 1).map((d) => [d.name, d]));
    for (const req of ['AC_AB_START_L', 'AC_AB_START_R', 'AC_AB_FINISH_L', 'AC_AB_FINISH_R']) {
      const d = dummies.get(req);
      assert.ok(d && d.active === 1, `Alpine Hillclimb missing active dummy "${req}"`);
    }

    const ui = core.parseUiTrackJson(DEC.decode(bundle.files.get('ui/ui_track.json')));
    const runMatches = /point|a2b|hill|climb|stage|one/i.test(String(ui.run ?? ''));
    const tagMatches = Array.isArray(ui.tags) && ui.tags.some((t) => /a2b|hill|point/i.test(String(t)));
    assert.ok(runMatches || tagMatches, `Expected A-to-B indicator in ui_track.json run/tags: ${JSON.stringify(ui)}`);

    assert.equal(validation.valid, true, `Alpine Hillclimb validation errors: ${JSON.stringify(validation.errors)}`);
    assert.equal(validation.errors.length, 0);
  },
});

defineTest({
  id: 'T1-F19-04',
  tier: 1,
  features: [19],
  kind: 'core',
  title: 'Banked Oval starter template compiles as closed banked oval (>=0.15 rad) with valid report',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('banked_oval');
    assert.equal(isSplineClosed(getMainSpline(project)), true);

    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    const maxBank = Math.max(...frames.map((f) => Math.abs(f.bankingRad)));
    assert.ok(maxBank >= 0.15, `Expected banked_oval max |bankingRad| >= 0.15, got ${maxBank}`);

    const { bundle, validation } = core.compileTrackProject(project);
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);
    const dummies = new Map(info.nodes.filter((n) => n.nodeClass === 1).map((d) => [d.name, d]));
    assert.ok(dummies.get('AC_TIME_0_L')?.active === 1);
    assert.ok(dummies.get('AC_TIME_0_R')?.active === 1);

    assert.equal(validation.valid, true, `Banked Oval validation errors: ${JSON.stringify(validation.errors)}`);
    assert.equal(validation.errors.length, 0);
  },
});

defineTest({
  id: 'T1-F19-05',
  tier: 1,
  features: [19],
  kind: 'core',
  title: 'createStarterTemplate returns deeply cloned independent instances with no shared mutable state',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate']);
    const a = core.createStarterTemplate('club_circuit');
    const b = core.createStarterTemplate('club_circuit');
    assert.notEqual(a, b);
    assert.notEqual(getMainSpline(a), getMainSpline(b));

    const bSnapshot = structuredClone(b);
    a.trackId = 'mutated_track';
    const nodesA = getSplineNodes(getMainSpline(a));
    const p0 = getNodePos(nodesA[0]);
    setNodePos(nodesA[0], [p0[0] + 999, p0[1] + 999, p0[2] + 999]);
    nodesA[0].width = 99;
    if ('bankingDeg' in nodesA[0]) nodesA[0].bankingDeg = 45;
    if ('bankingRad' in nodesA[0]) nodesA[0].bankingRad = 0.75;
    if ('banking' in nodesA[0]) nodesA[0].banking = 45;
    if (a.metadata && typeof a.metadata === 'object') a.metadata.name = 'Mutated Track';

    assert.deepEqual(b, bSnapshot, 'Mutating one createStarterTemplate instance must never affect another');
  },
});
