import React, { useState } from 'react';
import { countActivePitsInKn5, syncEditBundlePitboxesCount } from '../objects/ac-object-placer';
import {
  bumpEditSessionGeneration,
  getEditSessionGeneration,
  useStudioStore,
} from '../store/studioStore';
import type { EditTrackMode } from '../store/types';
import { invalidatePendingValidation } from '../validator-hud/validation-service';
import { workerClient } from '../workers';

const MODE_LABELS: Record<EditTrackMode, string> = {
  overlay: 'Mode: overlay',
  direct: 'Mode: direct',
  'encrypted-readonly': 'Mode: encrypted-readonly',
};

/**
 * Toggles Edit Mode between `'overlay'` and `'direct'`.
 * When switching `'direct'` -> `'overlay'` with dirty KN5 mutations, restores the
 * pristine `kn5Scene` from `baseKn5OriginalBytes`, clears `kn5Dirty`, and re-syncs
 * `ui_track.json` `pitboxes` if Direct-placed `AC_PIT_*` nodes were discarded.
 */
export async function toggleDirectEditMode(): Promise<void> {
  const store = useStudioStore.getState();
  if (store.m4.kn5Encrypted || store.m4.kn5Scene === null) return;

  const nextMode: EditTrackMode = store.m4.editMode === 'direct' ? 'overlay' : 'direct';

  if (nextMode === 'direct') {
    bumpEditSessionGeneration();
    store.patchM4State({ editMode: 'direct', activeAutoFixId: null });
    store.setIoFeedback({
      kind: 'info',
      message:
        'Direct .kn5 Edit unlocked — material, texture & node changes will repack the base .kn5.',
    });
    return;
  }

  // Switching direct -> overlay
  const sessionGen = bumpEditSessionGeneration();
  let committedGen = sessionGen;
  if (store.m4.activeAutoFixId !== null) {
    store.patchM4State({ activeAutoFixId: null });
  }
  if (store.m4.kn5Dirty && store.m4.baseKn5OriginalBytes) {
    invalidatePendingValidation();
    const pristineBytes = new Uint8Array(store.m4.baseKn5OriginalBytes.byteLength);
    pristineBytes.set(store.m4.baseKn5OriginalBytes);
    let parsed;
    try {
      parsed = await workerClient.parseKn5(pristineBytes);
    } catch (err) {
      if (sessionGen !== getEditSessionGeneration()) {
        return;
      }
      bumpEditSessionGeneration();
      const latest = useStudioStore.getState();
      if (latest.m4.activeAutoFixId !== null) {
        latest.patchM4State({ activeAutoFixId: null });
      }
      latest.setIoFeedback({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to restore pristine base .kn5 while switching to Overlay Mode.',
      });
      return;
    }
    if (sessionGen !== getEditSessionGeneration()) {
      return;
    }
    const latest = useStudioStore.getState();
    committedGen = bumpEditSessionGeneration();
    invalidatePendingValidation();

    if (parsed.ok) {
      const prevPitCount = latest.m4.kn5Scene ? countActivePitsInKn5(latest.m4.kn5Scene.root) : 0;
      const pristinePitCount = countActivePitsInKn5(parsed.scene.root);
      const pitCountChanged = prevPitCount !== pristinePitCount;

      const nextBundle =
        pitCountChanged && latest.m4.existingBundle
          ? syncEditBundlePitboxesCount(
              latest.m4.existingBundle,
              parsed.scene,
              latest.m4.overlayObjects,
              latest.m4.baseKn5Path,
            )
          : latest.m4.existingBundle;

      latest.patchM4State({
        editMode: 'overlay',
        kn5Scene: parsed.scene,
        kn5Dirty: false,
        kn5Revision: latest.m4.kn5Revision + 1,
        existingBundle: nextBundle,
        bundleRevision:
          nextBundle !== latest.m4.existingBundle
            ? latest.m4.bundleRevision + 1
            : latest.m4.bundleRevision,
        selectedMaterialIndex:
          latest.m4.selectedMaterialIndex !== null &&
          latest.m4.selectedMaterialIndex >= 0 &&
          latest.m4.selectedMaterialIndex < parsed.scene.materials.length
            ? latest.m4.selectedMaterialIndex
            : parsed.scene.materials.length > 0
              ? 0
              : null,
        activeAutoFixId: null,
      });
    } else {
      latest.patchM4State({
        editMode: 'overlay',
        kn5Dirty: false,
        activeAutoFixId: null,
      });
    }
  } else {
    store.patchM4State({
      editMode: 'overlay',
      kn5Dirty: false,
      activeAutoFixId: null,
    });
  }

  if (committedGen !== getEditSessionGeneration()) {
    return;
  }
  useStudioStore.getState().setIoFeedback({
    kind: 'info',
    message: 'Switched back to safe Overlay Mode — base .kn5 remains byte-for-byte untouched.',
  });
}

