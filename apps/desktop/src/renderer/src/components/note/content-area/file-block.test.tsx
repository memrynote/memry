import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Bindings from '../../../../../generated/bindings'
import {
  createFileBlock,
  createFileBlockContent,
  FILE_BLOCK_ACCEPT,
  parseFileBlockMarker,
  serializeFileBlock
} from './file-block'
import { toHtmlEmbedUrl } from './html-embed-preview'
import { NoteFileUrlProvider } from './note-file-url-context'

const mocks = vi.hoisted(() => {
  const emptyProgress = (): Record<string, { progress: number; status: string }> => ({})
  return {
    syncState: { uploadProgress: emptyProgress(), downloadProgress: emptyProgress() },
    pdfPageCount: 2,
    renameAttachment: vi.fn(),
    resolveAttachment: vi.fn()
  }
})

// The rename and the resolve reach Rust through the generated commands.
vi.mock('../../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      notesAttachmentRename: mocks.renameAttachment,
      notesAttachmentResolve: mocks.resolveAttachment
    }
  }
})

interface PdfViewport {
  width: number
  height: number
}

/** Point size of the mocked page: a portrait page twice as tall as it is wide. */
const PAGE_POINT_WIDTH = 300
const PAGE_POINT_HEIGHT = 600
/** Viewport the embed's scroller reports under jsdom, which lays nothing out. */
const SCROLL_VIEWPORT_HEIGHT = 400

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key
  })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
}))

vi.mock('@/contexts/sync-context', () => ({
  useSync: () => ({ state: mocks.syncState }),
  useSyncOptional: () => null
}))

vi.mock('@blocknote/react', () => ({
  createReactBlockSpec: vi.fn((schema, implementation) => ({
    schema,
    meta: implementation.meta,
    render: implementation.render
  }))
}))

vi.mock('react-pdf', () => ({
  Document: ({
    children,
    file,
    onLoadSuccess,
    onLoadError
  }: {
    children: React.ReactNode
    file: string
    onLoadSuccess?: (pdf: {
      numPages: number
      getPage: (page: number) => Promise<{ getViewport: (o: { scale: number }) => PdfViewport }>
    }) => void
    onLoadError?: (error: Error) => void
  }) => (
    <div data-testid="pdf-document" data-file={file}>
      <button
        type="button"
        onClick={() =>
          onLoadSuccess?.({
            numPages: mocks.pdfPageCount,
            getPage: () =>
              Promise.resolve({
                getViewport: () => ({ width: PAGE_POINT_WIDTH, height: PAGE_POINT_HEIGHT })
              })
          })
        }
      >
        load pdf
      </button>
      <button type="button" onClick={() => onLoadError?.(new Error('broken pdf'))}>
        break pdf
      </button>
      {children}
    </div>
  ),
  Page: ({ pageNumber }: { pageNumber: number }) => <div>page {pageNumber}</div>,
  pdfjs: { GlobalWorkerOptions: {} }
}))

/** Scroll the embed to `offset` px, the way the virtualizer observes it. */
const scrollEmbedTo = (offset: number): void => {
  const scroller = screen.getByTestId('pdf-embed-scroll')
  Object.defineProperty(scroller, 'scrollTop', { value: offset, configurable: true })
  fireEvent.scroll(scroller)
}

/** Offset that puts the top of `page` at the top of the embed's viewport. */
const pageOffset = (page: number): number => {
  const total = Number.parseFloat(screen.getByTestId('pdf-embed-sizer').style.height)
  return (total / mocks.pdfPageCount) * (page - 1)
}

