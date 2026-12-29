import type {
  Kn5DummyNode,
  Kn5MeshNode,
  Kn5Node,
  Kn5Scene,
  Kn5SkinnedMeshNode,
  ModelEntry,
  TrackBundle,
  Vec3,
} from '../types/index.js';
import { findBundleFileCaseInsensitive, getBundleTextFile, resolveLayoutPaths } from '../bundle/track-bundle.js';
import { parseModelsIni } from '../configs/models-ini.js';

const DEG_TO_RAD = Math.PI / 180;

export function identityMat4(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

/**
 * Composes an AC `models.ini` `[MODEL_n]` entry (`SCALE` × `ROTATION` × `POSITION`)
 * into a DirectX row-vector 4x4 world matrix.
 * Default `[0,0,0]` position/rotation and `[1,1,1]` scale yields exact identity.
 */
export function buildModelEntryMatrix(entry: ModelEntry): Float32Array {
  const px = entry.position?.[0] ?? 0;
  const py = entry.position?.[1] ?? 0;
  const pz = entry.position?.[2] ?? 0;
  const rxDeg = entry.rotation?.[0] ?? 0;
  const ryDeg = entry.rotation?.[1] ?? 0;
  const rzDeg = entry.rotation?.[2] ?? 0;
  const sx = entry.scale?.[0] ?? 1;
  const sy = entry.scale?.[1] ?? 1;
  const sz = entry.scale?.[2] ?? 1;

  if (
    px === 0 &&
    py === 0 &&
    pz === 0 &&
    rxDeg === 0 &&
    ryDeg === 0 &&
    rzDeg === 0 &&
    sx === 1 &&
    sy === 1 &&
    sz === 1
  ) {
    return identityMat4();
  }

  const rx = (Number.isFinite(rxDeg) ? rxDeg : 0) * DEG_TO_RAD;
  const ry = (Number.isFinite(ryDeg) ? ryDeg : 0) * DEG_TO_RAD;
  const rz = (Number.isFinite(rzDeg) ? rzDeg : 0) * DEG_TO_RAD;

  const cx = Math.cos(rx);
  const sinX = Math.sin(rx);
  const cy = Math.cos(ry);
  const sinY = Math.sin(ry);
  const cz = Math.cos(rz);
  const sinZ = Math.sin(rz);

  const rotateVec = (v: Vec3): Vec3 => {
    const x1 = v[0] * cz - v[1] * sinZ;
    const y1 = v[0] * sinZ + v[1] * cz;
    const z1 = v[2];
    const x2 = x1;
    const y2 = y1 * cx - z1 * sinX;
    const z2 = y1 * sinX + z1 * cx;
    return [x2 * cy + z2 * sinY, y2, -x2 * sinY + z2 * cy];
  };

  const r0 = rotateVec([1, 0, 0]);
  const r1 = rotateVec([0, 1, 0]);
  const r2 = rotateVec([0, 0, 1]);

  return new Float32Array([
    r0[0] * sx, r0[1] * sx, r0[2] * sx, 0,
    r1[0] * sy, r1[1] * sy, r1[2] * sy, 0,
    r2[0] * sz, r2[1] * sz, r2[2] * sz, 0,
    px, py, pz, 1,
  ]);
}

/**
 * DirectX row-vector matrix multiplication: out = local * parent.
 * (Equivalent to column-vector parent * local in Three.js.)
 */
export function multiplyKn5Mat4(local: Float32Array, parent: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    const r0 = local[r * 4]!;
    const r1 = local[r * 4 + 1]!;
    const r2 = local[r * 4 + 2]!;
    const r3 = local[r * 4 + 3]!;
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        r0 * parent[c]! +
        r1 * parent[4 + c]! +
        r2 * parent[8 + c]! +
        r3 * parent[12 + c]!;
    }
  }
  return out;
}

export function transformPointMat4(x: number, y: number, z: number, m: Float32Array): Vec3 {
  return [
    x * m[0]! + y * m[4]! + z * m[8]! + m[12]!,
    x * m[1]! + y * m[5]! + z * m[9]! + m[13]!,
    x * m[2]! + y * m[6]! + z * m[10]! + m[14]!,
  ];
}

export interface TraversedNode {
  node: Kn5Node;
  worldMatrix: Float32Array;
  effectiveActive: boolean;
  isRoot: boolean;
}

export function traverseSceneNodes(
  scene: Kn5Scene,
  rootWorldMatrix?: Float32Array
): TraversedNode[] {
  const out: TraversedNode[] = [];
  const visit = (node: Kn5Node, parentWorld: Float32Array, parentActive: boolean, isRoot: boolean): void => {
    const worldMatrix =
      node.nodeClass === 1
        ? multiplyKn5Mat4(node.transform, parentWorld)
        : parentWorld;
    const effectiveActive = parentActive && node.active;
    out.push({ node, worldMatrix, effectiveActive, isRoot });
    for (const child of node.children) {
      visit(child, worldMatrix, effectiveActive, false);
    }
  };
  visit(scene.root, rootWorldMatrix ?? identityMat4(), true, true);
  return out;
}

export interface ActiveKn5Entry {
  path: string;
  modelMatrix: Float32Array;
  entry?: ModelEntry;
}

