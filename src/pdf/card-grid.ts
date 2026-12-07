import type { CropBox, DetectedCropRect, DetectionAxisRun, PageBox, PagePlan, PdfBox } from '../types';
import { pdfBoxToVisualRect, visualPageSize } from './grid';

const FRAME_MAX_GRAY = 238;
const FRAME_CONTRAST = 16;
const FRAME_MAX_THICKNESS = 3;
const INK_GRAY = 246;
const WHITE_GRAY = 250;
const BLANK_INTERIOR_RATIO = 0.02;
const COVERAGE_READY = 0.85;

export function grayBuffer(imageData: ImageData): Uint8Array {
  const { width, height, data } = imageData;
  const gray = new Uint8Array(width * height);
  for (let pixel = 0, offset = 0; pixel < gray.length; pixel += 1, offset += 4) {
    const alpha = data[offset + 3] ?? 255;
    if (alpha < 8) {
      gray[pixel] = 255;
      continue;
    }
    gray[pixel] = ((data[offset] ?? 255) + (data[offset + 1] ?? 255) + (data[offset + 2] ?? 255)) / 3;
  }
  return gray;
}

/** A 1–2px stroke darker than a light side: card borders, including light gray ones. */
export function isThinFramePixel(gray: Uint8Array, width: number, height: number, x: number, y: number, axis: 'x' | 'y'): boolean {
  const g = gray[y * width + x] ?? 255;
  if (g > FRAME_MAX_GRAY) return false;
  const stepX = axis === 'x' ? 1 : 0;
  const stepY = axis === 'x' ? 0 : 1;
  let neg = 0;
  let pos = 0;
  for (let distance = 1; distance <= FRAME_MAX_THICKNESS; distance += 1) {
    const sample = grayAt(gray, width, height, x - stepX * distance, y - stepY * distance);
    if (sample === undefined || sample > FRAME_MAX_GRAY || Math.abs(sample - g) > 20) break;
    neg = distance;
  }
  for (let distance = 1; distance <= FRAME_MAX_THICKNESS; distance += 1) {
    const sample = grayAt(gray, width, height, x + stepX * distance, y + stepY * distance);
    if (sample === undefined || sample > FRAME_MAX_GRAY || Math.abs(sample - g) > 20) break;
    pos = distance;
  }
  if (1 + neg + pos > FRAME_MAX_THICKNESS) return false;
  const before = grayAt(gray, width, height, x - stepX * (neg + 1), y - stepY * (neg + 1));
  const after = grayAt(gray, width, height, x + stepX * (pos + 1), y + stepY * (pos + 1));
  return isLightBorderSide(before, g) || isLightBorderSide(after, g);
}

export interface CardAxisGrid {
  columns: number;
  rows: number;
  xRuns: DetectionAxisRun[];
  yRuns: DetectionAxisRun[];
}

/**
 * A near-center band of white with content on both sides is a slide gutter.
 * One gutter on both axes is 2×2; one axis only is 2×1 or 1×2.
 * Crops follow the card frame (or the image edge when there is no frame), not interior text.
 */
export function detectGutterCardGrid(imageData: ImageData): CardAxisGrid | undefined {
  const { width, height } = imageData;
  if (width < 24 || height < 24) return undefined;
  const gray = grayBuffer(imageData);
  if (axisHasAmbiguousGutters(gray, width, height, 'x') || axisHasAmbiguousGutters(gray, width, height, 'y')) return undefined;
  const xGutter = dominantGutter(gray, width, height, 'x');
  const yGutter = dominantGutter(gray, width, height, 'y');
  if (!xGutter && !yGutter) return undefined;
  const columns = xGutter ? 2 : 1;
  const rows = yGutter ? 2 : 1;
  const xRegions = splitRegions(gray, width, height, 'x', xGutter);
  const yRegions = splitRegions(gray, width, height, 'y', yGutter);

  const topLimit = rows === 2 ? yRegions[0]!.end : height;
  const topFrames = framesForRow(gray, width, height, xRegions, { start: yRegions[0]!.start, end: topLimit });
  const cardHeight = medianSpan(topFrames.map((frame) => frame.y1 - frame.y0));
  const bottomLimit = rows === 2
    ? Math.min(height, yRegions[1]!.start + (cardHeight > 0 ? cardHeight * 1.08 : height))
    : height;

  const frames: CellFrame[] = [];
  for (let row = 0; row < rows; row += 1) {
    const yRegion = row === 0 ? { start: yRegions[0]!.start, end: rows === 2 ? topLimit : height } : { start: yRegions[1]!.start, end: bottomLimit };
    for (let column = 0; column < columns; column += 1) {
      const frame = frameInRegion(gray, width, height, {
        x0: xRegions[column]!.start,
        x1: xRegions[column]!.end,
        y0: yRegion.start,
        y1: yRegion.end,
      });
      if (frame) frames.push({ ...frame, row, column });
    }
  }
  if (frames.length === 0) return undefined;

  const xRuns = runsFor(frames, 'column', columns);
  const yRuns = runsFor(frames, 'row', rows);
  if (xRuns.length !== columns || yRuns.length !== rows) return undefined;
  const lastRow = yRuns[yRuns.length - 1];
  if (lastRow) yRuns[yRuns.length - 1] = trimTrailingFooter(gray, width, height, lastRow);
  return { columns, rows, xRuns, yRuns };
}

