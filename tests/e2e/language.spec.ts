import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { writeFixture } from '../fixtures/generate-fixtures';

const FIXTURE = 'tests/fixtures/generated/e2e-language.pdf';
const PAGES_URL = 'https://han-ent.github.io/pdfslidemanager/';

test.beforeAll(async () => {
  await writeFixture(FIXTURE, [{ layoutId: 'two-by-two' }]);
});

test.describe('language toggle', () => {
  test.use({ locale: 'en-US' });

  test('stays Korean by default, switches to English, and remembers the choice', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page).toHaveTitle('PDF 슬라이드 나누기');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', '강의 유인물 PDF를 브라우저 안에서 슬라이드별로 나눕니다.');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', PAGES_URL);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', PAGES_URL);
    await expect(page.locator('meta[name="twitter:url"]')).toHaveAttribute('content', PAGES_URL);
    await expect(page.getByRole('heading', { name: '강의 PDF를 올려 슬라이드별로 나누세요' })).toBeVisible();
    await expect(page.getByTestId('language-ko')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('language-ko')).toHaveText('한');
    await expect(page.getByTestId('language-en')).toHaveText('EN');
    await expect(page.getByTestId('site-footer')).toContainText('원작');
    await expect(page.getByTestId('attribution-repository')).toHaveText('han-ent');
    await expect.poll(() => storageKeys(page)).toEqual([]);
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page);
    await expect(page.getByTestId('language-toggle')).toBeVisible();

    await page.getByTestId('language-en').click();
    await expect(page).toHaveTitle('PDF Slide Splitter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', 'Split lecture handout PDFs into slides in your browser.');
    await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute('content', 'en_US');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', PAGES_URL);
    await expect(page.getByRole('heading', { name: 'Drop a lecture PDF to split it into slides' })).toBeVisible();
    await expect(page.getByTestId('site-footer')).toContainText('By');
    await expect(page.getByTestId('attribution-repository')).toHaveText('han-ent');
    await expect(page.getByTestId('language-en')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => storageKeys(page)).toEqual(['pdfslidemanager.locale']);
    await expectNoHorizontalOverflow(page);

    await page.reload();
    await expect(page).toHaveTitle('PDF Slide Splitter');
    await expect(page.getByTestId('language-en')).toHaveAttribute('aria-pressed', 'true');

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('pdf-input').setInputFiles(resolve(FIXTURE));
    await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('inspector-panel')).toContainText('Current page');
    await expect(page.getByTestId('saved-layout-empty-state')).toContainText('No saved crops yet');
    await expect(page.getByTestId('pane-divider')).toHaveAttribute('aria-label', 'Resize preview and settings');
    await expect(page.getByTestId('pane-divider')).toHaveAttribute('aria-valuetext', /Settings pane, \d+ pixels/);
    await expect(page.getByTestId('compare-handle')).toHaveAttribute('aria-valuetext', /Source \d+% · Output \d+%/);
    await expect(page.locator('.thumbnail-rail')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectNoElementOverflow(page, '.inspector-panel');
    await expectNoElementOverflow(page, '.thumbnail-rail');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('pane-divider')).toHaveAttribute('aria-valuetext', /Preview height \d+ pixels/);
    await expectNoHorizontalOverflow(page);
    await expectNoElementOverflow(page, '.inspector-panel');

    await page.getByTestId('language-ko').click();
    await expect(page).toHaveTitle('PDF 슬라이드 나누기');
    await expect(page.getByTestId('inspector-panel')).toContainText('현재 쪽');
    await expect(page.getByTestId('pane-divider')).toHaveAttribute('aria-valuetext', /미리보기 높이 \d+픽셀/);
    await expect(page.getByTestId('compare-handle')).toHaveAttribute('aria-valuetext', /원본 \d+% · 출력 \d+%/);
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId('pane-divider')).toHaveAttribute('aria-valuetext', /설정 칸 \d+픽셀/);
    await expect(page.getByTestId('compare-handle')).toHaveAttribute('aria-label', '비교 막대');
    await expectNoHorizontalOverflow(page);
    await expectNoElementOverflow(page, '.inspector-panel');
    await expectNoElementOverflow(page, '.thumbnail-rail');
  });

  test('?lang=en opens in English without saving until the toggle is used', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?lang=en');
    await expect(page).toHaveTitle('PDF Slide Splitter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { name: 'Drop a lecture PDF to split it into slides' })).toBeVisible();
    await expect(page.getByTestId('language-en')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => storageKeys(page)).toEqual([]);
    await expectNoHorizontalOverflow(page);

    await page.getByTestId('language-ko').click();
    await expect(page).toHaveTitle('PDF 슬라이드 나누기');
    await expect(page).not.toHaveURL(/[?&]lang=/);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('pdfslidemanager.locale'))).toBe('ko');
    await page.reload();
    await expect(page).toHaveTitle('PDF 슬라이드 나누기');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  });

  test('?lang=ko overrides a stored English choice for that address only', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('pdfslidemanager.locale', 'en'));
    await page.goto('/?lang=ko');
    await expect(page).toHaveTitle('PDF 슬라이드 나누기');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('pdfslidemanager.locale'))).toBe('en');
  });
});

async function storageKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => Object.keys(localStorage).sort());
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function expectNoElementOverflow(page: Page, selector: string): Promise<void> {
  const overflow = await page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
