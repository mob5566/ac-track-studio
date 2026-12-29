import {
  DDS_MAGIC,
  cloneTrackBundle,
  decodeDds,
  decodePng,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  inspectDdsHeader,
  isPngSignature,
  parseModelsIni,
  resolveLayoutPaths,
  type CustomTextureAsset,
  type Kn5DummyNode,
  type Kn5Node,
  type Kn5Scene,
  type OverlayObject,
  type TrackBundle,
} from '@ac-studio/core';
import {
  bumpCreateSessionGeneration,
  bumpEditSessionGeneration,
  getCreateSessionGeneration,
  getEditSessionGeneration,
  useStudioStore,
} from '../store/studioStore';
import { getOverlayLayoutKey } from '../store/types';
import { invalidatePendingValidation } from '../validator-hud/validation-service';
import { workerClient } from '../workers';
import {
  buildEffectiveCreateBundle,
  buildEffectiveEditBundle,
  createBundleFromStandaloneKn5,
  detectAvailableLayouts,
  hasRootTrackLayout,
  isStandaloneKn5File,
  mergePersistedOverlayScene,
  resolveBaseKn5Info,
  safeNormalizeLower,
  sanitizeOverlayLayoutKey,
  triggerBrowserDownload,
} from './bundle-helpers';
import { pickAndReadTrackFolder, pickAndWriteTrackFolder } from './fs-access';

async function readBrowserFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Failed to read file bytes.'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('File read error.'));
    reader.readAsArrayBuffer(file);
  });
}

function isDdsSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const magic =
    (bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0;
  return magic === DDS_MAGIC;
}

let pendingTextureUpload: Promise<void> = Promise.resolve();

function collectUpperNodeNames(node: Kn5Node, out: Set<string>): void {
  out.add(node.name.toUpperCase());
  for (const child of node.children) {
    collectUpperNodeNames(child, out);
  }
}

/**
 * Pure non-mutating scene merger for Edit-Mode `.glb` export: combines a base KN5 scene
 * with a compiled overlay KN5 scene (unique textures, appended materials with remapped
 * `materialId` offsets, and unique-named overlay nodes mounted under `OVERLAY_ROOT`).
 */
export function mergeKn5SceneWithOverlay(
  baseScene: Kn5Scene,
  overlayScene: Kn5Scene,
): Kn5Scene {
  const textures = [...baseScene.textures];
  const seenTexturesLower = new Set(
    textures.filter((t) => t.type !== 0).map((t) => t.name.toLowerCase()),
  );
  for (const ovTex of overlayScene.textures) {
    const lower = ovTex.name.toLowerCase();
    if (!seenTexturesLower.has(lower)) {
      if (ovTex.type !== 0) {
        seenTexturesLower.add(lower);
      }
      textures.push({ ...ovTex });
    }
  }

  const materialOffset = baseScene.materials.length;
  const materials = [...baseScene.materials, ...overlayScene.materials];

  const usedNamesUpper = new Set<string>();
  collectUpperNodeNames(baseScene.root, usedNamesUpper);

  const allocateUniqueName = (rawName: string): string => {
    const base = rawName.trim() || 'OVERLAY_NODE';
    if (!usedNamesUpper.has(base.toUpperCase())) {
      usedNamesUpper.add(base.toUpperCase());
      return base;
    }
    let idx = 1;
    while (usedNamesUpper.has(`${base}_ovl${idx}`.toUpperCase())) {
      idx += 1;
    }
    const next = `${base}_ovl${idx}`;
    usedNamesUpper.add(next.toUpperCase());
    return next;
  };

  const remapNode = (node: Kn5Node): Kn5Node => {
    const name = allocateUniqueName(node.name);
    const children = node.children.map(remapNode);
    if (node.nodeClass === 1) {
      return {
        ...node,
        name,
        children,
      };
    }
    return {
      ...node,
      name,
      materialId: node.materialId >= 0 ? node.materialId + materialOffset : node.materialId,
      children,
    };
  };

  const rootTransform =
    overlayScene.root.transform && overlayScene.root.transform.length === 16
      ? new Float32Array(overlayScene.root.transform)
      : new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  const overlayRoot: Kn5DummyNode = {
    nodeClass: 1,
    name: allocateUniqueName('OVERLAY_ROOT'),
    active: true,
    transform: rootTransform,
    children: overlayScene.root.children.map(remapNode),
  };

  return {
    ...baseScene,
    textures,
    materials,
    root: {
      ...baseScene.root,
      children: [...baseScene.root.children, overlayRoot],
    },
  };
}

