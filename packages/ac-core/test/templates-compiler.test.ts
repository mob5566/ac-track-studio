import { describe, expect, it } from 'vitest';
import {
  compileTrackProject,
  createStarterTemplate,
  encodePng,
  exportKn5ToGlb,
  getAiSplineStats,
  getBundleTextFile,
  getStarterTemplateMeta,
  packTrackZip,
  parseActrackProject,
  parseAiSpline,
  parseExtConfigIni,
  parseKn5,
  parseUiTrackJson,
  serializeActrackProject,
  STARTER_TEMPLATES,
  unpackTrackZip,
  validateTrackBundle,
  type Kn5DummyNode,
  type Kn5Node,
  type StarterTemplateId,
} from '../src/index.js';

function findDummy(root: Kn5Node, name: string): Kn5DummyNode | undefined {
  if (root.nodeClass === 1 && root.name === name) return root;
  for (const child of root.children) {
    const found = findDummy(child, name);
    if (found) return found;
  }
  return undefined;
}

describe('M2 Starter Templates & End-to-End Track Compiler', () => {
  const expectedLengths: Record<StarterTemplateId, [number, number]> = {
    club_circuit: [1900, 2600],
    alpine_hillclimb: [2200, 2900],
    banked_oval: [1400, 1850],
  };

  for (const templateId of STARTER_TEMPLATES) {
    it(`compiles starter template "${templateId}" with 0 errors and 0 warnings (vanilla & CSP, DDS & ZIP & GLB round-trips)`, () => {
      const meta = getStarterTemplateMeta(templateId);
      expect(meta.id).toBe(templateId);

      const project = createStarterTemplate(templateId);
      expect(project.schemaVersion).toBe(1);
      expect(project.id).toBe(templateId);

      // .actrack project serialization round-trip
      const actrackBytes = serializeActrackProject(project);
      const parsedProject = parseActrackProject(actrackBytes);
      expect(parsedProject.id).toBe(project.id);
      expect(parsedProject.mainSpline.nodes.length).toBe(
        project.mainSpline.nodes.length
      );

      // Compile with default DX9 DDS (vanilla target)
      const compiled = compileTrackProject(project, {
        textureFormat: 'dds',
        target: 'vanilla',
      });

      expect(compiled.validation.errors).toEqual([]);
      expect(compiled.validation.warnings).toEqual([]);
      expect(compiled.validation.valid).toBe(true);

      // Verify CSP validation target also yields 0 errors and 0 warnings
      const cspValidation = validateTrackBundle(compiled.bundle, { target: 'csp' });
      expect(cspValidation.errors).toEqual([]);
      expect(cspValidation.warnings).toEqual([]);
      expect(cspValidation.valid).toBe(true);

      // Verify realistic compiled track length
      const [minLen, maxLen] = expectedLengths[templateId];
      expect(compiled.stats.trackLengthMeters).toBeGreaterThanOrEqual(minLen);
      expect(compiled.stats.trackLengthMeters).toBeLessThanOrEqual(maxLen);
      expect(compiled.stats.physicsTriangles).toBeGreaterThan(1000);
      expect(compiled.stats.visualTriangles).toBeGreaterThan(500);
      expect(compiled.stats.roadChunks).toBeGreaterThanOrEqual(5);

      // Verify KN5 v5 binary parses cleanly with exact EOF
      const kn5Bytes = compiled.bundle.files.get(`${templateId}.kn5`);
      expect(kn5Bytes).toBeDefined();
      const parsedKn5 = parseKn5(kn5Bytes!);
      expect(parsedKn5.ok).toBe(true);
      if (!parsedKn5.ok) throw new Error(parsedKn5.error);
      expect(parsedKn5.bytesRead).toBe(kn5Bytes!.byteLength);
      expect(parsedKn5.scene.version).toBe(5);

      // Verify fast_lane.ai binary v7 round-trip & Point 0 gate alignment
      const fastAiBytes = compiled.bundle.files.get('ai/fast_lane.ai');
      expect(fastAiBytes).toBeDefined();
      const fastAi = parseAiSpline(fastAiBytes!);
      const aiStats = getAiSplineStats(fastAi);
      expect(fastAi.version).toBe(7);
      expect(fastAi.hasGrid).toBe(false);
      expect(aiStats.pointCount).toBeGreaterThan(100);
      expect(aiStats.pointCount).toBeLessThan(10000);
      expect(aiStats.minSideLeft).toBeGreaterThanOrEqual(1.5);
      expect(aiStats.minSideRight).toBeGreaterThanOrEqual(1.5);

      const p0 = fastAi.idealPoints[0]!;
      if (project.mode === 'circuit') {
        const gL = findDummy(parsedKn5.scene.root, 'AC_TIME_0_L')!;
        const gR = findDummy(parsedKn5.scene.root, 'AC_TIME_0_R')!;
        expect(gL).toBeDefined();
        expect(gR).toBeDefined();
        const midX = (gL.transform[12]! + gR.transform[12]!) * 0.5;
        const midZ = (gL.transform[14]! + gR.transform[14]!) * 0.5;
        expect(Math.hypot(p0.x - midX, p0.z - midZ)).toBeLessThan(0.5);

        // Circuits with enabled pit lane must emit ai/pit_lane.ai
        const pitAiBytes = compiled.bundle.files.get('ai/pit_lane.ai');
        expect(pitAiBytes).toBeDefined();
        const pitAi = parseAiSpline(pitAiBytes!);
        expect(pitAi.idealPoints.length).toBeGreaterThan(20);
      } else {
        const abL = findDummy(parsedKn5.scene.root, 'AC_AB_START_L')!;
        const abR = findDummy(parsedKn5.scene.root, 'AC_AB_START_R')!;
        expect(abL).toBeDefined();
        expect(abR).toBeDefined();
        const midX = (abL.transform[12]! + abR.transform[12]!) * 0.5;
        const midZ = (abL.transform[14]! + abR.transform[14]!) * 0.5;
        expect(Math.hypot(p0.x - midX, p0.z - midZ)).toBeLessThan(0.5);
      }

      // Verify ui/ui_track.json pitboxes parity
      const uiText = getBundleTextFile(compiled.bundle, 'ui/ui_track.json');
      expect(uiText).toBeDefined();
      const ui = parseUiTrackJson(uiText!);
      expect(Number(ui.pitboxes)).toBe(compiled.stats.pitBoxes);
      expect(compiled.stats.pitBoxes).toBe(compiled.stats.startPositions);

      // Verify Content Manager .zip round-trip preserves 0 errors & 0 warnings
      const zipBytes = packTrackZip(compiled.bundle);
      const unpacked = unpackTrackZip(zipBytes);
      expect(unpacked.trackId).toBe(templateId);
      const zipValidation = validateTrackBundle(unpacked, { target: 'vanilla' });
      expect(zipValidation.errors).toEqual([]);
      expect(zipValidation.warnings).toEqual([]);
      expect(zipValidation.valid).toBe(true);

      // Verify glTF 2.0 .glb export succeeds with valid magic + version
      const glbBytes = exportKn5ToGlb(compiled.mainScene);
      const view = new DataView(
        glbBytes.buffer,
        glbBytes.byteOffset,
        glbBytes.byteLength
      );
      expect(view.getUint32(0, true)).toBe(0x46546c67); // 'glTF'
      expect(view.getUint32(4, true)).toBe(2);
      expect(view.getUint32(8, true)).toBe(glbBytes.byteLength);
    });
  }

  it('supports PNG texture format toggle, CSP ext_config.ini export, and custom texture overrides with 0 errors/0 warnings', () => {
    const project = createStarterTemplate('club_circuit');
    const customPng = encodePng({
      width: 16,
      height: 16,
      data: new Uint8ClampedArray(16 * 16 * 4).fill(200),
    });
    project.customTextures = {
      road_override: {
        filename: 'custom_asphalt.png',
        slot: 'road',
        mimeType: 'image/png',
        data: customPng,
      },
    };

    const compiled = compileTrackProject(project, {
      textureFormat: 'png',
      includeCspConfig: true,
      target: 'csp',
    });

    expect(compiled.validation.errors).toEqual([]);
    expect(compiled.validation.warnings).toEqual([]);
    expect(compiled.validation.valid).toBe(true);

    // Custom texture embedded & bound to MAT_ROAD txDiffuse
    const roadMat = compiled.mainScene.materials.find((m) => m.name === 'MAT_ROAD');
    expect(roadMat).toBeDefined();
    expect(
      roadMat!.textureMappings.find((m) => m.slotName === 'txDiffuse')?.textureName
    ).toBe('custom_asphalt.png');
    expect(
      compiled.mainScene.textures.some((t) => t.name === 'custom_asphalt.png')
    ).toBe(true);

    // CSP ext_config.ini emitted & round-trips
    const extText = getBundleTextFile(compiled.bundle, 'extension/ext_config.ini');
    expect(extText).toBeDefined();
    const parsedExt = parseExtConfigIni(extText!);
    expect(parsedExt.grassFx?.grassMaterials).toContain('MAT_GRASS');
    expect(parsedExt.rainFx?.puddlesMaterials).toContain('MAT_ROAD');
  });
});
