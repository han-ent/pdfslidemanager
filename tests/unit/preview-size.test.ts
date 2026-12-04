import { describe, expect, it } from 'vitest';
import { naturalPreviewCssHeight, resolvePreviewMaxHeight } from '../../src/ui/preview';

describe('preview height cap', () => {
  it('lets a chosen height grow past the mobile budget and still shrink under it', () => {
    expect(resolvePreviewMaxHeight(844, 230, 0)).toBe(230);
    expect(resolvePreviewMaxHeight(844, 230, 420)).toBe(420);
    expect(resolvePreviewMaxHeight(844, 230, 150)).toBe(150);
    expect(resolvePreviewMaxHeight(800, 0, 0)).toBe(560);
  });

  it('reports the width-fitted page height with no height cap', () => {
    expect(naturalPreviewCssHeight({ width: 595, height: 842 }, 334, 1)).toBeCloseTo(334 * (842 / 595), 5);
    expect(naturalPreviewCssHeight({ width: 2000, height: 1000 }, 400, 2)).toBeCloseTo(400 * (1000 / 2000), 5);
    expect(naturalPreviewCssHeight({ width: 0, height: 100 }, 400, 1)).toBe(0);
  });
});
