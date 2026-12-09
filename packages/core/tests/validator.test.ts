import { describe, expect, it } from 'vitest';
import sampleBuilding from '../fixtures/sample-building.json' with { type: 'json' };
import { parseVenueMap, validateVenueMap } from '../src/index.js';
import type { VenueMap } from '../src/index.js';

function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => cloneJson(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneJson(v);
    }
    return out as T;
  }
  return value;
}

function cloneFixture(): VenueMap {
  const parsed = parseVenueMap(cloneJson(sampleBuilding));
  if (!parsed.success) {
    throw new Error(`Fixture failed schema parse: ${parsed.error.message}`);
  }
  return parsed.data;
}

describe('validateVenueMap', () => {
  it('passes the valid two-floor sample building fixture with zero issues', () => {
    const map = cloneFixture();
    const result = validateVenueMap(map);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('flags duplicate IDs across entities', () => {
    const map = cloneFixture();
    const level0 = map.levels[0];
    const poi0 = level0?.pois[0];
    const area0 = level0?.walkableAreas[0];
    if (poi0 === undefined || area0 === undefined) {
      throw new Error('Expected fixture level 0 POI and area');
    }
    poi0.id = area0.id;

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === 'DUPLICATE_ID' && i.entityId === area0.id)).toBe(
      true,
    );
  });

  it('flags duplicate QR anchor payloads', () => {
    const map = cloneFixture();
    const qr0 = map.qrAnchors[0];
    const qr1 = map.qrAnchors[1];
    if (qr0 === undefined || qr1 === undefined) {
      throw new Error('Expected 2 QR anchors');
    }
    qr1.payload = qr0.payload;

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === 'DUPLICATE_QR_PAYLOAD')).toBe(true);
  });

  it('flags self-intersecting polygons', () => {
    const map = cloneFixture();
    const area = map.levels[1]?.walkableAreas[0];
    if (area === undefined) {
      throw new Error('Expected level 1 walkable area');
    }
    area.outer = [
      [0, 0],
      [10, 8],
      [10, 0],
      [0, 8],
    ];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === 'SELF_INTERSECTING_POLYGON' && i.entityId === area.id),
    ).toBe(true);
  });

  it('flags a hole outside the outer ring', () => {
    const map = cloneFixture();
    const area = map.levels[0]?.walkableAreas[0];
    if (area === undefined) {
      throw new Error('Expected level 0 walkable area');
    }
    area.holes = [
      [
        [50, 50],
        [52, 50],
        [52, 52],
        [50, 52],
      ],
    ];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === 'HOLE_OUTSIDE_OUTER_RING' && i.entityId === area.id),
    ).toBe(true);
  });

  it('flags an opening not touching both connected boundaries', () => {
    const map = cloneFixture();
    const opening = map.levels[0]?.openings[0];
    if (opening === undefined) {
      throw new Error('Expected level 0 opening');
    }
    opening.line = [
      [13, 7],
      [14.2, 7],
    ];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === 'OPENING_NOT_ON_BOUNDARY' && i.entityId === opening.id),
    ).toBe(true);
  });

  it('flags disconnected walkable areas when shared edge is under 0.8 m and no opening bridges them', () => {
    const map = cloneFixture();
    const level0 = map.levels[0];
    if (level0 === undefined) {
      throw new Error('Expected level 0');
    }
    // Add an isolated annex touching l0-lobby only by a 0.5 m edge (< 0.8 m)
    level0.walkableAreas.push({
      id: 'l0-isolated',
      name: 'Isolated Annex',
      kind: 'room',
      outer: [
        [-4, 0],
        [0, 0],
        [0, 0.5],
        [-4, 0.5],
      ],
    });

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some(
        (i) => i.code === 'DISCONNECTED_WALKABLE_AREA' && i.entityId === 'l0-isolated',
      ),
    ).toBe(true);
  });

  it('flags connectors referencing missing levels or nodes outside walkable areas', () => {
    const map = cloneFixture();
    const stairs = map.connectors[0];
    const lift = map.connectors[1];
    if (stairs === undefined || lift === undefined) {
      throw new Error('Expected 2 connectors');
    }
    const stairsNode1 = stairs.nodes[1];
    const liftNode1 = lift.nodes[1];
    if (stairsNode1 === undefined || liftNode1 === undefined) {
      throw new Error('Expected connector nodes');
    }
    stairsNode1.levelOrdinal = 99;
    liftNode1.position = [100, 100];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === 'CONNECTOR_UNKNOWN_LEVEL' && i.entityId === stairs.id),
    ).toBe(true);
    expect(
      result.issues.some(
        (i) => i.code === 'CONNECTOR_NODE_OUTSIDE_WALKABLE_AREA' && i.entityId === lift.id,
      ),
    ).toBe(true);
  });

  it('flags POIs outside walkable areas (including inside a hole)', () => {
    const map = cloneFixture();
    const level0 = map.levels[0];
    if (level0 === undefined) {
      throw new Error('Expected level 0');
    }
    const poi0 = level0.pois[0];
    const poi1 = level0.pois[1];
    if (poi0 === undefined || poi1 === undefined) {
      throw new Error('Expected level 0 POIs');
    }
    // Inside the pillar hole [4..5, 3..4] of l0-lobby
    poi0.position = [4.5, 3.5];
    // Completely outside all walkable polygons
    poi1.position = [99, 99];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === 'POI_OUTSIDE_WALKABLE_AREA' && i.entityId === poi0.id),
    ).toBe(true);
    expect(
      result.issues.some((i) => i.code === 'POI_OUTSIDE_WALKABLE_AREA' && i.entityId === poi1.id),
    ).toBe(true);
  });

  it('flags QR anchors outside walkable areas', () => {
    const map = cloneFixture();
    const qr0 = map.qrAnchors[0];
    if (qr0 === undefined) {
      throw new Error('Expected QR anchor 0');
    }
    qr0.position = [99, 99];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some(
        (i) => i.code === 'QR_ANCHOR_OUTSIDE_WALKABLE_AREA' && i.entityId === qr0.id,
      ),
    ).toBe(true);
  });

  it('flags POIs that cannot reach every other POI across levels when connectors are missing', () => {
    const map = cloneFixture();
    // Remove all connectors so level 1 POIs are unreachable from level 0 POIs
    map.connectors = [];

    const result = validateVenueMap(map);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === 'UNREACHABLE_POI' && i.entityId === 'poi-l1-conf-a'),
    ).toBe(true);
    expect(
      result.issues.some((i) => i.code === 'UNREACHABLE_POI' && i.entityId === 'poi-l1-eng'),
    ).toBe(true);
  });

  it('accepts valid exterior openings (1-area connects) and flags ones not on the boundary', () => {
    const validMap = cloneFixture();
    const l0 = validMap.levels[0];
    if (l0 === undefined) throw new Error('Expected level 0');
    l0.openings.push({
      id: 'open-exterior-exit',
      kind: 'door',
      line: [
        [2, 0],
        [3.5, 0],
      ],
      connects: ['l0-lobby'],
    });
    expect(validateVenueMap(validMap).valid).toBe(true);

    const badMap = cloneFixture();
    const badL0 = badMap.levels[0];
    if (badL0 === undefined) throw new Error('Expected level 0');
    badL0.openings.push({
      id: 'open-exterior-floating',
      kind: 'door',
      line: [
        [3, 3],
        [4, 3],
      ],
      connects: ['l0-lobby'],
    });
    const res = validateVenueMap(badMap);
    expect(res.valid).toBe(false);
    expect(
      res.issues.some(
        (i) => i.code === 'OPENING_NOT_ON_BOUNDARY' && i.entityId === 'open-exterior-floating',
      ),
    ).toBe(true);
  });
});
