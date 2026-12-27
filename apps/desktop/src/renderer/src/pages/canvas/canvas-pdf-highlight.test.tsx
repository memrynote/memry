import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CANVAS_ENTITY_TYPES, CanvasEntityRefSchema } from '@memry/contracts/canvas-api'
import { FILE_VIEW_STATE_KEYS, parsePdfPage } from '@/pages/file-view-state'
import { TabIdentityProvider } from '@/contexts/tabs/tab-identity'
import { useTabEntityViewState } from '@/hooks/use-tab-entity-view-state'
import { MEMRY_PDF_HIGHLIGHT_DRAG_MIME } from '@/lib/drag-mime'
import type {
  PdfHighlight,
  PdfHighlightChangedEvent,
  PdfHighlightReference
} from '@/services/pdf-highlights-service'
import type * as AreaGeometryModule from '@/components/pdf-annotations/area-geometry'
import {
  buildAreaCropCacheKey,
  buildFullPageCacheKey
} from '@/components/pdf-annotations/area-geometry'
import {
  clearPdfHighlightBackOrigin,
  consumePendingCanvasRestore,
  getPdfHighlightBackOrigin,
  openPdfHighlightWithTab,
  useOpenPdfHighlight
} from '@/components/pdf-annotations/pdf-highlight-navigation'
import { PdfAddToCanvasDialog } from '@/components/pdf-annotations/pdf-add-to-canvas-dialog'
import {
  CARD_PDF_FULL_PAGE_HEIGHT,
  CARD_PDF_FULL_PAGE_WIDTH,
  CANVAS_ITEM_DRAG_MIME,
  extractEntityRefs,
  getCardRef,
  type CanvasCardRef
} from './canvas-cards'
import { CanvasCard } from './canvas-card'
import { CanvasAddCardDialog } from './canvas-add-card-dialog'
import {
  applyCanvasReturnSnapshot,
  captureCanvasReturnSnapshot,
  filterAllowedDroppedCanvasRefs,
  inspectDroppedPdfHighlight,
  resolveCanvasCardPlacement,
  togglePdfCardDisplayModeElement
} from './canvas-pdf-highlight-actions'
import { useCanvasEntities } from './use-canvas-entities'

const mocks = vi.hoisted(() => ({
  resolveReference: vi.fn<(id: string) => Promise<PdfHighlightReference>>(),
  searchHighlights: vi.fn(),
  highlightListeners: new Set<(event: PdfHighlightChangedEvent) => void>(),
  getFile: vi.fn(),
  getNote: vi.fn(),
  resolveAttachment: vi.fn(),
  canvasList: vi.fn(),
  canvasCreate: vi.fn(),
  addItemsToCanvas: vi.fn(),
  openTab: vi.fn(),
  getTab: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  getCachedAreaCrop: vi.fn<(key: string) => string | null>(),
  getCachedFullPagePreview:
    vi.fn<(key: string) => { dataUrl: string; aspectRatio: number } | null>()
}))

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { IMMEDIATELY: 'IMMEDIATELY', NEVER: 'NEVER' }
}))

vi.mock('react-pdf', () => ({
  Document: ({ children }: { children?: React.ReactNode }) => children ?? null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' }, getDocument: vi.fn() }
}))

vi.mock('@/lib/pdfjs-worker', () => ({}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
    warning: (...args: unknown[]) => mocks.toastWarning(...args)
  })
}))

