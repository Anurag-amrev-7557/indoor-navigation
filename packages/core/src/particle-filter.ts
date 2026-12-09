import {
  GEOMETRY_EPSILON,
  distance,
  nearestPointOnPolygonBoundary,
  pointInPolygon,
  pointOnSegment,
  segmentInsidePolygon,
  sharedEdgeSegment,
} from './geometry.js';
import { SeededRandom } from './prng.js';
import type { Connector, Level, Point2D, QrAnchor, VenueMap, WalkablePolygon } from './schema.js';
import type { StepEvent } from './sensors.js';
import { MIN_SHARED_EDGE_OVERLAP_M } from './validator.js';

/**
 * Configuration options for `PositioningEngine`.
 */
export interface ParticleFilterOptions {
  /** Number of particles. Default `400`. */
  particleCount?: number;
  /** Deterministic PRNG seed. Default `1`. */
  seed?: number;
  /** Position std-dev (metres) when seeding around a QR anchor. Default `0.4`. */
  anchorPosStdM?: number;
  /** Heading std-dev (degrees) when seeding around a QR anchor. Default `8`. */
  anchorHeadingStdDeg?: number;
  /** Relative step-length noise std-dev per step. Default `0.10`. */
  stepLengthNoiseRel?: number;
  /** Heading noise std-dev (degrees) per step. Default `6`. */
  stepHeadingNoiseDeg?: number;
  /** Per-step heading-bias random walk std-dev (degrees). Default `1.5`. */
  biasRandomWalkDeg?: number;
  /** Per-step scale-factor random walk std-dev. Default `0.02`. */
  scaleRandomWalk?: number;
  /** Effective sample size ratio threshold for systematic resampling. Default `0.5`. */
  resampleThresholdRatio?: number;
  /** Spread (metres) used when recovering from total particle death. Default `2.5`. */
  recoverySpreadM?: number;
  /** Radius (metres) for modal cluster extraction in `getEstimate()`. Default `2.5`. */
  clusterRadiusM?: number;
  /** Whether to enforce floor-plan polygon constraints (`false` = pure PDR ablation). Default `true`. */
  useMapConstraint?: boolean;
}

/**
 * Current state of a single particle.
 */
export interface Particle {
  levelOrdinal: number;
  areaId: string;
  x: number;
  y: number;
  headingDeg: number;
  headingBiasRad: number;
  stepScale: number;
  weight: number;
}

/**
 * Estimated user pose and uncertainty produced by `PositioningEngine.getEstimate()`.
 *
 * `confidence` is computed as:
 * `clamp((nEff / N) * exp(-spreadM / 3.0), 0, 1)`, capped at `0.15` immediately
 * after total-particle-death recovery.
 */
export interface PositionEstimate {
  levelOrdinal: number;
  x: number;
  y: number;
  headingDeg: number;
  confidence: number;
  spreadM: number;
}

interface PortalLink {
  targetAreaId: string;
  segment: [Point2D, Point2D];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function wrapDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function wrapRad(rad: number): number {
  const twoPi = 2 * Math.PI;
  return ((rad % twoPi) + twoPi) % twoPi;
}

function shortestAngleRad(rad: number): number {
  let r = ((rad + Math.PI) % (2 * Math.PI)) - Math.PI;
  if (r <= -Math.PI) {
    r += 2 * Math.PI;
  }
  return r;
}

function segmentIntersectionParam(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
): number | null {
  const dx1 = a2[0] - a1[0];
  const dy1 = a2[1] - a1[1];
  const dx2 = b2[0] - b1[0];
  const dy2 = b2[1] - b1[1];

  const denom = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(denom) <= 1e-9) {
    return null;
  }

  const qpx = b1[0] - a1[0];
  const qpy = b1[1] - a1[1];
  const t = (qpx * dy2 - qpy * dx2) / denom;
  const u = (qpx * dy1 - qpy * dx1) / denom;

  if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
    return Math.max(0, Math.min(1, t));
  }
  return null;
}

/**
 * Floor-plan-constrained particle filter for indoor positioning.
 * Pure TypeScript, deterministic with a seeded PRNG, and zero browser dependencies.
 */
