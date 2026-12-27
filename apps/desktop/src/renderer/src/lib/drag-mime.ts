import type { OpenTargetTab } from '@/hooks/use-open-target'

/** WebKitGTK can hide the file list. Only on drop can the sidebar distinguish it from a link. */
export function mayCarryFiles({ types }: DataTransfer): boolean {
  return types.includes('Files') || types.includes('text/uri-list')
}

/**
 * Custom drag data type set when any note or file item is dragged out of the
 * left sidebar (`VirtualizedNotesTree`). The payload is the item's note id.
 *
 * Consumers:
 * - the note editor embeds a *file* item by its own vault path
 *   (`notesService.getFile(id)`; a markdown note resolves to null → no-op);
 * - a sidebar project drop links the item to the project (file vs note is
 *   resolved via `getFile`).
 */
export const MEMRY_NOTE_DRAG_MIME = 'application/x-memry-note'

/**
 * Set next to BlockNote's own drag data when a single task block is dragged by
 * its side-menu handle. The payload is the task id. The day panel timeline and
 * its Unscheduled list schedule that task on drop and leave the block in the
 * note.
 */
export const MEMRY_TASK_DRAG_MIME = 'application/x-memry-task'

/**
 * Set when a sidebar row that opens a tab (note, file, canvas) is dragged. The
 * payload is the row's tab data as JSON, the same object a click would open.
 *
 * Consumers:
 * - a pane's native split zones open it in a new split or in that pane;
 * - the note editor turns a markdown note (`type: 'note'`) into a wikilink.
 *
 * Tab data rather than an id: a drop target cannot look a note up cheaply, and
 * the row already knows exactly what it opens.
 */
export const MEMRY_TAB_DRAG_MIME = 'application/x-memry-tab'

/**
 * Set when a PDF highlight card is dragged out of the Highlights inspector
 * into a note editor pane (`C5`, #1726, #8042).
 */
export const MEMRY_PDF_HIGHLIGHT_DRAG_MIME = 'application/x-memry-pdf-highlight'

export type PdfHighlightDragPrivacy = 'syncable' | 'local_only' | 'excluded'

export interface PdfHighlightDragPayload {
  readonly id: string
  readonly kind: 'text' | 'area'
  readonly color: 'yellow' | 'green' | 'blue' | 'rose' | 'lavender'
  readonly sourceKind: 'file_note' | 'attachment'
  readonly sourceId: string
  readonly ownerNoteId: string | null
  readonly sourceFilename: string
  readonly page: number
  readonly quote: string | null
  readonly privacy: PdfHighlightDragPrivacy
}

export function setPdfHighlightDragData(
  dataTransfer: DataTransfer,
  payload: PdfHighlightDragPayload
): void {
  dataTransfer.setData(MEMRY_PDF_HIGHLIGHT_DRAG_MIME, JSON.stringify(payload))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDragHighlightColor(value: unknown): PdfHighlightDragPayload['color'] {
  switch (value) {
    case 'yellow':
    case 'green':
    case 'blue':
    case 'rose':
    case 'lavender':
      return value
    default:
      return 'yellow'
  }
}

function parseDragHighlightPrivacy(
  value: unknown,
  legacyLocalOnly: unknown
): PdfHighlightDragPrivacy {
  if (value === 'excluded' || value === 'local_only' || value === 'syncable') {
    return value
  }
  return legacyLocalOnly === true ? 'local_only' : 'syncable'
}

export function readPdfHighlightDragData(
  dataTransfer: DataTransfer
): PdfHighlightDragPayload | null {
  const raw = dataTransfer.getData(MEMRY_PDF_HIGHLIGHT_DRAG_MIME)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return null
    const {
      id,
      kind,
      color,
      sourceKind,
      sourceId,
      ownerNoteId,
      sourceFilename,
      page,
      quote,
      privacy,
      localOnly
    } = parsed
    if (
      typeof id !== 'string' ||
      (sourceKind !== 'file_note' && sourceKind !== 'attachment') ||
      typeof sourceId !== 'string' ||
      typeof sourceFilename !== 'string' ||
      typeof page !== 'number'
    ) {
      return null
    }
    return {
      id,
      kind: kind === 'area' ? 'area' : 'text',
      color: parseDragHighlightColor(color),
      sourceKind,
      sourceId,
      ownerNoteId: typeof ownerNoteId === 'string' ? ownerNoteId : null,
      sourceFilename,
      page,
      quote: typeof quote === 'string' ? quote : null,
      privacy: parseDragHighlightPrivacy(privacy, localOnly)
    }
  } catch {
    return null
  }
}

export function setTabDragData(dataTransfer: DataTransfer, tab: OpenTargetTab): void {
  dataTransfer.setData(MEMRY_TAB_DRAG_MIME, JSON.stringify(tab))
}

/** Reads the payload on `drop`. Returns null for anything that is not tab data. */
export function readTabDragData(dataTransfer: DataTransfer): OpenTargetTab | null {
  const raw = dataTransfer.getData(MEMRY_TAB_DRAG_MIME)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const { type, title, path } = parsed as Partial<OpenTargetTab>
    if (typeof type !== 'string' || typeof title !== 'string' || typeof path !== 'string') {
      return null
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- type, title and path were checked as strings above; the rest of the drag payload is tab data written by this app
    return parsed as OpenTargetTab
  } catch {
    return null
  }
}
