import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { describe, expect, it } from 'vitest';
import {
  buildDummyMatrixFromEuler,
  compileTrackProject,
  createStarterTemplate,
  encodeDds,
  encodePng,
  type Kn5Material,
  type Kn5MeshNode,
  type Kn5Scene,
  type OverlayObject,
} from '@ac-studio/core';
import {
  VANILLA_INSPECTOR_SHADERS,
  buildExternalKn5Scene,
  buildMarkerAndSelectionOverlay,
} from '../src/inspector/kn5-scene-builder';
import {
  computeOrthonormalAcTransform,
  createPlacedAcEntries,
} from '../src/objects/ac-object-placer';
import { frameExternalSceneBounds } from '../src/viewport/camera-controller';

function makeSolidRgba(r: number, g: number, b: number, a = 255) {
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i += 1) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width: 4, height: 4, data };
}

function makeHollowRingRoadMesh(name = '1ROAD_RING', radius = 100, halfWidth = 6): Kn5MeshNode {
  const segs = 32;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const tangents: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i += 1) {
    const theta = (i / segs) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    for (const r of [radius - halfWidth, radius + halfWidth]) {
      positions.push(cos * r, 0, sin * r);
      normals.push(0, 1, 0);
      uvs.push(i / segs, r > radius ? 1 : 0);
      tangents.push(-sin, 0, cos);
    }
  }
  for (let i = 0; i < segs; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: true,
    isTransparent: false,
    vertexCount: positions.length / 3,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    tangents: new Float32Array(tangents),
    indices: new Uint16Array(indices),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: [0, 0, 0],
    boundingSphereRadius: radius + halfWidth,
    isRenderable: true,
    children: [],
  };
}

