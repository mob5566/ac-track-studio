import type { PitLaneSpline, RoadSpline, SplineFrame, SplineNode } from '../types/project.js';
import { createSplineEvaluator, sampleTrackSpline } from './catmull-rom.js';
import { addScaled3, clamp, dist3, smoothstep } from './vec3.js';

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Samples a linked secondary pit-lane spline with G1-tangential entry/exit blending
 * onto the main track spline. Supports closed-circuit wrap-around (entryT > exitT)
 * as well as auto-synthesizing parallel pit lanes when `pitLane.nodes.length < 2`.
 */
export function samplePitLaneSpline(
  mainSpline: RoadSpline,
  pitLane: PitLaneSpline,
  stepMeters: number
): SplineFrame[] {
  if (!pitLane.enabled) {
    return [];
  }
  if (!Number.isFinite(pitLane.entryT) || !Number.isFinite(pitLane.exitT)) {
    return [];
  }

  const mainEval = createSplineEvaluator(mainSpline);
  if (mainEval.totalLength <= 1e-6) {
    return [];
  }

  let entryT: number;
  let exitT: number;
  let spanT: number;

  if (mainEval.closed) {
    entryT = ((pitLane.entryT % 1) + 1) % 1;
    exitT = ((pitLane.exitT % 1) + 1) % 1;
    spanT = exitT >= entryT ? exitT - entryT : 1 - entryT + exitT;
  } else {
    entryT = clamp(pitLane.entryT, 0, 1);
    exitT = clamp(pitLane.exitT, 0, 1);
    if (exitT < entryT) {
      const tmp = entryT;
      entryT = exitT;
      exitT = tmp;
    }
    spanT = exitT - entryT;
  }

  if (!Number.isFinite(spanT) || spanT < 1e-4) {
    return [];
  }

  const pitWidth =
    Number.isFinite(pitLane.width) && pitLane.width > 0
      ? clamp(pitLane.width, 3, 40)
      : 8;
  const entryFrame = mainEval.atT(entryT);
  const exitFrame = mainEval.atT(exitT);
  const controlNodes: SplineNode[] = [];

  if (pitLane.nodes.length >= 2) {
    const firstUser = pitLane.nodes[0]!;
    const lastUser = pitLane.nodes[pitLane.nodes.length - 1]!;
    const fx = Number.isFinite(firstUser.x) ? firstUser.x : entryFrame.position[0];
    const fy = Number.isFinite(firstUser.y) ? firstUser.y : entryFrame.position[1];
    const fz = Number.isFinite(firstUser.z) ? firstUser.z : entryFrame.position[2];
    const lx = Number.isFinite(lastUser.x) ? lastUser.x : exitFrame.position[0];
    const ly = Number.isFinite(lastUser.y) ? lastUser.y : exitFrame.position[1];
    const lz = Number.isFinite(lastUser.z) ? lastUser.z : exitFrame.position[2];
    const firstDist = dist3([fx, fy, fz], entryFrame.position);
    const lastDist = dist3([lx, ly, lz], exitFrame.position);

    if (firstDist > 2.0) {
      controlNodes.push({
        id: '__pit_entry_anchor',
        x: entryFrame.position[0],
        y: entryFrame.position[1],
        z: entryFrame.position[2],
        width: pitWidth,
        bankingDeg: entryFrame.bankingRad * RAD_TO_DEG,
      });
    }

    for (let i = 0; i < pitLane.nodes.length; i++) {
      const n = pitLane.nodes[i]!;
      const isFirstSnapped = i === 0 && firstDist <= 2.0;
      const isLastSnapped = i === pitLane.nodes.length - 1 && lastDist <= 2.0;
      const nodeW =
        Number.isFinite(n.width) && n.width > 0 ? n.width : pitWidth;

      if (isFirstSnapped) {
        controlNodes.push({
          id: n.id,
          x: entryFrame.position[0],
          y: entryFrame.position[1],
          z: entryFrame.position[2],
          width: nodeW,
          bankingDeg: entryFrame.bankingRad * RAD_TO_DEG,
        });
      } else if (isLastSnapped) {
        controlNodes.push({
          id: n.id,
          x: exitFrame.position[0],
          y: exitFrame.position[1],
          z: exitFrame.position[2],
          width: nodeW,
          bankingDeg: exitFrame.bankingRad * RAD_TO_DEG,
        });
      } else {
        controlNodes.push({
          id: n.id,
          x: n.x,
          y: n.y,
          z: n.z,
          width: nodeW,
          bankingDeg: Number.isFinite(n.bankingDeg) ? n.bankingDeg : 0,
        });
      }
    }

    if (lastDist > 2.0) {
      controlNodes.push({
        id: '__pit_exit_anchor',
        x: exitFrame.position[0],
        y: exitFrame.position[1],
        z: exitFrame.position[2],
        width: pitWidth,
        bankingDeg: exitFrame.bankingRad * RAD_TO_DEG,
      });
    }
  } else {
    // Auto-synthesize smooth parallel pit lane
    const sideSign = pitLane.side === 'left' ? 1 : -1;
    const approxSpanMeters = spanT * mainEval.totalLength;
    const sampleCount = Math.max(9, Math.ceil(approxSpanMeters / 25));

    for (let j = 0; j < sampleCount; j++) {
      const u = j / (sampleCount - 1);
      const mainT = mainEval.closed
        ? (entryT + u * spanT) % 1
        : entryT + u * spanT;
      const mf = mainEval.atT(mainT);

      const fullOffset = mf.width * 0.5 + pitWidth * 0.5 + 4.0;
      const blend =
        u < 0.2
          ? smoothstep(u / 0.2)
          : u > 0.8
            ? smoothstep((1 - u) / 0.2)
            : 1.0;

      // Offset along horizontal projection of binormal so pit lane stays level on apron
      const horizBinormal: [number, number, number] = [
        mf.binormal[0],
        0,
        mf.binormal[2],
      ];
      const hLen = Math.hypot(horizBinormal[0], horizBinormal[2]);
      const dir: [number, number, number] =
        hLen > 1e-6
          ? [horizBinormal[0] / hLen, 0, horizBinormal[2] / hLen]
          : [mf.binormal[0], mf.binormal[1], mf.binormal[2]];

      const pos = addScaled3(mf.position, dir, sideSign * fullOffset * blend);
      const bankingDeg = mf.bankingRad * RAD_TO_DEG * (1 - blend);

      controlNodes.push({
        id: `__pit_auto_${j}`,
        x: pos[0],
        y: pos[1],
        z: pos[2],
        width: pitWidth,
        bankingDeg,
      });
    }
  }

  // Insert exact G1 tangent-aligned lead-in / lead-out anchor points so
  // Barry-Goldman derivative at entry/exit matches entryFrame.tangent / exitFrame.tangent
  if (controlNodes.length >= 2) {
    const first = controlNodes[0]!;
    const second = controlNodes[1]!;
    const dEntry = dist3([first.x, first.y, first.z], [second.x, second.y, second.z]);
    const entryLead = clamp(dEntry * 0.25, 2.0, 12.0);
    if (dEntry > entryLead * 1.5) {
      const leadPos = addScaled3(entryFrame.position, entryFrame.tangent, entryLead);
      controlNodes.splice(1, 0, {
        id: '__pit_entry_g1',
        x: leadPos[0],
        y: leadPos[1],
        z: leadPos[2],
        width: first.width,
        bankingDeg: first.bankingDeg,
      });
    }

    const lastIdx = controlNodes.length - 1;
    const last = controlNodes[lastIdx]!;
    const prev = controlNodes[lastIdx - 1]!;
    const dExit = dist3([prev.x, prev.y, prev.z], [last.x, last.y, last.z]);
    const exitLead = clamp(dExit * 0.25, 2.0, 12.0);
    if (dExit > exitLead * 1.5) {
      const leadPos = addScaled3(exitFrame.position, exitFrame.tangent, -exitLead);
      controlNodes.splice(lastIdx, 0, {
        id: '__pit_exit_g1',
        x: leadPos[0],
        y: leadPos[1],
        z: leadPos[2],
        width: last.width,
        bankingDeg: last.bankingDeg,
      });
    }
  }

  const pitRoadSpline: RoadSpline = {
    closed: false,
    tension: mainSpline.tension ?? 0.5,
    nodes: controlNodes,
    kerbRanges: [],
    wallRanges: [],
  };

  return sampleTrackSpline(pitRoadSpline, stepMeters, {
    startTangent: entryFrame.tangent,
    endTangent: exitFrame.tangent,
  });
}
