/**
 * Hover detection for inline `memry://pdf-highlight/<id>` citations (both
 * `[[memry://pdf-highlight/<id>|label]]` wiki-link chips and `<a href="memry://pdf-highlight/<id>">`
 * markdown links) in a note editor (Paper C2, #1726, #8042).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { parsePdfHighlightUri } from '@memry/contracts/pdf-highlights-api'
import {
  onPdfHighlightChanged,
  pdfHighlightsService,
  type PdfHighlightReference
} from '@/services/pdf-highlights-service'

interface CitationHoverPosition {
  readonly top: number
  readonly left: number
  readonly placement: 'above' | 'below'
}

export interface PdfHighlightCitationHoverState {
  readonly isVisible: boolean
  readonly highlightId: string | null
  readonly reference: PdfHighlightReference | null
  readonly position: CitationHoverPosition | null
  readonly anchorEl: Element | null
}

const HOVER_DELAY_MS = 220
const DISMISS_DELAY_MS = 120
const CARD_HEIGHT_ESTIMATE = 190

function citationTargetOf(element: Element): { highlightId: string; anchor: Element } | null {
  const wiki = element.closest('[data-wiki-link]')
  if (wiki) {
    const target = wiki.getAttribute('data-target')?.trim() ?? ''
    const highlightId = parsePdfHighlightUri(target)
    if (highlightId) return { highlightId, anchor: wiki }
  }

  const link = element.closest('a[href]')
  if (link) {
    const href = link.getAttribute('href')?.trim() ?? ''
    const highlightId = parsePdfHighlightUri(href)
    if (highlightId) return { highlightId, anchor: link }
  }

  return null
}

export function usePdfHighlightCitationHover(
  editorContainerRef: React.RefObject<HTMLDivElement | null>
): PdfHighlightCitationHoverState & {
  readonly handleCardMouseEnter: () => void
  readonly handleCardMouseLeave: () => void
  readonly dismiss: () => void
} {
  const [state, setState] = useState<PdfHighlightCitationHoverState>({
    isVisible: false,
    highlightId: null,
    reference: null,
    position: null,
    anchorEl: null
  })

  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isCardHoveredRef = useRef(false)
  const activeIdRef = useRef<string | null>(null)
  const cacheRef = useRef<Map<string, PdfHighlightReference>>(new Map())

  const clearTimers = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current)
      dismissTimerRef.current = null
    }
  }, [])

  const dismiss = useCallback(() => {
    clearTimers()
    activeIdRef.current = null
    setState((prev) =>
      prev.isVisible
        ? { isVisible: false, highlightId: null, reference: null, position: null, anchorEl: null }
        : prev
    )
  }, [clearTimers])

  useEffect(() => {
    return onPdfHighlightChanged(() => {
      cacheRef.current.clear()
    })
  }, [])

  const computePosition = useCallback((el: Element): CitationHoverPosition => {
    const rect = el.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - 332))
    if (spaceBelow < CARD_HEIGHT_ESTIMATE) {
      return {
        top: Math.max(12, rect.top - CARD_HEIGHT_ESTIMATE - 6),
        left,
        placement: 'above'
      }
    }
    return {
      top: rect.bottom + 6,
      left,
      placement: 'below'
    }
  }, [])

  const showPreview = useCallback(
    async (highlightId: string, anchor: Element) => {
      const cached = cacheRef.current.get(highlightId)
      if (cached) {
        if (activeIdRef.current !== highlightId) return
        setState({
          isVisible: true,
          highlightId,
          reference: cached,
          position: computePosition(anchor),
          anchorEl: anchor
        })
        return
      }

      try {
        const ref = await pdfHighlightsService.resolveReference(highlightId)
        cacheRef.current.set(highlightId, ref)
        if (activeIdRef.current !== highlightId) return
        setState({
          isVisible: true,
          highlightId,
          reference: ref,
          position: computePosition(anchor),
          anchorEl: anchor
        })
      } catch {
        // Ignore transient IPC errors on hover.
      }
    },
    [computePosition]
  )

  const handleCardMouseEnter = useCallback(() => {
    isCardHoveredRef.current = true
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current)
      dismissTimerRef.current = null
    }
  }, [])

  const handleCardMouseLeave = useCallback(() => {
    isCardHoveredRef.current = false
    dismissTimerRef.current = setTimeout(dismiss, DISMISS_DELAY_MS)
  }, [dismiss])

  useEffect(() => {
    const container = editorContainerRef.current
    if (!container) return undefined

    const handleMouseOver = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const found = citationTargetOf(event.target)
      if (!found) return

      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current)
        dismissTimerRef.current = null
      }
      if (activeIdRef.current === found.highlightId) return

      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
      activeIdRef.current = found.highlightId
      hoverTimerRef.current = setTimeout(() => {
        void showPreview(found.highlightId, found.anchor)
      }, HOVER_DELAY_MS)
    }

    const handleMouseOut = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      if (!citationTargetOf(event.target)) return
      const related = event.relatedTarget instanceof Element ? event.relatedTarget : null
      if (related?.closest('[data-pdf-citation-preview]')) return

      if (hoverTimerRef.current) {
        clearTimeout(hoverTimerRef.current)
        hoverTimerRef.current = null
      }
      dismissTimerRef.current = setTimeout(() => {
        if (!isCardHoveredRef.current) dismiss()
      }, DISMISS_DELAY_MS)
    }

    const handleScroll = () => dismiss()

    container.addEventListener('mouseover', handleMouseOver)
    container.addEventListener('mouseout', handleMouseOut)
    container.addEventListener('scroll', handleScroll, true)

    return () => {
      container.removeEventListener('mouseover', handleMouseOver)
      container.removeEventListener('mouseout', handleMouseOut)
      container.removeEventListener('scroll', handleScroll, true)
      clearTimers()
    }
  }, [editorContainerRef, showPreview, dismiss, clearTimers])

  return {
    ...state,
    handleCardMouseEnter,
    handleCardMouseLeave,
    dismiss
  }
}
