import {
  GEOMETRY_EPSILON,
  distance,
  insetReflexVertices,
  pointInPolygon,
  segmentInsidePolygon,
  sharedEdgeSegment,
} from './geometry.js';
import { SCHEMA_VERSION } from './schema.js';
import type { ConnectorKind, Point2D, VenueMap, WalkablePolygon } from './schema.js';
import { MIN_SHARED_EDGE_OVERLAP_M } from './validator.js';

/**
 * Default wall clearance in metres for reflex-vertex and portal-endpoint insetting.
 */
export const DEFAULT_CLEARANCE_M = 0.3;

/**
 * Default spacing in metres between intermediate portal nodes along long shared edges.
 */
export const DEFAULT_PORTAL_SPACING_M = 2.0;

/**
 * Options for `buildRoutingGraph`.
 */
export interface BuildGraphOptions {
  /** Wall clearance in metres for reflex vertices and portal endpoints. Default `0.3`. */
  clearanceM?: number;
  /** Spacing in metres for intermediate nodes along long shared edges. Default `2.0`. */
  portalSpacingM?: number;
}

/**
 * Semantic role of a node in `RoutingGraph`.
 */
export type GraphNodeKind = 'opening' | 'portal' | 'connector' | 'poi' | 'qr' | 'reflex';

/**
 * A node in the visibility routing graph.
 */
export interface GraphNode {
  id: string;
  levelOrdinal: number;
  position: Point2D;
  kind: GraphNodeKind;
  areaIds: string[];
  entityId?: string;
}

/**
 * An intra-level walkable edge in `RoutingGraph`.
 */
export interface WalkEdge {
  to: string;
  kind: 'walk';
  distanceM: number;
}

/**
 * An inter-level vertical connector edge in `RoutingGraph`.
 */
export interface ConnectorEdge {
  to: string;
  kind: 'connector';
  connectorId: string;
  connectorKind: ConnectorKind;
  accessible: boolean;
  levelDiff: number;
}

/**
 * A directed edge entry in `RoutingGraph.edgesByNode`.
 */
export type GraphEdge = WalkEdge | ConnectorEdge;

/**
 * Lightweight POI metadata stored in `RoutingGraph` for landmark lookup.
 */
export interface PoiSummary {
  id: string;
  name: string;
  category: string;
  levelOrdinal: number;
  position: Point2D;
}

/**
 * Lightweight connector metadata stored in `RoutingGraph`.
 */
export interface ConnectorSummary {
  id: string;
  kind: ConnectorKind;
  accessible: boolean;
}

/**
 * JSON-serializable multi-level visibility routing graph.
 * Supports bidirectional as well as directional (`up-only` / `down-only`) connectors.
 */
export interface RoutingGraph {
  schemaVersion: string;
  mapId: string;
  mapVersion: string;
  nodes: GraphNode[];
  edgesByNode: Record<string, GraphEdge[]>;
  poiNodeIds: Record<string, string>;
  qrNodeIds: Record<string, string>;
  pois: PoiSummary[];
  levelNames: Record<number, string>;
  walkableAreasByLevel: Record<number, WalkablePolygon[]>;
  connectors: ConnectorSummary[];
}

function addUndirectedWalkEdge(
  edgesByNode: Record<string, GraphEdge[]>,
  a: string,
  b: string,
  distanceM: number,
): void {
  const listA = edgesByNode[a];
  const listB = edgesByNode[b];
  if (listA !== undefined && listB !== undefined) {
    listA.push({ to: b, kind: 'walk', distanceM });
    listB.push({ to: a, kind: 'walk', distanceM });
  }
}

function addPortalPointsAlongSegment(
  p1: Point2D,
  p2: Point2D,
  clearanceM: number,
  portalSpacingM: number,
): Point2D[] {
  const len = distance(p1, p2);
  if (len <= GEOMETRY_EPSILON) {
    return [];
  }
  const ux = (p2[0] - p1[0]) / len;
  const uy = (p2[1] - p1[1]) / len;

  const startOffset = len > 2 * clearanceM + GEOMETRY_EPSILON ? clearanceM : len / 2;
  const endOffset = len > 2 * clearanceM + GEOMETRY_EPSILON ? len - clearanceM : len / 2;

  const points: Point2D[] = [];
  const pushAt = (t: number): void => {
    points.push([p1[0] + t * ux, p1[1] + t * uy]);
  };

  if (Math.abs(endOffset - startOffset) <= GEOMETRY_EPSILON) {
    pushAt(len / 2);
    return points;
  }

  pushAt(startOffset);
  const span = endOffset - startOffset;
  if (span > portalSpacingM) {
    const segments = Math.ceil(span / portalSpacingM);
    for (let k = 1; k < segments; k++) {
      pushAt(startOffset + (span * k) / segments);
    }
  }
  pushAt(endOffset);
  return points;
}

