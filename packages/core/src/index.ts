export {
  ConnectorDirectionSchema,
  ConnectorKindSchema,
  ConnectorNodeSchema,
  ConnectorSchema,
  FloorplanImageSchema,
  GeoOriginSchema,
  LevelSchema,
  OpeningKindSchema,
  OpeningSchema,
  Point2DSchema,
  PoiSchema,
  QrAnchorSchema,
  SCHEMA_VERSION,
  VenueMapSchema,
  WalkableKindSchema,
  WalkablePolygonSchema,
  parseVenueMap,
} from './schema.js';
export type {
  Connector,
  ConnectorDirection,
  ConnectorKind,
  ConnectorNode,
  FloorplanImage,
  GeoOrigin,
  Level,
  Opening,
  OpeningKind,
  Poi,
  Point2D,
  QrAnchor,
  VenueMap,
  WalkableKind,
  WalkablePolygon,
} from './schema.js';

export {
  GEOMETRY_EPSILON,
  bearingDeg,
  distance,
  insetReflexVertices,
  isRingInsideRing,
  isRingSelfIntersecting,
  maxSharedEdgeOverlap,
  nearestPointOnPolygonBoundary,
  pointInPolygon,
  pointInRing,
  pointOnSegment,
  pointStrictlyInRing,
  segmentInsidePolygon,
  segmentLiesOnRingBoundary,
  sharedEdgeSegment,
  signedTurnAngleDeg,
} from './geometry.js';

export { MIN_SHARED_EDGE_OVERLAP_M, validateVenueMap } from './validator.js';
export type { ValidationIssue, ValidationIssueCode, ValidationResult } from './validator.js';

export { MinHeap } from './priority-queue.js';

export { DEFAULT_CLEARANCE_M, DEFAULT_PORTAL_SPACING_M, buildRoutingGraph } from './graph.js';
export type {
  BuildGraphOptions,
  ConnectorEdge,
  ConnectorSummary,
  GraphEdge,
  GraphNode,
  GraphNodeKind,
  PoiSummary,
  RoutingGraph,
  WalkEdge,
} from './graph.js';

export { LANDMARK_RADIUS_M, generateInstructions } from './instructions.js';
export type {
  Instruction,
  LandmarkRef,
  LegTransition,
  RouteLeg,
  TurnDirection,
} from './instructions.js';

export {
  DEFAULT_CONNECTOR_COSTS,
  DEFAULT_SNAP_TOLERANCE_M,
  DEFAULT_WALKING_SPEED_MPS,
  findRoute,
  rerouteFrom,
} from './router.js';
export type {
  ConnectorCostConfig,
  NoRouteHint,
  Route,
  RouteEndpoint,
  RouteError,
  RouteErrorCode,
  RouteOptions,
  RouteResult,
  SnappedEndpointInfo,
} from './router.js';

export { SeededRandom } from './prng.js';

export type { AnchorScanEvent, DeviceOrientation, RawSensorSample, StepEvent } from './sensors.js';

export { StepDetector } from './step-detector.js';
export type { StepDetectorOptions } from './step-detector.js';

export { HeadingEstimator } from './heading.js';
export type { HeadingEstimatorOptions } from './heading.js';

export { PositioningEngine } from './particle-filter.js';
export type { Particle, ParticleFilterOptions, PositionEstimate } from './particle-filter.js';

export { snapToRoute } from './snap-to-route.js';

export { NOISE_PRESETS, simulateWalk } from './simulator.js';
export type {
  GroundTruthPose,
  NoiseProfile,
  SimulateWalkOptions,
  SimulatedConnectorEvent,
  SimulatedWalk,
  SimulatorNoiseConfig,
} from './simulator.js';

export {
  NORMALIZER_VERSION,
  calibrateStillness,
  computeTiltAwareCompassHeadingDeg,
  mergeMotionAndOrientation,
  normalizeMotionSample,
} from './sensor-normalize.js';
export type {
  PlatformKind,
  RawMotionRecord,
  RawOrientationRecord,
  StillnessCalibration,
} from './sensor-normalize.js';

export {
  REPLAY_SCHEMA_VERSION,
  normalizeLog,
  parseReplayLog,
  replayLog,
  serializeReplayLog,
} from './replay.js';
export type {
  CheckpointEstimate,
  NormalizedReplayLog,
  NormalizedTimelineEvent,
  ParsedReplayLog,
  ReplayAnchorEvent,
  ReplayCheckpointEvent,
  ReplayConnectorEvent,
  ReplayEvent,
  ReplayHeader,
  ReplayMotionEvent,
  ReplayOrientationEvent,
  ReplayResult,
  ReplaySampleEvent,
} from './replay.js';

export { computeWalkMetrics } from './metrics.js';
export type { WalkMetrics } from './metrics.js';

export { formatQrPayload, parseQrPayload } from './qr-payload.js';

export { headingVectorOnScreen, metersToScreen, screenToMeters } from './viewport.js';
export type { Viewport } from './viewport.js';

export { NavSession } from './nav-session.js';
export type {
  NavSessionOptions,
  NavSessionState,
  NavUiSnapshot,
  NearestQrSuggestion,
  PendingLevelChange,
} from './nav-session.js';
