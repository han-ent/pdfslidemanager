import { describe, expect, it } from 'vitest';
import { reconcilePageContent, refineAgainstDocumentGrid, type PageMarks, type TextMark } from '../../src/pdf/cell-content';
import { createDetectedPagePlan } from '../../src/pdf/grid';
import { detectVectorGrid, type VectorRect } from '../../src/pdf/vector-grid';
import type { LayoutPresetId, PageBox, PdfBox } from '../../src/types';

const PAGE: PageBox = { x: 0, y: 0, width: 728.5, height: 532.9 };

describe('verified page classes stay fixed together', () => {
  const cells = cardSlots(2, 2);

  it('locks 4-up, empty cell, sparse slide, lone cell, plain 1x1, wide pair, odd pair, and full-page ad', () => {
    const fourUp = page(cells, marks({ texts: cells.map((cell, index) => title(cell, `slide ${index + 1}`)) }), 'two-by-two');
    const empty = page(cells, marks({
      texts: [
        title(cells[0]!, '정의'),
        title(cells[1]!, '시행'),
        title(cells[3]!, '적응증'),
        { x: cells[2]!.x + 6, y: cells[2]!.y + 3, width: 14, height: 9, text: '74' },
        { x: 640, y: 4, width: 22, height: 10, text: '120' },
      ],
      drawings: cells.map((cell) => ({ ...cell })),
    }), 'two-by-two');
    const sparse = page([cells[0]!, cells[1]!], marks({
      texts: [title(cells[0]!, '왼쪽 본문'), title(cells[1]!, 'Tacrine')],
      drawings: [cells[0]!, cells[1]!].map((cell) => ({ ...cell })),
    }), 'two-up-horizontal');
    const lone = page([fullPage()], marks({
      texts: [title(cells[0]!, '한 장'), { x: 690, y: 4, width: 16, height: 10, text: '137' }],
    }), 'one-up');
    const plain = page([fullPage()], marks({
      texts: [title(cells[0]!, '제목'), title(cells[1]!, '오른쪽'), title(cells[2]!, '아래'), { x: 80, y: 250, width: 420, height: 18, text: '본문이 칸을 가로지른다' }],
      drawings: [{ x: 80, y: 300, width: 520, height: 36 }],
    }), 'one-up');
    const wide = page([
      { x: 28, y: 280, width: 670, height: 210 },
      { x: 28, y: 36, width: 670, height: 210 },
    ], marks({
      texts: [
        { x: 60, y: 360, width: 40, height: 12, text: '가' },
        { x: 420, y: 360, width: 40, height: 12, text: '나' },
        { x: 60, y: 120, width: 40, height: 12, text: '다' },
        { x: 420, y: 120, width: 40, height: 12, text: '라' },
      ],
    }), 'two-up-vertical');
    const odd = page([
      { x: 40, y: 300, width: 280, height: 170 },
      { x: 220, y: 70, width: 300, height: 180 },
    ], marks({
      texts: [
        { x: 70, y: 360, width: 40, height: 12, text: '포스터' },
        { x: 250, y: 120, width: 40, height: 12, text: '포스터' },
      ],
      drawings: [
        { x: 40, y: 300, width: 280, height: 170 },
        { x: 220, y: 70, width: 300, height: 180 },
      ],
    }), 'two-up-horizontal');
    const ad = page([fullPage()], marks({
      drawings: [fullPage()],
      texts: [{ x: 80, y: 260, width: 200, height: 28, text: '광고' }, title(cells[3]!, '하단')],
    }), 'one-up');

    const decided = decide([fourUp, { ...fourUp }, empty, sparse, lone, plain, wide, odd, ad]);

    expect(decided[0]).toMatchObject({ review: false });
    expect(decided[0]!.crops).toHaveLength(4);
    expect(decided[2]!.crops).toHaveLength(3);
    expect(decided[2]!.review).toBe(false);
    expect(overlaps(decided[2]!.crops, cells[2]!)).toBe(false);
    expect(decided[3]!.crops).toHaveLength(2);
    expect(decided[3]!.review).toBe(false);
    expect(decided[4]).toMatchObject({ review: false, layoutId: 'one-up' });
    expect(decided[4]!.crops[0]!.width).toBeLessThan(PAGE.width * 0.6);
    expect(iou(decided[4]!.crops[0]!, cells[0]!)).toBeGreaterThan(0.85);
    expect(decided[5]).toMatchObject({ review: false, layoutId: 'one-up' });
    expect(decided[5]!.crops[0]!.width).toBe(PAGE.width);
    expect(decided[6]).toMatchObject({ review: false, layoutId: 'two-by-two' });
    expect(decided[6]!.crops).toHaveLength(4);
    expect(decided[7]).toMatchObject({ review: true, layoutId: 'one-up' });
    expect(decided[7]!.crops).toHaveLength(1);
    expect(decided[7]!.crops[0]!.width).toBe(PAGE.width);
    expect(decided[8]).toMatchObject({ review: false, layoutId: 'one-up' });
    expect(decided[8]!.crops[0]!.width).toBe(PAGE.width);

    const dense = detectVectorGrid(paintCards({ empty: [] }), PAGE, true, cells.map((cell) => title(cell, '본문')));
    expect(dense?.crops).toHaveLength(4);
    expect(dense?.review).toBeUndefined();
    const partial = detectVectorGrid(paintCards({ empty: [2], frameOnly: [2] }), PAGE, true, [
      title(cells[0]!, '본문'),
      title(cells[1]!, '본문'),
      title(cells[3]!, '본문'),
      { x: cells[2]!.x + 8, y: cells[2]!.y + 4, width: 12, height: 8, text: '74' },
    ]);
    expect(partial?.crops).toHaveLength(3);
    expect(partial?.crops.some((crop) => iou(crop, cells[2]!) > 0.5)).toBe(false);
    const sparseGrid = detectVectorGrid(paintCards({ columns: 2, rows: 1, empty: [1], frameOnly: [1] }), PAGE, true, [
      title(cardSlots(2, 1)[0]!, '왼쪽'),
      title(cardSlots(2, 1)[1]!, 'Tacrine'),
    ]);
    expect(sparseGrid?.crops).toHaveLength(2);
    expect(sparseGrid?.review).toBeUndefined();
    const loneGrid = detectVectorGrid(paintCards({ columns: 2, rows: 2, empty: [1, 2, 3] }), PAGE, true, [title(cells[0]!, '한 장')]);
    expect(loneGrid?.crops).toHaveLength(1);
    expect(loneGrid?.crops[0]!.width).toBeLessThan(PAGE.width * 0.6);
    const posters = detectVectorGrid([
      { x: 40, y: 300, width: 280, height: 170, filled: true, stroked: true },
      { x: 220, y: 70, width: 300, height: 180, filled: true, stroked: true },
    ], PAGE, true);
    const posterDecision = reconcilePageContent(posters?.crops ?? [], marks({
      images: [fullPage()],
      drawings: [
        { x: 40, y: 300, width: 280, height: 170 },
        { x: 220, y: 70, width: 300, height: 180 },
      ],
    }), PAGE, 'two-up-horizontal');
    expect(posterDecision.crops).toHaveLength(1);
    expect(posterDecision.crops[0]!.width).toBe(PAGE.width);
    const cover = detectVectorGrid([
      { x: 80, y: 360, width: 520, height: 40, filled: true, stroked: false },
    ], PAGE, true);
    expect(cover?.crops).toHaveLength(1);
    expect(cover?.crops[0]?.width).toBe(PAGE.width);
    expect(cover?.review).toBeUndefined();

    const skewed = createDetectedPagePlan(4, PAGE, {
      layoutId: 'two-by-two',
      confidence: 'high',
      reason: 'order',
      score: 1,
      source: 'projection-profile',
      visualCropRects: [
        visual(cells[0]!, 0),
        visual({ ...cells[3]!, y: cells[3]!.y - 4 }, 1),
        visual({ ...cells[1]!, y: cells[1]!.y - 4 }, 2),
        visual(cells[2]!, 3),
      ],
    });
    expect(skewed.cropBoxes.map((crop) => Math.round(crop.x))).toEqual([
      Math.round(cells[0]!.x),
      Math.round(cells[1]!.x),
      Math.round(cells[2]!.x),
      Math.round(cells[3]!.x),
    ]);
  });

  it('keeps a bottom-left content cell, a tight pair, and a full-bleed picture', () => {
    const cells = cardSlots(2, 2);
    const bottomLeft = cells[2]!;
    const lowText = reconcilePageContent(cells, marks({
      texts: [
        title(cells[0]!, 'top left'),
        title(cells[1]!, 'top right'),
        { x: bottomLeft.x + 20, y: bottomLeft.y + 2, width: 70, height: 11, text: 'bottom left' },
        title(cells[3]!, 'bottom right'),
      ],
    }), PAGE, 'two-by-two');
    expect(lowText.review).toBe(false);
    expect(lowText.crops).toHaveLength(4);

    const picture = reconcilePageContent(cells, marks({
      texts: [title(cells[0]!, 'a'), title(cells[1]!, 'b'), title(cells[3]!, 'd')],
      images: [{ ...bottomLeft }],
    }), PAGE, 'two-by-two');
    expect(picture.crops).toHaveLength(4);
    expect(picture.crops.some((crop) => iou(crop, bottomLeft) > 0.85)).toBe(true);

    const tight = reconcilePageContent([
      { x: cells[0]!.x, y: cells[0]!.y, width: cells[0]!.width + 5, height: cells[0]!.height },
      { x: cells[1]!.x - 5, y: cells[1]!.y, width: cells[1]!.width, height: cells[1]!.height },
    ], marks({ texts: [title(cells[0]!, 'left'), title(cells[1]!, 'Tacrine')] }), PAGE, 'two-up-horizontal');
    expect(tight.review).toBe(false);
    expect(tight.crops).toHaveLength(2);

    const bleed = reconcilePageContent([
      { x: 180, y: 160, width: 280, height: 180 },
    ], marks({
      images: [fullPage()],
      drawings: [{ x: 180, y: 160, width: 280, height: 180 }],
      texts: [title(cells[0]!, 'only a corner')],
    }), PAGE, 'one-up');
    expect(bleed.review).toBe(false);
    expect(bleed.crops).toHaveLength(1);
    expect(bleed.crops[0]!.width).toBe(PAGE.width);
  });
});

