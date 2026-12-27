import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PdfAnchorMatchResult } from '@memry/contracts/pdf-highlight-anchor'
import { MEMRY_PDF_HIGHLIGHT_DRAG_MIME } from '@/lib/drag-mime'
import type {
  PdfHighlight,
  PdfHighlightChangedEvent,
  PdfHighlightReference,
  PdfHighlightUsageView
} from '@/services/pdf-highlights-service'
import { useEditorFileUpload } from '@/components/note/content-area/hooks/use-editor-file-upload'
import { PdfHighlightBlockRenderer } from '@/components/note/content-area/pdf-highlight-block'
import { PdfHighlightEditorContext } from '@/components/note/content-area/pdf-highlight-editor-context'
import { PdfHighlightHoverCard } from '@/components/note/content-area/pdf-highlight-hover-card'
import { PdfAddToNoteDialog } from './pdf-add-to-note-dialog'
import { PdfHighlightCard } from './pdf-highlight-card'
import {
  formatPdfHighlightShortCitation,
  parsePdfHighlightBlock,
  PDF_HIGHLIGHT_BLOCK_LANGUAGE,
  serializePdfHighlightBlock
} from './pdf-highlight-block-codec'
import {
  clearPdfHighlightBackOrigin,
  consumePdfHighlightBackOrigin,
  consumePendingNoteCursorRestore,
  getPdfHighlightBackOrigin,
  recordPdfHighlightBackOrigin,
  savePendingNoteCursorRestore
} from './pdf-highlight-navigation'
import {
  PdfEnableSyncDialog,
  PdfHighlightDeleteDialog,
  PdfKeepLocalDialog
} from './pdf-privacy-dialogs'
import { PdfAnchorRecoveryDialog } from './pdf-recovery-dialogs'
import { PdfUsedInSection } from './pdf-used-in-section'

const mocks = vi.hoisted(() => ({
  openTab: vi.fn(),
  openSettings: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  resolveReference: vi.fn<(id: string) => Promise<PdfHighlightReference>>(),
  usedIn: vi.fn<(id: string) => Promise<PdfHighlightUsageView>>(),
  relocate: vi.fn(),
  resolveSource: vi.fn(),
  syncEnableScope: vi.fn(),
  notesList: vi.fn(),
  notesGet: vi.fn(),
  notesGetFile: vi.fn(),
  notesResolveAttachment: vi.fn(),
  notesAppendBlocks: vi.fn(),
  notesUpdate: vi.fn(),
  changedListeners: [] as Array<(event: PdfHighlightChangedEvent) => void>
}))

vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: () => null,
  Page: () => null
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key
  })
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    warning: mocks.toastWarning
  })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    openTab: mocks.openTab,
    state: { tabGroups: {}, activeGroupId: 'main', layout: { type: 'leaf', tabGroupId: 'main' } }
  }),
  useTabsOptional: () => ({
    openTab: mocks.openTab,
    state: { tabGroups: {}, activeGroupId: 'main', layout: { type: 'leaf', tabGroupId: 'main' } }
  }),
  useTabActionsOptional: () => ({
    openTab: mocks.openTab
  })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ open: mocks.openSettings }),
  useSettingsModalOptional: () => ({ open: mocks.openSettings })
}))

vi.mock('@/services/pdf-highlights-service', () => ({
  pdfHighlightsService: {
    resolveReference: (...args: unknown[]) => mocks.resolveReference(args[0] as string),
    usedIn: (...args: unknown[]) => mocks.usedIn(args[0] as string),
    relocate: (...args: unknown[]) => mocks.relocate(...args),
    resolveSource: (...args: unknown[]) => mocks.resolveSource(...args),
    syncEnableScope: (...args: unknown[]) => mocks.syncEnableScope(...args)
  },
  onPdfHighlightChanged: (cb: (event: PdfHighlightChangedEvent) => void) => {
    mocks.changedListeners.push(cb)
    return () => {
      const idx = mocks.changedListeners.indexOf(cb)
      if (idx >= 0) mocks.changedListeners.splice(idx, 1)
    }
  }
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    list: (...args: unknown[]) => mocks.notesList(...args),
    get: (...args: unknown[]) => mocks.notesGet(...args),
    getFile: (...args: unknown[]) => mocks.notesGetFile(...args),
    resolveAttachment: (...args: unknown[]) => mocks.notesResolveAttachment(...args),
    appendBlocks: (...args: unknown[]) => mocks.notesAppendBlocks(...args),
    update: (...args: unknown[]) => mocks.notesUpdate(...args)
  },
  onNoteLinksChanged: () => () => {}
}))

