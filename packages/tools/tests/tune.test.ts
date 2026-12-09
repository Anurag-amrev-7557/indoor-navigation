import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPLAY_SCHEMA_VERSION, parseVenueMap, serializeReplayLog } from '@indoor-nav/core';
import type { ReplayEvent, ReplayHeader, VenueMap } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import { tuneParameters } from '../src/tune.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

function makeWalk(map: VenueMap): string {
  const header: ReplayHeader = {
    type: 'header',
    schemaVersion: REPLAY_SCHEMA_VERSION,
    deviceModel: 'Pixel 8',
    platform: 'android',
    normalizerVersion: '1.0.0',
    carryMode: 'held in front',
    mapId: map.id,
    mapVersion: map.schemaVersion,
    sampleRateHz: 50,
    calibration: {
      gravitySignZ: -1,
      gravityMean: [0, 0, -9.81],
      gyroBiasRadPerSec: [0, 0, 0],
      durationSec: 3.0,
    },
  };

  const events: ReplayEvent[] = [
    { type: 'anchor', t: 0, anchorId: 'qr-l0-entrance' },
    { type: 'checkpoint', t: 0.1, poiId: 'poi-l0-lobby' },
    { type: 'orientation', t: 0.1, alpha: 270, beta: 0, gamma: 0, absolute: true },
    ...Array.from({ length: 100 }, (_, i) => {
      const t = 0.2 + i * 0.02;
      return {
        type: 'motion' as const,
        t,
        accelIncludingGravity: [0, 0, 9.81 + 2.5 * Math.sin(2 * Math.PI * 1.8 * t)] as [
          number,
          number,
          number,
        ],
        rotationRateDegPerSec: [0, 0, 0] as [number, number, number],
      };
    }),
    { type: 'checkpoint', t: 2.2, poiId: 'poi-l0-lobby' },
  ];
  return serializeReplayLog(header, events);
}

describe('tune', () => {
  it('runs LOO-CV over 5 seeds on synthetic logs and enforces conservative recommendation threshold', () => {
    const map = getSampleMap();
    const res = tuneParameters(
      [
        { fileName: 'a.ndjson', ndjson: makeWalk(map) },
        { fileName: 'b.ndjson', ndjson: makeWalk(map) },
      ],
      map,
    );

    expect(res.cvStrategy).toBe('leave-one-out');
    expect(res.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(res.candidates).toHaveLength(9);
    expect(typeof res.recommended).toBe('boolean');
    expect(res.recommendationMessage.length).toBeGreaterThan(0);
  });

  it('runs the compiled tune CLI and writes tuned-params.json', () => {
    const map = getSampleMap();
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'indoornav-tune-'));
    try {
      const logsDir = path.join(tmpDir, 'logs');
      execFileSync('mkdir', ['-p', logsDir]);
      writeFileSync(path.join(logsDir, 'r1.ndjson'), makeWalk(map));
      writeFileSync(path.join(logsDir, 'r2.ndjson'), makeWalk(map));
      const mapPath = path.join(tmpDir, 'map.json');
      writeFileSync(mapPath, JSON.stringify(sampleBuilding));
      const outPath = path.join(tmpDir, 'tuned-params.json');

      const cliPath = path.resolve(import.meta.dirname, '../dist/tune-cli.js');
      const stdout = execFileSync(process.execPath, [cliPath, logsDir, mapPath, '--out', outPath], {
        encoding: 'utf-8',
      });

      expect(stdout).toContain('=== Tune (leave-one-out');
      expect(existsSync(outPath)).toBe(true);
      const parsed = JSON.parse(readFileSync(outPath, 'utf-8')) as { cvStrategy: string };
      expect(parsed.cvStrategy).toBe('leave-one-out');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
