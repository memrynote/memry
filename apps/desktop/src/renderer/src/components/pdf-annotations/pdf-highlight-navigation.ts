/**
 * Navigation, back-to-cursor origin store, embedded-PDF jump bus, and note
 * citation insertion/conversion helpers for `memry://pdf-highlight/<id>`
 * (Paper C2, C3, C5, G1, E1, #1726, #8042).
 *
 * One owner for every jump to a PDF highlight (from wiki-links, linked blocks,
 * markdown links, `Cmd+K` global search, or OS deep links) and returning to the
 * originating note + cursor position.
 */

import { useCallback, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { TextSelection } from '@tiptap/pm/state'
import {
  parsePdfHighlightUri,
  type PdfHighlightSourceKind
} from '@memry/contracts/pdf-highlights-api'
import { useT } from '@memry/i18n/renderer'
import { useTabsOptional } from '@/contexts/tabs'
import type { OpenTabOptions, Tab } from '@/contexts/tabs/types'
import { getSiblingGroupId } from '@/components/split-view/layout-helpers'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import type { StampedTabValue } from '@/hooks/use-tab-entity-view-state'
import { createLogger } from '@/lib/logger'
import { FILE_VIEW_STATE_KEYS } from '@/pages/file-view-state'
import { notesService } from '@/services/notes-service'
import { pdfHighlightsService, type PdfHighlight } from '@/services/pdf-highlights-service'
import { getActiveNoteEditor } from '@/components/note/content-area/hooks/active-note-editor-registry'
import { createWikiLinkInlineContent } from '@/components/note/content-area/wiki-link'
import type { WikiLinkOpenTarget } from '@/components/note/content-area/types'
import {
  createPdfHighlightBlockContent,
  formatPdfHighlightBlockMarkdown,
  formatPdfHighlightShortCitation
} from './pdf-highlight-block-codec'

const log = createLogger('PdfHighlightNav')

// ---------------------------------------------------------------------------
// Back-to-origin store (C3 note cursor + G3 canvas viewport & selection)
// ---------------------------------------------------------------------------

export interface NoteCursorSnapshot {
  readonly blockId: string | null
  readonly selectionFrom: number | null
  readonly selectionTo: number | null
  readonly scrollTop: number | null
}

export interface CanvasReturnSnapshot {
  readonly scrollX: number
  readonly scrollY: number
  readonly zoom: number
  readonly selectedElementIds: readonly string[]
}

export interface PdfHighlightNoteBackOrigin extends NoteCursorSnapshot {
  readonly kind: 'note'
  readonly noteId: string
  readonly noteTitle: string
  readonly targetSourceKind: PdfHighlightSourceKind
  readonly targetSourceId: string
  readonly highlightId: string
  readonly createdAt: number
}

export interface PdfHighlightCanvasBackOrigin extends CanvasReturnSnapshot {
  readonly kind: 'canvas'
  readonly canvasId: string
  readonly canvasTitle: string
  readonly targetSourceKind: PdfHighlightSourceKind
  readonly targetSourceId: string
  readonly highlightId: string
  readonly createdAt: number
}

export type PdfHighlightBackOrigin = PdfHighlightNoteBackOrigin | PdfHighlightCanvasBackOrigin

let currentBackOrigin: PdfHighlightBackOrigin | null = null
const backOriginListeners = new Set<() => void>()

function emitBackOrigin(): void {
  for (const listener of backOriginListeners) listener()
}

export function recordPdfHighlightBackOrigin(origin: PdfHighlightBackOrigin): void {
  currentBackOrigin = origin
  emitBackOrigin()
}

export function getPdfHighlightBackOrigin(): PdfHighlightBackOrigin | null {
  return currentBackOrigin
}

export function clearPdfHighlightBackOrigin(): void {
  if (!currentBackOrigin) return
  currentBackOrigin = null
  emitBackOrigin()
}

export function consumePdfHighlightBackOrigin(): PdfHighlightBackOrigin | null {
  const origin = currentBackOrigin
  if (origin) {
    currentBackOrigin = null
    emitBackOrigin()
  }
  return origin
}

export function usePdfHighlightBackOrigin(): PdfHighlightBackOrigin | null {
  return useSyncExternalStore(
    (listener) => {
      backOriginListeners.add(listener)
      return () => backOriginListeners.delete(listener)
    },
    () => currentBackOrigin
  )
}

// ---------------------------------------------------------------------------
// Pending note cursor restore (C3)
// ---------------------------------------------------------------------------

const pendingCursorRestores = new Map<string, NoteCursorSnapshot>()
const cursorRestoreListeners = new Set<(noteId: string) => void>()

export function savePendingNoteCursorRestore(noteId: string, snapshot: NoteCursorSnapshot): void {
  pendingCursorRestores.set(noteId, snapshot)
  for (const listener of cursorRestoreListeners) listener(noteId)
}

export function consumePendingNoteCursorRestore(noteId: string): NoteCursorSnapshot | null {
  const snapshot = pendingCursorRestores.get(noteId) ?? null
  if (snapshot) pendingCursorRestores.delete(noteId)
  return snapshot
}

export function subscribePendingNoteCursorRestore(listener: (noteId: string) => void): () => void {
  cursorRestoreListeners.add(listener)
  return () => cursorRestoreListeners.delete(listener)
}

// ---------------------------------------------------------------------------
// Pending canvas restore / reveal channel (G3, D4)
// ---------------------------------------------------------------------------

export type PendingCanvasRestore =
  | { readonly kind: 'viewport'; readonly snapshot: CanvasReturnSnapshot }
  | { readonly kind: 'reveal_highlight'; readonly highlightId: string }

const pendingCanvasRestores = new Map<string, PendingCanvasRestore>()
const canvasRestoreListeners = new Set<(canvasId: string) => void>()

export function savePendingCanvasRestore(canvasId: string, snapshot: CanvasReturnSnapshot): void {
  pendingCanvasRestores.set(canvasId, { kind: 'viewport', snapshot })
  for (const listener of canvasRestoreListeners) listener(canvasId)
}

export function savePendingCanvasHighlightReveal(canvasId: string, highlightId: string): void {
  pendingCanvasRestores.set(canvasId, { kind: 'reveal_highlight', highlightId })
  for (const listener of canvasRestoreListeners) listener(canvasId)
}

export function peekPendingCanvasRestore(canvasId: string): PendingCanvasRestore | null {
  return pendingCanvasRestores.get(canvasId) ?? null
}

export function consumePendingCanvasRestore(canvasId: string): PendingCanvasRestore | null {
  const entry = pendingCanvasRestores.get(canvasId) ?? null
  if (entry) pendingCanvasRestores.delete(canvasId)
  return entry
}

export function subscribePendingCanvasRestore(listener: (canvasId: string) => void): () => void {
  canvasRestoreListeners.add(listener)
  return () => canvasRestoreListeners.delete(listener)
}

/** Captures the active cursor & scroll state of the note editor currently mounted for `noteId`. */
export function captureNoteCursorSnapshot(noteId: string): NoteCursorSnapshot {
  const editor = getActiveNoteEditor(noteId)
  let blockId: string | null = null
  let selectionFrom: number | null = null
  let selectionTo: number | null = null
  let scrollTop: number | null = null

  try {
    const cursor = editor?.getTextCursorPosition?.()
    if (typeof cursor?.block?.id === 'string') {
      blockId = cursor.block.id
    }
    const pmState = editor?._tiptapEditor?.state
    if (pmState?.selection) {
      selectionFrom = pmState.selection.from
      selectionTo = pmState.selection.to
    }
    const domEl: unknown = editor?.domElement
    const scroller =
      domEl instanceof HTMLElement
        ? domEl.closest('[data-note-scroll-container], .overflow-y-auto')
        : null
    if (scroller instanceof HTMLElement) {
      scrollTop = scroller.scrollTop
    }
  } catch {
    // Best-effort capture; missing cursor still returns to the note tab.
  }

  return { blockId, selectionFrom, selectionTo, scrollTop }
}

/** Applies a saved cursor snapshot back onto a mounted note editor. */
export function restoreNoteCursorSnapshot(
  // oxlint-disable-next-line typescript/no-explicit-any -- BlockNote editor generics are opaque across callers
  editor: any,
  snapshot: NoteCursorSnapshot
): boolean {
  if (!editor) return false
  try {
    const view = editor._tiptapEditor?.view
    if (
      view &&
      typeof snapshot.selectionFrom === 'number' &&
      typeof snapshot.selectionTo === 'number'
    ) {
      const maxPos = view.state.doc.content.size
      const from = Math.max(0, Math.min(snapshot.selectionFrom, maxPos))
      const to = Math.max(0, Math.min(snapshot.selectionTo, maxPos))
      const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to))
      view.dispatch(tr.scrollIntoView())
      view.focus()
    } else if (snapshot.blockId && typeof editor.setTextCursorPosition === 'function') {
      editor.focus?.()
      editor.setTextCursorPosition(snapshot.blockId, 'end')
    } else {
      editor.focus?.()
    }

    if (typeof snapshot.scrollTop === 'number') {
      const domEl: unknown = editor.domElement
      const scroller =
        domEl instanceof HTMLElement
          ? domEl.closest('[data-note-scroll-container], .overflow-y-auto')
          : null
      if (scroller instanceof HTMLElement) {
        scroller.scrollTop = snapshot.scrollTop
      }
    }
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Pending embedded PDF jump bus (C3 for attachment PDFs)
// ---------------------------------------------------------------------------

export interface PdfHighlightJumpRequest {
  readonly highlightId: string
  readonly page: number
  readonly sourceKind: PdfHighlightSourceKind
  readonly sourceId: string
  readonly ownerNoteId: string | null
  readonly token: number
}

let pendingEmbeddedJump: PdfHighlightJumpRequest | null = null
const embeddedJumpListeners = new Set<(req: PdfHighlightJumpRequest) => void>()

export function requestEmbeddedPdfJump(request: PdfHighlightJumpRequest): void {
  pendingEmbeddedJump = request
  for (const listener of embeddedJumpListeners) listener(request)
}

export function subscribeEmbeddedPdfJump(
  listener: (req: PdfHighlightJumpRequest) => void
): () => void {
  embeddedJumpListeners.add(listener)
  return () => embeddedJumpListeners.delete(listener)
}

export function consumePendingEmbeddedJump(
  noteId: string | undefined,
  sourceId: string | undefined
): PdfHighlightJumpRequest | null {
  if (!pendingEmbeddedJump) return null
  const matchesNote =
    !pendingEmbeddedJump.ownerNoteId || (noteId && pendingEmbeddedJump.ownerNoteId === noteId)
  const matchesSource = !sourceId || pendingEmbeddedJump.sourceId === sourceId
  if (matchesNote && matchesSource) {
    const req = pendingEmbeddedJump
    pendingEmbeddedJump = null
    return req
  }
  return null
}

// ---------------------------------------------------------------------------
// Jump hook (C3)
// ---------------------------------------------------------------------------

export interface OpenPdfHighlightOptions {
  /** Originating note to enable single-click Back-to-cursor navigation (`C3`). */
  readonly fromNote?: { readonly noteId: string; readonly noteTitle: string } | null
  /** Originating canvas to enable single-click Back-to-canvas restoring zoom/scroll/selection (`G3`). */
  readonly fromCanvas?:
    | ({ readonly canvasId: string; readonly canvasTitle: string } & CanvasReturnSnapshot)
    | null
  /** Optional explicit tab placement (`newTab`, `backgroundTab`, `side`). */
  readonly open?: WikiLinkOpenTarget
  /** Optional fallback source when jumping from a deleted-highlight reference (`Open page N`). */
  readonly fallbackSource?: {
    readonly sourceKind: PdfHighlightSourceKind
    readonly sourceId: string
    readonly ownerNoteId?: string | null
    readonly page: number
    readonly filename?: string
  } | null
}

export type DispatchPdfTab = (
  tab: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt'>,
  open?: WikiLinkOpenTarget
) => void

/**
 * Imperative core of `useOpenPdfHighlight.openPdfPage`, usable by surfaces
 * (like `CanvasEditor` / `CanvasCardLayer`) that already own `openTab` and must
 * not subscribe to general-settings IPC on mount.
 */
export async function openPdfPageWithTab(
  source: {
    sourceKind: PdfHighlightSourceKind
    sourceId: string
    ownerNoteId?: string | null
    page: number
    filename?: string
    highlightId?: string
  },
  dispatchTab: DispatchPdfTab,
  t: (key: string) => string,
  options?: Pick<OpenPdfHighlightOptions, 'fromNote' | 'fromCanvas' | 'open'>
): Promise<boolean> {
  const now = Date.now()

  if (options?.fromCanvas) {
    recordPdfHighlightBackOrigin({
      kind: 'canvas',
      canvasId: options.fromCanvas.canvasId,
      canvasTitle: options.fromCanvas.canvasTitle,
      scrollX: options.fromCanvas.scrollX,
      scrollY: options.fromCanvas.scrollY,
      zoom: options.fromCanvas.zoom,
      selectedElementIds: [...options.fromCanvas.selectedElementIds],
      targetSourceKind: source.sourceKind,
      targetSourceId: source.sourceId,
      highlightId: source.highlightId ?? '',
      createdAt: now
    })
  } else if (options?.fromNote) {
    const cursor = captureNoteCursorSnapshot(options.fromNote.noteId)
    recordPdfHighlightBackOrigin({
      kind: 'note',
      noteId: options.fromNote.noteId,
      noteTitle: options.fromNote.noteTitle,
      targetSourceKind: source.sourceKind,
      targetSourceId: source.sourceId,
      highlightId: source.highlightId ?? '',
      createdAt: now,
      ...cursor
    })
  }

  if (source.sourceKind === 'file_note') {
    const file = await notesService.getFile(source.sourceId).catch(() => null)
    if (!file) {
      toast.error(t('pdfAnnotations.broken.pdfNotFoundTitle'))
      return false
    }
    const stamp = <T>(value: T): StampedTabValue<T> => ({
      entityId: source.sourceId,
      value
    })
    dispatchTab(
      {
        type: 'file',
        title: file.title || source.filename || 'PDF',
        icon: 'file-pdf',
        path: `/file/${source.sourceId}`,
        entityId: source.sourceId,
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          [FILE_VIEW_STATE_KEYS.pdfPage]: stamp(source.page),
          ...(source.highlightId
            ? {
                [FILE_VIEW_STATE_KEYS.pdfFocusHighlightId]: stamp(source.highlightId),
                [FILE_VIEW_STATE_KEYS.pdfFocusToken]: stamp(now)
              }
            : {})
        }
      },
      options?.open
    )
    return true
  }

  const ownerNoteId = source.ownerNoteId
  if (!ownerNoteId) {
    toast.error(t('pdfAnnotations.broken.pdfNotFoundTitle'))
    return false
  }
  const ownerNote = await notesService.get(ownerNoteId).catch(() => null)
  if (!ownerNote) {
    toast.error(t('pdfAnnotations.broken.pdfNotFoundTitle'))
    return false
  }
  requestEmbeddedPdfJump({
    highlightId: source.highlightId ?? '',
    page: source.page,
    sourceKind: source.sourceKind,
    sourceId: source.sourceId,
    ownerNoteId,
    token: now
  })
  dispatchTab(
    {
      type: 'note',
      title: ownerNote.title || 'Note',
      icon: 'file-text',
      path: `/notes/${ownerNoteId}`,
      entityId: ownerNoteId,
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    },
    options?.open
  )
  return true
}

