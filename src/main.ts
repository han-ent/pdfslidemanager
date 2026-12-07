import './styles.css';
import { applyDocumentLocale, getLocale, ko, setLocale, subscribeLocale, type LocaleId } from './i18n';
import { createSplitPdf } from './pdf/convert';
import { applyCropBoxOverride, applyCropTemplateToPageRange, applyLayoutToPageRange, applyOutputCropBoxesOverride, buildConversionPlan, createDetectedPagePlan, pageNumbersWithSameInitialLayout, pdfBoxToVisualRect, updatePageLayout } from './pdf/grid';
import { suggestLayoutForPdfPage, suggestLayoutFromPageBox, suggestVectorLayout, type LayoutSuggestion } from './pdf/layout-detect';
import { readPdfFile, type LoadedPdf } from './pdf/load';
import { omitBlankManualCells } from './pdf/card-grid';
import { renderedPageIsBlank } from './pdf/ink-crops';
import { reconcilePageContent, refineAgainstDocumentGrid, type PageMarks } from './pdf/cell-content';
import { detectVectorGridOnPage, readVectorPaint, type VectorGridDetection } from './pdf/vector-grid';
import { ANALYSIS_TARGET_WIDTH, renderPdfPageForAnalysisWithMetadata, renderPdfPageToCanvas } from './pdf/render';
import { readSavedLayouts, writeSavedLayouts } from './state/saved-layout-storage';
import { initialState, reducer, type AppState } from './state/store';
import type { AnalysisRenderMetadata, DetectionSource, LayoutPresetId, PagePlan } from './types';
import { createAttributionFooter } from './ui/attribution';
import { clear, element } from './ui/dom';
import { createDropZone } from './ui/dropzone';
import { createExportPanel, describeExportDisabledReason, installNoUploadNetworkGuard } from './ui/export';
import { createInspectorPanel, type InspectorDraft } from './ui/page-range-editor';
import { DEFAULT_COMPARE_POSITION } from './ui/compare-slider';
import { createPaneDivider, DEFAULT_INSPECTOR_WIDTH, INSPECTOR_MAX_WIDTH, INSPECTOR_MIN_WIDTH, rowPreviewBounds, type PaneBounds, type PaneDividerHandle } from './ui/pane-divider';
import { createPreviewStage, createThumbnailRail, isPendingAnalysisReason, naturalPreviewCssHeight, renderCompareCanvases, renderExpectedOutputPreviews, sharpenCropPreviews, syncPreviewSurfaceToCanvas, syncThumbnailRailScroll, type PreviewCropBoxChange, type PreviewCropBoxesChange, type PreviewCropSelection } from './ui/preview';

declare global {
  interface Window {
    __pdfSlideSplitterTestHooks?: {
      failNextExport?: boolean;
      attemptNetworkDuringExport?: boolean;
      blockedNetworkEvents?: string[];
      guardProbe?: {
        fetchBlocked?: boolean;
        fetchError?: string;
        sendBeaconReturn?: boolean;
      };
    };
  }
}

applyDocumentLocale();
subscribeLocale(() => {
  renderApp();
});

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error(ko.appRootMissing);
}
const app: HTMLDivElement = appRoot;

let state: AppState = { ...initialState };
let loadedPdf: LoadedPdf | null = null;
let objectUrl = '';
let renderGeneration = 0;
let railScrollTop = 0;
let previousSelectedPageIndex = -1;
let inspectorDraft: InspectorDraft = { scope: 'page', range: '', menuOpen: false };
const checkedPages = new Set<number>();
let inspectorWidth = DEFAULT_INSPECTOR_WIDTH;
let previewHeight = 0;
let comparePosition = DEFAULT_COMPARE_POSITION;
let compareCropIndex = 0;
let paneHandle: PaneDividerHandle | null = null;

function resetTransientUi(): void {
  checkedPages.clear();
  railScrollTop = 0;
  previousSelectedPageIndex = -1;
  inspectorDraft = { scope: 'page', range: '', menuOpen: false };
  inspectorWidth = DEFAULT_INSPECTOR_WIDTH;
  previewHeight = 0;
  comparePosition = DEFAULT_COMPARE_POSITION;
  compareCropIndex = 0;
}

function dispatch(action: Parameters<typeof reducer>[1], options?: { preservePreview?: boolean }): void {
  const previousSelection = state.selectedPageIndex;
  state = reducer(state, action);
  if (action.type === 'save-saved-layout' || action.type === 'rename-saved-layout' || action.type === 'update-saved-layout' || action.type === 'delete-saved-layout') {
    writeSavedLayouts(state.savedLayouts);
  }
  const keepPreview = Boolean(options?.preservePreview)
    && state.selectedPageIndex === previousSelection
    && Boolean(app.querySelector('[data-testid="pdf-canvas"]'));
  if (keepPreview) {
    refreshAnalysisChrome();
    return;
  }
  renderApp();
}

function refreshAnalysisChrome(): void {
  const status = app.querySelector<HTMLElement>('[data-testid="status-region"]');
  if (status) status.textContent = state.statusMessage;
  app.querySelectorAll<HTMLButtonElement>('.thumbnail-button').forEach((button, index) => {
    const page = state.pages[index];
    if (!page) return;
    button.classList.toggle('is-review', page.reviewState === 'review-needed' && !isPendingAnalysisReason(page.reason));
  });
  const convert = app.querySelector<HTMLButtonElement>('[data-testid="convert-button"]');
  if (convert) {
    const pending = state.pages.some((page) => isPendingAnalysisReason(page.reason));
    const review = state.pages.some((page) => page.reviewState === 'review-needed');
    convert.disabled = pending || review || !state.plan;
  }
}

