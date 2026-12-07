import { describe, expect, it } from 'vitest';
import { refineCropsWithInk, renderedPageIsBlank } from '../../src/pdf/ink-crops';
import type { PageBox, PdfBox } from '../../src/types';

const PAGE: PageBox = { x: 0, y: 0, width: 200, height: 120 };

describe('ink-based crop refinement', () => {
  it('treats a finished render as blank only under 0.5% non-white', () => {
    expect(renderedPageIsBlank(paint([]))).toBe(true);
    expect(renderedPageIsBlank(paint([{ x: 0, y: 0, width: 20, height: 20 }]))).toBe(false);
  });

  it('drops a blank cell from a 2x2 and sends the short grid to review', () => {
    const cells = grid(2, 2);
    const image = paint([0, 1, 3].map((index) => cells[index]!));
    const decision = refineCropsWithInk(cells, image, PAGE, 'two-by-two');
    expect(decision.crops).toHaveLength(3);
    expect(decision.review).toBe(true);
    expect(decision.crops.some((crop) => overlaps(crop, cells[2]!))).toBe(false);
  });

  it('crops a lone slide instead of the whole page', () => {
    const cell = grid(2, 2)[0]!;
    const image = paint([cell]);
    const decision = refineCropsWithInk([pageBox()], image, PAGE, 'one-up');
    expect(decision.layoutId).toBe('one-up');
    expect(decision.review).toBe(false);
    expect(decision.crops).toHaveLength(1);
    expect(decision.crops[0]!.width).toBeLessThan(PAGE.width * 0.7);
    expect(overlaps(decision.crops[0]!, cell)).toBe(true);
  });

  it('turns two oddly placed crops into one flagged page', () => {
    const a = { x: 12, y: 70, width: 70, height: 36 };
    const b = { x: 110, y: 16, width: 60, height: 40 };
    const image = paint([a, b]);
    const decision = refineCropsWithInk([a, b], image, PAGE, 'two-up-horizontal');
    expect(decision.layoutId).toBe('one-up');
    expect(decision.review).toBe(true);
    expect(decision.crops).toHaveLength(1);
    expect(decision.crops[0]!.width).toBe(PAGE.width);
  });

  it('keeps one ready crop for a single slide and none for a blank page', () => {
    const slide = paint([{ x: 20, y: 20, width: 160, height: 80 }]);
    const full = refineCropsWithInk([], slide, PAGE, 'one-up');
    expect(full).toMatchObject({ layoutId: 'one-up', review: false });
    expect(full.crops).toHaveLength(1);

    const blank = refineCropsWithInk([], paint([]), PAGE, 'one-up');
    expect(blank.crops).toHaveLength(0);
    expect(blank.review).toBe(true);
  });
});

function pageBox(): PdfBox {
  return { x: PAGE.x, y: PAGE.y, width: PAGE.width, height: PAGE.height };
}

function grid(columns: number, rows: number): PdfBox[] {
  const gutter = 8;
  const margin = 8;
  const cellW = (PAGE.width - margin * 2 - gutter * (columns - 1)) / columns;
  const cellH = (PAGE.height - margin * 2 - gutter * (rows - 1)) / rows;
  const cells: PdfBox[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      cells.push({
        x: margin + column * (cellW + gutter),
        y: margin + (rows - 1 - row) * (cellH + gutter),
        width: cellW,
        height: cellH,
      });
    }
  }
  return cells;
}

function paint(blocks: PdfBox[]): ImageData {
  const data = new Uint8ClampedArray(PAGE.width * PAGE.height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = 255;
    data[offset + 1] = 255;
    data[offset + 2] = 255;
    data[offset + 3] = 255;
  }
  for (const block of blocks) {
    const visualY = PAGE.height - block.y - block.height;
    for (let y = Math.round(visualY); y < Math.round(visualY + block.height); y += 1) {
      for (let x = Math.round(block.x); x < Math.round(block.x + block.width); x += 1) {
        if (x < 0 || y < 0 || x >= PAGE.width || y >= PAGE.height) continue;
        const offset = (y * PAGE.width + x) * 4;
        data[offset] = 30;
        data[offset + 1] = 50;
        data[offset + 2] = 90;
      }
    }
  }
  return { width: PAGE.width, height: PAGE.height, data, colorSpace: 'srgb' } as ImageData;
}

function overlaps(a: PdfBox, b: PdfBox): boolean {
  return Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x)
    && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
}
