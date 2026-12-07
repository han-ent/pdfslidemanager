import { ko } from '../i18n';
import type { CropBox, PageBox, PagePlan, PdfBox } from '../types';
import { A4_LANDSCAPE_PAGE, fitCropWithinA4Landscape } from '../pdf/convert';
import { pdfBoxToVisualRect, visualPageSize, visualRectToPdfBox } from '../pdf/grid';
import type { PdfJsDocumentLike } from '../pdf/load';
import { renderPdfPageToCanvas } from '../pdf/render';
import { coverRect, createCompareSlider, DEFAULT_COMPARE_POSITION } from './compare-slider';
import { element } from './dom';

type CropInteraction = 'keyboard' | 'move' | 'resize';
type CropBoxesInteraction = 'delete' | 'reorder';
type ResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
type VisualSize = Pick<PdfBox, 'width' | 'height'>;

const MIN_VISUAL_CROP_SIZE = 4;
const KEYBOARD_NUDGE = 1;
const KEYBOARD_LARGE_NUDGE = 10;
const OUTPUT_PREVIEW_CSS_WIDTH = 420;
const OUTPUT_PREVIEW_CSS_HEIGHT = Math.round((OUTPUT_PREVIEW_CSS_WIDTH * A4_LANDSCAPE_PAGE.height) / A4_LANDSCAPE_PAGE.width);
const COMPARE_CSS_WIDTH = 280;

/** Preview bitmaps are at least 2 device pixels per CSS pixel, and follow a higher DPR. */
export function previewPixelRatio(devicePixelRatio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1): number {
  return Math.max(2, devicePixelRatio > 0 ? devicePixelRatio : 1);
}

export function bitmapSizeForCss(cssWidth: number, cssHeight: number, ratio = previewPixelRatio()): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(cssWidth * ratio)),
    height: Math.max(1, Math.round(cssHeight * ratio)),
  };
}
const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export interface ThumbnailRailOptions {
  pages: readonly PagePlan[];
  selectedPageIndex: number;
  checkedPageIndexes?: ReadonlySet<number>;
  onSelectPage(pageIndex: number): void;
  onTogglePageCheck?(pageIndex: number): void;
}

export interface PreviewCropSelection {
  pageIndex: number;
  cropIndex: number;
  cropBox: CropBox;
}

export interface PreviewCropBoxChange extends PreviewCropSelection {
  /** Full authoritative PagePlan.cropBoxes value after this overlay edit. */
  cropBoxes: CropBox[];
  cropBox: CropBox;
  interaction: CropInteraction;
}

export interface PreviewCropBoxesChange {
  pageIndex: number;
  cropBoxes: CropBox[];
  interaction: CropBoxesInteraction;
  fromIndex?: number;
  toIndex?: number;
}

export interface ExpectedOutputPreviewGeometry {
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  targetWidth: number;
  targetHeight: number;
}

export interface PreviewStageOptions {
  selectedCropIndex?: number;
  comparePosition?: number;
  onComparePosition?(position: number): void;
  onSelectCropBox?(selection: PreviewCropSelection): void;
  onUpdateCropBox?(change: PreviewCropBoxChange): void;
  onUpdateCropBoxes?(change: PreviewCropBoxesChange): void;
}

export function createThumbnailRail({ pages, selectedPageIndex, checkedPageIndexes, onSelectPage, onTogglePageCheck }: ThumbnailRailOptions): HTMLElement {
  const rail = element('nav', { className: 'thumbnail-rail', attrs: { 'aria-label': ko.pagesNav } });
  const list = element('ol', { className: 'thumbnail-list' });
  pages.forEach((page, index) => {
    const checkbox = element('input', {
      className: 'thumbnail-check',
      attrs: {
        type: 'checkbox',
        'aria-label': ko.checkPage(page.pageNumber),
        'data-testid': `page-check-${page.pageNumber}`,
      },
    }) as HTMLInputElement;
    checkbox.checked = checkedPageIndexes?.has(index) ?? false;
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    checkbox.addEventListener('change', () => onTogglePageCheck?.(index));
    const button = element('button', {
      className: thumbnailButtonClassName(page, index === selectedPageIndex),
      attrs: {
        type: 'button',
        'aria-current': index === selectedPageIndex ? 'page' : 'false',
        'aria-label': ko.pageButton(page.pageNumber),
        title: page.reviewState === 'review-needed' && !isPendingAnalysisReason(page.reason) ? `${ko.pageButton(page.pageNumber)} · ${ko.reviewNeeded}` : ko.pageButton(page.pageNumber),
      },
    }, [
      checkbox,
      element('span', { className: 'thumbnail-page-number', text: String(page.pageNumber) }),
    ]);
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const scroller = button.closest<HTMLElement>('.thumbnail-rail');
      if (!scroller || !isElementVisibleInContainer(scroller, button)) return;
      scroller.dataset.lockedScroll = String(scroller.scrollTop);
    });
    button.addEventListener('click', () => onSelectPage(index));
    button.addEventListener('keydown', (event) => {
      const nextIndex = thumbnailIndexForKey(event.key, index, pages.length);
      if (nextIndex === null || nextIndex === index) return;
      event.preventDefault();
      onSelectPage(nextIndex);
    });
    list.append(element('li', {}, [button]));
  });
  rail.append(list);
  return rail;
}