vi.mock('@/services/canvas-service', () => ({
  onCanvasUpdated: () => () => {}
}))

function makeHighlight(overrides: Partial<PdfHighlight> = {}): PdfHighlight {
  return {
    id: 'hl-alpha',
    kind: 'text',
    color: 'yellow',
    sourceKind: 'file_note',
    sourceId: 'pdf-1',
    ownerNoteId: null,
    sourceHash: 'hash-1',
    sourceFilename: 'Architecture Spec.pdf',
    page: 7,
    rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.04 }],
    quote: 'Every highlight stays linked to its passage.',
    prefix: 'Before ',
    suffix: ' After',
    comment: 'Private reading margin note',
    commentUpdatedAt: 1748772000000,
    deletedAt: null,
    anchorState: 'anchored',
    createdAt: 1748772000000,
    modifiedAt: 1748772000000,
    ...overrides
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.changedListeners.length = 0
  clearPdfHighlightBackOrigin()
  mocks.notesGetFile.mockResolvedValue({ id: 'pdf-1', title: 'Architecture Spec.pdf' })
  mocks.notesGet.mockResolvedValue({ id: 'note-1', title: 'Synthesis', content: '# Synthesis' })
  mocks.notesAppendBlocks.mockResolvedValue({ success: true })
  mocks.notesUpdate.mockResolvedValue({ success: true })
})

describe('PDF highlight block codec & short citation contract (#8042)', () => {
  it('round-trips linked block payload and formats canonical memry://pdf-highlight/<id> short citations', () => {
    const serialized = serializePdfHighlightBlock({
      v: 1,
      uri: 'memry://pdf-highlight/hl-alpha',
      includeComment: true,
      fallbackFilename: 'Architecture Spec.pdf',
      fallbackPage: 7,
      fallbackSourceKind: 'file_note',
      fallbackSourceId: 'pdf-1'
    })

    expect(serialized).toContain('memry://pdf-highlight/hl-alpha')
    expect(parsePdfHighlightBlock(serialized)).toEqual({
      v: 1,
      uri: 'memry://pdf-highlight/hl-alpha',
      includeComment: true,
      fallbackFilename: 'Architecture Spec.pdf',
      fallbackPage: 7,
      fallbackSourceKind: 'file_note',
      fallbackSourceId: 'pdf-1'
    })

    expect(
      formatPdfHighlightShortCitation({
        id: 'hl-alpha',
        page: 7,
        sourceFilename: 'Architecture Spec.pdf'
      })
    ).toEqual({
      target: 'memry://pdf-highlight/hl-alpha',
      alias: 'Architecture Spec · p. 7',
      markdown: '[[memry://pdf-highlight/hl-alpha|Architecture Spec · p. 7]]'
    })
  })
})

const TEST_EDITOR_CONTEXT = {
  noteId: 'note-1',
  noteTitle: 'Synthesis',
  noteLocalOnly: false,
  editable: true
} as const