describe('file block helpers', () => {
  let originalOffsetHeight: PropertyDescriptor | undefined

  beforeEach(() => {
    mocks.syncState = { uploadProgress: {}, downloadProgress: {} }
    mocks.pdfPageCount = 2

    originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    // @tanstack/react-virtual sizes its viewport from `offsetHeight`, which
    // jsdom always reports as 0. Give the embed's scroller a real viewport.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === 'pdf-embed-scroll' ? SCROLL_VIEWPORT_HEIGHT : 0
      }
    })
  })

  afterEach(() => {
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight
    }
  })

  it('serializes, parses, and creates file block content', () => {
    const props = {
      url: '/vault/manual.pdf',
      name: 'manual.pdf',
      size: 2048,
      mimeType: 'application/pdf'
    }

    const marker = serializeFileBlock(props)
    expect(parseFileBlockMarker(marker)).toEqual(props)
    expect(parseFileBlockMarker('not a marker')).toBeNull()
    expect(parseFileBlockMarker('<!-- file:{bad json} -->')).toBeNull()
    expect(createFileBlockContent(props)).toEqual({ type: 'file', props })
  })

  it('declares the vault-allowed extensions so the file picker cannot offer a rejected type', () => {
    // Mirrors ALLOWED_IMAGE_EXTENSIONS + ALLOWED_FILE_EXTENSIONS in
    // electron-final:src/main/vault/attachments.ts.
    expect(FILE_BLOCK_ACCEPT).toEqual([
      '.png',
      '.jpg',
      '.jpeg',
      '.gif',
      '.webp',
      '.svg',
      '.pdf',
      '.doc',
      '.docx',
      '.xls',
      '.xlsx',
      '.txt',
      '.md',
      '.mp4',
      '.webm',
      '.mov',
      '.html',
      '.htm'
    ])
    // BlockNote's upload tab reads the accept list off the spec's meta.
    expect((createFileBlock as any).meta).toEqual({ fileBlockAccept: FILE_BLOCK_ACCEPT })
  })

  it('persists an explicit width and omits the default (byte-stable for legacy markers)', () => {
    const base = {
      url: '/vault/manual.pdf',
      name: 'manual.pdf',
      size: 2048,
      mimeType: 'application/pdf'
    }

    // Default width (0) must not appear in the marker, so existing PDF markers
    // stay byte-for-byte identical on re-save.
    expect(serializeFileBlock({ ...base, width: 0 })).toBe(`<!-- file:${JSON.stringify(base)} -->`)

    // A user-set width persists and round-trips.
    const sized = serializeFileBlock({ ...base, width: 720 })
    expect(sized).toContain('"width":720')
    expect(parseFileBlockMarker(sized)).toEqual({ ...base, width: 720 })

    // Legacy markers with no width field parse to a widthless props object.
    expect(parseFileBlockMarker(`<!-- file:${JSON.stringify(base)} -->`)).toEqual(base)

    // The default crop height (0) is dropped for byte-stability, and an
    // explicit height persists + round-trips alongside width.
    expect(serializeFileBlock({ ...base, height: 0 })).toBe(`<!-- file:${JSON.stringify(base)} -->`)
    const cropped = serializeFileBlock({ ...base, width: 720, height: 300 })
    expect(cropped).toContain('"height":300')
    expect(parseFileBlockMarker(cropped)).toEqual({ ...base, width: 720, height: 300 })

    // Alignment: default 'left' is dropped; 'center'/'right' persist + round-trip.
    expect(serializeFileBlock({ ...base, align: 'left' })).toBe(
      `<!-- file:${JSON.stringify(base)} -->`
    )
    const aligned = serializeFileBlock({ ...base, align: 'center' })
    expect(aligned).toContain('"align":"center"')
    expect(parseFileBlockMarker(aligned)).toEqual({ ...base, align: 'center' })
  })

  it('renders empty, generic, transfer, and pdf previews through the block spec', async () => {
    const Render = (createFileBlock as any).render

    const { container, rerender } = render(
      <Render block={{ props: { url: '', name: '', size: 0, mimeType: '' } }} />
    )
    expect(
      screen.getByText('phaseF.componentsNoteContentAreaFileBlock.noFileAttached')
    ).toBeInTheDocument()

    rerender(
      <Render
        block={{
          props: {
            url: '/vault/manual.pdf',
            name: 'manual.pdf',
            size: 2048,
            mimeType: 'text/plain'
          }
        }}
      />
    )
    expect(screen.getByText('manual.pdf')).toBeInTheDocument()
    expect(screen.getByText('2.0 KB')).toBeInTheDocument()

    rerender(
      <Render
        block={{
          props: {
            url: 'memry-file://local/Users/kaan/vault/notes/voice.wav',
            name: 'voice.wav',
            size: 4096,
            mimeType: 'audio/wav'
          }
        }}
      />
    )
    const audio = container.querySelector('audio')
    expect(audio).toHaveAttribute('src', 'memry-file://local/Users/kaan/vault/notes/voice.wav')
    expect(audio).toHaveAttribute('controls')
    expect(screen.getByText('voice.wav')).toBeInTheDocument()
    expect(screen.queryByText('4.0 KB')).not.toBeInTheDocument()
    expect(container.querySelector('.file-audio a[download]')).toBeNull()

    // #2190: a video attachment plays inline instead of offering a download.
    rerender(
      <Render
        block={{
          props: {
            url: 'memry-file://local/Users/kaan/vault/notes/demo.mp4',
            name: 'demo.mp4',
            size: 8192,
            mimeType: 'video/mp4'
          }
        }}
      />
    )
    const video = container.querySelector('video')
    expect(video).toHaveAttribute('src', 'memry-file://local/Users/kaan/vault/notes/demo.mp4')
    expect(video).toHaveAttribute('controls')
    // Streamed through the Range-capable protocol handler, never preloaded whole.
    expect(video).toHaveAttribute('preload', 'metadata')
    expect(screen.getByText('demo.mp4')).toBeInTheDocument()
    expect(container.querySelector('.file-video a[download]')).toBeNull()

    rerender(
      <Render
        block={{
          props: {
            url: '/vault/manual.pdf',
            name: 'manual.pdf',
            size: 2048,
            mimeType: 'application/pdf'
          }
        }}
      />
    )
    expect((await screen.findAllByTestId('pdf-document')).length).toBeGreaterThan(0)
    fireEvent.click(screen.getAllByText('load pdf')[0])
    // Resize handle appears once the PDF has loaded.
    const resizeHandle = screen.getByRole('slider')
    expect(resizeHandle).toHaveAttribute(
      'aria-label',
      'phaseF.componentsNoteContentAreaFileBlock.resizePdf'
    )
    expect(resizeHandle).toHaveAttribute('aria-valuenow')
    // Faint at rest, not hidden: a hover-only handle is one most readers never
    // discover, which is how the embed came to be reported as unresizable.
    expect(resizeHandle.className).not.toContain('opacity-0')
    // Alignment controls render for a loaded PDF.
    expect(
      screen.getByLabelText('phaseF.componentsNoteContentAreaFileBlock.alignCenter')
    ).toBeInTheDocument()
    fireEvent.click(screen.getAllByText('break pdf')[0])
    expect(
      screen.getByText(/phaseF.componentsNoteContentAreaFileBlock.failedToLoadPdf/)
    ).toBeInTheDocument()
    // Handle is hidden while the error state is shown.
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('commits a resized width to the block prop via the editor', async () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    const block = {
      props: {
        url: '/vault/manual.pdf',
        name: 'manual.pdf',
        size: 2048,
        mimeType: 'application/pdf'
      }
    }

    render(<Render editor={{ updateBlock }} block={block} />)
    fireEvent.click((await screen.findAllByText('load pdf'))[0])

    const handle = screen.getByRole('slider')
    fireEvent.keyDown(handle, { key: 'ArrowRight' })

    expect(updateBlock).toHaveBeenCalledWith(block, {
      props: expect.objectContaining({ width: expect.any(Number) })
    })
    // The block content is a flex row: without full width the embed measures
    // its own (shrunk) card as the column and can never grow back.
    expect(handle.closest('.file-block')).toHaveClass('w-full')
  })

  it('scrolls continuously through a multi-page PDF and tracks the page', async () => {
    const Render = (createFileBlock as any).render

    render(
      <Render
        block={{
          props: {
            url: '/vault/manual.pdf',
            name: 'manual.pdf',
            size: 2048,
            mimeType: 'application/pdf'
          }
        }}
      />
    )
    fireEvent.click((await screen.findAllByText('load pdf'))[0])
    // The first page's aspect lands asynchronously from pdf.js.
    await screen.findByTestId('pdf-embed-sizer')

    // Both pages are in the same scroller — no button needed to reach page 2.
    expect(screen.getByText('page 1')).toBeInTheDocument()
    expect(screen.getByText('page 2')).toBeInTheDocument()
    expect(screen.getByText('1 / 2')).toBeInTheDocument()

    // The controls that used to be the only way through are gone.
    expect(screen.queryByLabelText('phaseF.componentsNoteContentAreaFileBlock.nextPage')).toBeNull()

    // Scrolling past the first page moves the indicator with the reader.
    scrollEmbedTo(pageOffset(2))
    expect(screen.getByText('2 / 2')).toBeInTheDocument()

    scrollEmbedTo(0)
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
  })

  it('keeps single-page PDFs chromeless (no page controls)', async () => {
    const Render = (createFileBlock as any).render
    mocks.pdfPageCount = 1

    render(
      <Render
        block={{
          props: {
            url: '/vault/manual.pdf',
            name: 'manual.pdf',
            size: 2048,
            mimeType: 'application/pdf'
          }
        }}
      />
    )
    fireEvent.click((await screen.findAllByText('load pdf'))[0])

    expect(screen.queryByText('1 / 1')).toBeNull()
    // The rest of the chrome-free embed still works.
    expect(screen.getByRole('slider')).toBeInTheDocument()
  })

  it('commits an alignment to the block prop via the editor', async () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    const block = {
      props: {
        url: '/vault/manual.pdf',
        name: 'manual.pdf',
        size: 2048,
        mimeType: 'application/pdf'
      }
    }

    render(<Render editor={{ updateBlock }} block={block} />)
    fireEvent.click((await screen.findAllByText('load pdf'))[0])
    fireEvent.click(screen.getByLabelText('phaseF.componentsNoteContentAreaFileBlock.alignRight'))

    expect(updateBlock).toHaveBeenCalledWith(block, {
      props: expect.objectContaining({ align: 'right' })
    })
  })
})

