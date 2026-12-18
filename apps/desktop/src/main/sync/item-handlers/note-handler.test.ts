import { describe, it, expect, vi, beforeEach, afterAll, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import * as path from 'path'
import type { ApplyContext } from '@memry/sync-client/item-handlers/types'
import { makeCtx, makeNotePayload } from '@tests/utils/fixtures/sync-item-handlers'
import type * as FrontmatterModule from '../../vault/frontmatter'
import type * as BulkApplyModule from '../bulk-apply'
import type * as FileOpsModule from '../../vault/file-ops'

const VAULT_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-note-handler-'))

vi.mock('../../database/client', () => ({
  getIndexDatabase: vi.fn(() => ({}))
}))

vi.mock('../../vault/note-snapshots', async () => await import('../../vault/notes'))
vi.mock('../../vault/notes-versions', async () => await import('../../vault/notes'))
vi.mock('../../vault/notes-crud', async () => await import('../../vault/notes'))
vi.mock('../../vault/notes-io', async () => await import('../../vault/notes'))
vi.mock('../../vault/notes', () => ({
  getVaultRoot: vi.fn(() => VAULT_ROOT),
  toRelativePath: vi.fn((p: string) => path.relative(VAULT_ROOT, p)),
  toAbsolutePath: vi.fn((p: string) => path.join(VAULT_ROOT, p))
}))

vi.mock('../../vault/frontmatter', async (importOriginal) => ({
  mergeTagLists: (await importOriginal<typeof FrontmatterModule>()).mergeTagLists,
  parseNote: vi.fn(() => ({
    frontmatter: { id: 'note-1', title: 'a1', tags: ['local'] },
    content: 'old content'
  })),
  serializeNote: vi.fn(() => '---\n---\ncontent'),
  serializeParsedNote: vi.fn(() => '---\n---\ncontent'),
  replacePropertiesOnRoot: vi.fn((frontmatter, properties) => {
    const next = { ...frontmatter }
    delete next.properties
    return { ...next, ...properties }
  })
}))

const mockLearnCanonicalPropertyType = vi.fn(
  (_db: unknown, _name: string, _value: unknown) => 'number'
)
vi.mock('../../vault/note-sync', () => ({
  // No case twin shares a file here (#5498).
  findCanonicalNoteForFile: () => null,
  syncNoteToCache: vi.fn(),
  syncFileToCache: vi.fn(),
  deleteNoteFromCache: vi.fn(),
  learnCanonicalPropertyType: (db: unknown, name: string, value: unknown) =>
    mockLearnCanonicalPropertyType(db, name, value)
}))

const mockGetNoteMetadataById = vi.fn(() => undefined)
const mockUpdateNoteMetadata = vi.fn()

vi.mock('@main/database/queries/notes', () => ({
  reindexNoteNames: vi.fn(() => []),
  reresolveLinks: vi.fn(() => ({ sourceIds: [], targetIds: [] })),
  pathLinkKeys: vi.fn(() => []),
  noteCacheExists: vi.fn(() => true),
  getNoteCacheById: vi.fn(() => undefined),
  getNoteCacheByPath: vi.fn(() => undefined),
  getNoteTags: vi.fn(() => []),
  setNoteTags: vi.fn(),
  updateNoteCache: vi.fn(),
  setNoteProperties: vi.fn()
}))

vi.mock('@memry/storage-data', () => ({
  getNoteMetadataById: (...args: unknown[]) => mockGetNoteMetadataById(...args),
  updateNoteMetadata: (...args: unknown[]) => mockUpdateNoteMetadata(...args)
}))

vi.mock('../../lib/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  }))
}))

vi.mock('../note-sync', () => ({
  extractFolderFromPath: vi.fn(() => null)
}))

const mockFlushProjectionEvents = vi.fn()
vi.mock('../../projections', () => ({
  flushProjectionEvents: (...args: unknown[]) => mockFlushProjectionEvents(...args)
}))

// The frontmatter→project_links reconcile the sync paths perform is stubbed
// out here. Its real behaviour is covered against a real data DB in
// note-handler.project-links.test.ts.
const mockReconcileNoteLinks = vi.fn()
vi.mock('../../projections/projectors/note-project-links-projector', () => ({
  reconcileNoteLinks: (...args: unknown[]) => mockReconcileNoteLinks(...args)
}))
vi.mock('../../database/queries/projects', () => ({
  isMarkdownNote: vi.fn(() => true)
}))

const mockCleanupProjectLinksForDeletedNote = vi.fn(() => Promise.resolve())
vi.mock('../../notes/runtime-effects', () => ({
  cleanupProjectLinksForDeletedNote: (...args: unknown[]) =>
    mockCleanupProjectLinksForDeletedNote(...(args as []))
}))

vi.mock('../crdt-network-update', async () => await import('../crdt-writeback'))
vi.mock('../crdt-writeback-port', async () => {
  const writeback = await import('../crdt-writeback')
  return { crdtWriteback: () => writeback }
})
vi.mock('../crdt-writeback', () => ({}))

const mockPurgeCrdtDoc = vi.fn(() => Promise.resolve())
const mockDeleteSyncedVaultFile = vi.fn()
vi.mock('../bulk-apply', async () => {
  const actual = await vi.importActual<typeof BulkApplyModule>('../bulk-apply')
  return {
    ...actual,
    deleteSyncedVaultFile: (...args: unknown[]) => mockDeleteSyncedVaultFile(...args)
  }
})