function thumbnailButtonClassName(page: PagePlan, selected: boolean): string {
  const classes = ['thumbnail-button'];
  if (selected) classes.push('is-selected');
  if (page.reviewState === 'review-needed' && !isPendingAnalysisReason(page.reason)) classes.push('is-review');
  return classes.join(' ');
}

export function isPendingAnalysisReason(reason: string): boolean {
  return reason.includes('분석 중') || reason.includes('Analyzing');
}

function thumbnailIndexForKey(key: string, index: number, pageCount: number): number | null {
  if (key === 'ArrowDown' || key === 'ArrowRight') return Math.min(pageCount - 1, index + 1);
  if (key === 'ArrowUp' || key === 'ArrowLeft') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return pageCount - 1;
  return null;
}

export function isElementVisibleInContainer(container: HTMLElement, item: HTMLElement): boolean {
  const containerRect = container.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  return itemRect.top >= containerRect.top - 1 && itemRect.bottom <= containerRect.bottom + 1;
}

/** Restore the page rail scroll. Reveal the selection only when it changed and is off-screen. */
export function syncThumbnailRailScroll(rail: HTMLElement, scrollTop: number, selectionChanged: boolean, restoreFocus: boolean): void {
  rail.scrollTop = scrollTop;
  const selected = rail.querySelector<HTMLElement>('.thumbnail-button.is-selected');
  if (!selected) return;
  if (restoreFocus) selected.focus({ preventScroll: true });
  if (!selectionChanged || isElementVisibleInContainer(rail, selected)) return;
  selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function createPreviewStage(page: PagePlan, options: PreviewStageOptions = {}): HTMLElement {
  const stage = element('section', {
    className: previewStageClassName(page),
    attrs: { 'aria-label': ko.previewLabel },
  });
  const cropCount = page.cropBoxes.length;
  const layoutLabel = page.grid.label ?? page.layoutId;
  stage.append(
    element('header', { className: 'preview-header' }, [
      element('div', {}, [
        element('span', { className: 'eyebrow', text: previewEyebrow(page) }),
        element('h2', { text: ko.pageHeading(page.pageNumber, layoutLabel) }),
      ]),
      element('p', {
        className: 'preview-summary',
        text: ko.previewSummary(layoutLabel, cropCount, page.reviewState === 'review-needed', Boolean(page.overridden && page.origin === 'manual')),
        attrs: { 'data-testid': 'preview-summary', 'data-layout-id': page.layoutId },
      }),
    ]),
  );

  const frame = element('div', { className: 'pdf-preview-frame', attrs: { 'data-review': page.reviewState } });
  const pageSurface = element('div', { className: 'pdf-preview-page' });
  const canvas = element('canvas', { className: 'pdf-canvas', attrs: { 'data-testid': 'pdf-canvas', 'aria-label': ko.renderedPage(page.pageNumber) } }) as HTMLCanvasElement;
  const instructionsId = `crop-overlay-instructions-page-${page.pageNumber}`;
  const overlay = element('ol', {
    className: 'crop-overlay',
    attrs: {
      'data-testid': 'crop-overlay',
      'aria-label': ko.cropBoxesForPage(page.pageNumber),
      'aria-describedby': instructionsId,
    },
  });
  overlay.style.setProperty('--crop-count', String(cropCount));
  overlay.style.gridTemplateColumns = `repeat(${page.grid.columns}, 1fr)`;
  overlay.style.gridTemplateRows = `repeat(${page.grid.rows}, 1fr)`;
  for (const [cropIndex, crop] of page.cropBoxes.entries()) {
    overlay.append(createCropOverlayItem(crop, page, cropIndex, options));
  }
  pageSurface.append(canvas, overlay);
  frame.append(pageSurface);
  const visuals = element('div', { className: 'preview-visuals' });
  visuals.append(frame);
  if (cropCount > 0) {
    const safeIndex = clampCropIndex(options.selectedCropIndex ?? 0, cropCount);
    const slider = createCompareSlider({
      position: options.comparePosition ?? DEFAULT_COMPARE_POSITION,
      regionLabel: ko.compareRegionLabel,
      beforeLabel: ko.compareBefore,
      afterLabel: ko.compareAfter,
      handleLabel: ko.compareHandleLabel,
      caption: ko.compareHint(safeIndex + 1),
      captionId: `compare-caption-page-${page.pageNumber}`,
      valueText: (value) => ko.compareValue(value),
      onPosition: (position) => {
        options.onComparePosition?.(position);
      },
    });
    slider.dataset.cropIndex = String(safeIndex);
    visuals.append(slider);
  }
  stage.append(visuals);
  stage.append(createExpectedOutputPreview(page, options));
  stage.append(element('p', {
    className: 'sr-preview-summary visually-hidden',
    text: ko.cropInstructions,
    attrs: { id: instructionsId },
  }));

  if (page.reviewState === 'review-needed') {
    stage.append(element('div', {
      className: 'notice notice-warning',
      text: ko.reviewNeededPage,
      attrs: { 'data-testid': 'review-needed-page' },
    }));
  }

  return stage;
}

export function renderExpectedOutputPreviews(page: PagePlan, sourceCanvas: HTMLCanvasElement, root: ParentNode = document): void {
  const previewCanvases = root.querySelectorAll<HTMLCanvasElement>('[data-testid="expected-output-canvas"]');
  for (const canvas of previewCanvases) {
    const cropIndex = Number(canvas.dataset.cropIndex);
    const crop = page.cropBoxes[cropIndex];
    if (!crop) continue;
    renderExpectedOutputPreviewCanvas(sourceCanvas, canvas, crop, page.pageBox);
  }
}

export interface PreviewDisplayBounds {
  maxWidth: number;
  maxHeight: number;
}

/** Minimum preview height in CSS px, matching the previous `calc(100vh - 240px)` rule's floor. */
const MIN_PREVIEW_MAX_HEIGHT = 240;
const PREVIEW_VERTICAL_CHROME = 240;

/**
 * Fit the rendered PDF bitmap into the preview frame while preserving its aspect ratio.
 *
 * The canvas, the page surface, and the crop overlay must all share exactly this box.
 * Previously the canvas used `width: 100%; max-height: …; object-fit: contain`, so tall
 * (portrait) pages were letterboxed *inside* the canvas element while the overlay was
 * stretched to the element box, shifting/stretching every crop box horizontally.
 */
export function fitPreviewDisplaySize(bitmap: Pick<PdfBox, 'width' | 'height'>, bounds: PreviewDisplayBounds): Pick<PdfBox, 'width' | 'height'> {
  if (!(bitmap.width > 0) || !(bitmap.height > 0) || !(bounds.maxWidth > 0)) return { width: 0, height: 0 };
  const aspect = bitmap.width / bitmap.height;
  let width = bounds.maxWidth;
  let height = width / aspect;
  if (bounds.maxHeight > 0 && height > bounds.maxHeight) {
    height = bounds.maxHeight;
    width = height * aspect;
  }
  return { width: roundCssPx(width), height: roundCssPx(height) };
}

/** CSS height of the page when it fills `frameWidth` and nothing caps the height. */
export function naturalPreviewCssHeight(bitmap: Pick<PdfBox, 'width' | 'height'>, frameWidth: number, devicePixelRatio = 1): number {
  if (!(bitmap.width > 0) || !(bitmap.height > 0) || !(frameWidth > 0)) return 0;
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const naturalWidth = bitmap.width / ratio;
  const maxWidth = Math.min(frameWidth, naturalWidth);
  return maxWidth * (bitmap.height / bitmap.width);
}

/**
 * Height cap for the preview bitmap.
 * A user-chosen height (`--preview-max`) is the cap, so a drag can grow past the
 * mobile budget. The budget only applies before the user resizes.
 */
export function resolvePreviewMaxHeight(viewportHeight: number, budget: number, customMax: number): number {
  const viewportCap = viewportHeight > 0 ? Math.max(MIN_PREVIEW_MAX_HEIGHT, viewportHeight - PREVIEW_VERTICAL_CHROME) : 0;
  if (customMax > 0) return customMax;
  if (budget > 0) return viewportCap > 0 ? Math.min(viewportCap, budget) : budget;
  return viewportCap;
}

export function syncPreviewSurfaceToCanvas(canvas: HTMLCanvasElement): void {
  const pageSurface = canvas.closest<HTMLElement>('.pdf-preview-page');
  const overlay = pageSurface?.querySelector<HTMLElement>('.crop-overlay');
  if (!pageSurface || !overlay) return;
  const frame = pageSurface.closest<HTMLElement>('.pdf-preview-frame') ?? pageSurface.parentElement;
  const stage = canvas.closest<HTMLElement>('.preview-stage');
  const frameWidth = frame?.clientWidth ?? 0;
  const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  // Never upscale past the rendered bitmap's CSS size (keeps text crisp, same as before).
  const naturalWidth = canvas.width / ratio;
  const maxWidth = naturalWidth > 0 ? Math.min(frameWidth, naturalWidth) : frameWidth;
  const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight;
  const budget = readPositiveCssPx(stage, '--preview-budget');
  const customMax = readPositiveCssPx(stage, '--preview-max');
  const maxHeight = resolvePreviewMaxHeight(viewportHeight, budget, customMax);
  const size = fitPreviewDisplaySize({ width: canvas.width, height: canvas.height }, { maxWidth, maxHeight });
  if (size.width <= 0 || size.height <= 0) return;
  const width = `${size.width}px`;
  const height = `${size.height}px`;
  canvas.style.width = width;
  canvas.style.height = height;
  pageSurface.style.width = width;
  pageSurface.style.height = height;
  overlay.style.width = width;
  overlay.style.height = height;
}

function outputPreviewPixelSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  const cssWidth = canvas.clientWidth > 0 ? canvas.clientWidth : OUTPUT_PREVIEW_CSS_WIDTH;
  return bitmapSizeForCss(cssWidth, (cssWidth * A4_LANDSCAPE_PAGE.height) / A4_LANDSCAPE_PAGE.width);
}

function comparePreviewPixelSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  const cssWidth = canvas.clientWidth > 0 ? canvas.clientWidth : COMPARE_CSS_WIDTH;
  const cssHeight = canvas.clientHeight > 0 ? canvas.clientHeight : (cssWidth * A4_LANDSCAPE_PAGE.height) / A4_LANDSCAPE_PAGE.width;
  return bitmapSizeForCss(cssWidth, cssHeight);
}

/**
 * Re-render the source page so each crop is sampled at the preview's device resolution
 * instead of upscaling the smaller page canvas.
 */
export async function sharpenCropPreviews(
  pdf: PdfJsDocumentLike,
  page: PagePlan,
  root: ParentNode,
  compareCropIndex: number,
  shouldContinue: () => boolean = () => true,
): Promise<void> {
  if (!shouldContinue() || page.cropBoxes.length === 0) return;
  const visualSize = visualPageSize(page.pageBox, page.pageBox.rotation ?? 0);
  let scale = 1;
  const outputCanvases = root.querySelectorAll<HTMLCanvasElement>('[data-testid="expected-output-canvas"]');
  outputCanvases.forEach((canvas) => {
    const pixels = outputPreviewPixelSize(canvas);
    const crop = page.cropBoxes[Number(canvas.dataset.cropIndex)];
    if (!crop) return;
    const visual = pdfBoxToVisualRect(crop, page.pageBox);
    scale = Math.max(scale, pixels.width / Math.max(1, visual.width));
  });
  const compare = root.querySelector<HTMLCanvasElement>('[data-testid="compare-before"]');
  const compareCrop = page.cropBoxes[compareCropIndex];
  if (compare && compareCrop) {
    const pixels = comparePreviewPixelSize(compare);
    const visual = pdfBoxToVisualRect(compareCrop, page.pageBox);
    scale = Math.max(scale, pixels.width / Math.max(1, visual.width));
  }
  const pixelWidth = Math.min(2400, Math.max(2, Math.ceil(visualSize.width * scale)));
  const offscreen = document.createElement('canvas');
  await renderPdfPageToCanvas(pdf, page.pageNumber, offscreen, pixelWidth, 1);
  if (!shouldContinue()) return;
  renderExpectedOutputPreviews(page, offscreen, root);
  renderCompareCanvases(page, offscreen, compareCropIndex, root);
}