export interface ImportTrackBundleOptions {
  preserveActiveTab?: boolean;
  preserveEditMode?: boolean;
  overlayObjectsByLayout?: Record<string, OverlayObject[]>;
}

/**
 * Unified import pipeline shared by `.zip`, standalone `.kn5`, and File System Access API folder imports.
 */
export async function importTrackBundleIntoStore(
  rawBundle: TrackBundle,
  options?: ImportTrackBundleOptions,
): Promise<void> {
  const sessionGen = bumpEditSessionGeneration();
  bumpCreateSessionGeneration();
  invalidatePendingValidation();
  const store = useStudioStore.getState();
  if (store.m4.activeAutoFixId !== null) {
    store.patchM4State({ activeAutoFixId: null });
  }
  const tabAtStart = store.activeTab;
  const bundle = cloneTrackBundle(rawBundle);
  const availableLayouts = detectAvailableLayouts(bundle);

  // Default layoutId when multiple layouts exist without a root data/ or models.ini
  if (!bundle.layoutId && availableLayouts.length > 0 && !hasRootTrackLayout(bundle)) {
    bundle.layoutId = availableLayouts[0];
  }

  const activeLayoutKey = getOverlayLayoutKey(bundle.layoutId);
  const restoredOverlaysByLayout = options?.overlayObjectsByLayout;
  const restoredOverlays = restoredOverlaysByLayout
    ? (restoredOverlaysByLayout[activeLayoutKey] ?? [])
    : undefined;

  const finalizeTabAfterImport = (): void => {
    const latest = useStudioStore.getState();
    const currentTab = latest.activeTab;
    latest.setMode('edit');
    if (
      !options?.preserveActiveTab &&
      (currentTab === tabAtStart || currentTab === 'spline')
    ) {
      latest.setActiveTab('outliner');
    }
  };

  const validationPromise = workerClient
    .validateTrackBundle(bundle, { target: store.m4.validationTarget })
    .catch(() => null);

  const baseKn5 = resolveBaseKn5Info(bundle);
  if (!baseKn5) {
    const initialValidation = await validationPromise;
    if (sessionGen !== getEditSessionGeneration()) {
      return;
    }
    invalidatePendingValidation();
    const latest = useStudioStore.getState();
    latest.setExistingTrackData({
      bundle,
      kn5Scene: null,
      encrypted: false,
      editMode: 'overlay',
      baseKn5Path: null,
      baseKn5OriginalBytes: null,
      availableLayouts,
      overlayObjects: restoredOverlays,
      overlayObjectsByLayout: restoredOverlaysByLayout,
      validationReport: initialValidation,
    });
    finalizeTabAfterImport();
    latest.setIoFeedback({
      kind: 'error',
      message: `Imported "${bundle.trackId}" but no .kn5 geometry file was found.`,
    });
    return;
  }

  const pristineBytes = new Uint8Array(baseKn5.bytes.byteLength);
  pristineBytes.set(baseKn5.bytes);

  try {
    const [parsed, initialValidation] = await Promise.all([
      workerClient.parseKn5(pristineBytes),
      validationPromise,
    ]);
    if (sessionGen !== getEditSessionGeneration()) {
      return;
    }
    invalidatePendingValidation();
    const latest = useStudioStore.getState();
    if (parsed.ok) {
      const nextEditMode = options?.preserveEditMode ? 'direct' : 'overlay';
      latest.setExistingTrackData({
        bundle,
        kn5Scene: parsed.scene,
        encrypted: false,
        editMode: nextEditMode,
        baseKn5Path: baseKn5.path,
        baseKn5OriginalBytes: pristineBytes,
        availableLayouts,
        overlayObjects: restoredOverlays,
        overlayObjectsByLayout: restoredOverlaysByLayout,
        validationReport: initialValidation,
      });
      finalizeTabAfterImport();
      latest.setIoFeedback({
        kind: 'info',
        message: `Loaded ${bundle.trackId} (${baseKn5.path}) in ${nextEditMode === 'direct' ? 'Direct Edit' : 'Overlay'} Mode`,
      });
    } else if (parsed.encrypted) {
      latest.setExistingTrackData({
        bundle,
        kn5Scene: null,
        encrypted: true,
        editMode: 'encrypted-readonly',
        baseKn5Path: baseKn5.path,
        baseKn5OriginalBytes: pristineBytes,
        availableLayouts,
        overlayObjects: restoredOverlays,
        overlayObjectsByLayout: restoredOverlaysByLayout,
        validationReport: initialValidation,
      });
      finalizeTabAfterImport();
      latest.setIoFeedback({
        kind: 'info',
        message: `Loaded encrypted KN5ENC track "${bundle.trackId}" (Read-Only + Overlay Mode)`,
      });
    } else {
      latest.setExistingTrackData({
        bundle,
        kn5Scene: null,
        encrypted: false,
        editMode: 'overlay',
        baseKn5Path: baseKn5.path,
        baseKn5OriginalBytes: pristineBytes,
        availableLayouts,
        overlayObjects: restoredOverlays,
        overlayObjectsByLayout: restoredOverlaysByLayout,
        validationReport: initialValidation,
      });
      finalizeTabAfterImport();
      latest.setIoFeedback({
        kind: 'error',
        message: `Failed to parse ${baseKn5.path}: ${parsed.error}`,
      });
    }
  } catch (err) {
    if (sessionGen !== getEditSessionGeneration()) {
      return;
    }
    bumpEditSessionGeneration();
    bumpCreateSessionGeneration();
    const latest = useStudioStore.getState();
    if (latest.m4.activeAutoFixId !== null) {
      latest.patchM4State({ activeAutoFixId: null });
    }
    latest.setIoFeedback({
      kind: 'error',
      message:
        err instanceof Error
          ? err.message
          : `Failed to parse ${baseKn5.path} for track "${bundle.trackId}".`,
    });
  }
}