describe('M4 Three.js KN5 Scene Builder, Hollow-Ring Framing & AC Object Placer', () => {
  it('builds Three.js scene with 1-to-1 Matrix4, DDS & PNG DataTexture (flipY=false), all 10 vanilla shaders, and clean disposal', () => {
    const pngBytes = encodePng(makeSolidRgba(120, 130, 140));
    const ddsBytes = encodeDds(makeSolidRgba(90, 100, 110), { format: 'DXT5', mipmaps: true });

    const materials: Kn5Material[] = VANILLA_INSPECTOR_SHADERS.map((shaderName, idx) => ({
      name: `MAT_${shaderName}`,
      shaderName,
      blendMode: shaderName === 'ksPerPixelAB' ? 1 : 0,
      alphaTested: shaderName === 'ksPerPixelAT' || shaderName === 'ksTree',
      depthMode: 0,
      properties: [
        { name: 'ksDiffuse', valueA: 0.45, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
        { name: 'ksAmbient', valueA: 0.35, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
      ],
      textureMappings: [
        { slotName: 'txDiffuse', txSlot: 0, textureName: idx % 2 === 0 ? 'tex.dds' : 'tex.png' },
        { slotName: 'txNormal', txSlot: 1, textureName: 'tex.png' },
      ],
    }));

    const dummyMatrix = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      12.5, 3.0, -44.0, 1,
    ]);

    const scene: Kn5Scene = {
      version: 5,
      textures: [
        { type: 1, name: 'tex.dds', data: ddsBytes },
        { type: 1, name: 'tex.png', data: pngBytes },
      ],
      materials,
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        children: [
          {
            nodeClass: 1,
            name: 'AC_PIT_0',
            active: true,
            transform: dummyMatrix,
            children: [],
          },
          ...VANILLA_INSPECTOR_SHADERS.map((shaderName, idx) => ({
            ...makeHollowRingRoadMesh(`MESH_${shaderName}`, 60 + idx * 2, 3),
            materialId: idx,
          })),
        ],
      },
    };

    const built = buildExternalKn5Scene(scene, { encrypted: false });
    expect(built.isEncryptedPlaceholder).toBe(false);
    expect(built.nodeMap.has('AC_PIT_0')).toBe(true);

    // Verify 1-to-1 Matrix4 without transpose: translation at [12, 13, 14]
    const pitDummy = built.nodeMap.get('AC_PIT_0')!;
    expect(pitDummy.matrixAutoUpdate).toBe(false);
    expect(pitDummy.matrix.elements[12]).toBeCloseTo(12.5, 4);
    expect(pitDummy.matrix.elements[13]).toBeCloseTo(3.0, 4);
    expect(pitDummy.matrix.elements[14]).toBeCloseTo(-44.0, 4);

    // Verify DDS & PNG decoded textures have flipY === false and RepeatWrapping
    const firstMesh = built.nodeMap.get('MESH_ksPerPixel') as THREE.Mesh;
    const mat0 = firstMesh.material as THREE.MeshStandardMaterial;
    expect(mat0.map).toBeInstanceOf(THREE.DataTexture);
    expect(mat0.map!.flipY).toBe(false);
    expect(mat0.map!.wrapS).toBe(THREE.RepeatWrapping);
    expect(mat0.side).toBe(THREE.DoubleSide);

    // Verify marker overlay builds markers + selection wireframe cleanly
    const overlays: OverlayObject[] = [
      {
        id: 'o1',
        name: 'AC_START_0',
        kind: 'ac_object',
        acObjectType: 'AC_START',
        position: [60, 0.6, 0],
        rotationDeg: [0, 90, 0],
      },
    ];
    const markers = buildMarkerAndSelectionOverlay({
      kn5Scene: scene,
      externalBuilt: built,
      overlayObjects: overlays,
      selectedNodeName: 'MESH_ksPerPixel',
      mode: 'edit',
    });
    expect(markers.group.children.length).toBeGreaterThanOrEqual(3); // AC_PIT_0, AC_START_0, selection wire
    markers.dispose();
    expect(markers.group.children.length).toBe(0);

    built.dispose();
    expect(built.group.children.length).toBe(0);
    expect(built.nodeMap.size).toBe(0);
  });

  it('builds visible placeholder ground for encrypted KN5ENC tracks and visible fallback for physics-only scenes', () => {
    const encryptedBuilt = buildExternalKn5Scene(null, { encrypted: true });
    expect(encryptedBuilt.isEncryptedPlaceholder).toBe(true);
    expect(encryptedBuilt.roadMeshes.length).toBe(1);
    expect(encryptedBuilt.roadMeshes[0]!.name).toBe('ENCRYPTED_PLACEHOLDER_GROUND');
    encryptedBuilt.dispose();

    const physicsOnlyMesh = { ...makeHollowRingRoadMesh('1ROAD', 80, 5), isRenderable: false };
    const physicsScene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        children: [physicsOnlyMesh],
      },
    };
    const physBuilt = buildExternalKn5Scene(physicsScene, { encrypted: false });
    const mesh = physBuilt.nodeMap.get('1ROAD') as THREE.Mesh;
    expect(mesh.visible).toBe(true);
    expect((mesh.material as THREE.Material).visible).toBe(true);
    physBuilt.dispose();
  });

  it('frames hollow-ring circular road meshes so center NDC (0,0) ray hits the road directly', () => {
    const ringMesh = makeHollowRingRoadMesh('1ROAD_HOLLOW', 100, 7);
    const scene: Kn5Scene = {
      version: 5,
      textures: [],
      materials: [],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        children: [ringMesh],
      },
    };
    const built = buildExternalKn5Scene(scene, { encrypted: false });
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 5000);
    const fakeEl = document.createElement('div');
    const controls = new OrbitControls(camera, fakeEl);

    frameExternalSceneBounds(camera, controls, built.bounds, built.group);

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
    const hits = raycaster.intersectObject(built.group, true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.object.name).toBe('1ROAD_HOLLOW');

    controls.dispose();
    built.dispose();
  });

  it('computes strictly orthonormal right-handed +Y-up transforms matching buildDummyMatrixFromEuler and emits L/R gate pairs', () => {
    // Tilted road normal (banked) and inverted normal test
    const tf = computeOrthonormalAcTransform([10, 2, -5], [0.15, -0.98, 0.05], [0.7, 0.1, 0.7]);
    // Must flip negative-Y normal so up.y > 0
    expect(tf.up[1]).toBeGreaterThan(0.9);

    // Verify right-handed orthonormality: det = left . (up x fwd) = +1
    const upCrossFwd = [
      tf.up[1] * tf.forward[2] - tf.up[2] * tf.forward[1],
      tf.up[2] * tf.forward[0] - tf.up[0] * tf.forward[2],
      tf.up[0] * tf.forward[1] - tf.up[1] * tf.forward[0],
    ];
    const det =
      tf.left[0] * upCrossFwd[0]! + tf.left[1] * upCrossFwd[1]! + tf.left[2] * upCrossFwd[2]!;
    expect(det).toBeCloseTo(1, 5);

    // Round-trip through @ac-studio/core buildDummyMatrixFromEuler
    const reconstructed = buildDummyMatrixFromEuler(tf.position, tf.rotationDeg);
    for (let i = 0; i < 16; i += 1) {
      expect(reconstructed[i]).toBeCloseTo(tf.matrix[i]!, 4);
    }

    // Sequential naming for AC_PIT & AC_START
    const existing = new Set(['AC_PIT_0', 'AC_PIT_1', 'AC_START_0']);
    const pitEntries = createPlacedAcEntries(
      'AC_PIT',
      { point: [0, 0, 0], normal: [0, 1, 0], meshName: '1ROAD' },
      existing,
      [0, 0, 1],
    );
    expect(pitEntries).toHaveLength(1);
    expect(pitEntries[0]!.name).toBe('AC_PIT_2');

    // Timing gates emit BOTH _L and _R offset ±7.5m laterally
    const gateEntries = createPlacedAcEntries(
      'AC_TIME_1',
      { point: [0, 0, 0], normal: [0, 1, 0], meshName: '1ROAD' },
      existing,
      [0, 0, 1],
    );
    expect(gateEntries.map((e) => e.name)).toEqual(['AC_TIME_1_L', 'AC_TIME_1_R']);
    const span = Math.hypot(
      gateEntries[0]!.position[0] - gateEntries[1]!.position[0],
      gateEntries[0]!.position[2] - gateEntries[1]!.position[2],
    );
    expect(span).toBeCloseTo(15.0, 3);

    // Real compiled starter track scene builds cleanly in buildExternalKn5Scene
    const compiled = compileTrackProject(createStarterTemplate('alpine_hillclimb'));
    const compiledBuilt = buildExternalKn5Scene(compiled.mainScene, { encrypted: false });
    expect(compiledBuilt.roadMeshes.length).toBeGreaterThan(0);
    compiledBuilt.dispose();
  });
});
