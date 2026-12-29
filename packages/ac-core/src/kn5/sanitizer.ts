import {
  KN5_MAX_BOUNDING_SPHERE_RADIUS,
  KN5_MAX_VERTICES,
  type Kn5DummyNode,
  type Kn5MeshNode,
  type Kn5Node,
  type Kn5SanitizeResult,
  type Kn5Scene,
  type Kn5SkinnedMeshNode,
  type Kn5WriteOptions,
  type Vec3,
} from '../types/index.js';

export function computeBoundingSphere(positions: Float32Array): { center: Vec3; radius: number } {
  const vertexCount = Math.floor(positions.length / 3);
  if (vertexCount === 0) {
    return { center: [0, 0, 0], radius: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasFinite = false;

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    hasFinite = true;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  if (!hasFinite) {
    return { center: [0, 0, 0], radius: 0 };
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;

  let maxDistSq = 0;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    const dx = x - cx;
    const dy = y - cy;
    const dz = z - cz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
    }
  }

  return {
    center: [cx, cy, cz],
    radius: Math.sqrt(maxDistSq),
  };
}

function allocateUniqueName(desired: string, usedNames: Set<string>, warnings: string[]): string {
  const base = desired.trim().length > 0 ? desired : 'NODE';
  if (!usedNames.has(base)) {
    usedNames.add(base);
    if (base !== desired) {
      warnings.push(`Renamed empty node name to "${base}"`);
    }
    return base;
  }
  let suffix = 1;
  while (usedNames.has(`${base}_${suffix}`)) {
    suffix++;
  }
  const unique = `${base}_${suffix}`;
  usedNames.add(unique);
  warnings.push(`Deduplicated KN5 node name "${desired}" -> "${unique}"`);
  return unique;
}

function repairMeshGeometry<T extends Kn5MeshNode | Kn5SkinnedMeshNode>(
  mesh: T,
  warnings: string[]
): {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  tangents: Float32Array;
  indices: Uint32Array;
  weights?: Float32Array;
  boneIndices?: Float32Array;
} {
  const vCount = mesh.vertexCount;
  const positions = new Float32Array(mesh.positions);
  const normals = new Float32Array(mesh.normals);
  const uvs = new Float32Array(mesh.uvs);
  const tangents = new Float32Array(mesh.tangents);

  // Strip degenerate / out-of-range triangles
  const triCount = Math.floor(mesh.indices.length / 3);
  const keptIndices: number[] = [];
  let strippedTris = 0;

  // Accumulate area-weighted face normals for repairing degenerate vertex normals
  const accumNormals = new Float32Array(vCount * 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = mesh.indices[t * 3]!;
    const i1 = mesh.indices[t * 3 + 1]!;
    const i2 = mesh.indices[t * 3 + 2]!;

    if (i0 >= vCount || i1 >= vCount || i2 >= vCount || i0 === i1 || i1 === i2 || i0 === i2) {
      strippedTris++;
      continue;
    }

    const x0 = positions[i0 * 3]!;
    const y0 = positions[i0 * 3 + 1]!;
    const z0 = positions[i0 * 3 + 2]!;
    const x1 = positions[i1 * 3]!;
    const y1 = positions[i1 * 3 + 1]!;
    const z1 = positions[i1 * 3 + 2]!;
    const x2 = positions[i2 * 3]!;
    const y2 = positions[i2 * 3 + 1]!;
    const z2 = positions[i2 * 3 + 2]!;

    if (
      !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
      !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
      !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)
    ) {
      strippedTris++;
      continue;
    }

    const e1x = x1 - x0;
    const e1y = y1 - y0;
    const e1z = z1 - z0;
    const e2x = x2 - x0;
    const e2y = y2 - y0;
    const e2z = z2 - z0;

    // CCW face normal = (p1 - p0) x (p2 - p0)
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const crossLen = Math.hypot(cx, cy, cz);

    if (crossLen < 1e-12) {
      strippedTris++;
      continue;
    }

    keptIndices.push(i0, i1, i2);

    accumNormals[i0 * 3]! += cx;
    accumNormals[i0 * 3 + 1]! += cy;
    accumNormals[i0 * 3 + 2]! += cz;
    accumNormals[i1 * 3]! += cx;
    accumNormals[i1 * 3 + 1]! += cy;
    accumNormals[i1 * 3 + 2]! += cz;
    accumNormals[i2 * 3]! += cx;
    accumNormals[i2 * 3 + 1]! += cy;
    accumNormals[i2 * 3 + 2]! += cz;
  }

  if (strippedTris > 0) {
    warnings.push(`Stripped ${strippedTris} degenerate triangle(s) from mesh "${mesh.name}"`);
  }

  // Sanitize any remaining unreferenced non-finite vertex positions / UVs to 0
  let repairedPositions = 0;
  for (let i = 0; i < vCount * 3; i++) {
    if (!Number.isFinite(positions[i]!)) {
      positions[i] = 0;
      repairedPositions++;
    }
  }
  for (let i = 0; i < vCount * 2; i++) {
    if (!Number.isFinite(uvs[i]!)) {
      uvs[i] = 0;
    }
  }
  if (repairedPositions > 0) {
    warnings.push(`Repaired ${repairedPositions} non-finite vertex position component(s) on mesh "${mesh.name}"`);
  }

  // Repair zero-length / non-finite normals and tangents
  let repairedNormals = 0;
  let repairedTangents = 0;
  for (let v = 0; v < vCount; v++) {
    const p = v * 3;
    let nx = normals[p]!;
    let ny = normals[p + 1]!;
    let nz = normals[p + 2]!;
    let nLen = Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)
      ? Math.hypot(nx, ny, nz)
      : 0;

    if (nLen < 1e-6) {
      const anx = accumNormals[p]!;
      const any = accumNormals[p + 1]!;
      const anz = accumNormals[p + 2]!;
      const aLen = Math.hypot(anx, any, anz);
      if (aLen >= 1e-6) {
        nx = anx / aLen;
        ny = any / aLen;
        nz = anz / aLen;
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }
      repairedNormals++;
    } else {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    }
    normals[p] = nx;
    normals[p + 1] = ny;
    normals[p + 2] = nz;

    let tx = tangents[p]!;
    let ty = tangents[p + 1]!;
    let tz = tangents[p + 2]!;
    const tLen = Number.isFinite(tx) && Number.isFinite(ty) && Number.isFinite(tz)
      ? Math.hypot(tx, ty, tz)
      : 0;

    if (tLen < 1e-6) {
      // Construct orthonormal tangent perpendicular to normal
      const rx = Math.abs(nx) < 0.9 ? 1 : 0;
      const ry = 0;
      const rz = Math.abs(nx) < 0.9 ? 0 : 1;
      const cx = ny * rz - nz * ry;
      const cy = nz * rx - nx * rz;
      const cz = nx * ry - ny * rx;
      const cLen = Math.hypot(cx, cy, cz);
      if (cLen >= 1e-6) {
        tx = cx / cLen;
        ty = cy / cLen;
        tz = cz / cLen;
      } else {
        tx = 1;
        ty = 0;
        tz = 0;
      }
      repairedTangents++;
    } else {
      tx /= tLen;
      ty /= tLen;
      tz /= tLen;
    }
    tangents[p] = tx;
    tangents[p + 1] = ty;
    tangents[p + 2] = tz;
  }

  if (repairedNormals > 0) {
    warnings.push(`Repaired ${repairedNormals} zero/non-finite normal(s) on mesh "${mesh.name}"`);
  }
  if (repairedTangents > 0) {
    warnings.push(`Repaired ${repairedTangents} zero/non-finite tangent(s) on mesh "${mesh.name}"`);
  }

  const result: {
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    tangents: Float32Array;
    indices: Uint32Array;
    weights?: Float32Array;
    boneIndices?: Float32Array;
  } = {
    positions,
    normals,
    uvs,
    tangents,
    indices: Uint32Array.from(keptIndices),
  };

  if (mesh.nodeClass === 3) {
    result.weights = new Float32Array(mesh.weights);
    result.boneIndices = new Float32Array(mesh.boneIndices);
  }

  return result;
}