function renderApp(): void {
  paneHandle?.destroy();
  paneHandle = null;
  renderGeneration += 1;
  const generation = renderGeneration;
  const existingRail = app.querySelector<HTMLElement>('.thumbnail-rail');
  if (existingRail) {
    const lockedScroll = existingRail.dataset.lockedScroll;
    railScrollTop = lockedScroll !== undefined ? Number(lockedScroll) : existingRail.scrollTop;
  }
  const selectionChanged = state.selectedPageIndex !== previousSelectedPageIndex;
  const restoreRailFocus = Boolean(existingRail?.contains(document.activeElement));
  clear(app);
  const statusRegion = createStatusRegion();
  app.append(createHeader(), ...(statusRegion ? [statusRegion] : []));

  if (state.phase === 'empty' || state.phase === 'loading') {
    app.append(
      element('main', { className: 'empty-shell' }, [
        createDropZone({ onFile: handleFile }),
        createPrivacyChecklist(),
      ]),
    );
    app.append(createAttributionFooter());
    return;
  }

  if (state.selectedPageIndex !== previousSelectedPageIndex) compareCropIndex = 0;
  const selectedPage = state.pages[state.selectedPageIndex] ?? state.pages[0];
  if (!selectedPage) {
    app.append(
      element('main', { className: 'empty-shell' }, [
        element('div', { className: 'notice notice-error', text: ko.noPagePlan }),
      ]),
    );
    app.append(createAttributionFooter());
    return;
  }

  if (compareCropIndex >= selectedPage.cropBoxes.length) compareCropIndex = 0;
  const workspace = element('main', { className: 'workspace', attrs: { 'data-testid': 'workspace' } });
  workspace.style.setProperty('--inspector-width', `${Math.round(inspectorWidth)}px`);
  if (previewHeight > 0) workspace.style.setProperty('--preview-max', `${Math.round(previewHeight)}px`);
  workspace.append(
    createThumbnailRail({
      pages: state.pages,
      selectedPageIndex: state.selectedPageIndex,
      checkedPageIndexes: checkedPages,
      onSelectPage: (pageIndex) => dispatch({ type: 'select-page', pageIndex }),
      onTogglePageCheck: (pageIndex) => {
        if (checkedPages.has(pageIndex)) checkedPages.delete(pageIndex);
        else checkedPages.add(pageIndex);
        renderApp();
      },
    }),
    createPreviewStage(selectedPage, {
      selectedCropIndex: compareCropIndex,
      comparePosition,
      onComparePosition: (position) => {
        comparePosition = position;
      },
      onSelectCropBox: handleSelectCrop,
      onUpdateCropBox: handleCropBoxUpdate,
      onUpdateCropBoxes: handleCropBoxesUpdate,
    }),
    element('div', { className: 'side-stack' }, [
      createInspectorPanel({
        page: selectedPage,
        pageCount: state.pages.length,
        savedLayouts: state.savedLayouts,
        selectedSavedLayoutId: state.selectedSavedLayoutId ?? '',
        saveCurrentLayoutDisabledReason: getSaveCurrentLayoutDisabledReason(selectedPage),
        similarPageRange: similarPageRange(),
        checkedPageRange: checkedPageRange(),
        draft: inspectorDraft,
        onDraftChange: (draft) => {
          inspectorDraft = draft;
        },
        onLayoutChange: handleLayoutChange,
        onApplyRange: handleApplyRange,
        onApplyCurrentTemplateToRange: handleApplyCurrentTemplateToRange,
        onResetPage: handleResetPage,
        onSaveCurrentLayout: handleSaveCurrentLayout,
        onSelectSavedLayout: handleSelectSavedLayout,
        onRenameSavedLayout: handleRenameSavedLayout,
        onUpdateSavedLayout: handleUpdateSavedLayout,
        onDeleteSavedLayout: handleDeleteSavedLayout,
        onApplySavedLayout: handleApplySavedLayout,
      }),
      createExportPanel({
        state,
        objectUrl,
        onConvert: handleConvert,
        onReset: resetApp,
      }),
    ]),
  );
  app.append(workspace);
  paneHandle = createPaneDivider({
    getAxis: paneAxis,
    getValue: paneValue,
    getBounds: paneBounds,
    onChange: applyPaneValue,
    label: ko.paneDividerLabel,
    valueText: (size) => (paneAxis() === 'row' ? ko.previewHeightValue(size) : ko.paneDividerValue(size)),
  });
  workspace.querySelector('.side-stack')?.before(paneHandle.element);
  const rail = app.querySelector<HTMLElement>('.thumbnail-rail');
  if (rail) syncThumbnailRailScroll(rail, railScrollTop, selectionChanged, restoreRailFocus);
  previousSelectedPageIndex = state.selectedPageIndex;
  app.append(createAttributionFooter());

  void renderSelectedCanvas(selectedPage, generation);
}

