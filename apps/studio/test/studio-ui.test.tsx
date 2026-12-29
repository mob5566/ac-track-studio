import 'fake-indexeddb/auto';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';
import { clearAutosaveProject } from '../src/persistence';
import { useStudioStore } from '../src/store';

describe('Studio App UI Contracts & Interactive Flows', () => {
  beforeEach(async () => {
    // jsdom has no WebGL2/Canvas2D implementation; return null cleanly to test fallback
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    await clearAutosaveProject();
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders all mandatory data-testids, canvases, toggle attributes, and 8 panel tabs', () => {
    render(<App />);

    expect(screen.getByTestId('studio-app')).toBeTruthy();
    expect(screen.getByTestId('viewport-canvas')).toBeTruthy();
    expect(screen.getByTestId('plan-2d-canvas')).toBeTruthy();
    expect(screen.getByTestId('elevation-profile-canvas')).toBeTruthy();

    expect(screen.getByTestId('mode-create-btn').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('mode-edit-btn').getAttribute('aria-pressed')).toBe('false');

    const templateSelect = screen.getByTestId('template-select') as HTMLSelectElement;
    const optionValues = Array.from(templateSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(['club_circuit', 'alpine_hillclimb', 'banked_oval']);
    expect(screen.getByTestId('template-load-btn')).toBeTruthy();

    expect(screen.getByTestId('btn-save-actrack')).toBeTruthy();
    expect(screen.getByTestId('input-load-actrack')).toBeTruthy();
    expect(screen.getByTestId('autosave-status')).toBeTruthy();

    // All 4 required toggle controls expose both aria-pressed and data-active
    for (const id of [
      'toggle-closed-loop',
      'toggle-pit-lane',
      'toggle-physics-overlay',
      'btn-flythrough-preview',
    ]) {
      const el = screen.getByTestId(id);
      expect(['true', 'false']).toContain(el.getAttribute('aria-pressed'));
      expect(el.getAttribute('data-active')).toBe(el.getAttribute('aria-pressed'));
    }

    // Spline authoring & node inspector inputs
    expect(screen.getByTestId('btn-add-node')).toBeTruthy();
    expect(screen.getByTestId('btn-delete-node')).toBeTruthy();
    expect(screen.getByTestId('btn-undo')).toBeTruthy();
    expect(screen.getByTestId('btn-redo')).toBeTruthy();
    expect(screen.getByTestId('node-inspector-x')).toBeTruthy();
    expect(screen.getByTestId('node-inspector-y')).toBeTruthy();
    expect(screen.getByTestId('node-inspector-z')).toBeTruthy();
    expect(screen.getByTestId('node-inspector-width')).toBeTruthy();
    expect(screen.getByTestId('node-inspector-banking')).toBeTruthy();
    expect(screen.getByTestId('btn-add-kerb-range')).toBeTruthy();
    expect(screen.getByTestId('btn-add-wall-range')).toBeTruthy();

    // All 8 panel tabs
    for (const tab of [
      'tab-spline',
      'tab-outliner',
      'tab-surfaces',
      'tab-ui-meta',
      'tab-models',
      'tab-ai',
      'tab-csp',
      'tab-validator',
    ]) {
      expect(screen.getByTestId(tab)).toBeTruthy();
    }
    expect(screen.getByTestId('tab-spline').getAttribute('aria-selected')).toBe('true');
  });

  it('mutates state through toggles, node add/delete, inspector clamping, kerb/wall painter, undo/redo, and IndexedDB autosave', async () => {
    render(<App />);

    // Toggle physics overlay & flythrough
    const physBtn = screen.getByTestId('toggle-physics-overlay');
    expect(physBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(physBtn);
    expect(physBtn.getAttribute('aria-pressed')).toBe('true');
    expect(physBtn.getAttribute('data-active')).toBe('true');

    const flyBtn = screen.getByTestId('btn-flythrough-preview');
    expect(flyBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(flyBtn);
    expect(flyBtn.getAttribute('aria-pressed')).toBe('true');
    expect(flyBtn.getAttribute('data-active')).toBe('true');

    // Toggle closed-loop & pit-lane
    const closedBtn = screen.getByTestId('toggle-closed-loop');
    expect(closedBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(closedBtn);
    expect(closedBtn.getAttribute('aria-pressed')).toBe('false');
    expect(closedBtn.getAttribute('data-active')).toBe('false');
    expect(useStudioStore.getState().project.mode).toBe('point-to-point');

    const pitBtn = screen.getByTestId('toggle-pit-lane');
    expect(pitBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pitBtn);
    expect(pitBtn.getAttribute('aria-pressed')).toBe('false');
    expect(pitBtn.getAttribute('data-active')).toBe('false');

    // Add & delete node via UI buttons
    const countBefore = useStudioStore.getState().project.mainSpline.nodes.length;
    fireEvent.click(screen.getByTestId('btn-add-node'));
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(countBefore + 1);
    fireEvent.click(screen.getByTestId('btn-delete-node'));
    expect(useStudioStore.getState().project.mainSpline.nodes.length).toBe(countBefore);

    // Edit node inspector width with out-of-bounds value -> clamped to 60 immediately
    const widthInput = screen.getByTestId('node-inspector-width') as HTMLInputElement;
    fireEvent.change(widthInput, { target: { value: '150' } });
    expect(
      useStudioStore.getState().project.mainSpline.nodes[
        useStudioStore.getState().selectedNodeIndex
      ]!.width,
    ).toBe(60);

    // Autosave immediately enters pending 'saving', then transitions to 'saved' after tx.oncomplete
    expect(screen.getByTestId('autosave-status').getAttribute('data-status')).toBe('saving');
    await waitFor(
      () => {
        expect(screen.getByTestId('autosave-status').getAttribute('data-status')).toBe('saved');
      },
      { timeout: 2000 },
    );

    // Add kerb & wall ranges via buttons
    const kerbsBefore = useStudioStore.getState().project.mainSpline.kerbRanges.length;
    const wallsBefore = useStudioStore.getState().project.mainSpline.wallRanges.length;
    fireEvent.click(screen.getByTestId('btn-add-kerb-range'));
    fireEvent.click(screen.getByTestId('btn-add-wall-range'));
    expect(useStudioStore.getState().project.mainSpline.kerbRanges.length).toBe(kerbsBefore + 1);
    expect(useStudioStore.getState().project.mainSpline.wallRanges.length).toBe(wallsBefore + 1);

    // Undo restores wall count
    fireEvent.click(screen.getByTestId('btn-undo'));
    expect(useStudioStore.getState().project.mainSpline.wallRanges.length).toBe(wallsBefore);

    // Redo reapplies wall
    fireEvent.click(screen.getByTestId('btn-redo'));
    expect(useStudioStore.getState().project.mainSpline.wallRanges.length).toBe(wallsBefore + 1);
  });

  it('switches starter templates, switches modes/tabs, and renders custom M4 panel extension slots', () => {
    render(
      <App
        extensions={{
          panelSlots: {
            outliner: () => <div data-testid="custom-m4-outliner">M4 Outliner Active</div>,
          },
        }}
      />,
    );

    fireEvent.change(screen.getByTestId('template-select'), {
      target: { value: 'alpine_hillclimb' },
    });
    fireEvent.click(screen.getByTestId('template-load-btn'));
    expect(useStudioStore.getState().project.id).toBe('alpine_hillclimb');
    expect(screen.getByTestId('toggle-closed-loop').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('mode-edit-btn'));
    expect(screen.getByTestId('mode-edit-btn').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('custom-m4-outliner')).toBeTruthy();

    fireEvent.click(screen.getByTestId('tab-surfaces'));
    expect(screen.getByTestId('panel-slot-surfaces')).toBeTruthy();
  });

  it('keeps autosave-status at saved after drag >150ms and cancels NumericInput edits cleanly on Escape', async () => {
    render(<App />);

    const baseX = useStudioStore.getState().project.mainSpline.nodes[0]!.x;
    useStudioStore.getState().beginDragMutation();
    useStudioStore.getState().updateNodeDuringDrag(0, { x: baseX + 18 });

    // Wait for real debounced IndexedDB autosave (>150ms) to settle while drag is still held
    await waitFor(
      () => {
        expect(screen.getByTestId('autosave-status').getAttribute('data-status')).toBe('saved');
      },
      { timeout: 2000 },
    );

    // Ending the drag must keep autosave-status at 'saved' (never stuck at 'saving')
    useStudioStore.getState().endDragMutation();
    expect(screen.getByTestId('autosave-status').getAttribute('data-status')).toBe('saved');

    // Pressing Escape in NumericInput cancels without re-committing a stale draft on blur
    const widthInput = screen.getByTestId('node-inspector-width') as HTMLInputElement;
    const widthBefore = useStudioStore.getState().project.mainSpline.nodes[0]!.width;
    fireEvent.focus(widthInput);
    fireEvent.change(widthInput, { target: { value: '-' } });
    fireEvent.keyDown(widthInput, { key: 'Escape' });
    fireEvent.blur(widthInput);
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.width).toBe(widthBefore);
    expect(widthInput.value).toBe(String(widthBefore));
  });

  it('rolls back committed keystrokes on Escape and coalesces multi-keystroke typing into 1 Undo step (Iter-3 Defect #1)', () => {
    render(<App />);

    const xInput = screen.getByTestId('node-inspector-x') as HTMLInputElement;
    const undoBtn = screen.getByTestId('btn-undo') as HTMLButtonElement;
    const autosaveEl = screen.getByTestId('autosave-status');

    expect(xInput.value).toBe('0');
    expect(undoBtn.disabled).toBe(true);
    expect(autosaveEl.getAttribute('data-status')).toBe('idle');

    // 1. Typing partial "-" then Escape keeps btn-undo disabled and autosave untouched
    fireEvent.focus(xInput);
    fireEvent.change(xInput, { target: { value: '-' } });
    fireEvent.keyDown(xInput, { key: 'Escape' });
    fireEvent.blur(xInput);
    expect(xInput.value).toBe('0');
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(0);
    expect(undoBtn.disabled).toBe(true);
    expect(autosaveEl.getAttribute('data-status')).toBe('idle');

    // 2. Typing "9" -> "99" -> "999" then Escape reverts input, store, AND disables btn-undo
    fireEvent.focus(xInput);
    fireEvent.change(xInput, { target: { value: '9' } });
    expect(undoBtn.disabled).toBe(false);
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(9);
    fireEvent.change(xInput, { target: { value: '99' } });
    fireEvent.change(xInput, { target: { value: '999' } });
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(999);
    expect(useStudioStore.getState().history.past).toHaveLength(1);

    fireEvent.keyDown(xInput, { key: 'Escape' });
    fireEvent.blur(xInput);
    expect(xInput.value).toBe('0');
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(0);
    expect(undoBtn.disabled).toBe(true);
    expect(useStudioStore.getState().history.past).toHaveLength(0);

    // 3. Typing "9" -> "99" -> "999" then Enter commits 999 with 1 single Undo step back to "0"
    fireEvent.focus(xInput);
    fireEvent.change(xInput, { target: { value: '9' } });
    fireEvent.change(xInput, { target: { value: '99' } });
    fireEvent.change(xInput, { target: { value: '999' } });
    fireEvent.keyDown(xInput, { key: 'Enter' });
    fireEvent.blur(xInput);
    expect(xInput.value).toBe('999');
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(999);
    expect(undoBtn.disabled).toBe(false);
    expect(useStudioStore.getState().history.past).toHaveLength(1);

    fireEvent.click(undoBtn);
    expect(xInput.value).toBe('0');
    expect(useStudioStore.getState().project.mainSpline.nodes[0]!.x).toBe(0);
    expect(undoBtn.disabled).toBe(true);
  });

  it('hides Physics Overlay DOM legend when M4 viewportHooks.hideCreateTrack is true', () => {
    const { rerender } = render(
      <App extensions={{ viewportHooks: { hideCreateTrack: false } }} />,
    );
    fireEvent.click(screen.getByTestId('toggle-physics-overlay'));
    expect(screen.queryByLabelText('Physics Collider Legend')).toBeTruthy();

    rerender(<App extensions={{ viewportHooks: { hideCreateTrack: true } }} />);
    expect(screen.queryByLabelText('Physics Collider Legend')).toBeNull();
  });
});
