import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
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

function identityMat(tx = 0, ty = 0, tz = 0) {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ];
}

function getMainSpline(project) {
  return project?.spline ?? project?.roadSpline ?? project?.mainSpline;
}

function getAiHeader(ai) {
  return {
    version: ai?.header?.version ?? ai?.version,
    detailCount: ai?.header?.detailCount ?? ai?.detailCount ?? ai?.idealPoints?.length,
  };
}

function getAiIdealPos(pt) {
  if (pt?.position != null) return vec3(pt.position);
  return [Number(pt.x), Number(pt.y), Number(pt.z)];
}

function getAiIdealLen(pt) {
  return Number(pt?.length ?? pt?.dist ?? pt?.s ?? 0);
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
    blackFlagTime: Number(s?.blackFlagTime ?? s?.BLACK_FLAG_TIME ?? 0),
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

function findMatchingIssues(report, pattern, { onlyErrors = false } = {}) {
  const pool = onlyErrors
    ? (report.errors ?? [])
    : [...(report.errors ?? []), ...(report.warnings ?? [])];
  return pool.filter((issue) => {
    const haystack = `${issue.code ?? ''} ${issue.message ?? ''} ${issue.path ?? ''}`;
    return pattern.test(haystack);
  });
}

/**
 * Clean-room KN5 v5/v6 binary geometry reader returning Dummies, Meshes (with full
 * vertex pos/normal/uv/tangent and uint16 indices), Textures, and Materials.
 */
function extractKn5Meshes(bytes) {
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
    textures.push({ type, name, bytes: u8.subarray(off, off + len) });
    off += len;
  }

  const matCount = readI32();
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const name = readStr();
    const shaderName = readStr();
    readU8(); // blendMode
    readU8(); // alphaTested
    readI32(); // depthMode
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
      readI32(); // layer
      readF32(); // lodIn
      readF32(); // lodOut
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
      throw new Error(`Unsupported nodeClass=${nodeClass}`);
    }

    for (let c = 0; c < childCount; c++) walk();
  }

  walk();
  return { version, textures, materials, dummies, meshes, exactEof: off === u8.byteLength };
}

/* ============================================================================
 * Feature 06 — Metric Right-Handed Y-Up Space & Physics Naming (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F06-01',
  tier: 1,
  features: [6],
  kind: 'core',
  title: 'Sampled spline frames form a metric right-handed Y-up orthonormal basis',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    assert.ok(Array.isArray(frames) && frames.length >= 50, `Expected >= 50 frames, got ${frames?.length}`);

    let handednessSign = null;
    let prevS = -1;
    let prevP = null;

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const P = vec3(f.position);
      const T = vec3(f.tangent);
      const N = vec3(f.normal);
      const B = vec3(f.binormal);

      for (const v of [P, T, N, B]) {
        assert.ok(v.every(Number.isFinite), `Non-finite vector at frame ${i}`);
      }
      assert.ok(Math.abs(len3(T) - 1) < 1e-2, `Tangent not unit length at frame ${i}: ${len3(T)}`);
      assert.ok(Math.abs(len3(N) - 1) < 1e-2, `Normal not unit length at frame ${i}: ${len3(N)}`);
      assert.ok(Math.abs(len3(B) - 1) < 1e-2, `Binormal not unit length at frame ${i}: ${len3(B)}`);

      assert.ok(Math.abs(dot3(T, N)) < 1e-2, `T·N not orthogonal at frame ${i}`);
      assert.ok(Math.abs(dot3(T, B)) < 1e-2, `T·B not orthogonal at frame ${i}`);
      assert.ok(Math.abs(dot3(N, B)) < 1e-2, `N·B not orthogonal at frame ${i}`);

      const triple = dot3(cross3(B, N), T);
      assert.ok(Math.abs(Math.abs(triple) - 1) < 1e-2, `Degenerate basis triple product at frame ${i}: ${triple}`);
      if (handednessSign === null) {
        handednessSign = Math.sign(triple);
      } else {
        assert.equal(Math.sign(triple), handednessSign, `Handedness flipped at frame ${i}`);
      }

      assert.ok(N[1] > 0.5, `Normal Y expected > 0.5 at frame ${i}, got ${N[1]}`);
      assert.ok(Number.isFinite(f.s) && f.s >= prevS, `Arc length s must be monotonic at frame ${i}`);
      if (i > 0) {
        assert.ok(f.s > prevS, `Arc length s must strictly increase at frame ${i}`);
        assert.ok(
          Math.abs((f.s - prevS) - dist3(prevP, P)) < 0.5,
          `Metric scale mismatch between ds=${f.s - prevS} and Euclidean dist=${dist3(prevP, P)} at frame ${i}`
        );
      }
      prevS = f.s;
      prevP = P;
    }
  },
});

defineTest({
  id: 'T1-F06-02',
  tier: 1,
  features: [6],
  kind: 'core',
  title: 'Compiled physics collider meshes follow <ID><KEY>* naming with ID>=1 and active=1',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle, mainScene } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    assert.ok(mainScene != null);

    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    const info = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(info.valid, true, `KN5 invalid: ${info.error ?? ''}`);
    assert.equal(info.exactEof, true);

    const meshes = info.nodes.filter((n) => n.nodeClass === 2);
    const roadMeshes = meshes.filter((m) => /^[1-9]\d*ROAD/i.test(m.name));
    const kerbMeshes = meshes.filter((m) => /^[1-9]\d*KERB/i.test(m.name));
    const terrainMeshes = meshes.filter((m) => /^[1-9]\d*(GRASS|SAND)/i.test(m.name));
    const pitMeshes = meshes.filter((m) => /^[1-9]\d*PIT/i.test(m.name));
    const wallMeshes = meshes.filter((m) => /^[1-9]\d*WALL/i.test(m.name));

    assert.ok(roadMeshes.length >= 1, 'Expected >= 1 active 1ROAD* physics mesh');
    assert.ok(kerbMeshes.length >= 1, 'Expected >= 1 active 1KERB* physics mesh');
    assert.ok(terrainMeshes.length >= 1, 'Expected >= 1 active 1GRASS*/1SAND* physics mesh');
    assert.ok(pitMeshes.length >= 1, 'Expected >= 1 active 1PIT* physics mesh');
    assert.ok(wallMeshes.length >= 1, 'Expected >= 1 active 1WALL* physics mesh');

    const allPhysics = meshes.filter((m) => /^[1-9]\d*(ROAD|KERB|GRASS|SAND|PIT|WALL)/i.test(m.name));
    for (const m of allPhysics) {
      assert.equal(m.active, 1, `Physics collider "${m.name}" must have active=1`);
      assert.ok(m.vertexCount > 0 && m.indexCount > 0, `Physics collider "${m.name}" must have non-empty geometry`);
    }

    const zeroLeadingRoad = meshes.filter((m) => /^0ROAD/i.test(m.name) && m.isRenderable === 0);
    assert.equal(zeroLeadingRoad.length, 0, 'Physics road collider must never use leading 0 (0ROAD)');
  },
});

