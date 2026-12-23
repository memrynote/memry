import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ExportFixtureNote, PageSize } from './export-pdf'
import { type Executor, invokeTest } from './invoke-test'

/** The distance in points from each page edge to the nearest ink; 0 means ink runs off it. */
export interface PdfInk {
  left: number
  top: number
  right: number
  bottom: number
}

/** `PdfPage` of `memry_desktop::e2e::pdf_inspect`. */
export interface PdfPageInspection {
  widthPt: number
  heightPt: number
  text: string
  /** null for a blank page. */
  ink: PdfInk | null
  /** Light-grey pixels (code block and table header backgrounds) over all pixels. */
  tintedRatio: number
  /** Coloured pixels (an embedded image) over all pixels. */
  saturatedRatio: number
}

export interface PdfInspection {
  pages: PdfPageInspection[]
  mismatches: string[] | null
}

/** Uploaded with the junit files (`test-results/e2e`). */
export const PDF_RENDER_ROOT = fileURLToPath(
  new URL('../../test-results/e2e/pdf-renders', import.meta.url)
)

/**
 * Reads the PDF at `path` through the app's own PDF worker (`e2e_pdf_inspect`): each page's size,
 * text, ink margins and pixel ratios, measured on a 72 DPI render. With `renderName`, the renders
 * are kept as `test-results/e2e/pdf-renders/<renderName>/page-<n>.png`. Gate the spec on
 * `pdfWorkerSkipReason()`: the app needs the worker and pdfium, not OCR.
 */
export function pdfInspect(
  app: { executor: Executor },
  path: string,
  renderName?: string,
  baseline?: { path: string; note: ExportFixtureNote; size: PageSize }
): Promise<PdfInspection> {
  if (renderName !== undefined && !/^[\w.-]+$/.test(renderName)) {
    throw new Error(`render name "${renderName}" is not a plain file name`)
  }
  const renderDir = renderName === undefined ? undefined : join(PDF_RENDER_ROOT, renderName)
  return invokeTest<PdfInspection>(app, 'e2e_pdf_inspect', { path, renderDir, baseline })
}
