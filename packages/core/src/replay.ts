import { HeadingEstimator } from './heading.js';
import { PositioningEngine } from './particle-filter.js';
import type { ParticleFilterOptions, PositionEstimate } from './particle-filter.js';
import type { VenueMap } from './schema.js';
import { mergeMotionAndOrientation } from './sensor-normalize.js';
import type {
  PlatformKind,
  RawMotionRecord,
  RawOrientationRecord,
  StillnessCalibration,
} from './sensor-normalize.js';
import type { DeviceOrientation, RawSensorSample } from './sensors.js';
import { StepDetector } from './step-detector.js';
import type { StepDetectorOptions } from './step-detector.js';

/**
 * Current NDJSON replay log format version (`2.0.0` with raw motion/orientation lines).
 * `1.0.0` logs with pre-merged `sample` lines remain supported.
 */
export const REPLAY_SCHEMA_VERSION = '2.0.0' as const;

/**
 * Header line at the start of an NDJSON replay log.
 */
export interface ReplayHeader {
  type: 'header';
  schemaVersion: string;
  deviceModel: string;
  userAgent?: string;
  platform?: PlatformKind;
  normalizerVersion?: string;
  carryMode?: string;
  mapId: string;
  mapVersion: string;
  sampleRateHz: number;
  calibration?: StillnessCalibration;
}

/**
 * Pre-normalized IMU/compass sample event (v1.0.0 format).
 */
export interface ReplaySampleEvent {
  type: 'sample';
  t: number;
  accel: [number, number, number];
  gyro: [number, number, number];
  compassHeadingDeg?: number;
  gravity?: [number, number, number];
  orientation?: DeviceOrientation;
}

/**
 * Raw `DeviceMotionEvent` line (v2.0.0 format).
 */
export interface ReplayMotionEvent extends RawMotionRecord {
  type: 'motion';
}

/**
 * Raw `DeviceOrientationEvent` line (v2.0.0 format).
 */
export interface ReplayOrientationEvent extends RawOrientationRecord {
  type: 'orientation';
}

/**
 * QR anchor scan event in an NDJSON replay log.
 */
export interface ReplayAnchorEvent {
  type: 'anchor';
  t: number;
  anchorId: string;
}

/**
 * Connector transition event in an NDJSON replay log.
 */
export interface ReplayConnectorEvent {
  type: 'connector';
  t: number;
  connectorId: string;
  toLevelOrdinal: number;
}

/**
 * Ground-truth checkpoint event for evaluating real phone recordings.
 */
export interface ReplayCheckpointEvent {
  type: 'checkpoint';
  t: number;
  poiId?: string;
  levelOrdinal?: number;
  x?: number;
  y?: number;
}

/**
 * Union of all event lines in an NDJSON replay log (v1.0.0 and v2.0.0).
 */
export type ReplayEvent =
  | ReplaySampleEvent
  | ReplayMotionEvent
  | ReplayOrientationEvent
  | ReplayAnchorEvent
  | ReplayConnectorEvent
  | ReplayCheckpointEvent;

/**
 * Parsed NDJSON replay log.
 */
export interface ParsedReplayLog {
  header: ReplayHeader;
  events: ReplayEvent[];
}

/**
 * Unified timeline item produced by `normalizeLog`.
 */
export type NormalizedTimelineEvent =
  | { type: 'sample'; t: number; sample: RawSensorSample }
  | ReplayAnchorEvent
  | ReplayConnectorEvent
  | ReplayCheckpointEvent;

/**
 * Output of `normalizeLog`: normalized sensor samples merged with discrete events.
 */
export interface NormalizedReplayLog {
  header: ReplayHeader;
  timeline: NormalizedTimelineEvent[];
}

/**
 * Estimate recorded at a checkpoint during offline replay.
 */
export interface CheckpointEstimate {
  t: number;
  checkpoint: ReplayCheckpointEvent;
  estimate: PositionEstimate | null;
}

/**
 * Result of replaying a log through `StepDetector`, `HeadingEstimator`, and `PositioningEngine`.
 */
export interface ReplayResult {
  estimates: { t: number; estimate: PositionEstimate }[];
  checkpoints: CheckpointEstimate[];
  finalEstimate: PositionEstimate | null;
  stepCount: number;
}

/**
 * Serializes a `ReplayHeader` and `ReplayEvent[]` into NDJSON format.
 *
 * @param header - Log metadata header.
 * @param events - Ordered replay events.
 * @returns NDJSON string (one JSON object per line).
 */
export function serializeReplayLog(header: ReplayHeader, events: readonly ReplayEvent[]): string {
  const lines = [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))];
  return `${lines.join('\n')}\n`;
}

/**
 * Parses an NDJSON replay log string into a `ReplayHeader` and `ReplayEvent[]`.
 * Backward-compatible with both `1.0.0` (`sample` lines) and `2.0.0` (`motion`/`orientation` lines).
 *
 * @param ndjson - Raw NDJSON text.
 * @returns Parsed header and events.
 */
