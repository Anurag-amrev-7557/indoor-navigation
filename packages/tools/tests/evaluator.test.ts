import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import { REPLAY_SCHEMA_VERSION, parseVenueMap, serializeReplayLog } from '@indoor-nav/core';
import type { ReplayEvent, ReplayHeader, VenueMap } from '@indoor-nav/core';
import { evaluateLog } from '../src/evaluator.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

function buildSyntheticV2Log(map: VenueMap): string {
  const header: ReplayHeader = {
    type: 'header',
    schemaVersion: REPLAY_SCHEMA_VERSION,
    deviceModel: 'Synthetic Phone',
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
    ...Array.from({ length: 400 }, (_, i) => {
      const t = 0.2 + i * 0.02;
      return {
        type: 'motion' as const,
        t,
        accelIncludingGravity: [0, 0, 9.81 + 2.6 * Math.sin(2 * Math.PI * 1.8 * t)] as [
          number,
          number,
          number,
        ],
        rotationRateDegPerSec: [0, 0, 0] as [number, number, number],
      };
    }),
    { type: 'checkpoint', t: 8.2, poiId: 'poi-l0-cafe' },
  ];

  return serializeReplayLog(header, events);
}

describe('evaluator & eval-log CLI', () => {
  it('evaluates a synthetic v2 log with ablation metrics, stride factor, CSV, and SVG', () => {
    const map = getSampleMap();
    const ndjson = buildSyntheticV2Log(map);
    const report = evaluateLog(ndjson, map, 1);

    expect(report.detectedSteps).toBeGreaterThan(5);
    expect(report.expectedDistanceM).toBeGreaterThan(10);
    expect(report.strideCalibrationFactor).toBeGreaterThan(0);
    expect(report.pdrPlusMapPlusQr.checkpointErrors).toHaveLength(2);
    expect(report.pathCsv).toContain('t,levelOrdinal,x,y');
    expect(report.overlaySvg).toContain('<svg');
    expect(report.overlaySvg).toContain('<polyline');
  });

  it('runs the compiled eval-log CLI on a synthetic log and writes CSV + SVG files', () => {
    const map = getSampleMap();
    const ndjson = buildSyntheticV2Log(map);
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'indoornav-eval-'));

    try {
      const logPath = path.join(tmpDir, 'walk.ndjson');
      const mapPath = path.join(tmpDir, 'map.json');
      writeFileSync(logPath, ndjson, 'utf-8');
      writeFileSync(mapPath, JSON.stringify(sampleBuilding), 'utf-8');

      const cliPath = path.resolve(import.meta.dirname, '../dist/eval-log.js');
      const stdout = execFileSync(process.execPath, [cliPath, logPath, mapPath, '--seed', '1'], {
        encoding: 'utf-8',
      });

      expect(stdout).toContain('=== Evaluation Report');
      expect(stdout).toContain('strideScale=');
      expect(existsSync(path.join(tmpDir, 'walk.path.csv'))).toBe(true);
      expect(existsSync(path.join(tmpDir, 'walk.overlay.svg'))).toBe(true);
      expect(readFileSync(path.join(tmpDir, 'walk.overlay.svg'), 'utf-8')).toContain('<svg');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
