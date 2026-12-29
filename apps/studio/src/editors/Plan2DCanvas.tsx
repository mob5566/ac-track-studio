import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  createSplineEvaluator,
  extractRangeFrames,
  samplePitLaneSpline,
  sampleTrackSpline,
  type SplineFrame,
} from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import {
  computePlanBounds,
  getPlanProjectionScale,
  hitTestPlanNodes,
  planCanvasToWorld,
  worldToPlanCanvas,
  type PlanBounds,
} from './canvas-utils';
import { extractEditMode2dData } from './edit-mode-2d';

function chooseGridStep(spanMeters: number): number {
  if (spanMeters <= 250) return 25;
  if (spanMeters <= 600) return 50;
  if (spanMeters <= 1200) return 100;
  return 200;
}

function drawOffsetPolyline(
  ctx: CanvasRenderingContext2D,
  frames: readonly SplineFrame[],
  sideSign: 1 | -1,
  extraOffsetMeters: number,
  bounds: PlanBounds,
  width: number,
  height: number,
): void {
  if (frames.length < 2) return;
  ctx.beginPath();
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i];
    if (!f) continue;
    const dist = f.width * 0.5 + extraOffsetMeters;
    const wx = f.position[0] + f.binormal[0] * dist * sideSign;
    const wz = f.position[2] + f.binormal[2] * dist * sideSign;
    const pt = worldToPlanCanvas(wx, wz, bounds, width, height);
    if (i === 0) ctx.moveTo(pt.px, pt.py);
    else ctx.lineTo(pt.px, pt.py);
  }
  ctx.stroke();
}

