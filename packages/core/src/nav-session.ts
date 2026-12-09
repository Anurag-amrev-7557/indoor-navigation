import { distance, pointInPolygon } from './geometry.js';
import { buildRoutingGraph } from './graph.js';
import type { RoutingGraph } from './graph.js';
import { HeadingEstimator } from './heading.js';
import type { Instruction } from './instructions.js';
import { PositioningEngine } from './particle-filter.js';
import type { Particle, PositionEstimate } from './particle-filter.js';
import { parseQrPayload } from './qr-payload.js';
import { REPLAY_SCHEMA_VERSION, serializeReplayLog } from './replay.js';
import type { ReplayEvent, ReplayHeader } from './replay.js';
import { findRoute, rerouteFrom } from './router.js';
import type { Route } from './router.js';
import type { Point2D, QrAnchor, VenueMap } from './schema.js';
import type { RawSensorSample } from './sensors.js';
import { StepDetector } from './step-detector.js';

/**
 * High-level navigation session state.
 */
export type NavSessionState =
  'unlocalized' | 'localized' | 'navigating' | 'awaiting-level-change' | 'arrived';

/**
 * Configuration options for `NavSession`.
 */
export interface NavSessionOptions {
  /** Deterministic PRNG seed for the particle filter. Default `1`. */
  seed?: number;
  /** Injected monotonic clock in milliseconds (`performance.now` in browser, mock in tests). */
  clock?: () => number;
  /** Pre-built `RoutingGraph` (avoids rebuilding when cached). */
  graph?: RoutingGraph;
  /** Heading std-dev in degrees on QR scan. Default `15`. */
  scanHeadingStdDeg?: number;
  /** Arrival latch radius in metres. Default `2.5`. */
  arrivalRadiusM?: number;
  /** Consecutive off-route steps before triggering reroute. Default `3`. */
  offRouteConsecutiveSteps?: number;
  /** Confidence threshold below which the re-locate banner is shown. Default `0.35`. */
  lowConfidenceThreshold?: number;
  /** Spread threshold (m) above which the re-locate banner is shown. Default `3.5`. */
  maxSpreadM?: number;
  /** Device model label for recorded NDJSON session logs. */
  deviceModel?: string;
}

/**
 * Pending vertical connector transition prompt.
 */
export interface PendingLevelChange {
  connectorId: string;
  connectorKind: string;
  toLevelOrdinal: number;
}

/**
 * Nearest QR anchor suggestion for re-localization.
 */
export interface NearestQrSuggestion {
  anchor: QrAnchor;
  distanceM: number;
}

/**
 * Immutable UI snapshot emitted by `NavSession.getSnapshot()`.
 */
export interface NavUiSnapshot {
  state: NavSessionState;
  estimate: PositionEstimate | null;
  route: Route | null;
  destinationPoiId: string | null;
  currentStepIndex: number;
  currentInstruction: Instruction | null;
  distanceToNextTurnM: number | null;
  relativeTurnDeg: number | null;
  pendingLevelChange: PendingLevelChange | null;
  lowConfidence: boolean;
  nearestQrAnchors: NearestQrSuggestion[];
  lastError: string | null;
  debug: {
    stepCount: number;
    lastStepMs: number;
    rawHeadingDeg: number;
    particleCount: number;
    particles: readonly Particle[];
  };
}

function pointToSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return distance(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return distance(p, [a[0] + t * dx, a[1] + t * dy]);
}

function distanceToPolyline(p: Point2D, pts: readonly Point2D[]): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1 && pts[0] !== undefined) return distance(p, pts[0]);
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a !== undefined && b !== undefined) {
      const d = pointToSegmentDistance(p, a, b);
      if (d < best) best = d;
    }
  }
  return best;
}

