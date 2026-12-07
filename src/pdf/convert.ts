import {
  clip,
  drawObject,
  endPath,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  rotateRadians,
  scale,
  translate,
  type PDFEmbeddedPage,
  type PDFPage,
} from 'pdf-lib';
import { ko } from '../i18n';
import type { ConversionPlan as AppConversionPlan, CropBox, ExportResult, PageBox, PdfBox, WorkloadWarning } from '../types';
import { assertCropBoxesBounded } from './grid';
import { hashBytes } from './hash';

export type ConversionPlan = AppConversionPlan | LegacyConvertPlan;

export const A4_LANDSCAPE_PAGE = Object.freeze({
  width: 841.889764,
  height: 595.275591,
});

export const A4_LANDSCAPE_BACKGROUND = Object.freeze({
  red: 1,
  green: 1,
  blue: 1,
});

export interface ConversionProgress {
  completed: number;
  total: number;
  label: string;
}

export interface LegacyConvertPlan {
  regions?: Array<{ sourcePageIndex: number; cropBox: PdfBox | { left: number; bottom: number; width: number; height: number }; label?: string }>;
  sourcePageCount?: number;
}

export async function createSplitPdf(
  sourceBytes: Uint8Array,
  plan: AppConversionPlan,
  onProgress?: (progress: ConversionProgress) => void,
): Promise<ExportResult> {
  const result = await convertPdfSlides(sourceBytes, plan, onProgress);
  const sourceHash = await hashBytes(sourceBytes);
  return {
    bytes: result.bytes,
    outputFileName: plan.outputFileName,
    outputPageCount: result.outputPageCount,
    sourceHashBefore: sourceHash,
    sourceHashAfter: await hashBytes(sourceBytes),
  };
}

export async function convertPdfSlides(
  sourceBytes: Uint8Array,
  plan: AppConversionPlan | LegacyConvertPlan,
  onProgress?: (progress: ConversionProgress) => void,
): Promise<{ bytes: Uint8Array; outputPageCount: number; sourceHashBefore: string; sourceHashAfter: string }> {
  const sourceHashBefore = await hashBytes(sourceBytes);
  const sourceDoc = await PDFDocument.load(sourceBytes.slice(), { updateMetadata: false });
  const outputDoc = await PDFDocument.create();
  const sourcePages = sourceDoc.getPages();
  const regions = normalizeRegions(plan);
  const embedded = await embedRegionsBySourcePage(outputDoc, sourcePages, regions);
  let completed = 0;

  for (const item of embedded) {
    drawEmbeddedCrop(outputDoc, item.embeddedPage, item.crop, item.rotation, item.originX, item.originY);
    completed += 1;
    onProgress?.({ completed, total: regions.length, label: item.label ?? String(completed) });
  }

  const bytes = await outputDoc.save({ useObjectStreams: true });
  return { bytes, outputPageCount: regions.length, sourceHashBefore, sourceHashAfter: await hashBytes(sourceBytes) };
}

export async function extractPageBoxes(sourceBytes: Uint8Array): Promise<PageBox[]> {
  const sourceDoc = await PDFDocument.load(sourceBytes.slice(), { updateMetadata: false });
  return sourceDoc.getPages().map(getEffectivePageBox);
}

export function getEffectivePageBox(page: PDFPage): PageBox {
  const cropBox = page.getCropBox();
  const mediaBox = page.getMediaBox();
  const effective = cropBox.width > 0 && cropBox.height > 0 ? cropBox : mediaBox;
  return {
    x: roundPdfPoint(effective.x),
    y: roundPdfPoint(effective.y),
    width: roundPdfPoint(effective.width),
    height: roundPdfPoint(effective.height),
    rotation: page.getRotation().angle,
  };
}

export function validateCropBox(cropBox: PdfBox | { left: number; bottom: number; width: number; height: number }, effectiveBox: PageBox | { left: number; bottom: number; width: number; height: number }, label = 'crop box'): CropBox {
  const crop = normalizeCropBox(cropBox);
  const pageBox = normalizePageBox(effectiveBox);
  assertCropBoxesBounded([crop], pageBox);
  return { ...crop, left: crop.x, bottom: crop.y, pageIndex: 0, pageNumber: 1, order: 1, label, row: 0, column: 0 };
}

