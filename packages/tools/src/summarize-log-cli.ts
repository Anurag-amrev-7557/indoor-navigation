#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { summarizeLog } from './summarize-log.js';

function main(): void {
  const logPath = process.argv[2];
  if (logPath === undefined) {
    console.error('Usage: summarize-log <log.ndjson>');
    process.exit(1);
  }

  const ndjson = readFileSync(logPath, 'utf-8');
  const s = summarizeLog(ndjson);

  console.log(`=== Log Summary (${path.basename(logPath)}) ===`);
  console.log(
    `Header: schema=${s.header.schemaVersion}, platform=${s.header.platform ?? 'unknown'}, device="${s.header.deviceModel}", normalizer=${s.header.normalizerVersion ?? 'n/a'}, carry="${s.header.carryMode ?? 'n/a'}"`,
  );
  console.log(
    `Sampling: ${String(s.sampleCount)} samples over ${s.durationSec.toFixed(2)} s (${s.measuredRateHz.toFixed(1)} Hz); dt=${s.dtMs.mean.toFixed(2)} ± ${s.dtMs.std.toFixed(2)} ms (min ${s.dtMs.min.toFixed(2)}, max ${s.dtMs.max.toFixed(2)})`,
  );
  if (s.calibration !== undefined) {
    console.log(
      `Calibration (${s.calibration.durationSec.toFixed(1)} s): gravitySignZ=${String(s.calibration.gravitySignZ)}, gravityMean=[${s.calibration.gravityMean.map((n) => n.toFixed(2)).join(', ')}], gyroBias=[${s.calibration.gyroBiasRadPerSec.map((n) => n.toFixed(4)).join(', ')}] rad/s`,
    );
  }
  console.log(
    `Whole-log accel mean=[${s.wholeLogAccelMean.map((n) => n.toFixed(2)).join(', ')}], std=[${s.wholeLogAccelStd.map((n) => n.toFixed(2)).join(', ')}], |a|=${s.normalizedAccelMag.mean.toFixed(2)} ± ${s.normalizedAccelMag.std.toFixed(2)} m/s^2`,
  );
  console.log(
    `Gyro mean=[${s.gyroMeanRadPerSec.map((n) => n.toFixed(4)).join(', ')}] rad/s, integratedYaw=${s.totalIntegratedYawDeg.toFixed(1)}°`,
  );
  console.log(
    `Compass: ${String(s.compassCount)} readings` +
      (s.compassMinDeg !== null && s.compassMaxDeg !== null
        ? `, range=${s.compassMinDeg.toFixed(1)}°..${s.compassMaxDeg.toFixed(1)}°`
        : ''),
  );
  console.log(
    `Steps: detected=${String(s.detectedStepCount)}` +
      (s.meanStepIntervalSec !== null
        ? `, meanInterval=${s.meanStepIntervalSec.toFixed(3)} s`
        : ''),
  );
  console.log(
    `Anomalies: gaps>100ms=${String(s.anomalies.gapsOver100Ms.length)}, nonFinite=${String(s.anomalies.nonFiniteCount)}, nonMonotonic=${String(s.anomalies.nonMonotonicCount)}`,
  );
}

main();
