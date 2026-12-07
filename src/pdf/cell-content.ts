import type { LayoutPresetId, PageBox, PdfBox } from '../types';
import { pdfBoxToVisualRect } from './grid';

export interface TextMark extends PdfBox {
  /** Raw text, used to ignore a page number that happens to sit on a cell. */
  text?: string;
}

export interface PageMarks {
  /** Text item boxes in PDF user space. Slide text inside a cell means the cell is not blank. */
  texts: TextMark[];
  images: PdfBox[];
  drawings: PdfBox[];
  /** False when text positions could not be read. A cell is then not called blank. */
  textKnown: boolean;
}

export interface ContentDecision {
  crops: PdfBox[];
  layoutId: LayoutPresetId;
  review: boolean;
  reason: string;
}

/**
 * Blank means no text, no image, and no drawing other than the cell's own frame.
 * A sparse title is text, so the cell stays. Dropped cells are named in the review reason.
 */
export function reconcilePageContent(
  crops: readonly PdfBox[],
  marks: PageMarks,
  pageBox: PageBox,
  layoutId: LayoutPresetId,
): ContentDecision {
  const page = { x: pageBox.x, y: pageBox.y, width: pageBox.width, height: pageBox.height };
  const regions = clusterSlideRegions(marks.drawings.concat(marks.images).filter((box) => passesSlideBox(box, pageBox) && cellHasContent(box, marks, pageBox)));
  const lone = regions[0];
  const outsideLone = lone ? bodyText(marks, pageBox).filter((text) => !textBelongsToCell(text, lone, pageBox)).length : 0;
  if (lone && regions.length === 1 && outsideLone <= 3 && (crops.length <= 1 || crops.every((crop) => coversMostOfPage(crop, pageBox)))) {
    return { crops: [lone], layoutId: 'one-up', review: false, reason: 'One slide card on this page, cropped to that card.' };
  }
  const oddRegions = regions[0] && regions[1] && regions.length === 2 ? pairIsOdd(regions[0], regions[1]) : false;
  if (oddRegions && (crops.length <= 2 || crops.every((crop) => coversMostOfPage(crop, pageBox)))) {
    return { crops: [page], layoutId: 'one-up', review: true, reason: 'These crops are wide, overlapping, or not a slide pair, so this page stays one slide and needs review.' };
  }

  const pageCrop = crops.length === 1 && crops[0] && coversMostOfPage(crops[0], pageBox);
  const blank = pageCrop ? [] : crops.filter((crop) => cellIsBlank(crop, marks, pageBox));
  const kept = pageCrop ? [...crops] : crops.filter((crop) => !cellIsBlank(crop, marks, pageBox));
  const droppedBlank = blank.length > 0 && crops.length > 1;
  if (kept.length === 0) {
    if (!pageHasContent(marks)) {
      return { crops: [], layoutId: 'one-up', review: true, reason: 'This page has no visible content, so review it.' };
    }
    return {
      crops: [page],
      layoutId: 'one-up',
      review: crops.length > 0,
      reason: crops.length > 0
        ? 'Grid cells looked empty but the page has content, so it stays one slide and needs review.'
        : 'This page is one slide.',
    };
  }
  if (kept.length === 2 && (pairIsOdd(kept[0]!, kept[1]!) || widePairHidesSlides(kept, marks, pageBox))) {
    return { crops: [page], layoutId: 'one-up', review: true, reason: 'These crops are wide, overlapping, or not a slide pair, so this page stays one slide and needs review.' };
  }
  if (kept.length === 1 && coversMostOfPage(kept[0]!, pageBox)) {
    return { crops: kept, layoutId: 'one-up', review: false, reason: 'This page is one slide.' };
  }
  if (droppedBlank) {
    const names = blank.map((crop) => cropLabel(crop, crops)).join(', ');
    return {
      crops: sortRowMajor(kept, pageBox),
      layoutId,
      review: false,
      reason: `Empty cell(s) ${names} were left out.`,
    };
  }
  return { crops: sortRowMajor(kept, pageBox), layoutId, review: false, reason: '' };
}

export function passesSlideBox(box: PdfBox, page: PageBox): boolean {
  const aspect = box.width / Math.max(1, box.height);
  const area = (box.width * box.height) / Math.max(1, page.width * page.height);
  const away = box.x >= page.x + 8
    && box.y >= page.y + 8
    && box.x + box.width <= page.x + page.width - 8
    && box.y + box.height <= page.y + page.height - 8;
  return box.width >= 180 && box.width <= 450
    && box.height >= 120 && box.height <= 320
    && aspect >= 1.15 && aspect <= 2.2
    && area < 0.6
    && away;
}

export function cellHasContent(cell: PdfBox, marks: PageMarks, pageBox: PageBox = cell): boolean {
  return !cellIsBlank(cell, marks, pageBox);
}

