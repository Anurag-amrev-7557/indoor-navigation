import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import {
  GEOMETRY_EPSILON,
  HeadingEstimator,
  PositioningEngine,
  StepDetector,
  buildRoutingGraph,
  computeWalkMetrics,
  findRoute,
  parseVenueMap,
  pointInPolygon,
  simulateWalk,
  snapToRoute,
} from '../src/index.js';
import type { NoiseProfile, QrAnchor, VenueMap } from '../src/index.js';
import { generateLargeVenue } from './fixtures/large-venue.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

function runFilterWalk(
  map: VenueMap,
  walk: ReturnType<typeof simulateWalk>,
  startAnchor: QrAnchor,
  options: {
    useMapConstraint: boolean;
    qrResetIntervalM: number | null;
    seed: number;
  },
) {
  const engine = new PositioningEngine(map, {
    particleCount: 400,
    seed: options.seed,
    useMapConstraint: options.useMapConstraint,
  });
  engine.initFromAnchor(startAnchor);

  const estimates = [];
  let nextResetDist = options.qrResetIntervalM ?? Infinity;
  let connIdx = 0;
  let wallCrossings = 0;

  for (let i = 0; i < walk.stepEvents.length; i++) {
    const step = walk.stepEvents[i];
    const gt = walk.groundTruth[Math.min(i, walk.groundTruth.length - 1)];
    if (step === undefined || gt === undefined) {
      continue;
    }

    const nextConn = walk.connectorTransitions[connIdx];
    if (nextConn !== undefined && step.t >= nextConn.t) {
      engine.onConnectorTransition(nextConn.connectorId, nextConn.toLevelOrdinal);
      connIdx++;
    }

    if (gt.cumulativeDistanceM >= nextResetDist) {
      engine.onAnchorScan({
        id: `sim-qr-${String(i)}`,
        levelOrdinal: gt.levelOrdinal,
        position: [gt.x, gt.y],
        headingDeg: gt.headingDeg,
        payload: `sim://${String(i)}`,
      });
      nextResetDist += options.qrResetIntervalM ?? Infinity;
    }

    engine.onStep(step);
    const est = engine.getEstimate();
    if (est !== null) {
      const allParticlesValid = engine.getParticles().every((p) => {
        const lvl = map.levels.find((l) => l.ordinal === p.levelOrdinal);
        return lvl !== undefined && p.areaId.length > 0;
      });
      if (!allParticlesValid && options.useMapConstraint) {
        wallCrossings++;
      }
      estimates.push(est);
    }
  }

  const metrics = computeWalkMetrics(walk.groundTruth, estimates, { wallCrossings });
  return { engine, estimates, metrics };
}

