import { OPS } from 'pdfjs-dist';
import type { PageBox, PdfBox } from '../types';
import { pdfBoxToVisualRect } from './grid';
import type { PdfJsPageLike } from './load';

export interface VectorRect extends PdfBox {
  filled: boolean;
  stroked: boolean;
  /** A cell-sized image or form is a card even when the frame is not a vector path. */
  source?: 'shape' | 'image' | 'form';
}

export interface VectorCrop extends PdfBox {
  row: number;
  column: number;
}

export interface VectorGridDetection {
  kind: 'grid' | 'untouched';
  columns: number;
  rows: number;
  crops: VectorCrop[];
  reason: string;
  /** A short grid is kept for preview but must not be exported as if it were complete. */
  review?: boolean;
}

const FILL_OPS = new Set<number>([
  OPS.fill,
  OPS.eoFill,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
]);
const STROKE_OPS = new Set<number>([
  OPS.stroke,
  OPS.closeStroke,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
]);
const TEXT_OPS = new Set<number>([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
const IMAGE_OPS = new Set<number>(
  [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].filter((value) => typeof value === 'number'),
);

const IDENTITY = [1, 0, 0, 1, 0, 0];

/**
 * Slide cards are the filled rectangles (usually a drop shadow plus the card)
 * whose aspect matches a landscape or portrait slide. Inner rules are too thin
 * to qualify. A 2-column by 1- or 2-row arrangement is split; anything else is
 * left for the raster detector, except a text page with no cards, which stays 1-up.
 */
export function detectVectorGrid(rects: readonly VectorRect[], pageBox: PageBox, hasText: boolean): VectorGridDetection | undefined {
  const slideRects = rects.filter((rect) => isSlideSized(rect, pageBox));
  const cards = clusterSlideCards(slideRects);
  const grid = arrangeCards(cards, pageBox, rects);
  if (grid) return flagShortGrid(grid);
  // Three or more similar cards that are not a 2-column handout (a 2×3 or 3×2)
  // stay with the raster detector. Fewer than that, on a text or vector page, is a
  // cover: one region, or no repeated card grid, so it stays 1×1.
  if (cards.length >= 3) return undefined;
  const drawn = rects.some((rect) => rect.source !== 'image' && !isPageBackground(rect, pageBox));
  if (hasText || drawn || (cards.length > 0 && cards.length < 3)) {
    return {
      kind: 'untouched',
      columns: 1,
      rows: 1,
      crops: [{ x: pageBox.x, y: pageBox.y, width: pageBox.width, height: pageBox.height, row: 0, column: 0 }],
      reason: 'No repeated slide-card grid, so this page stays one slide.',
    };
  }
  return undefined;
}

function isPageBackground(rect: PdfBox, pageBox: PageBox): boolean {
  return rect.width >= pageBox.width * 0.9 && rect.height >= pageBox.height * 0.9;
}

export async function detectVectorGridOnPage(page: PdfJsPageLike, pageBox: PageBox): Promise<VectorGridDetection | undefined> {
  if (!page.getOperatorList) return undefined;
  const operatorList = await page.getOperatorList();
  const read = readVectorPaint(operatorList.fnArray, operatorList.argsArray);
  return detectVectorGrid(read.rects, pageBox, read.hasText);
}

export function readVectorPaint(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>): { rects: VectorRect[]; hasText: boolean } {
  const stack: number[][] = [IDENTITY.slice()];
  const rects: VectorRect[] = [];
  let hasText = false;
  let pending: PdfBox | undefined;

  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index] ?? -1;
    const args = argsArray[index];
    if (TEXT_OPS.has(fn)) hasText = true;
    if (fn === OPS.save) {
      stack.push((stack[stack.length - 1] ?? IDENTITY).slice());
      continue;
    }
    if (fn === OPS.restore) {
      if (stack.length > 1) stack.pop();
      pending = undefined;
      continue;
    }
    if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      const current = stack[stack.length - 1] ?? IDENTITY;
      stack[stack.length - 1] = multiplyMatrix(current, args.map((value) => Number(value)));
      continue;
    }
    if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
      pending = {
        x: Number(args[0]),
        y: Number(args[1]),
        width: Number(args[2]),
        height: Number(args[3]),
      };
      continue;
    }
    if (fn === OPS.constructPath) {
      const painted = rectangleFromConstructPath(args, stack[stack.length - 1] ?? IDENTITY);
      if (painted) rects.push(painted);
      pending = undefined;
      continue;
    }
    if (fn === OPS.paintFormXObjectBegin && Array.isArray(args)) {
      const form = formBox(args, stack[stack.length - 1] ?? IDENTITY);
      if (form) rects.push({ ...form, filled: true, stroked: false, source: 'form' });
      continue;
    }
    if (IMAGE_OPS.has(fn)) {
      const box = transformBox({ x: 0, y: 0, width: 1, height: 1 }, stack[stack.length - 1] ?? IDENTITY);
      if (box.width > 1 && box.height > 1) rects.push({ ...box, filled: true, stroked: false, source: 'image' });
      continue;
    }
    if (pending && (FILL_OPS.has(fn) || STROKE_OPS.has(fn))) {
      const box = transformBox(pending, stack[stack.length - 1] ?? IDENTITY);
      if (box.width > 0.4 && box.height > 0.4) {
        rects.push({ ...box, filled: FILL_OPS.has(fn), stroked: STROKE_OPS.has(fn) });
      }
      pending = undefined;
      continue;
    }
    if (fn === OPS.endPath) pending = undefined;
  }
  return { rects, hasText };
}

