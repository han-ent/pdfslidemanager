import type { LayoutPresetId, PageBox, PdfBox } from '../types';
import { pdfBoxToVisualRect } from './grid';

export interface TextMark extends PdfBox {
  /** Raw text, used to ignore a page number that happens to sit on a cell. */
  text?: string;
}

export interface ImageMark extends PdfBox {
  /** pdf.js paint source. A page-sized form is a phantom box, not a photograph. */
  source?: 'image' | 'form' | 'shape';
}

export interface PageMarks {
  /** Text item boxes in PDF user space. Slide text inside a cell means the cell is not blank. */
  texts: TextMark[];
  images: ImageMark[];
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
  // A page-sized picture is one slide when this page did not find a real grid.
  // A 2×2 or a clean 2-up stays, even if a background image covers the sheet.
  if (pageIsFullBleed(marks, pageBox) && crops.length < 3 && (crops.length !== 2 || !cleanSlidePair(crops[0]!, crops[1]!, pageBox))) {
    return { crops: [page], layoutId: 'one-up', review: false, reason: 'This page is one slide.' };
  }
  const split = splitWidePair(crops, marks, pageBox);
  if (split) {
    return { crops: sortRowMajor(split, pageBox), layoutId: 'two-by-two', review: false, reason: 'Wide bands each hid two slides, so this page is a 2×2.' };
  }
  if (crops.length === 2 && crops[0] && crops[1] && widePairHidesSlides(crops, marks, pageBox)) {
    return { crops: [page], layoutId: 'one-up', review: true, reason: 'These wide crops may hide slides, so this page stays one slide and needs review.' };
  }

