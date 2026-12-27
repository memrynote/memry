import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PdfHighlight,
  PdfHighlightResolvedSourceView
} from '@/services/pdf-highlights-service'
import { PdfViewer } from '@/components/viewers/pdf-viewer'
import { PdfAnnotatedPage } from './pdf-annotated-page'
import { PdfAnnotationPortals } from './pdf-annotation-portals'
import { PdfAreaConfirmToolbar } from './pdf-area-confirm-toolbar'
import { PdfAreaLayer } from './pdf-area-layer'
import { PdfHighlightsInspector } from './pdf-highlights-inspector'
import { PdfSourceNoteView } from './pdf-source-note-view'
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
  toastError: vi.fn(),
  textContentGate: null as Promise<void> | null,
  pageTexts: new Map<number, string>([
    [1, 'Before: copper meadow past the gate. Target: copper meadow near the river.'],
    [2, ''],
    [14, 'Last: copper meadow before dusk.']
  ])
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key
  })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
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
    }),
    sourcePrivacy: vi.fn().mockResolvedValue('syncable'),
    setSourceLocalOnly: vi
      .fn()
      .mockResolvedValue({ privacy: 'local_only', cancelledPendingWrites: 0 }),
    syncEnableScope: vi.fn().mockResolvedValue({
      pdfSizeBytes: 0,
      highlightCount: 0,
      commentCount: 0,
      privacy: 'local_only'
    }),
    relocate: vi.fn()
  },
  onPdfHighlightChanged: () => () => {}
}))

vi.mock('react-pdf', async () => {
  const { useEffect, useState } = await import('react')
  return {
    pdfjs: { GlobalWorkerOptions: {} },
    Document: ({
      children,
      onLoadSuccess
    }: {
      children?: React.ReactNode
      onLoadSuccess?: (pdf: unknown) => void
    }) => {
      const [ready, setReady] = useState(false)
      useEffect(() => {
        setReady(true)
        onLoadSuccess?.({
          numPages: 14,
          getPage: (pageNumber: number) =>
            Promise.resolve({
              rotate: pageNumber === 3 ? 90 : 0,
              getViewport: ({ scale }: { scale: number }) => ({
                width: 360 * scale,
                height: 480 * scale
              }),
              getTextContent: async () => {
                if (mocks.textContentGate) await mocks.textContentGate
                const text = mocks.pageTexts.get(pageNumber) ?? `Reference page ${pageNumber}`
                return {
                  items: text ? [{ str: text }] : []
                }
              }
            })
        })
      }, [onLoadSuccess])
      return <div data-testid="pdf-document">{ready ? children : null}</div>
    },
    Page: ({
      pageNumber,
      onLoadSuccess,
      onGetTextSuccess,
      onRenderTextLayerSuccess
    }: {
      pageNumber: number
      onLoadSuccess?: (page: { rotate: number }) => void
      onGetTextSuccess?: (content: { items: Array<{ str: string }> }) => void
      onRenderTextLayerSuccess?: () => void
    }) => {
      const text = mocks.pageTexts.get(pageNumber) ?? `Reference page ${pageNumber}`
      useEffect(() => {
        onLoadSuccess?.({ rotate: pageNumber === 3 ? 90 : 0 })
        onGetTextSuccess?.({ items: text ? [{ str: text }] : [] })
        onRenderTextLayerSuccess?.()
      }, [pageNumber, text, onLoadSuccess, onGetTextSuccess, onRenderTextLayerSuccess])

      return (
        <div className="react-pdf__Page" data-page-number={pageNumber}>
          <canvas className="react-pdf__Page__canvas" />
          <div className="react-pdf__Page__textContent">{text ? <span>{text}</span> : null}</div>
        </div>
      )
    }
  }
})

const RESOLVED_SOURCE: PdfHighlightResolvedSourceView = {
  sourceKind: 'file_note',
  sourceId: 'file-pdf-1',
  ownerNoteId: null,
  sourceHash: 'sha256-fixture',
  sourceFilename: 'fixture.pdf',
  privacy: 'syncable'
}