function rectangleFromConstructPath(args: unknown, matrix: readonly number[]): VectorRect | undefined {
  if (!Array.isArray(args) || args.length < 2) return undefined;
  const paint = Number(args[0]);
  const filled = FILL_OPS.has(paint);
  const stroked = STROKE_OPS.has(paint);
  if (!filled && !stroked) return undefined;
  const local = rectangleFromPath(pathNumbers(args[1]));
  if (!local) return undefined;
  const box = transformBox(local, matrix);
  if (box.width <= 0.4 || box.height <= 0.4) return undefined;
  return { ...box, filled, stroked };
}

function pathNumbers(value: unknown): ArrayLike<number> | undefined {
  if (Array.isArray(value)) {
    if (typeof value[0] === 'number') return value as number[];
    const nested = value[0];
    if (nested && typeof nested === 'object' && 'length' in nested) return nested as ArrayLike<number>;
    return undefined;
  }
  if (value && typeof value === 'object' && 'length' in value) return value as ArrayLike<number>;
  return undefined;
}

function rectangleFromPath(data: ArrayLike<number> | undefined): PdfBox | undefined {
  if (!data || data.length < 4) return undefined;
  const points: Array<[number, number]> = [];
  let index = 0;
  while (index < data.length) {
    const op = data[index] ?? -1;
    if (op === 0 || op === 1) {
      points.push([Number(data[index + 1] ?? 0), Number(data[index + 2] ?? 0)]);
      index += 3;
      continue;
    }
    if (op === 4) {
      index += 1;
      continue;
    }
    return undefined;
  }
  if (points.length < 4 || points.length > 6) return undefined;
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (maxX - minX < 0.5 || maxY - minY < 0.5) return undefined;
  for (const [x, y] of points) {
    const onX = Math.abs(x - minX) < 0.6 || Math.abs(x - maxX) < 0.6;
    const onY = Math.abs(y - minY) < 0.6 || Math.abs(y - maxY) < 0.6;
    if (!onX || !onY) return undefined;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function formBox(args: readonly unknown[], matrix: readonly number[]): PdfBox | undefined {
  const formMatrix = Array.isArray(args[0]) && args[0].length >= 6 ? args[0].map((value) => Number(value)) : IDENTITY;
  const bbox = args[1];
  if (!bbox || typeof bbox !== 'object' || !('length' in bbox) || (bbox as ArrayLike<number>).length < 4) return undefined;
  const values = bbox as ArrayLike<number>;
  const x0 = Number(values[0] ?? 0);
  const y0 = Number(values[1] ?? 0);
  const x1 = Number(values[2] ?? 0);
  const y1 = Number(values[3] ?? 0);
  return transformBox(
    { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) },
    multiplyMatrix(matrix, formMatrix),
  );
}

function isSlideSized(rect: VectorRect, pageBox: PageBox): boolean {
  if (rect.width < 8 || rect.height < 8) return false;
  const aspect = Math.max(rect.width, rect.height) / Math.max(1, Math.min(rect.width, rect.height));
  if (aspect > 2.25) return false;
  const pageArea = Math.max(1, pageBox.width * pageBox.height);
  const area = rect.width * rect.height;
  if (area < pageArea * 0.06 || area > pageArea * 0.55) return false;
  if (rect.width > pageBox.width * 0.92 && rect.height > pageBox.height * 0.92) return false;
  return true;
}

function clusterSlideCards(rects: readonly VectorRect[]): VectorRect[] {
  const used = new Set<number>();
  const cards: VectorRect[] = [];
  for (let index = 0; index < rects.length; index += 1) {
    if (used.has(index)) continue;
    const group = [rects[index]!];
    used.add(index);
    let grew = true;
    while (grew) {
      grew = false;
      for (let other = 0; other < rects.length; other += 1) {
        if (used.has(other)) continue;
        if (group.some((member) => sameCard(member, rects[other]!))) {
          group.push(rects[other]!);
          used.add(other);
          grew = true;
        }
      }
    }
    cards.push(representativeCard(group));
  }
  return cards;
}

function sameCard(a: PdfBox, b: PdfBox): boolean {
  const intersection = overlapArea(a, b);
  if (intersection <= 0) return false;
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 && intersection / minArea >= 0.72;
}

function overlapArea(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

function representativeCard(group: readonly VectorRect[]): VectorRect {
  const stroked = group.filter((rect) => rect.stroked);
  const pool = stroked.length > 0 ? stroked : group;
  return pool.reduce((best, rect) => (rect.width * rect.height > best.width * best.height ? rect : best));
}

function arrangeCards(cards: readonly VectorRect[], pageBox: PageBox, allRects: readonly VectorRect[]): VectorGridDetection | undefined {
  if (cards.length < 2) return undefined;
  const placed = cards.map((card) => ({ card, visual: pdfBoxToVisualRect(card, pageBox) }));
  const widthTolerance = median(placed.map((item) => item.visual.width)) * 0.45;
  const heightTolerance = median(placed.map((item) => item.visual.height)) * 0.45;
  const columns = clusterCenters(placed, (item) => item.visual.x + item.visual.width / 2, widthTolerance);
  const rows = clusterCenters(placed, (item) => item.visual.y + item.visual.height / 2, heightTolerance);
  if (columns.length !== 2 || (rows.length !== 1 && rows.length !== 2)) return undefined;
  const widths = cards.map((card) => card.width);
  const heights = cards.map((card) => card.height);
  if (Math.max(...widths) / Math.max(1, Math.min(...widths)) > 1.4) return undefined;
  if (Math.max(...heights) / Math.max(1, Math.min(...heights)) > 1.4) return undefined;

  const cells = new Map<string, VectorRect>();
  for (const item of placed) {
    const column = columns.findIndex((group) => group.includes(item));
    const row = rows.findIndex((group) => group.includes(item));
    if (column < 0 || row < 0) continue;
    const key = `${row}:${column}`;
    const current = cells.get(key);
    if (!current || item.card.width * item.card.height > current.width * current.height) cells.set(key, item.card);
  }
  const occupied: Array<VectorRect & VectorCrop & { visual: PdfBox }> = [];
  for (let row = 0; row < rows.length; row += 1) {
    for (let column = 0; column < columns.length; column += 1) {
      const card = cells.get(`${row}:${column}`);
      if (!card) continue;
      occupied.push({ ...card, row, column, visual: pdfBoxToVisualRect(card, pageBox) });
    }
  }
  if (occupied.length < 2) return undefined;
  const withContent = occupied.filter((card) => cardHasInnerContent(card, allRects));
  const kept = withContent.length > 0 && withContent.length < occupied.length ? withContent : occupied;
  const completed = inferMissingCell(kept, rows.length, allRects);
  const padded = padWithinGaps(completed, pageBox);
  const empty = rows.length * columns.length - padded.length;
  return {
    kind: 'grid',
    columns: 2,
    rows: rows.length as 1 | 2,
    crops: padded,
    reason: empty > 0
      ? `Vector cards form a 2×${rows.length} grid; ${empty} empty cell(s) skipped.`
      : `Vector cards form a 2×${rows.length} grid.`,
  };
}

function cardHasInnerContent(card: VectorRect, rects: readonly VectorRect[]): boolean {
  if (card.source === 'image' || card.source === 'form') return true;
  const cardArea = Math.max(1, card.width * card.height);
  return rects.some((rect) => {
    if (rect.source === 'image' || rect.source === 'form') {
      return overlapArea(rect, card) >= Math.min(rect.width * rect.height, cardArea) * 0.45;
    }
    const area = rect.width * rect.height;
    if (area > cardArea * 0.92 || area < Math.max(40, cardArea * 0.04)) return false;
    const inset = 2;
    return rect.x >= card.x + inset
      && rect.y >= card.y + inset
      && rect.x + rect.width <= card.x + card.width - inset
      && rect.y + rect.height <= card.y + card.height - inset;
  });
}

/** When three cells of a 2×2 are present, fill the fourth if that slot has any real content. */
function inferMissingCell(
  cards: Array<VectorRect & VectorCrop & { visual: PdfBox }>,
  rows: number,
  rects: readonly VectorRect[],
): Array<VectorCrop & { visual: PdfBox }> {
  if (rows !== 2 || cards.length !== 3) return cards;
  let missingRow = -1;
  let missingColumn = -1;
  for (let row = 0; row < 2 && missingRow < 0; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      if (!cards.some((card) => card.row === row && card.column === column)) {
        missingRow = row;
        missingColumn = column;
        break;
      }
    }
  }
  if (missingRow < 0 || missingColumn < 0) return cards;
  const sameRow = cards.find((card) => card.row === missingRow);
  const sameColumn = cards.find((card) => card.column === missingColumn);
  if (!sameRow || !sameColumn) return cards;
  const predicted: PdfBox = { x: sameColumn.x, y: sameRow.y, width: sameColumn.width, height: sameRow.height };
  if (!slotHasContent(predicted, rects)) return cards;
  return [...cards, { ...predicted, row: missingRow, column: missingColumn, visual: predicted, filled: true, stroked: false }];
}

function slotHasContent(slot: PdfBox, rects: readonly VectorRect[]): boolean {
  const slotArea = Math.max(1, slot.width * slot.height);
  return rects.some((rect) => {
    const area = rect.width * rect.height;
    if (rect.source === 'image' || rect.source === 'form') {
      return overlapArea(rect, slot) >= Math.min(area, slotArea) * 0.3;
    }
    if (area > slotArea * 0.75 || area < Math.max(40, slotArea * 0.02)) return false;
    const centerX = rect.x + rect.width / 2;
    const centerY = rect.y + rect.height / 2;
    return centerX >= slot.x && centerX <= slot.x + slot.width && centerY >= slot.y && centerY <= slot.y + slot.height;
  });
}

function flagShortGrid(grid: VectorGridDetection): VectorGridDetection {
  const slots = grid.columns * grid.rows;
  if (grid.crops.length > 0 && (slots < 2 || grid.crops.length >= slots)) return grid;
  return {
    ...grid,
    review: true,
    reason: `${grid.reason} Only ${grid.crops.length} of ${slots} cells were found, so review this page.`,
  };
}

function padWithinGaps(cards: Array<VectorCrop & { visual?: PdfBox }>, pageBox: PageBox): VectorCrop[] {
  return cards.map((card) => {
    let left = card.x;
    let bottom = card.y;
    let right = card.x + card.width;
    let top = card.y + card.height;
    const neighbor = (rowDelta: number, columnDelta: number) => cards.find((other) => other.row === card.row + rowDelta && other.column === card.column + columnDelta);
    const rightNeighbor = neighbor(0, 1);
    if (rightNeighbor) {
      const gap = rightNeighbor.x - right;
      right = clampEdge(right, right + Math.max(0, gap) * 0.4, right + gap / 2);
    }
    const leftNeighbor = neighbor(0, -1);
    if (leftNeighbor) {
      const gap = left - (leftNeighbor.x + leftNeighbor.width);
      left = clampEdge(left, left - Math.max(0, gap) * 0.4, left - gap / 2);
    }
    // PDF y grows upward, so the visual row above has a larger y.
    const above = neighbor(-1, 0);
    if (above) {
      const gap = above.y - top;
      top = clampEdge(top, top + Math.max(0, gap) * 0.4, top + gap / 2);
    }
    const below = neighbor(1, 0);
    if (below) {
      const gap = bottom - (below.y + below.height);
      bottom = clampEdge(bottom, bottom - Math.max(0, gap) * 0.4, bottom - gap / 2);
    }
    left = Math.max(pageBox.x, left);
    bottom = Math.max(pageBox.y, bottom);
    right = Math.min(pageBox.x + pageBox.width, right);
    top = Math.min(pageBox.y + pageBox.height, top);
    return { x: left, y: bottom, width: Math.max(1, right - left), height: Math.max(1, top - bottom), row: card.row, column: card.column };
  });
}

function clampEdge(current: number, padded: number, midpoint: number): number {
  if (padded === current) return current;
  if (padded > current) return Math.min(padded, midpoint);
  return Math.max(padded, midpoint);
}

function clusterCenters<T>(items: readonly T[], centerOf: (item: T) => number, tolerance: number): T[][] {
  const sorted = [...items].sort((a, b) => centerOf(a) - centerOf(b));
  const groups: T[][] = [];
  for (const item of sorted) {
    const group = groups[groups.length - 1];
    if (!group || centerOf(item) - centerOf(group[0]!) > Math.max(4, tolerance)) groups.push([item]);
    else group.push(item);
  }
  return groups;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function transformBox(box: PdfBox, matrix: readonly number[]): PdfBox {
  const corners = [
    [box.x, box.y],
    [box.x + box.width, box.y],
    [box.x, box.y + box.height],
    [box.x + box.width, box.y + box.height],
  ].map(([x, y]) => applyMatrix(matrix, x ?? 0, y ?? 0));
  const xs = corners.map((point) => point[0]);
  const ys = corners.map((point) => point[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function applyMatrix(matrix: readonly number[], x: number, y: number): [number, number] {
  const a = matrix[0] ?? 1;
  const b = matrix[1] ?? 0;
  const c = matrix[2] ?? 0;
  const d = matrix[3] ?? 1;
  const e = matrix[4] ?? 0;
  const f = matrix[5] ?? 0;
  return [a * x + c * y + e, b * x + d * y + f];
}

function multiplyMatrix(left: readonly number[], right: readonly number[]): number[] {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = left;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = right;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}