describe('Linked PDF highlight block (A6, C2, E1, H2, H4, H6)', () => {
  function renderBlock(
    includeComment = false,
    editorOverrides: {
      updateBlock?: ReturnType<typeof vi.fn<(block: unknown, update: unknown) => void>>
      removeBlocks?: ReturnType<typeof vi.fn<(blocks: unknown[]) => void>>
    } = {}
  ) {
    const updateBlock =
      editorOverrides.updateBlock ?? vi.fn<(block: unknown, update: unknown) => void>()
    const removeBlocks = editorOverrides.removeBlocks ?? vi.fn<(blocks: unknown[]) => void>()
    const block = {
      id: 'blk-1',
      props: { language: PDF_HIGHLIGHT_BLOCK_LANGUAGE },
      content: [
        {
          type: 'text',
          text: serializePdfHighlightBlock({
            v: 1,
            uri: 'memry://pdf-highlight/hl-alpha',
            includeComment,
            fallbackFilename: 'Architecture Spec.pdf',
            fallbackPage: 7,
            fallbackSourceKind: 'file_note',
            fallbackSourceId: 'pdf-1'
          })
        }
      ]
    }
    const utils = render(
      <PdfHighlightEditorContext.Provider value={TEST_EDITOR_CONTEXT}>
        <PdfHighlightBlockRenderer
          block={block}
          editor={{ updateBlock, removeBlocks }}
          contentRef={vi.fn()}
        />
      </PdfHighlightEditorContext.Provider>
    )
    return { ...utils, updateBlock, removeBlocks }
  }

  it('renders live highlight, hides comment by default, live-updates on recolor (H2), converts to short citation (C2), and removes independently (E1)', async () => {
    const initial = makeHighlight({ color: 'yellow' })
    const recolored = makeHighlight({ color: 'blue' })
    mocks.resolveReference.mockResolvedValueOnce({
      status: 'active',
      privacy: 'syncable',
      highlight: initial
    })

    const { updateBlock, removeBlocks } = renderBlock(false)

    const card = await screen.findByTestId('pdf-block-active')
    expect(card).toHaveAttribute('data-highlight-color', 'yellow')
    expect(screen.getByText(initial.quote!)).toBeInTheDocument()
    // User comment is excluded by default (G1)
    expect(screen.queryByTestId('pdf-block-comment')).not.toBeInTheDocument()

    // Live recolor event updates the linked block without reload (H2)
    mocks.resolveReference.mockResolvedValueOnce({
      status: 'active',
      privacy: 'syncable',
      highlight: recolored
    })
    act(() => {
      mocks.changedListeners.forEach((cb) =>
        cb({
          reason: 'recolored',
          highlightId: initial.id,
          sourceKind: initial.sourceKind,
          sourceId: initial.sourceId
        })
      )
    })
    await waitFor(() => {
      expect(screen.getByTestId('pdf-block-active')).toHaveAttribute('data-highlight-color', 'blue')
    })

    // Convert to short inline citation (C2)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-block-to-citation-btn'))
    expect(updateBlock).toHaveBeenCalledWith(
      'blk-1',
      expect.objectContaining({
        type: 'paragraph',
        content: [
          expect.objectContaining({
            type: 'wikiLink',
            props: {
              target: 'memry://pdf-highlight/hl-alpha',
              alias: 'Architecture Spec · p. 7'
            }
          })
        ]
      })
    )

    // Independent removal deletes only the note reference, never the canonical highlight (E1)
    await user.click(screen.getByTestId('pdf-block-remove-btn'))
    expect(removeBlocks).toHaveBeenCalledWith(['blk-1'])
  })

  it('renders H4 State 1 (Missing PDF) when attachment resolves with exists: false or lacks ownerNoteId', async () => {
    const attachmentHighlight = makeHighlight({
      sourceKind: 'attachment',
      sourceId: 'attachments/note-src/missing.pdf',
      ownerNoteId: 'note-src',
      sourceFilename: 'missing.pdf'
    })
    mocks.resolveReference.mockResolvedValue({
      status: 'active',
      privacy: 'syncable',
      highlight: attachmentHighlight
    })
    // Real AttachmentLocation contract from notes_attachment_resolve when file is absent on disk.
    mocks.notesResolveAttachment.mockResolvedValue({
      absolutePath: '/vault/attachments/note-src/missing.pdf',
      storedFilename: 'missing.pdf',
      exists: false
    })

    const { unmount } = renderBlock(false)

    await screen.findByTestId('pdf-block-missing-pdf')
    expect(screen.getByTestId('pdf-block-locate-pdf-btn')).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-block-open-source-note-btn'))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'note-src' })
    )
    unmount()

    // Attachment highlight without an ownerNoteId also enters H4 State 1 instead of claiming active.
    mocks.resolveReference.mockResolvedValue({
      status: 'active',
      privacy: 'syncable',
      highlight: makeHighlight({
        sourceKind: 'attachment',
        sourceId: 'attachments/orphan/missing.pdf',
        ownerNoteId: null,
        sourceFilename: 'missing.pdf'
      })
    })
    renderBlock(false)
    await screen.findByTestId('pdf-block-missing-pdf')
  })

  it('renders H4 State 2 (Deleted highlight) without reconstructing deleted text', async () => {
    mocks.resolveReference.mockResolvedValue({
      status: 'deleted',
      page: 7
    })

    const { removeBlocks } = renderBlock(false)

    const deletedCard = await screen.findByTestId('pdf-block-deleted')
    expect(deletedCard.textContent).not.toContain('Every highlight stays linked')
    expect(screen.getByTestId('pdf-block-open-page-btn')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-block-remove-btn'))
    expect(removeBlocks).toHaveBeenCalledWith(['blk-1'])
  })

  it('renders H4 State 3 (Changed PDF / ambiguous) with Find passage and Keep unplaced', async () => {
    const ambiguous = makeHighlight({ anchorState: 'ambiguous' })
    mocks.resolveReference.mockResolvedValue({
      status: 'active',
      privacy: 'syncable',
      highlight: ambiguous
    })
    mocks.relocate.mockResolvedValue({ ...ambiguous, anchorState: 'unplaced' })

    renderBlock(false)

    await screen.findByTestId('pdf-block-anchor-recovery')
    expect(screen.getByTestId('pdf-block-find-passage-btn')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-block-keep-unplaced-btn'))
    expect(mocks.relocate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'hl-alpha', anchorState: 'unplaced', rects: [] })
    )
  })

  it('renders H6 State 2 (Excluded source) fully redacted with zero title, quote, or comment leak', async () => {
    mocks.resolveReference.mockResolvedValue({ status: 'excluded' })

    const { removeBlocks } = renderBlock(true)

    const excluded = await screen.findByTestId('pdf-block-excluded')
    expect(excluded.textContent).not.toContain('Architecture Spec')
    expect(excluded.textContent).not.toContain('Every highlight stays linked')
    expect(excluded.textContent).not.toContain('Private reading margin note')

    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-block-review-exclusions-btn'))
    expect(mocks.openSettings).toHaveBeenCalledWith('vault')

    await user.click(screen.getByTestId('pdf-block-remove-reference-btn'))
    expect(removeBlocks).toHaveBeenCalledWith(['blk-1'])
  })
})

