import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Kn5MeshNode, SplineFrame } from '@ac-studio/core';
import { useStudioStore } from '../store/studioStore';
import type { ViewportExtensionHooks } from './types';
import {
  buildStudioTrackGeometry,
  disposeGroupGeometries,
  kn5MeshToBufferGeometry,
} from './geometry-bridge';
import {
  createStarterTexturePack,
  disposeStarterTexturePack,
  type StarterTexturePack,
} from './textures';
import {
  createStudioMaterialSet,
  disposeStudioMaterialSet,
  setVisualWireframe,
  type StudioMaterialSet,
} from './materials';
import {
  FlyCameraController,
  SplineFlythroughController,
  frameBoundingBox,
  frameExternalSceneBounds,
} from './camera-controller';

export interface TrackViewportProps {
  viewportHooks?: ViewportExtensionHooks;
  renderOverlays?: () => React.ReactNode;
}

interface ViewportEngine {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  orbitControls: OrbitControls;
  transformControls: TransformControls;
  gizmoHelper: THREE.Object3D;
  gizmoTarget: THREE.Object3D;
  visualGroup: THREE.Group;
  physicsGroup: THREE.Group;
  handlesGroup: THREE.Group;
  externalMountGroup: THREE.Group;
  markerMountGroup: THREE.Group;
  gridHelper: THREE.GridHelper;
  handleSphereGeometry: THREE.SphereGeometry;
  textures: StarterTexturePack;
  materials: StudioMaterialSet;
  flyController: FlyCameraController;
  flythroughController: SplineFlythroughController;
  createBounds: THREE.Box3;
  externalBounds: THREE.Box3 | null;
  isDraggingGizmo: boolean;
  wasFlythroughActive: boolean;
  renderNow: () => void;
}

function isPreferredRoadObject(obj: THREE.Object3D): boolean {
  if (obj.userData?.isRoadSurface) return true;
  return /^[1-9]?(ROAD|PIT|KERB|VIS_ROAD|ASPHALT)/i.test(obj.name);
}

function findClosestRoadSurfaceSnap(
  ray: THREE.Ray,
  targets: readonly THREE.Object3D[],
  planeY: number,
): { point: THREE.Vector3; normal: THREE.Vector3; meshName: string } | null {
  const safePlaneY = Number.isFinite(planeY) ? planeY : 0;
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -safePlaneY);
  const queryPt = new THREE.Vector3();
  const hit = ray.intersectPlane(groundPlane, queryPt);
  if (
    !hit ||
    !Number.isFinite(queryPt.x) ||
    !Number.isFinite(queryPt.y) ||
    !Number.isFinite(queryPt.z) ||
    Math.hypot(queryPt.x, queryPt.z) > 1e5
  ) {
    queryPt.set(0, safePlaneY, 0);
  }

  const preferredMeshes: THREE.Mesh[] = [];
  const allMeshes: THREE.Mesh[] = [];
  for (const root of targets) {
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh &&
        !obj.userData?.ignoreRaycast &&
        !obj.userData?.isAcMarker &&
        obj.geometry instanceof THREE.BufferGeometry
      ) {
        allMeshes.push(obj);
        if (isPreferredRoadObject(obj)) {
          preferredMeshes.push(obj);
        }
      }
    });
  }

  const scanMeshes = preferredMeshes.length > 0 ? preferredMeshes : allMeshes;
  if (scanMeshes.length === 0) {
    return {
      point: new THREE.Vector3(queryPt.x, safePlaneY, queryPt.z),
      normal: new THREE.Vector3(0, 1, 0),
      meshName: 'GROUND_PLANE',
    };
  }

  const tri = new THREE.Triangle();
  const closest = new THREE.Vector3();
  const triNormal = new THREE.Vector3();
  const bestPoint = new THREE.Vector3();
  const bestNormal = new THREE.Vector3(0, 1, 0);
  let bestMeshName = scanMeshes[0]!.name || 'road';
  let bestDistSq = Infinity;

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();

  for (const mesh of scanMeshes) {
    const geom = mesh.geometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count < 3) continue;
    const index = geom.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) continue;
    const step = Math.max(1, Math.floor(triCount / 2500));

    for (let t = 0; t < triCount; t += step) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      vA.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      tri.set(vA, vB, vC);
      tri.closestPointToPoint(queryPt, closest);
      const d2 = closest.distanceToSquared(queryPt);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestPoint.copy(closest);
        tri.getNormal(triNormal);
        if (triNormal.lengthSq() < 1e-6) {
          bestNormal.set(0, 1, 0);
        } else {
          if (triNormal.y < 0) triNormal.negate();
          bestNormal.copy(triNormal).normalize();
        }
        bestMeshName = mesh.name || 'road';
      }
    }
  }

  if (
    !Number.isFinite(bestDistSq) ||
    !Number.isFinite(bestPoint.x) ||
    !Number.isFinite(bestPoint.y) ||
    !Number.isFinite(bestPoint.z) ||
    !Number.isFinite(bestNormal.x) ||
    !Number.isFinite(bestNormal.y) ||
    !Number.isFinite(bestNormal.z)
  ) {
    return {
      point: new THREE.Vector3(queryPt.x, safePlaneY, queryPt.z),
      normal: new THREE.Vector3(0, 1, 0),
      meshName: bestMeshName,
    };
  }

  return {
    point: bestPoint,
    normal: bestNormal,
    meshName: bestMeshName,
  };
}

