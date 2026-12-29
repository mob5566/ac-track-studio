import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS, STARTER_TEMPLATE_IDS, VANILLA_AC_SHADERS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const UTF8_DECODER = new TextDecoder('utf-8');

function asFilesMap(bundle) {
  return bundle.files instanceof Map ? bundle.files : new Map(Object.entries(bundle.files));
}

function readUtf8(files, relPath) {
  const raw = files.get(relPath);
  if (!raw) throw new Error(`Expected bundle file "${relPath}" to exist`);
  return UTF8_DECODER.decode(raw);
}

function vec3(v) {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return [Number(v[0]), Number(v[1]), Number(v[2])];
  return [Number(v.x), Number(v.y), Number(v.z)];
}

function getRoadSpline(project) {
  return project.spline ?? project.roadSpline ?? project.mainSpline ?? project.centerline;
}

function getControlPoints(spline) {
  return spline.nodes ?? spline.points ?? spline.controlPoints;
}

function getPointXYZ(pt) {
  if (pt.position) return vec3(pt.position);
  return [Number(pt.x), Number(pt.y), Number(pt.z)];
}

function setPointXYZ(pt, x, y, z) {
  if (pt.position) {
    if (Array.isArray(pt.position)) {
      pt.position = [x, y, z];
    } else {
      pt.position.x = x;
      pt.position.y = y;
      pt.position.z = z;
    }
  } else {
    pt.x = x;
    pt.y = y;
    pt.z = z;
  }
}

function setPointWidth(pt, width) {
  if ('roadWidth' in pt) pt.roadWidth = width;
  else pt.width = width;
}

function calibrateBankingUnits(core) {
  const oval = core.createStarterTemplate('banked_oval');
  const pts = getControlPoints(getRoadSpline(oval)) || [];
  let maxVal = 0;
  let key = 'bankingDeg';
  for (const pt of pts) {
    for (const k of ['bankingDeg', 'bankingRad', 'banking', 'camberDeg', 'camberRad', 'camber']) {
      if (k in pt && typeof pt[k] === 'number') {
        if (Math.abs(pt[k]) > maxVal) {
          maxVal = Math.abs(pt[k]);
          key = k;
        }
      }
    }
  }
  const isRadians = key.endsWith('Rad') || (!key.endsWith('Deg') && maxVal > 0 && maxVal <= 1.5);
  return { key, isRadians };
}

function setPointBankingDeg(pt, deg, calibration) {
  if ('bankingDeg' in pt) {
    pt.bankingDeg = deg;
  } else if ('bankingRad' in pt) {
    pt.bankingRad = (deg * Math.PI) / 180;
  } else if ('banking' in pt) {
    pt.banking = calibration.isRadians ? (deg * Math.PI) / 180 : deg;
  } else if ('camberDeg' in pt) {
    pt.camberDeg = deg;
  } else if ('camberRad' in pt) {
    pt.camberRad = (deg * Math.PI) / 180;
  } else if ('camber' in pt) {
    pt.camber = calibration.isRadians ? (deg * Math.PI) / 180 : deg;
  } else {
    pt[calibration.key] = calibration.isRadians ? (deg * Math.PI) / 180 : deg;
  }
}

function getPitConfig(project) {
  return project.pitLane ?? project.pitSpline ?? project.pit ?? null;
}

function setPitStallCount(project, count) {
  let updated = false;
  const pitCfg = getPitConfig(project);
  if (pitCfg && typeof pitCfg === 'object') {
    if ('enabled' in pitCfg) pitCfg.enabled = true;
    for (const k of ['pitStallCount', 'stallCount', 'pitCount', 'stalls', 'pitboxes', 'pitBoxes']) {
      if (k in pitCfg && typeof pitCfg[k] === 'number') {
        pitCfg[k] = count;
        updated = true;
      }
    }
  }
  for (const container of [project.uiMeta, project.meta, project.ui, project.uiTrack, project]) {
    if (!container || typeof container !== 'object') continue;
    if ('pitboxes' in container) {
      container.pitboxes = typeof container.pitboxes === 'string' ? String(count) : count;
      updated = true;
    }
  }
  return updated;
}

function ensureRange(project, kind, rangeSpec) {
  const spline = getRoadSpline(project);
  const keys =
    kind === 'kerb'
      ? ['kerbRanges', 'kerbs']
      : ['wallRanges', 'walls', 'barrierRanges', 'barriers'];
  for (const host of [spline, project]) {
    if (!host || typeof host !== 'object') continue;
    for (const k of keys) {
      if (Array.isArray(host[k])) {
        if (host[k].length === 0) {
          host[k].push({ ...rangeSpec });
        } else {
          const sample = host[k][0];
          const entry = { ...sample };
          if ('startT' in entry) entry.startT = rangeSpec.startT;
          else if ('start' in entry) entry.start = rangeSpec.startT;
          if ('endT' in entry) entry.endT = rangeSpec.endT;
          else if ('end' in entry) entry.end = rangeSpec.endT;
          if ('side' in entry) entry.side = rangeSpec.side;
          host[k].push(entry);
        }
        return true;
      }
    }
  }
  return false;
}

function readMapParams(mapIni) {
  const p = mapIni?.parameters ?? mapIni?.PARAMETERS ?? mapIni ?? {};
  return {
    WIDTH: Number(p.WIDTH ?? p.width),
    HEIGHT: Number(p.HEIGHT ?? p.height),
    MARGIN: Number(p.MARGIN ?? p.margin ?? 0),
    SCALE_FACTOR: Number(p.SCALE_FACTOR ?? p.scaleFactor),
    X_OFFSET: Number(p.X_OFFSET ?? p.xOffset),
    Z_OFFSET: Number(p.Z_OFFSET ?? p.zOffset),
  };
}

