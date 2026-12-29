import * as THREE from 'three';
import {
  DDS_MAGIC,
  buildDummyMatrixFromEuler,
  buildPrimitiveMesh,
  decodeDds,
  decodePng,
  isPngSignature,
  type Kn5Material,
  type Kn5MeshNode,
  type Kn5Node,
  type Kn5Scene,
  type Kn5SkinnedMeshNode,
  type Kn5Texture,
  type OverlayObject,
  type PlacedAcObject,
} from '@ac-studio/core';

export const VANILLA_INSPECTOR_SHADERS = [
  'ksPerPixel',
  'ksPerPixelAT',
  'ksPerPixelAB',
  'ksPerPixelNM',
  'ksPerPixelMultiMap',
  'ksMultilayer',
  'ksMultilayer_fresnel_nm',
  'ksTree',
  'ksGrass',
  'ksPerPixelReflection',
] as const;

export interface BuiltExternalScene {
  group: THREE.Group;
  nodeMap: Map<string, THREE.Object3D>;
  roadMeshes: THREE.Mesh[];
  bounds: THREE.Box3;
  isEncryptedPlaceholder: boolean;
  dispose: () => void;
}

export interface BuiltMarkerOverlay {
  group: THREE.Group;
  dispose: () => void;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function isDdsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const magic =
    (bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0;
  return magic === DDS_MAGIC;
}

export function isRoadSurfaceMeshName(name: string): boolean {
  return /^[1-9]\d*(ROAD|PIT|KERB)/i.test(name) || /^VIS_(ROAD|PIT|KERB)/i.test(name);
}

function getMatProp(mat: Kn5Material, propName: string) {
  const target = propName.toLowerCase();
  return mat.properties.find((p) => p.name.toLowerCase() === target);
}

function getMatTextureName(mat: Kn5Material, ...slotNames: string[]): string | null {
  for (const slot of slotNames) {
    const target = slot.toLowerCase();
    const mapping = mat.textureMappings.find((m) => m.slotName.toLowerCase() === target);
    if (mapping && mapping.textureName.trim().length > 0) {
      return mapping.textureName;
    }
  }
  return null;
}

function decodeKn5TextureToDataTexture(
  tex: Kn5Texture,
  isSrgb: boolean,
): THREE.DataTexture | null {
  if (tex.type === 0 || tex.data.byteLength === 0) return null;
  try {
    const rgba = isPngSignature(tex.data)
      ? decodePng(tex.data)
      : isDdsBytes(tex.data)
        ? decodeDds(tex.data)
        : null;
    if (!rgba || rgba.width <= 0 || rgba.height <= 0 || rgba.data.byteLength === 0) {
      return null;
    }

    const copy = new Uint8Array(rgba.data.byteLength);
    copy.set(rgba.data);

    const dataTex = new THREE.DataTexture(
      copy,
      rgba.width,
      rgba.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    dataTex.flipY = false;
    dataTex.wrapS = THREE.RepeatWrapping;
    dataTex.wrapT = THREE.RepeatWrapping;
    dataTex.generateMipmaps = true;
    dataTex.minFilter = THREE.LinearMipmapLinearFilter;
    dataTex.magFilter = THREE.LinearFilter;
    dataTex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    dataTex.needsUpdate = true;
    return dataTex;
  } catch {
    return null;
  }
}

function createMaterialFromKn5(
  mat: Kn5Material,
  resolveTexture: (name: string | null, isSrgb: boolean) => THREE.DataTexture | null,
): THREE.MeshStandardMaterial {
  const shader = mat.shaderName || 'ksPerPixel';
  const ksDiffuse = getMatProp(mat, 'ksDiffuse')?.valueA ?? 0.45;
  const ksAmbient = getMatProp(mat, 'ksAmbient')?.valueA ?? 0.35;
  const ksSpecular = getMatProp(mat, 'ksSpecular')?.valueA ?? 0.1;
  const ksAlphaRef = getMatProp(mat, 'ksAlphaRef')?.valueA ?? 0.5;
  const fresnelMaxLevel = getMatProp(mat, 'fresnelMaxLevel')?.valueA ?? 0.2;
  const ksEmissiveProp = getMatProp(mat, 'ksEmissive');

  const diffuseName =
    shader === 'ksMultilayer' || shader === 'ksMultilayer_fresnel_nm'
      ? getMatTextureName(mat, 'txDiffuse', 'txDetailR', 'txDetailG')
      : getMatTextureName(mat, 'txDiffuse');
  const normalName =
    shader === 'ksMultilayer_fresnel_nm'
      ? getMatTextureName(mat, 'txDetailNM', 'txNormal')
      : shader === 'ksPerPixelNM' || shader === 'ksPerPixelMultiMap'
        ? getMatTextureName(mat, 'txNormal', 'txDetailNM')
        : null;

  const diffuseMap = resolveTexture(diffuseName, true);
  const normalMap = resolveTexture(normalName, false);

  let roughness = 0.78;
  let metalness = 0.05;
  let transparent = false;
  let alphaTest = 0;
  let opacity = 1;
  let depthWrite = true;
  let depthTest = true;

  switch (shader) {
    case 'ksPerPixel':
      roughness = 0.78;
      metalness = 0.05;
      break;
    case 'ksPerPixelAT':
      roughness = 0.8;
      metalness = 0.04;
      alphaTest = clamp(ksAlphaRef > 0 ? ksAlphaRef : 0.5, 0.05, 0.95);
      break;
    case 'ksPerPixelAB':
      roughness = 0.75;
      metalness = 0.05;
      transparent = true;
      depthWrite = false;
      opacity = 0.85;
      break;
    case 'ksPerPixelNM':
      roughness = 0.76;
      metalness = 0.06;
      break;
    case 'ksPerPixelMultiMap':
      roughness = clamp(1 - ksSpecular * 1.2, 0.15, 0.9);
      metalness = clamp(fresnelMaxLevel * 0.5, 0.05, 0.45);
      break;
    case 'ksMultilayer':
      roughness = 0.88;
      metalness = 0.02;
      break;
    case 'ksMultilayer_fresnel_nm':
      roughness = 0.72;
      metalness = 0.08;
      break;
    case 'ksTree':
      roughness = 0.92;
      metalness = 0.0;
      alphaTest = clamp(ksAlphaRef > 0 ? ksAlphaRef : 0.45, 0.05, 0.95);
      break;
    case 'ksGrass':
      roughness = 0.94;
      metalness = 0.0;
      break;
    case 'ksPerPixelReflection':
      roughness = clamp(0.45 - ksSpecular * 0.5, 0.08, 0.45);
      metalness = clamp(fresnelMaxLevel > 0 ? fresnelMaxLevel : 0.5, 0.25, 0.85);
      break;
    default:
      roughness = 0.78;
      metalness = 0.05;
      break;
  }

  if (mat.blendMode === 1) {
    transparent = true;
    depthWrite = false;
  } else if (mat.blendMode === 2) {
    alphaTest = Math.max(0.3, clamp(ksAlphaRef, 0.05, 0.95));
  }
  if (mat.alphaTested && alphaTest <= 0) {
    alphaTest = clamp(ksAlphaRef > 0 ? ksAlphaRef : 0.5, 0.05, 0.95);
  }
  if (mat.depthMode === 1) {
    depthWrite = false;
  } else if (mat.depthMode === 2) {
    depthTest = false;
    depthWrite = false;
  }

  const albedoScale = diffuseMap
    ? clamp(0.65 + (ksDiffuse + ksAmbient) * 0.45, 0.55, 1.2)
    : clamp(0.38 + (ksDiffuse + ksAmbient) * 0.3, 0.25, 0.82);

  const color = diffuseMap
    ? new THREE.Color(albedoScale, albedoScale, albedoScale)
    : new THREE.Color(albedoScale * 0.88, albedoScale * 0.92, albedoScale);

  const material = new THREE.MeshStandardMaterial({
    name: mat.name,
    color,
    map: diffuseMap,
    normalMap,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughness,
    metalness,
    side: THREE.DoubleSide,
    transparent,
    opacity,
    alphaTest,
    depthWrite,
    depthTest,
  });

  if (ksEmissiveProp) {
    const [er, eg, eb] = ksEmissiveProp.valueC;
    if (Math.abs(er) > 1e-4 || Math.abs(eg) > 1e-4 || Math.abs(eb) > 1e-4) {
      material.emissive.setRGB(clamp(er, 0, 2), clamp(eg, 0, 2), clamp(eb, 0, 2));
    } else if (ksEmissiveProp.valueA > 1e-4) {
      const e = clamp(ksEmissiveProp.valueA, 0, 2);
      material.emissive.setRGB(e, e, e);
    }
  }

  return material;
}

function buildMeshBufferGeometry(node: Kn5MeshNode | Kn5SkinnedMeshNode): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  const posCopy = new Float32Array(node.positions);
  const normCopy = new Float32Array(node.normals);
  const uvCopy =
    node.uvs.length === node.vertexCount * 2
      ? new Float32Array(node.uvs)
      : new Float32Array(node.vertexCount * 2);

  geom.setAttribute('position', new THREE.BufferAttribute(posCopy, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normCopy, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvCopy, 2));

  const indexCopy =
    node.indices instanceof Uint32Array
      ? new Uint32Array(node.indices)
      : new Uint16Array(node.indices);
  geom.setIndex(new THREE.BufferAttribute(indexCopy, 1));

  // Verify normals on the Three.js copy (never mutating Kn5Scene)
  let needsRecomputeNormals = normCopy.length !== posCopy.length;
  if (!needsRecomputeNormals) {
    for (let i = 0; i < normCopy.length; i += 3) {
      const nx = normCopy[i]!;
      const ny = normCopy[i + 1]!;
      const nz = normCopy[i + 2]!;
      const lenSq = nx * nx + ny * ny + nz * nz;
      if (!Number.isFinite(lenSq) || lenSq < 1e-6) {
        needsRecomputeNormals = true;
        break;
      }
    }
  }
  if (needsRecomputeNormals) {
    geom.computeVertexNormals();
  }

  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function sceneHasAnyRenderableMesh(node: Kn5Node): boolean {
  if (
    (node.nodeClass === 2 || node.nodeClass === 3) &&
    node.isRenderable &&
    node.vertexCount > 0 &&
    node.indices.length > 0
  ) {
    return true;
  }
  for (const child of node.children) {
    if (sceneHasAnyRenderableMesh(child)) return true;
  }
  return false;
}

/**
 * Converts a loaded `@ac-studio/core` `Kn5Scene` (or encrypted placeholder) plus
 * any overlay primitive meshes into a Three.js scene group with strict disposal.
 */
export function buildExternalKn5Scene(
  scene: Kn5Scene | null,
  options: {
    encrypted: boolean;
    overlayObjects?: readonly OverlayObject[];
  },
): BuiltExternalScene {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'KN5_EXTERNAL_SCENE';

  const nodeMap = new Map<string, THREE.Object3D>();
  const roadMeshes: THREE.Mesh[] = [];
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.DataTexture>();

  const dispose = () => {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    geometries.clear();
    materials.clear();
    textures.clear();
    rootGroup.clear();
    nodeMap.clear();
    roadMeshes.length = 0;
  };

  if (!scene && options.encrypted) {
    const planeGeom = new THREE.PlaneGeometry(400, 400, 1, 1);
    planeGeom.rotateX(-Math.PI / 2);
    const planeMat = new THREE.MeshStandardMaterial({
      color: 0x1a2230,
      roughness: 0.92,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    geometries.add(planeGeom);
    materials.add(planeMat);

    const groundMesh = new THREE.Mesh(planeGeom, planeMat);
    groundMesh.name = 'ENCRYPTED_PLACEHOLDER_GROUND';
    groundMesh.userData = {
      kn5NodeName: 'ENCRYPTED_PLACEHOLDER_GROUND',
      isRenderable: true,
      isRoadSurface: true,
    };
    rootGroup.add(groundMesh);
    nodeMap.set(groundMesh.name, groundMesh);
    roadMeshes.push(groundMesh);

    appendOverlayPrimitiveMeshes(
      rootGroup,
      options.overlayObjects ?? [],
      geometries,
      materials,
      nodeMap,
    );

    rootGroup.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(rootGroup);
    return {
      group: rootGroup,
      nodeMap,
      roadMeshes,
      bounds,
      isEncryptedPlaceholder: true,
      dispose,
    };
  }

  if (!scene) {
    return {
      group: rootGroup,
      nodeMap,
      roadMeshes,
      bounds: new THREE.Box3(),
      isEncryptedPlaceholder: false,
      dispose,
    };
  }

  // Texture cache per (lowercase name, srgb flag)
  const textureLookup = new Map<string, Kn5Texture>();
  for (const tex of scene.textures) {
    textureLookup.set(tex.name.toLowerCase(), tex);
  }
  const decodedCache = new Map<string, THREE.DataTexture | null>();
  const resolveTexture = (name: string | null, isSrgb: boolean): THREE.DataTexture | null => {
    if (!name) return null;
    const key = `${name.toLowerCase()}::${isSrgb ? 'srgb' : 'lin'}`;
    if (decodedCache.has(key)) {
      return decodedCache.get(key) ?? null;
    }
    const raw = textureLookup.get(name.toLowerCase());
    if (!raw) {
      decodedCache.set(key, null);
      return null;
    }
    const decoded = decodeKn5TextureToDataTexture(raw, isSrgb);
    if (decoded) {
      textures.add(decoded);
    }
    decodedCache.set(key, decoded);
    return decoded;
  };

  const builtMaterials: THREE.MeshStandardMaterial[] = scene.materials.map((mat) => {
    const threeMat = createMaterialFromKn5(mat, resolveTexture);
    materials.add(threeMat);
    return threeMat;
  });

  const fallbackVisibleMat = new THREE.MeshStandardMaterial({
    color: 0x4b5563,
    roughness: 0.85,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  materials.add(fallbackVisibleMat);

  const physicsHiddenMat = new THREE.MeshBasicMaterial({
    visible: false,
    side: THREE.DoubleSide,
  });
  materials.add(physicsHiddenMat);

  const hasRenderable = sceneHasAnyRenderableMesh(scene.root);

  const visit = (node: Kn5Node, parent: THREE.Object3D): void => {
    if (node.nodeClass === 1) {
      const dummyGroup = new THREE.Group();
      dummyGroup.name = node.name;
      dummyGroup.visible = node.active;
      dummyGroup.matrixAutoUpdate = false;
      if (node.transform.length === 16) {
        dummyGroup.matrix.fromArray(node.transform);
      }
      dummyGroup.matrixWorldNeedsUpdate = true;
      dummyGroup.userData = {
        kn5NodeName: node.name,
        nodeClass: 1,
      };
      parent.add(dummyGroup);
      if (!nodeMap.has(node.name)) {
        nodeMap.set(node.name, dummyGroup);
      }
      for (const child of node.children) {
        visit(child, dummyGroup);
      }
      return;
    }

    // Mesh or SkinnedMesh node
    if (node.vertexCount > 0 && node.indices.length > 0) {
      const geom = buildMeshBufferGeometry(node);
      geometries.add(geom);

      let mat: THREE.Material;
      if (!node.isRenderable) {
        mat = hasRenderable ? physicsHiddenMat : fallbackVisibleMat;
      } else {
        mat = builtMaterials[node.materialId] ?? fallbackVisibleMat;
      }

      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = node.name;
      mesh.visible = node.active && (node.isVisible || !hasRenderable);
      mesh.castShadow = node.castShadows;
      const isRoad = isRoadSurfaceMeshName(node.name);
      mesh.userData = {
        kn5NodeName: node.name,
        nodeClass: node.nodeClass,
        materialId: node.materialId,
        isRenderable: node.isRenderable,
        isRoadSurface: isRoad,
      };
      parent.add(mesh);
      if (!nodeMap.has(node.name)) {
        nodeMap.set(node.name, mesh);
      }
      if (isRoad) {
        roadMeshes.push(mesh);
      }

      for (const child of node.children) {
        visit(child, mesh);
      }
    } else {
      const emptyGroup = new THREE.Group();
      emptyGroup.name = node.name;
      emptyGroup.visible = node.active;
      emptyGroup.userData = { kn5NodeName: node.name, nodeClass: node.nodeClass };
      parent.add(emptyGroup);
      if (!nodeMap.has(node.name)) {
        nodeMap.set(node.name, emptyGroup);
      }
      for (const child of node.children) {
        visit(child, emptyGroup);
      }
    }
  };

  visit(scene.root, rootGroup);

  appendOverlayPrimitiveMeshes(
    rootGroup,
    options.overlayObjects ?? [],
    geometries,
    materials,
    nodeMap,
  );

  rootGroup.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(rootGroup);
  if (bounds.isEmpty()) {
    bounds.set(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 5, 50));
  }

  return {
    group: rootGroup,
    nodeMap,
    roadMeshes,
    bounds,
    isEncryptedPlaceholder: false,
    dispose,
  };
}

function appendOverlayPrimitiveMeshes(
  rootGroup: THREE.Group,
  overlayObjects: readonly OverlayObject[],
  geometries: Set<THREE.BufferGeometry>,
  materials: Set<THREE.Material>,
  nodeMap: Map<string, THREE.Object3D>,
): void {
  let overlayMat: THREE.MeshStandardMaterial | null = null;
  for (const obj of overlayObjects) {
    if (obj.kind !== 'mesh') continue;
    if (!overlayMat) {
      overlayMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.65,
        metalness: 0.1,
        side: THREE.DoubleSide,
      });
      materials.add(overlayMat);
    }
    const kn5Mesh = buildPrimitiveMesh({
      name: obj.name,
      primitive: obj.primitive ?? 'box',
      dimensions: obj.dimensions,
      materialId: 0,
      position: obj.position,
      rotationDeg: obj.rotationDeg,
      scale: obj.scale,
    });
    const geom = buildMeshBufferGeometry(kn5Mesh);
    geometries.add(geom);
    const mesh = new THREE.Mesh(geom, overlayMat);
    mesh.name = obj.name;
    mesh.userData = {
      kn5NodeName: obj.name,
      isOverlayPrimitive: true,
      isRenderable: true,
    };
    rootGroup.add(mesh);
    nodeMap.set(obj.name, mesh);
  }
}

function getMarkerColorHex(name: string): number {
  const upper = name.toUpperCase();
  if (upper.startsWith('AC_PIT')) return 0xa855f7;
  if (upper.startsWith('AC_START')) return 0x10b981;
  if (upper.startsWith('AC_HOTLAP')) return 0x06b6d4;
  if (upper.startsWith('AC_TIME')) return 0xf59e0b;
  if (upper.startsWith('AC_AB_')) return 0xf97316;
  if (upper.startsWith('AC_CREW')) return 0x94a3b8;
  return 0x38bdf8;
}

function isAcMarkerNodeName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    upper.startsWith('AC_PIT_') ||
    upper.startsWith('AC_START_') ||
    upper.startsWith('AC_HOTLAP_START_') ||
    upper.startsWith('AC_TIME_') ||
    upper.startsWith('AC_AB_START') ||
    upper.startsWith('AC_AB_FINISH') ||
    upper.startsWith('AC_CREW_')
  );
}

/**
 * Builds a dedicated marker + selection highlight overlay group (mounted separately
 * in `TrackViewport` so adding markers or changing selection NEVER reframes the camera
 * or blocks road-surface raycasts).
 */
export function buildMarkerAndSelectionOverlay(options: {
  kn5Scene: Kn5Scene | null;
  externalBuilt: BuiltExternalScene | null;
  overlayObjects: readonly OverlayObject[];
  createPlacedObjects?: readonly PlacedAcObject[];
  selectedNodeName: string | null;
  mode: 'create' | 'edit';
}): BuiltMarkerOverlay {
  const group = new THREE.Group();
  group.name = 'AC_MARKER_AND_SELECTION_OVERLAY';

  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  const pillarGeom = new THREE.CylinderGeometry(0.28, 0.42, 2.2, 8);
  pillarGeom.translate(0, 1.1, 0);
  const arrowGeom = new THREE.ConeGeometry(0.55, 1.4, 4);
  arrowGeom.rotateX(Math.PI / 2);
  arrowGeom.translate(0, 1.4, 0.9);
  const ringGeom = new THREE.RingGeometry(0.85, 1.25, 20);
  ringGeom.rotateX(-Math.PI / 2);
  ringGeom.translate(0, 0.15, 0);

  geometries.add(pillarGeom);
  geometries.add(arrowGeom);
  geometries.add(ringGeom);

  const colorMatCache = new Map<number, THREE.MeshBasicMaterial>();
  const getMarkerMaterial = (hex: number): THREE.MeshBasicMaterial => {
    let mat = colorMatCache.get(hex);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color: hex,
        side: THREE.DoubleSide,
        depthTest: true,
      });
      colorMatCache.set(hex, mat);
      materials.add(mat);
    }
    return mat;
  };

  const addMarkerAtMatrix = (name: string, matrix: THREE.Matrix4, isSelected: boolean) => {
    const markerHolder = new THREE.Group();
    markerHolder.name = `MARKER_${name}`;
    markerHolder.matrixAutoUpdate = false;
    markerHolder.matrix.copy(matrix);
    markerHolder.matrixWorldNeedsUpdate = true;
    markerHolder.userData = { isAcMarker: true, ignoreRaycast: true, acNodeName: name };

    const mat = getMarkerMaterial(isSelected ? 0xfef08a : getMarkerColorHex(name));
    const pillar = new THREE.Mesh(pillarGeom, mat);
    pillar.userData = { isAcMarker: true, ignoreRaycast: true };
    const arrow = new THREE.Mesh(arrowGeom, mat);
    arrow.userData = { isAcMarker: true, ignoreRaycast: true };
    markerHolder.add(pillar, arrow);

    if (isSelected) {
      const ring = new THREE.Mesh(ringGeom, mat);
      ring.userData = { isAcMarker: true, ignoreRaycast: true };
      markerHolder.add(ring);
    }

    group.add(markerHolder);
  };

  if (options.mode === 'edit') {
    // Markers for AC_* dummies inside loaded KN5 scene
    if (options.externalBuilt) {
      options.externalBuilt.group.updateMatrixWorld(true);
      for (const [name, obj] of options.externalBuilt.nodeMap.entries()) {
        if (obj.userData?.nodeClass === 1 && isAcMarkerNodeName(name)) {
          addMarkerAtMatrix(name, obj.matrixWorld, options.selectedNodeName === name);
        }
      }
    }

    // Markers for placed overlayObjects
    for (const ov of options.overlayObjects) {
      const matArr = buildDummyMatrixFromEuler(ov.position, ov.rotationDeg);
      const m4 = new THREE.Matrix4().fromArray(matArr);
      addMarkerAtMatrix(ov.name, m4, options.selectedNodeName === ov.name);
    }

    // Amber wireframe selection highlight for selected KN5 mesh
    if (options.selectedNodeName && options.externalBuilt) {
      const target = options.externalBuilt.nodeMap.get(options.selectedNodeName);
      if (target instanceof THREE.Mesh && target.geometry instanceof THREE.BufferGeometry) {
        const wireMat = new THREE.MeshBasicMaterial({
          color: 0xf59e0b,
          wireframe: true,
          transparent: true,
          opacity: 0.85,
          depthTest: false,
        });
        materials.add(wireMat);
        const wireClone = new THREE.Mesh(target.geometry, wireMat);
        wireClone.name = `SELECTION_WIRE_${options.selectedNodeName}`;
        wireClone.matrixAutoUpdate = false;
        wireClone.matrix.copy(target.matrixWorld);
        wireClone.matrixWorldNeedsUpdate = true;
        wireClone.renderOrder = 20;
        wireClone.userData = { ignoreRaycast: true, isAcMarker: true };
        group.add(wireClone);
      }
    }
  } else if (options.createPlacedObjects && options.createPlacedObjects.length > 0) {
    // Markers for explicitly placed AC objects in Create Mode
    for (const placed of options.createPlacedObjects) {
      const matArr = buildDummyMatrixFromEuler(placed.position, [
        placed.pitchDeg ?? 0,
        placed.rotationYDeg,
        placed.rollDeg ?? 0,
      ]);
      const m4 = new THREE.Matrix4().fromArray(matArr);
      addMarkerAtMatrix(placed.name, m4, options.selectedNodeName === placed.name);
    }
  }

  return {
    group,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      geometries.clear();
      materials.clear();
      group.clear();
    },
  };
}
