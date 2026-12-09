import { headingVectorOnScreen, metersToScreen, screenToMeters } from '@indoor-nav/core';
import type { FloorplanImage, Point2D, Viewport } from '@indoor-nav/core';

export { headingVectorOnScreen, metersToScreen, screenToMeters };
export type { Viewport };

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
