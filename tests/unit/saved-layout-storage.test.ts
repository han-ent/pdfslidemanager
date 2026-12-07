import { describe, expect, it } from 'vitest';
import { createPagePlan } from '../../src/pdf/grid';
import { applySavedLayoutTemplateToPageRange, createSavedLayoutTemplateFromPage } from '../../src/pdf/grid';
import { readSavedLayouts, writeSavedLayouts, SAVED_LAYOUTS_STORAGE_KEY } from '../../src/state/saved-layout-storage';

describe('saved crop layouts in localStorage', () => {
  it('stores ratios, reloads them, and applies them to a different page size', () => {
    localStorage.clear();
    const source = createPagePlan(0, { x: 0, y: 0, width: 600, height: 400 }, 'two-by-two');
    const saved = createSavedLayoutTemplateFromPage(source, { name: '강의 2x2', id: 'layout-a' });
    expect(saved.template.unit).toBe('ratio');
    expect(saved.template.rects.every((rect) => rect.x >= 0 && rect.x <= 1 && rect.width > 0 && rect.width <= 1)).toBe(true);

    writeSavedLayouts([saved]);
    const raw = localStorage.getItem(SAVED_LAYOUTS_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('%PDF');
    expect(raw.length).toBeLessThan(4000);

    const loaded = readSavedLayouts();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.name).toBe('강의 2x2');

    const target = createPagePlan(0, { x: 0, y: 0, width: 900, height: 600 }, 'one-up');
    const applied = applySavedLayoutTemplateToPageRange([target], '1', loaded[0]!);
    expect(applied[0]?.cropBoxes).toHaveLength(source.cropBoxes.length);
    const scaleX = 900 / 600;
    const scaleY = 600 / 400;
    applied[0]?.cropBoxes.forEach((crop, index) => {
      const original = source.cropBoxes[index]!;
      expect(crop.x).toBeCloseTo(original.x * scaleX, 3);
      expect(crop.y).toBeCloseTo(original.y * scaleY, 3);
      expect(crop.width).toBeCloseTo(original.width * scaleX, 3);
      expect(crop.height).toBeCloseTo(original.height * scaleY, 3);
    });
    expect(applied[0]?.origin).toBe('manual');
  });
});
