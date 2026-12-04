import { createSpringDriver, DIVIDER_SPRING, prefersReducedMotion, type SpringDriver } from './spring';

export const PANE_KEYBOARD_STEP = 24;
export const PANE_KEYBOARD_LARGE_STEP = 72;
export const DEFAULT_INSPECTOR_WIDTH = 340;
export const INSPECTOR_MIN_WIDTH = 260;
export const INSPECTOR_MAX_WIDTH = 480;

export type PaneAxis = 'column' | 'row';

export interface PaneBounds {
  min: number;
  max: number;
}

export function clampRange(value: number, min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

/** Column: dragging left grows the inspector. Row: dragging down grows the preview. */
export function nextPaneValueFromPointer(args: {
  axis: PaneAxis;
  startValue: number;
  startClient: number;
  client: number;
  min: number;
  max: number;
}): number {
  const delta = args.axis === 'column' ? args.startClient - args.client : args.client - args.startClient;
  return clampRange(args.startValue + delta, args.min, args.max);
}

export const ROW_PREVIEW_MIN_HEIGHT = 180;
export const ROW_PREVIEW_SHORT_MIN_HEIGHT = 96;

/**
 * Vertical range of preview heights the bitmap can actually show.
 * The max is the page's width-fitted height (also capped to the viewport), so the
 * handle does not keep moving after the page has stopped growing.
 */
export function rowPreviewBounds(viewportHeight: number, naturalHeight: number): PaneBounds {
  const viewportMax = Math.max(280, Math.min(640, Math.max(0, viewportHeight) - 280));
  if (!(naturalHeight > 0)) return { min: ROW_PREVIEW_MIN_HEIGHT, max: Math.max(ROW_PREVIEW_MIN_HEIGHT, viewportMax) };
  const max = Math.min(viewportMax, Math.max(1, Math.round(naturalHeight)));
  let min = Math.min(ROW_PREVIEW_MIN_HEIGHT, max);
  if (max - min < PANE_KEYBOARD_STEP && max > ROW_PREVIEW_SHORT_MIN_HEIGHT) {
    min = Math.max(ROW_PREVIEW_SHORT_MIN_HEIGHT, max - PANE_KEYBOARD_STEP * 2);
  }
  return { min, max };
}

export function nextPaneValueFromKey(
  current: number,
  axis: PaneAxis,
  key: string,
  shift: boolean,
  bounds: PaneBounds,
): number | null {
  if (key === 'Home') return axis === 'column' ? bounds.max : bounds.min;
  if (key === 'End') return axis === 'column' ? bounds.min : bounds.max;
  const large = shift || key === 'PageUp' || key === 'PageDown';
  const step = large ? PANE_KEYBOARD_LARGE_STEP : PANE_KEYBOARD_STEP;
  const grow = axis === 'column'
    ? key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp'
    : key === 'ArrowDown' || key === 'ArrowRight' || key === 'PageDown';
  const shrink = axis === 'column'
    ? key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown'
    : key === 'ArrowUp' || key === 'ArrowLeft' || key === 'PageUp';
  if (!grow && !shrink) return null;
  return clampRange(current + (grow ? step : -step), bounds.min, bounds.max);
}

export interface PaneDividerOptions {
  getAxis(): PaneAxis;
  getValue(): number;
  getBounds(): PaneBounds;
  onChange(value: number): void;
  label: string;
  valueText(value: number): string;
  reducedMotion?: boolean;
}

export interface PaneDividerHandle {
  element: HTMLElement;
  sync(): void;
  destroy(): void;
}

export function createPaneDivider(options: PaneDividerOptions): PaneDividerHandle {
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion();
  const host = document.createElement('div');
  host.className = 'pane-divider';
  host.tabIndex = 0;
  host.setAttribute('role', 'separator');
  host.setAttribute('data-testid', 'pane-divider');
  host.setAttribute('aria-label', options.label);
  const grip = document.createElement('span');
  grip.className = 'pane-divider-grip';
  grip.setAttribute('aria-hidden', 'true');
  host.append(grip);

  let driver: SpringDriver | null = null;
  let pointer: { axis: PaneAxis; startValue: number; startClient: number } | null = null;
  let notifyNext = true;
  let lastNotified = Number.NaN;
  // Held keys repeat before the spring reaches the previous target. Step from this
  // command so each repeat moves one full step, the same as a separate press.
  let commanded = Number.NaN;

  const write = (value: number, notify: boolean): void => {
    const bounds = options.getBounds();
    const next = clampRange(value, bounds.min, bounds.max);
    const rounded = Math.round(next);
    const axis = options.getAxis();
    host.classList.toggle('is-column', axis === 'column');
    host.classList.toggle('is-row', axis === 'row');
    host.setAttribute('aria-orientation', axis === 'column' ? 'vertical' : 'horizontal');
    host.setAttribute('aria-valuemin', String(Math.round(bounds.min)));
    host.setAttribute('aria-valuemax', String(Math.round(bounds.max)));
    host.setAttribute('aria-valuenow', String(rounded));
    host.setAttribute('aria-valuetext', options.valueText(rounded));
    if (notify && rounded !== lastNotified) {
      lastNotified = rounded;
      options.onChange(rounded);
    }
  };

  driver = createSpringDriver({
    initial: options.getValue(),
    config: DIVIDER_SPRING,
    reducedMotion,
    isActive: () => host.isConnected,
    onValue: (value, settled) => {
      write(value, notifyNext);
      if (!pointer && settled) host.classList.remove('is-active');
    },
  });

  const initialValue = options.getValue();
  const initialBounds = options.getBounds();
  const initialClamped = clampRange(initialValue, initialBounds.min, initialBounds.max);
  commanded = initialClamped;
  notifyNext = Math.abs(initialClamped - initialValue) >= 1;
  driver.jump(initialClamped);
  notifyNext = true;

  const releasePointer = (): void => {
    pointer = null;
    host.classList.remove('is-active');
    document.documentElement.classList.remove('is-resizing-pane', 'is-resizing-pane-row');
  };

  host.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const axis = options.getAxis();
    const startValue = options.getValue();
    commanded = startValue;
    pointer = { axis, startValue, startClient: axis === 'column' ? event.clientX : event.clientY };
    notifyNext = false;
    driver?.jump(startValue);
    notifyNext = true;
    host.classList.add('is-active');
    document.documentElement.classList.add(axis === 'column' ? 'is-resizing-pane' : 'is-resizing-pane-row');
    host.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });

  host.addEventListener('pointermove', (event) => {
    if (!pointer) return;
    const client = pointer.axis === 'column' ? event.clientX : event.clientY;
    const bounds = options.getBounds();
    commanded = nextPaneValueFromPointer({
      axis: pointer.axis,
      startValue: pointer.startValue,
      startClient: pointer.startClient,
      client,
      min: bounds.min,
      max: bounds.max,
    });
    driver?.setTarget(commanded);
  });

  host.addEventListener('pointerup', releasePointer);
  host.addEventListener('pointercancel', releasePointer);

  host.addEventListener('keydown', (event) => {
    const bounds = options.getBounds();
    const base = Number.isFinite(commanded) ? commanded : options.getValue();
    const next = nextPaneValueFromKey(base, options.getAxis(), event.key, event.shiftKey, bounds);
    if (next === null) return;
    event.preventDefault();
    commanded = next;
    host.classList.add('is-active');
    driver?.setTarget(next);
  });

  host.addEventListener('keyup', () => {
    if (!pointer) host.classList.remove('is-active');
  });

  return {
    element: host,
    sync(): void {
      const bounds = options.getBounds();
      const current = options.getValue();
      const next = clampRange(current, bounds.min, bounds.max);
      commanded = next;
      notifyNext = Math.abs(next - current) >= 1;
      driver?.jump(next);
      notifyNext = true;
    },
    destroy(): void {
      releasePointer();
      driver?.cancel();
      driver = null;
    },
  };
}