export function parseReplayLog(ndjson: string): ParsedReplayLog {
  const lines = ndjson
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const headerLine = lines[0];
  if (headerLine === undefined) {
    throw new Error('Replay log is empty; expected a header line.');
  }
  const parsedHeader = JSON.parse(headerLine) as Partial<ReplayHeader>;
  if (parsedHeader.type !== 'header') {
    throw new Error('First line of replay log must be a header object.');
  }
  const header = parsedHeader as ReplayHeader;

  const events: ReplayEvent[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line !== undefined) {
      events.push(JSON.parse(line) as ReplayEvent);
    }
  }

  return { header, events };
}

/**
 * Normalizes a parsed v1 (`sample`) or v2 (`motion` + `orientation`) replay log
 * into a single time-ordered `NormalizedReplayLog` using `mergeMotionAndOrientation`.
 *
 * @param log - Parsed replay log.
 * @returns `NormalizedReplayLog` ready for offline or online evaluation.
 */
export function normalizeLog(log: ParsedReplayLog): NormalizedReplayLog {
  const motions: ReplayMotionEvent[] = [];
  const orientations: ReplayOrientationEvent[] = [];
  const discrete: NormalizedTimelineEvent[] = [];

  for (const ev of log.events) {
    switch (ev.type) {
      case 'motion':
        motions.push(ev);
        break;
      case 'orientation':
        orientations.push(ev);
        break;
      case 'sample':
        discrete.push({ type: 'sample', t: ev.t, sample: ev });
        break;
      case 'anchor':
      case 'connector':
      case 'checkpoint':
        discrete.push(ev);
        break;
    }
  }

  if (motions.length > 0) {
    motions.sort((a, b) => a.t - b.t);
    orientations.sort((a, b) => a.t - b.t);
    const merged = mergeMotionAndOrientation(
      motions,
      orientations,
      0.1,
      log.header.calibration,
      log.header.platform ?? 'unknown',
    );
    for (const sample of merged) {
      discrete.push({ type: 'sample', t: sample.t, sample });
    }
  }

  discrete.sort((a, b) => a.t - b.t);
  return { header: log.header, timeline: discrete };
}

/**
 * Replays a parsed NDJSON log through `normalizeLog`, `StepDetector`, `HeadingEstimator`,
 * and `PositioningEngine` so real phone recordings can be evaluated offline.
 *
 * @param log - Parsed replay log (v1 or v2).
 * @param map - `VenueMap` matching the recording.
 * @param options - Optional step detector and particle filter options.
 * @returns `ReplayResult` with per-step estimates, checkpoint evaluations, and step count.
 */
export function replayLog(
  log: ParsedReplayLog,
  map: VenueMap,
  options?: {
    stepDetector?: StepDetectorOptions;
    particleFilter?: ParticleFilterOptions;
  },
): ReplayResult {
  const normalized = normalizeLog(log);
  const stepDetector = new StepDetector(options?.stepDetector);
  const headingEstimator = new HeadingEstimator({
    mapNorthOffsetDeg: map.origin?.bearingDeg ?? 0,
  });
  const engine = new PositioningEngine(map, options?.particleFilter);

  const anchorsById = new Map(map.qrAnchors.map((a) => [a.id, a]));
  const estimates: { t: number; estimate: PositionEstimate }[] = [];
  const checkpoints: CheckpointEstimate[] = [];
  let stepCount = 0;

  for (const event of normalized.timeline) {
    switch (event.type) {
      case 'anchor': {
        const anchor = anchorsById.get(event.anchorId);
        if (anchor !== undefined) {
          headingEstimator.applyAbsoluteCorrection(anchor.headingDeg);
          engine.onAnchorScan(anchor);
          const est = engine.getEstimate();
          if (est !== null) {
            estimates.push({ t: event.t, estimate: est });
          }
        }
        break;
      }
      case 'connector': {
        engine.onConnectorTransition(event.connectorId, event.toLevelOrdinal);
        const est = engine.getEstimate();
        if (est !== null) {
          estimates.push({ t: event.t, estimate: est });
        }
        break;
      }
      case 'sample': {
        const headingRad = headingEstimator.update(event.sample);
        const step = stepDetector.update(event.sample.accel, event.sample.t);
        if (step !== null) {
          stepCount++;
          engine.onStep({ t: step.t, stepLengthM: step.stepLengthM, headingRad });
          const est = engine.getEstimate();
          if (est !== null) {
            estimates.push({ t: step.t, estimate: est });
          }
        }
        break;
      }
      case 'checkpoint': {
        checkpoints.push({
          t: event.t,
          checkpoint: event,
          estimate: engine.getEstimate(),
        });
        break;
      }
    }
  }

  return {
    estimates,
    checkpoints,
    finalEstimate: engine.getEstimate(),
    stepCount,
  };
}