export async function switchActiveEditLayout(layoutId: string | undefined): Promise<void> {
  const store = useStudioStore.getState();
  const current = store.m4.existingBundle;
  if (!current) return;

  const normalizedNext = layoutId && layoutId.length > 0 ? layoutId : undefined;
  if ((current.layoutId ?? undefined) === normalizedNext) {
    return;
  }

  const sessionGen = bumpEditSessionGeneration();
  invalidatePendingValidation();
  if (store.m4.activeAutoFixId !== null) {
    store.patchM4State({ activeAutoFixId: null });
  }

  const currentKey = getOverlayLayoutKey(current.layoutId);
  const nextKey = getOverlayLayoutKey(normalizedNext);
  const nextOverlayByLayout: Record<string, OverlayObject[]> = {
    ...store.m4.overlayObjectsByLayout,
    [currentKey]: store.m4.overlayObjects,
  };

  const updated = cloneTrackBundle(current);
  updated.layoutId = normalizedNext;

  const nextBaseKn5 = resolveBaseKn5Info(updated);
  const sameBaseKn5 =
    nextBaseKn5 !== null &&
    store.m4.baseKn5Path !== null &&
    nextBaseKn5.path.toLowerCase() === store.m4.baseKn5Path.toLowerCase();

  if (sameBaseKn5) {
    const nextOverlays = nextOverlayByLayout[nextKey] ?? [];
    store.patchM4State({
      existingBundle: updated,
      overlayObjects: nextOverlays,
      overlayObjectsByLayout: nextOverlayByLayout,
      selectedSceneNodeName: null,
      activeAutoFixId: null,
      bundleRevision: store.m4.bundleRevision + 1,
    });
    store.setIoFeedback({
      kind: 'info',
      message: `Switched to layout "${normalizedNext ?? 'root'}"`,
    });
    return;
  }

  // Different base .kn5 for the target layout: flush dirty Direct Edit KN5 changes first
  try {
    if (
      store.m4.editMode === 'direct' &&
      store.m4.kn5Dirty &&
      store.m4.kn5Scene &&
      store.m4.baseKn5Path
    ) {
      const repacked = await workerClient.writeKn5(store.m4.kn5Scene);
      if (sessionGen !== getEditSessionGeneration()) {
        return;
      }
      updated.files.set(store.m4.baseKn5Path, repacked);
    }

    await importTrackBundleIntoStore(updated, {
      preserveActiveTab: true,
      preserveEditMode: store.m4.editMode === 'direct',
      overlayObjectsByLayout: nextOverlayByLayout,
    });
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
          : `Failed to switch to layout "${normalizedNext ?? 'root'}".`,
    });
  }
}