export function isBlankAnalysisRect(imageData: ImageData, rect: PdfBox): boolean {
  const { width, height, data } = imageData;
  const x0 = clamp(Math.floor(rect.x + rect.width * 0.14), 0, Math.max(0, width - 1));
  const y0 = clamp(Math.floor(rect.y + rect.height * 0.14), 0, Math.max(0, height - 1));
  const x1 = clamp(Math.ceil(rect.x + rect.width * 0.86), x0 + 1, width);
  const y1 = clamp(Math.ceil(rect.y + rect.height * 0.86), y0 + 1, height);
  let ink = 0;
  let total = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const offset = (y * width + x) * 4;
      const alpha = data[offset + 3] ?? 255;
      const g = ((data[offset] ?? 255) + (data[offset + 1] ?? 255) + (data[offset + 2] ?? 255)) / 3;
      total += 1;
      if (alpha > 8 && g < INK_GRAY) ink += 1;
    }
  }
  return total > 0 && ink / total < BLANK_INTERIOR_RATIO;
}

/** Share of non-white pixels that fall inside the crops. 1 when the page has no ink. */
export function inkCoverage(imageData: ImageData, rects: readonly PdfBox[]): number {
  const { width, height, data } = imageData;
  const expanded = rects.map((rect) => ({
    x0: Math.floor(rect.x) - 2,
    y0: Math.floor(rect.y) - 2,
    x1: Math.ceil(rect.x + rect.width) + 2,
    y1: Math.ceil(rect.y + rect.height) + 2,
  }));
  let total = 0;
  let covered = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const alpha = data[offset + 3] ?? 255;
      const g = ((data[offset] ?? 255) + (data[offset + 1] ?? 255) + (data[offset + 2] ?? 255)) / 3;
      if (alpha <= 8 || g >= WHITE_GRAY) continue;
      total += 1;
      if (expanded.some((rect) => x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1)) covered += 1;
    }
  }
  if (total === 0) return 1;
  return covered / total;
}

export const INK_COVERAGE_READY = COVERAGE_READY;

export function omitBlankManualCells(page: PagePlan, imageData: ImageData): PagePlan {
  if (page.cropBoxes.length <= 1) return page;
  const visualSize = visualPageSize(page.pageBox, page.pageBox.rotation ?? 0);
  const kept = page.cropBoxes.filter((crop) => {
    return !isBlankAnalysisRect(imageData, pdfCropToAnalysis(crop, page.pageBox, visualSize, imageData));
  });
  if (kept.length === 0 || kept.length === page.cropBoxes.length) return page;
  const cropBoxes = kept.map((crop, index) => withCropOrder(crop, index));
  return {
    ...page,
    cropBoxes,
    crops: cropBoxes,
    reason: `${page.reason} Blank cells were skipped.`,
  };
}

function withCropOrder(crop: CropBox, index: number): CropBox {
  return { ...crop, order: index + 1, label: String(index + 1) };
}

function pdfCropToAnalysis(crop: PdfBox, pageBox: PageBox, visualSize: { width: number; height: number }, imageData: ImageData): PdfBox {
  const visual = pdfBoxToVisualRect(crop, pageBox);
  return {
    x: (visual.x / Math.max(1, visualSize.width)) * imageData.width,
    y: (visual.y / Math.max(1, visualSize.height)) * imageData.height,
    width: (visual.width / Math.max(1, visualSize.width)) * imageData.width,
    height: (visual.height / Math.max(1, visualSize.height)) * imageData.height,
  };
}

