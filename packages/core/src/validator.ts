import {
  isRingInsideRing,
  isRingSelfIntersecting,
  maxSharedEdgeOverlap,
  pointInPolygon,
  segmentLiesOnRingBoundary,
} from './geometry.js';
import type { Level, Point2D, VenueMap, WalkablePolygon } from './schema.js';

/**
 * Minimum shared edge overlap in metres required for two adjacent walkable areas
 * to be considered directly connected without an explicit Opening.
 */
export const MIN_SHARED_EDGE_OVERLAP_M = 0.8;

/**
 * Machine-readable validation error codes emitted by `validateVenueMap`.
 */
export type ValidationIssueCode =
  | 'DUPLICATE_ID'
  | 'DUPLICATE_LEVEL_ORDINAL'
  | 'DUPLICATE_QR_PAYLOAD'
  | 'SELF_INTERSECTING_POLYGON'
  | 'HOLE_OUTSIDE_OUTER_RING'
  | 'INVALID_OPENING_CONNECTS'
  | 'OPENING_NOT_ON_BOUNDARY'
  | 'DISCONNECTED_WALKABLE_AREA'
  | 'CONNECTOR_UNKNOWN_LEVEL'
  | 'CONNECTOR_DUPLICATE_LEVEL'
  | 'CONNECTOR_NODE_OUTSIDE_WALKABLE_AREA'
  | 'POI_OUTSIDE_WALKABLE_AREA'
  | 'POI_UNKNOWN_OPENING'
  | 'QR_ANCHOR_UNKNOWN_LEVEL'
  | 'QR_ANCHOR_OUTSIDE_WALKABLE_AREA'
  | 'UNREACHABLE_POI';

/**
 * A single validation issue found in a `VenueMap`.
 */
export interface ValidationIssue {
  code: ValidationIssueCode;
  message: string;
  entityId?: string;
  levelOrdinal?: number;
}

/**
 * Result of validating a `VenueMap`.
 */
export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

function addEdge(adj: Map<string, Set<string>>, a: string, b: string): void {
  let setA = adj.get(a);
  if (setA === undefined) {
    setA = new Set<string>();
    adj.set(a, setA);
  }
  setA.add(b);

  let setB = adj.get(b);
  if (setB === undefined) {
    setB = new Set<string>();
    adj.set(b, setB);
  }
  setB.add(a);
}

function bfsReachable(adj: Map<string, Set<string>>, startId: string): Set<string> {
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head++;
    if (current === undefined) {
      continue;
    }
    const neighbors = adj.get(current);
    if (neighbors === undefined) {
      continue;
    }
    for (const next of neighbors) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return visited;
}

function findContainingAreas(
  position: Point2D,
  areas: readonly WalkablePolygon[],
): WalkablePolygon[] {
  return areas.filter((area) => pointInPolygon(position, area.outer, area.holes));
}

function checkUniqueIds(map: VenueMap, issues: ValidationIssue[]): void {
  const seenIds = new Set<string>();
  const register = (id: string, kind: string): void => {
    if (seenIds.has(id)) {
      issues.push({
        code: 'DUPLICATE_ID',
        message: `Duplicate ID "${id}" found on ${kind}.`,
        entityId: id,
      });
    } else {
      seenIds.add(id);
    }
  };

  register(map.id, 'venue');
  for (const level of map.levels) {
    register(level.id, `level (${level.name})`);
    for (const area of level.walkableAreas) {
      register(area.id, `walkableArea on level ${String(level.ordinal)}`);
    }
    for (const opening of level.openings) {
      register(opening.id, `opening on level ${String(level.ordinal)}`);
    }
    for (const poi of level.pois) {
      register(poi.id, `poi on level ${String(level.ordinal)}`);
    }
  }
  for (const connector of map.connectors) {
    register(connector.id, 'connector');
  }
  for (const anchor of map.qrAnchors) {
    register(anchor.id, 'qrAnchor');
  }
}

