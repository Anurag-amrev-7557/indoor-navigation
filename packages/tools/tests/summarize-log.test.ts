import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPLAY_SCHEMA_VERSION, serializeReplayLog } from '@indoor-nav/core';
import type { ReplayEvent, ReplayHeader } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import { summarizeLog } from '../src/summarize-log.js';

function buildSyntheticLogWithGap(): string {
  const header: ReplayHeader = {
    type: 'header',
    schemaVersion: REPLAY_SCHEMA_VERSION,
    deviceModel: 'Pixel 8',
    platform: 'android',
    normalizerVersion: '1.0.0',
    carryMode: 'held in front',
    mapId: 'venue-sample-building',
    mapVersion: '1.0.0',
    sampleRateHz: 50,
    calibration: {
      gravitySignZ: -1,
      gravityMean: [0, 0, -9.81],
      gyroBiasRadPerSec: [0, 0, 0],
      durationSec: 3.0,
    },
  };

  const events: ReplayEvent[] = [
    { type: 'orientation', t: 0.0, alpha: 270, beta: 0, gamma: 0, absolute: true },
    ...Array.from({ length: 150 }, (_, i) => {
      // Introduce a 250 ms gap after sample 50
      const t = i >= 50 ? i * 0.02 + 0.25 : i * 0.02;
      return {
        type: 'motion' as const,
        t,
        accelIncludingGravity: [0, 0, 9.81 + 2.5 * Math.sin(2 * Math.PI * 1.8 * t)] as [
          number,
          number,
          number,
        ],
        rotationRateDegPerSec: [1.0, 0, 0] as [number, number, number],
      };
    }),
  ];

  return serializeReplayLog(header, events);
}

describe('summarize-log', () => {
  it('computes map-free sensor diagnostics and flags gaps > 100 ms', () => {
    const ndjson = buildSyntheticLogWithGap();
    const summary = summarizeLog(ndjson);

    expect(summary.sampleCount).toBe(150);
    expect(summary.header.platform).toBe('android');
    expect(summary.detectedStepCount).toBeGreaterThanOrEqual(3);
    expect(summary.meanStepIntervalSec).not.toBeNull();
    expect(summary.compassCount).toBeGreaterThan(0);
    expect(summary.anomalies.gapsOver100Ms).toHaveLength(1);
    expect(summary.anomalies.gapsOver100Ms[0]?.gapMs).toBeGreaterThan(100);
    expect(summary.anomalies.nonFiniteCount).toBe(0);
  });

  it('runs the compiled summarize-log CLI cleanly', () => {
    const ndjson = buildSyntheticLogWithGap();
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'indoornav-sum-'));
    try {
      const logPath = path.join(tmpDir, 'walk.ndjson');
      writeFileSync(logPath, ndjson, 'utf-8');
      const cliPath = path.resolve(import.meta.dirname, '../dist/summarize-log-cli.js');
      const stdout = execFileSync(process.execPath, [cliPath, logPath], { encoding: 'utf-8' });
      expect(stdout).toContain('=== Log Summary');
      expect(stdout).toContain('gaps>100ms=1');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
