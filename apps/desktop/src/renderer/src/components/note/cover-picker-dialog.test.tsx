/**
 * The cover picker's tab row is the seam a new cover source plugs into, so the
 * tests pin what switching tabs does to the body and to the selection, not just
 * that a tab is highlighted.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VaultAttachmentEntry } from '@memry/contracts/notes-api'
import type { UnsplashPhoto } from '@memry/contracts/unsplash-api'
import { coverWashGradient } from '@memry/shared/cover-image'

const listVaultAttachments = vi.hoisted(() => vi.fn())
const insertExistingAttachment = vi.hoisted(() => vi.fn())
const uploadAttachment = vi.hoisted(() => vi.fn())
const downloadAttachmentFromUrl = vi.hoisted(() => vi.fn())
const unsplashSearch = vi.hoisted(() => vi.fn())
const unsplashDownload = vi.hoisted(() => vi.fn())

vi.mock('@/services/notes-service', () => ({
  notesService: {
    listVaultAttachments,
    insertExistingAttachment,
    uploadAttachment,
    downloadAttachmentFromUrl
  }
}))

vi.mock('@/hooks/use-vault', () => ({
  useVault: () => ({ vaultPath: '/vault' })
}))

vi.mock('@/services/unsplash-service', () => ({
  unsplashService: { search: unsplashSearch, download: unsplashDownload }
}))

import { COVER_PICKER_TABS, CoverPickerDialog } from './cover-picker-dialog'
import { noteCoverImageTarget } from './cover-image-target'

const NOTE_ID = 'nte_9f2c1a'

const PHOTO: VaultAttachmentEntry = {
  ownerNoteId: 'nte_other',
  ownerNoteTitle: 'Trips',
  filename: 'beach.png',
  displayName: 'beach.png',
  mimeType: 'image/png',
  size: 2048,
  type: 'image'
} as VaultAttachmentEntry

const NOT_AN_IMAGE: VaultAttachmentEntry = {
  ...PHOTO,
  filename: 'notes.pdf',
  displayName: 'notes.pdf',
  mimeType: 'application/pdf',
  type: 'file'
}

function renderPicker() {
  const onApply = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <CoverPickerDialog
      anchor={{ x: 0, y: 0 }}
      onOpenChange={onOpenChange}
      target={noteCoverImageTarget(NOTE_ID, 'Upload failed')}
      onApply={onApply}
    />
  )
  return { onApply, onOpenChange }
}

const UNSPLASH_PHOTO: UnsplashPhoto = {
  id: 'ph_1',
  thumbUrl: 'https://images.unsplash.com/photo-1?w=200',
  previewUrl: 'https://images.unsplash.com/photo-1?w=400',
  fullUrl: 'https://images.unsplash.com/photo-1?w=1080',
  downloadLocation: 'https://api.unsplash.com/photos/ph_1/download',
  authorName: 'Ada Lovelace',
  htmlUrl: 'https://unsplash.com/photos/ph_1',
  blurHash: null,
  width: 4000,
  height: 3000
}

const panel = () => screen.getByTestId('cover-picker-panel')

const PHOTO_SEARCH_DEBOUNCE_MS = 400

/**
 * The empty-query probe the dialog fires on open is free and sends nothing, so
 * the tests count real searches separately from it.
 */
const realSearches = () =>
  unsplashSearch.mock.calls.filter((call) => (call[0] as { query: string }).query !== '')

/** Searches for one exact term, ignoring the tab's own default-photos search. */
const searchesFor = (query: string) =>
  unsplashSearch.mock.calls.filter((call) => (call[0] as { query: string }).query === query)

/** Types into the palette's one search input and lets the debounce elapse. */
async function searchFor(text: string) {
  fireEvent.change(screen.getByTestId('cover-picker-search'), { target: { value: text } })
  await act(async () => {
    vi.advanceTimersByTime(PHOTO_SEARCH_DEBOUNCE_MS)
  })
}

async function openPhotosTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('tab', { name: 'Unsplash' }))
}

function photosUser() {
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}