const mockScheduleDeletedFolderPrune = vi.fn()
vi.mock('../deleted-folder-prune', () => ({
  scheduleDeletedFolderPrune: (...args: unknown[]) => mockScheduleDeletedFolderPrune(...args)
}))

vi.mock('../crdt-provider', () => ({
  getCrdtProvider: () => ({ purge: mockPurgeCrdtDoc })
}))

const mockNoteRevived = vi.fn()
vi.mock('../note-attachment-revival', () => ({
  noteRevived: (...args: unknown[]) => mockNoteRevived(...args)
}))

const mockApplyPinnedTags = vi.fn()
vi.mock('@memry/sync-client/item-handlers/note-pin-helpers', () => ({
  applyPinnedTags: (...args: unknown[]) => mockApplyPinnedTags(...args)
}))

vi.mock('./note-handler-sync-helpers', () => ({
  buildNotePushPayload: vi.fn(),
  fetchLocalNote: vi.fn(),
  seedUnclockedNotes: vi.fn()
}))

vi.mock('../../vault/file-ops', async () => {
  const actual = await vi.importActual<typeof FileOpsModule>('../../vault/file-ops')
  return {
    ...actual,
    atomicWrite: vi.fn().mockResolvedValue(undefined)
  }
})

vi.mock('../../vault/attachments', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getNoteAttachmentsDir: vi.fn((vaultPath: string, noteId: string) =>
    path.join(vaultPath, 'attachments', noteId)
  )
}))

vi.mock('../../vault/status', async () => await import('../../vault/index'))
vi.mock('../../vault/index', () => ({
  getStatus: vi.fn(() => ({ path: VAULT_ROOT }))
}))

import { noteHandler } from './note-handler'
import {
  MISSING_PROBE_LIMIT,
  markDownloadFailed,
  markDownloadRequested,
  resetAttachmentDownloadSession
} from '@memry/sync-client/attachment-download-state'
import { asClientDb, createTestDatabase, type TestDatabaseResult } from '@tests/utils/test-db'
import { getBaseline, writeBaseline } from '../../vault-locks/store'
import { parseNote, serializeParsedNote } from '../../vault/frontmatter'
import { deleteNoteFromCache, syncFileToCache, syncNoteToCache } from '../../vault/note-sync'
import {
  getNoteCacheByPath,
  setNoteProperties,
  setNoteTags,
  updateNoteCache
} from '@main/database/queries/notes'
import { NotesChannels } from '@memry/contracts/ipc-channels'
import {
  attachmentEvents,
  type AttachmentDownloadNeededEvent
} from '@memry/sync-client/attachment-events'
import { extractFolderFromPath } from '../note-sync'
import {
  buildNotePushPayload,
  fetchLocalNote,
  seedUnclockedNotes
} from './note-handler-sync-helpers'

