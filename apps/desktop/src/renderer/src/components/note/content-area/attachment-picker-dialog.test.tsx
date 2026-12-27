/**
 * Tests for AttachmentPickerDialog (#2077, #2161).
 *
 * The dialog is the one surface every attachment command opens, so what is
 * asserted is both routes out of it: picking a stored file asks main for a
 * reference and uploads nothing, and uploading sends the bytes once. The kind
 * filter is asserted too — `/pdf` must not offer to reuse a PNG.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_VIRTUALIZE_THRESHOLD,
  AttachmentPickerDialog,
  MAX_ATTACHMENT_BYTES,
  attachmentKey,
  attachmentKindMatches,
  buildInsertedAttachmentBlock,
  describeAttachmentRejection,
  filterVaultAttachments
} from './attachment-picker-dialog'
import type { AttachmentKind } from './attachment-picker-dialog'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))

const { listVaultAttachments, insertExistingAttachment, uploadAttachment } = vi.hoisted(() => ({
  listVaultAttachments: vi.fn(),
  insertExistingAttachment: vi.fn(),
  uploadAttachment: vi.fn()
}))

// The dialog's whole reach into main is these three methods of the notes service.
vi.mock('@/services/notes-service', () => ({
  notesService: { listVaultAttachments, insertExistingAttachment, uploadAttachment }
}))

// cmdk keeps the highlighted row in view; jsdom has no scroller.
Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  toastError.mockReset()
  listVaultAttachments.mockReset()
  insertExistingAttachment.mockReset()
  uploadAttachment.mockReset()
})

const PDF = {
  ownerNoteId: 'note-a',
  ownerNoteTitle: 'Invoices',
  filename: 'k3f9x2-report.pdf',
  displayName: 'report.pdf',
  size: 2048,
  mimeType: 'application/pdf',
  type: 'file' as const,
  modifiedAt: '2026-09-10T00:00:00.000Z'
}

const PHOTO = {
  ...PDF,
  ownerNoteId: 'note-c',
  ownerNoteTitle: 'Trip',
  filename: 'aaaaaa-photo.png',
  displayName: 'photo.png',
  mimeType: 'image/png',
  type: 'image' as const
}

function renderDialog(
  kind: AttachmentKind = 'file',
  onInsert = vi.fn(),
  defaultPdfDisplay?: 'embed' | 'link'
): { onInsert: ReturnType<typeof vi.fn> } {
  render(
    <AttachmentPickerDialog
      open
      onOpenChange={vi.fn()}
      noteId="note-b"
      kind={kind}
      defaultPdfDisplay={defaultPdfDisplay}
      onInsert={onInsert}
    />
  )
  return { onInsert }
}

describe('filterVaultAttachments', () => {
  it('matches the file name and the owning note title, case-insensitively', () => {
    expect(filterVaultAttachments([PDF, PHOTO], 'REPORT')).toEqual([PDF])
    expect(filterVaultAttachments([PDF, PHOTO], 'trip')).toEqual([PHOTO])
    expect(filterVaultAttachments([PDF, PHOTO], '  ')).toEqual([PDF, PHOTO])
  })
})

describe('buildInsertedAttachmentBlock', () => {
  it('builds an image block for an image, keeping the name as the caption', () => {
    expect(
      buildInsertedAttachmentBlock({
        url: '../attachments/note-c/aaaaaa-photo.png',
        name: 'photo.png',
        size: 10,
        mimeType: 'image/png',
        type: 'image'
      })
    ).toEqual({
      type: 'image',
      props: {
        url: '../attachments/note-c/aaaaaa-photo.png',
        caption: 'photo.png',
        previewWidth: 600
      }
    })
  })

  it('builds a file block for everything else, carrying size and mime type', () => {
    expect(
      buildInsertedAttachmentBlock({
        url: '../attachments/note-a/k3f9x2-report.pdf',
        name: 'report.pdf',
        size: 2048,
        mimeType: 'application/pdf',
        type: 'file'
      })
    ).toEqual({
      type: 'file',
      props: {
        url: '../attachments/note-a/k3f9x2-report.pdf',
        name: 'report.pdf',
        size: 2048,
        mimeType: 'application/pdf'
      }
    })
  })
})

describe('PDF display choice (#2517)', () => {
  const pdfResult = {
    url: '../attachments/note-a/k3f9x2-report.pdf',
    name: 'report.pdf',
    filename: PDF.filename,
    ownerNoteId: 'note-a',
    size: 2048,
    mimeType: 'application/pdf',
    type: 'file' as const
  }

  it('writes link mode into a PDF block and leaves other files alone', () => {
    expect(buildInsertedAttachmentBlock({ ...pdfResult, display: 'link' }).props).toMatchObject({
      display: 'link'
    })
    expect(
      buildInsertedAttachmentBlock({ ...pdfResult, mimeType: 'text/plain', display: 'link' }).props
    ).not.toHaveProperty('display')
  })

  it('inserts the PDF as a link when the user picks Link', async () => {
    listVaultAttachments.mockResolvedValue([PDF])
    insertExistingAttachment.mockResolvedValue(pdfResult)
    const { onInsert } = renderDialog('pdf')

    fireEvent.click(await screen.findByText('editor.attachmentPicker.display.link'))
    fireEvent.click(await screen.findByTestId('attachment-picker-row'))

    await waitFor(() => expect(onInsert).toHaveBeenCalledWith({ ...pdfResult, display: 'link' }))
  })

  it('starts on the Settings default', async () => {
    listVaultAttachments.mockResolvedValue([PDF])
    insertExistingAttachment.mockResolvedValue(pdfResult)
    const { onInsert } = renderDialog('pdf', vi.fn(), 'link')

    fireEvent.click(await screen.findByTestId('attachment-picker-row'))

    await waitFor(() => expect(onInsert).toHaveBeenCalledWith({ ...pdfResult, display: 'link' }))
  })

  it('only offers the choice for PDFs', async () => {
    listVaultAttachments.mockResolvedValue([])
    renderDialog('image')
    await screen.findByTestId('attachment-picker-empty')

    expect(screen.queryByTestId('attachment-picker-display')).toBeNull()
  })
})

describe('attachmentKey', () => {
  it('keeps two same-named files in different folders distinct', () => {
    expect(attachmentKey({ ownerNoteId: 'a', filename: 'x.pdf' })).not.toBe(
      attachmentKey({ ownerNoteId: 'b', filename: 'x.pdf' })
    )
  })
})

describe('AttachmentPickerDialog', () => {
  it('lists what the vault stores, with the note that owns each file', async () => {
    listVaultAttachments.mockResolvedValue([PDF, PHOTO])
    renderDialog()

    const rows = await screen.findAllByTestId('attachment-picker-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('report.pdf')
    expect(rows[0]).toHaveTextContent('Invoices')
  })

  it('inserts a reference to the picked file without uploading anything', async () => {
    listVaultAttachments.mockResolvedValue([PDF])
    const result = {
      url: '../attachments/note-a/k3f9x2-report.pdf',
      name: 'report.pdf',
      filename: PDF.filename,
      ownerNoteId: 'note-a',
      size: 2048,
      mimeType: 'application/pdf',
      type: 'file' as const
    }
    insertExistingAttachment.mockResolvedValue(result)
    const { onInsert } = renderDialog()

    fireEvent.click(await screen.findByTestId('attachment-picker-row'))

    await waitFor(() => expect(onInsert).toHaveBeenCalledWith(result))
    expect(insertExistingAttachment).toHaveBeenCalledWith('note-b', 'note-a', PDF.filename)
    expect(uploadAttachment).not.toHaveBeenCalled()
  })

  it('narrows the list as the user types', async () => {
    listVaultAttachments.mockResolvedValue([PDF, PHOTO])
    renderDialog()
    await screen.findAllByTestId('attachment-picker-row')

    fireEvent.change(screen.getByTestId('attachment-picker-search'), {
      target: { value: 'photo' }
    })

    const rows = await screen.findAllByTestId('attachment-picker-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('photo.png')
  })

  it('reports a listing failure and shows nothing rather than a stale list', async () => {
    listVaultAttachments.mockRejectedValue(new Error('nope'))
    renderDialog()

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(screen.queryAllByTestId('attachment-picker-row')).toHaveLength(0)
  })

  it('reports an insert failure and leaves the note untouched', async () => {
    listVaultAttachments.mockResolvedValue([PDF])
    insertExistingAttachment.mockRejectedValue(new Error('gone'))
    const { onInsert } = renderDialog()

    fireEvent.click(await screen.findByTestId('attachment-picker-row'))

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(onInsert).not.toHaveBeenCalled()
  })

  it('shows the empty state when the vault has no attachments', async () => {
    listVaultAttachments.mockResolvedValue([])
    renderDialog()

    expect(await screen.findByTestId('attachment-picker-empty')).toHaveTextContent(
      'editor.attachmentPicker.empty.file'
    )
  })

  it('offers only the kind that was asked for, so /pdf never proposes a PNG', async () => {
    listVaultAttachments.mockResolvedValue([PDF, PHOTO])
    renderDialog('pdf')

    const rows = await screen.findAllByTestId('attachment-picker-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('report.pdf')
  })

  it('uploads a chosen file once and inserts what main stored', async () => {
    listVaultAttachments.mockResolvedValue([])
    uploadAttachment.mockResolvedValue({
      success: true,
      path: '../attachments/note-b/zzzzzz-slide.png',
      name: 'slide.png',
      size: 12,
      mimeType: 'image/png',
      type: 'image'
    })
    const { onInsert } = renderDialog('image')

    fireEvent.change(screen.getByTestId('attachment-picker-file-input'), {
      target: { files: [new File(['x'], 'slide.png', { type: 'image/png' })] }
    })

    await waitFor(() =>
      expect(onInsert).toHaveBeenCalledWith({
        url: '../attachments/note-b/zzzzzz-slide.png',
        name: 'slide.png',
        size: 12,
        mimeType: 'image/png',
        type: 'image'
      })
    )
    expect(uploadAttachment).toHaveBeenCalledTimes(1)
    expect(insertExistingAttachment).not.toHaveBeenCalled()
  })

  it('reports a failed upload and inserts nothing', async () => {
    listVaultAttachments.mockResolvedValue([])
    uploadAttachment.mockResolvedValue({ success: false, error: 'too big' })
    const { onInsert } = renderDialog('file')

    fireEvent.change(screen.getByTestId('attachment-picker-file-input'), {
      target: { files: [new File(['x'], 'huge.zip', { type: 'application/zip' })] }
    })

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(onInsert).not.toHaveBeenCalled()
  })

  it('#2190: refuses an unplayable video at pick time, before any upload', async () => {
    listVaultAttachments.mockResolvedValue([])
    const { onInsert } = renderDialog('media')

    fireEvent.change(screen.getByTestId('attachment-picker-file-input'), {
      target: { files: [new File(['x'], 'holiday.avi', { type: 'video/x-msvideo' })] }
    })

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('editor.attachmentPicker.unsupportedVideo')
    )
    expect(uploadAttachment).not.toHaveBeenCalled()
    expect(onInsert).not.toHaveBeenCalled()
  })

  it('#2190: accepts a playable video and uploads it once', async () => {
    listVaultAttachments.mockResolvedValue([])
    uploadAttachment.mockResolvedValue({
      success: true,
      path: '../attachments/note-b/aaaaaa-demo.mp4',
      name: 'demo.mp4',
      size: 12,
      mimeType: 'video/mp4',
      type: 'file'
    })
    const { onInsert } = renderDialog('media')

    fireEvent.change(screen.getByTestId('attachment-picker-file-input'), {
      target: { files: [new File(['x'], 'demo.mp4', { type: 'video/mp4' })] }
    })

    await waitFor(() => expect(onInsert).toHaveBeenCalled())
    expect(uploadAttachment).toHaveBeenCalledTimes(1)
  })
})

describe('describeAttachmentRejection (#2190)', () => {
  const t = (key: string): string => key

  function fileOfSize(name: string, type: string, size: number): File {
    const file = new File(['x'], name, { type })
    // jsdom sizes a File from its parts; the cap needs a file bigger than any
    // buffer worth allocating in a test.
    Object.defineProperty(file, 'size', { value: size })
    return file
  }

  it('accepts the containers Chromium can play', () => {
    for (const name of ['clip.mp4', 'clip.webm', 'clip.MOV']) {
      expect(describeAttachmentRejection({ name, size: 10, type: 'video/mp4' }, t)).toBeNull()
    }
  })

  it('names the supported formats when the container cannot play', () => {
    expect(
      describeAttachmentRejection({ name: 'clip.mkv', size: 10, type: 'video/x-matroska' }, t)
    ).toBe('editor.attachmentPicker.unsupportedVideo')
  })

  it('rejects anything over the attachment size ceiling', () => {
    expect(
      describeAttachmentRejection(fileOfSize('big.mp4', 'video/mp4', MAX_ATTACHMENT_BYTES + 1), t)
    ).toBe('editor.attachmentPicker.tooLarge')
    expect(
      describeAttachmentRejection(fileOfSize('ok.mp4', 'video/mp4', MAX_ATTACHMENT_BYTES), t)
    ).toBeNull()
  })

  it('keeps the OS dialog filter in step with what is actually accepted', () => {
    // `video/*` here would let the user pick a file the vault then refuses.
    expect(ATTACHMENT_ACCEPT.media).toBe(
      'image/*,audio/*,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov'
    )
  })
})

describe('attachmentKindMatches', () => {
  it('splits media from the rest of the files, which `entry.type` cannot', () => {
    expect(attachmentKindMatches('video/mp4', 'media')).toBe(true)
    expect(attachmentKindMatches('audio/mpeg', 'media')).toBe(true)
    expect(attachmentKindMatches('image/png', 'media')).toBe(true)
    expect(attachmentKindMatches('application/pdf', 'media')).toBe(false)
    expect(attachmentKindMatches('video/mp4', 'image')).toBe(false)
    expect(attachmentKindMatches('APPLICATION/PDF', 'pdf')).toBe(true)
    expect(attachmentKindMatches('application/zip', 'file')).toBe(true)
  })

  it('#1872: narrows /html to html documents', () => {
    expect(attachmentKindMatches('text/html', 'html')).toBe(true)
    expect(attachmentKindMatches('text/plain', 'html')).toBe(false)
    expect(attachmentKindMatches('text/html', 'media')).toBe(false)
    expect(ATTACHMENT_ACCEPT.html).toBe('text/html,.html,.htm')
  })
})

function makeAttachments(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ownerNoteId: `note-${String(i).padStart(4, '0')}`,
    ownerNoteTitle: `Note ${String(i).padStart(4, '0')}`,
    filename: `hash-${String(i).padStart(4, '0')}-doc.pdf`,
    displayName: `doc-${String(i).padStart(4, '0')}.pdf`,
    size: 1024 + i,
    mimeType: 'application/pdf',
    type: 'file' as const,
    modifiedAt: '2026-09-10T00:00:00.000Z'
  }))
}

describe('AttachmentPickerDialog virtualization', () => {
  it('renders inline at or below the threshold and virtualizes above it with ARIA setsize/posinset', async () => {
    listVaultAttachments.mockResolvedValue(makeAttachments(ATTACHMENT_VIRTUALIZE_THRESHOLD))
    const { unmount } = render(
      <AttachmentPickerDialog
        open
        onOpenChange={vi.fn()}
        noteId="note-b"
        kind="file"
        onInsert={vi.fn()}
      />
    )

    const inlineRows = await screen.findAllByTestId('attachment-picker-row')
    expect(inlineRows).toHaveLength(ATTACHMENT_VIRTUALIZE_THRESHOLD)
    expect(screen.queryByTestId('attachment-picker-virtual')).toBeNull()
    unmount()

    listVaultAttachments.mockResolvedValue(makeAttachments(500))
    renderDialog('file')
    await screen.findByTestId('attachment-picker-virtual')

    const virtualRows = screen.getAllByTestId('attachment-picker-row')
    expect(virtualRows.length).toBeGreaterThan(0)
    expect(virtualRows.length).toBeLessThan(30)
    expect(virtualRows[0]).toHaveAttribute('aria-setsize', '500')
    expect(virtualRows[0]).toHaveAttribute('aria-posinset', '1')
  })

  it('navigates across upload and 500 virtualized items with ArrowDown/ArrowUp/Home/End and Enter', async () => {
    const entries = makeAttachments(500)
    listVaultAttachments.mockResolvedValue(entries)
    const last = entries[499]
    const insertResult = {
      url: `../attachments/${last.ownerNoteId}/${last.filename}`,
      name: last.displayName,
      filename: last.filename,
      ownerNoteId: last.ownerNoteId,
      size: last.size,
      mimeType: last.mimeType,
      type: 'file' as const
    }
    insertExistingAttachment.mockResolvedValue(insertResult)

    const viewportHeight = 384
    const containerOffset = 96
    const rowHeight = 36
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origScrollTo = HTMLElement.prototype.scrollTo

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.hasAttribute('cmdk-list')) {
        return {
          top: 100,
          bottom: 100 + viewportHeight,
          left: 0,
          right: 560,
          width: 560,
          height: viewportHeight,
          x: 0,
          y: 100,
          toJSON: () => {}
        }
      }
      if (this.dataset.testid === 'attachment-picker-virtual') {
        const scroller = this.closest<HTMLElement>('[cmdk-list]')
        const top = 100 + containerOffset - (scroller?.scrollTop ?? 0)
        return {
          top,
          bottom: top + 500 * rowHeight,
          left: 0,
          right: 560,
          width: 560,
          height: 500 * rowHeight,
          x: 0,
          y: top,
          toJSON: () => {}
        }
      }
      return origGetRect.call(this)
    }

    HTMLElement.prototype.scrollTo = function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number
    ): void {
      const nextTop = typeof options === 'number' ? (y ?? 0) : (options?.top ?? this.scrollTop)
      this.scrollTop = Math.max(0, nextTop)
    }

    try {
      const { onInsert } = renderDialog('file')
      await screen.findByTestId('attachment-picker-virtual')

      const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
      Object.defineProperty(cmdkList, 'clientHeight', { configurable: true, value: viewportHeight })
      Object.defineProperty(cmdkList, 'scrollHeight', {
        configurable: true,
        value: containerOffset + 500 * rowHeight + 6
      })

      const searchInput = screen.getByTestId('attachment-picker-search')
      const selected = () =>
        document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')

      // Initial selection lands on the upload row.
      expect(selected()).toHaveAttribute('data-testid', 'attachment-picker-upload')

      // Step down from upload into item 0 and past the 384px viewport fold to item 14.
      for (let i = 0; i < 15; i++) {
        fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
      }
      expect(selected()).toHaveTextContent('doc-0014.pdf')
      expect(selected()).toHaveAttribute('aria-posinset', '15')
      expect(cmdkList.scrollTop + viewportHeight).toBeGreaterThanOrEqual(
        containerOffset + 15 * rowHeight + 6
      )

      // Home returns to upload and scrolls back to top.
      fireEvent.keyDown(searchInput, { key: 'Home' })
      expect(selected()).toHaveAttribute('data-testid', 'attachment-picker-upload')
      expect(cmdkList.scrollTop).toBe(0)

      // ArrowDown then ArrowUp returns cleanly from item 0 to upload.
      fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
      expect(selected()).toHaveTextContent('doc-0000.pdf')
      fireEvent.keyDown(searchInput, { key: 'ArrowUp' })
      expect(selected()).toHaveAttribute('data-testid', 'attachment-picker-upload')

      // End jumps to the 500th vault attachment (index 499) and Enter inserts it.
      fireEvent.keyDown(searchInput, { key: 'End' })
      expect(selected()).toHaveTextContent('doc-0499.pdf')
      expect(selected()).toHaveAttribute('aria-posinset', '500')
      expect(selected()).toHaveAttribute('aria-setsize', '500')

      fireEvent.keyDown(searchInput, { key: 'Enter' })
      await waitFor(() => expect(onInsert).toHaveBeenCalledWith(insertResult))
      expect(insertExistingAttachment).toHaveBeenCalledWith(
        'note-b',
        last.ownerNoteId,
        last.filename
      )
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })

  it('resets scroll position when narrowing from 500 attachments to inline and widening back', async () => {
    listVaultAttachments.mockResolvedValue(makeAttachments(500))
    renderDialog('file')
    await screen.findByTestId('attachment-picker-virtual')

    const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
    cmdkList.scrollTop = 4000
    fireEvent.scroll(cmdkList)

    const searchInput = screen.getByTestId('attachment-picker-search')
    fireEvent.change(searchInput, { target: { value: 'doc-049' } })

    expect(screen.queryByTestId('attachment-picker-virtual')).toBeNull()
    expect(screen.getAllByTestId('attachment-picker-row')).toHaveLength(10)
    expect(cmdkList.scrollTop).toBe(0)

    fireEvent.change(searchInput, { target: { value: 'no-such-file' } })
    expect(screen.getByTestId('attachment-picker-empty')).toBeInTheDocument()

    fireEvent.change(searchInput, { target: { value: '' } })
    await screen.findByTestId('attachment-picker-virtual')
    expect(cmdkList.scrollTop).toBe(0)
  })

  it('resets active selection and clears pinned navRequest index when filtering while scrolled down', async () => {
    listVaultAttachments.mockResolvedValue(makeAttachments(500))
    renderDialog('file')
    await screen.findByTestId('attachment-picker-virtual')

    const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
    const searchInput = screen.getByTestId('attachment-picker-search')
    const selected = () => document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')

    // Step from __upload__ to doc-0050.pdf (index 50).
    for (let i = 0; i < 51; i++) {
      fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
    }
    expect(selected()).toHaveTextContent('doc-0050.pdf')

    // Filter to 100 items (still virtualized): scroll, selection, and pinned index all reset.
    fireEvent.change(searchInput, { target: { value: 'doc-00' } })
    expect(screen.getByTestId('attachment-picker-virtual')).toBeInTheDocument()
    expect(cmdkList.scrollTop).toBe(0)
    expect(selected()).toHaveAttribute('data-testid', 'attachment-picker-upload')
    expect(
      screen.getByTestId('attachment-picker-virtual').querySelector('[data-index="50"]')
    ).toBeNull()
  })

  it('keeps virtualizer scrollOffset synced on End -> Home -> ArrowDown without scrolling upload out of view', async () => {
    listVaultAttachments.mockResolvedValue(makeAttachments(500))

    const viewportHeight = 384
    const containerOffset = 96
    const rowHeight = 36
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origScrollTo = HTMLElement.prototype.scrollTo

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.hasAttribute('cmdk-list')) {
        return {
          top: 100,
          bottom: 100 + viewportHeight,
          left: 0,
          right: 560,
          width: 560,
          height: viewportHeight,
          x: 0,
          y: 100,
          toJSON: () => {}
        }
      }
      if (this.dataset.testid === 'attachment-picker-virtual') {
        const scroller = this.closest<HTMLElement>('[cmdk-list]')
        const top = 100 + containerOffset - (scroller?.scrollTop ?? 0)
        return {
          top,
          bottom: top + 500 * rowHeight,
          left: 0,
          right: 560,
          width: 560,
          height: 500 * rowHeight,
          x: 0,
          y: top,
          toJSON: () => {}
        }
      }
      return origGetRect.call(this)
    }

    HTMLElement.prototype.scrollTo = function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number
    ): void {
      const nextTop = typeof options === 'number' ? (y ?? 0) : (options?.top ?? this.scrollTop)
      this.scrollTop = Math.max(0, nextTop)
    }

    try {
      renderDialog('file')
      await screen.findByTestId('attachment-picker-virtual')

      const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
      Object.defineProperty(cmdkList, 'clientHeight', { configurable: true, value: viewportHeight })
      Object.defineProperty(cmdkList, 'scrollHeight', {
        configurable: true,
        value: containerOffset + 500 * rowHeight + 6
      })

      const searchInput = screen.getByTestId('attachment-picker-search')
      const selected = () =>
        document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')

      // Jump to bottom -> Home -> ArrowDown to item 0: scrollTop must stay 0 so upload + item 0 remain visible.
      fireEvent.keyDown(searchInput, { key: 'End' })
      expect(selected()).toHaveTextContent('doc-0499.pdf')
      expect(cmdkList.scrollTop).toBeGreaterThan(0)

      fireEvent.keyDown(searchInput, { key: 'Home' })
      expect(selected()).toHaveAttribute('data-testid', 'attachment-picker-upload')
      expect(cmdkList.scrollTop).toBe(0)

      fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
      expect(selected()).toHaveTextContent('doc-0000.pdf')
      expect(cmdkList.scrollTop).toBe(0)
      expect(
        screen.getByTestId('attachment-picker-virtual').querySelector('[data-index="0"]')
      ).not.toBeNull()
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })
})
