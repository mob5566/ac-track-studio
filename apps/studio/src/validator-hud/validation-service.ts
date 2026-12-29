import {
  cloneTrackBundle,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  normalizeRelPath,
  parseModelsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  resolveLayoutPaths,
  serializeModelsIni,
  setBundleTextFile,
  type OverlayObject,
  type TrackBundle,
  type ValidationReport,
} from '@ac-studio/core';
import {
  getCreateSessionGeneration,
  getEditSessionGeneration,
  useStudioStore,
} from '../store/studioStore';
import {
  DOMAIN_BOUNDS,
  ROOT_LAYOUT_KEY,
  getOverlayLayoutKey,
  type EditTrackMode,
  type M4ExtensionState,
  type StudioMode,
} from '../store/types';
import {
  buildEffectiveCreateBundle,
  buildEffectiveEditBundle,
  safeNormalizeLower,
  sanitizeOverlayLayoutKey,
} from '../import-export/bundle-helpers';
import { workerClient, type WorkerCallOptions } from '../workers';

let validationGeneration = 0;
let autoFixChain: Promise<void> = Promise.resolve();
let autoFixExecutionToken = 0;
let activeAutoFixToken = 0;

/**
 * Monotonically bumps the global validation generation so any older in-flight
 * validation worker call drops its stale result instead of overwriting newer state.
 */
export function invalidatePendingValidation(): number {
  validationGeneration += 1;
  return validationGeneration;
}