describe('FileBlock HTML embed (#1872)', () => {
  const HTML_URL = 'memry-file://local/Users/kaan/vault/attachments/n1/report.html'
  const htmlProps = (extra: Record<string, unknown> = {}) => ({
    url: HTML_URL,
    name: 'report.html',
    size: 1024,
    mimeType: 'text/html',
    ...extra
  })

  it('maps only vault memry-file URLs onto the sandboxed scheme', () => {
    expect(toHtmlEmbedUrl(HTML_URL)).toBe(
      'memry-html://local/Users/kaan/vault/attachments/n1/report.html'
    )
    expect(toHtmlEmbedUrl(`${HTML_URL}?v=2`)).toBe(
      'memry-html://local/Users/kaan/vault/attachments/n1/report.html?v=2'
    )
    expect(toHtmlEmbedUrl('https://example.com/report.html')).toBeNull()
    expect(toHtmlEmbedUrl('../attachments/n1/report.html')).toBeNull()
  })

  it('renders the file in a sandboxed frame that never shares an origin with the app', () => {
    const Render = (createFileBlock as any).render
    render(<Render block={{ props: htmlProps() }} />)

    const frame = screen.getByTestId('html-embed')
    expect(frame).toHaveAttribute(
      'src',
      'memry-html://local/Users/kaan/vault/attachments/n1/report.html'
    )
    const sandbox = frame.getAttribute('sandbox') ?? ''
    expect(sandbox.split(' ')).toContain('allow-scripts')
    // Same-origin + scripts would let the document lift its own sandbox.
    expect(sandbox).not.toContain('allow-same-origin')
    expect(sandbox).not.toContain('allow-top-navigation')
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
    expect(frame).toHaveStyle({ height: '480px' })
    expect(screen.getByText('report.html')).toBeInTheDocument()
    // The block content is a flex row: without full width the embed measures
    // its own card as the column and can neither grow nor align.
    expect(frame.closest('.file-block')).toHaveClass('w-full')
  })

  it('resizes width and height like the PDF embed, from the keyboard', () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    const block = { props: htmlProps({ width: 400, height: 300 }) }
    const { container } = render(<Render block={block} editor={{ updateBlock }} />)

    expect(screen.getByTestId('html-embed')).toHaveStyle({ height: '300px' })
    expect(container.querySelector('.file-html')).toHaveStyle({ width: '400px' })

    const handle = screen.getByRole('slider', {
      name: 'phaseF.componentsNoteContentAreaFileBlock.resizeHtml'
    })
    fireEvent.keyDown(handle, { key: 'ArrowDown' })
    expect(updateBlock).toHaveBeenLastCalledWith(block, {
      props: { ...block.props, width: 400, height: 320 }
    })
    fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true })
    expect(updateBlock).toHaveBeenLastCalledWith(block, {
      props: { ...block.props, width: 400, height: 200 }
    })
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(updateBlock).toHaveBeenLastCalledWith(block, {
      props: { ...block.props, width: 420, height: 300 }
    })
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true })
    expect(updateBlock).toHaveBeenLastCalledWith(block, {
      props: { ...block.props, width: 300, height: 300 }
    })
  })

  it('aligns the embed within the column', () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    const block = { props: htmlProps({ width: 400, align: 'center' }) }
    const { container } = render(<Render block={block} editor={{ updateBlock }} />)

    expect(container.querySelector('.file-html')).toHaveClass('ms-auto', 'me-auto')
    fireEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsNoteContentAreaFileBlock.alignRight' })
    )
    expect(updateBlock).toHaveBeenLastCalledWith(block, {
      props: { ...block.props, align: 'right' }
    })
  })

  it('abandons an interrupted drag instead of committing it', () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    render(<Render block={{ props: htmlProps({ height: 300 }) }} editor={{ updateBlock }} />)
    const handle = screen.getByRole('slider', {
      name: 'phaseF.componentsNoteContentAreaFileBlock.resizeHtml'
    })
    handle.setPointerCapture = vi.fn()
    handle.releasePointerCapture = vi.fn()

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 100 })
    expect(screen.getByTestId('html-embed')).toHaveStyle({ height: '400px' })

    fireEvent.pointerCancel(handle, { pointerId: 1 })
    expect(screen.getByTestId('html-embed')).toHaveStyle({ height: '300px' })
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 0, clientY: 100 })
    expect(updateBlock).not.toHaveBeenCalled()
  })

  it('falls back to the download card for a ref that is not a vault attachment', () => {
    const Render = (createFileBlock as any).render
    render(<Render block={{ props: htmlProps({ url: 'https://example.com/report.html' }) }} />)
    expect(screen.queryByTestId('html-embed')).toBeNull()
    expect(screen.getByText('report.html')).toBeInTheDocument()
  })
})

