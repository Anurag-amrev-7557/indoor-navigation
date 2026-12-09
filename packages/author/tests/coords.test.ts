import { describe, expect, it } from 'vitest';
import {
  calibrateScaleFromImagePoints,
  headingVectorOnScreen,
  imagePixelToMeters,
  metersToScreen,
  screenToMeters,
} from '../src/coords.js';
import type { Viewport } from '../src/coords.js';

describe('coords', () => {
  const vp: Viewport = {
    panX: 12.5,
    panY: -4.2,
    pixelsPerMeter: 25,
    canvasWidth: 1000,
    canvasHeight: 800,
  };

  it('round-trips screen <-> metres with flipped y-up canvas coordinates', () => {
    const samples: [number, number][] = [
      [0, 0],
      [12.5, -4.2],
      [-15.3, 28.7],
      [102.4, -55.1],
    ];
    for (const pt of samples) {
      const [sx, sy] = metersToScreen(pt, vp);
      const back = screenToMeters(sx, sy, vp);
      expect(back[0]).toBeCloseTo(pt[0], 8);
      expect(back[1]).toBeCloseTo(pt[1], 8);
    }

    // Moving +1 m in world Y moves UP on screen (-pixelsPerMeter in screen Y)
    const [, sy0] = metersToScreen([0, 0], vp);
    const [, sy1] = metersToScreen([0, 1], vp);
    expect(sy1 - sy0).toBeCloseTo(-vp.pixelsPerMeter);
  });

  it('maps headingDeg 0° to up [0, -1] and 90° to right [1, 0] on screen', () => {
    const [ux0, uy0] = headingVectorOnScreen(0);
    expect(ux0).toBeCloseTo(0);
    expect(uy0).toBeCloseTo(-1);

    const [ux90, uy90] = headingVectorOnScreen(90);
    expect(ux90).toBeCloseTo(1);
    expect(uy90).toBeCloseTo(0);
  });

  it('calibrates scale from two image points and converts pixels to metres', () => {
    const cal = calibrateScaleFromImagePoints([100, 200], [300, 200], 10);
    expect(cal.metersPerPixel).toBeCloseTo(0.05);
    expect(cal.origin).toEqual([0, 0]);

    const world = imagePixelToMeters([200, 400], 500, {
      path: 'plan.png',
      metersPerPixel: cal.metersPerPixel,
      origin: cal.origin,
    });
    expect(world[0]).toBeCloseTo(10);
    expect(world[1]).toBeCloseTo(5); // (500 - 400) * 0.05
  });
});