const SOURCE_INPUT: PdfAnnotationSourceInput = {
  kind: 'file_note',
  fileId: 'file-pdf-1',
  filename: 'fixture.pdf'
}

function makeHighlight(overrides: Partial<PdfHighlight> = {}): PdfHighlight {
  return {
    id: 'hl-1',
    kind: 'text',
    color: 'yellow',
    sourceKind: 'file_note',
    sourceId: RESOLVED_SOURCE.sourceId,
    ownerNoteId: null,
    sourceHash: RESOLVED_SOURCE.sourceHash,
    sourceFilename: RESOLVED_SOURCE.sourceFilename,
    page: 1,
    quote: 'copper meadow near the river',
    prefix: 'Target:',
    suffix: '.',
    rects: [{ x: 0.1, y: 0.25, width: 0.5, height: 0.05 }],
    anchorState: 'anchored',
    comment: null,
    commentUpdatedAt: null,
    deletedAt: null,
    createdAt: 1000,
    modifiedAt: 1000,
    ...overrides
  }
}

function ScannedAreaHarness() {
  const annotations = usePdfAnnotations(SOURCE_INPUT)
  return (
    <>
      <PdfAnnotatedPage pageNumber={2} annotations={annotations} />
      <PdfAnnotationPortals annotations={annotations} />
    </>
  )
}

