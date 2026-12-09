import { bearingDeg, distance, signedTurnAngleDeg } from './geometry.js';
import type { PoiSummary } from './graph.js';
import type { ConnectorKind, Point2D } from './schema.js';

/**
 * Maximum distance in metres for a POI to be referenced as a turn landmark.
 */
export const LANDMARK_RADIUS_M = 10;

const COLLINEAR_MERGE_DEG = 10;
const MIN_SEGMENT_LEN_M = 0.05;

/**
 * Turn direction classification.
 */
export type TurnDirection =
  'left' | 'right' | 'slight-left' | 'slight-right' | 'sharp-left' | 'sharp-right';

/**
 * A nearby POI landmark referenced at a turn.
 */
export interface LandmarkRef {
  poiId: string;
  name: string;
  distanceM: number;
}

/**
 * A single turn-by-turn navigation instruction.
 */
export interface Instruction {
  kind: 'depart' | 'continue' | 'turn' | 'connector' | 'arrive';
  levelOrdinal: number;
  bearingDeg: number;
  distanceM: number;
  direction?: TurnDirection;
  landmark?: LandmarkRef;
  connectorKind?: ConnectorKind;
  toLevelOrdinal?: number;
  text: string;
}

/**
 * A contiguous polyline leg of a route on a single level.
 */
export interface RouteLeg {
  levelOrdinal: number;
  points: Point2D[];
  distanceM: number;
}

/**
 * A vertical transition between consecutive route legs.
 */
export interface LegTransition {
  fromLevelOrdinal: number;
  toLevelOrdinal: number;
  connectorKind: ConnectorKind;
}

function compassDirectionWord(deg: number): string {
  const dirs = [
    'north',
    'northeast',
    'east',
    'southeast',
    'south',
    'southwest',
    'west',
    'northwest',
  ];
  const idx = Math.round(deg / 45) % 8;
  return dirs[idx] ?? 'ahead';
}

function classifyTurn(angleDeg: number): TurnDirection {
  const abs = Math.abs(angleDeg);
  if (angleDeg > 0) {
    if (abs < 45) {
      return 'slight-right';
    }
    if (abs <= 135) {
      return 'right';
    }
    return 'sharp-right';
  }
  if (abs < 45) {
    return 'slight-left';
  }
  if (abs <= 135) {
    return 'left';
  }
  return 'sharp-left';
}

function formatTurnPhrase(direction: TurnDirection): string {
  switch (direction) {
    case 'left':
      return 'Turn left';
    case 'right':
      return 'Turn right';
    case 'slight-left':
      return 'Bear slight left';
    case 'slight-right':
      return 'Bear slight right';
    case 'sharp-left':
      return 'Make a sharp left';
    case 'sharp-right':
      return 'Make a sharp right';
  }
}

function formatDist(meters: number): string {
  return `${meters.toFixed(1)} m`;
}

function simplifyCollinearPoints(points: readonly Point2D[]): Point2D[] {
  if (points.length <= 2) {
    return [...points];
  }

  // First remove near-duplicate consecutive points
  const deduped: Point2D[] = [];
  for (const pt of points) {
    const last = deduped[deduped.length - 1];
    if (last === undefined || distance(last, pt) >= MIN_SEGMENT_LEN_M) {
      deduped.push(pt);
    }
  }
  if (deduped.length <= 2) {
    return deduped;
  }

  const simplified: Point2D[] = [];
  const first = deduped[0];
  if (first !== undefined) {
    simplified.push(first);
  }

  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = simplified[simplified.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    if (prev === undefined || curr === undefined || next === undefined) {
      continue;
    }
    const angle = Math.abs(signedTurnAngleDeg(prev, curr, next));
    if (angle >= COLLINEAR_MERGE_DEG) {
      simplified.push(curr);
    }
  }

  const last = deduped[deduped.length - 1];
  if (last !== undefined) {
    simplified.push(last);
  }
  return simplified;
}