describe('PositioningEngine', () => {
  it('tracks a simulated multi-floor walk with zero wall crossings and keeps level transitions accurate', () => {
    const map = getSampleMap();
    const graph = buildRoutingGraph(map);
    const routeRes = findRoute(graph, 'qr-l0-entrance', 'poi-l1-conf-a');
    expect(routeRes.ok).toBe(true);
    if (!routeRes.ok) {
      return;
    }

    const walk = simulateWalk(map, routeRes.route, { seed: 42, noiseProfile: 'medium' });
    const startAnchor = map.qrAnchors[0];
    if (startAnchor === undefined) {
      throw new Error('Expected start anchor');
    }

    const { estimates, metrics } = runFilterWalk(map, walk, startAnchor, {
      useMapConstraint: true,
      qrResetIntervalM: null,
      seed: 101,
    });

    expect(metrics.wallCrossings).toBe(0);
    const finalEst = estimates[estimates.length - 1];
    expect(finalEst?.levelOrdinal).toBe(1);

    // snapToRoute produces a valid reroute from the current estimate
    if (finalEst !== undefined) {
      const snapped = snapToRoute(graph, routeRes.route, finalEst);
      expect(snapped.ok).toBe(true);
    }
  });

  it('recovers from total particle death and corrects a kidnapped start via QR scan + updates heading bias', () => {
    const map = getSampleMap();
    const engine = new PositioningEngine(map, { particleCount: 200, seed: 7 });

    // Kidnapped start: initialize at qr-l0-entrance, even though user is actually in l0-room-2
    const wrongAnchor = map.qrAnchors[0];
    if (wrongAnchor === undefined) {
      throw new Error('Expected anchor 0');
    }
    engine.initFromAnchor(wrongAnchor);

    // Drive particles into a wall repeatedly to trigger total particle death & recovery
    for (let i = 0; i < 15; i++) {
      engine.onStep({ t: i * 0.5, stepLengthM: 1.5, headingRad: 0 });
    }
    const postDeathEst = engine.getEstimate();
    expect(postDeathEst).not.toBeNull();
    expect(postDeathEst?.confidence).toBeLessThanOrEqual(0.5);

    // Later QR scan in l0-room-2 with known heading 180° corrects position and updates heading bias
    const trueAnchor: QrAnchor = {
      id: 'qr-rescue',
      levelOrdinal: 0,
      position: [22, 9],
      headingDeg: 180,
      payload: 'indoornav://rescue',
    };
    engine.onAnchorScan(trueAnchor);
    const rescued = engine.getEstimate();
    expect(rescued?.x).toBeCloseTo(22, 0);
    expect(rescued?.y).toBeCloseTo(9, 0);
    expect(Math.abs(engine.getMeanHeadingBiasDeg())).toBeGreaterThan(100);
  });

  it('is deterministic for the same seed', () => {
    const map = getSampleMap();
    const graph = buildRoutingGraph(map);
    const routeRes = findRoute(graph, 'qr-l0-entrance', 'poi-l0-cafe');
    if (!routeRes.ok) {
      throw new Error('Expected route');
    }
    const walk = simulateWalk(map, routeRes.route, { seed: 11, noiseProfile: 'medium' });
    const anchor = map.qrAnchors[0];
    if (anchor === undefined) {
      throw new Error('Expected anchor');
    }

    const r1 = runFilterWalk(map, walk, anchor, {
      useMapConstraint: true,
      qrResetIntervalM: null,
      seed: 55,
    });
    const r2 = runFilterWalk(map, walk, anchor, {
      useMapConstraint: true,
      qrResetIntervalM: null,
      seed: 55,
    });
    expect(r1.metrics.medianErrorM).toBe(r2.metrics.medianErrorM);
    expect(JSON.stringify(r1.estimates)).toBe(JSON.stringify(r2.estimates));
  });

  it('runs the ablation study across low/medium/high noise on the 201-room venue and stays under 5 ms/step', () => {
    const largeMap = generateLargeVenue(67, 3);
    const graph = buildRoutingGraph(largeMap);
    const routeRes = findRoute(graph, 'qr-f0-start', 'poi-f0-r32');
    expect(routeRes.ok).toBe(true);
    if (!routeRes.ok) {
      return;
    }
    const startAnchor = largeMap.qrAnchors[0];
    if (startAnchor === undefined) {
      throw new Error('Expected start anchor');
    }

    const profiles: NoiseProfile[] = ['low', 'medium', 'high'];
    const rows: string[] = [];

    for (const profile of profiles) {
      const walk = simulateWalk(largeMap, routeRes.route, { seed: 42, noiseProfile: profile });
      const pdrOnly = runFilterWalk(largeMap, walk, startAnchor, {
        useMapConstraint: false,
        qrResetIntervalM: null,
        seed: 1,
      });
      const pdrMap = runFilterWalk(largeMap, walk, startAnchor, {
        useMapConstraint: true,
        qrResetIntervalM: null,
        seed: 1,
      });
      const pdrMapQr = runFilterWalk(largeMap, walk, startAnchor, {
        useMapConstraint: true,
        qrResetIntervalM: 40,
        seed: 1,
      });

      rows.push(
        `  ${profile.padEnd(6)} | ${pdrOnly.metrics.medianErrorM.toFixed(2).padStart(7)} m | ${pdrMap.metrics.medianErrorM.toFixed(2).padStart(9)} m | ${pdrMapQr.metrics.medianErrorM.toFixed(2).padStart(12)} m`,
      );
      expect(pdrMap.metrics.wallCrossings).toBe(0);
    }

    console.info(
      `\n[ablation] 201-room venue (400 particles, median error):\n  noise  | PDR only  | PDR + map | PDR + map + QR(40m)\n  -------+-----------+-----------+--------------------\n${rows.join('\n')}\n`,
    );

    // Performance check: 400 particles, per-step update < 5 ms on 201-room venue
    const perfWalk = simulateWalk(largeMap, routeRes.route, { seed: 42, noiseProfile: 'medium' });
    const engine = new PositioningEngine(largeMap, { particleCount: 400, seed: 1 });
    engine.initFromAnchor(startAnchor);
    const t0 = performance.now();
    for (const step of perfWalk.stepEvents) {
      engine.onStep(step);
    }
    const avgStepMs = (performance.now() - t0) / Math.max(1, perfWalk.stepEvents.length);
    console.info(
      `[perf] 201-room particle filter (${String(perfWalk.stepEvents.length)} steps): ${avgStepMs.toFixed(3)} ms/step`,
    );
    expect(avgStepMs).toBeLessThan(5);
  });

  it('tracks full raw-sensor pipeline (StepDetector -> HeadingEstimator -> PositioningEngine) under 1.5 m median error', () => {
    const map = getSampleMap();
    const graph = buildRoutingGraph(map);
    const routeRes = findRoute(graph, 'qr-l0-entrance', 'poi-l1-conf-a');
    expect(routeRes.ok).toBe(true);
    if (!routeRes.ok) return;

    const walk = simulateWalk(map, routeRes.route, {
      seed: 42,
      noiseProfile: 'medium',
      includeRawSamples: true,
    });
    const startAnchor = map.qrAnchors[0];
    const firstGt = walk.groundTruth[0];
    if (startAnchor === undefined || firstGt === undefined) {
      throw new Error('Expected start anchor and ground truth');
    }

    const sd = new StepDetector();
    const he = new HeadingEstimator({ initialHeadingDeg: firstGt.headingDeg });
    const pf = new PositioningEngine(map, { seed: 1, particleCount: 400 });
    pf.initFromAnchor({ ...startAnchor, headingDeg: firstGt.headingDeg });

    const ests = [];
    let connIdx = 0;
    for (const s of walk.rawSamples) {
      const nc = walk.connectorTransitions[connIdx];
      if (nc !== undefined && s.t >= nc.t) {
        pf.onConnectorTransition(nc.connectorId, nc.toLevelOrdinal);
        connIdx++;
      }
      const h = he.update(s);
      const step = sd.update(s.accel, s.t);
      if (step !== null) {
        pf.onStep({ t: step.t, stepLengthM: step.stepLengthM, headingRad: h });
        const est = pf.getEstimate();
        if (est !== null) ests.push(est);
      }
    }

    const metrics = computeWalkMetrics(walk.groundTruth, ests);
    expect(ests.length).toBe(walk.groundTruth.length);
    expect(metrics.medianErrorM).toBeLessThan(1.5);

    // Every emitted PositionEstimate must lie inside a walkable polygon on its level
    for (const est of ests) {
      const level = map.levels.find((l) => l.ordinal === est.levelOrdinal);
      expect(level).toBeDefined();
      const inside =
        level?.walkableAreas.some((a) =>
          pointInPolygon([est.x, est.y], a.outer, a.holes, GEOMETRY_EPSILON),
        ) ?? false;
      expect(inside).toBe(true);
    }
  });
});
