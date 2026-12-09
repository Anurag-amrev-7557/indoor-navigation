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
  /** Duration in seconds that pitch must stay within ±30° of flat after a QR scan. Default `1.0`. */
  carryPoseHoldSec?: number;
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

function isNearFlatCarryPose(sample: RawSensorSample): boolean {
  if (sample.orientation?.beta !== undefined) {
    return Math.abs(sample.orientation.beta) <= 55;
  }
  if (sample.gravity !== undefined) {
    const [gx, gy, gz] = sample.gravity;
    const norm = Math.hypot(gx, gy, gz);
    if (norm > 1e-3) {
      // cos(55 deg) ≈ 0.574 — covers natural 20°-50° handheld viewing angles
      return Math.abs(gz) / norm >= Math.cos((55 * Math.PI) / 180);
    }
  }
  return true;
}

const MAX_YAW_BIAS_RAD_PER_SEC = 0.08;
const STILL_HOLD_SEC = 0.4;

/**
 * Complementary-filter heading estimator fusing timestamp-integrated gyro yaw
 * with low-gain compass corrections and scan-pose-aware absolute anchor resets.
 *
 * All headings use the clockwise compass convention (`0°` = map `+y`, `90°` = map `+x`).
 */
export class HeadingEstimator {
  private headingRad: number;
  private readonly compassGain: number;
  private readonly mapNorthOffsetDeg: number;
  private readonly carryPoseHoldSec: number;
  private lastT: number | null = null;

  private awaitingCarryPose = false;
  private carryPoseStableSec = 0;
  private compassOffsetRad = 0;
  private yawBiasRadPerSec = 0;
  private stillSec = 0;

  /**
   * Creates a `HeadingEstimator`.
   *
   * @param options - Initial heading, compass gain, map north offset, and carry-pose hold.
   */
  constructor(options?: HeadingEstimatorOptions) {
    this.headingRad = wrapAngleRad(((options?.initialHeadingDeg ?? 0) * Math.PI) / 180);
    this.compassGain = options?.compassGain ?? 0.02;
    this.mapNorthOffsetDeg = options?.mapNorthOffsetDeg ?? 0;
    this.carryPoseHoldSec = options?.carryPoseHoldSec ?? 1.0;
  }

  /**
   * Updates the heading estimate from a `RawSensorSample` using its timestamp `t`.
   * Estimates and subtracts stationary gyroscope yaw bias, gates compass outliers
   * during magnetic disturbances, and during scan-pose hold integrates gyro-only
   * until the phone returns within ±55° of flat for `carryPoseHoldSec`.
   *
   * @param sample - Raw IMU + optional compass/gravity/orientation sample.
   * @returns Current estimated heading in radians `[0, 2π)` clockwise from map `+y`.
   */
  update(sample: RawSensorSample): number {
    let dt = 0;
    let correctedYawRate = 0;
    if (this.lastT !== null) {
      dt = Math.max(0, sample.t - this.lastT);
      const rawYawRate = extractYawRateRadPerSec(sample);
      const accelMag = Math.hypot(sample.accel[0], sample.accel[1], sample.accel[2]);
      const isStill =
        dt > 0 &&
        dt <= 0.5 &&
        Math.abs(accelMag - 9.81) < 0.35 &&
        Math.abs(rawYawRate - this.yawBiasRadPerSec) < 0.08;

      if (isStill) {
        this.stillSec += dt;
        if (this.stillSec >= STILL_HOLD_SEC) {
          const biasAlpha = Math.min(0.1, dt * 1.5);
          const nextBias = this.yawBiasRadPerSec + biasAlpha * (rawYawRate - this.yawBiasRadPerSec);
          this.yawBiasRadPerSec = Math.max(
            -MAX_YAW_BIAS_RAD_PER_SEC,
            Math.min(MAX_YAW_BIAS_RAD_PER_SEC, nextBias),
          );
        }
      } else {
        this.stillSec = 0;
      }

      correctedYawRate = rawYawRate - this.yawBiasRadPerSec;
      this.headingRad = wrapAngleRad(this.headingRad + correctedYawRate * dt);
    }
    this.lastT = sample.t;

    if (this.awaitingCarryPose) {
      if (isNearFlatCarryPose(sample)) {
        this.carryPoseStableSec += dt;
        if (this.carryPoseStableSec >= this.carryPoseHoldSec) {
          this.awaitingCarryPose = false;
          if (sample.compassHeadingDeg !== undefined) {
            const mapCompassRad = wrapAngleRad(
              ((sample.compassHeadingDeg - this.mapNorthOffsetDeg) * Math.PI) / 180,
            );
            this.compassOffsetRad = shortestSignedAngleRad(mapCompassRad, this.headingRad);
          }
        }
      } else {
        this.carryPoseStableSec = 0;
      }
      return this.headingRad;
    }

    if (sample.compassHeadingDeg !== undefined && this.compassGain > 0) {
      const mapCompassDeg = sample.compassHeadingDeg - this.mapNorthOffsetDeg;
      const compassRad = wrapAngleRad((mapCompassDeg * Math.PI) / 180);
      // Scale compass gain by dt (normalized to 5 Hz = 0.2 s) so 50-60 Hz streams
      // do not over-trust brief magnetic disturbances.
      const rateScale = dt > 0 ? Math.min(1.5, dt * 5) : 1;
      const baseGain = Math.min(1, this.compassGain * rateScale);
      const provisionalCompassRad = wrapAngleRad(compassRad + this.compassOffsetRad);
      const rawDiff = shortestSignedAngleRad(this.headingRad, provisionalCompassRad);
      const absDiffDeg = (Math.abs(rawDiff) * 180) / Math.PI;

      // Innovation gating: reject or attenuate sudden magnetic spikes when gyro says no turn
      let innovationWeight = 1;
      if (absDiffDeg > 45 && Math.abs(correctedYawRate) < 0.15) {
        innovationWeight = 0.05;
      } else if (absDiffDeg > 25) {
        innovationWeight = 25 / absDiffDeg;
      }

      const effectiveGain = baseGain * innovationWeight;
      // Gradually decay compassOffsetRad back toward 0 while fusing compass
      this.compassOffsetRad *= 1 - effectiveGain * 0.5;
      const adjustedCompassRad = wrapAngleRad(compassRad + this.compassOffsetRad);
      const diff = shortestSignedAngleRad(this.headingRad, adjustedCompassRad);
      this.headingRad = wrapAngleRad(this.headingRad + effectiveGain * diff);
    }

    return this.headingRad;
  }

  /**
   * Applies an absolute heading correction (e.g. from a scanned QR anchor).
   * When `scanPose` is `true`, enters gyro-only hold until the phone returns to carry pose.
   *
   * @param headingDeg - Known heading in degrees clockwise from map `+y`.
   * @param options - Optional `{ scanPose: true }` for upright QR scans.
   */
  applyAbsoluteCorrection(headingDeg: number, options?: { scanPose?: boolean }): void {
    this.headingRad = wrapAngleRad((headingDeg * Math.PI) / 180);
    if (options?.scanPose) {
      this.awaitingCarryPose = true;
      this.carryPoseStableSec = 0;
    }
  }

  /**
   * Returns `true` while waiting for the phone to return to flat carry pose after a QR scan.
   */
  isInScanPoseHold(): boolean {
    return this.awaitingCarryPose;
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

  /**
   * Returns the online-estimated stationary gyroscope yaw bias in deg/s.
   */
  getEstimatedYawBiasDegPerSec(): number {
    return (this.yawBiasRadPerSec * 180) / Math.PI;
  }
}
