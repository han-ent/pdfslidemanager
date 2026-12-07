import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

const PAGE_W = 728.5;
const PAGE_H = 532.9;
const FIXTURE = resolve('tests/fixtures/generated/synthetic-handout.pdf');

test.beforeAll(async () => {
  await mkdir(resolve('tests/fixtures/generated'), { recursive: true });
  await writeFile(FIXTURE, await syntheticHandout());
});

test('detects a light-gray 2x2 handout the same way at DPR 1, 2, and 3', async ({ browser }) => {
  const runs = [];
  for (const deviceScaleFactor of [1, 2, 3]) {
    const page = await openHandout(browser, deviceScaleFactor);
    await expect(page.getByTestId('preview-summary')).toHaveAttribute('data-layout-id', 'two-by-two');
    await expect(page.getByTestId('crop-overlay-item')).toHaveCount(4);
    await expect(page.getByTestId('review-needed-page')).toHaveCount(0);
    const crops = await cropPercents(page);
    expect(crops).toHaveLength(4);
    // PDF.js antialiases the 1px border, so the browser box is a little inside the card.
    // The pixel-fixture tests require IoU >= 0.9. Here, 0.75 still rejects a dropped column (~0.5).
    expect(meanIoU(crops, expectedCardPercents())).toBeGreaterThanOrEqual(0.75);
    if (deviceScaleFactor === 1) {
      await mkdir('/opt/cursor/artifacts', { recursive: true });
      await page.screenshot({ path: '/opt/cursor/artifacts/handout-desktop.png', fullPage: true });
    }
    runs.push(crops);
    await page.context().close();
  }
  expect(meanIoU(runs[0]!, runs[1]!)).toBeGreaterThanOrEqual(0.9);
  expect(meanIoU(runs[1]!, runs[2]!)).toBeGreaterThanOrEqual(0.9);
});

test('skips an empty card and keeps a full-bleed page as one slide', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('pdf-input').setInputFiles(FIXTURE);
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: '2쪽' }).click();
  await expect(page.getByTestId('crop-overlay-item')).toHaveCount(3);
  await page.getByRole('button', { name: '3쪽' }).click();
  await expect(page.getByTestId('preview-summary')).toHaveAttribute('data-layout-id', 'one-up');
  await expect(page.getByTestId('crop-overlay-item')).toHaveCount(1);
});

test('does not let the export panel cover the page-range control', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByTestId('pdf-input').setInputFiles(FIXTURE);
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 30_000 });
  const boxes = await page.evaluate(() => {
    const range = document.querySelector('[data-testid="range-input"]');
    const panel = document.querySelector('.export-panel');
    if (!range || !panel) return null;
    const a = range.getBoundingClientRect();
    const b = panel.getBoundingClientRect();
    const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return { overlap: width * height, rangeTop: a.top, rangeBottom: a.bottom, panelTop: b.top };
  });
  expect(boxes).not.toBeNull();
  expect(boxes!.overlap).toBe(0);
  expect(boxes!.rangeTop).toBeGreaterThanOrEqual(0);
  expect(boxes!.rangeBottom).toBeLessThanOrEqual(800);
  expect(boxes!.panelTop).toBeGreaterThanOrEqual(boxes!.rangeBottom);
});

test('does not let the sticky header cover the preview on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('pdf-input').setInputFiles(FIXTURE);
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 30_000 });
  const overlap = await page.evaluate(() => {
    const header = document.querySelector('.top-bar')?.getBoundingClientRect();
    const stage = document.querySelector('.preview-stage')?.getBoundingClientRect();
    if (!header || !stage) return 999;
    return Math.max(0, header.bottom - stage.top);
  });
  expect(overlap).toBeLessThan(1);
  const rail = await page.evaluate(() => {
    const list = document.querySelector('.thumbnail-list');
    const rail = document.querySelector('.thumbnail-rail');
    const stage = document.querySelector('.preview-stage');
    if (!list || !rail || !stage) return null;
    const listStyle = getComputedStyle(list);
    return {
      display: listStyle.display,
      direction: listStyle.flexDirection,
      railHeight: rail.getBoundingClientRect().height,
      stageTop: stage.getBoundingClientRect().top,
    };
  });
  expect(rail?.display).toBe('flex');
  expect(rail?.direction).toBe('row');
  expect(rail?.railHeight ?? 999).toBeLessThan(90);
  expect(rail?.stageTop ?? 999).toBeLessThan(320);
  await mkdir('/opt/cursor/artifacts', { recursive: true });
  await page.screenshot({ path: '/opt/cursor/artifacts/handout-phone.png', fullPage: true });
});

