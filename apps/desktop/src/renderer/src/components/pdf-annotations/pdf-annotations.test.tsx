import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PdfHighlight,
  PdfHighlightResolvedSourceView
} from '@/services/pdf-highlights-service'
import { PdfAnnotatedPage } from './pdf-annotated-page'
import { PdfAnnotationPortals } from './pdf-annotation-portals'
import { useDarkTheme } from './use-dark-theme'
import { usePdfAnnotations, type PdfAnnotationSourceInput } from './use-pdf-annotations'

const mocks = vi.hoisted(() => ({
  resolveSource: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  recolor: vi.fn(),
  setComment: vi.fn(),
  softDelete: vi.fn(),
  undoDelete: vi.fn(),
  toast: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key
  })
}))

vi.mock('sonner', () => ({
  toast: Object.assign(mocks.toast, {
    success: mocks.toastSuccess,
    error: mocks.toastError
  })
}))

vi.mock('@/services/pdf-highlights-service', () => ({
  pdfHighlightsService: {
    resolveSource: mocks.resolveSource,
    list: mocks.list,
    create: mocks.create,
    recolor: mocks.recolor,
    setComment: mocks.setComment,
    softDelete: mocks.softDelete,
    undoDelete: mocks.undoDelete,
    usedIn: vi.fn().mockResolvedValue({
      highlightId: 'hl-1',
      notes: [],
      canvases: [],
      totalCount: 0,
      redacted: false
    })
  },
  onPdfHighlightChanged: () => () => {}
}))

vi.mock('react-pdf', () => ({
  Page: ({ pageNumber }: { pageNumber: number }) => (
    <div className="react-pdf__Page" data-page-number={pageNumber}>
      <canvas className="react-pdf__Page__canvas" />
      <div className="react-pdf__Page__textContent">
        <span>Before copper meadow lantern after</span>
      </div>
    </div>
  )
}))

const RESOLVED_SOURCE: PdfHighlightResolvedSourceView = {
  sourceKind: 'attachment',
  sourceId: 'attachments/note-1/spec.pdf',
  ownerNoteId: 'note-1',
  sourceHash: 'abc123',
  sourceFilename: 'spec.pdf',
  privacy: 'syncable'
}

const SOURCE_INPUT: PdfAnnotationSourceInput = {
  kind: 'attachment',
  noteId: 'note-1',
  url: '../attachments/note-1/spec.pdf',
  filename: 'spec.pdf'
}

function makeHighlight(overrides: Partial<PdfHighlight> = {}): PdfHighlight {
  return {
    id: 'hl-1',
    kind: 'text',
    color: 'yellow',
    sourceKind: 'attachment',
    sourceId: RESOLVED_SOURCE.sourceId,
    ownerNoteId: RESOLVED_SOURCE.ownerNoteId,
    sourceHash: RESOLVED_SOURCE.sourceHash,
    sourceFilename: RESOLVED_SOURCE.sourceFilename,
    page: 1,
    quote: 'copper meadow lantern',
    prefix: 'Before',
    suffix: 'after',
    rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.04 }],
    anchorState: 'anchored',
    comment: null,
    commentUpdatedAt: null,
    deletedAt: null,
    createdAt: 1000,
    modifiedAt: 1000,
    ...overrides
  }
}

function Harness({ adaptToTheme = false }: { adaptToTheme?: boolean }) {
  const annotations = usePdfAnnotations(SOURCE_INPUT)
  const isDarkTheme = useDarkTheme()
  return (
    <>
      <PdfAnnotatedPage
        pageNumber={1}
        adaptToTheme={adaptToTheme}
        isDarkTheme={isDarkTheme}
        annotations={annotations}
      />
      <PdfAnnotationPortals annotations={annotations} />
    </>
  )
}

function triggerTextSelection(page: HTMLElement, selectedText = 'copper meadow lantern') {
  page.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 500,
    bottom: 700,
    width: 500,
    height: 700,
    x: 0,
    y: 0,
    toJSON: () => ({})
  })

  const span = page.querySelector('.react-pdf__Page__textContent span')!
  const textNode = span.firstChild!
  const start = (textNode.textContent ?? '').indexOf(selectedText)
  const range = document.createRange()
  range.setStart(textNode, Math.max(0, start))
  range.setEnd(textNode, Math.max(0, start) + selectedText.length)
  range.getClientRects = () =>
    [
      {
        left: 50,
        top: 140,
        right: 250,
        bottom: 168,
        width: 200,
        height: 28,
        x: 50,
        y: 140,
        toJSON: () => ({})
      }
    ] as unknown as DOMRectList

  const spy = vi.spyOn(window, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => selectedText,
    removeAllRanges: vi.fn()
  } as unknown as Selection)

  fireEvent.mouseUp(page)
  spy.mockRestore()
}