defineTest({
  id: 'T1-F06-03',
  tier: 1,
  features: [6],
  kind: 'core',
  title: 'Physics road 1ROAD is non-renderable while visual VIS_ROAD is renderable without positive digit prefix',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);

    const meshes = info.nodes.filter((n) => n.nodeClass === 2);
    const physRoads = meshes.filter((m) => /^[1-9]\d*ROAD/i.test(m.name));
    const visRoads = meshes.filter((m) => /^(VIS_ROAD|0ROAD)/i.test(m.name));

    assert.ok(physRoads.length >= 1, 'Expected >= 1 physics 1ROAD* mesh');
    for (const m of physRoads) {
      assert.equal(m.active, 1, `Physics road "${m.name}" must be active`);
      assert.equal(m.isRenderable, 0, `Physics road "${m.name}" must be non-renderable (isRenderable=0)`);
      assert.equal(m.castShadows, 0, `Physics road "${m.name}" must not cast shadows`);
    }

    assert.ok(visRoads.length >= 1, 'Expected >= 1 visual VIS_ROAD* mesh');
    for (const m of visRoads) {
      assert.equal(m.active, 1, `Visual road "${m.name}" must be active`);
      assert.equal(m.isRenderable, 1, `Visual road "${m.name}" must be renderable (isRenderable=1)`);
      assert.equal(/^[1-9]/.test(m.name), false, `Visual road "${m.name}" must not start with positive physics digit`);
    }
  },
});

defineTest({
  id: 'T1-F06-04',
  tier: 1,
  features: [6],
  kind: 'core',
  title: 'Compiled track maintains metric 1.0=1m scale across spline length, ui_track.json, and road mesh width',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline', 'parseUiTrackJson']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const frames = core.sampleTrackSpline(getMainSpline(project), 1.0);
    let arcLen = 0;
    for (let i = 1; i < frames.length; i++) {
      arcLen += dist3(vec3(frames[i - 1].position), vec3(frames[i].position));
    }
    arcLen += dist3(vec3(frames[frames.length - 1].position), vec3(frames[0].position));

    const ui = core.parseUiTrackJson(DEC.decode(bundle.files.get('ui/ui_track.json')));
    const uiLen = Number.parseFloat(String(ui.length));
    assert.ok(Number.isFinite(uiLen) && uiLen > 50, `Invalid ui_track.json length: ${ui.length}`);
    assert.ok(
      Math.abs(uiLen - arcLen) / arcLen <= 0.05,
      `ui_track.json length ${uiLen}m deviates >5% from metric spline arc length ${arcLen.toFixed(1)}m`
    );

    const geom = extractKn5Meshes(kn5Bytes);
    const roadVerts = geom.meshes
      .filter((m) => /^[1-9]\d*ROAD/i.test(m.name))
      .flatMap((m) => m.vertices);
    assert.ok(roadVerts.length > 0);

    const F = frames[Math.floor(frames.length / 2)];
    const fPos = vec3(F.position);
    const fTan = vec3(F.tangent);
    const fBin = vec3(F.binormal);

    let minProj = Infinity;
    let maxProj = -Infinity;
    for (const v of roadVerts) {
      if (distXZ(v.pos, fPos) > F.width * 1.25) continue;
      const d = sub3(v.pos, fPos);
      if (Math.abs(dot3(d, fTan)) <= 1.5) {
        const proj = dot3(d, fBin);
        if (proj < minProj) minProj = proj;
        if (proj > maxProj) maxProj = proj;
      }
    }
    assert.ok(Number.isFinite(minProj) && Number.isFinite(maxProj), 'No 1ROAD vertices found near mid-lap frame');
    const measuredWidth = maxProj - minProj;
    assert.ok(
      Math.abs(measuredWidth - F.width) <= 0.6,
      `Measured 1ROAD width ${measuredWidth.toFixed(3)}m vs spline width ${F.width}m exceeds 0.6m tolerance`
    );
  },
});

defineTest({
  id: 'T1-F06-05',
  tier: 1,
  features: [6],
  kind: 'core',
  title: 'Compiled root Dummy has identity 4x4 transform and road vertices preserve Y-up spline elevation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    const info = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(info.valid, true);

    const root = info.nodes[0];
    assert.equal(root.nodeClass, 1);
    assert.equal(root.active, 1);
    const idMat = identityMat();
    for (let i = 0; i < 16; i++) {
      assert.ok(
        Math.abs(root.transform[i] - idMat[i]) < 1e-5,
        `Root transform[${i}] expected ${idMat[i]}, got ${root.transform[i]}`
      );
    }

    const geom = extractKn5Meshes(kn5Bytes);
    const roadVerts = geom.meshes
      .filter((m) => /^[1-9]\d*ROAD/i.test(m.name))
      .flatMap((m) => m.vertices);
    assert.ok(roadVerts.length > 0);

    let minRoadY = Infinity;
    let maxRoadY = -Infinity;
    for (const v of roadVerts) {
      assert.ok(v.pos.every(Number.isFinite), 'Non-finite 1ROAD vertex coordinate');
      if (v.pos[1] < minRoadY) minRoadY = v.pos[1];
      if (v.pos[1] > maxRoadY) maxRoadY = v.pos[1];
    }

    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);
    let minSplineY = Infinity;
    let maxSplineY = -Infinity;
    for (const f of frames) {
      const y = vec3(f.position)[1];
      if (y < minSplineY) minSplineY = y;
      if (y > maxSplineY) maxSplineY = y;
    }

    assert.ok(Math.abs(minRoadY - minSplineY) <= 3.0, `Road minY ${minRoadY} vs spline minY ${minSplineY}`);
    assert.ok(Math.abs(maxRoadY - maxSplineY) <= 3.0, `Road maxY ${maxRoadY} vs spline maxY ${maxSplineY}`);
  },
});

