import type { WalkablePolygon } from '@indoor-nav/core';
import { describe, expect, it } from 'vitest';
import { detectOpeningConnects } from '../src/auto-connects.js';

describe('auto-connects', () => {
  const corridor: WalkablePolygon = {
    id: 'corridor',
    kind: 'corridor',
    outer: [
      [0, 0],
      [20, 0],
      [20, 4],
      [0, 4],
    ],
  };
  const room: WalkablePolygon = {
    id: 'room-1',
    kind: 'room',
    outer: [
      [0, 4],
      [8, 4],
      [8, 10],
      [0, 10],
    ],
  };

  it('detects both walkable areas when an opening lies on their shared boundary', () => {
    const res = detectOpeningConnects(
      [
        [3, 4],
        [4.2, 4],
      ],
      [corridor, room],
    );
    expect(res.connects).toEqual(['corridor', 'room-1']);
    expect(res.warning).toBeUndefined();
  });

  it('detects a single-area exterior opening when an opening lies on one outer boundary', () => {
    const res = detectOpeningConnects(
      [
        [12, 4],
        [13.2, 4],
      ],
      [corridor, room],
    );
    expect(res.connects).toEqual(['corridor']);
    expect(res.warning).toBeUndefined();
  });

  it('warns when an opening does not lie on any walkable area boundary', () => {
    const res = detectOpeningConnects(
      [
        [3, 2],
        [4.2, 2],
      ],
      [corridor, room],
    );
    expect(res.connects).toBeNull();
    expect(res.warning).toContain('does not lie on any');
  });
});
