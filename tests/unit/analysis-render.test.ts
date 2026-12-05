import { afterEach, describe, expect, it } from 'vitest';
import { ANALYSIS_TARGET_WIDTH, renderPdfPageForAnalysisWithMetadata, renderPdfPageToCanvas } from '../../src/pdf/render';
import type { PdfJsDocumentLike, PdfJsViewportLike } from '../../src/pdf/load';

const originalRatio = window.devicePixelRatio;

afterEach(() => {
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalRatio });
});

describe('analysis render size', () => {
  it('uses a fixed pixel width at ratio 1 for devicePixelRatio 1, 2, and 3', async () => {
    const widths: number[] = [];
    for (const ratio of [1, 2, 3]) {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: ratio });
      const analysis = await renderPdfPageForAnalysisWithMetadata(mockPdf(728.5, 532.9), 1, ANALYSIS_TARGET_WIDTH);
      widths.push(analysis.metadata.pixelWidth);
      expect(analysis.metadata.pixelWidth).toBeGreaterThan(1000);
      expect(analysis.metadata.pixelHeight).toBeGreaterThan(0);
      expect(analysis.metadata.devicePixelRatio).toBe(1);
      expect(analysis.imageData.width).toBe(analysis.metadata.pixelWidth);
      expect(analysis.imageData.height).toBe(analysis.metadata.pixelHeight);
    }
    expect(new Set(widths).size).toBe(1);
    expect(widths[0]).toBeGreaterThanOrEqual(1390);
    expect(widths[0]).toBeLessThanOrEqual(1410);
  });

  it('still scales the on-screen preview bitmap by devicePixelRatio', async () => {
    const canvas = document.createElement('canvas');
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
    await renderPdfPageToCanvas(mockPdf(728.5, 532.9), 1, canvas, 860);
    expect(canvas.width).toBeGreaterThan(1600);
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
    await renderPdfPageToCanvas(mockPdf(728.5, 532.9), 1, canvas, 860);
    expect(canvas.width).toBeLessThan(1200);
  });
});

function mockPdf(pageWidth: number, pageHeight: number): PdfJsDocumentLike {
  return {
    numPages: 1,
    async getPage() {
      return {
        view: [0, 0, pageWidth, pageHeight] as [number, number, number, number],
        getViewport({ scale }): PdfJsViewportLike {
          return { width: pageWidth * scale, height: pageHeight * scale };
        },
        render({ canvasContext, viewport }) {
          canvasContext.fillStyle = '#222222';
          canvasContext.fillRect(0, 0, viewport.width, viewport.height);
          return { promise: Promise.resolve() };
        },
      };
    },
  };
}