function checkQrAnchors(
  map: VenueMap,
  levelByOrdinal: Map<number, Level>,
  issues: ValidationIssue[],
): void {
  const seenPayloads = new Set<string>();
  for (const anchor of map.qrAnchors) {
    if (seenPayloads.has(anchor.payload)) {
      issues.push({
        code: 'DUPLICATE_QR_PAYLOAD',
        message: `Duplicate QR anchor payload "${anchor.payload}" on anchor "${anchor.id}".`,
        entityId: anchor.id,
        levelOrdinal: anchor.levelOrdinal,
      });
    } else {
      seenPayloads.add(anchor.payload);
    }

    const level = levelByOrdinal.get(anchor.levelOrdinal);
    if (level === undefined) {
      issues.push({
        code: 'QR_ANCHOR_UNKNOWN_LEVEL',
        message: `QR anchor "${anchor.id}" references unknown level ordinal ${String(anchor.levelOrdinal)}.`,
        entityId: anchor.id,
        levelOrdinal: anchor.levelOrdinal,
      });
      continue;
    }

    const containing = findContainingAreas(anchor.position, level.walkableAreas);
    if (containing.length === 0) {
      issues.push({
        code: 'QR_ANCHOR_OUTSIDE_WALKABLE_AREA',
        message: `QR anchor "${anchor.id}" on level ${String(anchor.levelOrdinal)} is outside all walkable areas.`,
        entityId: anchor.id,
        levelOrdinal: anchor.levelOrdinal,
      });
    }
  }
}

function validateLevel(
  level: Level,
  venueAdj: Map<string, Set<string>>,
  issues: ValidationIssue[],
): void {
  const areaById = new Map<string, WalkablePolygon>();
  const levelAdj = new Map<string, Set<string>>();

  for (const area of level.walkableAreas) {
    areaById.set(area.id, area);
    levelAdj.set(area.id, new Set<string>());
    if (!venueAdj.has(area.id)) {
      venueAdj.set(area.id, new Set<string>());
    }

    if (isRingSelfIntersecting(area.outer)) {
      issues.push({
        code: 'SELF_INTERSECTING_POLYGON',
        message: `Walkable area "${area.id}" has a self-intersecting or degenerate outer ring.`,
        entityId: area.id,
        levelOrdinal: level.ordinal,
      });
    }

    if (area.holes !== undefined) {
      for (const hole of area.holes) {
        if (isRingSelfIntersecting(hole)) {
          issues.push({
            code: 'SELF_INTERSECTING_POLYGON',
            message: `Walkable area "${area.id}" has a self-intersecting or degenerate hole.`,
            entityId: area.id,
            levelOrdinal: level.ordinal,
          });
        }
        if (!isRingInsideRing(hole, area.outer)) {
          issues.push({
            code: 'HOLE_OUTSIDE_OUTER_RING',
            message: `Walkable area "${area.id}" has a hole that is not contained within its outer ring.`,
            entityId: area.id,
            levelOrdinal: level.ordinal,
          });
        }
      }
    }
  }

  // Connect walkable areas via shared edges >= MIN_SHARED_EDGE_OVERLAP_M
  for (let i = 0; i < level.walkableAreas.length; i++) {
    const areaA = level.walkableAreas[i];
    if (areaA === undefined) {
      continue;
    }
    for (let j = i + 1; j < level.walkableAreas.length; j++) {
      const areaB = level.walkableAreas[j];
      if (areaB === undefined) {
        continue;
      }
      if (maxSharedEdgeOverlap(areaA.outer, areaB.outer) >= MIN_SHARED_EDGE_OVERLAP_M) {
        addEdge(levelAdj, areaA.id, areaB.id);
        addEdge(venueAdj, areaA.id, areaB.id);
      }
    }
  }

  // Validate openings and connect walkable areas
  const openingIds = new Set<string>();
  for (const opening of level.openings) {
    openingIds.add(opening.id);
    const [idA, idB] = opening.connects;
    const areaA = areaById.get(idA);
    if (idB === undefined) {
      if (areaA === undefined) {
        issues.push({
          code: 'INVALID_OPENING_CONNECTS',
          message: `Exterior opening "${opening.id}" references unknown walkable area "${idA}" on level ${String(level.ordinal)}.`,
          entityId: opening.id,
          levelOrdinal: level.ordinal,
        });
        continue;
      }
      if (!segmentLiesOnRingBoundary(opening.line, areaA.outer)) {
        issues.push({
          code: 'OPENING_NOT_ON_BOUNDARY',
          message: `Exterior opening "${opening.id}" line must lie on the boundary of "${idA}".`,
          entityId: opening.id,
          levelOrdinal: level.ordinal,
        });
      }
      continue;
    }

    const areaB = areaById.get(idB);

    if (idA === idB || areaA === undefined || areaB === undefined) {
      issues.push({
        code: 'INVALID_OPENING_CONNECTS',
        message: `Opening "${opening.id}" must connect two distinct walkable areas on level ${String(level.ordinal)}.`,
        entityId: opening.id,
        levelOrdinal: level.ordinal,
      });
      continue;
    }

    const onA = segmentLiesOnRingBoundary(opening.line, areaA.outer);
    const onB = segmentLiesOnRingBoundary(opening.line, areaB.outer);
    if (!onA || !onB) {
      issues.push({
        code: 'OPENING_NOT_ON_BOUNDARY',
        message: `Opening "${opening.id}" line must lie on the boundary of both "${idA}" and "${idB}".`,
        entityId: opening.id,
        levelOrdinal: level.ordinal,
      });
      continue;
    }

    addEdge(levelAdj, idA, idB);
    addEdge(venueAdj, idA, idB);
  }

  // Check intra-level walkable area connectivity
  const firstArea = level.walkableAreas[0];
  if (firstArea !== undefined && level.walkableAreas.length > 1) {
    const reachable = bfsReachable(levelAdj, firstArea.id);
    for (const area of level.walkableAreas) {
      if (!reachable.has(area.id)) {
        issues.push({
          code: 'DISCONNECTED_WALKABLE_AREA',
          message: `Walkable area "${area.id}" on level ${String(level.ordinal)} is disconnected from "${firstArea.id}".`,
          entityId: area.id,
          levelOrdinal: level.ordinal,
        });
      }
    }
  }

  // Validate POIs
  for (const poi of level.pois) {
    if (poi.openingId !== undefined && !openingIds.has(poi.openingId)) {
      issues.push({
        code: 'POI_UNKNOWN_OPENING',
        message: `POI "${poi.id}" references unknown opening "${poi.openingId}".`,
        entityId: poi.id,
        levelOrdinal: level.ordinal,
      });
    }

    const containing = findContainingAreas(poi.position, level.walkableAreas);
    if (containing.length === 0) {
      issues.push({
        code: 'POI_OUTSIDE_WALKABLE_AREA',
        message: `POI "${poi.id}" on level ${String(level.ordinal)} is outside all walkable areas.`,
        entityId: poi.id,
        levelOrdinal: level.ordinal,
      });
    }
  }
}

