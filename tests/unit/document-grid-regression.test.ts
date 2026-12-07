import { describe, expect, it } from 'vitest';
import { measureGridPage, reconcilePageContent, refineAgainstDocumentGrid, type PageMarks, type TextMark } from '../../src/pdf/cell-content';
import type { LayoutPresetId, PageBox, PdfBox } from '../../src/types';

const PAGE: PageBox = { x: 0, y: 0, width: 728.5, height: 532.9 };

describe('whole-document grid refinement', () => {
  it('keeps every page class across a 20-page document, including grids behind a page-sized image', () => {
    const cells = cardSlots();
    const wide = [
      { x: 28, y: 280, width: 670, height: 210 },
      { x: 28, y: 36, width: 670, height: 210 },
    ];
    const odd = [
      { x: 40, y: 300, width: 280, height: 170 },
      { x: 220, y: 70, width: 300, height: 180 },
    ];
    const tight = [
      { x: cells[0]!.x, y: cells[0]!.y, width: cells[0]!.width + 5, height: cells[0]!.height },
      { x: cells[1]!.x - 5, y: cells[1]!.y, width: cells[1]!.width, height: cells[1]!.height },
    ];
    const kinds = [
      'grid-image', 'grid', 'grid-image-edge', 'three', 'plain-image',
      'plain', 'wide', 'lone', 'odd-image', 'tight',
      'grid-image', 'grid', 'three', 'plain', 'grid-image',
      'tight', 'wide', 'lone', 'grid-image', 'plain',
      'three', 'lone-image', 'picture-pair', 'offset',
    ] as const;
    const pages = kinds.map((kind) => fixture(kind, cells, wide, odd, tight));
    const decided = decide(pages);
    const counts = decided.map((page) => page.crops.length);
    const expected = [4, 4, 4, 3, 1, 1, 4, 1, 1, 2, 4, 4, 3, 1, 4, 2, 4, 1, 4, 1, 3, 1, 1, 4];

    expect(counts).toEqual(expected);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(expected.reduce((sum, count) => sum + count, 0));
    decided.forEach((page, index) => {
      const kind = kinds[index];
      if (kind === 'grid' || kind === 'grid-image' || kind === 'grid-image-edge' || kind === 'wide') {
        expect(page.review, kind).toBe(false);
        expect(page.crops, kind).toHaveLength(4);
      }
      if (kind === 'three') {
        expect(page.crops).toHaveLength(3);
        expect(page.crops.some((crop) => iou(crop, cells[2]!) > 0.5)).toBe(false);
      }
      if (kind === 'lone' || kind === 'lone-image') {
        expect(page.review).toBe(false);
        expect(page.crops).toHaveLength(1);
        expect(page.crops[0]!.width).not.toBe(PAGE.width);
        expect(iou(page.crops[0]!, cells[0]!)).toBeGreaterThan(0.85);
      }
      if (kind === 'offset') {
        expect(page.review).toBe(false);
        expect(page.crops).toHaveLength(4);
        cells.forEach((cell) => {
          expect(page.crops.some((crop) => iou(crop, cell) > 0.9)).toBe(true);
        });
      }
      if (kind === 'picture-pair') {
        expect(page.crops).toHaveLength(1);
        expect(page.crops[0]!.width).toBe(PAGE.width);
      }
      if (kind === 'plain' || kind === 'plain-image' || kind === 'odd-image') {
        expect(page.review).toBe(false);
        expect(page.crops[0]!.width).toBe(PAGE.width);
      }
      if (kind === 'tight') {
        expect(page.review).toBe(false);
        expect(page.crops).toHaveLength(2);
      }
    });
  });

  it('crops a lone first cell when the empty area only has a footer, a header, a page label, and hairlines', () => {
    const cells = cardSlots();
    const lone = page([full()], mark({
      texts: [
        title(cells[0]!, '한 장'),
        { x: 36, y: 8, width: 210, height: 11, text: '강의 바닥글' },
        { x: 640, y: 6, width: 52, height: 10, text: 'p. 84' },
        { x: 40, y: PAGE.height - 20, width: 160, height: 11, text: '머리글' },
        { x: cells[2]!.x + 12, y: cells[2]!.y + 6, width: 28, height: 9, text: '각주' },
      ],
      drawings: [
        { x: 20, y: 18, width: 680, height: 1.2 },
        { x: 22, y: 16, width: 1.4, height: 490 },
        { x: cells[3]!.x + 10, y: cells[3]!.y + 8, width: cells[3]!.width - 20, height: 1.5 },
      ],
    }), 'one-up');
    const decided = decide([gridPage(cells), gridPage(cells), lone]);
    const result = decided[2]!;
    expect(result.review).toBe(false);
    expect(result.crops).toHaveLength(1);
    expect(result.crops[0]!.width).not.toBe(PAGE.width);
    expect(iou(result.crops[0]!, cells[0]!)).toBeGreaterThan(0.85);
  });

  it('uses the document grid when a tight offset 4-up collapses into one picture', () => {
    const cells = cardSlots();
    const tight = cells.map((cell, index) => tightOffsetBox(cell, index % 2 === 0 ? 1 : -1));
    expect(overlapRatio(tight[0]!, tight[1]!)).toBeGreaterThan(0.6);
    expect(overlapRatio(tight[2]!, tight[3]!)).toBeGreaterThan(0.6);
    const collapsed = page([full()], mark({
      images: [full()],
      texts: cells.map((cell, index) => title(cell, `s${index}`)),
      drawings: tight,
    }), 'one-up');
    const decided = decide([gridPage(cells), gridPage(cells), collapsed]);
    const result = decided[2]!;
    expect(result.review).toBe(false);
    expect(result.layoutId).toBe('two-by-two');
    expect(result.crops).toHaveLength(4);
    cells.forEach((cell, index) => {
      expect(iou(result.crops[index]!, cell), `cell ${index}`).toBeGreaterThan(0.9);
    });
  });

  it('flags a downgrade from a multi-cell layout or the document grid to a whole page', () => {
    const cells = cardSlots();
    const pair = page([
      { x: 60, y: 230, width: 240, height: 130 },
      { x: 430, y: 230, width: 240, height: 130 },
    ], mark({
      images: [full()],
      texts: [
        { x: 80, y: 280, width: 40, height: 12, text: 'left' },
        { x: 450, y: 280, width: 40, height: 12, text: 'right' },
      ],
    }), 'two-up-horizontal');
    const unsure = page([full()], mark({
      texts: [{ x: 300, y: 250, width: 24, height: 9, text: '?' }],
    }), 'one-up');
    const decided = decide([gridPage(cells), gridPage(cells), pair, unsure]);
    expect(decided[2]!.crops).toHaveLength(1);
    expect(decided[2]!.crops[0]!.width).toBe(PAGE.width);
    expect(decided[2]!.review).toBe(true);
    expect(decided[3]!.crops).toHaveLength(1);
    expect(decided[3]!.crops[0]!.width).toBe(PAGE.width);
    expect(decided[3]!.review).toBe(true);
  });

  it('keeps a title slide, a picture, and a full-bleed page as one unflagged slide inside a 2x2 document', () => {
    const cells = cardSlots();
    const titleSlide = page([full()], mark({
      texts: [
        { x: 70, y: 300, width: 560, height: 32, text: '강의 제목' },
        title(cells[0]!, '왼쪽'),
        title(cells[1]!, '오른쪽'),
        title(cells[2]!, '아래'),
        title(cells[3]!, '끝'),
      ],
    }), 'one-up');
    const picture = page([full()], mark({
      images: [{ x: 48, y: 40, width: 640, height: 450 }],
    }), 'one-up');
    const bleed = page([full()], mark({
      images: [full()],
      texts: cells.map((cell, index) => ({ x: cell.x + 12, y: cell.y + 6, width: 40, height: 10, text: `cap ${index}` })),
    }), 'one-up');
    const decided = decide([gridPage(cells), gridPage(cells), titleSlide, picture, bleed]);
    for (const result of decided.slice(2)) {
      expect(result.review).toBe(false);
      expect(result.crops).toHaveLength(1);
      expect(result.crops[0]!.width).toBe(PAGE.width);
    }
  });

  it('crops one top-left slide when a page fill and handout marks surround it', () => {
    const cells = cardSlots();
    const lone = page([full()], mark({
      drawings: [full()],
      texts: [
        title(cells[0]!, '한 장'),
        { x: 30, y: 14, width: 180, height: 11, text: '바닥글이 길다' },
        { x: cells[3]!.x + 8, y: cells[3]!.y + 4, width: 36, height: 10, text: 'p. 137' },
      ],
    }), 'one-up');
    const measured = measureGridPage(lone.marks, cells, PAGE);
    expect(measured.decision).toBe('lone-cell');
    expect(measured.loneCell).toBe(0);
    expect(measured.cells.map((cell) => cell.substantialTexts)).toEqual([1, 0, 0, 0]);
    expect(measured.dump).toContain('cell 0: texts=1');
    const decided = decide([gridPage(cells), gridPage(cells), lone]);
    expect(decided[2]!.review).toBe(false);
    expect(decided[2]!.crops).toHaveLength(1);
    expect(iou(decided[2]!.crops[0]!, cells[0]!)).toBeGreaterThan(0.85);
  });
});