/* ============================================================================
 * Feature 07 — AC Spawn, Timing & Special Empties (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F07-01',
  tier: 1,
  features: [7],
  kind: 'core',
  title: 'Closed circuit emits active AC_PIT, AC_START, AC_HOTLAP_START_0, and AC_TIME_0_L/R Dummy empties',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);

    const dummies = info.nodes.filter((n) => n.nodeClass === 1);
    const byName = new Map(dummies.map((d) => [d.name, d]));

    const pitNums = dummies
      .map((d) => /^AC_PIT_(\d+)$/.exec(d.name))
      .filter(Boolean)
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b);
    const startNums = dummies
      .map((d) => /^AC_START_(\d+)$/.exec(d.name))
      .filter(Boolean)
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b);

    assert.ok(pitNums.length >= 1, 'Expected >= 1 AC_PIT_0..N dummy');
    pitNums.forEach((n, idx) => assert.equal(n, idx, `AC_PIT indices must be contiguous 0..N-1`));
    assert.ok(startNums.length >= 1, 'Expected >= 1 AC_START_0..M dummy');
    startNums.forEach((n, idx) => assert.equal(n, idx, `AC_START indices must be contiguous 0..M-1`));

    assert.ok(byName.has('AC_HOTLAP_START_0'), 'Missing AC_HOTLAP_START_0');
    assert.ok(byName.has('AC_TIME_0_L'), 'Missing AC_TIME_0_L');
    assert.ok(byName.has('AC_TIME_0_R'), 'Missing AC_TIME_0_R');

    for (const d of dummies) {
      if (/^AC_(PIT|START|HOTLAP_START|TIME)_/.test(d.name)) {
        assert.equal(d.nodeClass, 1);
        assert.equal(d.active, 1, `AC empty "${d.name}" must have active=1`);
      }
    }

    for (const sector of [1, 2]) {
      const hasL = byName.has(`AC_TIME_${sector}_L`);
      const hasR = byName.has(`AC_TIME_${sector}_R`);
      assert.equal(hasL, hasR, `Sector ${sector} AC_TIME_${sector}_L and _R must be paired`);
    }
    assert.equal(dummies.some((d) => /^AC_TIME_3_/.test(d.name)), false, 'AC supports max 2 intermediate sectors');
  },
});

defineTest({
  id: 'T1-F07-02',
  tier: 1,
  features: [7],
  kind: 'core',
  title: 'AC spawn Dummy transforms are unit-scale orthonormal, Y-up, Z-forward along road, and elevated above surface',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline', 'parseAiSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.equal(fixtures.inspectKn5Binary(kn5Bytes).valid, true);

    const geom = extractKn5Meshes(kn5Bytes);
    const frames = core.sampleTrackSpline(getMainSpline(project), 1.0);
    const pitAi = core.parseAiSpline(bundle.files.get('ai/pit_lane.ai'));
    const roadVerts = geom.meshes.filter((m) => /^[1-9]\d*ROAD/i.test(m.name)).flatMap((m) => m.vertices);
    const pitVerts = geom.meshes.filter((m) => /^[1-9]\d*PIT/i.test(m.name)).flatMap((m) => m.vertices);

    const nearestVertY = (verts, pos) => {
      let bestY = null;
      let bestD = Infinity;
      for (const v of verts) {
        const d = distXZ(v.pos, pos);
        if (d < bestD) {
          bestD = d;
          bestY = v.pos[1];
        }
      }
      return bestY;
    };

    for (const name of ['AC_PIT_0', 'AC_START_0', 'AC_HOTLAP_START_0']) {
      const dummy = geom.dummies.find((d) => d.name === name);
      assert.ok(dummy, `Missing ${name}`);
      const m = dummy.transform;
      const right = [m[0], m[1], m[2]];
      const up = [m[4], m[5], m[6]];
      const fwd = [m[8], m[9], m[10]];
      const pos = [m[12], m[13], m[14]];

      assert.ok(Math.abs(len3(right) - 1) < 1e-2, `${name} right axis not unit`);
      assert.ok(Math.abs(len3(up) - 1) < 1e-2, `${name} up axis not unit`);
      assert.ok(Math.abs(len3(fwd) - 1) < 1e-2, `${name} fwd axis not unit`);
      assert.ok(Math.abs(dot3(right, up)) < 1e-2 && Math.abs(dot3(right, fwd)) < 1e-2 && Math.abs(dot3(up, fwd)) < 1e-2);
      assert.ok(Math.abs(m[15] - 1) < 1e-4, `${name} m[15] must be 1`);
      assert.ok(up[1] > 0.5, `${name} +Y must point up`);

      if (name === 'AC_PIT_0') {
        const surfY = nearestVertY(pitVerts, pos);
        assert.ok(surfY !== null, 'No 1PIT vertices found');
        const dy = pos[1] - surfY;
        assert.ok(dy >= 0.25 && dy <= 1.55, `AC_PIT_0 clearance ${dy}m out of [0.25, 1.55]`);

        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < pitAi.idealPoints.length; i++) {
          const d = distXZ(getAiIdealPos(pitAi.idealPoints[i]), pos);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        const pitFwd = vec3(pitAi.detailPoints[bestIdx].forwardVector);
        assert.ok(dot3(fwd, pitFwd) > 0.8, `AC_PIT_0 +Z not aligned with pit_lane.ai forwardVector (dot=${dot3(fwd, pitFwd)})`);
      } else {
        const F = findNearestFrame(frames, pos);
        assert.ok(dot3(fwd, vec3(F.tangent)) > 0.8, `${name} +Z not aligned with road tangent`);
        const surfY = nearestVertY(roadVerts, pos) ?? vec3(F.position)[1];
        const dy = pos[1] - surfY;
        assert.ok(dy >= 0.25 && dy <= 1.55, `${name} clearance ${dy}m out of [0.25, 1.55]`);
      }
    }
  },
});

defineTest({
  id: 'T1-F07-03',
  tier: 1,
  features: [7],
  kind: 'core',
  title: 'Point-to-Point hillclimb emits active symmetric AC_AB_START_L/R and AC_AB_FINISH_L/R timing gates',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('alpine_hillclimb');
    const { bundle } = core.compileTrackProject(project);
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);

    const byName = new Map(info.nodes.filter((n) => n.nodeClass === 1).map((d) => [d.name, d]));
    const sL = byName.get('AC_AB_START_L');
    const sR = byName.get('AC_AB_START_R');
    const fL = byName.get('AC_AB_FINISH_L');
    const fR = byName.get('AC_AB_FINISH_R');
    for (const [label, node] of [['AC_AB_START_L', sL], ['AC_AB_START_R', sR], ['AC_AB_FINISH_L', fL], ['AC_AB_FINISH_R', fR]]) {
      assert.ok(node, `Missing ${label}`);
      assert.equal(node.nodeClass, 1);
      assert.equal(node.active, 1);
    }

    const posOf = (d) => [d.transform[12], d.transform[13], d.transform[14]];
    const frames = core.sampleTrackSpline(getMainSpline(project), 2.0);

    const pSL = posOf(sL);
    const pSR = posOf(sR);
    const midStart = [(pSL[0] + pSR[0]) / 2, (pSL[1] + pSR[1]) / 2, (pSL[2] + pSR[2]) / 2];
    const fNearStart = findNearestFrame(frames, midStart);
    assert.ok(
      fNearStart.t <= 0.15,
      `AC_AB_START gate must be near start of stage (t=${fNearStart.t.toFixed(3)} > 0.15)`
    );
    assert.ok(
      dot3(sub3(pSL, vec3(fNearStart.position)), vec3(fNearStart.binormal)) *
        dot3(sub3(pSR, vec3(fNearStart.position)), vec3(fNearStart.binormal)) < 0,
      'AC_AB_START_L and _R must lie on opposite sides of road centerline'
    );
    assert.ok(dist3(pSL, pSR) >= fNearStart.width * 0.8, 'AC_AB_START gate span must cover road width');

    const pFL = posOf(fL);
    const pFR = posOf(fR);
    const midFinish = [(pFL[0] + pFR[0]) / 2, (pFL[1] + pFR[1]) / 2, (pFL[2] + pFR[2]) / 2];
    const fNearEnd = findNearestFrame(frames, midFinish);
    assert.ok(
      fNearEnd.t >= 0.85,
      `AC_AB_FINISH gate must be near end of stage (t=${fNearEnd.t.toFixed(3)} < 0.85)`
    );
    assert.ok(
      dot3(sub3(pFL, vec3(fNearEnd.position)), vec3(fNearEnd.binormal)) *
        dot3(sub3(pFR, vec3(fNearEnd.position)), vec3(fNearEnd.binormal)) < 0,
      'AC_AB_FINISH_L and _R must lie on opposite sides of road centerline'
    );
    assert.ok(dist3(pFL, pFR) >= fNearEnd.width * 0.8, 'AC_AB_FINISH gate span must cover road width');
    assert.ok(dist3(midStart, midFinish) > 50, 'Start and Finish gates must be well separated (> 50m)');
  },
});

defineTest({
  id: 'T1-F07-04',
  tier: 1,
  features: [7],
  kind: 'core',
  title: 'Closed circuit AC_TIME_0_L/R spans road centerline and AC_HOTLAP_START_0 sits upstream facing start/finish',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'sampleTrackSpline']);
    const project = core.createStarterTemplate('club_circuit');
    const { bundle } = core.compileTrackProject(project);
    const info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    assert.equal(info.valid, true);

    const byName = new Map(info.nodes.filter((n) => n.nodeClass === 1).map((d) => [d.name, d]));
    const tL = byName.get('AC_TIME_0_L');
    const tR = byName.get('AC_TIME_0_R');
    const hot = byName.get('AC_HOTLAP_START_0');
    assert.ok(tL && tR && hot);

    const frames = core.sampleTrackSpline(getMainSpline(project), 1.0);
    const totalArcLen =
      frames[frames.length - 1].s + dist3(vec3(frames[frames.length - 1].position), vec3(frames[0].position));

    const pL = [tL.transform[12], tL.transform[13], tL.transform[14]];
    const pR = [tR.transform[12], tR.transform[13], tR.transform[14]];
    const mid = [(pL[0] + pR[0]) / 2, (pL[1] + pR[1]) / 2, (pL[2] + pR[2]) / 2];
    const F0 = findNearestFrame(frames, mid);

    assert.ok(
      dot3(sub3(pL, vec3(F0.position)), vec3(F0.binormal)) *
        dot3(sub3(pR, vec3(F0.position)), vec3(F0.binormal)) < 0,
      'AC_TIME_0_L and _R must straddle opposite sides of centerline'
    );
    assert.ok(dist3(pL, pR) >= F0.width * 0.8, 'AC_TIME_0 gate span must cover road width');

    const pHot = [hot.transform[12], hot.transform[13], hot.transform[14]];
    const fwdHot = [hot.transform[8], hot.transform[9], hot.transform[10]];
    const FHot = findNearestFrame(frames, pHot);

    const forwardDistToSF = ((F0.s - FHot.s) % totalArcLen + totalArcLen) % totalArcLen;
    assert.ok(
      forwardDistToSF > 5 && forwardDistToSF < totalArcLen * 0.5,
      `AC_HOTLAP_START_0 must sit upstream of Start/Finish (forwardDistToSF=${forwardDistToSF.toFixed(1)}m, total=${totalArcLen.toFixed(1)}m)`
    );
    assert.ok(dot3(fwdHot, vec3(FHot.tangent)) > 0.8, 'AC_HOTLAP_START_0 must face forward toward Start/Finish');
  },
});

defineTest({
  id: 'T1-F07-05',
  tier: 1,
  features: [7],
  kind: 'core',
  title: 'Special AC empties (AC_CREW, AC_POBJECT, AC_AUDIO, KS_START_LIGHT_0..4) round-trip via KN5 and overlay compiler',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseKn5', 'writeKn5', 'compileOverlayKn5', 'parseModelsIni']);
    const specials = [
      { name: 'AC_CREW_0', type: 'AC_CREW', pos: [12, 0.5, -10] },
      { name: 'AC_POBJECT_CONE_0', type: 'AC_POBJECT', pos: [7, 0.25, 15] },
      { name: 'AC_AUDIO_CROWD_0', type: 'AC_AUDIO', pos: [20, 3.0, 0] },
      { name: 'KS_START_LIGHT_0', type: 'KS_START_LIGHT', pos: [-2, 5.5, 0] },
      { name: 'KS_START_LIGHT_1', type: 'KS_START_LIGHT', pos: [-1, 5.5, 0] },
      { name: 'KS_START_LIGHT_2', type: 'KS_START_LIGHT', pos: [0, 5.5, 0] },
      { name: 'KS_START_LIGHT_3', type: 'KS_START_LIGHT', pos: [1, 5.5, 0] },
      { name: 'KS_START_LIGHT_4', type: 'KS_START_LIGHT', pos: [2, 5.5, 0] },
    ];

    const rootNode = {
      nodeClass: 1,
      name: 'ROOT',
      active: 1,
      transform: identityMat(),
      children: specials.map((s) => ({
        nodeClass: 1,
        name: s.name,
        active: 1,
        transform: identityMat(s.pos[0], s.pos[1], s.pos[2]),
        children: [],
      })),
    };

    const seedBytes = fixtures.buildKn5({ version: 5, rootNode });
    const parsed = core.parseKn5(seedBytes);
    assert.equal(parsed.ok, true);
    const reBytes = core.writeKn5(parsed.scene);
    const reParsed = core.parseKn5(reBytes);
    assert.equal(reParsed.ok, true);
    assert.equal(reParsed.bytesRead, reBytes.byteLength);

    const binInfo = fixtures.inspectKn5Binary(reBytes);
    assert.equal(binInfo.valid, true);
    assert.equal(binInfo.exactEof, true);

    for (const s of specials) {
      const found = binInfo.nodes.find((n) => n.name === s.name);
      assert.ok(found, `Missing special empty "${s.name}" after KN5 round-trip`);
      assert.equal(found.nodeClass, 1);
      assert.equal(found.active, 1);
      assert.ok(Math.abs(found.transform[12] - s.pos[0]) < 1e-4);
      assert.ok(Math.abs(found.transform[13] - s.pos[1]) < 1e-4);
      assert.ok(Math.abs(found.transform[14] - s.pos[2]) < 1e-4);
    }

    const overlayObjects = specials.map((s, idx) => ({
      id: `sp_${idx}`,
      name: s.name,
      type: s.type,
      position: s.pos,
      rotation: [0, 0, 0],
    }));
    const ovResult = core.compileOverlayKn5(overlayObjects, 'test_circuit', 'gp');
    assert.equal(core.parseKn5(ovResult.overlayKn5).ok, true);
    const ovInfo = fixtures.inspectKn5Binary(ovResult.overlayKn5);
    assert.equal(ovInfo.valid, true);
    assert.equal(ovInfo.exactEof, true);
    for (const s of specials) {
      assert.ok(ovInfo.nodeNames.includes(s.name), `Overlay KN5 missing "${s.name}"`);
    }
    assert.ok(core.parseModelsIni(ovResult.modelsIniText) != null);
    assert.ok(ovResult.modelsIniText.includes('test_circuit.kn5'));
  },
});

/* ============================================================================
 * Feature 08 — Binary .ai v7 Codec & Generator (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F08-01',
  tier: 1,
  features: [8],
  kind: 'core',
  title: 'Compiled fast_lane.ai has valid v7 header, extraCount parity, and lossless parse/write round-trip',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline', 'writeAiSpline']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const aiBytes = bundle.files.get('ai/fast_lane.ai');
    assert.ok(aiBytes instanceof Uint8Array && aiBytes.byteLength > 20);

    const binInfo = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(binInfo.valid, true, `inspectAiSplineBinary failed: ${binInfo.error ?? ''}`);
    assert.equal(binInfo.version, 7);
    assert.ok(binInfo.detailCount > 0);
    assert.equal(binInfo.extraCount, binInfo.detailCount);
    assert.equal(binInfo.extraCountMatches, true);

    const ai1 = core.parseAiSpline(aiBytes);
    const hdr = getAiHeader(ai1);
    assert.equal(hdr.version, 7);
    assert.equal(ai1.idealPoints.length, binInfo.detailCount);
    assert.equal(ai1.detailPoints.length, binInfo.detailCount);

    const reBytes = core.writeAiSpline(ai1);
    assert.equal(fixtures.inspectAiSplineBinary(reBytes).valid, true);
    const ai2 = core.parseAiSpline(reBytes);
    assert.equal(ai2.idealPoints.length, ai1.idealPoints.length);
    assert.equal(ai2.detailPoints.length, ai1.detailPoints.length);

    const sampleIndices = [0, Math.floor(ai1.idealPoints.length / 2), ai1.idealPoints.length - 1];
    for (const idx of sampleIndices) {
      const p1 = getAiIdealPos(ai1.idealPoints[idx]);
      const p2 = getAiIdealPos(ai2.idealPoints[idx]);
      assert.ok(dist3(p1, p2) < 1e-4, `Ideal point ${idx} position drifted after round-trip`);
      assert.ok(Math.abs(getAiIdealLen(ai1.idealPoints[idx]) - getAiIdealLen(ai2.idealPoints[idx])) < 1e-4);

      const d1 = ai1.detailPoints[idx];
      const d2 = ai2.detailPoints[idx];
      for (const field of ['speed', 'sideLeft', 'sideRight', 'radius', 'camber', 'grade']) {
        assert.ok(Math.abs(d1[field] - d2[field]) < 1e-4, `detailPoints[${idx}].${field} mismatch`);
      }
      assert.ok(dist3(vec3(d1.normal), vec3(d2.normal)) < 1e-4);
      assert.ok(dist3(vec3(d1.forwardVector), vec3(d2.forwardVector)) < 1e-4);
    }
  },
});

defineTest({
  id: 'T1-F08-02',
  tier: 1,
  features: [8],
  kind: 'core',
  title: 'Compiled fast_lane.ai detail points satisfy border widths >=1.5m, finite speed/radius, unit vectors, and monotonic length',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const aiBytes = bundle.files.get('ai/fast_lane.ai');
    const binInfo = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(binInfo.valid, true);
    assert.ok(binInfo.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M, `minSideLeft=${binInfo.minSideLeft} < 1.5m`);
    assert.ok(binInfo.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M, `minSideRight=${binInfo.minSideRight} < 1.5m`);
    assert.equal(binInfo.monotonicLength, true);

    const ai = core.parseAiSpline(aiBytes);
    assert.ok(Math.abs(getAiIdealLen(ai.idealPoints[0])) < 1e-4, 'Point 0 length must start at 0');

    for (let i = 0; i < ai.detailPoints.length; i++) {
      const d = ai.detailPoints[i];
      assert.ok(d.sideLeft >= 1.5 && d.sideRight >= 1.5, `Narrow border at ${i}: L=${d.sideLeft}, R=${d.sideRight}`);
      assert.ok(Number.isFinite(d.speed) && d.speed > 0, `Invalid speed at ${i}: ${d.speed}`);
      assert.ok(Number.isFinite(d.radius), `Non-finite radius at ${i}`);
      assert.ok(Math.abs(len3(vec3(d.normal)) - 1) < 0.05, `Non-unit normal at ${i}`);
      assert.ok(Math.abs(len3(vec3(d.forwardVector)) - 1) < 0.05, `Non-unit forwardVector at ${i}`);
      if (i > 0) {
        assert.ok(
          getAiIdealLen(ai.idealPoints[i]) >= getAiIdealLen(ai.idealPoints[i - 1]),
          `Non-monotonic length at ${i}`
        );
      }
    }
  },
});

defineTest({
  id: 'T1-F08-03',
  tier: 1,
  features: [8],
  kind: 'core',
  title: 'Compiled fast_lane.ai Point 0 aligns with AC_TIME_0 gate midpoint with <10k points and 1-3m spacing',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const kn5Info = fixtures.inspectKn5Binary(getPrimaryKn5Bytes(assert, bundle));
    const tL = kn5Info.nodes.find((n) => n.name === 'AC_TIME_0_L');
    const tR = kn5Info.nodes.find((n) => n.name === 'AC_TIME_0_R');
    assert.ok(tL && tR);
    const midX = (tL.transform[12] + tR.transform[12]) / 2;
    const midZ = (tL.transform[14] + tR.transform[14]) / 2;

    const aiBytes = bundle.files.get('ai/fast_lane.ai');
    const binInfo = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(binInfo.valid, true);
    const xzErr = Math.hypot(binInfo.point0.x - midX, binInfo.point0.z - midZ);
    assert.ok(xzErr <= 2.5, `fast_lane.ai Point 0 XZ distance from AC_TIME_0 midpoint is ${xzErr.toFixed(2)}m (> 2.5m)`);

    assert.ok(
      binInfo.detailCount > 20 && binInfo.detailCount < AC_LIMITS.MAX_AI_POINTS_TARGET,
      `Expected 20 < detailCount < 10000, got ${binInfo.detailCount}`
    );

    const ai = core.parseAiSpline(aiBytes);
    const totalLen = getAiIdealLen(ai.idealPoints[ai.idealPoints.length - 1]);
    const avgSpacing = totalLen / (ai.idealPoints.length - 1);
    assert.ok(avgSpacing >= 0.8 && avgSpacing <= 3.5, `Average AI spacing ${avgSpacing.toFixed(2)}m out of [0.8, 3.5]m`);
  },
});

defineTest({
  id: 'T1-F08-04',
  tier: 1,
  features: [8],
  kind: 'core',
  title: 'Compiled club_circuit emits valid v7 ai/pit_lane.ai with >=1.5m borders merging near fast_lane.ai',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    assert.ok(bundle.files.has('ai/pit_lane.ai'), 'Club Circuit must emit ai/pit_lane.ai');

    const pitBytes = bundle.files.get('ai/pit_lane.ai');
    const pitBin = fixtures.inspectAiSplineBinary(pitBytes);
    assert.equal(pitBin.valid, true, `pit_lane.ai invalid: ${pitBin.error ?? ''}`);
    assert.equal(pitBin.version, 7);
    assert.equal(pitBin.extraCountMatches, true);
    assert.ok(pitBin.detailCount >= 5);
    assert.ok(pitBin.minSideLeft >= 1.5 && pitBin.minSideRight >= 1.5);

    const pitAi = core.parseAiSpline(pitBytes);
    const fastAi = core.parseAiSpline(bundle.files.get('ai/fast_lane.ai'));
    const minDistToFast = (pt) => {
      let best = Infinity;
      for (const fp of fastAi.idealPoints) {
        const d = distXZ(pt, getAiIdealPos(fp));
        if (d < best) best = d;
      }
      return best;
    };

    const entryDist = minDistToFast(getAiIdealPos(pitAi.idealPoints[0]));
    const exitDist = minDistToFast(getAiIdealPos(pitAi.idealPoints[pitAi.idealPoints.length - 1]));
    assert.ok(entryDist <= 20.0, `Pit entry distance ${entryDist.toFixed(2)}m from fast_lane.ai exceeds 20m`);
    assert.ok(exitDist <= 20.0, `Pit exit distance ${exitDist.toFixed(2)}m from fast_lane.ai exceeds 20m`);
  },
});

defineTest({
  id: 'T1-F08-05',
  tier: 1,
  features: [8],
  kind: 'core',
  title: 'Binary v7 codec round-trips ideal_line.ai preserving camber, grade, tag, normal, and forwardVector',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseAiSpline', 'writeAiSpline']);
    const seedBytes = fixtures.buildAiSpline({
      pointCount: 32,
      radiusMeters: 100,
      closed: true,
      sideLeft: 4.5,
      sideRight: 5.5,
    });
    const spline = core.parseAiSpline(seedBytes);
    assert.ok(Array.isArray(spline.detailPoints) && spline.detailPoints.length === 32);
    const hasTag = 'tag' in spline.detailPoints[0];
    const targetNormal = [0, 0.995, 0.09987492];
    const targetForward = [0, -0.09987492, 0.995];
    for (const d of spline.detailPoints) {
      d.sideLeft = 4.75;
      d.sideRight = 5.25;
      d.camber = 0.175;
      d.grade = 0.045;
      if (hasTag) d.tag = 3.0;
      d.speed = 48.25;
      d.radius = 100.0;
      d.normal = Array.isArray(d.normal)
        ? [...targetNormal]
        : { x: targetNormal[0], y: targetNormal[1], z: targetNormal[2] };
      d.forwardVector = Array.isArray(d.forwardVector)
        ? [...targetForward]
        : { x: targetForward[0], y: targetForward[1], z: targetForward[2] };
    }

    const outBytes = core.writeAiSpline(spline);
    const info = fixtures.inspectAiSplineBinary(outBytes);
    assert.equal(info.valid, true, `writeAiSpline output invalid: ${info.error ?? ''}`);
    assert.equal(info.version, 7);
    assert.equal(info.detailCount, 32);
    assert.equal(info.extraCount, 32);
    assert.ok(
      info.totalBytes >= 20 + 92 * 32,
      `Expected >= ${20 + 92 * 32} bytes for 32-point v7 AI spline, got ${info.totalBytes}`
    );
    assert.ok(Math.abs(info.firstDetail.camber - 0.175) < 1e-4);
    assert.ok(Math.abs(info.firstDetail.grade - 0.045) < 1e-4);
    if (hasTag) {
      assert.ok(Math.abs(info.firstDetail.tag - 3.0) < 1e-4);
    }

    const parsed = core.parseAiSpline(outBytes);
    for (let i = 0; i < 32; i++) {
      const d = parsed.detailPoints[i];
      assert.ok(Math.abs(d.camber - 0.175) < 1e-4);
      assert.ok(Math.abs(d.grade - 0.045) < 1e-4);
      if (hasTag) {
        assert.ok(Math.abs(d.tag - 3.0) < 1e-4);
      }
      assert.ok(Math.abs(d.speed - 48.25) < 1e-4);
      assert.ok(Math.abs(d.radius - 100.0) < 1e-4);
      assert.ok(Math.abs(d.sideLeft - 4.75) < 1e-4);
      assert.ok(Math.abs(d.sideRight - 5.25) < 1e-4);
      const n = vec3(d.normal);
      const f = vec3(d.forwardVector);
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(n[k] - targetNormal[k]) < 1e-4, `detail[${i}].normal[${k}] drifted`);
        assert.ok(Math.abs(f[k] - targetForward[k]) < 1e-4, `detail[${i}].forwardVector[${k}] drifted`);
      }
    }
  },
});

/* ============================================================================
 * Feature 12 — AC Compliance Validator & Auto-Fix Engine (6 Tests)
 * ========================================================================== */

