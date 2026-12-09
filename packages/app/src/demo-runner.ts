import {
  NavSession,
  buildRoutingGraph,
  findRoute,
  formatQrPayload,
  parseQrPayload,
  simulateWalk,
} from '@indoor-nav/core';
import type { NavUiSnapshot, RawSensorSample, VenueMap } from '@indoor-nav/core';

/**
 * A single timed action in a simulated demo walk.
 */
export type DemoAction =
  | { kind: 'sample'; sample: RawSensorSample }
  | { kind: 'connector'; connectorId: string; toLevelOrdinal: number; t: number };

/**
 * Pure playback controller that drives `NavSession` with a realistic simulated walk,
 * including a deliberate 3-step wrong turn (triggering automatic `rerouteFrom`)
 * and multi-floor connector transition.
 */
export class DemoWalkRunner {
  readonly session: NavSession;
  private readonly actions: DemoAction[] = [];
  private cursor = 0;

  constructor(
    map: VenueMap,
    options?: {
      startAnchorId?: string;
      destinationPoiId?: string;
      seed?: number;
    },
  ) {
    const graph = buildRoutingGraph(map);
    this.session = new NavSession(map, { graph, seed: options?.seed ?? 7 });

    const startAnchor =
      (options?.startAnchorId !== undefined
        ? map.qrAnchors.find((a) => a.id === options.startAnchorId)
        : undefined) ?? map.qrAnchors[0];

    const allPois = map.levels.flatMap((l) =>
      l.pois.map((p) => ({ levelOrdinal: l.ordinal, id: p.id })),
    );
    const destPoiId =
      options?.destinationPoiId ??
      allPois.find((p) => startAnchor !== undefined && p.levelOrdinal !== startAnchor.levelOrdinal)
        ?.id ??
      allPois[allPois.length - 1]?.id;

    if (startAnchor === undefined || destPoiId === undefined) {
      return;
    }

    const payload =
      parseQrPayload(startAnchor.payload) !== null
        ? startAnchor.payload
        : formatQrPayload(map.id, startAnchor.id);
    this.session.onQrScanned(payload, 0);
    const initSnap = this.session.setDestination(destPoiId);
    const route = initSnap.route;
    if (route === null) {
      return;
    }

    // Phase 1: Walk 2 steps along initial route, then inject 4 off-route steps (south) to trigger reroute
    let t = 0.02;
    const addStepSamples = (headingDeg: number, durationSec: number): void => {
      const steps = Math.round(durationSec / 0.02);
      for (let i = 0; i < steps; i++) {
        t += 0.02;
        const phase = (2 * Math.PI * (i % 27)) / 27;
        this.actions.push({
          kind: 'sample',
          sample: {
            t,
            accel: [0, 0, -9.81 - 2.4 * Math.sin(phase)],
            gyro: [0, 0, 0],
            gravity: [0, 0, -9.81],
            compassHeadingDeg: headingDeg,
          },
        });
      }
    };

    // Walk 2 steps (~1.1 s) east, then 4 steps (~2.2 s) south (deliberate wrong turn)
    addStepSamples(startAnchor.headingDeg, 1.1);
    addStepSamples(180, 2.2);

    // Phase 2: Recompute clean route from approximate detour position and simulate the rest of the walk
    const detourRes = findRoute(
      graph,
      {
        levelOrdinal: startAnchor.levelOrdinal,
        x: startAnchor.position[0] + 1.5,
        y: Math.max(0.5, startAnchor.position[1] - 2.0),
      },
      destPoiId,
    );
    const mainRoute = detourRes.ok ? detourRes.route : route;
    const walk = simulateWalk(map, mainRoute, {
      seed: 42,
      noiseProfile: 'low',
      includeRawSamples: true,
    });

    let connIdx = 0;
    const baseT = t;
    for (const s of walk.rawSamples) {
      const nc = walk.connectorTransitions[connIdx];
      if (nc !== undefined && s.t >= nc.t) {
        this.actions.push({
          kind: 'connector',
          connectorId: nc.connectorId,
          toLevelOrdinal: nc.toLevelOrdinal,
          t: baseT + nc.t,
        });
        connIdx++;
      }
      this.actions.push({
        kind: 'sample',
        sample: { ...s, t: baseT + s.t },
      });
    }
    while (connIdx < walk.connectorTransitions.length) {
      const nc = walk.connectorTransitions[connIdx];
      if (nc !== undefined) {
        this.actions.push({
          kind: 'connector',
          connectorId: nc.connectorId,
          toLevelOrdinal: nc.toLevelOrdinal,
          t: baseT + nc.t,
        });
      }
      connIdx++;
    }
  }

  get totalActions(): number {
    return this.actions.length;
  }

  get isDone(): boolean {
    return this.cursor >= this.actions.length;
  }

  /**
   * Executes the next `count` actions and returns the latest `NavUiSnapshot`.
   */
  advance(count = 1): { done: boolean; snapshot: NavUiSnapshot } {
    for (let i = 0; i < count && this.cursor < this.actions.length; i++) {
      const act = this.actions[this.cursor++];
      if (act === undefined) break;
      if (act.kind === 'sample') {
        this.session.onSensorSample(act.sample);
      } else {
        this.session.confirmLevelChange(act.connectorId, act.toLevelOrdinal, act.t);
      }
    }
    return { done: this.isDone, snapshot: this.session.getSnapshot() };
  }
}
