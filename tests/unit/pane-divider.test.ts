import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampRange,
  createPaneDivider,
  nextPaneValueFromKey,
  nextPaneValueFromPointer,
  PANE_KEYBOARD_LARGE_STEP,
  PANE_KEYBOARD_STEP,
  rowPreviewBounds,
} from '../../src/ui/pane-divider';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pane divider geometry', () => {
  it('grows the inspector when the vertical bar moves left', () => {
    expect(nextPaneValueFromPointer({
      axis: 'column',
      startValue: 340,
      startClient: 800,
      client: 760,
      min: 260,
      max: 480,
    })).toBe(380);
    expect(nextPaneValueFromPointer({
      axis: 'column',
      startValue: 460,
      startClient: 800,
      client: 700,
      min: 260,
      max: 480,
    })).toBe(480);
  });

  it('grows the preview when the horizontal bar moves down', () => {
    expect(nextPaneValueFromPointer({
      axis: 'row',
      startValue: 240,
      startClient: 300,
      client: 348,
      min: 180,
      max: 640,
    })).toBe(288);
  });

  it('moves with the arrow keys and stops at the ends', () => {
    const bounds = { min: 260, max: 480 };
    expect(nextPaneValueFromKey(340, 'column', 'ArrowLeft', false, bounds)).toBe(340 + PANE_KEYBOARD_STEP);
    expect(nextPaneValueFromKey(340, 'column', 'ArrowRight', true, bounds)).toBe(340 - PANE_KEYBOARD_LARGE_STEP);
    expect(nextPaneValueFromKey(340, 'column', 'Home', false, bounds)).toBe(480);
    expect(nextPaneValueFromKey(340, 'column', 'End', false, bounds)).toBe(260);
    expect(nextPaneValueFromKey(300, 'row', 'ArrowDown', false, bounds)).toBe(300 + PANE_KEYBOARD_STEP);
    expect(nextPaneValueFromKey(300, 'row', 'ArrowUp', false, bounds)).toBe(300 - PANE_KEYBOARD_STEP);
    expect(nextPaneValueFromKey(240, 'row', 'Home', false, bounds)).toBe(260);
    expect(nextPaneValueFromKey(240, 'row', 'End', false, bounds)).toBe(480);
    expect(nextPaneValueFromKey(340, 'column', 'Enter', false, bounds)).toBeNull();
    expect(clampRange(Number.NaN, 10, 20)).toBe(10);
  });

  it('stops the mobile preview range where the page stops growing', () => {
    expect(rowPreviewBounds(844, 475)).toEqual({ min: 180, max: 475 });
    expect(rowPreviewBounds(844, 475).max).toBeLessThan(564);
    expect(rowPreviewBounds(844, 146)).toEqual({ min: 98, max: 146 });
    expect(rowPreviewBounds(844, 0)).toEqual({ min: 180, max: 564 });
    expect(rowPreviewBounds(844, 800).max).toBe(564);
  });
});

describe('pane divider control', () => {
  it('updates from the keyboard immediately when motion is reduced', () => {
    let value = 340;
    const divider = createPaneDivider({
      reducedMotion: true,
      getAxis: () => 'column',
      getValue: () => value,
      getBounds: () => ({ min: 260, max: 480 }),
      onChange: (next) => {
        value = next;
      },
      label: '미리보기와 설정 칸 나누기',
      valueText: (size) => `설정 칸 ${size}픽셀`,
    });
    document.body.append(divider.element);

    expect(divider.element.getAttribute('aria-valuenow')).toBe('340');
    expect(divider.element.getAttribute('aria-orientation')).toBe('vertical');
    divider.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(value).toBe(364);
    expect(divider.element.getAttribute('aria-valuenow')).toBe('364');
    expect(divider.element.getAttribute('aria-valuetext')).toBe('설정 칸 364픽셀');

    divider.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(value).toBe(260);
    divider.destroy();
    divider.element.remove();
  });

  it('moves one full step for every key repeat before the spring catches up', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let value = 340;
    const divider = createPaneDivider({
      reducedMotion: false,
      getAxis: () => 'column',
      getValue: () => value,
      getBounds: () => ({ min: 260, max: 480 }),
      onChange: (next) => {
        value = next;
      },
      label: '미리보기와 설정 칸 나누기',
      valueText: (size) => `설정 칸 ${size}픽셀`,
    });
    document.body.append(divider.element);

    for (let index = 0; index < 4; index += 1) {
      divider.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', repeat: index > 0 }));
    }

    let now = 0;
    for (let guard = 0; guard < 90 && frames.length > 0; guard += 1) {
      const batch = frames.splice(0, frames.length);
      now += 16;
      for (const frame of batch) frame(now);
    }

    expect(value).toBe(340 + 4 * PANE_KEYBOARD_STEP);
    expect(divider.element.getAttribute('aria-valuenow')).toBe(String(340 + 4 * PANE_KEYBOARD_STEP));
    expect(divider.element.getAttribute('aria-valuetext')).toBe(`설정 칸 ${340 + 4 * PANE_KEYBOARD_STEP}픽셀`);
    divider.destroy();
    divider.element.remove();
  });
});
