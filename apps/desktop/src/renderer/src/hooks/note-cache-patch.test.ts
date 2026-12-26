import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { NoteListItem, NoteListResponse } from '@/services/notes-service'
import {
  diffNotesForPositions,
  folderScopeMatchesNotePath,
  isSameFolderRename,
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
  it('matches folder scopes against direct children, nested descendants, paired folder notes, and root', () => {
    expect(folderScopeMatchesNotePath('area-00', 'notes/area-00/a.md')).toBe(true)
    expect(folderScopeMatchesNotePath('area-00', 'notes/area-00/sub/b.md')).toBe(true)
    expect(folderScopeMatchesNotePath('area-00', 'notes/area-00.md')).toBe(true)
    expect(folderScopeMatchesNotePath('area-00', 'notes/area-00-extra/a.md')).toBe(false)
    expect(folderScopeMatchesNotePath('area-01', 'notes/area-00/a.md')).toBe(false)
    expect(folderScopeMatchesNotePath('', 'notes/area-00/a.md')).toBe(true)
    expect(folderScopeMatchesNotePath('', 'journal/2026-12-26.md')).toBe(false)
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

  it('distinguishes same-folder path renames from membership changes for notePositions', () => {
    const a = makeItem('n1', 'A', 'notes/area-00/A.md')
    const b = makeItem('n2', 'B', 'notes/area-00/B.md')

    expect(diffNotesForPositions([a, b], [a, b])).toEqual({
      membershipChanged: false,
      renamedPaths: []
    })

    expect(diffNotesForPositions([a, b], [makeItem('n1', 'A2', 'notes/area-00/A2.md'), b])).toEqual(
      {
        membershipChanged: false,
        renamedPaths: [{ oldPath: 'notes/area-00/A.md', newPath: 'notes/area-00/A2.md' }]
      }
    )

    expect(diffNotesForPositions([a, b], [makeItem('n1', 'A', 'notes/area-01/A.md'), b])).toEqual({
      membershipChanged: true,
      renamedPaths: []
    })

    expect(diffNotesForPositions([a, b], [a])).toEqual({
      membershipChanged: true,
      renamedPaths: []
    })
  })
})