  const regions = clusterSlideRegions(marks.drawings.concat(marks.images).filter((box) => passesSlideBox(box, pageBox) && cellHasContent(box, marks, pageBox)));
  const lone = regions.length === 1 ? regions[0] : undefined;
  if (lone && crops.length <= 1 && loneSlideIsIsolated(lone, marks, pageBox)) {
    return { crops: [lone], layoutId: 'one-up', review: false, reason: 'One slide card on this page, cropped to that card.' };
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
  if (crops.length === 2 && kept.length === 2 && kept[0] && kept[1] && pairIsOdd(kept[0], kept[1])) {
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
  const insetX = Math.min(4, cell.width * 0.04);
  const insetY = Math.min(4, cell.height * 0.04);
  return centerInside(text, {
    x: cell.x + insetX,
    y: cell.y + insetY,
    width: Math.max(1, cell.width - insetX * 2),
    height: Math.max(1, cell.height - insetY * 2),
  });
}

function cellIsBlank(cell: PdfBox, marks: PageMarks, page: PageBox): boolean {
  if (marks.texts.some((text) => slideTextInCell(text, cell, page))) return false;
  if (marks.images.some((image) => imageBelongsToCell(image, cell, page))) return false;
  if (marks.drawings.some((drawing) => !isOwnFrame(drawing, cell) && !isMarginalDrawing(drawing, page) && interiorOverlap(drawing, cell))) return false;
  if (!marks.textKnown) return false;
  return true;
}

function imageBelongsToCell(image: PdfBox, cell: PdfBox, page: PageBox): boolean {
  if (isPageBackground(image, page)) return false;
  const imageArea = Math.max(1, image.width * image.height);
  if (imageArea > page.width * page.height * 0.55) return false;
  const overlap = overlapArea(image, cell);
  return overlap / imageArea > 0.5 && interiorOverlap(image, cell);
}

function bodyText(marks: PageMarks, page: PageBox): TextMark[] {
  return marks.texts.filter((text) => !isPageChrome(text, page));
}

/** Any slide word whose center sits in the cell, including text near the card edge. */
export function slideTextInCell(text: TextMark, cell: PdfBox, page: PageBox): boolean {
  if (isPageChrome(text, page)) return false;
  return centerInside(text, cell);
}

function isPageNumber(text: TextMark): boolean {
  const label = text.text?.trim() ?? '';
  if (!label) return false;
  if (/^\d{1,4}$/.test(label)) return true;
  if (/^\d{1,4}\s*[/|–—-]\s*\d{1,4}$/.test(label)) return true;
  return /^(?:p(?:age)?\.?|쪽)\s*\d{1,4}$/i.test(label);
}

function isPageChrome(text: TextMark, page: PageBox): boolean {
  if (isPageNumber(text)) return true;
  if (isMarginalText(text, page)) return true;
  const cy = text.y + text.height / 2;
  const inOuterBand = cy < page.y + 12 || cy > page.y + page.height - 12;
  return inOuterBand && text.width > page.width * 0.5;
}

/**
 * A running header, a footer line, or a short label in the margin.
 * Slide words that sit on the card itself are wider than these marks.
 */
function isMarginalText(text: TextMark, page: PageBox): boolean {
  const cy = text.y + text.height / 2;
  const cx = text.x + text.width / 2;
  const verticalBand = Math.min(32, Math.max(22, page.height * 0.06));
  const inVerticalMargin = cy < page.y + verticalBand || cy > page.y + page.height - verticalBand;
  if (inVerticalMargin && text.height <= 16) return true;
  const smallReach = verticalBand + 24;
  const smallLabel = text.height <= 12 && text.width <= 44 && text.width * text.height <= 480;
  if (smallLabel && (cy < page.y + smallReach || cy > page.y + page.height - smallReach)) return true;
  const sideBand = Math.min(22, page.width * 0.035);
  const inSideMargin = cx < page.x + sideBand || cx > page.x + page.width - sideBand;
  return inSideMargin && text.height <= 12 && text.width <= 64;
}

/** Hairlines and rules across the sheet are borders, not slide pictures. */
function isMarginalDrawing(drawing: PdfBox, page: PageBox): boolean {
  if (isPageBackground(drawing, page)) return true;
  const shortSide = Math.min(drawing.width, drawing.height);
  const longSide = Math.max(drawing.width, drawing.height);
  if (shortSide <= 2.5) return true;
  return shortSide <= 4 && longSide >= Math.min(page.width, page.height) * 0.4;
}

function snapOffsetGrid(page: DocumentPage, cells: PdfBox[]): ContentDecision {
  if (page.crops.length !== 4) {
    return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
  }
  const pairs = page.crops.map((crop) => {
    let best = 0;
    let bestIou = 0;
    cells.forEach((cell, index) => {
      const score = iou(crop, cell);
      if (score > bestIou) {
        bestIou = score;
        best = index;
      }
    });
    return { best, bestIou };
  });
  const unique = new Set(pairs.map((pair) => pair.best)).size === 4;
  const minIou = Math.min(...pairs.map((pair) => pair.bestIou));
  if (unique && minIou >= 0.4 && minIou < 0.92) {
    return {
      crops: sortRowMajor(cells, page.pageBox),
      layoutId: 'two-by-two',
      review: false,
      reason: 'Crops were snapped to the document grid.',
    };
  }
  if (unique && minIou < 0.4) {
    return { crops: [...page.crops], layoutId: page.layoutId, review: true, reason: 'These crops do not sit on the document grid, so review this page.' };
  }
  return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
}

function cleanSlidePair(a: PdfBox, b: PdfBox, page: PageBox): boolean {
  return !pairIsOdd(a, b) && passesSlideBox(a, page) && passesSlideBox(b, page);
}

function pageIsFullBleed(marks: PageMarks, page: PageBox): boolean {
  const pageArea = Math.max(1, page.width * page.height);
  return marks.images.some((image) => (image.width * image.height) / pageArea >= 0.65);
}

function contentSpreadsAcrossPage(marks: PageMarks, page: PageBox): boolean {
  const boxes = bodyText(marks, page).concat(marks.images.filter((image) => !isPageBackground(image, page)));
  if (boxes.length === 0) return false;
  const minX = Math.min(...boxes.map((box) => box.x));
  const minY = Math.min(...boxes.map((box) => box.y));
  const maxX = Math.max(...boxes.map((box) => box.x + box.width));
  const maxY = Math.max(...boxes.map((box) => box.y + box.height));
  return (maxX - minX) > page.width * 0.72 && (maxY - minY) > page.height * 0.72;
}

function loneSlideIsIsolated(lone: PdfBox, marks: PageMarks, page: PageBox): boolean {
  if (contentSpreadsAcrossPage(marks, page)) return false;
  const body = bodyText(marks, page);
  const outside = body.filter((text) => !textBelongsToCell(text, lone, page));
  const inside = body.filter((text) => textBelongsToCell(text, lone, page));
  return outside.length <= inside.length;
}

function splitWidePair(crops: readonly PdfBox[], marks: PageMarks, page: PageBox): PdfBox[] | undefined {
  if (crops.length !== 2 || !crops[0] || !crops[1]) return undefined;
  const wide = crops.every((crop) => crop.width > page.width * 0.55 && crop.width / Math.max(1, crop.height) > 2);
  if (!wide) return undefined;
  const parts = crops.map((crop) => splitWideCrop(crop, marks, page));
  if (parts.some((part) => !part)) return undefined;
  return parts.flatMap((part) => part ?? []);
}

function splitWideCrop(crop: PdfBox, marks: PageMarks, page: PageBox): [PdfBox, PdfBox] | undefined {
  const cards = innerCards(crop, marks, page);
  const fromCards = groupsToPair(crop, cards);
  if (fromCards) return fromCards;
  const items = bodyText(marks, page).concat(marks.images).filter((item) => centerInside(item, crop) && !isPageBackground(item, page));
  const centers = items.map((item) => item.x + item.width / 2).sort((a, b) => a - b);
  if (centers.length < 2) return undefined;
  let gapAt = -1;
  let gap = 0;
  for (let index = 1; index < centers.length; index += 1) {
    const size = centers[index]! - centers[index - 1]!;
    if (size > gap) {
      gap = size;
      gapAt = index;
    }
  }
  if (gap < crop.width * 0.12 || gapAt <= 0) return undefined;
  const left = centers.slice(0, gapAt);
  const right = centers.slice(gapAt);
  if (left.length === 0 || right.length === 0) return undefined;
  const mid = ((left[left.length - 1] ?? crop.x) + (right[0] ?? crop.x + crop.width)) / 2;
  const gutter = Math.min(12, gap * 0.25);
  const leftBox = { x: crop.x, y: crop.y, width: Math.max(1, mid - gutter / 2 - crop.x), height: crop.height };
  const rightBox = { x: mid + gutter / 2, y: crop.y, width: Math.max(1, crop.x + crop.width - (mid + gutter / 2)), height: crop.height };
  return [leftBox, rightBox];
}

function innerCards(crop: PdfBox, marks: PageMarks, page: PageBox): PdfBox[] {
  return marks.drawings.concat(marks.images).filter((box) => {
    if (isPageBackground(box, page)) return false;
    if (box.width * box.height > crop.width * crop.height * 0.8) return false;
    if (!centerInside(box, crop)) return false;
    const aspect = box.width / Math.max(1, box.height);
    return box.width > 80 && box.height > 60 && aspect > 0.8 && aspect < 2.6;
  });
}

function groupsToPair(crop: PdfBox, boxes: readonly PdfBox[]): [PdfBox, PdfBox] | undefined {
  if (boxes.length < 2) return undefined;
  const ordered = [...boxes].sort((a, b) => a.x + a.width / 2 - (b.x + b.width / 2));
  let gapAt = -1;
  let gap = 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const size = (ordered[index]!.x + ordered[index]!.width / 2) - (ordered[index - 1]!.x + ordered[index - 1]!.width / 2);
    if (size > gap) {
      gap = size;
      gapAt = index;
    }
  }
  if (gap < 24 || gapAt <= 0) return undefined;
  const left = ordered.slice(0, gapAt);
  const right = ordered.slice(gapAt);
  if (left.length === 0 || right.length === 0) return undefined;
  const leftEdge = Math.max(...left.map((box) => box.x + box.width));
  const rightEdge = Math.min(...right.map((box) => box.x));
  const mid = rightEdge > leftEdge ? (leftEdge + rightEdge) / 2 : (left[left.length - 1]!.x + left[left.length - 1]!.width / 2 + right[0]!.x + right[0]!.width / 2) / 2;
  return [
    { x: crop.x, y: crop.y, width: Math.max(1, mid - 4 - crop.x), height: crop.height },
    { x: mid + 4, y: crop.y, width: Math.max(1, crop.x + crop.width - (mid + 4)), height: crop.height },
  ];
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
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  if (smaller > 0 && overlapArea(a, b) / smaller > 0.08) return true;
  const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
  const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
  const row = gapY < 0 && -gapY > Math.min(a.height, b.height) * 0.75;
  const column = gapX < 0 && -gapX > Math.min(a.width, b.width) * 0.75;
  return row === column;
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

export interface CellContentMeasurement {
  index: number;
  substantialTexts: number;
  marginalTexts: number;
  slideCards: number;
}

/** Per-cell readings used to decide a collapsed page. `dump` is the debug line. */
export interface GridContentMeasurement {
  cells: CellContentMeasurement[];
  separateSlideCells: number[];
  loneCell: number | null;
  /** The crop for a one-cell page. Null when the page stays whole or uses the grid. */
  crop: PdfBox | null;
  pagePicture: boolean;
  textWidthRatio: number;
  textHeightRatio: number;
  confidentSingleSlide: boolean;
  decision: 'restore-grid' | 'lone-cell' | 'single-slide' | 'review';
  dump: string;
}

/**
 * What each document-grid cell actually contains.
 * A slide card is a cell-sized picture or drawing. A short header, footer, page
 * number, or hairline is marginal and does not fill a cell.
 */
export function measureGridPage(marks: PageMarks, cells: readonly PdfBox[], page: PageBox): GridContentMeasurement {
  const images = visibleImages(marks, page);
  const body = marks.texts.filter((text) => !isHandoutMark(text, page));
  const span = boxSpan(body, page);
  const measured = cells.map((cell, index) => {
    const inCell = body.filter((text) => centerInside(text, cell));
    const marginalTexts = marks.texts.filter((text) => centerInside(text, cell) && isHandoutMark(text, page)).length;
    const slideCards = countSlideCards(cell, marks, page, inCell.length > 0);
    return { index, substantialTexts: inCell.length, marginalTexts, slideCards };
  });
  const separateSlideCells = measured.filter((cell) => cell.slideCards > 0).map((cell) => cell.index);
  const textCells = measured.filter((cell) => cell.substantialTexts > 0).map((cell) => cell.index);
  const largest = images.reduce((max, image) => Math.max(max, areaRatio(image, page)), 0);
  const overflow = images.some((image) => overflowsPage(image, page));
  const collage = isStripCollage(images, page);
  const pagePicture = overflow || collage || (largest >= 0.45 && separateSlideCells.length < 3);
  const occupied = [...new Set([...separateSlideCells, ...textCells])];
  const loneCandidate = occupied.length === 1 ? occupied[0]! : null;
  const loneCellBox = loneCandidate === null ? undefined : cells[loneCandidate];
  const outsideLone = loneCellBox ? body.filter((text) => !centerInside(text, loneCellBox)) : body;
  const loneBoxes = loneCellBox ? contentBoxesInCell(loneCellBox, marks, page) : [];
  const confined = !!loneCellBox && outsideLone.length === 0 && contentConfinedToCell(loneBoxes, loneCellBox);
  const slideSized = loneBoxes.some((box) => box.height >= 13 || box.width >= 60) || (loneCandidate !== null && (measured[loneCandidate]?.slideCards ?? 0) > 0);
  const loneCell = confined && slideSized && !pagePicture ? loneCandidate : null;
  const blob = pagePicture || hasPageFill(marks, page) ? null : oneSlideBlob(body, page);
  const confidentSingleSlide = pagePicture || hasPageFill(marks, page) || span.widthRatio >= 0.38 || span.heightRatio >= 0.5 || textCells.length >= 2;
  let decision: GridContentMeasurement['decision'];
  let crop: PdfBox | null = null;
  if (pagePicture) decision = 'single-slide';
  else if (separateSlideCells.length >= 3 || (separateSlideCells.length >= 2 && largest < 0.45)) decision = 'restore-grid';
  else if (loneCell !== null && cells[loneCell]) {
    decision = 'lone-cell';
    crop = graphicCrop(cells[loneCell]!, marks, page) ?? cells[loneCell]!;
  } else if (blob) {
    decision = 'lone-cell';
    crop = blob;
  } else if (confidentSingleSlide) decision = 'single-slide';
  else decision = 'review';
  const dump = [
    `decision=${decision} picture=${pagePicture} textSpan=${span.widthRatio.toFixed(2)}x${span.heightRatio.toFixed(2)} cards=${separateSlideCells.join(',') || '-'} lone=${loneCell ?? '-'}`,
    ...measured.map((cell) => `cell ${cell.index}: texts=${cell.substantialTexts} marginal=${cell.marginalTexts} cards=${cell.slideCards}`),
  ].join('\n');
  return {
    cells: measured,
    separateSlideCells,
    loneCell,
    crop,
    pagePicture,
    textWidthRatio: span.widthRatio,
    textHeightRatio: span.heightRatio,
    confidentSingleSlide,
    decision,
    dump,
  };
}

function isHandoutMark(text: TextMark, page: PageBox): boolean {
  if (isPageChrome(text, page)) return true;
  const cy = text.y + text.height / 2;
  const shortLine = text.height <= 12 && text.width <= 260;
  const edge = Math.min(48, page.height * 0.1);
  if (!shortLine) return false;
  return cy < page.y + edge || cy > page.y + page.height - edge;
}

function isPageSizedForm(box: ImageMark, page: PageBox): boolean {
  return box.source === 'form' && areaRatio(box, page) >= 0.85;
}

function visibleImages(marks: PageMarks, page: PageBox): ImageMark[] {
  return marks.images.filter((image) => !isPageSizedForm(image, page));
}

function areaRatio(box: PdfBox, page: PageBox): number {
  return (box.width * box.height) / Math.max(1, page.width * page.height);
}

function overflowsPage(box: PdfBox, page: PageBox): boolean {
  const margin = 8;
  return box.x < page.x - margin
    || box.y < page.y - margin
    || box.x + box.width > page.x + page.width + margin
    || box.y + box.height > page.y + page.height + margin;
}

function isStripCollage(images: readonly PdfBox[], page: PageBox): boolean {
  if (images.length >= 40) return true;
  if (images.length < 16) return false;
  return Math.max(...images.map((image) => areaRatio(image, page))) < 0.12;
}

function hasPageFill(marks: PageMarks, page: PageBox): boolean {
  return marks.drawings.some((drawing) => areaRatio(drawing, page) >= 0.85);
}

function isPagePicture(image: PdfBox, page: PageBox): boolean {
  return areaRatio(image, page) >= 0.45
    || (image.width >= page.width * 0.8 && image.height >= page.height * 0.8);
}

function isCellSlideGraphic(box: PdfBox, cell: PdfBox, page: PageBox): boolean {
  if (isPageBackground(box, page) || isMarginalDrawing(box, page) || isPagePicture(box, page) || isPageSizedForm(box, page)) return false;
  if (!centerInside(box, cell)) return false;
  const ratio = (box.width * box.height) / Math.max(1, cell.width * cell.height);
  if (ratio < 0.7 || ratio > 1.9) return false;
  return overlapArea(box, cell) / Math.max(1, box.width * box.height) > 0.4;
}

function countSlideCards(cell: PdfBox, marks: PageMarks, page: PageBox, hasText: boolean): number {
  const images = visibleImages(marks, page).filter((box) => isCellSlideGraphic(box, cell, page));
  const drawings = marks.drawings.filter((box) => isCellSlideGraphic(box, cell, page) && !(isOwnFrame(box, cell) && !hasText));
  return images.length + drawings.length;
}

function graphicCrop(cell: PdfBox, marks: PageMarks, page: PageBox): PdfBox | null {
  const drawings = marks.drawings.filter((box) => isCellSlideGraphic(box, cell, page));
  const images = visibleImages(marks, page).filter((box) => isCellSlideGraphic(box, cell, page));
  const pool = drawings.length > 0 ? drawings : images;
  return pool.length > 0 ? unionBox(pool) : null;
}

function oneSlideBlob(texts: readonly PdfBox[], page: PageBox): PdfBox | null {
  if (texts.length < 6) return null;
  const box = unionBox(texts);
  const widthRatio = box.width / Math.max(1, page.width);
  const heightRatio = box.height / Math.max(1, page.height);
  const area = widthRatio * heightRatio;
  const aspect = box.width / Math.max(1, box.height);
  if (area < 0.1 || area > 0.3 || widthRatio > 0.62 || heightRatio > 0.62) return null;
  if (aspect < 0.85 || aspect > 2.6) return null;
  return box;
}

function contentBoxesInCell(cell: PdfBox, marks: PageMarks, page: PageBox): PdfBox[] {
  const texts = marks.texts.filter((text) => centerInside(text, cell) && !isHandoutMark(text, page));
  const cards = marks.images.concat(marks.drawings).filter((box) => isCellSlideGraphic(box, cell, page) && !(isOwnFrame(box, cell) && texts.length === 0));
  return [...texts, ...cards];
}

function contentConfinedToCell(boxes: readonly PdfBox[], cell: PdfBox): boolean {
  if (boxes.length === 0) return false;
  const span = unionBox(boxes);
  const area = Math.max(1, span.width * span.height);
  return span.width <= cell.width * 1.2
    && span.height <= cell.height * 1.2
    && overlapArea(span, cell) / area > 0.7;
}

function boxSpan(boxes: readonly PdfBox[], page: PageBox): { widthRatio: number; heightRatio: number } {
  if (boxes.length === 0) return { widthRatio: 0, heightRatio: 0 };
  const span = unionBox(boxes);
  return {
    widthRatio: span.width / Math.max(1, page.width),
    heightRatio: span.height / Math.max(1, page.height),
  };
}

function wholePageBox(page: PageBox): PdfBox {
  return { x: page.x, y: page.y, width: page.width, height: page.height };
}

/**
 * A whole-page crop on a document that already has a 2×2.
 * Two or more real slide cards are put back on that grid. One cell of slide
 * content is cropped to the cell. A full-page slide stays one page. Anything
 * less certain is a whole page with the review flag on.
 */
function settleCollapsedPage(page: DocumentPage, cells: readonly PdfBox[]): ContentDecision | undefined {
  if (page.review) return undefined;
  if (cells.length !== 4 || page.crops.length !== 1 || !page.crops[0] || !coversMostOfPage(page.crops[0], page.pageBox)) return undefined;
  const measured = measureGridPage(page.marks, cells, page.pageBox);
  if (measured.decision === 'restore-grid') {
    const chosen = measured.separateSlideCells.map((index) => cells[index]!).filter((cell): cell is PdfBox => !!cell);
    const row = new Set(measured.separateSlideCells.map((index) => Math.floor(index / 2)));
    const column = new Set(measured.separateSlideCells.map((index) => index % 2));
    const layoutId = chosen.length >= 3 || (row.size === 2 && column.size === 2)
      ? 'two-by-two'
      : column.size === 1
        ? 'two-up-vertical'
        : 'two-up-horizontal';
    return {
      crops: sortRowMajor(chosen, page.pageBox),
      layoutId,
      review: false,
      reason: 'Per-page detection collapsed, so this page uses the document grid.',
    };
  }
  if (measured.decision === 'lone-cell' && measured.crop) {
    return {
      crops: [measured.crop],
      layoutId: 'one-up',
      review: false,
      reason: 'One slide card on this page, cropped to that card.',
    };
  }
  if (page.review) {
    return { crops: [...page.crops], layoutId: page.layoutId, review: true, reason: page.reason };
  }
  if (measured.decision === 'single-slide') {
    return { crops: [wholePageBox(page.pageBox)], layoutId: 'one-up', review: false, reason: 'This page is one slide.' };
  }
  return {
    crops: [wholePageBox(page.pageBox)],
    layoutId: 'one-up',
    review: true,
    reason: 'This page sits in a grid document but did not resolve to a grid or one clear slide, so review it.',
  };
}

/**
 * Once several pages share a 2×2, a later page with one filled cell uses that cell,
 * a page whose own detection collapsed to one picture uses that grid,
 * and replacing a multi-cell layout with one whole page sets review.
 */
export function refineAgainstDocumentGrid(pages: readonly DocumentPage[]): ContentDecision[] {
  const template = gridTemplate(pages);
  return pages.map((page) => {
    if (!template) {
      return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
    }
    const cells = template.map((ratio) => ({
      x: page.pageBox.x + ratio.x * page.pageBox.width,
      y: page.pageBox.y + ratio.y * page.pageBox.height,
      width: ratio.width * page.pageBox.width,
      height: ratio.height * page.pageBox.height,
    }));
    if (page.crops.length >= 3) {
      if (page.review) {
        return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
      }
      return snapOffsetGrid(page, cells);
    }
    const restored = settleCollapsedPage(page, cells);
    if (restored) return restored;
    if (page.review) {
      return { crops: [...page.crops], layoutId: page.layoutId, review: page.review, reason: page.reason };
    }
    if (page.crops.length === 2 && pageIsFullBleed(page.marks, page.pageBox) && !page.crops.every((crop) => cells.some((cell) => iou(crop, cell) >= 0.55))) {
      const pageCrop = { x: page.pageBox.x, y: page.pageBox.y, width: page.pageBox.width, height: page.pageBox.height };
      return { crops: [pageCrop], layoutId: 'one-up', review: true, reason: 'A detected multi-cell layout was replaced by one page, so review this page.' };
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
