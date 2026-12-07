import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { detectVectorGrid, type VectorRect } from '../../src/pdf/vector-grid';
import { suggestVectorLayout } from '../../src/pdf/layout-detect';
import type { PageBox, PdfBox } from '../../src/types';

const PAGE: PageBox = { x: 0, y: 0, width: 728.5, height: 532.9 };

describe('vector slide cards', () => {
  it('reads a 2x2 handout from shadow fills and ignores inner rules', () => {
    const grid = detectVectorGrid(paintCards({ columns: 2, rows: 2, innerRule: true, shadow: true }), PAGE, true);
    expect(grid?.kind).toBe('grid');
    expect(grid?.columns).toBe(2);
    expect(grid?.rows).toBe(2);
    expect(grid?.crops).toHaveLength(4);
    expect(meanIoU(grid?.crops ?? [], cardSlots(2, 2))).toBeGreaterThanOrEqual(0.9);
    expect(grid?.crops.map((crop) => [crop.row, crop.column])).toEqual([[0, 0], [0, 1], [1, 0], [1, 1]]);
  });

  it('reads a 2x1 handout and leaves a text cover as one slide', () => {
    const twoUp = detectVectorGrid(paintCards({ columns: 2, rows: 1 }), PAGE, true);
    expect(twoUp).toMatchObject({ kind: 'grid', columns: 2, rows: 1 });
    expect(twoUp?.crops).toHaveLength(2);

    const cover = detectVectorGrid([], PAGE, true);
    expect(cover).toMatchObject({ kind: 'untouched', columns: 1, rows: 1 });
    expect(cover?.crops).toHaveLength(1);
    expect(cover?.crops[0]).toMatchObject({ width: PAGE.width, height: PAGE.height });
  });

  it('does not turn an inner frame line into an extra row', () => {
    const grid = detectVectorGrid(paintCards({ columns: 2, rows: 2, innerRule: true }), PAGE, true);
    expect(grid?.rows).toBe(2);
    expect(grid?.crops).toHaveLength(4);
  });

  it('skips the empty cell on a partial last page and sends the short grid to review', () => {
    const grid = detectVectorGrid(paintCards({ columns: 2, rows: 2, empty: [3] }), PAGE, false);
    expect(grid?.review).toBe(true);
    expect(grid?.crops).toHaveLength(3);
    expect(grid?.crops.map((crop) => [crop.row, crop.column])).toEqual([[0, 0], [0, 1], [1, 0]]);
    expect(meanIoU(grid?.crops ?? [], cardSlots(2, 2).filter((_, index) => index !== 3))).toBeGreaterThanOrEqual(0.9);
  });

  it('combines vector cards with cell-sized images and infers a fourth cell that has content', () => {
    const slots = cardSlots(2, 2);
    const vector = paintCards({ columns: 2, rows: 2, empty: [2, 3] });
    const images: VectorRect[] = [2, 3].map((index) => ({ ...slots[index]!, filled: true, stroked: false, source: 'image' }));
    const mixed = detectVectorGrid([...vector, ...images], PAGE, true);
    expect(mixed?.review).toBeUndefined();
    expect(mixed?.crops).toHaveLength(4);
    expect(meanIoU(mixed?.crops ?? [], slots)).toBeGreaterThanOrEqual(0.9);

    const three = paintCards({ columns: 2, rows: 2, empty: [3] });
    const crumb: VectorRect = {
      x: slots[3]!.x + 30,
      y: slots[3]!.y + 30,
      width: 180,
      height: 120,
      filled: true,
      stroked: false,
      source: 'image',
    };
    const inferred = detectVectorGrid([...three, crumb], PAGE, false);
    expect(inferred?.crops).toHaveLength(4);
    expect(inferred?.crops.some((crop) => crop.row === 1 && crop.column === 1)).toBe(true);
    expect(inferred?.review).toBeUndefined();
  });

  it('keeps a sparse title slide that has text and no inner fill', () => {
    const slots = cardSlots(2, 1);
    const full = paintCards({ columns: 2, rows: 1, empty: [1] });
    const frame: VectorRect = { ...slots[1]!, filled: true, stroked: true };
    const grid = detectVectorGrid(
      [...full, frame],
      PAGE,
      true,
      [{ x: slots[1]!.x + 24, y: slots[1]!.y + 80, width: 52, height: 14 }],
    );
    expect(grid?.crops).toHaveLength(2);
    expect(grid?.review).toBeUndefined();
    expect(grid?.crops.some((crop) => Math.abs(crop.x - slots[1]!.x) < 2)).toBe(true);
  });

  it('keeps a title page as one slide when there is no repeated card grid', () => {
    const bands: VectorRect[] = [
      { x: 80, y: 360, width: 520, height: 48, filled: true, stroked: false },
      { x: 80, y: 180, width: 400, height: 24, filled: true, stroked: false },
    ];
    const cover = detectVectorGrid(bands, PAGE, true);
    expect(cover).toMatchObject({ kind: 'untouched', columns: 1, rows: 1 });
    expect(cover?.review).toBeUndefined();
    expect(cover?.crops).toHaveLength(1);
    expect(cover?.crops[0]?.width).toBe(PAGE.width);
  });

  it('drops an empty frame instead of emitting a blank slide', () => {
    const slots = cardSlots(2, 2);
    const filled = paintCards({ columns: 2, rows: 2, empty: [3] });
    const emptyFrame: VectorRect = { ...slots[3]!, filled: true, stroked: true };
    const grid = detectVectorGrid([...filled, emptyFrame], PAGE, false);
    expect(grid?.crops).toHaveLength(3);
    expect(grid?.crops.some((crop) => crop.row === 1 && crop.column === 1)).toBe(false);
    expect(grid?.review).toBe(true);
  });

  it('crops a single slide cell instead of the whole page', () => {
    const slot = cardSlots(2, 2)[0]!;
    const grid = detectVectorGrid([{ ...slot, filled: true, stroked: true }, {
      x: slot.x + 18,
      y: slot.y + 18,
      width: slot.width - 36,
      height: slot.height - 36,
      filled: true,
      stroked: false,
    }], PAGE, false);
    expect(grid?.kind).toBe('untouched');
    expect(grid?.crops).toHaveLength(1);
    expect(grid?.crops[0]?.width).toBeLessThan(PAGE.width * 0.6);
    expect(grid?.review).toBeUndefined();
  });

  it('does not accept overlapping crops or a crop that covers two slides', () => {
    const slots = cardSlots(2, 2);
    const overlap = detectVectorGrid([
      { ...slots[0]!, width: slots[0]!.width + 80, filled: true, stroked: true },
      { ...slots[1]!, x: slots[1]!.x - 40, filled: true, stroked: true },
      { x: slots[0]!.x + 20, y: slots[0]!.y + 20, width: slots[0]!.width - 40, height: slots[0]!.height - 40, filled: true, stroked: false },
      { x: slots[1]!.x + 20, y: slots[1]!.y + 20, width: slots[1]!.width - 40, height: slots[1]!.height - 40, filled: true, stroked: false },
    ], PAGE, false);
    expect(overlap?.crops).toHaveLength(1);

    const wide = detectVectorGrid([
      { x: 28, y: 280, width: 670, height: 210, filled: true, stroked: true },
      { x: 28, y: 40, width: 670, height: 210, filled: true, stroked: true },
      { x: 46, y: 298, width: 300, height: 160, filled: true, stroked: false },
      { x: 380, y: 298, width: 300, height: 160, filled: true, stroked: false },
      { x: 46, y: 58, width: 300, height: 160, filled: true, stroked: false },
      { x: 380, y: 58, width: 300, height: 160, filled: true, stroked: false },
    ], PAGE, false);
    expect(wide?.crops.length === 4 || wide?.review === true || wide?.crops.length === 1).toBe(true);
    expect(wide?.crops.length === 2 && !wide?.review).toBe(false);
  });

  it('keeps padding inside the gutter midpoint', () => {
    const slots = cardSlots(2, 2);
    const grid = detectVectorGrid(slots.map((slot) => ({ ...slot, filled: true, stroked: true })), PAGE, false);
    const right = grid?.crops.find((crop) => crop.row === 0 && crop.column === 0);
    const neighbor = grid?.crops.find((crop) => crop.row === 0 && crop.column === 1);
    expect(right && neighbor).toBeTruthy();
    const gap = neighbor!.x - (right!.x + right!.width);
    expect(gap).toBeGreaterThan(0);
    const midpoint = right!.x + right!.width + gap / 2;
    expect(right!.x + right!.width).toBeLessThanOrEqual(midpoint + 0.01);
  });
});

