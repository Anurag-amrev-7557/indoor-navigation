import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import {
  REPLAY_SCHEMA_VERSION,
  SCHEMA_VERSION,
  normalizeLog,
  parseReplayLog,
  parseVenueMap,
  replayLog,
  serializeReplayLog,
} from '../src/index.js';
import type { ReplayEvent, ReplayHeader, VenueMap } from '../src/index.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

describe('replay', () => {
  it('serializes, parses, and replays NDJSON logs with header and checkpoints', () => {
    const map = getSampleMap();
    const header: ReplayHeader = {
      type: 'header',
      schemaVersion: SCHEMA_VERSION,
      deviceModel: 'Pixel 8',
      mapId: map.id,
      mapVersion: map.schemaVersion,
      sampleRateHz: 50,
    };

    const events: ReplayEvent[] = [
      { type: 'anchor', t: 0, anchorId: 'qr-l0-entrance' },
      ...Array.from({ length: 150 }, (_, i) => {
        const t = (i + 1) * 0.02;
        return {
          type: 'sample' as const,
          t,
          accel: [0, 0, -9.81 - 2.5 * Math.sin(2 * Math.PI * 1.8 * t)] as [number, number, number],
          gyro: [0, 0, 0] as [number, number, number],
          gravity: [0, 0, -9.81] as [number, number, number],
          compassHeadingDeg: 90,
        };
      }),
      { type: 'checkpoint', t: 3.0, poiId: 'poi-l0-lobby' },
    ];

    const ndjson = serializeReplayLog(header, events);
    const parsed = parseReplayLog(ndjson);
    expect(parsed.header.deviceModel).toBe('Pixel 8');
    expect(parsed.events).toHaveLength(events.length);

    const result = replayLog(parsed, map, { particleFilter: { seed: 42 } });
    expect(result.estimates.length).toBeGreaterThan(1);
    expect(result.checkpoints).toHaveLength(1);
    expect(result.finalEstimate).not.toBeNull();
  });

  it('parses and replays v2.0.0 raw motion/orientation logs while staying backward-compatible with v1.0.0', () => {
    const map = getSampleMap();
    const header: ReplayHeader = {
      type: 'header',
      schemaVersion: REPLAY_SCHEMA_VERSION,
      deviceModel: 'iPhone 15',
      platform: 'ios',
      normalizerVersion: '1.0.0',
      carryMode: 'held in front',
      mapId: map.id,
      mapVersion: map.schemaVersion,
      sampleRateHz: 50,
      calibration: {
        gravitySignZ: 1,
        gravityMean: [0, 0, -9.81],
        gyroBiasRadPerSec: [0, 0, 0],
        durationSec: 3.0,
      },
    };

    const events: ReplayEvent[] = [
      { type: 'anchor', t: 0, anchorId: 'qr-l0-entrance' },
      {
        type: 'orientation',
        t: 0.01,
        alpha: 270,
        beta: 0,
        gamma: 0,
        absolute: false,
        webkitCompassHeading: 90,
      },
      ...Array.from({ length: 120 }, (_, i) => {
        const t = (i + 1) * 0.02;
        return {
          type: 'motion' as const,
          t,
          accelIncludingGravity: [0, 0, -9.81 - 2.5 * Math.sin(2 * Math.PI * 1.8 * t)] as [
            number,
            number,
            number,
          ],
          rotationRateDegPerSec: [0, 0, 0] as [number, number, number],
        };
      }),
      { type: 'checkpoint', t: 2.4, poiId: 'poi-l0-lobby' },
    ];

    const parsed = parseReplayLog(serializeReplayLog(header, events));
    const normalized = normalizeLog(parsed);
    expect(normalized.timeline.some((e) => e.type === 'sample')).toBe(true);

    const result = replayLog(parsed, map, { particleFilter: { seed: 42 } });
    expect(result.stepCount).toBeGreaterThan(2);
    expect(result.checkpoints).toHaveLength(1);
  });
});