export class PositioningEngine {
  private readonly particleCount: number;
  private readonly rng: SeededRandom;
  private readonly anchorPosStdM: number;
  private readonly anchorHeadingStdDeg: number;
  private readonly stepLengthNoiseRel: number;
  private readonly stepHeadingNoiseRad: number;
  private readonly biasRandomWalkRad: number;
  private readonly scaleRandomWalk: number;
  private readonly resampleThresholdRatio: number;
  private readonly recoverySpreadM: number;
  private readonly clusterRadiusM: number;
  private readonly useMapConstraint: boolean;

  private readonly levelsByOrdinal = new Map<number, Level>();
  private readonly areasByLevel = new Map<number, Map<string, WalkablePolygon>>();
  private readonly portalsByArea = new Map<string, PortalLink[]>();
  private readonly connectorsById = new Map<string, Connector>();

  private particles: Particle[] = [];
  private lastStepHeadingRad: number | null = null;
  private lastEstimate: PositionEstimate | null = null;
  private lastRecovered = false;
  private preResampleNEffRatio = 1;
  private meanHeadingBiasRad = 0;
  private meanStepScale = 1.0;

  /**
   * Creates a `PositioningEngine` bound to a `VenueMap`.
   *
   * @param map - Validated `VenueMap`.
   * @param options - Particle filter configuration and PRNG seed.
   */
  constructor(map: VenueMap, options?: ParticleFilterOptions) {
    this.particleCount = options?.particleCount ?? 400;
    this.rng = new SeededRandom(options?.seed ?? 1);
    this.anchorPosStdM = options?.anchorPosStdM ?? 0.4;
    this.anchorHeadingStdDeg = options?.anchorHeadingStdDeg ?? 8;
    this.stepLengthNoiseRel = options?.stepLengthNoiseRel ?? 0.1;
    this.stepHeadingNoiseRad = ((options?.stepHeadingNoiseDeg ?? 6) * Math.PI) / 180;
    this.biasRandomWalkRad = ((options?.biasRandomWalkDeg ?? 1.5) * Math.PI) / 180;
    this.scaleRandomWalk = options?.scaleRandomWalk ?? 0.02;
    this.resampleThresholdRatio = options?.resampleThresholdRatio ?? 0.5;
    this.recoverySpreadM = options?.recoverySpreadM ?? 2.5;
    this.clusterRadiusM = options?.clusterRadiusM ?? 2.5;
    this.useMapConstraint = options?.useMapConstraint ?? true;

    for (const conn of map.connectors) {
      this.connectorsById.set(conn.id, conn);
    }

    for (const level of map.levels) {
      this.levelsByOrdinal.set(level.ordinal, level);
      const areaMap = new Map<string, WalkablePolygon>();
      for (const area of level.walkableAreas) {
        areaMap.set(area.id, area);
        this.portalsByArea.set(area.id, []);
      }
      this.areasByLevel.set(level.ordinal, areaMap);

      const addPortal = (aId: string, bId: string, seg: [Point2D, Point2D]): void => {
        const minX = Math.min(seg[0][0], seg[1][0]);
        const maxX = Math.max(seg[0][0], seg[1][0]);
        const minY = Math.min(seg[0][1], seg[1][1]);
        const maxY = Math.max(seg[0][1], seg[1][1]);
        this.portalsByArea
          .get(aId)
          ?.push({ targetAreaId: bId, segment: seg, minX, maxX, minY, maxY });
        this.portalsByArea
          .get(bId)
          ?.push({ targetAreaId: aId, segment: seg, minX, maxX, minY, maxY });
      };

      for (const opening of level.openings) {
        if (opening.connects[1] !== undefined) {
          addPortal(opening.connects[0], opening.connects[1], opening.line);
        }
      }

      for (let i = 0; i < level.walkableAreas.length; i++) {
        const areaA = level.walkableAreas[i];
        if (areaA === undefined) {
          continue;
        }
        for (let j = i + 1; j < level.walkableAreas.length; j++) {
          const areaB = level.walkableAreas[j];
          if (areaB === undefined) {
            continue;
          }
          const seg = sharedEdgeSegment(areaA.outer, areaB.outer, MIN_SHARED_EDGE_OVERLAP_M);
          if (seg !== null) {
            addPortal(areaA.id, areaB.id, seg);
          }
        }
      }
    }
  }

