import { createHash } from 'node:crypto';
import { defineTest } from '../lib/registry.mjs';
import { AC_LIMITS } from '../lib/constants.mjs';
import { requireCoreExports } from '../lib/core-loader.mjs';

const UTF8_DECODER = new TextDecoder('utf-8');
const UTF8_ENCODER = new TextEncoder();

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function asFilesMap(bundle) {
  return bundle.files instanceof Map ? bundle.files : new Map(Object.entries(bundle.files));
}

function readUtf8(files, relPath) {
  const raw = files.get(relPath);
  if (!raw) throw new Error(`Expected bundle file "${relPath}" to exist`);
  return UTF8_DECODER.decode(raw);
}

function writeUtf8(files, relPath, text) {
  files.set(relPath, UTF8_ENCODER.encode(text));
}

function extractModelsIniFiles(modelsIniText) {
  const files = [];
  for (const match of modelsIniText.matchAll(/^\s*FILE\s*=\s*(.+?)\s*$/gim)) {
    files.push(match[1].trim());
  }
  return files;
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
    if (Array.isArray(pt.position)) pt.position = [x, y, z];
    else {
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

function calibrateBankingUnits(core) {
  const oval = core.createStarterTemplate('banked_oval');
  const pts = getControlPoints(getRoadSpline(oval)) || [];
  let maxVal = 0;
  let key = 'bankingDeg';
  for (const pt of pts) {
    for (const k of ['bankingDeg', 'bankingRad', 'banking', 'camberDeg', 'camberRad', 'camber']) {
      if (k in pt && typeof pt[k] === 'number' && Math.abs(pt[k]) > maxVal) {
        maxVal = Math.abs(pt[k]);
        key = k;
      }
    }
  }
  const isRadians = key.endsWith('Rad') || (!key.endsWith('Deg') && maxVal > 0 && maxVal <= 1.5);
  return { key, isRadians };
}

function setPointBankingDeg(pt, deg, calibration) {
  if ('bankingDeg' in pt) pt.bankingDeg = deg;
  else if ('bankingRad' in pt) pt.bankingRad = (deg * Math.PI) / 180;
  else if ('banking' in pt) pt.banking = calibration.isRadians ? (deg * Math.PI) / 180 : deg;
  else if ('camberDeg' in pt) pt.camberDeg = deg;
  else if ('camberRad' in pt) pt.camberRad = (deg * Math.PI) / 180;
  else if ('camber' in pt) pt.camber = calibration.isRadians ? (deg * Math.PI) / 180 : deg;
  else pt[calibration.key] = calibration.isRadians ? (deg * Math.PI) / 180 : deg;
}

function getPointBankingDeg(pt, calibration) {
  if ('bankingDeg' in pt) return Number(pt.bankingDeg);
  if ('bankingRad' in pt) return (Number(pt.bankingRad) * 180) / Math.PI;
  if ('banking' in pt) return calibration.isRadians ? (Number(pt.banking) * 180) / Math.PI : Number(pt.banking);
  if ('camberDeg' in pt) return Number(pt.camberDeg);
  if ('camberRad' in pt) return (Number(pt.camberRad) * 180) / Math.PI;
  if ('camber' in pt) return calibration.isRadians ? (Number(pt.camber) * 180) / Math.PI : Number(pt.camber);
  const raw = Number(pt[calibration.key] ?? 0);
  return calibration.isRadians ? (raw * 180) / Math.PI : raw;
}

function getPitConfig(project) {
  return project.pitLane ?? project.pitSpline ?? project.pit ?? null;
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
          const entry = { ...host[k][0] };
          if ('id' in entry) entry.id = `${entry.id}_extra_${host[k].length}`;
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
      assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz));
      const len = Math.hypot(nx, ny, nz);
      assert.ok(len >= 0.9 && len <= 1.1, `Mesh "${mesh.name}" v${v} normal length=${len}`);
    }
  }
}

function assertAllBoundsValid(assert, meshes) {
  for (const mesh of meshes) {
    assert.ok(mesh.vertexCount <= AC_LIMITS.MAX_KN5_VERTICES, `Mesh "${mesh.name}" exceeds 65535 verts`);
    if (mesh.nodeClass === 2) {
      assert.ok(
        Number.isFinite(mesh.boundingSphereRadius) &&
          mesh.boundingSphereRadius <= AC_LIMITS.MAX_BOUNDING_SPHERE_RADIUS_M,
        `Mesh "${mesh.name}" boundingSphereRadius=${mesh.boundingSphereRadius} > 800m`
      );
    }
  }
}

function inspectAiSplineEndpointsAndCamber(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const detailCount = dv.getInt32(4, true);
  const idealEnd = 16 + detailCount * 20;
  const firstPos = [dv.getFloat32(16, true), dv.getFloat32(20, true), dv.getFloat32(24, true)];
  const lastOff = 16 + (detailCount - 1) * 20;
  const lastPos = [
    dv.getFloat32(lastOff, true),
    dv.getFloat32(lastOff + 4, true),
    dv.getFloat32(lastOff + 8, true),
  ];
  const detailsBase = idealEnd + 4;
  let maxAbsCamber = 0;
  for (let i = 0; i < detailCount; i++) {
    const camber = dv.getFloat32(detailsBase + i * 72 + 28, true);
    if (Number.isFinite(camber) && Math.abs(camber) > maxAbsCamber) maxAbsCamber = Math.abs(camber);
  }
  return { detailCount, firstPos, lastPos, maxAbsCamber };
}

function applyAllAutoFixes(core, initialBundle, options = { target: 'vanilla' }, maxPasses = 25) {
  let bundle = initialBundle;
  const applied = [];
  for (let pass = 0; pass < maxPasses; pass++) {
    const report = core.validateTrackBundle(bundle, options);
    const candidate =
      report.errors.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0) ??
      report.warnings.find((i) => typeof i.autoFixId === 'string' && i.autoFixId.length > 0);
    if (!candidate) return { bundle, report, applied };
    bundle = core.applyValidationAutoFix(bundle, candidate.autoFixId);
    applied.push(candidate.autoFixId);
  }
  return { bundle, report: core.validateTrackBundle(bundle, options), applied };
}

