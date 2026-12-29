import React, { useRef } from 'react';
import { useStudioStore } from '../store/studioStore';
import { DualModeControls } from '../inspector/DualModeBar';
import {
  exportTrackAsCmZip,
  exportTrackAsGlb,
  exportTrackToFolder,
  handleTextureUploadFile,
  importTrackFromFolder,
  importTrackZipOrKn5File,
} from './io-actions';

export const TrackIoSubBar: React.FC = () => {
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const exportTextureFormat = useStudioStore((s) => s.m4.exportTextureFormat);
  const isWorkerBusy = useStudioStore((s) => s.m4.isWorkerBusy);
  const setExportTextureFormat = useStudioStore((s) => s.setExportTextureFormat);

  const onZipInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await importTrackZipOrKn5File(file);
  };

  const onTextureInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await handleTextureUploadFile(file);
  };

  return (
    <div className="studio-subbar" role="toolbar" aria-label="Track Import, Export and Edit Mode">
      <div className="toolbar-group">
        <button
          type="button"
          data-testid="btn-import-track-zip"
          className="toolbar-btn toolbar-btn--compact"
          onClick={() => zipInputRef.current?.click()}
          title="Import Content Manager track .zip or standalone .kn5"
        >
          Import .zip / .kn5
        </button>
        <input
          ref={zipInputRef}
          type="file"
          data-testid="input-import-track-zip"
          className="sr-only-file-input"
          accept=".zip,.kn5"
          aria-label="Import track .zip or .kn5 file"
          onChange={(e) => void onZipInputChange(e)}
        />

        <button
          type="button"
          data-testid="btn-import-track-folder"
          className="toolbar-btn toolbar-btn--compact"
          onClick={() => void importTrackFromFolder()}
          title="Import local AC track folder via File System Access API"
        >
          Import Folder
        </button>

        <div className="toolbar-divider" />

        <select
          data-testid="export-texture-format-select"
          className="toolbar-select toolbar-select--compact"
          aria-label="Starter Texture Export Format"
          value={exportTextureFormat}
          onChange={(e) => setExportTextureFormat(e.target.value as 'dds' | 'png')}
          title="Create Mode procedural starter texture format"
        >
          <option value="dds">Tex: DX9 DDS</option>
          <option value="png">Tex: PNG</option>
        </select>

        <button
          type="button"
          data-testid="btn-export-cm-zip"
          className="toolbar-btn toolbar-btn--compact toolbar-btn--primary"
          onClick={() => void exportTrackAsCmZip()}
          title="Export Content Manager ready flat .zip"
        >
          Export CM .zip
        </button>

        <button
          type="button"
          data-testid="btn-export-folder"
          className="toolbar-btn toolbar-btn--compact"
          onClick={() => void exportTrackToFolder()}
          title="Export AC track directly to a local folder"
        >
          Export Folder
        </button>

        <button
          type="button"
          data-testid="btn-export-glb"
          className="toolbar-btn toolbar-btn--compact"
          onClick={() => void exportTrackAsGlb()}
          title="Export glTF 2.0 binary (.glb) for Blender"
        >
          Export .glb
        </button>

        {/* Single unique texture upload input shared across Material Inspector & Create Mode */}
        <input
          type="file"
          data-testid="texture-upload-input"
          className="sr-only-file-input"
          accept=".png,.dds"
          aria-label="Upload custom PNG or DDS texture"
          onChange={(e) => void onTextureInputChange(e)}
        />
      </div>

      <div className="toolbar-group">
        {isWorkerBusy && (
          <span className="worker-busy-pill" role="status">
            Worker Busy…
          </span>
        )}
        <DualModeControls />
      </div>
    </div>
  );
};