export async function importTrackZipOrKn5File(file: File): Promise<void> {
  const importGen = bumpEditSessionGeneration();
  bumpCreateSessionGeneration();
  const initialStore = useStudioStore.getState();
  if (initialStore.m4.activeAutoFixId !== null) {
    initialStore.patchM4State({ activeAutoFixId: null });
  }
  try {
    const bytes = await readBrowserFileBytes(file);
    if (importGen !== getEditSessionGeneration()) {
      return;
    }
    if (isStandaloneKn5File(file.name, bytes)) {
      const bundle = createBundleFromStandaloneKn5(file.name, bytes);
      await importTrackBundleIntoStore(bundle);
      return;
    }

    const bundle = await workerClient.unpackTrackZip(bytes);
    if (importGen !== getEditSessionGeneration()) {
      return;
    }
    await importTrackBundleIntoStore(bundle);
  } catch (err) {
    if (importGen !== getEditSessionGeneration()) {
      return;
    }
    bumpEditSessionGeneration();
    bumpCreateSessionGeneration();
    const latest = useStudioStore.getState();
    if (latest.m4.activeAutoFixId !== null) {
      latest.patchM4State({ activeAutoFixId: null });
    }
    latest.setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : `Failed to import ${file.name}`,
    });
  }
}

export async function importTrackFromFolder(): Promise<void> {
  const startEditGen = getEditSessionGeneration();
  try {
    const result = await pickAndReadTrackFolder();
    if (getEditSessionGeneration() !== startEditGen) {
      return;
    }
    if (result.status === 'cancelled') return;
    if (result.status === 'unsupported' || result.status === 'error') {
      useStudioStore.getState().setIoFeedback({ kind: 'error', message: result.error });
      return;
    }
    await importTrackBundleIntoStore(result.value);
  } catch (err) {
    if (getEditSessionGeneration() !== startEditGen) {
      return;
    }
    useStudioStore.getState().setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : 'Failed to import track folder.',
    });
  }
}

export async function buildExportBundleForCurrentMode(): Promise<{
  bundle: TrackBundle;
  scene: Kn5Scene | null;
}> {
  await pendingTextureUpload;
  const state = useStudioStore.getState();
  if (state.mode === 'edit' && state.m4.existingBundle) {
    const bundle = await buildEffectiveEditBundle(state.m4, workerClient);
    return { bundle, scene: state.m4.kn5Scene };
  }

  const startCreateGen = getCreateSessionGeneration();
  const startRevision = state.projectRevision;
  const startTemplateVer = state.templateLoadVersion;
  const startValidationTarget = state.m4.validationTarget;
  const startTextureFormat = state.m4.exportTextureFormat;
  const startOverrides = state.m4.createBundleFileOverrides;

  const compiled = await buildEffectiveCreateBundle(state.project, state.m4, workerClient);
  const latest = useStudioStore.getState();
  if (
    latest.mode === 'create' &&
    getCreateSessionGeneration() === startCreateGen &&
    latest.projectRevision === startRevision &&
    latest.templateLoadVersion === startTemplateVer &&
    latest.m4.validationTarget === startValidationTarget &&
    latest.m4.exportTextureFormat === startTextureFormat &&
    latest.m4.createBundleFileOverrides === startOverrides
  ) {
    latest.patchM4State({
      compiledCreateBundle: compiled.bundle,
      validationReport: compiled.validation,
    });
  }
  return { bundle: compiled.bundle, scene: compiled.mainScene };
}