function splitMeshNode(
  mesh: Kn5MeshNode | Kn5SkinnedMeshNode,
  repaired: ReturnType<typeof repairMeshGeometry>,
  sanitizedChildren: Kn5Node[],
  maxVerts: number,
  recomputeBounds: boolean,
  usedNames: Set<string>,
  warnings: string[]
): (Kn5MeshNode | Kn5SkinnedMeshNode)[] {
  const needsSplit = mesh.vertexCount > maxVerts;

  if (!needsSplit) {
    const name = allocateUniqueName(mesh.name, usedNames, warnings);
    const indicesU16 = new Uint16Array(repaired.indices.length);
    for (let i = 0; i < repaired.indices.length; i++) {
      indicesU16[i] = repaired.indices[i]!;
    }
    const sphere = recomputeBounds
      ? computeBoundingSphere(repaired.positions)
      : { center: [...mesh.boundingSphereCenter] as Vec3, radius: mesh.boundingSphereRadius };

    if (mesh.isRenderable && mesh.isVisible && sphere.radius > KN5_MAX_BOUNDING_SPHERE_RADIUS) {
      warnings.push(
        `Renderable mesh "${name}" bounding sphere radius (${sphere.radius.toFixed(1)} m) exceeds ${KN5_MAX_BOUNDING_SPHERE_RADIUS} m AC frustum limit`
      );
    }

    if (mesh.nodeClass === 3) {
      const out: Kn5SkinnedMeshNode = {
        nodeClass: 3,
        name,
        active: mesh.active,
        castShadows: mesh.castShadows,
        isVisible: mesh.isVisible,
        isTransparent: mesh.isTransparent,
        bones: mesh.bones.map((b) => ({ name: b.name, transform: new Float32Array(b.transform) })),
        vertexCount: mesh.vertexCount,
        positions: repaired.positions,
        normals: repaired.normals,
        uvs: repaired.uvs,
        tangents: repaired.tangents,
        weights: repaired.weights!,
        boneIndices: repaired.boneIndices!,
        indices: indicesU16,
        materialId: mesh.materialId,
        layer: mesh.layer,
        lodIn: mesh.lodIn,
        lodOut: mesh.lodOut,
        ...(mesh.skinnedExtraBytes ? { skinnedExtraBytes: new Uint8Array(mesh.skinnedExtraBytes) } : {}),
        boundingSphereCenter: sphere.center,
        boundingSphereRadius: sphere.radius,
        isRenderable: mesh.isRenderable,
        children: sanitizedChildren,
      };
      return [out];
    }

    const out: Kn5MeshNode = {
      nodeClass: 2,
      name,
      active: mesh.active,
      castShadows: mesh.castShadows,
      isVisible: mesh.isVisible,
      isTransparent: mesh.isTransparent,
      vertexCount: mesh.vertexCount,
      positions: repaired.positions,
      normals: repaired.normals,
      uvs: repaired.uvs,
      tangents: repaired.tangents,
      indices: indicesU16,
      materialId: mesh.materialId,
      layer: mesh.layer,
      lodIn: mesh.lodIn,
      lodOut: mesh.lodOut,
      boundingSphereCenter: sphere.center,
      boundingSphereRadius: sphere.radius,
      isRenderable: mesh.isRenderable,
      children: sanitizedChildren,
    };
    return [out];
  }

  // Auto-split triangles into chunks each with <= maxVerts vertices
  const parts: (Kn5MeshNode | Kn5SkinnedMeshNode)[] = [];
  const triCount = Math.floor(repaired.indices.length / 3);

  let oldToNew = new Map<number, number>();
  let chunkOldVerts: number[] = [];
  let chunkIndices: number[] = [];

  const flushChunk = (): void => {
    const partIndex = parts.length;
    const partName = allocateUniqueName(`${mesh.name}_part${partIndex}`, usedNames, warnings);
    const vCount = chunkOldVerts.length;
    const pos = new Float32Array(vCount * 3);
    const norm = new Float32Array(vCount * 3);
    const uv = new Float32Array(vCount * 2);
    const tan = new Float32Array(vCount * 3);
    const wgt = mesh.nodeClass === 3 ? new Float32Array(vCount * 4) : undefined;
    const bIdx = mesh.nodeClass === 3 ? new Float32Array(vCount * 4) : undefined;

    for (let nv = 0; nv < vCount; nv++) {
      const ov = chunkOldVerts[nv]!;
      pos[nv * 3] = repaired.positions[ov * 3]!;
      pos[nv * 3 + 1] = repaired.positions[ov * 3 + 1]!;
      pos[nv * 3 + 2] = repaired.positions[ov * 3 + 2]!;
      norm[nv * 3] = repaired.normals[ov * 3]!;
      norm[nv * 3 + 1] = repaired.normals[ov * 3 + 1]!;
      norm[nv * 3 + 2] = repaired.normals[ov * 3 + 2]!;
      uv[nv * 2] = repaired.uvs[ov * 2]!;
      uv[nv * 2 + 1] = repaired.uvs[ov * 2 + 1]!;
      tan[nv * 3] = repaired.tangents[ov * 3]!;
      tan[nv * 3 + 1] = repaired.tangents[ov * 3 + 1]!;
      tan[nv * 3 + 2] = repaired.tangents[ov * 3 + 2]!;

      if (wgt && bIdx && repaired.weights && repaired.boneIndices) {
        wgt[nv * 4] = repaired.weights[ov * 4]!;
        wgt[nv * 4 + 1] = repaired.weights[ov * 4 + 1]!;
        wgt[nv * 4 + 2] = repaired.weights[ov * 4 + 2]!;
        wgt[nv * 4 + 3] = repaired.weights[ov * 4 + 3]!;
        bIdx[nv * 4] = repaired.boneIndices[ov * 4]!;
        bIdx[nv * 4 + 1] = repaired.boneIndices[ov * 4 + 1]!;
        bIdx[nv * 4 + 2] = repaired.boneIndices[ov * 4 + 2]!;
        bIdx[nv * 4 + 3] = repaired.boneIndices[ov * 4 + 3]!;
      }
    }

    const indicesU16 = Uint16Array.from(chunkIndices);
    const sphere = computeBoundingSphere(pos);

    if (mesh.isRenderable && mesh.isVisible && sphere.radius > KN5_MAX_BOUNDING_SPHERE_RADIUS) {
      warnings.push(
        `Renderable mesh "${partName}" bounding sphere radius (${sphere.radius.toFixed(1)} m) exceeds ${KN5_MAX_BOUNDING_SPHERE_RADIUS} m AC frustum limit`
      );
    }

    if (mesh.nodeClass === 3) {
      const part: Kn5SkinnedMeshNode = {
        nodeClass: 3,
        name: partName,
        active: mesh.active,
        castShadows: mesh.castShadows,
        isVisible: mesh.isVisible,
        isTransparent: mesh.isTransparent,
        bones: mesh.bones.map((b) => ({ name: b.name, transform: new Float32Array(b.transform) })),
        vertexCount: vCount,
        positions: pos,
        normals: norm,
        uvs: uv,
        tangents: tan,
        weights: wgt!,
        boneIndices: bIdx!,
        indices: indicesU16,
        materialId: mesh.materialId,
        layer: mesh.layer,
        lodIn: mesh.lodIn,
        lodOut: mesh.lodOut,
        ...(mesh.skinnedExtraBytes ? { skinnedExtraBytes: new Uint8Array(mesh.skinnedExtraBytes) } : {}),
        boundingSphereCenter: sphere.center,
        boundingSphereRadius: sphere.radius,
        isRenderable: mesh.isRenderable,
        children: partIndex === 0 ? sanitizedChildren : [],
      };
      parts.push(part);
    } else {
      const part: Kn5MeshNode = {
        nodeClass: 2,
        name: partName,
        active: mesh.active,
        castShadows: mesh.castShadows,
        isVisible: mesh.isVisible,
        isTransparent: mesh.isTransparent,
        vertexCount: vCount,
        positions: pos,
        normals: norm,
        uvs: uv,
        tangents: tan,
        indices: indicesU16,
        materialId: mesh.materialId,
        layer: mesh.layer,
        lodIn: mesh.lodIn,
        lodOut: mesh.lodOut,
        boundingSphereCenter: sphere.center,
        boundingSphereRadius: sphere.radius,
        isRenderable: mesh.isRenderable,
        children: partIndex === 0 ? sanitizedChildren : [],
      };
      parts.push(part);
    }

    oldToNew = new Map<number, number>();
    chunkOldVerts = [];
    chunkIndices = [];
  };

  for (let t = 0; t < triCount; t++) {
    const a = repaired.indices[t * 3]!;
    const b = repaired.indices[t * 3 + 1]!;
    const c = repaired.indices[t * 3 + 2]!;

    let added = 0;
    if (!oldToNew.has(a)) added++;
    if (!oldToNew.has(b) && b !== a) added++;
    if (!oldToNew.has(c) && c !== a && c !== b) added++;

    if (chunkOldVerts.length + added > maxVerts && chunkIndices.length > 0) {
      flushChunk();
    }

    const mapVert = (ov: number): number => {
      const existing = oldToNew.get(ov);
      if (existing !== undefined) {
        return existing;
      }
      const nv = chunkOldVerts.length;
      oldToNew.set(ov, nv);
      chunkOldVerts.push(ov);
      return nv;
    };

    chunkIndices.push(mapVert(a), mapVert(b), mapVert(c));
  }

  if (chunkIndices.length > 0 || parts.length === 0) {
    flushChunk();
  }

  warnings.push(
    `Split oversized mesh "${mesh.name}" (${mesh.vertexCount} vertices) into ${parts.length} chunks (<= ${maxVerts} vertices each)`
  );
  return parts;
}