  /**
   * Initializes all particles around a scanned QR anchor using reject-sampling
   * so every particle starts inside a walkable area.
   *
   * @param anchor - Scanned `QrAnchor`.
   */
  initFromAnchor(anchor: QrAnchor): void {
    this.particles = this.seedAround(
      anchor.levelOrdinal,
      anchor.position,
      this.anchorPosStdM,
      anchor.headingDeg,
      this.anchorHeadingStdDeg,
      this.meanHeadingBiasRad,
    );
    this.lastRecovered = false;
    this.preResampleNEffRatio = 1;
    this.lastEstimate = this.computeEstimate();
  }

  /**
   * Updates particle states from a `StepEvent`, applying map constraints,
   * systematic resampling, and recovery on total particle death.
   *
   * @param step - Detected or simulated `StepEvent`.
   */
  onStep(step: StepEvent): void {
    if (this.particles.length === 0) {
      return;
    }

    this.lastStepHeadingRad = step.headingRad;
    this.lastRecovered = false;
    let totalWeight = 0;

    for (const p of this.particles) {
      p.stepScale = Math.max(
        0.7,
        Math.min(1.3, p.stepScale + this.rng.nextGaussian(0, this.scaleRandomWalk)),
      );
      p.headingBiasRad = shortestAngleRad(
        p.headingBiasRad + this.rng.nextGaussian(0, this.biasRandomWalkRad),
      );

      const d = Math.max(
        0.05,
        step.stepLengthM * p.stepScale * (1 + this.rng.nextGaussian(0, this.stepLengthNoiseRel)),
      );
      const theta = wrapRad(
        step.headingRad + p.headingBiasRad + this.rng.nextGaussian(0, this.stepHeadingNoiseRad),
      );

      const nx = p.x + d * Math.sin(theta);
      const ny = p.y + d * Math.cos(theta);
      p.headingDeg = (theta * 180) / Math.PI;

      if (!this.useMapConstraint) {
        p.x = nx;
        p.y = ny;
        totalWeight += p.weight;
        continue;
      }

      const nextAreaId = this.resolveCrossPolygonMove(
        [p.x, p.y],
        [nx, ny],
        p.levelOrdinal,
        p.areaId,
        0,
      );

      if (nextAreaId === null) {
        p.weight = 0;
      } else {
        p.x = nx;
        p.y = ny;
        p.areaId = nextAreaId;
        totalWeight += p.weight;
      }
    }

    if (totalWeight <= 0) {
      // Total particle death: recover around last estimate with larger spread
      const fallback = this.lastEstimate;
      if (fallback !== null) {
        this.particles = this.seedAround(
          fallback.levelOrdinal,
          [fallback.x, fallback.y],
          this.recoverySpreadM,
          fallback.headingDeg,
          25,
          this.meanHeadingBiasRad,
        );
        this.lastRecovered = true;
      }
      this.lastEstimate = this.computeEstimate();
      return;
    }

    // Normalize weights and compute effective sample size + learned mean stepScale
    let sumSq = 0;
    let nextMeanScale = 0;
    for (const p of this.particles) {
      p.weight /= totalWeight;
      sumSq += p.weight * p.weight;
      nextMeanScale += p.weight * p.stepScale;
    }
    if (nextMeanScale >= 0.7 && nextMeanScale <= 1.3) {
      this.meanStepScale = Math.max(0.8, Math.min(1.2, nextMeanScale));
    }

    const nEff = sumSq > 0 ? 1 / sumSq : 0;
    this.preResampleNEffRatio = this.particles.length > 0 ? nEff / this.particles.length : 1;
    if (nEff < this.resampleThresholdRatio * this.particles.length) {
      this.systematicResample();
    }

    this.lastEstimate = this.computeEstimate();
  }