function createHeader(): HTMLElement {
  return element('header', { className: 'top-bar' }, [
    element('div', { className: 'brand-block' }, [
      element('span', { className: 'brand-mark', text: ko.brandMark }),
      element('div', {}, [
        element('strong', { text: ko.appTitle }),
        element('span', { text: ko.brandSubtitle }),
      ]),
    ]),
    element('div', { className: 'top-actions' }, [
      element('span', { className: 'privacy-badge', text: ko.privacyBadge }),
      element('a', {
        className: 'help-link',
        text: ko.helpLink,
        attrs: { href: '#limitations' },
      }),
      createLanguageToggle(),
    ]),
  ]);
}

function createLanguageToggle(): HTMLElement {
  const current = getLocale();
  const group = element('div', {
    className: 'lang-toggle',
    attrs: { role: 'group', 'aria-label': ko.languageLabel, 'data-testid': 'language-toggle' },
  });
  group.append(
    createLanguageButton('ko', ko.languageShortKo, ko.languageKorean, current === 'ko'),
    createLanguageButton('en', ko.languageShortEn, ko.languageEnglish, current === 'en'),
  );
  return group;
}

function createLanguageButton(locale: LocaleId, label: string, name: string, pressed: boolean): HTMLButtonElement {
  const button = element('button', {
    className: 'lang-option',
    text: label,
    attrs: {
      type: 'button',
      lang: locale,
      'aria-pressed': pressed ? 'true' : 'false',
      'aria-label': name,
      'data-testid': `language-${locale}`,
    },
  });
  button.addEventListener('click', () => {
    if (getLocale() === locale) return;
    setLocale(locale);
    app.querySelector<HTMLButtonElement>(`[data-testid="language-${locale}"]`)?.focus();
  });
  return button;
}

function createStatusRegion(): HTMLElement | null {
  const text = state.errorMessage || state.statusMessage;
  if (!text) return null;
  const statusClass = state.errorMessage ? 'status-region has-error' : 'status-region';
  return element('section', {
    className: statusClass,
    text,
    attrs: {
      'aria-live': state.phase === 'processing' || state.phase === 'error' ? 'assertive' : 'polite',
      'data-testid': 'status-region',
    },
  });
}

function createPrivacyChecklist(): HTMLElement {
  return element('section', { className: 'privacy-checklist', attrs: { id: 'limitations' } }, [
    element('article', {}, [
      element('h2', { text: ko.privacyLocalTitle }),
      element('p', { text: ko.privacyLocalBody }),
    ]),
    element('article', {}, [
      element('h2', { text: ko.privacyReviewTitle }),
      element('p', { text: ko.privacyReviewBody }),
    ]),
    element('article', {}, [
      element('h2', { text: ko.privacyOutputTitle }),
      element('p', { text: ko.privacyOutputBody }),
    ]),
  ]);
}