/** Slide text only. A page number, a running footer, or a label on the frame does not fill a cell. */
export function textBelongsToCell(text: TextMark, cell: PdfBox, page: PageBox): boolean {
  if (isPageChrome(text, page)) return false;
  const insetX = Math.min(14, cell.width * 0.08);
  const insetY = Math.min(14, cell.height * 0.08);
  return centerInside(text, {
    x: cell.x + insetX,
    y: cell.y + insetY,
    width: Math.max(1, cell.width - insetX * 2),
    height: Math.max(1, cell.height - insetY * 2),
  });
}

function cellIsBlank(cell: PdfBox, marks: PageMarks, page: PageBox): boolean {
  if (marks.texts.some((text) => textBelongsToCell(text, cell, page))) return false;
  if (marks.images.some((image) => !isOwnFrame(image, cell) && !isPageBackground(image, page) && interiorOverlap(image, cell))) return false;
  if (marks.drawings.some((drawing) => !isOwnFrame(drawing, cell) && !isPageBackground(drawing, page) && interiorOverlap(drawing, cell))) return false;
  if (!marks.textKnown) return false;
  return true;
}

function bodyText(marks: PageMarks, page: PageBox): TextMark[] {
  return marks.texts.filter((text) => !isPageChrome(text, page));
}

function isPageChrome(text: TextMark, page: PageBox): boolean {
  const label = text.text?.trim() ?? '';
  if (/^\d{1,4}$/.test(label) || /^\d{1,4}\s*[/|–-]\s*\d{1,4}$/.test(label)) return true;
  if (text.width > page.width * 0.62) return true;
  const cx = text.x + text.width / 2;
  const cy = text.y + text.height / 2;
  const margin = 18;
  return cx < page.x + margin || cx > page.x + page.width - margin || cy < page.y + margin || cy > page.y + page.height - margin;
}

function isPageBackground(drawing: PdfBox, page: PageBox): boolean {
  return drawing.width >= page.width * 0.9 && drawing.height >= page.height * 0.9;
}

function pageHasContent(marks: PageMarks): boolean {
  if (marks.texts.length > 0 || marks.images.length > 0) return true;
  return marks.drawings.some((drawing) => drawing.width * drawing.height > 800);
}

function isOwnFrame(drawing: PdfBox, cell: PdfBox): boolean {
  const overlap = overlapArea(drawing, cell);
  const drawingArea = Math.max(1, drawing.width * drawing.height);
  const cellArea = Math.max(1, cell.width * cell.height);
  return overlap / drawingArea > 0.8 && drawingArea / cellArea > 0.75;
}

function interiorOverlap(drawing: PdfBox, cell: PdfBox): boolean {
  const inset = {
    x: cell.x + cell.width * 0.08,
    y: cell.y + cell.height * 0.08,
    width: cell.width * 0.84,
    height: cell.height * 0.84,
  };
  return overlapArea(drawing, inset) > 12;
}

function widePairHidesSlides(crops: readonly PdfBox[], marks: PageMarks, pageBox: PageBox): boolean {
  const wide = crops.every((crop) => crop.width > pageBox.width * 0.58 && crop.width / Math.max(1, crop.height) > 2.15);
  if (!wide) return false;
  if (crops.some((crop) => cropHoldsTwoSlides(crop, marks))) return true;
  return !marks.textKnown && marks.images.length === 0;
}

function cropHoldsTwoSlides(crop: PdfBox, marks: PageMarks): boolean {
  if (crop.width / Math.max(1, crop.height) < 2.05 && crop.height / Math.max(1, crop.width) < 2.05) return false;
  const texts = marks.texts.filter((text) => centerInside(text, crop));
  const images = marks.images.filter((image) => overlapArea(image, crop) > image.width * image.height * 0.5);
  return splitAcross(crop, texts, true) || splitAcross(crop, images, false);
}

function splitAcross(crop: PdfBox, boxes: readonly PdfBox[], horizontal: boolean): boolean {
  if (boxes.length < 2) return false;
  const start = horizontal ? crop.x : crop.y;
  const span = horizontal ? crop.width : crop.height;
  const center = (box: PdfBox) => (horizontal ? box.x + box.width / 2 : box.y + box.height / 2);
  const left = boxes.some((box) => center(box) < start + span * 0.4);
  const right = boxes.some((box) => center(box) > start + span * 0.6);
  const middle = boxes.some((box) => {
    const value = center(box);
    return value >= start + span * 0.4 && value <= start + span * 0.6;
  });
  return left && right && !middle;
}

export function pairIsOdd(a: PdfBox, b: PdfBox): boolean {
  const overlapW = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapH = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlapW > 4 && overlapH > 4) return true;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  const areaRatio = Math.max(a.width * a.height, b.width * b.height) / Math.max(1, smaller);
  if (areaRatio > 1.45) return true;
  const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
  const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
  const row = gapY < 0 && -gapY > Math.min(a.height, b.height) * 0.75;
  const column = gapX < 0 && -gapX > Math.min(a.width, b.width) * 0.75;
  if (row === column) return true;
  const gutter = row ? gapX : gapY;
  return gutter < 6;
}