  /**
   * Hard-resets particles around a newly scanned QR anchor and updates the
   * estimated heading bias when a prior step heading is available.
   *
   * @param anchor - Scanned `QrAnchor`.
   */
  onAnchorScan(anchor: QrAnchor): void {
    if (this.lastStepHeadingRad !== null) {
      const anchorRad = (anchor.headingDeg * Math.PI) / 180;
      this.meanHeadingBiasRad = shortestAngleRad(anchorRad - this.lastStepHeadingRad);
    }
    this.initFromAnchor(anchor);
  }

  /**
   * Transitions particles to a connector's landing on `toLevelOrdinal`
   * (reject-sampled inside walkable areas on the target level).
   *
   * @param connectorId - Connector ID being traversed.
   * @param toLevelOrdinal - Target level ordinal.
   */
  onConnectorTransition(connectorId: string, toLevelOrdinal: number): void {
    const conn = this.connectorsById.get(connectorId);
    const targetNode = conn?.nodes.find((n) => n.levelOrdinal === toLevelOrdinal);
    if (targetNode === undefined) {
      return;
    }
    const heading = this.lastEstimate?.headingDeg ?? 0;
    this.particles = this.seedAround(
      toLevelOrdinal,
      targetNode.position,
      this.anchorPosStdM,
      heading,
      this.anchorHeadingStdDeg,
      this.meanHeadingBiasRad,
    );
    this.lastRecovered = false;
    this.preResampleNEffRatio = 1;
    this.lastEstimate = this.computeEstimate();
  }

  /**
   * Returns the current position, heading, confidence, and spread estimate.
   *
   * @returns Current `PositionEstimate` (or `null` if not initialized).
   */
  getEstimate(): PositionEstimate | null {
    return this.lastEstimate;
  }

  /**
   * Returns the current mean heading bias in degrees.
   */
  getMeanHeadingBiasDeg(): number {
    return (this.meanHeadingBiasRad * 180) / Math.PI;
  }

  /**
   * Returns a read-only snapshot of the current particles (useful for debugging/metrics).
   */
  getParticles(): readonly Particle[] {
    return this.particles;
  }

  private findAreaForPoint(
    levelOrdinal: number,
    pt: Point2D,
    preferredAreaId?: string,
  ): string | null {
    const areaMap = this.areasByLevel.get(levelOrdinal);
    if (areaMap === undefined) {
      return null;
    }
    if (preferredAreaId !== undefined) {
      const pref = areaMap.get(preferredAreaId);
      if (pref !== undefined && pointInPolygon(pt, pref.outer, pref.holes, GEOMETRY_EPSILON)) {
        return pref.id;
      }
    }
    for (const area of areaMap.values()) {
      if (pointInPolygon(pt, area.outer, area.holes, GEOMETRY_EPSILON)) {
        return area.id;
      }
    }
    return null;
  }

  private seedAround(
    levelOrdinal: number,
    center: Point2D,
    posStdM: number,
    headingDeg: number,
    headingStdDeg: number,
    biasRad: number,
  ): Particle[] {
    const areaMap = this.areasByLevel.get(levelOrdinal);
    let fallbackAreaId = '';
    let fallbackPos = center;

    if (areaMap !== undefined) {
      const directId = this.findAreaForPoint(levelOrdinal, center);
      if (directId !== null) {
        fallbackAreaId = directId;
      } else {
        let bestDist = Infinity;
        for (const area of areaMap.values()) {
          const nearest = nearestPointOnPolygonBoundary(center, area.outer, area.holes);
          if (nearest.distanceM < bestDist) {
            bestDist = nearest.distanceM;
            fallbackPos = nearest.point;
            fallbackAreaId = area.id;
          }
        }
      }
    }

    const uniformWeight = 1 / this.particleCount;
    const seeded: Particle[] = [];

    for (let i = 0; i < this.particleCount; i++) {
      let chosenPos = fallbackPos;
      let chosenAreaId = fallbackAreaId;

      if (this.useMapConstraint) {
        for (let attempt = 0; attempt < 24; attempt++) {
          const cx = center[0] + this.rng.nextGaussian(0, posStdM);
          const cy = center[1] + this.rng.nextGaussian(0, posStdM);
          const areaId = this.findAreaForPoint(levelOrdinal, [cx, cy], fallbackAreaId);
          if (areaId !== null) {
            chosenPos = [cx, cy];
            chosenAreaId = areaId;
            break;
          }
        }
      } else {
        chosenPos = [
          center[0] + this.rng.nextGaussian(0, posStdM),
          center[1] + this.rng.nextGaussian(0, posStdM),
        ];
      }

      seeded.push({
        levelOrdinal,
        areaId: chosenAreaId,
        x: chosenPos[0],
        y: chosenPos[1],
        headingDeg: wrapDeg(headingDeg + this.rng.nextGaussian(0, headingStdDeg)),
        headingBiasRad: shortestAngleRad(
          biasRad + this.rng.nextGaussian(0, this.biasRandomWalkRad),
        ),
        stepScale: Math.max(
          0.8,
          Math.min(1.2, this.meanStepScale + this.rng.nextGaussian(0, 0.05)),
        ),
        weight: uniformWeight,
      });
    }

    return seeded;
  }

