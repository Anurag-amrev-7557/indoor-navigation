import { validateVenueMap } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import sampleBuilding from '../../core/fixtures/sample-building.json' with { type: 'json' };
import {
  AddWalkablePolygonCommand,
  CommandHistory,
  DeleteEntityCommand,
  SplitEdgeCommand,
} from '../src/commands.js';
import {
  createStarterVenueMap,
  exportVenueMapJson,
  importVenueMapJson,
  loadMapFromStorage,
  saveMapToStorage,
} from '../src/state.js';

describe('commands & state', () => {
  it('supports undo and redo across polygon creation, edge split, and delete', () => {
    let map = createStarterVenueMap();
    const history = new CommandHistory();

    map = history.execute(
      new AddWalkablePolygonCommand(0, {
        id: 'room-1',
        kind: 'room',
        outer: [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      }),
      map,
    );
    expect(map.levels[0]?.walkableAreas).toHaveLength(1);

    map = history.execute(new SplitEdgeCommand(0, 'room-1', 'outer', 0, 0, [5, 0]), map);
    expect(map.levels[0]?.walkableAreas[0]?.outer).toHaveLength(5);

    map = history.execute(new DeleteEntityCommand('room-1'), map);
    expect(map.levels[0]?.walkableAreas).toHaveLength(0);

    map = history.undo(map);
    expect(map.levels[0]?.walkableAreas).toHaveLength(1);
    map = history.undo(map);
    expect(map.levels[0]?.walkableAreas[0]?.outer).toHaveLength(4);
    map = history.redo(map);
    expect(map.levels[0]?.walkableAreas[0]?.outer).toHaveLength(5);
  });

  it('imports sample-building.json, validates cleanly, and exports identical JSON', () => {
    const rawText = `${JSON.stringify(sampleBuilding, null, 2)}\n`;
    const imported = importVenueMapJson(rawText);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const validation = validateVenueMap(imported.map);
    expect(validation.valid).toBe(true);
    expect(validation.issues).toEqual([]);

    const exported = exportVenueMapJson(imported.map);
    expect(exported).toBe(rawText);
  });

  it('persists and restores VenueMap via storage', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const starter = createStarterVenueMap();
    saveMapToStorage(mockStorage, starter);
    const loaded = loadMapFromStorage(mockStorage);
    expect(loaded).toEqual(starter);
  });
});