export async function exportTrackAsCmZip(): Promise<Uint8Array | null> {
  const store = useStudioStore.getState();
  try {
    const { bundle } = await buildExportBundleForCurrentMode();
    const zipBytes = await workerClient.packTrackZip(bundle, { includeRootFolder: true });
    const filename = `${bundle.trackId}.zip`;
    triggerBrowserDownload(zipBytes, filename, 'application/zip');
    store.setIoFeedback({
      kind: 'info',
      message: `Exported CM .zip: ${filename} (${bundle.files.size} files)`,
    });
    return zipBytes;
  } catch (err) {
    store.setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : 'Failed to export CM .zip',
    });
    return null;
  }
}

export async function exportTrackToFolder(): Promise<void> {
  const store = useStudioStore.getState();
  try {
    const { bundle } = await buildExportBundleForCurrentMode();
    const res = await pickAndWriteTrackFolder(bundle);
    if (res.status === 'cancelled') return;
    if (res.status === 'unsupported' || res.status === 'error') {
      store.setIoFeedback({ kind: 'error', message: res.error });
      return;
    }
    store.setIoFeedback({
      kind: 'info',
      message: `Exported ${res.value.fileCount} files to folder "${res.value.folderName}"`,
    });
  } catch (err) {
    store.setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : 'Failed to export track folder',
    });
  }
}

export async function exportTrackAsGlb(): Promise<Uint8Array | null> {
  await pendingTextureUpload;
  const store = useStudioStore.getState();
  try {
    let scene: Kn5Scene | null = null;
    let trackId = store.project.id || 'track';

    if (store.mode === 'edit' && store.m4.existingBundle) {
      trackId = store.m4.existingBundle.trackId;
      if (store.m4.kn5Encrypted || !store.m4.kn5Scene) {
        store.setIoFeedback({
          kind: 'error',
          message: store.m4.kn5Encrypted
            ? 'Cannot export .glb from an encrypted KN5ENC track.'
            : 'No unencrypted .kn5 scene is loaded to export as .glb.',
        });
        return null;
      }
      scene = store.m4.kn5Scene;
      const compileLayoutKey = store.m4.existingBundle.layoutId ?? 'overlay';
      const expectedOverlayName = `overlay_${sanitizeOverlayLayoutKey(compileLayoutKey)}.kn5`;
      const expectedOverlayLower = expectedOverlayName.toLowerCase();
      const baseKn5Lower = store.m4.baseKn5Path ? safeNormalizeLower(store.m4.baseKn5Path) : null;

      let shouldIncludePriorOverlay = store.m4.overlayObjects.length > 0;
      if (!shouldIncludePriorOverlay) {
        const layoutPaths = resolveLayoutPaths(store.m4.existingBundle);
        const modelsText = getBundleTextFile(store.m4.existingBundle, layoutPaths.modelsIniPath);
        if (modelsText) {
          try {
            const modelsCfg = parseModelsIni(modelsText);
            shouldIncludePriorOverlay = modelsCfg.models.some(
              (m) => safeNormalizeLower(m.file) === expectedOverlayLower,
            );
          } catch {
            shouldIncludePriorOverlay = false;
          }
        }
      }

      let priorOverlayScene: Kn5Scene | null = null;
      if (shouldIncludePriorOverlay) {
        const priorLookup = findBundleFileCaseInsensitive(
          store.m4.existingBundle,
          expectedOverlayName,
        );
        if (priorLookup && safeNormalizeLower(priorLookup.actualPath) !== baseKn5Lower) {
          try {
            const parsedPrior = await workerClient.parseKn5(priorLookup.data);
            if (parsedPrior.ok) {
              priorOverlayScene = parsedPrior.scene;
            }
          } catch {
            // ignore corrupt/unparseable prior overlay during .glb export
          }
        }
      }

      let effectiveOverlayScene: Kn5Scene | null = null;
      if (store.m4.overlayObjects.length > 0) {
        const compiledOverlay = await workerClient.compileOverlayKn5(
          store.m4.overlayObjects,
          store.m4.existingBundle.trackId,
          compileLayoutKey,
        );
        effectiveOverlayScene = priorOverlayScene
          ? mergePersistedOverlayScene(
              priorOverlayScene,
              compiledOverlay.scene,
              store.m4.overlayObjects,
            )
          : compiledOverlay.scene;
      } else if (priorOverlayScene) {
        effectiveOverlayScene = priorOverlayScene;
      }

      if (effectiveOverlayScene) {
        scene = mergeKn5SceneWithOverlay(store.m4.kn5Scene, effectiveOverlayScene);
      }
    } else {
      const compiled = await buildEffectiveCreateBundle(store.project, store.m4, workerClient);
      scene = compiled.mainScene;
      trackId = compiled.bundle.trackId;
    }

    const glbBytes = await workerClient.exportKn5ToGlb(scene);
    const filename = `${trackId}.glb`;
    triggerBrowserDownload(glbBytes, filename, 'model/gltf-binary');
    store.setIoFeedback({
      kind: 'info',
      message: `Exported ${filename} (${Math.round(glbBytes.byteLength / 1024)} KB)`,
    });
    return glbBytes;
  } catch (err) {
    store.setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : 'Failed to export .glb',
    });
    return null;
  }
}