function applyExternalWireframe(group: THREE.Group, wireframe: boolean): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (
          m instanceof THREE.MeshStandardMaterial ||
          m instanceof THREE.MeshBasicMaterial ||
          m instanceof THREE.MeshPhongMaterial
        ) {
          m.wireframe = wireframe;
        }
      }
    }
  });
}

function setGizmoInteractive(engine: ViewportEngine, interactive: boolean): void {
  engine.gizmoHelper.visible = interactive;
  engine.transformControls.enabled = interactive;
  if (!interactive && engine.isDraggingGizmo) {
    engine.isDraggingGizmo = false;
    const store = useStudioStore.getState();
    engine.orbitControls.enabled = !store.isFlythroughActive;
    store.endDragMutation();
    const selNode = store.project.mainSpline.nodes[store.selectedNodeIndex];
    if (selNode) {
      engine.gizmoTarget.position.set(selNode.x, selNode.y + 1.2, selNode.z);
    }
  }
}

function addMeshesToGroup(
  group: THREE.Group,
  meshes: readonly Kn5MeshNode[],
  materialResolver: (mesh: Kn5MeshNode) => THREE.Material,
  renderOrder = 0,
  wireMaterial?: THREE.Material,
): void {
  for (const kn5Mesh of meshes) {
    if (kn5Mesh.vertexCount === 0 || kn5Mesh.indices.length === 0) continue;
    const geom = kn5MeshToBufferGeometry(kn5Mesh);
    const mesh = new THREE.Mesh(geom, materialResolver(kn5Mesh));
    mesh.name = kn5Mesh.name;
    mesh.renderOrder = renderOrder;
    mesh.userData = { meshName: kn5Mesh.name, materialId: kn5Mesh.materialId };
    group.add(mesh);

    if (wireMaterial) {
      const wireMesh = new THREE.Mesh(geom, wireMaterial);
      wireMesh.name = `${kn5Mesh.name}_WIRE`;
      wireMesh.renderOrder = renderOrder + 1;
      group.add(wireMesh);
    }
  }
}

function buildCenterlineObject(
  frames: readonly SplineFrame[],
  material: THREE.LineBasicMaterial,
  liftMeters = 0.35,
): THREE.Line | null {
  if (frames.length < 2) return null;
  const positions = new Float32Array(frames.length * 3);
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i];
    if (!f) continue;
    positions[i * 3] = f.position[0] + f.normal[0] * liftMeters;
    positions[i * 3 + 1] = f.position[1] + f.normal[1] * liftMeters;
    positions[i * 3 + 2] = f.position[2] + f.normal[2] * liftMeters;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return new THREE.Line(geom, material);
}

