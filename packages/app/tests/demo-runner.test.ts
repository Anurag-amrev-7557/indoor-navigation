import { parseVenueMap } from '@indoor-nav/core';
import type { VenueMap } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import { DemoWalkRunner } from '../src/demo-runner.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('DemoWalkRunner', () => {
  it('runs a multi-floor demo walk with wrong-turn detour, level change, and arrival', () => {
    const map = getSampleMap();
    const runner = new DemoWalkRunner(map, {
      startAnchorId: 'qr-l0-entrance',
      destinationPoiId: 'poi-l1-conf-a',
      seed: 7,
    });

    expect(runner.totalActions).toBeGreaterThan(50);

    let sawLevel1 = false;
    let lastSnap = runner.advance(1).snapshot;
    while (!runner.isDone) {
      lastSnap = runner.advance(5).snapshot;
      if (lastSnap.estimate?.levelOrdinal === 1) {
        sawLevel1 = true;
      }
    }

    expect(lastSnap.debug.stepCount).toBeGreaterThan(10);
    expect(sawLevel1).toBe(true);
    expect(lastSnap.route).not.toBeNull();
  });
});