describe('FileBlock url resolution', () => {
  // #1488: attachments are stored as a ref relative to the note. The `file`
  // block is a custom spec, so BlockNote's own resolveFileUrl never reaches it
  // — without this the PDF viewer fetches `../attachments/...` against the
  // renderer's base URL and shows a broken card.
  const RELATIVE = '../attachments/note1/abc123-manual.pdf'
  const ABSOLUTE = 'memry-file://local/Users/me/vault/attachments/note1/abc123-manual.pdf'

  function renderBlock(url: string, resolveFileUrl?: (url: string) => Promise<string>) {
    const Render = (createFileBlock as any).render
    const block = {
      props: { url, name: 'manual.pdf', size: 2048, mimeType: 'application/pdf' }
    }
    const ui = <Render editor={{ updateBlock: vi.fn() }} block={block} />
    const result = render(
      resolveFileUrl ? (
        <NoteFileUrlProvider resolveFileUrl={resolveFileUrl}>{ui}</NoteFileUrlProvider>
      ) : (
        ui
      )
    )
    return { ...result, block }
  }

  it('renders a note-relative ref through the resolver', async () => {
    const { block } = renderBlock(RELATIVE, async () => ABSOLUTE)

    await vi.waitFor(() =>
      expect(screen.getByTestId('pdf-document')).toHaveAttribute('data-file', ABSOLUTE)
    )
    // Render-time only: writing the resolved URL back would serialize this
    // machine's vault path into the note's markdown — the bug itself.
    expect(block.props.url).toBe(RELATIVE)
  })

  it('renders an absolute URL on the first paint, with no resolver round trip', () => {
    const resolveFileUrl = vi.fn(async () => 'never used')
    renderBlock(ABSOLUTE, resolveFileUrl)

    expect(screen.getByTestId('pdf-document')).toHaveAttribute('data-file', ABSOLUTE)
    expect(resolveFileUrl).not.toHaveBeenCalled()
  })

  it('leaves the ref alone outside a provider rather than inventing a path', () => {
    // Read-only surfaces that render a file block without the editor's resolver
    // get the stored ref verbatim — the same "leave it alone" fallback the
    // resolver itself uses, not a guess at where the vault lives.
    renderBlock(RELATIVE)

    expect(screen.getByTestId('pdf-document')).toHaveAttribute('data-file', RELATIVE)
  })
})