function makeTransform(tx = 0, ty = 0, tz = 0) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1];
}

function makeDummy(name, [x, y, z], children = []) {
  return { nodeClass: 1, name, active: 1, transform: makeTransform(x, y, z), children };
}

function makeStripMeshNode(name, materialId, { rows = 16, rowLen = 1.5, halfW = 5.0, xCenter = 0, y = 0, zStart = -12, isVisible = 1, isRenderable = 1, zeroNormal = false } = {}) {
  const vertices = [];
  for (let r = 0; r <= rows; r++) {
    const z = zStart + r * rowLen;
    vertices.push(
      { pos: [xCenter - halfW, y, z], normal: [0, 1, 0], uv: [0, r * 0.25], tangent: [1, 0, 0] },
      { pos: [xCenter + halfW, y, z], normal: [0, 1, 0], uv: [1, r * 0.25], tangent: [1, 0, 0] }
    );
  }
  if (zeroNormal && vertices.length > 0) {
    vertices[0].normal = [0, 0, 0];
  }
  const indices = [];
  for (let r = 0; r < rows; r++) {
    const a = r * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }
  return {
    nodeClass: 2,
    name,
    active: 1,
    castShadows: isRenderable ? 1 : 0,
    isVisible,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [xCenter, y, zStart + (rows * rowLen) / 2],
    boundingSphereRadius: Math.max(halfW, (rows * rowLen) / 2) + 2,
    isRenderable,
    children: [],
  };
}

function makeRingMeshNode(
  name,
  materialId,
  { centerX = -80, centerZ = 0, radius = 80, halfW = 6, segments = 240, y = 0, isVisible = 0, isRenderable = 0 } = {}
) {
  const vertices = [];
  const indices = [];
  const rInner = radius - halfW;
  const rOuter = radius + halfW;
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const tx = -sin;
    const tz = cos;
    vertices.push(
      { pos: [centerX + rInner * cos, y, centerZ + rInner * sin], normal: [0, 1, 0], uv: [0, i * 0.25], tangent: [tx, 0, tz] },
      { pos: [centerX + rOuter * cos, y, centerZ + rOuter * sin], normal: [0, 1, 0], uv: [1, i * 0.25], tangent: [tx, 0, tz] }
    );
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  return {
    nodeClass: 2,
    name,
    active: 1,
    castShadows: isRenderable ? 1 : 0,
    isVisible,
    isTransparent: 0,
    vertices,
    indices,
    materialId,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [centerX, y, centerZ],
    boundingSphereRadius: rOuter + 1,
    isRenderable,
    children: [],
  };
}

