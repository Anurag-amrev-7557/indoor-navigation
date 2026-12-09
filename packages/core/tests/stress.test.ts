import { describe, expect, it } from 'vitest';
import { buildRoutingGraph, findRoute } from '../src/index.js';
import { generateLargeVenue } from './fixtures/large-venue.js';

describe('large-venue stress test (~200 rooms, 3 floors)', () => {
  it('builds the routing graph under 10 s and reports median route time', () => {
    const venue = generateLargeVenue(67, 3);

    const buildStart = performance.now();
    const graph = buildRoutingGraph(venue);
    const buildMs = performance.now() - buildStart;

    const poiIds = Object.keys(graph.poiNodeIds);
    expect(poiIds.length).toBe(201);
    expect(buildMs).toBeLessThan(10_000);

    // Sample 30 cross-floor and same-floor POI pairs
    const routeTimesMs: number[] = [];
    for (let i = 0; i < 30; i++) {
      const fromId = poiIds[(i * 7) % poiIds.length];
      const toId = poiIds[(i * 19 + 100) % poiIds.length];
      if (fromId === undefined || toId === undefined || fromId === toId) {
        continue;
      }
      const t0 = performance.now();
      const res = findRoute(graph, fromId, toId);
      routeTimesMs.push(performance.now() - t0);
      expect(res.ok).toBe(true);
    }

    routeTimesMs.sort((a, b) => a - b);
    const medianMs = routeTimesMs[Math.floor(routeTimesMs.length / 2)] ?? 0;

    console.info(
      `[stress] 201-room 3-floor venue: build=${buildMs.toFixed(1)} ms, nodes=${String(graph.nodes.length)}, medianRoute=${medianMs.toFixed(2)} ms`,
    );
  });
});
