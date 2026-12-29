import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS, STARTER_TEMPLATE_IDS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const DEC = new TextDecoder('utf-8');

/* ============================================================================
 * Local Opaque-Box Geometry, Spline & Scene Helpers
 * ========================================================================== */

function allIssues(report) {
  return [...(report?.errors ?? []), ...(report?.warnings ?? [])];
}

function findIssues(report, regex) {
  return allIssues(report).filter((i) =>
    regex.test(`${i.code ?? ''} ${i.message ?? ''} ${i.path ?? ''}`)
  );
}

function vec3(v) {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return [Number(v[0]), Number(v[1]), Number(v[2])];
  }
  if (v && typeof v === 'object' && 'x' in v && 'y' in v && 'z' in v) {
    return [Number(v.x), Number(v.y), Number(v.z)];
  }
  throw new Error(`Expected vec3 [x,y,z] or {x,y,z}, got: ${JSON.stringify(v)}`);
}

function vecLen(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function distXZ(a, b) {
  return Math.hypot(a[0] - b[0], a[2] - b[2]);
}

function getSpline(project) {
  const s = project?.spline ?? project?.roadSpline ?? project?.mainSpline;
  if (!s || typeof s !== 'object') {
    throw new Error('TrackProject has no spline/roadSpline/mainSpline');
  }
  return s;
}

function getSplineNodes(spline) {
  const nodes = spline?.nodes ?? spline?.controlPoints ?? spline?.points;
  if (!Array.isArray(nodes)) {
    throw new Error('RoadSpline has no nodes/controlPoints/points array');
  }
  return nodes;
}

function setSplineNodes(spline, nodes) {
  if ('nodes' in spline) spline.nodes = nodes;
  else if ('controlPoints' in spline) spline.controlPoints = nodes;
  else if ('points' in spline) spline.points = nodes;
  else spline.nodes = nodes;
}

function getNodePos(node) {
  if (node && 'position' in node) return vec3(node.position);
  if (node && 'pos' in node) return vec3(node.pos);
  return vec3(node);
}

function setNodePos(node, x, y, z) {
  const assignVec = (target) => {
    if (Array.isArray(target)) {
      target[0] = x;
      target[1] = y;
      target[2] = z;
    } else if (target && typeof target === 'object' && 'x' in target) {
      target.x = x;
      target.y = y;
      target.z = z;
    }
  };
  if ('position' in node && node.position) assignVec(node.position);
  else if ('pos' in node && node.pos) assignVec(node.pos);
  else {
    node.x = x;
    node.y = y;
    node.z = z;
  }
}

function setNodeWidth(node, width) {
  if ('width' in node) node.width = width;
  else if ('roadWidth' in node) node.roadWidth = width;
  else node.width = width;
}

function setNodeBankingRad(node, rad) {
  if ('bankingDeg' in node) {
    node.bankingDeg = (rad * 180) / Math.PI;
  } else if ('bankingRad' in node) {
    node.bankingRad = rad;
  } else if ('banking' in node) {
    node.banking = rad;
  } else {
    node.bankingRad = rad;
  }
}

function setSplineClosed(spline, closed) {
  if ('closed' in spline) spline.closed = closed;
  else if ('isClosed' in spline) spline.isClosed = closed;
  else spline.closed = closed;
}

function getPitConfig(project) {
  const pit = project?.pitLane ?? project?.pitSpline ?? project?.pit;
  if (!pit || typeof pit !== 'object') {
    throw new Error('TrackProject has no pitLane/pitSpline/pit config');
  }
  return pit;
}

function setPitEnabled(project, enabled) {
  if (project.pitLane && typeof project.pitLane === 'object') {
    project.pitLane.enabled = enabled;
  } else if (project.pitSpline && typeof project.pitSpline === 'object') {
    project.pitSpline.enabled = enabled;
  } else if ('pitLaneEnabled' in project) {
    project.pitLaneEnabled = enabled;
  } else {
    project.pitLane = { enabled };
  }
}

function setPitStallCount(project, count) {
  const pit = getPitConfig(project);
  if ('pitStallCount' in pit) pit.pitStallCount = count;
  else if ('stallCount' in pit) pit.stallCount = count;
  else if ('pitBoxes' in pit) pit.pitBoxes = count;
  else if ('pitboxes' in pit) pit.pitboxes = count;
  else if ('stalls' in pit) pit.stalls = count;
  else if ('boxCount' in pit) pit.boxCount = count;
  else pit.pitStallCount = count;

  if (project.meta && 'pitboxes' in project.meta) {
    project.meta.pitboxes = typeof project.meta.pitboxes === 'string' ? String(count) : count;
  } else if (project.uiMeta && 'pitboxes' in project.uiMeta) {
    project.uiMeta.pitboxes = typeof project.uiMeta.pitboxes === 'string' ? String(count) : count;
  } else if (project.metadata && 'pitboxes' in project.metadata) {
    project.metadata.pitboxes = typeof project.metadata.pitboxes === 'string' ? String(count) : count;
  } else if (project.ui && 'pitboxes' in project.ui) {
    project.ui.pitboxes = String(count);
  }
}

function getRangeContainer(project) {
  const spline = getSpline(project);
  const kerbOwner =
    'kerbs' in spline || 'kerbRanges' in spline ? spline : project;
  const wallOwner =
    'walls' in spline || 'wallRanges' in spline || 'barriers' in spline || 'barrierRanges' in spline
      ? spline
      : project;

  const kerbKey =
    'kerbRanges' in kerbOwner
      ? 'kerbRanges'
      : 'kerbs' in kerbOwner
        ? 'kerbs'
        : 'kerbRanges';
  const wallKey =
    'wallRanges' in wallOwner
      ? 'wallRanges'
      : 'walls' in wallOwner
        ? 'walls'
        : 'barrierRanges' in wallOwner
          ? 'barrierRanges'
          : 'barriers' in wallOwner
            ? 'barriers'
            : 'wallRanges';

  return { kerbOwner, kerbKey, wallOwner, wallKey };
}

function makeRangeFromTemplate(templateRange, startT, endT, side = 'left') {
  const base = templateRange ? structuredClone(templateRange) : {};
  const startKey = 'startT' in base ? 'startT' : 'tStart' in base ? 'tStart' : 'from' in base ? 'from' : 'startT';
  const endKey = 'endT' in base ? 'endT' : 'tEnd' in base ? 'tEnd' : 'to' in base ? 'to' : 'endT';
  base[startKey] = startT;
  base[endKey] = endT;
  if ('side' in base || !templateRange) base.side = side;
  return base;
}

function walkKn5Nodes(scene) {
  const root = scene?.rootNode ?? scene?.root;
  if (!root) throw new Error('Kn5Scene has neither rootNode nor root');
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const n = stack.pop();
    out.push(n);
    if (Array.isArray(n.children)) {
      for (let i = n.children.length - 1; i >= 0; i--) {
        stack.push(n.children[i]);
      }
    }
  }
  return out;
}

function isDummy(n) {
  return n.nodeClass === 1 || n.type === 'dummy' || n.nodeClass === 'Dummy';
}

function isMesh(n) {
  return (
    n.nodeClass === 2 ||
    n.nodeClass === 3 ||
    n.type === 'mesh' ||
    n.type === 'skinnedMesh'
  );
}

function isActive(n) {
  return n.active === 1 || n.active === true;
}

function getDummyMatrix(n) {
  const m = n?.transform ?? n?.matrix;
  if (!m || m.length < 16) throw new Error(`Dummy "${n?.name}" missing 16-element matrix`);
  return m;
}

function getMeshVertexCount(n) {
  if (Array.isArray(n.vertices)) return n.vertices.length;
  if (n.vertices instanceof Float32Array) return n.vertices.length / 11;
  if (n.positions) return n.positions.length / 3;
  return n.vertexCount ?? 0;
}

function getVertexPos(n, idx) {
  if (Array.isArray(n.vertices)) {
    const v = n.vertices[idx];
    return vec3(v.position ?? v.pos);
  }
  if (n.vertices instanceof Float32Array) {
    const o = idx * 11;
    return [n.vertices[o], n.vertices[o + 1], n.vertices[o + 2]];
  }
  if (n.positions) {
    const o = idx * 3;
    return [n.positions[o], n.positions[o + 1], n.positions[o + 2]];
  }
  throw new Error(`Unsupported vertex layout on mesh "${n?.name}"`);
}

function getVertexNormal(n, idx) {
  if (Array.isArray(n.vertices)) {
    const v = n.vertices[idx];
    return vec3(v.normal ?? v.norm);
  }
  if (n.vertices instanceof Float32Array) {
    const o = idx * 11;
    return [n.vertices[o + 3], n.vertices[o + 4], n.vertices[o + 5]];
  }
  if (n.normals) {
    const o = idx * 3;
    return [n.normals[o], n.normals[o + 1], n.normals[o + 2]];
  }
  throw new Error(`Unsupported normal layout on mesh "${n?.name}"`);
}

function getVertexUv(n, idx) {
  if (Array.isArray(n.vertices)) {
    const v = n.vertices[idx];
    const uv = v.uv ?? v.texCoord;
    if (Array.isArray(uv) || ArrayBuffer.isView(uv)) return [Number(uv[0]), Number(uv[1])];
    return [Number(uv.u ?? uv.x), Number(uv.v ?? uv.y)];
  }
  if (n.vertices instanceof Float32Array) {
    const o = idx * 11;
    return [n.vertices[o + 6], n.vertices[o + 7]];
  }
  if (n.uvs) {
    const o = idx * 2;
    return [n.uvs[o], n.uvs[o + 1]];
  }
  return [0, 0];
}