function roundCssPx(value: number): number {
  return Math.floor(value * 100) / 100;
}

function readPositiveCssPx(element: HTMLElement | null, name: string): number {
  if (!element || typeof getComputedStyle !== 'function') return 0;
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(name));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function renderExpectedOutputPreviewCanvas(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
  crop: CropBox,
  pageBox: PageBox,
): void {
  const pixels = outputPreviewPixelSize(targetCanvas);
  targetCanvas.width = pixels.width;
  targetCanvas.height = pixels.height;
  const context = targetCanvas.getContext('2d');
  if (!context) return;

  context.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

  const geometry = expectedOutputPreviewGeometry(
    { width: sourceCanvas.width, height: sourceCanvas.height },
    crop,
    pageBox,
    { width: targetCanvas.width, height: targetCanvas.height },
  );
  if (geometry.sourceWidth <= 0 || geometry.sourceHeight <= 0 || geometry.drawWidth <= 0 || geometry.drawHeight <= 0) return;

  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    sourceCanvas,
    geometry.sourceX,
    geometry.sourceY,
    geometry.sourceWidth,
    geometry.sourceHeight,
    geometry.drawX,
    geometry.drawY,
    geometry.drawWidth,
    geometry.drawHeight,
  );
}

export function renderCompareCanvases(
  page: PagePlan,
  sourceCanvas: HTMLCanvasElement,
  cropIndex: number,
  root: ParentNode = document,
): void {
  const before = root.querySelector<HTMLCanvasElement>('[data-testid="compare-before"]');
  const after = root.querySelector<HTMLCanvasElement>('[data-testid="compare-after"]');
  const crop = page.cropBoxes[cropIndex];
  if (!before || !after || !crop) return;
  paintCompareCanvas(sourceCanvas, before, crop, page.pageBox, 'source');
  paintCompareCanvas(sourceCanvas, after, crop, page.pageBox, 'output');
}

