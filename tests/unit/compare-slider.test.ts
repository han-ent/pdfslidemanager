import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compareClipInset,
  containRect,
  coverRect,
  createCompareSlider,
  nextSliderPosition,
  sliderPositionFromClient,
  SLIDER_KEYBOARD_LARGE_STEP,
  SLIDER_KEYBOARD_STEP,
} from '../../src/ui/compare-slider';

describe('comparison slider geometry', () => {
  it('fits a crop inside the frame without stretching it', () => {
    expect(containRect(200, 100, 100, 100)).toEqual({ x: 0, y: 25, width: 100, height: 50 });
    expect(containRect(0, 100, 100, 100)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(coverRect(100, 100, 200, 100)).toEqual({ x: 0, y: -50, width: 200, height: 200 });
  });

  it('keeps the source on the left and the output page on the right', () => {
    expect(compareClipInset(0)).toBe('inset(0 0 0 0%)');
    expect(compareClipInset(38)).toBe('inset(0 0 0 38%)');
    expect(compareClipInset(100)).toBe('inset(0 0 0 100%)');
    expect(compareClipInset(-20)).toBe('inset(0 0 0 0%)');
  });

  it('maps a pointer to a percentage and keeps arrow keys inside 0 to 100', () => {
    expect(sliderPositionFromClient(150, { left: 100, width: 200 }, 10)).toBe(25);
    expect(sliderPositionFromClient(10, { left: 0, width: 0 }, 40)).toBe(40);
    expect(nextSliderPosition(62, 'ArrowRight', false)).toBe(62 + SLIDER_KEYBOARD_STEP);
    expect(nextSliderPosition(62, 'ArrowLeft', true)).toBe(62 - SLIDER_KEYBOARD_LARGE_STEP);
    expect(nextSliderPosition(2, 'ArrowLeft', false)).toBe(0);
    expect(nextSliderPosition(90, 'End', false)).toBe(100);
    expect(nextSliderPosition(90, 'Home', false)).toBe(0);
    expect(nextSliderPosition(40, 'Enter', false)).toBeNull();
  });
});

describe('comparison slider control', () => {
  it('slides with the keyboard and exposes both labels when motion is reduced', () => {
    const positions: number[] = [];
    const slider = createCompareSlider({
      position: 62,
      reducedMotion: true,
      regionLabel: '원본과 출력 비교',
      beforeLabel: '원본',
      afterLabel: '출력',
      handleLabel: '비교 막대',
      caption: '출력 1. 막대를 옮겨 비교합니다.',
      captionId: 'compare-caption-test',
      valueText: (position) => `출력 ${position}% · 원본 ${100 - position}%`,
      onPosition: (position) => positions.push(position),
    });
    document.body.append(slider);

    const handle = slider.querySelector<HTMLElement>('[data-testid="compare-handle"]');
    const after = slider.querySelector<HTMLElement>('[data-testid="compare-after"]');
    expect(handle?.getAttribute('aria-valuenow')).toBe('62');
    expect(handle?.getAttribute('aria-valuetext')).toBe('출력 62% · 원본 38%');
    expect(slider.textContent).toContain('원본');
    expect(slider.textContent).toContain('출력');
    expect(after?.style.clipPath).toBe('inset(0 0 0 62%)');

    handle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(handle?.getAttribute('aria-valuenow')).toBe('66');
    expect(positions.at(-1)).toBe(66);
    expect(after?.style.clipPath).toBe('inset(0 0 0 66%)');

    handle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    expect(handle?.getAttribute('aria-valuenow')).toBe('0');
    slider.remove();
  });

  it('keeps a full step for each key repeat while the spring is still moving', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const slider = createCompareSlider({
      position: 40,
      reducedMotion: false,
      regionLabel: '원본과 출력 비교',
      beforeLabel: '원본',
      afterLabel: '출력',
      handleLabel: '비교 막대',
      caption: '출력 1',
      captionId: 'compare-caption-repeat',
      valueText: (position) => `원본 ${position}%`,
      onPosition: () => {},
    });
    document.body.append(slider);
    const handle = slider.querySelector<HTMLElement>('[data-testid="compare-handle"]');
    for (let index = 0; index < 4; index += 1) {
      handle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: index > 0 }));
    }
    let now = 0;
    for (let guard = 0; guard < 90 && frames.length > 0; guard += 1) {
      const batch = frames.splice(0, frames.length);
      now += 16;
      for (const frame of batch) frame(now);
    }
    expect(handle?.getAttribute('aria-valuenow')).toBe(String(40 + 4 * SLIDER_KEYBOARD_STEP));
    slider.remove();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