function getMeshIndices(n) {
  return n.indices ?? [];
}

function getBoundingRadius(n) {
  return n.boundingSphereRadius ?? n.boundingSphere?.radius;
}

function countStickyWallPairs(meshes) {
  let stickyPairs = 0;
  for (const mesh of meshes) {
    const indices = getMeshIndices(mesh);
    const triBuckets = new Map();
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const p0 = getVertexPos(mesh, indices[i]);
      const p1 = getVertexPos(mesh, indices[i + 1]);
      const p2 = getVertexPos(mesh, indices[i + 2]);
      const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      const cr = cross(e1, e2);
      const len = vecLen(cr);
      if (len < 1e-8) continue;
      const fn = [cr[0] / len, cr[1] / len, cr[2] / len];

      const k0 = `${Math.round(p0[0] * 1000)},${Math.round(p0[1] * 1000)},${Math.round(p0[2] * 1000)}`;
      const k1 = `${Math.round(p1[0] * 1000)},${Math.round(p1[1] * 1000)},${Math.round(p1[2] * 1000)}`;
      const k2 = `${Math.round(p2[0] * 1000)},${Math.round(p2[1] * 1000)},${Math.round(p2[2] * 1000)}`;
      const key = [k0, k1, k2].sort().join('|');

      const prevList = triBuckets.get(key);
      if (prevList) {
        for (const prevN of prevList) {
          if (dot(prevN, fn) < -0.9) {
            stickyPairs += 1;
          }
        }
        prevList.push(fn);
      } else {
        triBuckets.set(key, [fn]);
      }
    }
  }
  return stickyPairs;
}

function getMapParam(mapIni, upperKey) {
  const camelMap = {
    WIDTH: 'width',
    HEIGHT: 'height',
    MARGIN: 'margin',
    SCALE_FACTOR: 'scaleFactor',
    MAX_SIZE: 'maxSize',
    X_OFFSET: 'xOffset',
    Z_OFFSET: 'zOffset',
    DRAWING_SIZE: 'drawingSize',
  };
  const camel = camelMap[upperKey];
  if (mapIni && upperKey in mapIni) return Number(mapIni[upperKey]);
  if (mapIni && camel && camel in mapIni) return Number(mapIni[camel]);
  if (mapIni?.parameters) {
    if (upperKey in mapIni.parameters) return Number(mapIni.parameters[upperKey]);
    if (camel && camel in mapIni.parameters) return Number(mapIni.parameters[camel]);
  }
  throw new Error(`MapIniConfig missing "${upperKey}" / "${camel}": ${JSON.stringify(mapIni)}`);
}

function getAiPointPos(pt) {
  if ('position' in pt) return vec3(pt.position);
  if ('pos' in pt) return vec3(pt.pos);
  return vec3(pt);
}

function attachCustomTexture(project, texName, bytes, slot = 'road') {
  const existing =
    project.customTextures &&
    typeof project.customTextures === 'object' &&
    !(project.customTextures instanceof Map) &&
    !Array.isArray(project.customTextures)
      ? project.customTextures
      : {};
  project.customTextures = {
    ...existing,
    [slot]: {
      filename: texName,
      slot,
      mimeType: texName.toLowerCase().endsWith('.png') ? 'image/png' : 'image/vnd-ms.dds',
      data: bytes,
    },
  };
  return {};
}

