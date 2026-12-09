import { bearingDeg, distance } from './geometry.js';
import { SeededRandom } from './prng.js';
import type { Route } from './router.js';
import type { Point2D, VenueMap } from './schema.js';
import type { RawSensorSample, StepEvent } from './sensors.js';

/**
 * Preset noise level for walk simulation and ablation studies.
 */
export type NoiseProfile = 'low' | 'medium' | 'high';

/**
 * Configurable noise parameters for `simulateWalk`.
 */
export interface SimulatorNoiseConfig {
  /** Relative std-dev of step length error (e.g. `0.10` = ~10%). */
  stepLengthRelNoise: number;
  /** Per-step heading noise std-dev in degrees. */
  headingNoiseDeg: number;
  /** Gyroscope yaw bias drift in degrees per second. */
  gyroBiasDriftDegPerSec: number;
  /** Probability of missing a true step `[0, 1]`. */
  missedStepProb: number;
  /** Probability of emitting a spurious false step `[0, 1]`. */
  falseStepProb: number;
  /** Probability of entering a magnetic disturbance stretch per step. */
  magneticDisturbanceProb: number;
  /** Compass offset magnitude range `[minDeg, maxDeg]` during magnetic disturbances. */
  magneticOffsetDegRange: [number, number];
  /** Sensor sample rate in Hz. */
  sampleRateHz: number;
  /** Timestamp jitter std-dev in seconds. */
  sampleJitterSec: number;
}

/**
 * Standard low/medium/high noise presets for ablation benchmarks.
 */
export const NOISE_PRESETS: Record<NoiseProfile, SimulatorNoiseConfig> = {
  low: {
    stepLengthRelNoise: 0.05,
    headingNoiseDeg: 3,
    gyroBiasDriftDegPerSec: 0.03,
    missedStepProb: 0.01,
    falseStepProb: 0.01,
    magneticDisturbanceProb: 0.02,
    magneticOffsetDegRange: [20, 30],
    sampleRateHz: 50,
    sampleJitterSec: 0.002,
  },
  medium: {
    stepLengthRelNoise: 0.1,
    headingNoiseDeg: 6,
    gyroBiasDriftDegPerSec: 0.08,
    missedStepProb: 0.03,
    falseStepProb: 0.02,
    magneticDisturbanceProb: 0.05,
    magneticOffsetDegRange: [20, 40],
    sampleRateHz: 50,
    sampleJitterSec: 0.003,
  },
  high: {
    stepLengthRelNoise: 0.16,
    headingNoiseDeg: 11,
    gyroBiasDriftDegPerSec: 0.15,
    missedStepProb: 0.06,
    falseStepProb: 0.04,
    magneticDisturbanceProb: 0.08,
    magneticOffsetDegRange: [25, 40],
    sampleRateHz: 50,
    sampleJitterSec: 0.005,
  },
};

/**
 * Options for `simulateWalk`.
 */
export interface SimulateWalkOptions {
  /** Deterministic PRNG seed. Default `42`. */
  seed?: number;
  /** Noise preset (`'low' | 'medium' | 'high'`). Default `'medium'`. */
  noiseProfile?: NoiseProfile;
  /** Partial overrides on top of the selected noise preset. */
  noiseOverrides?: Partial<SimulatorNoiseConfig>;
  /** Nominal step length in metres. Default `0.72`. */
  nominalStepLengthM?: number;
  /** Nominal walking speed in metres/second. Default `1.35`. */
  walkingSpeedMps?: number;
  /** Whether to also synthesize 50 Hz `RawSensorSample`s. Default `false`. */
  includeRawSamples?: boolean;
}

/**
 * Ground-truth user pose at a simulated step.
 */
export interface GroundTruthPose {
  t: number;
  levelOrdinal: number;
  x: number;
  y: number;
  headingDeg: number;
  cumulativeDistanceM: number;
}

/**
 * Simulated connector transition event along a multi-level route.
 */
export interface SimulatedConnectorEvent {
  t: number;
  connectorId: string;
  toLevelOrdinal: number;
}

/**
 * Output of `simulateWalk`: ground truth poses, noisy step events, and optional raw IMU samples.
 */
export interface SimulatedWalk {
  groundTruth: GroundTruthPose[];
  stepEvents: StepEvent[];
  rawSamples: RawSensorSample[];
  connectorTransitions: SimulatedConnectorEvent[];
}

function wrapDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Simulates a walk along a computed `Route`, generating ground-truth poses,
 * noisy `StepEvent`s, connector transitions, and optional jittered `RawSensorSample`s
 * with gyro bias drift and magnetic-disturbance stretches (`±20–40°`).
 *
 * @param map - `VenueMap` (used to look up connector IDs and map north offset).
 * @param route - `Route` from `findRoute`.
 * @param options - Simulation seed, speed, and noise configuration.
 * @returns `SimulatedWalk` containing ground truth and noisy measurements.
 */
