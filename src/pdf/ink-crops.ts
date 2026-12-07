import type { LayoutPresetId, PageBox, PdfBox } from '../types';
import { pdfBoxToVisualRect, visualPageSize, visualRectToPdfBox } from './grid';

const INK_GRAY = 246;
const BLANK_CELL_INK = 0.015;

export interface InkCropDecision {
  crops: PdfBox[];
  layoutId: LayoutPresetId;
  review: boolean;
  reason: string;
}

/**
 * Pixel ink is only a backup. The app decides blank cells from text items,
 * images, and drawings in cell-content.ts, because a pdf.js render can omit
 * text and make a full slide look empty.
 */
/** True when a finished render is under 0.5% non-white. Do not use this on a page that has text. */
export function renderedPageIsBlank(imageData: ImageData): boolean {
  return inkFraction(imageData, { x: 0, y: 0, width: imageData.width, height: imageData.height }, 0) < 0.005;
}

export function refineCropsWithInk(
  crops: readonly PdfBox[],
  imageData: ImageData,
  pageBox: PageBox,
  layoutId: LayoutPresetId,
): InkCropDecision {
  const page = { x: pageBox.x, y: pageBox.y, width: pageBox.width, height: pageBox.height };
  const inkOnPage = inkFraction(imageData, { x: 0, y: 0, width: imageData.width, height: imageData.height }, 0.02);
  if (inkOnPage < 0.004) {
    return { crops: [], layoutId: 'one-up', review: true, reason: 'This page has no visible content, so review it.' };
  }

  const kept = crops.filter((crop) => !isBlankCrop(crop, imageData, pageBox));
  if (crops.length >= 2 && kept.length === 1) {
    return { crops: kept, layoutId: 'one-up', review: false, reason: 'One slide has content, so this page is cropped to that cell.' };
  }
  if (crops.length >= 2 && kept.length === 2 && pairIsOdd(kept[0]!, kept[1]!)) {
    return { crops: [page], layoutId: 'one-up', review: true, reason: 'These two crops are not a slide pair, so this page stays one slide and needs review.' };
  }
  if (crops.length >= 2 && kept.length < crops.length) {
    return {
      crops: kept,
      layoutId,
      review: true,
      reason: `A blank cell was dropped (${kept.length} of ${crops.length} kept), so review this page.`,
    };
  }
  if (crops.length === 1 && coversMostOfPage(crops[0]!, pageBox)) {
    const lone = loneInkCell(imageData, pageBox);
    if (lone) {
      return { crops: [lone], layoutId: 'one-up', review: false, reason: 'One slide card on this page, cropped to that card.' };
    }
  }
  if (crops.length === 0) {
    return { crops: [page], layoutId: 'one-up', review: false, reason: 'This page is one slide.' };
  }
  return { crops: kept.length > 0 ? kept : [page], layoutId, review: false, reason: '' };
}

function isBlankCrop(crop: PdfBox, imageData: ImageData, pageBox: PageBox): boolean {
  return inkFraction(imageData, analysisRectForCrop(crop, pageBox, imageData), 0.14) < BLANK_CELL_INK;
}

function coversMostOfPage(crop: PdfBox, pageBox: PageBox): boolean {
  return (crop.width * crop.height) / Math.max(1, pageBox.width * pageBox.height) > 0.72;
}

function pairIsOdd(a: PdfBox, b: PdfBox): boolean {
  const overlap = overlapArea(a, b);
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  if (smaller > 0 && overlap / smaller > 0.02) return true;
  const areaRatio = Math.max(a.width * a.height, b.width * b.height) / Math.max(1, smaller);
  if (areaRatio > 1.45) return true;
  const dx = Math.abs(a.x + a.width / 2 - (b.x + b.width / 2));
  const dy = Math.abs(a.y + a.height / 2 - (b.y + b.height / 2));
  const alignedX = dx < Math.min(a.width, b.width) * 0.35;
  const alignedY = dy < Math.min(a.height, b.height) * 0.35;
  return !alignedX && !alignedY;
}

function loneInkCell(imageData: ImageData, pageBox: PageBox): PdfBox | undefined {
  const bounds = inkBounds(imageData);
  if (!bounds) return undefined;
  const fraction = (bounds.width * bounds.height) / Math.max(1, imageData.width * imageData.height);
  if (fraction < 0.08 || fraction > 0.7) return undefined;
  const padX = bounds.width * 0.06;
  const padY = bounds.height * 0.06;
  const padded = {
    x: Math.max(0, bounds.x - padX),
    y: Math.max(0, bounds.y - padY),
    width: Math.min(imageData.width, bounds.width + padX * 2),
    height: Math.min(imageData.height, bounds.height + padY * 2),
  };
  return analysisRectToPdf(padded, pageBox, imageData);
}

function inkBounds(imageData: ImageData): PdfBox | undefined {
  const { width, height, data } = imageData;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const alpha = data[offset + 3] ?? 255;
      const gray = ((data[offset] ?? 255) + (data[offset + 1] ?? 255) + (data[offset + 2] ?? 255)) / 3;
      if (alpha <= 8 || gray >= INK_GRAY) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + 1 > maxX) maxX = x + 1;
      if (y + 1 > maxY) maxY = y + 1;
    }
  }
  if (maxX <= minX || maxY <= minY) return undefined;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function inkFraction(imageData: ImageData, rect: PdfBox, inset: number): number {
  const { width, height, data } = imageData;
  const x0 = clamp(Math.floor(rect.x + rect.width * inset), 0, Math.max(0, width - 1));
  const y0 = clamp(Math.floor(rect.y + rect.height * inset), 0, Math.max(0, height - 1));
  const x1 = clamp(Math.ceil(rect.x + rect.width * (1 - inset)), x0 + 1, width);
  const y1 = clamp(Math.ceil(rect.y + rect.height * (1 - inset)), y0 + 1, height);
  let ink = 0;
  let total = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const offset = (y * width + x) * 4;
      const alpha = data[offset + 3] ?? 255;
      const gray = ((data[offset] ?? 255) + (data[offset + 1] ?? 255) + (data[offset + 2] ?? 255)) / 3;
      total += 1;
      if (alpha > 8 && gray < INK_GRAY) ink += 1;
    }
  }
  return total === 0 ? 0 : ink / total;
}

function analysisRectForCrop(crop: PdfBox, pageBox: PageBox, imageData: ImageData): PdfBox {
  const visual = pdfBoxToVisualRect(crop, pageBox);
  const size = visualPageSize(pageBox, pageBox.rotation ?? 0);
  return {
    x: (visual.x / Math.max(1, size.width)) * imageData.width,
    y: (visual.y / Math.max(1, size.height)) * imageData.height,
    width: (visual.width / Math.max(1, size.width)) * imageData.width,
    height: (visual.height / Math.max(1, size.height)) * imageData.height,
  };
}

function analysisRectToPdf(rect: PdfBox, pageBox: PageBox, imageData: ImageData): PdfBox {
  const size = visualPageSize(pageBox, pageBox.rotation ?? 0);
  return visualRectToPdfBox({
    x: (rect.x / Math.max(1, imageData.width)) * size.width,
    y: (rect.y / Math.max(1, imageData.height)) * size.height,
    width: (rect.width / Math.max(1, imageData.width)) * size.width,
    height: (rect.height / Math.max(1, imageData.height)) * size.height,
  }, pageBox);
}

function overlapArea(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