vi.mock('@/services/pdf-highlights-service', () => ({
  pdfHighlightsService: {
    resolveReference: (id: string) => mocks.resolveReference(id),
    search: (...args: unknown[]) => mocks.searchHighlights(...args)
  },
  onPdfHighlightChanged: (cb: (event: PdfHighlightChangedEvent) => void) => {
    mocks.highlightListeners.add(cb)
    return () => mocks.highlightListeners.delete(cb)
  }
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getFile: (id: string) => mocks.getFile(id),
    get: (id: string) => mocks.getNote(id),
    resolveAttachment: (noteId: string, url: string) => mocks.resolveAttachment(noteId, url)
  },
  onNoteUpdated: (_cb: unknown, live?: () => void) => {
    live?.()
    return () => {}
  },
  onNoteDeleted: (_cb: unknown, live?: () => void) => {
    live?.()
    return () => {}
  },
  onNoteRenamed: (_cb: unknown, live?: () => void) => {
    live?.()
    return () => {}
  },
  onNoteMoved: (_cb: unknown, live?: () => void) => {
    live?.()
    return () => {}
  }
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: { get: vi.fn(), listProjects: vi.fn().mockResolvedValue({ projects: [] }) },
  onTaskChange: () => () => {},
  onTaskUpdated: () => () => {},
  onTaskDeleted: () => () => {},
  onTaskCompleted: () => () => {},
  onProjectUpdated: () => () => {},
  onProjectDeleted: () => () => {}
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    getEvent: vi.fn(),
    searchEvents: vi.fn().mockResolvedValue({ events: [] })
  },
  onCalendarChanged: () => () => {}
}))

vi.mock('@/services/search-service', () => ({
  searchService: {
    quick: vi.fn().mockResolvedValue({ results: [] })
  }
}))

vi.mock('@/services/canvas-service', () => ({
  canvasService: {
    list: () => mocks.canvasList(),
    create: (input: unknown) => mocks.canvasCreate(input)
  }
}))

vi.mock('./canvas-write', () => ({
  addItemsToCanvas: (...args: unknown[]) => mocks.addItemsToCanvas(...args)
}))

vi.mock('@/contexts/tabs', () => ({
  useTabActionsOptional: () => ({
    dispatch: vi.fn(),
    getTab: mocks.getTab
  }),
  useTabsOptional: () => ({
    openTab: mocks.openTab,
    state: {
      activeGroupId: 'g1',
      tabGroups: {
        g1: {
          tabs: [{ id: 'tab-c1', type: 'canvas', entityId: 'canvas-1', title: 'Research Map' }]
        }
      }
    }
  })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { openPagesInNewTab: false } })
}))

vi.mock('@/hooks/use-editor-settings', () => ({
  useEditorSettings: () => ({ settings: { pdfAdaptToTheme: false } })
}))

vi.mock('@/components/pdf-annotations/area-geometry', async (importOriginal) => {
  const actual = await importOriginal<typeof AreaGeometryModule>()
  return {
    ...actual,
    getCachedAreaCrop: (key: string) => mocks.getCachedAreaCrop(key),
    getCachedFullPagePreview: (key: string) => mocks.getCachedFullPagePreview(key),
    renderAreaCropDataUrl: vi.fn().mockResolvedValue(null),
    renderFullPagePreviewDataUrl: vi.fn().mockResolvedValue(null)
  }
})

vi.mock('@/components/pdf-annotations/pdf-document-cache', () => ({
  useCachedPdfDocument: () => ({ pdfDocument: null, failed: false })
}))

function makeHighlight(overrides: Partial<PdfHighlight> = {}): PdfHighlight {
  return {
    id: 'hl-1',
    kind: 'text',
    color: 'yellow',
    sourceKind: 'file_note',
    sourceId: 'pdf-1',
    ownerNoteId: null,
    sourceHash: 'sha256:abc',
    sourceFilename: 'Architecture Paper.pdf',
    page: 4,
    quote: 'Local-first software keeps user data on the device first.',
    prefix: null,
    suffix: null,
    rects: [{ x: 0.1, y: 0.25, width: 0.7, height: 0.05 }],
    anchorState: 'anchored',
    comment: 'Key design thesis',
    commentUpdatedAt: 1700000000000,
    deletedAt: null,
    createdAt: 1700000000000,
    modifiedAt: 1700000000000,
    ...overrides
  }
}

