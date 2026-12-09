import {
  GEOMETRY_EPSILON,
  distance,
  nearestPointOnPolygonBoundary,
  pointInPolygon,
  segmentInsidePolygon,
} from './geometry.js';
import type { GraphEdge, GraphNode, RoutingGraph } from './graph.js';
import { generateInstructions } from './instructions.js';
import type { Instruction, LegTransition, RouteLeg } from './instructions.js';
import { MinHeap } from './priority-queue.js';
import type { ConnectorKind, Point2D } from './schema.js';

/**
 * Default walking speed in metres per second.
 */
export const DEFAULT_WALKING_SPEED_MPS = 1.4;

/**
 * Default snap tolerance in metres when an arbitrary coordinate is slightly outside a walkable area.
 */
export const DEFAULT_SNAP_TOLERANCE_M = 0.5;

/**
 * Default per-connector time costs in seconds.
 */
export const DEFAULT_CONNECTOR_COSTS = {
  liftWaitSec: 15,
  liftSecPerLevel: 5,
  stairsSecPerLevel: 12,
  escalatorSecPerLevel: 8,
  rampSecPerLevel: 10,
} as const;

/**
 * Configurable connector time costs in seconds.
 */
export interface ConnectorCostConfig {
  liftWaitSec?: number;
  liftSecPerLevel?: number;
  stairsSecPerLevel?: number;
  escalatorSecPerLevel?: number;
  rampSecPerLevel?: number;
}

/**
 * Route endpoint: either a POI/QR anchor ID string, or an arbitrary `{ levelOrdinal, x, y }` point.
 */
export type RouteEndpoint = string | { levelOrdinal: number; x: number; y: number };

/**
 * Options controlling route computation.
 */
export interface RouteOptions {
  /** Walking speed in metres per second. Default `1.4`. */
  walkingSpeedMps?: number;
  /** When `true`, excludes stairs, escalators, and non-accessible connectors. */
  accessibleOnly?: boolean;
  /** Connector kinds to exclude from routing. */
  avoidConnectorKinds?: readonly ConnectorKind[];
  /** Custom connector time costs in seconds. */
  connectorCosts?: ConnectorCostConfig;
  /** Maximum snap distance in metres for arbitrary points outside walkable areas. Default `0.5`. */
  snapToleranceM?: number;
}

/**
 * Details recorded when an arbitrary endpoint was snapped onto a walkable boundary.
 */
export interface SnappedEndpointInfo {
  levelOrdinal: number;
  original: Point2D;
  snapped: Point2D;
  distanceM: number;
}

/**
 * Computed multi-level indoor route.
 */
export interface Route {
  destination: RouteEndpoint;
  totalDistanceM: number;
  estimatedSeconds: number;
  snapped: boolean;
  snappedFrom?: SnappedEndpointInfo;
  snappedTo?: SnappedEndpointInfo;
  legs: RouteLeg[];
  steps: Instruction[];
}

/**
 * Machine-readable routing error codes.
 */
export type RouteErrorCode =
  'UNKNOWN_ENDPOINT_ID' | 'POINT_OUTSIDE_WALKABLE_AREA' | 'NO_ROUTE_FOUND' | 'INVALID_OPTIONS';

/**
 * Diagnostic hint when `NO_ROUTE_FOUND` occurs.
 */
export type NoRouteHint = 'ACCESSIBLE_ONLY' | 'CONNECTOR_AVOIDED' | 'DISCONNECTED';

/**
 * Structured error returned by `findRoute` and `rerouteFrom`.
 */
export interface RouteError {
  code: RouteErrorCode;
  message: string;
  hint?: NoRouteHint;
}

/**
 * Discriminated union returned by `findRoute` and `rerouteFrom`.
 */
export type RouteResult = { ok: true; route: Route } | { ok: false; error: RouteError };

interface ResolvedEndpoint {
  nodeId: string;
  node: GraphNode;
  extraEdges: GraphEdge[];
  snappedInfo?: SnappedEndpointInfo;
  label?: string;
}

function isConnectorAllowed(
  connectorKind: ConnectorKind,
  accessible: boolean,
  accessibleOnly: boolean,
  avoidKinds: ReadonlySet<ConnectorKind>,
): boolean {
  if (
    accessibleOnly &&
    (!accessible || connectorKind === 'stairs' || connectorKind === 'escalator')
  ) {
    return false;
  }
  return !avoidKinds.has(connectorKind);
}

