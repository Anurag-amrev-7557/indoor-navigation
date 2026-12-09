import { describe, expect, it } from 'vitest';
import { HeadingEstimator } from '../src/index.js';

describe('HeadingEstimator', () => {
  it('bounds gyro bias drift when low-gain compass corrections are present', () => {
    const estimator = new HeadingEstimator({
      initialHeadingDeg: 90,
      compassGain: 0.05,
      mapNorthOffsetDeg: 10,
    });

    // Simulate 100 seconds of 0.5 deg/s gyro drift with compass reading 100° (= 90° map + 10° offset)
    const driftRadPerSec = (0.5 * Math.PI) / 180;
    for (let i = 0; i <= 500; i++) {
      const t = i * 0.2;
      estimator.update({
        t,
        accel: [0, 0, -9.81],
        gyro: [0, 0, driftRadPerSec],
        gravity: [0, 0, -9.81],
        compassHeadingDeg: 100,
      });
    }

    // Without compass, 100 s * 0.5 deg/s = 50° drift; with compass, error stays bounded (< 5°)
    const errDeg = Math.abs(estimator.getHeadingDeg() - 90);
    expect(errDeg).toBeLessThan(5);

    estimator.applyAbsoluteCorrection(180);
    expect(estimator.getHeadingDeg()).toBeCloseTo(180, 4);
  });
});