export function createWorkloadWarnings(input: {
  sourceBytes: number;
  sourcePageCount: number;
  estimatedOutputPages: number;
}): WorkloadWarning[] {
  const warnings: WorkloadWarning[] = [];
  if (input.sourceBytes > 100 * 1024 * 1024) warnings.push({ code: 'large-source-file', message: ko.warnLargeFile });
  if (input.sourcePageCount > 200) warnings.push({ code: 'many-source-pages', message: ko.warnManyPages });
  if (input.estimatedOutputPages > 1000) warnings.push({ code: 'many-output-pages', message: ko.warnManyOutput });
  return warnings;
}

export interface A4LandscapePlacement {
  pageWidth: number;
  pageHeight: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
}

export function fitCropWithinA4Landscape(crop: Pick<PdfBox, 'width' | 'height'>): A4LandscapePlacement {
  if (crop.width <= 0 || crop.height <= 0) throw new RangeError(ko.cropPositive);
  const scale = Math.min(A4_LANDSCAPE_PAGE.width / crop.width, A4_LANDSCAPE_PAGE.height / crop.height);
  const drawWidth = roundPdfPoint(crop.width * scale);
  const drawHeight = roundPdfPoint(crop.height * scale);
  return {
    pageWidth: A4_LANDSCAPE_PAGE.width,
    pageHeight: A4_LANDSCAPE_PAGE.height,
    drawX: roundPdfPoint((A4_LANDSCAPE_PAGE.width - drawWidth) / 2),
    drawY: roundPdfPoint((A4_LANDSCAPE_PAGE.height - drawHeight) / 2),
    drawWidth,
    drawHeight,
  };
}

/**
 * Size of a PDF-space crop as the reader sees it once the source page's /Rotate is applied.
 * PDF.js previews (and every PDF viewer) show rotated pages upright, so the A4 fit must use
 * this visual size, not the raw (unrotated) crop width/height.
 */
export function visualCropSize(crop: Pick<PdfBox, 'width' | 'height'>, rotation = 0): Pick<PdfBox, 'width' | 'height'> {
  const normalized = normalizePageRotation(rotation);
  return normalized === 90 || normalized === 270 ? { width: crop.height, height: crop.width } : { width: crop.width, height: crop.height };
}

/**
 * Where to anchor drawPage() so an embedded (unrotated) crop, rotated clockwise by the source
 * page's /Rotate, lands exactly on the contain-and-center placement rectangle.
 * pdf-lib rotates counter-clockwise around (x, y), so we pass -rotation.
 */
export function rotatedDrawOrigin(placement: A4LandscapePlacement, rotation = 0): { x: number; y: number; rotate: number } {
  const normalized = normalizePageRotation(rotation);
  const { drawX, drawY, drawWidth, drawHeight } = placement;
  switch (normalized) {
    case 90:
      return { x: drawX, y: drawY + drawHeight, rotate: -90 };
    case 180:
      return { x: drawX + drawWidth, y: drawY + drawHeight, rotate: -180 };
    case 270:
      return { x: drawX + drawWidth, y: drawY, rotate: -270 };
    case 0:
    default:
      return { x: drawX, y: drawY, rotate: 0 };
  }
}

interface EmbeddedCrop {
  embeddedPage: PDFEmbeddedPage;
  crop: PdfBox;
  rotation: number;
  originX: number;
  originY: number;
  label?: string;
}

/**
 * Embed each source page once. Every crop draws that same form and clips to its rectangle,
 * so images, fonts, and the content stream are stored a single time.
 */
