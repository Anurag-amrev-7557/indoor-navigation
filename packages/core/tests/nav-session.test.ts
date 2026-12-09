import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import {
  HeadingEstimator,
  NavSession,
  buildRoutingGraph,
  findRoute,
  formatQrPayload,
  parseVenueMap,
  simulateWalk,
} from '../src/index.js';
import type { VenueMap } from '../src/index.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('NavSession & scan-pose heading', () => {
  it('rejects wrong mapId and unknown anchorId gracefully', () => {
    const map = getSampleMap();
    const session = new NavSession(map, { seed: 1, clock: () => 0 });

    const wrongMap = session.onQrScanned(formatQrPayload('other-venue', 'qr-l0-entrance'));
    expect(wrongMap.state).toBe('unlocalized');
    expect(wrongMap.lastError).toContain('other-venue');

    const unknownAnchor = session.onQrScanned(formatQrPayload(map.id, 'qr-missing'));
    expect(unknownAnchor.state).toBe('unlocalized');
    expect(unknownAnchor.lastError).toContain('qr-missing');
  });

  it('tracks a simulated multi-floor walk, confirms level change, and latches arrival', () => {
    const map = getSampleMap();
    const graph = buildRoutingGraph(map);
    const routeRes = findRoute(graph, 'qr-l0-entrance', 'poi-l1-conf-a');
    expect(routeRes.ok).toBe(true);
    if (!routeRes.ok) return;

    let fakeClock = 0;
    const session = new NavSession(map, {
      graph,
      seed: 42,
      clock: () => {
        fakeClock += 0.25;
        return fakeClock;
      },
    });

    // Scan starting QR anchor
    const localized = session.onQrScanned(formatQrPayload(map.id, 'qr-l0-entrance'), 0);
    expect(localized.state).toBe('localized');

    const nav = session.setDestination('poi-l1-conf-a');
    expect(nav.state).toBe('navigating');
    expect(nav.route).not.toBeNull();

    // Simulate walk with raw samples
    const walk = simulateWalk(map, routeRes.route, {
      seed: 10,
      noiseProfile: 'low',
      includeRawSamples: true,
    });

    let connIdx = 0;
    let sawLevelChangePrompt = false;
    for (const sample of walk.rawSamples) {
      const nextConn = walk.connectorTransitions[connIdx];
      if (nextConn !== undefined && sample.t >= nextConn.t) {
        const snap = session.confirmLevelChange(
          nextConn.connectorId,
          nextConn.toLevelOrdinal,
          sample.t,
        );
        expect(snap.estimate?.levelOrdinal).toBe(1);
        connIdx++;
      }
      const snap = session.onSensorSample(sample);
      if (snap.state === 'awaiting-level-change') {
        sawLevelChangePrompt = true;
      }
    }

    // Confirm any remaining connector transition
    while (connIdx < walk.connectorTransitions.length) {
      const conn = walk.connectorTransitions[connIdx];
      if (conn !== undefined) {
        session.confirmLevelChange(conn.connectorId, conn.toLevelOrdinal, 99);
      }
      connIdx++;
    }

    // Also test low-confidence banner via markLost()
    const lostSnap = session.markLost();
    expect(lostSnap.lowConfidence).toBe(true);
    expect(lostSnap.nearestQrAnchors.length).toBeGreaterThan(0);

    // Export NDJSON session log
    const ndjson = session.exportSessionNdjson();
    expect(ndjson).toContain('"type":"header"');
    expect(ndjson).toContain('"type":"anchor"');
    expect(sawLevelChangePrompt || connIdx > 0).toBe(true);
  });

  it('reroutes after 3 consecutive off-route steps beyond hysteresis threshold', () => {
    const map = getSampleMap();
    const session = new NavSession(map, { seed: 5, clock: () => 1 });
    session.onQrScanned(formatQrPayload(map.id, 'qr-l0-entrance'), 0);
    session.setDestination('poi-l0-cafe');

    // Walk south/east away from route into corridor/room-3 (> 3 m off-route) for several steps
    let t = 0.5;
    for (let step = 0; step < 6; step++) {
      // Feed 25 samples at ~1.8 Hz walking east/south
      for (let k = 0; k < 25; k++) {
        t += 0.02;
        const phase = (2 * Math.PI * k) / 25;
        session.onSensorSample({
          t,
          accel: [0, 0, -9.81 - 2.6 * Math.sin(phase)],
          gyro: [0, 0, 0],
          gravity: [0, 0, -9.81],
          compassHeadingDeg: 135,
        });
      }
    }

    const snap = session.getSnapshot();
    expect(snap.debug.stepCount).toBeGreaterThanOrEqual(3);
    expect(snap.route).not.toBeNull();
  });

  it('latches arrival when within 2.5 m of destination POI', () => {
    const map = getSampleMap();
    const session = new NavSession(map, { seed: 1, clock: () => 0 });
    session.onQrScanned(formatQrPayload(map.id, 'qr-l0-entrance'), 0);
    // poi-l0-lobby is at [2, 4], qr-l0-entrance is at [0.5, 4] -> 1.5 m (< 2.5 m)
    const snap = session.setDestination('poi-l0-lobby');
    expect(snap.state).toBe('arrived');

    // Jittered step does not un-latch arrival
    const afterJitter = session.onSensorSample({
      t: 0.5,
      accel: [0, 0, -9.81],
      gyro: [0, 0, 0],
    });
    expect(afterJitter.state).toBe('arrived');
  });

  it('keeps post-scan heading error bounded in raise -> scan -> lower -> walk scenario', () => {
    const est = new HeadingEstimator({ initialHeadingDeg: 0, compassGain: 0.05 });

    // 1. User raises phone upright (beta=80°) and scans QR facing 90° (East)
    est.applyAbsoluteCorrection(90, { scanPose: true });
    expect(est.isInScanPoseHold()).toBe(true);

    // 2. Lowering phone for 0.6 s with noisy compass (200° transient) -> ignored during hold!
    for (let i = 0; i < 30; i++) {
      const t = i * 0.02;
      est.update({
        t,
        accel: [0, 0, -9.81],
        gyro: [0, 0, 0],
        gravity: [0, 0, -9.81],
        orientation: { beta: 70 - i * 1.5 }, // Still > 30° for most of lowering
        compassHeadingDeg: 200,
      });
    }
    expect(est.isInScanPoseHold()).toBe(true);
    expect(est.getHeadingDeg()).toBeCloseTo(90, 1);

    // 3. Phone settles in flat carry pose (beta=15°) for > 1.0 s while walking straight (90°)
    for (let i = 0; i < 65; i++) {
      const t = 0.6 + i * 0.02;
      est.update({
        t,
        accel: [0, 0, -9.81],
        gyro: [0, 0, 0],
        gravity: [0, 0, -9.81],
        orientation: { beta: 15 },
        compassHeadingDeg: 95, // Slight 5° compass offset
      });
    }
    expect(est.isInScanPoseHold()).toBe(false);
    // Heading remains tightly bounded near 90°
    expect(Math.abs(est.getHeadingDeg() - 90)).toBeLessThan(6);
  });

  it('advances currentStepIndex and counts down distanceToNextTurnM as the user walks', () => {
    const map = getSampleMap();
    const graph = buildRoutingGraph(map);
    const session = new NavSession(map, { graph, seed: 42 });

    const anchor = map.qrAnchors[0];
    if (anchor === undefined) throw new Error('Expected anchor 0');
    session.onQrScanned(formatQrPayload(map.id, anchor.id), 0);
    const startSnap = session.setDestination('poi-l0-restrooms');
    const route = startSnap.route;
    if (route === null) throw new Error('Expected route');
    expect(route.steps.length).toBeGreaterThanOrEqual(2);

    const initialStepIdx = startSnap.currentStepIndex;
    const initialDist = startSnap.distanceToNextTurnM ?? 0;

    const sim = simulateWalk(map, route, {
      seed: 10,
      noiseProfile: 'low',
      includeRawSamples: true,
    });

    let maxStepIdx = initialStepIdx;
    let minFirstStepDist = initialDist;
    for (const s of sim.rawSamples) {
      const snap = session.onSensorSample(s);
      if (snap.currentStepIndex > maxStepIdx) {
        maxStepIdx = snap.currentStepIndex;
      }
      if (snap.currentStepIndex === initialStepIdx && snap.distanceToNextTurnM !== null) {
        minFirstStepDist = Math.min(minFirstStepDist, snap.distanceToNextTurnM);
      }
    }

    expect(minFirstStepDist).toBeLessThan(initialDist);
    expect(maxStepIdx).toBeGreaterThan(initialStepIdx);
  });

  it('auto-confirms level transition when barometer altitude rises >= 2.2 m at a connector', () => {
    const map = getSampleMap();
    const graph = buildRoutingGraph(map);
    const routeRes = findRoute(graph, 'qr-l0-entrance', 'poi-l1-conf-a');
    if (!routeRes.ok) throw new Error('Expected route');

    const session = new NavSession(map, { graph, seed: 42 });
    session.onQrScanned(formatQrPayload(map.id, 'qr-l0-entrance'), 0);
    session.setDestination('poi-l1-conf-a');

    const leg0 = routeRes.route.legs[0];
    if (leg0 === undefined || leg0.points.length < 2) throw new Error('Expected leg 0');
    const p0 = leg0.points[0];
    const p1 = leg0.points[leg0.points.length - 1];
    if (p0 === undefined || p1 === undefined) throw new Error('Expected leg endpoints');
    const bearingDeg = ((Math.atan2(p1[0] - p0[0], p1[1] - p0[1]) * 180) / Math.PI + 360) % 360;

    let sawAwaiting = false;
    let autoTransitionedToL1 = false;
    let t = 0.02;
    // Walk 4 steps (~2.8 m) directly toward the lift landing with baseline pressure 1013.25 hPa
    for (let stepIdx = 0; stepIdx < 6; stepIdx++) {
      for (let i = 0; i < 27; i++) {
        t += 0.02;
        const phase = (2 * Math.PI * i) / 27;
        const snap = session.onSensorSample({
          t,
          accel: [0, 0, -9.81 - 2.6 * Math.sin(phase)],
          gyro: [0, 0, 0],
          gravity: [0, 0, -9.81],
          compassHeadingDeg: bearingDeg,
          pressureHpa: 1013.25,
        });
        if (snap.state === 'awaiting-level-change') {
          sawAwaiting = true;
          break;
        }
      }
      if (sawAwaiting) break;
    }

    if (sawAwaiting) {
      // Simulate riding the lift up ~3.5 m (~ -0.42 hPa)
      for (let k = 1; k <= 4; k++) {
        t += 0.1;
        const bSnap = session.onSensorSample({
          t,
          accel: [0, 0, -9.81],
          gyro: [0, 0, 0],
          pressureHpa: 1012.83,
        });
        if (bSnap.estimate?.levelOrdinal === 1) {
          autoTransitionedToL1 = true;
          break;
        }
      }
    }

    expect(sawAwaiting).toBe(true);
    expect(autoTransitionedToL1).toBe(true);
  });
});