/* ============================================================================
 * Feature F14 — 3D Spline Road Creator (Closed & Point-to-Point) (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F14-01',
  tier: 2,
  features: [14],
  kind: 'core',
  title: 'Minimum valid splines (2-pt open, 3-pt closed) sample smoothly; <2 points guards without NaN',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);

    // 2-point open spline (100 m straight)
    const openProj = core.createStarterTemplate('alpine_hillclimb');
    const openSpline = getSpline(openProj);
    const openBaseNodes = getSplineNodes(openSpline).slice(0, 2);
    setNodePos(openBaseNodes[0], 0, 0, 0);
    setNodePos(openBaseNodes[1], 0, 0, 100);
    setSplineNodes(openSpline, openBaseNodes);
    setSplineClosed(openSpline, false);

    const openFrames = core.sampleTrackSpline(openSpline, 2.0);
    assert.ok(openFrames.length >= 20, `2-pt open spline expected >= 20 frames, got ${openFrames.length}`);
    for (const f of openFrames) {
      const p = vec3(f.position);
      const t = vec3(f.tangent);
      const n = vec3(f.normal);
      const b = vec3(f.binormal);
      assert.ok(p.every(Number.isFinite) && t.every(Number.isFinite) && n.every(Number.isFinite) && b.every(Number.isFinite));
      assert.ok(Number.isFinite(f.s) && Number.isFinite(f.t) && Number.isFinite(f.width) && f.width > 0);
      assert.ok(Math.abs(vecLen(t) - 1) <= 0.02);
      assert.ok(Math.abs(vecLen(n) - 1) <= 0.02);
      assert.ok(Math.abs(vecLen(b) - 1) <= 0.02);
    }

    // 3-point closed equilateral triangle (R = 60 m)
    const closedProj = core.createStarterTemplate('club_circuit');
    const closedSpline = getSpline(closedProj);
    const closedNodes = getSplineNodes(closedSpline).slice(0, 3);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      setNodePos(closedNodes[i], Math.cos(a) * 60, 0, Math.sin(a) * 60);
    }
    setSplineNodes(closedSpline, closedNodes);
    setSplineClosed(closedSpline, true);

    const closedFrames = core.sampleTrackSpline(closedSpline, 2.0);
    assert.ok(closedFrames.length >= 30, `3-pt closed spline expected >= 30 frames, got ${closedFrames.length}`);
    const loopGap = dist3(
      vec3(closedFrames[0].position),
      vec3(closedFrames[closedFrames.length - 1].position)
    );
    assert.ok(loopGap <= 5.0, `3-pt closed spline end-to-start gap ${loopGap} m > 5.0 m`);

    // < 2 points guard (1-point and 0-point)
    for (const count of [1, 0]) {
      const degProj = core.createStarterTemplate('alpine_hillclimb');
      const degSpline = getSpline(degProj);
      setSplineNodes(degSpline, getSplineNodes(degSpline).slice(0, count));
      let threw = false;
      let caughtErr = null;
      let out = null;
      try {
        out = core.sampleTrackSpline(degSpline, 2.0);
      } catch (err) {
        threw = true;
        caughtErr = err;
      }
      if (threw) {
        assert.ok(caughtErr instanceof Error && caughtErr.message.trim().length > 0);
      } else {
        assert.ok(Array.isArray(out) && out.length === 0, `${count}-pt spline must throw or return [], got length ${out?.length}`);
      }
    }
  },
});

defineTest({
  id: 'T2-F14-02',
  tier: 2,
  features: [14],
  kind: 'core',
  title: 'Coincident duplicate adjacent control points avoid division-by-zero and NaN frames',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);

    const project = core.createStarterTemplate('club_circuit');
    const spline = getSpline(project);
    const nodes = getSplineNodes(spline);
    const dup = structuredClone(nodes[1]);
    nodes.splice(2, 0, dup);

    const frames = core.sampleTrackSpline(spline, 2.0);
    assert.ok(frames.length >= 20, `Expected >= 20 frames, got ${frames.length}`);

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const p = vec3(f.position);
      const t = vec3(f.tangent);
      const n = vec3(f.normal);
      const b = vec3(f.binormal);
      assert.ok(p.every(Number.isFinite), `Frame ${i} position has non-finite value`);
      assert.ok(t.every(Number.isFinite), `Frame ${i} tangent has non-finite value`);
      assert.ok(n.every(Number.isFinite), `Frame ${i} normal has non-finite value`);
      assert.ok(b.every(Number.isFinite), `Frame ${i} binormal has non-finite value`);
      assert.ok(Math.abs(vecLen(t) - 1) <= 0.02, `Frame ${i} |tangent|=${vecLen(t)}`);
      assert.ok(Math.abs(vecLen(n) - 1) <= 0.02, `Frame ${i} |normal|=${vecLen(n)}`);
      assert.ok(Math.abs(vecLen(b) - 1) <= 0.02, `Frame ${i} |binormal|=${vecLen(b)}`);
    }
  },
});

defineTest({
  id: 'T2-F14-03',
  tier: 2,
  features: [14],
  kind: 'core',
  title: 'Extreme banking (+/-45 deg) and steep +/-25% hillclimb grade preserve orthonormal frames',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);

    const project = core.createStarterTemplate('alpine_hillclimb');
    const spline = getSpline(project);
    const baseNode = structuredClone(getSplineNodes(spline)[0]);
    const coords = [
      [0, 0, 0, Math.PI / 4],
      [0, 10, 40, -Math.PI / 4],
      [0, 20, 80, Math.PI / 4],
      [0, 30, 120, -Math.PI / 4],
      [0, 20, 160, Math.PI / 4],
      [0, 10, 200, -Math.PI / 4],
    ];
    const nodes = coords.map(([x, y, z, bank]) => {
      const n = structuredClone(baseNode);
      setNodePos(n, x, y, z);
      setNodeBankingRad(n, bank);
      return n;
    });
    setSplineNodes(spline, nodes);
    setSplineClosed(spline, false);

    const frames = core.sampleTrackSpline(spline, 2.0);
    assert.ok(frames.length >= 40, `Expected >= 40 frames, got ${frames.length}`);

    let maxAbsBank = 0;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const T = vec3(f.tangent);
      const N = vec3(f.normal);
      const B = vec3(f.binormal);
      assert.ok(Math.abs(vecLen(T) - 1) < 1e-2, `Frame ${i} |T|=${vecLen(T)}`);
      assert.ok(Math.abs(vecLen(N) - 1) < 1e-2, `Frame ${i} |N|=${vecLen(N)}`);
      assert.ok(Math.abs(vecLen(B) - 1) < 1e-2, `Frame ${i} |B|=${vecLen(B)}`);
      assert.ok(Math.abs(dot(T, N)) < 1e-2, `Frame ${i} T·N=${dot(T, N)}`);
      assert.ok(Math.abs(dot(T, B)) < 1e-2, `Frame ${i} T·B=${dot(T, B)}`);
      assert.ok(Math.abs(dot(N, B)) < 1e-2, `Frame ${i} N·B=${dot(N, B)}`);
      assert.ok(N[1] > 0.5, `Frame ${i} gimbal flip detected: N.y=${N[1]}`);
      if (Number.isFinite(f.bankingRad)) {
        maxAbsBank = Math.max(maxAbsBank, Math.abs(f.bankingRad));
      }
    }
    assert.ok(maxAbsBank >= 0.6, `Expected realized banking >= 0.6 rad, got ${maxAbsBank}`);
  },
});

defineTest({
  id: 'T2-F14-04',
  tier: 2,
  features: [14],
  kind: 'core',
  title: 'Boundary stepMeters (0.5 m fine vs 20 m coarse vs <=0 guard) scales proportionally without hanging',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline']);

    const spline = getSpline(core.createStarterTemplate('club_circuit'));
    const fine = core.sampleTrackSpline(spline, 0.5);
    const coarse = core.sampleTrackSpline(spline, 20.0);

    assert.ok(coarse.length >= 4 && fine.length >= 100);
    assert.ok(
      fine.length > coarse.length * 10,
      `0.5 m sampling (${fine.length}) must produce >10x more frames than 20 m sampling (${coarse.length})`
    );

    for (const badStep of [0, -5]) {
      let threw = false;
      let caughtErr = null;
      let out = null;
      try {
        out = core.sampleTrackSpline(spline, badStep);
      } catch (err) {
        threw = true;
        caughtErr = err;
      }
      if (threw) {
        assert.ok(caughtErr instanceof Error && caughtErr.message.trim().length > 0);
      } else {
        assert.ok(
          Array.isArray(out) && out.length > 0 && out.length <= 50_000,
          `stepMeters=${badStep} fallback must return bounded positive frames, got ${out?.length}`
        );
        for (const f of out) {
          assert.ok(vec3(f.position).every(Number.isFinite));
        }
      }
    }
  },
});

defineTest({
  id: 'T2-F14-05',
  tier: 2,
  features: [14],
  kind: 'core',
  title: 'Out-of-bounds, overlapping, and wrap-around kerb/wall ranges compile cleanly without NaN geometry',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseKn5']);

    const project = core.createStarterTemplate('club_circuit');
    const { kerbOwner, kerbKey, wallOwner, wallKey } = getRangeContainer(project);
    const sampleKerb = Array.isArray(kerbOwner[kerbKey]) ? kerbOwner[kerbKey][0] : undefined;
    const sampleWall = Array.isArray(wallOwner[wallKey]) ? wallOwner[wallKey][0] : undefined;

    kerbOwner[kerbKey] = [
      makeRangeFromTemplate(sampleKerb, -0.1, 0.25, 'left'),
      makeRangeFromTemplate(sampleKerb, 0.15, 1.2, 'left'),
    ];
    wallOwner[wallKey] = [
      makeRangeFromTemplate(sampleWall, 0.9, 0.1, 'right'),
    ];

    const compiled = core.compileTrackProject(project);
    assert.ok(compiled && compiled.mainScene && compiled.bundle);

    const meshes = walkKn5Nodes(compiled.mainScene).filter(isMesh);
    assert.ok(meshes.length >= 2);
    for (const mesh of meshes) {
      const vCount = getMeshVertexCount(mesh);
      for (let i = 0; i < vCount; i++) {
        assert.ok(getVertexPos(mesh, i).every(Number.isFinite), `Non-finite pos in "${mesh.name}"`);
        assert.ok(getVertexNormal(mesh, i).every(Number.isFinite), `Non-finite normal in "${mesh.name}"`);
        assert.ok(getVertexUv(mesh, i).every(Number.isFinite), `Non-finite uv in "${mesh.name}"`);
      }
    }

    const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
    const reparsed = core.parseKn5(kn5Bytes);
    assert.equal(reparsed.ok, true, `Compiled KN5 re-parse failed: ${reparsed.error}`);
  },
});

/* ============================================================================
 * Feature F15 — Linked Secondary Pit-Lane Spline (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F15-01',
  tier: 2,
  features: [15],
  kind: 'core',
  title: 'Closed circuit with pit lane disabled omits 1PIT and pit_lane.ai while keeping AC_PIT_0',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    const project = core.createStarterTemplate('club_circuit');
    setPitEnabled(project, false);

    const compiled = core.compileTrackProject(project);
    assert.equal(
      compiled.bundle.files.has('ai/pit_lane.ai'),
      false,
      'ai/pit_lane.ai must not be emitted when pit lane is disabled'
    );

    const nodes = walkKn5Nodes(compiled.mainScene);
    const pitMeshes = nodes.filter((n) => isMesh(n) && /^1PIT/i.test(n.name));
    assert.equal(pitMeshes.length, 0, 'Zero 1PIT* meshes should be emitted when pit lane disabled');

    const pit0 = nodes.find((n) => isDummy(n) && n.name === 'AC_PIT_0');
    assert.ok(pit0 && isActive(pit0), 'Active AC_PIT_0 Dummy must still exist when pit lane disabled');
    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
    assert.equal(compiled.validation.errors.length, 0);
  },
});

defineTest({
  id: 'T2-F15-02',
  tier: 2,
  features: [15],
  kind: 'core',
  title: 'Pit stall count boundaries (1 stall vs 24 stalls) maintain non-overlapping stalls and ui_track.json parity',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseUiTrackJson']);

    // Case A: 1 stall
    const projA = core.createStarterTemplate('club_circuit');
    setPitStallCount(projA, 1);
    const compA = core.compileTrackProject(projA);
    const pitsA = walkKn5Nodes(compA.mainScene).filter((n) => isDummy(n) && /^AC_PIT_\d+$/.test(n.name));
    assert.equal(pitsA.length, 1, `Expected 1 AC_PIT dummy, got ${pitsA.length}`);
    assert.equal(pitsA[0].name, 'AC_PIT_0');
    const uiA = core.parseUiTrackJson(DEC.decode(compA.bundle.files.get('ui/ui_track.json')));
    assert.equal(Number(uiA.pitboxes), 1);

    // Case B: 24 stalls
    const projB = core.createStarterTemplate('club_circuit');
    setPitStallCount(projB, 24);
    const compB = core.compileTrackProject(projB);
    const pitsB = walkKn5Nodes(compB.mainScene)
      .filter((n) => isDummy(n) && /^AC_PIT_\d+$/.test(n.name))
      .sort((a, b) => Number(a.name.slice(7)) - Number(b.name.slice(7)));
    assert.ok(pitsB.length >= 1, 'Expected >= 1 emitted AC_PIT_* stalls');

    for (let i = 0; i + 1 < pitsB.length; i++) {
      const m0 = getDummyMatrix(pitsB[i]);
      const m1 = getDummyMatrix(pitsB[i + 1]);
      const sep = dist3([m0[12], m0[13], m0[14]], [m1[12], m1[13], m1[14]]);
      assert.ok(
        sep >= 3.5,
        `Consecutive pit stalls ${pitsB[i].name}/${pitsB[i + 1].name} overlap (sep=${sep.toFixed(2)} m < 3.5 m)`
      );
    }

    const uiB = core.parseUiTrackJson(DEC.decode(compB.bundle.files.get('ui/ui_track.json')));
    assert.ok(
      Number(uiB.pitboxes) <= pitsB.length && Number(uiB.pitboxes) >= 1,
      `ui_track.json pitboxes (${uiB.pitboxes}) must be <= emitted AC_PIT_* count (${pitsB.length})`
    );
    assert.equal(
      findIssues(compB.validation, /pitbox/i).filter((i) => i.severity === 'error').length,
      0,
      'Must have zero pitbox overflow errors'
    );
  },
});

defineTest({
  id: 'T2-F15-03',
  tier: 2,
  features: [15],
  kind: 'core',
  title: 'Wrap-around pit lane spanning Start/Finish (entryT=0.92, exitT=0.08) stays continuous without spikes',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);

    const project = core.createStarterTemplate('club_circuit');
    const pit = getPitConfig(project);
    pit.enabled = true;
    if ('entryT' in pit) pit.entryT = 0.92;
    else if ('startT' in pit) pit.startT = 0.92;
    else pit.entryT = 0.92;
    if ('exitT' in pit) pit.exitT = 0.08;
    else if ('endT' in pit) pit.endT = 0.08;
    else pit.exitT = 0.08;

    const compiled = core.compileTrackProject(project);
    assert.equal(compiled.bundle.files.has('ai/pit_lane.ai'), true, 'Expected ai/pit_lane.ai');

    const pitAi = core.parseAiSpline(compiled.bundle.files.get('ai/pit_lane.ai'));
    assert.ok(pitAi.idealPoints.length >= 10, `Expected >= 10 pit_lane.ai points, got ${pitAi.idealPoints.length}`);

    let maxStep = 0;
    for (let i = 0; i + 1 < pitAi.idealPoints.length; i++) {
      const step = dist3(getAiPointPos(pitAi.idealPoints[i]), getAiPointPos(pitAi.idealPoints[i + 1]));
      if (step > maxStep) maxStep = step;
    }
    assert.ok(
      maxStep < 15.0,
      `Wrap-around pit_lane.ai has discontinuity spike of ${maxStep.toFixed(2)} m (>= 15.0 m)`
    );

    const pitMeshes = walkKn5Nodes(compiled.mainScene).filter((n) => isMesh(n) && /^1PIT/i.test(n.name));
    assert.ok(pitMeshes.some(isActive), 'Expected active 1PIT* mesh');
    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
  },
});

defineTest({
  id: 'T2-F15-04',
  tier: 2,
  features: [15],
  kind: 'core',
  title: 'Flipping pit lane to opposite lateral side shifts 1PIT and AC_PIT_* without inverting normals',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    const projA = core.createStarterTemplate('club_circuit');
    const projB = core.createStarterTemplate('club_circuit');
    const pitA = getPitConfig(projA);
    const pitB = getPitConfig(projB);
    pitA.enabled = true;
    pitB.enabled = true;
    // Clear any pre-baked template pit nodes so flipping side / lateralOffset controls pit placement
    if (Array.isArray(pitA.nodes)) pitA.nodes = [];
    if (Array.isArray(pitB.nodes)) pitB.nodes = [];
    if (Array.isArray(pitA.controlPoints)) pitA.controlPoints = [];
    if (Array.isArray(pitB.controlPoints)) pitB.controlPoints = [];

    if ('side' in pitA) {
      pitA.side = 'left';
      pitB.side = 'right';
    } else if ('lateralOffset' in pitA) {
      pitA.lateralOffset = -Math.abs(pitA.lateralOffset || 12);
      pitB.lateralOffset = Math.abs(pitB.lateralOffset || 12);
    } else if ('offsetMeters' in pitA) {
      pitA.offsetMeters = -Math.abs(pitA.offsetMeters || 12);
      pitB.offsetMeters = Math.abs(pitB.offsetMeters || 12);
    } else if ('offset' in pitA) {
      pitA.offset = -Math.abs(pitA.offset || 12);
      pitB.offset = Math.abs(pitB.offset || 12);
    } else {
      pitA.side = 'left';
      pitB.side = 'right';
    }

    const compA = core.compileTrackProject(projA);
    const compB = core.compileTrackProject(projB);

    const inspectPit = (scene) => {
      const nodes = walkKn5Nodes(scene);
      const pitMeshes = nodes.filter((n) => isMesh(n) && /^1PIT/i.test(n.name));
      assert.ok(pitMeshes.length >= 1, 'Expected 1PIT* mesh');
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let sumNy = 0;
      let count = 0;
      for (const m of pitMeshes) {
        const vc = getMeshVertexCount(m);
        for (let i = 0; i < vc; i++) {
          const p = getVertexPos(m, i);
          const n = getVertexNormal(m, i);
          sumX += p[0];
          sumY += p[1];
          sumZ += p[2];
          sumNy += n[1];
          count += 1;
        }
      }
      assert.ok(count > 0);
      const pit0 = nodes.find((n) => isDummy(n) && n.name === 'AC_PIT_0');
      assert.ok(pit0, 'Expected AC_PIT_0');
      const mat = getDummyMatrix(pit0);
      return {
        centroid: [sumX / count, sumY / count, sumZ / count],
        avgNormalY: sumNy / count,
        pit0Pos: [mat[12], mat[13], mat[14]],
      };
    };

    const a = inspectPit(compA.mainScene);
    const b = inspectPit(compB.mainScene);

    assert.ok(
      distXZ(a.centroid, b.centroid) >= 10.0,
      `Flipping pit lane side must shift 1PIT centroid >= 10 m, got ${distXZ(a.centroid, b.centroid).toFixed(2)} m`
    );
    assert.ok(
      distXZ(a.pit0Pos, b.pit0Pos) >= 10.0,
      `Flipping pit lane side must shift AC_PIT_0 >= 10 m, got ${distXZ(a.pit0Pos, b.pit0Pos).toFixed(2)} m`
    );
    assert.ok(a.avgNormalY > 0.7, `Side A 1PIT normals inverted: avgNormalY=${a.avgNormalY}`);
    assert.ok(b.avgNormalY > 0.7, `Side B 1PIT normals inverted: avgNormalY=${b.avgNormalY}`);
  },
});

defineTest({
  id: 'T2-F15-05',
  tier: 2,
  features: [15],
  kind: 'core',
  title: 'Open Point-to-Point alpine_hillclimb with pit lane disabled compiles cleanly with zero broken pit refs',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    const project = core.createStarterTemplate('alpine_hillclimb');
    setPitEnabled(project, false);

    const compiled = core.compileTrackProject(project);
    assert.equal(compiled.bundle.files.has('ai/pit_lane.ai'), false);

    const nodes = walkKn5Nodes(compiled.mainScene);
    const visPitMeshes = nodes.filter((n) => isMesh(n) && /^VIS_PIT/i.test(n.name));
    assert.equal(
      visPitMeshes.length,
      0,
      `Point-to-point without pit lane must emit 0 VIS_PIT* secondary pit-lane visual meshes; got: ${visPitMeshes.map((n) => n.name).join(', ')}`
    );
    const numberedPitBranchMeshes = nodes.filter(
      (n) => isMesh(n) && /^1PIT_\d+/i.test(n.name) && !/^1PIT_(START|FINISH)/i.test(n.name)
    );
    assert.equal(
      numberedPitBranchMeshes.length,
      0,
      `Point-to-point without pit lane must emit 0 numbered secondary pit-lane 1PIT_<n> meshes; got: ${numberedPitBranchMeshes.map((n) => n.name).join(', ')}`
    );

    const dummyNames = new Set(nodes.filter(isDummy).map((n) => n.name));
    for (const req of ['AC_AB_START_L', 'AC_AB_START_R', 'AC_AB_FINISH_L', 'AC_AB_FINISH_R', 'AC_PIT_0']) {
      assert.equal(dummyNames.has(req), true, `Missing required A-to-B dummy "${req}"`);
    }

    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
    assert.equal(compiled.validation.errors.length, 0);
  },
});

/* ============================================================================
 * Feature F16 — Decoupled Physics/Visual Road & Chunked Geometry Lofter (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F16-01',
  tier: 2,
  features: [16, 3],
  kind: 'core',
  timeoutMs: 45_000,
  title: '[EDGE-01] Extra-long 3x-scaled circuit (~8 km) keeps every compiled mesh chunk <= 65,535 vertices',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'compileTrackProject', 'parseKn5']);

    const project = core.createStarterTemplate('club_circuit');
    const spline = getSpline(project);
    for (const node of getSplineNodes(spline)) {
      const [x, y, z] = getNodePos(node);
      setNodePos(node, x * 3.0, y, z * 3.0);
    }

    const frames = core.sampleTrackSpline(spline, 5.0);
    const totalLen = frames[frames.length - 1]?.s ?? 0;
    assert.ok(totalLen >= 4000, `Expected 3x-scaled circuit arc length >= 4000 m, got ${totalLen}`);

    const compiled = core.compileTrackProject(project);
    const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
    const inspected = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(inspected.valid, true, `Binary KN5 invalid: ${inspected.error}`);
    assert.equal(inspected.exactEof, true);

    const reparsed = core.parseKn5(kn5Bytes);
    assert.equal(reparsed.ok, true);

    const sceneMeshes = walkKn5Nodes(compiled.mainScene).filter(isMesh);
    for (const m of sceneMeshes) {
      const vc = getMeshVertexCount(m);
      assert.ok(
        vc <= AC_LIMITS.MAX_KN5_VERTICES,
        `Scene mesh "${m.name}" vertexCount=${vc} > ${AC_LIMITS.MAX_KN5_VERTICES}`
      );
      const indices = getMeshIndices(m);
      for (let i = 0; i < indices.length; i++) {
        assert.ok(indices[i] < vc, `Mesh "${m.name}" index ${indices[i]} >= ${vc}`);
      }
    }

    const binMeshes = inspected.nodes.filter((n) => n.nodeClass === 2 || n.nodeClass === 3);
    for (const m of binMeshes) {
      assert.ok(
        m.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES,
        `Binary mesh "${m.name}" vertexCount=${m.vertexCount} > ${AC_LIMITS.MAX_KN5_VERTICES}`
      );
    }

    const roadChunks = binMeshes.filter((n) => /^(1ROAD|VIS_ROAD)/i.test(n.name));
    assert.ok(roadChunks.length >= 4, `Expected >= 4 chunked road meshes on ~8 km circuit, got ${roadChunks.length}`);
  },
});

defineTest({
  id: 'T2-F16-02',
  tier: 2,
  features: [16],
  kind: 'core',
  timeoutMs: 45_000,
  title: '[EDGE-02] Extra-long 3x-scaled circuit (~8 km) keeps every mesh boundingSphereRadius <= 800 m',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    const project = core.createStarterTemplate('club_circuit');
    const spline = getSpline(project);
    for (const node of getSplineNodes(spline)) {
      const [x, y, z] = getNodePos(node);
      setNodePos(node, x * 3.0, y, z * 3.0);
    }

    const compiled = core.compileTrackProject(project);
    const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
    const inspected = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(inspected.valid, true, `Binary KN5 invalid: ${inspected.error}`);

    for (const m of walkKn5Nodes(compiled.mainScene).filter(
      (n) => n.nodeClass === 2 || n.type === 'mesh'
    )) {
      const r = getBoundingRadius(m);
      assert.ok(
        Number.isFinite(r) && r > 0 && r <= AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M,
        `Scene mesh "${m.name}" boundingSphereRadius=${r} exceeds ${AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M} m`
      );
    }

    const staticBinMeshes = inspected.nodes.filter((n) => n.nodeClass === 2);
    assert.ok(staticBinMeshes.length >= 2, `Expected >= 2 static KN5 meshes, got ${staticBinMeshes.length}`);
    for (const m of staticBinMeshes) {
      assert.ok(
        Array.isArray(m.boundingSphereCenter) && m.boundingSphereCenter.every(Number.isFinite),
        `Binary mesh "${m.name}" has non-finite boundingSphereCenter`
      );
      assert.ok(
        Number.isFinite(m.boundingSphereRadius) &&
          m.boundingSphereRadius > 0 &&
          m.boundingSphereRadius <= AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M,
        `Binary mesh "${m.name}" boundingSphereRadius=${m.boundingSphereRadius} exceeds ${AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M} m`
      );
    }

    // Verify the 3x-scaled circuit actually spans a large world footprint (> 1000 m across chunked road meshes)
    const roadMeshes = staticBinMeshes.filter((n) => /^(1ROAD|VIS_ROAD)/i.test(n.name));
    assert.ok(
      roadMeshes.length >= 2,
      `Expected >= 2 chunked road meshes on 3x-scaled circuit, got ${roadMeshes.length}`
    );
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const m of roadMeshes) {
      const [cx, , cz] = m.boundingSphereCenter;
      const rad = m.boundingSphereRadius;
      if (cx - rad < minX) minX = cx - rad;
      if (cx + rad > maxX) maxX = cx + rad;
      if (cz - rad < minZ) minZ = cz - rad;
      if (cz + rad > maxZ) maxZ = cz + rad;
    }
    const worldSpan = Math.hypot(maxX - minX, maxZ - minZ);
    assert.ok(
      worldSpan > 1000,
      `Expected 3x-scaled circuit spatial footprint > 1000 m, got ${worldSpan.toFixed(1)} m`
    );

    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
  },
});

defineTest({
  id: 'T2-F16-03',
  tier: 2,
  features: [16, 6],
  kind: 'core',
  title: '[EDGE-06] Generated left/right 1WALL barrier meshes contain zero sticky coincident opposing triangles',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    const project = core.createStarterTemplate('club_circuit');
    const { wallOwner, wallKey } = getRangeContainer(project);
    const existingWalls = Array.isArray(wallOwner[wallKey]) ? wallOwner[wallKey] : [];
    if (existingWalls.length === 0) {
      wallOwner[wallKey] = [
        makeRangeFromTemplate(undefined, 0.0, 1.0, 'left'),
        makeRangeFromTemplate(undefined, 0.0, 1.0, 'right'),
      ];
    }

    const compiled = core.compileTrackProject(project);
    const wallMeshes = walkKn5Nodes(compiled.mainScene).filter((n) => isMesh(n) && /^1WALL/i.test(n.name));
    assert.ok(wallMeshes.length >= 1, 'Expected at least 1 compiled 1WALL* barrier mesh');

    const stickyPairs = countStickyWallPairs(wallMeshes);
    assert.equal(stickyPairs, 0, `Compiled 1WALL* meshes contain ${stickyPairs} sticky opposing triangle pairs`);

    for (const wm of wallMeshes) {
      assert.equal(isActive(wm), true, `Barrier "${wm.name}" must be active=1`);
    }
    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
  },
});

defineTest({
  id: 'T2-F16-04',
  tier: 2,
  features: [16],
  kind: 'core',
  title: 'Extreme road widths (4.0 m narrow rally vs 24.0 m wide speedway) loft cleanly with finite UVs',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseKn5']);

    const narrow = core.createStarterTemplate('alpine_hillclimb');
    for (const n of getSplineNodes(getSpline(narrow))) setNodeWidth(n, 4.0);

    const wide = core.createStarterTemplate('banked_oval');
    for (const n of getSplineNodes(getSpline(wide))) setNodeWidth(n, 24.0);

    const measureRoad = (project, label) => {
      const compiled = core.compileTrackProject(project);
      const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
      const parsed = core.parseKn5(kn5Bytes);
      assert.equal(parsed.ok, true, `${label}: KN5 re-parse failed`);
      assert.equal(parsed.bytesRead, kn5Bytes.byteLength);

      const roadMeshes = walkKn5Nodes(compiled.mainScene).filter(
        (n) => isMesh(n) && /^(1ROAD|VIS_ROAD)/i.test(n.name)
      );
      assert.ok(roadMeshes.length >= 2, `${label}: expected 1ROAD* and VIS_ROAD* meshes`);

      let maxCrossDist = 0;
      for (const m of roadMeshes) {
        const vc = getMeshVertexCount(m);
        const indices = getMeshIndices(m);
        for (let i = 0; i < vc; i++) {
          const pos = getVertexPos(m, i);
          const norm = getVertexNormal(m, i);
          const uv = getVertexUv(m, i);
          assert.ok(pos.every(Number.isFinite));
          assert.ok(norm.every(Number.isFinite) && norm[1] > 0.3, `${label}: bad normal.y=${norm[1]} in ${m.name}`);
          assert.ok(uv.every(Number.isFinite));
        }
        for (let i = 0; i + 2 < indices.length; i += 3) {
          const p0 = getVertexPos(m, indices[i]);
          const p1 = getVertexPos(m, indices[i + 1]);
          const p2 = getVertexPos(m, indices[i + 2]);
          const area2 = vecLen(cross([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]]));
          assert.ok(area2 > 1e-6, `${label}: degenerate zero-area triangle in "${m.name}"`);
        }
        if (/^1ROAD/i.test(m.name) && vc >= 2) {
          // Sample adjacent pair span across the road cross-section
          for (let i = 0; i + 1 < Math.min(vc, 200); i++) {
            const d = dist3(getVertexPos(m, i), getVertexPos(m, i + 1));
            if (d < 40 && d > maxCrossDist) maxCrossDist = d;
          }
        }
      }
      return maxCrossDist;
    };

    const narrowCross = measureRoad(narrow, 'narrow-4m');
    const wideCross = measureRoad(wide, 'wide-24m');
    assert.ok(
      wideCross > narrowCross * 1.5,
      `Expected wide speedway cross-section (${wideCross.toFixed(2)}) >> narrow rally (${narrowCross.toFixed(2)})`
    );
  },
});

defineTest({
  id: 'T2-F16-05',
  tier: 2,
  features: [16],
  kind: 'core',
  title: 'Zero kerb ranges and zero wall ranges compile cleanly without 0-vertex orphan meshes',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    const project = core.createStarterTemplate('club_circuit');
    const { kerbOwner, kerbKey, wallOwner, wallKey } = getRangeContainer(project);
    kerbOwner[kerbKey] = [];
    wallOwner[wallKey] = [];

    const compiled = core.compileTrackProject(project);
    const meshes = walkKn5Nodes(compiled.mainScene).filter(isMesh);

    assert.ok(meshes.some((m) => /^1ROAD/i.test(m.name)), 'Expected 1ROAD* mesh');
    assert.ok(meshes.some((m) => /^VIS_ROAD/i.test(m.name)), 'Expected VIS_ROAD* mesh');
    assert.ok(meshes.some((m) => /^1(GRASS|SAND)/i.test(m.name)), 'Expected terrain skirt 1GRASS*/1SAND*');
    assert.equal(meshes.filter((m) => /^1KERB/i.test(m.name)).length, 0, 'Expected zero 1KERB* meshes');
    assert.equal(meshes.filter((m) => /^1WALL/i.test(m.name)).length, 0, 'Expected zero 1WALL* meshes');

    for (const m of meshes) {
      assert.ok(getMeshVertexCount(m) > 0, `Orphan 0-vertex mesh "${m.name}"`);
      assert.ok(getMeshIndices(m).length > 0, `Orphan 0-index mesh "${m.name}"`);
    }
    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
  },
});