describe('PDF Highlights inspector states (B4, B5, H1) and Source Note (B6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveSource.mockResolvedValue(RESOLVED_SOURCE)
    mocks.list.mockResolvedValue([])
  })

  it('renders H1 State 1 empty state and triggers Select area action', async () => {
    const user = userEvent.setup()
    const onSelectArea = vi.fn()

    render(
      <PdfHighlightsInspector
        highlights={[]}
        selectedHighlightId={null}
        pdfDocument={null}
        sourceKey="file-pdf-1"
        onJumpToPassage={vi.fn()}
        onAddToNote={vi.fn()}
        onSelectArea={onSelectArea}
        onOpenSourceNote={vi.fn()}
        onRecolor={vi.fn()}
        onEditComment={vi.fn()}
        onCopyQuote={vi.fn()}
        onCopyLink={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByTestId('pdf-inspector-empty')).toBeInTheDocument()
    await user.click(screen.getByTestId('pdf-inspector-empty-select-area-btn'))
    expect(onSelectArea).toHaveBeenCalledTimes(1)
  })

  it('filters highlights by text, color, and comments and recovers from H1 State 3 no-matches', async () => {
    const user = userEvent.setup()
    const h1 = makeHighlight({
      id: 'hl-1',
      page: 1,
      color: 'yellow',
      quote: 'copper meadow near the river',
      comment: null
    })
    const h2 = makeHighlight({
      id: 'hl-2',
      kind: 'area',
      page: 2,
      color: 'blue',
      quote: null,
      rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.3 }],
      comment: 'figure from scanned page'
    })

    render(
      <PdfHighlightsInspector
        highlights={[h2, h1]}
        selectedHighlightId="hl-1"
        pdfDocument={null}
        sourceKey="file-pdf-1"
        onJumpToPassage={vi.fn()}
        onAddToNote={vi.fn()}
        onSelectArea={vi.fn()}
        onOpenSourceNote={vi.fn()}
        onRecolor={vi.fn()}
        onEditComment={vi.fn()}
        onCopyQuote={vi.fn()}
        onCopyLink={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    )

    // Populated in page order (page 1 before page 2)
    const cards = screen.getAllByTestId('pdf-inspector-card')
    expect(cards.map((c) => c.getAttribute('data-highlight-id'))).toEqual(['hl-1', 'hl-2'])
    expect(cards[0]).toHaveAttribute('data-selected', 'true')
    expect(within(cards[1]).getByTestId('pdf-area-thumbnail-placeholder')).toBeInTheDocument()
    expect(within(cards[1]).getByTestId('pdf-card-comment')).toHaveTextContent(
      'figure from scanned page'
    )

    // Filter by With comments -> only hl-2
    await user.click(screen.getByTestId('pdf-inspector-filter-comments'))
    expect(screen.getAllByTestId('pdf-inspector-card')).toHaveLength(1)

    // Filter by rose color too -> H1 State 3 No matches (never H1 State 1 empty)
    await user.click(screen.getByTestId('pdf-inspector-filter-color-rose'))
    expect(screen.getByTestId('pdf-inspector-no-matches')).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-inspector-empty')).not.toBeInTheDocument()

    // Clear search and filters restores both highlights
    await user.click(screen.getByTestId('pdf-inspector-clear-filters-btn'))
    expect(screen.getAllByTestId('pdf-inspector-card')).toHaveLength(2)
  })

  it('renders Source Note in page order with separated quote/comment and jumps back to passage', async () => {
    const user = userEvent.setup()
    const onJump = vi.fn()
    const onBack = vi.fn()
    const h1 = makeHighlight({
      id: 'hl-p1',
      page: 1,
      quote: 'First line crosses into the next line.',
      comment: 'Keep for summary'
    })
    const h2 = makeHighlight({
      id: 'hl-p2',
      kind: 'area',
      page: 2,
      color: 'green',
      quote: null,
      rects: [{ x: 0.2, y: 0.2, width: 0.4, height: 0.25 }],
      comment: 'Scanned chart'
    })

    render(
      <PdfSourceNoteView
        title="fixture.pdf"
        highlights={[h2, h1]}
        pdfDocument={null}
        sourceKey="file-pdf-1"
        onBackToPdf={onBack}
        onJumpToPassage={onJump}
        onAddToNote={vi.fn()}
      />
    )

    const groups = screen.getAllByTestId('pdf-source-note-page-group')
    expect(groups.map((g) => g.getAttribute('data-page'))).toEqual(['1', '2'])
    expect(screen.getByTestId('pdf-source-note-quote')).toHaveTextContent(
      'First line crosses into the next line.'
    )
    expect(screen.getAllByTestId('pdf-source-note-comment')[0]).toHaveTextContent(
      'Keep for summary'
    )

    const jumpButtons = screen.getAllByTestId('pdf-source-note-jump-btn')
    await user.click(jumpButtons[1])
    expect(onJump).toHaveBeenCalledWith(h2)

    await user.click(screen.getByTestId('pdf-source-note-back-btn'))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})

