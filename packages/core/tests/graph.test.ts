import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import { buildRoutingGraph, parseVenueMap, SCHEMA_VERSION } from '../src/index.js';
import type { VenueMap } from '../src/index.js';

function getFixture(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

describe('buildRoutingGraph', () => {
  it('builds a JSON-serializable graph with venue metadata', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);

    expect(graph.schemaVersion).toBe(SCHEMA_VERSION);
    expect(graph.mapId).toBe(map.id);
    expect(graph.mapVersion).toBe(map.schemaVersion);
    expect(graph.nodes.length).toBeGreaterThan(0);

    // Round-trip through JSON
    const roundTripped = JSON.parse(JSON.stringify(graph)) as typeof graph;
    expect(roundTripped.nodes.length).toBe(graph.nodes.length);
    expect(roundTripped.poiNodeIds).toEqual(graph.poiNodeIds);
  });

  it('produces identical graphs across repeated calls (deterministic)', () => {
    const map = getFixture();
    const g1 = buildRoutingGraph(map);
    const g2 = buildRoutingGraph(map);
    expect(JSON.stringify(g1)).toBe(JSON.stringify(g2));
  });

  it('adds inset portal endpoints and intermediate nodes along long shared edges', () => {
    const map = getFixture();
    const graph = buildRoutingGraph(map);
    // l0-lobby and l0-corridor share a 4 m edge at x=10, y=2..6 -> inset endpoints + midpoint
    const l0Portals = graph.nodes.filter(
      (n) => n.kind === 'portal' && n.levelOrdinal === 0 && n.areaIds.includes('l0-lobby'),
    );
    expect(l0Portals.length).toBeGreaterThanOrEqual(3);
  });
});