// ============================================================================
// T4-01: Club Circuit Full Production Pipeline (Core)
// ============================================================================
defineTest({
  id: 'T4-01',
  tier: 4,
  features: [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
  kind: 'core',
  timeoutMs: 60_000,
  title: 'Club Circuit full production pipeline: customize -> DDS compile -> CM ZIP -> binary re-parse -> GLB',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'sampleTrackSpline',
      'compileTrackProject',
      'parseKn5',
      'decodeDds',
      'decodePng',
      'parseAiSpline',
      'parseSurfacesIni',
      'parseMapIni',
      'parseUiTrackJson',
      'parseDrsZonesIni',
      'serializeDrsZonesIni',
      'parseSectionsIni',
      'serializeSectionsIni',
      'parseCamerasIni',
      'serializeCamerasIni',
      'parseExtConfigIni',
      'serializeExtConfigIni',
      'validateTrackBundle',
      'packTrackZip',
      'unpackTrackZip',
      'exportKn5ToGlb',
    ]);

    const cal = calibrateBankingUnits(core);
    const project = core.createStarterTemplate('club_circuit');
    const spline = getRoadSpline(project);
    const pts = getControlPoints(spline);
    for (let i = 0; i < pts.length; i++) {
      const [x, y, z] = getPointXYZ(pts[i]);
      setPointXYZ(pts[i], x, y + (i % 3 === 0 ? 2.5 : 0), z);
      setPointBankingDeg(pts[i], i % 2 === 0 ? 4.0 : 0, cal);
    }
    ensureRange(project, 'kerb', { startT: 0.12, endT: 0.28, side: 'left', width: 1.1 });
    ensureRange(project, 'wall', { startT: 0.3, endT: 0.55, side: 'right', offset: 4.5, height: 1.2 });
    const pitCfg = getPitConfig(project);
    if (pitCfg && 'enabled' in pitCfg) pitCfg.enabled = true;

    const frames = core.sampleTrackSpline(spline, 2.0);
    assert.ok(frames.length >= 40);

    const compiled = core.compileTrackProject(project, { textureFormat: 'dds' });
    const files = asFilesMap(compiled.bundle);
    const tid = compiled.bundle.trackId;
    const preDeep = inspectKn5Deep(files.get(`${tid}.kn5`));
    const matNames = preDeep.materials.map((m) => m.name);
    const roadMat = matNames.find((n) => /road|asphalt/i.test(n)) ?? matNames[0];
    const grassMat = matNames.find((n) => /grass|terrain/i.test(n)) ?? matNames[matNames.length - 1];

    writeUtf8(
      files,
      'data/drs_zones.ini',
      core.serializeDrsZonesIni(
        core.parseDrsZonesIni('[ZONE_0]\nDETECTION=0.86\nSTART=0.92\nEND=0.08\n')
      )
    );
    writeUtf8(
      files,
      'data/sections.ini',
      core.serializeSectionsIni(
        core.parseSectionsIni('[SECTION_0]\nIN=0.0\nOUT=0.5\nTEXT=Sector 1\n\n[SECTION_1]\nIN=0.5\nOUT=1.0\nTEXT=Sector 2\n')
      )
    );
    writeUtf8(
      files,
      'data/cameras.ini',
      core.serializeCamerasIni(
        core.parseCamerasIni(
          '[HEADER]\nVERSION=3\nCAMERA_COUNT=1\nSET_NAME=TV1\n\n[CAMERA_0]\nNAME=Main\nPOSITION=12,6,0\nFORWARD=0,0,1\nUP=0,1,0\nMIN_FOV=20\nMAX_FOV=45\nIN_POINT=0.0\nOUT_POINT=1.0\n'
        )
      )
    );
    writeUtf8(
      files,
      'extension/ext_config.ini',
      core.serializeExtConfigIni(
        core.parseExtConfigIni(
          `[GRASS_FX]\nGRASS_MATERIALS=${grassMat}\nOCCLUDING_MATERIALS=${roadMat}\n\n[RAIN_FX]\nPUDDLES_MATERIALS=${roadMat}\n\n[LIGHT_SERIES_0]\nMATERIALS=${roadMat}\nCOLOR=1,0.95,0.85,10\n`
        )
      )
    );

    const zipBytes = core.packTrackZip(compiled.bundle);
    const rawZip = fixtures.inspectZip(zipBytes);
    for (const p of rawZip.paths) {
      assert.ok(p.startsWith(`${tid}/`), `CM ZIP path must start with ${tid}/: ${p}`);
      assert.equal(p.startsWith(`${tid}/${tid}/`), false, `Nested track/track/ detected: ${p}`);
    }

    const unpacked = core.unpackTrackZip(zipBytes);
    const uFiles = asFilesMap(unpacked);

    // 1. KN5 deep verification
    const kn5Bytes = uFiles.get(`${tid}.kn5`);
    const parsedKn5 = core.parseKn5(kn5Bytes);
    assert.equal(parsedKn5.ok, true, `Unpacked KN5 parseKn5 failed: ${parsedKn5.error}`);
    assert.equal(parsedKn5.bytesRead, kn5Bytes.byteLength);

    const deep = inspectKn5Deep(kn5Bytes);
    assert.equal(deep.version, 5);
    assert.equal(deep.exactEof, true);
    assert.equal(new Set(deep.nodeNames).size, deep.nodeNames.length, 'Unique KN5 node names required');
    assertAllBoundsValid(assert, deep.meshes);
    assertAllNormalsUnitAndFinite(assert, deep.meshes);

    const roadMeshes = deep.meshes.filter((m) => /^[1-9]ROAD/i.test(m.name));
    const visMeshes = deep.meshes.filter((m) => /^(VIS_ROAD|0ROAD)/i.test(m.name));
    const kerbMeshes = deep.meshes.filter((m) => /^[1-9]KERB/i.test(m.name));
    const terrainMeshes = deep.meshes.filter((m) => /^[1-9](GRASS|SAND|GRAVEL)/i.test(m.name));
    const pitMeshes = deep.meshes.filter((m) => /^[1-9]PIT/i.test(m.name));
    const wallMeshes = deep.meshes.filter((m) => /^[1-9]WALL/i.test(m.name));

    assert.ok(roadMeshes.length >= 1 && roadMeshes.every((m) => m.active === 1 && m.isRenderable === 0));
    assert.ok(visMeshes.length >= 1 && visMeshes.every((m) => m.active === 1 && m.isRenderable === 1));
    assert.ok(kerbMeshes.length >= 1);
    assert.ok(terrainMeshes.length >= 1);
    assert.ok(pitMeshes.length >= 1);
    assert.ok(wallMeshes.length >= 1);
    assert.equal(countStickyOpposingWallPairs(wallMeshes), 0, '1WALL must have zero sticky opposing faces');
    const medianRow = computeMedianLongitudinalRowSpacing(roadMeshes, frames);
    assert.ok(medianRow > 0.1 && medianRow <= 2.2, `1ROAD median row spacing=${medianRow.toFixed(3)}m`);

    const dummyByName = new Map(deep.dummies.map((d) => [d.name, d]));
    for (const req of ['AC_PIT_0', 'AC_START_0', 'AC_HOTLAP_START_0', 'AC_TIME_0_L', 'AC_TIME_0_R']) {
      assert.ok(dummyByName.get(req)?.active === 1, `Active ${req} required`);
    }
    const pitCount = deep.dummies.filter((d) => /^AC_PIT_\d+$/.test(d.name) && d.active === 1).length;

    // 2. Embedded DX9 mipmapped DDS textures
    assert.ok(deep.textures.length >= 2);
    for (const tex of deep.textures) {
      if (tex.type === 0) continue;
      const ddsInfo = fixtures.inspectDds(tex.data);
      assert.equal(ddsInfo.valid, true, `Embedded texture "${tex.name}" invalid DDS: ${ddsInfo.error}`);
      assert.equal(ddsInfo.isDx10, false, `Embedded texture "${tex.name}" must be DX9`);
      assert.ok(ddsInfo.mipCount > 1, `Embedded texture "${tex.name}" must have mipmaps`);
      const dec = core.decodeDds(tex.data);
      assert.ok(dec.width > 0 && dec.height > 0);
    }

    // 3. Binary AI splines
    for (const aiPath of ['ai/fast_lane.ai', 'ai/pit_lane.ai']) {
      const aiBytes = uFiles.get(aiPath);
      assert.ok(aiBytes instanceof Uint8Array, `${aiPath} missing`);
      assert.ok(core.parseAiSpline(aiBytes));
      const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
      assert.equal(aiBin.valid, true, `${aiPath} binary invalid: ${aiBin.error}`);
      assert.equal(aiBin.version, 7);
      assert.equal(aiBin.extraCountMatches, true);
      assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
      assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);
    }
    const fastBin = fixtures.inspectAiSplineBinary(uFiles.get('ai/fast_lane.ai'));
    const midX = (dummyByName.get('AC_TIME_0_L').transform[12] + dummyByName.get('AC_TIME_0_R').transform[12]) / 2;
    const midZ = (dummyByName.get('AC_TIME_0_L').transform[14] + dummyByName.get('AC_TIME_0_R').transform[14]) / 2;
    assert.ok(Math.hypot(fastBin.point0.x - midX, fastBin.point0.z - midZ) <= 2.5);

    // 4. Minimap, UI art & INIs
    const mapParams = readMapParams(core.parseMapIni(readUtf8(uFiles, 'data/map.ini')));
    const mapPng = fixtures.inspectPng(uFiles.get('map.png'));
    const outlinePng = fixtures.inspectPng(uFiles.get('ui/outline.png'));
    const previewPng = fixtures.inspectPng(uFiles.get('ui/preview.png'));
    assert.equal(mapPng.valid, true);
    assert.equal(outlinePng.valid, true);
    assert.equal(previewPng.valid, true);
    assert.equal(core.decodePng(uFiles.get('map.png')).width, mapParams.WIDTH);
    assert.equal(core.decodePng(uFiles.get('map.png')).height, mapParams.HEIGHT);
    assert.equal(mapPng.rgba[3], 0);
    assert.equal(outlinePng.rgba[3], 0);
    for (const f of frames) {
      const [x, , z] = vec3(f.position);
      const px = (x + mapParams.X_OFFSET) / mapParams.SCALE_FACTOR;
      const pz = (z + mapParams.Z_OFFSET) / mapParams.SCALE_FACTOR;
      assert.ok(px >= 0 && px <= mapParams.WIDTH && pz >= 0 && pz <= mapParams.HEIGHT);
    }

    const surfacesText = readUtf8(uFiles, 'data/surfaces.ini');
    assert.ok(core.parseSurfacesIni(surfacesText));
    assert.ok(surfacesText.search(/KEY\s*=\s*PIT/i) > surfacesText.search(/KEY\s*=\s*ROAD/i));
    const uiObj = core.parseUiTrackJson(readUtf8(uFiles, 'ui/ui_track.json'));
    assert.ok(Number(uiObj.pitboxes) <= pitCount && Number(uiObj.pitboxes) >= 1);
    assert.ok(core.parseDrsZonesIni(readUtf8(uFiles, 'data/drs_zones.ini')));
    assert.ok(core.parseSectionsIni(readUtf8(uFiles, 'data/sections.ini')));
    assert.ok(core.parseCamerasIni(readUtf8(uFiles, 'data/cameras.ini')));
    assert.ok(core.parseExtConfigIni(readUtf8(uFiles, 'extension/ext_config.ini')));

    // 5. Vanilla & CSP validation
    const vanillaRep = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(vanillaRep.valid, true, `Vanilla validation failed: ${JSON.stringify(vanillaRep.errors)}`);
    assert.equal(vanillaRep.errors.length, 0);

    const cspRep = core.validateTrackBundle(unpacked, { target: 'csp' });
    assert.equal(cspRep.valid, true, `CSP validation failed: ${JSON.stringify(cspRep.errors)}`);
    assert.equal(cspRep.errors.length, 0);

    // 6. GLB export
    const glbBytes = core.exportKn5ToGlb(parsedKn5.scene);
    const glb = fixtures.inspectGlb(glbBytes);
    assert.equal(glb.valid, true, `GLB export failed: ${glb.error}`);
    assert.equal(glb.version, 2);
    assert.equal(glb.exactLength, true);
    assert.equal(glb.aligned4, true);
    assert.equal(glb.hasBinChunk, true);
    assert.ok(glb.images.length >= 1);
    for (const img of glb.images) {
      assert.equal(img.isPng, true);
      assert.equal(img.pngValid, true);
      assert.equal(img.isDds, false);
    }
  },
});