function paintCompareCanvas(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
  crop: CropBox,
  pageBox: PageBox,
  mode: 'source' | 'output',
): void {
  const pixels = comparePreviewPixelSize(targetCanvas);
  targetCanvas.width = pixels.width;
  targetCanvas.height = pixels.height;
  const context = targetCanvas.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
  const geometry = expectedOutputPreviewGeometry(
    { width: sourceCanvas.width, height: sourceCanvas.height },
    crop,
    pageBox,
    { width: targetCanvas.width, height: targetCanvas.height },
  );
  if (geometry.sourceWidth <= 0 || geometry.sourceHeight <= 0) return;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  if (mode === 'output') {
    if (geometry.drawWidth <= 0 || geometry.drawHeight <= 0) return;
    context.drawImage(
      sourceCanvas,
      geometry.sourceX,
      geometry.sourceY,
      geometry.sourceWidth,
      geometry.sourceHeight,
      geometry.drawX,
      geometry.drawY,
      geometry.drawWidth,
      geometry.drawHeight,
    );
    return;
  }
  const fitted = coverRect(geometry.sourceWidth, geometry.sourceHeight, targetCanvas.width, targetCanvas.height);
  if (fitted.width <= 0 || fitted.height <= 0) return;
  context.drawImage(
    sourceCanvas,
    geometry.sourceX,
    geometry.sourceY,
    geometry.sourceWidth,
    geometry.sourceHeight,
    fitted.x,
    fitted.y,
    fitted.width,
    fitted.height,
  );
}

function clampCropIndex(index: number, cropCount: number): number {
  if (cropCount <= 0) return 0;
  if (!Number.isInteger(index) || index < 0) return 0;
  return Math.min(index, cropCount - 1);
}

export function expectedOutputPreviewGeometry(
  sourceCanvasSize: Pick<PdfBox, 'width' | 'height'>,
  crop: PdfBox,
  pageBox: PageBox,
  targetSize: Pick<PdfBox, 'width' | 'height'> = bitmapSizeForCss(OUTPUT_PREVIEW_CSS_WIDTH, OUTPUT_PREVIEW_CSS_HEIGHT),
): ExpectedOutputPreviewGeometry {
  const visualSize = visualPageSize(pageBox, pageBox.rotation ?? 0);
  const visualRect = pdfBoxToVisualRect(crop, pageBox);
  const placement = fitCropWithinA4Landscape(visualRect);
  const sourceX = scaleDimension(visualRect.x, visualSize.width, sourceCanvasSize.width);
  const sourceY = scaleDimension(visualRect.y, visualSize.height, sourceCanvasSize.height);
  const sourceWidth = scaleDimension(visualRect.width, visualSize.width, sourceCanvasSize.width);
  const sourceHeight = scaleDimension(visualRect.height, visualSize.height, sourceCanvasSize.height);
  const drawX = scaleDimension(placement.drawX, placement.pageWidth, targetSize.width);
  const drawWidth = scaleDimension(placement.drawWidth, placement.pageWidth, targetSize.width);
  const drawHeight = scaleDimension(placement.drawHeight, placement.pageHeight, targetSize.height);
  const drawY = scaleDimension(
    placement.pageHeight - placement.drawY - placement.drawHeight,
    placement.pageHeight,
    targetSize.height,
  );
  return {
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    drawX,
    drawY,
    drawWidth,
    drawHeight,
    targetWidth: targetSize.width,
    targetHeight: targetSize.height,
  };
}