function connectorTraversalSeconds(
  connectorKind: ConnectorKind,
  levelDiff: number,
  costs: Required<ConnectorCostConfig>,
): number {
  switch (connectorKind) {
    case 'lift':
      return costs.liftWaitSec + levelDiff * costs.liftSecPerLevel;
    case 'stairs':
      return levelDiff * costs.stairsSecPerLevel;
    case 'escalator':
      return levelDiff * costs.escalatorSecPerLevel;
    case 'ramp':
      return levelDiff * costs.rampSecPerLevel;
  }
}

function minAllowedPerLevelConnectorCost(
  graph: RoutingGraph,
  accessibleOnly: boolean,
  avoidKinds: ReadonlySet<ConnectorKind>,
  costs: Required<ConnectorCostConfig>,
): number {
  let minPerLevel = Infinity;
  for (const conn of graph.connectors) {
    if (!isConnectorAllowed(conn.kind, conn.accessible, accessibleOnly, avoidKinds)) {
      continue;
    }
    const perLevel =
      conn.kind === 'lift' ? costs.liftSecPerLevel : connectorTraversalSeconds(conn.kind, 1, costs);
    if (perLevel < minPerLevel) {
      minPerLevel = perLevel;
    }
  }
  return Number.isFinite(minPerLevel) ? minPerLevel : 0;
}

function resolveEndpoint(
  graph: RoutingGraph,
  endpoint: RouteEndpoint,
  tempId: string,
  snapToleranceM: number,
): { ok: true; resolved: ResolvedEndpoint } | { ok: false; error: RouteError } {
  if (typeof endpoint === 'string') {
    const poiNodeId = graph.poiNodeIds[endpoint];
    if (poiNodeId !== undefined) {
      const node = graph.nodes.find((n) => n.id === poiNodeId);
      if (node !== undefined) {
        const poi = graph.pois.find((p) => p.id === endpoint);
        return {
          ok: true,
          resolved:
            poi !== undefined
              ? { nodeId: node.id, node, extraEdges: [], label: poi.name }
              : { nodeId: node.id, node, extraEdges: [] },
        };
      }
    }

    const qrNodeId = graph.qrNodeIds[endpoint];
    if (qrNodeId !== undefined) {
      const node = graph.nodes.find((n) => n.id === qrNodeId);
      if (node !== undefined) {
        return { ok: true, resolved: { nodeId: node.id, node, extraEdges: [] } };
      }
    }

    return {
      ok: false,
      error: {
        code: 'UNKNOWN_ENDPOINT_ID',
        message: `Unknown POI or QR anchor ID "${endpoint}".`,
      },
    };
  }

  const areas = graph.walkableAreasByLevel[endpoint.levelOrdinal];
  if (areas === undefined || areas.length === 0) {
    return {
      ok: false,
      error: {
        code: 'POINT_OUTSIDE_WALKABLE_AREA',
        message: `Level ordinal ${String(endpoint.levelOrdinal)} has no walkable areas.`,
      },
    };
  }

  const rawPos: Point2D = [endpoint.x, endpoint.y];
  let pos: Point2D = rawPos;
  let snappedInfo: SnappedEndpointInfo | undefined;

  let containingAreas = areas.filter((a) =>
    pointInPolygon(pos, a.outer, a.holes, GEOMETRY_EPSILON),
  );

  if (containingAreas.length === 0) {
    let bestDist = Infinity;
    let bestPoint: Point2D = rawPos;
    for (const area of areas) {
      const nearest = nearestPointOnPolygonBoundary(rawPos, area.outer, area.holes);
      if (nearest.distanceM < bestDist) {
        bestDist = nearest.distanceM;
        bestPoint = nearest.point;
      }
    }
    if (bestDist > snapToleranceM) {
      return {
        ok: false,
        error: {
          code: 'POINT_OUTSIDE_WALKABLE_AREA',
          message: `Point (${String(endpoint.x)}, ${String(endpoint.y)}) on level ${String(endpoint.levelOrdinal)} is ${bestDist.toFixed(2)} m outside walkable areas (tolerance ${String(snapToleranceM)} m).`,
        },
      };
    }
    pos = bestPoint;
    snappedInfo = {
      levelOrdinal: endpoint.levelOrdinal,
      original: rawPos,
      snapped: bestPoint,
      distanceM: bestDist,
    };
    containingAreas = areas.filter((a) => pointInPolygon(pos, a.outer, a.holes, GEOMETRY_EPSILON));
  }

  const areaIds = containingAreas.map((a) => a.id);
  const areaSet = new Set(areaIds);
  const tempNode: GraphNode = {
    id: tempId,
    levelOrdinal: endpoint.levelOrdinal,
    position: pos,
    kind: 'poi',
    areaIds,
  };

  const extraEdges: GraphEdge[] = [];
  for (const existing of graph.nodes) {
    if (existing.levelOrdinal !== endpoint.levelOrdinal) {
      continue;
    }
    const sharedArea = containingAreas.find((a) => existing.areaIds.includes(a.id));
    if (sharedArea === undefined || !areaSet.has(sharedArea.id)) {
      continue;
    }
    if (
      segmentInsidePolygon(
        pos,
        existing.position,
        sharedArea.outer,
        sharedArea.holes,
        GEOMETRY_EPSILON,
      )
    ) {
      extraEdges.push({
        to: existing.id,
        kind: 'walk',
        distanceM: distance(pos, existing.position),
      });
    }
  }

  const resolved: ResolvedEndpoint = {
    nodeId: tempId,
    node: tempNode,
    extraEdges,
  };
  if (snappedInfo !== undefined) {
    resolved.snappedInfo = snappedInfo;
  }
  return { ok: true, resolved };
}