describe('noteHandler.applyUpsert — path collision', () => {
  let ctx: ApplyContext
  let testDb: TestDatabaseResult
  const takenRelPaths = new Set<string>()

  afterAll(() => {
    fs.rmSync(VAULT_ROOT, { recursive: true, force: true })
  })

  afterEach(() => {
    testDb.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    // A real data DB: a remote delete clears the note's reminders through it.
    testDb = createTestDatabase()
    ctx = makeCtx(testDb)
    takenRelPaths.clear()
    mockGetNoteMetadataById.mockReturnValue(undefined)

    fs.rmSync(VAULT_ROOT, { recursive: true, force: true })
    fs.mkdirSync(VAULT_ROOT, { recursive: true })

    vi.mocked(getNoteCacheByPath).mockImplementation((_db, p) =>
      takenRelPaths.has(p)
        ? ({ id: 'existing', path: p } as ReturnType<typeof getNoteCacheByPath>)
        : undefined
    )

    vi.mocked(syncNoteToCache).mockImplementation((_db, data, _opts) => {
      takenRelPaths.add(data.path)
      return {} as ReturnType<typeof syncNoteToCache>
    })
    vi.mocked(setNoteProperties).mockImplementation((_db, _itemId, properties, getType) => {
      for (const [name, value] of Object.entries(properties)) {
        getType(name, value)
      }
    })
  })

  it('assigns unique paths when two notes share the same title and folder', () => {
    // #given — two sync payloads with identical title + folder
    const payloadA = makeNotePayload()
    const payloadB = makeNotePayload()

    // #when — both are applied in sequence
    const resultA = noteHandler.applyUpsert(ctx, 'note-1', payloadA, {})
    const resultB = noteHandler.applyUpsert(ctx, 'note-2', payloadB, {})

    // #then — both succeed with different paths
    expect(resultA).toBe('applied')
    expect(resultB).toBe('applied')

    const calls = vi.mocked(syncNoteToCache).mock.calls
    const pathA = calls[0][1].path
    const pathB = calls[1][1].path

    expect(pathA).toBe(path.join('a1', 'a1.md'))
    expect(pathB).toBe(path.join('a1', 'a1 1.md'))
    expect(pathA).not.toBe(pathB)
  })

  it('deduplicates path when local note_cache already has matching path', () => {
    // #given — path already exists in note_cache
    takenRelPaths.add(path.join('a1', 'a1.md'))

    // #when
    const result = noteHandler.applyUpsert(ctx, 'note-new', makeNotePayload(), {})

    // #then
    expect(result).toBe('applied')

    const calls = vi.mocked(syncNoteToCache).mock.calls
    expect(calls[0][1].path).toBe(path.join('a1', 'a1 1.md'))
  })

  it('increments suffix when multiple collisions exist', () => {
    // #given — two paths already taken
    takenRelPaths.add(path.join('a1', 'a1.md'))
    takenRelPaths.add(path.join('a1', 'a1 1.md'))

    // #when
    const result = noteHandler.applyUpsert(ctx, 'note-new', makeNotePayload(), {})

    // #then
    expect(result).toBe('applied')

    const calls = vi.mocked(syncNoteToCache).mock.calls
    expect(calls[0][1].path).toBe(path.join('a1', 'a1 2.md'))
  })

  // A sender whose clock runs ahead sends a `modifiedAt` past this device's
  // now. Read as edited since its sync, the note owed its file to a store that
  // never held the doc, and the file replaced the server body everywhere.
  it.each([
    { when: 'a new note', existing: undefined },
    {
      when: 'an existing note',
      existing: {
        id: 'note-1',
        title: 'a1',
        path: path.join('a1', 'a1.md'),
        fileType: 'markdown',
        clock: { dev1: 1 },
        createdAt: '2024-01-01T00:00:00.000Z',
        modifiedAt: '2024-01-01T00:00:00.000Z'
      }
    }
  ])('writes $when from a sender whose clock runs ahead as synced', ({ existing }) => {
    mockGetNoteMetadataById.mockReturnValue(existing)
    const ahead = '2999-01-01T00:00:00.000Z'

    noteHandler.applyUpsert(ctx, 'note-1', makeNotePayload({ title: 'a1', modifiedAt: ahead }), {
      dev1: 2
    })

    const row = mockUpdateNoteMetadata.mock.calls[0][2] as { syncedAt: string; modifiedAt?: string }
    const modifiedAt = row.modifiedAt ?? vi.mocked(syncNoteToCache).mock.calls[0][1].modifiedAt
    expect(modifiedAt).toBe(ahead)
    expect(modifiedAt <= row.syncedAt).toBe(true)
  })

  it('updates existing markdown note tags, properties, emoji, cache metadata, and events', () => {
    // #given — remote metadata is newer for an existing markdown note
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      emoji: null,
      fileType: 'markdown',
      mimeType: null,
      fileSize: null,
      attachmentId: null,
      clock: { dev1: 1 },
      createdAt: '2024-01-01T00:00:00.000Z',
      modifiedAt: '2024-01-01T00:00:00.000Z'
    })
    fs.mkdirSync(path.join(VAULT_ROOT, 'a1'), { recursive: true })
    fs.writeFileSync(path.join(VAULT_ROOT, 'a1', 'a1.md'), '---\n---\nold content')

    // #when
    const result = noteHandler.applyUpsert(
      ctx,
      'note-1',
      makeNotePayload({
        title: 'a1',
        tags: ['remote'],
        properties: { Rating: 5 },
        pinnedTags: ['remote'],
        emoji: 'sparkles'
      }),
      { dev1: 2 }
    )

    // #then
    expect(result).toBe('applied')
    expect(setNoteTags).toHaveBeenCalledWith({}, 'note-1', { header: ['remote'], inline: [] })
    expect(setNoteProperties).toHaveBeenCalledWith(
      {},
      'note-1',
      { Rating: 5 },
      expect.any(Function),
      'wire'
    )
    const getType = vi.mocked(setNoteProperties).mock.calls[0][3]
    expect(getType('Rating', 5)).toBe('number')
    expect(mockLearnCanonicalPropertyType).toHaveBeenCalledWith(ctx.db, 'Rating', 5)
    expect(mockApplyPinnedTags).toHaveBeenCalledWith({}, 'note-1', ['remote'])
    expect(mockUpdateNoteMetadata).toHaveBeenCalledWith(
      ctx.db,
      'note-1',
      expect.objectContaining({
        title: 'a1',
        emoji: 'sparkles',
        clock: { dev1: 2 },
        propertyDefinitionNames: ['Rating']
      })
    )
    // `changes` is not decoration: renderer subscribers dereference it without
    // guarding, so an emit that omits it throws once per pulled note. `content`
    // must stay out — this branch never rewrites the note body.
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.UPDATED, {
      id: 'note-1',
      changes: { title: 'a1', emoji: 'sparkles', tags: ['remote'] },
      source: 'sync'
    })
    expect(ctx.emit).toHaveBeenCalledWith('notes:tags-changed', {})
  })

  it('renames an existing markdown note and removes empty parent folders', () => {
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      title: 'a1',
      path: path.join('Old', 'a1.md'),
      emoji: null,
      fileType: 'markdown',
      mimeType: null,
      fileSize: null,
      attachmentId: null,
      clock: { dev1: 1 },
      createdAt: '2024-01-01T00:00:00.000Z',
      modifiedAt: '2024-01-01T00:00:00.000Z'
    })
    vi.mocked(extractFolderFromPath).mockReturnValueOnce('Old')
    fs.mkdirSync(path.join(VAULT_ROOT, 'Old'), { recursive: true })
    fs.writeFileSync(path.join(VAULT_ROOT, 'Old', 'a1.md'), '---\n---\nold content')
    fs.writeFileSync(path.join(VAULT_ROOT, 'Old', '.DS_Store'), '')

    const result = noteHandler.applyUpsert(
      ctx,
      'note-1',
      makeNotePayload({
        title: 'Renamed',
        folderPath: 'New',
        tags: ['remote'],
        properties: {},
        emoji: 'memo'
      }),
      { dev1: 2 }
    )

    expect(result).toBe('applied')
    expect(serializeParsedNote).toHaveBeenCalled()
    expect(updateNoteCache).toHaveBeenCalledWith(
      {},
      'note-1',
      expect.objectContaining({ path: path.join('New', 'Renamed.md') })
    )
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.RENAMED, {
      id: 'note-1',
      oldPath: path.join('Old', 'a1.md'),
      newPath: path.join('New', 'Renamed.md'),
      oldTitle: 'a1',
      newTitle: 'Renamed',
      source: 'sync'
    })
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.MOVED, {
      id: 'note-1',
      oldPath: path.join('Old', 'a1.md'),
      newPath: path.join('New', 'Renamed.md'),
      source: 'sync'
    })
  })

  it('preserves a legacy bracketed basename on a folder-only move (no retroactive rename)', () => {
    // #given — a legacy on-disk file whose basename predates the sanitizer widening
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      title: 'Team [q3]',
      path: path.join('Old', 'Team [q3].md'),
      emoji: null,
      fileType: 'markdown',
      mimeType: null,
      fileSize: null,
      attachmentId: null,
      clock: { dev1: 1 },
      createdAt: '2024-01-01T00:00:00.000Z',
      modifiedAt: '2024-01-01T00:00:00.000Z'
    })
    vi.mocked(extractFolderFromPath).mockReturnValueOnce('Old')
    fs.mkdirSync(path.join(VAULT_ROOT, 'Old'), { recursive: true })
    fs.writeFileSync(path.join(VAULT_ROOT, 'Old', 'Team [q3].md'), '---\n---\nold content')

    // #when — only the folder changes; the title is unchanged
    const result = noteHandler.applyUpsert(
      ctx,
      'note-1',
      makeNotePayload({ title: 'Team [q3]', folderPath: 'New', properties: {} }),
      { dev1: 2 }
    )

    // #then — basename is preserved byte-for-byte, only the folder moves
    expect(result).toBe('applied')
    expect(updateNoteCache).toHaveBeenCalledWith(
      {},
      'note-1',
      expect.objectContaining({ path: path.join('New', 'Team [q3].md') })
    )
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.MOVED, {
      id: 'note-1',
      oldPath: path.join('Old', 'Team [q3].md'),
      newPath: path.join('New', 'Team [q3].md'),
      source: 'sync'
    })
    expect(ctx.emit).not.toHaveBeenCalledWith(NotesChannels.events.RENAMED, expect.any(Object))
  })

  it('returns conflict for concurrent markdown updates and tolerates frontmatter write failures', () => {
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      emoji: null,
      fileType: 'markdown',
      mimeType: null,
      fileSize: null,
      attachmentId: null,
      clock: { dev1: 1 },
      createdAt: '2024-01-01T00:00:00.000Z',
      modifiedAt: '2024-01-01T00:00:00.000Z'
    })
    vi.mocked(parseNote).mockImplementationOnce(() => {
      throw new Error('bad yaml')
    })

    const result = noteHandler.applyUpsert(
      ctx,
      'note-1',
      makeNotePayload({
        title: 'a1',
        tags: ['remote'],
        properties: null,
        emoji: 'sparkles'
      }),
      { dev2: 1 }
    )

    expect(result).toBe('conflict')
    expect(updateNoteCache).toHaveBeenCalledWith(
      {},
      'note-1',
      expect.objectContaining({ emoji: 'sparkles', clock: { dev1: 1, dev2: 1 } })
    )
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.UPDATED, {
      id: 'note-1',
      changes: { title: 'a1', emoji: 'sparkles', tags: ['remote'] },
      source: 'sync'
    })
  })

  it.each([
    { label: 'absent (older peer)', patch: {}, expected: 'orange', emitted: false },
    { label: 'explicit null', patch: { iconColor: null }, expected: null, emitted: true },
    { label: 'known color', patch: { iconColor: 'teal' }, expected: 'teal', emitted: true },
    {
      label: 'unknown future color',
      patch: { iconColor: 'future-indigo' },
      expected: 'future-indigo',
      emitted: true
    }
  ])(
    'honors §13.4 for note iconColor when remote payload has iconColor $label',
    ({ patch, expected, emitted }) => {
      mockGetNoteMetadataById.mockReturnValue({
        id: 'note-1',
        title: 'a1',
        path: path.join('a1', 'a1.md'),
        emoji: 'icon:UserIcon',
        iconColor: 'orange',
        fileType: 'markdown',
        mimeType: null,
        fileSize: null,
        attachmentId: null,
        clock: { dev1: 1 },
        createdAt: '2024-01-01T00:00:00.000Z',
        modifiedAt: '2024-01-01T00:00:00.000Z'
      })

      const result = noteHandler.applyUpsert(
        ctx,
        'note-1',
        makeNotePayload({
          title: 'a1',
          emoji: 'icon:UserIcon',
          ...patch
        }),
        { dev1: 2 }
      )

      expect(result).toBe('applied')
      expect(updateNoteCache).toHaveBeenCalledWith(
        {},
        'note-1',
        expect.objectContaining({ iconColor: expected })
      )
      expect(mockUpdateNoteMetadata).toHaveBeenCalledWith(
        ctx.db,
        'note-1',
        expect.objectContaining({ iconColor: expected })
      )
      const updatedCall = vi
        .mocked(ctx.emit)
        .mock.calls.find(([channel]) => channel === NotesChannels.events.UPDATED)
      const changes = (updatedCall?.[1] as { changes: Record<string, unknown> } | undefined)
        ?.changes
      expect('iconColor' in (changes ?? {})).toBe(emitted)
      expect(changes?.iconColor).toBe(emitted ? expected : undefined)
    }
  )

  it('skips an existing markdown note when the local clock is newer', () => {
    // #given
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      fileType: 'markdown',
      clock: { dev1: 3 }
    })

    // #when
    const result = noteHandler.applyUpsert(ctx, 'note-1', makeNotePayload(), { dev1: 2 })

    // #then
    expect(result).toBe('skipped')
    expect(mockUpdateNoteMetadata).not.toHaveBeenCalled()
    expect(ctx.emit).not.toHaveBeenCalled()
  })

  it('creates a binary note placeholder and emits an attachment download request', () => {
    // #given
    const downloads: unknown[] = []
    const handler = (event: unknown) => downloads.push(event)
    attachmentEvents.onDownloadNeeded(handler)

    try {
      // #when
      const result = noteHandler.applyUpsert(
        ctx,
        'file-1',
        makeNotePayload({
          title: 'Report',
          content: undefined,
          fileType: 'pdf',
          mimeType: 'application/pdf',
          attachmentId: 'att-1',
          folderPath: 'Files'
        }),
        { dev1: 1 }
      )

      // #then
      expect(result).toBe('applied')
      expect(syncFileToCache).toHaveBeenCalledWith(
        {},
        expect.objectContaining({
          id: 'file-1',
          title: 'Report',
          fileType: 'pdf',
          mimeType: 'application/pdf'
        })
      )
      expect(downloads).toEqual([
        expect.objectContaining({
          noteId: 'file-1',
          attachmentId: 'att-1',
          diskPath: path.join(VAULT_ROOT, 'Files', 'Report.pdf')
        })
      ])
      expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.CREATED, {
        note: {
          id: 'file-1',
          path: path.join('Files', 'Report.pdf'),
          title: 'Report'
        },
        source: 'sync'
      })
    } finally {
      attachmentEvents.offDownloadNeeded(handler)
    }
  })

  // #5616: an open downloading the file holds its claim. A second request
  // would release that claim when auto-download is off.
  it('asks for no second download of a pulled binary note an open is downloading', () => {
    const downloads: unknown[] = []
    const handler = (event: unknown) => downloads.push(event)
    attachmentEvents.onDownloadNeeded(handler)
    resetAttachmentDownloadSession()
    markDownloadRequested('file-1', 'att-1')

    try {
      const result = noteHandler.applyUpsert(
        ctx,
        'file-1',
        makeNotePayload({
          title: 'Report',
          content: undefined,
          fileType: 'pdf',
          mimeType: 'application/pdf',
          attachmentId: 'att-1',
          folderPath: 'Files'
        }),
        { dev1: 1 }
      )

      expect(result).toBe('applied')
      expect(downloads).toEqual([])
    } finally {
      attachmentEvents.offDownloadNeeded(handler)
      resetAttachmentDownloadSession()
    }
  })

  it('updates and moves an existing binary note without touching frontmatter', () => {
    mockGetNoteMetadataById.mockReturnValue({
      id: 'file-1',
      title: 'Report',
      path: path.join('Old', 'Report.pdf'),
      emoji: null,
      fileType: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 1024,
      attachmentId: 'att-old',
      clock: { dev1: 1 },
      createdAt: '2024-01-01T00:00:00.000Z',
      modifiedAt: '2024-01-01T00:00:00.000Z'
    })
    vi.mocked(extractFolderFromPath).mockReturnValueOnce('Old')
    fs.mkdirSync(path.join(VAULT_ROOT, 'Old'), { recursive: true })
    fs.writeFileSync(path.join(VAULT_ROOT, 'Old', 'Report.pdf'), 'pdf')

    const result = noteHandler.applyUpsert(
      ctx,
      'file-1',
      makeNotePayload({
        title: 'Quarterly',
        fileType: 'pdf',
        mimeType: 'application/pdf',
        attachmentId: 'att-new',
        folderPath: 'Archive',
        emoji: 'file'
      }),
      { dev1: 2 }
    )

    expect(result).toBe('applied')
    expect(updateNoteCache).toHaveBeenCalledWith(
      {},
      'file-1',
      expect.objectContaining({
        path: path.join('Archive', 'Quarterly.pdf'),
        title: 'Quarterly',
        emoji: 'file'
      })
    )
    expect(mockUpdateNoteMetadata).toHaveBeenCalledWith(
      ctx.db,
      'file-1',
      expect.objectContaining({
        path: path.join('Archive', 'Quarterly.pdf'),
        title: 'Quarterly',
        attachmentId: 'att-new'
      })
    )
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.RENAMED, expect.any(Object))
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.MOVED, expect.any(Object))
  })

  it('applies remote delete only when the remote clock is newer', () => {
    // #given
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      fileType: 'markdown',
      clock: { dev1: 1 }
    })

    // #when
    const applied = noteHandler.applyDelete(ctx, 'note-1', { dev1: 2 })

    // #then
    expect(applied).toBe('applied')
    expect(deleteNoteFromCache).toHaveBeenCalledWith({}, 'note-1')
    expect(mockDeleteSyncedVaultFile).toHaveBeenCalledWith(path.join(VAULT_ROOT, 'a1', 'a1.md'))
    expect(ctx.emit).toHaveBeenCalledWith(NotesChannels.events.DELETED, {
      id: 'note-1',
      path: path.join('a1', 'a1.md'),
      source: 'sync'
    })
    // A remote delete must run the same project-link cleanup as the local path,
    // otherwise the receiving device keeps orphan links + a dangling home note.
    expect(mockCleanupProjectLinksForDeletedNote).toHaveBeenCalledWith('note-1')
    expect(mockNoteRevived).not.toHaveBeenCalled()

    vi.clearAllMocks()
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-1',
      path: path.join('a1', 'a1.md'),
      clock: { dev1: 3 }
    })

    expect(noteHandler.applyDelete(ctx, 'note-1', { dev1: 2 })).toBe('skipped')
    expect(deleteNoteFromCache).not.toHaveBeenCalled()
    expect(mockCleanupProjectLinksForDeletedNote).not.toHaveBeenCalled()
    // This device's push revives the note; its freed attachments are checked (#3054).
    expect(mockNoteRevived).toHaveBeenCalledWith('note-1')
  })

  it('re-checks the note folder after a remote delete, for a folder deleted on the peer (#2512)', () => {
    mockGetNoteMetadataById.mockReturnValueOnce({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      fileType: 'markdown',
      clock: { dev1: 1 }
    })
    vi.mocked(extractFolderFromPath).mockReturnValueOnce('a1')

    expect(noteHandler.applyDelete(ctx, 'note-1', { dev1: 2 })).toBe('applied')
    expect(extractFolderFromPath).toHaveBeenCalledWith(path.join('a1', 'a1.md'))
    expect(mockScheduleDeletedFolderPrune).toHaveBeenCalledWith(ctx.db, 'a1')
  })

  it('purges the CRDT doc of a note deleted on a peer', async () => {
    // #given a doc left in the provider's map outlives the note. The
    // inactive-doc sweep re-pulls exactly that map, and the write-back it
    // schedules finds no index row and re-creates the note.
    mockGetNoteMetadataById.mockReturnValueOnce({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      fileType: 'markdown',
      clock: { dev1: 1 }
    })

    expect(noteHandler.applyDelete(ctx, 'note-1', { dev1: 2 })).toBe('applied')
    expect(mockPurgeCrdtDoc).toHaveBeenCalledWith('note-1')
  })

  it('purges no doc for a remote delete it refuses', async () => {
    mockGetNoteMetadataById.mockReturnValueOnce({
      id: 'note-1',
      path: path.join('a1', 'a1.md'),
      clock: { dev1: 3 }
    })

    expect(noteHandler.applyDelete(ctx, 'note-1', { dev1: 2 })).toBe('skipped')
    expect(mockPurgeCrdtDoc).not.toHaveBeenCalled()
  })

  it('drops the locked-text baseline of a note deleted on a peer (#2606)', () => {
    const dataDb = asClientDb(testDb.db)
    writeBaseline(dataDb, 'note-1', 'locked text\n', 'hash-locked')
    writeBaseline(dataDb, 'note-2', 'other\n', 'hash-other')
    mockGetNoteMetadataById.mockReturnValueOnce({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      fileType: 'markdown',
      clock: { dev1: 1 }
    })

    expect(noteHandler.applyDelete(ctx, 'note-1', { dev1: 2 })).toBe('applied')

    expect(getBaseline(dataDb, 'note-1')).toBeUndefined()
    expect(getBaseline(dataDb, 'note-2')?.content).toBe('other\n')
  })

  it('skips delete for missing notes and deletes without a remote clock', () => {
    mockGetNoteMetadataById.mockReturnValueOnce(undefined)
    expect(noteHandler.applyDelete(ctx, 'missing')).toBe('skipped')

    mockGetNoteMetadataById.mockReturnValueOnce({
      id: 'note-1',
      title: 'a1',
      path: path.join('a1', 'a1.md'),
      fileType: 'markdown',
      clock: { dev1: 1 }
    })

    expect(noteHandler.applyDelete(ctx, 'note-1')).toBe('applied')
    expect(deleteNoteFromCache).toHaveBeenCalledWith({}, 'note-1')
  })

  it('delegates local fetch, push payload build, and seeding to sync helpers', () => {
    vi.mocked(fetchLocalNote).mockReturnValueOnce({ title: 'Local' })
    vi.mocked(buildNotePushPayload).mockReturnValueOnce('{"title":"Local"}')
    vi.mocked(seedUnclockedNotes).mockReturnValueOnce(2)
    const queue = {} as Parameters<typeof noteHandler.seedUnclocked>[2]

    expect(noteHandler.fetchLocal(ctx.db, 'note-1')).toEqual({ title: 'Local' })
    expect(noteHandler.buildPushPayload(ctx.db, 'note-1', 'dev1', 'update')).toBe(
      '{"title":"Local"}'
    )
    expect(noteHandler.seedUnclocked(ctx.db, 'dev1', queue)).toBe(2)
    expect(seedUnclockedNotes).toHaveBeenCalledWith('dev1', queue)
  })
})

