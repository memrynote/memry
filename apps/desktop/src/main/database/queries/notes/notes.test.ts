import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TestDatabaseResult, TestDb } from '@tests/utils/test-db'
import { createTestDataDb, createTestIndexDb, sql } from '@tests/utils/test-db'
import type { NewNoteCache, PropertyType } from '@memry/db-schema/schema/notes-cache'
import {
  insertNoteCache,
  updateNoteCache,
  deleteNoteCache,
  getNoteCacheById,
  getNoteCacheByPath,
  noteCacheExists,
  listNotesFromCache,
  listNoteCacheUnderFolder,
  countNotes,
  setNoteTags,
  getNoteTags,
  getAllTags,
  findNotesByTag,
  findNotesWithTagInfo,
  pinNoteToTag,
  unpinNoteFromTag,
  renameTag,
  deleteTag,
  removeTagFromNote,
  getOrCreateTag,
  getAllTagDefinitions,
  renameTagDefinition,
  deleteTagDefinition,
  updateTagColor,
  setNoteLinks,
  getOutgoingLinks,
  getIncomingLinks,
  getInboundLinkSourceIds,
  bulkInsertNotes,
  clearNoteCache,
  setNoteProperties,
  getNoteProperties,
  getNotePropertiesAsRecord,
  insertPropertyDefinition,
  updatePropertyDefinition,
  getPropertyDefinition,
  getAllPropertyDefinitions,
  filterNotesByProperty,
  insertNoteSnapshot,
  getNoteSnapshots,
  getLatestSnapshot,
  snapshotExistsWithHash,
  pruneOldSnapshots,
  getJournalEntryByDate,
  journalEntryExistsByDate,
  getHeatmapData,
  getJournalMonthEntries,
  getJournalSameDayEntries,
  getJournalYearStats,
  getJournalStreak,
  deserializeValue,
  serializeValue
} from '.'

const BASE_TIME = new Date('2026-01-15T00:00:00.000Z')