describe('vector detection on a generated PDF', () => {
  it('detects 2x2, 2x1, a text cover, and a partial last page from drawing operators', async () => {
    const bytes = await lecturePdf();
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: bytes.slice() });
    try {
      const pdf = await task.promise;
      const twoByTwo = await suggestVectorLayout(pdf as never, 1, PAGE);
      const partial = await suggestVectorLayout(pdf as never, 2, PAGE);
      const twoByOne = await suggestVectorLayout(pdf as never, 3, PAGE);
      const cover = await suggestVectorLayout(pdf as never, 4, PAGE);
      expect(twoByTwo?.layoutId).toBe('two-by-two');
      expect(twoByTwo?.visualCropRects).toHaveLength(4);
      expect(partial?.visualCropRects).toHaveLength(3);
      expect(twoByOne?.layoutId).toBe('two-up-horizontal');
      expect(twoByOne?.visualCropRects).toHaveLength(2);
      expect(cover?.layoutId).toBe('one-up');
      expect(cover?.visualCropRects).toHaveLength(1);
      expect(cover?.reviewState).toBe('ready');
      const mixed = await suggestVectorLayout(pdf as never, 5, PAGE);
      expect(mixed?.layoutId).toBe('two-by-two');
      expect(mixed?.reviewState).toBe('ready');
      expect(mixed?.visualCropRects).toHaveLength(4);
    } finally {
      await task.destroy();
    }
  });
});

