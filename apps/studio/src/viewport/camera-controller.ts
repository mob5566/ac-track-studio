import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createSplineEvaluator,
  type RoadSpline,
  type TrackSplineEvaluator,
} from '@ac-studio/core';

export interface SavedCameraPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  up: THREE.Vector3;
}

/**
 * Frames the Three.js PerspectiveCamera on a track bounding box from an elevated
 * 3/4 motorsport angle so all templates (including 1605m alpine_hillclimb) render
 * prominently inside [near, far] with zero clipping.
 */
export function frameBoundingBox(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  box: THREE.Box3,
): void {
  const sphere = new THREE.Sphere();
  box.getBoundingSphere(sphere);
  const center = sphere.center.clone();
  const radius = Math.max(30, Number.isFinite(sphere.radius) ? sphere.radius : 120);

  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const dist = (radius / Math.sin(fovRad * 0.5)) * 0.72;
  const viewDir = new THREE.Vector3(0.58, 0.74, 0.68).normalize();

  camera.up.set(0, 1, 0);
  camera.position.copy(center).addScaledVector(viewDir, dist);
  camera.near = Math.max(0.5, Math.min(2.0, radius * 0.001));
  camera.far = Math.max(8000, radius * 14);
  camera.updateProjectionMatrix();

  controls.target.copy(center);
  controls.maxDistance = Math.max(4000, radius * 6);
  controls.minDistance = 4;
  // Clear any residual OrbitControls damping inertia so framing is exact
  controls.saveState();
  controls.reset();
  camera.updateMatrixWorld(true);
}

/**
 * Frames an external `.kn5` scene group. If the initial bounding-box center ray misses
 * geometry (common for hollow-ring circular road meshes with an empty hole at the center),
 * shifts the framing target onto a nearby road mesh vertex so center clicks hit the road.
 */
export function frameExternalSceneBounds(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  box: THREE.Box3,
  externalGroup: THREE.Object3D | null,
): void {
  frameBoundingBox(camera, controls, box);
  if (!externalGroup) return;

  externalGroup.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
  const centerHits = raycaster
    .intersectObject(externalGroup, true)
    .filter((h) => !h.object.userData?.ignoreRaycast && !h.object.userData?.isAcMarker);
  if (centerHits.length > 0) return;

  // Hollow ring detected: locate a road surface vertex closest to camera direction
  const preferredMeshes: THREE.Mesh[] = [];
  const allMeshes: THREE.Mesh[] = [];
  externalGroup.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh &&
      !obj.userData?.ignoreRaycast &&
      !obj.userData?.isAcMarker &&
      obj.geometry instanceof THREE.BufferGeometry
    ) {
      allMeshes.push(obj);
      if (obj.userData?.isRoadSurface || /^[1-9]?(ROAD|PIT|KERB|VIS_ROAD)/i.test(obj.name)) {
        preferredMeshes.push(obj);
      }
    }
  });

  const scanList = preferredMeshes.length > 0 ? preferredMeshes : allMeshes;
  if (scanList.length === 0) return;

  const camPos = camera.position.clone();
  const anchor = new THREE.Vector3();
  let foundAnchor = false;
  let bestDistSq = Infinity;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const centroid = new THREE.Vector3();

  for (const mesh of scanList) {
    const posAttr = mesh.geometry.getAttribute('position');
    if (!posAttr || posAttr.count < 3) continue;
    const index = mesh.geometry.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
    if (triCount === 0) continue;
    const step = Math.max(1, Math.floor(triCount / 128));
    for (let t = 0; t < triCount; t += step) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      vA.fromBufferAttribute(posAttr, i0).applyMatrix4(mesh.matrixWorld);
      vB.fromBufferAttribute(posAttr, i1).applyMatrix4(mesh.matrixWorld);
      vC.fromBufferAttribute(posAttr, i2).applyMatrix4(mesh.matrixWorld);
      centroid.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
      const d2 = centroid.distanceToSquared(camPos);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        anchor.copy(centroid);
        foundAnchor = true;
      }
    }
  }

  if (!foundAnchor) return;

  const shift = anchor.clone().sub(controls.target);
  controls.target.copy(anchor);
  camera.position.add(shift);
  controls.saveState();
  controls.reset();
  camera.updateMatrixWorld(true);
}

/**
 * Tracks WASD + Q/E + Shift keyboard movement for free-fly camera mode.
 */
