/**
 * Deterministic seeded pseudo-random number generator (Mulberry32) with Gaussian sampling.
 * Zero external dependencies.
 */
export class SeededRandom {
  private state: number;

  /**
   * Creates a new `SeededRandom` instance from a 32-bit integer seed.
   *
   * @param seed - Integer seed for reproducible random sequences.
   */
  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /**
   * Returns a uniform pseudo-random number in `[0, 1)`.
   *
   * @returns Uniform random number in `[0, 1)`.
   */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Returns a uniform pseudo-random number in `[min, max)`.
   *
   * @param min - Lower bound (inclusive).
   * @param max - Upper bound (exclusive).
   * @returns Uniform random number in `[min, max)`.
   */
  nextRange(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /**
   * Returns `true` with probability `p`.
   *
   * @param p - Probability in `[0, 1]`.
   * @returns Boolean sample.
   */
  nextBool(p: number): boolean {
    return this.next() < p;
  }

  /**
   * Samples from a normal distribution `N(mean, stdDev^2)` using Box-Muller transform.
   *
   * @param mean - Distribution mean.
   * @param stdDev - Standard deviation (`>= 0`).
   * @returns Gaussian random sample.
   */
  nextGaussian(mean = 0, stdDev = 1): number {
    if (stdDev <= 0) {
      return mean;
    }
    const u1 = Math.max(1e-12, this.next());
    const u2 = this.next();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z0 * stdDev;
  }
}
