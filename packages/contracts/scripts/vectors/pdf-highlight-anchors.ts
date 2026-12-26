/**
 * Class: PDF highlight anchor matching (`pdf-highlight-anchors.json`).
 *
 * Covers the cross-engine pdf.js <-> PDFKit cases from
 * `apps/desktop/e2e/harness/pdf-annotation-fixture.ts` and issue #8040:
 * - duplicate passage on one page + later page disambiguated by prefix/suffix
 * - duplicate passage on one page disambiguated by normalized rects alone
 * - ligatures (`fi`/`fl`/`ffi`), soft hyphens, line-break hyphenation, multi-line whitespace
 * - rotated & cropped page geometry (`/CropBox [10 20 340 465] /Rotate 90`)
 * - scanned/image-only page area highlight (null quote, never fabricated)
 * - changed PDF ambiguous multi-candidate detection without silent mis-anchoring (Paper E4)
 * - unplaced passage (Paper H4 State 3)
 * - fuzzy fallback across minor cross-engine text drift
 */

import {
  matchPdfHighlightAnchor,
  normalizeAnchorText,
  normalizePdfRect,
  type PdfAnchorQuery,
  type PdfPageTextInput,
  type PdfPointRect
} from '../../src/pdf-highlight-anchor'
import { meta } from './shared'

const FIXTURE_PAGE_1 =
  'Before: copper meadow past the gate.\n' +
  'Target: copper meadow near the river.\n' +
  'First line crosses\n' +
  'into the next line.'

const FIXTURE_PAGE_14 = 'Last: copper meadow before dusk.'