function decide(pages: ReturnType<typeof page>[]) {
  const first = pages.map((entry) => reconcilePageContent(entry.crops, entry.marks, PAGE, entry.layoutId));
  return refineAgainstDocumentGrid(first.map((decision, index) => ({
    crops: decision.crops,
    pageBox: PAGE,
    marks: pages[index]!.marks,
    layoutId: decision.layoutId,
    review: decision.review,
    reason: decision.reason,
  })));
}

function page(crops: PdfBox[], marks: PageMarks, layoutId: LayoutPresetId) {
  return { crops, marks, layoutId };
}

function marks(partial: Partial<PageMarks>): PageMarks {
  return { texts: [], images: [], drawings: [], textKnown: true, ...partial };
}

function title(cell: PdfBox, text: string): TextMark {
  return { x: cell.x + 24, y: cell.y + 48, width: Math.min(80, cell.width - 40), height: 14, text };
}

function fullPage(): PdfBox {
  return { x: PAGE.x, y: PAGE.y, width: PAGE.width, height: PAGE.height };
}

function visual(box: PdfBox, index: number) {
  return {
    x: box.x,
    y: PAGE.height - box.y - box.height,
    width: box.width,
    height: box.height,
    order: index + 1,
    label: String(index + 1),
    row: 0,
    column: index,
    analysisRect: box,
  };
}

