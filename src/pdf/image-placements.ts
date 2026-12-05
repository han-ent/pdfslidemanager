import { OPS } from 'pdfjs-dist';
import type { DetectedCropRect, LayoutPresetId, PageBox, PdfBox } from '../types';
import { inkCoverage, INK_COVERAGE_READY } from './card-grid';
import { pdfBoxToVisualRect, visualPageSize } from './grid';
import type { PdfJsPageLike } from './load';

export interface ImageGridDetection {
  columns: number;
  rows: number;
  layoutId: LayoutPresetId;
  cropRects: DetectedCropRect[];
  confidence: 'high' | 'review-needed';
  score: number;
  reason: string;
}

const PAINT_IMAGE_OPS = new Set<number>(
  [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].filter((value) => typeof value === 'number'),
);

/** Bounding boxes of embedded images, in unrotated PDF user space. */
export async function readEmbeddedImageBoxes(page: PdfJsPageLike): Promise<PdfBox[]> {
  if (!page.getOperatorList) return [];
  const operatorList = await page.getOperatorList();
  const stack: number[][] = [[1, 0, 0, 1, 0, 0]];
  const boxes: PdfBox[] = [];
  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const fn = operatorList.fnArray[index] ?? -1;
    const args = operatorList.argsArray[index];
    if (fn === OPS.save) {
      stack.push((stack[stack.length - 1] ?? [1, 0, 0, 1, 0, 0]).slice());
      continue;
    }
    if (fn === OPS.restore) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      const current = stack[stack.length - 1] ?? [1, 0, 0, 1, 0, 0];
      stack[stack.length - 1] = multiplyMatrix(current, args.map((value) => Number(value)));
      continue;
    }
    if (!PAINT_IMAGE_OPS.has(fn)) continue;
    const box = unitSquareBounds(stack[stack.length - 1] ?? [1, 0, 0, 1, 0, 0]);
    if (box.width > 1 && box.height > 1) boxes.push(box);
  }
  return boxes;
}

export async function detectImagePlacementGrid(page: PdfJsPageLike, pageBox: PageBox, imageData: ImageData): Promise<ImageGridDetection | undefined> {
  const boxes = significantImageBoxes(await readEmbeddedImageBoxes(page), pageBox);
  if (boxes.length === 0) return undefined;
  const size = visualPageSize(pageBox, pageBox.rotation ?? 0);
  const placed = boxes.map((box) => ({ box, visual: pdfBoxToVisualRect(box, pageBox) }));
  const areas = placed.map((item) => item.visual.width * item.visual.height).sort((a, b) => a - b);
  const median = areas[Math.floor(areas.length / 2)] ?? 0;
  if (median <= 0 || areas.some((area) => area > median * 2.4 || area < median / 2.4)) return undefined;

  if (placed.length === 1) {
    const only = placed[0]!;
    const cover = (only.visual.width * only.visual.height) / Math.max(1, size.width * size.height);
    if (cover < 0.45) return undefined;
    return finishImageGrid(1, 1, 'one-up', [cropFromVisual(only.visual, imageData, size)], imageData, 'Embedded image covers this page; treating it as 1-up.');
  }

  const xClusters = clusterAxis(placed, 'x', Math.max(1, size.width * 0.008));
  const yClusters = clusterAxis(placed, 'y', Math.max(1, size.height * 0.008));
  const columns = xClusters.length;
  const rows = yClusters.length;
  const layoutId = layoutIdForCounts(columns, rows);
  if (!layoutId || columns * rows < 2) return undefined;

  const crops: DetectedCropRect[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const matches = placed.filter((item) => clusterIndex(xClusters, item) === column && clusterIndex(yClusters, item) === row);
      if (matches.length === 0) continue;
      const visual = unionVisual(matches.map((item) => item.visual));
      crops.push(cropFromVisual(visual, imageData, size, row, column));
    }
  }
  if (crops.length === 0) return undefined;
  return finishImageGrid(
    columns,
    rows,
    layoutId,
    crops.map((crop, index) => ({ ...crop, order: index + 1, label: String(index + 1) })),
    imageData,
    `Embedded images form a ${columns} by ${rows} grid${crops.length < columns * rows ? ` with ${columns * rows - crops.length} empty cell(s) skipped` : ''}.`,
  );
}