describe('Short citation hover preview (C2, H6)', () => {
  it('previews active highlight and triggers one-click expand to quote block', async () => {
    const hl = makeHighlight()
    const onExpand = vi.fn()
    const onJump = vi.fn()
    render(
      <PdfHighlightHoverCard
        highlightId={hl.id}
        reference={{ status: 'active', privacy: 'syncable', highlight: hl }}
        position={{ top: 100, left: 100, placement: 'below' }}
        editable
        onMouseEnter={vi.fn()}
        onMouseLeave={vi.fn()}
        onJump={onJump}
        onExpandToBlock={onExpand}
      />
    )

    expect(screen.getByText(hl.quote!)).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-citation-hover-expand-btn'))
    expect(onExpand).toHaveBeenCalledWith(hl)
  })

  it('redacts excluded source in hover preview', () => {
    render(
      <PdfHighlightHoverCard
        highlightId="hl-secret"
        reference={{ status: 'excluded' }}
        position={{ top: 100, left: 100, placement: 'below' }}
        editable
        onMouseEnter={vi.fn()}
        onMouseLeave={vi.fn()}
        onJump={vi.fn()}
      />
    )
    const excluded = screen.getByTestId('pdf-citation-hover-excluded')
    expect(excluded).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-citation-hover-expand-btn')).not.toBeInTheDocument()
  })
})