interface AxisRun { start: number; end: number }

interface CellFrame {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  row: number;
  column: number;
}

function axisHasAmbiguousGutters(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y'): boolean {
  const length = axis === 'x' ? width : height;
  const broad = interiorSizedRuns(gray, width, height, axis).filter((run) => {
    const mid = (run.start + run.end) / 2 / length;
    return mid >= 0.28 && mid <= 0.72;
  });
  if (broad.length < 2) return false;
  const widest = broad.reduce((best, run) => (run.end - run.start > best.end - best.start ? run : best));
  const others = broad.filter((run) => run !== widest);
  const median = medianSpan(others.map((run) => run.end - run.start));
  return widest.end - widest.start < median * 1.7;
}

function interiorSizedRuns(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y'): AxisRun[] {
  const length = axis === 'x' ? width : height;
  return whiteRuns(gray, width, height, axis)
    .filter((run) => hasInkOnBothSides(gray, width, height, axis, run))
    .filter((run) => {
      const span = run.end - run.start;
      return span >= Math.max(2, length * 0.007) && span <= length * 0.18;
    });
}

function dominantGutter(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y'): AxisRun | undefined {
  const length = axis === 'x' ? width : height;
  const sized = interiorSizedRuns(gray, width, height, axis);
  const nearCenter = sized.filter((run) => {
    const mid = (run.start + run.end) / 2 / length;
    return mid >= 0.38 && mid <= 0.62;
  });
  if (nearCenter.length === 1) {
    const chosen = nearCenter[0]!;
    const rivals = sized.filter((run) => run !== chosen);
    if (rivals.length === 0) return chosen;
    const insideBand = rivals.filter((run) => {
      const mid = (run.start + run.end) / 2 / length;
      return mid >= 0.38 && mid <= 0.62;
    });
    if (insideBand.length === 0) return chosen;
    const median = medianSpan(insideBand.map((run) => run.end - run.start));
    if (chosen.end - chosen.start >= median * 1.55) return chosen;
    return undefined;
  }
  if (nearCenter.length > 1) {
    const widest = nearCenter.reduce((best, run) => (run.end - run.start > best.end - best.start ? run : best));
    const others = nearCenter.filter((run) => run !== widest);
    const median = medianSpan(others.map((run) => run.end - run.start));
    if (widest.end - widest.start >= median * 1.7) return widest;
  }
  return undefined;
}

function whiteRuns(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y'): AxisRun[] {
  const length = axis === 'x' ? width : height;
  const runs: AxisRun[] = [];
  let start = -1;
  for (let index = 0; index <= length; index += 1) {
    const white = index < length && whiteFraction(gray, width, height, axis, index) >= 0.97;
    if (white) {
      if (start < 0) start = index;
      continue;
    }
    if (start >= 0) {
      runs.push({ start, end: index });
      start = -1;
    }
  }
  return runs;
}

/** A gap between two candidate cells is a slide gutter when its middle is almost white. */
export function gapIsWhiteGutter(imageData: ImageData, axis: 'x' | 'y', start: number, end: number): boolean {
  const length = axis === 'x' ? imageData.width : imageData.height;
  const gap = end - start;
  if (gap < Math.max(2, length * 0.008)) return false;
  const gray = grayBuffer(imageData);
  const inset = Math.max(0, Math.floor(gap * 0.2));
  const innerStart = Math.floor(start) + inset;
  const innerEnd = Math.ceil(end) - inset;
  let white = 0;
  let samples = 0;
  const step = Math.max(1, Math.floor(Math.max(1, innerEnd - innerStart) / 5));
  for (let index = innerStart; index < Math.max(innerStart + 1, innerEnd); index += step) {
    if (index < 0 || index >= length) continue;
    white += whiteFraction(gray, imageData.width, imageData.height, axis, index);
    samples += 1;
  }
  return samples > 0 && white / samples >= 0.9;
}

