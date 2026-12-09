import type { Point2D } from './schema.js';

/**
 * Default geometric tolerance in metres for collinearity, boundary, and intersection checks.
 */
export const GEOMETRY_EPSILON = 1e-6;

/**
 * Computes the Euclidean distance between two 2D points in metres.
 *
 * @param a - First point.
 * @param b - Second point.
 * @returns Distance in metres.
 */
export function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function cross(o: Point2D, a: Point2D, b: Point2D): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/**
 * Checks whether point `p` lies on the closed line segment `[a, b]` within `eps` metres.
 *
 * @param p - Query point.
 * @param a - Segment start.
 * @param b - Segment end.
 * @param eps - Tolerance in metres.
 * @returns `true` if `p` lies on `[a, b]`.
 */
export function pointOnSegment(
  p: Point2D,
  a: Point2D,
  b: Point2D,
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const len = distance(a, b);
  if (len <= eps) {
    return distance(p, a) <= eps;
  }
  const perpDist = Math.abs(cross(a, b, p)) / len;
  if (perpDist > eps) {
    return false;
  }
  const dot = (p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1]);
  const proj = dot / len;
  return proj >= -eps && proj <= len + eps;
}

/**
 * Checks whether point `p` lies inside or on the boundary of a closed polygon `ring`.
 *
 * @param p - Query point.
 * @param ring - Polygon vertices in order.
 * @param eps - Boundary tolerance in metres.
 * @returns `true` if `p` is inside or on the boundary of `ring`.
 */
export function pointInRing(
  p: Point2D,
  ring: readonly Point2D[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const n = ring.length;
  if (n < 3) {
    return false;
  }

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a !== undefined && b !== undefined && pointOnSegment(p, a, b, eps)) {
      return true;
    }
  }

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const vi = ring[i];
    const vj = ring[j];
    if (vi === undefined || vj === undefined) {
      continue;
    }
    const intersects =
      vi[1] > p[1] !== vj[1] > p[1] &&
      p[0] < ((vj[0] - vi[0]) * (p[1] - vi[1])) / (vj[1] - vi[1]) + vi[0];
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Checks whether point `p` lies strictly inside `ring` (excluding the boundary).
 *
 * @param p - Query point.
 * @param ring - Polygon vertices in order.
 * @param eps - Boundary tolerance in metres.
 * @returns `true` if `p` is strictly inside `ring`.
 */
export function pointStrictlyInRing(
  p: Point2D,
  ring: readonly Point2D[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const n = ring.length;
  if (n < 3) {
    return false;
  }
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a !== undefined && b !== undefined && pointOnSegment(p, a, b, eps)) {
      return false;
    }
  }
  return pointInRing(p, ring, eps);
}

/**
 * Checks whether point `p` lies inside a polygon with optional holes.
 * Points on the outer boundary count as inside; points inside any hole count as outside.
 *
 * @param p - Query point.
 * @param outer - Outer ring vertices.
 * @param holes - Optional hole rings.
 * @param eps - Tolerance in metres.
 * @returns `true` if `p` is in the walkable polygon.
 */