function withTimeZone<T>(timeZone: string, run: () => T): T {
  const previous = process.env.TZ
  process.env.TZ = timeZone
  try {
    return run()
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

describe('notes cache queries', () => {
  let dbResult: TestDatabaseResult
  let db: TestDb

  const createNote = (id: string, overrides: Partial<NewNoteCache> = {}) => {
    return insertNoteCache(db, {
      id,
      path: overrides.path ?? `notes/${id}.md`,
      title: overrides.title ?? `Note ${id}`,
      emoji: overrides.emoji ?? null,
      contentHash: overrides.contentHash ?? `hash-${id}`,
      wordCount: overrides.wordCount ?? 10,
      characterCount: overrides.characterCount ?? 100,
      date: overrides.date ?? null,
      createdAt: overrides.createdAt ?? '2026-01-10T00:00:00.000Z',
      modifiedAt: overrides.modifiedAt ?? '2026-01-12T00:00:00.000Z'
    })
  }

  beforeEach(() => {
    dbResult = createTestIndexDb()
    db = dbResult.db
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
  })

  afterEach(() => {
    vi.useRealTimers()
    dbResult.close()
  })

  it('inserts and retrieves notes by id and path', () => {
    const note = createNote('note-1', { title: 'First Note' })

    expect(getNoteCacheById(db, note.id)?.title).toBe('First Note')
    expect(getNoteCacheByPath(db, note.path)?.id).toBe(note.id)
  })

  it('updates and deletes notes in cache', () => {
    createNote('note-2', { title: 'Old Title' })
    const updated = updateNoteCache(db, 'note-2', { title: 'New Title' })

    expect(updated?.title).toBe('New Title')
    expect(noteCacheExists(db, 'note-2')).toBe(true)

    deleteNoteCache(db, 'note-2')
    expect(noteCacheExists(db, 'note-2')).toBe(false)
  })

  it('lists notes with pagination, folder, tags, and sorting', () => {
    createNote('note-3', { path: 'projects/note-3.md', modifiedAt: '2026-01-11T00:00:00.000Z' })
    createNote('note-4', { path: 'projects/note-4.md', modifiedAt: '2026-01-12T00:00:00.000Z' })
    createNote('note-5', { path: 'archive/note-5.md' })
    createNote('note-6', { path: 'journal/2026-01-10.md', date: '2026-01-10' })

    setNoteTags(db, 'note-3', { header: ['alpha', 'beta'], inline: [] })
    setNoteTags(db, 'note-4', { header: ['alpha'], inline: [] })

    const paged = listNotesFromCache(db, { limit: 1, offset: 1, sortBy: 'title', sortOrder: 'asc' })
    expect(paged).toHaveLength(1)

    const folderFiltered = listNotesFromCache(db, { folder: 'projects' })
    expect(folderFiltered.map((n) => n.id).toSorted()).toEqual(['note-3', 'note-4'])

    const tagFiltered = listNotesFromCache(db, { tags: ['alpha', 'beta'] })
    expect(tagFiltered.map((n) => n.id)).toEqual(['note-3'])

    const sorted = listNotesFromCache(db, { sortBy: 'modified', sortOrder: 'desc' })
    expect(sorted[0].id).toBe('note-4')
  })

  // --------------------------------------------------------------------------
  // #1329: push PR #1316's field choice down into the SQL projection
  // --------------------------------------------------------------------------

  const insertProjectionNote = (id: string, overrides: Partial<NewNoteCache> = {}) =>
    insertNoteCache(db, {
      id,
      path: `notes/${id}.md`,
      title: `Projection ${id}`,
      fileType: 'markdown',
      mimeType: 'text/markdown',
      fileSize: 4096,
      attachmentId: null,
      emoji: '📝',
      localOnly: false,
      contentHash: `hash-${id}`,
      wordCount: 320,
      characterCount: 1800,
      snippet: 'x'.repeat(200),
      date: null,
      clock: null,
      syncedAt: null,
      createdAt: '2026-01-10T00:00:00.000Z',
      modifiedAt: '2026-01-12T00:00:00.000Z',
      indexedAt: '2026-01-14T00:00:00.000Z',
      ...overrides
    })

  it('#1329: the default shape still returns the whole note_cache row, byte for byte', () => {
    insertProjectionNote('proj-1')

    // Byte-level golden: the full-shape row must survive the projection change
    // untouched, including column order, for every existing caller.
    expect(JSON.stringify(listNotesFromCache(db))).toBe(
      '[{"id":"proj-1","path":"notes/proj-1.md","title":"Projection proj-1","fileType":"markdown",' +
        '"mimeType":"text/markdown","fileSize":4096,"attachmentId":null,"emoji":"📝","iconColor":null,"cover":null,' +
        '"frontmatterHash":null,"taskIds":null,' +
        '"taskChecks":null,"localOnly":false,' +
        '"contentHash":"hash-proj-1","pendingWriteHash":null,"wordCount":320,"characterCount":1800,"snippet":"' +
        'x'.repeat(200) +
        '","date":null,"clock":null,"syncedAt":null,"createdAt":"2026-01-10T00:00:00.000Z",' +
        '"modifiedAt":"2026-01-12T00:00:00.000Z","indexedAt":"2026-01-14T00:00:00.000Z"}]'
    )
  })

  it("#1329: shape: 'tree' selects only the columns the sidebar shape maps", () => {
    insertProjectionNote('proj-2')

    const [row] = listNotesFromCache(db, { shape: 'tree' })

    expect(Object.keys(row)).toEqual([
      'id',
      'path',
      'title',
      'date',
      'fileType',
      'emoji',
      'iconColor',
      'taskIds',
      'localOnly',
      'wordCount',
      'createdAt',
      'modifiedAt'
    ])
    expect('snippet' in row).toBe(false)
    expect('mimeType' in row).toBe(false)
    expect('fileSize' in row).toBe(false)
  })

  it("#1329: shape: 'tree' honours the same filters, sorting and paging", () => {
    insertProjectionNote('tree-a', {
      path: 'projects/tree-a.md',
      modifiedAt: '2026-01-11T00:00:00.000Z'
    })
    insertProjectionNote('tree-b', {
      path: 'projects/tree-b.md',
      modifiedAt: '2026-01-12T00:00:00.000Z'
    })
    insertProjectionNote('tree-c', { path: 'archive/tree-c.md' })
    insertProjectionNote('tree-d', { path: 'journal/2026-01-10.md', date: '2026-01-10' })
    setNoteTags(db, 'tree-a', { header: ['alpha', 'beta'], inline: [] })
    setNoteTags(db, 'tree-b', { header: ['alpha'], inline: [] })

    const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

    expect(ids(listNotesFromCache(db, { shape: 'tree', folder: 'projects' })).toSorted()).toEqual(
      ids(listNotesFromCache(db, { folder: 'projects' })).toSorted()
    )
    expect(ids(listNotesFromCache(db, { shape: 'tree', tags: ['alpha', 'beta'] }))).toEqual([
      'tree-a'
    ])
    expect(
      ids(listNotesFromCache(db, { shape: 'tree', sortBy: 'modified', sortOrder: 'desc' }))
    ).toEqual(ids(listNotesFromCache(db, { sortBy: 'modified', sortOrder: 'desc' })))
    expect(
      ids(listNotesFromCache(db, { shape: 'tree', limit: 1, offset: 1, sortBy: 'title' }))
    ).toEqual(ids(listNotesFromCache(db, { limit: 1, offset: 1, sortBy: 'title' })))
  })

  it('#1329: the tree projection cuts the row bytes SQLite marshals for a whole-vault fetch', () => {
    for (let i = 0; i < 500; i++) {
      insertProjectionNote(`bulk-${i}`)
    }

    const fullRows = listNotesFromCache(db, { limit: 10000 })
    const treeRows = listNotesFromCache(db, { limit: 10000, shape: 'tree' })

    // Same rows either way — this is a column cut, not a row cut.
    expect(treeRows).toHaveLength(fullRows.length)
    expect(treeRows).toHaveLength(500)

    const fullBytes = JSON.stringify(fullRows).length
    const treeBytes = JSON.stringify(treeRows).length

    // Measured: 315,061 B → 111,171 B for these 500 rows (−64.7%).
    expect(treeBytes).toBeLessThan(fullBytes * 0.55)
  })

  it('counts notes with folder filters', () => {
    createNote('note-7', { path: 'projects/note-7.md' })
    createNote('note-8', { path: 'projects/note-8.md' })
    createNote('note-9', { path: 'archive/note-9.md' })
    createNote('note-10', { path: 'journal/2026-01-11.md', date: '2026-01-11' })

    expect(countNotes(db)).toBe(3)
    expect(countNotes(db, 'projects')).toBe(2)
  })

  it('lists every file under a folder, and only that folder, whatever LIKE wildcards its name holds', () => {
    createNote('under-1', { path: 'my_notes/a.md' })
    createNote('under-2', { path: 'my_notes/deep/b.md' })
    createNote('under-3', { path: 'myXnotes/c.md' })
    createNote('under-4', { path: 'my_notes.md' })

    const ids = listNoteCacheUnderFolder(db, 'my_notes/')
      .map((row) => row.id)
      .toSorted()
    expect(ids).toEqual(['under-1', 'under-2'])
  })

  it('manages note tags and tag listings, preserving case', () => {
    createNote('note-11')
    setNoteTags(db, 'note-11', { header: ['Work', 'Personal'], inline: [] })

    expect(getNoteTags(db, 'note-11').toSorted()).toEqual(['Personal', 'Work'])
    const tags = getAllTags(db)
    expect(tags).toEqual(
      expect.arrayContaining([
        { tag: 'Work', count: 1 },
        { tag: 'Personal', count: 1 }
      ])
    )
  })

  it('treats tag identity case-insensitively', () => {
    createNote('note-11a')
    createNote('note-11b')
    // Case variants on one note collapse to the first spelling
    setNoteTags(db, 'note-11a', { header: ['Work', 'work'], inline: [] })
    expect(getNoteTags(db, 'note-11a')).toEqual(['Work'])

    // Lookups match regardless of case, counts merge across notes
    setNoteTags(db, 'note-11b', { header: ['WORK'], inline: [] })
    expect(findNotesByTag(db, 'work').length).toBe(2)
    const tags = getAllTags(db)
    expect(tags).toEqual(expect.arrayContaining([expect.objectContaining({ count: 2 })]))
  })

  it('records which tags the header holds, keeping a header copy over an inline one', () => {
    createNote('note-11c')
    setNoteTags(db, 'note-11c', { header: ['Work'], inline: ['focus', 'work'] })

    const rows = db.all<{ tag: string; in_header: number }>(
      sql`SELECT tag, in_header FROM note_tags WHERE note_id = 'note-11c' ORDER BY position`
    )
    expect(rows).toEqual([
      { tag: 'Work', in_header: 1 },
      { tag: 'focus', in_header: 0 }
    ])
  })

  it('finds notes by tags with pinned metadata', () => {
    createNote('note-12', { title: 'Pinned Note' })
    createNote('note-13', { title: 'Regular Note' })
    setNoteTags(db, 'note-12', { header: ['alpha'], inline: [] })
    setNoteTags(db, 'note-13', { header: ['alpha'], inline: [] })

    pinNoteToTag(db, 'note-12', 'alpha')

    const results = findNotesWithTagInfo(db, 'alpha')
    expect(results[0].id).toBe('note-12')
    expect(results[0].isPinned).toBe(true)
    expect(findNotesByTag(db, 'alpha').length).toBe(2)
  })

  it('supports tag pinning, renaming, deletion, and removal', () => {
    createNote('note-14')
    setNoteTags(db, 'note-14', { header: ['alpha'], inline: [] })

    pinNoteToTag(db, 'note-14', 'alpha')
    unpinNoteFromTag(db, 'note-14', 'alpha')

    expect(getNoteTags(db, 'note-14')).toEqual(['alpha'])

    renameTag(db, 'alpha', 'beta')
    expect(getNoteTags(db, 'note-14')).toEqual(['beta'])

    removeTagFromNote(db, 'note-14', 'beta')
    expect(getNoteTags(db, 'note-14')).toEqual([])

    setNoteTags(db, 'note-14', { header: ['gamma'], inline: [] })
    deleteTag(db, 'gamma')
    expect(getNoteTags(db, 'note-14')).toEqual([])
  })

  it('manages tag definitions and colors', () => {
    const dataDbResult = createTestDataDb()
    const dataDb = dataDbResult.db

    try {
      getOrCreateTag(dataDb, 'alpha')
      getOrCreateTag(dataDb, 'beta')
      updateTagColor(dataDb, 'alpha', 'red')
      renameTagDefinition(dataDb, 'beta', 'gamma')

      const definitions = getAllTagDefinitions(dataDb)
      const alpha = definitions.find((t) => t.name === 'alpha')
      const gamma = definitions.find((t) => t.name === 'gamma')

      expect(alpha?.color).toBe('red')
      expect(gamma).toBeDefined()

      deleteTagDefinition(dataDb, 'alpha')
      const afterDelete = getAllTagDefinitions(dataDb)
      expect(afterDelete.find((t) => t.name === 'alpha')).toBeUndefined()
    } finally {
      dataDbResult.close()
    }
  })

  it('manages note links and link resolution', () => {
    createNote('note-16', { title: 'Source' })
    createNote('note-17', { title: 'Target' })

    setNoteLinks(db, 'note-16', [
      { targetTitle: 'Target', targetId: 'note-17' },
      { targetTitle: 'Unresolved' }
    ])

    expect(getOutgoingLinks(db, 'note-16')).toHaveLength(2)
    expect(getIncomingLinks(db, 'note-17')[0].sourceId).toBe('note-16')

    expect(getInboundLinkSourceIds(db, 'note-17', 'anything', 'anything.md')).toEqual(['note-16'])
    expect(getInboundLinkSourceIds(db, 'no-such-note', 'UNRESOLVED', 'x.md')).toEqual(['note-16'])
    expect(getInboundLinkSourceIds(db, 'no-such-note', 'Target', 'x.md')).toEqual([])
  })

  it('bulk inserts notes and clears cache', () => {
    bulkInsertNotes(db, [
      {
        id: 'note-18',
        path: 'notes/note-18.md',
        title: 'Bulk 1',
        contentHash: 'hash-18',
        wordCount: 1,
        characterCount: 10,
        date: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 'note-19',
        path: 'notes/note-19.md',
        title: 'Bulk 2',
        contentHash: 'hash-19',
        wordCount: 1,
        characterCount: 10,
        date: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z'
      }
    ])

    expect(countNotes(db)).toBe(2)

    setNoteTags(db, 'note-18', { header: ['alpha'], inline: [] })
    setNoteLinks(db, 'note-18', [{ targetTitle: 'Bulk 2', targetId: 'note-19' }])
    clearNoteCache(db)
    expect(countNotes(db)).toBe(0)
  })

  it('stores and retrieves note properties', () => {
    createNote('note-20')
    const inferType = (name: string, value: unknown): PropertyType => {
      if (typeof value === 'number') return 'number'
      if (typeof value === 'boolean') return 'checkbox'
      // Arrays no longer supported, fallback to text
      if (Array.isArray(value)) return 'text'
      if (name === 'date') return 'date'
      return 'text'
    }

    setNoteProperties(
      db,
      'note-20',
      { priority: 5, archived: false, date: '2026-01-10' },
      inferType,
      'file'
    )

    const properties = getNoteProperties(db, 'note-20')
    expect(properties).toEqual(
      expect.arrayContaining([
        { name: 'priority', value: 5, type: 'number' },
        { name: 'archived', value: false, type: 'checkbox' }
      ])
    )

    const record = getNotePropertiesAsRecord(db, 'note-20')
    expect(record.priority).toBe(5)
  })

  it('manages property definitions', () => {
    insertPropertyDefinition(db, {
      name: 'priority',
      type: 'number',
      options: null,
      defaultValue: null,
      color: null
    })

    updatePropertyDefinition(db, 'priority', { type: 'rating' })
    expect(getPropertyDefinition(db, 'priority')?.type).toBe('rating')

    const defs = getAllPropertyDefinitions(db)
    expect(defs.map((d) => d.name)).toContain('priority')
  })

  it('filters notes by properties', () => {
    createNote('note-21')
    setNoteProperties(
      db,
      'note-21',
      { status: 'open', score: 3, due: '2026-01-20', kind: 'alpha' },
      (_name, value) => (typeof value === 'number' ? 'number' : 'text'),
      'file'
    )

    expect(filterNotesByProperty(db, 'status', 'open').map((n) => n.id)).toEqual(['note-21'])
    expect(filterNotesByProperty(db, 'score', '3').map((n) => n.id)).toEqual(['note-21'])
    expect(filterNotesByProperty(db, 'due', '2026-01-20').map((n) => n.id)).toEqual(['note-21'])
    expect(filterNotesByProperty(db, 'kind', 'alpha').map((n) => n.id)).toEqual(['note-21'])
  })

  it('manages note snapshots', () => {
    createNote('note-22')
    insertNoteSnapshot(db, {
      id: 'snap-1',
      noteId: 'note-22',
      fileContent: 'Content 1',
      title: 'Note 22',
      wordCount: 2,
      contentHash: 'hash-1',
      reason: 'auto',
      createdAt: '2026-01-15T00:00:00.000Z'
    })
    insertNoteSnapshot(db, {
      id: 'snap-2',
      noteId: 'note-22',
      fileContent: 'Content 2',
      title: 'Note 22',
      wordCount: 3,
      contentHash: 'hash-2',
      reason: 'auto',
      createdAt: '2026-01-16T00:00:00.000Z'
    })

    const snapshots = getNoteSnapshots(db, 'note-22')
    expect(snapshots[0].id).toBe('snap-2')
    expect(getLatestSnapshot(db, 'note-22')?.id).toBe('snap-2')
    expect(snapshotExistsWithHash(db, 'note-22', 'hash-1')).toBe(true)

    const pruned = pruneOldSnapshots(db, 'note-22', 1)
    expect(pruned).toBe(1)
  })

  it('returns journal entries and statistics', () => {
    createNote('journal-1', {
      path: 'journal/2026-01-13.md',
      title: 'Journal 1',
      date: '2026-01-13',
      wordCount: 5,
      characterCount: 100
    })
    createNote('journal-2', {
      path: 'journal/2026-01-14.md',
      title: 'Journal 2',
      date: '2026-01-14',
      wordCount: 6,
      characterCount: 200
    })
    createNote('journal-3', {
      path: 'journal/2026-01-15.md',
      title: 'Journal 3',
      date: '2026-01-15',
      wordCount: 8,
      characterCount: 600
    })

    expect(getJournalEntryByDate(db, '2026-01-14')?.id).toBe('journal-2')
    expect(journalEntryExistsByDate(db, '2026-01-15')).toBe(true)

    const heatmap = getHeatmapData(db, 2026)
    expect(heatmap).toHaveLength(3)

    const monthEntries = getJournalMonthEntries(db, 2026, 1)
    expect(monthEntries[0].date).toBe('2026-01-15')

    const yearStats = getJournalYearStats(db, 2026)
    expect(yearStats[0].entryCount).toBe(3)

    const streak = withTimeZone('UTC', () => getJournalStreak(db))
    expect(streak.currentStreak).toBe(3)
    expect(streak.longestStreak).toBe(3)
    expect(streak.lastEntryDate).toBe('2026-01-15')
  })

  it('counts the streak from the local date east of UTC before UTC midnight', () => {
    for (let day = 20; day <= 30; day++) createNote(`n${day}`, { date: `2026-11-${day}` })
    for (const day of ['01', '02', '03']) createNote(`d${day}`, { date: `2026-12-${day}` })
    // 2026-12-03 01:00 in UTC+3 is still 2026-12-02 in UTC.
    vi.setSystemTime(new Date('2026-12-02T22:00:00.000Z'))

    const streak = withTimeZone('Etc/GMT-3', () => getJournalStreak(db))

    expect(streak.currentStreak).toBe(14)
    expect(streak.longestStreak).toBe(14)
  })

  it("keeps yesterday's streak west of UTC after UTC midnight", () => {
    for (let day = 20; day <= 30; day++) createNote(`n${day}`, { date: `2026-11-${day}` })
    createNote('d01', { date: '2026-12-01' })
    // 2026-12-02 20:00 in UTC-5 is already 2026-12-03 in UTC.
    vi.setSystemTime(new Date('2026-12-03T01:00:00.000Z'))

    const streak = withTimeZone('Etc/GMT+5', () => getJournalStreak(db))

    expect(streak.currentStreak).toBe(12)
  })

  it('finds the same day in other years, newest first, with leap days on Feb 28', () => {
    for (const date of ['2024-02-28', '2024-02-29', '2025-02-28', '2026-02-27', '2027-02-28']) {
      createNote(`j${date}`, { path: `journal/${date}.md`, date })
    }

    expect(getJournalSameDayEntries(db, '2027-02-28').map((row) => row.date)).toEqual([
      '2025-02-28',
      '2024-02-29',
      '2024-02-28'
    ])
    expect(getJournalSameDayEntries(db, '2028-02-29').map((row) => row.date)).toEqual([
      '2027-02-28',
      '2025-02-28',
      '2024-02-29'
    ])
  })
})

describe('deserializeValue — relation', () => {
  it('round-trips a relation array', () => {
    const value = ['memry://note/nte_1', 'memry://task/tsk_2']
    expect(deserializeValue(serializeValue(value), 'relation')).toEqual(value)
  })

  it('falls back to a single-element array for non-array JSON', () => {
    expect(deserializeValue('memry://note/nte_1', 'relation')).toEqual(['memry://note/nte_1'])
  })

  it('returns null for a null value', () => {
    expect(deserializeValue(null, 'relation')).toBeNull()
  })
})
