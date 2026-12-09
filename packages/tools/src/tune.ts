import type { VenueMap } from '@indoor-nav/core';
import { evaluateLog } from './evaluator.js';
import type { FieldRunInput } from './field-report.js';

/**
 * Tunable positioning parameter set.
 */
export interface TunableParams {
  compassGain: number;
  stepHeadingNoiseDeg: number;
  stepLengthNoiseRel: number;
  biasRandomWalkDeg: number;
  anchorHeadingStdDeg: number;
}

/**
 * Library default parameter set (never mutated by tuning).
 */
export const DEFAULT_TUNABLE_PARAMS: TunableParams = {
  compassGain: 0.02,
  stepHeadingNoiseDeg: 6,
  stepLengthNoiseRel: 0.1,
  biasRandomWalkDeg: 1.5,
  anchorHeadingStdDeg: 8,
};

/**
 * Evaluated candidate result across cross-validation folds and 5 seeds.
 */
export interface TuneCandidateResult {
  params: TunableParams;
  meanCvMedianErrorM: number;
  foldWinsVsDefault: number;
  totalFolds: number;
  relativeImprovementPct: number;
}

/**
 * Output written to `tuned-params.json`.
 */
export interface TuneResult {
  cvStrategy: 'leave-one-out' | '5-fold';
  seeds: readonly number[];
  runCount: number;
  defaultParams: TunableParams;
  defaultCvMedianErrorM: number;
  bestCandidate: TuneCandidateResult;
  recommended: boolean;
  recommendationMessage: string;
  candidates: TuneCandidateResult[];
}

const EVAL_SEEDS = [1, 2, 3, 4, 5] as const;

function buildGrid(fullGrid: boolean): TunableParams[] {
  const compassGains = [0.01, 0.02, 0.05];
  const headingNoises = [4, 6, 9];
  const stepNoises = fullGrid ? [0.06, 0.1] : [DEFAULT_TUNABLE_PARAMS.stepLengthNoiseRel];
  const biasWalks = fullGrid ? [1.0, 1.5] : [DEFAULT_TUNABLE_PARAMS.biasRandomWalkDeg];
  const anchorStds = fullGrid ? [8, 15] : [DEFAULT_TUNABLE_PARAMS.anchorHeadingStdDeg];

  const grid: TunableParams[] = [];
  for (const compassGain of compassGains) {
    for (const stepHeadingNoiseDeg of headingNoises) {
      for (const stepLengthNoiseRel of stepNoises) {
        for (const biasRandomWalkDeg of biasWalks) {
          for (const anchorHeadingStdDeg of anchorStds) {
            grid.push({
              compassGain,
              stepHeadingNoiseDeg,
              stepLengthNoiseRel,
              biasRandomWalkDeg,
              anchorHeadingStdDeg,
            });
          }
        }
      }
    }
  }
  return grid;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
}

function buildFolds(n: number): { strategy: 'leave-one-out' | '5-fold'; folds: number[][] } {
  if (n <= 10) {
    return {
      strategy: 'leave-one-out',
      folds: Array.from({ length: n }, (_, i) => [i]),
    };
  }
  const k = 5;
  const folds: number[][] = Array.from({ length: k }, () => []);
  for (let i = 0; i < n; i++) {
    folds[i % k]?.push(i);
  }
  return { strategy: '5-fold', folds };
}

function evaluateParamsOnRun(ndjson: string, map: VenueMap, params: TunableParams): number {
  const seedMedians: number[] = [];
  for (const seed of EVAL_SEEDS) {
    const rep = evaluateLog(ndjson, map, {
      seed,
      headingEstimator: { compassGain: params.compassGain },
      particleFilter: {
        stepHeadingNoiseDeg: params.stepHeadingNoiseDeg,
        stepLengthNoiseRel: params.stepLengthNoiseRel,
        biasRandomWalkDeg: params.biasRandomWalkDeg,
        anchorHeadingStdDeg: params.anchorHeadingStdDeg,
      },
    });
    seedMedians.push(rep.pdrPlusMapPlusQr.medianErrorM);
  }
  return seedMedians.reduce((a, b) => a + b, 0) / seedMedians.length;
}

/**
 * Grid-searches positioning parameters using LOO-CV (`n <= 10`) or 5-fold CV (`n > 10`),
 * averaged over 5 seeds per run. Only recommends a parameter set if it beats defaults
 * by `>= 10%` median checkpoint error AND wins in a majority of folds.
 */
export function tuneParameters(
  inputs: readonly FieldRunInput[],
  map: VenueMap,
  options?: { fullGrid?: boolean },
): TuneResult {
  const sortedInputs = [...inputs].sort((a, b) => a.fileName.localeCompare(b.fileName));
  const { strategy, folds } = buildFolds(sortedInputs.length);
  const grid = buildGrid(options?.fullGrid ?? false);

  const defaultRunScores = sortedInputs.map((r) =>
    evaluateParamsOnRun(r.ndjson, map, DEFAULT_TUNABLE_PARAMS),
  );
  const defaultFoldScores = folds.map((fold) =>
    median(fold.map((idx) => defaultRunScores[idx] ?? 0)),
  );
  const defaultCvMedianErrorM =
    defaultFoldScores.reduce((a, b) => a + b, 0) / Math.max(1, defaultFoldScores.length);

  const candidates: TuneCandidateResult[] = [];

  for (const params of grid) {
    const runScores = sortedInputs.map((r) => evaluateParamsOnRun(r.ndjson, map, params));
    const foldScores = folds.map((fold) => median(fold.map((idx) => runScores[idx] ?? 0)));
    const meanCvMedianErrorM =
      foldScores.reduce((a, b) => a + b, 0) / Math.max(1, foldScores.length);

    let foldWins = 0;
    for (let f = 0; f < folds.length; f++) {
      if ((foldScores[f] ?? Infinity) < (defaultFoldScores[f] ?? 0)) {
        foldWins++;
      }
    }

    const relativeImprovementPct =
      defaultCvMedianErrorM > 0
        ? ((defaultCvMedianErrorM - meanCvMedianErrorM) / defaultCvMedianErrorM) * 100
        : 0;

    candidates.push({
      params,
      meanCvMedianErrorM,
      foldWinsVsDefault: foldWins,
      totalFolds: folds.length,
      relativeImprovementPct,
    });
  }

  candidates.sort((a, b) => a.meanCvMedianErrorM - b.meanCvMedianErrorM);
  const bestCandidate = candidates[0] ?? {
    params: DEFAULT_TUNABLE_PARAMS,
    meanCvMedianErrorM: defaultCvMedianErrorM,
    foldWinsVsDefault: 0,
    totalFolds: folds.length,
    relativeImprovementPct: 0,
  };

  const recommended =
    bestCandidate.relativeImprovementPct >= 10 &&
    bestCandidate.foldWinsVsDefault > bestCandidate.totalFolds / 2;

  const recommendationMessage = recommended
    ? `Recommended update: ${bestCandidate.relativeImprovementPct.toFixed(1)}% improvement (${String(bestCandidate.foldWinsVsDefault)}/${String(bestCandidate.totalFolds)} folds won).`
    : 'no reliable improvement';

  return {
    cvStrategy: strategy,
    seeds: EVAL_SEEDS,
    runCount: sortedInputs.length,
    defaultParams: DEFAULT_TUNABLE_PARAMS,
    defaultCvMedianErrorM,
    bestCandidate,
    recommended,
    recommendationMessage,
    candidates,
  };
}
