import { layoutLabels } from '../i18n';
import type { ConfidenceLevel, DetectedCropRect, DetectionMetadata, GridSpec, LayoutPresetId, PageBox, ReviewState } from '../types';
import { LAYOUT_PRESETS, pdfBoxToVisualRect, visualPageSize } from './grid';
import { detectImagePlacementGrid } from './image-placements';
import type { PdfJsDocumentLike } from './load';
import { detectProjectionLayout, geometryFallbackDetection } from './projection-detect';
import { detectVectorGridOnPage, type VectorGridDetection } from './vector-grid';

export interface LayoutSuggestion {
  layoutId: LayoutPresetId;
  grid?: GridSpec;
  confidence: ConfidenceLevel;
  reviewState?: ReviewState;
  reason: string;
  score: number;
  detection: DetectionMetadata;
  visualCropRects: DetectedCropRect[];
}

export const GRID_PRESETS = LAYOUT_PRESETS;

export function suggestLayoutFromPageBox(pageBox: PageBox): LayoutSuggestion {
  const aspect = pageBox.width / Math.max(1, pageBox.height);
  if (aspect > 1.8) return suggestionFromDetection(geometryFallbackDetection(pageBox, 'two-up-horizontal', 'medium', 'Wide page suggests two landscape slides side by side.', 0.62));
  if (aspect < 0.72) return suggestionFromDetection(geometryFallbackDetection(pageBox, 'two-up-vertical', 'medium', 'Tall page suggests two stacked slides.', 0.6));
  return suggestionFromDetection(geometryFallbackDetection(pageBox, 'one-up', 'low', 'No reliable separators detected; review this page manually.', 0.45));
}

export function suggestLayoutFromImage(imageData: ImageData, pageBox: PageBox): LayoutSuggestion {
  return suggestionFromDetection(detectProjectionLayout(imageData, pageBox));
}

export async function suggestVectorLayout(
  pdf: PdfJsDocumentLike,
  pageNumber: number,
  pageBox: PageBox,
): Promise<LayoutSuggestion | undefined> {
  try {
    const page = await pdf.getPage(pageNumber);
    const vectorGrid = await detectVectorGridOnPage(page, pageBox);
    if (!vectorGrid) return undefined;
    return suggestionFromVector(vectorGrid, pageBox);
  } catch {
    return undefined;
  }
}

/** Prefer vector slide cards, then embedded-image cells, then the raster detector. */
export async function suggestLayoutForPdfPage(
  pdf: PdfJsDocumentLike,
  pageNumber: number,
  imageData: ImageData,
  pageBox: PageBox,
): Promise<LayoutSuggestion> {
  try {
    const page = await pdf.getPage(pageNumber);
    const vectorGrid = await detectVectorGridOnPage(page, pageBox);
    if (vectorGrid) return suggestionFromVector(vectorGrid, pageBox);
    const imageGrid = await detectImagePlacementGrid(page, pageBox, imageData);
    if (imageGrid && imageGrid.cropRects.length > 0) {
      return suggestionFromDetection({
        source: 'projection-profile',
        outcome: imageGrid.confidence === 'review-needed' ? 'review-needed' : imageGrid.cropRects.length === 1 ? 'one-up' : 'detected-grid',
        layoutId: imageGrid.layoutId,
        confidence: imageGrid.confidence,
        score: imageGrid.score,
        columns: imageGrid.columns,
        rows: imageGrid.rows,
        warnings: imageGrid.confidence === 'review-needed'
          ? [{ code: 'low-coverage', message: imageGrid.reason }]
          : [],
        cropRects: imageGrid.cropRects,
        reason: imageGrid.reason,
      });
    }
  } catch {
    // Operator list is optional. The raster detector still runs.
  }
  return suggestLayoutFromImage(imageData, pageBox);
}

export function suggestLayout(input: { width: number; height: number; bitmapSignals?: unknown }): LayoutSuggestion {
  return suggestLayoutFromPageBox({ x: 0, y: 0, width: input.width, height: input.height });
}

function suggestionFromVector(vectorGrid: VectorGridDetection, pageBox: PageBox): LayoutSuggestion {
  const size = visualPageSize(pageBox, pageBox.rotation ?? 0);
  const layoutId = vectorGrid.kind === 'untouched'
    ? 'one-up'
    : vectorGrid.rows === 2
      ? 'two-by-two'
      : 'two-up-horizontal';
  return suggestionFromDetection({
    source: 'projection-profile',
    outcome: vectorGrid.review ? 'review-needed' : vectorGrid.crops.length === 1 ? 'one-up' : 'detected-grid',
    layoutId,
    confidence: vectorGrid.review ? 'review-needed' : 'high',
    score: vectorGrid.kind === 'grid' ? 0.98 : 0.8,
    columns: vectorGrid.columns,
    rows: vectorGrid.rows,
    warnings: [],
    cropRects: vectorGrid.crops.map((crop, index) => {
      const visual = pdfBoxToVisualRect(crop, pageBox);
      return {
        ...visual,
        order: index + 1,
        label: String(index + 1),
        row: crop.row,
        column: crop.column,
        analysisRect: {
          x: (visual.x / Math.max(1, size.width)) * 100,
          y: (visual.y / Math.max(1, size.height)) * 100,
          width: (visual.width / Math.max(1, size.width)) * 100,
          height: (visual.height / Math.max(1, size.height)) * 100,
        },
      };
    }),
    reason: vectorGrid.reason,
  });
}

function suggestionFromDetection(detection: DetectionMetadata & { reason: string }): LayoutSuggestion {
  const slots = detection.columns * detection.rows;
  const shortGrid = detection.cropRects.length === 0 || (slots >= 2 && detection.cropRects.length < slots);
  const reviewState: ReviewState =
    shortGrid ||
    detection.outcome === 'review-needed' ||
    detection.confidence === 'low' ||
    detection.confidence === 'review-needed'
      ? 'review-needed'
      : 'ready';
  return {
    layoutId: detection.layoutId,
    ...(detection.cropRects.length > 0 ? { grid: gridFromDetection(detection) } : {}),
    confidence: detection.confidence,
    reviewState,
    reason: detection.reason,
    score: detection.score,
    detection,
    visualCropRects: detection.cropRects,
  };
}

function gridFromDetection(detection: DetectionMetadata): GridSpec {
  const preset = LAYOUT_PRESETS[detection.layoutId];
  return {
    id: detection.layoutId,
    label: layoutLabels[detection.layoutId] ?? preset.label,
    columns: detection.columns,
    rows: detection.rows,
    readingOrder: 'row-major',
  };
}
