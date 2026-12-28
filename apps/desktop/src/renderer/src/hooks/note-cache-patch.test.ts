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
  patchNoteInCache,
  patchNoteMovedInLists,
  patchNoteRenamedInLists,
  patchNoteUpdatedInLists,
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

  it('patches note updates in place across tree/full lists, re-sorts modified/title/created, and preserves identity on no-ops', () => {
    const client = new QueryClient()
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')
    const t3 = new Date('2026-12-27T12:00:00.000Z')
    const t4 = new Date('2026-12-27T13:00:00.000Z')

    const treeKey = ['notes', 'list', { fields: 'tree', limit: 10000 }] as const
    const fullKey = ['notes', 'list', { sortBy: 'title', sortOrder: 'asc' }] as const
    const createdKey = ['notes', 'list', { sortBy: 'created', sortOrder: 'desc' }] as const

    const a: NoteListItem = { ...makeItem('n1', 'Alpha', 'Work/Alpha.md'), modified: t2 }
    const b: NoteListItem = { ...makeItem('n2', 'Beta', 'Work/Beta.md'), modified: t1 }
    const c: NoteListItem = { ...makeItem('n3', 'Gamma', 'Work/Gamma.md'), modified: t3 }

    client.setQueryData<NoteListResponse>(treeKey, {
      notes: [c, a, b],
      total: 3,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(fullKey, {
      notes: [a, b, c],
      total: 3,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(createdKey, {
      notes: [a, b, c],
      total: 3,
      hasMore: false
    })

    // Updating n2 with newer modified, new title, tags, emoji, iconColor, snippet, aliases.
    expect(
      patchNoteUpdatedInLists(client, {
        id: 'n2',
        source: 'internal',
        changes: {
          title: 'Zeta',
          tags: ['focus'],
          modified: t4,
          wordCount: 42,
          emoji: '🔥',
          iconColor: 'amber',
          localOnly: true,
          snippet: 'New preview',
          aliases: ['Z']
        }
      })
    ).toBe(true)

    const treeAfter = client.getQueryData<NoteListResponse>(treeKey)!
    expect(treeAfter.notes.map((n) => n.id)).toEqual(['n2', 'n3', 'n1'])
    expect(treeAfter.notes[0]).toMatchObject({
      id: 'n2',
      title: 'Zeta',
      tags: ['focus'],
      modified: t4,
      wordCount: 42,
      emoji: '🔥',
      iconColor: 'amber',
      localOnly: true
    })
    // Tree lists must never receive non-tree fields.
    expect(treeAfter.notes[0].snippet).toBeUndefined()
    expect(treeAfter.notes[0].aliases).toBeUndefined()

    // Full title-sorted list re-places n2 at tail and keeps snippet/aliases.
    const fullAfter = client.getQueryData<NoteListResponse>(fullKey)!
    expect(fullAfter.notes.map((n) => n.id)).toEqual(['n1', 'n3', 'n2'])
    expect(fullAfter.notes[2].snippet).toBe('New preview')
    expect(fullAfter.notes[2].aliases).toEqual(['Z'])

    // Created-sorted list keeps exact order.
    expect(client.getQueryData<NoteListResponse>(createdKey)?.notes.map((n) => n.id)).toEqual([
      'n1',
      'n2',
      'n3'
    ])

    // Exact idempotent replay returns the exact same object references (zero churn).
    expect(
      patchNoteUpdatedInLists(client, {
        id: 'n2',
        source: 'internal',
        changes: {
          title: 'Zeta',
          tags: ['focus'],
          modified: t4,
          wordCount: 42,
          emoji: '🔥',
          iconColor: 'amber',
          localOnly: true,
          snippet: 'New preview',
          aliases: ['Z']
        }
      })
    ).toBe(true)
    expect(client.getQueryData<NoteListResponse>(treeKey)).toBe(treeAfter)
    expect(client.getQueryData<NoteListResponse>(fullKey)).toBe(fullAfter)

    // Sync update moving modified backward re-places in exact descending order with id ASC tie-break.
    expect(
      patchNoteUpdatedInLists(client, {
        id: 'n2',
        source: 'sync',
        changes: {
          title: 'Zeta',
          tags: ['focus'],
          modified: t2,
          wordCount: 42,
          emoji: '🔥',
          iconColor: 'amber'
        }
      })
    ).toBe(true)
    // t3 (n3), then t2 tie: n1 < n2 by id ASC.
    expect(client.getQueryData<NoteListResponse>(treeKey)?.notes.map((n) => n.id)).toEqual([
      'n3',
      'n1',
      'n2'
    ])
  })

  it('falls back on tag-filter enter/leave, pagination boundary drift, unsupported filters, offset, and external edits', () => {
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')
    const t3 = new Date('2026-12-27T12:00:00.000Z')

    // 1. Tag filter enter & leave must fall back to refetch.
    const tagClient = new QueryClient()
    const tagKey = ['notes', 'list', { tags: ['urgent'] }] as const
    const treeKey = ['notes', 'list', { fields: 'tree' }] as const
    tagClient.setQueryData<NoteListResponse>(treeKey, {
      notes: [
        { ...makeItem('n1', 'A', 'Work/A.md'), tags: ['urgent'], modified: t2 },
        { ...makeItem('n2', 'B', 'Work/B.md'), tags: ['other'], modified: t1 }
      ],
      total: 2,
      hasMore: false
    })
    tagClient.setQueryData<NoteListResponse>(tagKey, {
      notes: [{ ...makeItem('n1', 'A', 'Work/A.md'), tags: ['urgent'], modified: t2 }],
      total: 1,
      hasMore: false
    })

    // Unrelated note staying out of tag filter patches in place.
    expect(
      patchNoteUpdatedInLists(tagClient, {
        id: 'n2',
        source: 'internal',
        changes: { title: 'B', tags: ['other'], modified: t3, wordCount: 12 }
      })
    ).toBe(true)
    // Note leaving tag filter returns false.
    expect(
      patchNoteUpdatedInLists(tagClient, {
        id: 'n1',
        source: 'internal',
        changes: { title: 'A', tags: [], modified: t3, wordCount: 12 }
      })
    ).toBe(false)
    // Note entering tag filter returns false.
    expect(
      patchNoteUpdatedInLists(tagClient, {
        id: 'n2',
        source: 'internal',
        changes: { title: 'B', tags: ['Urgent'], modified: t3, wordCount: 12 }
      })
    ).toBe(false)

    // 2. Paginated (hasMore: true) boundary safety.
    const pagedClient = new QueryClient()
    const pagedDescKey = [
      'notes',
      'list',
      { sortBy: 'modified', sortOrder: 'desc', limit: 2 }
    ] as const
    pagedClient.setQueryData<NoteListResponse>(pagedDescKey, {
      notes: [
        { ...makeItem('n1', 'One', 'Work/One.md'), modified: t2 },
        { ...makeItem('n2', 'Two', 'Work/Two.md'), modified: t1 }
      ],
      total: 50,
      hasMore: true
    })
    // In-page note moving newer stays on page 1 -> safe.
    expect(
      patchNoteUpdatedInLists(pagedClient, {
        id: 'n2',
        source: 'internal',
        changes: { title: 'Two', tags: [], modified: t3, wordCount: 15 }
      })
    ).toBe(true)
    expect(
      pagedClient.getQueryData<NoteListResponse>(pagedDescKey)?.notes.map((n) => n.id)
    ).toEqual(['n2', 'n1'])
    // In-page note moving older could cross page boundary -> false.
    expect(
      patchNoteUpdatedInLists(pagedClient, {
        id: 'n1',
        source: 'sync',
        changes: { title: 'One', tags: [], modified: new Date('2026-12-26T00:00:00.000Z') }
      })
    ).toBe(false)
    // Off-page note now newer than page tail -> enters page 1 -> false.
    expect(
      patchNoteUpdatedInLists(pagedClient, {
        id: 'n-off',
        source: 'internal',
        changes: { title: 'Off', tags: [], modified: new Date('2026-12-27T14:00:00.000Z') }
      })
    ).toBe(false)
    // Off-page note strictly older than page tail -> stays off-page -> true.
    expect(
      patchNoteUpdatedInLists(pagedClient, {
        id: 'n-old',
        source: 'sync',
        changes: { title: 'Old', tags: [], modified: new Date('2026-12-25T00:00:00.000Z') }
      })
    ).toBe(true)

    // 3. Offset > 0, unsupported filter key (search/pinned), and external source -> false.
    const edgeClient = new QueryClient()
    edgeClient.setQueryData<NoteListResponse>(['notes', 'list', { offset: 10, limit: 10 }], {
      notes: [{ ...makeItem('n1', 'One', 'Work/One.md'), modified: t2 }],
      total: 20,
      hasMore: false
    })
    expect(
      patchNoteUpdatedInLists(edgeClient, {
        id: 'n1',
        source: 'internal',
        changes: { title: 'One', tags: [], modified: t3 }
      })
    ).toBe(false)

    const searchClient = new QueryClient()
    searchClient.setQueryData<NoteListResponse>(['notes', 'list', { search: 'spec' }], {
      notes: [{ ...makeItem('n1', 'Spec', 'Work/Spec.md'), modified: t2 }],
      total: 1,
      hasMore: false
    })
    expect(
      patchNoteUpdatedInLists(searchClient, {
        id: 'n1',
        source: 'internal',
        changes: { title: 'Spec', tags: [], modified: t3 }
      })
    ).toBe(false)

    const extClient = new QueryClient()
    extClient.setQueryData<NoteListResponse>(['notes', 'list', { fields: 'tree' }], {
      notes: [{ ...makeItem('n1', 'Spec', 'Work/Spec.md'), modified: t2 }],
      total: 1,
      hasMore: false
    })
    expect(
      patchNoteUpdatedInLists(extClient, {
        id: 'n1',
        source: 'external',
        changes: { title: 'Spec', tags: [], modified: t3 }
      })
    ).toBe(false)
  })

  it('orders titles by SQLite UTF-8 BINARY collation across mixed-case and supplementary Unicode during repositioning and pagination', () => {
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')

    // Mixed-case UTF-8 BINARY order: 'Alpha' (65) < 'Zebra' (90) < 'apple' (97) < 'beta' (98).
    const client = new QueryClient()
    const titleAscKey = ['notes', 'list', { sortBy: 'title', sortOrder: 'asc' }] as const
    const titleDescKey = ['notes', 'list', { sortBy: 'title', sortOrder: 'desc' }] as const
    const seed = [
      makeItem('n1', 'Alpha', 'Work/Alpha.md'),
      makeItem('n2', 'Zebra', 'Work/Zebra.md'),
      makeItem('n3', 'apple', 'Work/apple.md'),
      makeItem('n4', 'beta', 'Work/beta.md')
    ]
    client.setQueryData<NoteListResponse>(titleAscKey, {
      notes: seed,
      total: 4,
      hasMore: false
    })
    client.setQueryData<NoteListResponse>(titleDescKey, {
      notes: seed.toReversed(),
      total: 4,
      hasMore: false
    })

    // Renaming/updating 'beta' -> 'Zoo' must land between 'Alpha' and 'Zebra' in BINARY order
    // (NOT after 'apple', where localeCompare would put it).
    expect(
      patchNoteUpdatedInLists(client, {
        id: 'n4',
        source: 'sync',
        changes: { title: 'Zoo', tags: [], modified: t2 }
      })
    ).toBe(true)
    expect(client.getQueryData<NoteListResponse>(titleAscKey)?.notes.map((n) => n.title)).toEqual([
      'Alpha',
      'Zebra',
      'Zoo',
      'apple'
    ])
    expect(client.getQueryData<NoteListResponse>(titleDescKey)?.notes.map((n) => n.title)).toEqual([
      'apple',
      'Zoo',
      'Zebra',
      'Alpha'
    ])
    // Omitted `wordCount` on sync update preserves existing wordCount.
    expect(
      client.getQueryData<NoteListResponse>(titleAscKey)?.notes.find((n) => n.id === 'n4')
        ?.wordCount
    ).toBe(10)

    // Supplementary-plane Unicode: U+FF21 ('Ａ', UTF-8 EF BC A1) < U+1F600 ('😀', UTF-8 F0 9F 98 80)
    // in SQLite BINARY (UTF-8), even though UTF-16 code-unit `<` reverses them (0xFF21 > 0xD83D).
    const uniClient = new QueryClient()
    const uniKey = ['notes', 'list', { sortBy: 'title', sortOrder: 'asc' }] as const
    uniClient.setQueryData<NoteListResponse>(uniKey, {
      notes: [
        makeItem('u1', 'alpha', 'Work/u1.md'),
        makeItem('u2', 'Ａ', 'Work/u2.md'),
        makeItem('u3', '😀', 'Work/u3.md')
      ],
      total: 3,
      hasMore: false
    })
    expect(
      patchNoteUpdatedInLists(uniClient, {
        id: 'u1',
        source: 'sync',
        changes: { title: '😀-next', tags: [], modified: t2 }
      })
    ).toBe(true)
    expect(uniClient.getQueryData<NoteListResponse>(uniKey)?.notes.map((n) => n.id)).toEqual([
      'u2',
      'u3',
      'u1'
    ])

    // Paginated `hasMore: true` boundary entry in SQLite BINARY order:
    // Page 1 ends at 'alpha'. An off-page note renamed to 'Zoo' sorts BEFORE 'alpha' in BINARY
    // ('Z' = 90 < 'a' = 97), so it MUST return false to refetch.
    const pagedMixed = new QueryClient()
    const pagedKey = ['notes', 'list', { sortBy: 'title', sortOrder: 'asc', limit: 2 }] as const
    pagedMixed.setQueryData<NoteListResponse>(pagedKey, {
      notes: [
        { ...makeItem('p1', 'Alpha', 'Work/p1.md'), modified: t1 },
        { ...makeItem('p2', 'alpha', 'Work/p2.md'), modified: t1 }
      ],
      total: 10,
      hasMore: true
    })
    expect(
      patchNoteUpdatedInLists(pagedMixed, {
        id: 'p-off',
        source: 'sync',
        changes: { title: 'Zoo', tags: [], modified: t2 }
      })
    ).toBe(false)

    // Paginated supplementary boundary: page 1 ends at '😀' (U+1F600).
    // Off-page note titled 'Ａ' (U+FF21) sorts BEFORE '😀' in UTF-8 BINARY -> must return false.
    const pagedUni = new QueryClient()
    pagedUni.setQueryData<NoteListResponse>(pagedKey, {
      notes: [
        { ...makeItem('p1', 'alpha', 'Work/p1.md'), modified: t1 },
        { ...makeItem('p2', '😀', 'Work/p2.md'), modified: t1 }
      ],
      total: 10,
      hasMore: true
    })
    expect(
      patchNoteUpdatedInLists(pagedUni, {
        id: 'p-off',
        source: 'sync',
        changes: { title: 'Ａ', tags: [], modified: t2 }
      })
    ).toBe(false)
    // Off-page note titled '😀-tail' sorts strictly AFTER '😀' -> stays off-page -> true.
    expect(
      patchNoteUpdatedInLists(pagedUni, {
        id: 'p-off-2',
        source: 'sync',
        changes: { title: '😀-tail', tags: [], modified: t2 }
      })
    ).toBe(true)
  })

  it('patches cached single note in place for internal saves including reserved frontmatter and headerTags, and rejects external/sync/missing-frontmatter/large-file updates', () => {
    const client = new QueryClient()
    const key = ['notes', 'note', 'n1'] as const
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')
    const initial = {
      id: 'n1',
      path: 'Work/Spec.md',
      title: 'Spec',
      content: 'Old body',
      frontmatter: { cover: 'wash:sage', tags: ['work'] },
      created: t1,
      modified: t1,
      tags: ['work'],
      headerTags: ['work'],
      aliases: ['S'],
      wordCount: 2,
      properties: { status: 'draft' },
      emoji: '📝',
      iconColor: 'sage',
      localOnly: false
    }
    client.setQueryData(key, initial)

    // External and sync updates must fall back to invalidation.
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'external',
        changes: {
          title: 'Spec',
          content: 'Outside',
          tags: ['work'],
          frontmatter: { cover: 'wash:sage', tags: ['work'] },
          modified: t2
        }
      })
    ).toBe(false)
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'sync',
        changes: { title: 'Spec', tags: ['work'], modified: t2 }
      })
    ).toBe(false)

    // Missing `frontmatter` on internal event must fall back to invalidation.
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'Spec',
          content: 'New body',
          tags: ['work'],
          properties: { status: 'draft' },
          modified: t2
        }
      })
    ).toBe(false)

    // Unprovided `aliases` change inside `frontmatter.aliases` must fall back to invalidation.
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'Spec',
          content: 'Old body',
          tags: ['work'],
          frontmatter: { cover: 'wash:sage', tags: ['work'], aliases: ['RenamedAlias'] },
          properties: { status: 'draft' },
          modified: t2
        }
      })
    ).toBe(false)

    // Reserved frontmatter changes (`cover`, `coverFocus`, `writing`) and `headerTags` /
    // `frontmatter.tags` updates patch in place without dropping frontmatter.
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'Spec',
          content: 'New body words',
          tags: ['work', 'pinned', 'inline'],
          headerTags: ['work', 'pinned'],
          frontmatter: {
            cover: 'wash:rose',
            coverFocus: 35,
            writing: { mode: 'focus' },
            tags: ['work', 'pinned']
          },
          properties: { status: 'done' },
          modified: t2,
          wordCount: 3,
          emoji: '🔥',
          iconColor: 'amber'
        }
      })
    ).toBe(true)

    const patched = client.getQueryData<typeof initial>(key)!
    expect(patched.content).toBe('New body words')
    expect(patched.tags).toEqual(['work', 'pinned', 'inline'])
    expect(patched.headerTags).toEqual(['work', 'pinned'])
    expect(patched.frontmatter).toEqual({
      cover: 'wash:rose',
      coverFocus: 35,
      writing: { mode: 'focus' },
      tags: ['work', 'pinned']
    })
    expect(patched.properties).toEqual({ status: 'done' })
    expect(patched.wordCount).toBe(3)
    expect(patched.emoji).toBe('🔥')
    expect(patched.iconColor).toBe('amber')
    expect(patched.aliases).toBe(initial.aliases)

    // Idempotent replay keeps the exact cached object reference.
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'Spec',
          content: 'New body words',
          tags: ['work', 'pinned', 'inline'],
          headerTags: ['work', 'pinned'],
          frontmatter: {
            cover: 'wash:rose',
            coverFocus: 35,
            writing: { mode: 'focus' },
            tags: ['work', 'pinned']
          },
          properties: { status: 'done' },
          modified: t2,
          wordCount: 3,
          emoji: '🔥',
          iconColor: 'amber'
        }
      })
    ).toBe(true)
    expect(client.getQueryData(key)).toBe(patched)

    // Missing content (large-file transition) must fall back to invalidation.
    expect(
      patchNoteInCache(client, 'n1', {
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'Spec',
          tags: ['work'],
          frontmatter: { cover: 'wash:rose' },
          modified: t2
        }
      })
    ).toBe(false)
  })
})