describe('scanned page notice and area highlight draw -> adjust -> save (D1, D2, D3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveSource.mockResolvedValue(RESOLVED_SOURCE)
    mocks.list.mockResolvedValue([])
  })

  it('surfaces area-only notice on scanned page 2 and saves an adjusted area highlight with quote: null', async () => {
    const user = userEvent.setup()
    const createdArea = makeHighlight({
      id: 'hl-area-1',
      kind: 'area',
      page: 2,
      color: 'green',
      quote: null,
      prefix: null,
      suffix: null,
      rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.35 }]
    })
    mocks.create.mockResolvedValue(createdArea)

    render(<ScannedAreaHarness />)
    await waitFor(() => expect(mocks.resolveSource).toHaveBeenCalledTimes(1))

    // Scanned page notice appears without fabricating text
    expect(await screen.findByTestId('pdf-scanned-page-banner')).toBeInTheDocument()

    // Enter Select area mode from the scanned page banner
    await user.click(screen.getByTestId('pdf-scanned-select-area-btn'))
    const areaLayer = screen.getByTestId('pdf-area-layer')
    areaLayer.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })

    // Draw rectangle (0.1, 0.2) -> (0.5, 0.5)
    fireEvent.pointerDown(areaLayer, { button: 0, pointerId: 1, clientX: 40, clientY: 80 })
    fireEvent.pointerMove(areaLayer, { pointerId: 1, clientX: 200, clientY: 200 })
    fireEvent.pointerUp(areaLayer, { pointerId: 1, clientX: 200, clientY: 200 })

    // Draft rect + confirmation toolbar appear
    expect(screen.getByTestId('pdf-area-draft-rect')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-area-confirm-toolbar')).toBeInTheDocument()

    // Adjust SE handle (+40px x, +20px y -> width 0.5, height 0.35)
    const seHandle = screen.getByTestId('pdf-area-handle-se')
    fireEvent.pointerDown(seHandle, { button: 0, pointerId: 2, clientX: 200, clientY: 200 })
    fireEvent.pointerMove(seHandle, { pointerId: 2, clientX: 240, clientY: 220 })
    fireEvent.pointerUp(seHandle, { pointerId: 2, clientX: 240, clientY: 220 })

    // Pick green swatch and save
    await user.click(screen.getByTestId('pdf-area-swatch-green'))
    await user.click(screen.getByTestId('pdf-area-save-btn'))

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'area',
        color: 'green',
        page: 2,
        quote: null,
        prefix: null,
        suffix: null,
        rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.35 }]
      })
    )
    expect(await screen.findByTestId('pdf-area-highlight-rect')).toHaveAttribute(
      'data-highlight-kind',
      'area'
    )
  })
})

