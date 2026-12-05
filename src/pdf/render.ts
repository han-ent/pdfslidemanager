import { ko } from '../i18n';
import type { AnalysisRenderMetadata, PdfBox } from '../types';
import type { PdfJsDocumentLike, PdfJsViewportLike } from './load';

/** Analysis bitmaps are this many pixels wide, at ratio 1, on every screen. */
export const ANALYSIS_TARGET_WIDTH = 1400;

export type { PdfJsViewportLike } from './load';
export type PdfRect = PdfBox;

export interface AnalysisRenderResult {
  imageData: ImageData;
  metadata: AnalysisRenderMetadata;
}

export async function renderPdfPageForAnalysis(pdf: PdfJsDocumentLike, pageNumber: number, maxWidth = 360): Promise<ImageData> {
  return (await renderPdfPageForAnalysisWithMetadata(pdf, pageNumber, maxWidth)).imageData;
}

export async function renderPdfPageForAnalysisWithMetadata(pdf: PdfJsDocumentLike, pageNumber: number, maxWidth = ANALYSIS_TARGET_WIDTH): Promise<AnalysisRenderResult> {
  const canvas = document.createElement('canvas');
  const viewport = await renderPdfPageToCanvas(pdf, pageNumber, canvas, maxWidth, 1);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error(ko.analysisCanvasUnavailable);
  const pixelWidth = canvas.width;
  const pixelHeight = canvas.height;
  const imageData = context.getImageData(0, 0, pixelWidth, pixelHeight);
  canvas.width = 0;
  canvas.height = 0;
  return {
    imageData,
    metadata: {
      pixelWidth,
      pixelHeight,
      visualWidth: viewport.width,
      visualHeight: viewport.height,
      scaleX: viewport.width / Math.max(1, pixelWidth),
      scaleY: viewport.height / Math.max(1, pixelHeight),
      pageNumber,
      maxWidth,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      devicePixelRatio: 1,
    },
  };
}

export async function renderPdfPageToCanvas(
  pdf: PdfJsDocumentLike,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  maxWidth = 860,
  ratio?: number,
): Promise<PdfJsViewportLike> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const pixelRatio = ratio ?? (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
  // Preview keeps the historical scale cap. An explicit ratio (analysis) targets maxWidth pixels.
  const scaleCap = ratio === undefined ? 2 : 8;
  const scale = Math.min(scaleCap, Math.max(0.2, maxWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale });
  canvas.width = Math.round(viewport.width * pixelRatio);
  canvas.height = Math.round(viewport.height * pixelRatio);
  canvas.style.width = `${Math.round(viewport.width)}px`;
  canvas.style.height = `${Math.round(viewport.height)}px`;
  const context = canvas.getContext('2d');
  if (!context) throw new Error(ko.canvasUnavailable);
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  try {
    await page.render({ canvasContext: context, viewport }).promise;
  } finally {
    page.cleanup?.(true);
  }
  return viewport;
}

export async function renderPageToCanvas(pdf: PdfJsDocumentLike, pageNumber: number, canvas: HTMLCanvasElement, maxWidth = 860): Promise<PdfJsViewportLike> {
  return renderPdfPageToCanvas(pdf, pageNumber, canvas, maxWidth);
}

export function pdfRectToViewportRect(viewport: PdfJsViewportLike, rect: PdfBox): PdfBox {
  if (viewport.convertToViewportRectangle) {
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  }
  // pdfjs-dist >= 6.2 removed convertToViewportRectangle(); map the two corners instead.
  if (viewport.convertToViewportPoint) {
    const [x1 = 0, y1 = 0] = viewport.convertToViewportPoint(rect.x, rect.y);
    const [x2 = 0, y2 = 0] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y + rect.height);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  }
  return rect;
}

export function viewportRectToPdfRect(viewport: PdfJsViewportLike, rect: PdfBox): PdfBox {
  if (viewport.convertToPdfPoint) {
    const [x1, y1] = viewport.convertToPdfPoint(rect.x, rect.y + rect.height);
    const [x2, y2] = viewport.convertToPdfPoint(rect.x + rect.width, rect.y);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  }
  return rect;
}
