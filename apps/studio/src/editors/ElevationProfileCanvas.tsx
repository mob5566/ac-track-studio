import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { sampleTrackSpline } from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import {
  ELEVATION_PADDING,
  canvasPyToElevationY,
  computeElevationStats,
  computeNodeNormalizedT,
  elevationYToCanvasPy,
  type ElevationStats,
} from './canvas-utils';
import { extractEditMode2dData } from './edit-mode-2d';

export const ElevationProfileCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingNodeRef = useRef<number | null>(null);
  const frozenStatsRef = useRef<ElevationStats | null>(null);

  const mode = useStudioStore((s) => s.mode);
  const project = useStudioStore((s) => s.project);
  const projectRevision = useStudioStore((s) => s.projectRevision);
  const selectedNodeIndex = useStudioStore((s) => s.selectedNodeIndex);
  const existingBundle = useStudioStore((s) => s.m4.existingBundle);
  const kn5Scene = useStudioStore((s) => s.m4.kn5Scene);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const bundleRevision = useStudioStore((s) => s.m4.bundleRevision);
  const overlayObjects = useStudioStore((s) => s.m4.overlayObjects);

  const isEditWithTrack =
    mode === 'edit' && (existingBundle !== null || kn5Scene !== null || kn5Encrypted);

  const editData = useMemo(() => {
    if (!isEditWithTrack) return null;
    return extractEditMode2dData(existingBundle, kn5Scene, overlayObjects);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditWithTrack, existingBundle, existingBundle?.layoutId, kn5Scene, bundleRevision, overlayObjects]);

  const telemetry = useMemo(() => {
    const frames = sampleTrackSpline(project.mainSpline, 6.0);
    const stats = computeElevationStats(frames);
    const nodeTs = computeNodeNormalizedT(project.mainSpline.nodes, project.mainSpline.closed);
    return { frames, stats, nodeTs };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, projectRevision]);

  const drawGraph = useCallback(() => {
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

    const plotLeft = ELEVATION_PADDING.left;
    const plotRight = cssW - ELEVATION_PADDING.right;
    const plotTop = ELEVATION_PADDING.top;
    const plotBottom = cssH - ELEVATION_PADDING.bottom;
    const plotW = Math.max(20, plotRight - plotLeft);
    const plotH = Math.max(20, plotBottom - plotTop);

    if (editData) {
      ctx.fillStyle = '#0c1118';
      ctx.fillRect(0, 0, cssW, cssH);

      const pts = editData.aiPoints;
      if (pts.length < 2) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('No fast_lane.ai in active layout (elevation unavailable)', cssW / 2, cssH / 2);
        ctx.restore();
        return;
      }

      let minY = Infinity;
      let maxY = -Infinity;
      let minBank = -12;
      let maxBank = 12;
      for (const p of pts) {
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (p.camberDeg < minBank) minBank = p.camberDeg;
        if (p.camberDeg > maxBank) maxBank = p.camberDeg;
      }
      const yPad = Math.max(1, (maxY - minY) * 0.15);
      const yLo = minY - yPad;
      const yHi = maxY + yPad;
      const tToPxEdit = (t: number) => plotLeft + Math.min(1, Math.max(0, t)) * plotW;
      const yToPyEdit = (y: number) =>
        plotTop + (1 - (y - yLo) / Math.max(1e-4, yHi - yLo)) * plotH;
      const bankToPyEdit = (deg: number) =>
        plotTop + (1 - (deg - minBank) / Math.max(1e-4, maxBank - minBank)) * plotH;

      // Grid + Y ticks
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.42)';
      ctx.lineWidth = 1;
      ctx.font = '9px monospace';
      for (let i = 0; i <= 4; i += 1) {
        const frac = i / 4;
        const py = plotTop + frac * plotH;
        ctx.beginPath();
        ctx.moveTo(plotLeft, py);
        ctx.lineTo(plotRight, py);
        ctx.stroke();
        const yVal = yHi - frac * (yHi - yLo);
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${yVal.toFixed(1)}m`, plotLeft - 4, py);
      }

      // Camber curve (amber dashed)
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.78)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i]!;
        const px = tToPxEdit(p.t);
        const py = bankToPyEdit(p.camberDeg);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();

      // Elevation curve (cyan fill + stroke)
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i]!;
        const px = tToPxEdit(p.t);
        const py = yToPyEdit(p.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.lineTo(plotRight, plotBottom);
      ctx.lineTo(plotLeft, plotBottom);
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.fill();

      ctx.restore();
      return;
    }

    const stats = frozenStatsRef.current ?? telemetry.stats;
    const { frames, nodeTs } = telemetry;

    const tToPx = (t: number) => plotLeft + Math.min(1, Math.max(0, t)) * plotW;
    const yToPy = (y: number) => elevationYToCanvasPy(y, stats, cssH);
    const bankToPy = (bankDeg: number) => {
      const norm =
        (bankDeg - stats.minBankDeg) /
        Math.max(1e-4, stats.maxBankDeg - stats.minBankDeg);
      return plotTop + (1 - norm) * plotH;
    };

    // 1. Backdrop
    ctx.fillStyle = '#0c1118';
    ctx.fillRect(0, 0, cssW, cssH);

    // 2. Grid lines & axis ticks
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.42)';
    ctx.lineWidth = 1;
    const yTicks = 4;
    ctx.font = '9px monospace';
    for (let i = 0; i <= yTicks; i += 1) {
      const frac = i / yTicks;
      const py = plotTop + frac * plotH;
      ctx.beginPath();
      ctx.moveTo(plotLeft, py);
      ctx.lineTo(plotRight, py);
      ctx.stroke();

      // Left axis: Elevation Y (m)
      const elevVal = stats.maxY - frac * (stats.maxY - stats.minY);
      ctx.fillStyle = '#67e8f9';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${elevVal.toFixed(0)}m`, plotLeft - 5, py);

      // Right axis: Banking (deg)
      const bankVal = stats.maxBankDeg - frac * (stats.maxBankDeg - stats.minBankDeg);
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'left';
      ctx.fillText(`${bankVal > 0 ? '+' : ''}${bankVal.toFixed(0)}°`, plotRight + 5, py);
    }

    // Vertical progress ticks (0%, 25%, 50%, 75%, 100%)
    for (let i = 0; i <= 4; i += 1) {
      const t = i / 4;
      const px = tToPx(t);
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.3)';
      ctx.beginPath();
      ctx.moveTo(px, plotTop);
      ctx.lineTo(px, plotBottom);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${Math.round(t * 100)}%`, px, plotBottom + 5);
    }

    // Banking 0-degree reference line
    const zeroBankPy = bankToPy(0);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotLeft, zeroBankPy);
    ctx.lineTo(plotRight, zeroBankPy);
    ctx.stroke();
    ctx.restore();

    if (frames.length >= 2) {
      // 3. Elevation area fill + curve (Cyan)
      ctx.beginPath();
      for (let i = 0; i < frames.length; i += 1) {
        const f = frames[i];
        if (!f) continue;
        const px = tToPx(f.t);
        const py = yToPy(f.position[1]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.lineTo(tToPx(1), plotBottom);
      ctx.lineTo(tToPx(0), plotBottom);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
      grad.addColorStop(0, 'rgba(6, 182, 212, 0.34)');
      grad.addColorStop(1, 'rgba(6, 182, 212, 0.03)');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < frames.length; i += 1) {
        const f = frames[i];
        if (!f) continue;
        const px = tToPx(f.t);
        const py = yToPy(f.position[1]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = '#06b6d4';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 4. Banking curve (Amber)
      ctx.beginPath();
      for (let i = 0; i < frames.length; i += 1) {
        const f = frames[i];
        if (!f) continue;
        const px = tToPx(f.t);
        const py = bankToPy((f.bankingRad * 180) / Math.PI);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.75;
      ctx.stroke();
    }

    // 5. Control node markers along elevation curve
    const nodes = project.mainSpline.nodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const t = nodeTs[i] ?? 0;
      const px = tToPx(t);
      const py = yToPy(node.y);
      const isSelected = i === selectedNodeIndex;

      if (isSelected) {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, plotTop);
        ctx.lineTo(px, plotBottom);
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(px, py, isSelected ? 5.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#f59e0b' : '#38bdf8';
      ctx.fill();
      ctx.strokeStyle = '#0b0e13';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // 6. Selected node readout pill
    const selNode = nodes[selectedNodeIndex];
    if (selNode) {
      const pillText = `Node #${selectedNodeIndex} · Y: ${selNode.y.toFixed(1)}m · Bank: ${selNode.bankingDeg.toFixed(1)}°`;
      ctx.font = '600 9px monospace';
      const textW = ctx.measureText(pillText).width;
      const pillW = textW + 12;
      const pillX = Math.min(plotRight - pillW, plotLeft + 6);
      const pillY = 4;
      ctx.fillStyle = 'rgba(15, 20, 28, 0.9)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
      ctx.lineWidth = 1;
      ctx.fillRect(pillX, pillY, pillW, 15);
      ctx.strokeRect(pillX, pillY, pillW, 15);
      ctx.fillStyle = '#fef3c7';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, pillX + 6, pillY + 7.5);
    }

    ctx.restore();
  }, [editData, project, telemetry, selectedNodeIndex]);

  useEffect(() => {
    drawGraph();
  }, [drawGraph]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => drawGraph());
    ro.observe(container);
    return () => ro.disconnect();
  }, [drawGraph]);

  useEffect(() => {
    return () => {
      if (draggingNodeRef.current !== null) {
        draggingNodeRef.current = null;
        frozenStatsRef.current = null;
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

    const plotLeft = ELEVATION_PADDING.left;
    const plotW = Math.max(20, rect.width - ELEVATION_PADDING.left - ELEVATION_PADDING.right);

    let bestIdx: number | null = null;
    let bestDistSq = 16 * 16;
    const nodes = project.mainSpline.nodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const nx = plotLeft + (telemetry.nodeTs[i] ?? 0) * plotW;
      const ny = elevationYToCanvasPy(node.y, telemetry.stats, rect.height);
      const dSq = (nx - px) ** 2 + (ny - py) ** 2;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    if (bestIdx !== null) {
      const store = useStudioStore.getState();
      store.selectNode(bestIdx);
      store.beginDragMutation();
      draggingNodeRef.current = bestIdx;
      frozenStatsRef.current = telemetry.stats;
      canvas.setPointerCapture?.(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const idx = draggingNodeRef.current;
    const stats = frozenStatsRef.current;
    const canvas = canvasRef.current;
    if (idx === null || !stats || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const py = e.clientY - rect.top;
    const nextY = canvasPyToElevationY(py, stats, rect.height);
    useStudioStore.getState().updateNodeDuringDrag(idx, {
      y: Number(nextY.toFixed(2)),
    });
  };

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingNodeRef.current === null) return;
    draggingNodeRef.current = null;
    frozenStatsRef.current = null;
    useStudioStore.getState().endDragMutation();
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    drawGraph();
  };

  return (
    <div className="canvas-pane">
      <div className="canvas-pane-header">
        <span>Elevation (m) &amp; Banking (°) Profile</span>
        <span className="canvas-pane-meta">
          {editData
            ? `${editData.trackLabel}${editData.totalLengthMeters > 0 ? ` · ${Math.round(editData.totalLengthMeters)} m (AI line)` : ' · No AI line'}`
            : `${Math.round(telemetry.stats.totalLength)} m · Drag node vertically for Y`}
        </span>
      </div>
      <div ref={containerRef} className="canvas-pane-body">
        <canvas
          ref={canvasRef}
          data-testid="elevation-profile-canvas"
          className="editor-2d-canvas"
          aria-label="Elevation and Banking Profile Graph"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        />
      </div>
    </div>
  );
};