beforeEach(() => {
  listVaultAttachments.mockReset().mockResolvedValue([PHOTO, NOT_AN_IMAGE])
  insertExistingAttachment
    .mockReset()
    .mockResolvedValue({ url: '../attachments/nte_other/beach.png' })
  uploadAttachment.mockReset()
  downloadAttachmentFromUrl
    .mockReset()
    .mockResolvedValue({ ok: true, ref: '../attachments/nte_9f2c1a/linked.jpg' })
  unsplashSearch
    .mockReset()
    .mockImplementation(({ query }: { query: string }) =>
      Promise.resolve(
        query
          ? { ok: true, photos: [UNSPLASH_PHOTO], rateLimitRemaining: 42 }
          : { ok: true, photos: [], rateLimitRemaining: null }
      )
    )
  unsplashDownload.mockReset().mockResolvedValue({
    ok: true,
    ref: '../attachments/nte_9f2c1a/ph_1.jpg',
    credit: { name: 'Ada Lovelace', url: 'https://unsplash.com/photos/ph_1' }
  })
})

describe('CoverPickerDialog tabs', () => {
  it('opens on washes with all twelve plus an upload tile and skips listing vault attachments', async () => {
    renderPicker()

    expect(panel()).toHaveAttribute('data-tab', 'washes')
    expect(screen.getAllByTestId('cover-picker-wash')).toHaveLength(12)
    expect(screen.getByTestId('cover-picker-upload')).toBeInTheDocument()
    await waitFor(() => expect(unsplashSearch).toHaveBeenCalledWith({ query: '' }))
    expect(listVaultAttachments).not.toHaveBeenCalled()
  })

  it('switches to the vault image list and back, fetching once and showing only images', async () => {
    const user = userEvent.setup()
    renderPicker()
    expect(listVaultAttachments).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(panel()).toHaveAttribute('data-tab', 'fromNote')
    expect(screen.queryByTestId('cover-picker-wash')).not.toBeInTheDocument()
    const rows = await screen.findAllByTestId('cover-picker-row')
    expect(listVaultAttachments).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(1)
    // A card like the Unsplash tiles: the image itself, captioned with the note
    // that owns it rather than the stored filename.
    expect(rows[0].querySelector('img')).toHaveAttribute(
      'src',
      'memry-file://local/vault/attachments/nte_other/beach.png'
    )
    expect(rows[0]).toHaveTextContent('Trips')

    await user.click(screen.getByRole('tab', { name: 'Washes' }))
    expect(panel()).toHaveAttribute('data-tab', 'washes')
    expect(screen.getAllByTestId('cover-picker-wash')).toHaveLength(12)

    // Returning to From note within the same open session reuses the loaded list.
    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(screen.getAllByTestId('cover-picker-row')).toHaveLength(1)
    expect(listVaultAttachments).toHaveBeenCalledTimes(1)
  })

  it('shows the upload tab as a single row', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByRole('tab', { name: 'Upload' }))
    expect(panel()).toHaveAttribute('data-tab', 'upload')
    expect(screen.getByTestId('cover-picker-upload')).toBeInTheDocument()
    expect(screen.queryByTestId('cover-picker-wash')).not.toBeInTheDocument()
  })

  it('marks exactly one tab selected and resets the selection when it changes', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(screen.getAllByTestId('cover-picker-wash')[2]).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    await user.click(screen.getByRole('tab', { name: 'Washes' }))

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'true',
      ...tabs.slice(1).map(() => 'false')
    ])
    expect(screen.getAllByTestId('cover-picker-wash')[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('offers a pasted link as a cover and saves it into the vault', async () => {
    const user = userEvent.setup()
    const { onApply, onOpenChange } = renderPicker()

    await user.click(screen.getByRole('tab', { name: 'Link' }))
    expect(screen.getByTestId('cover-picker-link-prompt')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('cover-picker-search'), {
      target: { value: 'https://example.com/harbour.jpg' }
    })
    await user.click(screen.getByTestId('cover-picker-link'))

    expect(downloadAttachmentFromUrl).toHaveBeenCalledWith(
      NOTE_ID,
      'https://example.com/harbour.jpg'
    )
    await waitFor(() =>
      expect(onApply).toHaveBeenCalledWith(
        { kind: 'image', ref: '../attachments/nte_9f2c1a/linked.jpg' },
        { reposition: false }
      )
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('keeps the dialog open and names the reason when a link cannot be saved', async () => {
    const user = userEvent.setup()
    downloadAttachmentFromUrl.mockResolvedValue({ ok: false, reason: 'not-an-image' })
    const { onApply, onOpenChange } = renderPicker()

    await user.click(screen.getByRole('tab', { name: 'Link' }))
    fireEvent.change(screen.getByTestId('cover-picker-search'), {
      target: { value: 'https://example.com/photo-page' }
    })
    await user.click(screen.getByTestId('cover-picker-link'))

    const message = await screen.findByTestId('cover-picker-link-error')
    expect(message).toHaveAttribute('data-reason', 'not-an-image')
    expect(message).not.toBeEmptyDOMElement()
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('keeps the rendered tab row in step with the exported table', () => {
    renderPicker()

    expect(screen.getAllByRole('tab')).toHaveLength(COVER_PICKER_TABS.length)
  })
})

describe('CoverPickerDialog apply', () => {
  it('applies a wash without reposition and closes', async () => {
    const user = userEvent.setup()
    const { onApply, onOpenChange } = renderPicker()

    await user.click(screen.getAllByTestId('cover-picker-wash')[0])

    expect(onApply).toHaveBeenCalledWith({ kind: 'wash', id: 'sage' }, { reposition: false })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('steps the wash grid a row at a time with arrow down', async () => {
    const user = userEvent.setup()
    const { onApply } = renderPicker()

    await user.keyboard('{ArrowDown}{Enter}')

    expect(onApply).toHaveBeenCalledWith({ kind: 'wash', id: 'ash' }, { reposition: false })
  })

  it('asks for reposition on cmd-enter over a vault image', async () => {
    const user = userEvent.setup()
    const { onApply } = renderPicker()

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    await screen.findByTestId('cover-picker-row')
    await user.keyboard('{Meta>}{Enter}{/Meta}')

    await waitFor(() =>
      expect(onApply).toHaveBeenCalledWith(
        { kind: 'image', ref: '../attachments/nte_other/beach.png' },
        { reposition: true }
      )
    )
  })

  it('paints each wash tile with its own gradient', () => {
    renderPicker()

    expect(screen.getAllByTestId('cover-picker-wash')[0]).toHaveStyle({
      backgroundImage: coverWashGradient('sage')
    })
  })

  it('reports an empty vault rather than an empty box', async () => {
    const user = userEvent.setup()
    listVaultAttachments.mockResolvedValue([])
    renderPicker()

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(await screen.findByTestId('cover-picker-empty')).toBeInTheDocument()
  })
})

describe('CoverPickerDialog photos', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens on washes and probes availability with a query that sends nothing', async () => {
    renderPicker()

    expect(panel()).toHaveAttribute('data-tab', 'washes')
    await waitFor(() => expect(unsplashSearch).toHaveBeenCalledWith({ query: '' }))
    expect(screen.getByRole('tab', { name: 'Unsplash' })).toBeInTheDocument()
    expect(realSearches()).toHaveLength(0)
  })

  it('keeps a local filter local, searching nothing while washes is the open tab', async () => {
    renderPicker()

    await searchFor('sage')
    await searchFor('sand')

    expect(realSearches()).toHaveLength(0)
    expect(screen.getAllByTestId('cover-picker-wash')).toHaveLength(1)
  })

  it('hides the photos tab for a build with no access key, before it can be reached', async () => {
    unsplashSearch.mockResolvedValue({ ok: false, reason: 'not-configured' })
    renderPicker()

    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Unsplash' })).toBeNull())
    expect(screen.getAllByRole('tab')).toHaveLength(COVER_PICKER_TABS.length - 1)
  })

  it('falls back off photos when a late probe says the tab does not exist', async () => {
    let answerProbe: (result: { ok: false; reason: 'not-configured' }) => void = () => {}
    unsplashSearch.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerProbe = resolve
        })
    )
    const user = photosUser()
    renderPicker()

    await openPhotosTab(user)
    expect(panel()).toHaveAttribute('data-tab', 'photos')

    await act(async () => {
      answerProbe({ ok: false, reason: 'not-configured' })
    })

    expect(panel()).toHaveAttribute('data-tab', 'washes')
    expect(screen.queryByRole('tab', { name: 'Unsplash' })).toBeNull()
  })

  it('searches once per settled query and serves a repeat from the cache', async () => {
    const user = photosUser()
    renderPicker()
    await openPhotosTab(user)

    fireEvent.change(screen.getByTestId('cover-picker-search'), { target: { value: 's' } })
    fireEvent.change(screen.getByTestId('cover-picker-search'), { target: { value: 'su' } })
    await searchFor('sunset')

    await waitFor(() => expect(searchesFor('sunset')).toHaveLength(1))
    expect(unsplashSearch).toHaveBeenCalledWith({ query: 'sunset', page: 1 })

    await searchFor('')
    await searchFor('sunset')
    expect(searchesFor('sunset')).toHaveLength(1)
  })

  it('fills the photos tab with a default set before anything is typed', async () => {
    const user = photosUser()
    renderPicker()
    await openPhotosTab(user)

    await act(async () => {
      vi.advanceTimersByTime(PHOTO_SEARCH_DEBOUNCE_MS)
    })

    expect(await screen.findByTestId('cover-picker-photo')).toBeInTheDocument()
    expect(realSearches()).toHaveLength(1)
    expect(screen.queryByTestId('cover-picker-photos-empty')).toBeNull()
  })

  it('hotlinks the thumbnail and counts the remaining rate limit', async () => {
    const user = photosUser()
    renderPicker()
    await openPhotosTab(user)
    await searchFor('sunset')

    const tile = await screen.findByTestId('cover-picker-photo')
    expect(tile.querySelector('img')).toHaveAttribute('src', UNSPLASH_PHOTO.thumbUrl)
    expect(screen.getByTestId('cover-picker-rate-limit')).toHaveTextContent('42')
  })

  it('marks a spent rate limit without hiding the tab', async () => {
    unsplashSearch.mockImplementation(({ query }: { query: string }) =>
      Promise.resolve(
        query
          ? { ok: true, photos: [UNSPLASH_PHOTO], rateLimitRemaining: 0 }
          : { ok: true, photos: [], rateLimitRemaining: null }
      )
    )
    const user = photosUser()
    renderPicker()
    await openPhotosTab(user)
    await searchFor('sunset')

    const counter = await screen.findByTestId('cover-picker-rate-limit')
    expect(counter.className).toContain('amber')
    expect(screen.getByRole('tab', { name: 'Unsplash' })).toBeInTheDocument()
  })

  it('downloads the picked photo and applies its ref and credit', async () => {
    const user = photosUser()
    const { onApply, onOpenChange } = renderPicker()
    await openPhotosTab(user)
    await searchFor('sunset')

    await user.click(await screen.findByTestId('cover-picker-photo'))

    await waitFor(() =>
      expect(unsplashDownload).toHaveBeenCalledWith({ noteId: NOTE_ID, photo: UNSPLASH_PHOTO })
    )
    expect(onApply).toHaveBeenCalledWith(
      { kind: 'image', ref: '../attachments/nte_9f2c1a/ph_1.jpg' },
      {
        reposition: false,
        credit: { name: 'Ada Lovelace', url: 'https://unsplash.com/photos/ph_1' }
      }
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('keeps the dialog open and names the reason when a download fails', async () => {
    const user = photosUser()
    unsplashDownload.mockResolvedValue({ ok: false, reason: 'write-failed' })
    const { onApply, onOpenChange } = renderPicker()
    await openPhotosTab(user)
    await searchFor('sunset')

    await user.click(await screen.findByTestId('cover-picker-photo'))

    const message = await screen.findByTestId('cover-picker-photos-error')
    expect(message).toHaveAttribute('data-reason', 'write-failed')
    expect(message).not.toBeEmptyDOMElement()
    expect(onApply).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('gives every failure reason its own line rather than one spinner', async () => {
    const user = photosUser()
    const seen = new Map<string, string>()

    for (const reason of ['offline', 'rate-limited', 'failed'] as const) {
      unsplashSearch.mockImplementation(({ query }: { query: string }) =>
        Promise.resolve(
          query ? { ok: false, reason } : { ok: true, photos: [], rateLimitRemaining: null }
        )
      )
      const { unmount } = render(
        <CoverPickerDialog
          anchor={{ x: 0, y: 0 }}
          onOpenChange={vi.fn()}
          target={noteCoverImageTarget(NOTE_ID, 'Upload failed')}
          onApply={vi.fn()}
        />
      )
      await openPhotosTab(user)
      await searchFor('sunset')

      const message = await screen.findByTestId('cover-picker-photos-error')
      expect(message).toHaveAttribute('data-reason', reason)
      expect(screen.queryByTestId('cover-picker-photos-searching')).toBeNull()
      seen.set(reason, message.textContent ?? '')
      unmount()
    }

    expect(new Set(seen.values()).size).toBe(3)
  })
})

describe('CoverPickerDialog surface', () => {
  it('stays open when a click outside never moves focus', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = renderPicker()

    await user.click(document.body)

    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(screen.getByTestId('cover-picker-dialog')).toBeInTheDocument()
  })

  it('closes when focus moves to something outside it', async () => {
    const { onOpenChange } = renderPicker()
    const outside = document.createElement('button')
    document.body.appendChild(outside)

    act(() => {
      outside.focus()
    })

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    outside.remove()
  })

  it('keeps the panel the same size across a tab switch', async () => {
    const user = userEvent.setup()
    renderPicker()

    const onWashes = panel().className
    expect(onWashes).toContain('h-[21rem]')

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(panel().className).toBe(onWashes)

    await user.click(screen.getByRole('tab', { name: 'Upload' }))
    expect(panel().className).toBe(onWashes)
  })
})

function makeVaultImages(count: number): VaultAttachmentEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    ownerNoteId: `nte_${String(i).padStart(4, '0')}`,
    ownerNoteTitle: `Note ${String(i).padStart(4, '0')}`,
    filename: `img-${String(i).padStart(4, '0')}.png`,
    displayName: `img-${String(i).padStart(4, '0')}.png`,
    mimeType: 'image/png',
    size: 4096 + i,
    type: 'image' as const,
    modifiedAt: '2026-09-10T00:00:00.000Z'
  }))
}

describe('CoverPickerDialog lazy vault load & virtualized fromNote grid', () => {
  it('never calls listVaultAttachments when user stays on washes, upload, or link', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByRole('tab', { name: 'Upload' }))
    await user.click(screen.getByRole('tab', { name: 'Link' }))
    await user.click(screen.getByRole('tab', { name: 'Washes' }))

    expect(listVaultAttachments).not.toHaveBeenCalled()
  })

  it('refreshes vault attachments on reopen after closing', async () => {
    const user = userEvent.setup()
    const target = noteCoverImageTarget(NOTE_ID, 'Upload failed')
    const onApply = vi.fn()
    const onOpenChange = vi.fn()
    const secondPhoto: VaultAttachmentEntry = {
      ...PHOTO,
      ownerNoteId: 'nte_new',
      ownerNoteTitle: 'Mountains',
      filename: 'peak.png',
      displayName: 'peak.png'
    }

    listVaultAttachments.mockResolvedValueOnce([PHOTO]).mockResolvedValueOnce([PHOTO, secondPhoto])

    const { rerender } = render(
      <CoverPickerDialog
        anchor={{ x: 0, y: 0 }}
        onOpenChange={onOpenChange}
        target={target}
        onApply={onApply}
      />
    )

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(await screen.findAllByTestId('cover-picker-row')).toHaveLength(1)
    expect(listVaultAttachments).toHaveBeenCalledTimes(1)

    // Close and reopen: still 1 call until user visits From note again.
    rerender(
      <CoverPickerDialog
        anchor={null}
        onOpenChange={onOpenChange}
        target={target}
        onApply={onApply}
      />
    )
    rerender(
      <CoverPickerDialog
        anchor={{ x: 0, y: 0 }}
        onOpenChange={onOpenChange}
        target={target}
        onApply={onApply}
      />
    )
    expect(listVaultAttachments).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(await screen.findAllByTestId('cover-picker-row')).toHaveLength(2)
    expect(listVaultAttachments).toHaveBeenCalledTimes(2)
  })

  it('cancels an in-flight vault attachment load on tab switch and fetches cleanly on re-entry', async () => {
    const user = userEvent.setup()
    let resolveFirst!: (rows: VaultAttachmentEntry[]) => void
    listVaultAttachments
      .mockImplementationOnce(
        () =>
          new Promise<VaultAttachmentEntry[]>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce([PHOTO])

    renderPicker()
    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(screen.getByTestId('cover-picker-from-note-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('cover-picker-empty')).toBeNull()

    // Leave before first request resolves; stale response must be ignored.
    await user.click(screen.getByRole('tab', { name: 'Washes' }))
    await act(async () => {
      resolveFirst([])
    })

    // Re-enter From note -> triggers a fresh fetch and shows the loaded image.
    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(await screen.findAllByTestId('cover-picker-row')).toHaveLength(1)
    expect(listVaultAttachments).toHaveBeenCalledTimes(2)
  })

  it('recovers from a vault attachment load error without a stuck spinner and retries on tab re-entry', async () => {
    const user = userEvent.setup()
    listVaultAttachments
      .mockRejectedValueOnce(new Error('disk offline'))
      .mockResolvedValueOnce([PHOTO])
    renderPicker()

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(await screen.findByTestId('cover-picker-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('cover-picker-from-note-loading')).toBeNull()
    expect(listVaultAttachments).toHaveBeenCalledTimes(1)

    // Switching away and back to From note retries cleanly after a transient error.
    await user.click(screen.getByRole('tab', { name: 'Washes' }))
    await user.click(screen.getByRole('tab', { name: 'From note' }))
    expect(await screen.findAllByTestId('cover-picker-row')).toHaveLength(1)
    expect(listVaultAttachments).toHaveBeenCalledTimes(2)
  })

  it('scrolls the highlighted tile back into view on same-row ArrowRight after scrolling away', async () => {
    listVaultAttachments.mockResolvedValue(makeVaultImages(500))

    const origScrollTo = HTMLElement.prototype.scrollTo
    HTMLElement.prototype.scrollTo = function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number
    ): void {
      const nextTop = typeof options === 'number' ? (y ?? 0) : (options?.top ?? this.scrollTop)
      this.scrollTop = Math.max(0, nextTop)
    }

    try {
      const user = userEvent.setup()
      renderPicker()

      await user.click(screen.getByRole('tab', { name: 'From note' }))
      await screen.findByTestId('cover-picker-from-note-virtual')

      const scrollPanel = panel()
      scrollPanel.scrollTop = 2000
      fireEvent.scroll(scrollPanel)
      expect(scrollPanel.scrollTop).toBe(2000)

      // Active tile is index 0 (row 0); ArrowRight moves to index 1 (still row 0) and scrolls row 0 back into view.
      await user.keyboard('{ArrowRight}')
      expect(scrollPanel.scrollTop).toBeLessThanOrEqual(8)
      const selectedTile = scrollPanel.querySelector<HTMLElement>(
        '[data-testid="cover-picker-row"][aria-selected="true"]'
      )
      expect(selectedTile).toHaveTextContent('Note 0001')
    } finally {
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })

  it('virtualizes a 500-image fromNote grid, navigates past the viewport with ArrowDown, and applies on Enter', async () => {
    const images = makeVaultImages(500)
    listVaultAttachments.mockResolvedValue(images)
    insertExistingAttachment.mockImplementation(
      (_noteId: string, ownerNoteId: string, filename: string) =>
        Promise.resolve({ url: `../attachments/${ownerNoteId}/${filename}` })
    )

    const user = userEvent.setup()
    const { onApply } = renderPicker()

    await user.click(screen.getByRole('tab', { name: 'From note' }))
    await screen.findByTestId('cover-picker-from-note-virtual')

    const rows = screen.getAllByTestId('cover-picker-row')
    const imgs = panel().querySelectorAll('img')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThanOrEqual(24)
    expect(imgs.length).toBe(rows.length)

    // ArrowDown 10 times steps 30 items down (row 10, index 30 — well past the 3-row viewport).
    for (let i = 0; i < 10; i++) {
      await user.keyboard('{ArrowDown}')
    }
    const selectedTile = panel().querySelector<HTMLElement>(
      '[data-testid="cover-picker-row"][aria-selected="true"]'
    )
    expect(selectedTile).not.toBeNull()
    expect(selectedTile).toHaveTextContent('Note 0030')

    // Filtering narrows cleanly and resets selection to the first match.
    fireEvent.change(screen.getByTestId('cover-picker-search'), { target: { value: 'Note 0499' } })
    expect(screen.queryByTestId('cover-picker-from-note-virtual')).toBeNull()
    const narrowed = screen.getAllByTestId('cover-picker-row')
    expect(narrowed).toHaveLength(1)
    expect(narrowed[0]).toHaveTextContent('Note 0499')

    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(onApply).toHaveBeenCalledWith(
        { kind: 'image', ref: '../attachments/nte_0499/img-0499.png' },
        { reposition: false }
      )
    )
  })
})