function bytesEqual(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Validates the current active track (Create Mode or Edit Mode) via the Web Worker
 * and stores the report in `m4.validationReport`.
 * STRICT INVARIANT: Never mutates `project`, `projectRevision`, `history`, or `autosaveStatus`.
 */
export async function runValidationForCurrentState(
  options?: WorkerCallOptions,
): Promise<ValidationReport | null> {
  const gen = invalidatePendingValidation();
  const state = useStudioStore.getState();
  const startMode = state.mode;
  const startHadExistingBundle = state.m4.existingBundle !== null;
  const startEditGen = getEditSessionGeneration();
  const startCreateGen = getCreateSessionGeneration();
  const startTemplateVer = state.templateLoadVersion;
  const startProjectRevision = state.projectRevision;
  const startValidationTarget = state.m4.validationTarget;
  const startTextureFormat = state.m4.exportTextureFormat;
  const startOverrides = state.m4.createBundleFileOverrides;
  const startBundleRevision = state.m4.bundleRevision;
  const startKn5Revision = state.m4.kn5Revision;
  const startOverlays = state.m4.overlayObjects;

  const isStaleValidation = (): boolean => {
    if (options?.signal?.aborted || gen !== validationGeneration) {
      return true;
    }
    const latest = useStudioStore.getState();
    if (latest.mode !== startMode || latest.m4.validationTarget !== startValidationTarget) {
      return true;
    }
    if (startMode === 'edit' && startHadExistingBundle) {
      return (
        getEditSessionGeneration() !== startEditGen ||
        latest.m4.existingBundle === null ||
        latest.m4.bundleRevision !== startBundleRevision ||
        latest.m4.kn5Revision !== startKn5Revision ||
        latest.m4.overlayObjects !== startOverlays
      );
    }
    return (
      getCreateSessionGeneration() !== startCreateGen ||
      latest.templateLoadVersion !== startTemplateVer ||
      latest.projectRevision !== startProjectRevision ||
      latest.m4.exportTextureFormat !== startTextureFormat ||
      latest.m4.createBundleFileOverrides !== startOverrides
    );
  };

  if (startMode === 'edit' && state.m4.existingBundle) {
    const effective = await buildEffectiveEditBundle(state.m4, workerClient, options);
    if (isStaleValidation()) {
      return null;
    }
    const report = await workerClient.validateTrackBundle(
      effective,
      { target: startValidationTarget },
      options,
    );
    if (isStaleValidation()) {
      return null;
    }
    useStudioStore.getState().setValidationReport(report);
    return report;
  }

  const compiled = await buildEffectiveCreateBundle(
    state.project,
    state.m4,
    workerClient,
    options,
  );
  if (isStaleValidation()) {
    return null;
  }
  useStudioStore.getState().patchM4State({
    compiledCreateBundle: compiled.bundle,
    validationReport: compiled.validation,
  });
  return compiled.validation;
}

function collectEphemeralOverlayMetadata(
  rawExisting: TrackBundle,
  m4: M4ExtensionState,
): {
  ephemeralOverlayKn5Lower: Set<string>;
  ephemeralModelsOverlayEntries: Map<string, Set<string>>;
} {
  const activeLayoutKey = getOverlayLayoutKey(rawExisting.layoutId);
  const overlaysMap: Record<string, OverlayObject[]> = {
    ...m4.overlayObjectsByLayout,
    [activeLayoutKey]: m4.overlayObjects,
  };

  const ephemeralOverlayKn5Lower = new Set<string>();
  const ephemeralModelsOverlayEntries = new Map<string, Set<string>>();

  for (const [layoutKey, objs] of Object.entries(overlaysMap)) {
    if (!objs || objs.length === 0) continue;
    const targetLayoutId = layoutKey === ROOT_LAYOUT_KEY ? undefined : layoutKey;
    const compileLayoutKey = targetLayoutId ?? 'overlay';
    const overlayFileName = `overlay_${sanitizeOverlayLayoutKey(compileLayoutKey)}.kn5`;
    const overlayLower = overlayFileName.toLowerCase();

    if (!findBundleFileCaseInsensitive(rawExisting, overlayFileName)) {
      ephemeralOverlayKn5Lower.add(overlayLower);
    }

    const layoutPaths = resolveLayoutPaths({
      trackId: rawExisting.trackId,
      layoutId: targetLayoutId,
      files: rawExisting.files,
    });
    const modelsPathLower = normalizeRelPath(layoutPaths.modelsIniPath).toLowerCase();
    const rawModelsText = getBundleTextFile(rawExisting, layoutPaths.modelsIniPath);
    let existedInRawModels = false;
    if (rawModelsText) {
      try {
        const parsedRaw = parseModelsIni(rawModelsText);
        existedInRawModels = parsedRaw.models.some(
          (m) => safeNormalizeLower(m.file) === overlayLower,
        );
      } catch {
        existedInRawModels = false;
      }
    }
    if (!existedInRawModels) {
      let set = ephemeralModelsOverlayEntries.get(modelsPathLower);
      if (!set) {
        set = new Set<string>();
        ephemeralModelsOverlayEntries.set(modelsPathLower, set);
      }
      set.add(overlayLower);
    }
  }

  return { ephemeralOverlayKn5Lower, ephemeralModelsOverlayEntries };
}

async function executeValidationAutoFix(
  autoFixId: string,
  enqueuedMode: StudioMode,
  enqueuedEditMode: EditTrackMode,
  enqueuedHadExistingBundle: boolean,
  editSessionGen: number | null,
  createSessionGen: number | null,
  createTemplateLoadVersion: number | null,
): Promise<ValidationReport | null> {
  const isStaleSession = (): boolean => {
    const current = useStudioStore.getState();
    if (enqueuedMode === 'edit') {
      if (
        current.mode !== 'edit' ||
        current.m4.editMode !== enqueuedEditMode ||
        editSessionGen === null ||
        editSessionGen !== getEditSessionGeneration()
      ) {
        return true;
      }
      if (enqueuedHadExistingBundle) {
        return !current.m4.existingBundle;
      }
      return (
        current.m4.existingBundle !== null ||
        (createTemplateLoadVersion !== null &&
          current.templateLoadVersion !== createTemplateLoadVersion) ||
        (createSessionGen !== null && createSessionGen !== getCreateSessionGeneration())
      );
    }

    return (
      current.mode !== 'create' ||
      createTemplateLoadVersion === null ||
      current.templateLoadVersion !== createTemplateLoadVersion ||
      (createSessionGen !== null && createSessionGen !== getCreateSessionGeneration())
    );
  };

  if (isStaleSession()) {
    return null;
  }

  autoFixExecutionToken += 1;
  const myToken = autoFixExecutionToken;
  activeAutoFixToken = myToken;

  invalidatePendingValidation();
  useStudioStore.getState().patchM4State({ activeAutoFixId: autoFixId });
  const store = useStudioStore.getState();

  try {
    if (enqueuedMode === 'edit' && store.m4.existingBundle) {
      const rawExisting = store.m4.existingBundle;
      const startKn5Revision = store.m4.kn5Revision;
      const effectiveBefore = await buildEffectiveEditBundle(store.m4, workerClient);
      if (isStaleSession()) return null;

      const fixedBundle = await workerClient.applyValidationAutoFix(effectiveBefore, autoFixId);
      if (isStaleSession()) return null;

      const basePath = store.m4.baseKn5Path;
      const prevBaseBytes = basePath ? effectiveBefore.files.get(basePath) : undefined;
      const nextBaseBytes = basePath ? fixedBundle.files.get(basePath) : undefined;

      // Track if the base .kn5 was renamed (e.g., fix-bundle-normalize-track-id)
      let resolvedBasePath = basePath;
      let resolvedBaseBytes = nextBaseBytes;
      if (basePath && !nextBaseBytes) {
        const renamedPath = `${fixedBundle.trackId}.kn5`;
        const renamedBytes = fixedBundle.files.get(renamedPath);
        if (renamedBytes) {
          resolvedBasePath = renamedPath;
          resolvedBaseBytes = renamedBytes;
        }
      }

      const baseKn5Renamed = Boolean(basePath && resolvedBasePath && resolvedBasePath !== basePath);
      const baseKn5BytesChanged =
        Boolean(resolvedBaseBytes) && !bytesEqual(prevBaseBytes, resolvedBaseBytes);
      const baseKn5Changed = Boolean(resolvedBaseBytes) && (baseKn5BytesChanged || baseKn5Renamed);
      const isDirectEdit = store.m4.editMode === 'direct';

      let nextKn5Scene = store.m4.kn5Scene;
      let nextOriginalBytes = store.m4.baseKn5OriginalBytes;
      let nextKn5Revision = store.m4.kn5Revision;
      let nextKn5Dirty = store.m4.kn5Dirty;

      if (baseKn5Changed && resolvedBaseBytes) {
        const freshCopy = new Uint8Array(resolvedBaseBytes.byteLength);
        freshCopy.set(resolvedBaseBytes);
        if (isDirectEdit) {
          // Direct Edit mode: keep baseKn5OriginalBytes strictly pristine for direct -> overlay rollback.
          if (baseKn5BytesChanged) {
            const parsed = await workerClient.parseKn5(freshCopy);
            if (isStaleSession()) return null;
            if (parsed.ok) {
              nextKn5Scene = parsed.scene;
              nextKn5Dirty = true;
              nextKn5Revision += 1;
            }
          }
        } else {
          nextOriginalBytes = freshCopy;
          const parsed = await workerClient.parseKn5(freshCopy);
          if (isStaleSession()) return null;
          if (parsed.ok) {
            nextKn5Scene = parsed.scene;
            nextKn5Dirty = false;
            nextKn5Revision += 1;
          }
        }
      }

      // Compute exact auto-fix diff relative to effectiveBefore so rebasing onto the latest
      // existingBundle preserves concurrent user edits to unrelated files (ui_track.json, ext_config.ini, etc.).
      const { ephemeralOverlayKn5Lower, ephemeralModelsOverlayEntries } =
        collectEphemeralOverlayMetadata(rawExisting, store.m4);
      const resolvedBasePathLower = resolvedBasePath
        ? normalizeRelPath(resolvedBasePath).toLowerCase()
        : null;
      const trackIdChanged = fixedBundle.trackId !== effectiveBefore.trackId;

      const deletedPaths: string[] = [];
      for (const prevPath of effectiveBefore.files.keys()) {
        if (!fixedBundle.files.has(prevPath)) {
          deletedPaths.push(prevPath);
        }
      }

      const changedEntries: [string, Uint8Array][] = [];
      for (const [relPath, nextBytes] of fixedBundle.files.entries()) {
        const beforeBytes = effectiveBefore.files.get(relPath);
        if (beforeBytes && bytesEqual(beforeBytes, nextBytes)) {
          continue;
        }
        changedEntries.push([relPath, nextBytes]);
      }

      const applyAutoFixDiffToBundle = (latestExisting: TrackBundle): TrackBundle => {
        const nextExisting: TrackBundle = cloneTrackBundle(latestExisting);
        if (trackIdChanged) {
          nextExisting.trackId = fixedBundle.trackId;
        }

        for (const prevPath of deletedPaths) {
          const rawPrev = rawExisting.files.get(prevPath);
          const curBytes = nextExisting.files.get(prevPath);
          if (!rawPrev || !curBytes || bytesEqual(curBytes, rawPrev)) {
            nextExisting.files.delete(prevPath);
          }
        }

        for (const [relPath, nextBytes] of changedEntries) {
          const lowerPath = normalizeRelPath(relPath).toLowerCase();
          if (ephemeralOverlayKn5Lower.has(lowerPath)) {
            continue;
          }

          // In Direct Edit mode, never overwrite nextExisting's pristine base KN5 with repacked Direct-Edited bytes.
          if (isDirectEdit && resolvedBasePathLower && lowerPath === resolvedBasePathLower) {
            if (baseKn5Renamed && store.m4.baseKn5OriginalBytes) {
              nextExisting.files.set(relPath, new Uint8Array(store.m4.baseKn5OriginalBytes));
            }
            continue;
          }

          const ephemeralEntries = ephemeralModelsOverlayEntries.get(lowerPath);
          if (ephemeralEntries && ephemeralEntries.size > 0) {
            try {
              const fixedModelsText = new TextDecoder('utf-8').decode(nextBytes);
              const parsedModels = parseModelsIni(fixedModelsText);
              const strippedModels = {
                ...parsedModels,
                models: parsedModels.models.filter((m) => {
                  const lower = safeNormalizeLower(m.file);
                  return lower === null || !ephemeralEntries.has(lower);
                }),
              };
              setBundleTextFile(nextExisting, relPath, serializeModelsIni(strippedModels));
            } catch {
              nextExisting.files.set(relPath, new Uint8Array(nextBytes));
            }
            continue;
          }

          nextExisting.files.set(relPath, new Uint8Array(nextBytes));
        }

        return nextExisting;
      };

      const latest = useStudioStore.getState();
      if (isStaleSession() || !latest.m4.existingBundle) return null;
      if (baseKn5Changed && latest.m4.kn5Revision !== startKn5Revision) {
        // Concurrent Direct KN5 edit occurred while this KN5-modifying auto-fix was in flight; abort cleanly.
        return null;
      }

      const preValidateBundleRevision = latest.m4.bundleRevision;
      let nextExisting = applyAutoFixDiffToBundle(latest.m4.existingBundle);
      const nextM4Snapshot: M4ExtensionState = baseKn5Changed
        ? {
            ...latest.m4,
            existingBundle: nextExisting,
            baseKn5Path: resolvedBasePath,
            baseKn5OriginalBytes: nextOriginalBytes,
            kn5Scene: nextKn5Scene,
            kn5Dirty: nextKn5Dirty,
            kn5Revision: nextKn5Revision,
          }
        : {
            ...latest.m4,
            existingBundle: nextExisting,
          };
      const effectiveAfter = await buildEffectiveEditBundle(nextM4Snapshot, workerClient);
      if (isStaleSession()) return null;

      const report = await workerClient.validateTrackBundle(effectiveAfter, {
        target: latest.m4.validationTarget,
      });
      if (isStaleSession()) return null;

      invalidatePendingValidation();
      const commitLatest = useStudioStore.getState();
      if (isStaleSession() || !commitLatest.m4.existingBundle) return null;
      if (baseKn5Changed && commitLatest.m4.kn5Revision !== startKn5Revision) {
        return null;
      }

      if (commitLatest.m4.bundleRevision !== preValidateBundleRevision) {
        nextExisting = applyAutoFixDiffToBundle(commitLatest.m4.existingBundle);
      }

      const patchPayload: Partial<M4ExtensionState> = {
        existingBundle: nextExisting,
        bundleRevision: commitLatest.m4.bundleRevision + 1,
        validationReport: report,
        activeAutoFixId: null,
      };
      if (baseKn5Changed) {
        patchPayload.baseKn5Path = resolvedBasePath;
        patchPayload.baseKn5OriginalBytes = nextOriginalBytes;
        patchPayload.kn5Scene = nextKn5Scene;
        patchPayload.kn5Dirty = nextKn5Dirty;
        patchPayload.kn5Revision = nextKn5Revision;
      }

      commitLatest.patchM4State(patchPayload);

      commitLatest.setIoFeedback({
        kind: 'info',
        message: `Applied auto-fix "${autoFixId}" (${report.errors.length}E / ${report.warnings.length}W)`,
      });
      return report;
    }

    // Create Mode auto-fix
    const startProjectRevision = store.projectRevision;
    const compiledBefore = await buildEffectiveCreateBundle(
      store.project,
      store.m4,
      workerClient,
    );
    if (isStaleSession()) return null;

    const fixedBundle = await workerClient.applyValidationAutoFix(
      compiledBefore.bundle,
      autoFixId,
    );
    if (isStaleSession()) return null;

    const layoutPaths = resolveLayoutPaths(fixedBundle);
    const surfacesRelPath = `${layoutPaths.dataDir}/surfaces.ini`;
    const uiRelPath = `${layoutPaths.uiDir}/ui_track.json`;
    const beforeSurfacesText = getBundleTextFile(compiledBefore.bundle, surfacesRelPath);
    const beforeUiText = getBundleTextFile(compiledBefore.bundle, uiRelPath);
    const fixedSurfacesText = getBundleTextFile(fixedBundle, surfacesRelPath);
    const fixedUiText = getBundleTextFile(fixedBundle, uiRelPath);

    let prevUiPitboxes = store.project.uiMeta.pitboxes;
    if (beforeUiText !== undefined) {
      try {
        prevUiPitboxes = parseUiTrackJson(beforeUiText).pitboxes;
      } catch {
        // Keep project.uiMeta.pitboxes fallback
      }
    }

    // Collect exact non-project-managed file diffs produced by this auto-fix
    const managedByProjectLower = new Set<string>([
      normalizeRelPath(surfacesRelPath).toLowerCase(),
      normalizeRelPath(uiRelPath).toLowerCase(),
      normalizeRelPath(`${fixedBundle.trackId}.kn5`).toLowerCase(),
      normalizeRelPath(`${compiledBefore.bundle.trackId}.kn5`).toLowerCase(),
    ]);

    const changedOverrideEntries: [string, Uint8Array][] = [];
    for (const [relPath, nextBytes] of fixedBundle.files.entries()) {
      if (managedByProjectLower.has(normalizeRelPath(relPath).toLowerCase())) continue;
      const beforeBytes = compiledBefore.bundle.files.get(relPath);
      if (!beforeBytes || !bytesEqual(beforeBytes, nextBytes)) {
        changedOverrideEntries.push([relPath, new Uint8Array(nextBytes)]);
      }
    }

    const surfacesChanged =
      fixedSurfacesText !== undefined && fixedSurfacesText !== beforeSurfacesText;
    const uiChanged =
      fixedUiText !== undefined && fixedUiText !== beforeUiText;
    const idChanged = fixedBundle.trackId !== store.project.id;

    if (isStaleSession()) return null;
    if (useStudioStore.getState().projectRevision !== startProjectRevision) {
      // Concurrent project edit occurred while this Create-mode auto-fix was running; abort cleanly.
      return null;
    }

    if (surfacesChanged || uiChanged || idChanged) {
      useStudioStore.getState().replaceProjectWithHistory((draft) => {
        if (idChanged) {
          draft.id = fixedBundle.trackId;
        }
        if (surfacesChanged && fixedSurfacesText) {
          try {
            const parsedSurfaces = parseSurfacesIni(fixedSurfacesText);
            if (parsedSurfaces.length > 0) {
              draft.surfaces = parsedSurfaces;
            }
          } catch {
            // keep existing surfaces
          }
        }
        if (uiChanged && fixedUiText) {
          try {
            const parsedUi = parseUiTrackJson(fixedUiText);
            draft.uiMeta = {
              ...draft.uiMeta,
              ...parsedUi,
            };
            const trimmedPits = parsedUi.pitboxes.trim();
            if (
              parsedUi.pitboxes !== prevUiPitboxes &&
              /^\d+$/.test(trimmedPits) &&
              draft.pitLane
            ) {
              const parsedPits = Number.parseInt(trimmedPits, 10);
              if (
                Number.isFinite(parsedPits) &&
                parsedPits >= DOMAIN_BOUNDS.pitStallCount.min &&
                parsedPits <= DOMAIN_BOUNDS.pitStallCount.max
              ) {
                draft.pitLane.stallCount = parsedPits;
              }
            }
          } catch {
            // keep existing uiMeta
          }
        }
      });
    }

    if (isStaleSession()) return null;
    const preRecompileState = useStudioStore.getState();
    // Merge auto-fix overrides onto the LATEST createBundleFileOverrides, evicting case-variants
    const nextOverrides: Record<string, Uint8Array> = {
      ...preRecompileState.m4.createBundleFileOverrides,
    };
    let overridesChanged = false;
    for (const [relPath, nextBytes] of changedOverrideEntries) {
      const targetLower = normalizeRelPath(relPath).toLowerCase();
      for (const existingKey of Object.keys(nextOverrides)) {
        if (normalizeRelPath(existingKey).toLowerCase() === targetLower) {
          delete nextOverrides[existingKey];
        }
      }
      nextOverrides[relPath] = nextBytes;
      overridesChanged = true;
    }

    if (surfacesChanged || uiChanged) {
      const surfacesLower = normalizeRelPath(surfacesRelPath).toLowerCase();
      const uiLower = normalizeRelPath(uiRelPath).toLowerCase();
      for (const key of Object.keys(nextOverrides)) {
        const normalizedKey = normalizeRelPath(key).toLowerCase();
        if (
          (surfacesChanged && normalizedKey === surfacesLower) ||
          (uiChanged && normalizedKey === uiLower)
        ) {
          delete nextOverrides[key];
          overridesChanged = true;
        }
      }
    }

    const nextBundleRevision =
      overridesChanged || surfacesChanged || uiChanged || idChanged
        ? preRecompileState.m4.bundleRevision + 1
        : preRecompileState.m4.bundleRevision;

    preRecompileState.patchM4State({
      createBundleFileOverrides: nextOverrides,
      bundleRevision: nextBundleRevision,
    });

    const latest = useStudioStore.getState();
    const expectedProjectRevAfterMutate = latest.projectRevision;
    const expectedBundleRevAfterMutate = latest.m4.bundleRevision;
    const recompiled = await buildEffectiveCreateBundle(
      latest.project,
      latest.m4,
      workerClient,
    );
    if (isStaleSession()) return null;

    invalidatePendingValidation();
    const commitCreate = useStudioStore.getState();
    if (
      isStaleSession() ||
      commitCreate.projectRevision !== expectedProjectRevAfterMutate ||
      commitCreate.m4.bundleRevision !== expectedBundleRevAfterMutate
    ) {
      return null;
    }

    commitCreate.patchM4State({
      compiledCreateBundle: recompiled.bundle,
      validationReport: recompiled.validation,
      activeAutoFixId: null,
    });
    commitCreate.setIoFeedback({
      kind: 'info',
      message: `Applied auto-fix "${autoFixId}" (${recompiled.validation.errors.length}E / ${recompiled.validation.warnings.length}W)`,
    });
    return recompiled.validation;
  } catch (err) {
    if (isStaleSession()) {
      return null;
    }
    const latest = useStudioStore.getState();
    if (myToken === activeAutoFixToken && latest.m4.activeAutoFixId === autoFixId) {
      latest.patchM4State({ activeAutoFixId: null });
    }
    latest.setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : `Auto-fix "${autoFixId}" failed.`,
    });
    return null;
  } finally {
    if (
      !isStaleSession() &&
      myToken === activeAutoFixToken &&
      useStudioStore.getState().m4.activeAutoFixId === autoFixId
    ) {
      useStudioStore.getState().patchM4State({ activeAutoFixId: null });
    }
  }
}

