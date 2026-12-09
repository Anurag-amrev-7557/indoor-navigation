import { GEOMETRY_EPSILON, segmentLiesOnRingBoundary } from '@indoor-nav/core';
import type { Point2D, WalkablePolygon } from '@indoor-nav/core';

/**
 * Result of `detectOpeningConnects`.
 */
export interface AutoConnectsResult {
  connects: [string, string] | [string] | null;
  touchingAreaIds: string[];
  warning?: string;
}

/**
 * Auto-detects the `WalkablePolygon`(s) whose outer boundaries contain `line`:
 * returns `[a, b]` for an interior opening between two areas, or `[a]` for an exterior exit.
 *
 * @param line - Opening segment `[p1, p2]` in metres.
 * @param areas - Walkable polygons on the active level.
 * @returns `AutoConnectsResult` with `connects` when 1 or 2 areas touch `line`.
 */
export function detectOpeningConnects(
  line: readonly [Point2D, Point2D],
  areas: readonly WalkablePolygon[],
): AutoConnectsResult {
  const touchingAreaIds: string[] = [];
  for (const area of areas) {
    if (segmentLiesOnRingBoundary(line, area.outer, GEOMETRY_EPSILON)) {
      touchingAreaIds.push(area.id);
    }
  }

  if (touchingAreaIds.length === 2) {
    const a = touchingAreaIds[0];
    const b = touchingAreaIds[1];
    if (a !== undefined && b !== undefined) {
      return { connects: [a, b], touchingAreaIds };
    }
  }

  if (touchingAreaIds.length === 1) {
    const a = touchingAreaIds[0];
    if (a !== undefined) {
      return { connects: [a], touchingAreaIds };
    }
  }

  return {
    connects: null,
    touchingAreaIds,
    warning:
      touchingAreaIds.length === 0
        ? 'Opening does not lie on any walkable area boundary.'
        : `Opening touches ${String(touchingAreaIds.length)} areas; expected 1 (exterior) or 2 (interior).`,
  };
}
