import type { LayoutPresetId, PageBox, PdfBox } from '../types';
import { pdfBoxToVisualRect } from './grid';

export interface PageMarks {
  /** Text item boxes in PDF user space. Any text inside a cell means the cell is not blank. */
  texts: PdfBox[];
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
  const slide = marks.drawings.concat(marks.images).filter((box) => passesSlideBox(box, pageBox) && cellHasContent(box, marks));
  const lone = slide[0];
  const textOutsideLone = lone ? marks.texts.filter((text) => !centerInside(text, lone)).length : 0;
  if (lone && slide.length === 1 && textOutsideLone === 0 && (crops.length <= 1 || crops.every((crop) => coversMostOfPage(crop, pageBox)))) {
    return { crops: [lone], layoutId: 'one-up', review: false, reason: 'One slide card on this page, cropped to that card.' };
  }

  const pageCrop = crops.length === 1 && crops[0] && coversMostOfPage(crops[0], pageBox);
  const blank = pageCrop ? [] : crops.filter((crop) => cellIsBlank(crop, marks));
  const kept = pageCrop ? [...crops] : crops.filter((crop) => !cellIsBlank(crop, marks));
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
    if (hasSeparatedRegions(marks, pageBox)) {
      return { crops: [page], layoutId: 'one-up', review: true, reason: 'This page has more than one slide region, so it stays one slide and needs review.' };
    }
    return { crops: kept, layoutId: 'one-up', review: false, reason: 'This page is one slide.' };
  }
  if (droppedBlank) {
    const names = blank.map((crop) => cropLabel(crop, crops)).join(', ');
    return {
      crops: sortRowMajor(kept, pageBox),
      layoutId,
      review: true,
      reason: `Empty cell(s) ${names} were left out, so review this page.`,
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

export function cellHasContent(cell: PdfBox, marks: PageMarks): boolean {
  return !cellIsBlank(cell, marks);
}

function cellIsBlank(cell: PdfBox, marks: PageMarks): boolean {
  if (marks.texts.some((text) => centerInside(text, cell) || overlapArea(text, cell) > 0)) return false;
  if (marks.images.some((image) => overlapArea(image, cell) > 8)) return false;
  if (marks.drawings.some((drawing) => !isOwnFrame(drawing, cell) && interiorOverlap(drawing, cell))) return false;
  if (!marks.textKnown) return false;
  return true;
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

function pairIsOdd(a: PdfBox, b: PdfBox): boolean {
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  if (smaller > 0 && overlapArea(a, b) / smaller > 0.02) return true;
  const areaRatio = Math.max(a.width * a.height, b.width * b.height) / Math.max(1, smaller);
  if (areaRatio > 1.45) return true;
  const dx = Math.abs(a.x + a.width / 2 - (b.x + b.width / 2));
  const dy = Math.abs(a.y + a.height / 2 - (b.y + b.height / 2));
  const alignedX = dx < Math.min(a.width, b.width) * 0.35;
  const alignedY = dy < Math.min(a.height, b.height) * 0.35;
  return !alignedX && !alignedY;
}

function hasSeparatedRegions(marks: PageMarks, pageBox: PageBox): boolean {
  const boxes = marks.drawings.concat(marks.images).filter((box) => {
    const area = (box.width * box.height) / Math.max(1, pageBox.width * pageBox.height);
    return area >= 0.08 && area <= 0.7 && box.width >= 80 && box.height >= 60;
  });
  const clustered = clusterBoxes(boxes);
  const first = clustered[0];
  const second = clustered[1];
  if (first && second) {
    return pairIsOdd(first, second) || first.width / Math.max(1, first.height) > 2.15;
  }
  return false;
}

function clusterBoxes(boxes: readonly PdfBox[]): PdfBox[] {
  const groups: PdfBox[][] = [];
  for (const box of boxes) {
    const group = groups.find((items) => items.some((item) => overlapArea(item, box) > 0 || (Math.abs(item.x - box.x) <= 8 && Math.abs(item.y - box.y) <= 8)));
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