describe('PdfViewer reading desk integration (B2 find, B4 inspector, B6 source note, Esc)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.textContentGate = null
    mocks.resolveSource.mockResolvedValue(RESOLVED_SOURCE)
    mocks.list.mockResolvedValue([
      makeHighlight({ id: 'hl-p1', page: 1, quote: 'copper meadow near the river' }),
      makeHighlight({ id: 'hl-p14', page: 14, color: 'blue', quote: 'copper meadow before dusk' })
    ])
  })

  it('finds matches across pages, jumps between inspector/Source Note and pages, and obeys Esc precedence', async () => {
    const user = userEvent.setup()

    render(
      <PdfViewer
        src="memry-file://fixture.pdf"
        annotationSource={SOURCE_INPUT}
        title="fixture.pdf"
      />
    )

    await waitFor(() =>
      expect(screen.getByTestId('pdf-viewer-highlight-count')).toHaveTextContent('2')
    )

    // B2: In-PDF find across pages 1 and 14
    await user.click(screen.getByTestId('pdf-find-toggle-btn'))
    const findInput = screen.getByTestId('pdf-find-input')
    await user.type(findInput, 'copper meadow')

    await waitFor(() =>
      expect(screen.getByTestId('pdf-find-count')).toHaveTextContent('{"current":1,"total":3}')
    )
    await user.click(screen.getByTestId('pdf-find-next-btn'))
    expect(screen.getByTestId('pdf-find-count')).toHaveTextContent('{"current":2,"total":3}')
    await user.click(screen.getByTestId('pdf-find-next-btn'))
    expect(screen.getByTestId('pdf-find-count')).toHaveTextContent('{"current":3,"total":3}')
    expect(screen.getByTestId('pdf-page-input')).toHaveValue('14')

    // Open Highlights inspector while Find bar is open
    await user.click(screen.getByTestId('pdf-highlights-toggle-btn'))
    expect(screen.getByTestId('pdf-highlights-inspector')).toBeInTheDocument()

    // Esc closes Find bar BEFORE closing the inspector panel
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('pdf-find-bar')).not.toBeInTheDocument()
    expect(screen.getByTestId('pdf-highlights-inspector')).toBeInTheDocument()

    // Switch to Source Note (B6) and jump back to page 1 highlight
    await user.click(screen.getByTestId('pdf-source-note-toggle-btn'))
    expect(screen.getByTestId('pdf-source-note-view')).toBeInTheDocument()

    const jumpBtns = screen.getAllByTestId('pdf-source-note-jump-btn')
    await user.click(jumpBtns[0])
    expect(screen.queryByTestId('pdf-source-note-view')).not.toBeInTheDocument()
    expect(screen.getByTestId('pdf-page-input')).toHaveValue('1')
    expect(screen.getByTestId('pdf-highlight-rect')).toHaveAttribute('data-flashing', 'true')

    // Esc now closes the inspector panel once no menus/find bar/Source Note remain open
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('pdf-highlights-inspector')).not.toBeInTheDocument()
  })

  it('jumps to the first match when indexing completes after a query was already typed', async () => {
    const user = userEvent.setup()
    let releaseIndex!: () => void
    mocks.textContentGate = new Promise<void>((resolve) => {
      releaseIndex = resolve
    })

    render(
      <PdfViewer
        src="memry-file://fixture.pdf"
        annotationSource={SOURCE_INPUT}
        title="fixture.pdf"
      />
    )

    await waitFor(() => expect(screen.getByTestId('pdf-page-input')).toHaveValue('1'))

    await user.click(screen.getByTestId('pdf-find-toggle-btn'))
    await user.type(screen.getByTestId('pdf-find-input'), 'before dusk')

    expect(screen.getByTestId('pdf-find-count')).toHaveTextContent('pdfAnnotations.find.searching')
    expect(screen.getByTestId('pdf-page-input')).toHaveValue('1')

    releaseIndex()

    await waitFor(() =>
      expect(screen.getByTestId('pdf-find-count')).toHaveTextContent('{"current":1,"total":1}')
    )
    expect(screen.getByTestId('pdf-page-input')).toHaveValue('14')
  })

  it('keeps area resize handles in physical LTR coordinates inside an RTL document', () => {
    const onUpdateDraft = vi.fn()
    render(
      <div dir="rtl">
        <PdfAreaLayer
          pageNumber={2}
          areaMode={true}
          draft={{
            rect: { x: 0.15, y: 0.2, width: 0.4, height: 0.3 },
            color: 'green'
          }}
          defaultColor="green"
          onCreateDraft={vi.fn()}
          onUpdateDraft={onUpdateDraft}
        />
      </div>
    )

    const layer = screen.getByTestId('pdf-area-layer')
    expect(layer).toHaveAttribute('dir', 'ltr')

    layer.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })

    const seHandle = screen.getByTestId('pdf-area-handle-se')
    fireEvent.pointerDown(seHandle, { button: 0, pointerId: 1, clientX: 220, clientY: 200 })
    fireEvent.pointerMove(seHandle, { pointerId: 1, clientX: 260, clientY: 220 })
    fireEvent.pointerUp(seHandle, { pointerId: 1, clientX: 260, clientY: 220 })

    expect(onUpdateDraft).toHaveBeenCalledWith(
      { x: 0.15, y: 0.2, width: 0.5, height: 0.35 },
      expect.any(Object)
    )
  })

  it('yields Enter to focused area toolbar buttons instead of hijacking them with Save', async () => {
    const user = userEvent.setup()
    const onSelectColor = vi.fn()
    const onStartComment = vi.fn()
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    render(
      <PdfAreaConfirmToolbar
        color="yellow"
        anchor={{ left: 100, top: 100, width: 120, height: 80 }}
        onSelectColor={onSelectColor}
        onStartComment={onStartComment}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    )

    screen.getByTestId('pdf-area-cancel-btn').focus()
    await user.keyboard('{Enter}')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()

    screen.getByTestId('pdf-area-comment-btn').focus()
    await user.keyboard('{Enter}')
    expect(onStartComment).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()

    screen.getByTestId('pdf-area-swatch-green').focus()
    await user.keyboard('{Enter}')
    expect(onSelectColor).toHaveBeenCalledWith('green')
    expect(onConfirm).not.toHaveBeenCalled()

    // Outside any button, Enter confirms and saves the draft.
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
