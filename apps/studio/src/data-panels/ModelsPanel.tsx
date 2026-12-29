import React from 'react';
import type { DynamicObjectEntry, ModelEntry, ModelsIniConfig, Vec3 } from '@ac-studio/core';
import { resolveLayoutPaths } from '@ac-studio/core';
import { removeOverlayObjectById } from '../objects/ac-object-placer';
import { useStudioStore } from '../store/studioStore';
import { isEditBundleActive, readModelsIni, writeModelsIni } from './track-data-adapter';

export const ModelsPanel: React.FC = () => {
  const state = useStudioStore();
  const isEdit = isEditBundleActive(state);
  const modelsCfg = readModelsIni(state);
  const overlayObjects = state.m4.overlayObjects;

  const modelsIniName =
    isEdit && state.m4.existingBundle
      ? resolveLayoutPaths(state.m4.existingBundle).modelsIniPath
      : 'models.ini';

  const commit = (next: ModelsIniConfig) => {
    writeModelsIni(next);
  };

  const handleAddModel = () => {
    const nextModel: ModelEntry = {
      file: `overlay_${modelsCfg.models.length}.kn5`,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    };
    commit({
      ...modelsCfg,
      models: [...modelsCfg.models, nextModel],
    });
  };

  const handleUpdateModel = (idx: number, patch: Partial<ModelEntry>) => {
    commit({
      ...modelsCfg,
      models: modelsCfg.models.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
    });
  };

  const handleUpdateModelVec = (
    idx: number,
    field: 'position' | 'rotation',
    axis: 0 | 1 | 2,
    raw: string,
  ) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    const entry = modelsCfg.models[idx];
    if (!entry) return;
    const nextVec: Vec3 = [...entry[field]] as Vec3;
    nextVec[axis] = num;
    handleUpdateModel(idx, { [field]: nextVec });
  };

  const handleRemoveModel = (idx: number) => {
    if (modelsCfg.models.length <= 1) return;
    commit({
      ...modelsCfg,
      models: modelsCfg.models.filter((_, i) => i !== idx),
    });
  };

  const handleAddDynamicObject = () => {
    const nextDyn: DynamicObjectEntry = {
      file: 'prop.kn5',
      probability: 100,
    };
    commit({
      ...modelsCfg,
      dynamicObjects: [...modelsCfg.dynamicObjects, nextDyn],
    });
  };

  const handleUpdateDynamic = (idx: number, patch: Partial<DynamicObjectEntry>) => {
    commit({
      ...modelsCfg,
      dynamicObjects: modelsCfg.dynamicObjects.map((d, i) => (i === idx ? { ...d, ...patch } : d)),
    });
  };

  const handleRemoveDynamic = (idx: number) => {
    commit({
      ...modelsCfg,
      dynamicObjects: modelsCfg.dynamicObjects.filter((_, i) => i !== idx),
    });
  };

  const handleRemoveOverlay = (id: string) => {
    removeOverlayObjectById(id);
  };

  return (
    <>
      <section className="inspector-section">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">Models ({modelsIniName})</h3>
          <span className="inspector-badge">{modelsCfg.models.length} models</span>
        </div>

        <button
          type="button"
          className="studio-btn studio-btn--compact"
          onClick={handleAddModel}
        >
          + Add [MODEL_n]
        </button>

        <div className="range-list">
          {modelsCfg.models.map((entry, idx) => (
            <div key={idx} className="range-card">
              <div className="range-card-header">
                <span className="range-card-id">[MODEL_{idx}]</span>
                <button
                  type="button"
                  className="studio-btn studio-btn--compact studio-btn--danger"
                  disabled={modelsCfg.models.length <= 1}
                  onClick={() => handleRemoveModel(idx)}
                >
                  ×
                </button>
              </div>
              <div className="field-group">
                <label className="field-label">FILE</label>
                <input
                  type="text"
                  className="studio-input"
                  value={entry.file}
                  onChange={(e) => handleUpdateModel(idx, { file: e.target.value })}
                />
              </div>
              <div className="inspector-field-grid inspector-field-grid--3">
                {(['X', 'Y', 'Z'] as const).map((axisLabel, axisIdx) => (
                  <div key={axisLabel} className="field-group">
                    <label className="field-label">Pos {axisLabel}</label>
                    <input
                      type="number"
                      step="0.5"
                      className="studio-input"
                      value={entry.position[axisIdx]}
                      onChange={(e) =>
                        handleUpdateModelVec(idx, 'position', axisIdx as 0 | 1 | 2, e.target.value)
                      }
                    />
                  </div>
                ))}
              </div>
              <div className="inspector-field-grid inspector-field-grid--3">
                {(['Pitch', 'Yaw', 'Roll'] as const).map((axisLabel, axisIdx) => (
                  <div key={axisLabel} className="field-group">
                    <label className="field-label">Rot {axisLabel}</label>
                    <input
                      type="number"
                      step="1"
                      className="studio-input"
                      value={entry.rotation[axisIdx]}
                      onChange={(e) =>
                        handleUpdateModelVec(idx, 'rotation', axisIdx as 0 | 1 | 2, e.target.value)
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="inspector-section-header" style={{ marginTop: 4 }}>
          <h4 className="inspector-section-title">Dynamic Objects</h4>
          <button
            type="button"
            className="studio-btn studio-btn--compact"
            onClick={handleAddDynamicObject}
          >
            + Add Dynamic
          </button>
        </div>

        {modelsCfg.dynamicObjects.length > 0 ? (
          <div className="range-list">
            {modelsCfg.dynamicObjects.map((dyn, idx) => (
              <div key={idx} className="range-card">
                <div className="range-card-header">
                  <span className="range-card-id">[DYNAMIC_OBJECT_{idx}]</span>
                  <button
                    type="button"
                    className="studio-btn studio-btn--compact studio-btn--danger"
                    onClick={() => handleRemoveDynamic(idx)}
                  >
                    ×
                  </button>
                </div>
                <div className="inspector-field-grid">
                  <div className="field-group">
                    <label className="field-label">FILE</label>
                    <input
                      type="text"
                      className="studio-input"
                      value={dyn.file}
                      onChange={(e) => handleUpdateDynamic(idx, { file: e.target.value })}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">PROBABILITY</label>
                    <input
                      type="number"
                      step="5"
                      className="studio-input"
                      value={dyn.probability ?? 100}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) handleUpdateDynamic(idx, { probability: v });
                      }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-hint">No [DYNAMIC_OBJECT_n] entries configured.</p>
        )}
      </section>

      {isEdit && (
        <section className="inspector-section">
          <div className="inspector-section-header">
            <h3 className="inspector-section-title">Placed Overlay Objects</h3>
            <span className="inspector-badge">{overlayObjects.length} items</span>
          </div>
          {overlayObjects.length > 0 ? (
            <div className="range-list">
              {overlayObjects.map((ov) => (
                <div key={ov.id} className="kv-row">
                  <span className="kv-key">{ov.name}</span>
                  <span className="kv-val">
                    ({ov.position[0].toFixed(1)}, {ov.position[1].toFixed(1)}, {ov.position[2].toFixed(1)})
                  </span>
                  <button
                    type="button"
                    className="studio-btn studio-btn--compact studio-btn--danger"
                    onClick={() => handleRemoveOverlay(ov.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty-hint">
              Use Place AC Object in the viewport toolbar to snap spawns and timing gates into
              overlay.kn5.
            </p>
          )}
        </section>
      )}
    </>
  );
};
