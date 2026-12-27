export {
  adjustAreaRect,
  buildAreaCropCacheKey,
  displayRectToViewportAnchor,
  getCachedAreaCrop,
  isValidAreaRect,
  MIN_AREA_EXTENT,
  rectFromNormalizedPoints,
  renderAreaCropDataUrl,
  type AreaResizeHandle,
  type NormalizedPoint
} from './area-geometry'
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
export { PdfAnnotationPortals } from './pdf-annotation-portals'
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