  private resolveCrossPolygonMove(
    from: Point2D,
    to: Point2D,
    levelOrdinal: number,
    currentAreaId: string,
    depth: number,
  ): string | null {
    if (depth > 4) {
      return null;
    }
    const area = this.areasByLevel.get(levelOrdinal)?.get(currentAreaId);
    if (area === undefined) {
      return null;
    }

    if (segmentInsidePolygon(from, to, area.outer, area.holes, GEOMETRY_EPSILON)) {
      return currentAreaId;
    }

    const portals = this.portalsByArea.get(currentAreaId) ?? [];
    const segMinX = Math.min(from[0], to[0]) - GEOMETRY_EPSILON;
    const segMaxX = Math.max(from[0], to[0]) + GEOMETRY_EPSILON;
    const segMinY = Math.min(from[1], to[1]) - GEOMETRY_EPSILON;
    const segMaxY = Math.max(from[1], to[1]) + GEOMETRY_EPSILON;

    let bestHit: { t: number; point: Point2D; targetAreaId: string } | null = null;

    for (const portal of portals) {
      if (
        portal.maxX < segMinX ||
        portal.minX > segMaxX ||
        portal.maxY < segMinY ||
        portal.minY > segMaxY
      ) {
        continue;
      }

      if (pointOnSegment(from, portal.segment[0], portal.segment[1], GEOMETRY_EPSILON)) {
        const targetArea = this.areasByLevel.get(levelOrdinal)?.get(portal.targetAreaId);
        if (
          targetArea !== undefined &&
          segmentInsidePolygon(from, to, targetArea.outer, targetArea.holes, GEOMETRY_EPSILON)
        ) {
          return portal.targetAreaId;
        }
      }

      const t = segmentIntersectionParam(from, to, portal.segment[0], portal.segment[1]);
      if (t !== null && t > GEOMETRY_EPSILON) {
        if (bestHit === null || t < bestHit.t) {
          bestHit = {
            t,
            point: [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])],
            targetAreaId: portal.targetAreaId,
          };
        }
      }
    }

    if (bestHit === null) {
      return null;
    }

    if (!segmentInsidePolygon(from, bestHit.point, area.outer, area.holes, GEOMETRY_EPSILON)) {
      return null;
    }

    return this.resolveCrossPolygonMove(
      bestHit.point,
      to,
      levelOrdinal,
      bestHit.targetAreaId,
      depth + 1,
    );
  }

  private systematicResample(): void {
    const n = this.particles.length;
    if (n === 0) {
      return;
    }
    const step = 1 / n;
    const start = this.rng.next() * step;
    const resampled: Particle[] = [];
    let cumWeight = this.particles[0]?.weight ?? 0;
    let i = 0;

    for (let m = 0; m < n; m++) {
      const target = start + m * step;
      while (target > cumWeight && i < n - 1) {
        i++;
        cumWeight += this.particles[i]?.weight ?? 0;
      }
      const src = this.particles[i];
      if (src !== undefined) {
        resampled.push({ ...src, weight: step });
      }
    }

    this.particles = resampled;
  }

  private computeEstimate(): PositionEstimate {
    const first = this.particles[0];
    if (first === undefined) {
      return { levelOrdinal: 0, x: 0, y: 0, headingDeg: 0, confidence: 0, spreadM: 0 };
    }

    // Find true densest-cluster mode using fast squared-distance check over up to 16 candidates
    let bestParticle = first;
    let bestDensity = -1;
    let sumSq = 0;
    for (const p of this.particles) {
      sumSq += p.weight * p.weight;
    }

    const n = this.particles.length;
    const stride = Math.max(1, Math.floor(n / 16));
    const rSq = this.clusterRadiusM * this.clusterRadiusM;
    for (let i = 0; i < n; i += stride) {
      const cand = this.particles[i];
      if (cand === undefined) {
        continue;
      }
      let density = 0;
      for (const p of this.particles) {
        if (p.levelOrdinal === cand.levelOrdinal) {
          const dx = p.x - cand.x;
          const dy = p.y - cand.y;
          if (dx * dx + dy * dy <= rSq) {
            density += p.weight;
          }
        }
      }
      if (density > bestDensity) {
        bestDensity = density;
        bestParticle = cand;
      }
    }

    // Densest cluster around bestParticle
    let clusterW = 0;
    let cx = 0;
    let cy = 0;
    let sinSum = 0;
    let cosSum = 0;

    for (const p of this.particles) {
      if (
        p.levelOrdinal === bestParticle.levelOrdinal &&
        distance([p.x, p.y], [bestParticle.x, bestParticle.y]) <= this.clusterRadiusM
      ) {
        clusterW += p.weight;
        cx += p.weight * p.x;
        cy += p.weight * p.y;
        const rad = (p.headingDeg * Math.PI) / 180;
        sinSum += p.weight * Math.sin(rad);
        cosSum += p.weight * Math.cos(rad);
      }
    }

    const useCluster = clusterW > 0.25;
    let mx = 0;
    let my = 0;
    let mSin = 0;
    let mCos = 0;
    let totalW = 0;

    if (useCluster) {
      mx = cx / clusterW;
      my = cy / clusterW;
      mSin = sinSum / clusterW;
      mCos = cosSum / clusterW;
    } else {
      for (const p of this.particles) {
        totalW += p.weight;
        mx += p.weight * p.x;
        my += p.weight * p.y;
        const rad = (p.headingDeg * Math.PI) / 180;
        mSin += p.weight * Math.sin(rad);
        mCos += p.weight * Math.cos(rad);
      }
      if (totalW > 0) {
        mx /= totalW;
        my /= totalW;
      }
    }

    let varSum = 0;
    let allW = 0;
    for (const p of this.particles) {
      const dx = p.x - mx;
      const dy = p.y - my;
      varSum += p.weight * (dx * dx + dy * dy);
      allW += p.weight;
    }
    const spreadM = allW > 0 ? Math.sqrt(varSum / allW) : 0;
    const nEff = sumSq > 0 ? 1 / sumSq : 0;
    const effectiveRatio = Math.min(nEff / this.particles.length, this.preResampleNEffRatio);
    const rawConf = effectiveRatio * Math.exp(-spreadM / 3.0);
    const confidence = this.lastRecovered
      ? Math.min(0.15, Math.max(0, rawConf))
      : Math.min(1, Math.max(0, rawConf));

    // Project estimate onto nearest walkable area if weighted mean cuts an L-corner
    if (
      this.useMapConstraint &&
      this.findAreaForPoint(bestParticle.levelOrdinal, [mx, my]) === null
    ) {
      const areaMap = this.areasByLevel.get(bestParticle.levelOrdinal);
      if (areaMap !== undefined) {
        let bestDist = Infinity;
        for (const area of areaMap.values()) {
          const nearest = nearestPointOnPolygonBoundary([mx, my], area.outer, area.holes);
          if (nearest.distanceM < bestDist) {
            bestDist = nearest.distanceM;
            mx = nearest.point[0];
            my = nearest.point[1];
          }
        }
      }
    }

    const headingDeg = wrapDeg((Math.atan2(mSin, mCos) * 180) / Math.PI);

    return {
      levelOrdinal: bestParticle.levelOrdinal,
      x: mx,
      y: my,
      headingDeg,
      confidence,
      spreadM,
    };
  }
}
