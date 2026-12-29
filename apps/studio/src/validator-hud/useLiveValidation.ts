import { useEffect } from 'react';
import { useStudioStore } from '../store/studioStore';
import { runValidationForCurrentState } from './validation-service';

/**
 * Debounced live validation hook watching Create & Edit state revisions.
 * Uses the shared monotonic validation generation guard + AbortController to drop
 * stale worker results and NEVER mutates autosaveStatus, projectRevision, or undo history.
 */
export function useLiveValidation(enabled: boolean, debounceMs = 200): void {
  const mode = useStudioStore((s) => s.mode);
  const projectRevision = useStudioStore((s) => s.projectRevision);
  const templateLoadVersion = useStudioStore((s) => s.templateLoadVersion);
  const exportTextureFormat = useStudioStore((s) => s.m4.exportTextureFormat);
  const validationTarget = useStudioStore((s) => s.m4.validationTarget);
  const bundleRevision = useStudioStore((s) => s.m4.bundleRevision);
  const kn5Revision = useStudioStore((s) => s.m4.kn5Revision);
  const overlayObjects = useStudioStore((s) => s.m4.overlayObjects);
  const editMode = useStudioStore((s) => s.m4.editMode);
  const hasExistingBundle = useStudioStore((s) => s.m4.existingBundle !== null);
  const createBundleFileOverrides = useStudioStore((s) => s.m4.createBundleFileOverrides);

  const effectiveDebounceMs =
    mode === 'edit' && hasExistingBundle ? Math.min(debounceMs, 120) : debounceMs;

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();
    const isColdInitialCreate =
      mode === 'create' &&
      projectRevision === 0 &&
      useStudioStore.getState().m4.validationReport === null;
    const delayMs = isColdInitialCreate ? Math.min(effectiveDebounceMs, 20) : effectiveDebounceMs;

    const timerId = window.setTimeout(() => {
      void runValidationForCurrentState({ signal: controller.signal }).catch(() => {
        // Ignore aborted or transient errors during rapid edits
      });
    }, delayMs);

    return () => {
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [
    enabled,
    effectiveDebounceMs,
    mode,
    projectRevision,
    templateLoadVersion,
    exportTextureFormat,
    validationTarget,
    bundleRevision,
    kn5Revision,
    overlayObjects,
    editMode,
    hasExistingBundle,
    createBundleFileOverrides,
  ]);
}
