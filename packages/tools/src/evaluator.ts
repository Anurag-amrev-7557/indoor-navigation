import {
  HeadingEstimator,
  NavSession,
  PositioningEngine,
  StepDetector,
  buildRoutingGraph,
  distance,
  findRoute,
  formatQrPayload,
  normalizeLog,
  parseReplayLog,
  segmentInsidePolygon,
} from '@indoor-nav/core';
import type {
  HeadingEstimatorOptions,
  ParticleFilterOptions,
  PositionEstimate,
  ReplayCheckpointEvent,
  RouteEndpoint,
  VenueMap,
} from '@indoor-nav/core';

/**
 * Per-checkpoint evaluation error.
 */
export interface CheckpointError {
  t: number;
  label: string;
  errorM: number;
}

/**
 * Summary metrics for one ablation variant.
 */
export interface VariantMetrics {
  medianErrorM: number;
  p90ErrorM: number;
  minErrorM: number;
  maxErrorM: number;
  checkpointErrors: CheckpointError[];
  wallCrossings: number;
}

/**
 * Optional configuration for `evaluateLog`.
 */
export interface EvaluateLogOptions {
  seed?: number;
  groundTruthUncertaintyM?: number;
  particleFilter?: Omit<ParticleFilterOptions, 'seed' | 'useMapConstraint'>;
  headingEstimator?: Omit<HeadingEstimatorOptions, 'mapNorthOffsetDeg'>;
  /** Optional destination POI ID for NavSession replay (reroutes & appDeclaredArrived). */
  destinationPoiId?: string;
}

/**
 * Complete offline evaluation report for a recorded walk log.
 */
export interface EvaluationReport {
  detectedSteps: number;
  expectedDistanceM: number;
  expectedSteps: number;
  strideCalibrationFactor: number;
  durationSec: number;
  groundTruthUncertaintyM: number;
  groundTruthArrived: boolean | null;
  appDeclaredArrived: boolean | null;
  scansUsed: number | null;
  reroutes: number | null;
  maxSingleStepJumpM: number;
  stuckDetected: boolean;
  pdrOnly: VariantMetrics;
  pdrPlusMap: VariantMetrics;
  pdrPlusMapPlusQr: VariantMetrics;
  pathCsv: string;
  overlaySvg: string;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx] ?? 0;
}

function resolveCheckpointPose(
  cp: ReplayCheckpointEvent,
  map: VenueMap,
): { levelOrdinal: number; x: number; y: number; label: string; endpoint: RouteEndpoint } | null {
  if (cp.poiId !== undefined) {
    for (const level of map.levels) {
      const poi = level.pois.find((p) => p.id === cp.poiId);
      if (poi !== undefined) {
        return {
          levelOrdinal: level.ordinal,
          x: poi.position[0],
          y: poi.position[1],
          label: poi.id,
          endpoint: poi.id,
        };
      }
    }
  }
  if (cp.levelOrdinal !== undefined && cp.x !== undefined && cp.y !== undefined) {
    return {
      levelOrdinal: cp.levelOrdinal,
      x: cp.x,
      y: cp.y,
      label: `(${cp.x.toFixed(1)},${cp.y.toFixed(1)})`,
      endpoint: { levelOrdinal: cp.levelOrdinal, x: cp.x, y: cp.y },
    };
  }
  return null;
}

