import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NoteFilesDownloadNotice } from './note-files-download-notice'

type Result = { success: boolean; error?: string; retry?: 'now' | 'whenSyncRuns' | 'none' }

const downloadNoteFiles = vi.fn<(noteId: string) => Promise<Result>>()
let syncStatusListeners: (() => void)[] = []

vi.mock('@/services/sync-service', () => ({
  syncService: { downloadNoteFiles: (noteId: string) => downloadNoteFiles(noteId) },
  onSyncStatusChanged: (listener: () => void): (() => void) => {
    syncStatusListeners.push(listener)
    return () => {
      syncStatusListeners = syncStatusListeners.filter((l) => l !== listener)
    }
  }
}))

const syncStatusChanges = (): void =>
  act(() => {
    for (const listener of syncStatusListeners) listener()
  })

describe('NoteFilesDownloadNotice', () => {
  beforeEach(() => {
    downloadNoteFiles.mockReset()
    syncStatusListeners = []
  })

  it('asks for the note files and shows nothing when they arrive', async () => {
    downloadNoteFiles.mockResolvedValue({ success: true })

    const { container } = render(<NoteFilesDownloadNotice noteId="note-1" />)

    await vi.waitFor(() => expect(downloadNoteFiles).toHaveBeenCalledWith('note-1'))
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the failure and downloads again on Try again', async () => {
    downloadNoteFiles.mockResolvedValueOnce({ success: false, error: 'R2 unavailable' })
    let finish: (result: Result) => void = () => undefined
    downloadNoteFiles.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )

    render(<NoteFilesDownloadNotice noteId="note-1" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't download this note's files: R2 unavailable"
    )
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(screen.getByRole('status')).toHaveTextContent("Downloading this note's files…")
    expect(screen.queryByRole('alert')).toBeNull()
    expect(downloadNoteFiles).toHaveBeenCalledTimes(2)

    finish({ success: true })
    await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('offers no Try again for a file the server no longer has', async () => {
    downloadNoteFiles.mockResolvedValue({
      success: false,
      error: 'errors:attachment.downloadGone',
      retry: 'none'
    })

    render(<NoteFilesDownloadNotice noteId="note-1" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't download this note's files: This file is no longer on the sync server."
    )
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    syncStatusChanges()
    expect(downloadNoteFiles).toHaveBeenCalledTimes(1)
  })

  // A note restored at launch opens before sync runs.
  it('downloads the files once sync runs, with no click', async () => {
    downloadNoteFiles.mockResolvedValueOnce({
      success: false,
      error: 'errors:attachment.downloadNeedsSync',
      retry: 'whenSyncRuns'
    })
    downloadNoteFiles.mockResolvedValueOnce({ success: true })

    render(<NoteFilesDownloadNotice noteId="note-1" />)

    expect(await screen.findByRole('alert')).toHaveTextContent("Sync isn't running")
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    syncStatusChanges()

    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(downloadNoteFiles).toHaveBeenCalledTimes(2)
  })

  it('asks again on a sync pass, for a file a pull adds to the open note', async () => {
    downloadNoteFiles.mockResolvedValue({ success: true })
    render(<NoteFilesDownloadNotice noteId="note-1" />)
    await vi.waitFor(() => expect(downloadNoteFiles).toHaveBeenCalledTimes(1))
    await act(async () => undefined)

    syncStatusChanges()

    expect(downloadNoteFiles).toHaveBeenCalledTimes(2)
  })

  it('leaves a failure Try again settles to the click', async () => {
    downloadNoteFiles.mockResolvedValueOnce({ success: false, error: 'R2 unavailable' })
    render(<NoteFilesDownloadNotice noteId="note-1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('R2 unavailable')

    syncStatusChanges()

    expect(downloadNoteFiles).toHaveBeenCalledTimes(1)
  })
})
