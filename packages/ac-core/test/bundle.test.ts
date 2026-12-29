import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  createDefaultSurfaces,
  packTrackZip,
  parseActrackProject,
  serializeActrackProject,
  unpackTrackZip,
  type TrackBundle,
  type TrackProject,
} from '../src/index.js';

function makeSampleProject(withTexture = false): TrackProject {
  return {
    schemaVersion: 1,
    id: 'club_circuit',
    name: 'Club Circuit',
    mode: 'circuit',
    createdAt: '2026-12-26T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z',
    templateSource: 'club_circuit',
    mainSpline: {
      closed: true,
      tension: 0.5,
      nodes: [
        { id: 'n0', x: 0, y: 0, z: 0, width: 12, bankingDeg: 0 },
        { id: 'n1', x: 100, y: 2, z: 0, width: 12, bankingDeg: 3 },
        { id: 'n2', x: 100, y: 0, z: 100, width: 12, bankingDeg: 0 },
        { id: 'n3', x: 0, y: 0, z: 100, width: 12, bankingDeg: 0 },
      ],
      kerbRanges: [{ id: 'k0', startT: 0.2, endT: 0.3, side: 'left', width: 1.2 }],
      wallRanges: [{ id: 'w0', startT: 0, endT: 1, side: 'both', height: 1.2 }],
    },
    surfaces: createDefaultSurfaces(),
    uiMeta: {
      name: 'Club Circuit',
      description: 'Test circuit',
      tags: ['circuit'],
      geotags: ['45.6', '9.2'],
      country: 'Italy',
      city: 'Monza',
      length: '400',
      width: '12',
      pitboxes: '8',
      run: 'clockwise',
    },
    lighting: { sunPitchAngle: 35, sunHeadingAngle: 45 },
    drsZones: [],
    sections: [],
    ...(withTexture
      ? {
          customTextures: {
            asphalt: {
              filename: 'custom_asphalt.png',
              slot: 'road',
              mimeType: 'image/png',
              data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5]),
            },
          },
        }
      : {}),
  };
}

describe('TrackBundle CM .zip & native .actrack project codecs', () => {
  it('packTrackZip emits strictly flat <trackId>/... with zero double-nesting and supports includeRootFolder: false', () => {
    const bundle: TrackBundle = {
      trackId: 'my_track',
      files: new Map<string, Uint8Array>([
        ['my_track.kn5', new Uint8Array([1, 2, 3])],
        // Accidental prefixed key from caller must NOT double-nest!
        ['my_track/data/surfaces.ini', strToU8('[SURFACE_0]\nKEY=ROAD\n')],
        ['ui/ui_track.json', strToU8('{"name":"My Track"}')],
      ]),
    };

    const flatZip = packTrackZip(bundle, { includeRootFolder: true });
    const entries = Object.keys(unzipSync(flatZip));
    expect(entries).toEqual([
      'my_track/data/surfaces.ini',
      'my_track/my_track.kn5',
      'my_track/ui/ui_track.json',
    ]);
    expect(entries.some((e) => e.startsWith('my_track/my_track/'))).toBe(false);

    const rootlessZip = packTrackZip(bundle, { includeRootFolder: false });
    const rootlessEntries = Object.keys(unzipSync(rootlessZip));
    expect(rootlessEntries).toEqual([
      'data/surfaces.ini',
      'my_track.kn5',
      'ui/ui_track.json',
    ]);
  });

  it('unpackTrackZip handles all 4 archive layouts, strips macOS junk, detects multi-layout, and blocks Zip Slip', () => {
    // 1. content/tracks/<id>/...
    const fullArchive = zipSync({
      'assettocorsa/content/tracks/monza_mod/monza_mod.kn5': new Uint8Array([1, 2]),
      'assettocorsa/content/tracks/monza_mod/data/surfaces.ini': strToU8('[SURFACE_0]\n'),
      '__MACOSX/._monza_mod': new Uint8Array([0]),
      'assettocorsa/content/tracks/monza_mod/.DS_Store': new Uint8Array([0]),
    });
    const u1 = unpackTrackZip(fullArchive);
    expect(u1.trackId).toBe('monza_mod');
    expect(Array.from(u1.files.keys()).sort()).toEqual(['data/surfaces.ini', 'monza_mod.kn5']);

    // 2. Double-nested <id>/<id>/...
    const nestedArchive = zipSync({
      'spa_custom/spa_custom/spa_custom.kn5': new Uint8Array([3, 4]),
      'spa_custom/spa_custom/data/map.ini': strToU8('[PARAMETERS]\n'),
    });
    const u2 = unpackTrackZip(nestedArchive);
    expect(u2.trackId).toBe('spa_custom');
    expect(Array.from(u2.files.keys()).sort()).toEqual(['data/map.ini', 'spa_custom.kn5']);

    // 3. Root-less archive
    const rootless = zipSync({
      'hillclimb_1.kn5': new Uint8Array([5, 6]),
      'data/surfaces.ini': strToU8('[SURFACE_0]\n'),
    });
    const u3 = unpackTrackZip(rootless);
    expect(u3.trackId).toBe('hillclimb_1');
    expect(u3.files.has('hillclimb_1.kn5')).toBe(true);

    // 4. Multi-layout auto-detection
    const multiZip = zipSync({
      'circuit_x/circuit_x.kn5': new Uint8Array([7]),
      'circuit_x/models_gp.ini': strToU8('[MODEL_0]\nFILE=circuit_x.kn5\n'),
      'circuit_x/gp/data/surfaces.ini': strToU8('[SURFACE_0]\n'),
    });
    const u4 = unpackTrackZip(multiZip);
    expect(u4.trackId).toBe('circuit_x');
    expect(u4.layoutId).toBe('gp');

    // 5. Zip Slip path traversal blocked
    const evilZip = zipSync({
      '../evil.txt': strToU8('pwn'),
    });
    expect(() => unpackTrackZip(evilZip)).toThrow(/path traversal/);
  });

  it('round-trips .actrack.json (plain & base64 texture) and .actrack.zip (auto & explicit)', () => {
    // Plain JSON (auto with no binary textures)
    const plainProj = makeSampleProject(false);
    const jsonBytes = serializeActrackProject(plainProj);
    expect(jsonBytes[0]).toBe('{'.charCodeAt(0));
    expect(parseActrackProject(jsonBytes)).toEqual(plainProj);

    // Forced JSON with pure-TS Base64 custom textures
    const texProj = makeSampleProject(true);
    const jsonWithB64 = serializeActrackProject(texProj, { format: 'json' });
    expect(jsonWithB64[0]).toBe('{'.charCodeAt(0));
    const reparsedB64 = parseActrackProject(jsonWithB64);
    expect(Array.from(reparsedB64.customTextures!['asphalt']!.data)).toEqual(
      Array.from(texProj.customTextures!['asphalt']!.data)
    );

    // Auto ZIP when binary customTextures exist
    const zipBytes = serializeActrackProject(texProj, { format: 'auto' });
    expect(zipBytes[0]).toBe(0x50); // 'P'
    expect(zipBytes[1]).toBe(0x4b); // 'K'
    const reparsedZip = parseActrackProject(zipBytes);
    expect(reparsedZip.id).toBe('club_circuit');
    expect(Array.from(reparsedZip.customTextures!['asphalt']!.data)).toEqual(
      Array.from(texProj.customTextures!['asphalt']!.data)
    );

    // Reject invalid schema
    expect(() => parseActrackProject(strToU8('{"schemaVersion": 99}'))).toThrow(/schemaVersion/);
    expect(() => parseActrackProject(new Uint8Array(0))).toThrow();
  });
});
