import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Kn5Node } from '@ac-studio/core';
import { useStudioStore } from './store/studioStore';
import type { RoadHitInfo, StudioExtensions, ViewportExtensionHooks } from './store/types';
import { workerClient } from './workers';
import { TrackIoSubBar } from './import-export';
import {
  EncryptedKn5Banner,
  OutlinerTabPanel,
  buildExternalKn5Scene,
  buildMarkerAndSelectionOverlay,
  type BuiltExternalScene,
  type BuiltMarkerOverlay,
} from './inspector';
import { AcObjectPlacerBar, placeAcObjectAtHit } from './objects';
import { AiMapPanel, CspPanel, ModelsPanel, SurfacesPanel, UiMetaPanel } from './data-panels';
import { ValidatorHudPanel, ValidatorStatusBadge, useLiveValidation } from './validator-hud';

function findNodeMaterialId(node: Kn5Node, targetName: string): number | null {
  if (node.name === targetName) {
    return node.nodeClass === 2 || node.nodeClass === 3 ? node.materialId : null;
  }
  for (const child of node.children) {
    const found = findNodeMaterialId(child, targetName);
    if (found !== null) return found;
  }
  return null;
}

/**
 * Built-in Milestone M4 Studio extensions hook.
 * Only active when `enabled === true` (i.e., when `<App />` is rendered without
 * an explicit `extensions` override prop), guaranteeing 100% backward compatibility
 * with M3 tests that pass custom `extensions`.
 */
export function useM4StudioExtensions(enabled: boolean): StudioExtensions {
  useLiveValidation(enabled, 200);

  const mode = useStudioStore((s) => s.mode);
  const kn5Scene = useStudioStore((s) => s.m4.kn5Scene);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const kn5Revision = useStudioStore((s) => s.m4.kn5Revision);
  const existingBundle = useStudioStore((s) => s.m4.existingBundle);
  const overlayObjects = useStudioStore((s) => s.m4.overlayObjects);
  const selectedSceneNodeName = useStudioStore((s) => s.m4.selectedSceneNodeName);
  const isPlacementActive = useStudioStore((s) => s.m4.isPlacementActive);
  const createPlacedObjects = useStudioStore((s) => s.project.placedObjects);

  // Sync ref-counted worker busy indicator to store
  useEffect(() => {
    if (!enabled) return;
    return workerClient.subscribeBusy((busy) => {
      const curr = useStudioStore.getState().m4.isWorkerBusy;
      if (curr !== busy) {
        useStudioStore.getState().patchM4State({ isWorkerBusy: busy });
      }
    });
  }, [enabled]);

  // Manage Three.js external KN5 scene lifecycle with strict disposal
  const [builtExternal, setBuiltExternal] = useState<BuiltExternalScene | null>(null);
  const [builtMarkers, setBuiltMarkers] = useState<BuiltMarkerOverlay | null>(null);
  const [externalRenderVersion, setExternalRenderVersion] = useState(0);
  const externalRef = useRef<BuiltExternalScene | null>(null);

  const hasOverlayPrimitivesKey = useMemo(
    () =>
      overlayObjects
        .filter((o) => o.kind === 'mesh')
        .map((o) => `${o.id}:${o.name}:${o.position.join(',')}`)
        .join('|'),
    [overlayObjects],
  );

  useEffect(() => {
    if (!enabled || mode !== 'edit' || (!kn5Scene && !kn5Encrypted)) {
      if (externalRef.current) {
        externalRef.current.dispose();
        externalRef.current = null;
      }
      setBuiltExternal(null);
      return;
    }

    const nextBuilt = buildExternalKn5Scene(kn5Scene, {
      encrypted: kn5Encrypted,
      overlayObjects,
    });
    externalRef.current = nextBuilt;
    setBuiltExternal(nextBuilt);

    return () => {
      nextBuilt.dispose();
      if (externalRef.current === nextBuilt) {
        externalRef.current = null;
      }
    };
  }, [enabled, mode, kn5Scene, kn5Encrypted, kn5Revision, hasOverlayPrimitivesKey]);

  // Rebuild 3D AC markers & amber selection highlight without reframing camera
  useEffect(() => {
    if (!enabled) {
      setBuiltMarkers(null);
      return;
    }

    const nextMarkers = buildMarkerAndSelectionOverlay({
      kn5Scene,
      externalBuilt: builtExternal,
      overlayObjects,
      createPlacedObjects,
      selectedNodeName: selectedSceneNodeName,
      mode,
    });
    setBuiltMarkers(nextMarkers);
    setExternalRenderVersion((v) => v + 1);

    return () => {
      nextMarkers.dispose();
    };
  }, [
    enabled,
    mode,
    kn5Scene,
    builtExternal,
    overlayObjects,
    createPlacedObjects,
    selectedSceneNodeName,
  ]);

  const handleRoadSurfaceClick = useCallback((hit: RoadHitInfo) => {
    const store = useStudioStore.getState();
    if (!store.m4.isPlacementActive) return;
    placeAcObjectAtHit(hit);
  }, []);

  const handleSceneObjectClick = useCallback((meshName: string) => {
    const store = useStudioStore.getState();
    if (store.m4.isPlacementActive) return;
    if (store.mode !== 'edit' || !store.m4.kn5Scene) return;
    const matId = findNodeMaterialId(store.m4.kn5Scene.root, meshName);
    store.patchM4State({
      selectedSceneNodeName: meshName,
      ...(matId !== null ? { selectedMaterialIndex: matId } : {}),
    });
  }, []);

  const hideCreateTrack =
    mode === 'edit' && (existingBundle !== null || kn5Scene !== null || kn5Encrypted);

  const viewportHooks = useMemo<ViewportExtensionHooks | undefined>(() => {
    if (!enabled) return undefined;
    return {
      externalSceneGroup: mode === 'edit' ? (builtExternal?.group ?? null) : null,
      markerOverlayGroup: builtMarkers?.group ?? null,
      externalRenderVersion,
      hideCreateTrack,
      isPlacementActive,
      onRoadSurfaceClick: handleRoadSurfaceClick,
      onSceneObjectClick: handleSceneObjectClick,
    };
  }, [
    enabled,
    mode,
    builtExternal,
    builtMarkers,
    externalRenderVersion,
    hideCreateTrack,
    isPlacementActive,
    handleRoadSurfaceClick,
    handleSceneObjectClick,
  ]);

  const extensions = useMemo<StudioExtensions>(() => {
    if (!enabled) return {};
    return {
      renderHeaderRight: () => <ValidatorStatusBadge />,
      renderToolbarSubBar: () => <TrackIoSubBar />,
      renderViewportOverlays: () => (
        <div className="m4-viewport-overlays">
          <div className="m4-viewport-overlay-row">
            <AcObjectPlacerBar />
          </div>
          <EncryptedKn5Banner />
        </div>
      ),
      panelSlots: {
        outliner: () => <OutlinerTabPanel />,
        surfaces: () => <SurfacesPanel />,
        'ui-meta': () => <UiMetaPanel />,
        models: () => <ModelsPanel />,
        ai: () => <AiMapPanel />,
        csp: () => <CspPanel />,
        validator: () => <ValidatorHudPanel />,
      },
      viewportHooks,
    };
  }, [enabled, viewportHooks]);

  return extensions;
}