function runVariant(
  ndjson: string,
  map: VenueMap,
  seed: number,
  options: {
    useMapConstraint: boolean;
    useAllAnchors: boolean;
    particleFilter?: Omit<ParticleFilterOptions, 'seed' | 'useMapConstraint'>;
    headingEstimator?: Omit<HeadingEstimatorOptions, 'mapNorthOffsetDeg'>;
  },
): {
  metrics: VariantMetrics;
  stepCount: number;
  anchorCount: number;
  durationSec: number;
  maxSingleStepJumpM: number;
  stuckDetected: boolean;
  estimates: { t: number; estimate: PositionEstimate }[];
} {
  const parsed = parseReplayLog(ndjson);
  const normalized = normalizeLog(parsed);

  const stepDetector = new StepDetector();
  const headingEstimator = new HeadingEstimator({
    ...options.headingEstimator,
    mapNorthOffsetDeg: map.origin?.bearingDeg ?? 0,
  });
  const engine = new PositioningEngine(map, {
    particleCount: 400,
    ...options.particleFilter,
    seed,
    useMapConstraint: options.useMapConstraint,
  });

  const anchorsById = new Map(map.qrAnchors.map((a) => [a.id, a]));
  const estimates: { t: number; estimate: PositionEstimate }[] = [];
  const checkpointErrors: CheckpointError[] = [];
  let anchorCount = 0;
  let usedAnchors = 0;
  let stepCount = 0;
  let wallCrossings = 0;
  let prevEst: PositionEstimate | null = null;
  let firstT: number | null = null;
  let lastT = 0;

  let maxSingleStepJumpM = 0;
  const recentStepPositions: PositionEstimate[] = [];
  let stuckDetected = false;

  for (const event of normalized.timeline) {
    firstT ??= event.t;
    lastT = Math.max(lastT, event.t);

    switch (event.type) {
      case 'anchor': {
        const anchor = anchorsById.get(event.anchorId);
        if (anchor !== undefined && (anchorCount === 0 || options.useAllAnchors)) {
          headingEstimator.applyAbsoluteCorrection(anchor.headingDeg);
          engine.onAnchorScan(anchor);
          usedAnchors++;
          const est = engine.getEstimate();
          if (est !== null) {
            estimates.push({ t: event.t, estimate: est });
            prevEst = est;
          }
        }
        anchorCount++;
        break;
      }
      case 'connector': {
        engine.onConnectorTransition(event.connectorId, event.toLevelOrdinal);
        const est = engine.getEstimate();
        if (est !== null) {
          estimates.push({ t: event.t, estimate: est });
          prevEst = est;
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
            if (prevEst !== null && prevEst.levelOrdinal === est.levelOrdinal) {
              const prev = prevEst;
              const moveDist = distance([prev.x, prev.y], [est.x, est.y]);
              const excessJump = Math.max(0, moveDist - (step.stepLengthM + est.spreadM));
              if (excessJump > maxSingleStepJumpM) {
                maxSingleStepJumpM = excessJump;
              }
              const lvl = map.levels.find((l) => l.ordinal === est.levelOrdinal);
              const inside =
                lvl?.walkableAreas.some((a) =>
                  segmentInsidePolygon([prev.x, prev.y], [est.x, est.y], a.outer, a.holes),
                ) ?? false;
              if (!inside) {
                wallCrossings++;
              }
            }
            recentStepPositions.push(est);
            if (recentStepPositions.length >= 8) {
              const windowStart = recentStepPositions[recentStepPositions.length - 8];
              if (
                windowStart?.levelOrdinal === est.levelOrdinal &&
                distance([windowStart.x, windowStart.y], [est.x, est.y]) < 0.3
              ) {
                stuckDetected = true;
              }
            }
            estimates.push({ t: step.t, estimate: est });
            prevEst = est;
          }
        }
        break;
      }
      case 'checkpoint': {
        const gt = resolveCheckpointPose(event, map);
        const est = engine.getEstimate();
        if (gt !== null && est !== null) {
          const err =
            gt.levelOrdinal === est.levelOrdinal
              ? distance([gt.x, gt.y], [est.x, est.y])
              : distance([gt.x, gt.y], [est.x, est.y]) + 10;
          checkpointErrors.push({ t: event.t, label: gt.label, errorM: err });
        }
        break;
      }
    }
  }

  const sorted = checkpointErrors.map((c) => c.errorM).sort((a, b) => a - b);
  return {
    metrics: {
      medianErrorM: percentile(sorted, 0.5),
      p90ErrorM: percentile(sorted, 0.9),
      minErrorM: sorted[0] ?? 0,
      maxErrorM: sorted[sorted.length - 1] ?? 0,
      checkpointErrors,
      wallCrossings,
    },
    stepCount,
    anchorCount: usedAnchors,
    durationSec: firstT !== null ? Math.max(0, lastT - firstT) : 0,
    maxSingleStepJumpM,
    stuckDetected,
    estimates,
  };
}