export function buildPdfHighlightAnchors(): Record<string, unknown> {
  const normalizationCases = [
    {
      name: 'collapses whitespace, tabs, newlines, and folds case',
      input: '  First   line\tcrosses\r\ninto   the\u00a0next line.  '
    },
    {
      name: 'expands typographic ligatures fi, fl, ffi, ffl, st',
      input: 'A \ufb01eld \ufb02ower of\ufb03ce ba\ufb04e \ufb05andard'
    },
    {
      name: 'strips soft hyphens and zero-width marks',
      input: 'cop\u00adper\u200b mea\u200cdow\ufeff'
    },
    {
      name: 'joins line-break hyphenated words across engine line splits',
      input: 'Survival peaked at the mead-\n  ow edge, not at the cen-\r\nter.'
    },
    {
      name: 'normalizes smart quotes and typographic dashes',
      input: '\u201cGap\u2013edge\u201d \u2014 researchers\u2019 note'
    }
  ].map((entry) => ({
    ...entry,
    expected: normalizeAnchorText(entry.input)
  }))

  const geometryCases: Array<{
    name: string
    rect: PdfPointRect
    cropBox: PdfPointRect
    rotationDeg: number
  }> = [
    {
      name: 'unrotated zero-origin page',
      rect: { x0: 36, y0: 360, x1: 216, y1: 384 },
      cropBox: { x0: 0, y0: 0, x1: 360, y1: 480 },
      rotationDeg: 0
    },
    {
      name: 'fixture page 3: non-zero CropBox [10 20 340 465] with Rotate 90',
      rect: { x0: 40, y0: 410, x1: 205, y1: 440 },
      cropBox: { x0: 10, y0: 20, x1: 340, y1: 465 },
      rotationDeg: 90
    },
    {
      name: 'non-zero CropBox with Rotate 180',
      rect: { x0: 60, y0: 100, x1: 160, y1: 150 },
      cropBox: { x0: 10, y0: 20, x1: 210, y1: 220 },
      rotationDeg: 180
    },
    {
      name: 'non-zero CropBox with Rotate 270',
      rect: { x0: 60, y0: 100, x1: 160, y1: 150 },
      cropBox: { x0: 10, y0: 20, x1: 210, y1: 220 },
      rotationDeg: 270
    },
    {
      name: 'clamps rect extending outside CropBox bounds',
      rect: { x0: -20, y0: 10, x1: 400, y1: 500 },
      cropBox: { x0: 10, y0: 20, x1: 340, y1: 465 },
      rotationDeg: 0
    }
  ]

  const matchCases: Array<{
    name: string
    query: PdfAnchorQuery
    pages: PdfPageTextInput[]
  }> = [
    {
      name: 'fixture: duplicate quote on page 1 and page 14 disambiguated by prefix and suffix',
      query: {
        kind: 'text',
        targetPage: 1,
        quote: 'copper meadow',
        prefix: 'Target: ',
        suffix: ' near the river.',
        rects: [{ x: 0.15, y: 0.18, width: 0.35, height: 0.03 }]
      },
      pages: [
        { page: 1, text: FIXTURE_PAGE_1 },
        { page: 14, text: FIXTURE_PAGE_14 }
      ]
    },
    {
      name: 'fixture: duplicate quote on page 1 disambiguated by normalized rect proximity alone',
      query: {
        kind: 'text',
        targetPage: 1,
        quote: 'copper meadow',
        prefix: null,
        suffix: null,
        rects: [{ x: 0.15, y: 0.42, width: 0.3, height: 0.03 }]
      },
      pages: [
        {
          page: 1,
          text: FIXTURE_PAGE_1,
          spans: [
            {
              charStart: 8,
              charEnd: 21,
              rect: { x: 0.15, y: 0.12, width: 0.3, height: 0.03 }
            },
            {
              charStart: 45,
              charEnd: 58,
              rect: { x: 0.15, y: 0.42, width: 0.3, height: 0.03 }
            }
          ]
        }
      ]
    },
    {
      name: 'fixture: cross-line passage matches across different newline/whitespace extraction',
      query: {
        kind: 'text',
        targetPage: 1,
        quote: 'First line crosses into the next line.',
        prefix: 'near the river.',
        suffix: null,
        rects: []
      },
      pages: [{ page: 1, text: FIXTURE_PAGE_1 }]
    },
    {
      name: 'cross-engine: PDFKit ligatures, soft hyphens, and line-break hyphenation match pdf.js quote',
      query: {
        kind: 'text',
        targetPage: 4,
        quote: 'field flower office meadow',
        prefix: 'found a ',
        suffix: ' in spring',
        rects: []
      },
      pages: [
        {
          page: 4,
          text: 'We found a \ufb01eld \ufb02ow-\ner of\ufb03ce mea\u00addow in spring.'
        }
      ]
    },
    {
      name: 'fixture page 2: scanned area highlight preserves null quote without fabricating text',
      query: {
        kind: 'area',
        targetPage: 2,
        quote: null,
        prefix: null,
        suffix: null,
        rects: [{ x: 0.083333, y: 0.208333, width: 0.444444, height: 0.166667 }]
      },
      pages: [
        { page: 1, text: FIXTURE_PAGE_1 },
        { page: 2, text: '' }
      ]
    },
    {
      name: 'Paper E4: changed PDF moves passage to two pages without disambiguating context -> ambiguous',
      query: {
        kind: 'text',
        targetPage: 8,
        quote: 'Survival peaked at the gap edge, not at the center.',
        prefix: null,
        suffix: null,
        rects: [{ x: 0.1, y: 0.3, width: 0.6, height: 0.04 }]
      },
      pages: [
        {
          page: 9,
          text: '3.2 Light at the gap edge. Survival peaked at the gap edge, not at the center. Results follow.'
        },
        {
          page: 18,
          text: '5.1 Comparing sites. Survival peaked at the gap edge, not at the center. Discussion continues.'
        }
      ]
    },
    {
      name: 'Paper H4 State 3: deleted passage in updated PDF returns unplaced',
      query: {
        kind: 'text',
        targetPage: 8,
        quote: 'Survival peaked at the gap edge, not at the center.',
        prefix: 'seedlings across twelve gaps',
        suffix: 'strongest response occurred',
        rects: []
      },
      pages: [{ page: 8, text: 'This revised edition replaced section 3.2 entirely.' }]
    },
    {
      name: 'fuzzy fallback: minor cross-engine token drift still anchors cleanly',
      query: {
        kind: 'text',
        targetPage: 5,
        quote: 'the soil remained moist for longer under partial canopy cover',
        prefix: null,
        suffix: null,
        rects: []
      },
      pages: [
        {
          page: 5,
          text: 'Observations: the soil remained moist for longer under the partial canopy cover in July.'
        }
      ]
    }
  ]

  return {
    meta: meta({
      class: 'pdf-highlight-anchors',
      source: 'packages/contracts/src/pdf-highlight-anchor.ts',
      fixture: 'apps/desktop/e2e/harness/pdf-annotation-fixture.ts',
      caseCount: normalizationCases.length + geometryCases.length + matchCases.length
    }),
    normalization: normalizationCases,
    geometry: geometryCases.map((entry) => ({
      ...entry,
      expected: normalizePdfRect(entry.rect, entry.cropBox, entry.rotationDeg)
    })),
    matching: matchCases.map((entry) => ({
      ...entry,
      expected: matchPdfHighlightAnchor(entry.query, entry.pages)
    }))
  }
}
