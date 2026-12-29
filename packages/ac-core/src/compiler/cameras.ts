import { addScaled3, clamp, norm3, sub3 } from '../spline/vec3.js';
import type { CameraConfig, CamerasIniConfig } from '../types/configs.js';
import type { Vec3 } from '../types/math.js';
import type { SplineFrame } from '../types/project.js';

/**
 * Generates a balanced TV replay camera set (`data/cameras.ini`) distributed evenly
 * around the track spline, alternating outside/inside viewpoints elevated above the track.
 */
export function generateDefaultCameras(
  frames: readonly SplineFrame[]
): CamerasIniConfig {
  if (frames.length < 2) {
    return {
      version: 3,
      setName: 'TV1',
      cameras: [],
    };
  }

  const totalLen = frames[frames.length - 1]!.s;
  const camCount = clamp(Math.round(totalLen / 380), 4, 10);
  const cameras: CameraConfig[] = [];

  for (let i = 0; i < camCount; i++) {
    const inPoint = i / camCount;
    const outPoint = (i + 1) / camCount;
    const midT = (inPoint + outPoint) * 0.5;
    const idx = clamp(
      Math.round(midT * (frames.length - 1)),
      0,
      frames.length - 1
    );
    const f = frames[idx]!;
    const sideSign = i % 2 === 0 ? 1 : -1;
    const latOffset = sideSign * (f.width * 0.5 + 14.0);
    const camPos: Vec3 = addScaled3(
      addScaled3(f.position, f.binormal, latOffset),
      [0, 1, 0],
      7.5
    );
    const lookTarget = addScaled3(f.position, [0, 1, 0], 1.2);
    const forward = norm3(sub3(lookTarget, camPos), [0, 0, 1]);

    cameras.push({
      name: `CAM_${i}`,
      position: camPos,
      forward,
      up: [0, 1, 0],
      minFov: 12,
      maxFov: 48,
      inPoint,
      outPoint,
      shadowSplit0: 1.8,
      shadowSplit1: 20,
      shadowSplit2: 180,
      nearPlane: 0.1,
      farPlane: 3000,
      minExposure: 0,
      maxExposure: 10000,
      dofFactor: 10,
      dofRange: 10000,
      dofFocus: 0,
      dofManual: 0,
      spline: '',
      splineRotation: 0,
      fovGamma: 1,
      splineAnimationLength: 15,
      isFixed: false,
    });
  }

  return {
    version: 3,
    setName: 'TV1',
    cameras,
  };
}
