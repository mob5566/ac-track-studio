import { collectOutputTransferables, executeWorkerOp } from './executor';
import type { WorkerRequest, WorkerResponse } from './protocol';

interface WorkerScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent<WorkerRequest>) => void): void;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

workerSelf.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (!req || typeof req.id !== 'number' || typeof req.op !== 'string') {
    return;
  }

  try {
    const result = executeWorkerOp(req);
    const transfer = collectOutputTransferables(req.op, result);
    const response = {
      id: req.id,
      ok: true,
      op: req.op,
      result,
    } as WorkerResponse;
    workerSelf.postMessage(response, transfer);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerSelf.postMessage({
      id: req.id,
      ok: false,
      error: message,
    });
  }
});