function paintCards(options: { columns: number; rows: number; empty?: number[]; innerRule?: boolean; shadow?: boolean }): VectorRect[] {
  const skip = new Set(options.empty ?? []);
  const rects: VectorRect[] = [];
  cardSlots(options.columns, options.rows).forEach((slot, index) => {
    if (skip.has(index)) return;
    if (options.shadow) {
      rects.push({ x: slot.x + 2.5, y: slot.y - 2, width: slot.width, height: slot.height, filled: true, stroked: false });
    }
    rects.push({ ...slot, filled: true, stroked: true });
    rects.push({
      x: slot.x + 18,
      y: slot.y + 18,
      width: slot.width - 36,
      height: slot.height - 36,
      filled: true,
      stroked: false,
    });
    if (options.innerRule) {
      rects.push({ x: slot.x + 30, y: slot.y + slot.height * 0.45, width: slot.width - 60, height: 1.2, filled: true, stroked: false });
    }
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

async function lecturePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  drawPage(pdf, 2, 2, []);
  drawPage(pdf, 2, 2, [3]);
  drawPage(pdf, 2, 1, []);
  const cover = pdf.addPage([PAGE.width, PAGE.height]);
  cover.drawText('Lecture title', { x: 80, y: 280, size: 36, font, color: rgb(0.1, 0.1, 0.15) });
  cover.drawText('A second line that must not become its own slide', { x: 80, y: 220, size: 16, font, color: rgb(0.2, 0.2, 0.25) });
  const mixed = pdf.addPage([PAGE.width, PAGE.height]);
  const slots = cardSlots(2, 2);
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ));
  const image = await pdf.embedPng(png);
  slots.forEach((slot, index) => {
    if (index < 2) {
      mixed.drawRectangle({ x: slot.x + 2.5, y: slot.y - 2, width: slot.width, height: slot.height, color: rgb(0.84, 0.84, 0.86) });
      mixed.drawRectangle({ x: slot.x, y: slot.y, width: slot.width, height: slot.height, borderColor: rgb(0.4, 0.4, 0.45), borderWidth: 1, color: rgb(1, 1, 1) });
      mixed.drawRectangle({ x: slot.x + 18, y: slot.y + 18, width: slot.width - 36, height: slot.height - 36, color: rgb(0.2, 0.32, 0.55) });
      return;
    }
    mixed.drawImage(image, { x: slot.x, y: slot.y, width: slot.width, height: slot.height });
  });
  return pdf.save();
}

function drawPage(pdf: PDFDocument, columns: number, rows: number, empty: number[]): void {
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const skip = new Set(empty);
  cardSlots(columns, rows).forEach((slot, index) => {
    page.drawRectangle({ x: slot.x + 2.5, y: slot.y - 2, width: slot.width, height: slot.height, color: rgb(0.84, 0.84, 0.86) });
    page.drawRectangle({
      x: slot.x,
      y: slot.y,
      width: slot.width,
      height: slot.height,
      color: rgb(1, 1, 1),
      borderColor: rgb(0.75, 0.75, 0.78),
      borderWidth: 1,
    });
    if (skip.has(index)) return;
    page.drawRectangle({
      x: slot.x + 18,
      y: slot.y + 18,
      width: slot.width - 36,
      height: slot.height - 36,
      color: rgb(0.2, 0.32, 0.55),
    });
    page.drawRectangle({
      x: slot.x + 30,
      y: slot.y + slot.height * 0.45,
      width: slot.width - 60,
      height: 1.2,
      color: rgb(0.3, 0.3, 0.3),
    });
  });
}

function meanIoU(actual: readonly PdfBox[], expected: readonly PdfBox[]): number {
  const used = new Set<number>();
  let sum = 0;
  for (const box of actual) {
    let best = 0;
    let bestIndex = -1;
    expected.forEach((candidate, index) => {
      if (used.has(index)) return;
      const score = iou(box, candidate);
      if (score > best) {
        best = score;
        bestIndex = index;
      }
    });
    if (bestIndex >= 0) used.add(bestIndex);
    sum += best;
  }
  return sum / Math.max(1, actual.length);
}

function iou(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  const intersection = Math.max(0, width) * Math.max(0, height);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
