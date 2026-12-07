import { describe, expect, it } from 'vitest';
import { suggestLayoutFromImage } from '../../src/pdf/layout-detect';
import { finalizeDetectedLayout, type ProjectionLayoutDetection } from '../../src/pdf/projection-detect';
import { createPagePlan } from '../../src/pdf/grid';
import { omitBlankManualCells } from '../../src/pdf/card-grid';
import type { PageBox, PdfBox } from '../../src/types';

const PAGE: PageBox = { x: 0, y: 0, width: 728.5, height: 532.9 };

describe('light-gray handout grids', () => {
  it('keeps the same 2x2 frame crops at every analysis width, including former DPR sizes', () => {
    const expected = cardFrames({ columns: 2, rows: 2, empty: [] });
    const results = [360, 720, 1080, 1400].map((width) => ({ width, suggestion: detectPainted(paintHandout({ width, columns: 2, rows: 2, borderGray: 200 })) }));
    for (const { suggestion } of results) {
      expect(suggestion.layoutId).toBe('two-by-two');
      expect(suggestion.reviewState).toBe('ready');
      expect(suggestion.visualCropRects).toHaveLength(4);
      expect(meanIoU(suggestion.visualCropRects, expected.map((frame) => toVisual(frame, PAGE)))).toBeGreaterThanOrEqual(0.9);
    }
    expect(results.map((result) => result.suggestion.layoutId)).toEqual(['two-by-two', 'two-by-two', 'two-by-two', 'two-by-two']);
  });

  it.each([
    { gray: 140, label: 'darker light-gray' },
    { gray: 230, label: 'pale light-gray' },
  ])('detects a $label 1px border instead of text bounds', ({ gray }) => {
    const expected = cardFrames({ columns: 2, rows: 2, empty: [] });
    const suggestion = detectPainted(paintHandout({ width: 1400, columns: 2, rows: 2, borderGray: gray, textInset: 0.18 }));
    expect(suggestion.layoutId).toBe('two-by-two');
    expect(suggestion.reviewState).toBe('ready');
    expect(meanIoU(suggestion.visualCropRects, expected.map((frame) => toVisual(frame, PAGE)))).toBeGreaterThanOrEqual(0.9);
    const textBounds = expected.map((frame) => inset(frame, 0.18));
    expect(meanIoU(suggestion.visualCropRects, textBounds.map((frame) => toVisual(frame, PAGE)))).toBeLessThan(0.75);
  });

  it.each([1, 2, 3])('skips %i empty card slots', (emptyCount) => {
    const empty = [3, 2, 1, 0].slice(0, emptyCount);
    const suggestion = detectPainted(paintHandout({ width: 1200, columns: 2, rows: 2, borderGray: 186, empty }));
    expect(suggestion.reviewState).toBe('review-needed');
    expect(suggestion.visualCropRects).toHaveLength(4 - emptyCount);
    const expected = cardFrames({ columns: 2, rows: 2, empty }).map((frame) => toVisual(frame, PAGE));
    expect(meanIoU(suggestion.visualCropRects, expected)).toBeGreaterThanOrEqual(0.9);
  });

  it('detects 2-up horizontal, 2-up vertical, borderless images, and one-up pages', () => {
    const sideBySide = detectPainted(paintHandout({ width: 1100, columns: 2, rows: 1, borderGray: 190 }));
    expect(sideBySide).toMatchObject({ layoutId: 'two-up-horizontal', reviewState: 'ready' });
    expect(sideBySide.visualCropRects).toHaveLength(2);
    expect(meanIoU(sideBySide.visualCropRects, cardFrames({ columns: 2, rows: 1, empty: [] }).map((frame) => toVisual(frame, PAGE)))).toBeGreaterThanOrEqual(0.9);

    const stacked = detectPainted(paintHandout({ width: 1100, columns: 1, rows: 2, borderGray: 190 }));
    expect(stacked).toMatchObject({ layoutId: 'two-up-vertical', reviewState: 'ready' });
    expect(stacked.visualCropRects).toHaveLength(2);

    const borderless = detectPainted(paintHandout({ width: 1100, columns: 2, rows: 2, borderGray: 255, borderless: true }));
    expect(borderless).toMatchObject({ layoutId: 'two-by-two', reviewState: 'ready' });
    expect(meanIoU(borderless.visualCropRects, cardFrames({ columns: 2, rows: 2, empty: [] }).map((frame) => toVisual(frame, PAGE)))).toBeGreaterThanOrEqual(0.9);

    const fullBleed = detectPainted(paintFullBleed(900));
    expect(fullBleed).toMatchObject({ layoutId: 'one-up', reviewState: 'ready' });
    expect(fullBleed.visualCropRects).toHaveLength(1);

    const textPage = detectPainted(paintTextPage(1000));
    expect(textPage.layoutId).toBe('one-up');
    expect(textPage.visualCropRects.length).toBeLessThanOrEqual(1);
  });

  it('marks review-needed when detected crops leave about half the ink behind', () => {
    const width = 200;
    const height = 100;
    const data = new Uint8ClampedArray(width * height * 4);
    fill(data, 30);
    const image = imageData(width, height, data);
    const half: ProjectionLayoutDetection = {
      source: 'projection-profile',
      outcome: 'detected-grid',
      layoutId: 'two-up-horizontal',
      confidence: 'high',
      score: 0.9,
      columns: 2,
      rows: 1,
      warnings: [],
      cropRects: [{
        x: 0,
        y: 0,
        width: PAGE.width / 2,
        height: PAGE.height,
        analysisRect: { x: 0, y: 0, width: width / 2, height },
        order: 1,
        label: '1',
        row: 0,
        column: 0,
      }],
      reason: 'right column only',
    };
    const gated = finalizeDetectedLayout(half, image);
    expect(gated.confidence).toBe('review-needed');
    expect(gated.outcome).toBe('review-needed');
    expect(gated.warnings.some((warning) => warning.code === 'low-coverage')).toBe(true);
    const full = finalizeDetectedLayout({
      ...half,
      columns: 1,
      cropRects: [{ ...half.cropRects[0]!, width: PAGE.width, analysisRect: { x: 0, y: 0, width, height } }],
    }, image);
    expect(full.confidence).toBe('high');
  });

  it('drops blank cells when a manual 2x2 grid is applied', () => {
    const image = paintHandout({ width: 1000, columns: 2, rows: 2, borderGray: 200, empty: [3] });
    const manual = createPagePlan(0, PAGE, 'two-by-two', 'high', 'User selected 2×2.', 1);
    const filtered = omitBlankManualCells(manual, image);
    expect(manual.cropBoxes).toHaveLength(4);
    expect(filtered.cropBoxes.length).toBeLessThan(4);
    expect(filtered.cropBoxes.length).toBeGreaterThan(0);
  });
});