/* ============================================================================
 * Feature F17 — Procedural PBR Starter Texture Pack & Custom Upload (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F17-01',
  tier: 2,
  features: [17, 4],
  kind: 'core',
  title: '[EDGE-08] Every procedural starter DDS texture is strict DX9 (no DX10 FourCC) with full mip chain (>=4 mips)',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['generateStarterTextures', 'decodeDds']);

    const textures = core.generateStarterTextures('dds');
    assert.ok(textures instanceof Map && textures.size >= 6, `Expected >= 6 starter textures, got ${textures?.size}`);

    for (const [name, bytes] of textures) {
      const info = fixtures.inspectDds(bytes);
      assert.equal(info.valid, true, `${name}: invalid DDS (${info.error})`);
      assert.equal(info.isDx10, false, `${name}: must NOT emit DX10 extended header`);
      assert.notEqual(info.fourCC, 'DX10');
      assert.ok(info.mipCount >= 4, `${name}: expected >= 4 mipmaps, got ${info.mipCount}`);

      const decoded = core.decodeDds(bytes);
      assert.equal(decoded.width, info.width);
      assert.equal(decoded.height, info.height);
      assert.equal(decoded.data.length, info.width * info.height * 4);
    }
  },
});

defineTest({
  id: 'T2-F17-02',
  tier: 2,
  features: [17],
  kind: 'core',
  title: 'Procedural asphalt and grass diffuse textures tile seamlessly across opposite edges',
  async fn({ assert, core }) {
    requireCoreExports(core, ['generateStarterTextures', 'decodeDds']);

    const textures = core.generateStarterTextures('dds');
    const keys = [...textures.keys()];
    const asphaltKey = keys.find((k) => /asphalt/i.test(k) && !/(_nm|normal)/i.test(k));
    const grassKey = keys.find((k) => /grass/i.test(k) && !/(_nm|normal)/i.test(k));
    assert.ok(asphaltKey, `No asphalt diffuse key found in: ${keys.join(', ')}`);
    assert.ok(grassKey, `No grass diffuse key found in: ${keys.join(', ')}`);

    for (const key of [asphaltKey, grassKey]) {
      const img = core.decodeDds(textures.get(key));
      const { width: w, height: h, data } = img;
      assert.ok(w >= 16 && h >= 16);

      // Horizontal seam (col 0 vs col w-1)
      let hDiffSum = 0;
      for (let y = 0; y < h; y++) {
        const l = (y * w) * 4;
        const r = (y * w + (w - 1)) * 4;
        hDiffSum += Math.abs(data[l] - data[r]) + Math.abs(data[l + 1] - data[r + 1]) + Math.abs(data[l + 2] - data[r + 2]);
      }
      const meanHDiff = hDiffSum / (h * 3);

      // Vertical seam (row 0 vs row h-1)
      let vDiffSum = 0;
      for (let x = 0; x < w; x++) {
        const t = x * 4;
        const b = ((h - 1) * w + x) * 4;
        vDiffSum += Math.abs(data[t] - data[b]) + Math.abs(data[t + 1] - data[b + 1]) + Math.abs(data[t + 2] - data[b + 2]);
      }
      const meanVDiff = vDiffSum / (w * 3);

      // Non-flat variance check
      let minLuma = 255;
      let maxLuma = 0;
      for (let p = 0; p < w * h; p++) {
        const lum = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
        if (lum < minLuma) minLuma = lum;
        if (lum > maxLuma) maxLuma = lum;
      }

      assert.ok(maxLuma - minLuma > 3, `${key} appears to be a flat solid color (range=${maxLuma - minLuma})`);
      assert.ok(meanHDiff < 35, `${key} horizontal tiling seam too large: ${meanHDiff.toFixed(2)}`);
      assert.ok(meanVDiff < 35, `${key} vertical tiling seam too large: ${meanVDiff.toFixed(2)}`);
    }
  },
});

defineTest({
  id: 'T2-F17-03',
  tier: 2,
  features: [17],
  kind: 'core',
  title: 'generateStarterTextures is 100% deterministic (byte-identical valid DX9 DDS across repeated calls)',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['generateStarterTextures']);

    const run1 = core.generateStarterTextures('dds');
    const run2 = core.generateStarterTextures('dds');

    assert.ok(run1 instanceof Map && run2 instanceof Map, 'generateStarterTextures must return a Map');
    const keys1 = [...run1.keys()].sort();
    const keys2 = [...run2.keys()].sort();
    assert.ok(keys1.length >= 4, `Expected >= 4 starter DDS textures, got ${keys1.length}`);
    assert.deepEqual(keys1, keys2);
    for (const k of keys1) {
      const buf1 = run1.get(k);
      const buf2 = run2.get(k);
      assert.ok(
        buf1 instanceof Uint8Array && buf1.byteLength > 128,
        `Starter texture "${k}" must be non-empty Uint8Array (> 128B header), got ${buf1?.byteLength}`
      );
      const ddsInfo = fixtures.inspectDds(buf1);
      assert.equal(ddsInfo.valid, true, `Starter texture "${k}" invalid DX9 DDS: ${ddsInfo.error}`);
      assert.equal(ddsInfo.isDx10, false, `Starter texture "${k}" must not use DX10 header`);
      assert.deepEqual(buf1, buf2, `Texture "${k}" differed across repeated calls`);
    }
  },
});

defineTest({
  id: 'T2-F17-04',
  tier: 2,
  features: [17],
  kind: 'core',
  title: 'Zero-byte or invalid custom texture override either rejects cleanly or falls back without 0-byte KN5 texture',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'generateStarterTextures', 'compileTrackProject']);

    const starterMap = core.generateStarterTextures('dds');
    assert.ok(starterMap instanceof Map && starterMap.size >= 4, 'Expected >= 4 starter DDS textures');
    const starterKeys = [...starterMap.keys()];
    const targetKey = starterKeys.find((k) => /asphalt/i.test(k) && !/(_nm|normal)/i.test(k)) ?? 'asphalt.dds';

    const project = core.createStarterTemplate('club_circuit');
    const opts = attachCustomTexture(project, targetKey, new Uint8Array(0), 'road');

    let threw = false;
    let caughtErr = null;
    let compiled = null;
    try {
      compiled = core.compileTrackProject(project, opts);
    } catch (err) {
      threw = true;
      caughtErr = err;
    }

    if (threw) {
      assert.ok(caughtErr instanceof Error && caughtErr.message.trim().length > 0);
    } else {
      assert.ok(compiled && compiled.bundle);
      const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
      const info = fixtures.inspectKn5Binary(kn5Bytes);
      assert.equal(info.valid, true, `Compiled KN5 invalid: ${info.error}`);
      assert.ok(info.textures.length >= 4, `Expected >= 4 valid fallback textures in KN5, got ${info.textures.length}`);
      for (const tex of info.textures) {
        assert.ok(tex.dataLength > 0, `KN5 texture "${tex.name}" has 0 bytes`);
        const raw = kn5Bytes.subarray(tex.dataOffset, tex.dataOffset + tex.dataLength);
        const isDds = fixtures.inspectDds(raw).valid;
        const isPng = fixtures.inspectPng(raw).valid;
        assert.ok(isDds || isPng, `KN5 texture "${tex.name}" is neither valid DX9 DDS nor valid PNG`);
      }
    }
  },
});

defineTest({
  id: 'T2-F17-05',
  tier: 2,
  features: [17, 4],
  kind: 'core',
  title: 'Custom DX9 DXT5 DDS texture embeds directly into compiled KN5 without re-encoding corruption',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, [
      'createStarterTemplate',
      'generateStarterTextures',
      'encodeDds',
      'decodeDds',
      'compileTrackProject',
      'parseKn5',
    ]);

    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) {
      rgba[p * 4] = 210;
      rgba[p * 4 + 1] = 40;
      rgba[p * 4 + 2] = 180;
      rgba[p * 4 + 3] = 160;
    }
    const customDxt5 = core.encodeDds({ width: w, height: h, data: rgba }, { format: 'DXT5', mipmaps: true });
    assert.equal(fixtures.inspectDds(customDxt5).valid, true);

    const starterKeys = [...core.generateStarterTextures('dds').keys()];
    const targetKey = starterKeys.find((k) => /asphalt/i.test(k) && !/(_nm|normal)/i.test(k)) ?? 'asphalt.dds';

    const project = core.createStarterTemplate('club_circuit');
    const opts = attachCustomTexture(project, targetKey, customDxt5);
    const compiled = core.compileTrackProject(project, opts);

    const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
    const parsed = core.parseKn5(kn5Bytes);
    assert.equal(parsed.ok, true, `parseKn5 failed: ${parsed.error}`);

    const binInfo = fixtures.inspectKn5Binary(kn5Bytes);
    assert.equal(binInfo.valid, true);

    const match = binInfo.textures.find(
      (t) => t.name === targetKey || /asphalt/i.test(t.name) && !/(_nm|normal)/i.test(t.name)
    );
    assert.ok(match, `Expected embedded custom texture "${targetKey}" in KN5`);

    const embeddedBytes = kn5Bytes.subarray(match.dataOffset, match.dataOffset + match.dataLength);
    const ddsInfo = fixtures.inspectDds(embeddedBytes);
    assert.equal(ddsInfo.valid, true, `Embedded texture invalid DDS: ${ddsInfo.error}`);
    assert.equal(ddsInfo.isDx10, false);
    assert.equal(ddsInfo.width, 16);
    assert.equal(ddsInfo.height, 16);

    const dec = core.decodeDds(embeddedBytes);
    assert.ok(Math.abs(dec.data[0] - 210) <= 24, `Red channel drifted: ${dec.data[0]}`);
    assert.ok(Math.abs(dec.data[1] - 40) <= 24, `Green channel drifted: ${dec.data[1]}`);
    assert.ok(Math.abs(dec.data[2] - 180) <= 24, `Blue channel drifted: ${dec.data[2]}`);
    assert.ok(Math.abs(dec.data[3] - 160) <= 24, `Alpha channel drifted: ${dec.data[3]}`);
  },
});

/* ============================================================================
 * Feature F18 — Matched Minimap & UI Art Generator (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F18-01',
  tier: 2,
  features: [18, 12],
  kind: 'core',
  title: '[EDGE-19] map.ini WIDTH/HEIGHT mismatching decoded map.png dimensions fails compliance validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['parseMapIni', 'serializeMapIni', 'validateTrackBundle']);

    const bundle = fixtures.buildInvalidTrackBundle('MAP_DIMENSION_MISMATCH');
    const pngInfo = fixtures.inspectPng(bundle.files.get('map.png'));
    assert.equal(pngInfo.valid, true);
    assert.equal(pngInfo.width, 256);
    assert.equal(pngInfo.height, 256);

    const mapIni = core.parseMapIni(DEC.decode(bundle.files.get('data/map.ini')));
    assert.equal(getMapParam(mapIni, 'WIDTH'), 512);
    assert.equal(getMapParam(mapIni, 'HEIGHT'), 512);
    assert.equal(typeof core.serializeMapIni(mapIni), 'string');

    const report = core.validateTrackBundle(bundle, { target: 'vanilla' });
    const mapIssues = findIssues(report, /map\.ini|map\.png|dimension|width|height|mismatch|minimap/i);
    assert.ok(
      mapIssues.length >= 1,
      `Expected validator error/warning for map.ini vs map.png dimension mismatch; got: ${JSON.stringify(allIssues(report))}`
    );
  },
});

defineTest({
  id: 'T2-F18-02',
  tier: 2,
  features: [18],
  kind: 'core',
  title: '[EDGE-19] Extreme 20:1 elongated drag-strip spline (1,200 m x 12 m) renders matched minimap with SCALE_FACTOR > 0',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap', 'decodePng']);

    const project = core.createStarterTemplate('alpine_hillclimb');
    const spline = getSpline(project);
    const nodes = getSplineNodes(spline).slice(0, 2);
    setNodePos(nodes[0], 0, 0, 0);
    setNodePos(nodes[1], 0, 0, 1200);
    setNodeWidth(nodes[0], 12);
    setNodeWidth(nodes[1], 12);
    setSplineNodes(spline, nodes);
    setSplineClosed(spline, false);

    const frames = core.sampleTrackSpline(spline, 5.0);
    const art = core.renderTrackMinimap(frames);
    const png = fixtures.inspectPng(art.mapPng);
    assert.equal(png.valid, true, `Drag-strip map.png invalid: ${png.error}`);
    assert.ok(png.width > 0 && png.height > 0);

    const W = getMapParam(art.mapIni, 'WIDTH');
    const H = getMapParam(art.mapIni, 'HEIGHT');
    const sf = getMapParam(art.mapIni, 'SCALE_FACTOR');
    const xOff = getMapParam(art.mapIni, 'X_OFFSET');
    const zOff = getMapParam(art.mapIni, 'Z_OFFSET');

    assert.equal(W, png.width);
    assert.equal(H, png.height);
    assert.ok(Number.isFinite(sf) && sf > 0, `SCALE_FACTOR must be finite > 0, got ${sf}`);

    for (const f of frames) {
      const [x, , z] = vec3(f.position);
      const px = (x + xOff) / sf;
      const py = (z + zOff) / sf;
      assert.ok(px >= 0 && px <= W, `Projected px=${px} outside [0, ${W}]`);
      assert.ok(py >= 0 && py <= H, `Projected py=${py} outside [0, ${H}]`);
    }

    const decoded = core.decodePng(art.mapPng);
    let opaqueCount = 0;
    for (let p = 0; p < decoded.width * decoded.height; p++) {
      if (decoded.data[p * 4 + 3] > 128) opaqueCount += 1;
    }
    assert.ok(opaqueCount >= 20, `Drag-strip minimap collapsed to ${opaqueCount} opaque pixels`);
  },
});

defineTest({
  id: 'T2-F18-03',
  tier: 2,
  features: [18],
  kind: 'core',
  title: 'World-shifted spline far from origin (X in [5000,5800], Z in [-4000,-3200]) re-centers cleanly via X_OFFSET/Z_OFFSET',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap']);

    const project = core.createStarterTemplate('club_circuit');
    const spline = getSpline(project);
    for (const n of getSplineNodes(spline)) {
      const [x, y, z] = getNodePos(n);
      setNodePos(n, x + 5400, y, z - 3600);
    }

    const frames = core.sampleTrackSpline(spline, 4.0);
    const art = core.renderTrackMinimap(frames);
    const png = fixtures.inspectPng(art.mapPng);
    assert.equal(png.valid, true, `Shifted map.png invalid: ${png.error}`);

    const W = getMapParam(art.mapIni, 'WIDTH');
    const H = getMapParam(art.mapIni, 'HEIGHT');
    const sf = getMapParam(art.mapIni, 'SCALE_FACTOR');
    const xOff = getMapParam(art.mapIni, 'X_OFFSET');
    const zOff = getMapParam(art.mapIni, 'Z_OFFSET');
    assert.equal(W, png.width);
    assert.equal(H, png.height);
    assert.ok(Number.isFinite(sf) && sf > 0);

    let hitCount = 0;
    for (const f of frames) {
      const [x, , z] = vec3(f.position);
      const px = (x + xOff) / sf;
      const py = (z + zOff) / sf;
      assert.ok(px >= 0 && px <= W, `World-shifted px=${px} outside [0, ${W}]`);
      assert.ok(py >= 0 && py <= H, `World-shifted py=${py} outside [0, ${H}]`);
      const ix = Math.min(W - 1, Math.max(0, Math.round(px)));
      const iy = Math.min(H - 1, Math.max(0, Math.round(py)));
      const alpha = png.rgba[(iy * W + ix) * 4 + 3];
      if (alpha > 128) hitCount += 1;
    }

    assert.ok(
      hitCount >= Math.floor(frames.length * 0.5),
      `Expected projected track coordinates to hit drawn road pixels (${hitCount}/${frames.length})`
    );
    assert.equal(png.rgba[3], 0, 'Corner pixel (0,0) of minimap should remain transparent');
  },
});

defineTest({
  id: 'T2-F18-04',
  tier: 2,
  features: [18],
  kind: 'core',
  title: 'Figure-8 crossing overpass spline (shared XZ at different Y) renders valid minimap & outline PNGs',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap']);

    const project = core.createStarterTemplate('club_circuit');
    const spline = getSpline(project);
    const baseNode = structuredClone(getSplineNodes(spline)[0]);
    const nodes = [];
    const N = 12;
    for (let i = 0; i < N; i++) {
      const theta = (i / N) * Math.PI * 2;
      const node = structuredClone(baseNode);
      setNodePos(
        node,
        180 * Math.sin(theta),
        8 * Math.sin(theta),
        180 * Math.sin(theta) * Math.cos(theta)
      );
      nodes.push(node);
    }
    setSplineNodes(spline, nodes);
    setSplineClosed(spline, true);

    const frames = core.sampleTrackSpline(spline, 3.0);
    assert.ok(
      Array.isArray(frames) && frames.length >= 20,
      `Figure-8 spline must sample >= 20 frames, got ${frames?.length}`
    );
    const art = core.renderTrackMinimap(frames);

    const mapPng = fixtures.inspectPng(art.mapPng);
    const outlinePng = fixtures.inspectPng(art.outlinePng);
    const previewPng = fixtures.inspectPng(art.previewPng);
    assert.equal(mapPng.valid, true, `map.png invalid: ${mapPng.error}`);
    assert.equal(outlinePng.valid, true, `outline.png invalid: ${outlinePng.error}`);
    assert.equal(previewPng.valid, true, `preview.png invalid: ${previewPng.error}`);
    assert.ok(
      mapPng.width >= 64 && mapPng.height >= 64,
      `Rendered map.png dimensions too small: ${mapPng.width}x${mapPng.height}`
    );
    assert.ok(
      outlinePng.width >= 64 && outlinePng.height >= 64,
      `Rendered outline.png dimensions too small: ${outlinePng.width}x${outlinePng.height}`
    );
    assert.ok(
      previewPng.width >= 64 && previewPng.height >= 64,
      `Rendered preview.png dimensions too small: ${previewPng.width}x${previewPng.height}`
    );

    const W = getMapParam(art.mapIni, 'WIDTH');
    const H = getMapParam(art.mapIni, 'HEIGHT');
    const sf = getMapParam(art.mapIni, 'SCALE_FACTOR');
    const xOff = getMapParam(art.mapIni, 'X_OFFSET');
    const zOff = getMapParam(art.mapIni, 'Z_OFFSET');
    assert.equal(W, mapPng.width);
    assert.equal(H, mapPng.height);
    assert.ok(Number.isFinite(W) && Number.isFinite(H) && Number.isFinite(sf) && sf > 0);
    assert.ok(Number.isFinite(xOff) && Number.isFinite(zOff));

    for (const f of frames) {
      const [x, , z] = vec3(f.position);
      const px = (x + xOff) / sf;
      const py = (z + zOff) / sf;
      assert.ok(px >= 0 && px <= W && py >= 0 && py <= H);
    }
  },
});

defineTest({
  id: 'T2-F18-05',
  tier: 2,
  features: [18],
  kind: 'core',
  title: 'Minimal 2-frame spline renders cleanly and empty [] frames guards without NaN/Infinity in map.ini',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'renderTrackMinimap']);

    const fullFrames = core.sampleTrackSpline(getSpline(core.createStarterTemplate('alpine_hillclimb')), 10.0);
    const twoFrames = fullFrames.slice(0, 2);
    const art2 = core.renderTrackMinimap(twoFrames);

    const png2 = fixtures.inspectPng(art2.mapPng);
    assert.equal(png2.valid, true);
    assert.equal(fixtures.inspectPng(art2.outlinePng).valid, true);
    assert.equal(fixtures.inspectPng(art2.previewPng).valid, true);
    assert.equal(getMapParam(art2.mapIni, 'WIDTH'), png2.width);
    assert.equal(getMapParam(art2.mapIni, 'HEIGHT'), png2.height);
    assert.ok(getMapParam(art2.mapIni, 'SCALE_FACTOR') > 0);

    // Empty frames guard
    let threw = false;
    let caughtErr = null;
    let emptyArt = null;
    try {
      emptyArt = core.renderTrackMinimap([]);
    } catch (err) {
      threw = true;
      caughtErr = err;
    }
    if (threw) {
      assert.ok(caughtErr instanceof Error && caughtErr.message.trim().length > 0);
    } else {
      assert.ok(emptyArt && emptyArt.mapIni && emptyArt.mapPng);
      assert.equal(fixtures.inspectPng(emptyArt.mapPng).valid, true);
      const W = getMapParam(emptyArt.mapIni, 'WIDTH');
      const H = getMapParam(emptyArt.mapIni, 'HEIGHT');
      const sf = getMapParam(emptyArt.mapIni, 'SCALE_FACTOR');
      const xOff = getMapParam(emptyArt.mapIni, 'X_OFFSET');
      const zOff = getMapParam(emptyArt.mapIni, 'Z_OFFSET');
      assert.ok(Number.isFinite(W) && W > 0);
      assert.ok(Number.isFinite(H) && H > 0);
      assert.ok(Number.isFinite(sf) && sf > 0);
      assert.ok(Number.isFinite(xOff) && Number.isFinite(zOff));
    }
  },
});

/* ============================================================================
 * Feature F19 — 3 Built-In Starter Templates (5 Tests)
 * ========================================================================== */