/**
 * Handles custom PNG/DDS texture uploads from the single mounted `texture-upload-input`.
 */
async function executeTextureUploadFile(file: File): Promise<void> {
  try {
    const bytes = await readBrowserFileBytes(file);
    const store = useStudioStore.getState();
    const isPng = isPngSignature(bytes);
    const isDds = isDdsSignature(bytes);

    if (!isPng && !isDds) {
      store.setIoFeedback({
        kind: 'error',
        message: 'Invalid or unsupported texture format. Expected a valid PNG or DX9 DDS image.',
      });
      return;
    }

    if (isPng) {
      try {
        const decoded = decodePng(bytes);
        if (decoded.width <= 0 || decoded.height <= 0 || decoded.data.byteLength === 0) {
          throw new Error('Decoded PNG has invalid dimensions.');
        }
      } catch (err) {
        store.setIoFeedback({
          kind: 'error',
          message: `Invalid PNG texture "${file.name}": ${err instanceof Error ? err.message : 'corrupt PNG data.'}`,
        });
        return;
      }
    } else {
      try {
        const info = inspectDdsHeader(bytes);
        if (info.isDx10) {
          store.setIoFeedback({
            kind: 'error',
            message: `Unsupported DX10 DDS texture "${file.name}": vanilla AC requires DX9 DDS (DXT1/DXT3/DXT5/RGBA).`,
          });
          return;
        }
        const decoded = decodeDds(bytes);
        if (decoded.width <= 0 || decoded.height <= 0 || decoded.data.byteLength === 0) {
          throw new Error('Decoded DDS has invalid dimensions.');
        }
      } catch (err) {
        store.setIoFeedback({
          kind: 'error',
          message: `Invalid DDS texture "${file.name}": ${err instanceof Error ? err.message : 'corrupt DDS data.'}`,
        });
        return;
      }
    }

    const cleanFilename =
      file.name.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+/, '') ||
      (isDds ? 'custom_tex.dds' : 'custom_tex.png');

    // Edit Mode handling
    if (store.mode === 'edit' && store.m4.existingBundle) {
      if (store.m4.editMode !== 'direct' || !store.m4.kn5Scene) {
        store.setIoFeedback({
          kind: 'error',
          message: store.m4.kn5Encrypted
            ? 'Encrypted KN5ENC track textures are read-only.'
            : 'Unlock Direct Edit first to replace .kn5 textures.',
        });
        return;
      }

      const scene = store.m4.kn5Scene;
      const matIdx =
        store.m4.selectedMaterialIndex !== null &&
        store.m4.selectedMaterialIndex >= 0 &&
        store.m4.selectedMaterialIndex < scene.materials.length
          ? store.m4.selectedMaterialIndex
          : 0;
      const targetMat = scene.materials[matIdx];
      if (!targetMat) {
        store.setIoFeedback({ kind: 'error', message: 'No material available in loaded .kn5.' });
        return;
      }

      const nextTextures = scene.textures.map((t) => ({ ...t }));
      const existingTexIdx = nextTextures.findIndex(
        (t) => t.name.toLowerCase() === cleanFilename.toLowerCase(),
      );
      if (existingTexIdx >= 0) {
        nextTextures[existingTexIdx] = {
          type: 1,
          name: cleanFilename,
          data: new Uint8Array(bytes),
        };
      } else {
        nextTextures.push({
          type: 1,
          name: cleanFilename,
          data: new Uint8Array(bytes),
        });
      }

      const nextMaterials = scene.materials.map((m, idx) => {
        if (idx !== matIdx) return m;
        const mappings = m.textureMappings.map((tm) => ({ ...tm }));
        const diffuseMapping = mappings.find(
          (tm) => tm.slotName.toLowerCase() === 'txdiffuse',
        );
        if (diffuseMapping) {
          diffuseMapping.textureName = cleanFilename;
        } else {
          mappings.unshift({
            slotName: 'txDiffuse',
            txSlot: 0,
            textureName: cleanFilename,
          });
          for (let slotIdx = 0; slotIdx < mappings.length; slotIdx += 1) {
            mappings[slotIdx]!.txSlot = slotIdx;
          }
        }
        return {
          ...m,
          textureMappings: mappings,
        };
      });

      const updatedScene: Kn5Scene = {
        ...scene,
        textures: nextTextures,
        materials: nextMaterials,
      };

      store.patchM4State({
        kn5Scene: updatedScene,
        selectedMaterialIndex: matIdx,
        kn5Dirty: true,
        kn5Revision: store.m4.kn5Revision + 1,
      });
      store.setIoFeedback({
        kind: 'info',
        message: `Bound ${cleanFilename} to ${targetMat.name} (txDiffuse)`,
      });
      return;
    }

    // Create Mode handling: attach to project.customTextures
    const slot = store.m4.customTextureSlot || 'road';
    const mimeType: CustomTextureAsset['mimeType'] = isDds ? 'image/vnd-ms.dds' : 'image/png';
    const asset: CustomTextureAsset = {
      filename: cleanFilename,
      slot,
      mimeType,
      data: new Uint8Array(bytes),
    };

    store.replaceProjectWithHistory((draft) => {
      if (!draft.customTextures) {
        draft.customTextures = {};
      }
      draft.customTextures[slot] = asset;
    });
    store.setIoFeedback({
      kind: 'info',
      message: `Attached custom texture "${cleanFilename}" to ${slot} slot`,
    });
  } catch (err) {
    useStudioStore.getState().setIoFeedback({
      kind: 'error',
      message: err instanceof Error ? err.message : 'Failed to upload texture.',
    });
  }
}

export function handleTextureUploadFile(file: File): Promise<void> {
  const prev = pendingTextureUpload;
  const current = prev.then(() => executeTextureUploadFile(file));
  pendingTextureUpload = current.then(
    () => undefined,
    () => undefined,
  );
  return current;
}

export function triggerTextureUploadPicker(): void {
  if (typeof document === 'undefined') return;
  const input = document.querySelector<HTMLInputElement>('[data-testid="texture-upload-input"]');
  input?.click();
}
