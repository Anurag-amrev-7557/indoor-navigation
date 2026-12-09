import type { DeviceOrientation, RawSensorSample } from './sensors.js';

/**
 * Version tag for the sensor normalization algorithm, stored in replay headers
 * so older raw logs can be re-normalized when the normalizer improves.
 */
export const NORMALIZER_VERSION = '1.1.0' as const;

/**
 * Detected or tagged mobile platform for raw sensor logs.
 */
export type PlatformKind = 'ios' | 'android' | 'unknown';

/**
 * Calibration derived from a 3-second hold-still window at the start of recording.
 * Ensures `gravity` points downward (`z ≈ -9.81` when flat) to match `HeadingEstimator`.
 */
export interface StillnessCalibration {
  /** `+1` if raw `+z` already points downward when flat (iOS), `-1` if inverted (Android). */
  gravitySignZ: 1 | -1;
  /** Mean gravity vector `[gx, gy, gz]` in m/s^2 after applying `gravitySignZ`. */
  gravityMean: [number, number, number];
  /** Mean gyroscope bias `[bx, by, bz]` in rad/s during stillness. */
  gyroBiasRadPerSec: [number, number, number];
  /** Duration of the stillness window in seconds. */
  durationSec: number;
}

/**
 * Raw `DeviceMotionEvent` payload recorded before normalization.
 */
export interface RawMotionRecord {
  t: number;
  accelIncludingGravity: [number, number, number];
  /** `[alpha, beta, gamma]` rotation rates in deg/s as reported by `DeviceMotionEvent.rotationRate`. */
  rotationRateDegPerSec: [number | null, number | null, number | null];
  intervalMs?: number;
}

/**
 * Raw `DeviceOrientationEvent` payload recorded before normalization.
 */
export interface RawOrientationRecord {
  t: number;
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  absolute: boolean;
  webkitCompassHeading?: number;
}

const DEG_TO_RAD = Math.PI / 180;

function wrapDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Computes `StillnessCalibration` from raw motion samples captured while the user
 * holds the phone still for ~3 seconds.
 *
 * `HeadingEstimator` expects gravity pointing downward (`z ≈ -9.81` when flat face-up).
 * Android reports `+9.81` on `+z` when flat, so `gravitySignZ` becomes `-1`; iOS reports
 * `-9.81`, so `gravitySignZ` becomes `+1`.
 *
 * @param motionSamples - Raw motion records from the hold-still window.
 * @returns Computed `StillnessCalibration`.
 */
function mapRotationRateToXyzRadPerSec(
  rotRateDegPerSec: readonly [number | null, number | null, number | null],
  platform: PlatformKind,
): [number, number, number] {
  const rAlpha = (rotRateDegPerSec[0] ?? 0) * DEG_TO_RAD;
  const rBeta = (rotRateDegPerSec[1] ?? 0) * DEG_TO_RAD;
  const rGamma = (rotRateDegPerSec[2] ?? 0) * DEG_TO_RAD;
  // iOS Safari DeviceMotionEvent.rotationRate reports [alpha=X, beta=Y, gamma=Z]
  // whereas W3C/Android reports [alpha=Z, beta=X, gamma=Y].
  if (platform === 'ios') {
    return [rAlpha, rBeta, rGamma];
  }
  return [rBeta, rGamma, rAlpha];
}

export function calibrateStillness(
  motionSamples: readonly RawMotionRecord[],
  platform: PlatformKind = 'unknown',
): StillnessCalibration {
  if (motionSamples.length === 0) {
    return {
      gravitySignZ: 1,
      gravityMean: [0, 0, -9.81],
      gyroBiasRadPerSec: [0, 0, 0],
      durationSec: 0,
    };
  }

  let sumAx = 0;
  let sumAy = 0;
  let sumAz = 0;
  let sumGx = 0;
  let sumGy = 0;
  let sumGz = 0;
  const n = motionSamples.length;

  for (const m of motionSamples) {
    sumAx += m.accelIncludingGravity[0];
    sumAy += m.accelIncludingGravity[1];
    sumAz += m.accelIncludingGravity[2];

    const [gx, gy, gz] = mapRotationRateToXyzRadPerSec(m.rotationRateDegPerSec, platform);
    sumGx += gx;
    sumGy += gy;
    sumGz += gz;
  }

  const meanAy = sumAy / n;
  const meanAz = sumAz / n;
  const gravitySignZ: 1 | -1 = Math.abs(meanAz) > 0.5 ? (meanAz > 0 ? -1 : 1) : meanAy > 0 ? -1 : 1;
  const firstT = motionSamples[0]?.t ?? 0;
  const lastT = motionSamples[n - 1]?.t ?? 0;

  return {
    gravitySignZ,
    gravityMean: [
      (sumAx / n) * gravitySignZ,
      (sumAy / n) * gravitySignZ,
      (sumAz / n) * gravitySignZ,
    ],
    gyroBiasRadPerSec: [sumGx / n, sumGy / n, sumGz / n],
    durationSec: Math.max(0, lastT - firstT),
  };
}

/**
 * Computes a tilt-compensated clockwise compass heading `[0, 360)` from a raw
 * `DeviceOrientationEvent` using the W3C DeviceOrientation rotation matrix.
 *
 * Returns `undefined` when `webkitCompassHeading` is absent and `absolute !== true`
 * (or `alpha === null`), so unreferenced relative orientation events do not corrupt
 * compass heading estimates.
 *
 * @param orientation - Raw orientation record.
 * @returns Clockwise compass heading in degrees `[0, 360)`, or `undefined`.
 */
