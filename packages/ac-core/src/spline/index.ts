export {
  computeTrackSplineLength,
  createSplineEvaluator,
  evaluateTrackSplineAtS,
  evaluateTrackSplineAtT,
  extractRangeFrames,
  sampleTrackSpline,
} from './catmull-rom.js';
export type { SplineEndpointTangents, TrackSplineEvaluator } from './catmull-rom.js';
export { samplePitLaneSpline } from './pit-lane.js';
export {
  add3,
  addScaled3,
  buildBankedFrameBasis,
  clamp,
  cross3,
  dist3,
  dot3,
  len3,
  lenSq3,
  lerp,
  lerp3,
  norm3,
  scale3,
  smoothstep,
  sub3,
} from './vec3.js';
