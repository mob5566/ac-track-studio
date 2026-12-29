import { create } from 'zustand';
import {
  createStarterTemplate,
  type OverlayObject,
  type PlacedAcObjectType,
  type SegmentRange,
  type SplineNode,
  type StarterTemplateId,
  type TrackBundle,
  type TrackProject,
  type ValidationReport,
  type Kn5Scene,
} from '@ac-studio/core';
import {
  DOMAIN_BOUNDS,
  MAX_HISTORY,
  getOverlayLayoutKey,
  type AcPlacementSelectType,
  type AutosaveStatus,
  type CameraMode,
  type CommitMutationOptions,
  type CustomTextureSlot,
  type EditTrackMode,
  type HistoryState,
  type IoFeedback,
  type M4ExtensionState,
  type PitLanePatch,
  type SegmentRangePatch,
  type SplineNodePatch,
  type StudioMode,
  type StudioTabId,
  type ViewportStats,
} from './types';
import {
  clampFinite,
  clampIntFinite,
  cloneProject,
  computePitLateralOffset,
  createDefaultPitLane,
  findNonOverlappingRange,
  makeUniqueId,
  sanitizePitSide,
  sanitizeSide,
  sanitizeTrackProject,
  synthesizePitLaneNodes,
} from './validation';

export interface StudioStoreState {
  project: TrackProject;
  projectRevision: number;
  templateLoadVersion: number;
  selectedNodeIndex: number;
  selectedKerbIndex: number | null;
  selectedWallIndex: number | null;
  mode: StudioMode;
  activeTab: StudioTabId;
  showPhysicsOverlay: boolean;
  showWireframe: boolean;
  isFlythroughActive: boolean;
  cameraMode: CameraMode;
  autosaveStatus: AutosaveStatus;
  autosaveError: string | null;
  ioFeedback: IoFeedback | null;
  viewportStats: ViewportStats;
  history: HistoryState;
  m4: M4ExtensionState;
}

export interface StudioStoreActions {
  // Mode & tabs
  setMode: (mode: StudioMode) => void;
  setActiveTab: (tab: StudioTabId) => void;

  // Selection
  selectNode: (index: number) => void;
  selectKerbRange: (index: number | null) => void;
  selectWallRange: (index: number | null) => void;

  // Project mutations (history-tracked)
  updateNode: (index: number, patch: SplineNodePatch) => void;
  beginCoalescedEdit: () => void;
  endCoalescedEdit: () => void;
  cancelCoalescedEdit: () => void;
  beginDragMutation: () => void;
  updateNodeDuringDrag: (index: number, patch: SplineNodePatch) => void;
  endDragMutation: () => void;
  addNode: () => void;
  deleteSelectedNode: () => void;
  toggleClosedLoop: () => void;

  // Pit lane
  togglePitLane: () => void;
  updatePitLane: (patch: PitLanePatch) => void;

  // Kerb & Wall ranges
  addKerbRange: () => void;
  updateKerbRange: (index: number, patch: SegmentRangePatch) => void;
  removeKerbRange: (index: number) => void;
  addWallRange: () => void;
  updateWallRange: (index: number, patch: SegmentRangePatch) => void;
  removeWallRange: (index: number) => void;

  // History
  undo: () => void;
  redo: () => void;

  // Project loading & hydration
  loadTemplate: (id: StarterTemplateId) => void;
  loadProjectFromActrack: (project: TrackProject) => void;
  hydrateProject: (project: TrackProject) => void;
  replaceProjectWithHistory: (updater: (draft: TrackProject) => void) => void;

  // Viewport toggles & stats
  togglePhysicsOverlay: () => void;
  setShowPhysicsOverlay: (visible: boolean) => void;
  toggleWireframe: () => void;
  setCameraMode: (mode: CameraMode) => void;
  toggleFlythrough: () => void;
  setFlythroughActive: (active: boolean) => void;
  setViewportStats: (stats: ViewportStats) => void;

  // Persistence & feedback
  setAutosaveStatus: (status: AutosaveStatus, error?: string | null) => void;
  setIoFeedback: (feedback: IoFeedback | null) => void;

  // M4 Extension Slice setters
  patchM4State: (patch: Partial<M4ExtensionState>) => void;
  resetM4State: () => void;
  setExistingTrackData: (payload: {
    bundle: TrackBundle | null;
    kn5Scene: Kn5Scene | null;
    encrypted: boolean;
    editMode: EditTrackMode;
    baseKn5Path?: string | null;
    baseKn5OriginalBytes?: Uint8Array | null;
    availableLayouts?: string[];
    overlayObjects?: OverlayObject[];
    overlayObjectsByLayout?: Record<string, OverlayObject[]>;
    kn5Dirty?: boolean;
    validationReport?: ValidationReport | null;
  }) => void;
  setPlacementMode: (placementMode: PlacedAcObjectType | null) => void;
  setSelectedPlacementType: (placementType: AcPlacementSelectType) => void;
  setIsPlacementActive: (active: boolean) => void;
  togglePlacementActive: () => void;
  setExportTextureFormat: (format: 'dds' | 'png') => void;
  setCustomTextureSlot: (slot: CustomTextureSlot) => void;
  setValidationTarget: (target: 'vanilla' | 'csp') => void;
  setValidationReport: (report: ValidationReport | null) => void;
  setOverlayObjects: (objects: OverlayObject[]) => void;
  bumpBundleRevision: () => void;
  bumpKn5Revision: () => void;

  // Testing / reset helper
  resetStudio: (templateId?: StarterTemplateId) => void;
}

export type StudioStore = StudioStoreState & StudioStoreActions;