describe('noteHandler.applyUpsert — embedded attachment references', () => {
  let ctx: ApplyContext
  let downloadEvents: Array<{
    noteId: string
    attachmentId: string
    diskPath: string
    intoDir?: boolean
    recencyHint?: number
  }>
  // What was asked for; the claim is the requester's hold on it.
  const listener = ({
    noteId,
    attachmentId,
    diskPath,
    intoDir,
    recencyHint
  }: AttachmentDownloadNeededEvent): void => {
    downloadEvents.push({ noteId, attachmentId, diskPath, intoDir, recencyHint })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    ctx = makeCtx()
    downloadEvents = []
    mockGetNoteMetadataById.mockReturnValue(undefined)
    fs.rmSync(VAULT_ROOT, { recursive: true, force: true })
    fs.mkdirSync(VAULT_ROOT, { recursive: true })
    attachmentEvents.onDownloadNeeded(listener)
  })

  afterEach(() => {
    attachmentEvents.offDownloadNeeded(listener)
  })

  it('requests directory downloads for referenced attachments on create and persists the list', () => {
    const result = noteHandler.applyUpsert(
      ctx,
      'note-att-create',
      makeNotePayload({ attachmentReferences: ['att-a', 'att-b'] }),
      {}
    )

    expect(result).toBe('applied')
    // recencyHint is the payload's modifiedAt — the queue's recently-used-first
    // ordering hint (#1829).
    const recency = Date.parse('2024-01-01T00:00:00.000Z')
    expect(downloadEvents).toEqual([
      {
        noteId: 'note-att-create',
        attachmentId: 'att-a',
        diskPath: path.join(VAULT_ROOT, 'attachments', 'note-att-create'),
        intoDir: true,
        recencyHint: recency
      },
      {
        noteId: 'note-att-create',
        attachmentId: 'att-b',
        diskPath: path.join(VAULT_ROOT, 'attachments', 'note-att-create'),
        intoDir: true,
        recencyHint: recency
      }
    ])
    expect(mockUpdateNoteMetadata).toHaveBeenCalledWith(
      expect.anything(),
      'note-att-create',
      expect.objectContaining({ attachmentReferences: ['att-a', 'att-b'] })
    )
  })

  it('merges remote references into local ones on update and dedupes repeated requests', () => {
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-att-update',
      path: path.join('a1', 'a1.md'),
      title: 'a1',
      emoji: null,
      fileType: 'markdown',
      clock: { d1: 1 },
      attachmentReferences: ['att-a']
    } as unknown as ReturnType<typeof mockGetNoteMetadataById>)

    const payload = makeNotePayload({ folderPath: null, attachmentReferences: ['att-b'] })
    const result = noteHandler.applyUpsert(ctx, 'note-att-update', payload, { d1: 2 })

    expect(result).toBe('applied')
    expect(downloadEvents).toEqual([
      {
        noteId: 'note-att-update',
        attachmentId: 'att-b',
        diskPath: path.join(VAULT_ROOT, 'attachments', 'note-att-update'),
        intoDir: true,
        recencyHint: Date.parse('2024-01-01T00:00:00.000Z')
      }
    ])
    expect(mockUpdateNoteMetadata).toHaveBeenCalledWith(
      expect.anything(),
      'note-att-update',
      expect.objectContaining({ attachmentReferences: ['att-a', 'att-b'] })
    )

    // Re-applying the same note (steady-state pull) must not re-emit requests.
    downloadEvents = []
    noteHandler.applyUpsert(ctx, 'note-att-update', payload, { d1: 3 })
    expect(downloadEvents).toEqual([])
  })

  // #2294 review: an identical equal-clock re-delivery writes nothing, but it is
  // the only re-request for downloads that died with the process.
  it('re-requests attachments for an identical equal-clock re-delivery it skips', () => {
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-att-echo',
      path: path.join('a1', 'a1.md'),
      title: 'a1',
      emoji: null,
      fileType: 'markdown',
      clock: { d1: 2 },
      attachmentReferences: ['att-a']
    } as unknown as ReturnType<typeof mockGetNoteMetadataById>)
    const payload = makeNotePayload({ attachmentReferences: ['att-a'] })
    vi.mocked(buildNotePushPayload).mockReturnValueOnce(JSON.stringify(payload))
    resetAttachmentDownloadSession()

    const result = noteHandler.applyUpsert(ctx, 'note-att-echo', payload, { d1: 2 })

    expect(result).toBe('skipped')
    expect(mockUpdateNoteMetadata).not.toHaveBeenCalled()
    expect(ctx.emit).not.toHaveBeenCalled()
    expect(downloadEvents.map((e) => e.attachmentId)).toEqual(['att-a'])
  })

  it('leaves the stored reference list untouched when the payload carries none', () => {
    const result = noteHandler.applyUpsert(ctx, 'note-att-none', makeNotePayload(), {})

    expect(result).toBe('applied')
    expect(downloadEvents).toEqual([])
    const call = mockUpdateNoteMetadata.mock.calls.find((c) => c[1] === 'note-att-none')
    expect(call).toBeTruthy()
    expect((call![2] as Record<string, unknown>).attachmentReferences).toBeUndefined()
  })

  it('re-requests downloads after a vault teardown clears the session guard', () => {
    // #given — a note whose attachment was already requested this session
    const payload = makeNotePayload({ attachmentReferences: ['att-a'] })
    noteHandler.applyUpsert(ctx, 'note-att-vault', payload, {})
    noteHandler.applyUpsert(ctx, 'note-att-vault', payload, {})
    expect(downloadEvents).toHaveLength(1)

    // #when — the vault is switched (stopSyncRuntime → resetSyncServiceSingletons)
    resetAttachmentDownloadSession()
    noteHandler.applyUpsert(ctx, 'note-att-vault', payload, {})

    // #then — the guard no longer carries the previous vault's keys, so the new
    // vault's copy of the note asks for its attachment again
    expect(downloadEvents).toHaveLength(2)
  })
})