async function handleFile(file: File): Promise<void> {
  try {
    resetTransientUi();
    dispatch({ type: 'loading', message: ko.readingFile(file.name) });
    if (loadedPdf?.pdfJsDocument.destroy) {
      await loadedPdf.pdfJsDocument.destroy();
    }
    revokeObjectUrl();
    loadedPdf = await readPdfFile(file);
    await buildInitialPagePlans(loadedPdf, file.name);
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

async function buildInitialPagePlans(pdf: LoadedPdf, sourceFileName: string): Promise<void> {
  const total = pdf.pageBoxes.length;
  const pages: PagePlan[] = pdf.pageBoxes.map((pageBox, index) => pendingAnalysisPlan(index, pageBox, total));
  if (pages.length === 0) return;
  const marksByPage: PageMarks[] = [];
  const first = await analyzePagePlan(pdf, 0, pages[0]!.pageBox);
  pages[0] = first.plan;
  marksByPage[0] = first.marks;
  const reveal = (statusMessage: string, finished = false): void => {
    const plan = buildConversionPlan(sourceFileName, pages, pdf.bytes.byteLength);
    if (state.phase !== 'ready') {
      dispatch({
        type: 'loaded',
        sourceFileName,
        sourceByteLength: pdf.bytes.byteLength,
        sourceHash: pdf.sourceHash,
        pages: pages.slice(),
        initialPages: clonePagePlans(pages),
        plan,
        statusMessage,
      });
      return;
    }
    dispatch({
      type: 'update-pages',
      pages: pages.slice(),
      plan,
      statusMessage,
      ...(finished ? { initialPages: clonePagePlans(pages) } : {}),
    }, { preservePreview: !finished });
  };
  reveal(total > 1 ? ko.analyzingPage(1, total) : ko.layoutsReady, total <= 1);
  for (let index = 1; index < pages.length; index += 1) {
    const pageBox = pages[index]?.pageBox;
    if (!pageBox || loadedPdf !== pdf) return;
    const analyzed = await analyzePagePlan(pdf, index, pageBox);
    pages[index] = analyzed.plan;
    marksByPage[index] = analyzed.marks;
    if (loadedPdf !== pdf) return;
    reveal(ko.analyzingPage(index + 1, total));
  }
  if (loadedPdf !== pdf) return;
  applyDocumentGrid(pages, marksByPage);
  reveal(ko.layoutsReady, true);
}

async function analyzePagePlan(pdf: LoadedPdf, index: number, pageBox: PagePlan['pageBox']): Promise<{ plan: PagePlan; marks: PageMarks }> {
  const emptyMarks: PageMarks = { texts: [], images: [], drawings: [], textKnown: false };
  try {
    const pdfPage = await pdf.pdfJsDocument.getPage(index + 1);
    const marks = await readPageMarks(pdfPage);
    const vectorSuggestion = await suggestVectorLayout(pdf.pdfJsDocument, index + 1, pageBox);
    const base = vectorSuggestion
      ? createDetectedPlanFromSuggestion(index, pageBox, vectorSuggestion, 'projection-profile')
      : await rasterPlan(pdf, index, pageBox);
    const plan = applyContentDecision(base, marks, pageBox);
    if (await plainBackgroundIsBlank(pdf, index, plan, marks, pageBox)) {
      return {
        marks,
        plan: createDetectedPagePlan(index, pageBox, {
          layoutId: 'one-up',
          confidence: 'review-needed',
          reviewState: 'review-needed',
          reason: 'This page has no visible content, so review it.',
          score: 0.2,
          source: 'projection-profile',
          visualCropRects: [],
        }),
      };
    }
    return { plan, marks };
  } catch {
    const suggestion = suggestLayoutFromPageBox(pageBox);
    return {
      marks: emptyMarks,
      plan: createDetectedPlanFromSuggestion(index, pageBox, {
        ...suggestion,
        confidence: 'review-needed',
        reviewState: 'review-needed',
        reason: ko.analysisFailed(suggestion.reason),
      }, 'analysis-failed'),
    };
  }
}

function applyDocumentGrid(pages: PagePlan[], marksByPage: readonly PageMarks[]): void {
  const empty: PageMarks = { texts: [], images: [], drawings: [], textKnown: false };
  const refined = refineAgainstDocumentGrid(pages.map((page, index) => ({
    crops: page.cropBoxes,
    pageBox: page.pageBox,
    marks: marksByPage[index] ?? empty,
    layoutId: page.layoutId,
    review: page.reviewState === 'review-needed',
    reason: page.reason,
  })));
  refined.forEach((decision, index) => {
    const page = pages[index];
    if (!page) return;
    const same = decision.layoutId === page.layoutId
      && decision.review === (page.reviewState === 'review-needed')
      && decision.crops.length === page.cropBoxes.length
      && decision.crops.every((crop, cropIndex) => {
        const current = page.cropBoxes[cropIndex];
        return !!current
          && Math.abs(crop.x - current.x) < 0.5
          && Math.abs(crop.y - current.y) < 0.5
          && Math.abs(crop.width - current.width) < 0.5
          && Math.abs(crop.height - current.height) < 0.5;
      });
    if (same) return;
    pages[index] = createDetectedPagePlan(page.pageIndex, page.pageBox, {
      layoutId: decision.layoutId,
      confidence: decision.review ? 'review-needed' : 'high',
      reviewState: decision.review ? 'review-needed' : 'ready',
      reason: decision.reason || page.reason,
      score: decision.review ? 0.5 : 0.9,
      source: 'projection-profile',
      visualCropRects: decision.crops.map((crop, cropIndex) => {
        const visual = pdfBoxToVisualRect(crop, page.pageBox);
        return { ...visual, order: cropIndex + 1, label: String(cropIndex + 1), row: 0, column: cropIndex, analysisRect: visual };
      }),
    });
  });
}

async function plainBackgroundIsBlank(
  pdf: LoadedPdf,
  index: number,
  plan: PagePlan,
  marks: PageMarks,
  pageBox: PagePlan['pageBox'],
): Promise<boolean> {
  if (!marks.textKnown || marks.texts.length > 0 || marks.images.length > 0) return false;
  const crop = plan.cropBoxes.length === 1 ? plan.cropBoxes[0] : undefined;
  if (!crop || (crop.width * crop.height) / Math.max(1, pageBox.width * pageBox.height) <= 0.85) return false;
  const onlyBackground = marks.drawings.every((drawing) => (
    (drawing.width >= pageBox.width * 0.9 && drawing.height >= pageBox.height * 0.9)
    || drawing.width * drawing.height < 40
  ));
  if (!onlyBackground) return false;
  const analysis = await renderPdfPageForAnalysisWithMetadata(pdf.pdfJsDocument, index + 1, 240);
  return renderedPageIsBlank(analysis.imageData);
}

async function rasterPlan(pdf: LoadedPdf, index: number, pageBox: PagePlan['pageBox']): Promise<PagePlan> {
  const analysis = await renderPdfPageForAnalysisWithMetadata(pdf.pdfJsDocument, index + 1, ANALYSIS_TARGET_WIDTH);
  const suggestion = await suggestLayoutForPdfPage(pdf.pdfJsDocument, index + 1, analysis.imageData, pageBox);
  try {
    await pdf.pdfJsDocument.cleanup?.();
  } catch {
    // Cleanup only frees decoded page data. A rejected cleanup must not surface as a console error.
  }
  return createDetectedPlanFromSuggestion(index, pageBox, suggestion, 'projection-profile', analysis.metadata);
}

async function readPageMarks(page: { getOperatorList?: () => Promise<{ fnArray: ArrayLike<number>; argsArray: unknown[] }>; getTextContent?: () => Promise<{ items: unknown[] }> }): Promise<PageMarks> {
  let texts: PageMarks['texts'] = [];
  let textKnown = false;
  try {
    const content = await page.getTextContent?.();
    if (content) {
      textKnown = true;
      texts = textBoxes(content.items);
    }
  } catch {
    textKnown = false;
  }
  let images: PageMarks['images'] = [];
  let drawings: PageMarks['drawings'] = [];
  try {
    if (page.getOperatorList) {
      const list = await page.getOperatorList();
      const paint = readVectorPaint(list.fnArray, list.argsArray);
      images = paint.rects.filter((rect) => rect.source === 'image' || rect.source === 'form');
      drawings = paint.rects.filter((rect) => rect.source !== 'image' && rect.source !== 'form');
    }
  } catch {
    images = [];
    drawings = [];
  }
  return { texts, images, drawings, textKnown };
}

function textBoxes(items: unknown[]): PageMarks['texts'] {
  const boxes: PageMarks['texts'] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('str' in item)) continue;
    const text = item as { str?: string; width?: number; height?: number; transform?: number[] };
    if (!text.str?.trim() || !text.transform || text.transform.length < 6) continue;
    const height = text.height ?? (Math.hypot(text.transform[2] ?? 0, text.transform[3] ?? 0) || 8);
    boxes.push({
      x: text.transform[4] ?? 0,
      y: text.transform[5] ?? 0,
      width: Math.max(1, text.width ?? 4),
      height: Math.max(1, height),
      text: text.str,
    });
  }
  return boxes;
}

