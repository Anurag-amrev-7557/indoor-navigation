import { parseVenueMap } from '@indoor-nav/core';
import type { VenueMap } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import { computeRoutePreview, findEntityLocation } from '../src/inspector.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('inspector (M3 validation jump & route preview)', () => {
  it('resolves entity locations across levels for click-to-jump', () => {
    const map = getSampleMap();
    const areaLoc = findEntityLocation(map, 'l1-room-1');
    expect(areaLoc?.levelOrdinal).toBe(1);
    expect(areaLoc?.center[0]).toBeCloseTo(14);
    expect(areaLoc?.center[1]).toBeCloseTo(9);

    const connLoc = findEntityLocation(map, 'conn-lift-main', 1);
    expect(connLoc?.levelOrdinal).toBe(1);
  });

  it('computes a multi-level route preview between two POIs', () => {
    const map = getSampleMap();
    const res = computeRoutePreview(map, 'poi-l0-lobby', 'poi-l1-conf-a');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.route.legs.length).toBe(2);
      expect(res.route.steps.length).toBeGreaterThan(2);
    }
  });
});