describe('FileBlock missing attachment card (#1713)', () => {
  // The file is gone from disk and main's self-heal found no unique match:
  // the block must say which filename it expected instead of silently failing.
  const RELATIVE = '../attachments/note1/abc123-manual.pdf'

  function renderWithNoteId(resolveAttachment: ReturnType<typeof vi.fn>) {
    mocks.resolveAttachment.mockImplementation(resolveAttachment)
    const Render = (createFileBlock as any).render
    const block = {
      props: { url: RELATIVE, name: 'manual.pdf', size: 2048, mimeType: 'application/pdf' }
    }
    return render(
      <NoteFileUrlProvider resolveFileUrl={async (url) => url} noteId="note1">
        <Render editor={{ updateBlock: vi.fn() }} block={block} />
      </NoteFileUrlProvider>
    )
  }

  afterEach(() => {
    mocks.resolveAttachment.mockReset()
  })

  it('names the expected file when the attachment is gone and unhealable', async () => {
    const resolveAttachment = vi.fn().mockResolvedValue({
      absolutePath: '/vault/attachments/note1/abc123-manual.pdf',
      storedFilename: 'abc123-manual.pdf',
      exists: false
    })
    renderWithNoteId(resolveAttachment)

    expect(await screen.findByTestId('attachment-missing-card')).toBeInTheDocument()
    expect(resolveAttachment).toHaveBeenCalledWith('note1', RELATIVE)
    // The i18n mock returns raw keys; the expected-filename line is the
    // missingExpected key rendered next to the title.
    expect(screen.getByText(/missingExpected/)).toBeInTheDocument()
    expect(screen.queryByTestId('pdf-document')).not.toBeInTheDocument()
  })

  it('renders normally when the file exists (or was healed by main)', async () => {
    const resolveAttachment = vi.fn().mockResolvedValue({
      absolutePath: '/vault/attachments/note1/abc123-manual-v2.pdf',
      storedFilename: 'abc123-manual-v2.pdf',
      exists: true
    })
    renderWithNoteId(resolveAttachment)

    expect(await screen.findByTestId('pdf-document')).toBeInTheDocument()
    expect(resolveAttachment).toHaveBeenCalled()
    expect(screen.queryByTestId('attachment-missing-card')).not.toBeInTheDocument()
  })

  it('renders normally when the url cannot be resolved', async () => {
    const resolveAttachment = vi.fn().mockRejectedValue(new Error('invalid attachment path'))
    renderWithNoteId(resolveAttachment)

    expect(await screen.findByTestId('pdf-document')).toBeInTheDocument()
    expect(resolveAttachment).toHaveBeenCalled()
    expect(screen.queryByTestId('attachment-missing-card')).not.toBeInTheDocument()
  })
})

