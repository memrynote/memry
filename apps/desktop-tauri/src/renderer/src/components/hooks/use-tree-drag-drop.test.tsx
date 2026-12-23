import { commands } from '../../../../generated/bindings'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoteListItem } from '@/hooks/use-notes-query'
import type { TreeStructure } from '@/lib/virtualized-tree-utils'
import { useTreeDragDrop } from './use-tree-drag-drop'

const note = (id: string, path: string): NoteListItem => ({
  id,
  title: id,
  path,
  modified: new Date('2026-01-01T00:00:00.000Z'),
  created: new Date('2026-01-01T00:00:00.000Z'),
  tags: [],
  wordCount: null
})

const noteA = note('note-a', 'A/A.md')
const noteB = note('note-b', 'A/B.md')
const rootNote = note('note-root', 'Root.md')

const tree: TreeStructure = {
  rootNotes: [rootNote],
  folders: [
    {
      name: 'A',
      path: 'A',
      children: [{ name: 'Child', path: 'A/Child', children: [], notes: [] }],
      notes: [noteA, noteB]
    },
    { name: 'B', path: 'B', children: [], notes: [] }
  ]
}

function setup(selectedIds: string[] = []) {
  const setSelectedIds = vi.fn()
  const setNotePositions = vi.fn()
  const moveNoteMutateAsync = vi.fn().mockResolvedValue(undefined)
  const refreshFolders = vi.fn().mockResolvedValue(undefined)
  const noteMap = new Map([
    ['note-a', noteA],
    ['note-b', noteB],
    ['note-root', rootNote]
  ])

  const rendered = renderHook(() =>
    useTreeDragDrop({
      tree,
      noteMap,
      selectedIds,
      setSelectedIds,
      setNotePositions,
      moveNoteMutateAsync,
      refreshFolders
    })
  )

  return {
    ...rendered,
    setSelectedIds,
    setNotePositions,
    moveNoteMutateAsync,
    refreshFolders
  }
}

describe('useTreeDragDrop', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(commands.notesGetAllPositions).mockResolvedValue({ 'A/B.md': 0, 'A/A.md': 1 })
  })

  it('moves a note into the target folder and skips no-op same-folder moves', async () => {
    const { result, moveNoteMutateAsync } = setup()

    await act(async () => {
      await result.current.handleMove({
        draggedId: 'note-a',
        targetId: 'folder-B',
        position: 'inside'
      })
    })

    expect(moveNoteMutateAsync).toHaveBeenCalledWith({ id: 'note-a', newFolder: 'B' })

    await act(async () => {
      await result.current.handleMove({
        draggedId: 'note-a',
        targetId: 'note-b',
        position: 'inside'
      })
    })

    expect(moveNoteMutateAsync).toHaveBeenCalledTimes(1)
  })

  it('reorders notes inside the same folder and refreshes note positions', async () => {
    const { result, setNotePositions, moveNoteMutateAsync } = setup()

    await act(async () => {
      await result.current.handleMove({
        draggedId: 'note-a',
        targetId: 'note-b',
        position: 'after'
      })
    })

    expect(commands.notesReorder).toHaveBeenCalledWith('A', ['A/B.md', 'A/A.md'])
    expect(setNotePositions).toHaveBeenCalledWith({ 'A/B.md': 0, 'A/A.md': 1 })
    expect(moveNoteMutateAsync).not.toHaveBeenCalled()
  })

  it('reorders sibling folders and prevents moving a folder into its descendant', async () => {
    const { result } = setup()

    await act(async () => {
      await result.current.handleMove({
        draggedId: 'folder-A',
        targetId: 'folder-B',
        position: 'after'
      })
    })

    expect(commands.notesReorder).toHaveBeenCalledWith('', ['B', 'A'])

    await act(async () => {
      await result.current.handleMove({
        draggedId: 'folder-A',
        targetId: 'folder-A/Child',
        position: 'inside'
      })
    })

    expect(commands.notesRenameFolder).not.toHaveBeenCalled()
  })

  it('moves multiple selected items and clears the selection after the batch', async () => {
    const { result, moveNoteMutateAsync, setSelectedIds } = setup(['note-a', 'note-root'])

    await act(async () => {
      await result.current.handleMove({
        draggedId: 'note-a',
        targetId: 'folder-B',
        position: 'inside'
      })
    })

    expect(moveNoteMutateAsync).toHaveBeenCalledWith({ id: 'note-a', newFolder: 'B' })
    expect(moveNoteMutateAsync).toHaveBeenCalledWith({ id: 'note-root', newFolder: 'B' })
    expect(setSelectedIds).toHaveBeenCalledWith([])
  })
})