function mapSelectTypeToPlacedType(selectType: AcPlacementSelectType): PlacedAcObjectType {
  if (selectType === 'AC_TIME_0' || selectType === 'AC_TIME_1' || selectType === 'AC_TIME_2') {
    return 'AC_TIME';
  }
  return selectType;
}

function createInitialM4State(): M4ExtensionState {
  return {
    existingBundle: null,
    kn5Scene: null,
    kn5Encrypted: false,
    editMode: 'overlay',
    selectedSceneNodeName: null,
    selectedMaterialIndex: null,
    overlayObjects: [],
    overlayObjectsByLayout: {},
    placementMode: null,
    validationReport: null,
    exportTextureFormat: 'dds',
    isWorkerBusy: false,
    baseKn5Path: null,
    baseKn5OriginalBytes: null,
    availableLayouts: [],
    kn5Dirty: false,
    bundleRevision: 0,
    kn5Revision: 0,
    selectedPlacementType: 'AC_PIT',
    isPlacementActive: false,
    validationTarget: 'vanilla',
    compiledCreateBundle: null,
    createBundleFileOverrides: {},
    customTextureSlot: 'road',
    activeAutoFixId: null,
  };
}

function createInitialState(templateId: StarterTemplateId = 'club_circuit'): StudioStoreState {
  const project = sanitizeTrackProject(createStarterTemplate(templateId));
  return {
    project,
    projectRevision: 0,
    templateLoadVersion: 0,
    selectedNodeIndex: 0,
    selectedKerbIndex: null,
    selectedWallIndex: null,
    mode: 'create',
    activeTab: 'spline',
    showPhysicsOverlay: false,
    showWireframe: false,
    isFlythroughActive: false,
    cameraMode: 'orbit',
    autosaveStatus: 'idle',
    autosaveError: null,
    ioFeedback: null,
    viewportStats: {
      trackLengthMeters: 0,
      nodeCount: project.mainSpline.nodes.length,
      physicsTriangles: 0,
      visualTriangles: 0,
      roadChunks: 0,
    },
    history: {
      past: [],
      future: [],
    },
    m4: createInitialM4State(),
  };
}

interface CoalescedEditSession {
  snapshot: TrackProject;
  prevPast: TrackProject[];
  prevFuture: TrackProject[];
  modified: boolean;
}

let dragSnapshot: TrackProject | null = null;
let dragDidModify = false;
let coalescedEditSession: CoalescedEditSession | null = null;
let editSessionGeneration = 0;
let createSessionGeneration = 0;

/**
 * Monotonically bumps the active Edit-Mode session generation so any stale async
 * KN5 parse/write/import/rollback completions are cleanly discarded.
 */
export function bumpEditSessionGeneration(): number {
  editSessionGeneration += 1;
  return editSessionGeneration;
}

export function getEditSessionGeneration(): number {
  return editSessionGeneration;
}

/**
 * Monotonically bumps the active Create-Mode project/session generation so stale
 * async Create-Mode auto-fixes cannot overwrite a newer template, project, or mode.
 */
export function bumpCreateSessionGeneration(): number {
  createSessionGeneration += 1;
  return createSessionGeneration;
}

export function getCreateSessionGeneration(): number {
  return createSessionGeneration;
}

function pushPast(past: TrackProject[], snapshot: TrackProject): TrackProject[] {
  const next = [...past, snapshot];
  if (next.length > MAX_HISTORY) {
    return next.slice(next.length - MAX_HISTORY);
  }
  return next;
}

function applyNodePatch(node: SplineNode, patch: SplineNodePatch): SplineNode {
  return {
    ...node,
    x:
      patch.x !== undefined
        ? clampFinite(patch.x, DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, node.x)
        : node.x,
    y:
      patch.y !== undefined
        ? clampFinite(patch.y, DOMAIN_BOUNDS.coordY.min, DOMAIN_BOUNDS.coordY.max, node.y)
        : node.y,
    z:
      patch.z !== undefined
        ? clampFinite(patch.z, DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, node.z)
        : node.z,
    width:
      patch.width !== undefined
        ? clampFinite(patch.width, DOMAIN_BOUNDS.width.min, DOMAIN_BOUNDS.width.max, node.width)
        : node.width,
    bankingDeg:
      patch.bankingDeg !== undefined
        ? clampFinite(
            patch.bankingDeg,
            DOMAIN_BOUNDS.bankingDeg.min,
            DOMAIN_BOUNDS.bankingDeg.max,
            node.bankingDeg,
          )
        : node.bankingDeg,
  };
}

function nodesEqual(a: SplineNode, b: SplineNode): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.z === b.z &&
    a.width === b.width &&
    a.bankingDeg === b.bankingDeg
  );
}

function commitMutation(
  state: StudioStoreState,
  mutate: (draft: TrackProject) => void,
  overrideSelectedNodeIndex?: number,
  options?: CommitMutationOptions,
): Partial<StudioStoreState> {
  const pendingDrag = dragSnapshot;
  const pendingDragModified = dragDidModify;
  dragSnapshot = null;
  dragDidModify = false;

  let nextPast = state.history.past;
  if (pendingDrag && pendingDragModified) {
    nextPast = pushPast(nextPast, pendingDrag);
  }

  const next = cloneProject(state.project);
  mutate(next);
  next.updatedAt = new Date().toISOString();

  const maxIdx = Math.max(0, next.mainSpline.nodes.length - 1);
  const nextSelectedIndex = clampIntFinite(
    overrideSelectedNodeIndex ?? state.selectedNodeIndex,
    0,
    maxIdx,
    0,
  );

  if (options?.coalesce && coalescedEditSession !== null) {
    if (!coalescedEditSession.modified) {
      coalescedEditSession.modified = true;
      return {
        project: next,
        projectRevision: state.projectRevision + 1,
        selectedNodeIndex: nextSelectedIndex,
        autosaveStatus: 'saving',
        autosaveError: null,
        history: {
          past: pushPast(
            coalescedEditSession.prevPast,
            cloneProject(coalescedEditSession.snapshot),
          ),
          future: [],
        },
      };
    }

    return {
      project: next,
      projectRevision: state.projectRevision + 1,
      selectedNodeIndex: nextSelectedIndex,
      autosaveStatus: 'saving',
      autosaveError: null,
    };
  }

  coalescedEditSession = null;
  const before = cloneProject(state.project);

  return {
    project: next,
    projectRevision: state.projectRevision + 1,
    selectedNodeIndex: nextSelectedIndex,
    autosaveStatus: 'saving',
    autosaveError: null,
    history: {
      past: pushPast(nextPast, before),
      future: [],
    },
  };
}