defineTest({
  id: 'T2-F19-01',
  tier: 2,
  features: [19],
  kind: 'core',
  title: 'createStarterTemplate rejects unknown template IDs with a descriptive Error',
  async fn({ assert, core }) {
    requireCoreExports(core, ['STARTER_TEMPLATES', 'createStarterTemplate']);

    assert.deepEqual([...core.STARTER_TEMPLATES], [...STARTER_TEMPLATE_IDS]);

    for (const badId of ['nonexistent_template', '', 'CLUB_CIRCUIT']) {
      assert.throws(
        () => core.createStarterTemplate(badId),
        (err) => err instanceof Error && err.message.trim().length > 0,
        `createStarterTemplate("${badId}") must throw Error with non-empty message`
      );
    }
  },
});

defineTest({
  id: 'T2-F19-02',
  tier: 2,
  features: [19, 12],
  kind: 'core',
  timeoutMs: 45_000,
  title: 'All 3 starter templates compile complete bundles with valid KN5 and pass both vanilla and csp validation',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'validateTrackBundle']);

    for (const id of STARTER_TEMPLATE_IDS) {
      const compiled = core.compileTrackProject(core.createStarterTemplate(id));
      assert.ok(
        compiled && compiled.bundle && compiled.bundle.files instanceof Map,
        `Template "${id}" did not return a valid compiled TrackBundle`
      );
      assert.ok(
        compiled.bundle.files.size >= 5,
        `Template "${id}" bundle has too few files: ${compiled.bundle.files.size}`
      );
      const kn5Key = `${compiled.bundle.trackId}.kn5`;
      assert.equal(
        compiled.bundle.files.has(kn5Key),
        true,
        `Template "${id}" bundle missing primary KN5 "${kn5Key}"`
      );
      const kn5Info = fixtures.inspectKn5Binary(compiled.bundle.files.get(kn5Key));
      assert.equal(kn5Info.valid, true, `Template "${id}" primary KN5 invalid: ${kn5Info.error}`);
      assert.equal(kn5Info.exactEof, true, `Template "${id}" primary KN5 did not consume exact EOF`);
      assert.equal(
        compiled.bundle.files.has('data/surfaces.ini'),
        true,
        `Template "${id}" bundle missing data/surfaces.ini`
      );
      assert.equal(
        compiled.bundle.files.has('ai/fast_lane.ai'),
        true,
        `Template "${id}" bundle missing ai/fast_lane.ai`
      );

      for (const target of ['vanilla', 'csp']) {
        const rep = core.validateTrackBundle(compiled.bundle, { target });
        assert.equal(
          rep.valid,
          true,
          `Template "${id}" failed ${target} validation: ${JSON.stringify(rep.errors)}`
        );
        assert.equal(rep.errors.length, 0);
      }
    }

    // Negative control: kills always-valid validator stubs
    const invalidReport = core.validateTrackBundle(
      fixtures.buildInvalidTrackBundle('INACTIVE_COLLIDER'),
      { target: 'vanilla' }
    );
    assert.equal(
      invalidReport.valid,
      false,
      'Validator negative control: INACTIVE_COLLIDER bundle must fail vanilla validation'
    );
    assert.ok(
      invalidReport.errors.length >= 1,
      'Validator negative control: expected >= 1 error for INACTIVE_COLLIDER bundle'
    );
  },
});