// ============================================================================
// T4-02: Alpine Hillclimb Point-to-Point Stage Pipeline (Core)
// ============================================================================
defineTest({
  id: 'T4-02',
  tier: 4,
  features: [7, 8, 9, 12, 13, 14, 16, 18, 19],
  kind: 'core',
  title: 'Alpine Hillclimb Point-to-Point pipeline: switchbacks, AC_AB gates, non-looping AI & CM ZIP',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'sampleTrackSpline',
      'compileTrackProject',
      'parseKn5',
      'parseAiSpline',
      'parseMapIni',
      'parseUiTrackJson',
      'parseSurfacesIni',
      'decodePng',
      'validateTrackBundle',
      'packTrackZip',
      'unpackTrackZip',
    ]);

    const project = core.createStarterTemplate('alpine_hillclimb');
    const spline = getRoadSpline(project);
    const pts = getControlPoints(spline);
    assert.ok(Array.isArray(pts) && pts.length >= 4);

    // Append 2 uphill switchback control points along the template's exit tangent with fresh unique IDs
    const prev = pts[pts.length - 2];
    const last = pts[pts.length - 1];
    const [px0, , pz0] = getPointXYZ(prev);
    const [lx, ly, lz] = getPointXYZ(last);
    const rawFx = lx - px0;
    const rawFz = lz - pz0;
    const exitLen = Math.hypot(rawFx, rawFz);
    const fx = exitLen > 1e-6 ? rawFx / exitLen : 0;
    const fz = exitLen > 1e-6 ? rawFz / exitLen : 1;
    const rx = fz;
    const rz = -fx;
    const sw1 = structuredClone(last);
    if ('id' in sw1) sw1.id = `${sw1.id}_sw1`;
    setPointXYZ(sw1, lx + fx * 65 + rx * 45, ly + 14, lz + fz * 65 + rz * 45);
    const sw2 = structuredClone(last);
    if ('id' in sw2) sw2.id = `${sw2.id}_sw2`;
    setPointXYZ(sw2, lx + fx * 130 - rx * 35, ly + 28, lz + fz * 130 - rz * 35);
    pts.push(sw1, sw2);
    ensureRange(project, 'wall', { startT: 0.1, endT: 0.9, side: 'right', offset: 3.5, height: 1.0 });

    const frames = core.sampleTrackSpline(spline, 2.0);
    const compiled = core.compileTrackProject(project);
    const zipBytes = core.packTrackZip(compiled.bundle);
    const unpacked = core.unpackTrackZip(zipBytes);
    const uFiles = asFilesMap(unpacked);

    const kn5Bytes = uFiles.get(`${unpacked.trackId}.kn5`);
    const parsedKn5 = core.parseKn5(kn5Bytes);
    assert.equal(parsedKn5.ok, true);
    assert.equal(parsedKn5.bytesRead, kn5Bytes.byteLength);

    const deep = inspectKn5Deep(kn5Bytes);
    assert.equal(deep.exactEof, true);

    const dummyByName = new Map(deep.dummies.map((d) => [d.name, d]));
    for (const gate of ['AC_AB_START_L', 'AC_AB_START_R', 'AC_AB_FINISH_L', 'AC_AB_FINISH_R', 'AC_PIT_0']) {
      assert.ok(dummyByName.get(gate)?.active === 1, `Expected active ${gate} in hillclimb KN5`);
    }

    const roadMeshes = deep.meshes.filter((m) => /^[1-9]ROAD/i.test(m.name));
    const visMeshes = deep.meshes.filter((m) => /^(VIS_ROAD|0ROAD)/i.test(m.name));
    const wallMeshes = deep.meshes.filter((m) => /^[1-9]WALL/i.test(m.name));
    assert.ok(roadMeshes.length >= 1 && roadMeshes.every((m) => m.isRenderable === 0 && m.active === 1));
    assert.ok(visMeshes.length >= 1 && visMeshes.every((m) => m.isRenderable === 1 && m.active === 1));
    assert.ok(wallMeshes.length >= 1);
    assert.equal(countStickyOpposingWallPairs(wallMeshes), 0);

    let minY = Infinity;
    let maxY = -Infinity;
    for (const rm of roadMeshes) {
      for (let i = 1; i < rm.positions.length; i += 3) {
        if (rm.positions[i] < minY) minY = rm.positions[i];
        if (rm.positions[i] > maxY) maxY = rm.positions[i];
      }
    }
    assert.ok(maxY - minY > 20, `Hillclimb must have >20m vertical climb (got ${(maxY - minY).toFixed(1)}m)`);

    const aiBytes = uFiles.get('ai/fast_lane.ai');
    assert.ok(core.parseAiSpline(aiBytes));
    const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(aiBin.valid, true);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);

    const aiExtra = inspectAiSplineEndpointsAndCamber(aiBytes);
    const openDist = Math.hypot(aiExtra.lastPos[0] - aiExtra.firstPos[0], aiExtra.lastPos[2] - aiExtra.firstPos[2]);
    assert.ok(openDist > 100, `Point-to-Point AI must be non-looping (dist=${openDist.toFixed(1)}m)`);
    const startMidX = (dummyByName.get('AC_AB_START_L').transform[12] + dummyByName.get('AC_AB_START_R').transform[12]) / 2;
    const startMidZ = (dummyByName.get('AC_AB_START_L').transform[14] + dummyByName.get('AC_AB_START_R').transform[14]) / 2;
    assert.ok(Math.hypot(aiExtra.firstPos[0] - startMidX, aiExtra.firstPos[2] - startMidZ) <= 15);

    const uiText = readUtf8(uFiles, 'ui/ui_track.json');
    const uiObj = core.parseUiTrackJson(uiText);
    const runVal = String(uiObj.run ?? JSON.parse(uiText).run ?? '');
    assert.match(runVal, /point|a2b|hillclimb/i, `Expected point-to-point ui_track.json run, got "${runVal}"`);

    const mapParams = readMapParams(core.parseMapIni(readUtf8(uFiles, 'data/map.ini')));
    const mapDec = core.decodePng(uFiles.get('map.png'));
    assert.equal(mapParams.WIDTH, mapDec.width);
    assert.equal(mapParams.HEIGHT, mapDec.height);
    for (const f of frames) {
      const [x, , z] = vec3(f.position);
      const px = (x + mapParams.X_OFFSET) / mapParams.SCALE_FACTOR;
      const pz = (z + mapParams.Z_OFFSET) / mapParams.SCALE_FACTOR;
      assert.ok(px >= 0 && px <= mapParams.WIDTH && pz >= 0 && pz <= mapParams.HEIGHT);
    }

    assert.ok(core.parseSurfacesIni(readUtf8(uFiles, 'data/surfaces.ini')));
    const report = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(report.valid, true, `Hillclimb validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);
  },
});

// ============================================================================
// T4-03: Banked Oval Speedway High-Banking & Physics Density Pipeline (Core)
// ============================================================================
defineTest({
  id: 'T4-03',
  tier: 4,
  features: [6, 8, 12, 13, 14, 15, 16, 19],
  kind: 'core',
  timeoutMs: 60_000,
  title: 'Banked Oval Speedway pipeline: >=18 deg banking, dense 1ROAD <=2.2m, non-sticky 1WALL & AI camber',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'sampleTrackSpline',
      'compileTrackProject',
      'parseKn5',
      'parseAiSpline',
      'validateTrackBundle',
      'packTrackZip',
      'unpackTrackZip',
    ]);

    const cal = calibrateBankingUnits(core);
    const project = core.createStarterTemplate('banked_oval');
    const spline = getRoadSpline(project);
    const pts = getControlPoints(spline);

    // Ensure steep banking >= 20 degrees on turn control points while preserving existing banking sign
    const existingBankings = pts.map((pt) => getPointBankingDeg(pt, cal));
    const maxExistingAbsDeg = Math.max(0, ...existingBankings.map((v) => Math.abs(v)));
    for (let i = 0; i < pts.length; i++) {
      const curDeg = existingBankings[i];
      const isTurnNode = maxExistingAbsDeg > 0 ? Math.abs(curDeg) >= maxExistingAbsDeg * 0.5 : i % 2 === 1;
      if (isTurnNode) {
        const sign = curDeg < 0 ? -1 : 1;
        setPointBankingDeg(pts[i], sign * Math.max(Math.abs(curDeg), 20), cal);
      }
    }
    const pitCfg = getPitConfig(project);
    if (pitCfg && 'enabled' in pitCfg) pitCfg.enabled = true;
    ensureRange(project, 'wall', { startT: 0.0, endT: 1.0, side: 'right', offset: 2.0, height: 1.4 });

    const frames = core.sampleTrackSpline(spline, 2.0);
    let maxFrameBankRad = 0;
    for (const f of frames) {
      const b = Math.abs(Number(f.bankingRad ?? 0));
      if (b > maxFrameBankRad) maxFrameBankRad = b;
    }
    assert.ok(
      maxFrameBankRad >= (18 * Math.PI) / 180 - 0.02,
      `Banked oval max frame banking must be >= 18 deg; got ${((maxFrameBankRad * 180) / Math.PI).toFixed(2)} deg`
    );

    const compiled = core.compileTrackProject(project);
    const zipBytes = core.packTrackZip(compiled.bundle);
    const unpacked = core.unpackTrackZip(zipBytes);
    const uFiles = asFilesMap(unpacked);

    const kn5Bytes = uFiles.get(`${unpacked.trackId}.kn5`);
    const parsedKn5 = core.parseKn5(kn5Bytes);
    assert.equal(parsedKn5.ok, true);
    assert.equal(parsedKn5.bytesRead, kn5Bytes.byteLength);

    const deep = inspectKn5Deep(kn5Bytes);
    assert.equal(deep.exactEof, true);

    const roadMeshes = deep.meshes.filter((m) => /^[1-9]ROAD/i.test(m.name));
    const wallMeshes = deep.meshes.filter((m) => /^[1-9]WALL/i.test(m.name));
    const pitMeshes = deep.meshes.filter((m) => /^[1-9]PIT/i.test(m.name));

    assert.ok(roadMeshes.length >= 1 && roadMeshes.every((m) => m.active === 1 && m.isRenderable === 0));
    assert.ok(wallMeshes.length >= 1 && wallMeshes.every((m) => m.active === 1));
    assert.ok(pitMeshes.length >= 1 && pitMeshes.every((m) => m.active === 1));

    const medianRow = computeMedianLongitudinalRowSpacing(roadMeshes, frames);
    assert.ok(
      medianRow > 0.1 && medianRow <= 2.2,
      `Oval 1ROAD median longitudinal row spacing must be <= 2.2m; got ${medianRow.toFixed(3)}m`
    );
    assert.equal(countStickyOpposingWallPairs(wallMeshes), 0, 'Outer 1WALL must be non-sticky single-sided');
    assertAllBoundsValid(assert, deep.meshes);

    const aiBytes = uFiles.get('ai/fast_lane.ai');
    assert.ok(core.parseAiSpline(aiBytes));
    const aiBin = fixtures.inspectAiSplineBinary(aiBytes);
    assert.equal(aiBin.valid, true);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);

    const aiExtra = inspectAiSplineEndpointsAndCamber(aiBytes);
    assert.ok(
      aiExtra.maxAbsCamber >= 0.25,
      `Banked oval fast_lane.ai camber must reflect steep banking (>= 0.25 rad); got ${aiExtra.maxAbsCamber.toFixed(3)}`
    );

    const report = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(report.valid, true, `Banked oval validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);
  },
});

