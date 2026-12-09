import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPLAY_SCHEMA_VERSION, parseVenueMap, serializeReplayLog } from '@indoor-nav/core';
import type { ReplayEvent, ReplayHeader, VenueMap } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import { generateFieldReport } from '../src/field-report.js';

function getSampleMap(): VenueMap {
  const parsed = parseVenueMap(sampleBuilding);
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

function makeSyntheticWalk(map: VenueMap, deviceModel: string, withAnchor: boolean): string {
  const header: ReplayHeader = {
    type: 'header',
    schemaVersion: REPLAY_SCHEMA_VERSION,
    deviceModel,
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
    ...(withAnchor ? [{ type: 'anchor' as const, t: 0, anchorId: 'qr-l0-entrance' }] : []),
    { type: 'checkpoint', t: 0.1, poiId: 'poi-l0-lobby' },
    { type: 'orientation', t: 0.1, alpha: 270, beta: 0, gamma: 0, absolute: true },
    ...Array.from({ length: 160 }, (_, i) => {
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
    { type: 'checkpoint', t: 3.4, poiId: 'poi-l0-lobby' },
  ];

  return serializeReplayLog(header, events);
}

describe('field-report', () => {
  it('aggregates runs, uses min..max for n < 5, anonymizes testers, and marks n/a for missing metrics', () => {
    const map = getSampleMap();
    const out = generateFieldReport(
      [
        {
          fileName: 'run1.ndjson',
          ndjson: makeSyntheticWalk(map, 'Pixel 8', true),
          sidecar: {
            tester: 'Alice',
            qrSpacingM: 40,
            plannedRoute: 'Lobby -> Cafe',
            outcomeTags: ['clean'],
          },
        },
        {
          fileName: 'run2.ndjson',
          ndjson: makeSyntheticWalk(map, 'iPhone 15', false),
          sidecar: {
            tester: 'Bob',
            qrSpacingM: 40,
            plannedRoute: 'Lobby -> Cafe',
          },
        },
      ],
      map,
      { seed: 1, gitCommit: 'abc1234', anonymize: true, groundTruthUncertaintyM: 0.3 },
    );

    expect(out.runs).toHaveLength(2);
    expect(out.markdown).toContain('abc1234');
    expect(out.markdown).toContain('±0.30 m');
    expect(out.markdown).toContain('min..max');
    expect(out.markdown).not.toContain('Alice');
    expect(out.markdown).not.toContain('Bob');
    expect(out.markdown).toContain('T1');
    expect(out.markdown).toContain('T2');
    // run2 has no anchors -> scans & reroutes show n/a
    expect(out.markdown).toContain('| n/a | n/a |');
    expect(out.markdown).toContain('## Worst 3 Runs');
    expect(out.markdown).toContain('## 3-Way Ablation on Field Logs');
  });

  it('runs the compiled field-report CLI and writes report.md + SVG overlays', () => {
    const map = getSampleMap();
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'indoornav-field-'));
    try {
      const logsDir = path.join(tmpDir, 'logs');
      execFileSync('mkdir', ['-p', logsDir]);
      writeFileSync(path.join(logsDir, 'r1.ndjson'), makeSyntheticWalk(map, 'Pixel 8', true));
      writeFileSync(
        path.join(logsDir, 'r1.meta.json'),
        JSON.stringify({ tester: 'Alice', qrSpacingM: 30, outcomeTags: ['ok'] }),
      );
      const mapPath = path.join(tmpDir, 'map.json');
      writeFileSync(mapPath, JSON.stringify(sampleBuilding));
      const reportPath = path.join(tmpDir, 'reports', 'report.md');

      const cliPath = path.resolve(import.meta.dirname, '../dist/field-report-cli.js');
      execFileSync(
        process.execPath,
        [cliPath, logsDir, mapPath, '--out', reportPath, '--anonymize'],
        {
          encoding: 'utf-8',
        },
      );

      expect(existsSync(reportPath)).toBe(true);
      expect(existsSync(path.join(tmpDir, 'reports', 'overlays', 'r1.overlay.svg'))).toBe(true);
      const md = readFileSync(reportPath, 'utf-8');
      expect(md).toContain('T1');
      expect(md).not.toContain('Alice');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
