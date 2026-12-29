import { describe, expect, it } from 'vitest';
import {
  appendOverlayModel,
  createDefaultSurfaces,
  mapPixelToWorld,
  parseAiHintsIni,
  parseAudioSourcesIni,
  parseCameraFacingIni,
  parseCamerasIni,
  parseCrewIni,
  parseDrsZonesIni,
  parseExtConfigIni,
  parseGrooveIni,
  parseIni,
  parseLightingIni,
  parseMapIni,
  parseModelsIni,
  parseOverlaysIni,
  parseSectionsIni,
  parseStartingLightsIni,
  parseSurfacesIni,
  parseUiTrackJson,
  serializeAiHintsIni,
  serializeAudioSourcesIni,
  serializeCameraFacingIni,
  serializeCamerasIni,
  serializeCrewIni,
  serializeDrsZonesIni,
  serializeExtConfigIni,
  serializeGrooveIni,
  serializeIni,
  serializeLightingIni,
  serializeMapIni,
  serializeModelsIni,
  serializeOverlaysIni,
  serializeSectionsIni,
  serializeStartingLightsIni,
  serializeSurfacesIni,
  serializeUiTrackJson,
  worldToMapPixel,
} from '../src/index.js';

describe('Lenient AC/CSP INI engine & all 15 (+1) config codecs', () => {
  it('handles BOM, CRLF, ; and // comments, URLs, = in values, duplicate sections, and duplicate keys', () => {
    const raw =
      '\uFEFF; Leading comment\r\n' +
      '[LIGHT_SERIES_...]\r\n' +
      'URL=https://example.com/a=1&b=2 // trailing comment\r\n' +
      'HIDE=MESH_A ; inline semicolon comment\r\n' +
      'HIDE=MESH_B\r\n' +
      '\r\n' +
      '[LIGHT_SERIES_...]\r\n' +
      'MATERIALS=MAT_LAMP\r\n';

    const doc = parseIni(raw);
    expect(doc.sections).toHaveLength(2);
    expect(doc.sections[0]!.name).toBe('LIGHT_SERIES_...');
    expect(doc.sections[1]!.name).toBe('LIGHT_SERIES_...');
    expect(doc.sections[0]!.entries[0]!.value).toBe('https://example.com/a=1&b=2');
    expect(doc.sections[0]!.entries[1]!.value).toBe('MESH_A');
    expect(doc.sections[0]!.entries[2]!.value).toBe('MESH_B');

    const reparsed = parseIni(serializeIni(doc));
    expect(reparsed).toEqual(doc);
  });

  it('round-trips models.ini and supports appendOverlayModel', () => {
    const cfg = parseModelsIni(`
      [MODEL_0]
      FILE=my_track.kn5
      POSITION=0,0,0
      ROTATION=0,0,0

      [DYNAMIC_OBJECT_0]
      PROBABILITY=1
      MULT=1,1
      FILE=balloon.kn5
      POS_MODE=RANDOM
      RND_POS_CENTER=0,100,0
      RND_POS_RANGE=200,20,200
    `);
    expect(cfg.models).toHaveLength(1);
    expect(cfg.dynamicObjects).toHaveLength(1);

    const withOverlay = appendOverlayModel(cfg, {
      file: 'overlay.kn5',
      position: [1, 2, 3],
      rotation: [0, 90, 0],
    });
    expect(withOverlay.models).toHaveLength(2);
    // Updating same file case-insensitively replaces in place
    const updated = appendOverlayModel(withOverlay, {
      file: 'OVERLAY.KN5',
      position: [4, 5, 6],
      rotation: [0, 0, 0],
    });
    expect(updated.models).toHaveLength(2);
    expect(updated.models[1]!.position).toEqual([4, 5, 6]);

    const reparsed = parseModelsIni(serializeModelsIni(updated));
    expect(reparsed.models[1]!.position).toEqual([4, 5, 6]);
    expect(reparsed.dynamicObjects[0]!.file).toBe('balloon.kn5');
  });

  it('round-trips surfaces.ini preserving overlap order and CSP WAV_PITCH strings', () => {
    const defaults = createDefaultSurfaces();
    const roadIdx = defaults.findIndex((s) => s.key === 'ROAD');
    const pitIdx = defaults.findIndex((s) => s.key === 'PIT');
    expect(pitIdx).toBeGreaterThan(roadIdx);

    const modified = [...defaults];
    modified[0] = { ...modified[0]!, wavPitch: 'extended-0', extSurfaceType: 'ASPHALT' };
    const text = serializeSurfacesIni(modified);
    const reparsed = parseSurfacesIni(text);
    expect(reparsed).toHaveLength(defaults.length);
    expect(reparsed[0]!.wavPitch).toBe('extended-0');
    expect(reparsed[0]!.extSurfaceType).toBe('ASPHALT');
    expect(reparsed[2]!.isValidTrack).toBe(false);
    expect(reparsed[2]!.blackFlagTime).toBe(5);
  });

  it('round-trips map.ini and projects world <-> map pixels accurately', () => {
    const cfg = {
      width: 1024,
      height: 768,
      margin: 20,
      scaleFactor: 1.25,
      maxSize: 1600,
      xOffset: 420.5,
      zOffset: 310.2,
      drawingSize: 10,
    };
    const reparsed = parseMapIni(serializeMapIni(cfg));
    expect(reparsed).toEqual(cfg);

    const px = worldToMapPixel(100, -50, cfg);
    const world = mapPixelToWorld(px.px, px.py, cfg);
    expect(world.x).toBeCloseTo(100, 5);
    expect(world.z).toBeCloseTo(-50, 5);
  });

  it('parses lenient ui_track.json with BOM, raw newlines, trailing commas, and normalizes pitboxes', () => {
    const messy =
      '\uFEFF{\n' +
      '  "name": "Club Track",\n' +
      '  "description": "Line 1\nLine 2",\n' +
      '  "tags": ["circuit",],\n' +
      '  "geotags": ["45.6", "9.2"],\n' +
      '  "country": "Italy",\n' +
      '  "city": "Monza",\n' +
      '  "length": 2450,\n' +
      '  "width": 12,\n' +
      '  "pitboxes": 16,\n' +
      '  "run": "clockwise",\n' +
      '}\n';

    const parsed = parseUiTrackJson(messy);
    expect(parsed.name).toBe('Club Track');
    expect(parsed.description).toBe('Line 1\nLine 2');
    expect(parsed.pitboxes).toBe('16');
    expect(parsed.length).toBe('2450');

    const strictText = serializeUiTrackJson(parsed);
    const strictJson = JSON.parse(strictText) as Record<string, unknown>;
    expect(strictJson['pitboxes']).toBe('16');
  });

  it('round-trips lighting, cameras (auto CAMERA_COUNT), drs_zones (wrap-around), sections, ai_hints', () => {
    // lighting.ini
    const light = { sunPitchAngle: 35, sunHeadingAngle: 45 };
    expect(parseLightingIni(serializeLightingIni(light))).toEqual(light);

    // cameras.ini
    const cams = parseCamerasIni(`
      [HEADER]
      VERSION=3
      CAMERA_COUNT=999
      SET_NAME=TV 1

      [CAMERA_0]
      NAME=Turn1
      POSITION=12.5,8,-40
      FORWARD=0.2,-0.1,0.97
      UP=0,1,0
      IN_POINT=0
      OUT_POINT=0.5
      IS_FIXED=1
    `);
    const camIni = serializeCamerasIni(cams);
    expect(camIni).toContain('CAMERA_COUNT=1');
    const camsRound = parseCamerasIni(camIni);
    expect(camsRound.cameras[0]!.isFixed).toBe(true);
    expect(camsRound.cameras[0]!.position).toEqual([12.5, 8, -40]);

    // drs_zones.ini with wrap-around START > END
    const drs = [{ detection: 0.82, start: 0.9275, end: 0.064 }];
    expect(parseDrsZonesIni(serializeDrsZonesIni(drs))).toEqual(drs);

    // sections.ini
    const secs = [
      { in: 0, out: 0.25, text: 'Main Straight' },
      { in: 0.25, out: 0.5, text: 'Hairpin' },
    ];
    expect(parseSectionsIni(serializeSectionsIni(secs))).toEqual(secs);

    // ai_hints.ini
    const hints = {
      hints: [{ start: 0.2, end: 0.26, value: 0.9 }],
      brakeHints: [{ start: 0.18, end: 0.22, value: 1.05 }],
      dangerHints: [{ start: 0.4, end: 0.45, left: 0.5, right: 0 }],
      maxSpeedHints: [{ start: 0.6, end: 0.65, value: 180 }],
    };
    expect(parseAiHintsIni(serializeAiHintsIni(hints))).toEqual(hints);
  });

  it('round-trips overlays, groove, crew, audio_sources, startinglights, camera_facing, and CSP ext_config', () => {
    // overlays.ini
    const overlays = {
      header: { VERSION: '1' },
      checkpoints: [
        { worldPosition: [120.5, 1.2, -45] as [number, number, number], normalizedPosition: 0.25, time: 22000 },
      ],
    };
    expect(parseOverlaysIni(serializeOverlaysIni(overlays))).toEqual(overlays);

    // groove.ini
    const grooves = [{ name: 'GROOVE_01', min: 0.15, max: 0.85, mult: 1 }];
    expect(parseGrooveIni(serializeGrooveIni(grooves))).toEqual(grooves);

    // crew.ini
    const crew = { side: -1 as const, sectionName: 'HEADER' };
    expect(parseCrewIni(serializeCrewIni(crew))).toEqual(crew);

    // audio_sources.ini
    const audio = [
      { name: 'AC_AUDIO_0', filename: 'content/sfx/crowd.wav', volume: 0.6, volumeScale: 1 },
    ];
    expect(parseAudioSourcesIni(serializeAudioSourcesIni(audio))).toEqual(audio);

    // startinglights.ini
    const lights = {
      emissive: [10, 0, 0] as [number, number, number],
      intensity: 1,
      diffuse: [0.2, 0.2, 0.2] as [number, number, number],
      objects: [{ type: 'RED', name: 'KS_START_LIGHT_0' }],
    };
    expect(parseStartingLightsIni(serializeStartingLightsIni(lights))).toEqual(lights);

    // camera_facing.ini
    const cf = [
      { surface: 'CROWD_MESH', elements: 50, size: [1.5, 2] as [number, number], texture: 'crowd.dds' },
    ];
    expect(parseCameraFacingIni(serializeCameraFacingIni(cf))).toEqual(cf);

    // CSP ext_config.ini (wildcard ... sections + unknown [TREE_FX] preserved)
    const extText = serializeExtConfigIni({
      includes: ['common/conditions.ini', 'common/materials_track.ini'],
      basic: { supportsWind: true },
      grassFx: {
        grassMaterials: ['MAT_GRASS'],
        occludingMaterials: ['MAT_ROAD', 'MAT_KERB'],
        shapeSize: 1.2,
      },
      rainFx: {
        puddlesMaterials: ['MAT_ROAD'],
        soakingMaterials: ['MAT_ROAD', 'MAT_KERB'],
        smoothMaterials: ['MAT_WALL'],
        roughMaterials: ['MAT_GRASS'],
      },
      lights: [],
      lightSeries: [
        {
          materials: 'MAT_LAMP',
          direction: [0, -1, 0],
          color: '255, 220, 170, 0.05',
          range: 35,
          condition: 'NIGHT_SMOOTH',
        },
        {
          materials: 'MAT_PIT_LAMP',
          direction: 'NORMAL',
          range: 20,
        },
      ],
      materialAdjustments: [
        { materials: 'MAT_ROAD', properties: { KEY_0: 'ksSpecular', VALUE_0: '0.12' } },
      ],
      shaderReplacements: [
        { materials: 'MAT_FENCE', shader: 'ksPerPixelAT', props: { PROP_0: 'ksAlphaRef, 0.5' }, resources: {} },
      ],
      modelReplacements: [{ file: 'track.kn5', hide: ['OLD_SIGN'], insert: 'new_props.kn5' }],
      extraSections: [{ name: 'TREE_FX', entries: [{ key: 'ENABLED', value: '1' }] }],
    });

    expect(extText).toContain('[LIGHT_SERIES_...]');
    expect(extText).toContain('[MATERIAL_ADJUSTMENT_...]');
    expect(extText).toContain('[SHADER_REPLACEMENT_...]');
    expect(extText).toContain('[MODEL_REPLACEMENT_...]');
    expect(extText).toContain('[TREE_FX]');

    const reparsedExt = parseExtConfigIni(extText);
    expect(reparsedExt.includes).toEqual(['common/conditions.ini', 'common/materials_track.ini']);
    expect(reparsedExt.lightSeries).toHaveLength(2);
    expect(reparsedExt.lightSeries[0]!.direction).toEqual([0, -1, 0]);
    expect(reparsedExt.lightSeries[1]!.direction).toBe('NORMAL');
    expect(reparsedExt.extraSections[0]!.name).toBe('TREE_FX');
  });
});
