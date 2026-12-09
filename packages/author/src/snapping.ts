import { GEOMETRY_EPSILON, distance } from '@indoor-nav/core';
import type { Point2D, WalkablePolygon } from '@indoor-nav/core';

/**
 * Options controlling point snapping behavior.
 */
export interface SnapOptions {
  snapVerticesEdges: boolean;
  snapGrid: boolean;
  gridSizeM: number;
  toleranceM: number;
}

/**
 * Result of snapping a raw world coordinate against existing walkable polygons or grid.
 */
export interface SnapResult {
  point: Point2D;
  kind: 'vertex' | 'edge' | 'grid' | 'none';
  targetAreaId?: string;
  ringType?: 'outer' | 'hole';
  holeIndex?: number;
  edgeIndex?: number;
}

function projectOntoSegment(p: Point2D, a: Point2D, b: Point2D): { point: Point2D; dist: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) {
    return { point: a, dist: distance(p, a) };
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const proj: Point2D = [a[0] + t * dx, a[1] + t * dy];
  return { point: proj, dist: distance(p, proj) };
}

function ringBboxContains(ring: readonly Point2D[], p: Point2D, tol: number): boolean {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return p[0] >= minX - tol && p[0] <= maxX + tol && p[1] >= minY - tol && p[1] <= maxY + tol;
}

/**
 * Snaps `raw` in metres to the nearest vertex, edge (exact collinear projection),
 * or grid intersection, using AABB culling for smooth ~200-polygon performance.
 *
 * @param raw - Unsnapped world coordinate `[x, y]` in metres.
 * @param areas - Walkable polygons on the active level.
 * @param options - Snap toggles and tolerances.
 * @returns `SnapResult` with snapped coordinate and edge metadata for edge splitting.
 */
export function snapPoint(
  raw: Point2D,
  areas: readonly WalkablePolygon[],
  options: SnapOptions,
): SnapResult {
  if (options.snapVerticesEdges) {
    let bestVertexDist = options.toleranceM;
    let bestVertex: SnapResult | null = null;

    let bestEdgeDist = options.toleranceM;
    let bestEdge: SnapResult | null = null;

    const rings: {
      areaId: string;
      ring: readonly Point2D[];
      ringType: 'outer' | 'hole';
      holeIndex?: number;
    }[] = [];

    for (const area of areas) {
      rings.push({ areaId: area.id, ring: area.outer, ringType: 'outer' });
      if (area.holes !== undefined) {
        for (let h = 0; h < area.holes.length; h++) {
          const hole = area.holes[h];
          if (hole !== undefined) {
            rings.push({ areaId: area.id, ring: hole, ringType: 'hole', holeIndex: h });
          }
        }
      }
    }

    for (const { areaId, ring, ringType, holeIndex } of rings) {
      if (!ringBboxContains(ring, raw, options.toleranceM)) {
        continue;
      }
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        if (a === undefined || b === undefined) {
          continue;
        }
        const vDist = distance(raw, a);
        if (vDist <= bestVertexDist) {
          bestVertexDist = vDist;
          bestVertex = { point: a, kind: 'vertex', targetAreaId: areaId };
        }

        const proj = projectOntoSegment(raw, a, b);
        if (proj.dist <= bestEdgeDist) {
          bestEdgeDist = proj.dist;
          const res: SnapResult = {
            point: proj.point,
            kind: 'edge',
            targetAreaId: areaId,
            ringType,
            edgeIndex: i,
          };
          if (holeIndex !== undefined) {
            res.holeIndex = holeIndex;
          }
          bestEdge = res;
        }
      }
    }

    if (bestVertex !== null) {
      return bestVertex;
    }
    if (bestEdge !== null) {
      return bestEdge;
    }
  }

  if (options.snapGrid && options.gridSizeM > 0) {
    const g = options.gridSizeM;
    return {
      point: [Math.round(raw[0] / g) * g, Math.round(raw[1] / g) * g],
      kind: 'grid',
    };
  }

  return { point: raw, kind: 'none' };
}