async function embedRegionsBySourcePage(
  outputDoc: PDFDocument,
  sourcePages: PDFPage[],
  regions: Array<{ sourcePageIndex: number; cropBox: PdfBox | { left: number; bottom: number; width: number; height: number }; label?: string }>,
): Promise<EmbeddedCrop[]> {
  const groups = new Map<number, Array<{ order: number; crop: PdfBox; label?: string }>>();
  regions.forEach((region, order) => {
    const crop = normalizeCropBox(region.cropBox);
    const group = groups.get(region.sourcePageIndex) ?? [];
    group.push({ order, crop, ...(region.label ? { label: region.label } : {}) });
    groups.set(region.sourcePageIndex, group);
  });

  const embedded: EmbeddedCrop[] = new Array(regions.length);
  // One embedPages call shares fonts and images that the source pages already share.
  const orderedIndexes = [...groups.keys()];
  const embeddedByIndex = new Map<number, PDFEmbeddedPage>();
  const pagesToEmbed = orderedIndexes.map((index) => {
    const page = sourcePages[index];
    if (!page) throw new Error(ko.sourcePageMissing(index + 1));
    return page;
  });
  const embeddedPages = await outputDoc.embedPages(pagesToEmbed);
  orderedIndexes.forEach((index, position) => {
    const embeddedPage = embeddedPages[position];
    if (!embeddedPage) throw new Error(ko.embedFailed);
    embeddedByIndex.set(index, embeddedPage);
  });
  for (const [sourcePageIndex, items] of groups) {
    const sourcePage = sourcePages[sourcePageIndex];
    if (!sourcePage) throw new Error(ko.sourcePageMissing(sourcePageIndex + 1));
    const pageBox = getEffectivePageBox(sourcePage);
    assertCropBoxesBounded(items.map((item) => item.crop), pageBox);
    const media = sourcePage.getMediaBox();
    const embeddedPage = embeddedByIndex.get(sourcePageIndex);
    if (!embeddedPage) throw new Error(ko.embedFailed);
    for (const item of items) {
      embedded[item.order] = {
        embeddedPage,
        crop: item.crop,
        rotation: pageBox.rotation ?? 0,
        originX: media.x,
        originY: media.y,
        ...(item.label ? { label: item.label } : {}),
      };
    }
  }
  return embedded;
}

function drawEmbeddedCrop(
  outputDoc: PDFDocument,
  embeddedPage: PDFEmbeddedPage,
  crop: PdfBox,
  rotation: number,
  originX = 0,
  originY = 0,
): void {
  const visualSize = visualCropSize(crop, rotation);
  const placement = fitCropWithinA4Landscape(visualSize);
  const outputPage = outputDoc.addPage([placement.pageWidth, placement.pageHeight]);
  outputPage.drawRectangle({
    x: 0,
    y: 0,
    width: placement.pageWidth,
    height: placement.pageHeight,
    color: rgb(A4_LANDSCAPE_BACKGROUND.red, A4_LANDSCAPE_BACKGROUND.green, A4_LANDSCAPE_BACKGROUND.blue),
  });
  const normalizedRotation = normalizePageRotation(rotation);
  const swapped = normalizedRotation === 90 || normalizedRotation === 270;
  const xScale = (swapped ? placement.drawHeight : placement.drawWidth) / crop.width;
  const yScale = (swapped ? placement.drawWidth : placement.drawHeight) / crop.height;
  const anchor = rotatedDrawOrigin(placement, rotation);
  const localX = crop.x - originX;
  const localY = crop.y - originY;
  const xObjectKey = outputPage.node.newXObject('EmbeddedPdfPage', embeddedPage.ref);
  outputPage.pushOperators(
    pushGraphicsState(),
    rectangle(placement.drawX, placement.drawY, placement.drawWidth, placement.drawHeight),
    clip(),
    endPath(),
    translate(anchor.x, anchor.y),
    rotateRadians((anchor.rotate * Math.PI) / 180),
    scale(xScale, yScale),
    translate(-localX, -localY),
    drawObject(xObjectKey),
    popGraphicsState(),
  );
}

function normalizePageRotation(rotation: number): number {
  return (((Math.round(rotation / 90) * 90) % 360) + 360) % 360;
}

function normalizeRegions(plan: AppConversionPlan | LegacyConvertPlan): Array<{ sourcePageIndex: number; cropBox: PdfBox | { left: number; bottom: number; width: number; height: number }; label?: string }> {
  if ('regions' in plan && plan.regions) return plan.regions;
  if ('pages' in plan) {
    return plan.pages.flatMap((page) => page.cropBoxes.map((cropBox) => ({ sourcePageIndex: page.pageIndex, cropBox, label: cropBox.label })));
  }
  return [];
}

function normalizeCropBox(crop: PdfBox | { left: number; bottom: number; width: number; height: number }): PdfBox {
  if ('left' in crop) return { x: crop.left, y: crop.bottom, width: crop.width, height: crop.height };
  return crop;
}

function normalizePageBox(box: PageBox | { left: number; bottom: number; width: number; height: number }): PageBox {
  if ('left' in box) return { x: box.left, y: box.bottom, width: box.width, height: box.height };
  return box;
}

function roundPdfPoint(value: number): number {
  return Number(value.toFixed(6));
}