function inspectKn5Deep(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;

  const need = (n) => {
    if (!Number.isFinite(n) || n < 0 || off + n > u8.byteLength) {
      throw new Error(`KN5 invalid/unexpected EOF at ${off} (need ${n}, total ${u8.byteLength})`);
    }
  };
  const readI32 = () => {
    need(4);
    const v = dv.getInt32(off, true);
    off += 4;
    return v;
  };
  const readNonNegI32 = (label) => {
    const v = readI32();
    if (v < 0) throw new Error(`Invalid negative KN5 ${label}: ${v}`);
    return v;
  };
  const readU16 = () => {
    need(2);
    const v = dv.getUint16(off, true);
    off += 2;
    return v;
  };
  const readU8 = () => {
    need(1);
    const v = dv.getUint8(off);
    off += 1;
    return v;
  };
  const readF32 = () => {
    need(4);
    const v = dv.getFloat32(off, true);
    off += 4;
    return v;
  };
  const readStr = () => {
    const len = readNonNegI32('string length');
    need(len);
    const s = UTF8_DECODER.decode(u8.subarray(off, off + len));
    off += len;
    return s;
  };

  need(6);
  const magic = UTF8_DECODER.decode(u8.subarray(0, 6));
  off = 6;
  if (magic !== 'sc6969') throw new Error(`Invalid KN5 magic "${magic}"`);

  const version = readI32();
  const v6Unknown = version > 5 ? readI32() : null;

  const texCount = readNonNegI32('texture count');
  const textures = [];
  for (let i = 0; i < texCount; i++) {
    const type = readI32();
    const name = readStr();
    const dataLen = readNonNegI32('texture dataLen');
    need(dataLen);
    const data = u8.subarray(off, off + dataLen);
    off += dataLen;
    textures.push({ type, name, data });
  }

  const matCount = readNonNegI32('material count');
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const name = readStr();
    const shaderName = readStr();
    const blendMode = readU8();
    const alphaTested = readU8();
    const depthMode = version >= 5 ? readI32() : 0;
    const propCount = readNonNegI32('material property count');
    const properties = [];
    for (let p = 0; p < propCount; p++) {
      const propName = readStr();
      const valueA = readF32();
      const valueB = [readF32(), readF32()];
      const valueC = [readF32(), readF32(), readF32()];
      const valueD = [readF32(), readF32(), readF32(), readF32()];
      properties.push({ name: propName, valueA, valueB, valueC, valueD });
    }
    const mapCount = readNonNegI32('material texture mapping count');
    const textureMappings = [];
    for (let m = 0; m < mapCount; m++) {
      const slotName = readStr();
      const txSlot = readI32();
      const textureName = readStr();
      textureMappings.push({ slotName, txSlot, textureName });
    }
    materials.push({ name, shaderName, blendMode, alphaTested, depthMode, properties, textureMappings });
  }

  const dummies = [];
  const meshes = [];
  const nodeNames = [];

  const readNode = () => {
    const nodeClass = readI32();
    const name = readStr();
    const childrenCount = readNonNegI32('children count');
    const active = readU8();
    nodeNames.push(name);

    if (nodeClass === 1) {
      const transform = [];
      for (let i = 0; i < 16; i++) transform.push(readF32());
      dummies.push({ name, active, transform });
    } else if (nodeClass === 2 || nodeClass === 3) {
      const castShadows = readU8();
      const isVisible = readU8();
      const isTransparent = readU8();
      if (nodeClass === 3) {
        const boneCount = readNonNegI32('bone count');
        for (let b = 0; b < boneCount; b++) {
          readStr();
          for (let k = 0; k < 16; k++) readF32();
        }
      }
      const vertexCount = readNonNegI32('vertex count');
      const positions = new Float32Array(vertexCount * 3);
      const normals = new Float32Array(vertexCount * 3);
      const uvs = new Float32Array(vertexCount * 2);
      for (let v = 0; v < vertexCount; v++) {
        positions[v * 3] = readF32();
        positions[v * 3 + 1] = readF32();
        positions[v * 3 + 2] = readF32();
        normals[v * 3] = readF32();
        normals[v * 3 + 1] = readF32();
        normals[v * 3 + 2] = readF32();
        uvs[v * 2] = readF32();
        uvs[v * 2 + 1] = readF32();
        readF32();
        readF32();
        readF32();
        if (nodeClass === 3) {
          for (let k = 0; k < 8; k++) readF32();
        }
      }
      const indexCount = readNonNegI32('index count');
      const indices = new Uint16Array(indexCount);
      for (let i = 0; i < indexCount; i++) indices[i] = readU16();
      const materialId = readI32();
      const layer = readI32();
      const lodIn = readF32();
      const lodOut = readF32();
      let boundingSphereCenter;
      let boundingSphereRadius;
      let isRenderable;
      if (nodeClass === 2) {
        boundingSphereCenter = [readF32(), readF32(), readF32()];
        boundingSphereRadius = readF32();
        isRenderable = readU8();
      } else {
        // SkinnedMesh (nodeClass === 3) uses a 16-byte trailer ONLY (omits 17B boundingSphere + isRenderable);
        // isRenderable is implicitly 1 (true).
        isRenderable = 1;
      }

      meshes.push({
        nodeClass,
        name,
        active,
        castShadows,
        isVisible,
        isTransparent,
        isRenderable,
        materialId,
        layer,
        lodIn,
        lodOut,
        boundingSphereCenter,
        boundingSphereRadius,
        vertexCount,
        indexCount,
        positions,
        normals,
        uvs,
        indices,
      });
    } else {
      throw new Error(`Unsupported KN5 nodeClass ${nodeClass}`);
    }

    for (let c = 0; c < childrenCount; c++) readNode();
  };

  readNode();
  return {
    version,
    v6Unknown,
    exactEof: off === u8.byteLength,
    bytesRead: off,
    totalBytes: u8.byteLength,
    textures,
    materials,
    dummies,
    meshes,
    nodeNames,
  };
}

function computeMedianLongitudinalRowSpacing(roadMeshes, splineFrames) {
  const framePos = splineFrames.map((f) => vec3(f.position));
  const frameTan = splineFrames.map((f) => {
    const t = vec3(f.tangent);
    const len = Math.hypot(t[0], t[1], t[2]) || 1;
    return [t[0] / len, t[1] / len, t[2] / len];
  });

  const spans = [];
  for (const mesh of roadMeshes) {
    const { positions, indices } = mesh;
    const triCount = Math.floor(indices.length / 3);
    const stride = Math.max(1, Math.floor(triCount / 600));
    for (let t = 0; t < triCount; t += stride) {
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;
      const cx = (positions[i0] + positions[i1] + positions[i2]) / 3;
      const cy = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
      const cz = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;

      let bestIdx = 0;
      let bestDist2 = Infinity;
      for (let f = 0; f < framePos.length; f++) {
        const dx = framePos[f][0] - cx;
        const dy = framePos[f][1] - cy;
        const dz = framePos[f][2] - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = f;
        }
      }
      const tan = frameTan[bestIdx];
      const d0 = positions[i0] * tan[0] + positions[i0 + 1] * tan[1] + positions[i0 + 2] * tan[2];
      const d1 = positions[i1] * tan[0] + positions[i1 + 1] * tan[1] + positions[i1 + 2] * tan[2];
      const d2 = positions[i2] * tan[0] + positions[i2 + 1] * tan[1] + positions[i2 + 2] * tan[2];
      const span = Math.max(d0, d1, d2) - Math.min(d0, d1, d2);
      if (span > 1e-4) spans.push(span);
    }
  }
  if (spans.length === 0) return Infinity;
  spans.sort((a, b) => a - b);
  return spans[Math.floor(spans.length / 2)];
}