describe('FileBlock sync progress (#3535)', () => {
  // Main names each transfer's file vault-relative on its progress events; the
  // block finds its own by the path its url resolves to on this device.
  const RELATIVE = '../attachments/note1/abc123-manual.txt'

  function renderBlock(exists: boolean) {
    mocks.resolveAttachment.mockResolvedValue({
      absolutePath: 'C:\\vault\\attachments\\note1\\abc123-manual.txt',
      storedFilename: 'abc123-manual.txt',
      exists
    })
    const Render = (createFileBlock as any).render
    const block = {
      props: { url: RELATIVE, name: 'manual.txt', size: 2048, mimeType: 'text/plain' }
    }
    return render(
      <NoteFileUrlProvider resolveFileUrl={async (url) => url} noteId="note1">
        <Render editor={{ updateBlock: vi.fn() }} block={block} />
      </NoteFileUrlProvider>
    )
  }

  beforeEach(() => {
    mocks.syncState = { uploadProgress: {}, downloadProgress: {} }
  })

  afterEach(() => {
    mocks.resolveAttachment.mockReset()
  })

  it('shows the upload of its own file', async () => {
    mocks.syncState.uploadProgress = {
      'attachments/note1/abc123-manual.txt': { progress: 42, status: 'uploading' }
    }
    renderBlock(true)

    expect(
      await screen.findByText(
        'phaseF.componentsNoteContentAreaFileBlock.uploadProgress {"percent":42}'
      )
    ).toBeInTheDocument()
  })

  it('distinguishes encrypting from uploading across the upload phase transition', async () => {
    const key = 'attachments/note1/abc123-manual.txt'
    mocks.syncState.uploadProgress = {
      [key]: { progress: 0, status: 'hashing' }
    }
    const { rerender } = renderBlock(true)
    const Render = (createFileBlock as any).render
    const block = {
      props: { url: RELATIVE, name: 'manual.txt', size: 2048, mimeType: 'text/plain' }
    }
    const rerenderBlock = () =>
      rerender(
        <NoteFileUrlProvider resolveFileUrl={async (url) => url} noteId="note1">
          <Render editor={{ updateBlock: vi.fn() }} block={block} />
        </NoteFileUrlProvider>
      )

    expect(
      await screen.findByText(
        'phaseF.componentsNoteContentAreaFileBlock.hashProgress {"percent":0}'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/uploadProgress/)).not.toBeInTheDocument()

    mocks.syncState.uploadProgress = {
      [key]: { progress: 100, status: 'encrypting' }
    }
    rerenderBlock()
    expect(
      screen.getByText('phaseF.componentsNoteContentAreaFileBlock.encryptProgress {"percent":100}')
    ).toBeInTheDocument()
    expect(screen.queryByText(/uploadProgress/)).not.toBeInTheDocument()

    mocks.syncState.uploadProgress = {
      [key]: { progress: 50, status: 'uploading' }
    }
    rerenderBlock()
    expect(
      screen.getByText('phaseF.componentsNoteContentAreaFileBlock.uploadProgress {"percent":50}')
    ).toBeInTheDocument()
    expect(screen.queryByText(/encryptProgress/)).not.toBeInTheDocument()

    mocks.syncState.uploadProgress = {
      [key]: { progress: 100, status: 'completed' }
    }
    rerenderBlock()
    expect(
      screen.queryByText(/uploadProgress|encryptProgress|hashProgress/)
    ).not.toBeInTheDocument()
  })

  it('shows the download of its file over the not-yet-here card', async () => {
    mocks.syncState.downloadProgress = {
      'attachments/note1/abc123-manual.txt': { progress: 60, status: 'decrypting' }
    }
    renderBlock(false)

    expect(await screen.findByTestId('attachment-missing-card')).toBeInTheDocument()
    expect(
      screen.getByText('phaseF.componentsNoteContentAreaFileBlock.downloadProgress {"percent":60}')
    ).toBeInTheDocument()
  })

  it('ignores the transfer of another file whose name holds its name', async () => {
    mocks.syncState.uploadProgress = {
      'attachments/note2/xyz789-manual.txt': { progress: 42, status: 'uploading' }
    }
    renderBlock(true)

    await waitFor(() => expect(mocks.resolveAttachment).toHaveBeenCalled())
    expect(await screen.findByText('manual.txt')).toBeInTheDocument()
    expect(screen.queryByText(/uploadProgress/)).not.toBeInTheDocument()
  })

  it('names a failed download over the not-yet-here card', async () => {
    mocks.syncState.downloadProgress = {
      'attachments/note1/abc123-manual.txt': { progress: 30, status: 'failed' }
    }
    renderBlock(false)

    expect(await screen.findByTestId('attachment-missing-card')).toBeInTheDocument()
    expect(
      screen.getByText('phaseF.componentsNoteContentAreaFileBlock.transferFailed')
    ).toBeInTheDocument()
  })
})