defineTest({
  id: 'T1-F12-01',
  tier: 1,
  features: [12],
  kind: 'core',
  title: 'Compiled club_circuit passes vanilla AC compliance validation with zero errors',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'validateTrackBundle']);
    const { bundle } = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    assert.ok(bundle && bundle.files instanceof Map && bundle.files.size >= 5, `Expected compiled bundle with >= 5 files, got ${bundle?.files?.size}`);
    const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
    assert.ok(kn5Bytes.byteLength > 0, 'Primary compiled .kn5 must be non-empty');

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(report.valid, true, `Club Circuit validation errors: ${JSON.stringify(report.errors)}`);
    assert.ok(Array.isArray(report.errors) && report.errors.length === 0);
    assert.ok(Array.isArray(report.warnings));

    // Negative control: empty bundle must fail validation
    const emptyReport = core.validateTrackBundle({ trackId: bundle.trackId, files: new Map() }, { target: 'vanilla' });
    assert.equal(emptyReport.valid, false, 'Empty TrackBundle must fail validateTrackBundle');
    assert.ok(Array.isArray(emptyReport.errors) && emptyReport.errors.length > 0, 'Empty TrackBundle must report errors');
  },
});

defineTest({
  id: 'T1-F12-02',
  tier: 1,
  features: [12],
  kind: 'core',
  title: 'Compiled alpine_hillclimb and banked_oval both pass vanilla AC compliance validation cleanly',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'validateTrackBundle']);
    for (const tplId of ['alpine_hillclimb', 'banked_oval']) {
      const { bundle } = core.compileTrackProject(core.createStarterTemplate(tplId));
      assert.ok(
        bundle && bundle.files instanceof Map && bundle.files.size >= 5,
        `Template "${tplId}" compiled bundle must contain >= 5 files, got ${bundle?.files?.size}`
      );
      const kn5Bytes = getPrimaryKn5Bytes(assert, bundle);
      assert.ok(kn5Bytes.byteLength > 0, `Template "${tplId}" primary .kn5 must be non-empty`);

      const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
      assert.equal(report.valid, true, `Template "${tplId}" failed validation: ${JSON.stringify(report.errors)}`);
      assert.equal(report.errors.length, 0);
    }

    // Negative control: empty bundle must fail validation
    const emptyReport = core.validateTrackBundle({ trackId: 'banked_oval', files: new Map() }, { target: 'vanilla' });
    assert.equal(emptyReport.valid, false, 'Empty TrackBundle must fail validateTrackBundle');
    assert.ok(Array.isArray(emptyReport.errors) && emptyReport.errors.length > 0, 'Empty TrackBundle must report errors');
  },
});