export function simulateWalk(
  map: VenueMap,
  route: Route,
  options?: SimulateWalkOptions,
): SimulatedWalk {
  const rng = new SeededRandom(options?.seed ?? 42);
  const preset = NOISE_PRESETS[options?.noiseProfile ?? 'medium'];
  const noise: SimulatorNoiseConfig = { ...preset, ...options?.noiseOverrides };
  const stepLen = options?.nominalStepLengthM ?? 0.72;
  const speed = options?.walkingSpeedMps ?? 1.35;
  const stepDt = stepLen / speed;
  const mapNorthOffset = map.origin?.bearingDeg ?? 0;

  const groundTruth: GroundTruthPose[] = [];
  const stepEvents: StepEvent[] = [];
  const rawSamples: RawSensorSample[] = [];
  const connectorTransitions: SimulatedConnectorEvent[] = [];

  let t = 0;
  let cumDist = 0;
  let magDisturbanceRemaining = 0;
  let magDisturbanceOffsetDeg = 0;
  let prevTrueHeadingDeg: number | null = null;

  for (let legIdx = 0; legIdx < route.legs.length; legIdx++) {
    const leg = route.legs[legIdx];
    if (leg === undefined) {
      continue;
    }

    for (let i = 0; i < leg.points.length - 1; i++) {
      const a = leg.points[i];
      const b = leg.points[i + 1];
      if (a === undefined || b === undefined) {
        continue;
      }
      const segDist = distance(a, b);
      if (segDist < 0.05) {
        continue;
      }
      const trueHeadingDeg = bearingDeg(a, b);
      const nSteps = Math.max(1, Math.round(segDist / stepLen));
      const actualStep = segDist / nSteps;

      for (let s = 1; s <= nSteps; s++) {
        const frac = s / nSteps;
        const px = a[0] + frac * (b[0] - a[0]);
        const py = a[1] + frac * (b[1] - a[1]);
        t += stepDt;
        cumDist += actualStep;

        groundTruth.push({
          t,
          levelOrdinal: leg.levelOrdinal,
          x: px,
          y: py,
          headingDeg: trueHeadingDeg,
          cumulativeDistanceM: cumDist,
        });

        if (magDisturbanceRemaining <= 0 && rng.nextBool(noise.magneticDisturbanceProb)) {
          magDisturbanceRemaining = Math.floor(rng.nextRange(4, 10));
          const mag = rng.nextRange(
            noise.magneticOffsetDegRange[0],
            noise.magneticOffsetDegRange[1],
          );
          magDisturbanceOffsetDeg = rng.nextBool(0.5) ? mag : -mag;
        } else if (magDisturbanceRemaining > 0) {
          magDisturbanceRemaining--;
          if (magDisturbanceRemaining === 0) {
            magDisturbanceOffsetDeg = 0;
          }
        }

        const driftDeg = noise.gyroBiasDriftDegPerSec * t;
        const noisyHeadingDeg = wrapDeg(
          trueHeadingDeg + driftDeg + rng.nextGaussian(0, noise.headingNoiseDeg),
        );
        const noisyLength = Math.max(
          0.15,
          actualStep * (1 + rng.nextGaussian(0, noise.stepLengthRelNoise)),
        );

        if (!rng.nextBool(noise.missedStepProb)) {
          stepEvents.push({
            t,
            stepLengthM: noisyLength,
            headingRad: (noisyHeadingDeg * Math.PI) / 180,
          });
        }

        if (rng.nextBool(noise.falseStepProb)) {
          stepEvents.push({
            t: t + stepDt * 0.25,
            stepLengthM: Math.max(0.2, stepLen * 0.6),
            headingRad: (noisyHeadingDeg * Math.PI) / 180,
          });
        }

        if (options?.includeRawSamples) {
          const samplesPerStep = Math.max(4, Math.round(stepDt * noise.sampleRateHz));
          const baseDt = stepDt / samplesPerStep;
          const stepStartT = t - stepDt;
          let turnRateRadPerSec = 0;
          if (s === 1 && prevTrueHeadingDeg !== null) {
            let dDeg = ((trueHeadingDeg - prevTrueHeadingDeg + 540) % 360) - 180;
            if (dDeg <= -180) dDeg += 360;
            turnRateRadPerSec =
              (dDeg * Math.PI) / 180 / Math.max(baseDt, (samplesPerStep - 1) * baseDt);
          }
          for (let k = 0; k < samplesPerStep; k++) {
            const sampleT = Math.max(
              0,
              stepStartT + k * baseDt + rng.nextGaussian(0, noise.sampleJitterSec),
            );
            const phase = (2 * Math.PI * k) / samplesPerStep;
            const az = -9.81 - 2.2 * Math.sin(phase);
            const activeTurnRate = k > 0 ? turnRateRadPerSec : 0;
            rawSamples.push({
              t: sampleT,
              accel: [rng.nextGaussian(0, 0.15), rng.nextGaussian(0, 0.15), az],
              gyro: [
                0,
                0,
                -(activeTurnRate + (noise.gyroBiasDriftDegPerSec * Math.PI) / 180) +
                  rng.nextGaussian(0, 0.01),
              ],
              gravity: [0, 0, -9.81],
              compassHeadingDeg: wrapDeg(
                trueHeadingDeg + mapNorthOffset + magDisturbanceOffsetDeg + rng.nextGaussian(0, 3),
              ),
            });
          }
        }
        prevTrueHeadingDeg = trueHeadingDeg;
      }
    }

    const nextLeg = route.legs[legIdx + 1];
    if (nextLeg !== undefined) {
      const endPt: Point2D = leg.points[leg.points.length - 1] ?? [0, 0];
      const conn = map.connectors.find(
        (c) =>
          c.nodes.some(
            (n) => n.levelOrdinal === leg.levelOrdinal && distance(n.position, endPt) < 1.0,
          ) && c.nodes.some((n) => n.levelOrdinal === nextLeg.levelOrdinal),
      );
      if (conn !== undefined) {
        t += 5.0;
        connectorTransitions.push({
          t,
          connectorId: conn.id,
          toLevelOrdinal: nextLeg.levelOrdinal,
        });
      }
    }
  }

  return { groundTruth, stepEvents, rawSamples, connectorTransitions };
}
