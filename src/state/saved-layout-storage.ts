import type { SavedLayoutTemplate } from '../types';

export const SAVED_LAYOUTS_STORAGE_KEY = 'pdfslidemanager.cropLayouts';

/** Crop ratios and names only. The PDF itself is never written here. */
export function readSavedLayouts(storage: Storage | undefined = browserStorage()): SavedLayoutTemplate[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_LAYOUTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSavedLayout);
  } catch {
    return [];
  }
}

export function writeSavedLayouts(layouts: readonly SavedLayoutTemplate[], storage: Storage | undefined = browserStorage()): void {
  if (!storage) return;
  try {
    if (layouts.length === 0) {
      storage.removeItem(SAVED_LAYOUTS_STORAGE_KEY);
      return;
    }
    storage.setItem(SAVED_LAYOUTS_STORAGE_KEY, JSON.stringify(layouts));
  } catch {
    // A full or blocked storage must not stop editing. The layouts stay in memory.
  }
}

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function isSavedLayout(value: unknown): value is SavedLayoutTemplate {
  if (!value || typeof value !== 'object') return false;
  const layout = value as SavedLayoutTemplate;
  return typeof layout.id === 'string'
    && typeof layout.name === 'string'
    && Boolean(layout.template)
    && Array.isArray(layout.template.rects)
    && layout.template.unit === 'ratio';
}