export function computeTiltAwareCompassHeadingDeg(
  orientation: RawOrientationRecord,
): number | undefined {
  if (
    orientation.webkitCompassHeading !== undefined &&
    Number.isFinite(orientation.webkitCompassHeading)
  ) {
    return wrapDeg(orientation.webkitCompassHeading);
  }

  if (!orientation.absolute || orientation.alpha === null) {
    return undefined;
  }

  const alpha = orientation.alpha * DEG_TO_RAD;
  const beta = (orientation.beta ?? 0) * DEG_TO_RAD;
  const gamma = (orientation.gamma ?? 0) * DEG_TO_RAD;

  // When nearly flat (|beta| < 15 deg, |gamma| < 15 deg), +y (top of device) is horizontal
  if (Math.abs(beta) < 15 * DEG_TO_RAD && Math.abs(gamma) < 15 * DEG_TO_RAD) {
    return wrapDeg(360 - orientation.alpha);
  }

  // W3C DeviceOrientation spec: world (East, North) projection of the device's -z axis
  const cA = Math.cos(alpha);
  const sA = Math.sin(alpha);
  const sB = Math.sin(beta);
  const cG = Math.cos(gamma);
  const sG = Math.sin(gamma);

  const vX = -cA * sG - sA * sB * cG;
  const vY = -sA * sG + cA * sB * cG;

  if (Math.hypot(vX, vY) < 1e-6) {
    return wrapDeg(360 - orientation.alpha);
  }

  const headingRad = Math.atan2(vX, vY);
  return wrapDeg(headingRad / DEG_TO_RAD);
}

/**
 * Normalizes one `RawMotionRecord` (with an optional matched `RawOrientationRecord`)
 * into a platform-independent `RawSensorSample`.
 *
 * @param motion - Raw motion event.
 * @param orientation - Optional matched orientation event.
 * @param calibration - Optional stillness calibration (defaults to iOS-like `gravitySignZ = 1`).
 * @returns Normalized `RawSensorSample`.
 */
export function normalizeMotionSample(
  motion: RawMotionRecord,
  orientation?: RawOrientationRecord,
  calibration?: StillnessCalibration,
  platform: PlatformKind = 'unknown',
): RawSensorSample {
  const sign = calibration?.gravitySignZ ?? 1;
  const bias = calibration?.gyroBiasRadPerSec ?? [0, 0, 0];

  const accel: [number, number, number] = [
    motion.accelIncludingGravity[0] * sign,
    motion.accelIncludingGravity[1] * sign,
    motion.accelIncludingGravity[2] * sign,
  ];

  const [gx, gy, gz] = mapRotationRateToXyzRadPerSec(motion.rotationRateDegPerSec, platform);
  const gyro: [number, number, number] = [gx - bias[0], gy - bias[1], gz - bias[2]];

  const sample: RawSensorSample = {
    t: motion.t,
    accel,
    gyro,
    gravity: calibration?.gravityMean ?? [0, 0, -9.81],
  };

  if (orientation !== undefined) {
    const compass = computeTiltAwareCompassHeadingDeg(orientation);
    if (compass !== undefined) {
      sample.compassHeadingDeg = compass;
    }
    const orientObj: DeviceOrientation = {};
    if (orientation.alpha !== null) {
      orientObj.alpha = orientation.alpha;
    }
    if (orientation.beta !== null) {
      orientObj.beta = orientation.beta;
    }
    if (orientation.gamma !== null) {
      orientObj.gamma = orientation.gamma;
    }
    sample.orientation = orientObj;
  }

  return sample;
}

/**
 * Merges separate `motion` and `orientation` event streams by nearest timestamp
 * (within `maxDeltaSec`) and normalizes them into `RawSensorSample[]`.
 *
 * @param motions - Time-sorted raw motion records.
 * @param orientations - Time-sorted raw orientation records.
 * @param maxDeltaSec - Maximum timestamp difference in seconds to pair an orientation event. Default `0.1`.
 * @param calibration - Optional stillness calibration.
 * @returns Array of normalized `RawSensorSample`s.
 */
export function mergeMotionAndOrientation(
  motions: readonly RawMotionRecord[],
  orientations: readonly RawOrientationRecord[],
  maxDeltaSec = 0.1,
  calibration?: StillnessCalibration,
  platform: PlatformKind = 'unknown',
): RawSensorSample[] {
  const result: RawSensorSample[] = [];
  let oIdx = 0;

  for (const m of motions) {
    while (oIdx + 1 < orientations.length) {
      const curr = orientations[oIdx];
      const next = orientations[oIdx + 1];
      if (curr === undefined || next === undefined) {
        break;
      }
      if (Math.abs(next.t - m.t) <= Math.abs(curr.t - m.t)) {
        oIdx++;
      } else {
        break;
      }
    }

    const candidate = orientations[oIdx];
    const matched =
      candidate !== undefined && Math.abs(candidate.t - m.t) <= maxDeltaSec ? candidate : undefined;

    result.push(normalizeMotionSample(m, matched, calibration, platform));
  }

  return result;
}