function progressAlongPolyline(p: Point2D, pts: readonly Point2D[]): number {
  if (pts.length < 2) return 0;
  let bestDist = Infinity;
  let bestAlong = 0;
  let cumBefore = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a === undefined || b === undefined) continue;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const segLen = Math.hypot(dx, dy);
    if (segLen <= 1e-9) continue;
    const t = Math.max(
      0,
      Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (segLen * segLen)),
    );
    const projDist = distance(p, [a[0] + t * dx, a[1] + t * dy]);
    if (projDist < bestDist) {
      bestDist = projDist;
      bestAlong = cumBefore + t * segLen;
    }
    cumBefore += segLen;
  }

  return bestAlong;
}

function wrapSignedDeg(deg: number): number {
  let d = ((deg + 180) % 360) - 180;
  if (d <= -180) d += 360;
  return d;
}

function sampleAltitudeM(sample: RawSensorSample): number | null {
  if (sample.altitudeM !== undefined && Number.isFinite(sample.altitudeM)) {
    return sample.altitudeM;
  }
  if (
    sample.pressureHpa !== undefined &&
    Number.isFinite(sample.pressureHpa) &&
    sample.pressureHpa > 0
  ) {
    // International Standard Atmosphere hypsometric approximation
    return 44330 * (1 - Math.pow(sample.pressureHpa / 1013.25, 0.1903));
  }
  return null;
}

const FLOOR_HEIGHT_TRIGGER_M = 2.2;
const BARO_CONFIRM_SAMPLES = 3;

/**
 * Pure, framework-free navigation session state machine combining
 * `StepDetector`, `HeadingEstimator`, `PositioningEngine`, and `findRoute`/`rerouteFrom`,
 * while recording an in-memory NDJSON session log.
 */
export class NavSession {
  private readonly map: VenueMap;
  private readonly graph: RoutingGraph;
  private readonly clock: () => number;
  private readonly stepDetector: StepDetector;
  private readonly headingEstimator: HeadingEstimator;
  private readonly engine: PositioningEngine;

  private readonly arrivalRadiusM: number;
  private readonly offRouteConsecutiveSteps: number;
  private readonly lowConfidenceThreshold: number;
  private readonly maxSpreadM: number;
  private readonly deviceModel: string;

  private state: NavSessionState = 'unlocalized';
  private route: Route | null = null;
  private destinationPoiId: string | null = null;
  private accessibleOnly = false;
  private offRouteStreak = 0;
  private manualLowConfidence = false;
  private lastError: string | null = null;
  private stepCount = 0;
  private lastStepMs = 0;
  private baselineAltitudeM: number | null = null;
  private baroConfirmStreak = 0;
  private readonly recordedEvents: ReplayEvent[] = [];

  constructor(map: VenueMap, options?: NavSessionOptions) {
    this.map = map;
    this.graph = options?.graph ?? buildRoutingGraph(map);
    this.clock = options?.clock ?? (() => Date.now());
    this.arrivalRadiusM = options?.arrivalRadiusM ?? 2.5;
    this.offRouteConsecutiveSteps = options?.offRouteConsecutiveSteps ?? 3;
    this.lowConfidenceThreshold = options?.lowConfidenceThreshold ?? 0.35;
    this.maxSpreadM = options?.maxSpreadM ?? 3.5;
    this.deviceModel = options?.deviceModel ?? 'unknown';

    this.stepDetector = new StepDetector();
    this.headingEstimator = new HeadingEstimator({
      mapNorthOffsetDeg: map.origin?.bearingDeg ?? 0,
    });
    this.engine = new PositioningEngine(map, {
      seed: options?.seed ?? 1,
      anchorHeadingStdDeg: options?.scanHeadingStdDeg ?? 15,
    });
  }