interface AStarResult {
  nodePath: string[];
  edgePath: GraphEdge[];
  estimatedSeconds: number;
}

function runAStar(
  graph: RoutingGraph,
  nodeMap: Map<string, GraphNode>,
  startId: string,
  goalId: string,
  extraOutgoing: Map<string, GraphEdge[]>,
  walkingSpeedMps: number,
  accessibleOnly: boolean,
  avoidKinds: ReadonlySet<ConnectorKind>,
  costs: Required<ConnectorCostConfig>,
): AStarResult | null {
  const goalNode = nodeMap.get(goalId);
  if (goalNode === undefined) {
    return null;
  }

  const minPerLevelCost = minAllowedPerLevelConnectorCost(graph, accessibleOnly, avoidKinds, costs);

  const heuristic = (node: GraphNode): number => {
    if (node.levelOrdinal === goalNode.levelOrdinal) {
      return distance(node.position, goalNode.position) / walkingSpeedMps;
    }
    return Math.abs(node.levelOrdinal - goalNode.levelOrdinal) * minPerLevelCost;
  };

  const startNode = nodeMap.get(startId);
  if (startNode === undefined) {
    return null;
  }

  const bestG = new Map<string, number>([[startId, 0]]);
  const cameFrom = new Map<string, { prevId: string; edge: GraphEdge }>();
  const heap = new MinHeap<{ id: string; g: number }>();
  heap.push({ id: startId, g: 0 }, heuristic(startNode));

  while (heap.size > 0) {
    const current = heap.pop();
    if (current === undefined) {
      break;
    }
    if (current.g > (bestG.get(current.id) ?? Infinity)) {
      continue;
    }
    if (current.id === goalId) {
      const nodePath: string[] = [goalId];
      const edgePath: GraphEdge[] = [];
      let cursor = goalId;
      while (cursor !== startId) {
        const prev = cameFrom.get(cursor);
        if (prev === undefined) {
          break;
        }
        edgePath.push(prev.edge);
        nodePath.push(prev.prevId);
        cursor = prev.prevId;
      }
      nodePath.reverse();
      edgePath.reverse();
      return { nodePath, edgePath, estimatedSeconds: current.g };
    }

    const baseEdges = graph.edgesByNode[current.id] ?? [];
    const addedEdges = extraOutgoing.get(current.id) ?? [];
    const allEdges = addedEdges.length > 0 ? [...baseEdges, ...addedEdges] : baseEdges;

    for (const edge of allEdges) {
      let stepSec: number;
      if (edge.kind === 'walk') {
        stepSec = edge.distanceM / walkingSpeedMps;
      } else {
        if (!isConnectorAllowed(edge.connectorKind, edge.accessible, accessibleOnly, avoidKinds)) {
          continue;
        }
        stepSec = connectorTraversalSeconds(edge.connectorKind, edge.levelDiff, costs);
      }

      const tentativeG = current.g + stepSec;
      if (tentativeG < (bestG.get(edge.to) ?? Infinity)) {
        const nextNode = nodeMap.get(edge.to);
        if (nextNode === undefined) {
          continue;
        }
        bestG.set(edge.to, tentativeG);
        cameFrom.set(edge.to, { prevId: current.id, edge });
        heap.push({ id: edge.to, g: tentativeG }, tentativeG + heuristic(nextNode));
      }
    }
  }

  return null;
}