function replayNavSessionMetrics(
  ndjson: string,
  map: VenueMap,
  seed: number,
  destinationPoiId: string | undefined,
): { appDeclaredArrived: boolean | null; reroutes: number | null } {
  if (destinationPoiId === undefined) {
    return { appDeclaredArrived: null, reroutes: null };
  }
  const parsed = parseReplayLog(ndjson);
  const normalized = normalizeLog(parsed);
  const nav = new NavSession(map, { seed, clock: () => 0 });
  let destSet = false;
  let prevRouteRef: unknown = null;
  let reroutes = 0;
  let arrived = false;

  for (const ev of normalized.timeline) {
    if (ev.type === 'anchor') {
      nav.onQrScanned(formatQrPayload(map.id, ev.anchorId), ev.t);
      if (!destSet) {
        const snap = nav.setDestination(destinationPoiId);
        prevRouteRef = snap.route;
        destSet = true;
        if (snap.state === 'arrived') arrived = true;
      }
    } else if (ev.type === 'connector') {
      const snap = nav.confirmLevelChange(ev.connectorId, ev.toLevelOrdinal, ev.t);
      if (snap.state === 'arrived') arrived = true;
    } else if (ev.type === 'sample') {
      const snap = nav.onSensorSample(ev.sample);
      if (destSet && snap.route !== null && prevRouteRef !== null && snap.route !== prevRouteRef) {
        reroutes++;
        prevRouteRef = snap.route;
      }
      if (snap.state === 'arrived') arrived = true;
    }
  }

  return { appDeclaredArrived: destSet ? arrived : null, reroutes: destSet ? reroutes : null };
}

function buildPathCsv(estimates: readonly { t: number; estimate: PositionEstimate }[]): string {
  const header = 't,levelOrdinal,x,y,headingDeg,confidence,spreadM';
  const rows = estimates.map(
    ({ t, estimate: e }) =>
      `${t.toFixed(3)},${String(e.levelOrdinal)},${e.x.toFixed(3)},${e.y.toFixed(3)},${e.headingDeg.toFixed(1)},${e.confidence.toFixed(3)},${e.spreadM.toFixed(3)}`,
  );
  return `${[header, ...rows].join('\n')}\n`;
}