function sanitizeNode(
  node: Kn5Node,
  maxVerts: number,
  recomputeBounds: boolean,
  usedNames: Set<string>,
  warnings: string[]
): Kn5Node[] {
  if (node.nodeClass === 1) {
    const name = allocateUniqueName(node.name, usedNames, warnings);
    const children: Kn5Node[] = [];
    for (const child of node.children) {
      const sanitized = sanitizeNode(child, maxVerts, recomputeBounds, usedNames, warnings);
      for (const s of sanitized) {
        children.push(s);
      }
    }
    const identityMat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;
    const cleanTransform = new Float32Array(16);
    let repairedTransform = node.transform.length !== 16;
    for (let i = 0; i < 16; i++) {
      const v = i < node.transform.length ? node.transform[i]! : identityMat[i]!;
      if (Number.isFinite(v)) {
        cleanTransform[i] = v;
      } else {
        cleanTransform[i] = identityMat[i]!;
        repairedTransform = true;
      }
    }
    if (repairedTransform) {
      warnings.push(`Sanitized non-finite transform entries on Dummy node "${name}"`);
    }
    const dummy: Kn5DummyNode = {
      nodeClass: 1,
      name,
      active: node.active,
      transform: cleanTransform,
      children,
    };
    return [dummy];
  }

  const repaired = repairMeshGeometry(node, warnings);
  const sanitizedChildren: Kn5Node[] = [];
  for (const child of node.children) {
    const sc = sanitizeNode(child, maxVerts, recomputeBounds, usedNames, warnings);
    for (const s of sc) {
      sanitizedChildren.push(s);
    }
  }

  return splitMeshNode(
    node,
    repaired,
    sanitizedChildren,
    maxVerts,
    recomputeBounds,
    usedNames,
    warnings
  );
}

