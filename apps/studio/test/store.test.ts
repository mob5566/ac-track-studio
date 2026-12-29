import { beforeEach, describe, expect, it } from 'vitest';
import { createStarterTemplate } from '@ac-studio/core';
import {
  cloneProject,
  computePitLateralOffset,
  DOMAIN_BOUNDS,
  sanitizeTrackProject,
  selectSelectedNode,
  useStudioStore,
} from '../src/store';

describe('studioStore & validation', () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio('club_circuit');
  });

  it('initializes with club_circuit starter template in create mode', () => {
    const state = useStudioStore.getState();
    expect(state.project.id).toBe('club_circuit');
    expect(state.project.mode).toBe('circuit');
    expect(state.project.mainSpline.closed).toBe(true);
    expect(state.project.mainSpline.nodes.length).toBe(14);
    expect(state.mode).toBe('create');
    expect(state.activeTab).toBe('spline');
    expect(state.autosaveStatus).toBe('idle');
    expect(state.history.past).toHaveLength(0);
    expect(state.history.future).toHaveLength(0);
  });

  it('clamps extreme values and rejects NaN/Infinity without poisoning node state', () => {
    const store = useStudioStore.getState();
    const initial = { ...selectSelectedNode(store)! };

    store.updateNode(0, {
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      z: Number.NEGATIVE_INFINITY,
      width: Number.NaN,
      bankingDeg: Number.NaN,
    });
    const afterInvalid = selectSelectedNode(useStudioStore.getState())!;
    expect(afterInvalid).toEqual(initial);
    // Unchanged state should not push spurious undo history
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    store.updateNode(0, {
      x: 999999,
      y: -9999,
      z: -999999,
      width: 500,
      bankingDeg: -120,
    });
    const clamped = selectSelectedNode(useStudioStore.getState())!;
    expect(clamped.x).toBe(DOMAIN_BOUNDS.coordXZ.max);
    expect(clamped.y).toBe(DOMAIN_BOUNDS.coordY.min);
    expect(clamped.z).toBe(DOMAIN_BOUNDS.coordXZ.min);
    expect(clamped.width).toBe(DOMAIN_BOUNDS.width.max);
    expect(clamped.bankingDeg).toBe(DOMAIN_BOUNDS.bankingDeg.min);
    expect(useStudioStore.getState().autosaveStatus).toBe('saving');
  });

  it('adds and deletes nodes safely while respecting closed (min 3) and open (min 2) bounds', () => {
    const store = useStudioStore.getState();
    const initialCount = store.project.mainSpline.nodes.length;

    store.selectNode(2);
    store.addNode();
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(initialCount + 1);
    expect(useStudioStore.getState().selectedNodeIndex).toBe(3);

    // Delete down to minimum closed loop count (3)
    for (let i = 0; i < 30; i += 1) {
      useStudioStore.getState().deleteSelectedNode();
    }
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(3);
    expect(useStudioStore.getState().selectedNodeIndex).toBeGreaterThanOrEqual(0);
    expect(useStudioStore.getState().selectedNodeIndex).toBeLessThan(3);

    // Toggle to open A-to-B -> allows deleting down to 2 nodes
    useStudioStore.getState().toggleClosedLoop();
    expect(useStudioStore.getState().project.mainSpline.closed).toBe(false);
    expect(useStudioStore.getState().project.mode).toBe('point-to-point');

    useStudioStore.getState().deleteSelectedNode();
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(2);
    // Further delete is a safe no-op
    useStudioStore.getState().deleteSelectedNode();
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(2);

    // Re-closing a 2-node spline synthesizes a safe 3rd node
    useStudioStore.getState().toggleClosedLoop();
    expect(useStudioStore.getState().project.mainSpline.closed).toBe(true);
    expect(useStudioStore.getState().project.mode).toBe('circuit');
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(3);
  });

  it('supports full immutable undo/redo including drag coalescing and customTextures Uint8Array preservation', () => {
    // Attach binary custom texture to verify Uint8Array survives deep clone & history
    const customBytes = new Uint8Array([1, 2, 3, 4, 5, 250, 255]);
    const seeded = createStarterTemplate('club_circuit');
    seeded.customTextures = {
      custom_road: {
        filename: 'custom_road.png',
        slot: 'road',
        mimeType: 'image/png',
        data: customBytes,
      },
    };
    useStudioStore.getState().loadProjectFromActrack(seeded);
    const baseX = useStudioStore.getState().project.mainSpline.nodes[0]!.x;

    // Coalesced drag mutation creates a single undo entry
    useStudioStore.getState().beginDragMutation();
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 5 });
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 12 });
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 20 });
    useStudioStore.getState().endDragMutation();

    expect(useStudioStore.getState().history.past).toHaveLength(1);
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 20);

    // Add kerb, add wall, toggle pit lane
    const kerbCount0 = useStudioStore.getState().project.mainSpline.kerbRanges.length;
    const wallCount0 = useStudioStore.getState().project.mainSpline.wallRanges.length;
    useStudioStore.getState().addKerbRange();
    useStudioStore.getState().addWallRange();
    useStudioStore.getState().togglePitLane();

    expect(useStudioStore.getState().project.mainSpline.kerbRanges.length).toBe(kerbCount0 + 1);
    expect(useStudioStore.getState().project.mainSpline.wallRanges.length).toBe(wallCount0 + 1);
    expect(useStudioStore.getState().project.pitLane?.enabled).toBe(false);

    // Undo all 4 operations
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.pitLane?.enabled).toBe(true);
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.wallRanges.length).toBe(wallCount0);
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.kerbRanges.length).toBe(kerbCount0);
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX);

    // Binary Uint8Array survived history untouched
    const restoredTex = useStudioStore.getState().project.customTextures?.custom_road?.data;
    expect(restoredTex).toBeInstanceOf(Uint8Array);
    expect(Array.from(restoredTex!)).toEqual([1, 2, 3, 4, 5, 250, 255]);

    // Redo restores drag & kerb
    useStudioStore.getState().redo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 20);
    useStudioStore.getState().redo();
    expect(useStudioStore.getState().project.mainSpline.kerbRanges.length).toBe(kerbCount0 + 1);

    // Verify cloneProject isolates Uint8Array mutations
    const copy = cloneProject(useStudioStore.getState().project);
    copy.customTextures!.custom_road!.data[0] = 99;
    expect(useStudioStore.getState().project.customTextures!.custom_road!.data[0]).toBe(1);
  });

  it('re-synthesizes linked pit-lane nodes when pit config changes and syncs uiMeta.pitboxes', () => {
    useStudioStore.getState().loadTemplate('alpine_hillclimb');
    expect(useStudioStore.getState().project.pitLane?.enabled).toBe(false);
    expect(useStudioStore.getState().project.pitLane?.nodes).toHaveLength(0);

    useStudioStore.getState().togglePitLane();
    const enabledPit = useStudioStore.getState().project.pitLane!;
    expect(enabledPit.enabled).toBe(true);
    expect(enabledPit.nodes.length).toBe(5);

    const beforeMid = { ...enabledPit.nodes[2]! };
    useStudioStore.getState().updatePitLane({
      side: 'left',
      lateralOffset: 24,
      stallCount: 16,
      width: 10,
    });

    const updated = useStudioStore.getState().project;
    expect(updated.pitLane?.side).toBe('left');
    expect(updated.pitLane?.width).toBe(10);
    expect(updated.pitLane?.stallCount).toBe(16);
    expect(updated.uiMeta.pitboxes).toBe('16');
    expect(updated.pitLane?.nodes.length).toBe(5);
    expect(updated.pitLane!.nodes[2]!.x).not.toBeCloseTo(beforeMid.x, 1);

    const measuredOffset = computePitLateralOffset(updated.mainSpline, updated.pitLane);
    expect(measuredOffset).toBeGreaterThan(18);
  });

  it('loads all 3 starter templates cleanly and resets flythrough + history', () => {
    useStudioStore.getState().toggleFlythrough();
    expect(useStudioStore.getState().isFlythroughActive).toBe(true);
    useStudioStore.getState().addNode();
    expect(useStudioStore.getState().history.past.length).toBe(1);

    useStudioStore.getState().loadTemplate('banked_oval');
    const oval = useStudioStore.getState();
    expect(oval.project.id).toBe('banked_oval');
    expect(oval.isFlythroughActive).toBe(false);
    expect(oval.history.past).toHaveLength(0);
    expect(oval.selectedNodeIndex).toBe(0);

    useStudioStore.getState().loadTemplate('alpine_hillclimb');
    const hill = useStudioStore.getState();
    expect(hill.project.id).toBe('alpine_hillclimb');
    expect(hill.project.mode).toBe('point-to-point');
    expect(hill.project.mainSpline.closed).toBe(false);
  });

  it('keeps autosaveStatus at saved when endDragMutation runs after debounced save already completed (Defect #1)', () => {
    const store = useStudioStore.getState();
    const baseX = store.project.mainSpline.nodes[0]!.x;

    store.beginDragMutation();
    store.updateNodeDuringDrag(0, { x: baseX + 15 });
    expect(useStudioStore.getState().autosaveStatus).toBe('saving');

    // Simulate debounced IndexedDB save completing while drag is still held (>150ms)
    useStudioStore.getState().setAutosaveStatus('saved', null);
    expect(useStudioStore.getState().autosaveStatus).toBe('saved');

    // Releasing pointer must NOT revert autosaveStatus back to 'saving'
    useStudioStore.getState().endDragMutation();
    expect(useStudioStore.getState().autosaveStatus).toBe('saved');
    expect(useStudioStore.getState().history.past).toHaveLength(1);
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 15);
  });

  it('maintains undo/redo integrity when undo, redo, or commitMutation occur mid-drag and on no-op drags (Defect #5)', () => {
    const baseX = useStudioStore.getState().project.mainSpline.nodes[0]!.x;

    // 1. beginDragMutation + endDragMutation without modification is a clean no-op
    useStudioStore.getState().beginDragMutation();
    useStudioStore.getState().endDragMutation();
    expect(useStudioStore.getState().history.past).toHaveLength(0);
    expect(useStudioStore.getState().autosaveStatus).toBe('idle');

    // 2. undo() called mid-drag reverts the in-progress drag and clears drag state
    useStudioStore.getState().beginDragMutation();
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 25 });
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 25);

    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX);
    expect(useStudioStore.getState().history.future).toHaveLength(1);

    // Late pointerup endDragMutation() must not corrupt history
    useStudioStore.getState().endDragMutation();
    expect(useStudioStore.getState().history.past).toHaveLength(0);
    expect(useStudioStore.getState().history.future).toHaveLength(1);

    // Redo restores the undone drag
    useStudioStore.getState().redo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 25);
    expect(useStudioStore.getState().history.past).toHaveLength(1);

    // 3. commitMutation() called mid-drag flushes the drag snapshot before applying the mutation
    const countBefore = useStudioStore.getState().project.mainSpline.nodes.length;
    useStudioStore.getState().beginDragMutation();
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 50 });
    useStudioStore.getState().addNode();
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(countBefore + 1);
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 50);

    // Late endDragMutation is a no-op
    useStudioStore.getState().endDragMutation();

    // First undo reverts addNode (keeps dragged x = baseX + 50)
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(countBefore);
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 50);

    // Second undo reverts the drag (back to baseX + 25)
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 25);

    // 4. redo() called mid-drag flushes drag snapshot onto past and clears future safely
    useStudioStore.getState().beginDragMutation();
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 75 });
    useStudioStore.getState().redo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 75);
    expect(useStudioStore.getState().history.future).toHaveLength(0);
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX + 25);
  });

  it('sanitizes partial/corrupted payloads missing uiMeta/surfaces/null entries and normalizes closed->open pit lanes (Defect #6)', () => {
    const partialPayload = {
      schemaVersion: 1,
      id: 'partial_track',
      mode: 'circuit',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      mainSpline: {
        closed: true,
        nodes: [
          null,
          { id: 'n0', x: 0, y: 0, z: 0, width: 12, bankingDeg: 0 },
          'bad-entry',
          { id: 'n1', x: 100, y: 0, z: 0, width: 12, bankingDeg: 0 },
          { id: 'n2', x: 50, y: 0, z: 100, width: 12, bankingDeg: 0 },
        ],
        kerbRanges: [null, { id: 'k0', startT: 0.1, endT: 0.2, side: 'right' }, 42],
        wallRanges: [undefined, { id: 'w0', startT: 0.3, endT: 0.5, side: 'left' }],
      },
      pitLane: {
        enabled: true,
        entryT: 0.9,
        exitT: 0.1,
        side: 'right',
        width: 8,
        stallCount: 6,
        stallSpacing: 12,
        nodes: [null, { id: 'p0', x: 10, y: 0, z: 10, width: 8, bankingDeg: 0 }],
      },
    } as unknown as ReturnType<typeof createStarterTemplate>;

    const sanitized = sanitizeTrackProject(partialPayload);
    expect(sanitized.name).toBe('partial_track');
    expect(sanitized.surfaces.length).toBeGreaterThan(0);
    expect(sanitized.uiMeta).toBeDefined();
    expect(sanitized.uiMeta.name).toBe('partial_track');
    expect(sanitized.uiMeta.pitboxes).toBe('6');
    expect(sanitized.mainSpline.nodes).toHaveLength(3);
    expect(sanitized.mainSpline.kerbRanges).toHaveLength(1);
    expect(sanitized.mainSpline.wallRanges).toHaveLength(1);

    // Loading sanitized payload and toggling closed-loop & pit-lane never throws
    useStudioStore.getState().loadProjectFromActrack(partialPayload);
    expect(() => useStudioStore.getState().toggleClosedLoop()).not.toThrow();
    expect(() => useStudioStore.getState().togglePitLane()).not.toThrow();

    // Verify club_circuit closed -> open normalizes wrap-around pit lane (entryT >= exitT -> 0.05..0.25)
    useStudioStore.getState().loadTemplate('club_circuit');
    const clubBefore = useStudioStore.getState().project;
    expect(clubBefore.mainSpline.closed).toBe(true);
    expect(clubBefore.pitLane?.enabled).toBe(true);
    expect(clubBefore.pitLane!.entryT).toBeGreaterThan(clubBefore.pitLane!.exitT);

    useStudioStore.getState().toggleClosedLoop();
    const clubOpen = useStudioStore.getState().project;
    expect(clubOpen.mainSpline.closed).toBe(false);
    expect(clubOpen.pitLane?.enabled).toBe(true);
    expect(clubOpen.pitLane!.entryT).toBe(0.05);
    expect(clubOpen.pitLane!.exitT).toBe(0.25);
    expect(clubOpen.pitLane!.nodes).toHaveLength(5);

    // Verify updatePitLane on open spline swaps inverted entryT > exitT and separates equal values
    useStudioStore.getState().updatePitLane({ entryT: 0.72, exitT: 0.22 });
    expect(useStudioStore.getState().project.pitLane!.entryT).toBeCloseTo(0.22, 3);
    expect(useStudioStore.getState().project.pitLane!.exitT).toBeCloseTo(0.72, 3);

    useStudioStore.getState().updatePitLane({ entryT: 0.5, exitT: 0.5 });
    const sepPit = useStudioStore.getState().project.pitLane!;
    expect(sepPit.exitT - sepPit.entryT).toBeGreaterThanOrEqual(0.01);
  });

  it('coalesces keystroke edits into a single undo entry and rolls back cleanly on cancelCoalescedEdit (Iter-3 Defect #1)', () => {
    const baseX = useStudioStore.getState().project.mainSpline.nodes[0]!.x;

    // Seed an existing history future stack by doing one mutation + undo
    useStudioStore.getState().addNode();
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().history.past).toHaveLength(0);
    expect(useStudioStore.getState().history.future).toHaveLength(1);

    // 1. Typing "9" -> "99" -> "999" creates ONLY 1 undo entry; cancelCoalescedEdit rolls back state AND history
    useStudioStore.getState().beginCoalescedEdit();
    useStudioStore.getState().updateNode(0, { x: 9 });
    expect(useStudioStore.getState().history.past).toHaveLength(1);
    expect(useStudioStore.getState().history.future).toHaveLength(0);
    useStudioStore.getState().updateNode(0, { x: 99 });
    useStudioStore.getState().updateNode(0, { x: 999 });
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(999);
    expect(useStudioStore.getState().history.past).toHaveLength(1);

    useStudioStore.getState().cancelCoalescedEdit();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX);
    expect(useStudioStore.getState().history.past).toHaveLength(0);
    expect(useStudioStore.getState().history.future).toHaveLength(1);

    // 2. Unmodified coalesced session cancel does NOT touch projectRevision or autosaveStatus
    useStudioStore.getState().setAutosaveStatus('saved', null);
    const revBefore = useStudioStore.getState().projectRevision;
    useStudioStore.getState().beginCoalescedEdit();
    useStudioStore.getState().cancelCoalescedEdit();
    expect(useStudioStore.getState().projectRevision).toBe(revBefore);
    expect(useStudioStore.getState().autosaveStatus).toBe('saved');

    // 3. Typing "9" -> "99" -> "999" and ending session leaves 1 single undo entry and preserves 'saved' status
    useStudioStore.getState().beginCoalescedEdit();
    useStudioStore.getState().updateNode(0, { x: 9 });
    useStudioStore.getState().updateNode(0, { x: 99 });
    useStudioStore.getState().updateNode(0, { x: 999 });
    useStudioStore.getState().setAutosaveStatus('saved', null);
    useStudioStore.getState().endCoalescedEdit();
    expect(useStudioStore.getState().autosaveStatus).toBe('saved');
    expect(useStudioStore.getState().history.past).toHaveLength(1);

    // Single undo restores exact pre-focus value
    useStudioStore.getState().undo();
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(baseX);
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    // 4. Coalescing also applies to updatePitLane, updateKerbRange, and updateWallRange
    const pitWidthBefore = useStudioStore.getState().project.pitLane!.width;
    useStudioStore.getState().beginCoalescedEdit();
    useStudioStore.getState().updatePitLane({ width: 12 });
    useStudioStore.getState().updatePitLane({ width: 15 });
    expect(useStudioStore.getState().history.past).toHaveLength(1);
    useStudioStore.getState().cancelCoalescedEdit();
    expect(useStudioStore.getState().project.pitLane!.width).toBe(pitWidthBefore);
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    const kerbWidthBefore = useStudioStore.getState().project.mainSpline.kerbRanges[0]!.width;
    useStudioStore.getState().beginCoalescedEdit();
    useStudioStore.getState().updateKerbRange(0, { width: 1.5 });
    useStudioStore.getState().updateKerbRange(0, { width: 2.2 });
    expect(useStudioStore.getState().history.past).toHaveLength(1);
    useStudioStore.getState().cancelCoalescedEdit();
    expect(useStudioStore.getState().project.mainSpline.kerbRanges[0]!.width).toBe(kerbWidthBefore);
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    const wallHeightBefore = useStudioStore.getState().project.mainSpline.wallRanges[0]!.height;
    useStudioStore.getState().beginCoalescedEdit();
    useStudioStore.getState().updateWallRange(0, { height: 2.0 });
    useStudioStore.getState().updateWallRange(0, { height: 3.5 });
    expect(useStudioStore.getState().history.past).toHaveLength(1);
    useStudioStore.getState().cancelCoalescedEdit();
    expect(useStudioStore.getState().project.mainSpline.wallRanges[0]!.height).toBe(wallHeightBefore);
    expect(useStudioStore.getState().history.past).toHaveLength(0);
  });

  it('re-synthesizes pit-lane nodes across 3-step disable -> open -> re-enable and guards malformed surfaces/customTextures', () => {
    // 1. 3-step disable -> open -> re-enable on club_circuit
    useStudioStore.getState().loadTemplate('club_circuit');
    const initialNodes = useStudioStore.getState().project.pitLane!.nodes.map((n) => ({ ...n }));
    expect(useStudioStore.getState().project.pitLane!.entryT).toBeGreaterThan(
      useStudioStore.getState().project.pitLane!.exitT,
    );

    useStudioStore.getState().togglePitLane(); // disable
    expect(useStudioStore.getState().project.pitLane!.enabled).toBe(false);
    useStudioStore.getState().toggleClosedLoop(); // open A-to-B
    expect(useStudioStore.getState().project.mainSpline.closed).toBe(false);
    useStudioStore.getState().togglePitLane(); // re-enable

    const resynthPit = useStudioStore.getState().project.pitLane!;
    expect(resynthPit.enabled).toBe(true);
    expect(resynthPit.entryT).toBe(0.05);
    expect(resynthPit.exitT).toBe(0.25);
    expect(resynthPit.nodes).toHaveLength(5);
    // Nodes must be newly synthesized along [0.05, 0.25], NOT stale wrap-around coordinates
    const movedAny = resynthPit.nodes.some(
      (n, idx) =>
        Math.hypot(n.x - initialNodes[idx]!.x, n.z - initialNodes[idx]!.z) > 10,
    );
    expect(movedAny).toBe(true);
    const offset = computePitLateralOffset(useStudioStore.getState().project.mainSpline, resynthPit);
    expect(offset).toBeGreaterThan(8);
    expect(offset).toBeLessThan(25);

    // 2. Hostile surfaces & malformed customTextures entries in sanitizeTrackProject / cloneProject
    const hostile = {
      ...createStarterTemplate('club_circuit'),
      surfaces: [null, 'bad_surface', { key: '   ' }, 123],
      customTextures: {
        badNull: null,
        badData: { filename: 'bad.png', slot: 'road', mimeType: 'image/png', data: 'not-bytes' },
        goodTex: {
          filename: 'good.png',
          slot: 'road',
          mimeType: 'image/png',
          data: new Uint8Array([10, 20, 30]),
        },
      },
    } as unknown as ReturnType<typeof createStarterTemplate>;

    const cloned = cloneProject(hostile);
    expect(Object.keys(cloned.customTextures ?? {})).toEqual(['goodTex']);
    expect(Array.from(cloned.customTextures!.goodTex!.data)).toEqual([10, 20, 30]);

    const sanitized = sanitizeTrackProject(hostile);
    expect(sanitized.surfaces.length).toBeGreaterThan(0);
    expect(sanitized.surfaces.every((s) => typeof s.key === 'string' && s.key.trim().length > 0)).toBe(true);
  });
});
