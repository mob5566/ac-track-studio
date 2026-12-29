import {
  applyValidationAutoFix,
  compileOverlayKn5,
  compileTrackProject,
  exportKn5ToGlb,
  packTrackZip,
  parseKn5,
  unpackTrackZip,
  validateTrackBundle,
  writeKn5,
  type Kn5Node,
  type Kn5Scene,
  type TrackBundle,
} from '@ac-studio/core';
import type { WorkerOpMap, WorkerOpName, WorkerRequest } from './protocol';

/**
 * Pure operation dispatcher shared verbatim by `studio.worker.ts` and the
 * main-thread fallback (Vitest/JSDOM).
 */
export function executeWorkerOp<K extends WorkerOpName>(
  req: Extract<WorkerRequest, { op: K }>,
): WorkerOpMap[K]['result'];
export function executeWorkerOp(req: WorkerRequest): WorkerOpMap[WorkerOpName]['result'];
export function executeWorkerOp(req: WorkerRequest): WorkerOpMap[WorkerOpName]['result'] {
  switch (req.op) {
    case 'parseKn5':
      return parseKn5(req.params.bytes);
    case 'writeKn5':
      return writeKn5(req.params.scene, req.params.options);
    case 'unpackTrackZip':
      return unpackTrackZip(req.params.bytes);
    case 'packTrackZip':
      return packTrackZip(req.params.bundle, req.params.options);
    case 'compileTrackProject':
      return compileTrackProject(req.params.project, req.params.options);
    case 'compileOverlayKn5':
      return compileOverlayKn5(
        req.params.overlayObjects,
        req.params.baseTrackId,
        req.params.layoutId,
        req.params.existingModelsIni,
      );
    case 'exportKn5ToGlb':
      return exportKn5ToGlb(req.params.scene);
    case 'validateTrackBundle':
      return validateTrackBundle(req.params.bundle, req.params.options);
    case 'applyValidationAutoFix':
      return applyValidationAutoFix(req.params.bundle, req.params.fixId);
    default: {
      const exhaustive: never = req;
      throw new Error(`Unsupported worker operation: ${String(exhaustive)}`);
    }
  }
}

function addViewBufferIfOwned(view: ArrayBufferView | undefined, target: Set<ArrayBuffer>): void {
  if (!view) return;
  const buf = view.buffer;
  if (
    buf instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === buf.byteLength &&
    buf.byteLength > 0
  ) {
    target.add(buf);
  }
}

function collectBundleTransferables(bundle: TrackBundle, target: Set<ArrayBuffer>): void {
  for (const bytes of bundle.files.values()) {
    addViewBufferIfOwned(bytes, target);
  }
}

function collectNodeTransferables(node: Kn5Node, target: Set<ArrayBuffer>): void {
  if (node.nodeClass === 1) {
    addViewBufferIfOwned(node.transform, target);
  } else {
    addViewBufferIfOwned(node.positions, target);
    addViewBufferIfOwned(node.normals, target);
    addViewBufferIfOwned(node.uvs, target);
    addViewBufferIfOwned(node.tangents, target);
    addViewBufferIfOwned(node.indices, target);
    if (node.nodeClass === 3) {
      addViewBufferIfOwned(node.weights, target);
      addViewBufferIfOwned(node.boneIndices, target);
      addViewBufferIfOwned(node.skinnedExtraBytes, target);
      for (const bone of node.bones) {
        addViewBufferIfOwned(bone.transform, target);
      }
    }
  }
  for (const child of node.children) {
    collectNodeTransferables(child, target);
  }
}

function collectSceneTransferables(scene: Kn5Scene, target: Set<ArrayBuffer>): void {
  for (const tex of scene.textures) {
    addViewBufferIfOwned(tex.data, target);
  }
  collectNodeTransferables(scene.root, target);
}

/**
 * Collects freshly allocated, full-buffer ArrayBuffers produced inside the worker
 * for zero-copy Worker -> Main transfer, deduplicated via a Set.
 * Never used on Main -> Worker inputs so Zustand-owned buffers are never detached.
 */
export function collectOutputTransferables<K extends WorkerOpName>(
  op: K,
  result: WorkerOpMap[K]['result'],
): Transferable[] {
  const buffers = new Set<ArrayBuffer>();
  switch (op) {
    case 'writeKn5':
    case 'packTrackZip':
    case 'exportKn5ToGlb':
      addViewBufferIfOwned(result as Uint8Array, buffers);
      break;
    case 'parseKn5': {
      const parsed = result as WorkerOpMap['parseKn5']['result'];
      if (parsed.ok) {
        collectSceneTransferables(parsed.scene, buffers);
      }
      break;
    }
    case 'unpackTrackZip':
    case 'applyValidationAutoFix':
      collectBundleTransferables(result as TrackBundle, buffers);
      break;
    case 'compileTrackProject': {
      const compiled = result as WorkerOpMap['compileTrackProject']['result'];
      collectBundleTransferables(compiled.bundle, buffers);
      collectSceneTransferables(compiled.mainScene, buffers);
      break;
    }
    case 'compileOverlayKn5': {
      const overlay = result as WorkerOpMap['compileOverlayKn5']['result'];
      addViewBufferIfOwned(overlay.overlayKn5, buffers);
      collectSceneTransferables(overlay.scene, buffers);
      break;
    }
    case 'validateTrackBundle':
      break;
  }
  return Array.from(buffers);
}