/**
 * Finds an optimal multi-level route between `from` and `to` without mutating `graph`.
 *
 * @param graph - Pre-built `RoutingGraph`.
 * @param from - Starting POI/QR ID or `{ levelOrdinal, x, y }`.
 * @param to - Destination POI/QR ID or `{ levelOrdinal, x, y }`.
 * @param options - Optional routing constraints, speed, and snap tolerance.
 * @returns `RouteResult` containing either the `Route` or a typed `RouteError`.
 */
export function findRoute(
  graph: RoutingGraph,
  from: RouteEndpoint,
  to: RouteEndpoint,
  options?: RouteOptions,
): RouteResult {
  const walkingSpeedMps = options?.walkingSpeedMps ?? DEFAULT_WALKING_SPEED_MPS;
  const snapToleranceM = options?.snapToleranceM ?? DEFAULT_SNAP_TOLERANCE_M;
  if (walkingSpeedMps <= 0 || !Number.isFinite(walkingSpeedMps) || snapToleranceM < 0) {
    return {
      ok: false,
      error: {
        code: 'INVALID_OPTIONS',
        message: 'walkingSpeedMps must be positive and snapToleranceM must be non-negative.',
      },
    };
  }

  const accessibleOnly = options?.accessibleOnly ?? false;
  const avoidKinds = new Set<ConnectorKind>(options?.avoidConnectorKinds ?? []);
  const costs: Required<ConnectorCostConfig> = {
    liftWaitSec: options?.connectorCosts?.liftWaitSec ?? DEFAULT_CONNECTOR_COSTS.liftWaitSec,
    liftSecPerLevel:
      options?.connectorCosts?.liftSecPerLevel ?? DEFAULT_CONNECTOR_COSTS.liftSecPerLevel,
    stairsSecPerLevel:
      options?.connectorCosts?.stairsSecPerLevel ?? DEFAULT_CONNECTOR_COSTS.stairsSecPerLevel,
    escalatorSecPerLevel:
      options?.connectorCosts?.escalatorSecPerLevel ?? DEFAULT_CONNECTOR_COSTS.escalatorSecPerLevel,
    rampSecPerLevel:
      options?.connectorCosts?.rampSecPerLevel ?? DEFAULT_CONNECTOR_COSTS.rampSecPerLevel,
  };

  const fromRes = resolveEndpoint(graph, from, '__temp_from__', snapToleranceM);
  if (!fromRes.ok) {
    return fromRes;
  }
  const toRes = resolveEndpoint(graph, to, '__temp_to__', snapToleranceM);
  if (!toRes.ok) {
    return toRes;
  }

  const nodeMap = new Map<string, GraphNode>();
  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
  }
  const extraOutgoing = new Map<string, GraphEdge[]>();

  if (fromRes.resolved.nodeId === '__temp_from__') {
    nodeMap.set('__temp_from__', fromRes.resolved.node);
    extraOutgoing.set('__temp_from__', fromRes.resolved.extraEdges);
  }
  if (toRes.resolved.nodeId === '__temp_to__') {
    nodeMap.set('__temp_to__', toRes.resolved.node);
    for (const edge of toRes.resolved.extraEdges) {
      const rev = extraOutgoing.get(edge.to) ?? [];
      if (edge.kind === 'walk') {
        rev.push({ to: '__temp_to__', kind: 'walk', distanceM: edge.distanceM });
      }
      extraOutgoing.set(edge.to, rev);
    }

    // Direct visibility between two temporary points on the same level
    if (
      fromRes.resolved.nodeId === '__temp_from__' &&
      fromRes.resolved.node.levelOrdinal === toRes.resolved.node.levelOrdinal
    ) {
      const areas = graph.walkableAreasByLevel[fromRes.resolved.node.levelOrdinal] ?? [];
      const sharedArea = areas.find(
        (a) =>
          fromRes.resolved.node.areaIds.includes(a.id) &&
          toRes.resolved.node.areaIds.includes(a.id),
      );
      if (
        sharedArea !== undefined &&
        segmentInsidePolygon(
          fromRes.resolved.node.position,
          toRes.resolved.node.position,
          sharedArea.outer,
          sharedArea.holes,
          GEOMETRY_EPSILON,
        )
      ) {
        const list = extraOutgoing.get('__temp_from__') ?? [];
        list.push({
          to: '__temp_to__',
          kind: 'walk',
          distanceM: distance(fromRes.resolved.node.position, toRes.resolved.node.position),
        });
        extraOutgoing.set('__temp_from__', list);
      }
    }
  }

  const astar = runAStar(
    graph,
    nodeMap,
    fromRes.resolved.nodeId,
    toRes.resolved.nodeId,
    extraOutgoing,
    walkingSpeedMps,
    accessibleOnly,
    avoidKinds,
    costs,
  );

  if (astar === null) {
    let hint: NoRouteHint = 'DISCONNECTED';
    if (accessibleOnly) {
      const unrestricted = runAStar(
        graph,
        nodeMap,
        fromRes.resolved.nodeId,
        toRes.resolved.nodeId,
        extraOutgoing,
        walkingSpeedMps,
        false,
        avoidKinds,
        costs,
      );
      if (unrestricted !== null) {
        hint = 'ACCESSIBLE_ONLY';
      }
    } else if (avoidKinds.size > 0) {
      const unrestricted = runAStar(
        graph,
        nodeMap,
        fromRes.resolved.nodeId,
        toRes.resolved.nodeId,
        extraOutgoing,
        walkingSpeedMps,
        false,
        new Set<ConnectorKind>(),
        costs,
      );
      if (unrestricted !== null) {
        hint = 'CONNECTOR_AVOIDED';
      }
    }

    return {
      ok: false,
      error: {
        code: 'NO_ROUTE_FOUND',
        message: 'No valid route exists between the specified endpoints under the current options.',
        hint,
      },
    };
  }

  // Reconstruct per-level legs and connector transitions
  const legs: RouteLeg[] = [];
  const transitions: LegTransition[] = [];
  let totalDistanceM = 0;

  const firstNode = nodeMap.get(astar.nodePath[0] ?? '');
  if (firstNode !== undefined) {
    legs.push({
      levelOrdinal: firstNode.levelOrdinal,
      points: [firstNode.position],
      distanceM: 0,
    });
  }

  for (let i = 0; i < astar.edgePath.length; i++) {
    const edge = astar.edgePath[i];
    const nextNodeId = astar.nodePath[i + 1];
    if (edge === undefined || nextNodeId === undefined) {
      continue;
    }
    const nextNode = nodeMap.get(nextNodeId);
    const currentLeg = legs[legs.length - 1];
    if (nextNode === undefined || currentLeg === undefined) {
      continue;
    }

    if (edge.kind === 'walk') {
      currentLeg.points.push(nextNode.position);
      currentLeg.distanceM += edge.distanceM;
      totalDistanceM += edge.distanceM;
    } else {
      transitions.push({
        fromLevelOrdinal: currentLeg.levelOrdinal,
        toLevelOrdinal: nextNode.levelOrdinal,
        connectorKind: edge.connectorKind,
      });
      legs.push({
        levelOrdinal: nextNode.levelOrdinal,
        points: [nextNode.position],
        distanceM: 0,
      });
    }
  }

  const steps = generateInstructions(
    legs,
    transitions,
    graph.pois,
    graph.levelNames,
    toRes.resolved.label,
  );

  const route: Route = {
    destination: to,
    totalDistanceM,
    estimatedSeconds: astar.estimatedSeconds,
    snapped: fromRes.resolved.snappedInfo !== undefined || toRes.resolved.snappedInfo !== undefined,
    legs,
    steps,
  };
  if (fromRes.resolved.snappedInfo !== undefined) {
    route.snappedFrom = fromRes.resolved.snappedInfo;
  }
  if (toRes.resolved.snappedInfo !== undefined) {
    route.snappedTo = toRes.resolved.snappedInfo;
  }

  return { ok: true, route };
}

/**
 * Computes a fresh route from `currentPosition` to the original `route.destination`.
 *
 * @param graph - Pre-built `RoutingGraph`.
 * @param route - Previously computed `Route`.
 * @param currentPosition - Current user position (`{ levelOrdinal, x, y }` or anchor/POI ID).
 * @param options - Optional routing options.
 * @returns Fresh `RouteResult` from `currentPosition` to `route.destination`.
 */
export function rerouteFrom(
  graph: RoutingGraph,
  route: Route,
  currentPosition: RouteEndpoint,
  options?: RouteOptions,
): RouteResult {
  return findRoute(graph, currentPosition, route.destination, options);
}
