/**
 * Shared LRU cache of loaded pdf.js `PDFDocumentProxy` instances for canvas
 * cards that render area highlight crops (`D5`) or full-page context previews
 * (`D6`) outside the PDF viewer.
 *
 * Keeps at most {@link MAX_CACHED_DOCUMENTS} open documents and destroys
 * evicted proxies so switching across many PDFs never leaks worker memory.
 */

import { useEffect, useState } from 'react'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'

const MAX_CACHED_DOCUMENTS = 8

interface CachedEntry {
  readonly promise: Promise<PdfDocumentProxy>
  doc: PdfDocumentProxy | null
}

const documentCache = new Map<string, CachedEntry>()

function evictOldest(): void {
  while (documentCache.size > MAX_CACHED_DOCUMENTS) {
    const oldestKey = documentCache.keys().next().value
    if (oldestKey === undefined) break
    const evicted = documentCache.get(oldestKey)
    documentCache.delete(oldestKey)
    if (evicted?.doc && typeof evicted.doc.destroy === 'function') {
      void evicted.doc.destroy().catch(() => null)
    }
  }
}

export function loadCachedPdfDocument(url: string): Promise<PdfDocumentProxy> {
  const existing = documentCache.get(url)
  if (existing) {
    // Refresh LRU order.
    documentCache.delete(url)
    documentCache.set(url, existing)
    return existing.promise
  }

  // Load react-pdf + worker lazily so canvas cards without PDF previews never
  // pay the pdf.js startup/import cost (or require DOMMatrix in non-PDF tests).
  const entry: CachedEntry = {
    doc: null,
    promise: Promise.resolve().then(async () => {
      try {
        const [{ pdfjs }] = await Promise.all([import('react-pdf'), import('@/lib/pdfjs-worker')])
        const doc = await pdfjs.getDocument(url).promise
        entry.doc = doc
        return doc
      } catch (error) {
        if (documentCache.get(url) === entry) {
          documentCache.delete(url)
        }
        throw error
      }
    })
  }

  documentCache.set(url, entry)
  evictOldest()
  return entry.promise
}

export function clearCachedPdfDocuments(): void {
  for (const entry of documentCache.values()) {
    if (entry.doc && typeof entry.doc.destroy === 'function') {
      void entry.doc.destroy().catch(() => null)
    }
  }
  documentCache.clear()
}

/**
 * Lazily loads a cached `PDFDocumentProxy` when `enabled` is true and `url` is
 * non-null. Returns `null` while loading or when unavailable.
 */
export function useCachedPdfDocument(
  url: string | null,
  enabled: boolean
): { readonly pdfDocument: PdfDocumentProxy | null; readonly failed: boolean } {
  const [state, setState] = useState<{
    readonly url: string
    readonly doc: PdfDocumentProxy | null
    readonly failed: boolean
  } | null>(null)

  useEffect(() => {
    if (!enabled || !url) return undefined
    let cancelled = false
    void loadCachedPdfDocument(url)
      .then((doc) => {
        if (!cancelled) setState({ url, doc, failed: false })
      })
      .catch(() => {
        if (!cancelled) setState({ url, doc: null, failed: true })
      })
    return () => {
      cancelled = true
    }
  }, [url, enabled])

  if (!enabled || !url || state?.url !== url) {
    return { pdfDocument: null, failed: false }
  }
  return { pdfDocument: state.doc, failed: state.failed }
}