function countStickyOpposingWallPairs(wallMeshes) {
  const byKey = new Map();
  let sticky = 0;
  for (const mesh of wallMeshes) {
    const { positions, indices } = mesh;
    const triCount = Math.floor(indices.length / 3);
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;
      const p0 = [positions[i0], positions[i0 + 1], positions[i0 + 2]];
      const p1 = [positions[i1], positions[i1 + 1], positions[i1 + 2]];
      const p2 = [positions[i2], positions[i2 + 1], positions[i2 + 2]];

      const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      const nx = e1[1] * e2[2] - e1[2] * e2[1];
      const ny = e1[2] * e2[0] - e1[0] * e2[2];
      const nz = e1[0] * e2[1] - e1[1] * e2[0];
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-8) continue;
      const n = [nx / nLen, ny / nLen, nz / nLen];

      const q = (p) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)},${Math.round(p[2] * 1000)}`;
      const key = [q(p0), q(p1), q(p2)].sort().join('|');
      const prev = byKey.get(key);
      if (prev) {
        for (const pn of prev) {
          if (pn[0] * n[0] + pn[1] * n[1] + pn[2] * n[2] < -0.9) sticky += 1;
        }
        prev.push(n);
      } else {
        byKey.set(key, [n]);
      }
    }
  }
  return sticky;
}

function assertAllNormalsUnitAndFinite(assert, meshes) {
  for (const mesh of meshes) {
    const { normals } = mesh;
    for (let v = 0; v < mesh.vertexCount; v++) {
      const nx = normals[v * 3];
      const ny = normals[v * 3 + 1];
      const nz = normals[v * 3 + 2];
      assert.ok(
        Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz),
        `Non-finite normal at mesh "${mesh.name}" vertex ${v}`
      );
      const len = Math.hypot(nx, ny, nz);
      assert.ok(
        len >= 0.9 && len <= 1.1,
        `Mesh "${mesh.name}" vertex ${v} normal length ${len.toFixed(4)} is not unit-length`
      );
    }
  }
}

function assertAllBoundsValid(assert, meshes) {
  for (const mesh of meshes) {
    assert.ok(
      mesh.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES,
      `Mesh "${mesh.name}" has ${mesh.vertexCount} vertices (> ${AC_LIMITS.MAX_KN5_VERTICES})`
    );
    if (mesh.nodeClass === 2) {
      assert.ok(
        Number.isFinite(mesh.boundingSphereRadius) &&
          mesh.boundingSphereRadius <= AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M,
        `Mesh "${mesh.name}" boundingSphereRadius=${mesh.boundingSphereRadius} (> ${AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M}m)`
      );
    }
  }
}

function inspectAiSplineEndpointsAndCamber(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const detailCount = dv.getInt32(4, true);
  const idealEnd = 16 + detailCount * 20;
  const firstPos = [
    dv.getFloat32(16, true),
    dv.getFloat32(20, true),
    dv.getFloat32(24, true),
  ];
  const lastOff = 16 + (detailCount - 1) * 20;
  const lastPos = [
    dv.getFloat32(lastOff, true),
    dv.getFloat32(lastOff + 4, true),
    dv.getFloat32(lastOff + 8, true),
  ];
  const totalLength = dv.getFloat32(lastOff + 12, true);
  const detailsBase = idealEnd + 4;
  let maxAbsCamber = 0;
  const idealPointsXZ = [];
  for (let i = 0; i < detailCount; i++) {
    const iOff = 16 + i * 20;
    idealPointsXZ.push([dv.getFloat32(iOff, true), dv.getFloat32(iOff + 8, true)]);
    const camber = dv.getFloat32(detailsBase + i * 72 + 28, true);
    if (Number.isFinite(camber) && Math.abs(camber) > maxAbsCamber) {
      maxAbsCamber = Math.abs(camber);
    }
  }
  return { detailCount, firstPos, lastPos, totalLength, maxAbsCamber, idealPointsXZ };
}

function attachCustomTextureToProject(project, filename, pngBytes, slot = 'road') {
  if (
    !project.customTextures ||
    typeof project.customTextures !== 'object' ||
    Array.isArray(project.customTextures)
  ) {
    project.customTextures = {};
  }
  const asset = {
    filename,
    slot,
    mimeType: 'image/png',
    data: pngBytes,
  };
  if (project.customTextures instanceof Map) {
    project.customTextures.set('road_custom', asset);
  } else {
    project.customTextures.road_custom = asset;
  }
}

// ============================================================================
// T3-10: Closed spline with banking, kerbs, walls & pit lane compiles chunks
// ============================================================================
defineTest({
  id: 'T3-10',
  tier: 3,
  features: [14, 15, 16],
  kind: 'core',
  title: 'Closed spline with banking, kerbs, walls & pit lane compiles decoupled physics/visual chunks',
  fn: async ({ assert, core }) => {
    requireCoreExports(core, ['createStarterTemplate', 'sampleTrackSpline', 'compileTrackProject']);

    const cal = calibrateBankingUnits(core);
    const project = core.createStarterTemplate('club_circuit');
    const spline = getRoadSpline(project);
    const pts = getControlPoints(spline);
    assert.ok(Array.isArray(pts) && pts.length >= 4, 'club_circuit must have >= 4 control points');

    for (let i = 0; i < pts.length; i++) {
      const [x, y, z] = getPointXYZ(pts[i]);
      setPointXYZ(pts[i], x, y + (i % 2 === 0 ? 3.5 : 0), z);
      setPointWidth(pts[i], i % 2 === 0 ? 11.5 : 14.5);
      setPointBankingDeg(pts[i], i % 3 === 0 ? 6 : 0, cal);
    }
    ensureRange(project, 'kerb', { startT: 0.1, endT: 0.35, side: 'left', width: 1.2 });
    ensureRange(project, 'wall', { startT: 0.2, endT: 0.5, side: 'right', offset: 4.5, height: 1.2 });
    const pitCfg = getPitConfig(project);
    if (pitCfg && 'enabled' in pitCfg) pitCfg.enabled = true;

    const frames = core.sampleTrackSpline(spline, 2.0);
    assert.ok(frames.length >= 40, `Expected >= 40 spline frames, got ${frames.length}`);

    const compiled = core.compileTrackProject(project);
    const files = asFilesMap(compiled.bundle);
    const kn5Bytes = files.get(`${compiled.bundle.trackId}.kn5`);
    const deep = inspectKn5Deep(kn5Bytes);
    assert.equal(deep.exactEof, true);

    const roadMeshes = deep.meshes.filter((m) => /^[1-9]ROAD/i.test(m.name));
    const visRoadMeshes = deep.meshes.filter((m) => /^(VIS_ROAD|0ROAD)/i.test(m.name));
    const kerbMeshes = deep.meshes.filter((m) => /^[1-9]KERB/i.test(m.name));
    const terrainMeshes = deep.meshes.filter((m) => /^[1-9](GRASS|SAND|GRAVEL)/i.test(m.name));
    const wallMeshes = deep.meshes.filter((m) => /^[1-9]WALL/i.test(m.name));
    const pitMeshes = deep.meshes.filter((m) => /^[1-9]PIT/i.test(m.name));

    assert.ok(roadMeshes.length >= 1, 'Expected >= 1 1ROAD physics mesh');
    assert.ok(visRoadMeshes.length >= 1, 'Expected >= 1 VIS_ROAD visual mesh');
    assert.ok(kerbMeshes.length >= 1, 'Expected >= 1 1KERB mesh');
    assert.ok(terrainMeshes.length >= 1, 'Expected >= 1 1GRASS/1SAND terrain skirt mesh');
    assert.ok(wallMeshes.length >= 1, 'Expected >= 1 1WALL barrier mesh');
    assert.ok(pitMeshes.length >= 1, 'Expected >= 1 1PIT pit lane mesh');

    for (const rm of roadMeshes) {
      assert.equal(rm.active, 1);
      assert.equal(rm.isRenderable, 0, `Physics ${rm.name} must be isRenderable=0`);
      assert.equal(rm.castShadows, 0, `Physics ${rm.name} must have castShadows=0`);
    }
    const medianRow = computeMedianLongitudinalRowSpacing(roadMeshes, frames);
    assert.ok(
      medianRow > 0.1 && medianRow <= 2.2,
      `1ROAD median longitudinal row spacing must be in (0.1, 2.2]m; got ${medianRow.toFixed(3)}m`
    );

    let uvSpread = 0;
    for (const vm of visRoadMeshes) {
      assert.equal(vm.active, 1);
      assert.equal(vm.isRenderable, 1, `Visual ${vm.name} must be isRenderable=1`);
      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 1; i < vm.uvs.length; i += 2) {
        if (vm.uvs[i] < minV) minV = vm.uvs[i];
        if (vm.uvs[i] > maxV) maxV = vm.uvs[i];
      }
      uvSpread = Math.max(uvSpread, maxV - minV);
    }
    assert.ok(uvSpread > 1.0, `VIS_ROAD must have tiling UV progression, got spread=${uvSpread}`);

    for (const km of kerbMeshes) assert.equal(km.active, 1);
    for (const tm of terrainMeshes) assert.equal(tm.active, 1);
    for (const pm of pitMeshes) assert.equal(pm.active, 1);
    for (const wm of wallMeshes) assert.equal(wm.active, 1);
    assert.equal(
      countStickyOpposingWallPairs(wallMeshes),
      0,
      '1WALL meshes must not contain coincident opposing sticky triangles'
    );

    assertAllBoundsValid(assert, deep.meshes);
    assertAllNormalsUnitAndFinite(assert, deep.meshes);
  },
});

// ============================================================================
// T3-11: Open Point-to-Point spline compiles AC_AB gates, non-looping AI & minimap
// ============================================================================
defineTest({
  id: 'T3-11',
  tier: 3,
  features: [7, 8, 14, 18],
  kind: 'core',
  title: 'Open Point-to-Point spline compiles AC_AB gates, non-looping AI & matched minimap/UI PNGs',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'sampleTrackSpline',
      'compileTrackProject',
      'parseAiSpline',
      'parseMapIni',
      'decodePng',
    ]);

    const project = core.createStarterTemplate('alpine_hillclimb');
    const frames = core.sampleTrackSpline(getRoadSpline(project), 2.0);
    assert.ok(frames.length >= 40);

    const pStart = vec3(frames[0].position);
    const pEnd = vec3(frames[frames.length - 1].position);
    const openDist = Math.hypot(pEnd[0] - pStart[0], pEnd[2] - pStart[2]);
    assert.ok(openDist > 100, `Alpine Hillclimb must be open A-to-B (start/end separation=${openDist.toFixed(1)}m)`);

    let minY = Infinity;
    let maxY = -Infinity;
    for (const f of frames) {
      const [, y] = vec3(f.position);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    assert.ok(maxY - minY > 20, `Expected >20m elevation climb, got ${(maxY - minY).toFixed(1)}m`);

    const compiled = core.compileTrackProject(project);
    const files = asFilesMap(compiled.bundle);
    const deep = inspectKn5Deep(files.get(`${compiled.bundle.trackId}.kn5`));
    assert.equal(deep.exactEof, true);

    const dummyByName = new Map(deep.dummies.map((d) => [d.name, d]));
    for (const gate of ['AC_AB_START_L', 'AC_AB_START_R', 'AC_AB_FINISH_L', 'AC_AB_FINISH_R']) {
      const d = dummyByName.get(gate);
      assert.ok(d && d.active === 1, `Open point-to-point stage must contain active ${gate}`);
    }

    const startMidX = (dummyByName.get('AC_AB_START_L').transform[12] + dummyByName.get('AC_AB_START_R').transform[12]) / 2;
    const startMidZ = (dummyByName.get('AC_AB_START_L').transform[14] + dummyByName.get('AC_AB_START_R').transform[14]) / 2;

    const aiBytes = files.get('ai/fast_lane.ai');
    assert.ok(core.parseAiSpline(aiBytes));
    const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(aiBin.valid, true, `fast_lane.ai invalid: ${aiBin.error}`);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);

    const aiExtra = inspectAiSplineEndpointsAndCamber(aiBytes);
    const aiStartEndDist = Math.hypot(
      aiExtra.lastPos[0] - aiExtra.firstPos[0],
      aiExtra.lastPos[2] - aiExtra.firstPos[2]
    );
    assert.ok(aiStartEndDist > 100, `A-to-B fast_lane.ai must be non-looping (dist=${aiStartEndDist.toFixed(1)}m)`);
    const p0ToStart = Math.hypot(aiExtra.firstPos[0] - startMidX, aiExtra.firstPos[2] - startMidZ);
    assert.ok(p0ToStart <= 15, `A-to-B AI Point 0 must be near AC_AB_START midpoint (dist=${p0ToStart.toFixed(2)}m)`);

    const mapParams = readMapParams(core.parseMapIni(readUtf8(files, 'data/map.ini')));
    const mapPngBytes = files.get('map.png');
    const outlineBytes = files.get('ui/outline.png');
    const previewBytes = files.get('ui/preview.png');

    const mapBin = fixtures.inspectPng(mapPngBytes);
    const outlineBin = fixtures.inspectPng(outlineBytes);
    const previewBin = fixtures.inspectPng(previewBytes);
    assert.equal(mapBin.valid, true, 'map.png must be valid PNG');
    assert.equal(outlineBin.valid, true, 'ui/outline.png must be valid PNG');
    assert.equal(previewBin.valid, true, 'ui/preview.png must be valid PNG');

    const mapCore = core.decodePng(mapPngBytes);
    assert.equal(mapParams.WIDTH, mapCore.width, 'map.ini WIDTH must match map.png width');
    assert.equal(mapParams.HEIGHT, mapCore.height, 'map.ini HEIGHT must match map.png height');
    assert.ok(mapParams.SCALE_FACTOR > 0, 'map.ini SCALE_FACTOR must be positive');

    for (const f of frames) {
      const [x, , z] = vec3(f.position);
      const px = (x + mapParams.X_OFFSET) / mapParams.SCALE_FACTOR;
      const pz = (z + mapParams.Z_OFFSET) / mapParams.SCALE_FACTOR;
      assert.ok(
        px >= 0 && px <= mapParams.WIDTH && pz >= 0 && pz <= mapParams.HEIGHT,
        `Spline point (${x.toFixed(1)}, ${z.toFixed(1)}) projects outside map.png (${px.toFixed(1)}, ${pz.toFixed(1)})`
      );
    }

    assert.equal(mapBin.rgba[3], 0, 'map.png corner (0,0) must have transparent background');
    assert.equal(outlineBin.rgba[3], 0, 'ui/outline.png corner (0,0) must have transparent background');

    let mapOpaque = 0;
    for (let i = 3; i < mapBin.rgba.length; i += 4) if (mapBin.rgba[i] > 0) mapOpaque++;
    let outlineOpaque = 0;
    for (let i = 3; i < outlineBin.rgba.length; i += 4) if (outlineBin.rgba[i] > 0) outlineOpaque++;
    assert.ok(mapOpaque > 0, 'map.png must contain visible rasterized track pixels');
    assert.ok(outlineOpaque > 0, 'ui/outline.png must contain visible outline pixels');
    assert.ok(previewBin.width >= 320 && previewBin.height >= 180, 'ui/preview.png must have reasonable preview dimensions');
  },
});

// ============================================================================
// T3-12: Linked pit lane synchronizes 1PIT, AC_PIT_0..N-1, pit_lane.ai, surfaces & pitboxes
// ============================================================================
defineTest({
  id: 'T3-12',
  tier: 3,
  features: [7, 8, 9, 15],
  kind: 'core',
  title: 'Linked pit lane with N stalls synchronizes 1PIT, AC_PIT_0..N-1, pit_lane.ai, surfaces.ini & pitboxes',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'parseAiSpline',
      'parseSurfacesIni',
      'parseUiTrackJson',
    ]);

    const project = core.createStarterTemplate('club_circuit');
    const expectedStalls = 6; // Distinct from club_circuit's default 8 stalls
    const pitCountExplicitlySet = setPitStallCount(project, expectedStalls);
    assert.equal(
      pitCountExplicitlySet,
      true,
      'setPitStallCount must mutate club_circuit pit stall count'
    );
    const compiled = core.compileTrackProject(project);
    const files = asFilesMap(compiled.bundle);

    const deep = inspectKn5Deep(files.get(`${compiled.bundle.trackId}.kn5`));
    assert.equal(deep.exactEof, true);

    const pitMeshes = deep.meshes.filter((m) => /^[1-9]PIT/i.test(m.name));
    assert.ok(pitMeshes.length >= 1, 'Compiled pit lane must emit active 1PIT mesh');

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const pm of pitMeshes) {
      assert.equal(pm.active, 1);
      for (let i = 0; i < pm.positions.length; i += 3) {
        const x = pm.positions[i];
        const y = pm.positions[i + 1];
        const z = pm.positions[i + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }

    const pitDummies = deep.dummies
      .filter((d) => /^AC_PIT_\d+$/.test(d.name))
      .sort((a, b) => Number(a.name.slice(7)) - Number(b.name.slice(7)));
    assert.equal(
      pitDummies.length,
      expectedStalls,
      `Expected exactly ${expectedStalls} AC_PIT_* dummies matching requested stallCount, got ${pitDummies.length}`
    );

    for (let i = 0; i < pitDummies.length; i++) {
      const d = pitDummies[i];
      assert.equal(d.name, `AC_PIT_${i}`, `AC_PIT_* numbering must be contiguous starting at 0`);
      assert.equal(d.active, 1);
      const px = d.transform[12];
      const py = d.transform[13];
      const pz = d.transform[14];
      assert.ok(
        px >= minX - 5 && px <= maxX + 5 && pz >= minZ - 5 && pz <= maxZ + 5,
        `${d.name} XZ (${px.toFixed(1)}, ${pz.toFixed(1)}) must sit within 1PIT bounds [${minX.toFixed(1)}..${maxX.toFixed(1)}, ${minZ.toFixed(1)}..${maxZ.toFixed(1)}]`
      );
      assert.ok(
        py >= minY - 0.5 && py <= maxY + 3.0,
        `${d.name} Y=${py.toFixed(2)} must sit above/aligned with 1PIT [${minY.toFixed(2)}..${maxY.toFixed(2)}]`
      );
    }

    const pitAiBytes = files.get('ai/pit_lane.ai');
    assert.ok(pitAiBytes instanceof Uint8Array, 'ai/pit_lane.ai must be generated when pit lane enabled');
    assert.ok(core.parseAiSpline(pitAiBytes));
    const pitAiBin = fixtures.inspectAiSplineBinary(pitAiBytes);
    assert.equal(pitAiBin.valid, true, `pit_lane.ai invalid: ${pitAiBin.error}`);
    assert.ok(pitAiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
    assert.ok(pitAiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);

    const fastExtra = inspectAiSplineEndpointsAndCamber(files.get('ai/fast_lane.ai'));
    const pitExtra = inspectAiSplineEndpointsAndCamber(pitAiBytes);
    const minDistToFast = (pt) => {
      let best = Infinity;
      for (const [fx, fz] of fastExtra.idealPointsXZ) {
        const d = Math.hypot(fx - pt[0], fz - pt[2]);
        if (d < best) best = d;
      }
      return best;
    };
    const entryDist = minDistToFast(pitExtra.firstPos);
    const exitDist = minDistToFast(pitExtra.lastPos);
    assert.ok(entryDist <= 35, `pit_lane.ai entry must merge near fast_lane.ai (dist=${entryDist.toFixed(1)}m)`);
    assert.ok(exitDist <= 35, `pit_lane.ai exit must merge near fast_lane.ai (dist=${exitDist.toFixed(1)}m)`);

    const surfacesText = readUtf8(files, 'data/surfaces.ini');
    const surfaces = core.parseSurfacesIni(surfacesText);
    assert.ok(Array.isArray(surfaces) && surfaces.length >= 2);
    const roadIdx = surfacesText.search(/^\s*KEY\s*=\s*ROAD\b/im);
    const pitIdx = surfacesText.search(/^\s*KEY\s*=\s*PIT\b/im);
    assert.ok(roadIdx >= 0 && pitIdx > roadIdx, 'surfaces.ini must define PIT after ROAD');
    assert.match(surfacesText, /^\s*IS_PITLANE\s*=\s*1\b/im, 'surfaces.ini PIT surface must set IS_PITLANE=1');

    const uiText = readUtf8(files, 'ui/ui_track.json');
    const uiObj = core.parseUiTrackJson(uiText);
    const uiPitboxes = String(uiObj.pitboxes ?? JSON.parse(uiText).pitboxes);
    assert.equal(
      uiPitboxes,
      String(expectedStalls),
      `ui_track.json pitboxes must equal requested stall count ${expectedStalls}, got ${uiPitboxes}`
    );
    assert.equal(
      uiPitboxes,
      String(pitDummies.length),
      'ui_track.json pitboxes must equal compiled AC_PIT_* count'
    );
  },
});

// ============================================================================
// T3-13: Compiling same project in DDS vs PNG mode embeds valid starter PBR textures
// ============================================================================
defineTest({
  id: 'T3-13',
  tier: 3,
  features: [4, 5, 16, 17],
  kind: 'core',
  title: 'Compiling same project in DDS vs PNG mode embeds valid starter PBR diffuse/normal textures & shaders',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'generateStarterTextures',
      'decodeDds',
      'decodePng',
      'parseKn5',
    ]);

    const ddsPack = core.generateStarterTextures('dds');
    const pngPack = core.generateStarterTextures('png');
    assert.ok(ddsPack instanceof Map && ddsPack.size >= 4, 'generateStarterTextures(dds) must return non-empty Map');
    assert.ok(pngPack instanceof Map && pngPack.size >= 4, 'generateStarterTextures(png) must return non-empty Map');

    const resDds = core.compileTrackProject(core.createStarterTemplate('club_circuit'), {
      textureFormat: 'dds',
    });
    const resPng = core.compileTrackProject(core.createStarterTemplate('club_circuit'), {
      textureFormat: 'png',
    });

    const ddsKn5 = asFilesMap(resDds.bundle).get(`${resDds.bundle.trackId}.kn5`);
    const pngKn5 = asFilesMap(resPng.bundle).get(`${resPng.bundle.trackId}.kn5`);

    const parsedDds = core.parseKn5(ddsKn5);
    const parsedPng = core.parseKn5(pngKn5);
    assert.equal(parsedDds.ok, true, `DDS build parseKn5 failed: ${parsedDds.error}`);
    assert.equal(parsedDds.bytesRead, ddsKn5.byteLength);
    assert.equal(parsedPng.ok, true, `PNG build parseKn5 failed: ${parsedPng.error}`);
    assert.equal(parsedPng.bytesRead, pngKn5.byteLength);

    const deepDds = inspectKn5Deep(ddsKn5);
    const deepPng = inspectKn5Deep(pngKn5);
    assert.equal(deepDds.exactEof, true);
    assert.equal(deepPng.exactEof, true);

    assert.ok(deepDds.textures.length >= 2, 'DDS build must embed starter textures');
    for (const tex of deepDds.textures) {
      if (tex.type === 0) continue;
      const ddsInfo = fixtures.inspectDds(tex.data);
      assert.equal(ddsInfo.valid, true, `DDS build texture "${tex.name}" invalid: ${ddsInfo.error}`);
      assert.equal(ddsInfo.isDx10, false, `DDS build texture "${tex.name}" must be DX9`);
      assert.ok(ddsInfo.mipCount > 1, `DDS build texture "${tex.name}" must include mipmaps`);
      const decoded = core.decodeDds(tex.data);
      assert.ok(decoded.width > 0 && decoded.height > 0);
    }

    assert.ok(deepPng.textures.length >= 2, 'PNG build must embed starter textures');
    for (const tex of deepPng.textures) {
      if (tex.type === 0) continue;
      const pngInfo = fixtures.inspectPng(tex.data);
      assert.equal(pngInfo.valid, true, `PNG build texture "${tex.name}" invalid: ${pngInfo.error}`);
      const decoded = core.decodePng(tex.data);
      assert.ok(decoded.width > 0 && decoded.height > 0);
    }

    const validShaders = new Set(VANILLA_AC_SHADERS);
    for (const [label, deep] of [
      ['DDS', deepDds],
      ['PNG', deepPng],
    ]) {
      const texNames = new Set(deep.textures.map((t) => t.name));
      assert.ok(deep.materials.length >= 1, `${label} build must contain materials`);
      let sawDiffuse = false;
      for (const mat of deep.materials) {
        assert.ok(
          validShaders.has(mat.shaderName),
          `${label} material "${mat.name}" uses non-vanilla shader "${mat.shaderName}"`
        );
        for (const mp of mat.textureMappings) {
          if (mp.slotName === 'txDiffuse') sawDiffuse = true;
          assert.ok(
            texNames.has(mp.textureName),
            `${label} material "${mat.name}" references missing embedded texture "${mp.textureName}"`
          );
        }
      }
      assert.equal(sawDiffuse, true, `${label} build must bind txDiffuse slots`);
    }
  },
});

// ============================================================================
// T3-14: All 3 starter templates compile, validate, round-trip CM ZIP & binary parse
// ============================================================================
defineTest({
  id: 'T3-14',
  tier: 3,
  features: [12, 13, 14, 16, 19],
  kind: 'core',
  timeoutMs: 60_000,
  title: 'All 3 starter templates compile, pass validation, round-trip CM ZIP & binary re-parse cleanly',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'STARTER_TEMPLATES',
      'createStarterTemplate',
      'compileTrackProject',
      'validateTrackBundle',
      'packTrackZip',
      'unpackTrackZip',
      'parseKn5',
      'parseAiSpline',
    ]);

    assert.ok(Array.isArray(core.STARTER_TEMPLATES), 'STARTER_TEMPLATES must be an array');
    assert.deepEqual([...core.STARTER_TEMPLATES].sort(), [...STARTER_TEMPLATE_IDS].sort());

    for (const templateId of core.STARTER_TEMPLATES) {
      const project = core.createStarterTemplate(templateId);
      const compiled = core.compileTrackProject(project);
      assert.equal(
        compiled.validation.valid,
        true,
        `Template "${templateId}" compiled.validation failed: ${JSON.stringify(compiled.validation.errors)}`
      );

      const preReport = core.validateTrackBundle(compiled.bundle, { target: 'vanilla' });
      assert.equal(
        preReport.valid,
        true,
        `Template "${templateId}" validateTrackBundle failed: ${JSON.stringify(preReport.errors)}`
      );

      const zipBytes = core.packTrackZip(compiled.bundle);
      const rawZip = fixtures.inspectZip(zipBytes);
      const tid = compiled.bundle.trackId;
      for (const p of rawZip.paths) {
        assert.ok(p.startsWith(`${tid}/`), `Template "${templateId}" ZIP path must start with ${tid}/: ${p}`);
        assert.equal(p.startsWith(`${tid}/${tid}/`), false, `Template "${templateId}" has nested track/track/ bug`);
      }

      const unpacked = core.unpackTrackZip(zipBytes);
      const uFiles = asFilesMap(unpacked);

      const kn5Bytes = uFiles.get(`${tid}.kn5`);
      const parsedKn5 = core.parseKn5(kn5Bytes);
      assert.equal(parsedKn5.ok, true, `Template "${templateId}" KN5 re-parse failed: ${parsedKn5.error}`);
      assert.equal(parsedKn5.bytesRead, kn5Bytes.byteLength);
      const kn5Bin = fixtures.inspectKn5Binary(kn5Bytes);
      assert.equal(kn5Bin.valid, true);
      assert.equal(kn5Bin.exactEof, true);
      assert.equal(kn5Bin.version, 5);

      const aiBytes = uFiles.get('ai/fast_lane.ai');
      assert.ok(core.parseAiSpline(aiBytes));
      const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
      assert.equal(aiBin.valid, true, `Template "${templateId}" fast_lane.ai invalid: ${aiBin.error}`);
      assert.equal(aiBin.version, 7);
      assert.equal(aiBin.extraCountMatches, true);
      assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
      assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);

      const postReport = core.validateTrackBundle(unpacked, { target: 'vanilla' });
      assert.equal(postReport.valid, true, `Template "${templateId}" post-ZIP validation failed`);
      assert.equal(postReport.errors.length, 0);
    }
  },
});

// ============================================================================
// T3-15: Mutated banked_oval .actrack round-trip compiles identical map, meshes & AI
// ============================================================================
defineTest({
  id: 'T3-15',
  tier: 3,
  features: [14, 18, 19, 21],
  kind: 'core',
  title: 'Mutated banked_oval .actrack round-trip compiles identical map.ini, meshes & AI camber/length',
  fn: async ({ assert, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'serializeActrackProject',
      'parseActrackProject',
      'compileTrackProject',
      'parseMapIni',
      'parseAiSpline',
    ]);

    const cal = calibrateBankingUnits(core);
    const project = core.createStarterTemplate('banked_oval');
    const spline = getRoadSpline(project);
    const pts = getControlPoints(spline);
    for (let i = 0; i < pts.length; i++) {
      const [x, y, z] = getPointXYZ(pts[i]);
      setPointXYZ(pts[i], x, y + (i % 2 === 0 ? 4.0 : 0), z);
      setPointWidth(pts[i], 18.0);
      setPointBankingDeg(pts[i], i % 2 === 0 ? 19.0 : 12.0, cal);
    }
    ensureRange(project, 'kerb', { startT: 0.05, endT: 0.25, side: 'left', width: 1.0 });

    const compiledA = core.compileTrackProject(project);
    const actrackBytes = core.serializeActrackProject(project);
    assert.ok(actrackBytes instanceof Uint8Array && actrackBytes.byteLength > 0);

    const reloaded = core.parseActrackProject(actrackBytes);
    assert.ok(reloaded && typeof reloaded === 'object');
    const compiledB = core.compileTrackProject(reloaded);

    const filesA = asFilesMap(compiledA.bundle);
    const filesB = asFilesMap(compiledB.bundle);

    const mapA = readMapParams(core.parseMapIni(readUtf8(filesA, 'data/map.ini')));
    const mapB = readMapParams(core.parseMapIni(readUtf8(filesB, 'data/map.ini')));
    for (const k of ['WIDTH', 'HEIGHT', 'SCALE_FACTOR', 'X_OFFSET', 'Z_OFFSET']) {
      assert.ok(
        Math.abs(mapA[k] - mapB[k]) < 1e-3,
        `map.ini ${k} drifted across .actrack round-trip (${mapA[k]} vs ${mapB[k]})`
      );
    }

    const deepA = inspectKn5Deep(filesA.get(`${compiledA.bundle.trackId}.kn5`));
    const deepB = inspectKn5Deep(filesB.get(`${compiledB.bundle.trackId}.kn5`));
    assert.equal(deepA.meshes.length, deepB.meshes.length, 'Compiled mesh count must match after .actrack reload');
    const vertsA = deepA.meshes.reduce((acc, m) => acc + m.vertexCount, 0);
    const vertsB = deepB.meshes.reduce((acc, m) => acc + m.vertexCount, 0);
    assert.equal(vertsA, vertsB, 'Compiled total vertex count must match after .actrack reload');

    assert.ok(core.parseAiSpline(filesA.get('ai/fast_lane.ai')));
    assert.ok(core.parseAiSpline(filesB.get('ai/fast_lane.ai')));
    const aiA = inspectAiSplineEndpointsAndCamber(filesA.get('ai/fast_lane.ai'));
    const aiB = inspectAiSplineEndpointsAndCamber(filesB.get('ai/fast_lane.ai'));
    assert.equal(aiA.detailCount, aiB.detailCount, 'AI detailCount must match after .actrack reload');
    assert.ok(
      Math.abs(aiA.totalLength - aiB.totalLength) < 1e-2,
      `AI totalLength drifted (${aiA.totalLength} vs ${aiB.totalLength})`
    );
    assert.ok(
      Math.abs(aiA.maxAbsCamber - aiB.maxAbsCamber) < 1e-3,
      `AI maxAbsCamber drifted (${aiA.maxAbsCamber} vs ${aiB.maxAbsCamber})`
    );
  },
});

// ============================================================================
// T3-16: Custom PNG texture survives .actrack -> KN5 compile -> GLB export BIN chunk
// ============================================================================
defineTest({
  id: 'T3-16',
  tier: 3,
  features: [3, 11, 17, 21],
  kind: 'core',
  title: 'Custom PNG texture survives .actrack round-trip -> KN5 compile -> GLB export BIN chunk',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'generateStarterTextures',
      'encodePng',
      'decodePng',
      'serializeActrackProject',
      'parseActrackProject',
      'compileTrackProject',
      'parseKn5',
      'exportKn5ToGlb',
    ]);

    const rgba = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 200;
      rgba[i * 4 + 3] = 255;
    }
    const customPng = core.encodePng({ width: 16, height: 16, data: rgba });
    assert.equal(fixtures.inspectPng(customPng).valid, true);

    const starterPngs = core.generateStarterTextures('png');
    const starterKeys = Array.from(starterPngs.keys());
    const asphaltKey =
      starterKeys.find((k) => /asphalt|road/i.test(k) && !/nm|normal/i.test(k)) ?? starterKeys[0];
    assert.ok(asphaltKey, 'Starter texture pack must contain at least one key');

    const project = core.createStarterTemplate('club_circuit');
    attachCustomTextureToProject(project, 'custom_magenta_road.png', customPng, 'road');

    const actrackBytes = core.serializeActrackProject(project);
    const reloaded = core.parseActrackProject(actrackBytes);
    const reloadedTex =
      reloaded.customTextures instanceof Map
        ? reloaded.customTextures.get('road_custom')
        : reloaded.customTextures?.road_custom;
    assert.ok(
      reloadedTex && reloadedTex.data instanceof Uint8Array,
      'Custom texture road_custom must survive .actrack serialize -> parse round-trip'
    );
    assert.equal(
      reloadedTex.data.byteLength,
      customPng.byteLength,
      'Reloaded custom PNG byteLength must match original customPng'
    );

    const compiled = core.compileTrackProject(reloaded, { textureFormat: 'png' });

    const kn5Bytes = asFilesMap(compiled.bundle).get(`${compiled.bundle.trackId}.kn5`);
    const parsedKn5 = core.parseKn5(kn5Bytes);
    assert.equal(parsedKn5.ok, true, `parseKn5 failed: ${parsedKn5.error}`);
    assert.equal(parsedKn5.bytesRead, kn5Bytes.byteLength);

    const deep = inspectKn5Deep(kn5Bytes);
    assert.equal(deep.exactEof, true);
    assert.ok(deep.textures.length >= 1);

    let foundMagentaInKn5 = false;
    for (const tex of deep.textures) {
      if (tex.type === 0) continue;
      const dec = core.decodePng(tex.data);
      assert.ok(dec.width > 0 && dec.height > 0);
      if (
        dec.width === 16 &&
        dec.height === 16 &&
        dec.data[0] === 255 &&
        dec.data[1] === 0 &&
        dec.data[2] === 200
      ) {
        foundMagentaInKn5 = true;
      }
    }
    assert.equal(
      foundMagentaInKn5,
      true,
      'Custom 16x16 magenta PNG attached to project.customTextures must survive .actrack round-trip into compiled KN5'
    );

    const glbBytes = core.exportKn5ToGlb(parsedKn5.scene);
    const glb = fixtures.inspectGlb(glbBytes);
    assert.equal(glb.valid, true, `GLB export invalid: ${glb.error}`);
    assert.equal(glb.hasBinChunk, true);
    assert.ok(glb.images.length >= 1, 'GLB must embed decoded PNG images');
    for (const img of glb.images) {
      assert.equal(img.isPng, true);
      assert.equal(img.pngValid, true);
      assert.equal(img.isDds, false);
    }

    let foundMagentaInGlb = false;
    for (const imgDef of glb.gltfJson.images || []) {
      if (imgDef.bufferView == null) continue;
      const bv = glb.gltfJson.bufferViews[imgDef.bufferView];
      const off = bv.byteOffset ?? 0;
      const pngSlice = glb.binData.subarray(off, off + bv.byteLength);
      const dec = core.decodePng(pngSlice);
      if (
        dec.width === 16 &&
        dec.height === 16 &&
        dec.data[0] === 255 &&
        dec.data[1] === 0 &&
        dec.data[2] === 200
      ) {
        foundMagentaInGlb = true;
        break;
      }
    }
    assert.equal(foundMagentaInGlb, true, 'Custom 16x16 magenta PNG must survive into GLB BIN chunk');
  },
});

// ============================================================================
// T3-17: 6 km high-elevation circuit enforces RH Y-up, chunking <=65535 & <=800m
// ============================================================================
defineTest({
  id: 'T3-17',
  tier: 3,
  features: [3, 6, 14, 16],
  kind: 'core',
  timeoutMs: 60_000,
  title: '6 km high-elevation circuit enforces RH Y-up meters, chunking <=65535 verts/<=800m radius & KN5 EOF',
  fn: async ({ assert, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'sampleTrackSpline',
      'compileTrackProject',
      'writeKn5',
      'parseKn5',
    ]);

    const project = core.createStarterTemplate('club_circuit');
    const spline = getRoadSpline(project);
    const initialFrames = core.sampleTrackSpline(spline, 2.0);
    const initialLen = initialFrames[initialFrames.length - 1].s;
    const scale = 6000 / Math.max(initialLen, 1);

    const pts = getControlPoints(spline);
    for (let i = 0; i < pts.length; i++) {
      const [x, , z] = getPointXYZ(pts[i]);
      const elev = 45 * Math.sin((i / pts.length) * Math.PI * 2);
      setPointXYZ(pts[i], x * scale, elev, z * scale);
    }

    // Scale pit spline consistently or disable if standalone coordinates wouldn't match
    const pitCfg = getPitConfig(project);
    if (pitCfg && typeof pitCfg === 'object') {
      const pitPts = pitCfg.nodes ?? pitCfg.points ?? pitCfg.controlPoints;
      if (Array.isArray(pitPts) && pitPts.length > 0) {
        for (const p of pitPts) {
          const [px, py, pz] = getPointXYZ(p);
          setPointXYZ(p, px * scale, py, pz * scale);
        }
      } else if ('enabled' in pitCfg) {
        pitCfg.enabled = false;
      }
    }

    const scaledFrames = core.sampleTrackSpline(spline, 2.0);
    const totalLen = scaledFrames[scaledFrames.length - 1].s;
    assert.ok(
      totalLen >= 5000 && totalLen <= 7500,
      `Scaled circuit arc length must be ~6000m (got ${totalLen.toFixed(1)}m)`
    );

    // Check right-handed orthonormal Y-up frame on sampled frames
    const sampleFrame = scaledFrames[Math.floor(scaledFrames.length / 4)];
    const nVec = vec3(sampleFrame.normal);
    assert.ok(nVec[1] > 0, `Y-up spline normal must have positive Y component (got ${nVec[1]})`);

    const compiled = core.compileTrackProject(project);
    const rewritten = core.writeKn5(compiled.mainScene);
    const parsed = core.parseKn5(rewritten);
    assert.equal(parsed.ok, true, `6km rewritten KN5 parseKn5 failed: ${parsed.error}`);
    assert.equal(parsed.bytesRead, rewritten.byteLength);

    const deep = inspectKn5Deep(rewritten);
    assert.equal(deep.exactEof, true);
    assert.equal(deep.version, 5);

    const roadChunks = deep.meshes.filter((m) => /^[1-9]ROAD/i.test(m.name));
    const visChunks = deep.meshes.filter((m) => /^(VIS_ROAD|0ROAD)/i.test(m.name));
    assert.ok(
      roadChunks.length >= 2,
      `6 km circuit must chunk 1ROAD into >= 2 meshes (<=300m / <=800m radius); got ${roadChunks.length}`
    );
    assert.ok(
      visChunks.length >= 2,
      `6 km circuit must chunk VIS_ROAD into >= 2 meshes; got ${visChunks.length}`
    );

    assertAllBoundsValid(assert, deep.meshes);
    assertAllNormalsUnitAndFinite(assert, deep.meshes);

    assert.equal(
      new Set(deep.nodeNames).size,
      deep.nodeNames.length,
      'All KN5 node names must be strictly unique across chunked 6 km circuit'
    );

    const medianRow = computeMedianLongitudinalRowSpacing(roadChunks, scaledFrames);
    assert.ok(
      medianRow > 0.1 && medianRow <= 2.2,
      `6 km 1ROAD median longitudinal row spacing must be <= 2.2m; got ${medianRow.toFixed(3)}m`
    );
  },
});