function makeCardRef(overrides: Partial<CanvasCardRef> = {}): CanvasCardRef {
  return {
    elementId: 'el-hl-1',
    entityType: 'pdf_highlight',
    entityId: 'hl-1',
    x: 100,
    y: 120,
    width: 280,
    height: 184,
    angle: 0,
    pdfDisplayMode: 'excerpt',
    ...overrides
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
  mocks.highlightListeners.clear()
  clearPdfHighlightBackOrigin()
  mocks.getCachedAreaCrop.mockReturnValue(null)
  mocks.getCachedFullPagePreview.mockReturnValue(null)
  mocks.getFile.mockResolvedValue({
    id: 'pdf-1',
    title: 'Architecture Paper',
    fileType: 'pdf',
    path: 'Architecture Paper.pdf',
    absolutePath: '/vault/Architecture Paper.pdf',
    fileSize: 1024
  })
  mocks.canvasList.mockResolvedValue({
    canvases: [
      {
        id: 'canvas-1',
        title: 'Research Map',
        folder: 'Reading',
        icon: null,
        ownerNoteId: null,
        createdAt: 100,
        updatedAt: 500
      }
    ]
  })
  mocks.canvasCreate.mockResolvedValue({
    id: 'canvas-new',
    title: 'New Study Board',
    folder: null,
    icon: null,
    ownerNoteId: null,
    scene: '',
    sha256: null,
    createdAt: 600,
    updatedAt: 600
  })
  mocks.addItemsToCanvas.mockResolvedValue({
    mutation: {
      elements: [],
      applied: [{ entityType: 'pdf_highlight', entityId: 'hl-1' }],
      skipped: []
    },
    updatedAt: 700,
    tooLarge: false,
    path: 'headless'
  })
  mocks.searchHighlights.mockResolvedValue([])
})

