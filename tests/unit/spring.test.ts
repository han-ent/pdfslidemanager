import { describe, expect, it } from 'vitest';
import { DIVIDER_SPRING, SLIDER_SPRING, prefersReducedMotion, springSettled, stepSpring, type SpringConfig, type SpringState } from '../../src/ui/spring';

function settle(config: SpringConfig, target: number): { end: SpringState; max: number; min: number } {
  let state: SpringState = { value: 0, velocity: 0 };
  let max = 0;
  let min = 0;
  for (let step = 0; step < 180; step += 1) {
    state = stepSpring(state, target, 1 / 60, config);
    max = Math.max(max, state.value);
    min = Math.min(min, state.value);
  }
  return { end: state, max, min };
}

describe('spring motion', () => {
  it('eases toward a target without overshooting', () => {
    for (const config of [DIVIDER_SPRING, SLIDER_SPRING]) {
      const { end, max, min } = settle(config, 100);
      expect(min).toBeGreaterThanOrEqual(-0.01);
      expect(max).toBeLessThanOrEqual(100.5);
      expect(end.value).toBeGreaterThan(99);
      expect(springSettled(end, 100)).toBe(true);
    }
  });

  it('holds still when time does not advance', () => {
    const state = { value: 12, velocity: 3 };
    expect(stepSpring(state, 40, 0, DIVIDER_SPRING)).toEqual(state);
  });

  it('reads the reduced-motion preference from the provided media query', () => {
    expect(prefersReducedMotion({ matches: true })).toBe(true);
    expect(prefersReducedMotion({ matches: false })).toBe(false);
    expect(prefersReducedMotion(null)).toBe(false);
  });
});