export function pointInPolygon(
  p: Point2D,
  outer: readonly Point2D[],
  holes?: readonly (readonly Point2D[])[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  if (!pointInRing(p, outer, eps)) {
    return false;
  }
  if (holes !== undefined) {
    for (const hole of holes) {
      if (pointStrictlyInRing(p, hole, eps)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Checks whether two closed segments `[a1, a2]` and `[b1, b2]` intersect (including endpoints).
 */
function segmentsIntersect(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  eps: number = GEOMETRY_EPSILON,
): boolean {
  if (
    pointOnSegment(a1, b1, b2, eps) ||
    pointOnSegment(a2, b1, b2, eps) ||
    pointOnSegment(b1, a1, a2, eps) ||
    pointOnSegment(b2, a1, a2, eps)
  ) {
    return true;
  }

  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);

  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

/**
 * Checks whether two segments properly cross each other in their interiors (excluding shared endpoints).
 */
function segmentsProperlyCross(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);

  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

/**
 * Checks whether a polygon ring is self-intersecting or contains degenerate zero-length edges.
 *
 * @param ring - Polygon vertices in order.
 * @param eps - Tolerance in metres.
 * @returns `true` if the ring self-intersects or is degenerate.
 */
export function isRingSelfIntersecting(
  ring: readonly Point2D[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const n = ring.length;
  if (n < 3) {
    return true;
  }

  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (a1 === undefined || a2 === undefined || distance(a1, a2) <= eps) {
      return true;
    }
  }

  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (a1 === undefined || a2 === undefined) {
      continue;
    }

    for (let j = i + 1; j < n; j++) {
      const b1 = ring[j];
      const b2 = ring[(j + 1) % n];
      if (b1 === undefined || b2 === undefined) {
        continue;
      }

      const isAdjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (isAdjacent) {
        // Adjacent edges only touch at their shared vertex; flag if they fold back onto each other.
        if (i === 0 && j === n - 1) {
          if (pointOnSegment(a2, b1, b2, eps) || pointOnSegment(b1, a1, a2, eps)) {
            return true;
          }
        } else if (pointOnSegment(a1, b1, b2, eps) || pointOnSegment(b2, a1, a2, eps)) {
          return true;
        }
        continue;
      }

      if (segmentsIntersect(a1, a2, b1, b2, eps)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Checks whether `inner` ring lies completely inside `outer` ring.
 *
 * @param inner - Candidate inner ring (e.g. a hole).
 * @param outer - Outer boundary ring.
 * @param eps - Tolerance in metres.
 * @returns `true` if `inner` is contained within `outer`.
 */
export function isRingInsideRing(
  inner: readonly Point2D[],
  outer: readonly Point2D[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const nIn = inner.length;
  const nOut = outer.length;
  if (nIn < 3 || nOut < 3) {
    return false;
  }

  for (let i = 0; i < nIn; i++) {
    const v1 = inner[i];
    const v2 = inner[(i + 1) % nIn];
    if (v1 === undefined || v2 === undefined) {
      return false;
    }
    if (!pointInRing(v1, outer, eps)) {
      return false;
    }
    const mid: Point2D = [(v1[0] + v2[0]) / 2, (v1[1] + v2[1]) / 2];
    if (!pointInRing(mid, outer, eps)) {
      return false;
    }

    for (let j = 0; j < nOut; j++) {
      const o1 = outer[j];
      const o2 = outer[(j + 1) % nOut];
      if (o1 !== undefined && o2 !== undefined && segmentsProperlyCross(v1, v2, o1, o2, eps)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Computes the maximum collinear overlap length in metres between any edge of `ringA`
 * and any edge of `ringB`. Corner-only contact returns `0`.
 *
 * @param ringA - First polygon ring.
 * @param ringB - Second polygon ring.
 * @param eps - Collinearity tolerance in metres.
 * @returns Maximum shared edge overlap in metres.
 */
export function maxSharedEdgeOverlap(
  ringA: readonly Point2D[],
  ringB: readonly Point2D[],
  eps: number = GEOMETRY_EPSILON,
): number {
  let maxOverlap = 0;
  const nA = ringA.length;
  const nB = ringB.length;

  for (let i = 0; i < nA; i++) {
    const a1 = ringA[i];
    const a2 = ringA[(i + 1) % nA];
    if (a1 === undefined || a2 === undefined) {
      continue;
    }
    const lenA = distance(a1, a2);
    if (lenA <= eps) {
      continue;
    }
    const ux = (a2[0] - a1[0]) / lenA;
    const uy = (a2[1] - a1[1]) / lenA;

    for (let j = 0; j < nB; j++) {
      const b1 = ringB[j];
      const b2 = ringB[(j + 1) % nB];
      if (b1 === undefined || b2 === undefined) {
        continue;
      }
      if (distance(b1, b2) <= eps) {
        continue;
      }

      const perp1 = Math.abs((b1[0] - a1[0]) * uy - (b1[1] - a1[1]) * ux);
      const perp2 = Math.abs((b2[0] - a1[0]) * uy - (b2[1] - a1[1]) * ux);
      if (perp1 > eps || perp2 > eps) {
        continue;
      }

      const t1 = (b1[0] - a1[0]) * ux + (b1[1] - a1[1]) * uy;
      const t2 = (b2[0] - a1[0]) * ux + (b2[1] - a1[1]) * uy;
      const overlapStart = Math.max(0, Math.min(t1, t2));
      const overlapEnd = Math.min(lenA, Math.max(t1, t2));
      const overlap = Math.max(0, overlapEnd - overlapStart);
      if (overlap > maxOverlap) {
        maxOverlap = overlap;
      }
    }
  }

  return maxOverlap;
}

/**
 * Checks whether a line segment `[p1, p2]` lies completely on a single edge of `ring`.
 *
 * @param seg - Line segment `[p1, p2]`.
 * @param ring - Polygon outer ring.
 * @param eps - Tolerance in metres.
 * @returns `true` if both endpoints lie on the same edge of `ring` and the segment has length `> eps`.
 */
export function segmentLiesOnRingBoundary(
  seg: readonly [Point2D, Point2D],
  ring: readonly Point2D[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  const [p1, p2] = seg;
  if (distance(p1, p2) <= eps) {
    return false;
  }

  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const v1 = ring[i];
    const v2 = ring[(i + 1) % n];
    if (
      v1 !== undefined &&
      v2 !== undefined &&
      pointOnSegment(p1, v1, v2, eps) &&
      pointOnSegment(p2, v1, v2, eps)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether the closed segment `[a, b]` lies completely inside a polygon
 * (within `outer` and outside all `holes`). Segments touching corners or running
 * along walls are treated as inside.
 *
 * @param a - Segment start point.
 * @param b - Segment end point.
 * @param outer - Outer ring vertices.
 * @param holes - Optional hole rings.
 * @param eps - Tolerance in metres.
 * @returns `true` if `[a, b]` is visible/walkable inside the polygon.
 */
export function segmentInsidePolygon(
  a: Point2D,
  b: Point2D,
  outer: readonly Point2D[],
  holes?: readonly (readonly Point2D[])[],
  eps: number = GEOMETRY_EPSILON,
): boolean {
  if (!pointInPolygon(a, outer, holes, eps) || !pointInPolygon(b, outer, holes, eps)) {
    return false;
  }

  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= eps * eps) {
    return true;
  }

  const ts: number[] = [0, 1];
  const rings: (readonly Point2D[])[] = holes !== undefined ? [outer, ...holes] : [outer];

  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const e1 = ring[i];
      const e2 = ring[(i + 1) % n];
      if (e1 === undefined || e2 === undefined) {
        continue;
      }
      if (segmentsProperlyCross(a, b, e1, e2, eps)) {
        return false;
      }
      if (pointOnSegment(e1, a, b, eps)) {
        const t = ((e1[0] - a[0]) * dx + (e1[1] - a[1]) * dy) / lenSq;
        ts.push(Math.max(0, Math.min(1, t)));
      }
      if (pointOnSegment(e2, a, b, eps)) {
        const t = ((e2[0] - a[0]) * dx + (e2[1] - a[1]) * dy) / lenSq;
        ts.push(Math.max(0, Math.min(1, t)));
      }
    }
  }

  ts.sort((u, v) => u - v);
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t0 === undefined || t1 === undefined || t1 - t0 <= 1e-9) {
      continue;
    }
    const tMid = (t0 + t1) / 2;
    const mid: Point2D = [a[0] + tMid * dx, a[1] + tMid * dy];
    if (!pointInPolygon(mid, outer, holes, eps)) {
      return false;
    }
  }

  return true;
}

/**
 * Computes the signed area of a closed polygon ring (positive for CCW, negative for CW).
 */
function signedArea(ring: readonly Point2D[]): number {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a !== undefined && b !== undefined) {
      sum += a[0] * b[1] - b[0] * a[1];
    }
  }
  return sum / 2;
}

/**
 * Computes reflex vertices of a ring offset inward into the walkable space so that
 * the perpendicular distance to both adjacent walls equals `clearanceM`.
 * Inset points that fall outside the polygon are dropped.
 *
 * @param ring - Polygon ring (outer or hole).
 * @param isHole - `true` when `ring` is a hole inside `outer`.
 * @param clearanceM - Perpendicular wall clearance in metres.
 * @param outer - Outer ring of the walkable polygon.
 * @param holes - Optional hole rings of the walkable polygon.
 * @param eps - Tolerance in metres.
 * @returns Array of valid inset points inside the walkable polygon.
 */
export function insetReflexVertices(
  ring: readonly Point2D[],
  isHole: boolean,
  clearanceM: number,
  outer: readonly Point2D[],
  holes?: readonly (readonly Point2D[])[],
  eps: number = GEOMETRY_EPSILON,
): Point2D[] {
  const n = ring.length;
  if (n < 3 || clearanceM <= 0) {
    return [];
  }

  const areaSign = signedArea(ring) >= 0 ? 1 : -1;
  // For CCW outer ring (areaSign = 1), reflex vertex has cross(prev->curr, curr->next) < 0.
  // For a hole, protruding into walkable space corresponds to convex vertex of the hole (> 0 for CCW).
  const targetCrossSign = isHole ? areaSign : -areaSign;

  const result: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];
    if (prev === undefined || curr === undefined || next === undefined) {
      continue;
    }

    const d1x = curr[0] - prev[0];
    const d1y = curr[1] - prev[1];
    const d2x = next[0] - curr[0];
    const d2y = next[1] - curr[1];
    const len1 = Math.hypot(d1x, d1y);
    const len2 = Math.hypot(d2x, d2y);
    if (len1 <= eps || len2 <= eps) {
      continue;
    }

    const turnCross = d1x * d2y - d1y * d2x;
    if (turnCross * targetCrossSign <= eps) {
      continue;
    }

    // Unit vectors pointing away from curr along both adjacent walls
    const u1x = -d1x / len1;
    const u1y = -d1y / len1;
    const u2x = d2x / len2;
    const u2y = d2y / len2;

    // For a reflex corner, -(u1 + u2) points into the walkable interior
    const bx = -(u1x + u2x);
    const by = -(u1y + u2y);
    const bLen = Math.hypot(bx, by);
    if (bLen <= eps) {
      continue;
    }

    const ux = bx / bLen;
    const uy = by / bLen;
    const sinHalf = Math.abs(u1x * uy - u1y * ux);
    if (sinHalf < 0.1) {
      continue;
    }

    const offsetDist = clearanceM / sinHalf;
    const candidate: Point2D = [curr[0] + ux * offsetDist, curr[1] + uy * offsetDist];
    if (pointInPolygon(candidate, outer, holes, eps)) {
      result.push(candidate);
    }
  }

  return result;
}

/**
 * Returns the shared collinear overlap segment `[p1, p2]` between `ringA` and `ringB`
 * if its length is at least `minOverlapM`, or `null` otherwise.
 *
 * @param ringA - First polygon ring.
 * @param ringB - Second polygon ring.
 * @param minOverlapM - Minimum required overlap in metres.
 * @param eps - Collinearity tolerance in metres.
 * @returns Shared overlap segment `[p1, p2]` or `null`.
 */
export function sharedEdgeSegment(
  ringA: readonly Point2D[],
  ringB: readonly Point2D[],
  minOverlapM: number,
  eps: number = GEOMETRY_EPSILON,
): [Point2D, Point2D] | null {
  let bestLen = 0;
  let bestSeg: [Point2D, Point2D] | null = null;
  const nA = ringA.length;
  const nB = ringB.length;

  for (let i = 0; i < nA; i++) {
    const a1 = ringA[i];
    const a2 = ringA[(i + 1) % nA];
    if (a1 === undefined || a2 === undefined) {
      continue;
    }
    const lenA = distance(a1, a2);
    if (lenA <= eps) {
      continue;
    }
    const ux = (a2[0] - a1[0]) / lenA;
    const uy = (a2[1] - a1[1]) / lenA;

    for (let j = 0; j < nB; j++) {
      const b1 = ringB[j];
      const b2 = ringB[(j + 1) % nB];
      if (b1 === undefined || b2 === undefined || distance(b1, b2) <= eps) {
        continue;
      }

      const perp1 = Math.abs((b1[0] - a1[0]) * uy - (b1[1] - a1[1]) * ux);
      const perp2 = Math.abs((b2[0] - a1[0]) * uy - (b2[1] - a1[1]) * ux);
      if (perp1 > eps || perp2 > eps) {
        continue;
      }

      const t1 = (b1[0] - a1[0]) * ux + (b1[1] - a1[1]) * uy;
      const t2 = (b2[0] - a1[0]) * ux + (b2[1] - a1[1]) * uy;
      const start = Math.max(0, Math.min(t1, t2));
      const end = Math.min(lenA, Math.max(t1, t2));
      const overlap = end - start;
      if (overlap >= minOverlapM - eps && overlap > bestLen) {
        bestLen = overlap;
        bestSeg = [
          [a1[0] + start * ux, a1[1] + start * uy],
          [a1[0] + end * ux, a1[1] + end * uy],
        ];
      }
    }
  }

  return bestSeg;
}

/**
 * Finds the nearest point on a polygon's boundary (outer ring and holes) to `p`.
 *
 * @param p - Query point.
 * @param outer - Outer ring vertices.
 * @param holes - Optional hole rings.
 * @returns Nearest boundary point and its Euclidean distance in metres.
 */
export function nearestPointOnPolygonBoundary(
  p: Point2D,
  outer: readonly Point2D[],
  holes?: readonly (readonly Point2D[])[],
): { point: Point2D; distanceM: number } {
  let bestDist = Infinity;
  let bestPoint: Point2D = p;
  const rings: (readonly Point2D[])[] = holes !== undefined ? [outer, ...holes] : [outer];

  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      if (a === undefined || b === undefined) {
        continue;
      }
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const lenSq = dx * dx + dy * dy;
      let proj: Point2D;
      if (lenSq <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) {
        proj = a;
      } else {
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
        proj = [a[0] + t * dx, a[1] + t * dy];
      }
      const d = distance(p, proj);
      if (d < bestDist) {
        bestDist = d;
        bestPoint = proj;
      }
    }
  }

  return { point: bestPoint, distanceM: bestDist };
}

/**
 * Computes compass-style bearing in degrees `[0, 360)` from `from` to `to`,
 * where `0°` is `+y` (north) and `90°` is `+x` (east).
 *
 * @param from - Start point.
 * @param to - End point.
 * @returns Bearing in degrees `[0, 360)`.
 */
export function bearingDeg(from: Point2D, to: Point2D): number {
  const rad = Math.atan2(to[0] - from[0], to[1] - from[1]);
  const deg = (rad * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/**
 * Computes the signed turn angle in degrees `(-180, 180]` from segment `(prev -> curr)`
 * to `(curr -> next)`. Positive values indicate a right turn (clockwise); negative values
 * indicate a left turn (counter-clockwise).
 *
 * @param prev - Previous point.
 * @param curr - Current vertex.
 * @param next - Next point.
 * @returns Signed turn angle in degrees `(-180, 180]`.
 */
export function signedTurnAngleDeg(prev: Point2D, curr: Point2D, next: Point2D): number {
  const b1 = bearingDeg(prev, curr);
  const b2 = bearingDeg(curr, next);
  let diff = ((b2 - b1 + 540) % 360) - 180;
  if (diff <= -180) {
    diff += 360;
  }
  return diff;
}