defineTest({
  id: 'T2-F19-03',
  tier: 2,
  features: [19, 1, 3],
  kind: 'core',
  timeoutMs: 45_000,
  title: 'All 3 starter templates have lowercase ASCII trackIds, unique KN5 node names, and zero degenerate triangles out-of-the-box',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject']);

    for (const id of STARTER_TEMPLATE_IDS) {
      const compiled = core.compileTrackProject(core.createStarterTemplate(id));
      assert.ok(
        AC_LIMITS.TRACK_ID_REGEX.test(compiled.bundle.trackId),
        `Template "${id}" trackId "${compiled.bundle.trackId}" violates ${AC_LIMITS.TRACK_ID_REGEX}`
      );

      const kn5Bytes = compiled.bundle.files.get(`${compiled.bundle.trackId}.kn5`);
      const info = fixtures.inspectKn5Binary(kn5Bytes);
      assert.equal(info.valid, true, `Template "${id}" KN5 invalid: ${info.error}`);
      assert.equal(info.exactEof, true);
      assert.equal(
        new Set(info.nodeNames).size,
        info.nodeNames.length,
        `Template "${id}" contains duplicate KN5 node names`
      );

      for (const mesh of walkKn5Nodes(compiled.mainScene).filter(isMesh)) {
        const idx = getMeshIndices(mesh);
        for (let i = 0; i + 2 < idx.length; i += 3) {
          assert.ok(
            idx[i] !== idx[i + 1] && idx[i + 1] !== idx[i + 2] && idx[i] !== idx[i + 2],
            `Template "${id}" mesh "${mesh.name}" contains degenerate index tri (${idx[i]},${idx[i + 1]},${idx[i + 2]})`
          );
        }
      }
    }
  },
});

