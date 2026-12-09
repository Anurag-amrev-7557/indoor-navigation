import type {
  Connector,
  FloorplanImage,
  Level,
  Opening,
  Poi,
  Point2D,
  QrAnchor,
  VenueMap,
  WalkablePolygon,
} from '@indoor-nav/core';

/**
 * Reversible map-editing command for undo/redo history.
 */
export interface EditorCommand {
  readonly description: string;
  execute(map: VenueMap): VenueMap;
  undo(map: VenueMap): VenueMap;
}

/**
 * Bounded command history supporting undo and redo.
 */
export class CommandHistory {
  private readonly undoStack: EditorCommand[] = [];
  private readonly redoStack: EditorCommand[] = [];
  private readonly maxHistory: number;

  constructor(maxHistory = 100) {
    this.maxHistory = maxHistory;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  execute(cmd: EditorCommand, map: VenueMap): VenueMap {
    const next = cmd.execute(map);
    this.undoStack.push(cmd);
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
    return next;
  }

  undo(map: VenueMap): VenueMap {
    const cmd = this.undoStack.pop();
    if (cmd === undefined) {
      return map;
    }
    this.redoStack.push(cmd);
    return cmd.undo(map);
  }

  redo(map: VenueMap): VenueMap {
    const cmd = this.redoStack.pop();
    if (cmd === undefined) {
      return map;
    }
    this.undoStack.push(cmd);
    return cmd.execute(map);
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}

function updateLevel(map: VenueMap, ordinal: number, updater: (level: Level) => Level): VenueMap {
  return {
    ...map,
    levels: map.levels.map((l) => (l.ordinal === ordinal ? updater(l) : l)),
  };
}

/**
 * Adds a new level to the venue.
 */
export class AddLevelCommand implements EditorCommand {
  readonly description: string;
  private readonly level: Level;

  constructor(level: Level) {
    this.level = level;
    this.description = `Add level ${level.name}`;
  }

  execute(map: VenueMap): VenueMap {
    return { ...map, levels: [...map.levels, this.level] };
  }

  undo(map: VenueMap): VenueMap {
    return { ...map, levels: map.levels.filter((l) => l.id !== this.level.id) };
  }
}

/**
 * Renames an existing level.
 */
export class RenameLevelCommand implements EditorCommand {
  readonly description = 'Rename level';
  private readonly levelId: string;
  private readonly newName: string;
  private readonly newShortName: string;
  private prevName = '';
  private prevShortName = '';

  constructor(levelId: string, newName: string, newShortName: string) {
    this.levelId = levelId;
    this.newName = newName;
    this.newShortName = newShortName;
  }

  execute(map: VenueMap): VenueMap {
    return {
      ...map,
      levels: map.levels.map((l) => {
        if (l.id !== this.levelId) return l;
        this.prevName = l.name;
        this.prevShortName = l.shortName;
        return { ...l, name: this.newName, shortName: this.newShortName };
      }),
    };
  }

  undo(map: VenueMap): VenueMap {
    return {
      ...map,
      levels: map.levels.map((l) =>
        l.id === this.levelId ? { ...l, name: this.prevName, shortName: this.prevShortName } : l,
      ),
    };
  }
}

/**
 * Sets or updates `floorplanImage` calibration on a level.
 */
export class SetFloorplanCalibrationCommand implements EditorCommand {
  readonly description = 'Calibrate floorplan scale';
  private readonly levelOrdinal: number;
  private readonly floorplan: FloorplanImage;
  private prevFloorplan: FloorplanImage | undefined;

  constructor(levelOrdinal: number, floorplan: FloorplanImage) {
    this.levelOrdinal = levelOrdinal;
    this.floorplan = floorplan;
  }

  execute(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => {
      this.prevFloorplan = l.floorplanImage;
      return { ...l, floorplanImage: this.floorplan };
    });
  }

  undo(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => {
      if (this.prevFloorplan === undefined) {
        const { floorplanImage: _, ...rest } = l;
        return rest;
      }
      return { ...l, floorplanImage: this.prevFloorplan };
    });
  }
}

