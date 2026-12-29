import { describe, expect, it } from 'vitest';
import {
  buildPrimitiveMesh,
  buildTrackGeometry,
  computeBoundingSphere,
  createStarterTemplate,
  samplePitLaneSpline,
  sampleTrackSpline,
  sanitizeKn5Scene,
  type Kn5MeshNode,
  type Kn5Scene,
  type RoadSpline,
} from '../src/index.js';

function assertStrictCcwWindingAndUnitAttributes(mesh: Kn5MeshNode): void {
  const { positions, normals, tangents, indices, vertexCount } = mesh;
  expect(vertexCount).toBeGreaterThan(0);
  expect(vertexCount).toBeLessThanOrEqual(65535);
  expect(indices.length % 3).toBe(0);

  // Unit normals & orthogonal unit tangents (check 100% of vertices without inner-loop expect() overhead)
  let maxNormalLenErr = 0;
  let maxTangentLenErr = 0;
  let maxOrthoErr = 0;
  let nonFiniteAttrs = 0;
  for (let i = 0; i < vertexCount; i++) {
    const nx = normals[i * 3]!;
    const ny = normals[i * 3 + 1]!;
    const nz = normals[i * 3 + 2]!;
    const tx = tangents[i * 3]!;
    const ty = tangents[i * 3 + 1]!;
    const tz = tangents[i * 3 + 2]!;

    const nLen = Math.hypot(nx, ny, nz);
    const tLen = Math.hypot(tx, ty, tz);
    const ortho = Math.abs(nx * tx + ny * ty + nz * tz);
    if (!Number.isFinite(nLen) || !Number.isFinite(tLen) || !Number.isFinite(ortho)) {
      nonFiniteAttrs++;
      continue;
    }
    const nErr = Math.abs(nLen - 1);
    const tErr = Math.abs(tLen - 1);
    if (nErr > maxNormalLenErr) maxNormalLenErr = nErr;
    if (tErr > maxTangentLenErr) maxTangentLenErr = tErr;
    if (ortho > maxOrthoErr) maxOrthoErr = ortho;
  }
  expect(nonFiniteAttrs, `${mesh.name}: non-finite normals/tangents`).toBe(0);
  expect(maxNormalLenErr, `${mesh.name}: max normal length error`).toBeLessThan(1e-4);
  expect(maxTangentLenErr, `${mesh.name}: max tangent length error`).toBeLessThan(1e-4);
  expect(maxOrthoErr, `${mesh.name}: max normal·tangent error`).toBeLessThan(1e-3);

  // Every triangle's geometric face normal ((p1-p0) x (p2-p0)) aligns with vertex normals (dot > 0)
  const badTriangles: string[] = [];
  let outOfRangeIndices = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t]!;
    const i1 = indices[t + 1]!;
    const i2 = indices[t + 2]!;
    if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) {
      outOfRangeIndices++;
      continue;
    }

    const p0x = positions[i0 * 3]!;
    const p0y = positions[i0 * 3 + 1]!;
    const p0z = positions[i0 * 3 + 2]!;
    const e1x = positions[i1 * 3]! - p0x;
    const e1y = positions[i1 * 3 + 1]! - p0y;
    const e1z = positions[i1 * 3 + 2]! - p0z;
    const e2x = positions[i2 * 3]! - p0x;
    const e2y = positions[i2 * 3 + 1]! - p0y;
    const e2z = positions[i2 * 3 + 2]! - p0z;

    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;

    const avgNx = normals[i0 * 3]! + normals[i1 * 3]! + normals[i2 * 3]!;
    const avgNy = normals[i0 * 3 + 1]! + normals[i1 * 3 + 1]! + normals[i2 * 3 + 1]!;
    const avgNz = normals[i0 * 3 + 2]! + normals[i1 * 3 + 2]! + normals[i2 * 3 + 2]!;

    const alignment = cx * avgNx + cy * avgNy + cz * avgNz;
    if (!(alignment > 0)) {
      if (badTriangles.length < 5) {
        badTriangles.push(`${mesh.name}#${t / 3}(dot=${alignment.toFixed(6)})`);
      }
    }
  }
  expect(outOfRangeIndices, `${mesh.name}: out-of-range indices`).toBe(0);
  expect(badTriangles, `${mesh.name}: inverted/degenerate CCW triangles`).toEqual([]);

  // Exact bounding sphere check
  const actualSphere = computeBoundingSphere(positions);
  expect(mesh.boundingSphereRadius).toBeCloseTo(actualSphere.radius, 3);
  expect(mesh.boundingSphereRadius).toBeLessThanOrEqual(800);
}

