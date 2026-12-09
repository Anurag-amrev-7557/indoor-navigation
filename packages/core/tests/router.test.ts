import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import {
  buildRoutingGraph,
  findRoute,
  parseVenueMap,
  rerouteFrom,
  segmentInsidePolygon,
} from '../src/index.js';
import type { VenueMap } from '../src/index.js';

function getFixture(): VenueMap {
  const parsed = parseVenueMap(structuredCloneFixture());
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

function structuredCloneFixture(): unknown {
  return JSON.parse(JSON.stringify(sampleBuilding)) as unknown;
}

describe('router', () => {
  it('computes exact shortest path on a hand-computed single-floor case', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);

    // Direct unobstructed path inside l0-lobby from (1, 1) to (8, 1) = 7 m
    const res = findRoute(
      graph,
      { levelOrdinal: 0, x: 1, y: 1 },
      { levelOrdinal: 0, x: 8, y: 1 },
      { walkingSpeedMps: 1.4 },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.route.totalDistanceM).toBeCloseTo(7, 4);
      expect(res.route.estimatedSeconds).toBeCloseTo(7 / 1.4, 4);
      expect(res.route.snapped).toBe(false);
    }
  });

  it('keeps every route segment inside walkable areas for all POI pairs in the fixture', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);
    const poiIds = Object.keys(graph.poiNodeIds);

    for (const fromId of poiIds) {
      for (const toId of poiIds) {
        if (fromId === toId) {
          continue;
        }
        const res = findRoute(graph, fromId, toId);
        expect(res.ok).toBe(true);
        if (!res.ok) {
          continue;
        }
        for (const leg of res.route.legs) {
          const areas = graph.walkableAreasByLevel[leg.levelOrdinal] ?? [];
          for (let i = 0; i < leg.points.length - 1; i++) {
            const a = leg.points[i];
            const b = leg.points[i + 1];
            if (a === undefined || b === undefined) {
              continue;
            }
            const insideAny = areas.some((area) =>
              segmentInsidePolygon(a, b, area.outer, area.holes),
            );
            expect(insideAny).toBe(true);
          }
        }
      }
    }
  });

  it('computes multi-level routes between POIs on different floors', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);
    const res = findRoute(graph, 'poi-l0-lobby', 'poi-l1-conf-a');

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.route.legs.length).toBe(2);
      expect(res.route.legs[0]?.levelOrdinal).toBe(0);
      expect(res.route.legs[1]?.levelOrdinal).toBe(1);
      expect(res.route.steps.some((s) => s.kind === 'connector')).toBe(true);
    }
  });

  it('never uses stairs under accessibleOnly and returns ACCESSIBLE_ONLY hint when blocked', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);

    const accessibleRes = findRoute(graph, 'poi-l0-lobby', 'poi-l1-conf-a', {
      accessibleOnly: true,
    });
    expect(accessibleRes.ok).toBe(true);
    if (accessibleRes.ok) {
      const connectorStep = accessibleRes.route.steps.find((s) => s.kind === 'connector');
      expect(connectorStep?.connectorKind).toBe('lift');
    }

    // Remove lift so only stairs remain
    const stairsOnlyMap: VenueMap = {
      ...map,
      connectors: map.connectors.filter((c) => c.kind !== 'lift'),
    };
    const stairsOnlyGraph = buildRoutingGraph(stairsOnlyMap);
    const blockedRes = findRoute(stairsOnlyGraph, 'poi-l0-lobby', 'poi-l1-conf-a', {
      accessibleOnly: true,
    });

    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.error.code).toBe('NO_ROUTE_FOUND');
      expect(blockedRes.error.hint).toBe('ACCESSIBLE_ONLY');
    }
  });

  it('snaps arbitrary points within snapToleranceM and rejects points beyond tolerance', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);

    // 0.3 m outside l0-lobby (y = -0.3) -> snaps to (2, 0)
    const snappedRes = findRoute(graph, { levelOrdinal: 0, x: 2, y: -0.3 }, 'poi-l0-lobby', {
      snapToleranceM: 0.5,
    });
    expect(snappedRes.ok).toBe(true);
    if (snappedRes.ok) {
      expect(snappedRes.route.snapped).toBe(true);
      expect(snappedRes.route.snappedFrom?.snapped[0]).toBeCloseTo(2);
      expect(snappedRes.route.snappedFrom?.snapped[1]).toBeCloseTo(0);
    }

    // 2 m outside -> rejected
    const farRes = findRoute(graph, { levelOrdinal: 0, x: 2, y: -2 }, 'poi-l0-lobby', {
      snapToleranceM: 0.5,
    });
    expect(farRes.ok).toBe(false);
    if (!farRes.ok) {
      expect(farRes.error.code).toBe('POINT_OUTSIDE_WALKABLE_AREA');
    }
  });

  it('returns typed errors for unknown IDs and supports rerouteFrom without mutating graph', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);
    const nodeCountBefore = graph.nodes.length;

    const unknownRes = findRoute(graph, 'nonexistent-id', 'poi-l0-lobby');
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) {
      expect(unknownRes.error.code).toBe('UNKNOWN_ENDPOINT_ID');
    }

    const initial = findRoute(graph, 'qr-l0-entrance', 'poi-l1-eng');
    expect(initial.ok).toBe(true);
    if (initial.ok) {
      const rerouted = rerouteFrom(graph, initial.route, { levelOrdinal: 0, x: 15, y: 4 });
      expect(rerouted.ok).toBe(true);
      if (rerouted.ok) {
        expect(rerouted.route.destination).toBe('poi-l1-eng');
      }
    }

    expect(graph.nodes.length).toBe(nodeCountBefore);
  });

  it('is deterministic and computes all-pairs POI routes on fixture in under 1 s', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);
    const poiIds = Object.keys(graph.poiNodeIds);

    const r1 = findRoute(graph, 'poi-l0-cafe', 'poi-l1-eng');
    const r2 = findRoute(graph, 'poi-l0-cafe', 'poi-l1-eng');
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));

    const start = performance.now();
    for (const fromId of poiIds) {
      for (const toId of poiIds) {
        if (fromId !== toId) {
          const res = findRoute(graph, fromId, toId);
          expect(res.ok).toBe(true);
        }
      }
    }
    const elapsedMs = performance.now() - start;
    console.info(
      `[perf] sample-building all-pairs (${String(poiIds.length)} POIs): ${elapsedMs.toFixed(2)} ms`,
    );
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('respects directional connectors (up-only / down-only escalators)', () => {
    const upOnlyMap = getFixture();
    upOnlyMap.connectors = [
      {
        id: 'esc-up',
        kind: 'escalator',
        accessible: false,
        direction: 'up-only',
        nodes: [
          { levelOrdinal: 0, position: [10, 8] },
          { levelOrdinal: 1, position: [10, 8] },
        ],
      },
    ];
    const upGraph = buildRoutingGraph(upOnlyMap);
    const goingUp = findRoute(upGraph, 'poi-l0-lobby', 'poi-l1-conf-a');
    expect(goingUp.ok).toBe(true);

    const goingDown = findRoute(upGraph, 'poi-l1-conf-a', 'poi-l0-lobby');
    expect(goingDown.ok).toBe(false);
    if (!goingDown.ok) {
      expect(goingDown.error.code).toBe('NO_ROUTE_FOUND');
    }
  });
});