defineTest({
  id: 'T2-F19-04',
  tier: 2,
  features: [19, 8],
  kind: 'core',
  title: 'alpine_hillclimb fast_lane.ai is open (start-to-end > 100 m) while club_circuit & banked_oval close within <= 3.5 m',
  async fn({ assert, fixtures, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'compileTrackProject', 'parseAiSpline']);

    for (const id of STARTER_TEMPLATE_IDS) {
      const compiled = core.compileTrackProject(core.createStarterTemplate(id));
      const aiBytes = compiled.bundle.files.get('ai/fast_lane.ai');
      assert.ok(aiBytes instanceof Uint8Array, `Template "${id}" missing ai/fast_lane.ai`);
      assert.equal(fixtures.inspectAiSplineBinary(aiBytes).valid, true);

      const ai = core.parseAiSpline(aiBytes);
      assert.ok(ai.idealPoints.length >= 20);
      const first = getAiPointPos(ai.idealPoints[0]);
      const last = getAiPointPos(ai.idealPoints[ai.idealPoints.length - 1]);
      const gap = dist3(first, last);

      if (id === 'alpine_hillclimb') {
        assert.ok(gap > 100.0, `alpine_hillclimb fast_lane.ai should be open (>100 m), got ${gap.toFixed(2)} m`);
      } else {
        assert.ok(gap <= 3.5, `${id} fast_lane.ai should close within <= 3.5 m, got ${gap.toFixed(2)} m`);
      }
    }
  },
});