/**
 * Resolves `memry://pdf-highlight/<id>` (or raw highlight id), records any
 * back-origin (`fromNote` / `fromCanvas`), and opens the PDF at the exact page.
 */
export async function openPdfHighlightWithTab(
  idOrUri: string,
  dispatchTab: DispatchPdfTab,
  t: (key: string) => string,
  options?: OpenPdfHighlightOptions
): Promise<boolean> {
  const highlightId = parsePdfHighlightUri(idOrUri) ?? idOrUri.trim()
  if (!highlightId) return false

  try {
    const ref = await pdfHighlightsService.resolveReference(highlightId)
    if (ref.status === 'excluded') {
      toast.error(t('pdfAnnotations.privacy.sourceExcludedTitle'))
      return false
    }
    if (ref.status === 'deleted') {
      if (options?.fallbackSource) {
        return await openPdfPageWithTab(
          { ...options.fallbackSource, page: ref.page },
          dispatchTab,
          t,
          { fromNote: options.fromNote, fromCanvas: options.fromCanvas, open: options.open }
        )
      }
      toast.error(t('pdfAnnotations.broken.highlightDeletedTitle'))
      return false
    }
    if (ref.status === 'notFound') {
      toast.error(t('pdfAnnotations.broken.highlightNotFound'))
      return false
    }

    const { highlight } = ref
    return await openPdfPageWithTab(
      {
        sourceKind: highlight.sourceKind,
        sourceId: highlight.sourceId,
        ownerNoteId: highlight.ownerNoteId,
        page: highlight.page,
        filename: highlight.sourceFilename,
        highlightId: highlight.id
      },
      dispatchTab,
      t,
      { fromNote: options?.fromNote, fromCanvas: options?.fromCanvas, open: options?.open }
    )
  } catch (error) {
    log.error('Failed to jump to PDF highlight', highlightId, error)
    toast.error(t('pdfAnnotations.broken.highlightNotFound'))
    return false
  }
}

