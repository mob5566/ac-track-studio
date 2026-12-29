import React, { useEffect, useState } from 'react';
import {
  STARTER_TEMPLATES,
  getStarterTemplateMeta,
  type StarterTemplateId,
} from '@ac-studio/core';
import {
  STUDIO_TABS,
  type AutosaveStatus,
  type StudioExtensions,
  type StudioTabId,
} from './store/types';
import { useStudioStore } from './store/studioStore';
import {
  downloadActrackProject,
  importActrackFile,
  useAutosavePersistence,
} from './persistence';
import { TrackViewport } from './viewport';
import {
  ElevationProfileCanvas,
  Plan2DCanvas,
  SplineInspectorPanel,
} from './editors';
import { useM4StudioExtensions } from './m4-extensions';

export type { StudioExtensions } from './store/types';

export interface AppProps {
  extensions?: StudioExtensions;
}

const AUTOSAVE_LABELS: Record<AutosaveStatus, string> = {
  idle: 'Idle',
  saving: 'Saving...',
  saved: 'Saved',
  error: 'Error',
};

const PanelExtensionSlot: React.FC<{ tabId: Exclude<StudioTabId, 'spline'> }> = ({ tabId }) => {
  const meta = STUDIO_TABS.find((t) => t.id === tabId);
  const project = useStudioStore((s) => s.project);

  return (
    <div className="extension-slot-card" data-testid={`panel-slot-${tabId}`}>
      <span className="extension-slot-tag">M4 Extension Slot · {tabId}</span>
      <h3 className="extension-slot-title">{meta?.label ?? tabId}</h3>
      <p className="extension-slot-desc">{meta?.m4Description}</p>
      <p className="extension-slot-desc">
        Active project: <strong>{project.name}</strong> ({project.id}) ·{' '}
        {project.mainSpline.nodes.length} nodes
      </p>
    </div>
  );
};