defineTest({
  id: 'T1-F12-03',
  tier: 1,
  features: [12],
  kind: 'core',
  title: 'Validator detects off-track BLACK_FLAG_TIME=0 and dynamic autoFixId restores positive cut-detection timer',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle', 'applyValidationAutoFix', 'parseSurfacesIni']);
    const badBundle = fixtures.buildInvalidTrackBundle('OFFTRACK_BLACK_FLAG_ZERO');
    const before = core.validateTrackBundle(badBundle, { target: 'vanilla' });
    const matches = findMatchingIssues(before, /black_?flag|off.?track|cut|surfaces/i);
    assert.ok(matches.length >= 1, `Expected off-track BLACK_FLAG_TIME issue, got: ${JSON.stringify(before)}`);

    const fixable = matches.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    assert.ok(fixable, `Expected autoFixId on off-track BLACK_FLAG_TIME issue: ${JSON.stringify(matches)}`);

    const fixed = core.applyValidationAutoFix(badBundle, fixable.autoFixId);
    const after = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(
      findMatchingIssues(after, /black_?flag|off.?track|cut/i).length,
      0,
      `Issue persisted after auto-fix: ${JSON.stringify(after)}`
    );

    const surfaces = core.parseSurfacesIni(DEC.decode(fixed.files.get('data/surfaces.ini'))).map(readSurface);
    const offTrack = surfaces.filter((s) => !s.isValidTrack);
    assert.ok(offTrack.length >= 1);
    for (const s of offTrack) {
      assert.ok(s.blackFlagTime > 0, `Off-track surface "${s.key}" still has blackFlagTime=${s.blackFlagTime}`);
    }
  },
});