describe('M2 Geometry Lofter & Primitives', () => {
  it('generates decoupled 1ROAD physics and VIS_ROAD visual meshes with EC-8 compliance and strict CCW winding', () => {
    const oval = createStarterTemplate('banked_oval');
    const physFrames = sampleTrackSpline(oval.mainSpline, 1.5);
    const visFrames = sampleTrackSpline(oval.mainSpline, 3.0);
    const pitPhysFrames = samplePitLaneSpline(oval.mainSpline, oval.pitLane!, 1.5);
    const pitVisFrames = samplePitLaneSpline(oval.mainSpline, oval.pitLane!, 3.0);

    const geom = buildTrackGeometry({
      mainSpline: oval.mainSpline,
      physicsFrames: physFrames,
      visualFrames: visFrames,
      pitPhysicsFrames: pitPhysFrames,
      pitVisualFrames: pitVisFrames,
      materialIds: {
        road: 0,
        kerb: 1,
        grass: 2,
        sand: 3,
        pit: 4,
        wall: 5,
        physics: 6,
      },
      chunkLengthMeters: 250,
    });

    expect(geom.physicsRoadMeshes.length).toBeGreaterThanOrEqual(6);
    expect(geom.visualRoadMeshes.length).toBeGreaterThanOrEqual(6);
    expect(geom.kerbMeshes.length).toBeGreaterThan(0);
    expect(geom.sandMeshes.length).toBeGreaterThan(0);
    expect(geom.grassMeshes.length).toBeGreaterThan(0);
    expect(geom.wallMeshes.length).toBeGreaterThan(0);
    expect(geom.physicsPitMeshes.length).toBeGreaterThan(0);
    expect(geom.visualPitMeshes.length).toBeGreaterThan(0);

    // Check invisible physics flags & EC-8 triangle edge density on 16 m wide banked oval!
    for (const m of geom.physicsRoadMeshes) {
      expect(m.name).toMatch(/^1ROAD_\d{3}$/);
      expect(m.active).toBe(true);
      expect(m.isVisible).toBe(false);
      expect(m.isRenderable).toBe(false);
      expect(m.castShadows).toBe(false);

      let maxEdge = 0;
      for (let t = 0; t < m.indices.length; t += 3) {
        const i0 = m.indices[t]!;
        const i1 = m.indices[t + 1]!;
        const i2 = m.indices[t + 2]!;
        const d01 = Math.hypot(
          m.positions[i1 * 3]! - m.positions[i0 * 3]!,
          m.positions[i1 * 3 + 1]! - m.positions[i0 * 3 + 1]!,
          m.positions[i1 * 3 + 2]! - m.positions[i0 * 3 + 2]!
        );
        const d12 = Math.hypot(
          m.positions[i2 * 3]! - m.positions[i1 * 3]!,
          m.positions[i2 * 3 + 1]! - m.positions[i1 * 3 + 1]!,
          m.positions[i2 * 3 + 2]! - m.positions[i1 * 3 + 2]!
        );
        const d20 = Math.hypot(
          m.positions[i0 * 3]! - m.positions[i2 * 3]!,
          m.positions[i0 * 3 + 1]! - m.positions[i2 * 3 + 1]!,
          m.positions[i0 * 3 + 2]! - m.positions[i2 * 3 + 2]!
        );
        maxEdge = Math.max(maxEdge, d01, d12, d20);
      }
      // Must be well under EC-8's 5.0 m / 6.0 m limits
      expect(maxEdge).toBeLessThan(4.5);
    }

    for (const m of geom.visualRoadMeshes) {
      expect(m.name).toMatch(/^VIS_ROAD_\d{3}$/);
      expect(m.active).toBe(true);
      expect(m.isVisible).toBe(true);
      expect(m.isRenderable).toBe(true);
    }

    // Verify CCW winding, unit normals, orthogonal tangents & bounding spheres across ALL meshes
    const uniqueNames = new Set<string>();
    for (const mesh of geom.allMeshes) {
      expect(uniqueNames.has(mesh.name)).toBe(false);
      uniqueNames.add(mesh.name);
      assertStrictCcwWindingAndUnitAttributes(mesh);
    }

    // Verify sanitizeKn5Scene reports 0 warnings on generated geometry
    const scene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: new Float32Array([
          1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
        ]),
        children: geom.allMeshes,
      },
    };
    const sanitized = sanitizeKn5Scene(scene);
    expect(sanitized.warnings).toEqual([]);
  });

  it('chunks long 4 km spline into <= 300 m pieces with boundingSphereRadius <= 800 m', () => {
    const longSpline: RoadSpline = {
      closed: false,
      tension: 0.5,
      nodes: [
        { id: 'l0', x: 0, y: 0, z: 0, width: 12, bankingDeg: 0 },
        { id: 'l1', x: 0, y: 10, z: 1000, width: 12, bankingDeg: 0 },
        { id: 'l2', x: 0, y: 20, z: 2000, width: 12, bankingDeg: 0 },
        { id: 'l3', x: 0, y: 30, z: 3000, width: 12, bankingDeg: 0 },
        { id: 'l4', x: 0, y: 40, z: 4000, width: 12, bankingDeg: 0 },
      ],
      kerbRanges: [],
      wallRanges: [],
    };
    const frames = sampleTrackSpline(longSpline, 2.0);
    const geom = buildTrackGeometry({
      mainSpline: longSpline,
      physicsFrames: frames,
      visualFrames: frames,
      materialIds: {
        road: 0,
        kerb: 1,
        grass: 2,
        sand: 3,
        pit: 4,
        wall: 5,
        physics: 6,
      },
      chunkLengthMeters: 250,
    });

    expect(geom.roadChunks).toBeGreaterThanOrEqual(16);
    for (const mesh of geom.allMeshes) {
      expect(mesh.boundingSphereRadius).toBeLessThanOrEqual(300);
      expect(mesh.vertexCount).toBeLessThanOrEqual(65535);
    }
  });

  it('builds all 5 overlay primitives with strict outward CCW winding', () => {
    const kinds = ['box', 'barrier', 'cone', 'gantry', 'grandstand'] as const;
    for (const kind of kinds) {
      const mesh = buildPrimitiveMesh({
        name: `PRIM_${kind}`,
        primitive: kind,
        materialId: 0,
        position: [10, 2, -5],
        rotationDeg: [5, 35, -3],
        scale: [1.5, 1.2, 2.0],
      });
      assertStrictCcwWindingAndUnitAttributes(mesh);
    }
  });

  it('guarantees 100% outward CCW winding, unit normals, and orthogonal tangents across ALL 3 starter templates', () => {
    const templateIds = ['club_circuit', 'alpine_hillclimb', 'banked_oval'] as const;
    for (const templateId of templateIds) {
      const proj = createStarterTemplate(templateId);
      const physFrames = sampleTrackSpline(proj.mainSpline, 1.5);
      const visFrames = sampleTrackSpline(proj.mainSpline, 3.0);
      const pitPhysFrames = proj.pitLane?.enabled
        ? samplePitLaneSpline(proj.mainSpline, proj.pitLane, 1.5)
        : undefined;
      const pitVisFrames = proj.pitLane?.enabled
        ? samplePitLaneSpline(proj.mainSpline, proj.pitLane, 3.0)
        : undefined;

      const geom = buildTrackGeometry({
        mainSpline: proj.mainSpline,
        physicsFrames: physFrames,
        visualFrames: visFrames,
        pitPhysicsFrames: pitPhysFrames,
        pitVisualFrames: pitVisFrames,
        materialIds: {
          road: 0,
          kerb: 1,
          grass: 2,
          sand: 3,
          pit: 4,
          wall: 5,
          physics: 6,
        },
        chunkLengthMeters: 250,
      });

      expect(geom.allMeshes.length).toBeGreaterThan(10);
      for (const mesh of geom.allMeshes) {
        assertStrictCcwWindingAndUnitAttributes(mesh);
      }
    }
  });
});
