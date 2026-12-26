/**
 * Canonical PDF highlight contracts and sync payload schema (#1726, #8040).
 *
 * PDF bytes are immutable: every annotation lives as a canonical `pdf_highlight`
 * record with normalized page coordinates and a cross-engine textual anchor.
 * Notes and canvases hold independent `memry://pdf-highlight/<id>` references.
 */

import { z } from 'zod'
import { FieldClocksSchema, VectorClockSchema } from './sync-api'

export const PDF_HIGHLIGHT_URI_PREFIX = 'memry://pdf-highlight/' as const

export const PDF_HIGHLIGHT_KINDS = ['text', 'area'] as const
export type PdfHighlightKind = (typeof PDF_HIGHLIGHT_KINDS)[number]

export const PDF_HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'rose', 'lavender'] as const
export type PdfHighlightColor = (typeof PDF_HIGHLIGHT_COLORS)[number]

export const PDF_HIGHLIGHT_SOURCE_KINDS = ['file_note', 'attachment'] as const
export type PdfHighlightSourceKind = (typeof PDF_HIGHLIGHT_SOURCE_KINDS)[number]

export const PDF_HIGHLIGHT_ANCHOR_STATES = ['anchored', 'ambiguous', 'unplaced'] as const
export type PdfHighlightAnchorState = (typeof PDF_HIGHLIGHT_ANCHOR_STATES)[number]

export const PDF_HIGHLIGHT_SYNCABLE_FIELDS = [
  'kind',
  'color',
  'sourceKind',
  'sourceId',
  'ownerNoteId',
  'sourceHash',
  'sourceFilename',
  'page',
  'quote',
  'prefix',
  'suffix',
  'rects',
  'anchorState',
  'comment',
  'commentUpdatedAt',
  'deletedAt'
] as const

/**
 * Normalized top-left page rectangle in `[0, 1]` coordinates after accounting
 * for PDF `/CropBox` origin and `/Rotate`.
 */
export const PdfHighlightRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1)
})
export type PdfHighlightRect = z.infer<typeof PdfHighlightRectSchema>

const SyncTimestampSchema = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === 'string' ? value : new Date(value).toISOString()))

/**
 * Encrypted wire payload for `pdf_highlight` sync records.
 *
 * All fields are optional/null-tolerant for forward compatibility (protocol
 * chapter 13 §13.3); unknown fields written by newer builds are preserved on
 * the verbatim `sync_items.payload` string.
 */
export const PdfHighlightSyncPayloadSchema = z.object({
  kind: z.enum(PDF_HIGHLIGHT_KINDS).optional(),
  color: z.enum(PDF_HIGHLIGHT_COLORS).optional(),
  sourceKind: z.enum(PDF_HIGHLIGHT_SOURCE_KINDS).optional(),
  sourceId: z.string().optional(),
  ownerNoteId: z.string().nullable().optional(),
  sourceHash: z.string().nullable().optional(),
  sourceFilename: z.string().optional(),
  page: z.number().int().min(1).optional(),
  quote: z.string().nullable().optional(),
  prefix: z.string().nullable().optional(),
  suffix: z.string().nullable().optional(),
  rects: z.array(PdfHighlightRectSchema).optional(),
  anchorState: z.enum(PDF_HIGHLIGHT_ANCHOR_STATES).optional(),
  comment: z.string().nullable().optional(),
  commentUpdatedAt: SyncTimestampSchema.nullable().optional(),
  deletedAt: SyncTimestampSchema.nullable().optional(),
  clock: VectorClockSchema.optional(),
  fieldClocks: FieldClocksSchema.optional(),
  createdAt: SyncTimestampSchema.optional(),
  modifiedAt: SyncTimestampSchema.optional()
})

export type PdfHighlightSyncPayload = z.infer<typeof PdfHighlightSyncPayloadSchema>

export function pdfHighlightUri(id: string): string {
  return `${PDF_HIGHLIGHT_URI_PREFIX}${id}`
}

export function parsePdfHighlightUri(uri: string): string | null {
  if (!uri.startsWith(PDF_HIGHLIGHT_URI_PREFIX)) return null
  const id = uri.slice(PDF_HIGHLIGHT_URI_PREFIX.length).trim()
  if (!id || id.includes('/') || /\s/.test(id)) return null
  return id
}
