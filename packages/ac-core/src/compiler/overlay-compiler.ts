import {
  appendOverlayModel,
  serializeModelsIni,
} from '../configs/models-ini.js';
import { encodeDds } from '../dds/dds-encoder.js';
import { buildPrimitiveMesh } from '../geometry/primitives.js';
import { sanitizeKn5Scene } from '../kn5/sanitizer.js';
import { writeKn5 } from '../kn5/writer.js';
import { generateStarterTextureRgba } from '../textures/procedural.js';
import { getStarterTextureNames } from '../textures/starter-pack.js';
import type { ModelsIniConfig } from '../types/configs.js';
import type { Kn5DummyNode, Kn5Material, Kn5Node, Kn5Scene } from '../types/kn5.js';
import type { OverlayObject } from '../types/project.js';
import { buildDummyMatrixFromEuler, createIdentityMatrix } from './spawns.js';

export interface OverlayCompileResult {
  overlayKn5: Uint8Array;
  modelsIniText: string;
  scene: Kn5Scene;
}

function sanitizeIdPart(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

let cachedOverlayWallDds: Uint8Array | null = null;

function getCompactOverlayWallDds(): Uint8Array {
  if (!cachedOverlayWallDds) {
    const pair = generateStarterTextureRgba('wall', 32);
    cachedOverlayWallDds = encodeDds(pair.diffuse, {
      format: 'DXT1',
      mipmaps: true,
    });
  }
  return new Uint8Array(cachedOverlayWallDds);
}

/**
 * Compiles non-destructive additive `overlayObjects` into a compact `overlay_<layoutId>.kn5`
 * and updates `models_<layoutId>.ini` while keeping the base `<baseTrackId>.kn5` untouched.
 */
export function compileOverlayKn5(
  overlayObjects: readonly OverlayObject[],
  baseTrackId: string,
  layoutId: string,
  existingModelsIni?: ModelsIniConfig
): OverlayCompileResult {
  const cleanBase = sanitizeIdPart(baseTrackId, 'track');
  const cleanLayout = sanitizeIdPart(layoutId, 'overlay');
  const overlayFileName = `overlay_${cleanLayout}.kn5`;

  const baseModelsCfg: ModelsIniConfig = existingModelsIni
    ? {
        models: existingModelsIni.models.map((m) => ({ ...m })),
        dynamicObjects: existingModelsIni.dynamicObjects.map((d) => ({ ...d })),
        extraSections: existingModelsIni.extraSections
          ? existingModelsIni.extraSections.map((s) => ({
              name: s.name,
              entries: s.entries.map((e) => ({ ...e })),
            }))
          : undefined,
      }
    : {
        models: [
          {
            file: `${cleanBase}.kn5`,
            position: [0, 0, 0],
            rotation: [0, 0, 0],
          },
        ],
        dynamicObjects: [],
      };

  const updatedModelsCfg = appendOverlayModel(baseModelsCfg, {
    file: overlayFileName,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
  });
  const modelsIniText = serializeModelsIni(updatedModelsCfg);

  const wallTexName = getStarterTextureNames('dds').wall.diffuse;
  const overlayMaterial: Kn5Material = {
    name: 'MAT_OVERLAY',
    shaderName: 'ksPerPixel',
    blendMode: 0,
    alphaTested: false,
    depthMode: 0,
    properties: [
      { name: 'ksAmbient', valueA: 0.42, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksDiffuse', valueA: 0.46, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksSpecular', valueA: 0.08, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksSpecularEXP', valueA: 18, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksEmissive', valueA: 0, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      { name: 'ksAlphaRef', valueA: 0, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
    ],
    textureMappings: [
      { slotName: 'txDiffuse', txSlot: 0, textureName: wallTexName },
    ],
  };

  const children: Kn5Node[] = [];
  const usedNames = new Set<string>(['OVERLAY_ROOT']);

  const ensureUniqueName = (rawName: string, fallback: string): string => {
    const base = rawName.trim() || fallback;
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let idx = 1;
    while (usedNames.has(`${base}_${idx}`)) {
      idx++;
    }
    const unique = `${base}_${idx}`;
    usedNames.add(unique);
    return unique;
  };

  for (let i = 0; i < overlayObjects.length; i++) {
    const obj = overlayObjects[i]!;
    const nodeName = ensureUniqueName(obj.name, `OVL_OBJ_${i}`);

    if (obj.kind === 'dummy' || obj.kind === 'ac_object') {
      const dummy: Kn5DummyNode = {
        nodeClass: 1,
        name: nodeName,
        active: true,
        transform: buildDummyMatrixFromEuler(obj.position, obj.rotationDeg),
        children: [],
      };
      children.push(dummy);
    } else {
      const mesh = buildPrimitiveMesh({
        name: nodeName,
        primitive: obj.primitive ?? 'box',
        dimensions: obj.dimensions,
        materialId: 0,
        position: obj.position,
        rotationDeg: obj.rotationDeg,
        scale: obj.scale,
        castShadows: true,
      });
      children.push(mesh);
    }
  }

  const rawScene: Kn5Scene = {
    version: 5,
    textures: [
      {
        type: 1,
        name: wallTexName,
        data: getCompactOverlayWallDds(),
      },
    ],
    materials: [overlayMaterial],
    root: {
      nodeClass: 1,
      name: 'OVERLAY_ROOT',
      active: true,
      transform: createIdentityMatrix(),
      children,
    },
  };

  const sanitized = sanitizeKn5Scene(rawScene, {
    recomputeBoundingSpheres: true,
  });
  const overlayKn5 = writeKn5(sanitized.scene, {
    sanitize: false,
    recomputeBoundingSpheres: false,
  });

  return {
    overlayKn5,
    modelsIniText,
    scene: sanitized.scene,
  };
}