function applyContentDecision(plan: PagePlan, marks: PageMarks, pageBox: PagePlan['pageBox']): PagePlan {
  const decision = reconcilePageContent(plan.cropBoxes, marks, pageBox, plan.layoutId);
  const planNeedsReview = plan.reviewState === 'review-needed';
  const wholePage = decision.crops.length === 1
    && !!decision.crops[0]
    && (decision.crops[0].width * decision.crops[0].height) / Math.max(1, pageBox.width * pageBox.height) > 0.85;
  const collapsedGrid = planNeedsReview && /overlap|did not form a grid/i.test(plan.reason);
  const review = decision.review || (wholePage && collapsedGrid);
  const same = decision.layoutId === plan.layoutId
    && review === planNeedsReview
    && decision.crops.length === plan.cropBoxes.length
    && decision.crops.every((crop, index) => {
      const current = plan.cropBoxes[index]!;
      return Math.abs(crop.x - current.x) < 0.5 && Math.abs(crop.y - current.y) < 0.5
        && Math.abs(crop.width - current.width) < 0.5 && Math.abs(crop.height - current.height) < 0.5;
    });
  if (same) return plan;
  return createDetectedPagePlan(plan.pageIndex, pageBox, {
    layoutId: decision.layoutId,
    confidence: review ? 'review-needed' : 'high',
    reviewState: review ? 'review-needed' : 'ready',
    reason: decision.reason || plan.reason,
    score: review ? 0.5 : 0.9,
    source: 'projection-profile',
    visualCropRects: decision.crops.map((crop, index) => {
      const visual = pdfBoxToVisualRect(crop, pageBox);
      return { ...visual, order: index + 1, label: String(index + 1), row: 0, column: index, analysisRect: visual };
    }),
  });
}

function pendingAnalysisPlan(index: number, pageBox: PagePlan['pageBox'], total: number): PagePlan {
  return {
    pageIndex: index,
    pageNumber: index + 1,
    layoutId: 'one-up',
    layout: 'one-up',
    grid: { columns: 1, rows: 1, readingOrder: 'row-major' },
    pageBox,
    boxes: { mediaBox: pageBox },
    cropBoxes: [],
    crops: [],
    confidence: 'review-needed',
    reviewState: 'review-needed',
    reason: ko.analyzingPage(index + 1, total),
    score: 0,
    overridden: false,
    origin: 'detected',
    cropOptions: { margin: {}, gutter: {} },
  };
}

function createDetectedPlanFromSuggestion(
  pageIndex: number,
  pageBox: PagePlan['pageBox'],
  suggestion: LayoutSuggestion,
  source: DetectionSource,
  analysis?: AnalysisRenderMetadata,
): PagePlan {
  return createDetectedPagePlan(pageIndex, pageBox, {
    layoutId: suggestion.layoutId,
    ...(suggestion.grid ? { grid: suggestion.grid } : {}),
    confidence: suggestion.confidence,
    ...(suggestion.reviewState ? { reviewState: suggestion.reviewState } : {}),
    reason: suggestion.reason,
    score: suggestion.score,
    source,
    detection: { ...suggestion.detection, source, ...(suggestion.detection.render ? {} : analysis ? { render: analysis } : {}) },
    visualCropRects: suggestion.visualCropRects,
    ...(analysis ? { analysis } : {}),
  });
}

async function renderSelectedCanvas(page: PagePlan, generation: number): Promise<void> {
  const canvas = app.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
  if (!loadedPdf || !canvas) return;
  try {
    await renderPdfPageToCanvas(loadedPdf.pdfJsDocument, page.pageNumber, canvas, 860);
    if (generation === renderGeneration) {
      syncPreviewSurfaceToCanvas(canvas);
      paneHandle?.sync();
      renderExpectedOutputPreviews(page, canvas, app);
      renderCompareCanvases(page, canvas, compareCropIndex, app);
      await sharpenCropPreviews(loadedPdf.pdfJsDocument, page, app, compareCropIndex, () => generation === renderGeneration);
    }
  } catch (error) {
    if (generation === renderGeneration) {
      dispatch({ type: 'error', message: ko.previewFailed(getErrorMessage(error)) });
    }
  }
}