function detectPainted(image: ImageData) {
  return suggestLayoutFromImage(image, PAGE);
}

interface PaintOptions {
  width: number;
  columns: number;
  rows: number;
  borderGray: number;
  empty?: number[];
  textInset?: number;
  borderless?: boolean;
}

function paintHandout(options: PaintOptions): ImageData {
  const height = Math.round(options.width * (PAGE.height / PAGE.width));
  const data = new Uint8ClampedArray(options.width * height * 4);
  fill(data, 255);
  const scale = options.width / PAGE.width;
  const frames = cardFrames({ columns: options.columns, rows: options.rows, empty: [] });
  const empty = new Set(options.empty ?? []);
  const pageHeight = PAGE.height;
  frames.forEach((frame, index) => {
    const pixel = pdfToCanvas(frame, pageHeight, scale);
    drawRect(data, options.width, offset(pixel, 3 * scale, 2 * scale), 214);
    drawRect(data, options.width, pixel, empty.has(index) ? 255 : 248);
    if (!options.borderless) strokeRect(data, options.width, pixel, options.borderGray);
    if (empty.has(index)) return;
    const insetRatio = options.textInset ?? 0.06;
    const content = inset(pixel, insetRatio);
    drawRect(data, options.width, content, 36 + (index * 28) % 80);
    for (let line = 0; line < 5; line += 1) {
      const y = Math.round(content.y + 8 + line * Math.max(6, content.height * 0.12));
      drawRect(data, options.width, { x: content.x + 4, y, width: content.width * 0.72, height: 2 }, 20);
    }
  });
  const footerTop = height - Math.round(22 * scale);
  drawRect(data, options.width, { x: Math.round(28 * scale), y: footerTop, width: Math.round(180 * scale), height: Math.max(2, Math.round(8 * scale)) }, 40);
  return imageData(options.width, height, data);
}

function paintFullBleed(width: number): ImageData {
  const height = Math.round(width * (PAGE.height / PAGE.width));
  const data = new Uint8ClampedArray(width * height * 4);
  fill(data, 255);
  drawRect(data, width, { x: 0, y: 0, width, height }, 48);
  return imageData(width, height, data);
}

