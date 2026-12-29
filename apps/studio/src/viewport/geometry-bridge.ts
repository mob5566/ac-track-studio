import * as THREE from 'three';
import {
  buildTrackGeometry,
  createSplineEvaluator,
  samplePitLaneSpline,
  sampleTrackSpline,
  type GeneratedTrackGeometry,
  type Kn5MeshNode,
  type SplineFrame,
  type TrackMaterialIds,
  type TrackProject,
} from '@ac-studio/core';

export const STUDIO_MATERIAL_IDS: TrackMaterialIds = {
  road: 0,
  kerb: 1,
  grass: 2,
  sand: 3,
  pit: 4,
  wall: 5,
  physics: 6,
};

export interface StudioBuiltTrack {
  geometry: GeneratedTrackGeometry;
  mainVisualFrames: SplineFrame[];
  pitVisualFrames: SplineFrame[];
  trackLengthMeters: number;
  bounds: THREE.Box3;
}

/**
 * Converts a @ac-studio/core Kn5MeshNode into a Three.js BufferGeometry.
 * Both AC KN5 and Three.js use Right-Handed Y-Up with outward CCW front faces.
 */
export function kn5MeshToBufferGeometry(mesh: Kn5MeshNode): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(mesh.positions), 3),
  );
  geometry.setAttribute(
    'normal',
    new THREE.BufferAttribute(new Float32Array(mesh.normals), 3),
  );
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(mesh.uvs), 2));

  const indexCopy =
    mesh.indices instanceof Uint32Array
      ? new Uint32Array(mesh.indices)
      : new Uint16Array(mesh.indices);
  geometry.setIndex(new THREE.BufferAttribute(indexCopy, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Samples the project's main spline and optional linked pit lane, then lofts
 * the complete decoupled physics & visual track meshes via @ac-studio/core.
 */
export function buildStudioTrackGeometry(
  project: TrackProject,
  options?: { physicsStepMeters?: number; visualStepMeters?: number },
): StudioBuiltTrack {
  const physicsStep = options?.physicsStepMeters ?? 1.5;
  const visualStep = options?.visualStepMeters ?? 3.0;

  const evaluator = createSplineEvaluator(project.mainSpline);
  const physicsFrames = sampleTrackSpline(project.mainSpline, physicsStep);
  const visualFrames = sampleTrackSpline(project.mainSpline, visualStep);

  const pitEnabled = Boolean(project.pitLane?.enabled);
  const pitPhysicsFrames =
    pitEnabled && project.pitLane
      ? samplePitLaneSpline(project.mainSpline, project.pitLane, physicsStep)
      : [];
  const pitVisualFrames =
    pitEnabled && project.pitLane
      ? samplePitLaneSpline(project.mainSpline, project.pitLane, visualStep)
      : [];

  const geometry = buildTrackGeometry({
    mainSpline: project.mainSpline,
    physicsFrames,
    visualFrames,
    pitPhysicsFrames,
    pitVisualFrames,
    materialIds: STUDIO_MATERIAL_IDS,
    chunkLengthMeters: project.exportSettings?.chunkLengthMeters ?? 250,
  });

  const bounds = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (const frame of visualFrames) {
    pt.set(frame.position[0], frame.position[1], frame.position[2]);
    bounds.expandByPoint(pt);
  }
  for (const frame of pitVisualFrames) {
    pt.set(frame.position[0], frame.position[1], frame.position[2]);
    bounds.expandByPoint(pt);
  }
  for (const node of project.mainSpline.nodes) {
    pt.set(node.x, node.y, node.z);
    bounds.expandByPoint(pt);
  }
  if (bounds.isEmpty()) {
    bounds.set(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 5, 50));
  } else {
    bounds.expandByScalar(16);
  }

  return {
    geometry,
    mainVisualFrames: visualFrames,
    pitVisualFrames,
    trackLengthMeters: evaluator.totalLength,
    bounds,
  };
}

/**
 * Disposes all BufferGeometries inside a Three.js Group and clears its children.
 * Shared materials/textures are owned separately by the viewport lifecycle.
 */
export function disposeGroupGeometries(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  group.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.Points
    ) {
      if (obj.geometry instanceof THREE.BufferGeometry) {
        geometries.add(obj.geometry);
      }
    }
  });
  for (const geom of geometries) {
    geom.dispose();
  }
  group.clear();
}
