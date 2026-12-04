import { afterEach, describe, expect, it } from 'vitest';
import { en } from '../../src/i18n/en';
import { ko as koCatalog } from '../../src/i18n/ko';
import {
  LOCALE_STORAGE_KEY,
  getLocale,
  ko,
  resetLocaleForTests,
  resolveLocale,
  setLocale,
} from '../../src/i18n';

afterEach(() => {
  resetLocaleForTests();
  document.documentElement.lang = 'ko';
  document.title = '';
  window.history.replaceState(null, '', '/');
});

describe('locale selection', () => {
  it('stays Korean unless a stored choice or ?lang= says otherwise', () => {
    expect(resolveLocale(null)).toBe('ko');
    expect(resolveLocale(undefined)).toBe('ko');
    expect(resolveLocale('')).toBe('ko');
    expect(resolveLocale('fr')).toBe('ko');
    expect(resolveLocale('en-US')).toBe('ko');
    expect(resolveLocale('ko')).toBe('ko');
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale('en', 'ko')).toBe('ko');
    expect(resolveLocale('ko', 'en')).toBe('en');
    expect(resolveLocale('ko', 'EN')).toBe('en');
    expect(resolveLocale('en', 'ja')).toBe('en');
    expect(resolveLocale(null, 'en')).toBe('en');
  });

  it('remembers an explicit choice and lets ?lang= override it without writing storage', () => {
    expect(getLocale()).toBe('ko');
    setLocale('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(getLocale()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('PDF Slide Splitter');
    expect(ko.appTitle).toBe(en.appTitle);
    expect(ko.dropTitle).toBe('Drop a lecture PDF to split it into slides');

    resetLocaleForTests();
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    expect(getLocale()).toBe('en');

    resetLocaleForTests();
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    window.history.replaceState(null, '', '/?lang=ko');
    expect(getLocale()).toBe('ko');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');

    setLocale('ko');
    expect(window.location.search).toBe('');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('ko');
    expect(document.title).toBe('PDF 슬라이드 나누기');
  });

  it('updates the description and leaves canonical URLs alone', () => {
    const canonical = document.createElement('link');
    canonical.rel = 'canonical';
    canonical.href = 'https://han-ent.github.io/pdfslidemanager/';
    const description = document.createElement('meta');
    description.name = 'description';
    description.content = 'old';
    const ogUrl = document.createElement('meta');
    ogUrl.setAttribute('property', 'og:url');
    ogUrl.content = 'https://han-ent.github.io/pdfslidemanager/';
    document.head.append(canonical, description, ogUrl);

    setLocale('en');
    expect(description.getAttribute('content')).toBe(en.metaDescription);
    expect(canonical.href).toContain('https://han-ent.github.io/pdfslidemanager/');
    expect(ogUrl.content).toBe('https://han-ent.github.io/pdfslidemanager/');

    canonical.remove();
    description.remove();
    ogUrl.remove();
  });
});

describe('message catalogs', () => {
  it('fails when English is missing a Korean key, or a string is empty', () => {
    const koreanKeys = Object.keys(koCatalog).sort();
    const englishKeys = Object.keys(en).sort();
    expect(englishKeys).toEqual(koreanKeys);

    for (const key of koreanKeys) {
      const korean = koCatalog[key as keyof typeof koCatalog];
      const english = en[key as keyof typeof en];
      expect(typeof english, key).toBe(typeof korean);
      if (typeof korean === 'string' && typeof english === 'string') {
        expect(korean.length, key).toBeGreaterThan(0);
        expect(english.length, key).toBeGreaterThan(0);
      }
      if (typeof korean === 'function' && typeof english === 'function') {
        expect(english.length, key).toBe(korean.length);
      }
    }
  });

  it('keeps the divider and compare announcements in both languages', () => {
    expect(koCatalog.previewHeightValue(240)).toBe('미리보기 높이 240픽셀');
    expect(en.previewHeightValue(240)).toBe('Preview height 240 pixels');
    expect(koCatalog.compareValue(40)).toBe('원본 40% · 출력 60%');
    expect(en.compareValue(40)).toBe('Source 40% · Output 60%');
    expect(koCatalog.paneDividerValue(340)).toBe('설정 칸 340픽셀');
    expect(en.paneDividerValue(340)).toBe('Settings pane, 340 pixels');
  });
});
