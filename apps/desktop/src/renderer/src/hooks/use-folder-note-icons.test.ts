import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { NoteIconChange, NoteWithProperties } from './use-folder-view'

const toastSuccess = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  toast: {
    success: toastSuccess,
    error: vi.fn()
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

import { useFolderNoteIcons } from './use-folder-note-icons'

function makeNote(overrides: Partial<NoteWithProperties> & { id: string }): NoteWithProperties {
  return {
    path: `notes/${overrides.id}.md`,
    title: overrides.id,
    emoji: null,
    iconColor: null,
    folder: 'notes',
    tags: [],
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    wordCount: 10,
    properties: {},
    ...overrides
  }
}

describe('useFolderNoteIcons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('skips iconless notes and non-markdown rows during bulk quick-recolor and reports only recolored count', async () => {
    const notes: NoteWithProperties[] = [
      makeNote({ id: 'n-iconed', emoji: '📚', iconColor: null }),
      makeNote({ id: 'n-iconless', emoji: null, iconColor: null }),
      makeNote({ id: 'n-pdf', emoji: '📄', iconColor: null, fileType: 'pdf' })
    ]
    const updateNoteIcons = vi.fn(async (changes: readonly NoteIconChange[]) =>
      changes.map((c) => ({ noteId: c.noteId, iconColor: null }))
    )

    const { result } = renderHook(() =>
      useFolderNoteIcons({
        notes,
        selectedNoteIds: ['n-iconed', 'n-iconless', 'n-pdf'],
        updateNoteIcons
      })
    )

    await act(async () => {
      await result.current.setSelectionIconColor('blue')
    })

    expect(updateNoteIcons).toHaveBeenCalledTimes(1)
    expect(updateNoteIcons).toHaveBeenCalledWith([{ noteId: 'n-iconed', iconColor: 'blue' }])
    expect(toastSuccess).toHaveBeenCalledWith(
      'bulkActions.iconUpdated:{"count":1}',
      expect.any(Object)
    )
  })

  it('recolors all notes after the two-step bulk pick-icon then pick-color flow patches notes', async () => {
    const initialNotes: NoteWithProperties[] = [
      makeNote({ id: 'n1', emoji: null, iconColor: null }),
      makeNote({ id: 'n2', emoji: null, iconColor: null })
    ]
    const updateNoteIcons = vi.fn(async (changes: readonly NoteIconChange[]) =>
      changes.map((c) => ({ noteId: c.noteId, emoji: null, iconColor: null }))
    )

    const { result, rerender } = renderHook(
      ({ notes }) =>
        useFolderNoteIcons({
          notes,
          selectedNoteIds: ['n1', 'n2'],
          updateNoteIcons
        }),
      { initialProps: { notes: initialNotes } }
    )

    await act(async () => {
      await result.current.setSelectionIcon('🚀')
    })
    expect(updateNoteIcons).toHaveBeenNthCalledWith(1, [
      { noteId: 'n1', emoji: '🚀' },
      { noteId: 'n2', emoji: '🚀' }
    ])

    // Mirrors useFolderView.updateNoteIcons optimistic cache patch before step 2.
    rerender({
      notes: initialNotes.map((n) => ({ ...n, emoji: '🚀' }))
    })

    await act(async () => {
      await result.current.setSelectionIconColor('teal')
    })
    expect(updateNoteIcons).toHaveBeenNthCalledWith(2, [
      { noteId: 'n1', iconColor: 'teal' },
      { noteId: 'n2', iconColor: 'teal' }
    ])
  })
})
