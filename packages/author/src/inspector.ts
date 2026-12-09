import { buildRoutingGraph, findRoute } from '@indoor-nav/core';
import type { Point2D, RouteResult, VenueMap } from '@indoor-nav/core';

/**
 * Spatial target for jumping the viewport to an entity referenced by a validation issue.
 */
export interface EntityLocation {
  levelOrdinal: number;
  center: Point2D;
}

function centroid(ring: readonly Point2D[]): Point2D {
  if (ring.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of ring) {
    sx += x;
    sy += y;
  }
  return [sx / ring.length, sy / ring.length];
}

/**
 * Resolves a `VenueMap` entity ID (walkable area, opening, POI, connector, or QR anchor)
 * to its level ordinal and center coordinates for click-to-jump navigation.
 *
 * @param map - Current `VenueMap`.
 * @param entityId - Entity ID from a `ValidationIssue`.
 * @param preferredLevelOrdinal - Optional level hint (useful for multi-level connectors).
 * @returns `EntityLocation` or `null` if not found.
 */
export function findEntityLocation(
  map: VenueMap,
  entityId: string,
  preferredLevelOrdinal?: number,
): EntityLocation | null {
  for (const level of map.levels) {
    const area = level.walkableAreas.find((a) => a.id === entityId);
    if (area !== undefined) {
      return { levelOrdinal: level.ordinal, center: centroid(area.outer) };
    }
    const opening = level.openings.find((o) => o.id === entityId);
    if (opening !== undefined) {
      return {
        levelOrdinal: level.ordinal,
        center: [
          (opening.line[0][0] + opening.line[1][0]) / 2,
          (opening.line[0][1] + opening.line[1][1]) / 2,
        ],
      };
    }
    const poi = level.pois.find((p) => p.id === entityId);
    if (poi !== undefined) {
      return { levelOrdinal: level.ordinal, center: poi.position };
    }
  }

  const conn = map.connectors.find((c) => c.id === entityId);
  if (conn !== undefined) {
    const node =
      (preferredLevelOrdinal !== undefined
        ? conn.nodes.find((n) => n.levelOrdinal === preferredLevelOrdinal)
        : undefined) ?? conn.nodes[0];
    if (node !== undefined) {
      return { levelOrdinal: node.levelOrdinal, center: node.position };
    }
  }

  const qr = map.qrAnchors.find((q) => q.id === entityId);
  if (qr !== undefined) {
    return { levelOrdinal: qr.levelOrdinal, center: qr.position };
  }

  return null;
}

/**
 * Computes a route preview between two POIs using `@indoor-nav/core`.
 *
 * @param map - Current `VenueMap`.
 * @param fromPoiId - Starting POI ID.
 * @param toPoiId - Destination POI ID.
 * @returns `RouteResult`.
 */
export function computeRoutePreview(
  map: VenueMap,
  fromPoiId: string,
  toPoiId: string,
): RouteResult {
  const graph = buildRoutingGraph(map);
  return findRoute(graph, fromPoiId, toPoiId);
}
