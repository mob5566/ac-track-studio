import * as THREE from 'three';
import {
  detectKn5Encryption,
  findBundleFileCaseInsensitive,
  getBundleTextFile,
  parseModelsIni,
  resolveLayoutPaths,
  type Kn5Scene,
  type TrackBundle,
  type Vec3,
} from '@ac-studio/core';
import { buildExternalKn5Scene } from './kn5-scene-builder';

export interface SecondaryModelEntry {
  path: string;
  cacheKey: string;
  bytes: Uint8Array;
  position: Vec3;
  rotationDeg: Vec3;
}

export interface BuiltCompositeModel {
  group: THREE.Group;
  dispose: () => void;
}

function makeBytesCacheKey(path: string, bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const b0 = len > 0 ? bytes[0] : 0;
  const bMid = len > 1 ? bytes[len >> 1] : 0;
  const bEnd = len > 0 ? bytes[len - 1] : 0;
  return `${path.toLowerCase()}:${len}:${b0}:${bMid}:${bEnd}`;
}

/**
 * Resolves all secondary (non-base) unencrypted `.kn5` entries referenced by the
 * active layout's `models_<layout>.ini` / `models.ini`, preserving `[MODEL_k]` order
 * so layout-specific overlays (`[MODEL_1]`) load first.
 */
export function resolveSecondaryModelEntries(
  bundle: TrackBundle | null,
  baseKn5Path: string | null,
): SecondaryModelEntry[] {
  if (!bundle) return [];
  const layoutPaths = resolveLayoutPaths(bundle);
  const modelsIniText = getBundleTextFile(bundle, layoutPaths.modelsIniPath);
  if (!modelsIniText) return [];

  let cfg;
  try {
    cfg = parseModelsIni(modelsIniText);
  } catch {
    return [];
  }

  const baseLower = baseKn5Path ? baseKn5Path.toLowerCase() : null;
  const seen = new Set<string>();
  const results: SecondaryModelEntry[] = [];

  for (const entry of cfg.models) {
    if (!entry.file) continue;
    const found = findBundleFileCaseInsensitive(bundle, entry.file);
    if (!found) continue;
    const pathLower = found.actualPath.toLowerCase();
    if (baseLower && pathLower === baseLower) continue;
    const dedupeKey = `${pathLower}@${entry.position.join(',')}:${entry.rotation.join(',')}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    if (detectKn5Encryption(found.data).encrypted) continue;

    results.push({
      path: found.actualPath,
      cacheKey: makeBytesCacheKey(found.actualPath, found.data),
      bytes: found.data,
      position: entry.position,
      rotationDeg: entry.rotation,
    });
  }

  return results;
}

/**
 * Converts a parsed secondary `.kn5` scene into a positioned/rotated Three.js Group
 * suitable for compositing on top of the primary `[MODEL_0]` scene without modifying
 * base scene ownership or camera framing.
 */
export function buildCompositeModelGroup(
  scene: Kn5Scene,
  position: Vec3 = [0, 0, 0],
  rotationDeg: Vec3 = [0, 0, 0],
): BuiltCompositeModel {
  const built = buildExternalKn5Scene(scene, { encrypted: false });
  const wrapper = new THREE.Group();
  wrapper.name = `secondary_model_${scene.root.name}`;
  wrapper.position.set(position[0], position[1], position[2]);
  wrapper.rotation.set(
    THREE.MathUtils.degToRad(rotationDeg[0]),
    THREE.MathUtils.degToRad(rotationDeg[1]),
    THREE.MathUtils.degToRad(rotationDeg[2]),
  );
  wrapper.userData = { isSecondaryLayoutModel: true };
  wrapper.add(built.group);

  return {
    group: wrapper,
    dispose: () => {
      wrapper.clear();
      built.dispose();
    },
  };
}
