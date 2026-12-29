import React, { useMemo } from 'react';
import { findBundleFileCaseInsensitive, resolveLayoutPaths } from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import { hasRootTrackLayout } from '../import-export/bundle-helpers';
import { switchActiveEditLayout } from '../import-export/io-actions';
import { CsvListInput } from './CsvListInput';
import { isEditBundleActive, readUiMeta, writeUiMeta } from './track-data-adapter';

interface PreviewUrls {
  mapUrl: string | null;
  outlineUrl: string | null;
  previewUrl: string | null;
}

function pngBytesToDataUrl(bytes: Uint8Array | undefined): string | null {
  if (!bytes || bytes.byteLength === 0 || typeof btoa !== 'function') return null;
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize));
    parts.push(String.fromCharCode(...slice));
  }
  return `data:image/png;base64,${btoa(parts.join(''))}`;
}

export const UiMetaPanel: React.FC = () => {
  const state = useStudioStore();
  const isEdit = isEditBundleActive(state);
  const uiMeta = readUiMeta(state);
  const availableLayouts = state.m4.availableLayouts;
  const activeLayoutId = state.m4.existingBundle?.layoutId ?? '';
  const hasRootLayout = isEdit && state.m4.existingBundle
    ? hasRootTrackLayout(state.m4.existingBundle)
    : false;
  const showLayoutSelector =
    isEdit && (availableLayouts.length > 1 || (hasRootLayout && availableLayouts.length >= 1));
  const totalLayoutCount = availableLayouts.length + (hasRootLayout ? 1 : 0);

  const activeBundle = isEdit ? state.m4.existingBundle : state.m4.compiledCreateBundle;
  const layout = activeBundle ? resolveLayoutPaths(activeBundle) : null;
  const mapBytes =
    activeBundle && layout
      ? findBundleFileCaseInsensitive(activeBundle, layout.mapPath)?.data
      : undefined;
  const outlineBytes =
    activeBundle && layout
      ? findBundleFileCaseInsensitive(activeBundle, `${layout.uiDir}/outline.png`)?.data
      : undefined;
  const previewBytes =
    activeBundle && layout
      ? findBundleFileCaseInsensitive(activeBundle, `${layout.uiDir}/preview.png`)?.data
      : undefined;

  const previews = useMemo<PreviewUrls>(
    () => ({
      mapUrl: pngBytesToDataUrl(mapBytes),
      outlineUrl: pngBytesToDataUrl(outlineBytes),
      previewUrl: pngBytesToDataUrl(previewBytes),
    }),
    [mapBytes, outlineBytes, previewBytes],
  );

  const patchUi = (
    patch: Partial<typeof uiMeta>,
    options?: { syncPitLaneStalls?: boolean },
  ) => {
    writeUiMeta({ ...uiMeta, ...patch }, options);
  };

  return (
    <section className="inspector-section">
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">UI Metadata (ui_track.json)</h3>
        <span className="inspector-badge">
          {isEdit ? state.m4.existingBundle?.trackId : state.project.id}
        </span>
      </div>

      {showLayoutSelector && (
        <div className="field-group">
          <label className="field-label" htmlFor="edit-layout-select">
            Active Track Layout ({totalLayoutCount})
          </label>
          <select
            id="edit-layout-select"
            data-testid="layout-selector"
            className="studio-select"
            value={activeLayoutId}
            onChange={(e) => void switchActiveEditLayout(e.target.value)}
          >
            {hasRootLayout && <option value="">(root)</option>}
            {availableLayouts.map((layout) => (
              <option key={layout} value={layout}>
                {layout}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="field-group">
        <label className="field-label" htmlFor="ui-track-name-el">
          Track Name
        </label>
        <input
          id="ui-track-name-el"
          type="text"
          data-testid="ui-track-name-input"
          className="studio-input"
          value={uiMeta.name}
          onChange={(e) => patchUi({ name: e.target.value })}
        />
      </div>

      <div className="inspector-field-grid">
        <div className="field-group">
          <label className="field-label" htmlFor="ui-track-pitboxes-el">
            Pitboxes
          </label>
          <input
            id="ui-track-pitboxes-el"
            type="text"
            data-testid="ui-track-pitboxes-input"
            className="studio-input"
            value={uiMeta.pitboxes}
            onChange={(e) =>
              patchUi(
                { pitboxes: e.target.value },
                { syncPitLaneStalls: !isEdit },
              )
            }
          />
        </div>

        <div className="field-group">
          <label className="field-label">Direction (run)</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.run}
            onChange={(e) => patchUi({ run: e.target.value })}
          />
        </div>

        <div className="field-group">
          <label className="field-label">Country</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.country}
            onChange={(e) => patchUi({ country: e.target.value })}
          />
        </div>

        <div className="field-group">
          <label className="field-label">City</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.city}
            onChange={(e) => patchUi({ city: e.target.value })}
          />
        </div>

        <div className="field-group">
          <label className="field-label">Length</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.length}
            onChange={(e) => patchUi({ length: e.target.value })}
          />
        </div>

        <div className="field-group">
          <label className="field-label">Width</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.width}
            onChange={(e) => patchUi({ width: e.target.value })}
          />
        </div>

        <div className="field-group">
          <label className="field-label">Author</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.author ?? ''}
            onChange={(e) => patchUi({ author: e.target.value })}
          />
        </div>

        <div className="field-group">
          <label className="field-label">Version</label>
          <input
            type="text"
            className="studio-input"
            value={uiMeta.version ?? ''}
            onChange={(e) => patchUi({ version: e.target.value })}
          />
        </div>
      </div>

      <div className="field-group">
        <label className="field-label">Tags (comma separated)</label>
        <CsvListInput
          values={uiMeta.tags}
          onCommit={(tags) => patchUi({ tags })}
        />
      </div>

      <div className="field-group">
        <label className="field-label">Description</label>
        <textarea
          rows={3}
          className="studio-textarea"
          value={uiMeta.description}
          onChange={(e) => patchUi({ description: e.target.value })}
        />
      </div>

      {(previews.mapUrl || previews.outlineUrl || previews.previewUrl) && (
        <div className="ui-art-grid">
          {previews.mapUrl && (
            <figure className="ui-art-thumb">
              <img src={previews.mapUrl} alt="map.png" />
              <figcaption>map.png</figcaption>
            </figure>
          )}
          {previews.outlineUrl && (
            <figure className="ui-art-thumb">
              <img src={previews.outlineUrl} alt="outline.png" />
              <figcaption>outline.png</figcaption>
            </figure>
          )}
          {previews.previewUrl && (
            <figure className="ui-art-thumb">
              <img src={previews.previewUrl} alt="preview.png" />
              <figcaption>preview.png</figcaption>
            </figure>
          )}
        </div>
      )}
    </section>
  );
};
