import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { NoteListItem, NoteListResponse } from '@/services/notes-service'
import {
  diffNotesForPositions,
  folderScopeMatchesNotePath,
  isSameFolderRename,
  pairedFolderPathOf,
  patchNoteRenamedInLists,
  tagScopeMatchesTags
} from './note-cache-patch'

const makeItem = (id: string, title: string, path: string): NoteListItem => ({
  id,
  title,
  path,
  created: new Date(0),
  modified: new Date(0),
  tags: [],
  wordCount: 10,
  emoji: null,
  localOnly: false,
  fileType: 'markdown'
})

describe('note-cache-patch', () => {
  it('matches folder scopes against direct children, nested descendants, paired folder notes, top-level notes folder, and root', () => {
    expect(folderScopeMatchesNotePath('area-00', 'area-00/a.md')).toBe(true)
    expect(folderScopeMatchesNotePath('area-00', 'area-00/sub/b.md')).toBe(true)
    expect(folderScopeMatchesNotePath('area-00', 'area-00.md')).toBe(true)
    expect(folderScopeMatchesNotePath('area-00', 'area-00-extra/a.md')).toBe(false)
    expect(folderScopeMatchesNotePath('area-01', 'area-00/a.md')).toBe(false)
    expect(folderScopeMatchesNotePath('', 'area-00/a.md')).toBe(true)
    expect(folderScopeMatchesNotePath('', 'journal/2026-12-26.md')).toBe(false)

    // Real top-level user folder literally named `notes` must not have its prefix stripped.
    expect(folderScopeMatchesNotePath('notes', 'notes/foo.md')).toBe(true)
    expect(folderScopeMatchesNotePath('notes/sub', 'notes/sub/foo.md')).toBe(true)
    expect(folderScopeMatchesNotePath('Work', 'notes/Work/foo.md')).toBe(false)

    // Paired folder note detection.
    expect(pairedFolderPathOf('Work.md')).toBe('Work')
    expect(pairedFolderPathOf('Projects/Alpha.md')).toBe('Projects/Alpha')
    expect(pairedFolderPathOf('journal/2026-12-26.md')).toBeNull()
  })

  it('matches hierarchical and multi-AND tag scopes case-insensitively', () => {
    expect(tagScopeMatchesTags('tag:work', ['Work/Urgent'])).toBe(true)
    expect(tagScopeMatchesTags('tag:work+p1', ['work/sprint', 'P1'])).toBe(true)
    expect(tagScopeMatchesTags('tag:work+p1', ['work'])).toBe(false)
    expect(tagScopeMatchesTags('tag:work', ['personal'])).toBe(false)
  })

  it('detects same-folder vs cross-folder renames accurately', () => {
    expect(isSameFolderRename('notes/area-00/a.md', 'notes/area-00/b.md')).toBe(true)
    expect(isSameFolderRename('notes/area-00/a.md', 'notes/area-01/a.md')).toBe(false)
    expect(isSameFolderRename('a.md', 'b.md')).toBe(true)
    expect(isSameFolderRename(undefined, 'notes/area-00/b.md')).toBe(false)
  })

  it('patches notesKeys.lists() in place and preserves object reference on idempotent replays', () => {
    const client = new QueryClient()
    const key = ['notes', 'list', { fields: 'tree', limit: 10000 }] as const
    const initial: NoteListResponse = {
      notes: [
        makeItem('n1', 'Old', 'notes/area-00/Old.md'),
        makeItem('n2', 'Stay', 'notes/area-00/Stay.md')
      ],
      total: 2,
      hasMore: false
    }
    client.setQueryData(key, initial)

    const patched = patchNoteRenamedInLists(client, {
      id: 'n1',
      oldPath: 'notes/area-00/Old.md',
      newPath: 'notes/area-00/New.md',
      newTitle: 'New'
    })
    expect(patched).toBe(true)

    const afterFirst = client.getQueryData<NoteListResponse>(key)
    expect(afterFirst?.notes[0].title).toBe('New')
    expect(afterFirst?.notes[0].path).toBe('notes/area-00/New.md')
    expect(afterFirst?.notes[1]).toBe(initial.notes[1])

    // Replaying the same rename (e.g. event arriving right after mutation) keeps exact identity.
    const patchedAgain = patchNoteRenamedInLists(client, {
      id: 'n1',
      oldPath: 'notes/area-00/Old.md',
      newPath: 'notes/area-00/New.md',
      newTitle: 'New'
    })
    expect(patchedAgain).toBe(true)
    expect(client.getQueryData<NoteListResponse>(key)).toBe(afterFirst)
  })

  it('re-sorts title-ordered lists, updates modified, and rejects offset-unsafe modified ASC paginated lists', () => {
    const client = new QueryClient()
    const titleKey = ['notes', 'list', { sortBy: 'title', sortOrder: 'asc', limit: 100 }] as const
    const modDescKey = [
      'notes',
      'list',
      { sortBy: 'modified', sortOrder: 'desc', limit: 100 }
    ] as const

    client.setQueryData<NoteListResponse>(titleKey, {
      notes: [
        makeItem('n1', 'Alpha', 'area-00/Alpha.md'),
        makeItem('n2', 'Beta', 'area-00/Beta.md'),
        makeItem('n3', 'Gamma', 'area-00/Gamma.md')
      ],
      total: 3,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(modDescKey, {
      notes: [
        makeItem('n2', 'Beta', 'area-00/Beta.md'),
        makeItem('n1', 'Alpha', 'area-00/Alpha.md')
      ],
      total: 2,
      hasMore: false
    })

    const nextModified = new Date('2026-12-26T12:00:00.000Z')
    expect(
      patchNoteRenamedInLists(client, {
        id: 'n1',
        oldPath: 'area-00/Alpha.md',
        newPath: 'area-00/Zebra.md',
        newTitle: 'Zebra',
        modified: nextModified
      })
    ).toBe(true)

    expect(client.getQueryData<NoteListResponse>(titleKey)?.notes.map((n) => n.title)).toEqual([
      'Beta',
      'Gamma',
      'Zebra'
    ])
    const modDescAfter = client.getQueryData<NoteListResponse>(modDescKey)
    expect(modDescAfter?.notes.map((n) => n.id)).toEqual(['n1', 'n2'])
    expect(modDescAfter?.notes[0].modified).toEqual(nextModified)

    // Paginated modified ASC list must not be patched in place (SQLite OFFSET would drift).
    const modAscClient = new QueryClient()
    const modAscKey = [
      'notes',
      'list',
      { sortBy: 'modified', sortOrder: 'asc', limit: 100 }
    ] as const
    modAscClient.setQueryData<NoteListResponse>(modAscKey, {
      notes: [makeItem('n1', 'Alpha', 'area-00/Alpha.md')],
      total: 200,
      hasMore: true
    })
    expect(
      patchNoteRenamedInLists(modAscClient, {
        id: 'n1',
        oldPath: 'area-00/Alpha.md',
        newPath: 'area-00/Zebra.md',
        newTitle: 'Zebra'
      })
    ).toBe(false)
  })

  it('distinguishes same-folder path renames and order-only permutations from membership changes for notePositions', () => {
    const a = makeItem('n1', 'A', 'area-00/A.md')
    const b = makeItem('n2', 'B', 'area-00/B.md')

    expect(diffNotesForPositions([a, b], [a, b])).toEqual({
      membershipChanged: false,
      renamedPaths: []
    })

    // Order-only permutation (e.g. moving a renamed note to index 0 under modified DESC).
    expect(diffNotesForPositions([a, b], [b, makeItem('n1', 'A2', 'area-00/A2.md')])).toEqual({
      membershipChanged: false,
      renamedPaths: [{ oldPath: 'area-00/A.md', newPath: 'area-00/A2.md' }]
    })

    expect(diffNotesForPositions([a, b], [makeItem('n1', 'A2', 'area-00/A2.md'), b])).toEqual({
      membershipChanged: false,
      renamedPaths: [{ oldPath: 'area-00/A.md', newPath: 'area-00/A2.md' }]
    })

    expect(diffNotesForPositions([a, b], [makeItem('n1', 'A', 'area-01/A.md'), b])).toEqual({
      membershipChanged: true,
      renamedPaths: []
    })

    expect(diffNotesForPositions([a, b], [a])).toEqual({
      membershipChanged: true,
      renamedPaths: []
    })
  })
})