describe('FileBlock rename (#1714)', () => {
  // A plain file card rather than a PDF: the menu button is in the card itself,
  // with no react-pdf load step in the way.
  const RELATIVE = '../attachments/note1/abc123-manual.txt'

  afterEach(() => {
    mocks.resolveAttachment.mockReset()
  })

  it('records the renamed url and name on the block', async () => {
    mocks.resolveAttachment.mockResolvedValue({
      absolutePath: '/vault/attachments/note1/abc123-manual.txt',
      storedFilename: 'abc123-manual.txt',
      exists: true
    })
    mocks.renameAttachment.mockResolvedValue({
      storedFilename: 'abc123-invoice.txt',
      url: '../attachments/note1/abc123-invoice.txt',
      name: 'invoice.txt'
    })

    const updateBlock = vi.fn()
    const block = {
      props: { url: RELATIVE, name: 'manual.txt', size: 2048, mimeType: 'text/plain' }
    }
    const Render = (createFileBlock as any).render
    render(
      <NoteFileUrlProvider resolveFileUrl={async (url) => url} noteId="note1">
        <Render editor={{ updateBlock }} block={block} />
      </NoteFileUrlProvider>
    )

    const user = userEvent.setup()
    const menuButtons = await screen.findAllByTestId('attachment-menu-button')
    await user.click(menuButtons[0])
    await user.click(
      await screen.findByRole('menuitem', { name: 'editor.attachmentRename.menuItem' })
    )
    await user.click(screen.getByRole('button', { name: 'editor.attachmentRename.confirm' }))

    // Main renamed the file already; the block recording it is what carries the
    // rename into the note — and from there to the other devices.
    await waitFor(() => {
      expect(updateBlock).toHaveBeenCalledWith(block, {
        props: expect.objectContaining({
          url: '../attachments/note1/abc123-invoice.txt',
          name: 'invoice.txt'
        })
      })
    })
  })
})