function whiteFraction(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y', index: number): number {
  const cross = axis === 'x' ? height : width;
  const from = Math.floor(cross * 0.08);
  const to = Math.ceil(cross * 0.92);
  let white = 0;
  let total = 0;
  for (let cursor = from; cursor < to; cursor += 1) {
    const x = axis === 'x' ? index : cursor;
    const y = axis === 'x' ? cursor : index;
    total += 1;
    if ((gray[y * width + x] ?? 255) >= WHITE_GRAY) white += 1;
  }
  return total === 0 ? 0 : white / total;
}

function hasInkOnBothSides(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y', run: AxisRun): boolean {
  return sideHasInk(gray, width, height, axis, run.start, -1) && sideHasInk(gray, width, height, axis, run.end - 1, 1);
}

function sideHasInk(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y', index: number, direction: -1 | 1): boolean {
  const length = axis === 'x' ? width : height;
  const near = Math.max(2, Math.floor(length * 0.015));
  const far = Math.max(near + 1, Math.floor(length * 0.22));
  let inky = 0;
  let samples = 0;
  for (let step = near; step <= far; step += Math.max(1, Math.floor((far - near) / 5))) {
    const cursor = index + direction * step;
    if (cursor < 0 || cursor >= length) continue;
    samples += 1;
    if (inkFraction(gray, width, height, axis, cursor) >= 0.035) inky += 1;
  }
  return samples > 0 && inky >= Math.max(1, Math.ceil(samples * 0.4));
}

function inkFraction(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y', index: number): number {
  const cross = axis === 'x' ? height : width;
  const from = Math.floor(cross * 0.1);
  const to = Math.ceil(cross * 0.9);
  let ink = 0;
  let total = 0;
  for (let cursor = from; cursor < to; cursor += 1) {
    const x = axis === 'x' ? index : cursor;
    const y = axis === 'x' ? cursor : index;
    total += 1;
    if ((gray[y * width + x] ?? 255) < INK_GRAY) ink += 1;
  }
  return total === 0 ? 0 : ink / total;
}

function splitRegions(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y', gutter: AxisRun | undefined): AxisRun[] {
  const length = axis === 'x' ? width : height;
  if (!gutter) return [{ start: 0, end: length }];
  // The white gap can include card padding, so snap each side to the first ink (the border).
  const center = Math.floor((gutter.start + gutter.end) / 2);
  const leftInk = walkToInk(gray, width, height, axis, center, -1);
  const rightInk = walkToInk(gray, width, height, axis, center, 1);
  return [
    { start: 0, end: Math.min(length, leftInk + 3) },
    { start: Math.max(0, rightInk - 2), end: length },
  ];
}

function walkToInk(gray: Uint8Array, width: number, height: number, axis: 'x' | 'y', start: number, direction: -1 | 1): number {
  const length = axis === 'x' ? width : height;
  for (let index = start; index >= 0 && index < length; index += direction) {
    if (inkFraction(gray, width, height, axis, index) >= 0.04) return index;
  }
  return direction < 0 ? 0 : length - 1;
}

function framesForRow(gray: Uint8Array, width: number, height: number, xRegions: readonly AxisRun[], yRegion: AxisRun): Array<{ y0: number; y1: number }> {
  return xRegions.flatMap((xRegion) => {
    const frame = frameInRegion(gray, width, height, { x0: xRegion.start, x1: xRegion.end, y0: yRegion.start, y1: yRegion.end });
    return frame ? [{ y0: frame.y0, y1: frame.y1 }] : [];
  });
}

function frameInRegion(
  gray: Uint8Array,
  width: number,
  height: number,
  region: { x0: number; y0: number; x1: number; y1: number },
): { x0: number; y0: number; x1: number; y1: number } | undefined {
  const x0 = clamp(Math.floor(region.x0), 0, width);
  const x1 = clamp(Math.ceil(region.x1), x0, width);
  const y0 = clamp(Math.floor(region.y0), 0, height);
  const y1 = clamp(Math.ceil(region.y1), y0, height);
  if (x1 - x0 < 8 || y1 - y0 < 8) return undefined;
  const vertical = hairlinePositions(gray, width, height, 'x', x0, x1, y0, y1);
  const horizontal = hairlinePositions(gray, width, height, 'y', y0, y1, x0, x1);
  const verticalEdges = outerHairlines(vertical, width);
  const horizontalEdges = horizontalCardEdges(horizontal, height);
  if (verticalEdges && horizontalEdges) {
    const [left, right] = verticalEdges;
    const [top, bottom] = horizontalEdges;
    if (right - left >= (x1 - x0) * 0.35 && bottom - top >= (y1 - y0) * 0.35) {
      return {
        x0: Math.max(x0, left - 1),
        y0: Math.max(y0, top - 1),
        x1: Math.min(x1, right + 2),
        y1: Math.min(y1, bottom + 2),
      };
    }
  }
  return inkBounds(gray, width, x0, x1, y0, y1);
}

