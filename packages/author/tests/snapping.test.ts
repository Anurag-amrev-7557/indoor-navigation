import { GEOMETRY_EPSILON, pointOnSegment } from '@indoor-nav/core';
import type { WalkablePolygon } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import { snapPoint } from '../src/snapping.js';

describe('snapping', () => {
  const room: WalkablePolygon = {
    id: 'r1',
    kind: 'room',
    outer: [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ],
  };

  it('snaps to vertices, projects exactly onto edges, and falls back to grid', () => {
    const vSnap = snapPoint([0.1, 0.1], [room], {
      snapVerticesEdges: true,
      snapGrid: true,
      gridSizeM: 0.5,
      toleranceM: 0.3,
    });
    expect(vSnap.kind).toBe('vertex');
    expect(vSnap.point).toEqual([0, 0]);

    const eSnap = snapPoint([4.37, 0.15], [room], {
      snapVerticesEdges: true,
      snapGrid: true,
      gridSizeM: 0.5,
      toleranceM: 0.3,
    });
    expect(eSnap.kind).toBe('edge');
    expect(eSnap.edgeIndex).toBe(0);
    expect(pointOnSegment(eSnap.point, [0, 0], [10, 0], GEOMETRY_EPSILON)).toBe(true);

    const gSnap = snapPoint([5.12, 5.38], [room], {
      snapVerticesEdges: true,
      snapGrid: true,
      gridSizeM: 0.5,
      toleranceM: 0.3,
    });
    expect(gSnap.kind).toBe('grid');
    expect(gSnap.point).toEqual([5, 5.5]);
  });
});