function finishImageGrid(
  columns: number,
  rows: number,
  layoutId: LayoutPresetId,
  cropRects: DetectedCropRect[],
  imageData: ImageData,
  reason: string,
): ImageGridDetection {
  const coverage = inkCoverage(imageData, cropRects.map((crop) => crop.analysisRect));
  const lowCoverage = coverage < INK_COVERAGE_READY;
  return {
    columns,
    rows,
    layoutId,
    cropRects,
    confidence: lowCoverage ? 'review-needed' : 'high',
    score: lowCoverage ? 0.5 : 0.97,
    reason: lowCoverage ? `${reason} Crops cover ${Math.round(coverage * 100)}% of page ink.` : reason,
  };
}

function significantImageBoxes(boxes: readonly PdfBox[], pageBox: PageBox): PdfBox[] {
  const pageArea = Math.max(1, pageBox.width * pageBox.height);
  return boxes.filter((box) => {
    const area = box.width * box.height;
    return area >= pageArea * 0.05 && box.width >= pageBox.width * 0.12 && box.height >= pageBox.height * 0.1;
  });
}

function clusterAxis(items: Array<{ visual: PdfBox }>, axis: 'x' | 'y', gap: number): Array<Array<{ visual: PdfBox }>> {
  const startOf = (item: { visual: PdfBox }) => (axis === 'x' ? item.visual.x : item.visual.y);
  const endOf = (item: { visual: PdfBox }) => (axis === 'x' ? item.visual.x + item.visual.width : item.visual.y + item.visual.height);
  const sorted = [...items].sort((a, b) => startOf(a) - startOf(b));
  const groups: Array<Array<{ visual: PdfBox }>> = [];
  let current: Array<{ visual: PdfBox }> = [];
  let end = -Infinity;
  for (const item of sorted) {
    if (current.length === 0 || startOf(item) <= end + gap) {
      current.push(item);
      end = Math.max(end, endOf(item));
      continue;
    }
    groups.push(current);
    current = [item];
    end = endOf(item);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function clusterIndex(groups: Array<Array<{ visual: PdfBox }>>, item: { visual: PdfBox }): number {
  return groups.findIndex((group) => group.includes(item));
}

function unionVisual(rects: readonly PdfBox[]): PdfBox {
  const x0 = Math.min(...rects.map((rect) => rect.x));
  const y0 = Math.min(...rects.map((rect) => rect.y));
  const x1 = Math.max(...rects.map((rect) => rect.x + rect.width));
  const y1 = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function cropFromVisual(visual: PdfBox, imageData: ImageData, visualSize: { width: number; height: number }, row = 0, column = 0): DetectedCropRect {
  return {
    ...visual,
    order: 1,
    label: '1',
    row,
    column,
    analysisRect: {
      x: (visual.x / Math.max(1, visualSize.width)) * imageData.width,
      y: (visual.y / Math.max(1, visualSize.height)) * imageData.height,
      width: (visual.width / Math.max(1, visualSize.width)) * imageData.width,
      height: (visual.height / Math.max(1, visualSize.height)) * imageData.height,
    },
  };
}

function layoutIdForCounts(columns: number, rows: number): LayoutPresetId | undefined {
  if (columns === 2 && rows === 2) return 'two-by-two';
  if (columns === 2 && rows === 3) return 'two-by-three';
  if (columns === 3 && rows === 2) return 'three-by-two';
  if (columns === 2 && rows === 1) return 'two-up-horizontal';
  if (columns === 1 && rows === 2) return 'two-up-vertical';
  if (columns === 1 && rows === 1) return 'one-up';
  return undefined;
}

function unitSquareBounds(matrix: readonly number[]): PdfBox {
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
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