function createExpectedOutputPreview(page: PagePlan, options: PreviewStageOptions): HTMLElement {
  const preview = element('section', {
    className: 'expected-output-preview',
    attrs: {
      'aria-label': ko.expectedOutputLabel(page.pageNumber),
      'data-testid': 'expected-output-preview',
    },
  }, [
    element('div', { className: 'expected-output-heading' }, [
      element('h3', { text: ko.expectedOutputTitle }),
      element('p', {
        className: 'muted',
        text: ko.expectedOutputHint,
      }),
    ]),
  ]);

  if (page.cropBoxes.length === 0) {
    preview.append(element('p', {
      className: 'muted',
      text: ko.expectedOutputEmpty,
      attrs: { 'data-testid': 'expected-output-empty' },
    }));
    return preview;
  }

  const list = element('ol', { className: 'expected-output-list' });
  let draggedCropIndex: number | null = null;
  for (const [cropIndex, crop] of page.cropBoxes.entries()) {
    const canvas = element('canvas', {
      className: 'expected-output-canvas',
      attrs: {
        width: String(bitmapSizeForCss(OUTPUT_PREVIEW_CSS_WIDTH, OUTPUT_PREVIEW_CSS_HEIGHT).width),
        height: String(bitmapSizeForCss(OUTPUT_PREVIEW_CSS_WIDTH, OUTPUT_PREVIEW_CSS_HEIGHT).height),
        'data-testid': 'expected-output-canvas',
        'aria-label': ko.expectedCanvas(cropIndex + 1, crop.label),
      },
      dataset: { cropIndex: String(cropIndex) },
    }) as HTMLCanvasElement;
    const deleteButton = element('button', {
      className: 'expected-output-delete',
      text: ko.delete,
      attrs: {
        type: 'button',
        'data-testid': 'expected-output-delete-button',
        'aria-label': ko.deleteSlide(cropIndex + 1),
      },
    });
    deleteButton.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onUpdateCropBoxes?.({
        pageIndex: page.pageIndex,
        cropBoxes: removeCropBoxAt(page.cropBoxes, cropIndex),
        interaction: 'delete',
        fromIndex: cropIndex,
      });
    });

    const item = element('li', {
      className: options.selectedCropIndex === cropIndex ? 'expected-output-card is-selected' : 'expected-output-card',
      attrs: {
        draggable: 'true',
        'data-testid': 'expected-output-card',
        'data-crop-x': String(crop.x),
        'data-crop-y': String(crop.y),
        'aria-label': ko.outputCard(cropIndex + 1),
      },
    }, [
      canvas,
      element('div', { className: 'expected-output-card-footer' }, [
        element('span', { className: 'expected-output-label', text: ko.outputLabel(cropIndex + 1) }),
        deleteButton,
      ]),
    ]);
    item.addEventListener('click', (event) => {
      if ((event.target as Element | null)?.closest('button')) return;
      options.onSelectCropBox?.({ pageIndex: page.pageIndex, cropIndex, cropBox: crop });
    });
    item.addEventListener('dragstart', (event) => {
      draggedCropIndex = cropIndex;
      item.classList.add('is-dragging');
      event.dataTransfer?.setData('text/plain', String(cropIndex));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    item.addEventListener('dragend', () => {
      draggedCropIndex = null;
      clearExpectedOutputDragState(list);
    });
    item.addEventListener('dragover', (event) => {
      if (draggedCropIndex === null || draggedCropIndex === cropIndex) return;
      event.preventDefault();
      item.classList.add('is-drop-target');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    });
    item.addEventListener('dragleave', () => {
      item.classList.remove('is-drop-target');
    });
    item.addEventListener('drop', (event) => {
      event.preventDefault();
      const fromIndex = parseDragCropIndex(event.dataTransfer?.getData('text/plain'), draggedCropIndex);
      draggedCropIndex = null;
      clearExpectedOutputDragState(list);
      if (fromIndex === null || fromIndex === cropIndex) return;
      options.onUpdateCropBoxes?.({
        pageIndex: page.pageIndex,
        cropBoxes: moveCropBox(page.cropBoxes, fromIndex, cropIndex),
        interaction: 'reorder',
        fromIndex,
        toIndex: cropIndex,
      });
    });
    list.append(item);
  }
  preview.append(list);
  return preview;
}

function moveCropBox(cropBoxes: readonly CropBox[], fromIndex: number, toIndex: number): CropBox[] {
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return [...cropBoxes];
  if (fromIndex < 0 || fromIndex >= cropBoxes.length || toIndex < 0 || toIndex >= cropBoxes.length || fromIndex === toIndex) return [...cropBoxes];
  const next = [...cropBoxes];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return [...cropBoxes];
  next.splice(toIndex, 0, moved);
  return next;
}

function removeCropBoxAt(cropBoxes: readonly CropBox[], cropIndex: number): CropBox[] {
  return cropBoxes.filter((_, index) => index !== cropIndex);
}

function parseDragCropIndex(value: string | undefined, fallback: number | null): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function clearExpectedOutputDragState(list: HTMLElement): void {
  for (const item of list.querySelectorAll('.expected-output-card')) {
    item.classList.remove('is-dragging', 'is-drop-target');
  }
}

function previewStageClassName(page: PagePlan): string {
  const classes = ['preview-stage'];
  if (page.reviewState === 'review-needed') classes.push('is-review-needed');
  if (page.overridden && page.origin === 'manual') classes.push('is-manual-crop');
  return classes.join(' ');
}

function previewEyebrow(page: PagePlan): string {
  if (page.overridden && page.origin === 'manual') return ko.manualCrop;
  if (page.overridden) return ko.userOverride;
  if (page.reviewState === 'review-needed') return ko.reviewNeeded;
  return ko.suggestedLayout;
}

function createCropOverlayItem(crop: CropBox, page: PagePlan, cropIndex: number, options: PreviewStageOptions): HTMLElement {
  const isSelected = options.selectedCropIndex === cropIndex;
  let currentCrop = crop;
  const item = element('li', {
    className: cropOverlayItemClassName(isSelected, page),
    attrs: {
      title: ko.cropTitle(crop.label),
      'data-selected-label': ko.selectedCrop,
      'data-crop-label': crop.label,
      'data-crop-index': String(cropIndex),
      'data-testid': 'crop-overlay-item',
      role: 'button',
      tabindex: '0',
      'aria-pressed': isSelected ? 'true' : 'false',
      'aria-label': cropAriaLabel(crop, page, cropIndex),
    },
  });
  item.append(
    element('span', { className: 'crop-label', text: crop.label }),
    ...RESIZE_HANDLES.map((handle) => element('span', {
      className: `crop-resize-handle crop-resize-handle-${handle}`,
      attrs: {
        'aria-hidden': 'true',
        'data-resize-handle': handle,
      },
    })),
  );
  const rememberCrop = (nextCrop: CropBox): void => {
    currentCrop = nextCrop;
  };
  applyCropOverlayStyle(item, crop, page.pageBox);
  item.addEventListener('pointerdown', (event) => handleCropPointerDown(event, item, currentCrop, page, cropIndex, options, rememberCrop));
  item.addEventListener('keydown', (event) => handleCropKeyDown(event, item, currentCrop, page, cropIndex, options, rememberCrop));
  item.addEventListener('click', () => selectCrop(currentCrop, page, cropIndex, options));
  return item;
}

