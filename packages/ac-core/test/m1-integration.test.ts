import { describe, expect, it } from 'vitest';
import { strToU8 } from 'fflate';
import {
  AI_SPLINE_VERSION,
  computeBoundingSphere,
  createDefaultSurfaces,
  encodeDds,
  encodePng,
  exportKn5ToGlb,
  packTrackZip,
  parseActrackProject,
  parseAiSpline,
  parseKn5,
  serializeActrackProject,
  serializeExtConfigIni,
  serializeLightingIni,
  serializeMapIni,
  serializeModelsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  unpackTrackZip,
  validateTrackBundle,
  writeAiSpline,
  writeKn5,
  type AiSpline,
  type Kn5MeshNode,
  type Kn5Scene,
  type TrackBundle,
  type TrackProject,
} from '../src/index.js';

function makeIdentity(tx = 0, ty = 0, tz = 0): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ]);
}

function makeTextureDds(r: number, g: number, b: number): Uint8Array {
  const w = 16;
  const h = 16;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return encodeDds({ width: w, height: h, data }, { format: 'DXT5', mipmaps: true });
}

function buildStripMesh(name: string, rows: number, step: number, width: number, isRenderable: boolean): Kn5MeshNode {
  const cols = 3;
  const vCount = (rows + 1) * cols;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const tangents = new Float32Array(vCount * 3);

  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      positions[idx * 3] = (c / (cols - 1) - 0.5) * width;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = r * step;
      normals[idx * 3] = 0;
      normals[idx * 3 + 1] = 1;
      normals[idx * 3 + 2] = 0;
      uvs[idx * 2] = c / (cols - 1);
      uvs[idx * 2 + 1] = r * 0.25;
      tangents[idx * 3] = 1;
      tangents[idx * 3 + 1] = 0;
      tangents[idx * 3 + 2] = 0;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const sphere = computeBoundingSphere(positions);
  return {
    nodeClass: 2,
    name,
    active: true,
    castShadows: false,
    isVisible: isRenderable,
    isTransparent: false,
    vertexCount: vCount,
    positions,
    normals,
    uvs,
    tangents,
    indices: Uint16Array.from(indices),
    materialId: 0,
    layer: 0,
    lodIn: 0,
    lodOut: 0,
    boundingSphereCenter: sphere.center,
    boundingSphereRadius: sphere.radius,
    isRenderable,
    children: [],
  };
}

