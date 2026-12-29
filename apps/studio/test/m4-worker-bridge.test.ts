import { describe, expect, it, vi } from 'vitest';
import {
  VALIDATION_AUTOFIX_IDS,
  compileTrackProject,
  createStarterTemplate,
  parseKn5,
  type OverlayObject,
} from '@ac-studio/core';
import {
  StudioWorkerClient,
  collectOutputTransferables,
  executeWorkerOp,
} from '../src/workers';

describe('M4 Web Worker Bridge & Fallback', () => {
  it('executes all 9 offloaded @ac-studio/core operations without detaching input ArrayBuffers', async () => {
    const client = new StudioWorkerClient({ forceMainThreadFallback: true });
    const busyTrace: boolean[] = [];
    const unsub = client.subscribeBusy((busy) => busyTrace.push(busy));

    const project = createStarterTemplate('club_circuit');
    const compiled = await client.compileTrackProject(project, { textureFormat: 'dds' });
    expect(compiled.validation.valid).toBe(true);
    expect(compiled.bundle.files.size).toBeGreaterThan(8);

    // Pack & unpack CM .zip
    const zipBytes = await client.packTrackZip(compiled.bundle, { includeRootFolder: true });
    expect(zipBytes.byteLength).toBeGreaterThan(1000);
    const unpacked = await client.unpackTrackZip(zipBytes);
    expect(unpacked.trackId).toBe(compiled.bundle.trackId);
    // Input buffer must NOT be detached
    expect(zipBytes.byteLength).toBeGreaterThan(1000);

    // parseKn5 & writeKn5
    const mainKn5Bytes = unpacked.files.get(`${unpacked.trackId}.kn5`)!;
    const kn5LenBefore = mainKn5Bytes.byteLength;
    const parsed = await client.parseKn5(mainKn5Bytes);
    expect(parsed.ok).toBe(true);
    expect(mainKn5Bytes.byteLength).toBe(kn5LenBefore); // Zero detachment!

    if (!parsed.ok) throw new Error('Expected valid KN5');
    const written = await client.writeKn5(parsed.scene);
    expect(written.byteLength).toBeGreaterThan(1000);
    expect(parseKn5(written).ok).toBe(true);

    // compileOverlayKn5
    const overlays: OverlayObject[] = [
      {
        id: 'ov1',
        name: 'AC_PIT_99',
        kind: 'ac_object',
        acObjectType: 'AC_PIT',
        position: [10, 0.6, 20],
        rotationDeg: [0, 45, 0],
      },
    ];
    const ovResult = await client.compileOverlayKn5(overlays, unpacked.trackId, 'overlay');
    expect(ovResult.overlayKn5.byteLength).toBeGreaterThan(64);
    expect(ovResult.modelsIniText).toContain('overlay_overlay.kn5');

    // exportKn5ToGlb
    const glb = await client.exportKn5ToGlb(parsed.scene);
    expect(glb.byteLength).toBeGreaterThan(100);
    // Magic 'glTF' (0x46546c67)
    expect(String.fromCharCode(glb[0]!, glb[1]!, glb[2]!, glb[3]!)).toBe('glTF');

    // validateTrackBundle & applyValidationAutoFix
    const report = await client.validateTrackBundle(unpacked, { target: 'vanilla' });
    expect(report.valid).toBe(true);
    const fixed = await client.applyValidationAutoFix(
      unpacked,
      VALIDATION_AUTOFIX_IDS.FIX_SURFACE_BLACK_FLAG_TIME,
    );
    expect(fixed.files.size).toBe(unpacked.files.size);

    unsub();
    expect(busyTrace).toContain(true);
    expect(client.isBusy).toBe(false);
    client.dispose();
  });

  it('supports AbortSignal cancellation cleanly', async () => {
    const client = new StudioWorkerClient({ forceMainThreadFallback: true });
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.parseKn5(new Uint8Array(16), { signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
    expect(client.isBusy).toBe(false);
    client.dispose();
  });

  it('collects deduplicated full-buffer output transferables without including subviews', () => {
    const project = createStarterTemplate('banked_oval');
    const compiled = compileTrackProject(project, { textureFormat: 'png' });
    const transfers = collectOutputTransferables('compileTrackProject', compiled);
    expect(transfers.length).toBeGreaterThan(0);
    // Verify deduplication
    expect(new Set(transfers).size).toBe(transfers.length);

    // Subview should NOT be transferred
    const backing = new ArrayBuffer(64);
    const subview = new Uint8Array(backing, 8, 16);
    expect(collectOutputTransferables('writeKn5', subview)).toEqual([]);
  });

  it('uses real Worker postMessage without Main->Worker transferables and recovers from worker crash', async () => {
    const originalWorker = globalThis.Worker;
    let postedTransfers: unknown[] = [];
    let workerInstanceCount = 0;

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminated = false;

      constructor() {
        workerInstanceCount += 1;
      }

      postMessage(msg: unknown, transfer?: unknown[]) {
        postedTransfers.push(transfer);
        if (workerInstanceCount === 1) {
          // Simulate crash on first worker
          setTimeout(() => {
            this.onerror?.({ message: 'Simulated worker crash' } as ErrorEvent);
          }, 0);
          return;
        }
        // Second worker executes cleanly via shared executeWorkerOp
        setTimeout(() => {
          const req = msg as Parameters<typeof executeWorkerOp>[0];
          const result = executeWorkerOp(req);
          this.onmessage?.({
            data: { id: req.id, ok: true, op: req.op, result },
          } as MessageEvent);
        }, 0);
      }

      terminate() {
        this.terminated = true;
      }
    }

    vi.stubGlobal('Worker', MockWorker);
    try {
      const client = new StudioWorkerClient();
      const input = new Uint8Array([1, 2, 3, 4]);

      // First call crashes and recovers cleanly
      await expect(client.parseKn5(input)).rejects.toThrow(/Simulated worker crash/);
      expect(client.isBusy).toBe(false);
      // No transfer list passed Main -> Worker!
      expect(postedTransfers[0]).toBeUndefined();

      // Second call transparently respawns a fresh worker and succeeds
      const res = await client.parseKn5(input);
      expect(res.ok).toBe(false);
      expect(workerInstanceCount).toBe(2);
      expect(input.byteLength).toBe(4); // Still intact!
      client.dispose();
    } finally {
      vi.stubGlobal('Worker', originalWorker);
    }
  });
});