  /**
   * Processes a normalized `RawSensorSample`, advancing step detection, heading estimation,
   * particle filtering, off-route hysteresis, and latched arrival detection.
   */
  onSensorSample(sample: RawSensorSample): NavUiSnapshot {
    this.recordedEvents.push({
      type: 'sample',
      t: sample.t,
      accel: sample.accel,
      gyro: sample.gyro,
      ...(sample.compassHeadingDeg !== undefined
        ? { compassHeadingDeg: sample.compassHeadingDeg }
        : {}),
      ...(sample.gravity !== undefined ? { gravity: sample.gravity } : {}),
    });

    const headingRad = this.headingEstimator.update(sample);
    const step = this.stepDetector.update(sample.accel, sample.t);
    if (step !== null) {
      this.stepCount++;
      const tStart = this.clock();
      this.engine.onStep({ t: step.t, stepLengthM: step.stepLengthM, headingRad });
      this.lastStepMs = Math.max(0, this.clock() - tStart);
      this.manualLowConfidence = false;
      this.evaluateGuidanceAfterMove();
    }

    const altM = sampleAltitudeM(sample);
    if (altM !== null) {
      this.processBarometerSample(altM, sample.t);
    }

    return this.getSnapshot();
  }

  /**
   * Processes a decoded QR payload string (`indoornav:v1:<mapId>:<anchorId>`),
   * rejecting wrong `mapId` and gracefully handling unknown `anchorId`.
   */
  onQrScanned(payload: string, t = 0): NavUiSnapshot {
    const parsed = parseQrPayload(payload);
    if (parsed === null) {
      this.lastError = `Unrecognized QR payload format: "${payload}".`;
      return this.getSnapshot();
    }
    if (parsed.mapId !== this.map.id) {
      this.lastError = `QR code belongs to map "${parsed.mapId}", not "${this.map.id}".`;
      return this.getSnapshot();
    }
    const anchor = this.map.qrAnchors.find((a) => a.id === parsed.anchorId);
    if (anchor === undefined) {
      this.lastError = `Unknown QR anchor "${parsed.anchorId}" in this map.`;
      return this.getSnapshot();
    }

    this.lastError = null;
    this.manualLowConfidence = false;
    this.offRouteStreak = 0;
    this.recordedEvents.push({ type: 'anchor', t, anchorId: anchor.id });
    this.headingEstimator.applyAbsoluteCorrection(anchor.headingDeg, { scanPose: true });

    if (this.engine.getEstimate() === null) {
      this.engine.initFromAnchor(anchor);
    } else {
      this.engine.onAnchorScan(anchor);
    }

    if (this.state === 'unlocalized') {
      this.state = 'localized';
    }
    this.evaluateGuidanceAfterMove();
    return this.getSnapshot();
  }

  /**
   * Sets the destination POI and computes an initial route from the current estimate.
   */
  setDestination(poiId: string, options?: { accessibleOnly?: boolean }): NavUiSnapshot {
    this.destinationPoiId = poiId;
    this.accessibleOnly = options?.accessibleOnly ?? false;
    this.offRouteStreak = 0;
    this.lastError = null;

    const est = this.engine.getEstimate();
    if (est === null) {
      this.lastError = 'Scan a QR anchor first to localize your position.';
      return this.getSnapshot();
    }

    const res = findRoute(
      this.graph,
      { levelOrdinal: est.levelOrdinal, x: est.x, y: est.y },
      poiId,
      { accessibleOnly: this.accessibleOnly },
    );
    if (!res.ok) {
      this.route = null;
      this.lastError = res.error.message;
      return this.getSnapshot();
    }

    this.route = res.route;
    this.state = 'navigating';
    this.evaluateGuidanceAfterMove();
    return this.getSnapshot();
  }

  /**
   * Confirms that the user has completed a connector transition to `toLevelOrdinal`.
   */
  confirmLevelChange(connectorId: string, toLevelOrdinal: number, t = 0): NavUiSnapshot {
    this.recordedEvents.push({ type: 'connector', t, connectorId, toLevelOrdinal });
    this.engine.onConnectorTransition(connectorId, toLevelOrdinal);
    this.offRouteStreak = 0;
    this.baselineAltitudeM = null;
    this.baroConfirmStreak = 0;
    if (this.destinationPoiId !== null) {
      this.rerouteNow();
    } else {
      this.state = 'localized';
    }
    return this.getSnapshot();
  }

