import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cloneTrackBundle,
  compileTrackProject,
  createStarterTemplate,
  encodePng,
  getBundleTextFile,
  packTrackZip,
  parseKn5,
  parseModelsIni,
  parseUiTrackJson,
  setBundleTextFile,
  unpackTrackZip,
  validateTrackBundle,
  type TrackBundle,
} from '@ac-studio/core';
import { useStudioStore } from '../src/store';
import {
  buildExportBundleForCurrentMode,
  detectAvailableLayouts,
  exportTrackAsCmZip,
  exportTrackAsGlb,
  exportTrackToFolder,
  handleTextureUploadFile,
  importTrackBundleIntoStore,
  importTrackFromFolder,
  importTrackZipOrKn5File,
  type StudioFileSystemDirectoryHandle,
  type StudioFileSystemFileHandle,
  type StudioFileSystemHandle,
} from '../src/import-export';
import { placeAcObjectAtHit } from '../src/objects';

function createMemoryDirHandle(
  name: string,
  initialFiles: Record<string, Uint8Array> = {},
): { handle: StudioFileSystemDirectoryHandle; writtenFiles: Map<string, Uint8Array> } {
  const writtenFiles = new Map<string, Uint8Array>();

  interface MemDir {
    kind: 'dir';
    name: string;
    children: Map<string, MemDir | { kind: 'file'; name: string; data: Uint8Array }>;
  }

  const root: MemDir = { kind: 'dir', name, children: new Map() };
  for (const [rel, data] of Object.entries(initialFiles)) {
    const parts = rel.split('/');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i]!;
      let next = cur.children.get(seg);
      if (!next || next.kind !== 'dir') {
        next = { kind: 'dir', name: seg, children: new Map() };
        cur.children.set(seg, next);
      }
      cur = next;
    }
    const fname = parts[parts.length - 1]!;
    cur.children.set(fname, { kind: 'file', name: fname, data: new Uint8Array(data) });
  }

  const makeFileHandle = (
    fileNode: { kind: 'file'; name: string; data: Uint8Array },
    fullPath: string,
  ): StudioFileSystemFileHandle => ({
    kind: 'file',
    name: fileNode.name,
    async getFile() {
      const copy = new Uint8Array(fileNode.data.byteLength);
      copy.set(fileNode.data);
      return new File([copy], fileNode.name);
    },
    async createWritable() {
      const chunks: Uint8Array[] = [];
      return {
        async write(data) {
          if (data instanceof Uint8Array) {
            chunks.push(new Uint8Array(data));
          } else if (data instanceof ArrayBuffer) {
            chunks.push(new Uint8Array(data));
          } else if (typeof data === 'string') {
            chunks.push(new TextEncoder().encode(data));
          }
        },
        async close() {
          const total = chunks.reduce((s, c) => s + c.byteLength, 0);
          const merged = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          fileNode.data = merged;
          writtenFiles.set(fullPath, merged);
        },
      };
    },
  });

  const makeDirHandle = (dirNode: MemDir, prefix: string): StudioFileSystemDirectoryHandle => ({
    kind: 'directory',
    name: dirNode.name,
    async *entries(): AsyncIterableIterator<[string, StudioFileSystemHandle]> {
      for (const [childName, child] of dirNode.children.entries()) {
        const childPath = prefix ? `${prefix}/${childName}` : childName;
        if (child.kind === 'dir') {
          yield [childName, makeDirHandle(child, childPath)];
        } else {
          yield [childName, makeFileHandle(child, childPath)];
        }
      }
    },
    async getDirectoryHandle(subName, options) {
      let child = dirNode.children.get(subName);
      if (!child && options?.create) {
        child = { kind: 'dir', name: subName, children: new Map() };
        dirNode.children.set(subName, child);
      }
      if (!child || child.kind !== 'dir') {
        throw new Error(`Directory not found: ${subName}`);
      }
      return makeDirHandle(child, prefix ? `${prefix}/${subName}` : subName);
    },
    async getFileHandle(fileName, options) {
      let child = dirNode.children.get(fileName);
      if (!child && options?.create) {
        child = { kind: 'file', name: fileName, data: new Uint8Array(0) };
        dirNode.children.set(fileName, child);
      }
      if (!child || child.kind !== 'file') {
        throw new Error(`File not found: ${fileName}`);
      }
      return makeFileHandle(child, prefix ? `${prefix}/${fileName}` : fileName);
    },
  });

  return { handle: makeDirHandle(root, ''), writtenFiles };
}

function makeFakeEncryptedKn5(): Uint8Array {
  const header = new TextEncoder().encode('sc6969');
  const marker = new TextEncoder().encode('__AC_SHADERS_PATCH_KN5ENC_v1__');
  const out = new Uint8Array(256);
  out.set(header, 0);
  out[6] = 6; // v6
  out.set(marker, out.byteLength - marker.byteLength);
  return out;
}

