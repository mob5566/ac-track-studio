import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createStarterTemplate, sampleTrackSpline, type RoadSpline } from '@ac-studio/core';
import {
  buildStudioTrackGeometry,
  kn5MeshToBufferGeometry,
} from '../src/viewport/geometry-bridge';
import { SplineFlythroughController } from '../src/viewport/camera-controller';
import {
  canvasPyToElevationY,
  computeElevationStats,
  computeNodeNormalizedT,
  computePlanBounds,
  elevationYToCanvasPy,
  hitTestPlanNodes,
  planCanvasToWorld,
  worldToPlanCanvas,
} from '../src/editors/canvas-utils';

describe('geometry-bridge & 2D canvas projection math', () => {
  it('converts Kn5MeshNode buffers accurately to Three.js BufferGeometry', () => {
    const project = createStarterTemplate('club_circuit');
    const built = buildStudioTrackGeometry(project);

    expect(built.trackLengthMeters).toBeGreaterThan(1500);
    expect(built.geometry.visualRoadMeshes.length).toBeGreaterThan(0);
    expect(built.geometry.physicsRoadMeshes.length).toBeGreaterThan(0);
    expect(built.geometry.visualPitMeshes.length).toBeGreaterThan(0);
    expect(built.geometry.physicsPitMeshes.length).toBeGreaterThan(0);
    expect(built.geometry.kerbMeshes.length).toBeGreaterThan(0);
    expect(built.geometry.wallMeshes.length).toBeGreaterThan(0);

    const roadMesh = built.geometry.visualRoadMeshes[0]!;
    const bufferGeom = kn5MeshToBufferGeometry(roadMesh);

    const posAttr = bufferGeom.getAttribute('position');
    const normAttr = bufferGeom.getAttribute('normal');
    const uvAttr = bufferGeom.getAttribute('uv');
    const indexAttr = bufferGeom.getIndex();

    expect(posAttr.count).toBe(roadMesh.vertexCount);
    expect(normAttr.count).toBe(roadMesh.vertexCount);
    expect(uvAttr.count).toBe(roadMesh.vertexCount);
    expect(indexAttr).not.toBeNull();
    expect(indexAttr!.count).toBe(roadMesh.indices.length);
    expect(bufferGeom.boundingBox).not.toBeNull();
    expect(bufferGeom.boundingSphere).not.toBeNull();
    expect(bufferGeom.boundingSphere!.radius).toBeGreaterThan(1);

    // Mutating source buffer does not mutate converted BufferGeometry
    const firstX = posAttr.getX(0);
    roadMesh.positions[0] = firstX + 999;
    expect(posAttr.getX(0)).toBeCloseTo(firstX, 5);

    bufferGeom.dispose();
  });

  it('builds valid geometry for all 3 starter templates including banked_oval and alpine_hillclimb', () => {
    for (const id of ['club_circuit', 'alpine_hillclimb', 'banked_oval'] as const) {
      const built = buildStudioTrackGeometry(createStarterTemplate(id));
      expect(built.trackLengthMeters).toBeGreaterThan(1000);
      expect(built.geometry.physicsTriangles).toBeGreaterThan(500);
      expect(built.geometry.visualTriangles).toBeGreaterThan(500);
      expect(built.bounds.isEmpty()).toBe(false);
    }
  });

  it('round-trips worldToPlanCanvas <-> planCanvasToWorld accurately', () => {
    const project = createStarterTemplate('club_circuit');
    const frames = sampleTrackSpline(project.mainSpline, 10);
    const bounds = computePlanBounds(frames, [], project.mainSpline.nodes);

    const width = 460;
    const height = 190;
    for (const node of project.mainSpline.nodes) {
      const projected = worldToPlanCanvas(node.x, node.z, bounds, width, height);
      expect(projected.px).toBeGreaterThan(0);
      expect(projected.px).toBeLessThan(width);
      expect(projected.py).toBeGreaterThan(0);
      expect(projected.py).toBeLessThan(height);

      const unprojected = planCanvasToWorld(projected.px, projected.py, bounds, width, height);
      expect(unprojected.x).toBeCloseTo(node.x, 4);
      expect(unprojected.z).toBeCloseTo(node.z, 4);
    }

    // Hit-test finds exact node at its projected screen coordinates
    const targetNode = project.mainSpline.nodes[5]!;
    const targetPx = worldToPlanCanvas(targetNode.x, targetNode.z, bounds, width, height);
    expect(
      hitTestPlanNodes(
        targetPx.px + 2,
        targetPx.py - 2,
        project.mainSpline.nodes,
        bounds,
        width,
        height,
      ),
    ).toBe(5);
  });

  it('computes normalized node t and elevation/banking stats with invertible Y mapping', () => {
    const hill = createStarterTemplate('alpine_hillclimb');
    const frames = sampleTrackSpline(hill.mainSpline, 10);
    const stats = computeElevationStats(frames);
    expect(stats.maxY).toBeGreaterThan(120);
    expect(stats.totalLength).toBeGreaterThan(2000);

    const nodeTs = computeNodeNormalizedT(hill.mainSpline.nodes, hill.mainSpline.closed);
    expect(nodeTs).toHaveLength(hill.mainSpline.nodes.length);
    expect(nodeTs[0]).toBe(0);
    expect(nodeTs[nodeTs.length - 1]).toBeCloseTo(1, 5);
    for (let i = 1; i < nodeTs.length; i += 1) {
      expect(nodeTs[i]!).toBeGreaterThanOrEqual(nodeTs[i - 1]!);
    }

    const height = 180;
    const py = elevationYToCanvasPy(64.5, stats, height);
    const roundTripped = canvasPyToElevationY(py, stats, height);
    expect(roundTripped).toBeCloseTo(64.5, 4);
  });

  it('supports restorePose=false in SplineFlythroughController.stop and advances along short open splines', () => {
    const controller = new SplineFlythroughController();
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 5000);
    camera.position.set(100, 120, 150);
    camera.up.set(0, 1, 0);

    const mockControls = {
      target: new THREE.Vector3(10, 0, 20),
      update: () => true,
      saveState: () => {},
      reset: () => {},
    } as unknown as OrbitControls;

    const club = createStarterTemplate('club_circuit');
    controller.start(club.mainSpline, camera, mockControls);
    expect(controller.step(camera, 0.05)).toBe(true);

    // Stopping with restorePose=false must NOT overwrite camera pose
    const customPos = new THREE.Vector3(420, 310, -250);
    const customTarget = new THREE.Vector3(40, 15, -30);
    camera.position.copy(customPos);
    mockControls.target.copy(customTarget);
    controller.stop(camera, mockControls, false);

    expect(camera.position.x).toBeCloseTo(customPos.x, 5);
    expect(camera.position.y).toBeCloseTo(customPos.y, 5);
    expect(camera.position.z).toBeCloseTo(customPos.z, 5);
    expect(mockControls.target.x).toBeCloseTo(customTarget.x, 5);
    expect(controller.step(camera, 0.05)).toBe(false);

    // Normal stop(restorePose=true) restores exact pre-flythrough pose
    controller.start(club.mainSpline, camera, mockControls);
    expect(controller.step(camera, 0.05)).toBe(true);
    controller.stop(camera, mockControls, true);
    expect(camera.position.x).toBeCloseTo(customPos.x, 5);
    expect(camera.position.y).toBeCloseTo(customPos.y, 5);
    expect(camera.position.z).toBeCloseTo(customPos.z, 5);
    expect(mockControls.target.x).toBeCloseTo(customTarget.x, 5);

    // Short (<8m) open spline advances smoothly without freezing at s=0
    const shortOpen: RoadSpline = {
      closed: false,
      tension: 0.5,
      nodes: [
        { id: 's0', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
        { id: 's1', x: 0, y: 0, z: 6, width: 10, bankingDeg: 0 },
      ],
      kerbRanges: [],
      wallRanges: [],
    };
    controller.start(shortOpen, camera, mockControls);
    const z0 = camera.position.z;
    expect(controller.step(camera, 0.016)).toBe(true);
    expect(camera.position.z).toBeGreaterThan(z0);
  });
});
