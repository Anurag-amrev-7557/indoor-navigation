import { SCHEMA_VERSION, parseVenueMap } from '@indoor-nav/core';
import type { VenueMap } from '@indoor-nav/core';

/**
 * LocalStorage key for autosaved `VenueMap` JSON.
 */
export const AUTOSAVE_MAP_KEY = 'indoornav:author:map:v1';

/**
 * Embedded floorplan image metadata inside an exported `.indoornav.json` project file.
 */
export interface ProjectFloorplanEntry {
  fileName: string;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
}

/**
 * Self-contained project file embedding `VenueMap` plus floorplan images.
 */
export interface AuthorProjectFile {
  format: 'indoornav-project';
  version: '1.0.0';
  map: VenueMap;
  floorplans: Record<number, ProjectFloorplanEntry>;
}

/**
 * Minimal storage interface for `localStorage` autosave (enables pure unit tests).
 */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Creates a valid starter `VenueMap` with a single Ground Floor (`ordinal: 0`).
 */
export function createStarterVenueMap(): VenueMap {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'venue-untitled',
    name: 'Untitled Building',
    levels: [
      {
        id: 'level-0',
        ordinal: 0,
        name: 'Ground Floor',
        shortName: 'G',
        walkableAreas: [],
        openings: [],
        pois: [],
      },
    ],
    connectors: [],
    qrAnchors: [],
  };
}

/**
 * Serializes a `VenueMap` to formatted JSON.
 */
export function exportVenueMapJson(map: VenueMap): string {
  return `${JSON.stringify(map, null, 2)}\n`;
}

/**
 * Parses and validates a `VenueMap` JSON string, returning clear error messages on failure.
 */
export function importVenueMapJson(
  jsonText: string,
): { ok: true; map: VenueMap } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = parseVenueMap(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const loc = first?.path.join('.') ?? '';
    return {
      ok: false,
      error: `Schema validation failed${loc ? ` at "${loc}"` : ''}: ${first?.message ?? 'invalid VenueMap'}`,
    };
  }
  return { ok: true, map: parsed.data };
}

/**
 * Serializes an `AuthorProjectFile` (map + embedded floorplan images).
 */
export function exportProjectJson(
  map: VenueMap,
  floorplans: Record<number, ProjectFloorplanEntry>,
): string {
  const project: AuthorProjectFile = {
    format: 'indoornav-project',
    version: '1.0.0',
    map,
    floorplans,
  };
  return `${JSON.stringify(project, null, 2)}\n`;
}

/**
 * Parses an `AuthorProjectFile` JSON string and validates its embedded `VenueMap`.
 */
export function importProjectJson(
  jsonText: string,
): { ok: true; project: AuthorProjectFile } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, error: 'Project file must be a JSON object.' };
  }
  const candidate = raw as Partial<AuthorProjectFile>;
  if (candidate.format !== 'indoornav-project') {
    return { ok: false, error: 'Not an indoornav-project file.' };
  }
  const mapParsed = parseVenueMap(candidate.map);
  if (!mapParsed.success) {
    return {
      ok: false,
      error: `Invalid embedded VenueMap: ${mapParsed.error.issues[0]?.message ?? 'unknown error'}`,
    };
  }

  return {
    ok: true,
    project: {
      format: 'indoornav-project',
      version: '1.0.0',
      map: mapParsed.data,
      floorplans: candidate.floorplans ?? {},
    },
  };
}

/**
 * Saves `VenueMap` to `KeyValueStorage` (`localStorage`).
 */
export function saveMapToStorage(storage: KeyValueStorage, map: VenueMap): void {
  storage.setItem(AUTOSAVE_MAP_KEY, JSON.stringify(map));
}

/**
 * Loads and validates an autosaved `VenueMap` from `KeyValueStorage`, or returns `null`.
 */
export function loadMapFromStorage(storage: KeyValueStorage): VenueMap | null {
  const raw = storage.getItem(AUTOSAVE_MAP_KEY);
  if (raw === null) {
    return null;
  }
  const res = importVenueMapJson(raw);
  return res.ok ? res.map : null;
}
