import { expect, test, type Page } from '@playwright/test';
import { writeFixture } from '../fixtures/generate-fixtures';

const PORTRAIT = 'tests/fixtures/generated/divider-portrait.pdf';
const LANDSCAPE = 'tests/fixtures/generated/divider-landscape.pdf';

test.beforeAll(async () => {
  await writeFixture(PORTRAIT, [{ layoutId: 'two-by-three', width: 595.28, height: 841.89 }]);
  await writeFixture(LANDSCAPE, [{ layoutId: 'two-by-two', width: 960, height: 540 }]);
});

interface PreviewMetrics {
  now: number;
  min: number;
  max: number;
  text: string;
  orientation: string;
  canvasHeight: number;
  canvasWidth: number;
  frameHeight: number;
  frameWidth: number;
  bitmapAspect: number;
}

async function openPdf(page: Page, file: string, reducedMotion: 'reduce' | 'no-preference'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.emulateMedia({ reducedMotion });
  await page.goto('/');
  await page.getByTestId('pdf-input').setInputFiles(file);
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
    return Boolean(canvas && canvas.width > 300 && canvas.style.height);
  });
  return errors;
}

async function previewMetrics(page: Page): Promise<PreviewMetrics> {
  return page.evaluate(() => {
    const divider = document.querySelector<HTMLElement>('[data-testid="pane-divider"]');
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
    const frame = document.querySelector<HTMLElement>('.pdf-preview-frame');
    if (!divider || !canvas || !frame) throw new Error('preview metrics missing');
    const canvasBox = canvas.getBoundingClientRect();
    const frameBox = frame.getBoundingClientRect();
    return {
      now: Number(divider.getAttribute('aria-valuenow')),
      min: Number(divider.getAttribute('aria-valuemin')),
      max: Number(divider.getAttribute('aria-valuemax')),
      text: divider.getAttribute('aria-valuetext') ?? '',
      orientation: divider.getAttribute('aria-orientation') ?? '',
      canvasHeight: canvasBox.height,
      canvasWidth: canvasBox.width,
      frameHeight: frameBox.height,
      frameWidth: frameBox.width,
      bitmapAspect: canvas.width / canvas.height,
    };
  });
}

test('mobile divider drag changes the preview across its whole range', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await openPdf(page, PORTRAIT, 'reduce');
  const divider = page.getByTestId('pane-divider');
  await divider.evaluate((element) => {
    const top = element.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, top - 180));
  });
  const start = await previewMetrics(page);

  expect(start.orientation).toBe('horizontal');
  expect(start.max).toBeGreaterThan(320);
  expect(start.now).toBeGreaterThan(start.min);
  expect(start.now).toBeLessThan(start.max);
  expect(start.text).toContain(String(start.now));

  const box = await divider.boundingBox();
  expect(box).toBeTruthy();
  if (!box) return;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const travel = Math.min((start.max - start.now) * 0.72, 220);
  expect(travel).toBeGreaterThan(80);

  await page.mouse.move(x, y);
  await page.mouse.down();
  const growing = [start];
  const steps = 6;
  for (let index = 1; index <= steps; index += 1) {
    await page.mouse.move(x, y + (travel * index) / steps, { steps: 3 });
    growing.push(await previewMetrics(page));
  }
  await page.mouse.up();
  const settled = await previewMetrics(page);
  for (let index = 1; index < growing.length; index += 1) {
    const previous = growing[index - 1];
    const current = growing[index];
    if (!previous || !current) continue;
    expect(current.now).toBeGreaterThan(previous.now);
    expect(current.canvasHeight).toBeGreaterThan(previous.canvasHeight + 8);
    expect(Math.abs(current.canvasHeight - current.now)).toBeLessThan(3);
    expect(current.text).toContain(String(current.now));
  }
  const tallest = growing.at(-1);
  const first = growing[0];
  expect(tallest && first).toBeTruthy();
  if (!tallest || !first) return;
  const valueSpan = tallest.now - first.now;
  const canvasSpan = tallest.canvasHeight - first.canvasHeight;
  expect(canvasSpan).toBeGreaterThan(valueSpan * 0.85);
  expect(tallest.canvasHeight).toBeGreaterThan(300);
  expect(tallest.now).toBeGreaterThan(300);
  expect(tallest.canvasHeight).toBeGreaterThan(start.canvasHeight + 70);
  expect(Math.abs(settled.canvasHeight - settled.now)).toBeLessThan(3);
  expect(settled.text).toContain(String(settled.now));
  expect(errors).toEqual([]);
});

test('desktop landscape preview frame follows the page aspect', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openPdf(page, LANDSCAPE, 'reduce');
  const metrics = await previewMetrics(page);

  expect(metrics.frameHeight - metrics.canvasHeight).toBeLessThan(6);
  expect(metrics.frameWidth - metrics.canvasWidth).toBeLessThan(6);
  expect(metrics.canvasWidth / metrics.canvasHeight).toBeCloseTo(metrics.bitmapAspect, 1);
  expect(metrics.canvasHeight).toBeGreaterThan(180);
  expect(metrics.canvasHeight).toBeLessThan(300);
  expect(metrics.frameHeight).toBeLessThan(310);
  expect(errors).toEqual([]);
});

test('held arrow keys move the divider one full step per repeat', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openPdf(page, LANDSCAPE, 'no-preference');
  const divider = page.getByTestId('pane-divider');
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
  await divider.focus();
  const start = Number(await divider.getAttribute('aria-valuenow'));
  const repeats = 5;
  await page.evaluate((count) => {
    const element = document.querySelector<HTMLElement>('[data-testid="pane-divider"]');
    if (!element) throw new Error('missing divider');
    for (let index = 0; index < count; index += 1) {
      element.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        bubbles: true,
        cancelable: true,
        repeat: index > 0,
      }));
    }
  }, repeats);

  const target = start + repeats * 24;
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBe(target);
  await expect(divider).toBeFocused();
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
  await expect(divider).toHaveAttribute('aria-valuemin', '260');
  await expect(divider).toHaveAttribute('aria-valuetext', `설정 칸 ${target}픽셀`);

  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBe(target - 24);
  const focus = await divider.evaluate((element) => {
    const grip = element.querySelector('.pane-divider-grip');
    return {
      focusVisible: element.matches(':focus-visible'),
      shadow: grip ? getComputedStyle(grip).boxShadow : '',
    };
  });
  expect(focus.focusVisible).toBe(true);
  expect(focus.shadow).toMatch(/113[,\s]+227/);
  expect(errors).toEqual([]);
});