defineTest({
  id: 'T1-F12-04',
  tier: 1,
  features: [12],
  kind: 'core',
  title: 'Validator detects PIT defined before ROAD in surfaces.ini and dynamic autoFixId reorders PIT after ROAD',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle', 'applyValidationAutoFix', 'parseSurfacesIni']);
    const badBundle = fixtures.buildInvalidTrackBundle('SURFACE_PIT_BEFORE_ROAD');
    const before = core.validateTrackBundle(badBundle, { target: 'vanilla' });
    const matches = findMatchingIssues(before, /pit|road|order|priority|overlap|surfaces/i);
    assert.ok(matches.length >= 1, `Expected PIT-before-ROAD issue, got: ${JSON.stringify(before)}`);

    const fixable = matches.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    assert.ok(fixable, `Expected autoFixId on PIT-before-ROAD issue: ${JSON.stringify(matches)}`);

    const fixed = core.applyValidationAutoFix(badBundle, fixable.autoFixId);
    const after = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(after.errors.length, 0, `Errors remain after auto-fix: ${JSON.stringify(after.errors)}`);

    const surfaces = core.parseSurfacesIni(DEC.decode(fixed.files.get('data/surfaces.ini'))).map(readSurface);
    const roadIdx = surfaces.findIndex((s) => s.key === 'ROAD');
    const pitIdx = surfaces.findIndex((s) => s.key === 'PIT' || s.isPitlane);
    assert.ok(roadIdx >= 0 && pitIdx > roadIdx, `Expected PIT after ROAD, got roadIdx=${roadIdx}, pitIdx=${pitIdx}`);
  },
});