  /**
   * Manual "Set my level" override when the user corrects their floor.
   */
  setLevel(levelOrdinal: number, t = 0): NavUiSnapshot {
    const level = this.map.levels.find((l) => l.ordinal === levelOrdinal);
    if (level === undefined) {
      this.lastError = `Unknown level ordinal ${String(levelOrdinal)}.`;
      return this.getSnapshot();
    }

    const est = this.engine.getEstimate();
    const pos: Point2D =
      est !== null &&
      level.walkableAreas.some((a) => pointInPolygon([est.x, est.y], a.outer, a.holes))
        ? [est.x, est.y]
        : (level.walkableAreas[0]?.outer[0] ?? [0, 0]);

    this.engine.initFromAnchor({
      id: `manual-l${String(levelOrdinal)}`,
      levelOrdinal,
      position: pos,
      headingDeg: est?.headingDeg ?? 0,
      payload: `manual://level/${String(levelOrdinal)}`,
    });
    this.manualLowConfidence = true;
    this.recordedEvents.push({
      type: 'checkpoint',
      t,
      levelOrdinal,
      x: pos[0],
      y: pos[1],
    });
    if (this.destinationPoiId !== null) {
      this.rerouteNow();
    }
    return this.getSnapshot();
  }

  /**
   * Manual "I'm lost, re-scan" trigger showing the low-confidence banner and nearest QR anchors.
   */
  markLost(): NavUiSnapshot {
    this.manualLowConfidence = true;
    return this.getSnapshot();
  }

  /**
   * Clears the active destination and returns to `'localized'` (or `'unlocalized'`).
   */
  clearDestination(): NavUiSnapshot {
    this.route = null;
    this.destinationPoiId = null;
    this.offRouteStreak = 0;
    this.state = this.engine.getEstimate() !== null ? 'localized' : 'unlocalized';
    return this.getSnapshot();
  }

  /**
   * Exports the recorded session as an NDJSON string for offline evaluation.
   */
  exportSessionNdjson(): string {
    const header: ReplayHeader = {
      type: 'header',
      schemaVersion: REPLAY_SCHEMA_VERSION,
      deviceModel: this.deviceModel,
      carryMode: 'held in front',
      mapId: this.map.id,
      mapVersion: this.map.schemaVersion,
      sampleRateHz: 50,
    };
    return serializeReplayLog(header, this.recordedEvents);
  }

  /**
   * Returns the current `NavUiSnapshot`.
   */
  getSnapshot(): NavUiSnapshot {
    const estimate = this.engine.getEstimate();
    const lowConfidence =
      this.manualLowConfidence ||
      (estimate !== null &&
        (estimate.confidence < this.lowConfidenceThreshold || estimate.spreadM > this.maxSpreadM));

    const nearestQrAnchors = this.computeNearestAnchors(estimate);
    const pendingLevelChange = this.computePendingLevelChange(estimate);
    const { currentStepIndex, currentInstruction, distanceToNextTurnM, relativeTurnDeg } =
      this.computeStepGuidance(estimate);

    return {
      state: this.state,
      estimate,
      route: this.route,
      destinationPoiId: this.destinationPoiId,
      currentStepIndex,
      currentInstruction,
      distanceToNextTurnM,
      relativeTurnDeg,
      pendingLevelChange,
      lowConfidence,
      nearestQrAnchors,
      lastError: this.lastError,
      debug: {
        stepCount: this.stepCount,
        lastStepMs: this.lastStepMs,
        rawHeadingDeg: this.headingEstimator.getHeadingDeg(),
        particleCount: this.engine.getParticles().length,
        particles: this.engine.getParticles(),
      },
    };
  }

