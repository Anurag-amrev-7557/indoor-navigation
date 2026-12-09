import { distance } from './geometry.js';
import type { PositionEstimate } from './particle-filter.js';
import type { GroundTruthPose } from './simulator.js';

/**
 * Summary accuracy and convergence metrics for a positioning run.
 */
export interface WalkMetrics {
  errorsM: number[];
  medianErrorM: number;
  p90ErrorM: number;
  maxErrorM: number;
  wallCrossings: number;
  convergenceStepsAfterReset: number | null;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx] ?? 0;
}

/**
 * Computes per-step Euclidean position errors, median/p90/max error, wall-crossing count,
 * and steps to converge within `convergenceThresholdM` after the last reset.
 *
 * @param groundTruth - Ground-truth poses along the walk.
 * @param estimates - Estimated poses aligned by index (or matched by nearest timestamp).
 * @param options - Optional reset index and convergence threshold in metres.
 * @returns `WalkMetrics` summary.
 */
export function computeWalkMetrics(
  groundTruth: readonly GroundTruthPose[],
  estimates: readonly PositionEstimate[],
  options?: {
    wallCrossings?: number;
    resetIndex?: number;
    convergenceThresholdM?: number;
  },
): WalkMetrics {
  const count = Math.min(groundTruth.length, estimates.length);
  const errorsM: number[] = [];

  for (let i = 0; i < count; i++) {
    const gt = groundTruth[i];
    const est = estimates[i];
    if (gt === undefined || est === undefined) {
      continue;
    }
    const err =
      gt.levelOrdinal === est.levelOrdinal
        ? distance([gt.x, gt.y], [est.x, est.y])
        : distance([gt.x, gt.y], [est.x, est.y]) + 10;
    errorsM.push(err);
  }

  const sorted = [...errorsM].sort((a, b) => a - b);
  const medianErrorM = percentile(sorted, 0.5);
  const p90ErrorM = percentile(sorted, 0.9);
  const maxErrorM = sorted[sorted.length - 1] ?? 0;

  let convergenceStepsAfterReset: number | null = null;
  if (options?.resetIndex !== undefined) {
    const threshold = options.convergenceThresholdM ?? 1.5;
    for (let i = options.resetIndex; i < errorsM.length; i++) {
      const err = errorsM[i];
      if (err !== undefined && err <= threshold) {
        convergenceStepsAfterReset = i - options.resetIndex;
        break;
      }
    }
  }

  return {
    errorsM,
    medianErrorM,
    p90ErrorM,
    maxErrorM,
    wallCrossings: options?.wallCrossings ?? 0,
    convergenceStepsAfterReset,
  };
}