function validateConnectors(
  map: VenueMap,
  levelByOrdinal: Map<number, Level>,
  venueAdj: Map<string, Set<string>>,
  issues: ValidationIssue[],
): void {
  for (const connector of map.connectors) {
    const seenOrdinals = new Set<number>();
    const connectedNodes: { areaId: string; levelOrdinal: number }[] = [];

    for (const node of connector.nodes) {
      if (seenOrdinals.has(node.levelOrdinal)) {
        issues.push({
          code: 'CONNECTOR_DUPLICATE_LEVEL',
          message: `Connector "${connector.id}" has multiple nodes on level ${String(node.levelOrdinal)}.`,
          entityId: connector.id,
          levelOrdinal: node.levelOrdinal,
        });
      } else {
        seenOrdinals.add(node.levelOrdinal);
      }

      const level = levelByOrdinal.get(node.levelOrdinal);
      if (level === undefined) {
        issues.push({
          code: 'CONNECTOR_UNKNOWN_LEVEL',
          message: `Connector "${connector.id}" references unknown level ordinal ${String(node.levelOrdinal)}.`,
          entityId: connector.id,
          levelOrdinal: node.levelOrdinal,
        });
        continue;
      }

      const containing = findContainingAreas(node.position, level.walkableAreas);
      if (containing.length === 0) {
        issues.push({
          code: 'CONNECTOR_NODE_OUTSIDE_WALKABLE_AREA',
          message: `Connector "${connector.id}" node on level ${String(node.levelOrdinal)} is outside all walkable areas.`,
          entityId: connector.id,
          levelOrdinal: node.levelOrdinal,
        });
        continue;
      }

      for (const area of containing) {
        connectedNodes.push({ areaId: area.id, levelOrdinal: node.levelOrdinal });
      }
    }

    // Link walkable areas touched by this connector's nodes respecting directionality
    const direction = connector.direction ?? 'bidirectional';
    for (let i = 0; i < connectedNodes.length; i++) {
      const u = connectedNodes[i];
      if (u === undefined) {
        continue;
      }
      for (let j = i + 1; j < connectedNodes.length; j++) {
        const v = connectedNodes[j];
        if (v === undefined || u.areaId === v.areaId) {
          continue;
        }
        const [lower, higher] =
          u.levelOrdinal <= v.levelOrdinal ? [u.areaId, v.areaId] : [v.areaId, u.areaId];
        if (direction !== 'down-only') {
          let set = venueAdj.get(lower);
          if (set === undefined) {
            set = new Set();
            venueAdj.set(lower, set);
          }
          set.add(higher);
        }
        if (direction !== 'up-only') {
          let set = venueAdj.get(higher);
          if (set === undefined) {
            set = new Set();
            venueAdj.set(higher, set);
          }
          set.add(lower);
        }
      }
    }
  }
}