function paneAxis(): 'column' | 'row' {
  return window.matchMedia('(max-width: 900px)').matches ? 'row' : 'column';
}

function paneValue(): number {
  if (paneAxis() === 'row') {
    if (previewHeight > 0) return previewHeight;
    const canvas = app.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
    const styled = canvas ? Number.parseFloat(canvas.style.height) : Number.NaN;
    if (styled > 0) return Math.round(styled);
    return paneBounds().min;
  }
  return inspectorWidth;
}

function paneBounds(): PaneBounds {
  if (paneAxis() === 'row') {
    const canvas = app.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
    const frame = app.querySelector<HTMLElement>('.pdf-preview-frame');
    const natural = canvas && frame && canvas.width > 0 && canvas.height > 0
      ? naturalPreviewCssHeight({ width: canvas.width, height: canvas.height }, frame.clientWidth, window.devicePixelRatio || 1)
      : 0;
    return rowPreviewBounds(window.innerHeight, natural);
  }
  const workspace = app.querySelector<HTMLElement>('.workspace');
  const rail = workspace?.querySelector<HTMLElement>('.thumbnail-rail');
  const workspaceWidth = workspace?.clientWidth ?? 0;
  const railWidth = rail?.getBoundingClientRect().width ?? 70;
  const available = workspaceWidth - railWidth - 14 - 12 * 3 - 300;
  return { min: INSPECTOR_MIN_WIDTH, max: Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, available)) };
}

function applyPaneValue(value: number): void {
  const workspace = app.querySelector<HTMLElement>('.workspace');
  if (!workspace) return;
  if (paneAxis() === 'row') {
    previewHeight = value;
    workspace.style.setProperty('--preview-max', `${Math.round(value)}px`);
  } else {
    inspectorWidth = value;
    workspace.style.setProperty('--inspector-width', `${Math.round(value)}px`);
  }
  const canvas = app.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
  if (canvas && canvas.width > 0 && canvas.height > 0) syncPreviewSurfaceToCanvas(canvas);
}

function handleSelectCrop(selection: PreviewCropSelection): void {
  const page = state.pages[state.selectedPageIndex];
  if (!page || page.pageIndex !== selection.pageIndex || selection.cropIndex === compareCropIndex) return;
  if (selection.cropIndex < 0 || selection.cropIndex >= page.cropBoxes.length) return;
  compareCropIndex = selection.cropIndex;
  const stage = app.querySelector<HTMLElement>('.preview-stage');
  if (!stage) return;
  for (const item of stage.querySelectorAll<HTMLElement>('[data-testid="crop-overlay-item"]')) {
    const selected = item.dataset.cropIndex === String(selection.cropIndex);
    item.classList.toggle('is-selected', selected);
    item.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }
  const cards = stage.querySelectorAll<HTMLElement>('[data-testid="expected-output-card"]');
  cards.forEach((card, index) => card.classList.toggle('is-selected', index === selection.cropIndex));
  const slider = stage.querySelector<HTMLElement>('[data-testid="compare-slider"]');
  const caption = stage.querySelector<HTMLElement>('[data-testid="compare-caption"]');
  if (slider) slider.dataset.cropIndex = String(selection.cropIndex);
  if (caption) caption.textContent = ko.compareHint(selection.cropIndex + 1);
  const canvas = stage.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
  if (canvas && canvas.width > 0) renderCompareCanvases(page, canvas, compareCropIndex, stage);
}

function handleLayoutChange(layoutId: LayoutPresetId): void {
  const pageIndex = state.selectedPageIndex;
  updatePages((pages) => pages.map((page, index) => (index === pageIndex ? updatePageLayout(page, layoutId) : page)));
  void dropBlankManualCells([pageIndex], layoutId);
}

function checkedPageRange(): string {
  return [...checkedPages].sort((a, b) => a - b).map((index) => String(index + 1)).join(',');
}

function snapManualCropsToVector(page: PagePlan, vector: VectorGridDetection): PagePlan {
  const snapped = createDetectedPagePlan(page.pageIndex, page.pageBox, {
    layoutId: page.layoutId,
    grid: page.grid,
    confidence: 'high',
    reviewState: 'ready',
    reason: `${page.reason} Crops follow the detected card frames.`,
    score: 1,
    source: 'manual',
    visualCropRects: vector.crops.map((crop, index) => {
      const visual = pdfBoxToVisualRect(crop, page.pageBox);
      return {
        ...visual,
        order: index + 1,
        label: String(index + 1),
        row: crop.row,
        column: crop.column,
        analysisRect: visual,
      };
    }),
  });
  return { ...snapped, overridden: true, origin: 'manual', reviewState: 'ready', confidence: 'high' };
}

function cropSignature(crops: readonly { x: number; y: number; width: number; height: number }[]): string {
  return crops.map((crop) => [crop.x, crop.y, crop.width, crop.height].map((value) => value.toFixed(2)).join(',')).join('|');
}