describe('PDF highlight canvas cards (#8043)', () => {
  it('supports pdf_highlight in contracts and ignores unknown future card types safely', () => {
    expect(CANVAS_ENTITY_TYPES).toContain('pdf_highlight')
    expect(
      CanvasEntityRefSchema.safeParse({ entityType: 'pdf_highlight', entityId: 'hl-1' }).success
    ).toBe(true)

    const elements = [
      {
        id: 'el-1',
        type: 'rectangle',
        x: 10,
        y: 20,
        width: 280,
        height: 184,
        angle: 0,
        customData: { entityType: 'pdf_highlight', entityId: 'hl-1', displayMode: 'full_page' }
      },
      {
        id: 'el-future',
        type: 'rectangle',
        x: 300,
        y: 20,
        width: 260,
        height: 168,
        angle: 0,
        customData: { entityType: 'future_card_type', entityId: 'f-1' }
      }
    ]

    const parsed = getCardRef(elements[0])
    expect(parsed).toMatchObject({
      elementId: 'el-1',
      entityType: 'pdf_highlight',
      entityId: 'hl-1',
      pdfDisplayMode: 'full_page'
    })
    expect(getCardRef(elements[1])).toBeNull()
    expect(extractEntityRefs(elements)).toEqual([{ entityType: 'pdf_highlight', entityId: 'hl-1' }])
  })

  it('toggles excerpt and full-page context mode on the same rectangle element (D6)', () => {
    const initial = {
      id: 'el-hl-1',
      type: 'rectangle',
      x: 50,
      y: 80,
      width: 280,
      height: 184,
      angle: 0,
      boundElements: [{ id: 'arrow-1', type: 'arrow' }],
      customData: { entityType: 'pdf_highlight', entityId: 'hl-1' }
    }

    const expanded = togglePdfCardDisplayModeElement(initial, 'text')
    expect(expanded.id).toBe('el-hl-1')
    expect(expanded.x).toBe(50)
    expect(expanded.y).toBe(80)
    expect(expanded.width).toBe(CARD_PDF_FULL_PAGE_WIDTH)
    expect(expanded.height).toBe(CARD_PDF_FULL_PAGE_HEIGHT)
    expect(expanded.boundElements).toEqual([{ id: 'arrow-1', type: 'arrow' }])
    expect(expanded.customData).toMatchObject({
      entityType: 'pdf_highlight',
      entityId: 'hl-1',
      displayMode: 'full_page',
      collapsedSize: { width: 280, height: 184 }
    })

    const collapsed = togglePdfCardDisplayModeElement(expanded, 'text')
    expect(collapsed.id).toBe('el-hl-1')
    expect(collapsed.width).toBe(280)
    expect(collapsed.height).toBe(184)
    expect(collapsed.customData).toMatchObject({
      entityType: 'pdf_highlight',
      entityId: 'hl-1',
      displayMode: 'excerpt',
      expandedSize: { width: CARD_PDF_FULL_PAGE_WIDTH, height: CARD_PDF_FULL_PAGE_HEIGHT }
    })
  })

  it('renders text, area, and full-page context cards with live recolor and source jump (D5, D6, H2)', () => {
    const hl = makeHighlight()
    const onRedirect = vi.fn()
    const onToggle = vi.fn()

    const { rerender } = render(
      <CanvasCard
        cardRef={makeCardRef({ pdfDisplayMode: 'excerpt' })}
        state={{
          status: 'ready',
          kind: 'pdf_highlight',
          title: 'Architecture Paper',
          highlight: hl,
          privacy: 'local_only',
          pdfUrl: 'memry-file://local/vault/Architecture%20Paper.pdf',
          pdfMissing: false
        }}
        onRedirect={onRedirect}
        onTogglePdfDisplayMode={onToggle}
      />
    )

    expect(screen.getByTestId('canvas-pdf-card-quote')).toHaveTextContent(hl.quote!)
    expect(screen.getByTestId('canvas-pdf-card-comment-badge')).toBeInTheDocument()
    expect(screen.getByTestId('canvas-pdf-card-local-badge')).toBeInTheDocument()
    expect(screen.getByTestId('canvas-pdf-highlight-card')).toHaveAttribute(
      'data-highlight-color',
      'yellow'
    )

    // Clicking context toggle triggers mode flip; clicking source footer triggers jump.
    fireEvent.click(screen.getByTestId('canvas-pdf-card-toggle-context'))
    expect(onToggle).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('canvas-pdf-card-jump-source'))
    expect(onRedirect).toHaveBeenCalledTimes(1)

    // Full-page context mode + live recolor to rose (H2 + D6).
    const fullKey = buildFullPageCacheKey(hl.sourceId, hl.page)
    mocks.getCachedFullPagePreview.mockImplementation((key) =>
      key === fullKey ? { dataUrl: 'data:image/png;base64,AAAA', aspectRatio: 0.77 } : null
    )
    rerender(
      <CanvasCard
        cardRef={makeCardRef({ pdfDisplayMode: 'full_page' })}
        state={{
          status: 'ready',
          kind: 'pdf_highlight',
          title: 'Architecture Paper',
          highlight: { ...hl, color: 'rose' },
          privacy: 'syncable',
          pdfUrl: 'memry-file://local/vault/Architecture%20Paper.pdf',
          pdfMissing: false
        }}
        onRedirect={onRedirect}
        onTogglePdfDisplayMode={onToggle}
      />
    )
    expect(screen.getByTestId('canvas-pdf-full-page-view')).toBeInTheDocument()
    expect(screen.getByTestId('canvas-pdf-full-page-overlay-rect')).toHaveAttribute(
      'data-highlight-color',
      'rose'
    )

    // Area highlight card renders cropped image when cached.
    const areaHl = makeHighlight({
      id: 'hl-area',
      kind: 'area',
      quote: null,
      rects: [{ x: 0.15, y: 0.2, width: 0.5, height: 0.3 }]
    })
    const cropKey = buildAreaCropCacheKey(areaHl.sourceId, areaHl.page, areaHl.rects[0])
    mocks.getCachedAreaCrop.mockImplementation((key) =>
      key === cropKey ? 'data:image/png;base64,BBBB' : null
    )
    rerender(
      <CanvasCard
        cardRef={makeCardRef({ entityId: 'hl-area', pdfDisplayMode: 'excerpt' })}
        state={{
          status: 'ready',
          kind: 'pdf_highlight',
          title: 'Architecture Paper',
          highlight: areaHl,
          privacy: 'syncable',
          pdfUrl: 'memry-file://local/vault/Architecture%20Paper.pdf',
          pdfMissing: false
        }}
        onRedirect={onRedirect}
        onTogglePdfDisplayMode={onToggle}
      />
    )
    expect(screen.getByTestId('canvas-pdf-area-crop')).toBeInTheDocument()
  })

  it('renders clean excluded, deleted, and missing card states with zero data leak (H4, H6)', () => {
    const onRedirect = vi.fn()
    const { rerender } = render(
      <CanvasCard
        cardRef={makeCardRef()}
        state={{ status: 'pdf_highlight_excluded' }}
        onRedirect={onRedirect}
      />
    )
    expect(screen.getByTestId('canvas-pdf-card-excluded')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()

    rerender(
      <CanvasCard
        cardRef={makeCardRef()}
        state={{ status: 'pdf_highlight_deleted', page: 9 }}
        onRedirect={onRedirect}
      />
    )
    expect(screen.getByTestId('canvas-pdf-card-deleted')).toHaveTextContent('p. 9')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()

    rerender(
      <CanvasCard
        cardRef={makeCardRef()}
        state={{ status: 'pdf_highlight_missing' }}
        onRedirect={onRedirect}
      />
    )
    expect(screen.getByTestId('canvas-pdf-card-missing')).toBeInTheDocument()
  })

  it('live-updates highlight color and excluded privacy state in useCanvasEntities (H2, H6)', async () => {
    const initial = makeHighlight({ color: 'yellow' })
    mocks.resolveReference.mockResolvedValueOnce({
      status: 'active',
      highlight: initial,
      privacy: 'syncable'
    })

    const refs = [makeCardRef()]
    const { result } = renderHook(() => useCanvasEntities(refs))

    await waitFor(() => {
      const entry = result.current.get('pdf_highlight:hl-1')
      expect(entry).toMatchObject({ status: 'ready', kind: 'pdf_highlight' })
    })

    // Live recolor event updates the cached card state immediately.
    mocks.resolveReference.mockResolvedValueOnce({
      status: 'active',
      highlight: { ...initial, color: 'blue', modifiedAt: initial.modifiedAt + 10 },
      privacy: 'syncable'
    })
    act(() => {
      for (const listener of mocks.highlightListeners) {
        listener({
          reason: 'recolored',
          highlightId: 'hl-1',
          sourceKind: 'file_note',
          sourceId: 'pdf-1'
        })
      }
    })
    await waitFor(() => {
      const entry = result.current.get('pdf_highlight:hl-1')
      expect(
        entry?.status === 'ready' && entry.kind === 'pdf_highlight' && entry.highlight.color
      ).toBe('blue')
    })

    // Privacy change to excluded redacts the card live.
    mocks.resolveReference.mockResolvedValueOnce({ status: 'excluded' })
    act(() => {
      for (const listener of mocks.highlightListeners) {
        listener({
          reason: 'privacy_changed',
          highlightId: null,
          sourceKind: 'file_note',
          sourceId: 'pdf-1'
        })
      }
    })
    await waitFor(() => {
      expect(result.current.get('pdf_highlight:hl-1')).toEqual({ status: 'pdf_highlight_excluded' })
    })
  })

  it('adds linked highlight card via Add to canvas dialog, supports creating a new canvas, and guards privacy (D4, H6)', async () => {
    const user = userEvent.setup()
    const hl = makeHighlight()
    const onClose = vi.fn()

    // 1. Existing canvas placement.
    const { rerender } = render(
      <PdfAddToCanvasDialog highlight={hl} sourcePrivacy="syncable" onClose={onClose} />
    )
    await waitFor(() => expect(screen.getByTestId('pdf-add-canvas-option')).toBeInTheDocument())
    await user.click(screen.getByTestId('pdf-add-to-canvas-submit'))
    await waitFor(() => {
      expect(mocks.addItemsToCanvas).toHaveBeenCalledWith('canvas-1', [
        { entityType: 'pdf_highlight', entityId: 'hl-1' }
      ])
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    // 2. Create new canvas flow.
    onClose.mockClear()
    mocks.addItemsToCanvas.mockClear()
    rerender(
      <PdfAddToCanvasDialog
        highlight={makeHighlight({ id: 'hl-2' })}
        sourcePrivacy="syncable"
        onClose={onClose}
      />
    )
    await waitFor(() =>
      expect(screen.getByTestId('pdf-add-canvas-create-option')).toBeInTheDocument()
    )
    await user.type(screen.getByTestId('pdf-add-canvas-search'), 'New Study Board')
    await user.click(screen.getByTestId('pdf-add-canvas-create-option'))
    await user.click(screen.getByTestId('pdf-add-to-canvas-submit'))
    await waitFor(() => {
      expect(mocks.canvasCreate).toHaveBeenCalledWith({ title: 'New Study Board' })
      expect(mocks.addItemsToCanvas).toHaveBeenCalledWith('canvas-new', [
        { entityType: 'pdf_highlight', entityId: 'hl-2' }
      ])
    })

    // 3. Excluded source is blocked completely.
    rerender(<PdfAddToCanvasDialog highlight={hl} sourcePrivacy="excluded" onClose={onClose} />)
    expect(screen.getByTestId('pdf-add-to-canvas-excluded-guard')).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-add-to-canvas-submit')).not.toBeInTheDocument()

    // 4. Local-only source requires explicit confirmation checkbox.
    rerender(<PdfAddToCanvasDialog highlight={hl} sourcePrivacy="local_only" onClose={onClose} />)
    expect(screen.getByTestId('pdf-add-to-canvas-submit')).toBeDisabled()
    await user.click(screen.getByTestId('pdf-add-canvas-local-confirm-checkbox'))
    expect(screen.getByTestId('pdf-add-to-canvas-submit')).toBeEnabled()
  })

  it('searches PDF highlights in CanvasAddCardDialog and supports Enter pick + drag payload (G2)', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    mocks.searchHighlights.mockResolvedValue([
      {
        id: 'hl-search-1',
        sourceKind: 'file_note',
        sourceId: 'pdf-1',
        ownerNoteId: null,
        sourceFilename: 'Architecture Paper.pdf',
        page: 4,
        kind: 'text',
        color: 'green',
        quote: 'Local-first software keeps user data on the device first.',
        comment: 'Core principle',
        score: 0.1
      }
    ])

    render(
      <CanvasAddCardDialog
        open
        onOpenChange={vi.fn()}
        onCanvasKeys={new Set()}
        onCreateNote={vi.fn()}
        onPick={onPick}
        onReveal={vi.fn()}
        onAddAll={vi.fn()}
      />
    )

    await user.type(screen.getByTestId('canvas-add-input'), 'local-first')
    const item = await screen.findByTestId('canvas-add-item-pdf_highlight:hl-search-1')
    expect(item).toHaveAttribute('draggable', 'true')

    // Drag start writes canonical CANVAS_ITEM_DRAG_MIME payload.
    const setData = vi.fn()
    fireEvent.dragStart(item, {
      dataTransfer: { setData, effectAllowed: '' }
    })
    expect(setData).toHaveBeenCalledWith(
      CANVAS_ITEM_DRAG_MIME,
      JSON.stringify({ entityType: 'pdf_highlight', entityId: 'hl-search-1' })
    )

    // Selecting (Enter / click) picks pdf_highlight.
    await user.click(item)
    expect(onPick).toHaveBeenCalledWith('pdf_highlight', 'hl-search-1')
  })

  it('blocks excluded and local-only direct PDF highlight drops onto canvas (H6)', () => {
    const makeTransfer = (privacy: 'syncable' | 'local_only' | 'excluded') =>
      ({
        getData: (mime: string) =>
          mime === MEMRY_PDF_HIGHLIGHT_DRAG_MIME
            ? JSON.stringify({
                id: 'hl-drop',
                kind: 'text',
                color: 'yellow',
                sourceKind: 'file_note',
                sourceId: 'pdf-1',
                ownerNoteId: null,
                sourceFilename: 'Paper.pdf',
                page: 2,
                quote: 'Quote',
                privacy
              })
            : ''
      }) as unknown as DataTransfer

    expect(inspectDroppedPdfHighlight(makeTransfer('excluded'))).toEqual({
      status: 'blocked',
      reason: 'excluded'
    })
    expect(inspectDroppedPdfHighlight(makeTransfer('local_only'))).toEqual({
      status: 'blocked',
      reason: 'local_only'
    })
    expect(inspectDroppedPdfHighlight(makeTransfer('syncable'))).toMatchObject({
      status: 'place',
      payload: { id: 'hl-drop' }
    })
  })

  it('guards resolveCanvasCardPlacement and batch drops against local-only and excluded PDF highlights (H6)', async () => {
    mocks.resolveReference.mockResolvedValueOnce({
      status: 'active',
      highlight: makeHighlight({ id: 'hl-local' }),
      privacy: 'local_only'
    })
    await expect(resolveCanvasCardPlacement('pdf_highlight', 'hl-local')).resolves.toEqual({
      allowed: false,
      reason: 'local_only'
    })

    mocks.resolveReference.mockResolvedValueOnce({ status: 'excluded' })
    await expect(resolveCanvasCardPlacement('pdf_highlight', 'hl-excl')).resolves.toEqual({
      allowed: false,
      reason: 'excluded'
    })

    mocks.resolveReference.mockResolvedValueOnce({
      status: 'active',
      highlight: makeHighlight({ id: 'hl-area', kind: 'area' }),
      privacy: 'syncable'
    })
    await expect(resolveCanvasCardPlacement('pdf_highlight', 'hl-area')).resolves.toEqual({
      allowed: true,
      size: { width: 300, height: 248 }
    })

    mocks.resolveReference.mockImplementation(async (id: string) => {
      if (id === 'hl-local') {
        return { status: 'active', highlight: makeHighlight({ id }), privacy: 'local_only' }
      }
      if (id === 'hl-excl') {
        return { status: 'excluded' }
      }
      return { status: 'active', highlight: makeHighlight({ id }), privacy: 'syncable' }
    })
    const allowed = await filterAllowedDroppedCanvasRefs([
      { entityType: 'note', entityId: 'n-1' },
      { entityType: 'pdf_highlight', entityId: 'hl-local' },
      { entityType: 'pdf_highlight', entityId: 'hl-excl' },
      { entityType: 'pdf_highlight', entityId: 'hl-sync' }
    ])
    expect(allowed).toEqual([
      { entityType: 'note', entityId: 'n-1' },
      { entityType: 'pdf_highlight', entityId: 'hl-sync' }
    ])
    expect(mocks.toastWarning).toHaveBeenCalled()
  })

  it('jumps from canvas card to PDF passage and restores canvas zoom, scroll, and selection on return (G3)', async () => {
    const hl = makeHighlight()
    mocks.resolveReference.mockResolvedValue({
      status: 'active',
      highlight: hl,
      privacy: 'syncable'
    })

    const fakeApi = {
      getAppState: () => ({
        scrollX: -240,
        scrollY: -115,
        zoom: { value: 1.5 },
        selectedElementIds: { 'el-hl-1': true, 'el-other': false }
      }),
      getSceneElements: () => [{ id: 'el-hl-1' }, { id: 'el-other' }],
      updateScene: vi.fn()
    } as never

    const snapshot = captureCanvasReturnSnapshot(fakeApi, 'el-hl-1')
    expect(snapshot).toEqual({
      scrollX: -240,
      scrollY: -115,
      zoom: 1.5,
      selectedElementIds: ['el-hl-1']
    })

    const opened = await openPdfHighlightWithTab(
      'hl-1',
      (tab) => mocks.openTab(tab),
      (k) => k,
      {
        fromCanvas: {
          canvasId: 'canvas-1',
          canvasTitle: 'Research Map',
          ...snapshot
        }
      }
    )
    expect(opened).toBe(true)
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'file',
        entityId: 'pdf-1',
        viewState: expect.objectContaining({
          [FILE_VIEW_STATE_KEYS.pdfPage]: { entityId: 'pdf-1', value: 4 },
          [FILE_VIEW_STATE_KEYS.pdfFocusHighlightId]: { entityId: 'pdf-1', value: 'hl-1' },
          [FILE_VIEW_STATE_KEYS.pdfFocusToken]: { entityId: 'pdf-1', value: expect.any(Number) }
        })
      })
    )

    // Verify PdfViewer's exact useTabEntityViewState parsers accept the stamped viewState
    // on the target PDF entity and reject it if reused by a different entity.
    const openedTab = mocks.openTab.mock.calls[0]?.[0] as {
      entityId: string
      viewState: Record<string, unknown>
    }
    mocks.getTab.mockReturnValue({ id: 'tab-pdf-1', ...openedTab })

    const usePdfJumpState = () => {
      const [page] = useTabEntityViewState<number>({
        key: FILE_VIEW_STATE_KEYS.pdfPage,
        defaultValue: 1,
        parse: parsePdfPage
      })
      const [focusHighlightId] = useTabEntityViewState<string | null>({
        key: FILE_VIEW_STATE_KEYS.pdfFocusHighlightId,
        defaultValue: null,
        parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined)
      })
      const [focusToken] = useTabEntityViewState<number>({
        key: FILE_VIEW_STATE_KEYS.pdfFocusToken,
        defaultValue: 0,
        parse: (raw) => (typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined)
      })
      return { page, focusHighlightId, focusToken }
    }

    const matchingTab = renderHook(() => usePdfJumpState(), {
      wrapper: ({ children }) => (
        <TabIdentityProvider tabId="tab-pdf-1" groupId="g1" entityId="pdf-1">
          {children}
        </TabIdentityProvider>
      )
    })
    expect(matchingTab.result.current.page).toBe(4)
    expect(matchingTab.result.current.focusHighlightId).toBe('hl-1')
    expect(matchingTab.result.current.focusToken).toBeGreaterThan(0)

    const otherEntityTab = renderHook(() => usePdfJumpState(), {
      wrapper: ({ children }) => (
        <TabIdentityProvider tabId="tab-pdf-1" groupId="g1" entityId="other-pdf">
          {children}
        </TabIdentityProvider>
      )
    })
    expect(otherEntityTab.result.current).toEqual({
      page: 1,
      focusHighlightId: null,
      focusToken: 0
    })

    expect(getPdfHighlightBackOrigin()).toMatchObject({
      kind: 'canvas',
      canvasId: 'canvas-1',
      canvasTitle: 'Research Map',
      scrollX: -240,
      scrollY: -115,
      zoom: 1.5,
      selectedElementIds: ['el-hl-1']
    })

    // Return to canvas consumes the origin, opens the canvas tab, and queues exact camera/selection restore.
    const { result } = renderHook(() => useOpenPdfHighlight())
    act(() => {
      result.current.returnToBackOrigin()
    })

    expect(mocks.openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'canvas',
        entityId: 'canvas-1',
        title: 'Research Map'
      })
    )
    const pending = consumePendingCanvasRestore('canvas-1')
    expect(pending).toEqual({
      kind: 'viewport',
      snapshot: {
        scrollX: -240,
        scrollY: -115,
        zoom: 1.5,
        selectedElementIds: ['el-hl-1']
      }
    })

    if (pending?.kind === 'viewport') {
      applyCanvasReturnSnapshot(fakeApi, pending.snapshot)
    }
    expect(
      (fakeApi as unknown as { updateScene: ReturnType<typeof vi.fn> }).updateScene
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        appState: {
          scrollX: -240,
          scrollY: -115,
          zoom: { value: 1.5 },
          selectedElementIds: { 'el-hl-1': true }
        }
      })
    )
  })
})
