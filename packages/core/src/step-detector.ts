/**
 * Configuration options for `StepDetector`.
 */
export interface StepDetectorOptions {
  /** Low-pass filter time constant in seconds. Default `0.08`. */
  lowPassTauSec?: number;
  /** Minimum interval between consecutive steps in seconds. Default `0.32`. */
  minStepIntervalSec?: number;
  /** Minimum peak-to-valley acceleration magnitude (m/s^2) to qualify as a step. Default `1.2`. */
  minPeakAmplitude?: number;
  /** Adaptive threshold factor above running mean magnitude. Default `0.5`. */
  thresholdFactor?: number;
  /** Per-user step-length calibration multiplier. Default `1.0`. */
  calibrationScale?: number;
}

/**
 * Streaming pedometer that consumes `RawSensorSample`s using sample timestamps
 * (no fixed-`dt` assumption) and emits step events with Weinberg-style step-length estimates.
 */
export class StepDetector {
  private readonly tauSec: number;
  private readonly minIntervalSec: number;
  private readonly minPeakAmplitude: number;
  private readonly thresholdFactor: number;
  private readonly calibrationScale: number;

  private lastT: number | null = null;
  private filteredMag = 9.81;
  private runningMean = 9.81;
  private runningStd = 1.0;

  private inPeak = false;
  private currentPeak = 0;
  private currentPeakT = 0;
  private currentValley = 9.81;
  private lastStepT = -Infinity;

  /**
   * Creates a streaming `StepDetector`.
   *
   * @param options - Tuning and calibration options.
   */
  constructor(options?: StepDetectorOptions) {
    this.tauSec = options?.lowPassTauSec ?? 0.08;
    this.minIntervalSec = options?.minStepIntervalSec ?? 0.32;
    this.minPeakAmplitude = options?.minPeakAmplitude ?? 1.2;
    this.thresholdFactor = options?.thresholdFactor ?? 0.5;
    this.calibrationScale = options?.calibrationScale ?? 1.0;
  }

  /**
   * Processes one accelerometer sample and returns a step detection result if a step completed,
   * or `null` otherwise.
   *
   * @param accel - Accelerometer vector `[ax, ay, az]` in m/s^2.
   * @param t - Sample timestamp in seconds.
   * @returns `{ t, stepLengthM }` when a step is detected, or `null`.
   */
  update(
    accel: readonly [number, number, number],
    t: number,
  ): { t: number; stepLengthM: number } | null {
    const rawMag = Math.hypot(accel[0], accel[1], accel[2]);

    if (this.lastT === null) {
      this.lastT = t;
      this.filteredMag = rawMag;
      this.runningMean = rawMag;
      this.currentValley = rawMag;
      return null;
    }

    const dt = Math.max(0.001, t - this.lastT);
    this.lastT = t;

    const alpha = dt / (this.tauSec + dt);
    this.filteredMag = this.filteredMag + alpha * (rawMag - this.filteredMag);

    const meanAlpha = dt / (1.5 + dt);
    this.runningMean = this.runningMean + meanAlpha * (this.filteredMag - this.runningMean);
    const dev = Math.abs(this.filteredMag - this.runningMean);
    this.runningStd = this.runningStd + meanAlpha * (dev - this.runningStd);

    const threshold = this.runningMean + Math.max(0.6, this.thresholdFactor * this.runningStd);

    if (!this.inPeak) {
      if (this.filteredMag < this.currentValley) {
        this.currentValley = this.filteredMag;
      }
      if (this.filteredMag > threshold) {
        this.inPeak = true;
        this.currentPeak = this.filteredMag;
        this.currentPeakT = t;
      }
      return null;
    }

    if (this.filteredMag > this.currentPeak) {
      this.currentPeak = this.filteredMag;
      this.currentPeakT = t;
      return null;
    }

    // Falling below threshold completes the step cycle
    if (this.filteredMag < threshold) {
      this.inPeak = false;
      const amplitude = this.currentPeak - this.currentValley;
      const stepT = this.currentPeakT;
      this.currentValley = this.filteredMag;

      if (amplitude >= this.minPeakAmplitude && stepT - this.lastStepT >= this.minIntervalSec) {
        const stepInterval = Number.isFinite(this.lastStepT) ? stepT - this.lastStepT : 0.55;
        this.lastStepT = stepT;
        // Weinberg amplitude-quartic model + gentle cadence term
        const clampedInterval = Math.max(0.32, Math.min(1.2, stepInterval));
        const freq = 1 / clampedInterval;
        const baseLength = 0.39 * Math.pow(amplitude, 0.25) + 0.07 * freq;
        const stepLengthM = Math.max(0.3, Math.min(1.2, baseLength * this.calibrationScale));
        return { t: stepT, stepLengthM };
      }
    }

    return null;
  }
}