export const App: React.FC<AppProps> = ({ extensions }) => {
  useAutosavePersistence(150);
  const defaultM4 = useM4StudioExtensions(extensions === undefined);
  const resolvedExtensions = extensions ?? defaultM4;

  const project = useStudioStore((s) => s.project);
  const mode = useStudioStore((s) => s.mode);
  const activeTab = useStudioStore((s) => s.activeTab);
  const autosaveStatus = useStudioStore((s) => s.autosaveStatus);
  const autosaveError = useStudioStore((s) => s.autosaveError);
  const ioFeedback = useStudioStore((s) => s.ioFeedback);
  const canUndo = useStudioStore((s) => s.history.past.length > 0);
  const canRedo = useStudioStore((s) => s.history.future.length > 0);

  const setMode = useStudioStore((s) => s.setMode);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const loadTemplate = useStudioStore((s) => s.loadTemplate);
  const loadProjectFromActrack = useStudioStore((s) => s.loadProjectFromActrack);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const setIoFeedback = useStudioStore((s) => s.setIoFeedback);

  const [selectedTemplate, setSelectedTemplate] = useState<StarterTemplateId>(
    project.templateSource ?? 'club_circuit',
  );

  useEffect(() => {
    if (project.templateSource) {
      setSelectedTemplate(project.templateSource);
    }
  }, [project.templateSource]);

  // Global Undo / Redo keyboard shortcuts (skipped while typing in form controls)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        useStudioStore.getState().undo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        useStudioStore.getState().redo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSaveActrack = () => {
    try {
      const encoded = downloadActrackProject(useStudioStore.getState().project);
      setIoFeedback({ kind: 'info', message: `Saved ${encoded.filename}` });
    } catch (err) {
      setIoFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to save .actrack project',
      });
    }
  };

  const handleLoadActrackFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    const result = await importActrackFile(file);
    if (result.ok) {
      loadProjectFromActrack(result.project);
    } else {
      setIoFeedback({ kind: 'error', message: result.error });
    }
  };

  const renderActivePanel = () => {
    if (activeTab === 'spline') {
      return <SplineInspectorPanel />;
    }
    const customSlot = resolvedExtensions?.panelSlots?.[activeTab];
    if (customSlot) {
      return customSlot();
    }
    return <PanelExtensionSlot tabId={activeTab} />;
  };

  return (
    <div className="studio-app" data-testid="studio-app">
      <header className="studio-header" role="banner">
        <div className="studio-toolbar">
        <div className="toolbar-group">
          <div className="studio-brand">
            <span className="studio-brand-badge">AC</span>
            <span>Track Studio</span>
          </div>

          <div className="toolbar-divider" />

          <div className="segmented-control" role="group" aria-label="Studio Mode">
            <button
              type="button"
              data-testid="mode-create-btn"
              className="toolbar-btn"
              aria-pressed={mode === 'create' ? 'true' : 'false'}
              data-active={mode === 'create' ? 'true' : 'false'}
              onClick={() => setMode('create')}
            >
              Create Track
            </button>
            <button
              type="button"
              data-testid="mode-edit-btn"
              className="toolbar-btn"
              aria-pressed={mode === 'edit' ? 'true' : 'false'}
              data-active={mode === 'edit' ? 'true' : 'false'}
              onClick={() => setMode('edit')}
            >
              Edit Track
            </button>
          </div>

          <div className="toolbar-divider" />

          <select
            data-testid="template-select"
            className="toolbar-select"
            aria-label="Starter Track Template"
            value={selectedTemplate}
            onChange={(e) => setSelectedTemplate(e.target.value as StarterTemplateId)}
          >
            {STARTER_TEMPLATES.map((id) => {
              const meta = getStarterTemplateMeta(id);
              return (
                <option key={id} value={id}>
                  {meta.name}
                </option>
              );
            })}
          </select>

          <button
            type="button"
            data-testid="template-load-btn"
            className="toolbar-btn"
            onClick={() => loadTemplate(selectedTemplate)}
          >
            Load Template
          </button>

          <div className="toolbar-divider" />

          <button
            type="button"
            data-testid="btn-undo"
            className="toolbar-btn"
            disabled={!canUndo}
            onClick={undo}
            title="Undo (Ctrl+Z)"
          >
            Undo
          </button>
          <button
            type="button"
            data-testid="btn-redo"
            className="toolbar-btn"
            disabled={!canRedo}
            onClick={redo}
            title="Redo (Ctrl+Y)"
          >
            Redo
          </button>
        </div>

        <div className="toolbar-group">
          {ioFeedback && (
            <span
              className="io-feedback-banner"
              data-kind={ioFeedback.kind}
              role="status"
              title={ioFeedback.message}
            >
              {ioFeedback.message}
            </span>
          )}

          <button
            type="button"
            data-testid="btn-save-actrack"
            className="toolbar-btn"
            onClick={handleSaveActrack}
          >
            Save .actrack
          </button>

          <label className="toolbar-btn file-input-label">
            <span>Load .actrack</span>
            <input
              type="file"
              data-testid="input-load-actrack"
              className="visually-hidden-file-input"
              accept=".json,.zip,.actrack,.actrack.json,.actrack.zip"
              onChange={(e) => void handleLoadActrackFile(e)}
            />
          </label>

          <span
            data-testid="autosave-status"
            data-status={autosaveStatus}
            className="autosave-pill"
            role="status"
            title={autosaveError ?? `IndexedDB autosave: ${AUTOSAVE_LABELS[autosaveStatus]}`}
          >
            <span className="autosave-dot" />
            {AUTOSAVE_LABELS[autosaveStatus]}
          </span>

          {resolvedExtensions?.renderHeaderRight?.()}
          {resolvedExtensions?.renderToolbarActions?.()}
        </div>
        </div>
        {resolvedExtensions?.renderToolbarSubBar?.()}
      </header>

      <main className="studio-workspace">
        <div className="studio-stage-column">
          <TrackViewport
            viewportHooks={resolvedExtensions?.viewportHooks}
            renderOverlays={resolvedExtensions?.renderViewportOverlays}
          />
          <div className="editors-2d-row">
            <Plan2DCanvas />
            <ElevationProfileCanvas />
          </div>
        </div>

        <aside className="studio-inspector" aria-label="Track Inspector Panels">
          <div className="inspector-tab-grid" role="tablist" aria-label="Inspector Tabs">
            {STUDIO_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-testid={`tab-${tab.id}`}
                  aria-selected={active}
                  data-active={active ? 'true' : 'false'}
                  className="inspector-tab-btn"
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="inspector-body" role="tabpanel">
            {renderActivePanel()}
          </div>
        </aside>
      </main>
    </div>
  );
};

export default App;