function findNearestLandmark(
  point: Point2D,
  levelOrdinal: number,
  pois: readonly PoiSummary[],
): LandmarkRef | undefined {
  let best: LandmarkRef | undefined;
  for (const poi of pois) {
    if (poi.levelOrdinal !== levelOrdinal) {
      continue;
    }
    const d = distance(point, poi.position);
    if (d <= LANDMARK_RADIUS_M && (best === undefined || d < best.distanceM)) {
      best = { poiId: poi.id, name: poi.name, distanceM: d };
    }
  }
  return best;
}

/**
 * Generates turn-by-turn navigation instructions from route legs and connector transitions.
 *
 * @param legs - Per-level polylines.
 * @param transitions - Connector transitions between consecutive legs.
 * @param pois - Venue POIs for nearby turn landmarks (within 10 m).
 * @param levelNames - Map from level ordinal to human-readable level name.
 * @param destinationName - Optional destination label for the final arrival step.
 * @returns Ordered list of `Instruction` steps.
 */
export function generateInstructions(
  legs: readonly RouteLeg[],
  transitions: readonly LegTransition[],
  pois: readonly PoiSummary[],
  levelNames: Record<number, string>,
  destinationName?: string,
): Instruction[] {
  const steps: Instruction[] = [];
  let lastBearing = 0;

  for (let legIdx = 0; legIdx < legs.length; legIdx++) {
    const leg = legs[legIdx];
    if (leg === undefined) {
      continue;
    }

    const pts = simplifyCollinearPoints(leg.points);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a === undefined || b === undefined) {
        continue;
      }
      const segDist = distance(a, b);
      const segBearing = bearingDeg(a, b);
      lastBearing = segBearing;

      if (i === 0) {
        if (legIdx === 0) {
          steps.push({
            kind: 'depart',
            levelOrdinal: leg.levelOrdinal,
            bearingDeg: segBearing,
            distanceM: segDist,
            text: `Head ${compassDirectionWord(segBearing)} for ${formatDist(segDist)}`,
          });
        } else {
          steps.push({
            kind: 'continue',
            levelOrdinal: leg.levelOrdinal,
            bearingDeg: segBearing,
            distanceM: segDist,
            text: `Continue straight for ${formatDist(segDist)}`,
          });
        }
      } else {
        const prev = pts[i - 1];
        if (prev === undefined) {
          continue;
        }
        const angle = signedTurnAngleDeg(prev, a, b);
        const direction = classifyTurn(angle);
        const landmark = findNearestLandmark(a, leg.levelOrdinal, pois);
        const landmarkSuffix = landmark !== undefined ? ` near ${landmark.name}` : '';
        const step: Instruction = {
          kind: 'turn',
          levelOrdinal: leg.levelOrdinal,
          bearingDeg: segBearing,
          distanceM: segDist,
          direction,
          text: `${formatTurnPhrase(direction)}${landmarkSuffix} and continue ${formatDist(segDist)}`,
        };
        if (landmark !== undefined) {
          step.landmark = landmark;
        }
        steps.push(step);
      }
    }

    const transition = transitions[legIdx];
    if (transition !== undefined) {
      const targetLevelName =
        levelNames[transition.toLevelOrdinal] ?? `Level ${String(transition.toLevelOrdinal)}`;
      steps.push({
        kind: 'connector',
        levelOrdinal: transition.fromLevelOrdinal,
        toLevelOrdinal: transition.toLevelOrdinal,
        connectorKind: transition.connectorKind,
        bearingDeg: lastBearing,
        distanceM: 0,
        text: `Take ${transition.connectorKind} to ${targetLevelName}`,
      });
    }
  }

  const lastLeg = legs[legs.length - 1];
  const finalLevel = lastLeg?.levelOrdinal ?? 0;
  steps.push({
    kind: 'arrive',
    levelOrdinal: finalLevel,
    bearingDeg: lastBearing,
    distanceM: 0,
    text: destinationName !== undefined ? `Arrive at ${destinationName}` : 'Arrive at destination',
  });

  return steps;
}