  private evaluateGuidanceAfterMove(): void {
    if (this.state === 'arrived') {
      // Latched arrival: never flip back from jitter
      return;
    }
    const est = this.engine.getEstimate();
    if (est === null || this.route === null || this.destinationPoiId === null) {
      return;
    }

    const destPoi = this.findPoi(this.destinationPoiId);
    if (
      destPoi !== null &&
      destPoi.levelOrdinal === est.levelOrdinal &&
      distance([est.x, est.y], destPoi.position) <= this.arrivalRadiusM
    ) {
      this.state = 'arrived';
      return;
    }

    const pending = this.computePendingLevelChange(est);
    if (pending !== null) {
      const leg = this.route.legs.find((l) => l.levelOrdinal === est.levelOrdinal);
      const endPt = leg?.points[leg.points.length - 1];
      if (endPt !== undefined && distance([est.x, est.y], endPt) <= 2.5) {
        this.state = 'awaiting-level-change';
        return;
      }
    }

    this.state = 'navigating';

    const lowConf =
      this.manualLowConfidence ||
      est.confidence < this.lowConfidenceThreshold ||
      est.spreadM > this.maxSpreadM;

    const activeLeg = this.route.legs.find((l) => l.levelOrdinal === est.levelOrdinal);
    if (activeLeg === undefined) {
      if (!lowConf) {
        this.offRouteStreak++;
        if (this.offRouteStreak >= this.offRouteConsecutiveSteps) {
          this.rerouteNow();
        }
      }
      return;
    }

    const offDist = distanceToPolyline([est.x, est.y], activeLeg.points);
    const offRouteThreshold = Math.max(3.0, 2 * est.spreadM);
    if (offDist > offRouteThreshold) {
      this.offRouteStreak++;
      if (this.offRouteStreak >= this.offRouteConsecutiveSteps && !lowConf) {
        this.rerouteNow();
      }
    } else {
      this.offRouteStreak = 0;
    }
  }

  private processBarometerSample(altM: number, t: number): void {
    const est = this.engine.getEstimate();
    if (est === null) {
      this.baselineAltitudeM = altM;
      this.baroConfirmStreak = 0;
      return;
    }

    if (this.state !== 'awaiting-level-change') {
      // Slowly track baseline altitude while on a steady floor
      this.baselineAltitudeM =
        this.baselineAltitudeM === null ? altM : this.baselineAltitudeM * 0.95 + altM * 0.05;
      this.baroConfirmStreak = 0;
      return;
    }

    const pending = this.computePendingLevelChange(est);
    if (pending === null || this.baselineAltitudeM === null) {
      return;
    }

    const levelDiff = pending.toLevelOrdinal - est.levelOrdinal;
    if (levelDiff === 0) {
      return;
    }

    const deltaM = altM - this.baselineAltitudeM;
    const expectedSign = Math.sign(levelDiff);
    if (deltaM * expectedSign >= FLOOR_HEIGHT_TRIGGER_M) {
      this.baroConfirmStreak++;
      if (this.baroConfirmStreak >= BARO_CONFIRM_SAMPLES) {
        this.baselineAltitudeM = altM;
        this.baroConfirmStreak = 0;
        this.confirmLevelChange(pending.connectorId, pending.toLevelOrdinal, t);
      }
    } else {
      this.baroConfirmStreak = 0;
    }
  }

  private rerouteNow(): void {
    const est = this.engine.getEstimate();
    if (est === null || this.route === null) return;
    const res = rerouteFrom(
      this.graph,
      this.route,
      { levelOrdinal: est.levelOrdinal, x: est.x, y: est.y },
      { accessibleOnly: this.accessibleOnly },
    );
    if (res.ok) {
      this.route = res.route;
      this.offRouteStreak = 0;
      this.state = 'navigating';
      this.lastError = null;
    } else {
      this.lastError = res.error.message;
    }
  }

  private findPoi(poiId: string): { levelOrdinal: number; position: Point2D } | null {
    for (const l of this.map.levels) {
      const poi = l.pois.find((p) => p.id === poiId);
      if (poi !== undefined) return { levelOrdinal: l.ordinal, position: poi.position };
    }
    return null;
  }

  private computeNearestAnchors(estimate: PositionEstimate | null): NearestQrSuggestion[] {
    if (estimate === null) {
      return this.map.qrAnchors.slice(0, 3).map((anchor) => ({ anchor, distanceM: 0 }));
    }
    return this.map.qrAnchors
      .filter((a) => a.levelOrdinal === estimate.levelOrdinal)
      .map((anchor) => ({
        anchor,
        distanceM: distance([estimate.x, estimate.y], anchor.position),
      }))
      .sort((a, b) => a.distanceM - b.distanceM)
      .slice(0, 3);
  }