/**
 * Adds a `WalkablePolygon` to a level.
 */
export class AddWalkablePolygonCommand implements EditorCommand {
  readonly description: string;
  private readonly levelOrdinal: number;
  private readonly area: WalkablePolygon;

  constructor(levelOrdinal: number, area: WalkablePolygon) {
    this.levelOrdinal = levelOrdinal;
    this.area = area;
    this.description = `Add ${area.kind} ${area.id}`;
  }

  execute(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: [...l.walkableAreas, this.area],
    }));
  }

  undo(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: l.walkableAreas.filter((a) => a.id !== this.area.id),
    }));
  }
}

/**
 * Adds a hole ring inside an existing `WalkablePolygon`.
 */
export class AddHoleCommand implements EditorCommand {
  readonly description = 'Add polygon hole';
  private readonly levelOrdinal: number;
  private readonly areaId: string;
  private readonly hole: Point2D[];

  constructor(levelOrdinal: number, areaId: string, hole: Point2D[]) {
    this.levelOrdinal = levelOrdinal;
    this.areaId = areaId;
    this.hole = hole;
  }

  execute(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: l.walkableAreas.map((a) =>
        a.id === this.areaId ? { ...a, holes: [...(a.holes ?? []), this.hole] } : a,
      ),
    }));
  }

  undo(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: l.walkableAreas.map((a) => {
        if (a.id !== this.areaId || a.holes === undefined) return a;
        const nextHoles = a.holes.slice(0, -1);
        if (nextHoles.length === 0) {
          const { holes: _, ...rest } = a;
          return rest;
        }
        return { ...a, holes: nextHoles };
      }),
    }));
  }
}

/**
 * Moves a single vertex in a `WalkablePolygon` outer ring or hole.
 */
export class MoveVertexCommand implements EditorCommand {
  readonly description = 'Move vertex';
  private readonly levelOrdinal: number;
  private readonly areaId: string;
  private readonly ringType: 'outer' | 'hole';
  private readonly holeIndex: number;
  private readonly vertexIndex: number;
  private readonly nextPos: Point2D;
  private prevPos: Point2D = [0, 0];

  constructor(
    levelOrdinal: number,
    areaId: string,
    ringType: 'outer' | 'hole',
    holeIndex: number,
    vertexIndex: number,
    nextPos: Point2D,
  ) {
    this.levelOrdinal = levelOrdinal;
    this.areaId = areaId;
    this.ringType = ringType;
    this.holeIndex = holeIndex;
    this.vertexIndex = vertexIndex;
    this.nextPos = nextPos;
  }

  private setVertex(map: VenueMap, pos: Point2D, capturePrev: boolean): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: l.walkableAreas.map((a) => {
        if (a.id !== this.areaId) return a;
        if (this.ringType === 'outer') {
          const prev = a.outer[this.vertexIndex];
          if (capturePrev && prev !== undefined) this.prevPos = prev;
          return {
            ...a,
            outer: a.outer.map((v, idx) => (idx === this.vertexIndex ? pos : v)),
          };
        }
        const holes = a.holes ?? [];
        return {
          ...a,
          holes: holes.map((h, hIdx) => {
            if (hIdx !== this.holeIndex) return h;
            const prev = h[this.vertexIndex];
            if (capturePrev && prev !== undefined) this.prevPos = prev;
            return h.map((v, idx) => (idx === this.vertexIndex ? pos : v));
          }),
        };
      }),
    }));
  }

  execute(map: VenueMap): VenueMap {
    return this.setVertex(map, this.nextPos, true);
  }

  undo(map: VenueMap): VenueMap {
    return this.setVertex(map, this.prevPos, false);
  }
}

/**
 * Inserts a new vertex along an existing polygon edge (`edgeIndex + 1`) so adjacent
 * polygons can share exact collinear vertices.
 */