describe('PDF display mode (#2517)', () => {
  const pdfProps = {
    url: '/vault/manual.pdf',
    name: 'manual.pdf',
    size: 2048,
    mimeType: 'application/pdf'
  }

  it('renders a PDF with no display prop as the viewer, as older notes always did', () => {
    const Render = (createFileBlock as any).render
    render(<Render block={{ props: pdfProps }} />)

    expect(screen.getAllByTestId('pdf-document').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('pdf-link')).toBeNull()
  })

  it('renders a link-mode PDF as its file name with no viewer', () => {
    const Render = (createFileBlock as any).render
    render(<Render block={{ props: { ...pdfProps, display: 'link' } }} />)

    expect(screen.getByTestId('pdf-link')).toHaveTextContent('manual.pdf')
    expect(screen.queryByTestId('pdf-document')).toBeNull()
  })

  it('keeps display out of a non-PDF block', () => {
    const Render = (createFileBlock as any).render
    render(
      <Render
        block={{
          props: { ...pdfProps, mimeType: 'text/plain', display: 'link' }
        }}
      />
    )

    expect(screen.queryByTestId('pdf-link')).toBeNull()
  })

  it('switches a PDF to link mode from the block menu by writing the display prop', async () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    const block = { props: pdfProps }
    const user = userEvent.setup()

    render(<Render editor={{ updateBlock }} block={block} />)
    fireEvent.click(screen.getAllByText('load pdf')[0])
    await user.click(await screen.findByTestId('attachment-menu-button'))
    await user.click(await screen.findByText('editor.attachmentMenu.showAsLink'))

    expect(updateBlock).toHaveBeenCalledWith(block, {
      props: expect.objectContaining({ display: 'link' })
    })
  })

  it('switches a link back to the viewer from the block menu', async () => {
    const Render = (createFileBlock as any).render
    const updateBlock = vi.fn()
    const block = { props: { ...pdfProps, display: 'link' } }
    const user = userEvent.setup()

    render(<Render editor={{ updateBlock }} block={block} />)
    await user.click(screen.getByTestId('attachment-menu-button'))
    await user.click(await screen.findByText('editor.attachmentMenu.showAsEmbed'))

    expect(updateBlock).toHaveBeenCalledWith(block, {
      props: expect.objectContaining({ display: 'embed' })
    })
  })

  it('round-trips link mode through the marker', () => {
    const marker = serializeFileBlock({ ...pdfProps, display: 'link' })
    expect(parseFileBlockMarker(marker)).toEqual({ ...pdfProps, display: 'link' })
  })
})

describe('file block URLs the engine can load', () => {
  const root = document.documentElement
  const stored = (name: string): string => `memry-file://local/Users/kaan/vault/notes/${name}`

  afterEach(() => {
    root.removeAttribute('data-platform')
    delete window.__MEMRY_SHELL__
  })

  const show = (name: string, mimeType: string): HTMLElement => {
    const Render = (createFileBlock as any).render
    return render(<Render block={{ props: { url: stored(name), name, size: 1, mimeType } }} />)
      .container
  }

  it('streams audio, video and PDF from the loopback server, which has no response cap', () => {
    root.setAttribute('data-platform', 'win32')
    window.__MEMRY_SHELL__ = {
      maximizable: true,
      loopbackOrigin: 'http://127.0.0.1:4000',
      loopbackToken: 'tok'
    }
    const loopback = /^http:\/\/127\.0\.0\.1:4000\/m\/tok\/[A-Za-z0-9_-]+$/

    const audio = show('voice.wav', 'audio/wav').querySelector('audio')
    expect(audio?.getAttribute('src')).toMatch(loopback)

    const clip = show('demo.mp4', 'video/mp4')
    expect(clip.querySelector('video')?.getAttribute('src')).toMatch(loopback)
    expect(clip.querySelector('video source')?.getAttribute('src')).toMatch(loopback)

    // pdf.js asks for a PDF whole before any range, and the scheme answers a file over its
    // response cap 413, so a large PDF would never open from it.
    show('manual.pdf', 'application/pdf')
    expect(screen.getAllByTestId('pdf-document')[0].getAttribute('data-file')).toMatch(loopback)
  })

  it('falls back to the scheme host for a PDF while no loopback server is known', () => {
    root.setAttribute('data-platform', 'win32')
    show('manual.pdf', 'application/pdf')
    expect(screen.getAllByTestId('pdf-document')[0]).toHaveAttribute(
      'data-file',
      'https://memry-file.localhost/local/Users/kaan/vault/notes/manual.pdf'
    )
  })
})
