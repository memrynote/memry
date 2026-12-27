export {
  adjustAreaRect,
  buildAreaCropCacheKey,
  buildFullPageCacheKey,
  displayRectToViewportAnchor,
  getCachedAreaCrop,
  getCachedFullPagePreview,
  isValidAreaRect,
  MIN_AREA_EXTENT,
  rectFromNormalizedPoints,
  renderAreaCropDataUrl,
  renderFullPagePreviewDataUrl,
  type AreaResizeHandle,
  type FullPagePreviewResult,
  type NormalizedPoint
} from './area-geometry'
export {
  clearCachedPdfDocuments,
  loadCachedPdfDocument,
  useCachedPdfDocument
} from './pdf-document-cache'
export {
  EmbeddedPdfPreview,
  type EmbeddedPdfPreviewProps,
  type PdfAlign
} from './embedded-pdf-preview'
export {
  EMPTY_INSPECTOR_FILTER,
  filterHighlights,
  formatHighlightCitation,
  groupHighlightsByPage,
  hasActiveInspectorFilter,
  resolveInspectorViewState,
  sortHighlightsInReadingOrder,
  type PdfInspectorFilter,
  type PdfInspectorViewState
} from './inspector-filter'
export { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
export { PdfAnnotatedPage } from './pdf-annotated-page'
export { PdfAddToCanvasDialog } from './pdf-add-to-canvas-dialog'
export { PdfAddToNoteDialog } from './pdf-add-to-note-dialog'
export {
  extractPdfPagesWithSpans,
  matchHighlightInPdfDocument,
  needsAnchorRecovery
} from './pdf-anchor-recovery'
export { PdfAnnotationDialogs } from './pdf-annotation-dialogs'
export { PdfAnnotationPortals } from './pdf-annotation-portals'
export {
  buildPdfHighlightBlockPayload,
  createPdfHighlightBlockContent,
  extractCodeBlockText,
  formatPdfHighlightBlockMarkdown,
  formatPdfHighlightShortCitation,
  parsePdfHighlightBlock,
  PDF_HIGHLIGHT_BLOCK_LANGUAGE,
  serializePdfHighlightBlock,
  shortCitationLabel,
  shortCitationTitle,
  type PdfHighlightBlockPayload
} from './pdf-highlight-block-codec'
export {
  captureNoteCursorSnapshot,
  clearPdfHighlightBackOrigin,
  consumePendingCanvasRestore,
  consumePendingEmbeddedJump,
  consumePendingNoteCursorRestore,
  consumePdfHighlightBackOrigin,
  getPdfHighlightBackOrigin,
  insertPdfHighlightIntoNote,
  peekPendingCanvasRestore,
  recordPdfHighlightBackOrigin,
  requestEmbeddedPdfJump,
  restoreNoteCursorSnapshot,
  savePendingCanvasHighlightReveal,
  savePendingCanvasRestore,
  savePendingNoteCursorRestore,
  subscribeEmbeddedPdfJump,
  subscribePendingCanvasRestore,
  subscribePendingNoteCursorRestore,
  useOpenPdfHighlight,
  usePdfHighlightBackOrigin,
  type CanvasReturnSnapshot,
  type InsertPdfHighlightIntoNoteInput,
  type NoteCursorSnapshot,
  type OpenPdfHighlightOptions,
  type PdfCitationInsertMode,
  type PdfHighlightBackOrigin,
  type PdfHighlightCanvasBackOrigin,
  type PdfHighlightJumpRequest,
  type PdfHighlightNoteBackOrigin,
  type PendingCanvasRestore
} from './pdf-highlight-navigation'
export {
  PdfEnableSyncDialog,
  PdfHighlightDeleteDialog,
  PdfKeepLocalDialog
} from './pdf-privacy-dialogs'
export { PdfAnchorRecoveryDialog, PdfLocateDialog } from './pdf-recovery-dialogs'
export { PdfUsedInSection, usePdfHighlightUsage } from './pdf-used-in-section'
export {
  usePdfAnnotationControls,
  type PendingAnchorRecovery,
  type PendingDeleteImpact,
  type UsePdfAnnotationControlsResult
} from './use-pdf-annotation-controls'
export { PdfAreaConfirmToolbar } from './pdf-area-confirm-toolbar'
export { PdfAreaLayer } from './pdf-area-layer'
export { PdfAreaThumbnail } from './pdf-area-thumbnail'
export { PdfCommentComposer } from './pdf-comment-composer'
export {
  extractDocumentTextIndex,
  extractFindMatchRectsFromPage,
  extractPageTextString,
  findMatchesInTextIndex,
  normalizeFindText,
  type PdfDocumentTextIndex,
  type PdfFindMatch
} from './pdf-find'
export { PdfFindBar } from './pdf-find-bar'
export { PdfHighlightCard } from './pdf-highlight-card'
export { PdfHighlightCountBadge } from './pdf-highlight-count-badge'
export { PdfHighlightPopover, type PdfHighlightPopoverTarget } from './pdf-highlight-popover'
export { PdfHighlightsInspector } from './pdf-highlights-inspector'
export { PdfPageFindLayer } from './pdf-page-find-layer'
export { PdfPageHighlightLayer, type RenderablePdfHighlight } from './pdf-page-highlight-layer'
export { PdfSelectionToolbar } from './pdf-selection-toolbar'
export { PdfSourceNoteView } from './pdf-source-note-view'
export { PdfPageField, PdfThumbnailRail, PdfViewerToolbar } from './pdf-viewer-chrome'
export { usePdfFind, type UsePdfFindResult } from './use-pdf-find'
export {
  extractSelectionFromPage,
  mergeNormalizedRects,
  placeFloatingPanel,
  rotateRectForViewer,
  unionNormalizedRects,
  unrotateRectFromViewer,
  type ExtractedPdfSelection,
  type FloatingAnchorRect
} from './selection-geometry'
export { useDarkTheme } from './use-dark-theme'
export {
  usePdfAnnotations,
  type PdfAnnotationSourceInput,
  type UsePdfAnnotationsResult
} from './use-pdf-annotations'
