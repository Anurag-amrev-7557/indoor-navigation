import { GEOMETRY_EPSILON, segmentLiesOnRingBoundary } from '@indoor-nav/core';
import type { Point2D, WalkablePolygon } from '@indoor-nav/core';

/**
 * Result of `detectOpeningConnects`.
 */
export interface AutoConnectsResult {
  connects: [string, string] | null;
  touchingAreaIds: string[];
  warning?: string;
}

/**
 * Auto-detects the two `WalkablePolygon`s whose outer boundaries both contain `line`.
 *
 * Known limitation: openings to the outside of the building cannot be represented
 * because `Opening.connects` requires two walkable areas.
 *
 * @param line - Opening segment `[p1, p2]` in metres.
 * @param areas - Walkable polygons on the active level.
 * @returns `AutoConnectsResult` with `connects` when exactly two areas touch `line`.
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

  return {
    connects: null,
    touchingAreaIds,
    warning:
      touchingAreaIds.length < 2
        ? `Opening touches ${String(touchingAreaIds.length)} walkable area(s); it must lie on the boundary of 2 areas (openings to outside are not supported).`
        : `Opening touches ${String(touchingAreaIds.length)} areas; expected exactly 2.`,
  };
}