/**
 * The 404 loop of #1588, at the seam that produced it: a real data DB behind
 * `ctx.db`, the real event bus, and the real handler deciding what to ask for.
 */
describe('noteHandler.applyUpsert — attachments the server does not have', () => {
  let ctx: ApplyContext
  let testDb: TestDatabaseResult
  let downloadEvents: Array<{ noteId: string; attachmentId: string }>
  const listener = (e: { noteId: string; attachmentId: string }): void => {
    downloadEvents.push({ noteId: e.noteId, attachmentId: e.attachmentId })
  }
  const notFound = (): Error => Object.assign(new Error('404'), { statusCode: 404 })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-19T10:00:00.000Z'))
    resetAttachmentDownloadSession()
    testDb = createTestDatabase()
    ctx = makeCtx(testDb)
    downloadEvents = []
    mockGetNoteMetadataById.mockReturnValue(undefined)
    fs.rmSync(VAULT_ROOT, { recursive: true, force: true })
    fs.mkdirSync(VAULT_ROOT, { recursive: true })
    attachmentEvents.onDownloadNeeded(listener)
  })

  afterEach(() => {
    attachmentEvents.offDownloadNeeded(listener)
    resetAttachmentDownloadSession()
    testDb.close()
    vi.useRealTimers()
  })

  it('stops asking for a 404 attachment across sync stop/start, and finally prunes it', () => {
    const payload = makeNotePayload({ attachmentReferences: ['att-dead'] })
    const syncDb = ctx.db

    // #given — every probe the policy allows, each followed by the server's 404
    // and by the runtime teardown that used to wipe the only guard there was.
    for (let probe = 1; probe <= MISSING_PROBE_LIMIT; probe++) {
      noteHandler.applyUpsert(ctx, 'note-dead', payload, {})
      expect(downloadEvents).toHaveLength(probe)
      markDownloadFailed(syncDb, 'note-dead', 'att-dead', notFound())
      resetAttachmentDownloadSession()
      vi.setSystemTime(new Date(Date.now() + 25 * 60 * 60 * 1000))
    }

    // #when — the note is pulled again, on a fresh runtime, a year later
    vi.setSystemTime(new Date(Date.now() + 365 * 24 * 60 * 60 * 1000))
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-dead',
      path: path.join('a1', 'a1.md'),
      title: 'a1',
      emoji: null,
      fileType: 'markdown',
      clock: { d1: 1 },
      attachmentReferences: ['att-dead']
    } as unknown as ReturnType<typeof mockGetNoteMetadataById>)
    mockUpdateNoteMetadata.mockClear()
    noteHandler.applyUpsert(ctx, 'note-dead', payload, { d1: 2 })

    // #then — no further request, and the dead id is gone from the note's
    // manifest instead of being handed to every future device.
    expect(downloadEvents).toHaveLength(MISSING_PROBE_LIMIT)
    const call = mockUpdateNoteMetadata.mock.calls.find((c) => c[1] === 'note-dead')
    expect((call![2] as Record<string, unknown>).attachmentReferences).toEqual([])
  })

  it('keeps requesting and keeps the reference when the failure is transient', () => {
    const payload = makeNotePayload({ attachmentReferences: ['att-flaky'] })
    const syncDb = ctx.db

    noteHandler.applyUpsert(ctx, 'note-flaky', payload, {})
    expect(downloadEvents).toHaveLength(1)
    markDownloadFailed(syncDb, 'note-flaky', 'att-flaky', new Error('server unreachable'))

    // Backoff holds the immediate re-pull off…
    noteHandler.applyUpsert(ctx, 'note-flaky', payload, {})
    expect(downloadEvents).toHaveLength(1)

    // …and once it elapses the attachment is asked for again.
    vi.setSystemTime(new Date(Date.now() + 61 * 1000))
    mockGetNoteMetadataById.mockReturnValue({
      id: 'note-flaky',
      path: path.join('a1', 'a1.md'),
      title: 'a1',
      emoji: null,
      fileType: 'markdown',
      clock: { d1: 1 },
      attachmentReferences: ['att-flaky']
    } as unknown as ReturnType<typeof mockGetNoteMetadataById>)
    mockUpdateNoteMetadata.mockClear()
    noteHandler.applyUpsert(ctx, 'note-flaky', payload, { d1: 2 })
    expect(downloadEvents).toHaveLength(2)

    const call = mockUpdateNoteMetadata.mock.calls.find((c) => c[1] === 'note-flaky')
    expect((call![2] as Record<string, unknown>).attachmentReferences).toEqual(['att-flaky'])
  })
})