export class SplitEdgeCommand implements EditorCommand {
  readonly description = 'Split edge';
  private readonly levelOrdinal: number;
  private readonly areaId: string;
  private readonly ringType: 'outer' | 'hole';
  private readonly holeIndex: number;
  private readonly edgeIndex: number;
  private readonly point: Point2D;

  constructor(
    levelOrdinal: number,
    areaId: string,
    ringType: 'outer' | 'hole',
    holeIndex: number,
    edgeIndex: number,
    point: Point2D,
  ) {
    this.levelOrdinal = levelOrdinal;
    this.areaId = areaId;
    this.ringType = ringType;
    this.holeIndex = holeIndex;
    this.edgeIndex = edgeIndex;
    this.point = point;
  }

  execute(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: l.walkableAreas.map((a) => {
        if (a.id !== this.areaId) return a;
        if (this.ringType === 'outer') {
          const nextOuter = [...a.outer];
          nextOuter.splice(this.edgeIndex + 1, 0, this.point);
          return { ...a, outer: nextOuter };
        }
        const holes = a.holes ?? [];
        return {
          ...a,
          holes: holes.map((h, hIdx) => {
            if (hIdx !== this.holeIndex) return h;
            const nextH = [...h];
            nextH.splice(this.edgeIndex + 1, 0, this.point);
            return nextH;
          }),
        };
      }),
    }));
  }

  undo(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      walkableAreas: l.walkableAreas.map((a) => {
        if (a.id !== this.areaId) return a;
        if (this.ringType === 'outer') {
          const nextOuter = [...a.outer];
          nextOuter.splice(this.edgeIndex + 1, 1);
          return { ...a, outer: nextOuter };
        }
        const holes = a.holes ?? [];
        return {
          ...a,
          holes: holes.map((h, hIdx) => {
            if (hIdx !== this.holeIndex) return h;
            const nextH = [...h];
            nextH.splice(this.edgeIndex + 1, 1);
            return nextH;
          }),
        };
      }),
    }));
  }
}

/**
 * Adds an `Opening` to a level.
 */
export class AddOpeningCommand implements EditorCommand {
  readonly description = 'Add opening';
  private readonly levelOrdinal: number;
  private readonly opening: Opening;

  constructor(levelOrdinal: number, opening: Opening) {
    this.levelOrdinal = levelOrdinal;
    this.opening = opening;
  }

  execute(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      openings: [...l.openings, this.opening],
    }));
  }

  undo(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      openings: l.openings.filter((o) => o.id !== this.opening.id),
    }));
  }
}

/**
 * Adds a `Poi` to a level.
 */
export class AddPoiCommand implements EditorCommand {
  readonly description: string;
  private readonly levelOrdinal: number;
  private readonly poi: Poi;

  constructor(levelOrdinal: number, poi: Poi) {
    this.levelOrdinal = levelOrdinal;
    this.poi = poi;
    this.description = `Add POI ${poi.name}`;
  }

  execute(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      pois: [...l.pois, this.poi],
    }));
  }

  undo(map: VenueMap): VenueMap {
    return updateLevel(map, this.levelOrdinal, (l) => ({
      ...l,
      pois: l.pois.filter((p) => p.id !== this.poi.id),
    }));
  }
}

/**
 * Adds a `Connector` or appends a landing node to an existing `Connector`.
 */
export class AddConnectorCommand implements EditorCommand {
  readonly description: string;
  private readonly connector: Connector;

  constructor(connector: Connector) {
    this.connector = connector;
    this.description = `Add connector ${connector.id}`;
  }

  execute(map: VenueMap): VenueMap {
    const exists = map.connectors.some((c) => c.id === this.connector.id);
    if (exists) {
      return {
        ...map,
        connectors: map.connectors.map((c) => (c.id === this.connector.id ? this.connector : c)),
      };
    }
    return { ...map, connectors: [...map.connectors, this.connector] };
  }

