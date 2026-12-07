import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refineAgainstDocumentGrid, type PageMarks } from '../../src/pdf/cell-content';
import type { PageBox, PdfBox } from '../../src/types';

interface GeometryPage {
  page: number;
  role: string;
  texts: Array<PdfBox & { fontSize?: number }>;
  images: Array<PdfBox & { source?: 'image' | 'form' }>;
  drawings: PdfBox[];
  expectedCrops: Array<PdfBox | null>;
}

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), 'tests/fixtures/real-geometry.json'), 'utf8')) as {
  pageBox: PageBox;
  documentGridCells: PdfBox[];
  pages: GeometryPage[];
};

const pageBox = fixture.pageBox;
const grid = fixture.documentGridCells;

describe('real handout geometry', () => {
  it('matches the verified crops for every captured page', () => {
    const results = fixture.pages.map((entry) => ({ page: entry.page, ...decide(entry) }));
    for (const result of results) {
      const entry = fixture.pages.find((page) => page.page === result.page)!;
      const truth = entry.expectedCrops.filter((crop): crop is PdfBox => !!crop);
      const whole = truth.length === 1 && truth[0]!.width >= pageBox.width * 0.95;
      expect(result.review, `p${result.page} review`).toBe(false);
      expect(result.crops, `p${result.page} count`).toHaveLength(truth.length);
      if (whole) {
        expect(result.crops[0]!.width, `p${result.page} width`).toBeGreaterThan(pageBox.width * 0.95);
        continue;
      }
      truth.forEach((crop, index) => {
        expect(iou(result.crops[index]!, crop), `p${result.page} crop ${index}`).toBeGreaterThan(0.85);
      });
    }
  });
});

function decide(entry: GeometryPage) {
  const marks: PageMarks = {
    texts: entry.texts.map((text) => ({ ...text })),
    images: entry.images.map((image) => ({ ...image })),
    drawings: entry.drawings.map((drawing) => ({ ...drawing })),
    textKnown: true,
  };
  const blank: PageMarks = { texts: [], images: [], drawings: [], textKnown: true };
  const gridPage = {
    crops: grid,
    pageBox,
    marks: blank,
    layoutId: 'two-by-two' as const,
    review: false,
    reason: '',
  };
  const target = {
    crops: [{ x: pageBox.x, y: pageBox.y, width: pageBox.width, height: pageBox.height }],
    pageBox,
    marks,
    layoutId: 'one-up' as const,
    review: false,
    reason: '',
  };
  const decided = refineAgainstDocumentGrid([gridPage, { ...gridPage }, target]);
  return decided[2]!;
}

function iou(a: PdfBox, b: PdfBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const intersection = width * height;
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