function cropOverlayItemClassName(isSelected: boolean, page: PagePlan): string {
  const classes = ['crop-overlay-item'];
  if (isSelected) classes.push('is-selected');
  if (page.overridden && page.origin === 'manual') classes.push('is-manual-crop');
  return classes.join(' ');
}

function cropAriaLabel(crop: CropBox, page: PagePlan, cropIndex: number): string {
  return ko.cropAria(page.pageNumber, cropIndex + 1, page.cropBoxes.length, crop.label, formatDimension(crop.width), formatDimension(crop.height));
}

function handleCropPointerDown(
  event: PointerEvent,
  item: HTMLElement,
  crop: CropBox,
  page: PagePlan,
  cropIndex: number,
  options: PreviewStageOptions,
  onLocalCropChange: (crop: CropBox) => void,
): void {
  if (event.button !== 0) return;
  const overlay = item.closest<HTMLOListElement>('.crop-overlay');
  if (!overlay) return;
  const handle = (event.target as HTMLElement | null)?.dataset.resizeHandle as ResizeHandle | undefined;
  const startVisualRect = pdfBoxToVisualRect(crop, page.pageBox);
  const overlayRect = overlay.getBoundingClientRect();
  const visualSize = visualPageSize(page.pageBox, page.pageBox.rotation ?? 0);
  const dragState = {
    clientX: event.clientX,
    clientY: event.clientY,
    crop,
    cropIndex,
    handle,
    item,
    overlayRect,
    page,
    startVisualRect,
    visualSize,
  };
  selectCrop(crop, page, cropIndex, options);
  item.setPointerCapture(event.pointerId);
  event.preventDefault();

  let lastCrop = crop;
  const onPointerMove = (moveEvent: PointerEvent): void => {
    const nextCrop = cropFromPointerDrag(moveEvent, dragState);
    lastCrop = nextCrop;
    onLocalCropChange(nextCrop);
    applyCropOverlayStyle(item, nextCrop, page.pageBox);
  };
  const stopTracking = (endEvent: PointerEvent): void => {
    item.releasePointerCapture(endEvent.pointerId);
    item.removeEventListener('pointermove', onPointerMove);
    item.removeEventListener('pointerup', stopTracking);
    item.removeEventListener('pointercancel', stopTracking);
    if (endEvent.type === 'pointerup') {
      emitCropUpdate(lastCrop, page, cropIndex, handle ? 'resize' : 'move', options);
    }
  };
  item.addEventListener('pointermove', onPointerMove);
  item.addEventListener('pointerup', stopTracking);
  item.addEventListener('pointercancel', stopTracking);
}

function handleCropKeyDown(
  event: KeyboardEvent,
  item: HTMLElement,
  crop: CropBox,
  page: PagePlan,
  cropIndex: number,
  options: PreviewStageOptions,
  onLocalCropChange: (crop: CropBox) => void,
): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    selectCrop(crop, page, cropIndex, options);
    return;
  }
  if (!isArrowKey(event.key)) return;

  event.preventDefault();
  selectCrop(crop, page, cropIndex, options);
  const step = event.shiftKey ? KEYBOARD_LARGE_NUDGE : KEYBOARD_NUDGE;
  const visualRect = pdfBoxToVisualRect(crop, page.pageBox);
  const visualSize = visualPageSize(page.pageBox, page.pageBox.rotation ?? 0);
  const nextVisualRect = event.altKey
    ? resizeVisualRectWithKeyboard(visualRect, visualSize, event.key, step)
    : moveVisualRectWithKeyboard(visualRect, visualSize, event.key, step);
  const nextCrop = cropBoxFromVisualRect(crop, nextVisualRect, page.pageBox);
  onLocalCropChange(nextCrop);
  applyCropOverlayStyle(item, nextCrop, page.pageBox);
  emitCropUpdate(nextCrop, page, cropIndex, 'keyboard', options);
}

function selectCrop(cropBox: CropBox, page: PagePlan, cropIndex: number, options: PreviewStageOptions): void {
  options.onSelectCropBox?.({
    pageIndex: page.pageIndex,
    cropIndex,
    cropBox,
  });
}

function emitCropUpdate(cropBox: CropBox, page: PagePlan, cropIndex: number, interaction: CropInteraction, options: PreviewStageOptions): void {
  const cropBoxes = page.cropBoxes.map((existingCrop, index) => (index === cropIndex ? cropBox : existingCrop));
  options.onUpdateCropBox?.({
    pageIndex: page.pageIndex,
    cropIndex,
    cropBoxes,
    cropBox,
    interaction,
  });
}