export class FlyCameraController {
  private readonly pressed = new Set<string>();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly delta = new THREE.Vector3();

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (isFormElement(event.target)) return;
    this.pressed.add(event.code);
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.pressed.delete(event.code);
  };

  private readonly onBlur = (): void => {
    this.pressed.clear();
  };

  attach(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.pressed.clear();
  }

  update(camera: THREE.PerspectiveCamera, controls: OrbitControls, dtSec: number): boolean {
    if (this.pressed.size === 0) return false;
    const speed = this.pressed.has('ShiftLeft') || this.pressed.has('ShiftRight') ? 220 : 85;
    const step = speed * Math.min(dtSec, 0.1);

    camera.getWorldDirection(this.forward);
    this.right.crossVectors(this.forward, camera.up).normalize();
    this.delta.set(0, 0, 0);

    if (this.pressed.has('KeyW') || this.pressed.has('ArrowUp')) {
      this.delta.addScaledVector(this.forward, step);
    }
    if (this.pressed.has('KeyS') || this.pressed.has('ArrowDown')) {
      this.delta.addScaledVector(this.forward, -step);
    }
    if (this.pressed.has('KeyD') || this.pressed.has('ArrowRight')) {
      this.delta.addScaledVector(this.right, step);
    }
    if (this.pressed.has('KeyA') || this.pressed.has('ArrowLeft')) {
      this.delta.addScaledVector(this.right, -step);
    }
    if (this.pressed.has('KeyE') || this.pressed.has('Space')) {
      this.delta.y += step;
    }
    if (this.pressed.has('KeyQ')) {
      this.delta.y -= step;
    }

    if (this.delta.lengthSq() === 0) return false;
    camera.position.add(this.delta);
    controls.target.add(this.delta);
    camera.updateMatrixWorld(true);
    return true;
  }
}

/**
 * Animates the camera smoothly along the track spline with authentic road banking roll.
 */
export class SplineFlythroughController {
  private active = false;
  private evaluator: TrackSplineEvaluator | null = null;
  private distanceMeters = 0;
  private speedMetersPerSec = 58;
  private savedPose: SavedCameraPose | null = null;
  private readonly lookTarget = new THREE.Vector3();

  start(
    spline: RoadSpline,
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
  ): void {
    this.active = true;
    this.savedPose = {
      position: camera.position.clone(),
      target: controls.target.clone(),
      up: camera.up.clone(),
    };
    this.evaluator = createSplineEvaluator(spline);
    this.distanceMeters = 0;
    this.applyFrame(camera);
  }

  updateSpline(spline: RoadSpline): void {
    this.evaluator = createSplineEvaluator(spline);
    if (this.evaluator.totalLength > 0) {
      this.distanceMeters = this.distanceMeters % this.evaluator.totalLength;
    } else {
      this.distanceMeters = 0;
    }
  }

  step(camera: THREE.PerspectiveCamera, rawDtSec: number): boolean {
    if (!this.active || !this.evaluator || this.evaluator.totalLength <= 1) {
      return false;
    }
    // Guarantee visible progress even under slow headless SwiftShader frames
    const dt = Math.min(Math.max(rawDtSec, 0.016), 0.1);
    const total = this.evaluator.totalLength;
    const nextDist = this.distanceMeters + dt * this.speedMetersPerSec;
    const endMargin = Math.min(8, total * 0.1);
    this.distanceMeters = this.evaluator.closed
      ? nextDist % total
      : nextDist >= total - endMargin
        ? 0
        : nextDist;

    this.applyFrame(camera);
    return true;
  }

  stop(
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    restorePose = true,
  ): void {
    this.active = false;
    this.evaluator = null;
    if (restorePose && this.savedPose) {
      camera.position.copy(this.savedPose.position);
      camera.up.copy(this.savedPose.up);
      if (camera.up.lengthSq() < 1e-6) {
        camera.up.set(0, 1, 0);
      } else {
        camera.up.normalize();
      }
      controls.target.copy(this.savedPose.target);
      controls.saveState();
      controls.reset();
      camera.updateMatrixWorld(true);
    } else if (restorePose) {
      camera.up.set(0, 1, 0);
      camera.updateMatrixWorld(true);
    }
    this.savedPose = null;
  }

  private applyFrame(camera: THREE.PerspectiveCamera): void {
    if (!this.evaluator || this.evaluator.totalLength <= 1) return;
    const total = this.evaluator.totalLength;
    const frame = this.evaluator.atS(this.distanceMeters);
    const lookAheadOffset = Math.min(35, total * 0.15);
    const aheadS = this.evaluator.closed
      ? (this.distanceMeters + lookAheadOffset) % total
      : Math.min(total, this.distanceMeters + lookAheadOffset);
    const ahead = this.evaluator.atS(aheadS);

    const eyeHeight = 2.8;
    camera.position.set(
      frame.position[0] + frame.normal[0] * eyeHeight,
      frame.position[1] + frame.normal[1] * eyeHeight,
      frame.position[2] + frame.normal[2] * eyeHeight,
    );
    camera.up.set(frame.normal[0], frame.normal[1], frame.normal[2]).normalize();

    this.lookTarget.set(
      ahead.position[0] + ahead.normal[0] * 1.8,
      ahead.position[1] + ahead.normal[1] * 1.8,
      ahead.position[2] + ahead.normal[2] * 1.8,
    );
    camera.lookAt(this.lookTarget);
    camera.updateMatrixWorld(true);
  }
}

function isFormElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}
