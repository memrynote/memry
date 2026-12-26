import { describe, expect, it } from 'vitest'

import {
  PDF_HIGHLIGHT_ANCHOR_STATES,
  PDF_HIGHLIGHT_COLORS,
  PDF_HIGHLIGHT_KINDS,
  PDF_HIGHLIGHT_SOURCE_KINDS,
  PdfHighlightSyncPayloadSchema,
  parsePdfHighlightUri,
  pdfHighlightUri
} from './pdf-highlights-api'
import {
  ENCRYPTABLE_ITEM_TYPES,
  LEGACY_RECORD_SYNC_ITEM_TYPES,
  RECORD_CLOCK_REQUIRED_ITEM_TYPES,
  RECORD_SYNC_ITEM_TYPES,
  SYNC_ITEM_TYPES
} from './sync-api'

describe('pdf_highlight contracts', () => {
  it('registers pdf_highlight in current sync lists and excludes it from frozen legacy list', () => {
    expect(SYNC_ITEM_TYPES).toContain('pdf_highlight')
    expect(RECORD_SYNC_ITEM_TYPES).toContain('pdf_highlight')
    expect(RECORD_CLOCK_REQUIRED_ITEM_TYPES).toContain('pdf_highlight')
    expect(ENCRYPTABLE_ITEM_TYPES).toContain('pdf_highlight')
    expect(LEGACY_RECORD_SYNC_ITEM_TYPES).not.toContain('pdf_highlight')
  })

  it('defines the five Paper H0/H2 highlight colors and valid enums', () => {
    expect(PDF_HIGHLIGHT_COLORS).toEqual(['yellow', 'green', 'blue', 'rose', 'lavender'])
    expect(PDF_HIGHLIGHT_KINDS).toEqual(['text', 'area'])
    expect(PDF_HIGHLIGHT_SOURCE_KINDS).toEqual(['file_note', 'attachment'])
    expect(PDF_HIGHLIGHT_ANCHOR_STATES).toEqual(['anchored', 'ambiguous', 'unplaced'])
  })

  it('round-trips canonical memry://pdf-highlight/<id> URIs and rejects malformed ones', () => {
    const uri = pdfHighlightUri('hl-123')
    expect(uri).toBe('memry://pdf-highlight/hl-123')
    expect(parsePdfHighlightUri(uri)).toBe('hl-123')
    expect(parsePdfHighlightUri('memry://note/note-1')).toBeNull()
    expect(parsePdfHighlightUri('memry://pdf-highlight/')).toBeNull()
    expect(parsePdfHighlightUri('memry://pdf-highlight/a/b')).toBeNull()
  })

  it('accepts area highlight with null quote and rejects out-of-range rects', () => {
    const valid = PdfHighlightSyncPayloadSchema.safeParse({
      kind: 'area',
      color: 'blue',
      sourceKind: 'attachment',
      sourceId: 'att-1',
      ownerNoteId: 'note-1',
      sourceHash: 'sha256:abc',
      sourceFilename: 'scan.pdf',
      page: 2,
      quote: null,
      rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.3 }],
      anchorState: 'anchored',
      comment: 'Figure 3 transect',
      commentUpdatedAt: '2026-12-26T10:00:00.000Z',
      deletedAt: null,
      clock: { 'device-a': 1 },
      fieldClocks: { color: { 'device-a': 1 }, comment: { 'device-a': 1 } }
    })
    expect(valid.success).toBe(true)

    const outOfRange = PdfHighlightSyncPayloadSchema.safeParse({
      rects: [{ x: 1.5, y: 0, width: 0.2, height: 0.2 }]
    })
    expect(outOfRange.success).toBe(false)
  })
})