export const TrackViewport: React.FC<TrackViewportProps> = ({
  viewportHooks,
  renderOverlays,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ViewportEngine | null>(null);
  const hasInitializedRevisionEffectRef = useRef(false);
  const viewportHooksRef = useRef<ViewportExtensionHooks | undefined>(viewportHooks);
  viewportHooksRef.current = viewportHooks;

  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const projectRevision = useStudioStore((s) => s.projectRevision);
  const templateLoadVersion = useStudioStore((s) => s.templateLoadVersion);
  const selectedNodeIndex = useStudioStore((s) => s.selectedNodeIndex);
  const showPhysicsOverlay = useStudioStore((s) => s.showPhysicsOverlay);
  const showWireframe = useStudioStore((s) => s.showWireframe);
  const isFlythroughActive = useStudioStore((s) => s.isFlythroughActive);
  const cameraMode = useStudioStore((s) => s.cameraMode);
  const viewportStats = useStudioStore((s) => s.viewportStats);

  const togglePhysicsOverlay = useStudioStore((s) => s.togglePhysicsOverlay);
  const toggleWireframe = useStudioStore((s) => s.toggleWireframe);
  const setCameraMode = useStudioStore((s) => s.setCameraMode);
  const toggleFlythrough = useStudioStore((s) => s.toggleFlythrough);

  const rebuildTrackScene = useCallback((engine: ViewportEngine, reframeCamera: boolean) => {
    const state = useStudioStore.getState();
    const { project } = state;
    const built = buildStudioTrackGeometry(project, {
      physicsStepMeters: 1.5,
      visualStepMeters: 3.0,
    });

    disposeGroupGeometries(engine.visualGroup);
    disposeGroupGeometries(engine.physicsGroup);

    const visualMeshes: Kn5MeshNode[] = [
      ...built.geometry.visualRoadMeshes,
      ...built.geometry.kerbMeshes,
      ...built.geometry.sandMeshes,
      ...built.geometry.grassMeshes,
      ...built.geometry.wallMeshes,
      ...built.geometry.visualPitMeshes,
    ];

    addMeshesToGroup(
      engine.visualGroup,
      visualMeshes,
      (m) => engine.materials.visualByMaterialId[m.materialId] ?? engine.materials.visual.road,
      0,
    );

    // Populate dedicated physics collider overlay group
    addMeshesToGroup(
      engine.physicsGroup,
      built.geometry.physicsRoadMeshes,
      () => engine.materials.physicsFill.road,
      2,
      engine.materials.physicsWire.road,
    );
    addMeshesToGroup(
      engine.physicsGroup,
      built.geometry.kerbMeshes,
      () => engine.materials.physicsFill.kerb,
      3,
      engine.materials.physicsWire.kerb,
    );
    addMeshesToGroup(
      engine.physicsGroup,
      built.geometry.physicsPitMeshes,
      () => engine.materials.physicsFill.pit,
      3,
      engine.materials.physicsWire.pit,
    );
    addMeshesToGroup(
      engine.physicsGroup,
      built.geometry.wallMeshes,
      () => engine.materials.physicsFill.wall,
      3,
      engine.materials.physicsWire.wall,
    );
    addMeshesToGroup(
      engine.physicsGroup,
      built.geometry.grassMeshes,
      () => engine.materials.physicsFill.grass,
      1,
    );
    addMeshesToGroup(
      engine.physicsGroup,
      built.geometry.sandMeshes,
      () => engine.materials.physicsFill.sand,
      1,
    );

    // Rebuild spline centerlines & control node handles
    // Note: handles share engine.handleSphereGeometry, so only dispose non-shared line geometries
    const toRemove = [...engine.handlesGroup.children];
    for (const child of toRemove) {
      if (child instanceof THREE.Line && child.geometry instanceof THREE.BufferGeometry) {
        child.geometry.dispose();
      }
      engine.handlesGroup.remove(child);
    }

    const mainLine = buildCenterlineObject(
      built.mainVisualFrames,
      engine.materials.handles.centerline,
      0.35,
    );
    if (mainLine) {
      mainLine.renderOrder = 4;
      engine.handlesGroup.add(mainLine);
    }

    if (built.pitVisualFrames.length >= 2) {
      const pitLine = buildCenterlineObject(
        built.pitVisualFrames,
        engine.materials.handles.pitCenterline,
        0.4,
      );
      if (pitLine) {
        pitLine.renderOrder = 4;
        engine.handlesGroup.add(pitLine);
      }
    }

    const nodes = project.mainSpline.nodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const isSelected = i === state.selectedNodeIndex;
      const mat = isSelected
        ? engine.materials.handles.selectedNode
        : i === 0
          ? engine.materials.handles.startNode
          : engine.materials.handles.defaultNode;

      const sphere = new THREE.Mesh(engine.handleSphereGeometry, mat);
      sphere.position.set(node.x, node.y + 1.2, node.z);
      sphere.scale.setScalar(isSelected ? 1.38 : 1.0);
      sphere.name = `NODE_HANDLE_${i}`;
      sphere.renderOrder = 5;
      sphere.userData = { nodeIndex: i };
      engine.handlesGroup.add(sphere);
    }

    const hideCreate = Boolean(viewportHooksRef.current?.hideCreateTrack);
    engine.createBounds.copy(built.bounds);

    // Position reference grid cleanly beneath the lowest point of the active track
    if (!hideCreate || !engine.externalBounds) {
      engine.gridHelper.position.y = built.bounds.min.y - 1.5;
    }

    // Sync gizmo target to selected node when not actively dragging
    const selNode = nodes[state.selectedNodeIndex];
    if (selNode && !engine.isDraggingGizmo) {
      engine.gizmoTarget.position.set(selNode.x, selNode.y + 1.2, selNode.z);
    }

    if (reframeCamera) {
      if (engine.wasFlythroughActive) {
        engine.wasFlythroughActive = false;
        engine.flythroughController.stop(engine.camera, engine.orbitControls, false);
        engine.orbitControls.enabled = true;
        setGizmoInteractive(engine, !hideCreate);
      }
      if (!hideCreate) {
        frameBoundingBox(engine.camera, engine.orbitControls, built.bounds);
      }
    } else if (state.isFlythroughActive) {
      engine.flythroughController.updateSpline(project.mainSpline);
    }

    state.setViewportStats({
      trackLengthMeters: built.trackLengthMeters,
      nodeCount: nodes.length,
      physicsTriangles: built.geometry.physicsTriangles,
      visualTriangles: built.geometry.visualTriangles,
      roadChunks: built.geometry.roadChunks,
    });

    engine.renderNow();
  }, []);

  // Initialize Three.js WebGL2 engine once on mount
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      const gl = canvas.getContext('webgl2', {
        antialias: true,
        preserveDrawingBuffer: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
      if (!gl) {
        setWebglUnavailable(true);
        return;
      }

      renderer = new THREE.WebGLRenderer({
        canvas,
        context: gl,
        antialias: true,
        preserveDrawingBuffer: true,
        alpha: false,
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    const initialW = Math.max(1, container.clientWidth || 800);
    const initialH = Math.max(1, container.clientHeight || 480);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(initialW, initialH, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setClearColor(0x111827, 1);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111827);

    const camera = new THREE.PerspectiveCamera(50, initialW / initialH, 0.5, 8000);
    camera.position.set(220, 260, 280);

    // Lighting rig (fast in SwiftShader without expensive shadow maps)
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.85);
    keyLight.position.set(350, 540, 280);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.6);
    rimLight.position.set(-320, 260, -240);
    scene.add(rimLight);

    const gridHelper = new THREE.GridHelper(2800, 80, 0x2a3950, 0x182232);
    gridHelper.position.y = -1.5;
    scene.add(gridHelper);

    const initialHideCreate = Boolean(viewportHooksRef.current?.hideCreateTrack);
    const initialFlythrough = useStudioStore.getState().isFlythroughActive;

    const visualGroup = new THREE.Group();
    visualGroup.name = 'STUDIO_VISUAL_TRACK';
    visualGroup.visible = !initialHideCreate;
    scene.add(visualGroup);

    const physicsGroup = new THREE.Group();
    physicsGroup.name = 'STUDIO_PHYSICS_OVERLAY';
    physicsGroup.visible = useStudioStore.getState().showPhysicsOverlay && !initialHideCreate;
    scene.add(physicsGroup);

    const handlesGroup = new THREE.Group();
    handlesGroup.name = 'STUDIO_SPLINE_HANDLES';
    handlesGroup.visible = !initialHideCreate;
    scene.add(handlesGroup);

    const externalMountGroup = new THREE.Group();
    externalMountGroup.name = 'STUDIO_EXTERNAL_M4_GROUP';
    scene.add(externalMountGroup);

    const markerMountGroup = new THREE.Group();
    markerMountGroup.name = 'STUDIO_MARKER_M4_GROUP';
    scene.add(markerMountGroup);

    const textures = createStarterTexturePack(256);
    const materials = createStudioMaterialSet(textures);
    const handleSphereGeometry = new THREE.SphereGeometry(2.6, 16, 12);

    const orbitControls = new OrbitControls(camera, canvas);
    orbitControls.enableDamping = true;
    orbitControls.dampingFactor = 0.08;
    orbitControls.maxPolarAngle = Math.PI * 0.495;

    const gizmoTarget = new THREE.Object3D();
    gizmoTarget.name = 'STUDIO_GIZMO_TARGET';
    scene.add(gizmoTarget);

    const transformControls = new TransformControls(camera, canvas);
    transformControls.setMode('translate');
    transformControls.setSize(0.72);
    transformControls.attach(gizmoTarget);
    const initialGizmoInteractive = !initialHideCreate && !initialFlythrough;
    transformControls.enabled = initialGizmoInteractive;
    // Three.js r169+: TransformControls is no longer an Object3D; add getHelper() to scene!
    const gizmoHelper = transformControls.getHelper();
    gizmoHelper.visible = initialGizmoInteractive;
    scene.add(gizmoHelper);

    const flyController = new FlyCameraController();
    flyController.attach();

    const flythroughController = new SplineFlythroughController();

    let needsRender = false;
    const activeRenderer = renderer;
    const renderNow = () => {
      needsRender = false;
      activeRenderer.render(scene, camera);
    };

    const onControlsChange = () => {
      needsRender = true;
    };
    orbitControls.addEventListener('change', onControlsChange);
    transformControls.addEventListener('change', onControlsChange);

    const engine: ViewportEngine = {
      renderer: activeRenderer,
      scene,
      camera,
      orbitControls,
      transformControls,
      gizmoHelper,
      gizmoTarget,
      visualGroup,
      physicsGroup,
      handlesGroup,
      externalMountGroup,
      markerMountGroup,
      gridHelper,
      handleSphereGeometry,
      textures,
      materials,
      flyController,
      flythroughController,
      createBounds: new THREE.Box3(),
      externalBounds: null,
      isDraggingGizmo: false,
      wasFlythroughActive: false,
      renderNow,
    };
    engineRef.current = engine;

    const onDraggingChanged = (event: { value: unknown }) => {
      const dragging = Boolean(event.value);
      engine.isDraggingGizmo = dragging;
      const store = useStudioStore.getState();
      orbitControls.enabled = !dragging && !store.isFlythroughActive;
      needsRender = true;
      if (dragging) {
        store.beginDragMutation();
      } else {
        store.endDragMutation();
        // Snap gizmo target back to clamped node coordinates on drag end
        const latest = useStudioStore.getState();
        const selNode = latest.project.mainSpline.nodes[latest.selectedNodeIndex];
        if (selNode) {
          gizmoTarget.position.set(selNode.x, selNode.y + 1.2, selNode.z);
        }
      }
    };

    const onObjectChange = () => {
      needsRender = true;
      if (!engine.isDraggingGizmo) return;
      const store = useStudioStore.getState();
      store.updateNodeDuringDrag(store.selectedNodeIndex, {
        x: Number(gizmoTarget.position.x.toFixed(2)),
        y: Number((gizmoTarget.position.y - 1.2).toFixed(2)),
        z: Number(gizmoTarget.position.z.toFixed(2)),
      });
    };

    transformControls.addEventListener('dragging-changed', onDraggingChanged);
    transformControls.addEventListener('objectChange', onObjectChange);

    // Click picking for spline node handles & M4 road-surface raycast snapping
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0 || !pointerDownPos) return;
      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      pointerDownPos = null;

      if (Math.hypot(dx, dy) > 5 || engine.isDraggingGizmo) {
        return;
      }

      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      const hooks = viewportHooksRef.current;

      // 1. Check spline node handles first when create track is visible and not placing AC objects
      if (!hooks?.hideCreateTrack && !hooks?.isPlacementActive) {
        const handleHits = raycaster.intersectObjects(handlesGroup.children, false);
        for (const hit of handleHits) {
          const idx = hit.object.userData?.nodeIndex;
          if (typeof idx === 'number') {
            useStudioStore.getState().selectNode(idx);
            return;
          }
        }
      }

      // 2. M4 road surface raycast & scene object picking hooks
      if (hooks?.onRoadSurfaceClick || hooks?.onSceneObjectClick) {
        const targets: THREE.Object3D[] = [];
        if (hooks.externalSceneGroup) {
          targets.push(hooks.externalSceneGroup);
        }
        if (!hooks.hideCreateTrack) {
          targets.push(visualGroup);
        }
        const rawHits = raycaster.intersectObjects(targets, true);
        const validHits = rawHits.filter(
          (h) => !h.object.userData?.ignoreRaycast && !h.object.userData?.isAcMarker,
        );
        const chosenHit = hooks.isPlacementActive
          ? (validHits.find((h) => isPreferredRoadObject(h.object)) ?? validHits[0])
          : validHits[0];

        if (chosenHit) {
          const meshName = chosenHit.object.name || 'unnamed';
          if (hooks.onSceneObjectClick) {
            hooks.onSceneObjectClick(meshName);
          }
          if (hooks.onRoadSurfaceClick) {
            const worldNormal = chosenHit.face
              ? chosenHit.face.normal
                  .clone()
                  .applyNormalMatrix(
                    new THREE.Matrix3().getNormalMatrix(chosenHit.object.matrixWorld),
                  )
                  .normalize()
              : new THREE.Vector3(0, 1, 0);
            if (worldNormal.y < 0) {
              worldNormal.negate();
            }
            hooks.onRoadSurfaceClick({
              point: [chosenHit.point.x, chosenHit.point.y, chosenHit.point.z],
              normal: [worldNormal.x, worldNormal.y, worldNormal.z],
              meshName,
            });
          }
        } else if (hooks.isPlacementActive && hooks.onRoadSurfaceClick) {
          // Hollow-ring / encrypted ground-plane snap fallback so road placement always succeeds
          const planeY = engine.externalBounds
            ? engine.externalBounds.min.y
            : !engine.createBounds.isEmpty()
              ? engine.createBounds.min.y
              : 0;
          const snapped = findClosestRoadSurfaceSnap(raycaster.ray, targets, planeY);
          if (snapped) {
            hooks.onRoadSurfaceClick({
              point: [snapped.point.x, snapped.point.y, snapped.point.z],
              normal: [snapped.normal.x, snapped.normal.y, snapped.normal.z],
              meshName: snapped.meshName,
            });
          }
        }
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);

    // Initial synchronous track build + camera framing + immediate render
    rebuildTrackScene(engine, true);

    // ResizeObserver for crisp DPR-aware rendering without blank frames
    const handleResize = () => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      activeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      activeRenderer.setSize(w, h, false);
      renderNow();
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(container);

    // Animation loop: full-rate when animating/interacting, zero idle GPU burn
    let rafId = 0;
    let lastTime = performance.now();

    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const dtSec = (now - lastTime) / 1000;
      lastTime = now;

      const store = useStudioStore.getState();
      if (store.isFlythroughActive) {
        if (flythroughController.step(camera, dtSec)) {
          needsRender = true;
        }
      } else {
        if (store.cameraMode === 'fly' && flyController.update(camera, orbitControls, dtSec)) {
          needsRender = true;
        }
        if (orbitControls.update()) {
          needsRender = true;
        }
      }

      if (needsRender) {
        renderNow();
      }
    };
    rafId = window.requestAnimationFrame(animate);

    return () => {
      if (engine.isDraggingGizmo) {
        engine.isDraggingGizmo = false;
        useStudioStore.getState().endDragMutation();
      }
      hasInitializedRevisionEffectRef.current = false;
      window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      orbitControls.removeEventListener('change', onControlsChange);
      transformControls.removeEventListener('change', onControlsChange);
      transformControls.removeEventListener('dragging-changed', onDraggingChanged);
      transformControls.removeEventListener('objectChange', onObjectChange);
      flyController.detach();

      transformControls.detach();
      transformControls.dispose();
      scene.remove(gizmoHelper);
      orbitControls.dispose();

      disposeGroupGeometries(visualGroup);
      disposeGroupGeometries(physicsGroup);
      for (const child of [...handlesGroup.children]) {
        if (child instanceof THREE.Line && child.geometry instanceof THREE.BufferGeometry) {
          child.geometry.dispose();
        }
      }
      handlesGroup.clear();
      externalMountGroup.clear();
      markerMountGroup.clear();

      handleSphereGeometry.dispose();
      gridHelper.geometry.dispose();
      if (Array.isArray(gridHelper.material)) {
        gridHelper.material.forEach((m) => m.dispose());
      } else {
        gridHelper.material.dispose();
      }

      disposeStudioMaterialSet(materials);
      disposeStarterTexturePack(textures);
      activeRenderer.dispose();
      engineRef.current = null;
    };
  }, [rebuildTrackScene]);

  // Rebuild track geometry on project edits (skip redundant initial mount pass)
  const prevTemplateLoadRef = useRef(templateLoadVersion);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!hasInitializedRevisionEffectRef.current) {
      hasInitializedRevisionEffectRef.current = true;
      prevTemplateLoadRef.current = templateLoadVersion;
      return;
    }
    const shouldReframe = prevTemplateLoadRef.current !== templateLoadVersion;
    prevTemplateLoadRef.current = templateLoadVersion;
    rebuildTrackScene(engine, shouldReframe);
  }, [projectRevision, templateLoadVersion, rebuildTrackScene]);

  // Update node handle highlights & gizmo attachment on selection changes
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nodes = useStudioStore.getState().project.mainSpline.nodes;
    for (const child of engine.handlesGroup.children) {
      if (child instanceof THREE.Mesh && typeof child.userData?.nodeIndex === 'number') {
        const idx = child.userData.nodeIndex as number;
        const isSelected = idx === selectedNodeIndex;
        child.material = isSelected
          ? engine.materials.handles.selectedNode
          : idx === 0
            ? engine.materials.handles.startNode
            : engine.materials.handles.defaultNode;
        child.scale.setScalar(isSelected ? 1.38 : 1.0);
      }
    }
    const selNode = nodes[selectedNodeIndex];
    if (selNode && !engine.isDraggingGizmo) {
      engine.gizmoTarget.position.set(selNode.x, selNode.y + 1.2, selNode.z);
    }
    engine.renderNow();
  }, [selectedNodeIndex]);

  // Sync physics overlay visibility (strictly gated by !hideCreateTrack for M4)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const hideCreate = Boolean(viewportHooks?.hideCreateTrack);
    engine.physicsGroup.visible = showPhysicsOverlay && !hideCreate;
    engine.renderNow();
  }, [showPhysicsOverlay, viewportHooks?.hideCreateTrack]);

  // Sync wireframe mode
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setVisualWireframe(engine.materials, showWireframe);
    applyExternalWireframe(engine.externalMountGroup, showWireframe);
    engine.renderNow();
  }, [showWireframe]);

  // Sync Spline Fly-Through Preview lifecycle (supports both Create spline and Edit-Mode fast_lane.ai)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const hideCreate = Boolean(viewportHooks?.hideCreateTrack);
    const activeSpline =
      hideCreate && viewportHooks?.externalFlythroughSpline
        ? viewportHooks.externalFlythroughSpline
        : useStudioStore.getState().project.mainSpline;

    if (isFlythroughActive && !engine.wasFlythroughActive) {
      engine.wasFlythroughActive = true;
      engine.orbitControls.enabled = false;
      setGizmoInteractive(engine, false);
      engine.flythroughController.start(
        activeSpline,
        engine.camera,
        engine.orbitControls,
      );
      engine.renderNow();
    } else if (isFlythroughActive && engine.wasFlythroughActive && hideCreate && viewportHooks?.externalFlythroughSpline) {
      engine.flythroughController.updateSpline(viewportHooks.externalFlythroughSpline);
      engine.renderNow();
    } else if (!isFlythroughActive && engine.wasFlythroughActive) {
      engine.wasFlythroughActive = false;
      engine.flythroughController.stop(engine.camera, engine.orbitControls, true);
      engine.orbitControls.enabled = true;
      setGizmoInteractive(engine, !hideCreate);
      engine.renderNow();
    }
  }, [isFlythroughActive, viewportHooks?.hideCreateTrack, viewportHooks?.externalFlythroughSpline]);

  // Sync M4 create-track visibility & gizmo pointer interactivity
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const hideCreate = Boolean(viewportHooks?.hideCreateTrack);
    engine.visualGroup.visible = !hideCreate;
    engine.physicsGroup.visible = useStudioStore.getState().showPhysicsOverlay && !hideCreate;
    engine.handlesGroup.visible = !hideCreate;
    setGizmoInteractive(engine, !hideCreate && !isFlythroughActive);
    engine.renderNow();
  }, [viewportHooks?.hideCreateTrack, isFlythroughActive]);

  // Sync M4 external scene group mount & bounding-box framing
  const prevHideCreateRef = useRef(Boolean(viewportHooks?.hideCreateTrack));
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const hideCreate = Boolean(viewportHooks?.hideCreateTrack);
    const prevHideCreate = prevHideCreateRef.current;
    prevHideCreateRef.current = hideCreate;
    const externalGroup = viewportHooks?.externalSceneGroup ?? null;

    engine.externalMountGroup.clear();
    if (externalGroup) {
      engine.externalMountGroup.add(externalGroup);
      applyExternalWireframe(engine.externalMountGroup, useStudioStore.getState().showWireframe);
      externalGroup.updateMatrixWorld(true);
      const extBox = new THREE.Box3().setFromObject(externalGroup);
      engine.externalBounds = extBox.isEmpty() ? null : extBox;
    } else {
      engine.externalBounds = null;
    }

    if (hideCreate && engine.externalBounds) {
      if (engine.wasFlythroughActive || useStudioStore.getState().isFlythroughActive) {
        engine.wasFlythroughActive = false;
        engine.flythroughController.stop(engine.camera, engine.orbitControls, false);
        engine.orbitControls.enabled = true;
        setGizmoInteractive(engine, false);
        if (useStudioStore.getState().isFlythroughActive) {
          useStudioStore.getState().setFlythroughActive(false);
        }
      }
      engine.gridHelper.position.y = engine.externalBounds.min.y - 1.5;
      frameExternalSceneBounds(
        engine.camera,
        engine.orbitControls,
        engine.externalBounds,
        externalGroup,
      );
    } else if (!hideCreate && !engine.createBounds.isEmpty()) {
      engine.gridHelper.position.y = engine.createBounds.min.y - 1.5;
      if (prevHideCreate) {
        frameBoundingBox(engine.camera, engine.orbitControls, engine.createBounds);
      }
    }
    engine.renderNow();
  }, [viewportHooks?.externalSceneGroup, viewportHooks?.hideCreateTrack]);

  // Sync M4 marker/selection overlay & in-place repaint version (never re-frames camera)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const markerGroup = viewportHooks?.markerOverlayGroup ?? null;
    engine.markerMountGroup.clear();
    if (markerGroup) {
      engine.markerMountGroup.add(markerGroup);
    }
    engine.renderNow();
  }, [viewportHooks?.markerOverlayGroup, viewportHooks?.externalRenderVersion]);

  const handleResetView = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const hideCreate = Boolean(viewportHooksRef.current?.hideCreateTrack);
    if (engine.wasFlythroughActive || useStudioStore.getState().isFlythroughActive) {
      engine.wasFlythroughActive = false;
      engine.flythroughController.stop(engine.camera, engine.orbitControls, false);
      engine.orbitControls.enabled = true;
      setGizmoInteractive(engine, !hideCreate);
      if (useStudioStore.getState().isFlythroughActive) {
        useStudioStore.getState().setFlythroughActive(false);
      }
    }
    const targetBounds =
      hideCreate && engine.externalBounds ? engine.externalBounds : engine.createBounds;
    if (!targetBounds.isEmpty()) {
      if (hideCreate && viewportHooksRef.current?.externalSceneGroup) {
        frameExternalSceneBounds(
          engine.camera,
          engine.orbitControls,
          targetBounds,
          viewportHooksRef.current.externalSceneGroup,
        );
      } else {
        frameBoundingBox(engine.camera, engine.orbitControls, targetBounds);
      }
    }
    engine.renderNow();
  }, []);

  return (
    <div ref={containerRef} className="viewport-pane">
      <canvas
        ref={canvasRef}
        data-testid="viewport-canvas"
        className="viewport-canvas"
        aria-label="3D Track Viewport"
      />

      {webglUnavailable && (
        <div className="viewport-fallback" role="status">
          <strong>WebGL2 Context Unavailable</strong>
          <span>3D rendering is inactive in this environment; 2D plan and editors remain active.</span>
        </div>
      )}

      <div className="viewport-hud-top">
        <div className="viewport-hud-cluster" role="toolbar" aria-label="Viewport Controls">
          <button
            type="button"
            className="studio-btn studio-btn--compact"
            aria-pressed={cameraMode === 'orbit' ? 'true' : 'false'}
            data-active={cameraMode === 'orbit' ? 'true' : 'false'}
            onClick={() => setCameraMode('orbit')}
          >
            Orbit
          </button>
          <button
            type="button"
            className="studio-btn studio-btn--compact"
            aria-pressed={cameraMode === 'fly' ? 'true' : 'false'}
            data-active={cameraMode === 'fly' ? 'true' : 'false'}
            onClick={() => setCameraMode('fly')}
            title="WASD + Q/E free-fly camera (Shift for boost)"
          >
            Fly (WASD)
          </button>
          <button
            type="button"
            data-testid="btn-flythrough-preview"
            className="studio-btn studio-btn--compact studio-btn--amber"
            aria-pressed={isFlythroughActive ? 'true' : 'false'}
            data-active={isFlythroughActive ? 'true' : 'false'}
            onClick={toggleFlythrough}
          >
            {isFlythroughActive ? 'Stop Fly-Through' : 'Fly-Through'}
          </button>
          <button
            type="button"
            className="studio-btn studio-btn--compact"
            onClick={handleResetView}
          >
            Reset View
          </button>
        </div>

        <div className="viewport-hud-cluster" role="toolbar" aria-label="Render Overlays">
          <button
            type="button"
            data-testid="toggle-physics-overlay"
            className="studio-btn studio-btn--compact"
            aria-pressed={showPhysicsOverlay ? 'true' : 'false'}
            data-active={showPhysicsOverlay ? 'true' : 'false'}
            onClick={togglePhysicsOverlay}
          >
            Physics Overlay
          </button>
          <button
            type="button"
            className="studio-btn studio-btn--compact"
            aria-pressed={showWireframe ? 'true' : 'false'}
            data-active={showWireframe ? 'true' : 'false'}
            onClick={toggleWireframe}
          >
            Wireframe
          </button>
        </div>
      </div>

      <div className="viewport-hud-bottom" aria-label="Track Telemetry">
        <span className="viewport-telemetry-item">
          Len <strong>{Math.round(viewportStats.trackLengthMeters)} m</strong>
        </span>
        <span className="viewport-telemetry-item">
          Nodes <strong>{viewportStats.nodeCount}</strong>
        </span>
        <span className="viewport-telemetry-item">
          Phys <strong>{viewportStats.physicsTriangles.toLocaleString()} tris</strong>
        </span>
        <span className="viewport-telemetry-item">
          Vis <strong>{viewportStats.visualTriangles.toLocaleString()} tris</strong>
        </span>
        <span className="viewport-telemetry-item">
          Chunks <strong>{viewportStats.roadChunks}</strong>
        </span>
      </div>

      {showPhysicsOverlay && !viewportHooks?.hideCreateTrack && (
        <div className="viewport-physics-legend" aria-label="Physics Collider Legend">
          <span className="legend-swatch">
            <span className="legend-dot" style={{ background: '#06b6d4' }} /> 1ROAD
          </span>
          <span className="legend-swatch">
            <span className="legend-dot" style={{ background: '#f59e0b' }} /> 1KERB
          </span>
          <span className="legend-swatch">
            <span className="legend-dot" style={{ background: '#d946ef' }} /> 1PIT
          </span>
          <span className="legend-swatch">
            <span className="legend-dot" style={{ background: '#ef4444' }} /> 1WALL
          </span>
          <span className="legend-swatch">
            <span className="legend-dot" style={{ background: '#10b981' }} /> 1GRASS
          </span>
          <span className="legend-swatch">
            <span className="legend-dot" style={{ background: '#eab308' }} /> 1SAND
          </span>
        </div>
      )}

      {renderOverlays?.()}
    </div>
  );
};
