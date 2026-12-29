import type {
  CompileOptions,
  CompiledTrackResult,
  Kn5ParseResult,
  Kn5Scene,
  Kn5WriteOptions,
  ModelsIniConfig,
  OverlayCompileResult,
  OverlayObject,
  PackZipOptions,
  TrackBundle,
  TrackProject,
  ValidateTrackOptions,
  ValidationReport,
} from '@ac-studio/core';
import { executeWorkerOp } from './executor';
import type {
  WorkerCallOptions,
  WorkerOpMap,
  WorkerOpName,
  WorkerRequest,
  WorkerResponse,
} from './protocol';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  cleanupAbort?: () => void;
}

interface QueuedWorkerRequest {
  id: number;
  req: WorkerRequest;
  signal?: AbortSignal;
}

type BusyListener = (busy: boolean) => void;

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Worker operation aborted', 'AbortError');
  }
  const err = new Error('Worker operation aborted');
  err.name = 'AbortError';
  return err;
}

export class StudioWorkerClient {
  private worker: Worker | null = null;
  private workerBroken = false;
  private nextId = 1;
  private activeCount = 0;
  private inFlightId: number | null = null;
  private readonly queue: QueuedWorkerRequest[] = [];
  private readonly pending = new Map<number, PendingRequest>();
  private readonly busyListeners = new Set<BusyListener>();
  private readonly forceMainThreadFallback: boolean;

  constructor(options?: { forceMainThreadFallback?: boolean }) {
    this.forceMainThreadFallback = Boolean(options?.forceMainThreadFallback);
  }

  get isBusy(): boolean {
    return this.activeCount > 0;
  }

  get isUsingWorker(): boolean {
    return this.worker !== null;
  }

  subscribeBusy(listener: BusyListener): () => void {
    this.busyListeners.add(listener);
    listener(this.activeCount > 0);
    return () => {
      this.busyListeners.delete(listener);
    };
  }

  private notifyBusy(): void {
    const busy = this.activeCount > 0;
    for (const listener of this.busyListeners) {
      listener(busy);
    }
  }

  private incrementActive(): void {
    const wasBusy = this.activeCount > 0;
    this.activeCount += 1;
    if (!wasBusy) {
      this.notifyBusy();
    }
  }

  private decrementActive(): void {
    if (this.activeCount <= 0) return;
    this.activeCount -= 1;
    if (this.activeCount === 0) {
      this.notifyBusy();
    }
  }