describe('M1 full pipeline integration smoke test', () => {
  it('builds a complete playable TrackBundle, packs/unpacks CM .zip, passes validation with 0 issues, exports valid .glb, and round-trips .actrack', () => {
    const trackId = 'studio_smoke_circuit';
    const diffuseDds = makeTextureDds(80, 82, 85);
    const normalDds = makeTextureDds(128, 128, 255);

    const wallPos = new Float32Array([
      -6, 0, 0,
      -6, 1.2, 0,
      -6, 1.2, 45,
      -6, 0, 45,
    ]);
    const wallSphere = computeBoundingSphere(wallPos);

    const scene: Kn5Scene = {
      version: 5,
      textures: [
        { type: 1, name: 'asphalt_d.dds', data: diffuseDds },
        { type: 1, name: 'asphalt_nm.dds', data: normalDds },
      ],
      materials: [
        {
          name: 'MAT_ROAD',
          shaderName: 'ksPerPixelNM',
          blendMode: 0,
          alphaTested: false,
          depthMode: 0,
          properties: [
            { name: 'ksAmbient', valueA: 0.4, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
            { name: 'ksDiffuse', valueA: 0.45, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
            { name: 'ksSpecular', valueA: 0.15, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
            { name: 'ksSpecularEXP', valueA: 35, valueB: [0, 0], valueC: [0, 0, 0], valueD: [0, 0, 0, 0] },
          ],
          textureMappings: [
            { slotName: 'txDiffuse', txSlot: 0, textureName: 'asphalt_d.dds' },
            { slotName: 'txNormal', txSlot: 1, textureName: 'asphalt_nm.dds' },
          ],
        },
      ],
      root: {
        nodeClass: 1,
        name: 'ROOT',
        active: true,
        transform: makeIdentity(),
        children: [
          buildStripMesh('1ROAD_0', 30, 1.5, 10, false), // invisible smooth physics collider
          buildStripMesh('VIS_ROAD_0', 15, 3.0, 10, true), // visual road
          {
            nodeClass: 2,
            name: '1WALL_LEFT',
            active: true,
            castShadows: false,
            isVisible: true,
            isTransparent: false,
            vertexCount: 4,
            positions: wallPos,
            normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
            uvs: new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]),
            tangents: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
            indices: new Uint16Array([0, 1, 2, 0, 2, 3]), // single-sided!
            materialId: 0,
            layer: 0,
            lodIn: 0,
            lodOut: 0,
            boundingSphereCenter: wallSphere.center,
            boundingSphereRadius: wallSphere.radius,
            isRenderable: true,
            children: [],
          },
          { nodeClass: 1, name: 'AC_PIT_0', active: true, transform: makeIdentity(-3, 0.6, 5), children: [] },
          { nodeClass: 1, name: 'AC_PIT_1', active: true, transform: makeIdentity(-3, 0.6, 15), children: [] },
          { nodeClass: 1, name: 'AC_START_0', active: true, transform: makeIdentity(0, 0.6, 6), children: [] },
          { nodeClass: 1, name: 'AC_START_1', active: true, transform: makeIdentity(2, 0.6, 12), children: [] },
          { nodeClass: 1, name: 'AC_HOTLAP_START_0', active: true, transform: makeIdentity(0, 0.6, 2), children: [] },
          { nodeClass: 1, name: 'AC_TIME_0_L', active: true, transform: makeIdentity(-5, 0.5, 0), children: [] },
          { nodeClass: 1, name: 'AC_TIME_0_R', active: true, transform: makeIdentity(5, 0.5, 0), children: [] },
        ],
      },
    };

    const kn5Bytes = writeKn5(scene);

    const aiSpline: AiSpline = {
      version: AI_SPLINE_VERSION,
      lapTime: 45000,
      sampleCount: 31,
      idealPoints: Array.from({ length: 31 }, (_, i) => ({
        x: 0,
        y: 0,
        z: i * 1.5,
        length: i * 1.5,
        id: i,
      })),
      detailPoints: Array.from({ length: 31 }, (_, i) => ({
        speed: 45,
        gas: 1,
        brake: 0,
        obsoleteLatG: 0,
        radius: 0,
        sideLeft: 5,
        sideRight: 5,
        camber: 0,
        direction: 0,
        normal: [0, 1, 0],
        length: i * 1.5,
        forwardVector: [0, 0, 1],
        tag: 0,
        grade: 0,
      })),
    };
    const aiBytes = writeAiSpline(aiSpline);

    const mapPng = encodePng({ width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4).fill(255) });

    const bundle: TrackBundle = {
      trackId,
      files: new Map<string, Uint8Array>([
        [`${trackId}.kn5`, kn5Bytes],
        [
          'models.ini',
          strToU8(
            serializeModelsIni({
              models: [{ file: `${trackId}.kn5`, position: [0, 0, 0], rotation: [0, 0, 0] }],
              dynamicObjects: [],
            })
          ),
        ],
        ['data/surfaces.ini', strToU8(serializeSurfacesIni(createDefaultSurfaces()))],
        ['data/lighting.ini', strToU8(serializeLightingIni({ sunPitchAngle: 35, sunHeadingAngle: 45 }))],
        [
          'data/map.ini',
          strToU8(
            serializeMapIni({
              width: 128,
              height: 128,
              margin: 20,
              scaleFactor: 1,
              maxSize: 1600,
              xOffset: 64,
              zOffset: 40,
              drawingSize: 10,
            })
          ),
        ],
        ['map.png', mapPng],
        ['ai/fast_lane.ai', aiBytes],
        [
          'ui/ui_track.json',
          strToU8(
            serializeUiTrackJson({
              name: 'Studio Smoke Circuit',
              description: 'End-to-end M1 integration track',
              tags: ['circuit'],
              geotags: ['45.6', '9.2'],
              country: 'Italy',
              city: 'Monza',
              length: '45',
              width: '10',
              pitboxes: '2',
              run: 'clockwise',
            })
          ),
        ],
        [
          'extension/ext_config.ini',
          strToU8(
            serializeExtConfigIni({
              includes: ['common/conditions.ini'],
              basic: { supportsWind: true },
              grassFx: { grassMaterials: ['MAT_GRASS'], occludingMaterials: ['MAT_ROAD'] },
              rainFx: {
                puddlesMaterials: ['MAT_ROAD'],
                soakingMaterials: ['MAT_ROAD'],
                smoothMaterials: [],
                roughMaterials: [],
              },
              lights: [],
              lightSeries: [],
              materialAdjustments: [],
              shaderReplacements: [],
              modelReplacements: [],
              extraSections: [],
            })
          ),
        ],
      ]),
    };

    // Pack CM .zip -> Unpack -> Validate
    const zipBytes = packTrackZip(bundle);
    const unpacked = unpackTrackZip(zipBytes);
    expect(unpacked.trackId).toBe(trackId);

    const validation = validateTrackBundle(unpacked, { target: 'vanilla' });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);

    // Re-parse binary KN5 & AI from unpacked bundle
    const parsedKn5 = parseKn5(unpacked.files.get(`${trackId}.kn5`)!);
    expect(parsedKn5.ok).toBe(true);
    if (!parsedKn5.ok) return;

    const parsedAi = parseAiSpline(unpacked.files.get('ai/fast_lane.ai')!);
    expect(parsedAi.idealPoints).toHaveLength(31);
    expect(parsedAi.hasGrid).toBe(false);

    // Export KN5 to glTF 2.0 binary (.glb)
    const glb = exportKn5ToGlb(parsedKn5.scene);
    const glbView = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(glbView.getUint32(0, true)).toBe(0x46546c67);
    expect(glbView.getUint32(4, true)).toBe(2);
    expect(glbView.getUint32(8, true)).toBe(glb.byteLength);

    // Round-trip .actrack project file
    const project: TrackProject = {
      schemaVersion: 1,
      id: trackId,
      name: 'Studio Smoke Circuit',
      mode: 'circuit',
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
      mainSpline: {
        closed: true,
        nodes: [
          { id: 'n0', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
          { id: 'n1', x: 0, y: 0, z: 45, width: 10, bankingDeg: 0 },
        ],
        kerbRanges: [],
        wallRanges: [],
      },
      surfaces: createDefaultSurfaces(),
      uiMeta: {
        name: 'Studio Smoke Circuit',
        description: 'Smoke',
        tags: ['circuit'],
        geotags: [],
        country: 'Italy',
        city: 'Monza',
        length: '45',
        width: '10',
        pitboxes: '2',
        run: 'clockwise',
      },
      lighting: { sunPitchAngle: 35, sunHeadingAngle: 45 },
      drsZones: [],
      sections: [],
      customTextures: {
        asphalt: {
          filename: 'asphalt_d.dds',
          slot: 'road',
          mimeType: 'image/vnd-ms.dds',
          data: diffuseDds,
        },
      },
    };
    const actrackBytes = serializeActrackProject(project);
    const restoredProject = parseActrackProject(actrackBytes);
    expect(restoredProject.id).toBe(trackId);
    expect(restoredProject.customTextures?.['asphalt']?.data.byteLength).toBe(diffuseDds.byteLength);
  });
});