  undo(map: VenueMap): VenueMap {
    return {
      ...map,
      connectors: map.connectors.filter((c) => c.id !== this.connector.id),
    };
  }
}

/**
 * Deletes an entity (walkable area, opening, POI, connector, or QR anchor) by ID.
 */
export class DeleteEntityCommand implements EditorCommand {
  readonly description: string;
  private readonly entityId: string;
  private snapshot: VenueMap | null = null;

  constructor(entityId: string) {
    this.entityId = entityId;
    this.description = `Delete ${entityId}`;
  }

  execute(map: VenueMap): VenueMap {
    this.snapshot = map;
    return {
      ...map,
      levels: map.levels.map((l) => ({
        ...l,
        walkableAreas: l.walkableAreas.filter((a) => a.id !== this.entityId),
        openings: l.openings.filter((o) => o.id !== this.entityId),
        pois: l.pois.filter((p) => p.id !== this.entityId),
      })),
      connectors: map.connectors.filter((c) => c.id !== this.entityId),
      qrAnchors: map.qrAnchors.filter((q) => q.id !== this.entityId),
    };
  }

  undo(map: VenueMap): VenueMap {
    return this.snapshot ?? map;
  }
}

/**
 * Adds a `QrAnchor` to the venue.
 */
export class AddQrAnchorCommand implements EditorCommand {
  readonly description: string;
  private readonly anchor: QrAnchor;

  constructor(anchor: QrAnchor) {
    this.anchor = anchor;
    this.description = `Add QR anchor ${anchor.id}`;
  }

  execute(map: VenueMap): VenueMap {
    return { ...map, qrAnchors: [...map.qrAnchors, this.anchor] };
  }

  undo(map: VenueMap): VenueMap {
    return { ...map, qrAnchors: map.qrAnchors.filter((q) => q.id !== this.anchor.id) };
  }
}

/**
 * Updates `headingDeg` on an existing `QrAnchor`.
 */
export class SetQrHeadingCommand implements EditorCommand {
  readonly description = 'Update QR anchor heading';
  private readonly anchorId: string;
  private readonly nextHeadingDeg: number;
  private prevHeadingDeg = 0;

  constructor(anchorId: string, nextHeadingDeg: number) {
    this.anchorId = anchorId;
    this.nextHeadingDeg = ((nextHeadingDeg % 360) + 360) % 360;
  }

  execute(map: VenueMap): VenueMap {
    return {
      ...map,
      qrAnchors: map.qrAnchors.map((q) => {
        if (q.id !== this.anchorId) return q;
        this.prevHeadingDeg = q.headingDeg;
        return { ...q, headingDeg: this.nextHeadingDeg };
      }),
    };
  }

  undo(map: VenueMap): VenueMap {
    return {
      ...map,
      qrAnchors: map.qrAnchors.map((q) =>
        q.id === this.anchorId ? { ...q, headingDeg: this.prevHeadingDeg } : q,
      ),
    };
  }
}

/**
 * Renames a `QrAnchor` ID (and optionally its payload).
 */
export class RenameQrAnchorCommand implements EditorCommand {
  readonly description = 'Rename QR anchor';
  private readonly prevId: string;
  private readonly nextId: string;
  private readonly nextPayload: string;
  private prevPayload = '';

  constructor(prevId: string, nextId: string, nextPayload: string) {
    this.prevId = prevId;
    this.nextId = nextId;
    this.nextPayload = nextPayload;
  }

  execute(map: VenueMap): VenueMap {
    return {
      ...map,
      qrAnchors: map.qrAnchors.map((q) => {
        if (q.id !== this.prevId) return q;
        this.prevPayload = q.payload;
        return { ...q, id: this.nextId, payload: this.nextPayload };
      }),
    };
  }

  undo(map: VenueMap): VenueMap {
    return {
      ...map,
      qrAnchors: map.qrAnchors.map((q) =>
        q.id === this.nextId ? { ...q, id: this.prevId, payload: this.prevPayload } : q,
      ),
    };
  }
}
