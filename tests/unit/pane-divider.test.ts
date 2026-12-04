import { describe, expect, it } from 'vitest';
import {
  clampRange,
  createPaneDivider,
  nextPaneValueFromKey,
  nextPaneValueFromPointer,
  PANE_KEYBOARD_LARGE_STEP,
  PANE_KEYBOARD_STEP,
} from '../../src/ui/pane-divider';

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
});
