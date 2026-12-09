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

  it('estimates stationary gyro yaw bias (ZUPT) and cancels drift', () => {
    const estimator = new HeadingEstimator({ initialHeadingDeg: 0, compassGain: 0 });
    const biasRadPerSec = (2.0 * Math.PI) / 180; // +2 deg/s constant bias

    // Hold still for 3 s at 50 Hz
    for (let i = 0; i <= 150; i++) {
      estimator.update({
        t: i * 0.02,
        accel: [0, 0, -9.81],
        gyro: [0, 0, biasRadPerSec],
        gravity: [0, 0, -9.81],
      });
    }

    expect(estimator.getEstimatedYawBiasDegPerSec()).toBeLessThan(-1.5);
    expect(estimator.getEstimatedYawBiasDegPerSec()).toBeGreaterThan(-2.5);

    // Walk straight for 10 s with the same bias present; drift should stay minimal
    const beforeWalk = estimator.getHeadingDeg();
    for (let i = 151; i <= 650; i++) {
      const t = i * 0.02;
      const stepAccel = -9.81 - 2.0 * Math.sin(2 * Math.PI * 1.8 * t);
      estimator.update({
        t,
        accel: [0, 0, stepAccel],
        gyro: [0, 0, biasRadPerSec],
        gravity: [0, 0, -9.81],
      });
    }
    const rawDiff = Math.abs(estimator.getHeadingDeg() - beforeWalk);
    const driftDeg = Math.min(rawDiff, 360 - rawDiff);
    expect(driftDeg).toBeLessThan(3);
  });

  it('rejects sudden magnetic compass spikes and exits scan-pose hold at 40° carry tilt', () => {
    const estimator = new HeadingEstimator({ initialHeadingDeg: 0, compassGain: 0.05 });

    // Apply scan correction (upright phone)
    estimator.applyAbsoluteCorrection(90, { scanPose: true });
    expect(estimator.isInScanPoseHold()).toBe(true);

    // Lower phone to natural 40° viewing tilt for 1.2 s -> should exit scan-pose hold
    for (let i = 0; i <= 60; i++) {
      estimator.update({
        t: i * 0.02,
        accel: [0, 0, -9.81],
        gyro: [0, 0, 0],
        gravity: [0, 0, -9.81],
        orientation: { alpha: 0, beta: 40, gamma: 0 },
        compassHeadingDeg: 90,
      });
    }
    expect(estimator.isInScanPoseHold()).toBe(false);

    // Inject a 60° magnetic disturbance spike for 2 s while gyro says no rotation
    for (let i = 61; i <= 160; i++) {
      estimator.update({
        t: i * 0.02,
        accel: [0, 0, -9.81],
        gyro: [0, 0, 0],
        gravity: [0, 0, -9.81],
        orientation: { alpha: 0, beta: 40, gamma: 0 },
        compassHeadingDeg: 150,
      });
    }
    expect(Math.abs(estimator.getHeadingDeg() - 90)).toBeLessThan(4);
  });
});
