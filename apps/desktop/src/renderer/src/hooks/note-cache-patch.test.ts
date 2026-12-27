import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { NoteListItem, NoteListResponse } from '@/services/notes-service'
import {
  diffNotesForPositions,
  folderScopeMatchesNotePath,
  isKnownFolderForNotePath,
  isSameFolderRename,
  pairedFolderPathOf,
  patchNoteCreatedInLists,
  patchNoteDeletedInLists,
  patchNoteMovedInLists,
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

  it('distinguishes same-folder path renames, small creates/moves/deletes, and bulk membership changes for notePositions', () => {
    const a = makeItem('n1', 'A', 'area-00/A.md')
    const b = makeItem('n2', 'B', 'area-00/B.md')

    expect(diffNotesForPositions([a, b], [a, b])).toEqual({
      membershipChanged: false,
      renamedPaths: [],
      removedPaths: [],
      affectedFolders: []
    })

    // Empty vault gaining its first notes triggers a full getAllPositions refetch.
    expect(diffNotesForPositions([], [a])).toEqual({
      membershipChanged: true,
      renamedPaths: [],
      removedPaths: [],
      affectedFolders: []
    })

    // Order-only permutation (e.g. moving a renamed note to index 0 under modified DESC).
    expect(diffNotesForPositions([a, b], [b, makeItem('n1', 'A2', 'area-00/A2.md')])).toEqual({
      membershipChanged: false,
      renamedPaths: [{ oldPath: 'area-00/A.md', newPath: 'area-00/A2.md' }],
      removedPaths: [],
      affectedFolders: []
    })

    expect(diffNotesForPositions([a, b], [makeItem('n1', 'A2', 'area-00/A2.md'), b])).toEqual({
      membershipChanged: false,
      renamedPaths: [{ oldPath: 'area-00/A.md', newPath: 'area-00/A2.md' }],
      removedPaths: [],
      affectedFolders: []
    })

    // Cross-folder move drops oldPath and scopes position refresh to destination folder only.
    expect(diffNotesForPositions([a, b], [makeItem('n1', 'A', 'area-01/A.md'), b])).toEqual({
      membershipChanged: false,
      renamedPaths: [],
      removedPaths: ['area-00/A.md'],
      affectedFolders: ['area-01']
    })

    // Single delete removes oldPath in place with 0 folder refreshes.
    expect(diffNotesForPositions([a, b], [a])).toEqual({
      membershipChanged: false,
      renamedPaths: [],
      removedPaths: ['area-00/B.md'],
      affectedFolders: []
    })

    // Single create refreshes only its parent folder.
    expect(diffNotesForPositions([a, b], [makeItem('n3', 'C', 'area-02/C.md'), a, b])).toEqual({
      membershipChanged: false,
      renamedPaths: [],
      removedPaths: [],
      affectedFolders: ['area-02']
    })

    // Bulk creates across >3 folders fall back to a full getAllPositions refetch.
    expect(
      diffNotesForPositions(
        [a],
        [
          a,
          makeItem('n2', 'B', 'f1/B.md'),
          makeItem('n3', 'C', 'f2/C.md'),
          makeItem('n4', 'D', 'f3/D.md'),
          makeItem('n5', 'E', 'f4/E.md')
        ]
      )
    ).toEqual({
      membershipChanged: true,
      renamedPaths: [],
      removedPaths: [],
      affectedFolders: []
    })
  })

  it('patches note creation across unfiltered, folder-scoped, tag-scoped, and paginated lists in place', () => {
    const client = new QueryClient()
    const treeKey = ['notes', 'list', { fields: 'tree', limit: 2 }] as const
    const workKey = [
      'notes',
      'list',
      { folder: 'Work', sortBy: 'title', sortOrder: 'asc' }
    ] as const
    const otherKey = ['notes', 'list', { folder: 'Personal' }] as const
    const tagKey = ['notes', 'list', { tags: ['urgent'] }] as const

    client.setQueryData<NoteListResponse>(treeKey, {
      notes: [makeItem('n1', 'One', 'Work/One.md'), makeItem('n2', 'Two', 'Work/Two.md')],
      total: 2,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(workKey, {
      notes: [makeItem('n1', 'Beta', 'Work/Beta.md')],
      total: 1,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(otherKey, {
      notes: [makeItem('n3', 'Home', 'Personal/Home.md')],
      total: 1,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(tagKey, {
      notes: [],
      total: 0,
      hasMore: false
    })

    const created: NoteListItem = {
      ...makeItem('n-new', 'Alpha', 'Work/Alpha.md'),
      tags: ['Urgent']
    }
    expect(patchNoteCreatedInLists(client, { note: created, source: 'internal' })).toBe(true)

    // Tree list prepends, trims to limit=2, increments total, and sets hasMore=true.
    const treeAfter = client.getQueryData<NoteListResponse>(treeKey)
    expect(treeAfter?.notes.map((n) => n.id)).toEqual(['n-new', 'n1'])
    expect(treeAfter?.total).toBe(3)
    expect(treeAfter?.hasMore).toBe(true)

    // Work title-sorted list inserts in alphabetical order.
    const workAfter = client.getQueryData<NoteListResponse>(workKey)
    expect(workAfter?.notes.map((n) => n.title)).toEqual(['Alpha', 'Beta'])
    expect(workAfter?.total).toBe(2)

    // Unrelated folder stays untouched.
    expect(client.getQueryData<NoteListResponse>(otherKey)?.notes.map((n) => n.id)).toEqual(['n3'])

    // Exact folded tag list receives the new note (case-insensitive exact match).
    expect(client.getQueryData<NoteListResponse>(tagKey)?.notes.map((n) => n.id)).toEqual(['n-new'])

    // Matches Rust `note_list::list`: paired folder note `Work.md` does NOT match folder `'Work'`,
    // and hierarchical sub-tag `'urgent/p1'` does NOT match exact tag filter `'urgent'`.
    const pairedNote: NoteListItem = {
      ...makeItem('n-paired', 'Work', 'Work.md'),
      tags: ['urgent/p1']
    }
    expect(patchNoteCreatedInLists(client, { note: pairedNote, source: 'internal' })).toBe(true)
    expect(client.getQueryData<NoteListResponse>(workKey)?.notes.map((n) => n.id)).toEqual([
      'n-new',
      'n1'
    ])
    expect(client.getQueryData<NoteListResponse>(tagKey)?.notes.map((n) => n.id)).toEqual(['n-new'])

    // Paginated sync creates fall back to invalidation so older synced notes do not jump to page 1.
    expect(
      patchNoteCreatedInLists(client, {
        note: makeItem('n-sync', 'Older', 'Work/Older.md'),
        source: 'sync'
      })
    ).toBe(false)

    // Idempotent replay keeps list counts and items identical.
    expect(patchNoteCreatedInLists(client, { note: created, source: 'internal' })).toBe(true)
    expect(client.getQueryData<NoteListResponse>(treeKey)?.total).toBe(4)

    // Journal note stays out of non-journal lists.
    const journalNote = makeItem('j1', '2026-12-27', 'journal/2026-12-27.md')
    expect(patchNoteCreatedInLists(client, { note: journalNote, source: 'internal' })).toBe(true)
    expect(client.getQueryData<NoteListResponse>(treeKey)?.total).toBe(4)
  })

  it('patches note deletion in place for both in-page and off-page paginated notes', () => {
    const client = new QueryClient()
    const treeKey = ['notes', 'list', { fields: 'tree', limit: 10000 }] as const
    client.setQueryData<NoteListResponse>(treeKey, {
      notes: [makeItem('n1', 'One', 'Work/One.md'), makeItem('n2', 'Two', 'Work/Two.md')],
      total: 15000,
      hasMore: true
    })

    // In-page deletion removes row and decrements total (preserving exact hiddenNoteCount).
    expect(patchNoteDeletedInLists(client, { id: 'n1', path: 'Work/One.md' })).toBe(true)
    const afterInPage = client.getQueryData<NoteListResponse>(treeKey)
    expect(afterInPage?.notes.map((n) => n.id)).toEqual(['n2'])
    expect(afterInPage?.total).toBe(14999)
    expect(afterInPage?.hasMore).toBe(true)

    // Off-page deletion decrements total without removing loaded rows.
    expect(patchNoteDeletedInLists(client, { id: 'n-offpage', path: 'Work/Off.md' })).toBe(true)
    const afterOffPage = client.getQueryData<NoteListResponse>(treeKey)
    expect(afterOffPage?.notes.map((n) => n.id)).toEqual(['n2'])
    expect(afterOffPage?.total).toBe(14998)
  })

  it('patches note moves across unfiltered tree and source/destination folder-scoped lists', () => {
    const client = new QueryClient()
    const treeKey = ['notes', 'list', { fields: 'tree', limit: 10000 }] as const
    const workKey = ['notes', 'list', { folder: 'Work' }] as const
    const archiveKey = ['notes', 'list', { folder: 'Archive' }] as const

    const noteA = makeItem('n1', 'Spec', 'Work/Spec.md')
    const noteB = makeItem('n2', 'Stay', 'Work/Stay.md')
    client.setQueryData<NoteListResponse>(treeKey, {
      notes: [noteB, noteA],
      total: 2,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(workKey, {
      notes: [noteA, noteB],
      total: 2,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(archiveKey, {
      notes: [],
      total: 0,
      hasMore: false
    })

    const movedAt = new Date('2026-12-27T12:00:00.000Z')
    expect(
      patchNoteMovedInLists(client, {
        id: 'n1',
        oldPath: 'Work/Spec.md',
        newPath: 'Archive/Spec.md',
        modified: movedAt
      })
    ).toBe(true)

    // Unfiltered tree updates path and bumps moved note to head (modified DESC).
    const treeAfter = client.getQueryData<NoteListResponse>(treeKey)
    expect(treeAfter?.notes.map((n) => [n.id, n.path])).toEqual([
      ['n1', 'Archive/Spec.md'],
      ['n2', 'Work/Stay.md']
    ])
    // Removed from source folder list, inserted into destination folder list.
    expect(client.getQueryData<NoteListResponse>(workKey)?.notes.map((n) => n.id)).toEqual(['n2'])
    expect(client.getQueryData<NoteListResponse>(workKey)?.total).toBe(1)
    expect(client.getQueryData<NoteListResponse>(archiveKey)?.notes.map((n) => n.path)).toEqual([
      'Archive/Spec.md'
    ])
    expect(client.getQueryData<NoteListResponse>(archiveKey)?.total).toBe(1)
  })

  it('preserves total on paginated within-scope off-page moves and respects tag filters', () => {
    const client = new QueryClient()
    const fullWorkKey = ['notes', 'list', { folder: 'Work', limit: 100 }] as const
    const pagedAllKey = ['notes', 'list', { fields: 'tree', limit: 2 }] as const
    const pagedTaggedKey = ['notes', 'list', { tags: ['urgent'], limit: 2 }] as const

    const offPageNote: NoteListItem = {
      ...makeItem('n-off', 'OffPage', 'Work/A/OffPage.md'),
      tags: ['other']
    }
    client.setQueryData<NoteListResponse>(fullWorkKey, {
      notes: [offPageNote],
      total: 1,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(pagedAllKey, {
      notes: [makeItem('n1', 'One', 'Work/One.md'), makeItem('n2', 'Two', 'Work/Two.md')],
      total: 50,
      hasMore: true
    })
    client.setQueryData<NoteListResponse>(pagedTaggedKey, {
      notes: [
        { ...makeItem('t1', 'Urgent 1', 'Work/U1.md'), tags: ['urgent'] },
        { ...makeItem('t2', 'Urgent 2', 'Work/U2.md'), tags: ['urgent'] }
      ],
      total: 10,
      hasMore: true
    })

    expect(
      patchNoteMovedInLists(client, {
        id: 'n-off',
        oldPath: 'Work/A/OffPage.md',
        newPath: 'Work/B/OffPage.md'
      })
    ).toBe(true)

    // Promoted onto page 1 of pagedAllKey, but `total` stays 50 (not inflated to 51).
    const allAfter = client.getQueryData<NoteListResponse>(pagedAllKey)
    expect(allAfter?.notes.map((n) => n.id)).toEqual(['n-off', 'n1'])
    expect(allAfter?.total).toBe(50)
    expect(allAfter?.hasMore).toBe(true)

    // Non-matching tag list is untouched (does not insert `n-off`).
    const taggedAfter = client.getQueryData<NoteListResponse>(pagedTaggedKey)
    expect(taggedAfter?.notes.map((n) => n.id)).toEqual(['t1', 't2'])
    expect(taggedAfter?.total).toBe(10)
  })

  it('recognizes known cached folders for note paths and flags unknown folders', () => {
    const client = new QueryClient()
    client.setQueryData(['notes', 'folders'], [{ path: 'Work' }, { path: 'Work/Specs' }])

    expect(isKnownFolderForNotePath(client, 'Root.md')).toBe(true)
    expect(isKnownFolderForNotePath(client, 'Work/Note.md')).toBe(true)
    expect(isKnownFolderForNotePath(client, 'Work/Specs/Doc.md')).toBe(true)
    expect(isKnownFolderForNotePath(client, 'BrandNew/Doc.md')).toBe(false)
  })
})
