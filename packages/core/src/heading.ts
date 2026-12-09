import type { RawSensorSample } from './sensors.js';

/**
 * Configuration options for `HeadingEstimator`.
 */
export interface HeadingEstimatorOptions {
  /** Initial heading in degrees `[0, 360)` clockwise from map `+y`. Default `0`. */
  initialHeadingDeg?: number;
  /** Compass complementary filter gain in `[0, 1]`. Default `0.02`. */
  compassGain?: number;
  /**
   * Map north offset in degrees (`venue.origin?.bearingDeg ?? 0`),
   * subtracted from raw compass headings to align compass north with map `+y`.
   */
  mapNorthOffsetDeg?: number;
}

function wrapAngleRad(rad: number): number {
  const twoPi = 2 * Math.PI;
  return ((rad % twoPi) + twoPi) % twoPi;
}

function shortestSignedAngleRad(fromRad: number, toRad: number): number {
  let diff = ((toRad - fromRad + Math.PI) % (2 * Math.PI)) - Math.PI;
  if (diff <= -Math.PI) {
    diff += 2 * Math.PI;
  }
  return diff;
}

/**
 * Projects gyroscope angular velocity onto the gravity axis to obtain clockwise yaw rate
 * in rad/s.
 *
 * v1 scope: assumes the phone is held roughly in front of the user; pocket and
 * swinging-arm carry modes are out of scope.
 */
function extractYawRateRadPerSec(sample: RawSensorSample): number {
  const [gx, gy, gz] = sample.gyro;
  if (sample.gravity !== undefined) {
    const [vx, vy, vz] = sample.gravity;
    const norm = Math.hypot(vx, vy, vz);
    if (norm > 1e-3) {
      // Gravity points downward; right-hand rotation around downward gravity is clockwise yaw.
      return (gx * vx + gy * vy + gz * vz) / norm;
    }
  }
  // Default phone-in-front convention: gyro[2] around +z (up) is CCW, so negate for clockwise yaw.
  return -gz;
}

/**
 * Complementary-filter heading estimator fusing timestamp-integrated gyro yaw
 * with low-gain compass corrections and absolute anchor resets.
 *
 * All headings use the clockwise compass convention (`0°` = map `+y`, `90°` = map `+x`).
 */
export class HeadingEstimator {
  private headingRad: number;
  private readonly compassGain: number;
  private readonly mapNorthOffsetDeg: number;
  private lastT: number | null = null;

  /**
   * Creates a `HeadingEstimator`.
   *
   * @param options - Initial heading, compass gain, and map north offset.
   */
  constructor(options?: HeadingEstimatorOptions) {
    this.headingRad = wrapAngleRad(((options?.initialHeadingDeg ?? 0) * Math.PI) / 180);
    this.compassGain = options?.compassGain ?? 0.02;
    this.mapNorthOffsetDeg = options?.mapNorthOffsetDeg ?? 0;
  }

  /**
   * Updates the heading estimate from a `RawSensorSample` using its timestamp `t`.
   *
   * @param sample - Raw IMU + optional compass/gravity sample.
   * @returns Current estimated heading in radians `[0, 2π)` clockwise from map `+y`.
   */
  update(sample: RawSensorSample): number {
    if (this.lastT !== null) {
      const dt = Math.max(0, sample.t - this.lastT);
      const yawRate = extractYawRateRadPerSec(sample);
      this.headingRad = wrapAngleRad(this.headingRad + yawRate * dt);
    }
    this.lastT = sample.t;

    if (sample.compassHeadingDeg !== undefined && this.compassGain > 0) {
      const mapCompassDeg = sample.compassHeadingDeg - this.mapNorthOffsetDeg;
      const compassRad = wrapAngleRad((mapCompassDeg * Math.PI) / 180);
      const diff = shortestSignedAngleRad(this.headingRad, compassRad);
      this.headingRad = wrapAngleRad(this.headingRad + this.compassGain * diff);
    }

    return this.headingRad;
  }

  /**
   * Applies an absolute heading correction (e.g. from a scanned QR anchor).
   *
   * @param headingDeg - Known heading in degrees clockwise from map `+y`.
   */
  applyAbsoluteCorrection(headingDeg: number): void {
    this.headingRad = wrapAngleRad((headingDeg * Math.PI) / 180);
  }

  /**
   * Returns the current heading in radians `[0, 2π)` clockwise from map `+y`.
   */
  getHeadingRad(): number {
    return this.headingRad;
  }

  /**
   * Returns the current heading in degrees `[0, 360)` clockwise from map `+y`.
   */
  getHeadingDeg(): number {
    return (this.headingRad * 180) / Math.PI;
  }
}