/**
 * Builds a deterministic, JSON-serializable multi-level visibility routing graph from a `VenueMap`.
 *
 * @param map - Validated `VenueMap`.
 * @param options - Optional graph construction settings.
 * @returns Serializable `RoutingGraph`.
 */
export function buildRoutingGraph(map: VenueMap, options?: BuildGraphOptions): RoutingGraph {
  const clearanceM = options?.clearanceM ?? DEFAULT_CLEARANCE_M;
  const portalSpacingM = options?.portalSpacingM ?? DEFAULT_PORTAL_SPACING_M;

  const nodes: GraphNode[] = [];
  const edgesByNode: Record<string, GraphEdge[]> = {};
  const poiNodeIds: Record<string, string> = {};
  const qrNodeIds: Record<string, string> = {};
  const pois: PoiSummary[] = [];
  const levelNames: Record<number, string> = {};
  const walkableAreasByLevel: Record<number, WalkablePolygon[]> = {};
  const connectors: ConnectorSummary[] = [];

  let nextNodeSeq = 0;
  const createNode = (
    levelOrdinal: number,
    position: Point2D,
    kind: GraphNodeKind,
    areaIds: string[],
    entityId?: string,
  ): GraphNode => {
    const id = `n-${String(nextNodeSeq++)}`;
    const node: GraphNode =
      entityId !== undefined
        ? { id, levelOrdinal, position, kind, areaIds, entityId }
        : { id, levelOrdinal, position, kind, areaIds };
    nodes.push(node);
    edgesByNode[id] = [];
    return node;
  };

  const sortedLevels = [...map.levels].sort((a, b) => a.ordinal - b.ordinal);
  const connectorNodesByLevel = new Map<
    number,
    { connectorId: string; kind: ConnectorKind; accessible: boolean; position: Point2D }[]
  >();

  const sortedConnectors = [...map.connectors].sort((a, b) => a.id.localeCompare(b.id));
  for (const conn of sortedConnectors) {
    connectors.push({ id: conn.id, kind: conn.kind, accessible: conn.accessible });
    for (const cNode of conn.nodes) {
      let list = connectorNodesByLevel.get(cNode.levelOrdinal);
      if (list === undefined) {
        list = [];
        connectorNodesByLevel.set(cNode.levelOrdinal, list);
      }
      list.push({
        connectorId: conn.id,
        kind: conn.kind,
        accessible: conn.accessible,
        position: cNode.position,
      });
    }
  }

  const connectorGraphNodesById = new Map<string, GraphNode[]>();

  for (const level of sortedLevels) {
    levelNames[level.ordinal] = level.name;
    const sortedAreas = [...level.walkableAreas].sort((a, b) => a.id.localeCompare(b.id));
    walkableAreasByLevel[level.ordinal] = sortedAreas;

    const nodesByArea = new Map<string, GraphNode[]>();
    for (const area of sortedAreas) {
      nodesByArea.set(area.id, []);
    }
    const registerInAreas = (node: GraphNode): void => {
      for (const areaId of node.areaIds) {
        nodesByArea.get(areaId)?.push(node);
      }
    };

    const containingAreaIds = (pos: Point2D): string[] =>
      sortedAreas
        .filter((area) => pointInPolygon(pos, area.outer, area.holes, GEOMETRY_EPSILON))
        .map((area) => area.id);

    // 1. Opening midpoints
    const sortedOpenings = [...level.openings].sort((a, b) => a.id.localeCompare(b.id));
    for (const opening of sortedOpenings) {
      const [p1, p2] = opening.line;
      const mid: Point2D = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
      const areaIds =
        opening.connects[1] !== undefined
          ? [opening.connects[0], opening.connects[1]].sort()
          : [opening.connects[0]];
      const node = createNode(level.ordinal, mid, 'opening', areaIds, opening.id);
      registerInAreas(node);
    }

    // 2. Shared-edge portal nodes
    for (let i = 0; i < sortedAreas.length; i++) {
      const areaA = sortedAreas[i];
      if (areaA === undefined) {
        continue;
      }
      for (let j = i + 1; j < sortedAreas.length; j++) {
        const areaB = sortedAreas[j];
        if (areaB === undefined) {
          continue;
        }
        const seg = sharedEdgeSegment(areaA.outer, areaB.outer, MIN_SHARED_EDGE_OVERLAP_M);
        if (seg === null) {
          continue;
        }
        const pts = addPortalPointsAlongSegment(seg[0], seg[1], clearanceM, portalSpacingM);
        for (const pt of pts) {
          const node = createNode(level.ordinal, pt, 'portal', [areaA.id, areaB.id]);
          registerInAreas(node);
        }
      }
    }

    // 3. Connector landings on this level
    const levelConnNodes = connectorNodesByLevel.get(level.ordinal) ?? [];
    for (const cn of levelConnNodes) {
      const areaIds = containingAreaIds(cn.position);
      const node = createNode(level.ordinal, cn.position, 'connector', areaIds, cn.connectorId);
      registerInAreas(node);
      let list = connectorGraphNodesById.get(cn.connectorId);
      if (list === undefined) {
        list = [];
        connectorGraphNodesById.set(cn.connectorId, list);
      }
      list.push(node);
    }

    // 4. POIs
    const sortedPois = [...level.pois].sort((a, b) => a.id.localeCompare(b.id));
    for (const poi of sortedPois) {
      pois.push({
        id: poi.id,
        name: poi.name,
        category: poi.category,
        levelOrdinal: level.ordinal,
        position: poi.position,
      });
      const areaIds = containingAreaIds(poi.position);
      const node = createNode(level.ordinal, poi.position, 'poi', areaIds, poi.id);
      poiNodeIds[poi.id] = node.id;
      registerInAreas(node);
    }

    // 5. QR Anchors on this level
    const levelQrs = map.qrAnchors
      .filter((q) => q.levelOrdinal === level.ordinal)
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const qr of levelQrs) {
      const areaIds = containingAreaIds(qr.position);
      const node = createNode(level.ordinal, qr.position, 'qr', areaIds, qr.id);
      qrNodeIds[qr.id] = node.id;
      registerInAreas(node);
    }

    // 6. Reflex vertices of outer rings and holes
    for (const area of sortedAreas) {
      const outerInset = insetReflexVertices(
        area.outer,
        false,
        clearanceM,
        area.outer,
        area.holes,
        GEOMETRY_EPSILON,
      );
      for (const pt of outerInset) {
        const node = createNode(level.ordinal, pt, 'reflex', [area.id]);
        registerInAreas(node);
      }
      if (area.holes !== undefined) {
        for (const hole of area.holes) {
          const holeInset = insetReflexVertices(
            hole,
            true,
            clearanceM,
            area.outer,
            area.holes,
            GEOMETRY_EPSILON,
          );
          for (const pt of holeInset) {
            const node = createNode(level.ordinal, pt, 'reflex', [area.id]);
            registerInAreas(node);
          }
        }
      }
    }

    // 7. Intra-area visibility edges
    const seenPairs = new Set<string>();
    for (const area of sortedAreas) {
      const areaNodes = nodesByArea.get(area.id) ?? [];
      for (let i = 0; i < areaNodes.length; i++) {
        const u = areaNodes[i];
        if (u === undefined) {
          continue;
        }
        for (let j = i + 1; j < areaNodes.length; j++) {
          const v = areaNodes[j];
          if (v === undefined) {
            continue;
          }
          const pairKey = u.id < v.id ? `${u.id}|${v.id}` : `${v.id}|${u.id}`;
          if (seenPairs.has(pairKey)) {
            continue;
          }
          if (
            segmentInsidePolygon(u.position, v.position, area.outer, area.holes, GEOMETRY_EPSILON)
          ) {
            seenPairs.add(pairKey);
            addUndirectedWalkEdge(edgesByNode, u.id, v.id, distance(u.position, v.position));
          }
        }
      }
    }
  }

  // 8. Inter-level connector edges
  for (const conn of sortedConnectors) {
    const connNodes = [...(connectorGraphNodesById.get(conn.id) ?? [])].sort(
      (a, b) => a.levelOrdinal - b.levelOrdinal,
    );
    const direction = conn.direction ?? 'bidirectional';
    for (let i = 0; i < connNodes.length; i++) {
      const u = connNodes[i];
      if (u === undefined) {
        continue;
      }
      for (let j = i + 1; j < connNodes.length; j++) {
        const v = connNodes[j];
        if (v === undefined) {
          continue;
        }
        const levelDiff = Math.abs(v.levelOrdinal - u.levelOrdinal);
        if (direction !== 'down-only') {
          edgesByNode[u.id]?.push({
            to: v.id,
            kind: 'connector',
            connectorId: conn.id,
            connectorKind: conn.kind,
            accessible: conn.accessible,
            levelDiff,
          });
        }
        if (direction !== 'up-only') {
          edgesByNode[v.id]?.push({
            to: u.id,
            kind: 'connector',
            connectorId: conn.id,
            connectorKind: conn.kind,
            accessible: conn.accessible,
            levelDiff,
          });
        }
      }
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    mapId: map.id,
    mapVersion: map.schemaVersion,
    nodes,
    edgesByNode,
    poiNodeIds,
    qrNodeIds,
    pois,
    levelNames,
    walkableAreasByLevel,
    connectors,
  };
}
