import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoteWithProperties } from './use-folder-view'
import { useFolderNoteIcons } from './use-folder-note-icons'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const makeNote = (id: string, overrides: Partial<NoteWithProperties> = {}): NoteWithProperties => ({
  id,
  path: `notes/${id}.md`,
  title: id,
  emoji: null,
  iconColor: null,
  folder: '',
  tags: [],
  created: '2026-01-01T00:00:00.000Z',
  modified: '2026-01-01T00:00:00.000Z',
  wordCount: 0,
  properties: {},
  ...overrides
})

describe('useFolderNoteIcons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('skips iconless and non-editable notes when bulk recoloring a mixed selection', async () => {
    const updateNoteIcons = vi.fn().mockResolvedValue([{ noteId: 'n-icon', iconColor: null }])
    const notes: NoteWithProperties[] = [
      makeNote('n-icon', { emoji: '🔥', iconColor: null }),
      makeNote('n-same-color', { emoji: '⭐', iconColor: 'sage' }),
      makeNote('n-no-icon', { emoji: null, iconColor: null }),
      makeNote('f-pdf', { emoji: '📄', fileType: 'pdf' })
    ]

    const { result } = renderHook(() =>
      useFolderNoteIcons({
        notes,
        selectedNoteIds: ['n-icon', 'n-same-color', 'n-no-icon', 'f-pdf'],
        updateNoteIcons
      })
    )

    await act(async () => {
      await result.current.setSelectionIconColor('sage')
    })

    expect(updateNoteIcons).toHaveBeenCalledTimes(1)
    expect(updateNoteIcons).toHaveBeenCalledWith([{ noteId: 'n-icon', iconColor: 'sage' }])
  })

  it('does not persist orphan iconColor when recoloring a single iconless note', async () => {
    const updateNoteIcons = vi.fn().mockResolvedValue([])
    const notes: NoteWithProperties[] = [makeNote('n-plain', { emoji: null })]

    const { result } = renderHook(() =>
      useFolderNoteIcons({
        notes,
        selectedNoteIds: [],
        updateNoteIcons
      })
    )

    await act(async () => {
      result.current.setRowIconColor('n-plain', 'rose')
    })

    expect(updateNoteIcons).not.toHaveBeenCalled()
  })
})