function paintCards(options: { columns?: number; rows?: number; empty?: number[]; frameOnly?: number[] }): VectorRect[] {
  const columns = options.columns ?? 2;
  const rows = options.rows ?? 2;
  const skip = new Set(options.empty ?? []);
  const frameOnly = new Set(options.frameOnly ?? []);
  const rects: VectorRect[] = [];
  cardSlots(columns, rows).forEach((slot, index) => {
    if (skip.has(index) && !frameOnly.has(index)) return;
    rects.push({ ...slot, filled: true, stroked: true });
    if (frameOnly.has(index)) return;
    rects.push({
      x: slot.x + 18,
      y: slot.y + 18,
      width: slot.width - 36,
      height: slot.height - 36,
      filled: true,
      stroked: false,
    });
  });
  return rects;
}

function cardSlots(columns: number, rows: number): PdfBox[] {
  const margin = 28;
  const gutter = 18;
  const footer = rows === 2 ? 36 : 28;
  const gridBottom = 28 + (rows === 2 ? footer - 28 : 0);
  const gridTop = PAGE.height - margin;
  const cellW = (PAGE.width - margin * 2 - gutter * (columns - 1)) / columns;
  const cellH = (gridTop - gridBottom - gutter * (rows - 1)) / rows;
  const slots: PdfBox[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      slots.push({
        x: margin + column * (cellW + gutter),
        y: gridBottom + (rows - 1 - row) * (cellH + gutter),
        width: cellW,
        height: cellH,
      });
    }
  }
  return slots;
}

function overlaps(crops: readonly PdfBox[], box: PdfBox): boolean {
  return crops.some((crop) => iou(crop, box) > 0.5);
}

function iou(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const intersection = width * height;
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
