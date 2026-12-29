import { describe, expect, it } from 'vitest';
import {
  buildPrimitiveMesh,
  buildRoadChunks,
  compileOverlayKn5,
  compileTrackProject,
  createSplineEvaluator,
  createStarterTemplate,
  decodePng,
  encodePng,
  extractRangeFrames,
  generateAiSplineFromFrames,
  generateMainFastLaneAi,
  parseAiSpline,
  parseKn5,
  renderTrackMinimap,
  samplePitLaneSpline,
  sampleTrackSpline,
  type Kn5DummyNode,
  type Kn5MeshNode,
  type Kn5Node,
  type OverlayObject,
  type RoadSpline,
  type SplineFrame,
} from '../src/index.js';

function collectMeshes(node: Kn5Node, out: Kn5MeshNode[] = []): Kn5MeshNode[] {
  if (node.nodeClass === 2) {
    out.push(node);
  }
  for (const child of node.children) {
    collectMeshes(child, out);
  }
  return out;
}

function collectDummies(node: Kn5Node, out: Kn5DummyNode[] = []): Kn5DummyNode[] {
  if (node.nodeClass === 1) {
    out.push(node);
  }
  for (const child of node.children) {
    collectDummies(child, out);
  }
  return out;
}

function assertMeshStrictlyOutwardCcw(mesh: Kn5MeshNode): void {
  const { positions, normals, tangents, indices, vertexCount } = mesh;
  expect(vertexCount).toBeGreaterThan(0);
  expect(indices.length).toBeGreaterThan(0);
  expect(indices.length % 3).toBe(0);

  let nonFiniteCount = 0;
  for (let i = 0; i < positions.length; i++) {
    if (
      !Number.isFinite(positions[i]!) ||
      !Number.isFinite(normals[i]!) ||
      !Number.isFinite(tangents[i]!)
    ) {
      nonFiniteCount++;
    }
  }
  expect(nonFiniteCount, `${mesh.name}: non-finite vertex attributes`).toBe(0);

  const badTriangles: string[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t]!;
    const i1 = indices[t + 1]!;
    const i2 = indices[t + 2]!;
    const p0x = positions[i0 * 3]!;
    const p0y = positions[i0 * 3 + 1]!;
    const p0z = positions[i0 * 3 + 2]!;
    const e1x = positions[i1 * 3]! - p0x;
    const e1y = positions[i1 * 3 + 1]! - p0y;
    const e1z = positions[i1 * 3 + 2]! - p0z;
    const e2x = positions[i2 * 3]! - p0x;
    const e2y = positions[i2 * 3 + 1]! - p0y;
    const e2z = positions[i2 * 3 + 2]! - p0z;

    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;

    const avgNx = normals[i0 * 3]! + normals[i1 * 3]! + normals[i2 * 3]!;
    const avgNy = normals[i0 * 3 + 1]! + normals[i1 * 3 + 1]! + normals[i2 * 3 + 1]!;
    const avgNz = normals[i0 * 3 + 2]! + normals[i1 * 3 + 2]! + normals[i2 * 3 + 2]!;

    const alignment = cx * avgNx + cy * avgNy + cz * avgNz;
    if (!(alignment > 0) && badTriangles.length < 5) {
      badTriangles.push(`${mesh.name}#${t / 3}(dot=${alignment.toFixed(6)})`);
    }
  }
  expect(badTriangles, `${mesh.name}: inverted/degenerate CCW triangles`).toEqual([]);
}

