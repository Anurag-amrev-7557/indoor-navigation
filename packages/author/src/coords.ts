import type { FloorplanImage, Point2D } from '@indoor-nav/core';

/**
 * 2D camera viewport for the y-up authoring canvas.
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

/**
 * Computes `metersPerPixel` and default bottom-left `origin` `[0, 0]` from two
 * clicked image pixel coordinates and their known real-world distance in metres.
 *
 * @param p1Px - First clicked point in image pixels `[x, y]`.
 * @param p2Px - Second clicked point in image pixels `[x, y]`.
 * @param realDistanceM - Known distance between the two points in metres (`> 0`).
 * @returns `{ metersPerPixel, origin }` for `Level.floorplanImage`.
 */
export function calibrateScaleFromImagePoints(
  p1Px: Point2D,
  p2Px: Point2D,
  realDistanceM: number,
): { metersPerPixel: number; origin: Point2D } {
  const pixelDist = Math.hypot(p2Px[0] - p1Px[0], p2Px[1] - p1Px[1]);
  if (pixelDist <= 1e-6 || realDistanceM <= 0) {
    throw new Error('Calibration points must be distinct and realDistanceM must be positive.');
  }
  return {
    metersPerPixel: realDistanceM / pixelDist,
    origin: [0, 0],
  };
}

/**
 * Converts an image pixel coordinate `[pxX, pxY]` (top-left origin, y-down)
 * into level metre coordinates (bottom-left `floorplan.origin`, y-up).
 *
 * @param px - Image pixel coordinate `[x, y]`.
 * @param imageHeightPx - Total image height in pixels.
 * @param floorplan - Level `FloorplanImage` calibration.
 * @returns World `[x, y]` in metres.
 */
export function imagePixelToMeters(
  px: Point2D,
  imageHeightPx: number,
  floorplan: FloorplanImage,
): Point2D {
  return [
    floorplan.origin[0] + px[0] * floorplan.metersPerPixel,
    floorplan.origin[1] + (imageHeightPx - px[1]) * floorplan.metersPerPixel,
  ];
}