// ============================================================================
// T4-04: Multi-Layout Track Authoring (gp + short) (Core)
// ============================================================================
defineTest({
  id: 'T4-04',
  tier: 4,
  features: [1, 2, 3, 7, 12, 13],
  kind: 'core',
  title: 'Multi-layout track authoring (gp + short): untouched base KN5, layout overlays & CM ZIP validation',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'createStarterTemplate',
      'compileTrackProject',
      'compileOverlayKn5',
      'parseModelsIni',
      'parseKn5',
      'validateTrackBundle',
      'packTrackZip',
      'unpackTrackZip',
    ]);

    const compiled = core.compileTrackProject(core.createStarterTemplate('club_circuit'));
    const baseFiles = asFilesMap(compiled.bundle);
    const baseTrackId = compiled.bundle.trackId;
    const baseKn5Name = `${baseTrackId}.kn5`;
    const baseKn5Bytes = baseFiles.get(baseKn5Name);
    const baseSha = sha256Hex(baseKn5Bytes);

    const gpOvObjs = [
      { id: 'ov_gp_0', name: 'GP_CHICANE_MARKER', kind: 'dummy', position: [12, 0.5, 40], rotationDeg: [0, 0, 0] },
      { id: 'ov_gp_1', name: 'AC_POBJECT_GP_0', kind: 'dummy', position: [6, 0.5, 50], rotationDeg: [0, 0, 0] },
    ];
    const shortOvObjs = [
      { id: 'ov_short_0', name: 'SHORT_BARRIER_MARKER', kind: 'dummy', position: [-10, 0.5, 25], rotationDeg: [0, 0, 0] },
      { id: 'ov_short_1', name: 'AC_POBJECT_SHORT_0', kind: 'dummy', position: [-6, 0.5, 25], rotationDeg: [0, 0, 0] },
    ];
    const gpOv = core.compileOverlayKn5(gpOvObjs, baseTrackId, 'gp');
    const shortOv = core.compileOverlayKn5(shortOvObjs, baseTrackId, 'short');

    const gpFile = extractModelsIniFiles(gpOv.modelsIniText).find((f) => f !== baseKn5Name);
    const shortFile = extractModelsIniFiles(shortOv.modelsIniText).find((f) => f !== baseKn5Name);
    assert.ok(gpFile && shortFile && gpFile !== shortFile, 'Layout overlay filenames must exist and be distinct');

    const multiFiles = new Map();
    multiFiles.set(baseKn5Name, baseKn5Bytes);
    multiFiles.set(gpFile, gpOv.overlayKn5);
    multiFiles.set(shortFile, shortOv.overlayKn5);
    writeUtf8(multiFiles, 'models_gp.ini', gpOv.modelsIniText);
    writeUtf8(multiFiles, 'models_short.ini', shortOv.modelsIniText);

    for (const layout of ['gp', 'short']) {
      for (const [relPath, bytes] of baseFiles.entries()) {
        if (relPath === baseKn5Name || relPath === 'models.ini') continue;
        if (relPath.startsWith('ui/')) {
          multiFiles.set(`ui/${layout}/${relPath.slice(3)}`, bytes);
        } else {
          multiFiles.set(`${layout}/${relPath}`, bytes);
        }
      }
    }

    const zipBytes = core.packTrackZip({ trackId: baseTrackId, files: multiFiles });
    const rawZip = fixtures.inspectZip(zipBytes);
    for (const p of rawZip.paths) {
      assert.ok(p.startsWith(`${baseTrackId}/`));
      assert.equal(p.startsWith(`${baseTrackId}/${baseTrackId}/`), false);
    }

    const unpacked = core.unpackTrackZip(zipBytes);
    const uFiles = asFilesMap(unpacked);

    assert.equal(
      sha256Hex(uFiles.get(baseKn5Name)),
      baseSha,
      'Shared base KN5 must remain byte-for-byte identical across multi-layout round-trip'
    );
    assert.equal(uFiles.has('ui/ui_track.json'), false, 'Multi-layout track must not contain stray root ui/ui_track.json');

    for (const iniName of ['models_gp.ini', 'models_short.ini']) {
      const text = readUtf8(uFiles, iniName);
      assert.ok(core.parseModelsIni(text));
      for (const refFile of extractModelsIniFiles(text)) {
        assert.ok(uFiles.has(refFile), `${iniName} references missing file "${refFile}"`);
        const kBytes = uFiles.get(refFile);
        const res = core.parseKn5(kBytes);
        assert.equal(res.ok, true, `Referenced "${refFile}" failed parseKn5: ${res.error}`);
        assert.equal(res.bytesRead, kBytes.byteLength);
      }
    }

    for (const [label, ovFile, expectedObjs] of [
      ['gp', gpFile, gpOvObjs],
      ['short', shortFile, shortOvObjs],
    ]) {
      const ovBin = fixtures.inspectKn5Binary(uFiles.get(ovFile));
      assert.equal(ovBin.valid, true, `${label} unpacked overlay KN5 invalid: ${ovBin.error}`);
      assert.equal(ovBin.exactEof, true);
      for (const exp of expectedObjs) {
        const node = ovBin.nodes.find((n) => n.name === exp.name);
        assert.ok(node, `${label} overlay KN5 missing "${exp.name}"`);
        assert.equal(node.nodeClass, 1, `${label} overlay "${exp.name}" must be Dummy (nodeClass=1)`);
        assert.equal(node.active, 1, `${label} overlay "${exp.name}" must have active=1`);
      }
    }

    for (const layoutId of ['gp', 'short']) {
      const layoutReport = core.validateTrackBundle({ ...unpacked, layoutId }, { target: 'vanilla' });
      assert.equal(
        layoutReport.valid,
        true,
        `Explicit layout "${layoutId}" validation failed: ${JSON.stringify(layoutReport.errors)}`
      );
      assert.equal(layoutReport.errors.length, 0);
    }

    const report = core.validateTrackBundle(unpacked, { target: 'vanilla' });
    assert.equal(report.valid, true, `Multi-layout validation failed: ${JSON.stringify(report.errors)}`);
    assert.equal(report.errors.length, 0);
  },
});