function buildOverlaySvg(
  map: VenueMap,
  estimates: readonly { t: number; estimate: PositionEstimate }[],
  checkpoints: readonly { levelOrdinal: number; x: number; y: number }[],
): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const level of map.levels) {
    for (const area of level.walkableAreas) {
      for (const [x, y] of area.outer) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 10;
    maxY = 10;
  }

  const pad = 2;
  const vb = `${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${(maxX - minX + 2 * pad).toFixed(2)} ${(maxY - minY + 2 * pad).toFixed(2)}`;

  const polygons = map.levels.flatMap((level) =>
    level.walkableAreas.map((area) => {
      const pts = area.outer.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
      return `<polygon points="${pts}" fill="#1e293b" stroke="#64748b" stroke-width="0.1" />`;
    }),
  );

  const pathPts = estimates
    .map(({ estimate: e }) => `${e.x.toFixed(2)},${e.y.toFixed(2)}`)
    .join(' ');
  const pathEl =
    pathPts.length > 0
      ? `<polyline points="${pathPts}" fill="none" stroke="#38bdf8" stroke-width="0.2" />`
      : '';

  const cpEls = checkpoints.map(
    (cp) => `<circle cx="${cp.x.toFixed(2)}" cy="${cp.y.toFixed(2)}" r="0.35" fill="#22c55e" />`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" style="background:#0f172a">\n${polygons.join('\n')}\n${pathEl}\n${cpEls.join('\n')}\n</svg>\n`;
}

/**
 * Evaluates a recorded NDJSON walk log against a `VenueMap`, running all three
 * ablation variants, router-based ground-truth distance, stride calibration, arrival checks,
 * jump/stuck anomaly detection, CSV, and SVG overlay.
 *
 * @param ndjson - Raw NDJSON log text.
 * @param map - Validated `VenueMap`.
 * @param seedOrOptions - Deterministic PRNG seed or `EvaluateLogOptions`.
 * @returns `EvaluationReport`.
 */
export function evaluateLog(
  ndjson: string,
  map: VenueMap,
  seedOrOptions: number | EvaluateLogOptions = 1,
): EvaluationReport {
  const opts: EvaluateLogOptions =
    typeof seedOrOptions === 'number' ? { seed: seedOrOptions } : seedOrOptions;
  const seed = opts.seed ?? 1;
  const groundTruthUncertaintyM = opts.groundTruthUncertaintyM ?? 0.3;

  const parsed = parseReplayLog(ndjson);
  const graph = buildRoutingGraph(map);

  const checkpoints: {
    levelOrdinal: number;
    x: number;
    y: number;
    endpoint: RouteEndpoint;
    poiId?: string;
  }[] = [];
  for (const ev of parsed.events) {
    if (ev.type === 'checkpoint') {
      const resolved = resolveCheckpointPose(ev, map);
      if (resolved !== null) {
        checkpoints.push(ev.poiId !== undefined ? { ...resolved, poiId: ev.poiId } : resolved);
      }
    }
  }

  let expectedDistanceM = 0;
  for (let i = 0; i < checkpoints.length - 1; i++) {
    const a = checkpoints[i];
    const b = checkpoints[i + 1];
    if (a !== undefined && b !== undefined) {
      const res = findRoute(graph, a.endpoint, b.endpoint);
      if (res.ok) {
        expectedDistanceM += res.route.totalDistanceM;
      }
    }
  }

  const pdrOnly = runVariant(ndjson, map, seed, {
    useMapConstraint: false,
    useAllAnchors: false,
    ...(opts.particleFilter !== undefined ? { particleFilter: opts.particleFilter } : {}),
    ...(opts.headingEstimator !== undefined ? { headingEstimator: opts.headingEstimator } : {}),
  });
  const pdrPlusMap = runVariant(ndjson, map, seed, {
    useMapConstraint: true,
    useAllAnchors: false,
    ...(opts.particleFilter !== undefined ? { particleFilter: opts.particleFilter } : {}),
    ...(opts.headingEstimator !== undefined ? { headingEstimator: opts.headingEstimator } : {}),
  });
  const pdrPlusMapPlusQr = runVariant(ndjson, map, seed, {
    useMapConstraint: true,
    useAllAnchors: true,
    ...(opts.particleFilter !== undefined ? { particleFilter: opts.particleFilter } : {}),
    ...(opts.headingEstimator !== undefined ? { headingEstimator: opts.headingEstimator } : {}),
  });

  const detectedSteps = pdrPlusMapPlusQr.stepCount;
  const expectedSteps = expectedDistanceM > 0 ? Math.round(expectedDistanceM / 0.72) : 0;
  const strideCalibrationFactor =
    expectedDistanceM > 0 && detectedSteps > 0 ? expectedDistanceM / (detectedSteps * 0.72) : 1.0;

  const finalCp = checkpoints[checkpoints.length - 1];
  const finalEst = pdrPlusMapPlusQr.estimates[pdrPlusMapPlusQr.estimates.length - 1]?.estimate;
  const groundTruthArrived =
    finalCp !== undefined && finalEst !== undefined
      ? finalEst.levelOrdinal === finalCp.levelOrdinal &&
        distance([finalEst.x, finalEst.y], [finalCp.x, finalCp.y]) <= 2.5
      : null;

  const destPoiId = opts.destinationPoiId ?? finalCp?.poiId;
  const navStats = replayNavSessionMetrics(ndjson, map, seed, destPoiId);

  return {
    detectedSteps,
    expectedDistanceM,
    expectedSteps,
    strideCalibrationFactor,
    durationSec: pdrPlusMapPlusQr.durationSec,
    groundTruthUncertaintyM,
    groundTruthArrived,
    appDeclaredArrived: navStats.appDeclaredArrived,
    scansUsed: pdrPlusMapPlusQr.anchorCount > 0 ? pdrPlusMapPlusQr.anchorCount : null,
    reroutes: navStats.reroutes,
    maxSingleStepJumpM: pdrPlusMapPlusQr.maxSingleStepJumpM,
    stuckDetected: pdrPlusMapPlusQr.stuckDetected,
    pdrOnly: pdrOnly.metrics,
    pdrPlusMap: pdrPlusMap.metrics,
    pdrPlusMapPlusQr: pdrPlusMapPlusQr.metrics,
    pathCsv: buildPathCsv(pdrPlusMapPlusQr.estimates),
    overlaySvg: buildOverlaySvg(map, pdrPlusMapPlusQr.estimates, checkpoints),
  };
}
