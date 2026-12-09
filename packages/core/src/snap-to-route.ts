import type { RoutingGraph } from './graph.js';
import type { PositionEstimate } from './particle-filter.js';
import { rerouteFrom } from './router.js';
import type { Route, RouteOptions, RouteResult } from './router.js';

/**
 * Recomputes a route from the positioning engine's current `PositionEstimate`
 * to the original `route.destination` using `rerouteFrom`.
 *
 * @param graph - Pre-built `RoutingGraph`.
 * @param route - Active `Route`.
 * @param estimate - Current `PositionEstimate` from `PositioningEngine.getEstimate()`.
 * @param options - Optional routing constraints.
 * @returns Fresh `RouteResult`.
 */
export function snapToRoute(
  graph: RoutingGraph,
  route: Route,
  estimate: PositionEstimate,
  options?: RouteOptions,
): RouteResult {
  return rerouteFrom(
    graph,
    route,
    { levelOrdinal: estimate.levelOrdinal, x: estimate.x, y: estimate.y },
    options,
  );
}
