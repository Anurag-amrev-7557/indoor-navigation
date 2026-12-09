import { describe, expect, it } from 'vitest';
import {
  HeadingEstimator,
  calibrateStillness,
  computeTiltAwareCompassHeadingDeg,
  mergeMotionAndOrientation,
  normalizeMotionSample,
} from '../src/index.js';
import type { RawMotionRecord, RawOrientationRecord } from '../src/index.js';

/**
 * NOTE: The fixtures below are SYNTHETIC approximations of iOS Safari and Android Chrome
 * DeviceMotion / DeviceOrientation events. To add a real-device golden test, capture a
 * `.ndjson` log with `packages/app`, extract representative `motion`/`orientation` lines,
 * and add a test case asserting `normalizeLog` + `HeadingEstimator` output.
 */
describe('sensor-normalize', () => {
  it('calibrates flat-resting iOS and Android phones to match HeadingEstimator gravity convention (z ≈ -9.81)', () => {
    // Synthetic iOS flat-resting samples (z ≈ -9.81)
    const iosFlat: RawMotionRecord[] = [
      { t: 0.0, accelIncludingGravity: [0.02, -0.01, -9.81], rotationRateDegPerSec: [0.5, 0, 0] },
      { t: 0.02, accelIncludingGravity: [0.0, 0.01, -9.81], rotationRateDegPerSec: [0.5, 0, 0] },
    ];
    const iosCal = calibrateStillness(iosFlat);
    expect(iosCal.gravitySignZ).toBe(1);
    expect(iosCal.gravityMean[2]).toBeCloseTo(-9.81, 1);

    // Synthetic Android flat-resting samples (z ≈ +9.81)
    const androidFlat: RawMotionRecord[] = [
      { t: 0.0, accelIncludingGravity: [0, 0, 9.81], rotationRateDegPerSec: [-0.4, 0, 0] },
      { t: 0.02, accelIncludingGravity: [0, 0, 9.81], rotationRateDegPerSec: [-0.4, 0, 0] },
    ];
    const androidCal = calibrateStillness(androidFlat);
    expect(androidCal.gravitySignZ).toBe(-1);
    expect(androidCal.gravityMean[2]).toBeCloseTo(-9.81, 1);

    // Normalized flat-resting sample produces ~0 yaw drift in HeadingEstimator
    const flatSample = androidFlat[1];
    if (flatSample === undefined) {
      throw new Error('Expected flat sample');
    }
    const norm = normalizeMotionSample(flatSample, undefined, androidCal);
    expect(norm.accel[2]).toBeCloseTo(-9.81, 1);
    const est = new HeadingEstimator({ initialHeadingDeg: 90, compassGain: 0 });
    est.update(norm);
    expect(est.getHeadingDeg()).toBeCloseTo(90, 4);
  });

  it('computes tilt-aware compass headings and ignores non-absolute Android events without webkitCompassHeading', () => {
    // Non-absolute relative orientation on Android -> undefined
    const relativeAndroid: RawOrientationRecord = {
      t: 0.1,
      alpha: 45,
      beta: 0,
      gamma: 0,
      absolute: false,
    };
    expect(computeTiltAwareCompassHeadingDeg(relativeAndroid)).toBeUndefined();

    // iOS webkitCompassHeading takes precedence
    const iosOrient: RawOrientationRecord = {
      t: 0.1,
      alpha: 120,
      beta: 40,
      gamma: 5,
      absolute: false,
      webkitCompassHeading: 275,
    };
    expect(computeTiltAwareCompassHeadingDeg(iosOrient)).toBe(275);

    // Synthetic Android tilted phone (alpha=90° CCW = West=270°, tilted up beta=45°, gamma=0°)
    const androidTilted: RawOrientationRecord = {
      t: 0.1,
      alpha: 90,
      beta: 45,
      gamma: 0,
      absolute: true,
    };
    expect(computeTiltAwareCompassHeadingDeg(androidTilted)).toBeCloseTo(270, 1);

    // Synthetic Android tilted + rolled (alpha=0°, beta=45°, gamma=20°)
    const androidRolled: RawOrientationRecord = {
      t: 0.1,
      alpha: 0,
      beta: 45,
      gamma: 20,
      absolute: true,
    };
    const rolledHeading = computeTiltAwareCompassHeadingDeg(androidRolled);
    expect(rolledHeading).toBeDefined();
    expect(rolledHeading).toBeGreaterThan(320);
    expect(rolledHeading).toBeLessThan(345);
  });

  it('merges separate motion and orientation streams by nearest timestamp', () => {
    const motions: RawMotionRecord[] = [
      { t: 0.0, accelIncludingGravity: [0, 0, -9.81], rotationRateDegPerSec: [0, 0, 0] },
      { t: 0.5, accelIncludingGravity: [0, 0, -9.81], rotationRateDegPerSec: [0, 0, 0] },
    ];
    const orientations: RawOrientationRecord[] = [
      { t: 0.01, alpha: 270, beta: 0, gamma: 0, absolute: true }, // 360 - 270 = 90°
      { t: 1.0, alpha: 180, beta: 0, gamma: 0, absolute: true }, // > 0.1s away from t=0.5
    ];

    const merged = mergeMotionAndOrientation(motions, orientations, 0.1);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.compassHeadingDeg).toBeCloseTo(90, 1);
    expect(merged[1]?.compassHeadingDeg).toBeUndefined();
  });
});
