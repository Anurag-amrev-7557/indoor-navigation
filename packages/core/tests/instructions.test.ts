import { describe, expect, it } from 'vitest';
import { generateInstructions } from '../src/index.js';
import type { PoiSummary, RouteLeg } from '../src/index.js';

describe('generateInstructions', () => {
  const pois: PoiSummary[] = [
    {
      id: 'poi-cafe',
      name: 'Lobby Cafe',
      category: 'food',
      levelOrdinal: 0,
      position: [12, 1],
    },
  ];

  it('generates depart, left/right turns with landmarks, connector, and arrive steps', () => {
    // Path on level 0: (0,0) -> (5,0) -> (10,0) [collinear, merged] -> (10,5) [left turn] -> (15,5) [right turn]
    const legs: RouteLeg[] = [
      {
        levelOrdinal: 0,
        points: [
          [0, 0],
          [5, 0],
          [10, 0],
          [10, 5],
          [15, 5],
        ],
        distanceM: 20,
      },
      {
        levelOrdinal: 1,
        points: [
          [15, 5],
          [15, 10],
        ],
        distanceM: 5,
      },
    ];

    const steps = generateInstructions(
      legs,
      [{ fromLevelOrdinal: 0, toLevelOrdinal: 1, connectorKind: 'lift' }],
      pois,
      { 0: 'Ground Floor', 1: 'First Floor' },
      'Conference Room A',
    );

    expect(steps[0]?.kind).toBe('depart');
    expect(steps[0]?.distanceM).toBeCloseTo(10); // Collinear (0,0)->(5,0)->(10,0) merged!
    expect(steps[0]?.bearingDeg).toBeCloseTo(90);

    expect(steps[1]?.kind).toBe('turn');
    expect(steps[1]?.direction).toBe('left');
    expect(steps[1]?.landmark?.poiId).toBe('poi-cafe');
    expect(steps[1]?.text).toContain('Lobby Cafe');
    expect(steps[1]?.bearingDeg).toBeCloseTo(0);

    expect(steps[2]?.kind).toBe('turn');
    expect(steps[2]?.direction).toBe('right');
    expect(steps[2]?.bearingDeg).toBeCloseTo(90);

    expect(steps[3]?.kind).toBe('connector');
    expect(steps[3]?.connectorKind).toBe('lift');
    expect(steps[3]?.toLevelOrdinal).toBe(1);

    expect(steps[4]?.kind).toBe('continue');
    expect(steps[5]?.kind).toBe('arrive');
    expect(steps[5]?.text).toContain('Conference Room A');
  });
});