describe('Add to note picker (G1, E6 privacy boundary)', () => {
  it('defaults to linked block with comment excluded, and filters synced notes for local-only sources until explicitly confirmed', async () => {
    mocks.notesList.mockResolvedValue({
      notes: [
        {
          id: 'n-local',
          title: 'Local Scratchpad',
          path: 'notes/Local Scratchpad.md',
          localOnly: true
        },
        {
          id: 'n-synced',
          title: 'Synced Synthesis',
          path: 'notes/Synced Synthesis.md',
          localOnly: false
        }
      ]
    })

    const hl = makeHighlight()
    const onClose = vi.fn()
    render(<PdfAddToNoteDialog highlight={hl} sourcePrivacy="local_only" onClose={onClose} />)

    // Synced notes are hidden by default for local-only sources (E6)
    await screen.findByText('Local Scratchpad')
    expect(screen.queryByText('Synced Synthesis')).not.toBeInTheDocument()

    const user = userEvent.setup()
    // Comment checkbox is OFF by default (G1)
    const commentToggle = screen.getByTestId('pdf-add-include-comment-checkbox')
    expect(commentToggle).toHaveAttribute('aria-checked', 'false')

    // Reveal synced notes and select a synced target -> requires explicit confirmation checkbox
    await user.click(screen.getByTestId('pdf-add-show-synced-btn'))
    const syncedBtn = await screen.findByText('Synced Synthesis')
    await user.click(syncedBtn)

    const confirmBtn = screen.getByTestId('pdf-add-to-note-submit')
    expect(confirmBtn).toBeDisabled()

    await user.click(screen.getByTestId('pdf-add-synced-confirm-checkbox'))
    expect(confirmBtn).toBeEnabled()

    // Switch to short citation mode and submit
    await user.click(screen.getByTestId('pdf-add-format-citation'))
    await user.click(confirmBtn)

    await waitFor(() => {
      expect(mocks.notesAppendBlocks).toHaveBeenCalledWith({
        sourceNoteId: 'pdf-1',
        targetNoteId: 'n-synced',
        markdown: expect.stringContaining(
          '[[memry://pdf-highlight/hl-alpha|Architecture Spec · p. 7]]'
        )
      })
    })
  })
})

