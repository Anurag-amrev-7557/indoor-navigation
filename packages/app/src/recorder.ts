import {
  HeadingEstimator,
  NORMALIZER_VERSION,
  REPLAY_SCHEMA_VERSION,
  StepDetector,
  calibrateStillness,
  normalizeMotionSample,
  serializeReplayLog,
} from '@indoor-nav/core';
import type {
  PlatformKind,
  RawMotionRecord,
  RawOrientationRecord,
  ReplayEvent,
  ReplayHeader,
  VenueMap,
} from '@indoor-nav/core';

/**
 * Recording session state.
 */
export type RecorderState = 'idle' | 'calibrating' | 'recording' | 'stopped';

/**
 * Pure recording session controller that collects raw `motion` and `orientation` events,
 * runs a 3-second stillness calibration, tracks live steps via `sensor-normalize`,
 * and builds the v2.0.0 NDJSON log with header computed at export time.
 */
export class RecordingSession {
  private state: RecorderState = 'idle';
  private startWallMs = 0;
  private calibrationEndT = 3.0;
  private readonly calibrationMotions: RawMotionRecord[] = [];
  private readonly events: ReplayEvent[] = [];
  private latestOrientation: RawOrientationRecord | undefined;

  private motionCount = 0;
  private lastMotionT = 0;
  private liveStepCount = 0;
  private readonly stepDetector = new StepDetector();
  private readonly headingEstimator: HeadingEstimator;

  private readonly map: VenueMap;
  private readonly deviceModel: string;
  private readonly userAgent: string;
  private readonly platform: PlatformKind;

  constructor(map: VenueMap, deviceModel: string, userAgent: string, platform: PlatformKind) {
    this.map = map;
    this.deviceModel = deviceModel;
    this.userAgent = userAgent;
    this.platform = platform;
    this.headingEstimator = new HeadingEstimator({
      mapNorthOffsetDeg: map.origin?.bearingDeg ?? 0,
    });
  }

  getState(): RecorderState {
    return this.state;
  }

  getStats(): { motionCount: number; measuredRateHz: number; liveStepCount: number } {
    const rate = this.lastMotionT > 0.25 ? this.motionCount / this.lastMotionT : 0;
    return {
      motionCount: this.motionCount,
      measuredRateHz: rate,
      liveStepCount: this.liveStepCount,
    };
  }

  startCalibration(nowMs: number): void {
    this.state = 'calibrating';
    this.startWallMs = nowMs;
    this.calibrationEndT = 3.0;
    this.calibrationMotions.length = 0;
    this.events.length = 0;
    this.motionCount = 0;
    this.lastMotionT = 0;
    this.liveStepCount = 0;
  }

  onMotion(
    nowMs: number,
    accel: [number, number, number],
    rotRate: [number | null, number | null, number | null],
    intervalMs?: number,
  ): void {
    if (this.state !== 'calibrating' && this.state !== 'recording') {
      return;
    }
    const t = Math.max(0, (nowMs - this.startWallMs) / 1000);
    const rec: RawMotionRecord = {
      t,
      accelIncludingGravity: accel,
      rotationRateDegPerSec: rotRate,
    };
    if (intervalMs !== undefined) {
      rec.intervalMs = intervalMs;
    }

    if (this.state === 'calibrating') {
      this.calibrationMotions.push(rec);
      if (t >= this.calibrationEndT) {
        this.state = 'recording';
      }
      return;
    }

    this.motionCount++;
    this.lastMotionT = t;
    this.events.push({ type: 'motion', ...rec });

    // Live pipeline uses the exact same normalizer module
    const normalized = normalizeMotionSample(rec, this.latestOrientation, undefined, this.platform);
    this.headingEstimator.update(normalized);
    if (this.stepDetector.update(normalized.accel, normalized.t) !== null) {
      this.liveStepCount++;
    }
  }

  onOrientation(
    nowMs: number,
    alpha: number | null,
    beta: number | null,
    gamma: number | null,
    absolute: boolean,
    webkitCompassHeading?: number,
  ): void {
    if (this.state !== 'calibrating' && this.state !== 'recording') {
      return;
    }
    const t = Math.max(0, (nowMs - this.startWallMs) / 1000);
    const rec: RawOrientationRecord = { t, alpha, beta, gamma, absolute };
    if (webkitCompassHeading !== undefined) {
      rec.webkitCompassHeading = webkitCompassHeading;
    }
    this.latestOrientation = rec;

    if (this.state === 'recording') {
      this.events.push({ type: 'orientation', ...rec });
    }
  }

  logCheckpoint(nowMs: number, poiId: string): void {
    if (this.state !== 'recording') {
      return;
    }
    const t = Math.max(0, (nowMs - this.startWallMs) / 1000);
    this.events.push({ type: 'checkpoint', t, poiId });
  }

  logAnchorScan(nowMs: number, anchorId: string): void {
    if (this.state !== 'recording') {
      return;
    }
    const t = Math.max(0, (nowMs - this.startWallMs) / 1000);
    this.events.push({ type: 'anchor', t, anchorId });
    const anchor = this.map.qrAnchors.find((a) => a.id === anchorId);
    if (anchor !== undefined) {
      this.headingEstimator.applyAbsoluteCorrection(anchor.headingDeg);
    }
  }

  stop(): void {
    this.state = 'stopped';
  }

  exportNdjson(): string {
    const calibration = calibrateStillness(this.calibrationMotions, this.platform);
    const sampleRateHz =
      this.lastMotionT > 0 ? Number((this.motionCount / this.lastMotionT).toFixed(2)) : 0;

    const header: ReplayHeader = {
      type: 'header',
      schemaVersion: REPLAY_SCHEMA_VERSION,
      deviceModel: this.deviceModel || 'unknown',
      userAgent: this.userAgent,
      platform: this.platform,
      normalizerVersion: NORMALIZER_VERSION,
      carryMode: 'held in front',
      mapId: this.map.id,
      mapVersion: this.map.schemaVersion,
      sampleRateHz,
      calibration,
    };

    return serializeReplayLog(header, this.events);
  }
}
