import type {
  Connector,
  Level,
  Opening,
  Poi,
  QrAnchor,
  VenueMap,
  WalkablePolygon,
} from '../../src/index.js';
import { SCHEMA_VERSION } from '../../src/index.js';

/**
 * Generates a synthetic multi-floor building with ~200 rooms across 3 floors
 * (67 rooms per floor = 201 rooms) for routing stress tests.
 */
export function generateLargeVenue(roomsPerFloor = 67, floors = 3): VenueMap {
  const levels: Level[] = [];
  const qrAnchors: QrAnchor[] = [];
  const roomWidth = 6;
  const roomDepth = 6;
  const corridorWidth = 4;

  // Split rooms along north and south sides of a single central corridor
  const northCount = Math.ceil(roomsPerFloor / 2);
  const corridorLength = northCount * roomWidth;

  for (let f = 0; f < floors; f++) {
    const walkableAreas: WalkablePolygon[] = [];
    const openings: Opening[] = [];
    const pois: Poi[] = [];

    const corridorId = `f${String(f)}-corridor`;
    walkableAreas.push({
      id: corridorId,
      name: `Floor ${String(f)} Corridor`,
      kind: 'corridor',
      outer: [
        [0, 0],
        [corridorLength, 0],
        [corridorLength, corridorWidth],
        [0, corridorWidth],
      ],
    });

    for (let r = 0; r < roomsPerFloor; r++) {
      const isNorth = r < northCount;
      const col = isNorth ? r : r - northCount;
      const x0 = col * roomWidth;
      const x1 = x0 + roomWidth;
      const y0 = isNorth ? corridorWidth : -roomDepth;
      const y1 = isNorth ? corridorWidth + roomDepth : 0;
      const doorY = isNorth ? corridorWidth : 0;

      const roomId = `f${String(f)}-room-${String(r)}`;
      walkableAreas.push({
        id: roomId,
        name: `Room ${String(f)}-${String(r)}`,
        kind: 'room',
        outer: [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ],
      });

      const doorId = `f${String(f)}-door-${String(r)}`;
      openings.push({
        id: doorId,
        kind: 'door',
        line: [
          [x0 + 2, doorY],
          [x0 + 3.2, doorY],
        ],
        connects: [corridorId, roomId],
      });

      pois.push({
        id: `poi-f${String(f)}-r${String(r)}`,
        name: `POI ${String(f)}-${String(r)}`,
        category: 'office',
        position: [x0 + roomWidth / 2, (y0 + y1) / 2],
        openingId: doorId,
      });
    }

    qrAnchors.push({
      id: `qr-f${String(f)}-start`,
      levelOrdinal: f,
      position: [1, corridorWidth / 2],
      headingDeg: 90,
      payload: `indoornav://large/f${String(f)}/start`,
    });

    levels.push({
      id: `level-${String(f)}`,
      ordinal: f,
      name: `Floor ${String(f)}`,
      shortName: String(f),
      walkableAreas,
      openings,
      pois,
    });
  }

  const connectors: Connector[] = [
    {
      id: 'conn-stairs-west',
      kind: 'stairs',
      name: 'West Stairs',
      accessible: false,
      nodes: Array.from({ length: floors }, (_, f) => ({
        levelOrdinal: f,
        position: [2, corridorWidth / 2] as [number, number],
      })),
    },
    {
      id: 'conn-lift-center',
      kind: 'lift',
      name: 'Central Lift',
      accessible: true,
      nodes: Array.from({ length: floors }, (_, f) => ({
        levelOrdinal: f,
        position: [corridorLength / 2, corridorWidth / 2] as [number, number],
      })),
    },
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'venue-large-synthetic',
    name: 'Synthetic 201-Room Building',
    levels,
    connectors,
    qrAnchors,
  };
}
