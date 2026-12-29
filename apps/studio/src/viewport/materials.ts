import * as THREE from 'three';
import type { StarterTextureSlot } from '@ac-studio/core';
import type { StarterTexturePack } from './textures';

export interface StudioMaterialSet {
  visual: Record<StarterTextureSlot, THREE.MeshStandardMaterial>;
  visualByMaterialId: Record<number, THREE.MeshStandardMaterial>;
  physicsFill: {
    road: THREE.MeshBasicMaterial;
    kerb: THREE.MeshBasicMaterial;
    pit: THREE.MeshBasicMaterial;
    wall: THREE.MeshBasicMaterial;
    grass: THREE.MeshBasicMaterial;
    sand: THREE.MeshBasicMaterial;
  };
  physicsWire: {
    road: THREE.MeshBasicMaterial;
    kerb: THREE.MeshBasicMaterial;
    pit: THREE.MeshBasicMaterial;
    wall: THREE.MeshBasicMaterial;
  };
  handles: {
    defaultNode: THREE.MeshStandardMaterial;
    startNode: THREE.MeshStandardMaterial;
    selectedNode: THREE.MeshStandardMaterial;
    centerline: THREE.LineBasicMaterial;
    pitCenterline: THREE.LineBasicMaterial;
  };
}

function makePhysicsFillMaterial(color: number, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
}

function makePhysicsWireMaterial(color: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    wireframe: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
}

/**
 * Creates AC ksPerPixelNM visual material approximations plus high-contrast
 * color-coded Physics Collider Overlay materials for 1ROAD/1KERB/1PIT/1WALL/1GRASS/1SAND.
 */
export function createStudioMaterialSet(textures: StarterTexturePack): StudioMaterialSet {
  const road = new THREE.MeshStandardMaterial({
    name: 'MAT_ROAD',
    map: textures.road.diffuse,
    normalMap: textures.road.normal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughness: 0.78,
    metalness: 0.05,
    side: THREE.FrontSide,
  });

  const kerb = new THREE.MeshStandardMaterial({
    name: 'MAT_KERB',
    map: textures.kerb.diffuse,
    normalMap: textures.kerb.normal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughness: 0.65,
    metalness: 0.04,
    side: THREE.FrontSide,
  });

  const grass = new THREE.MeshStandardMaterial({
    name: 'MAT_GRASS',
    map: textures.grass.diffuse,
    normalMap: textures.grass.normal,
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.FrontSide,
  });

  const sand = new THREE.MeshStandardMaterial({
    name: 'MAT_SAND',
    map: textures.sand.diffuse,
    normalMap: textures.sand.normal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughness: 0.9,
    metalness: 0.0,
    side: THREE.FrontSide,
  });

  const pit = new THREE.MeshStandardMaterial({
    name: 'MAT_PIT',
    map: textures.pit.diffuse,
    normalMap: textures.pit.normal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.76,
    metalness: 0.05,
    side: THREE.FrontSide,
  });

  const wall = new THREE.MeshStandardMaterial({
    name: 'MAT_WALL',
    map: textures.wall.diffuse,
    normalMap: textures.wall.normal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.72,
    metalness: 0.08,
    side: THREE.FrontSide,
  });

  return {
    visual: { road, kerb, grass, sand, pit, wall },
    visualByMaterialId: {
      0: road,
      1: kerb,
      2: grass,
      3: sand,
      4: pit,
      5: wall,
    },
    physicsFill: {
      road: makePhysicsFillMaterial(0x06b6d4, 0.55),
      kerb: makePhysicsFillMaterial(0xf59e0b, 0.72),
      pit: makePhysicsFillMaterial(0xd946ef, 0.64),
      wall: makePhysicsFillMaterial(0xef4444, 0.72),
      grass: makePhysicsFillMaterial(0x10b981, 0.32),
      sand: makePhysicsFillMaterial(0xeab308, 0.38),
    },
    physicsWire: {
      road: makePhysicsWireMaterial(0x67e8f9),
      kerb: makePhysicsWireMaterial(0xfde68a),
      pit: makePhysicsWireMaterial(0xf5d0fe),
      wall: makePhysicsWireMaterial(0xfca5a5),
    },
    handles: {
      defaultNode: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0369a1,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        metalness: 0.15,
      }),
      startNode: new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x047857,
        emissiveIntensity: 0.55,
        roughness: 0.35,
        metalness: 0.15,
      }),
      selectedNode: new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xb45309,
        emissiveIntensity: 0.65,
        roughness: 0.28,
        metalness: 0.2,
      }),
      centerline: new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.85,
      }),
      pitCenterline: new THREE.LineBasicMaterial({
        color: 0xc084fc,
        transparent: true,
        opacity: 0.9,
      }),
    },
  };
}

export function setVisualWireframe(materials: StudioMaterialSet, wireframe: boolean): void {
  Object.values(materials.visual).forEach((mat) => {
    mat.wireframe = wireframe;
    mat.needsUpdate = true;
  });
}

export function disposeStudioMaterialSet(materials: StudioMaterialSet): void {
  Object.values(materials.visual).forEach((m) => m.dispose());
  Object.values(materials.physicsFill).forEach((m) => m.dispose());
  Object.values(materials.physicsWire).forEach((m) => m.dispose());
  Object.values(materials.handles).forEach((m) => m.dispose());
}