/**
 * Pure non-mutating KN5 scene sanitizer:
 * - Enforces unique node names across the entire scene tree
 * - Strips degenerate / out-of-range triangles
 * - Repairs zero-length and non-finite normals & tangents
 * - Auto-splits meshes exceeding maxVerticesPerMesh (default 65,535) into sibling `_partN` chunks
 * - Recomputes exact enclosing bounding spheres
 */
export function sanitizeKn5Scene(
  scene: Kn5Scene,
  options?: Kn5WriteOptions
): Kn5SanitizeResult {
  const rawMax = options?.maxVerticesPerMesh;
  const maxVerts =
    typeof rawMax === 'number' && Number.isFinite(rawMax)
      ? Math.min(KN5_MAX_VERTICES, Math.max(3, Math.trunc(rawMax)))
      : KN5_MAX_VERTICES;
  const recomputeBounds = options?.recomputeBoundingSpheres ?? true;
  const warnings: string[] = [];
  const usedNames = new Set<string>();

  const sanitizedRootList = sanitizeNode(scene.root, maxVerts, recomputeBounds, usedNames, warnings);
  const sanitizedRoot = sanitizedRootList[0] as Kn5DummyNode;

  const textures = scene.textures.map((t) => ({
    type: t.type,
    name: t.name,
    data: new Uint8Array(t.data),
  }));

  const materials = scene.materials.map((m) => ({
    name: m.name,
    shaderName: m.shaderName,
    blendMode: m.blendMode,
    alphaTested: m.alphaTested,
    depthMode: m.depthMode,
    properties: m.properties.map((p) => ({
      name: p.name,
      valueA: p.valueA,
      valueB: [p.valueB[0], p.valueB[1]] as [number, number],
      valueC: [p.valueC[0], p.valueC[1], p.valueC[2]] as [number, number, number],
      valueD: [p.valueD[0], p.valueD[1], p.valueD[2], p.valueD[3]] as [number, number, number, number],
    })),
    textureMappings: m.textureMappings.map((tm) => ({
      slotName: tm.slotName,
      txSlot: tm.txSlot,
      textureName: tm.textureName,
    })),
  }));

  const outScene: Kn5Scene = {
    version: scene.version,
    ...(scene.unknownV6 !== undefined ? { unknownV6: scene.unknownV6 } : {}),
    textures,
    materials,
    root: sanitizedRoot,
  };

  return { scene: outScene, warnings };
}
