import type { ContentExtractor } from './content-handler'
import type { ExtractResponse } from './messages'
import { extractFromDocument } from '@memry/article-extract/browser'
import { toSelectionCapture } from './capture-modes'

export function extractPage(doc: Document, url: string): ExtractResponse {
  try {
    return {
      ok: true,
      capture: extractFromDocument(doc, url)
    }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
}

export function grabSelection(win: Window, doc: Document, url: string): ExtractResponse {
  try {
    const sel = win.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      return { ok: false, error: 'no-selection' }
    }
    // ponytail: first range only — multi-range (Ctrl-click) selections are rare;
    // upgrade path = concat cloneContents() of every range.
    const fragment = sel.getRangeAt(0).cloneContents()
    const cloneDoc = doc.implementation.createHTMLDocument(doc.title)
    cloneDoc.body.appendChild(fragment)
    const base = extractFromDocument(cloneDoc, url)
    return { ok: true, capture: toSelectionCapture(base, sel.toString(), doc.title) }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
}

export const contentExtractor: ContentExtractor = {
  extractPage,
  grabSelection
}