export const useStudioStore = create<StudioStore>((set, get) => ({
  ...createInitialState('club_circuit'),

  setMode: (mode) =>
    set((state) => {
      const modeChanged = state.mode !== mode;
      if (modeChanged) {
        bumpEditSessionGeneration();
        bumpCreateSessionGeneration();
      }
      const clearPlacement =
        mode === 'create' && (state.m4.isPlacementActive || state.m4.placementMode !== null);
      const clearActiveAutoFix = modeChanged && state.m4.activeAutoFixId !== null;
      return {
        mode,
        activeTab:
          mode === 'create'
            ? 'spline'
            : state.activeTab === 'spline'
              ? 'outliner'
              : state.activeTab,
        ...(clearPlacement || clearActiveAutoFix
          ? {
              m4: {
                ...state.m4,
                ...(clearPlacement ? { isPlacementActive: false, placementMode: null } : {}),
                ...(clearActiveAutoFix ? { activeAutoFixId: null } : {}),
              },
            }
          : {}),
      };
    }),

  setActiveTab: (activeTab) => set({ activeTab }),

  selectNode: (index) =>
    set((state) => {
      const maxIdx = Math.max(0, state.project.mainSpline.nodes.length - 1);
      return {
        selectedNodeIndex: clampIntFinite(index, 0, maxIdx, state.selectedNodeIndex),
      };
    }),

  selectKerbRange: (selectedKerbIndex) => set({ selectedKerbIndex }),

  selectWallRange: (selectedWallIndex) => set({ selectedWallIndex }),

  updateNode: (index, patch) =>
    set((state) => {
      const existing = state.project.mainSpline.nodes[index];
      if (!existing) return state;
      const patched = applyNodePatch(existing, patch);
      if (nodesEqual(existing, patched)) {
        return state;
      }
      return commitMutation(
        state,
        (draft) => {
          draft.mainSpline.nodes[index] = patched;
        },
        undefined,
        { coalesce: true },
      );
    }),

  beginCoalescedEdit: () => {
    if (dragSnapshot && dragDidModify) {
      get().endDragMutation();
    } else {
      dragSnapshot = null;
      dragDidModify = false;
    }
    const state = get();
    coalescedEditSession = {
      snapshot: cloneProject(state.project),
      prevPast: [...state.history.past],
      prevFuture: [...state.history.future],
      modified: false,
    };
  },

  endCoalescedEdit: () => {
    coalescedEditSession = null;
  },

  cancelCoalescedEdit: () =>
    set((state) => {
      const session = coalescedEditSession;
      coalescedEditSession = null;
      if (!session || !session.modified) {
        return state;
      }
      const restored = cloneProject(session.snapshot);
      const maxIdx = Math.max(0, restored.mainSpline.nodes.length - 1);
      return {
        project: restored,
        projectRevision: state.projectRevision + 1,
        selectedNodeIndex: clampIntFinite(state.selectedNodeIndex, 0, maxIdx, 0),
        autosaveStatus: 'saving',
        autosaveError: null,
        history: {
          past: session.prevPast,
          future: session.prevFuture,
        },
      };
    }),

  beginDragMutation: () => {
    coalescedEditSession = null;
    const state = get();
    if (!dragSnapshot) {
      dragSnapshot = cloneProject(state.project);
      dragDidModify = false;
    }
  },

  updateNodeDuringDrag: (index, patch) =>
    set((state) => {
      const existing = state.project.mainSpline.nodes[index];
      if (!existing) return state;
      const patched = applyNodePatch(existing, patch);
      if (nodesEqual(existing, patched)) {
        return state;
      }
      if (!dragSnapshot) {
        dragSnapshot = cloneProject(state.project);
      }
      dragDidModify = true;
      const next = cloneProject(state.project);
      next.mainSpline.nodes[index] = patched;
      next.updatedAt = new Date().toISOString();
      return {
        project: next,
        projectRevision: state.projectRevision + 1,
        autosaveStatus: 'saving',
        autosaveError: null,
      };
    }),

  endDragMutation: () =>
    set((state) => {
      const snapshot = dragSnapshot;
      const modified = dragDidModify;
      dragSnapshot = null;
      dragDidModify = false;
      if (!snapshot || !modified) {
        return state;
      }
      return {
        history: {
          past: pushPast(state.history.past, snapshot),
          future: [],
        },
      };
    }),

  addNode: () =>
    set((state) => {
      const nodes = state.project.mainSpline.nodes;
      const n = nodes.length;
      if (n === 0) return state;

      const idx = clampIntFinite(state.selectedNodeIndex, 0, n - 1, 0);
      const curr = nodes[idx];
      if (!curr) return state;

      let newNode: SplineNode;
      const newId = makeUniqueId(
        'node',
        nodes.map((nd) => nd.id),
      );

      if (state.project.mainSpline.closed || idx < n - 1) {
        const nextIdx = (idx + 1) % n;
        const nextNode = nodes[nextIdx] ?? curr;
        const dx = nextNode.x - curr.x;
        const dy = nextNode.y - curr.y;
        const dz = nextNode.z - curr.z;
        const dist = Math.hypot(dx, dy, dz);

        let midX = (curr.x + nextNode.x) * 0.5;
        const midY = (curr.y + nextNode.y) * 0.5;
        let midZ = (curr.z + nextNode.z) * 0.5;

        // Avoid coincident duplicate nodes that sanitizeSplineNodes would drop
        if (dist < 0.5) {
          midX += 10;
          midZ += 10;
        }

        newNode = {
          id: newId,
          x: clampFinite(Number(midX.toFixed(2)), DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, curr.x),
          y: clampFinite(Number(midY.toFixed(2)), DOMAIN_BOUNDS.coordY.min, DOMAIN_BOUNDS.coordY.max, curr.y),
          z: clampFinite(Number(midZ.toFixed(2)), DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, curr.z),
          width: clampFinite(
            Number(((curr.width + nextNode.width) * 0.5).toFixed(2)),
            DOMAIN_BOUNDS.width.min,
            DOMAIN_BOUNDS.width.max,
            curr.width,
          ),
          bankingDeg: clampFinite(
            Number(((curr.bankingDeg + nextNode.bankingDeg) * 0.5).toFixed(2)),
            DOMAIN_BOUNDS.bankingDeg.min,
            DOMAIN_BOUNDS.bankingDeg.max,
            curr.bankingDeg,
          ),
        };
      } else {
        // Open A-to-B spline at last node: extrapolate forward smoothly
        const prev = nodes[Math.max(0, n - 2)] ?? curr;
        let fx = curr.x - prev.x;
        let fy = curr.y - prev.y;
        let fz = curr.z - prev.z;
        const segLen = Math.hypot(fx, fy, fz);
        const stepDist = clampFinite(segLen * 0.5, 25, 100, 50);
        if (segLen > 1e-4) {
          fx /= segLen;
          fy /= segLen;
          fz /= segLen;
        } else {
          fx = 0;
          fy = 0;
          fz = 1;
        }

        newNode = {
          id: newId,
          x: clampFinite(Number((curr.x + fx * stepDist).toFixed(2)), DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, curr.x),
          y: clampFinite(Number((curr.y + fy * stepDist).toFixed(2)), DOMAIN_BOUNDS.coordY.min, DOMAIN_BOUNDS.coordY.max, curr.y),
          z: clampFinite(Number((curr.z + fz * stepDist).toFixed(2)), DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, curr.z),
          width: curr.width,
          bankingDeg: curr.bankingDeg,
        };
      }

      return commitMutation(
        state,
        (draft) => {
          draft.mainSpline.nodes.splice(idx + 1, 0, newNode);
        },
        idx + 1,
      );
    }),

  deleteSelectedNode: () =>
    set((state) => {
      const nodes = state.project.mainSpline.nodes;
      const minNodes = state.project.mainSpline.closed ? 3 : 2;
      if (nodes.length <= minNodes) {
        return state;
      }
      const idx = clampIntFinite(state.selectedNodeIndex, 0, nodes.length - 1, 0);
      const nextSelected = Math.min(idx, nodes.length - 2);
      return commitMutation(
        state,
        (draft) => {
          draft.mainSpline.nodes.splice(idx, 1);
        },
        nextSelected,
      );
    }),

  toggleClosedLoop: () =>
    set((state) =>
      commitMutation(state, (draft) => {
        const nextClosed = !draft.mainSpline.closed;
        const prevPitOffset =
          !nextClosed && draft.pitLane?.enabled
            ? computePitLateralOffset(draft.mainSpline, draft.pitLane)
            : undefined;
        draft.mainSpline.closed = nextClosed;
        draft.mode = nextClosed ? 'circuit' : 'point-to-point';
        draft.uiMeta.run = nextClosed ? 'clockwise' : 'point-to-point';

        // If closing a 2-node open spline, add a safe 3rd triangle-offset node
        if (nextClosed && draft.mainSpline.nodes.length === 2) {
          const a = draft.mainSpline.nodes[0];
          const b = draft.mainSpline.nodes[1];
          if (a && b) {
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const len = Math.max(20, Math.hypot(dx, dz));
            const perpX = (-dz / len) * Math.max(40, len * 0.4);
            const perpZ = (dx / len) * Math.max(40, len * 0.4);
            draft.mainSpline.nodes.push({
              id: makeUniqueId(
                'node',
                draft.mainSpline.nodes.map((n) => n.id),
              ),
              x: clampFinite(Number(((a.x + b.x) * 0.5 + perpX).toFixed(2)), DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, 0),
              y: clampFinite(Number(((a.y + b.y) * 0.5).toFixed(2)), DOMAIN_BOUNDS.coordY.min, DOMAIN_BOUNDS.coordY.max, 0),
              z: clampFinite(Number(((a.z + b.z) * 0.5 + perpZ).toFixed(2)), DOMAIN_BOUNDS.coordXZ.min, DOMAIN_BOUNDS.coordXZ.max, 0),
              width: a.width,
              bankingDeg: 0,
            });
          }
        }

        // Normalize wrap-around pit lanes when transitioning from closed circuit to open A-to-B
        if (!nextClosed && draft.pitLane?.enabled && draft.pitLane.entryT >= draft.pitLane.exitT) {
          draft.pitLane.entryT = 0.05;
          draft.pitLane.exitT = 0.25;
          draft.pitLane.nodes = synthesizePitLaneNodes(
            draft.mainSpline,
            draft.pitLane,
            prevPitOffset ?? computePitLateralOffset(draft.mainSpline, draft.pitLane),
          );
        }
      }),
    ),

  togglePitLane: () =>
    set((state) =>
      commitMutation(state, (draft) => {
        const pit = draft.pitLane ?? createDefaultPitLane(draft.mainSpline.closed);
        const nextEnabled = !pit.enabled;
        pit.enabled = nextEnabled;
        if (nextEnabled) {
          const normalizedRange = !draft.mainSpline.closed && pit.entryT >= pit.exitT;
          const preservedOffset = normalizedRange
            ? computePitLateralOffset({ ...draft.mainSpline, closed: true }, pit)
            : computePitLateralOffset(draft.mainSpline, pit);
          if (normalizedRange) {
            pit.entryT = 0.05;
            pit.exitT = 0.25;
          }
          if (normalizedRange || pit.nodes.length < 2) {
            pit.nodes = synthesizePitLaneNodes(draft.mainSpline, pit, preservedOffset);
          }
        }
        draft.pitLane = pit;
        draft.uiMeta.pitboxes = String(pit.stallCount);
      }),
    ),

  updatePitLane: (patch) =>
    set((state) =>
      commitMutation(state, (draft) => {
        const currentPit = draft.pitLane ?? createDefaultPitLane(draft.mainSpline.closed);
        const currentOffset = computePitLateralOffset(draft.mainSpline, currentPit);
        const nextOffset =
          patch.lateralOffset !== undefined
            ? clampFinite(
                patch.lateralOffset,
                DOMAIN_BOUNDS.pitLateralOffset.min,
                DOMAIN_BOUNDS.pitLateralOffset.max,
                currentOffset,
              )
            : currentOffset;

        const nextPit = {
          ...currentPit,
          enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : currentPit.enabled,
          side: patch.side !== undefined ? sanitizePitSide(patch.side, currentPit.side) : currentPit.side,
          entryT:
            patch.entryT !== undefined
              ? clampFinite(patch.entryT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, currentPit.entryT)
              : currentPit.entryT,
          exitT:
            patch.exitT !== undefined
              ? clampFinite(patch.exitT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, currentPit.exitT)
              : currentPit.exitT,
          width:
            patch.width !== undefined
              ? clampFinite(patch.width, DOMAIN_BOUNDS.pitWidth.min, DOMAIN_BOUNDS.pitWidth.max, currentPit.width)
              : currentPit.width,
          stallCount:
            patch.stallCount !== undefined
              ? clampIntFinite(
                  patch.stallCount,
                  DOMAIN_BOUNDS.pitStallCount.min,
                  DOMAIN_BOUNDS.pitStallCount.max,
                  currentPit.stallCount,
                )
              : currentPit.stallCount,
          stallSpacing:
            patch.stallSpacing !== undefined
              ? clampFinite(
                  patch.stallSpacing,
                  DOMAIN_BOUNDS.pitStallSpacing.min,
                  DOMAIN_BOUNDS.pitStallSpacing.max,
                  currentPit.stallSpacing,
                )
              : currentPit.stallSpacing,
          nodes: [...currentPit.nodes],
        };

        if (!draft.mainSpline.closed) {
          if (nextPit.entryT > nextPit.exitT) {
            const tmp = nextPit.entryT;
            nextPit.entryT = nextPit.exitT;
            nextPit.exitT = tmp;
          }
          if (Math.abs(nextPit.exitT - nextPit.entryT) < 0.01) {
            if (nextPit.entryT + 0.04 <= 1) {
              nextPit.exitT = Number((nextPit.entryT + 0.04).toFixed(3));
            } else {
              nextPit.entryT = Number(Math.max(0, nextPit.exitT - 0.04).toFixed(3));
            }
          }
        }

        const geometryChanged =
          patch.side !== undefined ||
          patch.entryT !== undefined ||
          patch.exitT !== undefined ||
          patch.width !== undefined ||
          patch.lateralOffset !== undefined ||
          nextPit.entryT !== currentPit.entryT ||
          nextPit.exitT !== currentPit.exitT ||
          (patch.enabled === true && nextPit.nodes.length < 2);

        if (geometryChanged) {
          nextPit.nodes = synthesizePitLaneNodes(draft.mainSpline, nextPit, nextOffset);
        }

        draft.pitLane = nextPit;
        draft.uiMeta.pitboxes = String(nextPit.stallCount);
      }, undefined, { coalesce: true }),
    ),

  addKerbRange: () =>
    set((state) => {
      const n = Math.max(1, state.project.mainSpline.nodes.length);
      const preferredT = state.selectedNodeIndex / n;
      const { startT, endT } = findNonOverlappingRange(
        state.project.mainSpline.kerbRanges,
        preferredT,
        0.08,
      );
      const id = makeUniqueId(
        'kerb',
        state.project.mainSpline.kerbRanges.map((r) => r.id),
      );
      const nextIndex = state.project.mainSpline.kerbRanges.length;
      return {
        ...commitMutation(state, (draft) => {
          draft.mainSpline.kerbRanges.push({
            id,
            startT,
            endT,
            side: 'right',
            width: 1.2,
          });
        }),
        selectedKerbIndex: nextIndex,
      };
    }),

  updateKerbRange: (index, patch) =>
    set((state) => {
      const existing = state.project.mainSpline.kerbRanges[index];
      if (!existing) return state;
      return commitMutation(state, (draft) => {
        const target = draft.mainSpline.kerbRanges[index];
        if (!target) return;
        const next: SegmentRange = {
          ...target,
          startT:
            patch.startT !== undefined
              ? clampFinite(patch.startT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, target.startT)
              : target.startT,
          endT:
            patch.endT !== undefined
              ? clampFinite(patch.endT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, target.endT)
              : target.endT,
          side: patch.side !== undefined ? sanitizeSide(patch.side, target.side) : target.side,
          width:
            patch.width !== undefined
              ? clampFinite(
                  patch.width,
                  DOMAIN_BOUNDS.kerbWidth.min,
                  DOMAIN_BOUNDS.kerbWidth.max,
                  target.width ?? 1.2,
                )
              : target.width ?? 1.2,
        };
        draft.mainSpline.kerbRanges[index] = next;
      }, undefined, { coalesce: true });
    }),

  removeKerbRange: (index) =>
    set((state) => {
      if (index < 0 || index >= state.project.mainSpline.kerbRanges.length) return state;
      return {
        ...commitMutation(state, (draft) => {
          draft.mainSpline.kerbRanges.splice(index, 1);
        }),
        selectedKerbIndex: null,
      };
    }),

  addWallRange: () =>
    set((state) => {
      const n = Math.max(1, state.project.mainSpline.nodes.length);
      const preferredT = state.selectedNodeIndex / n;
      const { startT, endT } = findNonOverlappingRange(
        state.project.mainSpline.wallRanges,
        preferredT,
        0.1,
      );
      const id = makeUniqueId(
        'wall',
        state.project.mainSpline.wallRanges.map((r) => r.id),
      );
      const nextIndex = state.project.mainSpline.wallRanges.length;
      return {
        ...commitMutation(state, (draft) => {
          draft.mainSpline.wallRanges.push({
            id,
            startT,
            endT,
            side: 'left',
            height: 1.2,
          });
        }),
        selectedWallIndex: nextIndex,
      };
    }),

  updateWallRange: (index, patch) =>
    set((state) => {
      const existing = state.project.mainSpline.wallRanges[index];
      if (!existing) return state;
      return commitMutation(state, (draft) => {
        const target = draft.mainSpline.wallRanges[index];
        if (!target) return;
        const next: SegmentRange = {
          ...target,
          startT:
            patch.startT !== undefined
              ? clampFinite(patch.startT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, target.startT)
              : target.startT,
          endT:
            patch.endT !== undefined
              ? clampFinite(patch.endT, DOMAIN_BOUNDS.t.min, DOMAIN_BOUNDS.t.max, target.endT)
              : target.endT,
          side: patch.side !== undefined ? sanitizeSide(patch.side, target.side) : target.side,
          height:
            patch.height !== undefined
              ? clampFinite(
                  patch.height,
                  DOMAIN_BOUNDS.wallHeight.min,
                  DOMAIN_BOUNDS.wallHeight.max,
                  target.height ?? 1.2,
                )
              : target.height ?? 1.2,
          ...(patch.width !== undefined
            ? {
                width: clampFinite(
                  patch.width,
                  DOMAIN_BOUNDS.wallSetback.min,
                  DOMAIN_BOUNDS.wallSetback.max,
                  target.width ?? 2.4,
                ),
              }
            : target.width !== undefined
              ? { width: target.width }
              : {}),
        };
        draft.mainSpline.wallRanges[index] = next;
      }, undefined, { coalesce: true });
    }),

  removeWallRange: (index) =>
    set((state) => {
      if (index < 0 || index >= state.project.mainSpline.wallRanges.length) return state;
      return {
        ...commitMutation(state, (draft) => {
          draft.mainSpline.wallRanges.splice(index, 1);
        }),
        selectedWallIndex: null,
      };
    }),

  undo: () =>
    set((state) => {
      coalescedEditSession = null;
      const pendingDrag = dragSnapshot;
      const pendingDragModified = dragDidModify;
      dragSnapshot = null;
      dragDidModify = false;

      if (pendingDrag && pendingDragModified) {
        const restored = cloneProject(pendingDrag);
        const maxIdx = Math.max(0, restored.mainSpline.nodes.length - 1);
        return {
          project: restored,
          projectRevision: state.projectRevision + 1,
          selectedNodeIndex: clampIntFinite(state.selectedNodeIndex, 0, maxIdx, 0),
          autosaveStatus: 'saving',
          autosaveError: null,
          history: {
            past: state.history.past,
            future: [cloneProject(state.project)],
          },
        };
      }

      if (state.history.past.length === 0) return state;
      const previous = state.history.past[state.history.past.length - 1];
      if (!previous) return state;
      const nextPast = state.history.past.slice(0, -1);
      const nextFuture = [cloneProject(state.project), ...state.history.future].slice(
        0,
        MAX_HISTORY,
      );
      const restored = cloneProject(previous);
      const maxIdx = Math.max(0, restored.mainSpline.nodes.length - 1);
      return {
        project: restored,
        projectRevision: state.projectRevision + 1,
        selectedNodeIndex: clampIntFinite(state.selectedNodeIndex, 0, maxIdx, 0),
        autosaveStatus: 'saving',
        autosaveError: null,
        history: {
          past: nextPast,
          future: nextFuture,
        },
      };
    }),

  redo: () =>
    set((state) => {
      coalescedEditSession = null;
      const pendingDrag = dragSnapshot;
      const pendingDragModified = dragDidModify;
      dragSnapshot = null;
      dragDidModify = false;

      if (pendingDrag && pendingDragModified) {
        return {
          history: {
            past: pushPast(state.history.past, pendingDrag),
            future: [],
          },
        };
      }

      if (state.history.future.length === 0) return state;
      const next = state.history.future[0];
      if (!next) return state;
      const nextFuture = state.history.future.slice(1);
      const nextPast = pushPast(state.history.past, cloneProject(state.project));
      const restored = cloneProject(next);
      const maxIdx = Math.max(0, restored.mainSpline.nodes.length - 1);
      return {
        project: restored,
        projectRevision: state.projectRevision + 1,
        selectedNodeIndex: clampIntFinite(state.selectedNodeIndex, 0, maxIdx, 0),
        autosaveStatus: 'saving',
        autosaveError: null,
        history: {
          past: nextPast,
          future: nextFuture,
        },
      };
    }),

  loadTemplate: (id) =>
    set((state) => {
      dragSnapshot = null;
      dragDidModify = false;
      coalescedEditSession = null;
      bumpCreateSessionGeneration();
      const nextProject = sanitizeTrackProject(createStarterTemplate(id));
      nextProject.updatedAt = new Date().toISOString();
      return {
        project: nextProject,
        projectRevision: state.projectRevision + 1,
        templateLoadVersion: state.templateLoadVersion + 1,
        selectedNodeIndex: 0,
        selectedKerbIndex: null,
        selectedWallIndex: null,
        isFlythroughActive: false,
        cameraMode: state.cameraMode === 'flythrough' ? 'orbit' : state.cameraMode,
        autosaveStatus: 'saving',
        autosaveError: null,
        ioFeedback: { kind: 'info', message: `Loaded template: ${nextProject.name}` },
        history: { past: [], future: [] },
        m4: {
          ...state.m4,
          compiledCreateBundle: null,
          createBundleFileOverrides: {},
          activeAutoFixId: null,
        },
      };
    }),

  loadProjectFromActrack: (project) =>
    set((state) => {
      dragSnapshot = null;
      dragDidModify = false;
      coalescedEditSession = null;
      bumpCreateSessionGeneration();
      const sanitized = sanitizeTrackProject(project);
      sanitized.updatedAt = new Date().toISOString();
      const syncedTextureFormat =
        sanitized.exportSettings?.textureFormat === 'png' ||
        sanitized.exportSettings?.textureFormat === 'dds'
          ? sanitized.exportSettings.textureFormat
          : state.m4.exportTextureFormat;
      return {
        project: sanitized,
        projectRevision: state.projectRevision + 1,
        templateLoadVersion: state.templateLoadVersion + 1,
        selectedNodeIndex: 0,
        selectedKerbIndex: null,
        selectedWallIndex: null,
        isFlythroughActive: false,
        cameraMode: state.cameraMode === 'flythrough' ? 'orbit' : state.cameraMode,
        autosaveStatus: 'saving',
        autosaveError: null,
        ioFeedback: { kind: 'info', message: `Loaded project: ${sanitized.name}` },
        history: { past: [], future: [] },
        m4: {
          ...state.m4,
          compiledCreateBundle: null,
          createBundleFileOverrides: {},
          exportTextureFormat: syncedTextureFormat,
          activeAutoFixId: null,
        },
      };
    }),

  hydrateProject: (project) =>
    set((state) => {
      dragSnapshot = null;
      dragDidModify = false;
      coalescedEditSession = null;
      bumpCreateSessionGeneration();
      const sanitized = sanitizeTrackProject(project);
      const syncedTextureFormat =
        sanitized.exportSettings?.textureFormat === 'png' ||
        sanitized.exportSettings?.textureFormat === 'dds'
          ? sanitized.exportSettings.textureFormat
          : state.m4.exportTextureFormat;
      return {
        project: sanitized,
        templateLoadVersion: state.templateLoadVersion + 1,
        selectedNodeIndex: 0,
        selectedKerbIndex: null,
        selectedWallIndex: null,
        isFlythroughActive: false,
        cameraMode: state.cameraMode === 'flythrough' ? 'orbit' : state.cameraMode,
        autosaveStatus: 'saved',
        autosaveError: null,
        history: { past: [], future: [] },
        m4: {
          ...state.m4,
          compiledCreateBundle: null,
          createBundleFileOverrides: {},
          exportTextureFormat: syncedTextureFormat,
          activeAutoFixId: null,
        },
      };
    }),

  replaceProjectWithHistory: (updater) =>
    set((state) => commitMutation(state, updater)),

  togglePhysicsOverlay: () =>
    set((state) => ({ showPhysicsOverlay: !state.showPhysicsOverlay })),

  setShowPhysicsOverlay: (showPhysicsOverlay) => set({ showPhysicsOverlay }),

  toggleWireframe: () => set((state) => ({ showWireframe: !state.showWireframe })),

  setCameraMode: (cameraMode) =>
    set({
      cameraMode,
      isFlythroughActive: cameraMode === 'flythrough',
    }),

  toggleFlythrough: () =>
    set((state) => {
      const next = !state.isFlythroughActive;
      return {
        isFlythroughActive: next,
        cameraMode: next ? 'flythrough' : 'orbit',
      };
    }),

  setFlythroughActive: (active) =>
    set({
      isFlythroughActive: active,
      cameraMode: active ? 'flythrough' : 'orbit',
    }),

  setViewportStats: (viewportStats) => set({ viewportStats }),

  setAutosaveStatus: (autosaveStatus, error = null) =>
    set({
      autosaveStatus,
      autosaveError: error,
    }),

  setIoFeedback: (ioFeedback) => set({ ioFeedback }),

  patchM4State: (patch) =>
    set((state) => {
      const nextExistingBundle =
        patch.existingBundle !== undefined ? patch.existingBundle : state.m4.existingBundle;
      let nextOverlayByLayout =
        patch.overlayObjectsByLayout !== undefined
          ? patch.overlayObjectsByLayout
          : state.m4.overlayObjectsByLayout;
      if (patch.overlayObjects !== undefined && patch.overlayObjectsByLayout === undefined) {
        const key = getOverlayLayoutKey(nextExistingBundle?.layoutId);
        nextOverlayByLayout = {
          ...nextOverlayByLayout,
          [key]: patch.overlayObjects,
        };
      }
      return {
        m4: {
          ...state.m4,
          ...patch,
          overlayObjectsByLayout: nextOverlayByLayout,
        },
      };
    }),

  resetM4State: () => {
    bumpEditSessionGeneration();
    set({
      m4: createInitialM4State(),
    });
  },

  setExistingTrackData: ({
    bundle,
    kn5Scene,
    encrypted,
    editMode,
    baseKn5Path,
    baseKn5OriginalBytes,
    availableLayouts,
    overlayObjects,
    overlayObjectsByLayout,
    kn5Dirty,
    validationReport,
  }) => {
    bumpEditSessionGeneration();
    set((state) => {
      const activeKey = getOverlayLayoutKey(bundle?.layoutId);
      const nextOverlays =
        overlayObjects !== undefined
          ? overlayObjects
          : overlayObjectsByLayout !== undefined
            ? (overlayObjectsByLayout[activeKey] ?? [])
            : [];
      const nextOverlaysByLayout =
        overlayObjectsByLayout !== undefined
          ? {
              ...overlayObjectsByLayout,
              [activeKey]: nextOverlays,
            }
          : nextOverlays.length > 0
            ? { [activeKey]: nextOverlays }
            : {};
      return {
        m4: {
          ...state.m4,
          existingBundle: bundle,
          kn5Scene,
          kn5Encrypted: encrypted,
          editMode,
          selectedSceneNodeName: null,
          selectedMaterialIndex: kn5Scene && kn5Scene.materials.length > 0 ? 0 : null,
          overlayObjects: nextOverlays,
          overlayObjectsByLayout: nextOverlaysByLayout,
          baseKn5Path: baseKn5Path !== undefined ? baseKn5Path : state.m4.baseKn5Path,
          baseKn5OriginalBytes:
            baseKn5OriginalBytes !== undefined
              ? baseKn5OriginalBytes
              : state.m4.baseKn5OriginalBytes,
          availableLayouts: availableLayouts !== undefined ? availableLayouts : [],
          kn5Dirty: kn5Dirty !== undefined ? kn5Dirty : false,
          activeAutoFixId: null,
          ...(validationReport !== undefined ? { validationReport } : {}),
          bundleRevision: state.m4.bundleRevision + 1,
          kn5Revision: state.m4.kn5Revision + 1,
        },
      };
    });
  },

  setPlacementMode: (placementMode) =>
    set((state) => ({
      m4: {
        ...state.m4,
        placementMode,
        isPlacementActive: placementMode !== null,
      },
    })),

  setSelectedPlacementType: (selectedPlacementType) =>
    set((state) => ({
      m4: {
        ...state.m4,
        selectedPlacementType,
        placementMode: state.m4.isPlacementActive
          ? mapSelectTypeToPlacedType(selectedPlacementType)
          : null,
      },
    })),

  setIsPlacementActive: (isPlacementActive) =>
    set((state) => ({
      m4: {
        ...state.m4,
        isPlacementActive,
        placementMode: isPlacementActive
          ? mapSelectTypeToPlacedType(state.m4.selectedPlacementType)
          : null,
      },
    })),

  togglePlacementActive: () =>
    set((state) => {
      const next = !state.m4.isPlacementActive;
      return {
        m4: {
          ...state.m4,
          isPlacementActive: next,
          placementMode: next ? mapSelectTypeToPlacedType(state.m4.selectedPlacementType) : null,
        },
      };
    }),

  setExportTextureFormat: (exportTextureFormat) =>
    set((state) => ({
      project: {
        ...state.project,
        exportSettings: {
          includeCspConfig:
            state.project.exportSettings?.includeCspConfig ?? Boolean(state.project.cspConfig),
          ...state.project.exportSettings,
          textureFormat: exportTextureFormat,
        },
      },
      m4: {
        ...state.m4,
        exportTextureFormat,
      },
    })),

  setCustomTextureSlot: (customTextureSlot) =>
    set((state) => ({
      m4: {
        ...state.m4,
        customTextureSlot,
      },
    })),

  setValidationTarget: (validationTarget) =>
    set((state) => ({
      m4: {
        ...state.m4,
        validationTarget,
      },
    })),

  setValidationReport: (validationReport) =>
    set((state) => ({
      m4: {
        ...state.m4,
        validationReport,
      },
    })),

  setOverlayObjects: (overlayObjects) =>
    set((state) => {
      const key = getOverlayLayoutKey(state.m4.existingBundle?.layoutId);
      return {
        m4: {
          ...state.m4,
          overlayObjects,
          overlayObjectsByLayout: {
            ...state.m4.overlayObjectsByLayout,
            [key]: overlayObjects,
          },
        },
      };
    }),

  bumpBundleRevision: () =>
    set((state) => ({
      m4: {
        ...state.m4,
        bundleRevision: state.m4.bundleRevision + 1,
      },
    })),

  bumpKn5Revision: () =>
    set((state) => ({
      m4: {
        ...state.m4,
        kn5Revision: state.m4.kn5Revision + 1,
      },
    })),

  resetStudio: (templateId = 'club_circuit') => {
    dragSnapshot = null;
    dragDidModify = false;
    coalescedEditSession = null;
    bumpEditSessionGeneration();
    bumpCreateSessionGeneration();
    set(createInitialState(templateId));
  },
}));

export function selectSelectedNode(state: StudioStoreState): SplineNode | null {
  return state.project.mainSpline.nodes[state.selectedNodeIndex] ?? null;
}