function checkWholeVenuePoiReachability(
  map: VenueMap,
  venueAdj: Map<string, Set<string>>,
  issues: ValidationIssue[],
): void {
  const placedPois: { id: string; levelOrdinal: number; areaIds: string[] }[] = [];

  for (const level of map.levels) {
    for (const poi of level.pois) {
      const areaIds = findContainingAreas(poi.position, level.walkableAreas).map((a) => a.id);
      if (areaIds.length > 0) {
        placedPois.push({ id: poi.id, levelOrdinal: level.ordinal, areaIds });
      }
    }
  }

  const anchorPoi = placedPois[0];
  if (anchorPoi === undefined || placedPois.length < 2) {
    return;
  }

  const startAreaId = anchorPoi.areaIds[0];
  if (startAreaId === undefined) {
    return;
  }
  const reachableAreas = bfsReachable(venueAdj, startAreaId);

  for (let i = 1; i < placedPois.length; i++) {
    const poi = placedPois[i];
    if (poi === undefined) {
      continue;
    }
    const isReachable = poi.areaIds.some((id) => reachableAreas.has(id));
    if (!isReachable) {
      issues.push({
        code: 'UNREACHABLE_POI',
        message: `POI "${poi.id}" on level ${String(poi.levelOrdinal)} cannot reach POI "${anchorPoi.id}" across the venue.`,
        entityId: poi.id,
        levelOrdinal: poi.levelOrdinal,
      });
    }
  }
}

/**
 * Validates structural integrity, geometry, and cross-level connectivity of a `VenueMap`.
 *
 * @param map - Parsed `VenueMap` to validate.
 * @returns `ValidationResult` with `valid: true` when `issues` is empty.
 */
export function validateVenueMap(map: VenueMap): ValidationResult {
  const issues: ValidationIssue[] = [];

  checkUniqueIds(map, issues);

  const levelByOrdinal = new Map<number, Level>();
  for (const level of map.levels) {
    if (levelByOrdinal.has(level.ordinal)) {
      issues.push({
        code: 'DUPLICATE_LEVEL_ORDINAL',
        message: `Duplicate level ordinal ${String(level.ordinal)} on level "${level.id}".`,
        entityId: level.id,
        levelOrdinal: level.ordinal,
      });
    } else {
      levelByOrdinal.set(level.ordinal, level);
    }
  }

  checkQrAnchors(map, levelByOrdinal, issues);

  const venueAdj = new Map<string, Set<string>>();
  for (const level of map.levels) {
    validateLevel(level, venueAdj, issues);
  }

  validateConnectors(map, levelByOrdinal, venueAdj, issues);
  checkWholeVenuePoiReachability(map, venueAdj, issues);

  return {
    valid: issues.length === 0,
    issues,
  };
}
