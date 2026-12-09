import { z } from 'zod';

/**
 * Current supported map schema version.
 */
export const SCHEMA_VERSION = '1.0.0' as const;

const NonEmptyString = z.string().min(1);

/**
 * 2D point `[x, y]` in metres within a level's local Cartesian coordinate frame.
 */
export const Point2DSchema = z.tuple([z.number(), z.number()]);

/**
 * 2D point `[x, y]` in metres.
 */
export type Point2D = z.infer<typeof Point2DSchema>;

/**
 * Optional geographic origin for aligning local metre coordinates with WGS84.
 */
export const GeoOriginSchema = z.object({
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  bearingDeg: z.number().min(0).max(360).optional(),
});

/**
 * Geographic origin metadata for a venue.
 */
export type GeoOrigin = z.infer<typeof GeoOriginSchema>;

/**
 * Optional reference floorplan image metadata for a level.
 */
export const FloorplanImageSchema = z.object({
  path: NonEmptyString,
  metersPerPixel: z.number().positive(),
  origin: Point2DSchema,
});

/**
 * Reference floorplan image metadata for a level.
 */
export type FloorplanImage = z.infer<typeof FloorplanImageSchema>;

/**
 * Semantic category of a walkable polygon.
 */
export const WalkableKindSchema = z.enum(['room', 'corridor', 'lobby', 'other']);

/**
 * Semantic category of a walkable polygon.
 */
export type WalkableKind = z.infer<typeof WalkableKindSchema>;

/**
 * A closed 2D walkable area on a level, defined by an outer ring and optional holes in metres.
 */
export const WalkablePolygonSchema = z.object({
  id: NonEmptyString,
  name: NonEmptyString.optional(),
  kind: WalkableKindSchema,
  outer: z.array(Point2DSchema).min(3),
  holes: z.array(z.array(Point2DSchema).min(3)).optional(),
});

/**
 * Walkable polygon on a level.
 */
export type WalkablePolygon = z.infer<typeof WalkablePolygonSchema>;

/**
 * Semantic category of an opening between two walkable areas.
 */
export const OpeningKindSchema = z.enum(['door', 'archway', 'gate']);

/**
 * Semantic category of an opening.
 */
export type OpeningKind = z.infer<typeof OpeningKindSchema>;

/**
 * A portal/opening line segment on a level.
 * Connects two interior walkable areas `[idA, idB]`, or a single interior area `[idA]` for an exterior exit.
 */
export const OpeningSchema = z.object({
  id: NonEmptyString,
  kind: OpeningKindSchema,
  line: z.tuple([Point2DSchema, Point2DSchema]),
  connects: z.union([z.tuple([NonEmptyString, NonEmptyString]), z.tuple([NonEmptyString])]),
});

/**
 * Portal/opening connecting two walkable areas.
 */
export type Opening = z.infer<typeof OpeningSchema>;

/**
 * A point of interest (destination) on a level.
 */
export const PoiSchema = z.object({
  id: NonEmptyString,
  name: NonEmptyString,
  category: NonEmptyString,
  position: Point2DSchema,
  openingId: NonEmptyString.optional(),
});

/**
 * Point of interest on a level.
 */
export type Poi = z.infer<typeof PoiSchema>;

/**
 * A single building floor/level. `ordinal` is `0` for ground, negative below ground, positive above.
 */
export const LevelSchema = z.object({
  id: NonEmptyString,
  ordinal: z.number().int(),
  name: NonEmptyString,
  shortName: NonEmptyString,
  floorplanImage: FloorplanImageSchema.optional(),
  walkableAreas: z.array(WalkablePolygonSchema),
  openings: z.array(OpeningSchema),
  pois: z.array(PoiSchema),
});

/**
 * Building level.
 */
export type Level = z.infer<typeof LevelSchema>;

/**
 * Kind of vertical connector between levels.
 */
export const ConnectorKindSchema = z.enum(['stairs', 'lift', 'escalator', 'ramp']);

/**
 * Kind of vertical connector.
 */
export type ConnectorKind = z.infer<typeof ConnectorKindSchema>;

/**
 * A landing/access point of a vertical connector on a specific level.
 */
export const ConnectorNodeSchema = z.object({
  levelOrdinal: z.number().int(),
  position: Point2DSchema,
});

/**
 * Landing node of a vertical connector.
 */
export type ConnectorNode = z.infer<typeof ConnectorNodeSchema>;

/**
 * Traversal directionality for a vertical connector (e.g. one-way escalators).
 */
export const ConnectorDirectionSchema = z.enum(['bidirectional', 'up-only', 'down-only']);

/**
 * Traversal directionality for a vertical connector.
 */
export type ConnectorDirection = z.infer<typeof ConnectorDirectionSchema>;

/**
 * A vertical transition connecting two or more levels (e.g. stairs, lift, escalator, ramp).
 */
export const ConnectorSchema = z.object({
  id: NonEmptyString,
  kind: ConnectorKindSchema,
  name: NonEmptyString.optional(),
  accessible: z.boolean(),
  direction: ConnectorDirectionSchema.optional(),
  nodes: z.array(ConnectorNodeSchema).min(2),
});

/**
 * Vertical connector between levels.
 */
export type Connector = z.infer<typeof ConnectorSchema>;

/**
 * A QR-code localization anchor placed in the building.
 * `headingDeg` is the compass/local direction in degrees `[0, 360]` that the user faces when scanning.
 */
export const QrAnchorSchema = z.object({
  id: NonEmptyString,
  levelOrdinal: z.number().int(),
  position: Point2DSchema,
  headingDeg: z.number().min(0).max(360),
  payload: NonEmptyString,
});

/**
 * QR-code localization anchor.
 */
export type QrAnchor = z.infer<typeof QrAnchorSchema>;

/**
 * Root IMDF-inspired indoor venue map schema (all spatial coordinates in metres).
 */
export const VenueMapSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: NonEmptyString,
  name: NonEmptyString,
  origin: GeoOriginSchema.optional(),
  levels: z.array(LevelSchema).min(1),
  connectors: z.array(ConnectorSchema),
  qrAnchors: z.array(QrAnchorSchema),
});

/**
 * Complete indoor venue map.
 */
export type VenueMap = z.infer<typeof VenueMapSchema>;

/**
 * Parses and validates raw JSON data against `VenueMapSchema`.
 *
 * @param input - Unknown JSON-parsed value to validate.
 * @returns Zod `SafeParseReturnType` containing either the typed `VenueMap` or a `ZodError`.
 */
export function parseVenueMap(input: unknown) {
  return VenueMapSchema.safeParse(input);
}
