/**
 * Hook managing cross-page in-PDF text indexing, match stepping, and Find bar
 * state for `PdfViewer` (Paper B2, #1726, #8041).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import {
  extractDocumentTextIndex,
  findMatchesInTextIndex,
  type PdfDocumentTextIndex,
  type PdfFindMatch
} from './pdf-find'

interface UsePdfFindOptions {
  pdfDocument: PdfDocumentProxy | null
  numPages: number
  onNavigateToPage: (page: number) => void
  onOpenFind?: () => void
}

export interface UsePdfFindResult {
  readonly findOpen: boolean
  readonly findQuery: string
  readonly matchCount: number
  readonly activeMatchIndex: number
  readonly activeMatch: PdfFindMatch | null
  readonly indexing: boolean
  readonly textIndex: PdfDocumentTextIndex | null
  readonly openFind: () => void
  readonly closeFind: () => void
  readonly toggleFind: () => void
  readonly setFindQuery: (query: string) => void
  readonly nextMatch: () => void
  readonly previousMatch: () => void
}

export function usePdfFind({
  pdfDocument,
  numPages,
  onNavigateToPage,
  onOpenFind
}: UsePdfFindOptions): UsePdfFindResult {
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQueryState] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [textIndexState, setTextIndexState] = useState<{
    doc: PdfDocumentProxy | null
    index: PdfDocumentTextIndex | null
    loading: boolean
  }>({ doc: null, index: null, loading: false })
  const indexedDocRef = useRef<PdfDocumentProxy | null>(null)
  const findQueryRef = useRef(findQuery)
  const numPagesRef = useRef(numPages)
  const onNavigateToPageRef = useRef(onNavigateToPage)
  useLayoutEffect(() => {
    findQueryRef.current = findQuery
    numPagesRef.current = numPages
    onNavigateToPageRef.current = onNavigateToPage
  })

  useEffect(() => {
    if (!findOpen || !pdfDocument) return undefined
    if (indexedDocRef.current === pdfDocument) return undefined
    let cancelled = false
    setTextIndexState({ doc: pdfDocument, index: null, loading: true })
    void extractDocumentTextIndex(pdfDocument)
      .then((index) => {
        if (!cancelled) {
          indexedDocRef.current = pdfDocument
          setTextIndexState({ doc: pdfDocument, index, loading: false })
          const pendingQuery = findQueryRef.current
          if (pendingQuery.trim().length > 0) {
            const initialMatches = findMatchesInTextIndex(
              index.pageText,
              numPagesRef.current,
              pendingQuery
            )
            if (initialMatches[0]) {
              onNavigateToPageRef.current(initialMatches[0].page)
            }
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          indexedDocRef.current = pdfDocument
          setTextIndexState({
            doc: pdfDocument,
            index: { pageText: new Map(), pageHasText: new Map() },
            loading: false
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [findOpen, pdfDocument])

  const textIndex = textIndexState.doc === pdfDocument ? textIndexState.index : null
  const indexing = textIndexState.doc === pdfDocument && textIndexState.loading

  const matches = useMemo(() => {
    if (!findOpen || !textIndex) return []
    return findMatchesInTextIndex(textIndex.pageText, numPages, findQuery)
  }, [findOpen, textIndex, numPages, findQuery])

  const activeMatchIndex =
    matches.length > 0 ? ((activeIndex % matches.length) + matches.length) % matches.length : 0
  const activeMatch = matches.length > 0 ? matches[activeMatchIndex] : null

  const jumpTo = useCallback(
    (index: number) => {
      if (matches.length === 0) return
      const wrapped = ((index % matches.length) + matches.length) % matches.length
      setActiveIndex(wrapped)
      const target = matches[wrapped]
      if (target) onNavigateToPage(target.page)
    },
    [matches, onNavigateToPage]
  )

  const setFindQuery = useCallback(
    (nextQuery: string) => {
      setFindQueryState(nextQuery)
      setActiveIndex(0)
      if (!textIndex) return
      const nextMatches = findMatchesInTextIndex(textIndex.pageText, numPages, nextQuery)
      if (nextMatches[0]) {
        onNavigateToPage(nextMatches[0].page)
      }
    },
    [textIndex, numPages, onNavigateToPage]
  )

  const openFind = useCallback(() => {
    onOpenFind?.()
    setFindOpen(true)
  }, [onOpenFind])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindQueryState('')
    setActiveIndex(0)
  }, [])

  const toggleFind = useCallback(() => {
    if (findOpen) {
      closeFind()
    } else {
      openFind()
    }
  }, [findOpen, closeFind, openFind])

  const nextMatch = useCallback(() => jumpTo(activeMatchIndex + 1), [jumpTo, activeMatchIndex])
  const previousMatch = useCallback(() => jumpTo(activeMatchIndex - 1), [jumpTo, activeMatchIndex])

  return {
    findOpen,
    findQuery,
    matchCount: matches.length,
    activeMatchIndex,
    activeMatch,
    indexing,
    textIndex,
    openFind,
    closeFind,
    toggleFind,
    setFindQuery,
    nextMatch,
    previousMatch
  }
}
