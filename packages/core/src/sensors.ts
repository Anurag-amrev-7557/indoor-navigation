/**
 * Device orientation Euler angles in degrees (optional).
 */
export interface DeviceOrientation {
  alpha?: number;
  beta?: number;
  gamma?: number;
}

/**
 * Raw IMU + magnetometer sample from a phone.
 *
 * v1 scope: assumes the phone is held roughly steady in front of the user;
 * pocket and swinging-arm carry modes are out of scope.
 */
export interface RawSensorSample {
  /** Timestamp in seconds. */
  t: number;
  /** Accelerometer reading `[ax, ay, az]` in m/s^2. */
  accel: [number, number, number];
  /** Gyroscope angular velocity `[gx, gy, gz]` in rad/s. */
  gyro: [number, number, number];
  /** Optional compass heading in degrees `[0, 360)` clockwise from magnetic/true north. */
  compassHeadingDeg?: number;
  /** Optional gravity vector `[gx, gy, gz]` in m/s^2 for yaw-rate projection. */
  gravity?: [number, number, number];
  /** Optional device orientation Euler angles in degrees. */
  orientation?: DeviceOrientation;
  /** Optional barometric pressure in hectopascals (hPa) for automatic floor-change detection. */
  pressureHpa?: number;
  /** Optional relative/barometric altitude in metres for automatic floor-change detection. */
  altitudeM?: number;
}

/**
 * Discrete step event emitted by `StepDetector` or a walk simulator.
 * `headingRad` uses the clockwise compass convention (`0` = map `+y`, `π/2` = map `+x`).
 */
export interface StepEvent {
  /** Timestamp in seconds. */
  t: number;
  /** Estimated step length in metres. */
  stepLengthM: number;
  /** Estimated heading in radians, clockwise from map `+y`. */
  headingRad: number;
}

/**
 * QR anchor scan event.
 */
export interface AnchorScanEvent {
  /** Timestamp in seconds. */
  t: number;
  /** Scanned `QrAnchor.id`. */
  anchorId: string;
}