function paintTextPage(width: number): ImageData {
  const height = Math.round(width * (PAGE.height / PAGE.width));
  const data = new Uint8ClampedArray(width * height * 4);
  fill(data, 255);
  const left = Math.round(width * 0.12);
  const textWidth = Math.round(width * 0.76);
  for (let line = 0; line < 18; line += 1) {
    const y = Math.round(height * 0.12 + line * height * 0.04);
    drawRect(data, width, { x: left, y, width: textWidth, height: 2 }, 30);
  }
  return imageData(width, height, data);
}

function cardFrames(input: { columns: number; rows: number; empty: number[] }): PdfBox[] {
  const margin = 28;
  const gutter = 18;
  const footer = 36;
  const gridBottom = 28 + footer;
  const gridTop = PAGE.height - margin;
  const gridLeft = margin;
  const gridRight = PAGE.width - margin;
  const cellW = (gridRight - gridLeft - gutter * (input.columns - 1)) / input.columns;
  const cellH = (gridTop - gridBottom - gutter * (input.rows - 1)) / input.rows;
  const frames: PdfBox[] = [];
  const skip = new Set(input.empty);
  let index = 0;
  for (let row = 0; row < input.rows; row += 1) {
    for (let column = 0; column < input.columns; column += 1) {
      const pdfX = gridLeft + column * (cellW + gutter);
      const pdfY = gridBottom + (input.rows - 1 - row) * (cellH + gutter);
      if (!skip.has(index)) {
        frames.push({ x: pdfX, y: pdfY, width: cellW, height: cellH });
      }
      index += 1;
    }
  }
  return frames;
}

function toVisual(pdf: PdfBox, page: PageBox): PdfBox {
  return {
    x: pdf.x - page.x,
    y: page.y + page.height - (pdf.y + pdf.height) - page.y,
    width: pdf.width,
    height: pdf.height,
  };
}

function pdfToCanvas(box: PdfBox, pageHeight: number, scale: number): PdfBox {
  return {
    x: box.x * scale,
    y: (pageHeight - (box.y + box.height)) * scale,
    width: box.width * scale,
    height: box.height * scale,
  };
}

function offset(box: PdfBox, dx: number, dy: number): PdfBox {
  return { x: box.x + dx, y: box.y + dy, width: box.width, height: box.height };
}

function inset(box: PdfBox, ratio: number): PdfBox {
  const dx = box.width * ratio;
  const dy = box.height * ratio;
  return { x: box.x + dx, y: box.y + dy, width: box.width - dx * 2, height: box.height - dy * 2 };
}

function fill(data: Uint8ClampedArray, gray: number): void {
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = gray;
    data[offset + 1] = gray;
    data[offset + 2] = gray;
    data[offset + 3] = 255;
  }
}

function drawRect(data: Uint8ClampedArray, width: number, box: PdfBox, gray: number): void {
  const height = data.length / 4 / width;
  const x0 = clamp(Math.floor(box.x), 0, width);
  const y0 = clamp(Math.floor(box.y), 0, height);
  const x1 = clamp(Math.ceil(box.x + box.width), 0, width);
  const y1 = clamp(Math.ceil(box.y + box.height), 0, height);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const offset = (y * width + x) * 4;
      data[offset] = gray;
      data[offset + 1] = gray;
      data[offset + 2] = gray;
    }
  }
}

function strokeRect(data: Uint8ClampedArray, width: number, box: PdfBox, gray: number): void {
  const x0 = Math.round(box.x);
  const y0 = Math.round(box.y);
  const x1 = Math.round(box.x + box.width);
  const y1 = Math.round(box.y + box.height);
  for (let x = x0; x <= x1; x += 1) {
    setPixel(data, width, x, y0, gray);
    setPixel(data, width, x, y1, gray);
  }
  for (let y = y0; y <= y1; y += 1) {
    setPixel(data, width, x0, y, gray);
    setPixel(data, width, x1, y, gray);
  }
}

function setPixel(data: Uint8ClampedArray, width: number, x: number, y: number, gray: number): void {
  const height = data.length / 4 / width;
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const offset = (y * width + x) * 4;
  data[offset] = gray;
  data[offset + 1] = gray;
  data[offset + 2] = gray;
}

function imageData(width: number, height: number, data: Uint8ClampedArray): ImageData {
  return { width, height, data, colorSpace: 'srgb' } as ImageData;
}

function meanIoU(actual: readonly PdfBox[], expected: readonly PdfBox[]): number {
  if (actual.length === 0 || expected.length === 0) return 0;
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
  return sum / actual.length;
}

function iou(a: PdfBox, b: PdfBox): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
