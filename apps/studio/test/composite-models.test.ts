import { describe, expect, it } from 'vitest';
import {
  buildPrimitiveMesh,
  writeKn5,
  type Kn5Scene,
  type TrackBundle,
} from '@ac-studio/core';
import {
  buildCompositeModelGroup,
  resolveSecondaryModelEntries,
} from '../src/inspector/composite-models';

function makeMinimalKn5Scene(rootName: string): Kn5Scene {
  const mesh = buildPrimitiveMesh({
    name: `${rootName}_BOX`,
    primitive: 'box',
    dimensions: [1, 1, 1],
    materialId: 0,
    position: [0, 0.5, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
  });
  return {
    version: 5,
    textures: [],
    materials: [
      {
        name: 'mat_default',
        shaderName: 'ksPerPixel',
        blendMode: 0,
        alphaTested: false,
        depthMode: 0,
        properties: [],
        textureMappings: [],
      },
    ],
    root: {
      nodeClass: 1,
      name: rootName,
      active: true,
      transform: new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]),
      children: [mesh],
    },
  };
}

describe('multi-KN5 layout compositing', () => {
  it('resolves secondary models in [MODEL_k] order, excludes baseKn5Path, skips encrypted files, and swaps per layoutId', () => {
    const enc = new TextEncoder();
    const baseBytes = writeKn5(makeMinimalKn5Scene('BASE'));
    const fig8Bytes = writeKn5(makeMinimalKn5Scene('FIG8'));
    const slalomBytes = writeKn5(makeMinimalKn5Scene('SLALOM'));
    const pitBytes = writeKn5(makeMinimalKn5Scene('PIT'));
    const encryptedBytes = new Uint8Array([0x73, 0x63, 0x36, 0x39, 0x36, 0x39, 0x05, 0x00, 0x00, 0x00, 0x4b, 0x4e, 0x35, 0x45, 0x4e, 0x43]);

    const files = new Map<string, Uint8Array>([
      ['Shuyidrift.kn5', baseBytes],
      ['practice_figure8.kn5', fig8Bytes],
      ['practice_slalom.kn5', slalomBytes],
      ['pit.kn5', pitBytes],
      ['locked.kn5', encryptedBytes],
      [
        'models_Practice_Figure8.ini',
        enc.encode(
          [
            '[MODEL_0]',
            'FILE=Shuyidrift.kn5',
            'POSITION=0,0,0',
            'ROTATION=0,0,0',
            '[MODEL_1]',
            'FILE=practice_figure8.kn5',
            'POSITION=1,2,3',
            'ROTATION=0,90,0',
            '[MODEL_2]',
            'FILE=locked.kn5',
            'POSITION=0,0,0',
            'ROTATION=0,0,0',
            '[MODEL_3]',
            'FILE=pit.kn5',
            'POSITION=0,0,0',
            'ROTATION=0,0,0',
          ].join('\n'),
        ),
      ],
      [
        'models_Practice_Slalom.ini',
        enc.encode(
          [
            '[MODEL_0]',
            'FILE=Shuyidrift.kn5',
            'POSITION=0,0,0',
            'ROTATION=0,0,0',
            '[MODEL_1]',
            'FILE=practice_slalom.kn5',
            'POSITION=0,0,0',
            'ROTATION=0,0,0',
          ].join('\n'),
        ),
      ],
    ]);

    const bundle: TrackBundle = {
      trackId: 'shuyidrift_fixed',
      layoutId: 'Practice_Figure8',
      files,
    };

    const fig8Entries = resolveSecondaryModelEntries(bundle, 'Shuyidrift.kn5');
    expect(fig8Entries.map((e) => e.path)).toEqual(['practice_figure8.kn5', 'pit.kn5']);
    expect(fig8Entries[0]?.position).toEqual([1, 2, 3]);
    expect(fig8Entries[0]?.rotationDeg).toEqual([0, 90, 0]);

    const slalomEntries = resolveSecondaryModelEntries(
      { ...bundle, layoutId: 'Practice_Slalom' },
      'Shuyidrift.kn5',
    );
    expect(slalomEntries.map((e) => e.path)).toEqual(['practice_slalom.kn5']);
  });

  it('builds a positioned/rotated Three.js composite group and disposes cleanly', () => {
    const scene = makeMinimalKn5Scene('PRACTICE_FIG8');
    const built = buildCompositeModelGroup(scene, [10, 20, -30], [0, 90, 0]);
    expect(built.group.userData.isSecondaryLayoutModel).toBe(true);
    expect(built.group.position.toArray()).toEqual([10, 20, -30]);
    expect(built.group.rotation.y).toBeCloseTo(Math.PI / 2, 5);
    expect(built.group.children.length).toBe(1);
    expect(() => built.dispose()).not.toThrow();
    expect(built.group.children.length).toBe(0);
  });
});
