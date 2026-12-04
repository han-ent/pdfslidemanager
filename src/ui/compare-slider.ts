import { element } from './dom';
import { createSpringDriver, prefersReducedMotion, SLIDER_SPRING, type SpringDriver } from './spring';

export const DEFAULT_COMPARE_POSITION = 38;
export const SLIDER_KEYBOARD_STEP = 4;
export const SLIDER_KEYBOARD_LARGE_STEP = 16;

export function clampUnit(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Fill the frame, cropping whatever does not fit. Used for the unpadded source crop. */
export function coverRect(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): { x: number; y: number; width: number; height: number } {
  if (!(sourceWidth > 0) || !(sourceHeight > 0) || !(targetWidth > 0) || !(targetHeight > 0)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const scale = Math.max(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return {
    x: (targetWidth - width) / 2,
    y: (targetHeight - height) / 2,
    width,
    height,
  };
}

/** Fit a source rectangle inside a frame without cropping or stretching. */
export function containRect(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): { x: number; y: number; width: number; height: number } {
  if (!(sourceWidth > 0) || !(sourceHeight > 0) || !(targetWidth > 0) || !(targetHeight > 0)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return {
    x: (targetWidth - width) / 2,
    y: (targetHeight - height) / 2,
    width,
    height,
  };
}

/**
 * Show the output page to the right of the handle.
 * The left side stays the source crop. The frame size does not change.
 */
export function compareClipInset(position: number): string {
  const shown = Math.round(clampUnit(position) * 10) / 10;
  return `inset(0 0 0 ${shown}%)`;
}

export function sliderPositionFromClient(clientX: number, rect: { left: number; width: number }, fallback = 0): number {
  if (!(rect.width > 0) || !Number.isFinite(clientX)) return clampUnit(fallback);
  return clampUnit(((clientX - rect.left) / rect.width) * 100);
}

export function nextSliderPosition(current: number, key: string, shift: boolean): number | null {
  const step = shift ? SLIDER_KEYBOARD_LARGE_STEP : SLIDER_KEYBOARD_STEP;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return clampUnit(current + step);
    case 'ArrowLeft':
    case 'ArrowDown':
      return clampUnit(current - step);
    case 'PageUp':
      return clampUnit(current + SLIDER_KEYBOARD_LARGE_STEP);
    case 'PageDown':
      return clampUnit(current - SLIDER_KEYBOARD_LARGE_STEP);
    case 'Home':
      return 0;
    case 'End':
      return 100;
    default:
      return null;
  }
}

export interface CompareSliderOptions {
  position: number;
  regionLabel: string;
  beforeLabel: string;
  afterLabel: string;
  handleLabel: string;
  caption: string;
  captionId: string;
  valueText(position: number): string;
  onPosition(position: number): void;
  reducedMotion?: boolean;
}

export function createCompareSlider(options: CompareSliderOptions): HTMLElement {
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion();
  const afterLabel = element('span', {
    className: 'compare-label compare-label-after',
    text: options.afterLabel,
    attrs: { 'aria-hidden': 'true' },
  });
  const beforeLabel = element('span', {
    className: 'compare-label compare-label-before',
    text: options.beforeLabel,
    attrs: { 'aria-hidden': 'true' },
  });
  const afterCanvas = element('canvas', {
    className: 'compare-after',
    attrs: { 'data-testid': 'compare-after', 'aria-hidden': 'true' },
  });
  const grip = element('span', { className: 'compare-grip', attrs: { 'aria-hidden': 'true' } });
  const handle = element('div', {
    className: 'compare-handle',
    attrs: {
      role: 'slider',
      tabindex: '0',
      'data-testid': 'compare-handle',
      'aria-orientation': 'horizontal',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-label': options.handleLabel,
      'aria-describedby': options.captionId,
    },
  }, [grip]);
  const frame = element('div', {
    className: 'compare-frame',
    attrs: { 'data-testid': 'compare-frame' },
  }, [
    element('canvas', {
      className: 'compare-before',
      attrs: { 'data-testid': 'compare-before', 'aria-hidden': 'true' },
    }),
    afterCanvas,
    afterLabel,
    beforeLabel,
    handle,
  ]);
  const caption = element('p', {
    className: 'compare-caption muted',
    text: options.caption,
    attrs: { id: options.captionId, 'data-testid': 'compare-caption' },
  });
  const root = element('section', {
    className: 'compare-slider',
    attrs: { 'data-testid': 'compare-slider', 'aria-label': options.regionLabel },
  }, [frame, caption]);

  let driver: SpringDriver | null = null;
  let dragging = false;
  let commanded = clampUnit(options.position);

  const paint = (position: number): void => {
    const next = clampUnit(position);
    const shown = Math.round(next);
    frame.style.setProperty('--compare', String(Math.round(next * 10) / 10));
    afterCanvas.style.clipPath = compareClipInset(next);
    handle.style.left = `${next}%`;
    handle.setAttribute('aria-valuenow', String(shown));
    handle.setAttribute('aria-valuetext', options.valueText(shown));
    root.dataset.position = String(shown);
    beforeLabel.style.opacity = String(Math.min(1, next / 18));
    afterLabel.style.opacity = String(Math.min(1, (100 - next) / 18));
  };

  driver = createSpringDriver({
    initial: clampUnit(options.position),
    config: SLIDER_SPRING,
    reducedMotion,
    isActive: () => root.isConnected,
    onValue: (value, settled) => {
      paint(value);
      options.onPosition(clampUnit(value));
      if (!dragging && settled) frame.classList.remove('is-active');
    },
  });
  paint(clampUnit(options.position));

  const positionFromEvent = (event: PointerEvent): number => sliderPositionFromClient(
    event.clientX,
    frame.getBoundingClientRect(),
    Number(root.dataset.position ?? options.position),
  );

  const stopDrag = (): void => {
    dragging = false;
    frame.classList.remove('is-active');
    document.documentElement.classList.remove('is-resizing-compare');
  };

  frame.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    frame.classList.add('is-active');
    document.documentElement.classList.add('is-resizing-compare');
    frame.setPointerCapture?.(event.pointerId);
    handle.focus();
    commanded = positionFromEvent(event);
    driver?.jump(commanded);
    event.preventDefault();
  });

  frame.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    commanded = positionFromEvent(event);
    driver?.setTarget(commanded);
  });

  frame.addEventListener('pointerup', stopDrag);
  frame.addEventListener('pointercancel', stopDrag);

  handle.addEventListener('keydown', (event) => {
    const next = nextSliderPosition(commanded, event.key, event.shiftKey);
    if (next === null) return;
    event.preventDefault();
    commanded = next;
    frame.classList.add('is-active');
    driver?.setTarget(next);
  });

  handle.addEventListener('keyup', () => {
    if (!dragging) frame.classList.remove('is-active');
  });

  return root;
}