  private computePendingLevelChange(estimate: PositionEstimate | null): PendingLevelChange | null {
    if (estimate === null || this.route === null) return null;
    const step = this.route.steps.find(
      (s) => s.kind === 'connector' && s.levelOrdinal === estimate.levelOrdinal,
    );
    if (step?.toLevelOrdinal === undefined || step.connectorKind === undefined) {
      return null;
    }
    const leg = this.route.legs.find((l) => l.levelOrdinal === estimate.levelOrdinal);
    const endPt = leg?.points[leg.points.length - 1];
    const conn = this.map.connectors.find(
      (c) =>
        c.kind === step.connectorKind &&
        c.nodes.some(
          (n) =>
            n.levelOrdinal === estimate.levelOrdinal &&
            (endPt === undefined || distance(n.position, endPt) < 1.5),
        ),
    );
    if (conn === undefined) return null;
    return {
      connectorId: conn.id,
      connectorKind: conn.kind,
      toLevelOrdinal: step.toLevelOrdinal,
    };
  }

  private computeStepGuidance(estimate: PositionEstimate | null): {
    currentStepIndex: number;
    currentInstruction: Instruction | null;
    distanceToNextTurnM: number | null;
    relativeTurnDeg: number | null;
  } {
    if (this.route === null || this.route.steps.length === 0) {
      return {
        currentStepIndex: 0,
        currentInstruction: null,
        distanceToNextTurnM: null,
        relativeTurnDeg: null,
      };
    }
    if (this.state === 'arrived') {
      const lastIdx = this.route.steps.length - 1;
      return {
        currentStepIndex: lastIdx,
        currentInstruction: this.route.steps[lastIdx] ?? null,
        distanceToNextTurnM: 0,
        relativeTurnDeg: 0,
      };
    }

    const levelOrd = estimate?.levelOrdinal ?? this.route.legs[0]?.levelOrdinal ?? 0;
    const firstLevelIdx = this.route.steps.findIndex((s) => s.levelOrdinal === levelOrd);
    if (firstLevelIdx < 0) {
      const fallback = this.route.steps[0] ?? null;
      return {
        currentStepIndex: 0,
        currentInstruction: fallback,
        distanceToNextTurnM: fallback?.distanceM ?? null,
        relativeTurnDeg:
          fallback !== null && estimate !== null
            ? wrapSignedDeg(fallback.bearingDeg - estimate.headingDeg)
            : null,
      };
    }

    const activeLeg = this.route.legs.find((l) => l.levelOrdinal === levelOrd);
    const progressM =
      estimate !== null && activeLeg !== undefined
        ? progressAlongPolyline([estimate.x, estimate.y], activeLeg.points)
        : 0;

    let chosenIdx = firstLevelIdx;
    let remainingM = this.route.steps[firstLevelIdx]?.distanceM ?? 0;
    let cumM = 0;

    for (let i = firstLevelIdx; i < this.route.steps.length; i++) {
      const step = this.route.steps[i];
      if (step?.levelOrdinal !== levelOrd) {
        break;
      }
      if (step.kind === 'connector' || step.kind === 'arrive') {
        chosenIdx = i;
        remainingM = 0;
        break;
      }
      cumM += step.distanceM;
      if (progressM < cumM - 0.5) {
        chosenIdx = i;
        remainingM = Math.max(0, cumM - progressM);
        break;
      }
      chosenIdx = i;
      remainingM = 0;
    }

    const inst = this.route.steps[chosenIdx] ?? this.route.steps[0] ?? null;
    const relativeTurnDeg =
      inst !== null && estimate !== null
        ? wrapSignedDeg(inst.bearingDeg - estimate.headingDeg)
        : null;

    return {
      currentStepIndex: chosenIdx,
      currentInstruction: inst,
      distanceToNextTurnM: inst !== null ? remainingM : null,
      relativeTurnDeg,
    };
  }
}