// ============================================================================
// T4-05: Broken Legacy Mod Remediation Pipeline (Core)
// ============================================================================
defineTest({
  id: 'T4-05',
  tier: 4,
  features: [3, 8, 9, 12, 13],
  kind: 'core',
  timeoutMs: 60_000,
  title: 'Broken legacy mod remediation: KN5 v6 >65k verts/zero normal/dup names + config/AI defects -> clean vanilla ZIP',
  fn: async ({ assert, fixtures, core }) => {
    requireCoreExports(core, [
      'unpackTrackZip',
      'packTrackZip',
      'parseKn5',
      'sanitizeKn5Scene',
      'writeKn5',
      'validateTrackBundle',
      'applyValidationAutoFix',
      'parseSurfacesIni',
      'parseUiTrackJson',
      'parseAiSpline',
    ]);

    // Build explicit rootNode so >65k verts, zero normal, AND duplicate node names ALL coexist in one KN5 v6
    const legacyChildren = [
      {
        nodeClass: 2,
        name: '1ROAD',
        active: 1,
        castShadows: 0,
        isVisible: 0,
        isTransparent: 0,
        syntheticVertexCount: 70000,
        indices: [0, 1, 2, 1, 3, 2],
        materialId: 0,
        layer: 0,
        lodIn: 0,
        lodOut: 0,
        boundingSphereCenter: [0, 0, 175],
        boundingSphereRadius: 180,
        isRenderable: 0,
        children: [],
      },
      makeRingMeshNode('1ROAD_RING', 0, {
        centerX: -80,
        centerZ: 0,
        radius: 80,
        halfW: 6,
        segments: 240,
        y: 0,
        isVisible: 0,
        isRenderable: 0,
      }),
      makeStripMeshNode('VIS_ROAD', 0, { rows: 12, rowLen: 1.5, halfW: 6, y: 0.01, zeroNormal: true }),
      makeStripMeshNode('VIS_ROAD', 0, { rows: 4, rowLen: 1.5, halfW: 6, y: 0.01, zStart: 25 }),
      makeStripMeshNode('1GRASS', 1, { rows: 8, rowLen: 2.0, halfW: 8, xCenter: 14, y: -0.02 }),
      makeStripMeshNode('1PIT', 2, { rows: 20, rowLen: 2.0, halfW: 5, xCenter: -13, y: 0, zStart: -25 }),
      makeDummy('AC_PIT_0', [-13, 0.5, -20]),
      makeDummy('AC_PIT_1', [-13, 0.5, -12]),
      makeDummy('AC_PIT_2', [-13, 0.5, -4]),
      makeDummy('AC_PIT_3', [-13, 0.5, 4]),
      makeDummy('AC_START_0', [-2.2, 0.5, -6]),
      makeDummy('AC_START_1', [2.2, 0.5, -10]),
      makeDummy('AC_START_2', [-2.2, 0.5, -14]),
      makeDummy('AC_START_3', [2.2, 0.5, -18]),
      makeDummy('AC_HOTLAP_START_0', [0, 0.5, -24]),
      makeDummy('AC_TIME_0_L', [6, 0.5, 0]),
      makeDummy('AC_TIME_0_R', [-6, 0.5, 0]),
    ];

    const brokenKn5V6 = fixtures.buildKn5({
      version: 6,
      layout: 'circuit',
      rootNode: makeDummy('ROOT', [0, 0, 0], legacyChildren),
    });

    const brokenBundle = fixtures.buildValidTrackBundle({
      trackId: 'legacy_mod',
      kn5Version: 6,
      pitboxes: 4,
    });
    const bFiles = asFilesMap(brokenBundle);
    bFiles.set('legacy_mod.kn5', brokenKn5V6);

    // Inject PIT before ROAD + BLACK_FLAG_TIME=0 + WAV_PITCH=extended-0
    const brokenSurfaces = [
      '[SURFACE_0]',
      'KEY=PIT',
      'FRICTION=0.96',
      'DAMPING=0',
      'WAV=',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0',
      'IS_VALID_TRACK=1',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0',
      'SIN_LENGTH=0',
      'IS_PITLANE=1',
      'VIBRATION_GAIN=0',
      'VIBRATION_LENGTH=0',
      '',
      '[SURFACE_1]',
      'KEY=ROAD',
      'FRICTION=0.98',
      'DAMPING=0',
      'WAV=road.wav',
      'WAV_PITCH=extended-0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0',
      'IS_VALID_TRACK=1',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0',
      'SIN_LENGTH=0',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0',
      'VIBRATION_LENGTH=0',
      '',
      '[SURFACE_2]',
      'KEY=GRASS',
      'FRICTION=0.6',
      'DAMPING=0.1',
      'WAV=grass.wav',
      'WAV_PITCH=0',
      'FF_EFFECT=0',
      'DIRT_ADDITIVE=0.5',
      'IS_VALID_TRACK=0',
      'BLACK_FLAG_TIME=0',
      'SIN_HEIGHT=0.02',
      'SIN_LENGTH=0.5',
      'IS_PITLANE=0',
      'VIBRATION_GAIN=0.2',
      'VIBRATION_LENGTH=0.5',
      '',
    ].join('\n');
    writeUtf8(bFiles, 'data/surfaces.ini', brokenSurfaces);

    // Inject pitboxes mismatch
    const uiObj = JSON.parse(readUtf8(bFiles, 'ui/ui_track.json'));
    uiObj.pitboxes = '24';
    writeUtf8(bFiles, 'ui/ui_track.json', JSON.stringify(uiObj, null, 2));

    // Inject narrow AI borders
    bFiles.set(
      'ai/fast_lane.ai',
      fixtures.buildAiSpline({
        version: 7,
        pointCount: 320,
        radiusMeters: 80,
        closed: true,
        sideLeft: 0.5,
        sideRight: 0.8,
      })
    );

    const legacyZip = fixtures.buildValidTrackZip({ bundle: brokenBundle });

    // Step 1: Unpack and confirm multiple errors detected
    const bundle = core.unpackTrackZip(legacyZip);
    const initialReport = core.validateTrackBundle(bundle, { target: 'vanilla' });
    assert.equal(initialReport.valid, false, 'Broken legacy mod must fail validation');
    assert.ok(
      initialReport.errors.length >= 4,
      `Expected >= 4 validation errors on broken legacy mod, got ${initialReport.errors.length}`
    );

    // Step 2: Remediate KN5 v6 -> sanitizeKn5Scene -> writeKn5 (v5)
    const files = asFilesMap(bundle);
    const parsedV6 = core.parseKn5(files.get('legacy_mod.kn5'));
    assert.equal(parsedV6.ok, true, `KN5 v6 parseKn5 failed: ${parsedV6.error}`);

    const sanitized = core.sanitizeKn5Scene(parsedV6.scene);
    assert.ok(Array.isArray(sanitized.warnings) && sanitized.warnings.length > 0, 'sanitizeKn5Scene must report warnings for fixed defects');

    const repairedKn5 = core.writeKn5(sanitized.scene);
    const deepRepaired = inspectKn5Deep(repairedKn5);
    assert.equal(deepRepaired.version, 5, 'Repaired KN5 must be v5');
    assert.equal(deepRepaired.exactEof, true);
    assert.equal(
      new Set(deepRepaired.nodeNames).size,
      deepRepaired.nodeNames.length,
      'Duplicate node names must be deduplicated'
    );
    assertAllBoundsValid(assert, deepRepaired.meshes);
    assertAllNormalsUnitAndFinite(assert, deepRepaired.meshes);
    files.set('legacy_mod.kn5', repairedKn5);

    // Step 3: Auto-fix remaining config/AI defects
    const { bundle: fixedBundle, report: afterFix } = applyAllAutoFixes(core, bundle, { target: 'vanilla' });
    assert.equal(afterFix.valid, true, `Remediated legacy mod must validate clean: ${JSON.stringify(afterFix.errors)}`);
    assert.equal(afterFix.errors.length, 0);

    // Step 4: Pack -> unpack -> full final verification
    const cleanZip = core.packTrackZip(fixedBundle);
    const rawZip = fixtures.inspectZip(cleanZip);
    for (const p of rawZip.paths) {
      assert.ok(p.startsWith('legacy_mod/'));
      assert.equal(p.startsWith('legacy_mod/legacy_mod/'), false);
    }

    const finalBundle = core.unpackTrackZip(cleanZip);
    const finalReport = core.validateTrackBundle(finalBundle, { target: 'vanilla' });
    assert.equal(finalReport.valid, true, `Final unpacked mod must validate clean: ${JSON.stringify(finalReport.errors)}`);
    assert.equal(finalReport.errors.length, 0);

    const fFiles = asFilesMap(finalBundle);
    const finalKn5 = fFiles.get('legacy_mod.kn5');
    assert.equal(core.parseKn5(finalKn5).ok, true);
    const finalDeep = inspectKn5Deep(finalKn5);
    assert.equal(finalDeep.version, 5);
    assert.equal(finalDeep.exactEof, true);
    assertAllBoundsValid(assert, finalDeep.meshes);
    assertAllNormalsUnitAndFinite(assert, finalDeep.meshes);

    const finalSurfaces = readUtf8(fFiles, 'data/surfaces.ini');
    assert.ok(core.parseSurfacesIni(finalSurfaces));
    assert.equal(/extended-0/i.test(finalSurfaces), false);
    assert.ok(finalSurfaces.search(/KEY\s*=\s*PIT/i) > finalSurfaces.search(/KEY\s*=\s*ROAD/i));

    const finalUi = core.parseUiTrackJson(readUtf8(fFiles, 'ui/ui_track.json'));
    assert.ok(Number(finalUi.pitboxes) <= 4 && Number(finalUi.pitboxes) >= 1);

    const finalAi = fFiles.get('ai/fast_lane.ai');
    assert.ok(core.parseAiSpline(finalAi));
    const aiBin = fixtures.inspectAiSplineBinary(finalAi);
    assert.equal(aiBin.valid, true);
    assert.ok(aiBin.minSideLeft >= AC_LIMITS.MIN_AI_BORDER_M);
    assert.ok(aiBin.minSideRight >= AC_LIMITS.MIN_AI_BORDER_M);
  },
});
