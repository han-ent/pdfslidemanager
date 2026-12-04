import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { writeFixture } from '../fixtures/generate-fixtures';

const PUBLIC_URL = 'https://han-ent.github.io/pdfslidemanager/';

test.beforeAll(async () => {
  await writeFixture('tests/fixtures/generated/workspace-motion.pdf', [{ layoutId: 'three-by-two' }]);
});

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.getByTestId('pdf-input').setInputFiles(resolve('tests/fixtures/generated/workspace-motion.pdf'));
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('pdf-canvas')).toBeVisible();
  await expect(page.getByTestId('compare-before')).toBeVisible();
  return errors;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

test('resizes the workspace and compares source with output from the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openWorkspace(page);

  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', PUBLIC_URL);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', PUBLIC_URL);
  await expect(page.locator('meta[name="twitter:url"]')).toHaveAttribute('content', PUBLIC_URL);
  await expect(page.getByTestId('site-footer')).toContainText('원작');
  await expect(page.getByTestId('attribution-blog')).toHaveCount(0);

  const divider = page.getByTestId('pane-divider');
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
  const beforeWidth = Number(await divider.getAttribute('aria-valuenow'));
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBe(beforeWidth + 24);

  const handle = page.getByTestId('compare-handle');
  await expect(handle).toHaveAttribute('aria-valuenow', '38');
  await expect(page.getByTestId('compare-slider')).toContainText('원본');
  await expect(page.getByTestId('compare-slider')).toContainText('출력');
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', '42');

  await page.getByTestId('expected-output-card').nth(1).click();
  await expect(page.getByTestId('compare-caption')).toContainText('출력 2');
  await expect(page.getByTestId('compare-slider')).toHaveAttribute('data-crop-index', '1');

  const frame = page.getByTestId('compare-frame');
  const frameBox = await frame.boundingBox();
  expect(frameBox).toBeTruthy();
  if (!frameBox) return;
  await page.mouse.click(frameBox.x + frameBox.width * 0.25, frameBox.y + frameBox.height / 2);
  const shown = Number(await handle.getAttribute('aria-valuenow'));
  expect(shown).toBeGreaterThan(15);
  expect(shown).toBeLessThan(35);

  const dividerBox = await divider.boundingBox();
  expect(dividerBox).toBeTruthy();
  if (!dividerBox) return;
  expect(Math.round(dividerBox.width)).toBeGreaterThanOrEqual(44);
  const widthBeforeDrag = Number(await divider.getAttribute('aria-valuenow'));
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2 - 48, dividerBox.y + 120, { steps: 6 });
  await page.mouse.up();
  expect(Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(widthBeforeDrag);

  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test('keeps the divider and comparison usable on a phone-sized viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await openWorkspace(page);

  const divider = page.getByTestId('pane-divider');
  await expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
  const dividerBox = await divider.boundingBox();
  expect(dividerBox).toBeTruthy();
  if (!dividerBox) return;
  expect(Math.round(dividerBox.height)).toBeGreaterThanOrEqual(44);

  const handle = page.getByTestId('compare-handle');
  const handleBox = await handle.boundingBox();
  expect(handleBox).toBeTruthy();
  if (!handleBox) return;
  expect(Math.round(handleBox.width)).toBeGreaterThanOrEqual(44);
  expect(Math.round(handleBox.height)).toBeGreaterThanOrEqual(44);

  await divider.focus();
  const before = Number(await divider.getAttribute('aria-valuenow'));
  const min = Number(await divider.getAttribute('aria-valuemin'));
  const max = Number(await divider.getAttribute('aria-valuemax'));
  const delta = max - before >= 24 ? 24 : -24;
  await page.keyboard.press(delta > 0 ? 'ArrowDown' : 'ArrowUp');
  const expected = Math.min(max, Math.max(min, before + delta));
  expect(expected).not.toBe(before);
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBe(expected);

  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});
