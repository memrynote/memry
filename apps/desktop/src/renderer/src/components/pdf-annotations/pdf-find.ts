/**
 * Pure cross-page text search and rendered text-layer match geometry extraction
 * for in-PDF find (Paper B2, #1726, #8041).
 */

import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import { mergeNormalizedRects } from './selection-geometry'

export interface PdfFindMatch {
  readonly id: string
  readonly page: number
  readonly matchIndexInPage: number
  readonly globalIndex: number
}

export interface PdfDocumentTextIndex {
  readonly pageText: ReadonlyMap<number, string>
  readonly pageHasText: ReadonlyMap<number, boolean>
}

interface TextContentItemLike {
  readonly str?: unknown
  readonly hasEOL?: unknown
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/** Collapses whitespace runs to single spaces and trims ends for consistent search matching. */
export function normalizeFindText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** Extracts searchable normalized text from a pdf.js `TextContent` result. */
export function extractPageTextString(textContent: {
  readonly items: ReadonlyArray<unknown>
}): string {
  const parts: string[] = []
  for (const item of textContent.items) {
    if (typeof item === 'object' && item !== null && 'str' in item) {
      const candidate = (item as TextContentItemLike).str
      if (typeof candidate === 'string' && candidate.length > 0) {
        parts.push(candidate)
      }
    }
  }
  return normalizeFindText(parts.join(' '))
}

/**
 * Extracts normalized searchable text and scanned-page detection (`pageHasText`)
 * across every page of a loaded pdf.js document.
 */
export async function extractDocumentTextIndex(
  pdfDocument: PdfDocumentProxy
): Promise<PdfDocumentTextIndex> {
  const pageText = new Map<number, string>()
  const pageHasText = new Map<number, boolean>()

  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
    try {
      const page = await pdfDocument.getPage(pageNumber)
      if (!page || typeof page.getTextContent !== 'function') {
        pageText.set(pageNumber, '')
        continue
      }
      const content = await page.getTextContent()
      const text = extractPageTextString(content)
      pageText.set(pageNumber, text)
      pageHasText.set(pageNumber, text.length > 0)
    } catch {
      pageText.set(pageNumber, '')
    }
  }

  return { pageText, pageHasText }
}

/** Finds all case-insensitive occurrences of `rawQuery` across pages `1..numPages`. */
export function findMatchesInTextIndex(
  pageText: ReadonlyMap<number, string>,
  numPages: number,
  rawQuery: string
): PdfFindMatch[] {
  const needle = normalizeFindText(rawQuery).toLowerCase()
  if (!needle || numPages <= 0) return []

  const matches: PdfFindMatch[] = []
  for (let page = 1; page <= numPages; page++) {
    const haystack = (pageText.get(page) ?? '').toLowerCase()
    if (!haystack) continue

    let offset = 0
    let matchIndexInPage = 0
    while (offset <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, offset)
      if (found === -1) break
      matches.push({
        id: `p${page}-m${matchIndexInPage}`,
        page,
        matchIndexInPage,
        globalIndex: matches.length
      })
      matchIndexInPage += 1
      offset = found + Math.max(1, needle.length)
    }
  }

  return matches
}

interface IndexedChar {
  readonly node: Text
  readonly offset: number
}

/**
 * Finds all case-insensitive matches of `rawQuery` inside a rendered pdf.js
 * page's text layer and returns display-space normalized `[0, 1]` rect groups
 * aligned with `matchIndexInPage`.
 */
export function extractFindMatchRectsFromPage(
  pageElement: HTMLElement,
  rawQuery: string
): PdfHighlightRect[][] {
  const needle = normalizeFindText(rawQuery).toLowerCase()
  if (!needle) return []

  const textLayer = pageElement.querySelector('.react-pdf__Page__textContent')
  if (!textLayer) return []

  const pageBox = pageElement.getBoundingClientRect()
  if (pageBox.width <= 0 || pageBox.height <= 0) return []

  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
  const chars: string[] = []
  const map: Array<IndexedChar | null> = []

  let lastWasSpace = true
  let node = walker.nextNode()
  while (node) {
    if (!(node instanceof Text)) {
      node = walker.nextNode()
      continue
    }
    const textNode = node
    const value = textNode.nodeValue ?? ''
    if (value.length > 0) {
      if (!lastWasSpace && chars.length > 0) {
        chars.push(' ')
        map.push(null)
        lastWasSpace = true
      }
      for (let i = 0; i < value.length; i++) {
        const ch = value[i]
        if (/\s/.test(ch)) {
          if (!lastWasSpace) {
            chars.push(' ')
            map.push({ node: textNode, offset: i })
            lastWasSpace = true
          }
        } else {
          chars.push(ch.toLowerCase())
          map.push({ node: textNode, offset: i })
          lastWasSpace = false
        }
      }
    }
    node = walker.nextNode()
  }

  const normalized = chars.join('').trimEnd()
  if (!normalized) return []

  const results: PdfHighlightRect[][] = []
  let searchFrom = 0
  while (searchFrom <= normalized.length - needle.length) {
    const startIdx = normalized.indexOf(needle, searchFrom)
    if (startIdx === -1) break
    const endIdx = startIdx + needle.length - 1

    let startChar: IndexedChar | null = null
    for (let i = startIdx; i <= endIdx; i++) {
      if (map[i]) {
        startChar = map[i]
        break
      }
    }
    let endChar: IndexedChar | null = null
    for (let i = endIdx; i >= startIdx; i--) {
      if (map[i]) {
        endChar = map[i]
        break
      }
    }

    if (startChar && endChar) {
      try {
        const range = document.createRange()
        range.setStart(startChar.node, startChar.offset)
        range.setEnd(endChar.node, endChar.offset + 1)
        const rawRects = Array.from(range.getClientRects()).filter(
          (r) => r.width > 0.5 && r.height > 0.5
        )
        const normalizedRects = rawRects.map((r) => {
          const left = clamp01((r.left - pageBox.left) / pageBox.width)
          const top = clamp01((r.top - pageBox.top) / pageBox.height)
          const right = clamp01((r.right - pageBox.left) / pageBox.width)
          const bottom = clamp01((r.bottom - pageBox.top) / pageBox.height)
          return {
            x: round6(left),
            y: round6(top),
            width: round6(clamp01(right - left)),
            height: round6(clamp01(bottom - top))
          }
        })
        const merged = mergeNormalizedRects(normalizedRects)
        results.push(merged)
      } catch {
        results.push([])
      }
    } else {
      results.push([])
    }

    searchFrom = startIdx + Math.max(1, needle.length)
  }

  return results
}