describe('M2 Iteration 2 Regression Tests (Defects #1–#9)', () => {
  it('Defect #1: zero folded/inverted CCW triangles across ALL 3 compiled starter templates (including club_circuit 1GRASS_L_*)', () => {
    const templateIds = ['club_circuit', 'alpine_hillclimb', 'banked_oval'] as const;
    for (const id of templateIds) {
      const compiled = compileTrackProject(createStarterTemplate(id));
      expect(compiled.validation.valid).toBe(true);
      expect(compiled.validation.errors).toEqual([]);
      expect(compiled.validation.warnings).toEqual([]);

      const meshes = collectMeshes(compiled.mainScene.root);
      expect(meshes.length).toBeGreaterThan(10);
      for (const mesh of meshes) {
        assertMeshStrictlyOutwardCcw(mesh);
      }
    }
  });

  it('Defect #2: extractRangeFrames handles startT===endT, shifted full-turn (0.2..1.2), -0.5..0.5, and NaN without triggering EC-7 WALL_DOUBLE_SIDED_STICKY', () => {
    const shortNodes = [
      { id: '0', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
      { id: '1', x: 40, y: 0, z: 0, width: 10, bankingDeg: 0 },
      { id: '2', x: 40, y: 0, z: 40, width: 10, bankingDeg: 0 },
      { id: '3', x: 0, y: 0, z: 40, width: 10, bankingDeg: 0 },
    ];
    const ev = createSplineEvaluator({
      closed: true,
      tension: 0.5,
      nodes: shortNodes,
      kerbRanges: [],
      wallRanges: [],
    });

    expect(
      extractRangeFrames(ev, { id: 'z', startT: 0.3, endT: 0.3, side: 'left' }, 2.0)
    ).toEqual({ frames: [], isFullClosedRing: false });

    expect(
      extractRangeFrames(ev, { id: 'nan', startT: Number.NaN, endT: 0.8, side: 'left' }, 2.0)
    ).toEqual({ frames: [], isFullClosedRing: false });

    const shifted = extractRangeFrames(
      ev,
      { id: 's', startT: 0.2, endT: 1.2, side: 'left' },
      2.0
    );
    expect(shifted.isFullClosedRing).toBe(true);
    expect(shifted.frames.length).toBeGreaterThan(20);

    const negFull = extractRangeFrames(
      ev,
      { id: 'nf', startT: -0.5, endT: 0.5, side: 'left' },
      2.0
    );
    expect(negFull.isFullClosedRing).toBe(true);

    // Compile wall ranges with both zero-length and shifted full-turn -> zero EC-7 warnings!
    for (const wallRange of [
      { id: 'w0', startT: 0.3, endT: 0.3, side: 'left' as const, width: 2.0, height: 1.2 },
      { id: 'w1', startT: 0.2, endT: 1.2, side: 'left' as const, width: 2.0, height: 1.2 },
      { id: 'w2', startT: -0.5, endT: 0.5, side: 'right' as const, width: 2.0, height: 1.2 },
    ]) {
      const proj = {
        ...createStarterTemplate('club_circuit'),
        id: 'test_wall_ec7',
        pitLane: {
          enabled: false,
          entryT: 0.8,
          exitT: 0.2,
          width: 8,
          side: 'left' as const,
          nodes: [],
          stallCount: 4,
          stallSpacing: 12,
        },
        mainSpline: {
          closed: true,
          tension: 0.5,
          nodes: shortNodes,
          kerbRanges: [],
          wallRanges: [wallRange],
        },
      };
      const compiled = compileTrackProject(proj, { chunkLengthMeters: 300 });
      const ec7 = compiled.validation.warnings.filter(
        (w) => w.code === 'WALL_DOUBLE_SIDED_STICKY'
      );
      expect(ec7).toEqual([]);
      expect(compiled.validation.errors).toEqual([]);
    }
  });

  it('Defect #3: buildRoadChunks sanitizes maxLateralStep <= 0, NaN, and chunkLengthMeters <= 0 without hanging or dropping meshes', () => {
    const frames = sampleTrackSpline(
      createStarterTemplate('club_circuit').mainSpline,
      1.5
    ).slice(0, 12);

    for (const badStep of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const meshes = buildRoadChunks(frames, {
        namePrefix: '1ROAD',
        materialId: 0,
        chunkLengthMeters: 0,
        isPhysics: true,
        maxLateralStep: badStep,
        minCols: Number.NaN,
      });
      expect(meshes.length).toBeGreaterThan(0);
      for (const m of meshes) {
        assertMeshStrictlyOutwardCcw(m);
      }
    }

    // Frames with non-finite width still build valid meshes via fallback width
    const nanWidthFrames = frames.map((f) => ({ ...f, width: Number.NaN }));
    const fallbackMeshes = buildRoadChunks(nanWidthFrames, {
      namePrefix: '1ROAD',
      materialId: 0,
      chunkLengthMeters: 250,
      isPhysics: true,
    });
    expect(fallbackMeshes.length).toBeGreaterThan(0);
    for (const m of fallbackMeshes) {
      assertMeshStrictlyOutwardCcw(m);
    }
  });

  it('Defect #4: buildPrimitiveMesh & compileOverlayKn5 sanitize NaN/Infinity in dimensions, scale, position, and rotationDeg across all 5 primitives', () => {
    const kinds = ['box', 'barrier', 'cone', 'gantry', 'grandstand'] as const;
    const adversarialPatches: Array<Partial<OverlayObject>> = [
      { scale: [Number.NaN, 1, 1] },
      { scale: [Number.POSITIVE_INFINITY, -Number.POSITIVE_INFINITY, 1] },
      { dimensions: [Number.NaN, 2, 2] },
      { dimensions: [2, Number.POSITIVE_INFINITY, 2] },
      { rotationDeg: [Number.NaN, 45, Number.POSITIVE_INFINITY] },
      { position: [Number.NaN, Number.NEGATIVE_INFINITY, 0] },
    ];

    for (const primitive of kinds) {
      for (const patch of adversarialPatches) {
        const direct = buildPrimitiveMesh({
          name: `P_${primitive}`,
          primitive,
          materialId: 0,
          position: patch.position ?? [0, 0, 0],
          rotationDeg: patch.rotationDeg ?? [0, 0, 0],
          scale: patch.scale,
          dimensions: patch.dimensions,
        });
        assertMeshStrictlyOutwardCcw(direct);

        const overlay = compileOverlayKn5(
          [
            {
              id: 'o1',
              name: `OV_${primitive}`,
              kind: 'mesh',
              primitive,
              position: patch.position ?? [0, 0, 0],
              rotationDeg: patch.rotationDeg ?? [0, 0, 0],
              scale: patch.scale,
              dimensions: patch.dimensions,
            },
          ],
          'club_circuit',
          'test_nan'
        );
        const meshes = collectMeshes(overlay.scene.root);
        expect(meshes.length).toBe(1);
        assertMeshStrictlyOutwardCcw(meshes[0]!);
        // Box must never collapse to 4 or 6 triangles
        if (primitive === 'box') {
          expect(meshes[0]!.indices.length / 3).toBe(12);
        }
      }
    }
  });

  it('Defect #5: pitLane.stallSpacing NaN or negative never writes NaN translations or reversed/stacked AC_PIT_* Dummies', () => {
    // NaN stallSpacing
    const pNan = createStarterTemplate('club_circuit');
    pNan.pitLane!.stallSpacing = Number.NaN;
    const rNan = compileTrackProject(pNan);
    expect(rNan.validation.valid).toBe(true);
    const parsedKn5 = parseKn5(rNan.bundle.files.get('club_circuit.kn5')!);
    const pitDummiesNan = collectDummies(parsedKn5.scene.root).filter((d) =>
      /^AC_PIT_\d+$/.test(d.name)
    );
    expect(pitDummiesNan.length).toBeGreaterThanOrEqual(4);
    for (const d of pitDummiesNan) {
      for (let i = 0; i < 16; i++) {
        expect(Number.isFinite(d.transform[i]!)).toBe(true);
      }
    }

    // Negative stallSpacing -> stalls must stay distinct and properly ordered along pit lane
    const pNeg = createStarterTemplate('club_circuit');
    pNeg.pitLane!.stallSpacing = -100;
    const rNeg = compileTrackProject(pNeg);
    expect(rNeg.validation.valid).toBe(true);
    const pitDummiesNeg = collectDummies(rNeg.mainScene.root)
      .filter((d) => /^AC_PIT_\d+$/.test(d.name))
      .sort(
        (a, b) =>
          Number.parseInt(a.name.slice(7), 10) - Number.parseInt(b.name.slice(7), 10)
      );
    for (let i = 1; i < pitDummiesNeg.length; i++) {
      const prev = pitDummiesNeg[i - 1]!;
      const cur = pitDummiesNeg[i]!;
      const dist = Math.hypot(
        cur.transform[12]! - prev.transform[12]!,
        cur.transform[13]! - prev.transform[13]!,
        cur.transform[14]! - prev.transform[14]!
      );
      expect(dist).toBeGreaterThan(4.0);
    }
  });

  it('Defect #6: TrackSplineEvaluator atS/atT return finite frames on NaN/±Infinity and samplePitLaneSpline returns [] on NaN entryT/exitT', () => {
    const club = createStarterTemplate('club_circuit');
    const closedEv = createSplineEvaluator(club.mainSpline);
    const openEv = createSplineEvaluator(
      createStarterTemplate('alpine_hillclimb').mainSpline
    );

    const badValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const ev of [closedEv, openEv]) {
      for (const val of badValues) {
        const fs = ev.atS(val);
        const ft = ev.atT(val);
        for (const f of [fs, ft]) {
          expect(Number.isFinite(f.position[0])).toBe(true);
          expect(Number.isFinite(f.position[1])).toBe(true);
          expect(Number.isFinite(f.position[2])).toBe(true);
          expect(Number.isFinite(f.width)).toBe(true);
          expect(Number.isFinite(f.bankingRad)).toBe(true);
          expect(Number.isFinite(f.s)).toBe(true);
          expect(Number.isFinite(f.t)).toBe(true);
        }
      }
    }

    // Open spline +Infinity clamps to end, -Infinity/NaN to start
    expect(openEv.atS(Number.POSITIVE_INFINITY).s).toBeCloseTo(openEv.totalLength, 4);
    expect(openEv.atS(Number.NEGATIVE_INFINITY).s).toBe(0);
    expect(openEv.atS(Number.NaN).s).toBe(0);
    expect(openEv.atT(Number.POSITIVE_INFINITY).t).toBeCloseTo(1, 5);
    expect(openEv.atT(Number.NaN).t).toBe(0);

    // samplePitLaneSpline rejects NaN/Infinity entryT/exitT even when user nodes exist
    expect(
      samplePitLaneSpline(
        club.mainSpline,
        { ...club.pitLane!, entryT: Number.NaN },
        2.0
      )
    ).toEqual([]);
    expect(
      samplePitLaneSpline(
        club.mainSpline,
        { ...club.pitLane!, exitT: Number.POSITIVE_INFINITY },
        2.0
      )
    ).toEqual([]);
  });

  it('Defect #7: renderTrackMinimap handles non-finite options and all-NaN frames safely with finite mapIni and decodable PNGs', () => {
    const frames = sampleTrackSpline(
      createStarterTemplate('club_circuit').mainSpline,
      5.0
    );

    const resNanOpts = renderTrackMinimap(frames, undefined, {
      maxSize: Number.NaN,
      margin: Number.POSITIVE_INFINITY,
      drawingSize: Number.NaN,
    });
    expect(Number.isFinite(resNanOpts.mapIni.xOffset)).toBe(true);
    expect(Number.isFinite(resNanOpts.mapIni.zOffset)).toBe(true);
    const decoded = decodePng(resNanOpts.mapPng);
    expect(decoded.width).toBe(resNanOpts.mapIni.width);
    expect(decoded.height).toBe(resNanOpts.mapIni.height);

    const allNanFrames: SplineFrame[] = [
      {
        position: [Number.NaN, Number.NaN, Number.NaN],
        tangent: [0, 0, 1],
        normal: [0, 1, 0],
        binormal: [1, 0, 0],
        width: Number.NaN,
        bankingRad: 0,
        s: 0,
        t: 0,
      },
      {
        position: [Number.POSITIVE_INFINITY, 0, Number.NaN],
        tangent: [0, 0, 1],
        normal: [0, 1, 0],
        binormal: [1, 0, 0],
        width: Number.NaN,
        bankingRad: 0,
        s: 10,
        t: 1,
      },
    ];
    const resAllNan = renderTrackMinimap(allNanFrames);
    expect(Number.isFinite(resAllNan.mapIni.xOffset)).toBe(true);
    expect(Number.isFinite(resAllNan.mapIni.zOffset)).toBe(true);
    expect(decodePng(resAllNan.mapPng).width).toBe(64);
  });

  it('Defect #8: whitespace-only customTextures filename does not corrupt txDiffuse to "" or fail EX-25', () => {
    const p = createStarterTemplate('club_circuit');
    const png = encodePng({
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(64).fill(180),
    });
    p.customTextures = {
      whitespace: {
        filename: '   \t  ',
        slot: 'road',
        mimeType: 'image/png',
        data: png,
      },
    };
    const compiled = compileTrackProject(p);
    expect(compiled.validation.valid).toBe(true);
    expect(compiled.validation.errors).toEqual([]);
    const matRoad = compiled.mainScene.materials.find((m) => m.name === 'MAT_ROAD')!;
    const txDiffuse = matRoad.textureMappings.find((m) => m.slotName === 'txDiffuse')!;
    expect(txDiffuse.textureName.length).toBeGreaterThan(0);
  });

  it('Defect #9: ultra-short P2P tracks (L = 18 m, 20 m) keep 0 < abStartS < abFinishS < L & non-zero AI span, and AI solver penalizes off-camber banking', () => {
    for (const len of [18, 20]) {
      const p = createStarterTemplate('alpine_hillclimb');
      p.id = `short_p2p_${len}`;
      p.mainSpline = {
        closed: false,
        tension: 0.5,
        nodes: [
          { id: 's0', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
          { id: 's1', x: 0, y: 0, z: len * 0.5, width: 10, bankingDeg: 0 },
          { id: 's2', x: 0, y: 0, z: len, width: 10, bankingDeg: 0 },
        ],
        kerbRanges: [],
        wallRanges: [],
      };
      const compiled = compileTrackProject(p);
      expect(compiled.validation.errors).toEqual([]);

      const dummies = collectDummies(compiled.mainScene.root);
      const abStart = dummies.find((d) => d.name === 'AC_AB_START_L')!;
      const abFinish = dummies.find((d) => d.name === 'AC_AB_FINISH_L')!;
      expect(abStart.transform[14]!).toBeGreaterThan(0);
      expect(abFinish.transform[14]!).toBeGreaterThan(abStart.transform[14]!);
      expect(abFinish.transform[14]!).toBeLessThan(len);

      const ai = parseAiSpline(compiled.bundle.files.get('ai/fast_lane.ai')!);
      const firstPt = ai.idealPoints[0]!;
      const lastPt = ai.idealPoints[ai.idealPoints.length - 1]!;
      expect(lastPt.z - firstPt.z).toBeGreaterThan(len * 0.4);
    }

    // Direct call with degenerate startS/endS still has valid finite non-collapsed span
    const shortEv = createSplineEvaluator({
      closed: false,
      tension: 0.5,
      nodes: [
        { id: 'a', x: 0, y: 0, z: 0, width: 10, bankingDeg: 0 },
        { id: 'b', x: 0, y: 0, z: 18, width: 10, bankingDeg: 0 },
      ],
      kerbRanges: [],
      wallRanges: [],
    });
    const aiDeg = generateMainFastLaneAi(shortEv, false, 18, 18);
    const spanDeg =
      aiDeg.idealPoints[aiDeg.idealPoints.length - 1]!.z - aiDeg.idealPoints[0]!.z;
    expect(spanDeg).toBeGreaterThan(0.5);

    // Off-camber vs favorable banking speed check on identical left-turn circular arc
    const makeLeftTurnArc = (bankingDeg: number): RoadSpline => {
      const r = 60;
      const nodes = [];
      for (let i = 0; i <= 8; i++) {
        const a = (i / 8) * Math.PI; // turns toward +X (left when starting along +Z)
        nodes.push({
          id: `c${i}`,
          x: r - r * Math.cos(a),
          y: 0,
          z: r * Math.sin(a),
          width: 12,
          bankingDeg,
        });
      }
      return { closed: false, tension: 0.5, nodes, kerbRanges: [], wallRanges: [] };
    };

    const favFrames = sampleTrackSpline(makeLeftTurnArc(15), 2.0);
    const flatFrames = sampleTrackSpline(makeLeftTurnArc(0), 2.0);
    const offFrames = sampleTrackSpline(makeLeftTurnArc(-15), 2.0);

    const favAi = generateAiSplineFromFrames(favFrames, { closed: false });
    const flatAi = generateAiSplineFromFrames(flatFrames, { closed: false });
    const offAi = generateAiSplineFromFrames(offFrames, { closed: false });

    const mid = Math.floor(flatAi.detailPoints.length / 2);
    expect(favAi.detailPoints[mid]!.speed).toBeGreaterThan(
      flatAi.detailPoints[mid]!.speed
    );
    expect(offAi.detailPoints[mid]!.speed).toBeLessThan(
      flatAi.detailPoints[mid]!.speed
    );
  });
});