export const Plan2DCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingNodeRef = useRef<number | null>(null);
  const frozenBoundsRef = useRef<PlanBounds | null>(null);

  const mode = useStudioStore((s) => s.mode);
  const project = useStudioStore((s) => s.project);
  const projectRevision = useStudioStore((s) => s.projectRevision);
  const selectedNodeIndex = useStudioStore((s) => s.selectedNodeIndex);
  const existingBundle = useStudioStore((s) => s.m4.existingBundle);
  const kn5Scene = useStudioStore((s) => s.m4.kn5Scene);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const kn5Revision = useStudioStore((s) => s.m4.kn5Revision);
  const bundleRevision = useStudioStore((s) => s.m4.bundleRevision);
  const overlayObjects = useStudioStore((s) => s.m4.overlayObjects);

  const isEditWithTrack =
    mode === 'edit' && (existingBundle !== null || kn5Scene !== null || kn5Encrypted);

  const editData = useMemo(() => {
    if (!isEditWithTrack) return null;
    return extractEditMode2dData(existingBundle, kn5Scene, overlayObjects);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditWithTrack, existingBundle, existingBundle?.layoutId, kn5Scene, kn5Revision, bundleRevision, overlayObjects]);

  const sampled = useMemo(() => {
    const evaluator = createSplineEvaluator(project.mainSpline);
    const mainFrames = sampleTrackSpline(project.mainSpline, 5.0);
    const pitFrames =
      project.pitLane?.enabled
        ? samplePitLaneSpline(project.mainSpline, project.pitLane, 5.0)
        : [];
    const bounds = computePlanBounds(mainFrames, pitFrames, project.mainSpline.nodes);
    return { evaluator, mainFrames, pitFrames, bounds };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, projectRevision]);

  const drawPlan = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const cssW = Math.max(120, container.clientWidth || 440);
    const cssH = Math.max(80, container.clientHeight || 180);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    const activeBounds = editData
      ? editData.bounds
      : (frozenBoundsRef.current ?? sampled.bounds);
    const { scale } = getPlanProjectionScale(activeBounds, cssW, cssH);

    // 1. Dark CAD backdrop
    ctx.fillStyle = '#0c1118';
    ctx.fillRect(0, 0, cssW, cssH);

    // 2. Metric grid
    const gridStep = chooseGridStep(Math.max(activeBounds.spanX, activeBounds.spanZ));
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
    ctx.lineWidth = 1;
    const startX = Math.floor(activeBounds.minX / gridStep) * gridStep;
    for (let x = startX; x <= activeBounds.maxX; x += gridStep) {
      const p1 = worldToPlanCanvas(x, activeBounds.minZ, activeBounds, cssW, cssH);
      ctx.beginPath();
      ctx.moveTo(p1.px, 0);
      ctx.lineTo(p1.px, cssH);
      ctx.stroke();
    }
    const startZ = Math.floor(activeBounds.minZ / gridStep) * gridStep;
    for (let z = startZ; z <= activeBounds.maxZ; z += gridStep) {
      const p1 = worldToPlanCanvas(activeBounds.minX, z, activeBounds, cssW, cssH);
      ctx.beginPath();
      ctx.moveTo(0, p1.py);
      ctx.lineTo(cssW, p1.py);
      ctx.stroke();
    }

    if (editData) {
      if (!editData.hasGeometry) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('No 2D geometry / AI spline available in active layout', cssW / 2, cssH / 2);
      } else {
        // Road surface vertex cloud from 1ROAD / KN5 geometry
        if (editData.roadPointsXZ.length > 0) {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.42)';
          for (const [wx, wz] of editData.roadPointsXZ) {
            const pt = worldToPlanCanvas(wx, wz, activeBounds, cssW, cssH);
            ctx.fillRect(pt.px - 1, pt.py - 1, 2.2, 2.2);
          }
        }
        // AI fast_lane spline centerline
        if (editData.aiPoints.length >= 2) {
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          for (let i = 0; i < editData.aiPoints.length; i += 1) {
            const p = editData.aiPoints[i]!;
            const pt = worldToPlanCanvas(p.x, p.z, activeBounds, cssW, cssH);
            if (i === 0) ctx.moveTo(pt.px, pt.py);
            else ctx.lineTo(pt.px, pt.py);
          }
          ctx.stroke();

          // Point 0 start marker
          const p0 = editData.aiPoints[0]!;
          const pt0 = worldToPlanCanvas(p0.x, p0.z, activeBounds, cssW, cssH);
          ctx.beginPath();
          ctx.arc(pt0.px, pt0.py, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#10b981';
          ctx.fill();
        }
        // AC_* spawns, timing gates & overlay markers
        for (const m of editData.markers) {
          const pt = worldToPlanCanvas(m.x, m.z, activeBounds, cssW, cssH);
          ctx.beginPath();
          ctx.arc(pt.px, pt.py, m.kind === 'overlay' ? 4 : 3, 0, Math.PI * 2);
          ctx.fillStyle =
            m.kind === 'pit'
              ? '#a855f7'
              : m.kind === 'start'
                ? '#10b981'
                : m.kind === 'time'
                  ? '#f59e0b'
                  : '#22d3ee';
          ctx.fill();
        }
      }

      // Scale bar
      const barMeters = gridStep;
      const barPx = Math.max(24, Math.min(100, barMeters * scale));
      const displayMeters = Math.max(1, Math.round(barPx / scale));
      const bx = 12;
      const by = cssH - 12;
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, by - 4);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + barPx, by);
      ctx.lineTo(bx + barPx, by - 4);
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.font = '9px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${displayMeters} m`, bx + 4, by - 3);

      ctx.restore();
      return;
    }

    // 3. Road ribbon (asphalt fill + border)
    const { mainFrames, pitFrames, evaluator } = sampled;
    if (mainFrames.length >= 2) {
      const avgWidth =
        mainFrames.reduce((sum, f) => sum + f.width, 0) / Math.max(1, mainFrames.length);
      const roadStrokePx = Math.max(5, avgWidth * scale);

      ctx.lineJoin = 'round';
      ctx.lineCap = project.mainSpline.closed ? 'round' : 'butt';

      const traceMain = () => {
        ctx.beginPath();
        for (let i = 0; i < mainFrames.length; i += 1) {
          const f = mainFrames[i];
          if (!f) continue;
          const pt = worldToPlanCanvas(f.position[0], f.position[2], activeBounds, cssW, cssH);
          if (i === 0) ctx.moveTo(pt.px, pt.py);
          else ctx.lineTo(pt.px, pt.py);
        }
        if (project.mainSpline.closed) ctx.closePath();
      };

      // Road outer shoulder border
      traceMain();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = roadStrokePx + 2.5;
      ctx.stroke();

      // Road asphalt body
      traceMain();
      ctx.strokeStyle = '#273244';
      ctx.lineWidth = roadStrokePx;
      ctx.stroke();
    }

    // 4. Kerb ranges (amber)
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.6;
    for (const range of project.mainSpline.kerbRanges) {
      const extracted = extractRangeFrames(evaluator, range, 4.0);
      if (extracted.frames.length < 2) continue;
      if (range.side === 'left' || range.side === 'both') {
        drawOffsetPolyline(ctx, extracted.frames, 1, 1.0, activeBounds, cssW, cssH);
      }
      if (range.side === 'right' || range.side === 'both') {
        drawOffsetPolyline(ctx, extracted.frames, -1, 1.0, activeBounds, cssW, cssH);
      }
    }

    // 5. Wall ranges (crimson)
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2.2;
    for (const range of project.mainSpline.wallRanges) {
      const extracted = extractRangeFrames(evaluator, range, 5.0);
      if (extracted.frames.length < 2) continue;
      const setback = range.width ?? 2.6;
      if (range.side === 'left' || range.side === 'both') {
        drawOffsetPolyline(ctx, extracted.frames, 1, setback, activeBounds, cssW, cssH);
      }
      if (range.side === 'right' || range.side === 'both') {
        drawOffsetPolyline(ctx, extracted.frames, -1, setback, activeBounds, cssW, cssH);
      }
    }

    // 6. Linked pit lane (violet)
    if (pitFrames.length >= 2) {
      const pitWidthPx = Math.max(3.5, (project.pitLane?.width ?? 8) * scale);
      ctx.beginPath();
      for (let i = 0; i < pitFrames.length; i += 1) {
        const f = pitFrames[i];
        if (!f) continue;
        const pt = worldToPlanCanvas(f.position[0], f.position[2], activeBounds, cssW, cssH);
        if (i === 0) ctx.moveTo(pt.px, pt.py);
        else ctx.lineTo(pt.px, pt.py);
      }
      ctx.strokeStyle = 'rgba(168, 85, 247, 0.45)';
      ctx.lineWidth = pitWidthPx + 2;
      ctx.stroke();

      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // 7. Main centerline (cyan)
    if (mainFrames.length >= 2) {
      ctx.beginPath();
      for (let i = 0; i < mainFrames.length; i += 1) {
        const f = mainFrames[i];
        if (!f) continue;
        const pt = worldToPlanCanvas(f.position[0], f.position[2], activeBounds, cssW, cssH);
        if (i === 0) ctx.moveTo(pt.px, pt.py);
        else ctx.lineTo(pt.px, pt.py);
      }
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Start / Finish badge at frame 0
      const startFrame = mainFrames[0];
      if (startFrame) {
        const sf = worldToPlanCanvas(
          startFrame.position[0],
          startFrame.position[2],
          activeBounds,
          cssW,
          cssH,
        );
        ctx.fillStyle = '#10b981';
        ctx.fillRect(sf.px - 10, sf.py - 18, 20, 12);
        ctx.fillStyle = '#042f2e';
        ctx.font = 'bold 8px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('S/F', sf.px, sf.py - 12);
      }
    }

    // 8. Control node handles
    const nodes = project.mainSpline.nodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const pt = worldToPlanCanvas(node.x, node.z, activeBounds, cssW, cssH);
      const isSelected = i === selectedNodeIndex;

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(pt.px, pt.py, 10, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(245, 158, 11, 0.24)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(pt.px, pt.py, isSelected ? 6.5 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#f59e0b' : i === 0 ? '#10b981' : '#38bdf8';
      ctx.fill();
      ctx.strokeStyle = '#0b0e13';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = isSelected ? '#fef3c7' : '#cbd5e1';
      ctx.font = isSelected ? 'bold 9px monospace' : '9px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(i), pt.px + 7, pt.py - 3);
    }

    // 9. Scale bar
    const barMeters = gridStep;
    const barPx = Math.max(24, Math.min(100, barMeters * scale));
    const displayMeters = Math.max(1, Math.round(barPx / scale));
    const bx = 12;
    const by = cssH - 12;
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.lineTo(bx + barPx, by - 4);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '9px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${displayMeters} m`, bx + 4, by - 3);

    ctx.restore();
  }, [editData, project, sampled, selectedNodeIndex]);

  useEffect(() => {
    drawPlan();
  }, [drawPlan]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => drawPlan());
    ro.observe(container);
    return () => ro.disconnect();
  }, [drawPlan]);

  useEffect(() => {
    return () => {
      if (draggingNodeRef.current !== null) {
        draggingNodeRef.current = null;
        frozenBoundsRef.current = null;
        useStudioStore.getState().endDragMutation();
      }
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isEditWithTrack) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    const hitIdx = hitTestPlanNodes(
      px,
      py,
      project.mainSpline.nodes,
      sampled.bounds,
      rect.width,
      rect.height,
      14,
    );
    if (hitIdx !== null) {
      const store = useStudioStore.getState();
      store.selectNode(hitIdx);
      store.beginDragMutation();
      draggingNodeRef.current = hitIdx;
      frozenBoundsRef.current = sampled.bounds;
      canvas.setPointerCapture?.(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const idx = draggingNodeRef.current;
    const bounds = frozenBoundsRef.current;
    const canvas = canvasRef.current;
    if (idx === null || !bounds || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const world = planCanvasToWorld(px, py, bounds, rect.width, rect.height);
    useStudioStore.getState().updateNodeDuringDrag(idx, {
      x: Number(world.x.toFixed(2)),
      z: Number(world.z.toFixed(2)),
    });
  };

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingNodeRef.current === null) return;
    draggingNodeRef.current = null;
    frozenBoundsRef.current = null;
    useStudioStore.getState().endDragMutation();
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    drawPlan();
  };

  return (
    <div className="canvas-pane">
      <div className="canvas-pane-header">
        <span>2D Top-Down Plan (XZ)</span>
        <span className="canvas-pane-meta">
          {editData
            ? `${editData.trackLabel}${editData.totalLengthMeters > 0 ? ` · ${Math.round(editData.totalLengthMeters)} m` : ''}${editData.markers.length > 0 ? ` · ${editData.markers.length} AC` : ''}`
            : `${project.mainSpline.closed ? 'Closed' : 'A-to-B'} · ${project.mainSpline.nodes.length} nodes${project.pitLane?.enabled ? ' · Pit' : ''}`}
        </span>
      </div>
      <div ref={containerRef} className="canvas-pane-body">
        <canvas
          ref={canvasRef}
          data-testid="plan-2d-canvas"
          className="editor-2d-canvas"
          aria-label="2D Top-Down Track Plan"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        />
      </div>
    </div>
  );
};