export function resolveActiveKn5Paths(bundle: TrackBundle): {
  paths: string[];
  entries: ActiveKn5Entry[];
  modelsIniPresent: boolean;
  modelsIniPath: string;
} {
  const layout = resolveLayoutPaths(bundle);
  const modelsText = getBundleTextFile(bundle, layout.modelsIniPath);
  if (modelsText !== undefined) {
    const cfg = parseModelsIni(modelsText);
    const entries: ActiveKn5Entry[] = [];
    for (const m of cfg.models) {
      if (m.file.trim().length === 0) continue;
      entries.push({
        path: m.file,
        modelMatrix: buildModelEntryMatrix(m),
        entry: m,
      });
    }
    return {
      paths: entries.map((e) => e.path),
      entries,
      modelsIniPresent: true,
      modelsIniPath: layout.modelsIniPath,
    };
  }

  const defaultKn5 = `${bundle.trackId}.kn5`;
  const foundDefault = findBundleFileCaseInsensitive(bundle, defaultKn5);
  if (foundDefault) {
    return {
      paths: [foundDefault.actualPath],
      entries: [{ path: foundDefault.actualPath, modelMatrix: identityMat4() }],
      modelsIniPresent: false,
      modelsIniPath: layout.modelsIniPath,
    };
  }

  const rootKn5s = Array.from(bundle.files.keys()).filter(
    (k) => !k.includes('/') && k.toLowerCase().endsWith('.kn5')
  );
  return {
    paths: rootKn5s,
    entries: rootKn5s.map((p) => ({ path: p, modelMatrix: identityMat4() })),
    modelsIniPresent: false,
    modelsIniPath: layout.modelsIniPath,
  };
}

/**
 * Detects pure multi-layout bundles when `bundle.layoutId` is omitted:
 * returns sorted layout IDs discovered from `models_<layout>.ini` if and only if
 * no root `models.ini` and no root `data/*` files exist.
 */
export function discoverPureMultiLayouts(bundle: TrackBundle): string[] {
  if (bundle.layoutId !== undefined) {
    return [];
  }
  const keys = Array.from(bundle.files.keys());
  const hasRootModels = keys.some((k) => k.toLowerCase() === 'models.ini');
  const hasRootData = keys.some((k) => k.toLowerCase().startsWith('data/'));
  if (hasRootModels || hasRootData) {
    return [];
  }
  const discovered = new Set<string>();
  for (const k of keys) {
    const match = /^models_([^/]+)\.ini$/i.exec(k);
    if (match && match[1]) {
      discovered.add(match[1]);
    }
  }
  return Array.from(discovered).sort();
}

export function buildPhysicsSurfaceKeyPattern(extraKeys: readonly string[]): string {
  const base = ['ROAD', 'KERB', 'GRASS', 'SAND', 'PIT', 'WALL'];
  const all = new Set<string>(base);
  for (const k of extraKeys) {
    const clean = k.trim().toUpperCase();
    if (clean.length > 0) {
      all.add(clean);
    }
  }
  return Array.from(all)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
}

export function detectWallCoincidentOppositeTriangles(mesh: Kn5MeshNode | Kn5SkinnedMeshNode): {
  hasOppositePairs: boolean;
  oppositeTriangleIndices: Set<number>;
} {
  // Quantize vertex positions to 1mm grid to find coincident vertices across seam/duplicated verts
  const qKey = (vIdx: number): string => {
    const x = Math.round(mesh.positions[vIdx * 3]! * 1000);
    const y = Math.round(mesh.positions[vIdx * 3 + 1]! * 1000);
    const z = Math.round(mesh.positions[vIdx * 3 + 2]! * 1000);
    return `${x},${y},${z}`;
  };

  // Maps sorted canonical vertex-key triple -> list of { triIndex, cyclicDir }
  // cyclicDir is +1 for (a,b,c) matching ascending cyclic order, -1 for reversed
  const seen = new Map<string, { triIndex: number; dir: number }[]>();
  const oppositeTriangleIndices = new Set<number>();

  const triCount = Math.floor(mesh.indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = mesh.indices[t * 3]!;
    const i1 = mesh.indices[t * 3 + 1]!;
    const i2 = mesh.indices[t * 3 + 2]!;
    if (i0 >= mesh.vertexCount || i1 >= mesh.vertexCount || i2 >= mesh.vertexCount) continue;

    const k0 = qKey(i0);
    const k1 = qKey(i1);
    const k2 = qKey(i2);
    if (k0 === k1 || k1 === k2 || k0 === k2) continue;

    const sorted = [k0, k1, k2].sort();
    const tripleKey = `${sorted[0]}|${sorted[1]}|${sorted[2]}`;

    // Determine cyclic parity relative to [sorted[0], sorted[1], sorted[2]]
    const s0 = sorted[0]!;
    const s1 = sorted[1]!;
    const s2 = sorted[2]!;
    const isForward =
      (k0 === s0 && k1 === s1 && k2 === s2) ||
      (k0 === s1 && k1 === s2 && k2 === s0) ||
      (k0 === s2 && k1 === s0 && k2 === s1);
    const dir = isForward ? 1 : -1;

    const prev = seen.get(tripleKey);
    if (prev) {
      if (prev.some((entry) => entry.dir === -dir)) {
        oppositeTriangleIndices.add(t);
      }
      prev.push({ triIndex: t, dir });
    } else {
      seen.set(tripleKey, [{ triIndex: t, dir }]);
    }
  }

  return {
    hasOppositePairs: oppositeTriangleIndices.size > 0,
    oppositeTriangleIndices,
  };
}

export function isDummyNode(node: Kn5Node): node is Kn5DummyNode {
  return node.nodeClass === 1;
}

export function isMeshLikeNode(node: Kn5Node): node is Kn5MeshNode | Kn5SkinnedMeshNode {
  return node.nodeClass === 2 || node.nodeClass === 3;
}