export function useOpenPdfHighlight(): {
  openPdfHighlight: (idOrUri: string, options?: OpenPdfHighlightOptions) => Promise<boolean>
  openPdfPage: (
    source: {
      sourceKind: PdfHighlightSourceKind
      sourceId: string
      ownerNoteId?: string | null
      page: number
      filename?: string
    },
    options?: Pick<OpenPdfHighlightOptions, 'fromNote' | 'fromCanvas' | 'open'>
  ) => Promise<boolean>
  returnToBackOrigin: () => void
} {
  const { t } = useT('notes')
  const tabs = useTabsOptional()
  const { settings } = useGeneralSettings()
  const reusePreferred = !settings.openPagesInNewTab

  const dispatchTab = useCallback(
    (tab: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt'>, open?: WikiLinkOpenTarget) => {
      if (!tabs) return
      const openTab: (
        t: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt'>,
        opts?: OpenTabOptions
      ) => void = tabs.openTab
      if (open === 'side') {
        const current = tabs.state
        const sibling = current ? getSiblingGroupId(current.layout, current.activeGroupId) : null
        if (sibling) {
          openTab(tab, { groupId: sibling, forceNew: true })
        } else if (tabs.splitView && current) {
          const nextGroupId = tabs.splitView('horizontal', current.activeGroupId)
          if (nextGroupId) {
            openTab(tab, { groupId: nextGroupId, forceNew: true })
          } else {
            openTab(tab, { forceNew: true })
          }
        } else {
          openTab(tab, { forceNew: true })
        }
      } else if (open) {
        openTab(tab, { forceNew: true, background: open === 'backgroundTab' })
      } else if (reusePreferred) {
        openTab(tab, { reuseActiveTab: true })
      } else {
        openTab(tab)
      }
    },
    [tabs, reusePreferred]
  )

  const openPdfPage = useCallback(
    (
      source: {
        sourceKind: PdfHighlightSourceKind
        sourceId: string
        ownerNoteId?: string | null
        page: number
        filename?: string
        highlightId?: string
      },
      options?: Pick<OpenPdfHighlightOptions, 'fromNote' | 'fromCanvas' | 'open'>
    ): Promise<boolean> => openPdfPageWithTab(source, dispatchTab, t, options),
    [dispatchTab, t]
  )

  const openPdfHighlight = useCallback(
    (idOrUri: string, options?: OpenPdfHighlightOptions): Promise<boolean> =>
      openPdfHighlightWithTab(idOrUri, dispatchTab, t, options),
    [dispatchTab, t]
  )

  const returnToBackOrigin = useCallback(() => {
    const origin = consumePdfHighlightBackOrigin()
    if (!origin) return
    if (origin.kind === 'canvas') {
      savePendingCanvasRestore(origin.canvasId, {
        scrollX: origin.scrollX,
        scrollY: origin.scrollY,
        zoom: origin.zoom,
        selectedElementIds: origin.selectedElementIds
      })
      tabs?.openTab({
        type: 'canvas',
        title: origin.canvasTitle || 'Canvas',
        icon: 'pen-tool',
        path: `/canvas/${origin.canvasId}`,
        entityId: origin.canvasId,
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
      return
    }
    savePendingNoteCursorRestore(origin.noteId, {
      blockId: origin.blockId,
      selectionFrom: origin.selectionFrom,
      selectionTo: origin.selectionTo,
      scrollTop: origin.scrollTop
    })
    tabs?.openTab({
      type: 'note',
      title: origin.noteTitle,
      icon: 'file-text',
      path: `/notes/${origin.noteId}`,
      entityId: origin.noteId,
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
  }, [tabs])

  return { openPdfHighlight, openPdfPage, returnToBackOrigin }
}

// ---------------------------------------------------------------------------
// Insert citation or linked block into any target note (G1, C5)
// ---------------------------------------------------------------------------

export type PdfCitationInsertMode = 'block' | 'citation'

export interface InsertPdfHighlightIntoNoteInput {
  readonly highlight: PdfHighlight
  readonly targetNoteId: string
  readonly mode: PdfCitationInsertMode
  readonly includeComment: boolean
  readonly sourceNoteId?: string | null
}

/**
 * Inserts a linked highlight quote block (`A6`) or short inline citation (`C2`)
 * into `targetNoteId`.
 *
 * When `targetNoteId` has a live mounted editor, inserts directly into that
 * editor so changes appear immediately and integrate with undo. Otherwise
 * appends through `notesService.appendBlocks` (or `notesService.update` when
 * appending into the same note or from a non-note source).
 */
export async function insertPdfHighlightIntoNote({
  highlight,
  targetNoteId,
  mode,
  includeComment,
  sourceNoteId
}: InsertPdfHighlightIntoNoteInput): Promise<void> {
  const liveEditor = getActiveNoteEditor(targetNoteId)
  if (liveEditor && Array.isArray(liveEditor.document)) {
    const blocks = liveEditor.document
    const lastBlock = blocks[blocks.length - 1]
    const blockToInsert =
      mode === 'block'
        ? createPdfHighlightBlockContent(highlight, { includeComment })
        : {
            type: 'paragraph' as const,
            content: [
              createWikiLinkInlineContent(
                formatPdfHighlightShortCitation(highlight).target,
                formatPdfHighlightShortCitation(highlight).alias
              )
            ]
          }
    if (lastBlock) {
      liveEditor.insertBlocks([blockToInsert], lastBlock, 'after')
    } else {
      liveEditor.replaceBlocks(blocks, [blockToInsert])
    }
    return
  }

  const markdown =
    mode === 'block'
      ? formatPdfHighlightBlockMarkdown(highlight, { includeComment })
      : formatPdfHighlightShortCitation(highlight).markdown

  const appendSourceId =
    sourceNoteId && sourceNoteId !== targetNoteId
      ? sourceNoteId
      : highlight.sourceKind === 'file_note' && highlight.sourceId !== targetNoteId
        ? highlight.sourceId
        : highlight.ownerNoteId && highlight.ownerNoteId !== targetNoteId
          ? highlight.ownerNoteId
          : null

  if (appendSourceId) {
    const result = await notesService.appendBlocks({
      sourceNoteId: appendSourceId,
      targetNoteId,
      markdown
    })
    if (result.success) return
    throw new Error(result.error || 'Failed to append highlight to note')
  }

  // Fallback when source and target are the same note and no editor is mounted.
  const existing = await notesService.get(targetNoteId)
  if (!existing) throw new Error('Target note not found')
  const trimmed = existing.content.trimEnd()
  const nextContent = trimmed ? `${trimmed}\n\n${markdown}` : markdown
  const updated = await notesService.update({ id: targetNoteId, content: nextContent })
  if (!updated.success) {
    throw new Error(updated.error || 'Failed to update target note')
  }
}