function clusterSlideRegions(boxes: readonly PdfBox[]): PdfBox[] {
  const groups: PdfBox[][] = [];
  for (const box of boxes) {
    const group = groups.find((items) => items.some((item) => {
      const smaller = Math.min(item.width * item.height, box.width * box.height);
      return smaller > 0 && overlapArea(item, box) / smaller >= 0.5;
    }));
    if (group) group.push(box);
    else groups.push([box]);
  }
  return groups.map((group) => unionBox(group));
}

function unionBox(boxes: readonly PdfBox[]): PdfBox {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const top = Math.max(...boxes.map((box) => box.y + box.height));
  return { x, y, width: right - x, height: top - y };
}

function coversMostOfPage(crop: PdfBox, pageBox: PageBox): boolean {
  return (crop.width * crop.height) / Math.max(1, pageBox.width * pageBox.height) > 0.85;
}

function centerInside(box: PdfBox, cell: PdfBox): boolean {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return x >= cell.x && x <= cell.x + cell.width && y >= cell.y && y <= cell.y + cell.height;
}

function overlapArea(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

function cropLabel(crop: PdfBox, crops: readonly PdfBox[]): string {
  const index = crops.indexOf(crop);
  return index >= 0 ? String(index + 1) : '?';
}

function sortRowMajor(crops: readonly PdfBox[], pageBox: PageBox): PdfBox[] {
  return [...crops].sort((a, b) => {
    const av = pdfBoxToVisualRect(a, pageBox);
    const bv = pdfBoxToVisualRect(b, pageBox);
    if (Math.abs(av.y - bv.y) > 8) return av.y - bv.y;
    return av.x - bv.x;
  });
}

export interface DocumentPage {
  crops: readonly PdfBox[];
  pageBox: PageBox;
  marks: PageMarks;
  layoutId: LayoutPresetId;
  review: boolean;
  reason: string;
}

/**
 * Once several pages share a 2×2, a later page with one filled cell uses that cell,
 * and a pair that does not land on those cells stays one flagged page.
 */
export function refineAgainstDocumentGrid(pages: readonly DocumentPage[]): ContentDecision[] {
  const template = gridTemplate(pages);
  return pages.map((page) => {
    if (page.review || !template) {
      return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
    }
    const cells = template.map((ratio) => ({
      x: page.pageBox.x + ratio.x * page.pageBox.width,
      y: page.pageBox.y + ratio.y * page.pageBox.height,
      width: ratio.width * page.pageBox.width,
      height: ratio.height * page.pageBox.height,
    }));
    if (page.crops.length === 1 && page.crops[0] && coversMostOfPage(page.crops[0], page.pageBox)) {
      const filled = cells.filter((cell) => cellHasContent(cell, page.marks, page.pageBox));
      const only = filled[0];
      const body = bodyText(page.marks, page.pageBox);
      if (filled.length === 1 && only && body.every((text) => textBelongsToCell(text, only, page.pageBox))) {
        return { crops: [only], layoutId: 'one-up', review: false, reason: 'One slide card on this page, cropped to that card.' };
      }
    }
    const left = page.crops[0];
    const right = page.crops[1];
    if (page.crops.length === 2 && left && right) {
      const cellWidth = medianOf(cells.map((cell) => cell.width));
      const matched = page.crops.every((crop) => cells.some((cell) => iou(crop, cell) >= 0.55));
      const widerThanGrid = left.width > cellWidth * 1.35 && right.width > cellWidth * 1.35;
      if (pairIsOdd(left, right) || (!matched && widerThanGrid)) {
        const pageCrop = { x: page.pageBox.x, y: page.pageBox.y, width: page.pageBox.width, height: page.pageBox.height };
        return { crops: [pageCrop], layoutId: 'one-up', review: true, reason: 'These crops are wide, overlapping, or not a slide pair, so this page stays one slide and needs review.' };
      }
    }
    return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
  });
}

function gridTemplate(pages: readonly DocumentPage[]): Array<{ x: number; y: number; width: number; height: number }> | undefined {
  const samples = pages.filter((page) => page.crops.length === 4 && page.crops.every((crop) => {
    const area = (crop.width * crop.height) / Math.max(1, page.pageBox.width * page.pageBox.height);
    return area > 0.06 && area < 0.45;
  }));
  if (samples.length < 2) return undefined;
  const ratios = samples.map((page) => sortRowMajor(page.crops, page.pageBox).map((crop) => ({
    x: (crop.x - page.pageBox.x) / page.pageBox.width,
    y: (crop.y - page.pageBox.y) / page.pageBox.height,
    width: crop.width / page.pageBox.width,
    height: crop.height / page.pageBox.height,
  })));
  return [0, 1, 2, 3].map((slot) => {
    const values = ratios.map((page) => page[slot]).filter((value): value is { x: number; y: number; width: number; height: number } => !!value);
    return {
      x: medianOf(values.map((value) => value.x)),
      y: medianOf(values.map((value) => value.y)),
      width: medianOf(values.map((value) => value.width)),
      height: medianOf(values.map((value) => value.height)),
    };
  });
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function iou(a: PdfBox, b: PdfBox): number {
  const intersection = overlapArea(a, b);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