async function openHandout(browser: Browser, deviceScaleFactor: number): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor, locale: 'ko-KR' });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByTestId('pdf-input').setInputFiles(FIXTURE);
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('crop-overlay-item').first()).toBeVisible();
  return page;
}

async function cropPercents(page: Page): Promise<Array<{ x: number; y: number; width: number; height: number }>> {
  return page.getByTestId('crop-overlay-item').evaluateAll((items) => items.map((item) => ({
    x: Number.parseFloat((item as HTMLElement).style.left),
    y: Number.parseFloat((item as HTMLElement).style.top),
    width: Number.parseFloat((item as HTMLElement).style.width),
    height: Number.parseFloat((item as HTMLElement).style.height),
  })));
}

function expectedCardPercents(): Array<{ x: number; y: number; width: number; height: number }> {
  return cardSlots().map((slot) => ({
    x: (slot.x / PAGE_W) * 100,
    y: ((PAGE_H - (slot.y + slot.height)) / PAGE_H) * 100,
    width: (slot.width / PAGE_W) * 100,
    height: (slot.height / PAGE_H) * 100,
  }));
}

function cardSlots(): Array<{ x: number; y: number; width: number; height: number }> {
  const margin = 28;
  const gutter = 18;
  const footer = 36;
  const gridBottom = 28 + footer;
  const gridTop = PAGE_H - margin;
  const cellW = (PAGE_W - margin * 2 - gutter) / 2;
  const cellH = (gridTop - gridBottom - gutter) / 2;
  const slots = [];
  for (let row = 0; row < 2; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      slots.push({
        x: margin + column * (cellW + gutter),
        y: gridBottom + (1 - row) * (cellH + gutter),
        width: cellW,
        height: cellH,
      });
    }
  }
  return slots;
}

async function syntheticHandout(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  drawCardPage(pdf.addPage([PAGE_W, PAGE_H]), []);
  drawCardPage(pdf.addPage([PAGE_W, PAGE_H]), [3]);
  const cover = pdf.addPage([PAGE_W, PAGE_H]);
  cover.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: rgb(0.16, 0.28, 0.48) });
  return pdf.save();
}

function drawCardPage(page: ReturnType<PDFDocument['addPage']>, empty: number[]): void {
  const skip = new Set(empty);
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: rgb(1, 1, 1) });
  cardSlots().forEach((slot, index) => {
    page.drawRectangle({
      x: slot.x + 2.5,
      y: slot.y - 2,
      width: slot.width,
      height: slot.height,
      color: rgb(0.84, 0.84, 0.86),
    });
    page.drawRectangle({
      x: slot.x,
      y: slot.y,
      width: slot.width,
      height: slot.height,
      color: rgb(1, 1, 1),
      borderColor: rgb(0.78, 0.78, 0.8),
      borderWidth: 1,
    });
    if (skip.has(index)) return;
    const pad = 18;
    page.drawRectangle({
      x: slot.x + pad,
      y: slot.y + pad,
      width: slot.width - pad * 2,
      height: slot.height - pad * 2,
      color: rgb(0.2, 0.32, 0.55),
    });
  });
  page.drawRectangle({ x: 28, y: 14, width: 180, height: 10, color: rgb(0.15, 0.15, 0.15) });
}

function meanIoU(
  actual: readonly { x: number; y: number; width: number; height: number }[],
  expected: readonly { x: number; y: number; width: number; height: number }[],
): number {
  const used = new Set<number>();
  let sum = 0;
  for (const box of actual) {
    let best = 0;
    let bestIndex = -1;
    expected.forEach((candidate, index) => {
      if (used.has(index)) return;
      const score = iou(box, candidate);
      if (score > best) {
        best = score;
        bestIndex = index;
      }
    });
    if (bestIndex >= 0) used.add(bestIndex);
    sum += best;
  }
  return sum / Math.max(1, actual.length);
}

function iou(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
