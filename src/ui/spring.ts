export interface SpringState {
  value: number;
  velocity: number;
}

export interface SpringConfig {
  stiffness: number;
  damping: number;
}

/** Critically damped so a pane eases into place without bouncing past the pointer. */
export const DIVIDER_SPRING: SpringConfig = { stiffness: 520, damping: 46 };

/** A little quicker than the pane, still without overshoot. */
export const SLIDER_SPRING: SpringConfig = { stiffness: 680, damping: 52 };

export function prefersReducedMotion(media: { matches: boolean } | null = defaultReducedMotionMedia()): boolean {
  return Boolean(media?.matches);
}

function defaultReducedMotionMedia(): { matches: boolean } | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia('(prefers-reduced-motion: reduce)');
}

/**
 * Semi-implicit Euler step of a damped spring toward `target`.
 * `dtSeconds` is clamped so a stalled frame cannot fling the value.
 */
export function stepSpring(state: SpringState, target: number, dtSeconds: number, config: SpringConfig): SpringState {
  const dt = Math.min(Math.max(dtSeconds, 0), 0.032);
  if (dt === 0) return state;
  const acceleration = -config.stiffness * (state.value - target) - config.damping * state.velocity;
  const velocity = state.velocity + acceleration * dt;
  return { value: state.value + velocity * dt, velocity };
}

export function springSettled(state: SpringState, target: number, epsilon = 0.35): boolean {
  return Math.abs(state.value - target) <= epsilon && Math.abs(state.velocity) <= epsilon;
}

export interface SpringDriver {
  setTarget(target: number): void;
  jump(value: number): void;
  cancel(): void;
}

export function createSpringDriver(options: {
  initial: number;
  config: SpringConfig;
  reducedMotion: boolean;
  onValue(value: number, settled: boolean): void;
  isActive?(): boolean;
}): SpringDriver {
  let spring: SpringState = { value: options.initial, velocity: 0 };
  let target = options.initial;
  let frame = 0;
  let last = 0;

  const stop = (): void => {
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = 0;
  };

  const emit = (value: number, settled: boolean): void => {
    options.onValue(value, settled);
  };

  const tick = (now: number): void => {
    if (options.isActive && !options.isActive()) {
      frame = 0;
      return;
    }
    const dt = last === 0 ? 1 / 60 : (now - last) / 1000;
    last = now;
    spring = stepSpring(spring, target, dt, options.config);
    if (springSettled(spring, target)) {
      spring = { value: target, velocity: 0 };
      frame = 0;
      emit(target, true);
      return;
    }
    emit(spring.value, false);
    frame = requestAnimationFrame(tick);
  };

  return {
    setTarget(next: number): void {
      target = next;
      if (options.reducedMotion) {
        stop();
        spring = { value: next, velocity: 0 };
        emit(next, true);
        return;
      }
      if (frame) return;
      last = 0;
      frame = requestAnimationFrame(tick);
    },
    jump(value: number): void {
      stop();
      target = value;
      spring = { value, velocity: 0 };
      emit(value, true);
    },
    cancel(): void {
      stop();
    },
  };
}