function gridPage(cells: PdfBox[]) {
  return page(cells, mark({ texts: cells.map((cell, index) => title(cell, `s${index}`)) }), 'two-by-two');
}

function tightOffsetBox(cell: PdfBox, direction: 1 | -1): PdfBox {
  const grow = 171;
  return {
    x: cell.x + (direction < 0 ? -grow : 0) + 8,
    y: cell.y - 12,
    width: cell.width + grow,
    height: cell.height,
  };
}

function overlapRatio(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller <= 0 ? 0 : (width * height) / smaller;
}

function decide(pages: Array<{ crops: PdfBox[]; marks: PageMarks; layoutId: LayoutPresetId }>) {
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

function fixture(
  kind: 'grid' | 'grid-image' | 'grid-image-edge' | 'three' | 'plain' | 'plain-image' | 'wide' | 'lone' | 'lone-image' | 'odd-image' | 'tight' | 'picture-pair' | 'offset',
  cells: PdfBox[],
  wide: PdfBox[],
  odd: PdfBox[],
  tight: PdfBox[],
) {
  const texts = cells.map((cell, index) => title(cell, `s${index}`));
  if (kind === 'grid') return page(cells, mark({ texts }), 'two-by-two');
  if (kind === 'grid-image') return page(cells, mark({ texts, images: [full()] }), 'two-by-two');
  if (kind === 'grid-image-edge') {
    return page(cells, mark({
      texts: [
        texts[0]!,
        texts[1]!,
        { x: cells[2]!.x + 16, y: cells[2]!.y + 1, width: 64, height: 10, text: 'bottom left' },
        texts[3]!,
      ],
      images: [full()],
    }), 'two-by-two');
  }
  if (kind === 'three') {
    return page(cells, mark({
      texts: [texts[0]!, texts[1]!, texts[3]!, { x: cells[2]!.x + 8, y: cells[2]!.y + 4, width: 14, height: 9, text: '74' }],
      drawings: cells.map((cell) => ({ ...cell })),
    }), 'two-by-two');
  }
  if (kind === 'plain') {
    return page([full()], mark({
      texts: [title(cells[0]!, '제목'), title(cells[1]!, '오른쪽'), title(cells[2]!, '아래'), { x: 80, y: 250, width: 460, height: 16, text: 'across' }],
    }), 'one-up');
  }
  if (kind === 'plain-image') return page([full()], mark({ texts: [title(cells[0]!, '제목'), title(cells[3]!, '끝')], images: [full()] }), 'one-up');
  if (kind === 'wide') {
    return page(wide, mark({
      texts: [
        { x: 70, y: 360, width: 40, height: 12, text: 'a' },
        { x: 430, y: 360, width: 40, height: 12, text: 'b' },
        { x: 70, y: 110, width: 40, height: 12, text: 'c' },
        { x: 430, y: 110, width: 40, height: 12, text: 'd' },
      ],
      drawings: cells.map((cell) => ({ ...cell })),
    }), 'two-up-vertical');
  }
  if (kind === 'lone') return page([full()], mark({ texts: [title(cells[0]!, '한 장'), { x: 690, y: 4, width: 16, height: 10, text: '137' }] }), 'one-up');
  if (kind === 'lone-image') return page([full()], mark({ images: [{ ...cells[0]! }], texts: [title(cells[0]!, 'slide')] }), 'one-up');
  if (kind === 'odd-image') return page(odd, mark({ images: [full()], drawings: odd.map((box) => ({ ...box })) }), 'two-up-horizontal');
  if (kind === 'picture-pair') {
    return page([
      { x: 80, y: 40, width: 250, height: 140 },
      { x: 400, y: 48, width: 240, height: 150 },
    ], mark({ images: [full()] }), 'two-up-horizontal');
  }
  if (kind === 'offset') {
    return page(cells.map((cell) => ({ x: cell.x + 20, y: cell.y - 12, width: cell.width, height: cell.height })), mark({ texts }), 'two-by-two');
  }
  return page(tight, mark({ texts: [title(cells[0]!, 'left'), title(cells[1]!, 'Tacrine')] }), 'two-up-horizontal');
}

function iou(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const intersection = width * height;
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}

function page(crops: PdfBox[], marks: PageMarks, layoutId: LayoutPresetId) {
  return { crops, marks, layoutId };
}

function mark(partial: Partial<PageMarks>): PageMarks {
  return { texts: [], images: [], drawings: [], textKnown: true, ...partial };
}

function title(cell: PdfBox, text: string): TextMark {
  return { x: cell.x + 24, y: cell.y + 48, width: 72, height: 14, text };
}

function full(): PdfBox {
  return { x: 0, y: 0, width: PAGE.width, height: PAGE.height };
}

function cardSlots(): PdfBox[] {
  const margin = 28;
  const gutter = 18;
  const bottom = 36;
  const top = PAGE.height - margin;
  const cellW = (PAGE.width - margin * 2 - gutter) / 2;
  const cellH = (top - bottom - gutter) / 2;
  const slots: PdfBox[] = [];
  for (let row = 0; row < 2; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      slots.push({
        x: margin + column * (cellW + gutter),
        y: bottom + (1 - row) * (cellH + gutter),
        width: cellW,
        height: cellH,
      });
    }
  }
  return slots;
}