function hairlinePositions(
  gray: Uint8Array,
  width: number,
  height: number,
  axis: 'x' | 'y',
  along0: number,
  along1: number,
  cross0: number,
  cross1: number,
): number[] {
  const span = Math.max(1, cross1 - cross0);
  // Card rules run the length of the cell. Text lines and short footer rules do not.
  const minHits = Math.max(8, Math.floor(span * 0.68));
  const positions: number[] = [];
  for (let along = along0; along < along1; along += 1) {
    let hits = 0;
    for (let cross = cross0; cross < cross1; cross += 1) {
      const x = axis === 'x' ? along : cross;
      const y = axis === 'x' ? cross : along;
      if (isThinFramePixel(gray, width, height, x, y, axis)) hits += 1;
    }
    if (hits >= minHits) positions.push(along);
  }
  if (positions.length === 0) return [];
  const groups: Array<{ start: number; end: number }> = [];
  let start = positions[0]!;
  let previous = positions[0]!;
  for (let index = 1; index < positions.length; index += 1) {
    const value = positions[index]!;
    if (value <= previous + 1) {
      previous = value;
      continue;
    }
    groups.push({ start, end: previous });
    start = value;
    previous = value;
  }
  groups.push({ start, end: previous });
  return groups.map((group) => Math.round((group.start + group.end) / 2));
}

function outerHairlines(positions: readonly number[], axisLength: number): [number, number] | undefined {
  if (positions.length < 2) return undefined;
  const inner = positions.filter((position) => position > axisLength * 0.015 && position < axisLength * 0.985);
  const lines = inner.length >= 2 ? inner : positions;
  return [lines[0]!, lines[lines.length - 1]!];
}

/**
 * The card's bottom rule is the line followed by a tall white gap (the footer sits below that gap).
 * Text rules inside the card are closer together than the card itself.
 */
function horizontalCardEdges(positions: readonly number[], pageHeight: number): [number, number] | undefined {
  if (positions.length < 2) return undefined;
  const top = positions[0]!;
  let bottom = positions[positions.length - 1]!;
  for (let index = 1; index < positions.length; index += 1) {
    const line = positions[index]!;
    const next = positions[index + 1];
    const span = line - top;
    const gapAfter = next === undefined ? pageHeight : next - line;
    if (span < pageHeight * 0.12) continue;
    if (gapAfter >= pageHeight * 0.035) {
      bottom = line;
      break;
    }
    bottom = line;
  }
  if (bottom - top < pageHeight * 0.12) return undefined;
  return [top, bottom];
}

function inkBounds(gray: Uint8Array, width: number, x0: number, x1: number, y0: number, y1: number): { x0: number; y0: number; x1: number; y1: number } | undefined {
  const rowInk = new Uint8Array(Math.max(0, y1 - y0));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if ((gray[y * width + x] ?? 255) < INK_GRAY) {
        rowInk[y - y0] = 1;
        break;
      }
    }
  }
  const bands: Array<{ start: number; end: number }> = [];
  let bandStart = -1;
  let gap = 0;
  const maxGap = Math.max(2, Math.floor((y1 - y0) * 0.04));
  for (let index = 0; index <= rowInk.length; index += 1) {
    if (rowInk[index] === 1) {
      if (bandStart < 0) bandStart = index;
      gap = 0;
      continue;
    }
    if (bandStart >= 0 && gap < maxGap && index < rowInk.length) {
      gap += 1;
      continue;
    }
    if (bandStart >= 0) {
      bands.push({ start: bandStart, end: index - gap });
      bandStart = -1;
      gap = 0;
    }
  }
  const band = bands.reduce<typeof bands[number] | undefined>((best, candidate) => {
    if (!best || candidate.end - candidate.start > best.end - best.start) return candidate;
    return best;
  }, undefined);
  if (!band) return undefined;
  const minY = y0 + band.start;
  const maxY = y0 + band.end;
  let minX = x1;
  let maxX = x0;
  for (let y = minY; y < maxY; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if ((gray[y * width + x] ?? 255) >= INK_GRAY) continue;
      if (x < minX) minX = x;
      if (x + 1 > maxX) maxX = x + 1;
    }
  }
  if (maxX <= minX || maxY <= minY) return undefined;
  if (maxX - minX < 8 || maxY - minY < 8) return undefined;
  return { x0: minX, y0: minY, x1: maxX, y1: maxY };
}