defineTest({
  id: 'T1-F12-05',
  tier: 1,
  features: [12],
  kind: 'core',
  title: 'Validator flags ui_track.json pitboxes exceeding AC_PIT spawn count and dynamic autoFixId syncs parity',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle', 'applyValidationAutoFix', 'parseUiTrackJson']);
    const badBundle = fixtures.buildInvalidTrackBundle('PITBOX_SPAWN_MISMATCH');
    const before = core.validateTrackBundle(badBundle, { target: 'vanilla' });
    assert.equal(before.valid, false);
    assert.ok(before.errors.length >= 1);

    const matches = findMatchingIssues(before, /pitbox|ac_pit|spawn|ui_track/i, { onlyErrors: true });
    assert.ok(matches.length >= 1, `Expected pitboxes mismatch error, got: ${JSON.stringify(before.errors)}`);

    const fixable = matches.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    assert.ok(fixable, `Expected autoFixId on pitboxes mismatch error: ${JSON.stringify(matches)}`);

    const fixed = core.applyValidationAutoFix(badBundle, fixable.autoFixId);
    const after = core.validateTrackBundle(fixed, { target: 'vanilla' });
    assert.equal(after.valid, true, `Validation still failing after auto-fix: ${JSON.stringify(after.errors)}`);
    assert.equal(after.errors.length, 0);

    const ui = core.parseUiTrackJson(DEC.decode(fixed.files.get('ui/ui_track.json')));
    const pitCount = Number(ui.pitboxes);
    assert.ok(Number.isInteger(pitCount) && pitCount >= 1 && pitCount <= 4, `Expected pitboxes in [1, 4], got ${pitCount}`);
  },
});

