import { en } from './en';
import { ko as koCatalog, type MessageCatalog } from './ko';

export const LOCALE_STORAGE_KEY = 'pdfslidemanager.locale';

export type LocaleId = 'ko' | 'en';

const catalogs: Record<LocaleId, MessageCatalog> = {
  ko: koCatalog,
  en,
};

let explicitLocale: LocaleId | null = null;
let detectedLocale: LocaleId | null = null;
const listeners = new Set<() => void>();

function normalizeLocale(value: string | null | undefined): LocaleId | null {
  const tag = (value ?? '').trim().toLowerCase();
  if (tag === 'ko' || tag === 'en') return tag;
  return null;
}

/**
 * Korean is the default. A stored choice overrides that, and `?lang=ko` or
 * `?lang=en` overrides the stored choice for this address. Browser language
 * is not used, so a first visit looks the same as the Korean site.
 */
export function resolveLocale(stored: string | null | undefined, query?: string | null): LocaleId {
  return normalizeLocale(query) ?? normalizeLocale(stored) ?? 'ko';
}

function readStoredLocale(): LocaleId | null {
  try {
    const value = localStorage.getItem(LOCALE_STORAGE_KEY);
    return value === 'ko' || value === 'en' ? value : null;
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: LocaleId): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Private mode can block storage. The in-memory choice still applies.
  }
}

function readQueryLocale(): LocaleId | null {
  if (typeof location === 'undefined') return null;
  try {
    return normalizeLocale(new URLSearchParams(location.search).get('lang'));
  } catch {
    return null;
  }
}

/** Drop `lang` from the address so a later reload follows the stored choice. */
function forgetLangQuery(): void {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  try {
    const params = new URLSearchParams(location.search);
    if (!params.has('lang')) return;
    params.delete('lang');
    const query = params.toString();
    const next = `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
    history.replaceState(history.state, '', next);
  } catch {
    // The in-memory choice still applies when history is blocked.
  }
}

export function getLocale(): LocaleId {
  if (explicitLocale) return explicitLocale;
  if (detectedLocale) return detectedLocale;
  detectedLocale = resolveLocale(readStoredLocale(), readQueryLocale());
  return detectedLocale;
}

export function setLocale(next: LocaleId): void {
  const previous = getLocale();
  explicitLocale = next;
  detectedLocale = next;
  writeStoredLocale(next);
  forgetLangQuery();
  applyDocumentLocale();
  if (previous === next) return;
  for (const listener of [...listeners]) listener();
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applyDocumentLocale(): void {
  if (typeof document === 'undefined') return;
  const messages = catalogs[getLocale()];
  document.documentElement.lang = messages.htmlLang;
  document.title = messages.appTitle;
  const locale = messages.htmlLang === 'ko' ? 'ko_KR' : 'en_US';
  setMetaContent('meta[name="description"]', messages.metaDescription);
  setMetaContent('meta[property="og:title"]', messages.appTitle);
  setMetaContent('meta[property="og:description"]', messages.metaDescription);
  setMetaContent('meta[property="og:site_name"]', messages.appTitle);
  setMetaContent('meta[property="og:locale"]', locale);
  setMetaContent('meta[name="twitter:title"]', messages.appTitle);
  setMetaContent('meta[name="twitter:description"]', messages.metaDescription);
}

function setMetaContent(selector: string, content: string): void {
  document.querySelector(selector)?.setAttribute('content', content);
}

/** Drops the in-memory choice and the stored language preference. */
export function resetLocaleForTests(): void {
  explicitLocale = null;
  detectedLocale = null;
  try {
    localStorage.removeItem(LOCALE_STORAGE_KEY);
  } catch {
    // Ignore storage failures in tests.
  }
}

/** Live catalog. Each property read uses the active locale. */
export const ko: MessageCatalog = new Proxy({} as MessageCatalog, {
  get(_target, property) {
    if (typeof property !== 'string') return undefined;
    return catalogs[getLocale()][property as keyof MessageCatalog];
  },
});
