import { createCanvas } from 'canvas';
import { degrees, PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { convertPdfSlides } from '../../src/pdf/convert';
import { applyCropBoxOverride, buildConversionPlan, createDetectedPagePlan, createPagePlan } from '../../src/pdf/grid';
import { suggestLayoutForPdfPage } from '../../src/pdf/layout-detect';
import type { PageBox, PdfBox } from '../../src/types';

const PAGE_W = 728.5;
const PAGE_H = 532.9;

describe('embedded image cells and export size', () => {
  it('uses image boxes as cells, skips empty slots, and stays stable across DPR', async () => {
    const bytes = await handoutPdf({ empty: [3], rotation: 0 });
    const plans = [];
    for (const ratio of [1, 2, 3]) {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: ratio });
      plans.push(await detectPage(bytes, { x: 0, y: 0, width: PAGE_W, height: PAGE_H }));
    }
    for (const plan of plans) {
      expect(plan.layoutId).toBe('two-by-two');
      expect(plan.reviewState).toBe('review-needed');
      expect(plan.cropBoxes).toHaveLength(3);
      expect(meanIoU(plan.cropBoxes, expectedImageBoxes([3]))).toBeGreaterThanOrEqual(0.9);
    }
    expect(plans[0]!.cropBoxes.map((crop) => [crop.x, crop.y, crop.width, crop.height].join(','))).toEqual(
      plans[1]!.cropBoxes.map((crop) => [crop.x, crop.y, crop.width, crop.height].join(',')),
    );
    expect(plans[1]!.cropBoxes.map((crop) => [crop.x, crop.y, crop.width, crop.height].join(','))).toEqual(
      plans[2]!.cropBoxes.map((crop) => [crop.x, crop.y, crop.width, crop.height].join(',')),
    );
  });

  it('reads a /Rotate page as a 2x2 grid in the upright view', async () => {
    const bytes = await handoutPdf({ empty: [], rotation: 90 });
    const plan = await detectPage(bytes, { x: 0, y: 0, width: PAGE_W, height: PAGE_H, rotation: 90 });
    expect(plan.layoutId).toBe('two-by-two');
    expect(plan.reviewState).toBe('ready');
    expect(plan.cropBoxes).toHaveLength(4);
    expect(meanIoU(plan.cropBoxes, expectedImageBoxes([]))).toBeGreaterThanOrEqual(0.9);
  });

  it('keeps a split of four image crops within 1.2x the source size', async () => {
    const bytes = await handoutPdf({ empty: [], rotation: 0, noisy: true });
    const plan = await detectPage(bytes, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
    expect(plan.cropBoxes.length).toBeGreaterThanOrEqual(3);
    const conversion = buildConversionPlan('handout.pdf', [plan], bytes.byteLength);
    const result = await convertPdfSlides(bytes, conversion);
    expect(result.outputPageCount).toBe(plan.cropBoxes.length);
    expect(result.bytes.byteLength).toBeLessThanOrEqual(bytes.byteLength * 1.2);
    expect(result.sourceHashBefore).toBe(result.sourceHashAfter);
  });

  it('copies a shared image once when several pages are cropped', async () => {
    const pdf = await PDFDocument.create();
    const png = noisyPng(420, 300, 9);
    const image = await pdf.embedPng(png);
    const pageBox = { x: 0, y: 0, width: PAGE_W, height: PAGE_H };
    for (let index = 0; index < 2; index += 1) {
      const page = pdf.addPage([PAGE_W, PAGE_H]);
      page.drawImage(image, { x: 36, y: 150, width: 300, height: 220 });
      page.drawImage(image, { x: 390, y: 150, width: 300, height: 220 });
    }
    const bytes = await pdf.save();
    const crops = [
      { x: 36, y: 150, width: 300, height: 220 },
      { x: 390, y: 150, width: 300, height: 220 },
    ];
    const pages = [0, 1].map((pageIndex) => applyCropBoxOverride(createPagePlan(pageIndex, pageBox, 'two-up-horizontal'), {
      cropBoxes: crops.map((crop, order) => ({
        ...crop,
        left: crop.x,
        bottom: crop.y,
        pageIndex,
        pageNumber: pageIndex + 1,
        order: order + 1,
        label: String(order + 1),
        row: 0,
        column: order,
      })),
      reason: 'Two shared images.',
    }));
    const result = await convertPdfSlides(bytes, buildConversionPlan('shared.pdf', pages, bytes.byteLength));
    expect(result.outputPageCount).toBe(4);
    expect(result.bytes.byteLength).toBeLessThan(bytes.byteLength * 1.8);
  });
});

async function detectPage(bytes: Uint8Array, pageBox: PageBox) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const pdf = await task.promise;
    const blank = {
      width: 32,
      height: 24,
      data: new Uint8ClampedArray(32 * 24 * 4).fill(255),
      colorSpace: 'srgb',
    } as ImageData;
    const suggestion = await suggestLayoutForPdfPage(pdf as never, 1, blank, pageBox);
    return createDetectedPagePlan(0, pageBox, {
      layoutId: suggestion.layoutId,
      ...(suggestion.grid ? { grid: suggestion.grid } : {}),
      confidence: suggestion.confidence,
      ...(suggestion.reviewState ? { reviewState: suggestion.reviewState } : {}),
      reason: suggestion.reason,
      score: suggestion.score,
      source: 'projection-profile',
      detection: suggestion.detection,
      visualCropRects: suggestion.visualCropRects,
    });
  } finally {
    await task.destroy();
  }
}

function expectedImageBoxes(empty: number[]): PdfBox[] {
  const frames = cardSlots();
  return frames.filter((_, index) => !empty.includes(index)).map((slot) => ({
    x: slot.x + 1,
    y: slot.y + 1,
    width: slot.width - 2,
    height: slot.height - 2,
  }));
}

function cardSlots(): PdfBox[] {
  const margin = 28;
  const gutter = 18;
  const footer = 36;
  const gridBottom = 28 + footer;
  const gridTop = PAGE_H - margin;
  const cellW = (PAGE_W - margin * 2 - gutter) / 2;
  const cellH = (gridTop - gridBottom - gutter) / 2;
  const slots: PdfBox[] = [];
  for (let row = 0; row < 2; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      slots.push({
        x: margin + column * (cellW + gutter),
        y: gridBottom + (1 - row) * (cellH + gutter),
        width: cellW,
        height: cellH,
      });
    }
  }
  return slots;
}

async function handoutPdf(options: { empty: number[]; rotation: 0 | 90; noisy?: boolean }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  if (options.rotation) page.setRotation(degrees(options.rotation));
  const empty = new Set(options.empty);
  const slots = cardSlots();
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]!;
    if (empty.has(index)) continue;
    const png = options.noisy ? noisyPng(520, 360, index + 1) : flatPng(48, 36, 40 + index * 30);
    const image = await pdf.embedPng(png);
    page.drawImage(image, { x: slot.x + 1, y: slot.y + 1, width: slot.width - 2, height: slot.height - 2 });
  }
  return pdf.save();
}

function flatPng(width: number, height: number, gray: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = `rgb(${gray}, ${gray}, ${gray})`;
  context.fillRect(0, 0, width, height);
  return new Uint8Array(canvas.toBuffer('image/png'));
}

function noisyPng(width: number, height: number, seed: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  let state = (seed * 9973) >>> 0;
  for (let index = 0; index < image.data.length; index += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image.data[index] = state & 255;
    image.data[index + 1] = (state >>> 8) & 255;
    image.data[index + 2] = (state >>> 16) & 255;
    image.data[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return new Uint8Array(canvas.toBuffer('image/png'));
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
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