function cropFromPointerDrag(
  event: PointerEvent,
  dragState: {
    clientX: number;
    clientY: number;
    crop: CropBox;
    handle: ResizeHandle | undefined;
    overlayRect: DOMRect;
    page: PagePlan;
    startVisualRect: PdfBox;
    visualSize: VisualSize;
  },
): CropBox {
  const deltaX = ((event.clientX - dragState.clientX) / dragState.overlayRect.width) * dragState.visualSize.width;
  const deltaY = ((event.clientY - dragState.clientY) / dragState.overlayRect.height) * dragState.visualSize.height;
  const nextVisualRect = dragState.handle
    ? resizeVisualRect(dragState.startVisualRect, dragState.visualSize, dragState.handle, deltaX, deltaY)
    : moveVisualRect(dragState.startVisualRect, dragState.visualSize, deltaX, deltaY);
  return cropBoxFromVisualRect(dragState.crop, nextVisualRect, dragState.page.pageBox);
}

function moveVisualRectWithKeyboard(visualRect: PdfBox, visualSize: VisualSize, key: string, step: number): PdfBox {
  const delta = arrowDelta(key, step);
  return moveVisualRect(visualRect, visualSize, delta.x, delta.y);
}

function resizeVisualRectWithKeyboard(visualRect: PdfBox, visualSize: VisualSize, key: string, step: number): PdfBox {
  const delta = arrowDelta(key, step);
  return resizeVisualRect(visualRect, visualSize, 'se', delta.x, delta.y);
}

function moveVisualRect(visualRect: PdfBox, visualSize: VisualSize, deltaX: number, deltaY: number): PdfBox {
  return {
    ...visualRect,
    x: clamp(visualRect.x + deltaX, 0, Math.max(0, visualSize.width - visualRect.width)),
    y: clamp(visualRect.y + deltaY, 0, Math.max(0, visualSize.height - visualRect.height)),
  };
}

function resizeVisualRect(visualRect: PdfBox, visualSize: VisualSize, handle: ResizeHandle, deltaX: number, deltaY: number): PdfBox {
  let left = visualRect.x;
  let top = visualRect.y;
  let right = visualRect.x + visualRect.width;
  let bottom = visualRect.y + visualRect.height;

  if (handle.includes('w')) left = clamp(left + deltaX, 0, right - MIN_VISUAL_CROP_SIZE);
  if (handle.includes('e')) right = clamp(right + deltaX, left + MIN_VISUAL_CROP_SIZE, visualSize.width);
  if (handle.includes('n')) top = clamp(top + deltaY, 0, bottom - MIN_VISUAL_CROP_SIZE);
  if (handle.includes('s')) bottom = clamp(bottom + deltaY, top + MIN_VISUAL_CROP_SIZE, visualSize.height);

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  };
}

function cropBoxFromVisualRect(crop: CropBox, visualRect: PdfBox, pageBox: PageBox): CropBox {
  const pdfRect = visualRectToPdfBox(visualRect, pageBox);
  return {
    ...crop,
    x: pdfRect.x,
    y: pdfRect.y,
    left: pdfRect.x,
    bottom: pdfRect.y,
    width: pdfRect.width,
    height: pdfRect.height,
  };
}

function applyCropOverlayStyle(item: HTMLElement, crop: CropBox, pageBox: PageBox): void {
  const rect = cropBoxToVisualPercentRect(crop, pageBox);
  item.style.left = rect.left;
  item.style.top = rect.top;
  item.style.width = rect.width;
  item.style.height = rect.height;
  item.setAttribute('aria-label', ko.cropAriaShort(crop.label, formatDimension(crop.width), formatDimension(crop.height)));
}

function isArrowKey(key: string): boolean {
  return key === 'ArrowUp' || key === 'ArrowRight' || key === 'ArrowDown' || key === 'ArrowLeft';
}

function arrowDelta(key: string, step: number): { x: number; y: number } {
  switch (key) {
    case 'ArrowUp':
      return { x: 0, y: -step };
    case 'ArrowRight':
      return { x: step, y: 0 };
    case 'ArrowDown':
      return { x: 0, y: step };
    case 'ArrowLeft':
      return { x: -step, y: 0 };
    default:
      return { x: 0, y: 0 };
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatDimension(value: number): string {
  return Number(value.toFixed(1)).toString();
}

function cropBoxToVisualPercentRect(crop: PdfBox, pageBox: PageBox): { left: string; top: string; width: string; height: string } {
  const visualSize = visualPageSize(pageBox, pageBox.rotation ?? 0);
  const visualRect = pdfBoxToVisualRect(crop, pageBox);
  return {
    left: toPercent(visualRect.x, visualSize.width),
    top: toPercent(visualRect.y, visualSize.height),
    width: toPercent(visualRect.width, visualSize.width),
    height: toPercent(visualRect.height, visualSize.height),
  };
}

function toPercent(value: number, whole: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(whole) || whole <= 0) return '0%';
  return `${Number(((value / whole) * 100).toFixed(4))}%`;
}

function scaleDimension(value: number, sourceWhole: number, targetWhole: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(sourceWhole) || !Number.isFinite(targetWhole) || sourceWhole <= 0) return 0;
  return (value / sourceWhole) * targetWhole;
}