describe('Deletion impact (E2), privacy controls (H6), Used in (C4), anchor recovery (E4/E5), and back-nav (C3)', () => {
  it('shows referencing notes and canvases in delete impact dialog before confirming (E2)', async () => {
    const onConfirm = vi.fn()
    render(
      <PdfHighlightDeleteDialog
        target={{
          highlight: makeHighlight(),
          usage: {
            notes: [{ noteId: 'n1', title: 'Reading Synthesis' }],
            canvases: [{ canvasId: 'c1', title: 'Research Map' }],
            totalCount: 2,
            redacted: false
          }
        }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    )

    const list = screen.getByTestId('pdf-delete-impact-list')
    expect(list.textContent).toContain('Reading Synthesis')
    expect(list.textContent).toContain('Research Map')

    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-delete-impact-confirm'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('shows previously-synced warning in Keep local dialog (H6 State 1) and scope summary in Sync this source dialog (H6 State 3)', async () => {
    mocks.syncEnableScope.mockResolvedValue({
      sourceKind: 'file_note',
      sourceId: 'pdf-1',
      sourceFilename: 'Architecture Spec.pdf',
      pdfSizeBytes: 2_097_152,
      highlightCount: 14,
      commentCount: 5,
      privacy: 'local_only'
    })

    const onKeepLocal = vi.fn()
    const onEnableSync = vi.fn()

    const { rerender } = render(
      <PdfKeepLocalDialog
        open
        sourceFilename="Architecture Spec.pdf"
        onConfirm={onKeepLocal}
        onCancel={vi.fn()}
      />
    )

    expect(screen.getByTestId('pdf-keep-local-synced-warning')).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pdf-keep-local-confirm'))
    expect(onKeepLocal).toHaveBeenCalledTimes(1)

    rerender(
      <PdfEnableSyncDialog
        open
        source={{ sourceKind: 'file_note', sourceId: 'pdf-1' }}
        sourceFilename="Architecture Spec.pdf"
        onConfirm={onEnableSync}
        onCancel={vi.fn()}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('pdf-sync-scope-highlights')).toHaveTextContent('14')
      expect(screen.getByTestId('pdf-sync-scope-comments')).toHaveTextContent('5')
    })
    await user.click(screen.getByTestId('pdf-enable-sync-confirm'))
    expect(onEnableSync).toHaveBeenCalledTimes(1)
  })

  it('lists referencing notes & canvases in Used in section (C4) and hides completely when redacted', async () => {
    mocks.usedIn.mockResolvedValueOnce({
      notes: [{ noteId: 'n1', title: 'Literature Review' }],
      canvases: [{ canvasId: 'c1', title: 'Concept Board' }],
      totalCount: 2,
      redacted: false
    })

    const { rerender } = render(<PdfUsedInSection highlightId="hl-alpha" variant="popover" />)

    const noteBtn = await screen.findByText('Literature Review')
    expect(screen.getByTestId('pdf-popover-used-in')).toBeInTheDocument()
    expect(screen.getByText('Concept Board')).toBeInTheDocument()
    fireEvent.click(noteBtn)
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'n1' })
    )

    mocks.usedIn.mockResolvedValueOnce({
      notes: [],
      canvases: [],
      totalCount: 0,
      redacted: true
    })
    rerender(<PdfUsedInSection highlightId="hl-secret" variant="popover" />)
    await waitFor(() => {
      expect(screen.queryByTestId('pdf-popover-used-in')).not.toBeInTheDocument()
    })
  })

  it('disables dragging on excluded PDF highlight cards and blocks excluded drops into notes (E6, H6)', () => {
    const hl = makeHighlight({ sourceFilename: 'Excluded Secrets.pdf', page: 4 })
    mocks.usedIn.mockResolvedValue({ notes: [], canvases: [], totalCount: 0, redacted: true })
    const cardBase = {
      highlight: hl,
      isSelected: false,
      pdfDocument: null,
      sourceKey: 'pdf-1',
      onJumpToPassage: vi.fn(),
      onAddToNote: vi.fn(),
      onRecolor: vi.fn(),
      onEditComment: vi.fn(),
      onCopyQuote: vi.fn(),
      onCopyLink: vi.fn(),
      onDelete: vi.fn()
    }

    const { rerender } = render(<PdfHighlightCard {...cardBase} sourcePrivacy="excluded" />)
    expect(screen.getByTestId('pdf-inspector-card')).toHaveAttribute('draggable', 'false')

    rerender(<PdfHighlightCard {...cardBase} sourcePrivacy="syncable" />)
    expect(screen.getByTestId('pdf-inspector-card')).toHaveAttribute('draggable', 'true')

    // Even if a drag payload with privacy: 'excluded' reaches the note drop handler, it is rejected
    // without calling editor.insertBlocks (no filename/page/sourceId leak into CRDT/markdown).
    const container = document.createElement('div')
    document.body.appendChild(container)
    const insertBlocks = vi.fn()
    const editor = {
      insertBlocks,
      getTextCursorPosition: () => ({ block: { id: 'blk-target' } })
    }
    const { unmount } = renderHook(() =>
      useEditorFileUpload({
        editor,
        noteId: 'note-synced',
        noteLocalOnly: false,
        editable: true,
        containerRef: { current: container },
        noteIdRef: { current: 'note-synced' },
        dropTarget: { blockId: 'blk-target', position: 'after' },
        onDragReset: vi.fn(),
        fetchNotePath: vi.fn(async () => 'notes/Synced.md')
      })
    )

    const excludedPayload = JSON.stringify({
      id: hl.id,
      kind: hl.kind,
      color: hl.color,
      sourceKind: hl.sourceKind,
      sourceId: hl.sourceId,
      ownerNoteId: hl.ownerNoteId,
      sourceFilename: hl.sourceFilename,
      page: hl.page,
      quote: hl.quote,
      privacy: 'excluded'
    })
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: {
        files: [],
        types: [MEMRY_PDF_HIGHLIGHT_DRAG_MIME],
        getData: (mime: string) => (mime === MEMRY_PDF_HIGHLIGHT_DRAG_MIME ? excludedPayload : '')
      }
    })
    act(() => {
      container.dispatchEvent(dropEvent)
    })

    expect(insertBlocks).not.toHaveBeenCalled()
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1)
    unmount()
    container.remove()
  })

  it('lets the user confirm an ambiguous anchor candidate or keep unplaced (E4/E5)', async () => {
    const hl = makeHighlight({ anchorState: 'ambiguous' })
    const matchResult: PdfAnchorMatchResult = {
      state: 'ambiguous',
      matchedPage: null,
      best: null,
      candidates: [
        {
          page: 8,
          charStart: 10,
          charEnd: 54,
          rects: [{ x: 0.1, y: 0.3, width: 0.5, height: 0.04 }],
          excerpt: 'Section 2 Every highlight stays linked to its passage. in revision 2',
          score: 910
        },
        {
          page: 12,
          charStart: 20,
          charEnd: 64,
          rects: [{ x: 0.1, y: 0.6, width: 0.5, height: 0.04 }],
          excerpt: 'Appendix Every highlight stays linked to its passage. summary',
          score: 890
        }
      ]
    }
    mocks.relocate.mockResolvedValue({ ...hl, page: 8, anchorState: 'anchored' })

    const onRelocated = vi.fn()
    render(
      <PdfAnchorRecoveryDialog
        highlight={hl}
        matchResult={matchResult}
        currentSourceHash="hash-v2"
        onRelocated={onRelocated}
        onClose={vi.fn()}
      />
    )

    const options = screen.getAllByTestId('pdf-recovery-candidate')
    expect(options).toHaveLength(2)

    const confirmButtons = screen.getAllByTestId('pdf-recovery-confirm-candidate')
    const user = userEvent.setup()
    await user.click(confirmButtons[0])

    await waitFor(() => {
      expect(mocks.relocate).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'hl-alpha',
          sourceHash: 'hash-v2',
          page: 8,
          anchorState: 'anchored'
        })
      )
    })
    expect(onRelocated).toHaveBeenCalledTimes(1)
  })

  it('stores and consumes back-to-note origin and cursor restore snapshot (C3)', () => {
    recordPdfHighlightBackOrigin({
      kind: 'note',
      noteId: 'note-42',
      noteTitle: 'Field Notes',
      targetSourceKind: 'file_note',
      targetSourceId: 'pdf-1',
      highlightId: 'hl-alpha',
      createdAt: Date.now(),
      blockId: 'blk-9',
      selectionFrom: 14,
      selectionTo: 14,
      scrollTop: 320
    })

    const stored = getPdfHighlightBackOrigin()
    expect(stored).toMatchObject({ kind: 'note', noteId: 'note-42' })
    const origin = consumePdfHighlightBackOrigin()
    expect(origin?.kind === 'note' ? origin.scrollTop : null).toBe(320)
    expect(getPdfHighlightBackOrigin()).toBeNull()

    savePendingNoteCursorRestore('note-42', {
      blockId: 'blk-9',
      selectionFrom: 14,
      selectionTo: 14,
      scrollTop: 320
    })
    expect(consumePendingNoteCursorRestore('note-42')).toEqual({
      blockId: 'blk-9',
      selectionFrom: 14,
      selectionTo: 14,
      scrollTop: 320
    })
    expect(consumePendingNoteCursorRestore('note-42')).toBeNull()
  })
})