describe('PDF annotations end-to-end UI flows (#6322)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.documentElement.classList.remove('dark')
    mocks.resolveSource.mockResolvedValue(RESOLVED_SOURCE)
    mocks.list.mockResolvedValue([])
  })

  afterEach(() => {
    document.documentElement.classList.remove('dark')
  })

  it('creates a highlight from any of the 5 colors, copies without highlighting, and dismisses cleanly on Escape', async () => {
    const user = userEvent.setup()
    const clipboardSpy = vi.spyOn(navigator.clipboard, 'writeText')
    const created = makeHighlight({ color: 'lavender' })
    mocks.create.mockResolvedValue(created)

    render(<Harness />)
    await waitFor(() => expect(mocks.resolveSource).toHaveBeenCalledTimes(1))

    const page = screen.getByTestId('pdf-annotated-page')

    // Copy without creating a highlight
    triggerTextSelection(page)
    expect(screen.getByTestId('pdf-selection-toolbar')).toBeInTheDocument()
    await user.click(screen.getByTestId('pdf-selection-copy-btn'))
    expect(clipboardSpy).toHaveBeenCalledWith('copper meadow lantern')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(screen.queryByTestId('pdf-selection-toolbar')).not.toBeInTheDocument()

    // Escape dismisses without creating an empty highlight
    triggerTextSelection(page)
    expect(screen.getByTestId('pdf-selection-toolbar')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('pdf-selection-toolbar')).not.toBeInTheDocument()
    expect(mocks.create).not.toHaveBeenCalled()

    // Selecting lavender swatch creates a lavender highlight on page 1
    triggerTextSelection(page)
    await user.click(screen.getByTestId('pdf-swatch-lavender'))
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'text',
        color: 'lavender',
        sourceKind: 'attachment',
        sourceId: RESOLVED_SOURCE.sourceId,
        quote: 'copper meadow lantern',
        page: 1
      })
    )
    expect(screen.getByTestId('pdf-highlight-rect')).toHaveAttribute(
      'data-highlight-color',
      'lavender'
    )
  })

  it('preserves unsaved comment draft on save failure, supports Cmd+Enter and retry, and leaves no highlight on Cancel', async () => {
    const user = userEvent.setup()
    const clipboardSpy = vi.spyOn(navigator.clipboard, 'writeText')
    mocks.create
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce(makeHighlight({ comment: 'Important theorem' }))

    render(<Harness />)
    await waitFor(() => expect(mocks.resolveSource).toHaveBeenCalledTimes(1))
    const page = screen.getByTestId('pdf-annotated-page')

    // Opening composer and cancelling leaves zero highlight behind (Paper H3)
    triggerTextSelection(page)
    await user.click(screen.getByTestId('pdf-selection-comment-btn'))
    expect(screen.getByTestId('pdf-comment-composer')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-highlight-draft-rect')).toBeInTheDocument()
    await user.click(screen.getByTestId('pdf-comment-cancel-btn'))
    expect(screen.queryByTestId('pdf-comment-composer')).not.toBeInTheDocument()
    expect(mocks.create).not.toHaveBeenCalled()

    // Save failure keeps composer open with draft intact + Copy text + Try again (Paper H5)
    triggerTextSelection(page)
    await user.click(screen.getByTestId('pdf-selection-comment-btn'))
    const textarea = screen.getByTestId('pdf-comment-textarea')
    await user.type(textarea, 'Important theorem')
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })

    await screen.findByTestId('pdf-comment-error')
    expect(screen.getByTestId('pdf-comment-textarea')).toHaveValue('Important theorem')

    await user.click(screen.getByTestId('pdf-comment-copy-draft-btn'))
    expect(clipboardSpy).toHaveBeenCalledWith('Important theorem')

    await user.click(screen.getByTestId('pdf-comment-retry-btn'))
    await waitFor(() =>
      expect(screen.queryByTestId('pdf-comment-composer')).not.toBeInTheDocument()
    )
    expect(screen.getByTestId('pdf-highlight-comment-badge')).toBeInTheDocument()
  })

  it('recolors, edits/deletes comment independently with Undo, and soft-deletes highlight with Undo', async () => {
    const user = userEvent.setup()
    const initial = makeHighlight({ color: 'yellow', comment: 'First note' })
    const recolored = makeHighlight({ color: 'blue', comment: 'First note' })
    const commentRemoved = makeHighlight({ color: 'blue', comment: null })
    const commentRestored = makeHighlight({ color: 'blue', comment: 'First note' })

    mocks.list.mockResolvedValue([initial])
    mocks.recolor.mockResolvedValue(recolored)
    mocks.setComment.mockResolvedValueOnce(commentRemoved).mockResolvedValueOnce(commentRestored)
    mocks.softDelete.mockResolvedValue({ ...commentRestored, deletedAt: 2000 })
    mocks.undoDelete.mockResolvedValue(commentRestored)

    render(<Harness />)
    const rect = await screen.findByTestId('pdf-highlight-rect')

    // Click highlight -> popover opens with comment preview + active color
    await user.click(rect)
    expect(screen.getByTestId('pdf-highlight-popover')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-popover-comment-preview')).toHaveTextContent('First note')

    // Recolor keeps popover open and preserves comment
    await user.click(screen.getByTestId('pdf-popover-color-blue'))
    await waitFor(() => expect(mocks.recolor).toHaveBeenCalledWith({ id: 'hl-1', color: 'blue' }))
    expect(screen.getByTestId('pdf-popover-color-blue')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('pdf-popover-comment-preview')).toHaveTextContent('First note')

    // Edit comment -> delete ONLY the comment -> highlight remains + Undo restores comment
    await user.click(screen.getByTestId('pdf-popover-comment-btn'))
    await user.click(screen.getByTestId('pdf-comment-delete-btn'))
    await waitFor(() =>
      expect(mocks.setComment).toHaveBeenNthCalledWith(1, { id: 'hl-1', comment: null })
    )
    expect(screen.getByTestId('pdf-highlight-rect')).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-highlight-comment-badge')).not.toBeInTheDocument()

    // Trigger Undo from the comment-deleted toast
    const commentToastCall = mocks.toast.mock.calls.at(-1)
    expect(commentToastCall?.[0]).toBe('pdfAnnotations.toast.commentDeleted')
    await act(async () => {
      commentToastCall?.[1]?.action?.onClick()
    })
    await waitFor(() =>
      expect(mocks.setComment).toHaveBeenNthCalledWith(2, { id: 'hl-1', comment: 'First note' })
    )
    expect(await screen.findByTestId('pdf-highlight-comment-badge')).toBeInTheDocument()

    // Delete highlight -> overlay disappears + Undo restores highlight
    await user.click(screen.getByTestId('pdf-highlight-rect'))
    await user.click(screen.getByTestId('pdf-popover-delete-btn'))
    await waitFor(() => expect(mocks.softDelete).toHaveBeenCalledWith('hl-1'))
    expect(screen.queryByTestId('pdf-highlight-rect')).not.toBeInTheDocument()

    const highlightToastCall = mocks.toast.mock.calls.at(-1)
    expect(highlightToastCall?.[0]).toBe('pdfAnnotations.toast.highlightDeleted')
    await act(async () => {
      highlightToastCall?.[1]?.action?.onClick()
    })
    await waitFor(() => expect(mocks.undoDelete).toHaveBeenCalledWith('hl-1'))
    expect(await screen.findByTestId('pdf-highlight-rect')).toBeInTheDocument()
  })

  it('switches highlight overlay to dark/night contrast without inverting overlay colors', async () => {
    document.documentElement.classList.add('dark')
    mocks.list.mockResolvedValue([makeHighlight({ color: 'yellow' })])

    render(<Harness adaptToTheme={true} />)
    const layer = await screen.findByTestId('pdf-highlight-layer')
    expect(layer).toHaveAttribute('data-night-surface', 'true')

    const page = screen.getByTestId('pdf-annotated-page')
    expect(page.className).toContain('select-text')
    expect(page.className).not.toContain('invert(1)')
    expect(screen.getByTestId('pdf-page-surface').className).toContain(
      '[filter:invert(1)_hue-rotate(180deg)]'
    )

    const rect = screen.getByTestId('pdf-highlight-rect')
    expect(rect.className).toContain('mix-blend-lighten')
    expect(rect.style.backgroundColor).toBe('rgba(105, 87, 32, 0.62)')
  })
})
