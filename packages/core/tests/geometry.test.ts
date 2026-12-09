import { describe, expect, it } from 'vitest';
import {
  distance,
  insetReflexVertices,
  isRingInsideRing,
  isRingSelfIntersecting,
  maxSharedEdgeOverlap,
  pointInPolygon,
  pointOnSegment,
  segmentInsidePolygon,
  segmentLiesOnRingBoundary,
} from '../src/index.js';
import type { Point2D } from '../src/index.js';

describe('geometry', () => {
  const square: Point2D[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];

  it('computes Euclidean distance and point-on-segment', () => {
    expect(distance([0, 0], [3, 4])).toBe(5);
    expect(pointOnSegment([5, 0], [0, 0], [10, 0])).toBe(true);
    expect(pointOnSegment([10.5, 0], [0, 0], [10, 0])).toBe(false);
  });

  it('checks pointInPolygon including holes', () => {
    const hole: Point2D[] = [
      [4, 4],
      [6, 4],
      [6, 6],
      [4, 6],
    ];
    expect(pointInPolygon([2, 2], square, [hole])).toBe(true);
    expect(pointInPolygon([0, 5], square, [hole])).toBe(true);
    expect(pointInPolygon([5, 5], square, [hole])).toBe(false);
    expect(pointInPolygon([12, 5], square, [hole])).toBe(false);
  });

  it('detects self-intersecting rings', () => {
    expect(isRingSelfIntersecting(square)).toBe(false);
    const bowtie: Point2D[] = [
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
    ];
    expect(isRingSelfIntersecting(bowtie)).toBe(true);
  });

  it('checks whether an inner ring lies inside an outer ring', () => {
    const inside: Point2D[] = [
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
    ];
    const outside: Point2D[] = [
      [8, 8],
      [12, 8],
      [12, 12],
      [8, 12],
    ];
    expect(isRingInsideRing(inside, square)).toBe(true);
    expect(isRingInsideRing(outside, square)).toBe(false);
  });

  it('computes shared edge overlap and ignores corner-only contact', () => {
    const cornerTouch: Point2D[] = [
      [10, 10],
      [15, 10],
      [15, 15],
      [10, 15],
    ];
    expect(maxSharedEdgeOverlap(square, cornerTouch)).toBe(0);

    const shortEdge: Point2D[] = [
      [10, 0],
      [15, 0],
      [15, 0.5],
      [10, 0.5],
    ];
    expect(maxSharedEdgeOverlap(square, shortEdge)).toBeCloseTo(0.5);

    const wideEdge: Point2D[] = [
      [10, 2],
      [15, 2],
      [15, 5],
      [10, 5],
    ];
    expect(maxSharedEdgeOverlap(square, wideEdge)).toBeCloseTo(3);
  });

  it('verifies segmentLiesOnRingBoundary', () => {
    expect(
      segmentLiesOnRingBoundary(
        [
          [2, 0],
          [4, 0],
        ],
        square,
      ),
    ).toBe(true);
    expect(
      segmentLiesOnRingBoundary(
        [
          [2, 1],
          [4, 1],
        ],
        square,
      ),
    ).toBe(false);
  });

  it('checks segmentInsidePolygon for segments touching corners or running along walls', () => {
    const hole: Point2D[] = [
      [4, 4],
      [6, 4],
      [6, 6],
      [4, 6],
    ];
    // Running along outer wall
    expect(segmentInsidePolygon([0, 0], [10, 0], square, [hole])).toBe(true);
    // Running along hole boundary
    expect(segmentInsidePolygon([4, 4], [6, 4], square, [hole])).toBe(true);
    // Grazing hole corner without entering hole
    expect(segmentInsidePolygon([2, 4], [8, 4], square, [hole])).toBe(true);
    // Passing straight through hole interior
    expect(segmentInsidePolygon([2, 5], [8, 5], square, [hole])).toBe(false);
  });

  it('insets reflex vertices with exact perpendicular wall clearance and drops out-of-bounds insets', () => {
    // L-shaped polygon with one reflex corner at (4, 4)
    const lShape: Point2D[] = [
      [0, 0],
      [8, 0],
      [8, 4],
      [4, 4],
      [4, 8],
      [0, 8],
    ];
    const insets = insetReflexVertices(lShape, false, 0.3, lShape);
    expect(insets).toHaveLength(1);
    const pt = insets[0];
    expect(pt).toBeDefined();
    if (pt !== undefined) {
      // Perpendicular distance to y=4 and x=4 walls must both be 0.3 m
      expect(4 - pt[0]).toBeCloseTo(0.3);
      expect(4 - pt[1]).toBeCloseTo(0.3);
    }

    // Narrow corridor L-shape (width 0.4 m) with clearance 0.5 m -> inset falls outside and is dropped
    const narrowL: Point2D[] = [
      [0, 0],
      [4, 0],
      [4, 0.4],
      [0.4, 0.4],
      [0.4, 4],
      [0, 4],
    ];
    expect(insetReflexVertices(narrowL, false, 0.5, narrowL)).toHaveLength(0);
  });
});
