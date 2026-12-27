export {
  EmbeddedPdfPreview,
  type EmbeddedPdfPreviewProps,
  type PdfAlign
} from './embedded-pdf-preview'
export { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
export { PdfAnnotatedPage } from './pdf-annotated-page'
export { PdfAnnotationPortals } from './pdf-annotation-portals'
export { PdfCommentComposer } from './pdf-comment-composer'
export { PdfHighlightCountBadge } from './pdf-highlight-count-badge'
export { PdfHighlightPopover, type PdfHighlightPopoverTarget } from './pdf-highlight-popover'
export { PdfPageHighlightLayer, type RenderablePdfHighlight } from './pdf-page-highlight-layer'
export { PdfSelectionToolbar } from './pdf-selection-toolbar'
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
