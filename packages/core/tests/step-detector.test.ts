import { describe, expect, it } from 'vitest';
import { SeededRandom, StepDetector } from '../src/index.js';

describe('StepDetector', () => {
  it('counts synthetic sinusoidal steps at 1.8 Hz within 5% and ignores noise bursts', () => {
    const detector = new StepDetector();
    const rng = new SeededRandom(7);
    const sampleRateHz = 50;
    const durationSec = 20;
    const stepFreqHz = 1.8;
    const expectedSteps = Math.round(durationSec * stepFreqHz); // 36 steps

    let detected = 0;
    for (let i = 0; i < durationSec * sampleRateHz; i++) {
      // Jittered timestamps
      const t = i / sampleRateHz + rng.nextGaussian(0, 0.002);
      const az = -9.81 - 2.6 * Math.sin(2 * Math.PI * stepFreqHz * t);
      const res = detector.update([0, 0, az], t);
      if (res !== null) {
        detected++;
        expect(res.stepLengthM).toBeGreaterThan(0.3);
        expect(res.stepLengthM).toBeLessThan(1.2);
      }
    }

    expect(Math.abs(detected - expectedSteps) / expectedSteps).toBeLessThanOrEqual(0.05);

    // High-frequency noise burst (too fast / short interval) should not produce many false steps
    const burstDetector = new StepDetector();
    let burstSteps = 0;
    for (let i = 0; i < 100; i++) {
      const t = i * 0.01; // 100 Hz for 1 second
      const spike = i === 10 ? -15 : -9.81 + rng.nextGaussian(0, 0.25);
      if (burstDetector.update([0, 0, spike], t) !== null) {
        burstSteps++;
      }
    }
    expect(burstSteps).toBeLessThanOrEqual(1);
  });
});