function handleApplyRange(range: string, layoutId: LayoutPresetId): void {
  if (!range.trim()) {
    dispatch({ type: 'error', message: ko.noCheckedPages });
    return;
  }
  try {
    const nextPages = applyLayoutToPageRange(state.pages, range, layoutId);
    const changed = nextPages.flatMap((page, index) => (page !== state.pages[index] ? [index] : []));
    updatePages(() => nextPages);
    void dropBlankManualCells(changed, layoutId);
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

async function dropBlankManualCells(pageIndexes: readonly number[], layoutId: LayoutPresetId): Promise<void> {
  if (!loadedPdf || pageIndexes.length === 0) return;
  const generation = renderGeneration;
  const updates = new Map<number, PagePlan>();
  for (const pageIndex of pageIndexes) {
    if (generation !== renderGeneration) return;
    const page = state.pages[pageIndex];
    if (!page || page.layoutId !== layoutId || page.origin !== 'manual') continue;
    if (page.grid.columns * page.grid.rows <= 1) continue;
    try {
      const pdfPage = await loadedPdf.pdfJsDocument.getPage(page.pageNumber);
      const vector = await detectVectorGridOnPage(pdfPage, page.pageBox);
      if (generation !== renderGeneration) return;
      const current = state.pages[pageIndex];
      if (!current || current.layoutId !== layoutId || current.origin !== 'manual') continue;
      if (vector?.kind === 'grid' && vector.columns === current.grid.columns && vector.rows === current.grid.rows) {
        const snapped = snapManualCropsToVector(current, vector);
        if (cropSignature(snapped.cropBoxes) !== cropSignature(current.cropBoxes)) updates.set(pageIndex, snapped);
        continue;
      }
      const analysis = await renderPdfPageForAnalysisWithMetadata(loadedPdf.pdfJsDocument, page.pageNumber, ANALYSIS_TARGET_WIDTH);
      if (generation !== renderGeneration) return;
      const latest = state.pages[pageIndex];
      if (!latest || latest.layoutId !== layoutId || latest.origin !== 'manual') continue;
      const next = omitBlankManualCells(latest, analysis.imageData);
      if (next.cropBoxes.length !== latest.cropBoxes.length) updates.set(pageIndex, next);
    } catch {
      // Keep the manual grid when the page cannot be re-read.
    }
  }
  if (generation !== renderGeneration || updates.size === 0) return;
  updatePages((pages) => pages.map((page, index) => updates.get(index) ?? page));
}

function similarPageRange(): string {
  return pageNumbersWithSameInitialLayout(
    state.pages.length,
    state.initialPages.map((page) => page.layoutId),
    state.pages.map((page) => page.layoutId),
    state.selectedPageIndex,
  ).join(',');
}

function handleApplyCurrentTemplateToRange(range: string): void {
  if (!range.trim()) {
    dispatch({ type: 'error', message: ko.noCheckedPages });
    return;
  }
  const selectedPage = state.pages[state.selectedPageIndex];
  if (!selectedPage) return;
  try {
    updatePages((pages) => applyCropTemplateToPageRange(pages, range, selectedPage));
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleCropBoxUpdate(change: PreviewCropBoxChange): void {
  try {
    updatePages((pages) => pages.map((page) => {
      if (page.pageIndex !== change.pageIndex) return page;
      return applyCropBoxOverride(page, {
        cropBoxes: change.cropBoxes,
        reason: `User adjusted crop ${change.cropIndex + 1} with ${change.interaction}.`,
      });
    }));
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleCropBoxesUpdate(change: PreviewCropBoxesChange): void {
  try {
    updatePages((pages) => pages.map((page) => {
      if (page.pageIndex !== change.pageIndex) return page;
      return applyOutputCropBoxesOverride(page, change.cropBoxes, outputCropBoxesUpdateReason(change));
    }));
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function outputCropBoxesUpdateReason(change: PreviewCropBoxesChange): string {
  if (change.interaction === 'delete') return `User deleted output slide ${(change.fromIndex ?? 0) + 1}.`;
  if (change.interaction === 'reorder') return `User moved output slide ${(change.fromIndex ?? 0) + 1} to position ${(change.toIndex ?? 0) + 1}.`;
  return 'User edited output slide pages.';
}

function handleResetPage(): void {
  const original = state.initialPages[state.selectedPageIndex];
  if (!original) return;
  updatePages((pages) => pages.map((page, index) => (index === state.selectedPageIndex ? clonePagePlan(original) : page)));
}

function updatePages(pagesOrUpdater: PagePlan[] | ((pages: readonly PagePlan[]) => PagePlan[])): void {
  const pages = typeof pagesOrUpdater === 'function' ? pagesOrUpdater(state.pages) : pagesOrUpdater;
  const plan = buildConversionPlan(state.sourceFileName, pages, state.sourceByteLength);
  dispatch({ type: 'update-pages', pages, plan });
}

function handleSaveCurrentLayout(): void {
  const selectedPage = state.pages[state.selectedPageIndex];
  if (!selectedPage) return;
  const disabledReason = getSaveCurrentLayoutDisabledReason(selectedPage);
  if (disabledReason) {
    dispatch({ type: 'error', message: disabledReason });
    return;
  }

  try {
    dispatch({ type: 'save-saved-layout', page: selectedPage });
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleSelectSavedLayout(layoutId: string): void {
  try {
    dispatch({ type: 'select-saved-layout', savedLayoutId: layoutId || null });
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleRenameSavedLayout(layoutId: string, name: string): void {
  try {
    dispatch({ type: 'rename-saved-layout', savedLayoutId: layoutId, name });
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleUpdateSavedLayout(layoutId: string): void {
  const selectedPage = state.pages[state.selectedPageIndex];
  if (!selectedPage) return;
  const disabledReason = getSaveCurrentLayoutDisabledReason(selectedPage);
  if (disabledReason) {
    dispatch({ type: 'error', message: disabledReason });
    return;
  }

  try {
    dispatch({ type: 'update-saved-layout', savedLayoutId: layoutId, page: selectedPage });
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleDeleteSavedLayout(layoutId: string): void {
  try {
    dispatch({ type: 'delete-saved-layout', savedLayoutId: layoutId });
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function handleApplySavedLayout(range: string, layoutId: string): void {
  if (!range.trim()) {
    dispatch({ type: 'error', message: ko.noCheckedPages });
    return;
  }
  try {
    dispatch({ type: 'apply-saved-layout', savedLayoutId: layoutId, range });
  } catch (error) {
    dispatch({ type: 'error', message: getErrorMessage(error) });
  }
}

function getSaveCurrentLayoutDisabledReason(page: PagePlan): string {
  if (page.reviewState === 'review-needed') return ko.saveReview;
  if (page.cropBoxes.length === 0) return ko.saveNoCrops;
  return '';
}

async function handleConvert(): Promise<void> {
  if (!loadedPdf || !state.plan) return;
  const disabledReason = describeExportDisabledReason({
    sourceBytes: loadedPdf.bytes,
    plan: state.plan,
    requireReview: state.pages.some((page) => page.reviewState === 'review-needed'),
    reviewAccepted: false,
  });
  if (disabledReason) {
    dispatch({ type: 'error', message: disabledReason });
    return;
  }
  const guard = installNoUploadNetworkGuard({
    onBlocked: (event) => {
      window.__pdfSlideSplitterTestHooks?.blockedNetworkEvents?.push(`${event.method} ${event.url}`);
    },
  });
  try {
    revokeObjectUrl();
    dispatch({ type: 'processing', message: ko.converting });
    if (window.__pdfSlideSplitterTestHooks?.attemptNetworkDuringExport) {
      window.__pdfSlideSplitterTestHooks.attemptNetworkDuringExport = false;
      await probeNoUploadGuardForTest();
    }
    if (window.__pdfSlideSplitterTestHooks?.failNextExport) {
      window.__pdfSlideSplitterTestHooks.failNextExport = false;
      throw new Error(ko.simulatedExportFailure);
    }
    const result = await createSplitPdf(loadedPdf.bytes, state.plan, (progress) => {
      dispatch({ type: 'processing', message: ko.convertingProgress(progress.completed, progress.total) });
    });
    objectUrl = URL.createObjectURL(new Blob([toArrayBuffer(result.bytes)], { type: 'application/pdf' }));
    dispatch({ type: 'success', result, message: ko.exportComplete(result.outputFileName) });
  } catch (error) {
    dispatch({ type: 'error', message: ko.exportFailed(getErrorMessage(error)) });
  } finally {
    guard.dispose();
  }
}

async function probeNoUploadGuardForTest(): Promise<void> {
  const hook = window.__pdfSlideSplitterTestHooks;
  if (!hook) return;
  hook.guardProbe = {};
  try {
    await fetch('/__pdf-slide-splitter-upload-probe', { method: 'POST', body: new Uint8Array([37, 80, 68, 70]) });
    hook.guardProbe.fetchBlocked = false;
  } catch (error) {
    hook.guardProbe.fetchBlocked = true;
    hook.guardProbe.fetchError = getErrorMessage(error);
  }
  hook.guardProbe.sendBeaconReturn = navigator.sendBeacon?.('/__pdf-slide-splitter-beacon-probe', new Uint8Array([1, 2, 3]));
}

function resetApp(): void {
  resetTransientUi();
  revokeObjectUrl();
  if (loadedPdf?.pdfJsDocument.destroy) {
    void loadedPdf.pdfJsDocument.destroy();
  }
  loadedPdf = null;
  dispatch({ type: 'reset' });
}

function clonePagePlans(pages: readonly PagePlan[]): PagePlan[] {
  return pages.map(clonePagePlan);
}

function clonePagePlan(page: PagePlan): PagePlan {
  const cropBoxes = page.cropBoxes.map((cropBox) => ({ ...cropBox }));
  const cloned: PagePlan = {
    ...page,
    grid: { ...page.grid, margin: { ...page.grid.margin }, gutter: { ...page.grid.gutter } },
    cropBoxes,
    crops: cropBoxes,
    cropOptions: {
      margin: { ...page.cropOptions.margin },
      gutter: { ...page.cropOptions.gutter },
    },
  };
  if (page.detection) cloned.detection = { ...page.detection, cropRects: [...page.detection.cropRects] };
  return cloned;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function revokeObjectUrl(): void {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = '';
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let previewResizeFrame = 0;
window.addEventListener('resize', () => {
  if (previewResizeFrame) cancelAnimationFrame(previewResizeFrame);
  previewResizeFrame = requestAnimationFrame(() => {
    previewResizeFrame = 0;
    const canvas = app.querySelector<HTMLCanvasElement>('[data-testid="pdf-canvas"]');
    if (canvas && canvas.width > 0 && canvas.height > 0) syncPreviewSurfaceToCanvas(canvas);
    paneHandle?.sync();
  });
});

const storedLayouts = readSavedLayouts();
if (storedLayouts.length > 0) {
  state = reducer(state, { type: 'hydrate-saved-layouts', savedLayouts: storedLayouts });
}

renderApp();
