import type { Point2D } from './schema.js';

/**
 * 2D camera viewport for the y-up map canvas.
 */
export interface Viewport {
  /** World X coordinate (metres) at the center of the canvas. */
  panX: number;
  /** World Y coordinate (metres) at the center of the canvas. */
  panY: number;
  /** Zoom factor in screen pixels per metre. */
  pixelsPerMeter: number;
  /** Canvas width in CSS pixels. */
  canvasWidth: number;
  /** Canvas height in CSS pixels. */
  canvasHeight: number;
}

/**
 * Converts a world point in metres (y-up) to canvas screen pixels (y-down).
 *
 * @param pt - World `[x, y]` in metres.
 * @param vp - Current canvas viewport.
 * @returns Screen `[sx, sy]` in pixels.
 */
export function metersToScreen(pt: Point2D, vp: Viewport): [number, number] {
  const sx = vp.canvasWidth / 2 + (pt[0] - vp.panX) * vp.pixelsPerMeter;
  const sy = vp.canvasHeight / 2 - (pt[1] - vp.panY) * vp.pixelsPerMeter;
  return [sx, sy];
}

/**
 * Converts canvas screen pixels (y-down) to a world point in metres (y-up).
 *
 * @param sx - Screen X in pixels.
 * @param sy - Screen Y in pixels.
 * @param vp - Current canvas viewport.
 * @returns World `[x, y]` in metres.
 */
export function screenToMeters(sx: number, sy: number, vp: Viewport): Point2D {
  const mx = vp.panX + (sx - vp.canvasWidth / 2) / vp.pixelsPerMeter;
  const my = vp.panY - (sy - vp.canvasHeight / 2) / vp.pixelsPerMeter;
  return [mx, my];
}

/**
 * Returns the unit screen-space direction vector `[dx, dy]` (y-down) for a map
 * compass heading (`0°` = map `+y` = up on screen `[0, -1]`, `90°` = map `+x` = right `[1, 0]`).
 *
 * @param headingDeg - Compass heading in degrees clockwise from map `+y`.
 * @returns Screen-space unit vector `[dx, dy]`.
 */
export function headingVectorOnScreen(headingDeg: number): [number, number] {
  const rad = (headingDeg * Math.PI) / 180;
  return [Math.sin(rad), -Math.cos(rad)];
}