/**
 * Executes a one-click validation auto-fix via Web Worker, serialized through a
 * promise chain so concurrent clicks never clobber each other, synchronizes the
 * fixed state back into the active Edit bundle / KN5 scene or Create TrackProject,
 * and immediately re-validates.
 */
export function runValidationAutoFix(autoFixId: string): Promise<ValidationReport | null> {
  const current = useStudioStore.getState();
  const enqueuedMode: StudioMode = current.mode;
  const enqueuedEditMode: EditTrackMode = current.m4.editMode;
  const enqueuedHadExistingBundle = current.m4.existingBundle !== null;
  const enqueuedEditSessionGen =
    enqueuedMode === 'edit' ? getEditSessionGeneration() : null;
  const enqueuedCreateSessionGen = getCreateSessionGeneration();
  const enqueuedTemplateLoadVersion =
    enqueuedMode === 'create' || !enqueuedHadExistingBundle ? current.templateLoadVersion : null;

  if (current.m4.activeAutoFixId === null) {
    current.patchM4State({ activeAutoFixId: autoFixId });
  }
  const prev = autoFixChain;
  const resultPromise = prev.then(() =>
    executeValidationAutoFix(
      autoFixId,
      enqueuedMode,
      enqueuedEditMode,
      enqueuedHadExistingBundle,
      enqueuedEditSessionGen,
      enqueuedCreateSessionGen,
      enqueuedTemplateLoadVersion,
    ),
  );
  autoFixChain = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
}