function trimTrailingFooter(gray: Uint8Array, width: number, height: number, run: DetectionAxisRun): DetectionAxisRun {
  const minGap = Math.max(4, Math.floor(height * 0.02));
  let gapStart = -1;
  let gap = 0;
  let cut = run.end;
  const from = Math.max(0, Math.floor(run.start));
  const to = Math.min(height, Math.ceil(run.end));
  for (let y = from; y < to; y += 1) {
    if (rowMostlyWhite(gray, width, y)) {
      if (gapStart < 0) gapStart = y;
      gap += 1;
      continue;
    }
    if (gap >= minGap && y - from > height * 0.12 && to - y < height * 0.14) cut = gapStart;
    gap = 0;
    gapStart = -1;
  }
  if (cut >= run.end - 2 || cut <= run.start + 4) return run;
  return { ...run, end: cut, center: run.start + (cut - run.start) / 2 };
}

function rowMostlyWhite(gray: Uint8Array, width: number, y: number): boolean {
  let white = 0;
  const from = Math.floor(width * 0.08);
  const to = Math.ceil(width * 0.92);
  for (let x = from; x < to; x += 1) {
    if ((gray[y * width + x] ?? 255) >= WHITE_GRAY) white += 1;
  }
  return to > from && white / (to - from) >= 0.9;
}

function runsFor(frames: readonly CellFrame[], axis: 'column' | 'row', count: number): DetectionAxisRun[] {
  const runs: DetectionAxisRun[] = [];
  for (let index = 0; index < count; index += 1) {
    const group = frames.filter((frame) => frame[axis] === index);
    if (group.length === 0) return [];
    const start = Math.min(...group.map((frame) => (axis === 'column' ? frame.x0 : frame.y0)));
    const end = Math.max(...group.map((frame) => (axis === 'column' ? frame.x1 : frame.y1)));
    if (end - start < 4) return [];
    runs.push({ start, end, center: start + (end - start) / 2, meanDensity: 1, peakDensity: 1 });
  }
  return runs;
}

function medianSpan(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function grayAt(gray: Uint8Array, width: number, height: number, x: number, y: number): number | undefined {
  if (x < 0 || y < 0 || x >= width || y >= height) return undefined;
  return gray[y * width + x];
}

function isLightBorderSide(value: number | undefined, stroke: number): boolean {
  if (value === undefined) return false;
  return value >= stroke + FRAME_CONTRAST && (value >= 210 || value >= stroke + 36);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Grow a tight content box out to a surrounding hairline card, when one is present. */
export function expandAnalysisRectToFrame(imageData: ImageData, rect: PdfBox): PdfBox | undefined {
  const { width, height } = imageData;
  const gray = grayBuffer(imageData);
  const padX = Math.max(4, width * 0.08);
  const padY = Math.max(4, height * 0.08);
  const frame = frameInRegion(gray, width, height, {
    x0: rect.x - padX,
    y0: rect.y - padY,
    x1: rect.x + rect.width + padX,
    y1: rect.y + rect.height + padY,
  });
  if (!frame) return undefined;
  const framed = { x: frame.x0, y: frame.y0, width: frame.x1 - frame.x0, height: frame.y1 - frame.y0 };
  const centerInside = rect.x + rect.width / 2 >= framed.x && rect.x + rect.width / 2 <= framed.x + framed.width
    && rect.y + rect.height / 2 >= framed.y && rect.y + rect.height / 2 <= framed.y + framed.height;
  const areaRatio = (framed.width * framed.height) / Math.max(1, rect.width * rect.height);
  if (!centerInside || areaRatio < 1 || areaRatio > 2.8) return undefined;
  return framed;
}

export function reindexCrops(crops: readonly DetectedCropRect[]): DetectedCropRect[] {
  return crops.map((crop, index) => ({ ...crop, order: index + 1, label: String(index + 1) }));
}