export const DualModeControls: React.FC = () => {
  const editMode = useStudioStore((s) => s.m4.editMode);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const kn5Scene = useStudioStore((s) => s.m4.kn5Scene);
  const [isSwitching, setIsSwitching] = useState(false);

  const canToggleDirect = !kn5Encrypted && kn5Scene !== null;

  const handleToggleDirectEdit = () => {
    if (!canToggleDirect || isSwitching) return;
    const store = useStudioStore.getState();
    const needsAsyncRollback =
      store.m4.editMode === 'direct' &&
      store.m4.kn5Dirty &&
      store.m4.baseKn5OriginalBytes !== null;

    if (!needsAsyncRollback) {
      void toggleDirectEditMode();
      return;
    }

    setIsSwitching(true);
    void toggleDirectEditMode().finally(() => {
      setIsSwitching(false);
    });
  };

  return (
    <div className="dual-mode-controls">
      <span
        data-testid="edit-mode-badge"
        data-mode={editMode}
        className="edit-mode-badge"
        title={`Current Edit Mode: ${editMode}`}
      >
        {MODE_LABELS[editMode]}
      </span>

      <button
        type="button"
        data-testid="btn-toggle-direct-edit"
        className="toolbar-btn toolbar-btn--compact"
        disabled={!canToggleDirect || isSwitching}
        aria-pressed={editMode === 'direct' ? 'true' : 'false'}
        data-active={editMode === 'direct' ? 'true' : 'false'}
        onClick={() => void handleToggleDirectEdit()}
        title={
          kn5Encrypted
            ? 'Direct Edit unavailable for encrypted KN5ENC tracks'
            : kn5Scene === null
              ? 'Import an unencrypted .kn5 / track .zip to unlock Direct Edit'
              : editMode === 'direct'
                ? 'Lock back into safe Overlay Mode (restores pristine base .kn5)'
                : 'Unlock Direct .kn5 Edit (mutates & repacks base .kn5)'
        }
      >
        {isSwitching
          ? 'Restoring…'
          : editMode === 'direct'
            ? 'Lock Overlay Mode'
            : 'Unlock Direct Edit'}
      </button>
    </div>
  );
};

export const EncryptedKn5Banner: React.FC = () => {
  const mode = useStudioStore((s) => s.mode);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const baseKn5Path = useStudioStore((s) => s.m4.baseKn5Path);

  if (mode !== 'edit' || !kn5Encrypted) return null;

  return (
    <div
      data-testid="encrypted-kn5-banner"
      className="encrypted-kn5-banner"
      role="status"
      aria-live="polite"
    >
      <strong>Encrypted KN5ENC Detected ({baseKn5Path ?? 'base .kn5'})</strong>
      <span>
        Direct .kn5 editing is locked (read-only). Base .kn5 is preserved byte-for-byte; additive
        Overlay placement, data/*.ini, ui_track.json &amp; CSP ext_config.ini remain fully editable.
      </span>
    </div>
  );
};
