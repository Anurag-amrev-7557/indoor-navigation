import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import { parseVenueMap, SCHEMA_VERSION } from '../src/index.js';

describe('schema', () => {
  it('parses the two-floor sample building fixture', () => {
    const result = parseVenueMap(sampleBuilding);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe(SCHEMA_VERSION);
      expect(result.data.levels).toHaveLength(2);
      expect(result.data.connectors).toHaveLength(2);
      expect(result.data.qrAnchors).toHaveLength(2);
    }
  });

  it('allows omitting optional venue origin and floorplanImage', () => {
    const minimal = {
      ...sampleBuilding,
      origin: undefined,
      levels: sampleBuilding.levels.map((level) => ({
        ...level,
        floorplanImage: undefined,
      })),
    };
    const result = parseVenueMap(minimal);
    expect(result.success).toBe(true);
  });

  it('rejects invalid schemaVersion, non-integer ordinal, and connector with fewer than 2 nodes', () => {
    const badVersion = { ...sampleBuilding, schemaVersion: '2.0.0' };
    expect(parseVenueMap(badVersion).success).toBe(false);

    const badOrdinal = {
      ...sampleBuilding,
      levels: [{ ...sampleBuilding.levels[0], ordinal: 0.5 }],
    };
    expect(parseVenueMap(badOrdinal).success).toBe(false);

    const badConnector = {
      ...sampleBuilding,
      connectors: [
        {
          id: 'c1',
          kind: 'lift',
          accessible: true,
          nodes: [{ levelOrdinal: 0, position: [1, 1] }],
        },
      ],
    };
    expect(parseVenueMap(badConnector).success).toBe(false);
  });

  it('rejects out-of-range QR headingDeg and polygon with fewer than 3 points', () => {
    const badHeading = {
      ...sampleBuilding,
      qrAnchors: [
        {
          id: 'qr-1',
          levelOrdinal: 0,
          position: [1, 1],
          headingDeg: 400,
          payload: 'p1',
        },
      ],
    };
    expect(parseVenueMap(badHeading).success).toBe(false);

    const firstLevel = sampleBuilding.levels[0];
    const firstArea = firstLevel?.walkableAreas[0];
    if (firstLevel === undefined || firstArea === undefined) {
      throw new Error('Expected fixture level 0');
    }

    const badPoly = {
      ...sampleBuilding,
      levels: [
        {
          ...firstLevel,
          walkableAreas: [
            {
              ...firstArea,
              outer: [
                [0, 0],
                [1, 0],
              ],
            },
          ],
        },
      ],
    };
    expect(parseVenueMap(badPoly).success).toBe(false);
  });
});
