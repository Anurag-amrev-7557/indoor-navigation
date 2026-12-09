import { HeadingEstimator, StepDetector, normalizeLog, parseReplayLog } from '@indoor-nav/core';
import type { ReplayHeader, StillnessCalibration } from '@indoor-nav/core';

/**
 * Basic descriptive statistics for a numeric series.
 */
export interface SeriesStats {
  mean: number;
  std: number;
  min: number;
  max: number;
}

/**
 * Map-free diagnostic summary of a recorded NDJSON walk log.
 */
export interface LogSummary {
  header: ReplayHeader;
  sampleCount: number;
  durationSec: number;
  measuredRateHz: number;
  dtMs: SeriesStats;
  calibration?: StillnessCalibration;
  wholeLogAccelMean: [number, number, number];
  wholeLogAccelStd: [number, number, number];
  normalizedAccelMag: SeriesStats;
  gyroMeanRadPerSec: [number, number, number];
  totalIntegratedYawDeg: number;
  compassCount: number;
  compassMinDeg: number | null;
  compassMaxDeg: number | null;
  detectedStepCount: number;
  meanStepIntervalSec: number | null;
  anomalies: {
    gapsOver100Ms: { t: number; gapMs: number }[];
    nonFiniteCount: number;
    nonMonotonicCount: number;
  };
}

function computeStats(values: readonly number[]): SeriesStats {
  if (values.length === 0) {
    return { mean: 0, std: 0, min: 0, max: 0 };
  }
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / values.length;
  let varSum = 0;
  for (const v of values) {
    const d = v - mean;
    varSum += d * d;
  }
  return { mean, std: Math.sqrt(varSum / values.length), min, max };
}

/**
 * Summarizes an NDJSON walk log without requiring a `VenueMap` (map-free sensor diagnostics).
 *
 * @param ndjson - Raw NDJSON text.
 * @returns `LogSummary`.
 */
export function summarizeLog(ndjson: string): LogSummary {
  const parsed = parseReplayLog(ndjson);
  const normalized = normalizeLog(parsed);

  const stepDetector = new StepDetector();
  const headingEstimator = new HeadingEstimator({ compassGain: 0 });

  const dtsMs: number[] = [];
  const accelXs: number[] = [];
  const accelYs: number[] = [];
  const accelZs: number[] = [];
  const accelMags: number[] = [];
  const gyroXs: number[] = [];
  const gyroYs: number[] = [];
  const gyroZs: number[] = [];
  const stepTimes: number[] = [];

  const gapsOver100Ms: { t: number; gapMs: number }[] = [];
  let nonFiniteCount = 0;
  let nonMonotonicCount = 0;

  let prevT: number | null = null;
  let firstT: number | null = null;
  let lastT = 0;

  let prevHeadingDeg: number | null = null;
  let totalYawDeg = 0;
  let compassCount = 0;
  let compassMinDeg: number | null = null;
  let compassMaxDeg: number | null = null;

  for (const ev of normalized.timeline) {
    if (ev.type !== 'sample') continue;
    const s = ev.sample;

    const allNums = [...s.accel, ...s.gyro, s.t];
    if (allNums.some((n) => !Number.isFinite(n))) {
      nonFiniteCount++;
      continue;
    }

    firstT ??= s.t;
    lastT = s.t;

    if (prevT !== null) {
      const dtSec = s.t - prevT;
      if (dtSec < 0) {
        nonMonotonicCount++;
      } else {
        const dtMs = dtSec * 1000;
        dtsMs.push(dtMs);
        if (dtMs > 100) {
          gapsOver100Ms.push({ t: s.t, gapMs: dtMs });
        }
      }
    }
    prevT = s.t;

    accelXs.push(s.accel[0]);
    accelYs.push(s.accel[1]);
    accelZs.push(s.accel[2]);
    accelMags.push(Math.hypot(s.accel[0], s.accel[1], s.accel[2]));

    gyroXs.push(s.gyro[0]);
    gyroYs.push(s.gyro[1]);
    gyroZs.push(s.gyro[2]);

    headingEstimator.update(s);
    const hDeg = headingEstimator.getHeadingDeg();
    if (prevHeadingDeg !== null) {
      let delta = ((hDeg - prevHeadingDeg + 540) % 360) - 180;
      if (delta <= -180) delta += 360;
      totalYawDeg += delta;
    }
    prevHeadingDeg = hDeg;

    if (s.compassHeadingDeg !== undefined && Number.isFinite(s.compassHeadingDeg)) {
      compassCount++;
      if (compassMinDeg === null || s.compassHeadingDeg < compassMinDeg) {
        compassMinDeg = s.compassHeadingDeg;
      }
      if (compassMaxDeg === null || s.compassHeadingDeg > compassMaxDeg) {
        compassMaxDeg = s.compassHeadingDeg;
      }
    }

    const step = stepDetector.update(s.accel, s.t);
    if (step !== null) {
      stepTimes.push(step.t);
    }
  }

  const durationSec = firstT !== null ? Math.max(0, lastT - firstT) : 0;
  const sampleCount = accelMags.length;
  const measuredRateHz = durationSec > 0 ? sampleCount / durationSec : 0;

  const axStats = computeStats(accelXs);
  const ayStats = computeStats(accelYs);
  const azStats = computeStats(accelZs);
  const gxStats = computeStats(gyroXs);
  const gyStats = computeStats(gyroYs);
  const gzStats = computeStats(gyroZs);

  let meanStepIntervalSec: number | null = null;
  if (stepTimes.length >= 2) {
    const firstStep = stepTimes[0];
    const lastStep = stepTimes[stepTimes.length - 1];
    if (firstStep !== undefined && lastStep !== undefined) {
      meanStepIntervalSec = (lastStep - firstStep) / (stepTimes.length - 1);
    }
  }

  const summary: LogSummary = {
    header: parsed.header,
    sampleCount,
    durationSec,
    measuredRateHz,
    dtMs: computeStats(dtsMs),
    wholeLogAccelMean: [axStats.mean, ayStats.mean, azStats.mean],
    wholeLogAccelStd: [axStats.std, ayStats.std, azStats.std],
    normalizedAccelMag: computeStats(accelMags),
    gyroMeanRadPerSec: [gxStats.mean, gyStats.mean, gzStats.mean],
    totalIntegratedYawDeg: totalYawDeg,
    compassCount,
    compassMinDeg,
    compassMaxDeg,
    detectedStepCount: stepTimes.length,
    meanStepIntervalSec,
    anomalies: {
      gapsOver100Ms,
      nonFiniteCount,
      nonMonotonicCount,
    },
  };
  if (parsed.header.calibration !== undefined) {
    summary.calibration = parsed.header.calibration;
  }
  return summary;
}