  private ensureWorker(): Worker | null {
    if (this.forceMainThreadFallback || this.workerBroken) {
      return null;
    }
    if (this.worker) {
      return this.worker;
    }
    if (typeof Worker === 'undefined') {
      return null;
    }

    try {
      const instance = new Worker(new URL('./studio.worker.ts', import.meta.url), {
        type: 'module',
      });

      instance.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const res = event.data;
        if (!res || typeof res.id !== 'number') return;
        const wasInFlight = this.inFlightId === res.id;
        if (wasInFlight) {
          this.inFlightId = null;
        }
        const entry = this.pending.get(res.id);
        if (entry) {
          this.pending.delete(res.id);
          entry.cleanupAbort?.();
          this.decrementActive();

          if (res.ok) {
            entry.resolve(res.result);
          } else {
            entry.reject(new Error(res.error || 'Worker operation failed'));
          }
        }
        if (wasInFlight) {
          this.pumpQueue();
        }
      };

      const handleWorkerFailure = (reason: string) => {
        const dead = this.worker;
        this.worker = null;
        this.inFlightId = null;
        this.queue.length = 0;
        try {
          dead?.terminate();
        } catch {
          // ignore termination error
        }
        const entries = Array.from(this.pending.values());
        this.pending.clear();
        this.activeCount = 0;
        this.notifyBusy();
        const err = new Error(reason);
        for (const entry of entries) {
          entry.cleanupAbort?.();
          entry.reject(err);
        }
      };

      instance.onerror = (ev: ErrorEvent) => {
        handleWorkerFailure(ev.message || 'Studio Web Worker crashed');
      };

      instance.onmessageerror = () => {
        handleWorkerFailure('Studio Web Worker message deserialization error');
      };

      this.worker = instance;
      return instance;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private call<K extends WorkerOpName>(
    op: K,
    params: WorkerOpMap[K]['params'],
    options?: WorkerCallOptions,
  ): Promise<WorkerOpMap[K]['result']> {
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    const id = this.nextId++;
    const req = { id, op, params } as Extract<WorkerRequest, { op: K }>;
    const worker = this.ensureWorker();

    if (!worker) {
      this.incrementActive();
      return new Promise<WorkerOpMap[K]['result']>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          this.decrementActive();
          reject(createAbortError());
        };
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        Promise.resolve()
          .then(() => {
            if (settled) return;
            const result = executeWorkerOp(req);
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            this.decrementActive();
            resolve(result);
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            this.decrementActive();
            reject(err);
          });
      });
    }

    this.incrementActive();
    return new Promise<WorkerOpMap[K]['result']>((resolve, reject) => {
      const onAbort = () => {
        const existing = this.pending.get(id);
        if (!existing) return;
        this.pending.delete(id);
        const queuedIdx = this.queue.findIndex((item) => item.id === id);
        if (queuedIdx >= 0) {
          this.queue.splice(queuedIdx, 1);
        }
        this.decrementActive();
        reject(createAbortError());
      };

      const cleanupAbort = signal
        ? () => {
            signal.removeEventListener('abort', onAbort);
          }
        : undefined;

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        cleanupAbort,
      });

      this.queue.push({ id, req, signal });
      this.pumpQueue();
    });
  }

  private pumpQueue(): void {
    if (this.inFlightId !== null) return;

    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.signal?.aborted || !this.pending.has(next.id)) {
        continue;
      }

      const worker = this.ensureWorker();
      if (!worker) {
        const entry = this.pending.get(next.id);
        if (entry) {
          this.pending.delete(next.id);
          entry.cleanupAbort?.();
          this.decrementActive();
          entry.reject(new Error('Studio Web Worker unavailable'));
        }
        continue;
      }

      this.inFlightId = next.id;
      try {
        // NEVER pass a transfer list Main -> Worker so Zustand-owned buffers are never detached
        worker.postMessage(next.req);
        return;
      } catch (err) {
        this.inFlightId = null;
        const entry = this.pending.get(next.id);
        if (entry) {
          this.pending.delete(next.id);
          entry.cleanupAbort?.();
          this.decrementActive();
          entry.reject(err);
        }
      }
    }
  }

  parseKn5(bytes: Uint8Array, options?: WorkerCallOptions): Promise<Kn5ParseResult> {
    return this.call('parseKn5', { bytes }, options);
  }

  writeKn5(
    scene: Kn5Scene,
    writeOptions?: Kn5WriteOptions,
    options?: WorkerCallOptions,
  ): Promise<Uint8Array> {
    return this.call('writeKn5', { scene, options: writeOptions }, options);
  }

  unpackTrackZip(bytes: Uint8Array, options?: WorkerCallOptions): Promise<TrackBundle> {
    return this.call('unpackTrackZip', { bytes }, options);
  }

  packTrackZip(
    bundle: TrackBundle,
    packOptions?: PackZipOptions,
    options?: WorkerCallOptions,
  ): Promise<Uint8Array> {
    return this.call('packTrackZip', { bundle, options: packOptions }, options);
  }

  compileTrackProject(
    project: TrackProject,
    compileOptions?: CompileOptions,
    options?: WorkerCallOptions,
  ): Promise<CompiledTrackResult> {
    return this.call('compileTrackProject', { project, options: compileOptions }, options);
  }

  compileOverlayKn5(
    overlayObjects: OverlayObject[],
    baseTrackId: string,
    layoutId: string,
    existingModelsIni?: ModelsIniConfig,
    options?: WorkerCallOptions,
  ): Promise<OverlayCompileResult> {
    return this.call(
      'compileOverlayKn5',
      { overlayObjects, baseTrackId, layoutId, existingModelsIni },
      options,
    );
  }

  exportKn5ToGlb(scene: Kn5Scene, options?: WorkerCallOptions): Promise<Uint8Array> {
    return this.call('exportKn5ToGlb', { scene }, options);
  }

  validateTrackBundle(
    bundle: TrackBundle,
    validateOptions?: ValidateTrackOptions,
    options?: WorkerCallOptions,
  ): Promise<ValidationReport> {
    return this.call('validateTrackBundle', { bundle, options: validateOptions }, options);
  }

  applyValidationAutoFix(
    bundle: TrackBundle,
    fixId: string,
    options?: WorkerCallOptions,
  ): Promise<TrackBundle> {
    return this.call('applyValidationAutoFix', { bundle, fixId }, options);
  }

  dispose(): void {
    const dead = this.worker;
    this.worker = null;
    this.inFlightId = null;
    this.queue.length = 0;
    try {
      dead?.terminate();
    } catch {
      // ignore
    }
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    this.activeCount = 0;
    this.notifyBusy();
    const err = createAbortError();
    for (const entry of entries) {
      entry.cleanupAbort?.();
      entry.reject(err);
    }
  }
}

export const workerClient = new StudioWorkerClient();

export function disposeWorkerClient(): void {
  workerClient.dispose();
}