defineTest({
  id: 'T2-F19-05',
  tier: 2,
  features: [19, 14, 16, 7],
  kind: 'core',
  title: 'banked_oval compiles with positive banking in turns, zero sticky outer walls, and aligned frontstretch AC_START grid',
  async fn({ assert, core }) {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'compileTrackProject']);

    const project = core.createStarterTemplate('banked_oval');
    const frames = core.sampleTrackSpline(getSpline(project), 3.0);

    const maxBank = Math.max(...frames.map((f) => Math.abs(f.bankingRad ?? 0)));
    assert.ok(maxBank >= 0.15, `Expected banked_oval banking >= 0.15 rad, got ${maxBank}`);

    const maxNormalTilt = Math.max(
      ...frames.map((f) => {
        const n = vec3(f.normal);
        return Math.hypot(n[0], n[2]);
      })
    );
    assert.ok(maxNormalTilt >= 0.14, `Expected banked turn normal lateral tilt >= 0.14, got ${maxNormalTilt}`);

    const compiled = core.compileTrackProject(project);
    const nodes = walkKn5Nodes(compiled.mainScene);

    const wallMeshes = nodes.filter((n) => isMesh(n) && /^1WALL/i.test(n.name));
    assert.ok(wallMeshes.length >= 1, 'Expected banked_oval outer 1WALL* barrier meshes');
    assert.equal(countStickyWallPairs(wallMeshes), 0, 'banked_oval 1WALL* must have 0 sticky opposing triangle pairs');

    const starts = nodes
      .filter((n) => isDummy(n) && /^AC_START_\d+$/.test(n.name))
      .sort((a, b) => Number(a.name.slice(9)) - Number(b.name.slice(9)));
    assert.ok(starts.length >= 2, `Expected >= 2 AC_START_* grid spawns, got ${starts.length}`);

    const fwd0 = (() => {
      const m = getDummyMatrix(starts[0]);
      const l = Math.hypot(m[8], m[9], m[10]) || 1;
      return [m[8] / l, m[9] / l, m[10] / l];
    })();

    for (const s of starts) {
      assert.equal(isActive(s), true, `${s.name} must be active=1`);
      const m = getDummyMatrix(s);
      const upLen = Math.hypot(m[4], m[5], m[6]) || 1;
      assert.ok(m[5] / upLen > 0.8, `${s.name} must be upright (up.y=${m[5] / upLen})`);
      const fwdLen = Math.hypot(m[8], m[9], m[10]) || 1;
      const fwd = [m[8] / fwdLen, m[9] / fwdLen, m[10] / fwdLen];
      assert.ok(dot(fwd0, fwd) > 0.9, `${s.name} forward vector misaligned with AC_START_0`);
    }

    assert.equal(compiled.validation.valid, true, `Validation errors: ${JSON.stringify(compiled.validation.errors)}`);
  },
});
