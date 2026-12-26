/**
 * Verifier for `pdf-highlight-anchors.json` (#1726, #8040).
 */
import { describe, expect, it } from 'vitest'

import {
  matchPdfHighlightAnchor,
  normalizeAnchorText,
  normalizePdfRect,
  type NormalizedAnchorText,
  type PdfAnchorMatchResult,
  type PdfAnchorQuery,
  type PdfPageTextInput,
  type PdfPointRect
} from '../pdf-highlight-anchor'
import type { PdfHighlightRect } from '../pdf-highlights-api'
import { loadVectorFile } from './vector-loader'

interface AnchorVectors {
  meta: { caseCount: number }
  normalization: Array<{ name: string; input: string; expected: NormalizedAnchorText }>
  geometry: Array<{
    name: string
    rect: PdfPointRect
    cropBox: PdfPointRect
    rotationDeg: number
    expected: PdfHighlightRect
  }>
  matching: Array<{
    name: string
    query: PdfAnchorQuery
    pages: PdfPageTextInput[]
    expected: PdfAnchorMatchResult
  }>
}

const vectors = loadVectorFile<AnchorVectors>('pdf-highlight-anchors.json')

describe('pdf-highlight-anchors vectors', () => {
  it('matches recorded case count', () => {
    const total = vectors.normalization.length + vectors.geometry.length + vectors.matching.length
    expect(total).toBe(vectors.meta.caseCount)
    expect(total).toBeGreaterThanOrEqual(15)
  })

  for (const entry of vectors.normalization) {
    // oxlint-disable-next-line vitest/valid-title -- vector case name
    it(`normalize: ${entry.name}`, () => {
      expect(normalizeAnchorText(entry.input)).toEqual(entry.expected)
    })
  }

  for (const entry of vectors.geometry) {
    // oxlint-disable-next-line vitest/valid-title -- vector case name
    it(`geometry: ${entry.name}`, () => {
      expect(normalizePdfRect(entry.rect, entry.cropBox, entry.rotationDeg)).toEqual(entry.expected)
    })
  }

  for (const entry of vectors.matching) {
    // oxlint-disable-next-line vitest/valid-title -- vector case name
    it(`match: ${entry.name}`, () => {
      expect(matchPdfHighlightAnchor(entry.query, entry.pages)).toEqual(entry.expected)
    })
  }

  it('pins anchored semantic outcomes for prefix/suffix disambiguation and cross-engine ligatures', () => {
    const disambig = vectors.matching.find((entry) =>
      entry.name.includes('disambiguated by prefix and suffix')
    )
    expect(disambig).toBeDefined()
    expect(disambig?.expected.state).toBe('anchored')
    expect(disambig?.expected.matchedPage).toBe(1)
    expect(disambig?.expected.best?.charStart).toBe(45)
    expect(disambig?.expected.best?.charEnd).toBe(58)
    expect(disambig?.expected.best?.score).toBeGreaterThan(640)

    const ligatures = vectors.matching.find((entry) =>
      entry.name.includes('PDFKit ligatures, soft hyphens, and line-break hyphenation')
    )
    expect(ligatures).toBeDefined()
    expect(ligatures?.expected.state).toBe('anchored')
    expect(ligatures?.expected.matchedPage).toBe(4)
    expect(ligatures?.expected.best?.score).toBeGreaterThan(640)
  })
})
