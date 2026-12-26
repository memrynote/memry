import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoteUpdateResponse } from '@memry/contracts/notes-api'

const {
  mutateAsyncMock,
  trackTelemetryMock,
  trackRendererErrorMock,
  toastErrorMock,
  registerPendingSaveMock,
  unregisterPendingSaveMock
} = vi.hoisted(() => ({
  mutateAsyncMock: vi.fn(),
  trackTelemetryMock: vi.fn(),
  trackRendererErrorMock: vi.fn(),
  toastErrorMock: vi.fn(),
  registerPendingSaveMock: vi.fn(),
  unregisterPendingSaveMock: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: toastErrorMock, success: vi.fn() }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNote: (noteId: string | null) => ({
    note: noteId ? { id: noteId, title: 'Note', path: 'note.md', content: 'initial' } : null,
    isFetching: false,
    isFetchedAfterMount: true
  }),
  useNoteMutations: () => ({
    updateNote: { mutateAsync: mutateAsyncMock }
  })
}))

vi.mock('@/services/notes-service', () => ({
  notesService: { get: vi.fn().mockResolvedValue(null) },
  onNoteEventsDropped: () => () => {},
  onNoteUpdated: () => () => {}
}))

vi.mock('@/services/tauri-event', () => ({
  subscribeToEvents: () => () => {}
}))

vi.mock('@/lib/save-registry', () => ({
  registerPendingSave: registerPendingSaveMock,
  unregisterPendingSave: unregisterPendingSaveMock
}))

vi.mock('@/lib/telemetry', () => ({
  trackTelemetry: trackTelemetryMock
}))

vi.mock('@/lib/telemetry-diagnostics', () => ({
  trackRendererError: trackRendererErrorMock
}))

vi.mock('@/lib/vault-locks-store', () => ({
  useIsNoteLocked: () => false
}))

vi.mock('@/lib/excluded-notes-store', () => ({
  useIsNoteExcluded: () => false
}))

vi.mock('./use-replaced-outside-edit', () => ({
  useReplacedOutsideEdit: () => ({
    holds: () => false,
    held: vi.fn(),
    saved: () => false,
    take: () => undefined
  })
}))

import { useNoteBody } from './use-note-body'

describe('useNoteBody telemetry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mutateAsyncMock.mockReset()
    trackTelemetryMock.mockReset()
    trackRendererErrorMock.mockReset()
    toastErrorMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('tracks note_page_save error and note_save_failed -> note_save_recovered on retry', async () => {
    const refused: NoteUpdateResponse = {
      success: false,
      note: null,
      code: 'disk_full',
      error: 'Disk full: /private/CanaryTitle.md'
    }
    const succeeded: NoteUpdateResponse = {
      success: true,
      note: null,
      savedContent: 'edited again'
    }
    mutateAsyncMock.mockResolvedValueOnce(refused).mockResolvedValueOnce(succeeded)

    const { result } = renderHook(() =>
      useNoteBody('note-1', {
        surface: 'note-page',
        showVersionHistory: vi.fn()
      })
    )

    act(() => {
      result.current.onMarkdownChange('edited once')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100)
    })

    expect(trackRendererErrorMock).toHaveBeenCalledWith(
      'note_page_save',
      expect.objectContaining({ code: 'disk_full', message: 'Note save failed' })
    )
    const episode = trackTelemetryMock.mock.calls[0]?.[1]?.metrics?.value
    expect(episode).toEqual(expect.any(Number))
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'note_save_failed',
      expect.objectContaining({
        surface: 'notes',
        action: 'save_failed',
        source: 'note_page_save',
        result: 'failed',
        errorCode: 'disk_full',
        dimensions: {
          save_stage: 'ipc_update',
          recovery_state: 'pending_local'
        }
      })
    )

    act(() => {
      result.current.onMarkdownChange('edited again')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100)
    })

    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'note_save_recovered',
      expect.objectContaining({
        surface: 'notes',
        action: 'save_recovered',
        metrics: { value: episode },
        source: 'note_page_save',
        result: 'success',
        dimensions: {
          save_stage: 'ipc_update',
          recovery_state: 'recovered_after_retry'
        }
      })
    )
  })

  it('emits note_save_failed with unresolved state when a detached flush fails on unmount', async () => {
    mutateAsyncMock.mockRejectedValueOnce(new Error('vault closed'))

    const { result, unmount } = renderHook(() =>
      useNoteBody('note-2', {
        surface: 'note-page',
        showVersionHistory: vi.fn()
      })
    )

    act(() => {
      result.current.onMarkdownChange('unsaved before close')
    })
    act(() => {
      unmount()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(trackRendererErrorMock).toHaveBeenCalledWith('note_page_save', expect.any(Error))
    expect(trackTelemetryMock).toHaveBeenCalledWith(
      'note_save_failed',
      expect.objectContaining({
        surface: 'notes',
        source: 'note_page_save',
        result: 'failed',
        dimensions: {
          save_stage: 'ipc_update',
          recovery_state: 'unresolved'
        }
      })
    )
  })
})
