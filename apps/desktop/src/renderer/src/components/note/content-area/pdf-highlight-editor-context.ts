/**
 * Lightweight editor context exposing the host note's identity and privacy
 * flags to `memry-pdf-highlight` code block views (`A6`, `C3`, `E6`).
 */

import { createContext, useContext } from 'react'

export interface PdfHighlightEditorContextValue {
  readonly noteId: string | undefined
  readonly noteTitle: string | undefined
  readonly noteLocalOnly: boolean
  readonly editable: boolean
}

const DEFAULT_VALUE: PdfHighlightEditorContextValue = {
  noteId: undefined,
  noteTitle: undefined,
  noteLocalOnly: false,
  editable: true
}

export const PdfHighlightEditorContext =
  createContext<PdfHighlightEditorContextValue>(DEFAULT_VALUE)

export function usePdfHighlightEditorContext(): PdfHighlightEditorContextValue {
  return useContext(PdfHighlightEditorContext)
}