function bytesIdentical(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

describe('M4 Dual-Mode Import/Export, Byte-Identity, KN5ENC, Multi-Layout & FS Access API', () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio('club_circuit');
  });

  afterEach(() => {
    delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    vi.restoreAllMocks();
  });

  it('preserves base .kn5 byte-for-byte in Overlay Mode while compiling overlay_<layout>.kn5 and syncing pitboxes', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const zipBytes = packTrackZip(compiled.bundle, { includeRootFolder: true });
    const originalBaseBytes = new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!);

    const zipFile = new File([new Uint8Array(zipBytes)], 'club_circuit.zip', {
      type: 'application/zip',
    });
    await importTrackZipOrKn5File(zipFile);

    const stateAfterImport = useStudioStore.getState();
    expect(stateAfterImport.mode).toBe('edit');
    expect(stateAfterImport.m4.editMode).toBe('overlay');
    expect(stateAfterImport.m4.kn5Encrypted).toBe(false);
    expect(stateAfterImport.m4.kn5Scene).not.toBeNull();

    // Place a new AC_PIT object in Overlay Mode
    const placed = placeAcObjectAtHit({
      point: [15, 0, 5],
      normal: [0, 1, 0],
      meshName: '1ROAD_0',
    });
    expect(placed).toHaveLength(1);
    expect(placed[0]!.name).toMatch(/^AC_PIT_\d+$/);

    // Export CM .zip and inspect resulting archive
    const exportedZip = await exportTrackAsCmZip();
    expect(exportedZip).not.toBeNull();
    const unpackedExport = unpackTrackZip(exportedZip!);
    expect(unpackedExport.trackId).toBe('club_circuit');

    // Base .kn5 MUST be 100% byte-for-byte identical
    const exportedBaseBytes = unpackedExport.files.get('club_circuit.kn5')!;
    expect(exportedBaseBytes).toBeDefined();
    expect(exportedBaseBytes.byteLength).toBe(originalBaseBytes.byteLength);
    expect(bytesIdentical(exportedBaseBytes, originalBaseBytes)).toBe(true);

    // Overlay KN5 & models.ini must exist and match exact filename
    const modelsText = getBundleTextFile(unpackedExport, 'models.ini')!;
    const modelsCfg = parseModelsIni(modelsText);
    expect(modelsCfg.models.length).toBeGreaterThanOrEqual(2);
    const overlayFile = modelsCfg.models[modelsCfg.models.length - 1]!.file;
    expect(unpackedExport.files.has(overlayFile)).toBe(true);
    const parsedOverlay = parseKn5(unpackedExport.files.get(overlayFile)!);
    expect(parsedOverlay.ok).toBe(true);

    // ui_track.json pitboxes synced to include the newly placed pit box
    const ui = parseUiTrackJson(getBundleTextFile(unpackedExport, 'ui/ui_track.json')!);
    expect(Number(ui.pitboxes)).toBeGreaterThanOrEqual(7);

    // Exported track bundle validates cleanly with 0 errors
    const report = validateTrackBundle(unpackedExport, { target: 'vanilla' });
    expect(report.valid).toBe(true);
  });

  it('supports standalone .kn5 import and Direct Edit shader/texture repack + .glb export', async () => {
    const compiled = compileTrackProject(createStarterTemplate('banked_oval'));
    const rawKn5 = compiled.bundle.files.get('banked_oval.kn5')!;
    const kn5File = new File([new Uint8Array(rawKn5)], 'banked_oval.kn5');

    await importTrackZipOrKn5File(kn5File);
    expect(useStudioStore.getState().mode).toBe('edit');
    expect(useStudioStore.getState().m4.editMode).toBe('overlay');
    expect(useStudioStore.getState().m4.kn5Scene).not.toBeNull();

    // Unlock Direct Edit
    useStudioStore.getState().patchM4State({ editMode: 'direct', selectedMaterialIndex: 0 });
    const scene = useStudioStore.getState().m4.kn5Scene!;
    const updatedMaterials = scene.materials.map((m, idx) =>
      idx === 0 ? { ...m, shaderName: 'ksPerPixelReflection' } : m,
    );
    useStudioStore.getState().patchM4State({
      kn5Scene: { ...scene, materials: updatedMaterials },
      kn5Dirty: true,
      kn5Revision: useStudioStore.getState().m4.kn5Revision + 1,
    });

    // Upload custom PNG texture in Direct Edit mode
    const pngData = encodePng({
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(64).fill(200),
    });
    const texFile = new File([new Uint8Array(pngData)], 'custom_asphalt.png', {
      type: 'image/png',
    });
    await handleTextureUploadFile(texFile);

    // Export repacked bundle
    const { bundle } = await buildExportBundleForCurrentMode();
    const repackedBytes = bundle.files.get('banked_oval.kn5')!;
    const repackedParsed = parseKn5(repackedBytes);
    expect(repackedParsed.ok).toBe(true);
    if (!repackedParsed.ok) throw new Error('Expected valid repacked KN5');
    expect(repackedParsed.scene.materials[0]!.shaderName).toBe('ksPerPixelReflection');
    expect(
      repackedParsed.scene.textures.some((t) => t.name === 'custom_asphalt.png'),
    ).toBe(true);

    // Export .glb (glTF 2.0 binary magic)
    const glb = await exportTrackAsGlb();
    expect(glb).not.toBeNull();
    expect(String.fromCharCode(glb![0]!, glb![1]!, glb![2]!, glb![3]!)).toBe('glTF');
  });

  it('handles encrypted KN5ENC tracks safely in encrypted-readonly mode and preserves bytes on export', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const encryptedBundle = cloneTrackBundle(compiled.bundle);
    const encBytes = makeFakeEncryptedKn5();
    encryptedBundle.files.set('club_circuit.kn5', new Uint8Array(encBytes));

    await importTrackBundleIntoStore(encryptedBundle);
    const st = useStudioStore.getState();
    expect(st.m4.kn5Encrypted).toBe(true);
    expect(st.m4.editMode).toBe('encrypted-readonly');
    expect(st.m4.kn5Scene).toBeNull();

    // Place overlay object on encrypted track
    placeAcObjectAtHit({ point: [0, 0, 0], normal: [0, 1, 0], meshName: 'GROUND_PLANE' });
    expect(useStudioStore.getState().m4.overlayObjects.length).toBe(1);

    // .glb export returns null with clean error feedback (never throws)
    const glb = await exportTrackAsGlb();
    expect(glb).toBeNull();
    expect(useStudioStore.getState().ioFeedback?.kind).toBe('error');

    // CM .zip export preserves encrypted base .kn5 byte-for-byte + emits overlay
    const zipBytes = await exportTrackAsCmZip();
    expect(zipBytes).not.toBeNull();
    const unpacked = unpackTrackZip(zipBytes!);
    expect(bytesIdentical(unpacked.files.get('club_circuit.kn5')!, encBytes)).toBe(true);
  });

  it('imports & exports local folders via window.showDirectoryPicker, filtering junk files and handling AbortError', async () => {
    const compiled = compileTrackProject(createStarterTemplate('alpine_hillclimb'));
    const initialFiles: Record<string, Uint8Array> = {
      '.DS_Store': new Uint8Array([1, 2, 3]),
      '__MACOSX/garbage.bin': new Uint8Array([9, 9]),
    };
    for (const [k, v] of compiled.bundle.files.entries()) {
      initialFiles[k] = v;
    }

    const srcDir = createMemoryDirHandle('alpine_hillclimb', initialFiles);
    const dstDir = createMemoryDirHandle('out_track');

    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi
      .fn()
      .mockResolvedValueOnce(srcDir.handle)
      .mockResolvedValueOnce(dstDir.handle)
      .mockRejectedValueOnce(Object.assign(new Error('User cancelled'), { name: 'AbortError' }));

    await importTrackFromFolder();
    const st = useStudioStore.getState();
    expect(st.mode).toBe('edit');
    expect(st.m4.existingBundle?.trackId).toBe('alpine_hillclimb');
    expect(st.m4.existingBundle?.files.has('.DS_Store')).toBe(false);
    expect(st.m4.existingBundle?.files.has('__MACOSX/garbage.bin')).toBe(false);

    await exportTrackToFolder();
    expect(dstDir.writtenFiles.has('alpine_hillclimb.kn5')).toBe(true);
    expect(dstDir.writtenFiles.has('data/surfaces.ini')).toBe(true);

    // Cancelled picker does not set an error banner
    useStudioStore.getState().setIoFeedback(null);
    await importTrackFromFolder();
    expect(useStudioStore.getState().ioFeedback).toBeNull();
  });

  it('detects multi-layout tracks (>=2 layouts without root data/) and defaults layoutId to first layout', async () => {
    const compiled = compileTrackProject(createStarterTemplate('club_circuit'));
    const multiBundle: TrackBundle = {
      trackId: 'multi_circuit',
      files: new Map<string, Uint8Array>(),
    };
    multiBundle.files.set('multi_circuit.kn5', new Uint8Array(compiled.bundle.files.get('club_circuit.kn5')!));
    setBundleTextFile(multiBundle, 'models_gp.ini', '[MODEL_0]\nFILE=multi_circuit.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n');
    setBundleTextFile(multiBundle, 'models_short.ini', '[MODEL_0]\nFILE=multi_circuit.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n');
    setBundleTextFile(multiBundle, 'ui/gp/ui_track.json', getBundleTextFile(compiled.bundle, 'ui/ui_track.json')!);
    setBundleTextFile(multiBundle, 'ui/short/ui_track.json', getBundleTextFile(compiled.bundle, 'ui/ui_track.json')!);

    expect(detectAvailableLayouts(multiBundle)).toEqual(['gp', 'short']);

    await importTrackBundleIntoStore(multiBundle);
    expect(useStudioStore.getState().m4.availableLayouts).toEqual(['gp', 'short']);
    expect(useStudioStore.getState().m4.existingBundle?.layoutId).toBe('gp');
  });
});