defineTest({
  id: 'T1-F12-06',
  tier: 1,
  features: [12],
  kind: 'core',
  title: 'Valid CSP extension/ext_config.ini passes validation under both csp and vanilla targets',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['validateTrackBundle']);
    const bundle = fixtures.buildValidTrackBundle({ includeCsp: true });
    assert.ok(bundle.files.has('extension/ext_config.ini'));

    const cspReport = core.validateTrackBundle(bundle, { target: 'csp' });
    assert.equal(cspReport.valid, true, `CSP validation failed: ${JSON.stringify(cspReport.errors)}`);
    assert.equal(cspReport.errors.length, 0);

    const vanillaReport = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(vanillaReport.valid, true, `Vanilla validation failed: ${JSON.stringify(vanillaReport.errors)}`);
    assert.equal(vanillaReport.errors.length, 0);

    // Negative controls: empty bundle must fail under both vanilla and csp targets
    const emptyVanilla = core.validateTrackBundle({ trackId: bundle.trackId, files: new Map() }, { target: 'vanilla' });
    assert.equal(emptyVanilla.valid, false, 'Empty TrackBundle must fail vanilla validateTrackBundle');
    assert.ok(Array.isArray(emptyVanilla.errors) && emptyVanilla.errors.length > 0);

    const emptyCsp = core.validateTrackBundle({ trackId: bundle.trackId, files: new Map() }, { target: 'csp' });
    assert.equal(emptyCsp.valid, false, 'Empty TrackBundle must fail csp validateTrackBundle');
    assert.ok(Array.isArray(emptyCsp.errors) && emptyCsp.errors.length > 0);
  },
});
