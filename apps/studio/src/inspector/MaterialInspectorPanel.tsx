import React from 'react';
import {
  VANILLA_SHADER_DEFS,
  type Kn5BlendMode,
  type Kn5DepthMode,
  type Kn5Material,
  type Kn5MaterialProperty,
  type Kn5Scene,
} from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import type { CustomTextureSlot } from '../store/types';
import { triggerTextureUploadPicker } from '../import-export/io-actions';
import { VANILLA_INSPECTOR_SHADERS } from './kn5-scene-builder';

const CUSTOM_TEXTURE_SLOTS: readonly CustomTextureSlot[] = [
  'road',
  'kerb',
  'grass',
  'sand',
  'pit',
  'wall',
  'custom',
];

export const MaterialInspectorPanel: React.FC = () => {
  const mode = useStudioStore((s) => s.mode);
  const project = useStudioStore((s) => s.project);
  const kn5Scene = useStudioStore((s) => s.m4.kn5Scene);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const editMode = useStudioStore((s) => s.m4.editMode);
  const selectedMaterialIndex = useStudioStore((s) => s.m4.selectedMaterialIndex);
  const customTextureSlot = useStudioStore((s) => s.m4.customTextureSlot);
  const patchM4State = useStudioStore((s) => s.patchM4State);
  const setCustomTextureSlot = useStudioStore((s) => s.setCustomTextureSlot);
  const replaceProjectWithHistory = useStudioStore((s) => s.replaceProjectWithHistory);

  const isEditWithScene = mode === 'edit' && kn5Scene !== null && kn5Scene.materials.length > 0;
  const activeMatIdx = isEditWithScene
    ? selectedMaterialIndex !== null &&
      selectedMaterialIndex >= 0 &&
      selectedMaterialIndex < kn5Scene.materials.length
      ? selectedMaterialIndex
      : 0
    : -1;
  const activeMaterial: Kn5Material | null =
    isEditWithScene && activeMatIdx >= 0 ? (kn5Scene.materials[activeMatIdx] ?? null) : null;

  const canMutateKn5 = isEditWithScene && editMode === 'direct' && !kn5Encrypted;

  const updateActiveMaterial = (updater: (mat: Kn5Material) => Kn5Material) => {
    const state = useStudioStore.getState();
    const latestM4 = state.m4;
    const latestScene = latestM4.kn5Scene;
    if (
      state.mode !== 'edit' ||
      latestM4.editMode !== 'direct' ||
      latestM4.kn5Encrypted ||
      !latestScene ||
      latestScene.materials.length === 0
    ) {
      return;
    }
    const latestMatIdx =
      latestM4.selectedMaterialIndex !== null &&
      latestM4.selectedMaterialIndex >= 0 &&
      latestM4.selectedMaterialIndex < latestScene.materials.length
        ? latestM4.selectedMaterialIndex
        : 0;
    const nextMaterials = latestScene.materials.map((m, idx) =>
      idx === latestMatIdx ? updater(m) : m,
    );
    const updatedScene: Kn5Scene = {
      ...latestScene,
      materials: nextMaterials,
    };
    state.patchM4State({
      kn5Scene: updatedScene,
      kn5Dirty: true,
      kn5Revision: latestM4.kn5Revision + 1,
    });
  };

  const handleShaderChange = (nextShader: string) => {
    updateActiveMaterial((mat) => {
      const def = VANILLA_SHADER_DEFS[nextShader];
      const nextProps: Kn5MaterialProperty[] = mat.properties.map((p) => ({
        name: p.name,
        valueA: p.valueA,
        valueB: [...p.valueB] as [number, number],
        valueC: [...p.valueC] as [number, number, number],
        valueD: [...p.valueD] as [number, number, number, number],
      }));
      if (def) {
        for (const defaultProp of def.defaultProperties) {
          const exists = nextProps.some(
            (p) => p.name.toLowerCase() === defaultProp.name.toLowerCase(),
          );
          if (!exists) {
            nextProps.push({
              name: defaultProp.name,
              valueA: defaultProp.valueA,
              valueB: defaultProp.valueB ? ([...defaultProp.valueB] as [number, number]) : [0, 0],
              valueC: defaultProp.valueC
                ? ([...defaultProp.valueC] as [number, number, number])
                : [0, 0, 0],
              valueD: defaultProp.valueD
                ? ([...defaultProp.valueD] as [number, number, number, number])
                : [0, 0, 0, 0],
            });
          }
        }
      }
      return {
        ...mat,
        shaderName: nextShader,
        alphaTested: nextShader === 'ksPerPixelAT' || nextShader === 'ksTree' ? true : mat.alphaTested,
        blendMode: nextShader === 'ksPerPixelAB' ? 1 : mat.blendMode,
        properties: nextProps,
      };
    });
  };

  const handlePropValueAChange = (propName: string, raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    updateActiveMaterial((mat) => {
      const nextProps = mat.properties.map((p) =>
        p.name === propName ? { ...p, valueA: num } : p,
      );
      return { ...mat, properties: nextProps };
    });
  };

  const handleRemoveCreateTexture = (slotKey: string) => {
    replaceProjectWithHistory((draft) => {
      if (draft.customTextures) {
        delete draft.customTextures[slotKey];
      }
    });
  };

  const shaderOptions: string[] = [...VANILLA_INSPECTOR_SHADERS];
  if (activeMaterial && !shaderOptions.includes(activeMaterial.shaderName)) {
    shaderOptions.unshift(activeMaterial.shaderName);
  }

  const customTextures = project.customTextures ?? {};

  return (
    <section className="inspector-section" data-testid="material-inspector">
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">Material &amp; Texture Inspector</h3>
        <span className="inspector-badge">
          {isEditWithScene ? (canMutateKn5 ? 'Direct Edit' : 'Read-Only') : 'Create Pack'}
        </span>
      </div>

      {isEditWithScene && activeMaterial ? (
        <>
          {!canMutateKn5 && (
            <p className="inspector-hint-banner">
              Overlay Mode active — click <strong>Unlock Direct Edit</strong> in the top bar to edit
              shaders, properties, or upload replacement textures.
            </p>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor="material-select-input">
              Material ({kn5Scene.materials.length})
            </label>
            <select
              id="material-select-input"
              className="studio-select"
              value={activeMatIdx}
              onChange={(e) => patchM4State({ selectedMaterialIndex: Number(e.target.value) })}
            >
              {kn5Scene.materials.map((m, idx) => (
                <option key={`${m.name}-${idx}`} value={idx}>
                  #{idx} · {m.name} ({m.shaderName})
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="material-shader-select-el">
              AC Shader
            </label>
            <select
              id="material-shader-select-el"
              data-testid="material-shader-select"
              className="studio-select"
              value={activeMaterial.shaderName}
              disabled={!canMutateKn5}
              onChange={(e) => handleShaderChange(e.target.value)}
            >
              {shaderOptions.map((shader) => (
                <option key={shader} value={shader}>
                  {shader}
                </option>
              ))}
            </select>
          </div>

          <div className="inspector-field-grid">
            <div className="field-group">
              <label className="field-label">Blend Mode</label>
              <select
                className="studio-select"
                value={activeMaterial.blendMode}
                disabled={!canMutateKn5}
                onChange={(e) =>
                  updateActiveMaterial((mat) => ({
                    ...mat,
                    blendMode: Number(e.target.value) as Kn5BlendMode,
                  }))
                }
              >
                <option value={0}>0 · Opaque</option>
                <option value={1}>1 · AlphaBlend</option>
                <option value={2}>2 · AlphaToCoverage</option>
              </select>
            </div>
            <div className="field-group">
              <label className="field-label">Depth Mode</label>
              <select
                className="studio-select"
                value={activeMaterial.depthMode}
                disabled={!canMutateKn5}
                onChange={(e) =>
                  updateActiveMaterial((mat) => ({
                    ...mat,
                    depthMode: Number(e.target.value) as Kn5DepthMode,
                  }))
                }
              >
                <option value={0}>0 · Normal</option>
                <option value={1}>1 · NoWrite</option>
                <option value={2}>2 · Off</option>
              </select>
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={activeMaterial.alphaTested}
              disabled={!canMutateKn5}
              onChange={(e) =>
                updateActiveMaterial((mat) => ({
                  ...mat,
                  alphaTested: e.target.checked,
                }))
              }
            />
            <span>Alpha Tested</span>
          </label>

          {activeMaterial.properties.length > 0 && (
            <div className="mat-prop-list">
              <div className="field-label">Shader Properties</div>
              <div className="inspector-field-grid">
                {activeMaterial.properties.slice(0, 8).map((prop) => (
                  <div key={prop.name} className="field-group">
                    <label className="field-label">{prop.name}</label>
                    <input
                      type="number"
                      step="0.05"
                      className="studio-input"
                      disabled={!canMutateKn5}
                      value={Number.isFinite(prop.valueA) ? prop.valueA : 0}
                      onChange={(e) => handlePropValueAChange(prop.name, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mat-texture-list">
            <div className="inspector-row">
              <span className="field-label">
                Texture Slots ({activeMaterial.textureMappings.length})
              </span>
              <button
                type="button"
                className="studio-btn studio-btn--compact"
                disabled={!canMutateKn5}
                onClick={triggerTextureUploadPicker}
              >
                Upload PNG / DDS
              </button>
            </div>
            {activeMaterial.textureMappings.length > 0 ? (
              activeMaterial.textureMappings.map((tm, idx) => (
                <div key={`${tm.slotName}-${idx}`} className="kv-row">
                  <span className="kv-key">{tm.slotName}</span>
                  <span className="kv-val" title={tm.textureName}>
                    {tm.textureName}
                  </span>
                </div>
              ))
            ) : (
              <p className="empty-hint">No texture mappings bound to this material.</p>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="field-group">
            <label className="field-label" htmlFor="material-shader-select-el">
              AC Shader Preview
            </label>
            <select
              id="material-shader-select-el"
              data-testid="material-shader-select"
              className="studio-select"
              value="ksPerPixelNM"
              disabled
              onChange={() => {}}
            >
              {VANILLA_INSPECTOR_SHADERS.map((shader) => (
                <option key={shader} value={shader}>
                  {shader}
                </option>
              ))}
            </select>
          </div>

          {mode === 'create' ? (
            <div className="create-textures-box">
              <div className="field-group">
                <label className="field-label">Custom Texture Target Slot</label>
                <select
                  className="studio-select"
                  value={customTextureSlot}
                  onChange={(e) => setCustomTextureSlot(e.target.value as CustomTextureSlot)}
                >
                  {CUSTOM_TEXTURE_SLOTS.map((slot) => (
                    <option key={slot} value={slot}>
                      {slot}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="studio-btn studio-btn--compact"
                onClick={triggerTextureUploadPicker}
              >
                Upload Custom PNG / DDS ({customTextureSlot})
              </button>
              {Object.keys(customTextures).length > 0 ? (
                <div className="range-list">
                  {Object.entries(customTextures).map(([slotKey, asset]) => (
                    <div key={slotKey} className="kv-row">
                      <span className="kv-key">{asset.slot}</span>
                      <span className="kv-val" title={asset.filename}>
                        {asset.filename} ({Math.max(1, Math.round(asset.data.byteLength / 1024))} KB)
                      </span>
                      <button
                        type="button"
                        className="studio-btn studio-btn--compact studio-btn--danger"
                        onClick={() => handleRemoveCreateTexture(slotKey)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="empty-hint">
                  Using procedural PBR starter textures. Upload custom PNG/DDS to override a slot.
                </p>
              )}
            </div>
          ) : (
            <p className="empty-hint">
              {kn5Encrypted
                ? 'Encrypted KN5ENC materials are read-only.'
                : 'Import an unencrypted .kn5 or track .zip to inspect and edit AC shaders.'}
            </p>
          )}
        </>
      )}
    </section>
  );
};
