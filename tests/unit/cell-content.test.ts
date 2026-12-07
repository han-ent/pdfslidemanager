import { describe, expect, it } from 'vitest';
import { reconcilePageContent, type PageMarks } from '../../src/pdf/cell-content';
import { createDetectedPagePlan } from '../../src/pdf/grid';
import type { PageBox, PdfBox } from '../../src/types';

const PAGE: PageBox = { x: 0, y: 0, width: 728, height: 532 };

describe('content-based cells', () => {
  const cells = grid(2, 2);

  it('drops a cell that only holds a page number and keeps a sparse title', () => {
    const marks = content({
      texts: [
        { x: cells[0]!.x + 20, y: cells[0]!.y + 40, width: 80, height: 14, text: '정의' },
        { x: cells[1]!.x + 24, y: cells[1]!.y + 80, width: 48, height: 12, text: 'Tacrine' },
        { x: cells[3]!.x + 20, y: cells[3]!.y + 40, width: 90, height: 14, text: '적응증' },
        { x: cells[2]!.x + 4, y: cells[2]!.y + 2, width: 16, height: 10, text: '74' },
      ],
    });
    const decision = reconcilePageContent(cells, marks, PAGE, 'two-by-two');
    expect(decision.crops).toHaveLength(3);
    expect(decision.review).toBe(false);
    expect(decision.crops.some((crop) => crop.x === cells[1]!.x)).toBe(true);
    expect(decision.crops.some((crop) => Math.abs(crop.x - cells[2]!.x) < 1 && Math.abs(crop.y - cells[2]!.y) < 1)).toBe(false);
  });

  it('keeps every cell of a 4-up page when each cell has text', () => {
    const marks = content({
      texts: cells.map((cell) => ({ x: cell.x + 16, y: cell.y + 30, width: 70, height: 12 })),
    });
    const decision = reconcilePageContent(cells, marks, PAGE, 'two-by-two');
    expect(decision.review).toBe(false);
    expect(decision.crops).toHaveLength(4);
  });

  it('flags two wide crops that each hide a pair of slides', () => {
    const wide = [
      { x: 28, y: 280, width: 670, height: 210 },
      { x: 28, y: 36, width: 670, height: 210 },
    ];
    const marks = content({
      texts: [
        { x: 60, y: 360, width: 40, height: 12 },
        { x: 420, y: 360, width: 40, height: 12 },
        { x: 60, y: 120, width: 40, height: 12 },
        { x: 420, y: 120, width: 40, height: 12 },
      ],
    });
    const decision = reconcilePageContent(wide, marks, PAGE, 'two-up-vertical');
    expect(decision.layoutId).toBe('one-up');
    expect(decision.review).toBe(true);
    expect(decision.crops).toHaveLength(1);
    expect(decision.crops[0]!.width).toBe(PAGE.width);
  });

  it('turns an overlapping odd pair into one flagged page', () => {
    const odd = [
      { x: 40, y: 300, width: 260, height: 180 },
      { x: 200, y: 80, width: 300, height: 160 },
    ];
    const decision = reconcilePageContent(odd, content({ texts: odd.map((box) => ({ x: box.x + 20, y: box.y + 40, width: 30, height: 12 })) }), PAGE, 'two-up-horizontal');
    expect(decision.layoutId).toBe('one-up');
    expect(decision.review).toBe(true);
    expect(decision.crops).toHaveLength(1);
  });

  it('crops a lone slide even when a page number sits outside the card', () => {
    const card = { x: 40, y: 160, width: 320, height: 200 };
    const lone = reconcilePageContent(
      [{ x: 0, y: 0, width: 728, height: 532 }],
      content({
        drawings: [card],
        texts: [
          { x: 60, y: 220, width: 40, height: 12, text: 'Tacrine' },
          { x: 680, y: 6, width: 18, height: 10, text: '137' },
        ],
      }),
      PAGE,
      'one-up',
    );
    expect(lone.review).toBe(false);
    expect(lone.crops[0]).toMatchObject({ x: 40, width: 320 });

    const cover = reconcilePageContent(
      [{ x: 0, y: 0, width: 728, height: 532 }],
      content({
        drawings: [card],
        texts: [
          { x: 60, y: 220, width: 40, height: 12, text: 'card' },
          { x: 80, y: 80, width: 200, height: 16, text: 'a' },
          { x: 80, y: 60, width: 200, height: 16, text: 'b' },
          { x: 420, y: 300, width: 180, height: 16, text: 'c' },
          { x: 420, y: 270, width: 180, height: 16, text: 'd' },
        ],
      }),
      PAGE,
      'one-up',
    );
    expect(cover.crops[0]?.width).toBe(PAGE.width);
    expect(cover.review).toBe(false);
  });

  it('keeps a full-bleed page that is one filled rectangle', () => {
    const decision = reconcilePageContent(
      [{ x: 0, y: 0, width: 728, height: 532 }],
      content({ drawings: [{ x: 0, y: 0, width: 728, height: 532 }] }),
      PAGE,
      'one-up',
    );
    expect(decision.layoutId).toBe('one-up');
    expect(decision.review).toBe(false);
    expect(decision.crops).toHaveLength(1);
  });

  it('clears the flag on a correct full-page 1x1 and still emits one crop when text exists', () => {
    const full = reconcilePageContent([{ x: 0, y: 0, width: 728, height: 532 }], content({ texts: [{ x: 80, y: 260, width: 120, height: 18 }] }), PAGE, 'one-up');
    expect(full).toMatchObject({ layoutId: 'one-up', review: false });
    expect(full.crops).toHaveLength(1);

    const missing = reconcilePageContent([], content({ texts: [{ x: 80, y: 260, width: 40, height: 12 }] }), PAGE, 'one-up');
    expect(missing.review).toBe(false);
    expect(missing.crops).toHaveLength(1);
  });

  it('sorts a skewed 2x2 row-major: top-left, top-right, bottom-left, bottom-right', () => {
    const boxes = [
      { x: 28, y: 292, width: 320, height: 200 },
      { x: 380, y: 40, width: 320, height: 200 },
      { x: 380, y: 288, width: 320, height: 200 },
      { x: 24, y: 36, width: 320, height: 200 },
    ];
    const plan = createDetectedPagePlan(0, PAGE, {
      layoutId: 'two-by-two',
      confidence: 'high',
      reason: 'order',
      score: 1,
      source: 'projection-profile',
      visualCropRects: boxes.map((box, index) => ({
        x: box.x,
        y: PAGE.height - box.y - box.height,
        width: box.width,
        height: box.height,
        order: index + 1,
        label: String(index + 1),
        row: 0,
        column: index,
        analysisRect: box,
      })),
    });
    expect(plan.cropBoxes.map((crop) => [Math.round(crop.x), Math.round(crop.y)])).toEqual([
      [28, 292],
      [380, 288],
      [24, 36],
      [380, 40],
    ]);
  });
});

function content(partial: Partial<PageMarks>): PageMarks {
  return { texts: [], images: [], drawings: [], textKnown: true, ...partial };
}

function grid(columns: number, rows: number): PdfBox[] {
  const margin = 28;
  const gutter = 18;
  const cellW = (PAGE.width - margin * 2 - gutter) / columns;
  const cellH = (PAGE.height - margin * 2 - gutter) / rows;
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
