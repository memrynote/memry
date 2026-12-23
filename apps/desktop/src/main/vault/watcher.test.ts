import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { eq, isNull } from 'drizzle-orm'
import { JournalChannels, NotesChannels } from '@memry/contracts/ipc-channels'
import { noteCache, noteTags, noteLinks } from '@memry/db-schema/schema/notes-cache'
import { noteMetadata, canvases } from '@memry/db-schema/data-schema'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { markRecordsPulled, resetSyncDecision } from '@memry/sync-client/sync-eligibility'
import { createTestVault, createTestNote } from '@tests/utils/test-vault'
import {
  createTestDataDb,
  createTestIndexDb,
  asClientDb,
  type TestDatabaseResult
} from '@tests/utils/test-db'
import type { VaultConfig } from '@memry/contracts/vault-api'
import { MockBrowserWindow } from '@tests/utils/mock-electron'
import { BrowserWindow, ipcMain, shell } from 'electron'
import { parseNote, serializeNote } from './frontmatter'
import { trackPendingDelete, clearAllPendingDeletes, hasPendingDeletes } from './rename-tracker'
import { createNoteDerivedStateProjector } from '../projections/projectors/note-derived-state-projector'
import {
  flushProjectionEvents,
  startProjectionRuntime,
  stopProjectionRuntime
} from '../projections'
import type * as FileOpsModule from './file-ops'
import type * as FileScanModule from './file-scan'
import type * as JournalFolderFollowModule from './journal-folder-follow'
import type * as SceneFileModule from '../canvas/scene-file'

const mockWatch = vi.hoisted(() => vi.fn())
const baseConfig: VaultConfig = {
  excludePatterns: [],
  defaultNoteFolder: 'notes',
  journalFolder: 'journal',
  journalDateFormat: 'YYYY-MM-DD',
  attachmentsFolder: 'attachments'
}

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: vi.fn()
  },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  shell: { trashItem: vi.fn() }
}))

vi.mock('chokidar', () => ({
  default: { watch: mockWatch },
  watch: mockWatch
}))

vi.mock('../database', () => ({
  getIndexDatabase: vi.fn(),
  getDatabase: vi.fn(),
  requireDatabase: vi.fn(),
  updateFtsContent: vi.fn()
}))

vi.mock('../inbox/suggestions', () => ({
  updateNoteEmbedding: vi.fn()
}))

vi.mock('../journal/runtime-effects', () => ({
  enqueueJournalCreate: vi.fn(),
  enqueueJournalDelete: vi.fn(),
  enqueueJournalUpdate: vi.fn(),
  initializeJournalCrdt: vi.fn()
}))

vi.mock('../notes/runtime-effects', () => ({
  syncNoteCreate: vi.fn(),
  syncNoteDelete: vi.fn(),
  syncNoteUpdate: vi.fn(),
  unlinkTasksFromDeletedNote: vi.fn(),
  queueEmbeddedVaultFiles: vi.fn()
}))

// Both readers are spied through to the real implementation: the add path must
// not open the file at all, by either route, and only a spy can tell "did not
// read" from "read and ignored".
vi.mock('./file-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof FileOpsModule>()
  return { ...actual, safeRead: vi.fn(actual.safeRead) }
})

vi.mock('./file-scan', async (importOriginal) => {
  const actual = await importOriginal<typeof FileScanModule>()
  return { ...actual, scanMarkdownFile: vi.fn(actual.scanMarkdownFile) }
})

/**
 * The provider surface the external-edit feed actually uses.
 *
 * `getDoc` alone is not enough any more: a file edited while its note has no
 * editor open is fed through `open`/`closeIfInactive`, so a mock that stops at
 * `getDoc` would make that path throw into a `.catch` and read as a pass.
 */
const crdtProvider = vi.hoisted(() => ({
  getDoc: vi.fn<(noteId: string) => unknown>(() => null),
  open: vi.fn<
    (noteId: string, windowId?: number, options?: { skipSeed?: boolean }) => Promise<unknown>
  >(async () => ({ getXmlFragment: () => ({ length: 0 }) })),
  closeIfInactive: vi.fn(async () => true),
  // A store: these tests read a persisted doc back.
  hasPersistence: vi.fn(() => true),
  isAwaitingMerge: vi.fn(() => false),
  isNoteLocalOnly: vi.fn(() => false)
}))

const replaceNoteBodyInCrdt = vi.hoisted(() => vi.fn(async () => true))

vi.mock('../sync/crdt-provider', () => ({
  ORIGIN_LOCAL: 'local',
  getCrdtProvider: vi.fn(() => crdtProvider)
}))

vi.mock('../sync/crdt-feed', () => ({
  replaceNoteBodyInCrdt
}))

vi.mock('./status', async () => await import('./index'))
vi.mock('./index', () => ({
  getConfig: vi.fn(() => baseConfig),
  getStatus: vi.fn(() => ({ path: null }))
}))

vi.mock('./journal-folder-follow', async (importOriginal) => ({
  ...(await importOriginal<typeof JournalFolderFollowModule>()),
  followJournalFolder: vi.fn()
}))

vi.mock('../canvas/scene-file', async (importOriginal) => {
  const actual = await importOriginal<typeof SceneFileModule>()
  return { ...actual, readCanvasVaultFileSync: vi.fn(actual.readCanvasVaultFileSync) }
})

const buildAssetServiceContext = vi.hoisted(() => vi.fn((): unknown => null))
vi.mock('../canvas/assets/asset-service-context', () => ({ buildAssetServiceContext }))

const enqueueLocalSyncCreate = vi.hoisted(() => vi.fn())
const enqueueLocalSyncDelete = vi.hoisted(() => vi.fn())
vi.mock('../sync/local-mutations', () => ({
  enqueueLocalSyncCreate,
  enqueueLocalSyncUpdate: vi.fn(),
  enqueueLocalSyncDelete
}))

vi.mock('../telemetry/diagnostics', () => ({
  trackMainError: vi.fn(),
  trackMainLog: vi.fn()
}))

import { getIndexDatabase, getDatabase, requireDatabase, updateFtsContent } from '../database'
import {
  enqueueJournalCreate,
  enqueueJournalDelete,
  enqueueJournalUpdate,
  initializeJournalCrdt
} from '../journal/runtime-effects'
import { setJournalConfig } from './journal-config'
import {
  queueEmbeddedVaultFiles,
  syncNoteCreate,
  syncNoteDelete,
  syncNoteUpdate,
  unlinkTasksFromDeletedNote
} from '../notes/runtime-effects'
import { recordAppWrite } from './app-writes'
import { createNote } from './notes'
import * as databaseClient from '../database/client'
import { noteHandler } from '../sync/item-handlers/note-handler'
import type { ApplyContext, DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { updateNoteEmbedding } from '../inbox/suggestions'
import { getConfig, getStatus } from './index'
import { followJournalFolder } from './journal-folder-follow'
import { safeRead } from './file-ops'
import { scanMarkdownFile } from './file-scan'
import { clearIngestBackfill, drainIngestBackfill } from './ingest-backfill'
import { trackMainError } from '../telemetry/diagnostics'
import { VaultWatcher, getWatcher, startWatcher, stopWatcher } from './watcher'
import { syncFolderConfigRename } from '../notes/folder-config-effects'
import { withAppFolderChange } from './app-folder-changes'
import { closeActivityLog, listActivity, openActivityLog } from './activity-log'
import { CanvasChannels } from '@memry/contracts/canvas-api'
import { createCanvas } from '../canvas/store'
import { readCanvasVaultFileSync, resolveCanvasFile } from '../canvas/scene-file'
import { getOrCreateVaultUuid } from '../agent/storage/vault-id'
import { canvasAssetDiskPath } from '../canvas/assets/asset-service'
import { listAssetsByCanvas, recordAsset } from '../canvas/assets/asset-store'
import { removeCanvas } from '../canvas/delete'
import { reconcileCanvasFiles } from '../canvas/reconcile'
import { canvasHandler } from '../sync/item-handlers/canvas-handler'
import { CanvasFolderChannels } from '@memry/contracts/canvas-folder-api'
import {
  registerCanvasFolderHandlers,
  unregisterCanvasFolderHandlers
} from '../ipc/canvas-folder-handlers'

describe('vault watcher', () => {
  let vault: ReturnType<typeof createTestVault>
  let dataDb: TestDatabaseResult
  let indexDb: TestDatabaseResult
  let window: MockBrowserWindow

  beforeEach(() => {
    vault = createTestVault('watcher')
    // The watcher queues deletes only while the vault's database is there.
    fs.writeFileSync(path.join(vault.memryDir, 'data.db'), '')
    dataDb = createTestDataDb()
    indexDb = createTestIndexDb()
    indexDb.sqlite.pragma('foreign_keys = ON')

    vi.mocked(getDatabase).mockReturnValue(asClientDb(dataDb.db))
    vi.mocked(getIndexDatabase).mockReturnValue(indexDb.db)
    vi.mocked(updateFtsContent).mockImplementation(() => false)
    vi.mocked(updateNoteEmbedding).mockResolvedValue(false)
    vi.mocked(getConfig).mockReturnValue(baseConfig)

    window = new MockBrowserWindow()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([window as never])
    mockWatch.mockReset()

    startProjectionRuntime([createNoteDerivedStateProjector(() => vault.path)])
    // A device that has pulled: a folder it finds is synced at once (#5255).
    markRecordsPulled()
  })

  afterEach(async () => {
    resetSyncDecision()
    await closeActivityLog()
    await stopProjectionRuntime({ drain: true })
    clearIngestBackfill()
    clearAllPendingDeletes()
    setJournalConfig({ journalFolder: 'journal', journalDateFormat: 'YYYY-MM-DD' })
    indexDb.close()
    dataDb.close()
    vault.cleanup()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  // ==========================================================================
  // T600: handleFileChange updates cache
  // ==========================================================================
  it('updates cache and emits UPDATED when a file changes', async () => {
    const notePath = createTestNote(vault, {
      title: 'change-note',
      content: 'Old content',
      tags: ['alpha']
    })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    await watcher.handleFileAdd(notePath)

    // Files carry no Memry identity — the watcher assigns a fresh internal id
    const initial = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/change-note.md'))
      .get()
    expect(initial).toBeDefined()
    const noteId = initial!.id
    const initialHash = initial?.contentHash
    const initialWordCount = initial?.wordCount ?? 0

    window.webContents.send.mockClear()

    const raw = fs.readFileSync(notePath, 'utf8')
    const parsed = parseNote(raw, path.relative(vault.path, notePath))
    const updatedContent = serializeNote(parsed.frontmatter, 'New content with more words')
    fs.writeFileSync(notePath, updatedContent, 'utf8')

    await watcher.handleFileChange(notePath)

    const updated = indexDb.db.select().from(noteCache).where(eq(noteCache.id, noteId)).get()

    expect(updated?.contentHash).not.toBe(initialHash)
    expect(updated?.wordCount).toBeGreaterThan(initialWordCount)

    const sentCalls = window.webContents.send.mock.calls
    const hasUpdatedEvent = sentCalls.some(
      ([channel, payload]) =>
        channel === NotesChannels.events.UPDATED &&
        typeof payload === 'object' &&
        payload !== null &&
        (payload as { id?: string }).id === noteId
    )
    const hasCreatedEvent = sentCalls.some(
      ([channel, payload]) =>
        channel === NotesChannels.events.CREATED &&
        typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as { note?: { id?: string } }).note === 'object' &&
        (payload as { note?: { id?: string } }).note !== null &&
        (payload as { note?: { id?: string } }).note?.id === noteId
    )

    expect(hasUpdatedEvent || hasCreatedEvent).toBe(true)
  })

  // ==========================================================================
  // T601: add/unlink events sync cache, tags, links
  // ==========================================================================
  it('adds and deletes notes with tags and links', async () => {
    vi.useFakeTimers()
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    const targetPath = createTestNote(vault, {
      title: 'Target Note',
      content: 'Target content'
    })
    await watcher.handleFileAdd(targetPath)

    const notePath = createTestNote(vault, {
      title: 'source-note',
      content: 'See [[Target Note]]',
      tags: ['Alpha', 'Beta']
    })

    await watcher.handleFileAdd(notePath)
    await drainIngestBackfill()

    // Fresh internal id assigned on add — resolve it via the path
    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/source-note.md'))
      .get()
    expect(cached).toBeDefined()
    const noteId = cached!.id
    const canonical = dataDb.db.select().from(noteMetadata).where(eq(noteMetadata.id, noteId)).get()
    expect(canonical?.path).toBe('notes/source-note.md')

    const tags = indexDb.db
      .select()
      .from(noteTags)
      .where(eq(noteTags.noteId, noteId))
      .all()
      .map((tag) => tag.tag)
      .toSorted()
    expect(tags).toEqual(['Alpha', 'Beta'])

    const links = indexDb.db.select().from(noteLinks).where(eq(noteLinks.sourceId, noteId)).all()
    if (!(links.length > 0)) throw new Error('expected: links.length > 0')
    expect(links).toEqual([expect.objectContaining({ targetTitle: 'Target Note' })])

    window.webContents.send.mockClear()

    fs.rmSync(notePath)
    await watcher.handleFileDelete(notePath)
    await vi.advanceTimersByTimeAsync(500)
    // The delete first checks on disk that the file is really gone.
    await vi.waitFor(() => expect(unlinkTasksFromDeletedNote).toHaveBeenCalledWith(noteId))

    const deleted = indexDb.db.select().from(noteCache).where(eq(noteCache.id, noteId)).get()
    expect(deleted).toBeUndefined()
    // A file removed outside the app never reaches `deleteNoteCommand`.
    expect(unlinkTasksFromDeletedNote).toHaveBeenCalledWith(noteId)
    const deletedCanonical = dataDb.db
      .select()
      .from(noteMetadata)
      .where(eq(noteMetadata.id, noteId))
      .get()
    expect(deletedCanonical).toBeUndefined()

    const remainingTags = indexDb.db
      .select()
      .from(noteTags)
      .where(eq(noteTags.noteId, noteId))
      .all()
    expect(remainingTags).toEqual([])

    const remainingLinks = indexDb.db
      .select()
      .from(noteLinks)
      .where(eq(noteLinks.sourceId, noteId))
      .all()
    expect(remainingLinks).toEqual([])

    expect(window.webContents.send).toHaveBeenCalledWith(
      NotesChannels.events.DELETED,
      expect.objectContaining({
        id: noteId,
        path: 'notes/source-note.md',
        source: 'external'
      })
    )
  })

  // ==========================================================================
  // #1454: a body `#hashtag` is index-only — it may not reach the file's
  // frontmatter. The CRDT tag array is authoritative for write-back's `tags:`
  // block, so seeding it from the merged tag list rewrites the user's file the
  // first time they open the note.
  // ==========================================================================
  it('seeds the CRDT with the declared tags only, never the body hash tags', async () => {
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    const notePath = createTestNote(vault, {
      title: 'inline-tag-note',
      content: 'Tagged #hashtag here.',
      tags: ['Declared']
    })

    await watcher.handleFileAdd(notePath)
    await drainIngestBackfill()

    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/inline-tag-note.md'))
      .get()
    const noteId = cached!.id

    // the index still merges the body tag in — search, the tag hub and the
    // graph all depend on that, and none of them touch the file
    const indexedTags = indexDb.db
      .select()
      .from(noteTags)
      .where(eq(noteTags.noteId, noteId))
      .all()
      .map((tag) => tag.tag)
      .toSorted()
    expect(indexedTags).toEqual(['Declared', 'hashtag'])

    // …but only what the file itself declares is handed to the CRDT
    expect(syncNoteCreate).toHaveBeenCalledWith(noteId, 'inline-tag-note', ['Declared'], {
      sizeClass: expect.any(String)
    })
  })

  it('hands the CRDT no tags at all for a note whose only tag is in its body', async () => {
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    const notePath = createTestNote(vault, {
      title: 'body-only-tag-note',
      content: 'Tagged #hashtag here.'
    })

    await watcher.handleFileAdd(notePath)
    await drainIngestBackfill()

    const noteId = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/body-only-tag-note.md'))
      .get()!.id

    // An empty array is the whole fix: `mergeFrontmatter` only forces `tags:`
    // onto the file when the doc's tag array is non-empty.
    expect(syncNoteCreate).toHaveBeenCalledWith(noteId, 'body-only-tag-note', [], {
      sizeClass: expect.any(String)
    })
  })

  // A folder rename re-keys the canonical rows at once and the index in
  // batches, so an old path's unlink can find the index row still there.
  it('syncs no delete for a note moved before its index row followed', async () => {
    vi.useFakeTimers()
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const oldPath = createTestNote(vault, { title: 'moved-note', content: 'Body' })
    await watcher.handleFileAdd(oldPath)
    const noteId = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/moved-note.md'))
      .get()!.id

    fs.mkdirSync(path.join(vault.path, 'Archive'))
    fs.renameSync(oldPath, path.join(vault.path, 'Archive', 'moved-note.md'))
    dataDb.db
      .update(noteMetadata)
      .set({ path: 'Archive/moved-note.md' })
      .where(eq(noteMetadata.id, noteId))
      .run()
    watcher.handleFileDelete(oldPath)
    await vi.advanceTimersByTimeAsync(1000)
    // The settled delete checks the disk before it syncs anything.
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 300))

    expect(syncNoteDelete).not.toHaveBeenCalled()
    expect(
      dataDb.db.select().from(noteMetadata).where(eq(noteMetadata.id, noteId)).get()?.path
    ).toBe('Archive/moved-note.md')
  })

  it('queues no create for the add of a note the app is moving with its folder', async () => {
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const oldPath = createTestNote(vault, { title: 'carried', content: 'Body' })
    await watcher.handleFileAdd(oldPath)
    await drainIngestBackfill()
    const noteId = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/carried.md'))
      .get()!.id
    vi.mocked(syncNoteCreate).mockClear()

    // The rename has moved the file and the canonical row; the index lags.
    const newPath = path.join(vault.path, 'Archive', 'notes', 'carried.md')
    fs.mkdirSync(path.dirname(newPath), { recursive: true })
    fs.renameSync(oldPath, newPath)
    dataDb.db
      .update(noteMetadata)
      .set({ path: 'Archive/notes/carried.md' })
      .where(eq(noteMetadata.id, noteId))
      .run()
    await withAppFolderChange(['notes', 'Archive/notes'], async () => {
      await watcher.handleFileAdd(newPath)
      await drainIngestBackfill()
    })

    expect(syncNoteCreate).not.toHaveBeenCalled()
  })

  // ==========================================================================
  // T602: rename flow integration
  // ==========================================================================
  it('processes rename flow via rename-tracker (content-hash match)', async () => {
    vi.useFakeTimers()
    const oldPath = createTestNote(vault, {
      title: 'old-name',
      content: 'Old content'
    })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    await watcher.handleFileAdd(oldPath)

    const cachedBefore = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/old-name.md'))
      .get()
    expect(cachedBefore).toBeDefined()
    const noteId = cachedBefore!.id

    window.webContents.send.mockClear()

    // External rename: identical bytes at a new path — matched by content hash
    const newPath = path.join(vault.notesDir, 'new-name.md')
    fs.renameSync(oldPath, newPath)

    await watcher.handleFileDelete(oldPath)
    await watcher.handleFileAdd(newPath)
    await vi.advanceTimersByTimeAsync(500)

    const updated = indexDb.db.select().from(noteCache).where(eq(noteCache.id, noteId)).get()

    expect(updated?.path).toBe('notes/new-name.md')
    expect(updated?.title).toBe('new-name')

    expect(window.webContents.send).toHaveBeenCalledWith(
      NotesChannels.events.RENAMED,
      expect.objectContaining({
        id: noteId,
        oldPath: 'notes/old-name.md',
        newPath: 'notes/new-name.md',
        source: 'external'
      })
    )
  })

  // ==========================================================================
  // T603: watcher startup/shutdown and cleanup
  // ==========================================================================
  it('starts and stops the watcher, cleaning resources', async () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()

    const addListener = (event: string, handler: (...args: unknown[]) => void) => {
      const existing = listeners.get(event) ?? []
      existing.push(handler)
      listeners.set(event, existing)
    }

    const trigger = (event: string, ...args: unknown[]) => {
      for (const handler of listeners.get(event) ?? []) {
        handler(...args)
      }
    }

    const mockWatcher = {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        addListener(event, handler)
        return mockWatcher
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        addListener(event, handler)
        return mockWatcher
      }),
      close: vi.fn().mockResolvedValue(undefined)
    }

    mockWatch.mockReturnValue(mockWatcher)

    const startPromise = startWatcher(vault.path)
    trigger('ready')
    await startPromise

    expect(mockWatch).toHaveBeenCalledWith([vault.path], expect.any(Object))

    expect(getWatcher().isWatching()).toBe(true)

    trackPendingDelete('pending-note', 'hash-pending', 'notes/pending.md', vi.fn())
    expect(hasPendingDeletes()).toBe(true)

    await stopWatcher()

    expect(mockWatcher.close).toHaveBeenCalled()
    expect(getWatcher().isWatching()).toBe(false)
    expect(hasPendingDeletes()).toBe(false)
  })

  it('records and syncs a folder created outside the app (#2841)', async () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const trigger = (event: string, ...args: unknown[]) => {
      for (const handler of listeners.get(event) ?? []) handler(...args)
    }
    const mockWatcher = {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return mockWatcher
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return mockWatcher
      }),
      close: vi.fn().mockResolvedValue(undefined)
    }
    mockWatch.mockReturnValue(mockWatcher)
    const startPromise = startWatcher(vault.path)
    trigger('ready')
    await startPromise

    dataDb.db
      .insert(folderConfigs)
      .values({ path: 'Styled', icon: 'star', createdAt: 'x', modifiedAt: 'x' })
      .run()
    fs.mkdirSync(path.join(vault.path, 'Finder', 'Empty'), { recursive: true })
    trigger('addDir', path.join(vault.path, 'Finder'))
    trigger('addDir', path.join(vault.path, 'Finder', 'Empty'))
    trigger('addDir', path.join(vault.path, 'Styled'))
    vi.mocked(getConfig).mockReturnValue({ ...baseConfig, excludePatterns: ['ignored'] })
    trigger('addDir', vault.path)
    trigger('addDir', path.join(vault.path, 'journal'))
    trigger('addDir', path.join(vault.path, 'journal', '2026'))
    trigger('addDir', path.join(vault.path, 'canvases'))
    trigger('addDir', path.join(vault.path, 'canvases', 'Board'))
    trigger('addDir', path.join(vault.path, 'ignored', 'deep'))

    const rows = dataDb.db.select().from(folderConfigs).all()
    expect(
      rows.toSorted((a, b) => a.path.localeCompare(b.path)).map((r) => [r.path, r.icon])
    ).toEqual([
      ['Finder', null],
      ['Finder/Empty', null],
      ['Styled', 'star']
    ])
    expect(enqueueLocalSyncCreate.mock.calls).toEqual([
      ['folder_config', 'Finder'],
      ['folder_config', 'Finder/Empty']
    ])
    await stopWatcher()
  })

  it('tombstones the records of a folder removed outside the app (#2850)', async () => {
    vi.useFakeTimers()
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const trigger = (event: string, ...args: unknown[]) => {
      for (const handler of listeners.get(event) ?? []) handler(...args)
    }
    const mockWatcher = {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return mockWatcher
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return mockWatcher
      }),
      close: vi.fn().mockResolvedValue(undefined)
    }
    mockWatch.mockReturnValue(mockWatcher)
    const startPromise = startWatcher(vault.path)
    trigger('ready')
    await startPromise

    for (const [folder, icon] of [
      ['Gone', 'star'],
      ['Gone/Child', null],
      ['Back', null],
      ['journal', null]
    ] as const) {
      dataDb.db
        .insert(folderConfigs)
        .values({ path: folder, icon, createdAt: 'x', modifiedAt: 'x' })
        .run()
    }
    fs.mkdirSync(path.join(vault.path, 'Back'))

    // Deleted in Finder, children reported before the parent.
    trigger('unlinkDir', path.join(vault.path, 'Gone', 'Child'))
    trigger('unlinkDir', path.join(vault.path, 'Gone'))
    // Removed and recreated (an editor's atomic swap) inside the window.
    trigger('unlinkDir', path.join(vault.path, 'Back'))
    // Hidden folders never get a row from the watcher, nor lose one.
    trigger('unlinkDir', path.join(vault.path, 'journal'))
    enqueueLocalSyncDelete.mockClear()

    await vi.advanceTimersByTimeAsync(1000)

    const rows = dataDb.db.select().from(folderConfigs).all()
    expect(
      rows.toSorted((a, b) => a.path.localeCompare(b.path)).map((r) => [r.path, r.icon])
    ).toEqual([
      ['Back', null],
      ['journal', null]
    ])
    expect(
      enqueueLocalSyncDelete.mock.calls
        .map((c) => c.slice(0, 2))
        .toSorted((a, b) => String(a[1]).localeCompare(String(b[1])))
    ).toEqual([
      ['folder_config', 'Gone'],
      ['folder_config', 'Gone/Child']
    ])
    await stopWatcher()
  })

  async function startMockWatcher() {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const add = (event: string, handler: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler])
      return mockWatcher
    }
    const mockWatcher = {
      on: vi.fn(add),
      once: vi.fn(add),
      close: vi.fn().mockResolvedValue(undefined)
    }
    mockWatch.mockReturnValue(mockWatcher)
    const trigger = (event: string, ...args: unknown[]) => {
      for (const handler of listeners.get(event) ?? []) handler(...args)
    }
    const startPromise = startWatcher(vault.path)
    trigger('ready')
    await startPromise
    return trigger
  }

  it('keeps the icons of an in-app rename that outlasts the settle window (#2850)', async () => {
    vi.useFakeTimers()
    const trigger = await startMockWatcher()
    dataDb.db
      .insert(folderConfigs)
      .values({ path: 'Moved', icon: 'moon', createdAt: 'x', modifiedAt: 'x' })
      .run()
    fs.mkdirSync(path.join(vault.path, 'Renamed'))

    // A large subtree: the app moves notes for longer than the settle window
    // before it re-keys the rows.
    await withAppFolderChange(['Moved', 'Renamed'], async () => {
      trigger('unlinkDir', path.join(vault.path, 'Moved'))
      await vi.advanceTimersByTimeAsync(5000)
      syncFolderConfigRename('Moved', 'Renamed')
    })
    await vi.advanceTimersByTimeAsync(5000)

    const rows = dataDb.db.select().from(folderConfigs).all()
    expect(rows.map((r) => [r.path, r.icon])).toEqual([['Renamed', 'moon']])
    await stopWatcher()
  })

  it('leaves the rows of a folder the app is changing to the app (#2850)', async () => {
    vi.useFakeTimers()
    const trigger = await startMockWatcher()
    dataDb.db
      .insert(folderConfigs)
      .values({ path: 'Owned/Sub', icon: 'star', createdAt: 'x', modifiedAt: 'x' })
      .run()

    await withAppFolderChange(['Owned'], async () => {
      trigger('unlinkDir', path.join(vault.path, 'Owned', 'Sub'))
    })
    enqueueLocalSyncDelete.mockClear()
    await vi.advanceTimersByTimeAsync(5000)

    const rows = dataDb.db.select().from(folderConfigs).all()
    expect(rows.map((r) => [r.path, r.icon])).toEqual([['Owned/Sub', 'star']])
    expect(enqueueLocalSyncDelete).not.toHaveBeenCalled()
    await stopWatcher()
  })

  it('applies watcher ignore rules and forwards watcher errors', async () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const addListener = (event: string, handler: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler])
    }
    const trigger = (event: string, ...args: unknown[]) => {
      for (const handler of listeners.get(event) ?? []) handler(...args)
    }

    const mockWatcher = {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        addListener(event, handler)
        return mockWatcher
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        addListener(event, handler)
        return mockWatcher
      }),
      close: vi.fn().mockResolvedValue(undefined)
    }
    mockWatch.mockReturnValue(mockWatcher)

    const watcher = new VaultWatcher()
    const onError = vi.fn()
    const startPromise = watcher.start({
      vaultPath: vault.path,
      excludePatterns: ['ignored'],
      onError
    })

    const ignored = mockWatch.mock.calls[0][1].ignored as (
      filePath: string,
      stats?: { isFile: () => boolean }
    ) => boolean
    expect(ignored(path.join(vault.path, '.hidden'))).toBe(true)
    expect(ignored(path.join(vault.path, 'notes', 'ignored', 'note.md'))).toBe(true)
    expect(ignored(path.join(vault.path, 'notes', 'draft.tmp'), { isFile: () => true })).toBe(true)
    expect(ignored(path.join(vault.path, 'notes', 'draft.md'), { isFile: () => true })).toBe(false)
    expect(ignored(path.join(vault.path, 'notes'), { isFile: () => false })).toBe(false)

    trigger('error', 'watch failed')
    expect(onError).toHaveBeenCalledWith(expect.any(Error))

    trigger('ready')
    await startPromise
    await watcher.stop()
  })

  // `ignored` keeps the store out (watcher-windows-paths.test.ts); this is the
  // add path's own check, for an event that gets past it (#5607).
  it('makes no note of a file in the root attachments folder', async () => {
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const imagePath = path.join(vault.path, 'attachments', 'host-note', 'pasted.png')
    fs.mkdirSync(path.dirname(imagePath), { recursive: true })
    fs.writeFileSync(imagePath, Buffer.from('image'))

    await watcher.handleFileChange(imagePath)
    await flushProjectionEvents()

    expect(indexDb.db.select().from(noteCache).all()).toEqual([])
    expect(dataDb.db.select().from(noteMetadata).all()).toEqual([])
    expect(syncNoteCreate).not.toHaveBeenCalled()
  })

  it('logs an unsupported file dropped in after the initial walk, once', async () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const mockWatcher = {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return mockWatcher
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return mockWatcher
      }),
      close: vi.fn().mockResolvedValue(undefined)
    }
    mockWatch.mockReturnValue(mockWatcher)
    openActivityLog(vault.path)

    const watcher = new VaultWatcher()
    const startPromise = watcher.start({ vaultPath: vault.path })
    const ignored = mockWatch.mock.calls[0][1].ignored as (
      filePath: string,
      stats?: { isFile: () => boolean }
    ) => boolean
    const file = { isFile: () => true }

    // The initial walk sees files that were already there: the open-time scan
    // owns those, so the watcher stays quiet.
    expect(ignored(path.join(vault.path, 'notes', 'old.docx'), file)).toBe(true)
    for (const handler of listeners.get('ready') ?? []) handler()
    await startPromise

    expect(ignored(path.join(vault.path, 'notes', 'new.docx'), file)).toBe(true)
    expect(ignored(path.join(vault.path, 'notes', 'new.docx'), file)).toBe(true)

    expect(listActivity()).toEqual([
      expect.objectContaining({
        kind: 'skipped',
        source: 'watcher',
        path: 'notes/new.docx',
        reason: 'unsupported-type'
      })
    ])
    await watcher.stop()
  })

  it('logs files added and removed outside the app', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openActivityLog(vault.path)
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    const imagePath = path.join(vault.notesDir, 'photo.png')
    fs.writeFileSync(imagePath, Buffer.from('image'))
    await watcher.handleFileAdd(imagePath)

    fs.rmSync(imagePath)
    watcher.handleFileDelete(imagePath)
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(listActivity()).toHaveLength(2))
    await flushProjectionEvents()

    expect(listActivity().map((entry) => [entry.kind, entry.path])).toEqual([
      ['removed', 'notes/photo.png'],
      ['added', 'notes/photo.png']
    ])
  })

  it('adds and updates non-markdown files as attachment notes', async () => {
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const imagePath = path.join(vault.notesDir, 'photo.png')
    fs.writeFileSync(imagePath, Buffer.from('image'))

    await watcher.handleFileAdd(imagePath)

    const createdCall = window.webContents.send.mock.calls.find(
      ([channel, payload]) =>
        channel === NotesChannels.events.CREATED &&
        (payload as { fileType?: string }).fileType === 'image'
    )
    expect(createdCall?.[1]).toMatchObject({
      note: expect.objectContaining({
        path: 'notes/photo.png',
        title: 'photo',
        tags: [],
        wordCount: 0
      }),
      source: 'external',
      fileType: 'image'
    })

    const createdId = (createdCall![1] as { note: { id: string } }).note.id
    window.webContents.send.mockClear()
    fs.writeFileSync(imagePath, Buffer.from('updated-image'))

    await watcher.handleFileChange(imagePath)

    expect(window.webContents.send).toHaveBeenCalledWith(
      NotesChannels.events.UPDATED,
      expect.objectContaining({
        id: createdId,
        source: 'external',
        fileType: 'image',
        changes: expect.objectContaining({ fileSize: Buffer.byteLength('updated-image') })
      })
    )
  })

  it('emits journal create, update, and delete events for direct journal files', async () => {
    vi.useFakeTimers()
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const journalPath = path.join(vault.journalDir, '2026-05-10.md')
    fs.writeFileSync(
      journalPath,
      [
        '---',
        'id: "journal-direct"',
        'title: "2026-05-10"',
        'created: "2026-05-10T00:00:00.000Z"',
        'modified: "2026-05-10T00:00:00.000Z"',
        'tags:',
        '  - daily',
        '---',
        '',
        'First entry #mood'
      ].join('\n'),
      'utf8'
    )

    await watcher.handleFileAdd(journalPath)
    await drainIngestBackfill()

    expect(window.webContents.send).toHaveBeenCalledWith(
      JournalChannels.events.ENTRY_CREATED,
      expect.objectContaining({
        date: '2026-05-10',
        source: 'external',
        entry: expect.objectContaining({
          content: '\nFirst entry #mood',
          tags: ['daily']
        })
      })
    )

    window.webContents.send.mockClear()
    fs.writeFileSync(
      journalPath,
      [
        '---',
        'id: "journal-direct"',
        'title: "2026-05-10"',
        'created: "2026-05-10T00:00:00.000Z"',
        'modified: "2026-05-10T01:00:00.000Z"',
        'tags:',
        '  - daily',
        '---',
        '',
        'Updated entry #mood'
      ].join('\n'),
      'utf8'
    )

    await watcher.handleFileChange(journalPath)

    expect(window.webContents.send).toHaveBeenCalledWith(
      JournalChannels.events.ENTRY_UPDATED,
      expect.objectContaining({
        date: '2026-05-10',
        source: 'external',
        entry: expect.objectContaining({
          content: '\nUpdated entry #mood',
          tags: ['daily']
        })
      })
    )

    // The renderer caches this payload as the open entry, and the journal
    // editor passes that entry's id to every task it creates. The payload has
    // to carry the id the vault holds for the file, and not nothing at all
    // (#2271). A day file new to the vault holds its day's `j<date>` (#2939).
    const updatedCall = window.webContents.send.mock.calls.find(
      (call: unknown[]) => call[0] === JournalChannels.events.ENTRY_UPDATED
    )
    const emittedId = (updatedCall![1] as { entry: { id: string } }).entry.id
    const cachedJournal = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'journal/2026-05-10.md'))
      .get()
    expect(emittedId).toBe(cachedJournal?.id)
    expect(emittedId).toBe('j2026-05-10')

    window.webContents.send.mockClear()
    fs.rmSync(journalPath)
    watcher.handleFileDelete(journalPath)
    await vi.advanceTimersByTimeAsync(500)

    await vi.waitFor(() =>
      expect(window.webContents.send).toHaveBeenCalledWith(
        JournalChannels.events.ENTRY_DELETED,
        expect.objectContaining({
          date: '2026-05-10',
          source: 'external'
        })
      )
    )
  })

  // ==========================================================================
  // T604: Finder copy is just a new note — fresh internal id, zero file writes
  // ==========================================================================
  it('treats a copied file as a new note without writing to it', async () => {
    // #given — original note in the cache
    const originalPath = createTestNote(vault, {
      title: 'my-note',
      content: 'Some content'
    })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    await watcher.handleFileAdd(originalPath)

    const original = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/my-note.md'))
      .get()
    expect(original).toBeDefined()

    // #when — simulate Finder copy: identical bytes at "my-note copy.md"
    const copyFilename = 'my-note copy.md'
    const copyAbsPath = path.join(vault.notesDir, copyFilename)
    const originalContent = fs.readFileSync(originalPath, 'utf8')
    fs.writeFileSync(copyAbsPath, originalContent, 'utf8')

    await watcher.handleFileAdd(copyAbsPath)

    // #then — the watcher never writes files: both keep their exact bytes
    expect(fs.readFileSync(copyAbsPath, 'utf8')).toBe(originalContent)
    expect(fs.readFileSync(originalPath, 'utf8')).toBe(originalContent)

    // The copy is a new note with a fresh internal id and filename-derived title
    const copy = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, `notes/${copyFilename}`))
      .get()
    expect(copy).toBeDefined()
    expect(copy!.id).not.toBe(original!.id)
    expect(copy!.title).toBe('my-note copy')
  })

  // ==========================================================================
  // Large-file class: a row in the sidebar, but never a CRDT seed at ingest
  // ==========================================================================

  it('lists a pasted log dump but does not initiate a CRDT seed for it', async () => {
    // #given a 600 KB dump with no blank line anywhere. It is under the byte
    // ceiling, so only the block bound catches it — this is the shape that
    // froze the app: one paragraph holding millions of inline nodes.
    const dump = Array.from({ length: 20_000 }, (_, i) => `2026-08-15 line ${i} payload`).join('\n')
    const dumpPath = createTestNote(vault, { title: 'server-log', content: dump })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    vi.mocked(syncNoteCreate).mockClear()

    // #when
    await watcher.handleFileAdd(dumpPath)
    await drainIngestBackfill()

    // #then — the row still appears, so the file is not hidden from the user
    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/server-log.md'))
      .get()
    expect(cached).toBeDefined()

    // ...and it is classified large-file, so it gets neither a CRDT doc nor a
    // sync item. The call happens in the backfill, which is the first point
    // that has measured the block bound.
    expect(syncNoteCreate).toHaveBeenCalledWith(cached!.id, expect.any(String), expect.any(Array), {
      sizeClass: 'large-file'
    })
  })

  it('enqueues no journal sync item for a large-file-class journal entry', async () => {
    // #given a dump dropped straight into the journal folder. It has no CRDT
    // body, so a sync item would only draw a row another device cannot open.
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const journalPath = path.join(vault.journalDir, '2026-05-11.md')
    const dump = Array.from({ length: 20_000 }, (_, i) => `2026-05-11 line ${i} payload`).join('\n')
    fs.writeFileSync(journalPath, `---\nid: "journal-dump"\n---\n\n${dump}`, 'utf8')
    vi.mocked(enqueueJournalCreate).mockClear()
    vi.mocked(initializeJournalCrdt).mockClear()

    // #when
    await watcher.handleFileAdd(journalPath)
    await drainIngestBackfill()

    // #then — listed locally, but nothing leaves this device and nothing seeds
    expect(enqueueJournalCreate).not.toHaveBeenCalled()
    expect(initializeJournalCrdt).not.toHaveBeenCalled()
  })

  it('still enqueues a note-class journal entry for sync', async () => {
    // #then the guard must cost note-class journal entries nothing
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const journalPath = path.join(vault.journalDir, '2026-05-12.md')
    fs.writeFileSync(journalPath, '---\nid: "journal-small"\n---\n\nFirst entry', 'utf8')
    vi.mocked(enqueueJournalCreate).mockClear()
    vi.mocked(initializeJournalCrdt).mockClear()

    // #when
    await watcher.handleFileAdd(journalPath)
    await drainIngestBackfill()

    // #then
    expect(enqueueJournalCreate).toHaveBeenCalledWith(expect.any(String), '2026-05-12')
    expect(initializeJournalCrdt).toHaveBeenCalled()
  })

  it('still initiates a CRDT seed for a well-formed note', async () => {
    // #given ordinary prose: blank-line separated, small blocks
    const prose = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} of the note.`).join('\n\n')
    const notePath = createTestNote(vault, { title: 'ordinary', content: prose })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    vi.mocked(syncNoteCreate).mockClear()

    // #when
    await watcher.handleFileAdd(notePath)
    await drainIngestBackfill()

    // #then — the guard must not cost note-class files their CRDT doc. It is
    // the backfill that asks for it now: the add path never reads the file, so
    // the block bound cannot be measured there.
    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/ordinary.md'))
      .get()
    expect(syncNoteCreate).toHaveBeenCalledWith(cached!.id, 'ordinary', expect.any(Array), {
      sizeClass: 'note'
    })
  })

  // ==========================================================================
  // An edit made outside Memry, to a note nothing has open
  // ==========================================================================

  /**
   * The doc closes the moment its editor unmounts, so "no editor open" is the
   * ordinary state of every note but the one on screen — switching notes before
   * editing the file in Obsidian is enough. Dropping the edit there loses it for
   * good: the persisted Y.Doc still holds the old body, the markdown seed only
   * ever fills an EMPTY fragment, and nothing re-reads the file afterwards, so
   * the note reopens with the body from before the edit and syncs that stale
   * body onward.
   */
  async function feedExternalEdit(noteId: string, notePath: string, body: string): Promise<void> {
    const raw = fs.readFileSync(notePath, 'utf8')
    const parsed = parseNote(raw, path.relative(vault.path, notePath))
    fs.writeFileSync(notePath, serializeNote(parsed.frontmatter, body), 'utf8')

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileChange(notePath)
    // The feed is deliberately un-awaited by the change handler.
    await vi.waitFor(() =>
      expect(crdtProvider.open).toHaveBeenCalledWith(noteId, undefined, {
        skipSeed: true
      })
    )
  }

  it('feeds an external edit into the persisted doc of a note with no editor open', async () => {
    const notePath = createTestNote(vault, { title: 'closed-doc', content: 'Old body' })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(notePath)

    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/closed-doc.md'))
      .get()

    // #given no doc in memory, but a persisted body behind it
    crdtProvider.getDoc.mockReturnValue(null)
    crdtProvider.open.mockResolvedValue({ getXmlFragment: () => ({ length: 3 }) })
    crdtProvider.open.mockClear()
    replaceNoteBodyInCrdt.mockClear()
    crdtProvider.closeIfInactive.mockClear()

    // #when the file grows a line behind the app's back
    await feedExternalEdit(cached!.id, notePath, 'Old body\n\n- [[Somewhere]]')

    // #then the new body reaches the CRDT rather than being dropped…
    expect(replaceNoteBodyInCrdt).toHaveBeenCalledWith(
      cached!.id,
      expect.stringContaining('[[Somewhere]]'),
      { alternatives: {}, overflow: [] }
    )
    // …and the doc is handed back, since no editor asked for it
    expect(crdtProvider.closeIfInactive).toHaveBeenCalledWith(cached!.id, { deferSnapshot: true })
  })

  describe('an outside header edit pushes the note record (#6675)', () => {
    async function indexedNote(title: string): Promise<{ id: string; notePath: string }> {
      const notePath = createTestNote(vault, {
        title,
        content: 'Body',
        tags: ['alpha'],
        properties: { status: 'draft' }
      })
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      await watcher.handleFileAdd(notePath)
      await drainIngestBackfill()
      await flushProjectionEvents()
      const row = indexDb.db
        .select()
        .from(noteCache)
        .where(eq(noteCache.path, `notes/${title}.md`))
        .get()
      vi.mocked(syncNoteUpdate).mockClear()
      return { id: row!.id, notePath }
    }

    async function editOnDisk(
      notePath: string,
      edit: (frontmatter: Record<string, unknown>) => void,
      body = 'Body',
      options: { appWrite?: boolean } = {}
    ): Promise<void> {
      const parsed = parseNote(fs.readFileSync(notePath, 'utf8'), 'x.md')
      edit(parsed.frontmatter)
      const raw = serializeNote(parsed.frontmatter, body)
      if (options.appWrite) recordAppWrite(notePath, raw)()
      fs.writeFileSync(notePath, raw, 'utf8')
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      await watcher.handleFileChange(notePath)
      await flushProjectionEvents()
    }

    it('pushes a cover and coverFocus changed on disk', async () => {
      const { id, notePath } = await indexedNote('covered')
      await editOnDisk(notePath, (fm) => {
        fm.cover = 'https://example.com/a.jpg'
        fm.coverFocus = 30
      })
      expect(syncNoteUpdate).toHaveBeenCalledWith(id)

      vi.mocked(syncNoteUpdate).mockClear()
      await editOnDisk(notePath, (fm) => {
        fm.coverFocus = 70
      })
      expect(syncNoteUpdate).toHaveBeenCalledWith(id)
    })

    it('pushes a tag and a custom property changed on disk', async () => {
      const { id, notePath } = await indexedNote('tagged')
      await editOnDisk(notePath, (fm) => {
        fm.tags = ['alpha', 'beta']
      })
      expect(syncNoteUpdate).toHaveBeenCalledWith(id)

      vi.mocked(syncNoteUpdate).mockClear()
      await editOnDisk(notePath, (fm) => {
        fm.status = 'done'
      })
      expect(syncNoteUpdate).toHaveBeenCalledWith(id)
    })

    it('pushes no note record for a body-only edit', async () => {
      const { id, notePath } = await indexedNote('body-only')
      await editOnDisk(notePath, () => {}, 'Body edited outside')
      const row = indexDb.db.select().from(noteCache).where(eq(noteCache.id, id)).get()
      expect(row?.snippet).toContain('edited outside')
      expect(syncNoteUpdate).not.toHaveBeenCalled()
    })

    it('pushes a journal header edit as the journal record, never as a note item', async () => {
      const journalPath = path.join(vault.journalDir, '2026-05-11.md')
      fs.writeFileSync(journalPath, '---\ntags:\n  - daily\n---\n\nBody', 'utf8')
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      await watcher.handleFileAdd(journalPath)
      await drainIngestBackfill()
      await flushProjectionEvents()
      vi.mocked(syncNoteUpdate).mockClear()
      vi.mocked(enqueueJournalUpdate).mockClear()

      await editOnDisk(journalPath, (fm) => {
        fm.tags = ['daily', 'travel']
      })

      expect(syncNoteUpdate).not.toHaveBeenCalled()
      expect(enqueueJournalUpdate).toHaveBeenCalledWith('j2026-05-11', '2026-05-11')
    })

    it('pushes a header reverted before the index row caught up', async () => {
      const { id, notePath } = await indexedNote('reverted')
      const before = indexDb.db.select().from(noteCache).where(eq(noteCache.id, id)).get()
      await editOnDisk(notePath, (fm) => {
        fm.cover = 'https://example.com/a.jpg'
      })
      expect(syncNoteUpdate).toHaveBeenCalledWith(id)
      // The row still holds the first header, as before its projection lands.
      indexDb.db
        .update(noteCache)
        .set({ frontmatterHash: before!.frontmatterHash })
        .where(eq(noteCache.id, id))
        .run()

      vi.mocked(syncNoteUpdate).mockClear()
      await editOnDisk(notePath, (fm) => {
        delete fm.cover
      })
      expect(syncNoteUpdate).toHaveBeenCalledWith(id)
    })

    it('pushes no note record for a body-only edit of a note created in the app', async () => {
      vi.mocked(getStatus).mockReturnValue({ isOpen: true, path: vault.path } as never)
      const note = await createNote({
        title: 'made-here',
        content: 'Body',
        properties: { status: 'draft', due: '2026-05-11' }
      })
      await flushProjectionEvents()
      vi.mocked(syncNoteUpdate).mockClear()

      await editOnDisk(path.join(vault.path, note.path), () => {}, 'Body edited outside')

      expect(syncNoteUpdate).not.toHaveBeenCalled()
    })

    it('pushes no note record for a body-only edit of a note created by a peer', async () => {
      vi.mocked(getStatus).mockReturnValue({ isOpen: true, path: vault.path } as never)
      vi.spyOn(databaseClient, 'getIndexDatabase').mockReturnValue(indexDb.db)
      vi.spyOn(databaseClient, 'getDatabase').mockReturnValue(asClientDb(dataDb.db))
      const ctx: ApplyContext = { db: dataDb.db as unknown as DrizzleDb, emit: vi.fn() }
      const clock = { 'device-remote': 1 }
      expect(
        noteHandler.applyUpsert(
          ctx,
          'remote-made',
          {
            title: 'remote-made',
            content: 'Body',
            tags: ['alpha'],
            properties: { status: 'draft', due: '2026-05-11' },
            folderPath: 'notes',
            clock
          },
          clock
        )
      ).toBe('applied')
      await flushProjectionEvents()
      const row = indexDb.db.select().from(noteCache).where(eq(noteCache.id, 'remote-made')).get()
      vi.mocked(syncNoteUpdate).mockClear()

      await editOnDisk(path.join(vault.path, row!.path), () => {}, 'Body edited outside')

      expect(syncNoteUpdate).not.toHaveBeenCalled()
    })

    it("pushes no note record for the app's own write", async () => {
      const { notePath } = await indexedNote('own-write')
      await editOnDisk(
        notePath,
        (fm) => {
          fm.cover = 'https://example.com/b.jpg'
        },
        'Body',
        { appWrite: true }
      )
      expect(syncNoteUpdate).not.toHaveBeenCalled()
    })
  })

  it('neither indexes nor feeds the CRDT a note swapped for a link outside the vault', async () => {
    const notePath = createTestNote(vault, { title: 'swapped', content: 'Vault body' })
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    watcher.onError = vi.fn()
    await watcher.handleFileAdd(notePath)
    const before = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/swapped.md'))
      .get()
    const outside = fs.mkdtempSync(path.join(path.dirname(vault.path), 'watcher-outside-'))
    const secret = path.join(outside, 'private.md')
    fs.writeFileSync(secret, 'Outside secret.')
    fs.unlinkSync(notePath)
    fs.symlinkSync(secret, notePath)
    window.webContents.send.mockClear()
    replaceNoteBodyInCrdt.mockClear()

    await watcher.handleFileChange(notePath)

    const after = indexDb.db.select().from(noteCache).where(eq(noteCache.id, before!.id)).get()
    expect(after?.contentHash).toBe(before?.contentHash)
    expect(replaceNoteBodyInCrdt).not.toHaveBeenCalled()
    expect(JSON.stringify(window.webContents.send.mock.calls)).not.toContain('Outside secret')
    expect(watcher.onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('points outside the vault') })
    )
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('leaves a note that has no persisted doc to its markdown seed', async () => {
    const notePath = createTestNote(vault, { title: 'never-opened', content: 'Old body' })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(notePath)

    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/never-opened.md'))
      .get()

    // #given a note never opened on this device: an empty fragment is not a
    // stale body, it is no body at all, and the next open seeds it from this
    // very file. Writing one here would push a body nothing asked for.
    crdtProvider.getDoc.mockReturnValue(null)
    crdtProvider.open.mockResolvedValue({ getXmlFragment: () => ({ length: 0 }) })
    crdtProvider.open.mockClear()
    replaceNoteBodyInCrdt.mockClear()
    crdtProvider.closeIfInactive.mockClear()

    await feedExternalEdit(cached!.id, notePath, 'Old body\n\n- [[Somewhere]]')

    expect(replaceNoteBodyInCrdt).not.toHaveBeenCalled()
    expect(crdtProvider.closeIfInactive).toHaveBeenCalledWith(cached!.id, { deferSnapshot: true })
  })

  // ==========================================================================
  // Tier 0: the sidebar row comes from `stat`, path and title alone
  // ==========================================================================

  it('lists a newly added file without reading it', async () => {
    // #given a file whose body is expensive to touch at ingest
    const body = Array.from({ length: 5_000 }, (_, i) => `2026-08-15 line ${i} payload`).join('\n')
    const notePath = createTestNote(vault, { title: 'pasted-dump', content: body })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    vi.mocked(safeRead).mockClear()
    vi.mocked(scanMarkdownFile).mockClear()
    window.webContents.send.mockClear()

    // #when
    await watcher.handleFileAdd(notePath)

    // #then the row is there, so the user sees the file immediately...
    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/pasted-dump.md'))
      .get()
    expect(cached).toBeDefined()
    expect(cached!.title).toBe('pasted-dump')

    // ...and nothing on the add path opened the file, by either route: no
    // whole-file read and no streaming pass over its bytes
    expect(safeRead).not.toHaveBeenCalled()
    expect(scanMarkdownFile).not.toHaveBeenCalled()

    // ...so every content-derived field is unknown rather than wrong
    expect(cached!.contentHash).toBeNull()
    expect(cached!.wordCount).toBeNull()
    expect(cached!.snippet).toBeNull()

    const created = window.webContents.send.mock.calls.find(
      ([channel]) => channel === NotesChannels.events.CREATED
    )
    expect(created).toBeDefined()
    const createdNote = (created![1] as { note: { wordCount: number | null; snippet?: string } })
      .note
    expect(createdNote.wordCount).toBeNull()
    expect(createdNote.snippet).toBeUndefined()
  })

  // ==========================================================================
  // Tier 1: the idle backfill fills in what tier 0 left unknown
  // ==========================================================================

  it('fills in word count, snippet, tags and search on the backfill', async () => {
    const notePath = createTestNote(vault, {
      title: 'later',
      content: 'Some words here',
      tags: ['alpha']
    })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path

    await watcher.handleFileAdd(notePath)
    const before = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/later.md'))
      .get()
    expect(before!.wordCount).toBeNull()

    window.webContents.send.mockClear()

    // #when
    await drainIngestBackfill()

    // #then
    const after = indexDb.db.select().from(noteCache).where(eq(noteCache.id, before!.id)).get()
    expect(after!.wordCount).toBe(3)
    expect(after!.snippet).toContain('Some words here')
    expect(after!.contentHash).not.toBeNull()

    const tags = indexDb.db
      .select()
      .from(noteTags)
      .where(eq(noteTags.noteId, before!.id))
      .all()
      .map((row) => row.tag)
    expect(tags).toEqual(['alpha'])

    // the renderer's row is corrected in place
    expect(window.webContents.send).toHaveBeenCalledWith(
      NotesChannels.events.UPDATED,
      expect.objectContaining({
        id: before!.id,
        changes: expect.objectContaining({ wordCount: 3 })
      })
    )
  })

  it('backfills nothing from a new note file that links outside the vault', async () => {
    const outside = fs.mkdtempSync(path.join(path.dirname(vault.path), 'watcher-outside-'))
    const secret = path.join(outside, 'private.md')
    fs.writeFileSync(secret, 'Outside secret words')
    const notePath = path.join(vault.path, 'notes', 'linked.md')
    fs.symlinkSync(secret, notePath)
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(notePath)
    window.webContents.send.mockClear()

    await drainIngestBackfill()

    const row = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/linked.md'))
      .get()
    expect(row?.contentHash ?? null).toBeNull()
    expect(row?.snippet ?? null).toBeNull()
    expect(JSON.stringify(window.webContents.send.mock.calls)).not.toContain('Outside secret')
    fs.rmSync(outside, { recursive: true, force: true })
  })

  // The watcher never sees the attachments folder, so the body that embeds a
  // file is where it learns the file exists (#2651).
  it('offers the files an external body embeds for upload when it indexes the note', async () => {
    const notePath = createTestNote(vault, { title: 'embeds', content: 'plain' })
    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(notePath)
    await drainIngestBackfill()
    const noteId = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/embeds.md'))
      .get()!.id

    const raw = fs.readFileSync(notePath, 'utf8')
    const parsed = parseNote(raw, path.relative(vault.path, notePath))
    fs.writeFileSync(
      notePath,
      serializeNote(parsed.frontmatter, '![shot](images/shot.png)'),
      'utf8'
    )
    await watcher.handleFileChange(notePath)

    expect(
      vi.mocked(queueEmbeddedVaultFiles).mock.calls.map(([id, body]) => [id, body.trim()])
    ).toEqual([
      [noteId, 'plain'],
      [noteId, '![shot](images/shot.png)']
    ])
  })

  it('backfills the smallest file first', async () => {
    // #given two files queued largest-first
    const bigPath = createTestNote(vault, { title: 'big', content: 'word '.repeat(20_000) })
    const smallPath = createTestNote(vault, { title: 'small', content: 'tiny' })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(bigPath)
    await watcher.handleFileAdd(smallPath)

    const bigId = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/big.md'))
      .get()?.id
    const smallId = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/small.md'))
      .get()?.id

    window.webContents.send.mockClear()

    // #when
    await drainIngestBackfill()

    // #then the cheap row is corrected first, so a queued 250 MB file never
    // holds up the notes the user is actually looking at
    const updatedIds = window.webContents.send.mock.calls
      .filter(([channel]) => channel === NotesChannels.events.UPDATED)
      .map(([, payload]) => (payload as { id: string }).id)
    expect(updatedIds).toEqual([smallId, bigId])
  })

  it('measures a file over the note ceiling without reading it as one string', async () => {
    // #given a file past NOTE_MAX_BYTES. Reading one of these whole is what
    // throws ERR_STRING_TOO_LONG once a file passes the V8 string ceiling.
    const hugePath = path.join(vault.notesDir, 'huge.md')
    fs.writeFileSync(hugePath, 'alpha beta gamma delta epsilon\n'.repeat(90_000), 'utf8')

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    vi.mocked(syncNoteCreate).mockClear()

    await watcher.handleFileAdd(hugePath)
    vi.mocked(safeRead).mockClear()

    // #when
    await drainIngestBackfill()

    // #then the whole file was measured, but never held as one string
    expect(safeRead).not.toHaveBeenCalled()

    const after = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/huge.md'))
      .get()
    expect(after!.wordCount).toBe(5 * 90_000)
    expect(after!.snippet).toContain('alpha beta gamma')
    expect(after!.contentHash).not.toBeNull()

    // large-file class by `stat` alone: no CRDT doc and no sync item, at
    // either tier
    expect(syncNoteCreate).not.toHaveBeenCalled()
  })

  it('detects a rename of a file whose body was never read', async () => {
    // #given a file added but not yet backfilled, so the cache row carries no
    // content hash for the rename tracker to match on
    vi.useFakeTimers()
    const oldPath = createTestNote(vault, { title: 'fresh', content: 'Not yet backfilled' })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(oldPath)

    const cached = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/fresh.md'))
      .get()
    expect(cached!.contentHash).toBeNull()
    const noteId = cached!.id

    window.webContents.send.mockClear()

    // #when Finder renames it before the backfill has run
    const newPath = path.join(vault.notesDir, 'renamed.md')
    fs.renameSync(oldPath, newPath)
    await watcher.handleFileDelete(oldPath)
    await watcher.handleFileAdd(newPath)
    await vi.advanceTimersByTimeAsync(500)

    // #then it is still the same note, not a delete plus a new one
    const renamed = indexDb.db.select().from(noteCache).where(eq(noteCache.id, noteId)).get()
    expect(renamed?.path).toBe('notes/renamed.md')
    expect(renamed?.title).toBe('renamed')
    expect(window.webContents.send).toHaveBeenCalledWith(
      NotesChannels.events.RENAMED,
      expect.objectContaining({ id: noteId, newPath: 'notes/renamed.md' })
    )
  })

  it('keeps the measurements a rename cannot have changed', async () => {
    // #given a note the backfill has already measured, carrying a property
    const oldPath = createTestNote(vault, {
      title: 'measured',
      content: 'One two three four',
      properties: { status: 'open' }
    })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(oldPath)
    await drainIngestBackfill()

    const before = indexDb.db
      .select()
      .from(noteCache)
      .where(eq(noteCache.path, 'notes/measured.md'))
      .get()
    expect(before!.wordCount).toBe(4)
    const canonicalBefore = dataDb.db
      .select()
      .from(noteMetadata)
      .where(eq(noteMetadata.id, before!.id))
      .get()
    expect(canonicalBefore?.propertyDefinitionNames).toEqual(['id', 'status', 'title'])

    // #when the file is renamed, which changes no byte of its body. Asserted
    // before the re-queued backfill runs: that is the window in which a
    // stat-only write could erase state it knows nothing about.
    const newPath = path.join(vault.notesDir, 'measured-renamed.md')
    fs.renameSync(oldPath, newPath)
    await watcher.handleFileDelete(oldPath)
    await watcher.handleFileAdd(newPath)

    // #then nothing the rename cannot have changed is blanked out
    const after = indexDb.db.select().from(noteCache).where(eq(noteCache.id, before!.id)).get()
    expect(after!.path).toBe('notes/measured-renamed.md')
    expect(after!.wordCount).toBe(4)
    expect(after!.snippet).toBe(before!.snippet)
    expect(after!.contentHash).toBe(before!.contentHash)

    const canonicalAfter = dataDb.db
      .select()
      .from(noteMetadata)
      .where(eq(noteMetadata.id, before!.id))
      .get()
    expect(canonicalAfter?.path).toBe('notes/measured-renamed.md')
    expect(canonicalAfter?.propertyDefinitionNames).toEqual(['id', 'status', 'title'])
  })

  it('lists a path the vault already knows under the id it already has', async () => {
    // #given a note whose canonical row exists but whose index-cache row does
    // not. The index DB is derived — it is rebuilt, and the projector that
    // fills it runs behind the canonical write — so this is the ordinary state
    // of a path that is added a second time: overwritten from Finder, restored
    // from a backup, or re-pasted.
    const notePath = createTestNote(vault, { title: 'known', content: 'Body' })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const reportedErrors: Error[] = []
    watcher.onError = (error: Error) => reportedErrors.push(error)

    await watcher.handleFileAdd(notePath)
    const originalId = dataDb.db
      .select()
      .from(noteMetadata)
      .where(eq(noteMetadata.path, 'notes/known.md'))
      .get()!.id

    indexDb.db.delete(noteCache).where(eq(noteCache.path, 'notes/known.md')).run()
    window.webContents.send.mockClear()

    // #when the same path is added again
    await watcher.handleFileAdd(notePath)

    // #then the sidebar gets its row back, under the id the vault already had.
    // A fresh id here is an INSERT against a unique `path`, which throws and
    // costs the user the row entirely; renumbering the note would orphan the
    // CRDT doc and sync item keyed by the old id.
    expect(reportedErrors).toEqual([])
    expect(
      dataDb.db
        .select()
        .from(noteMetadata)
        .where(eq(noteMetadata.path, 'notes/known.md'))
        .all()
        .map((row) => row.id)
    ).toEqual([originalId])
    expect(
      indexDb.db.select().from(noteCache).where(eq(noteCache.path, 'notes/known.md')).get()?.id
    ).toBe(originalId)
    expect(window.webContents.send).toHaveBeenCalledWith(
      NotesChannels.events.CREATED,
      expect.objectContaining({ note: expect.objectContaining({ id: originalId }) })
    )
  })

  it('keeps the bookkeeping a re-add cannot have changed', async () => {
    // #given a measured note carrying a property, whose index-cache row is gone
    const notePath = createTestNote(vault, {
      title: 'kept',
      content: 'One two three four',
      properties: { status: 'open' }
    })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    await watcher.handleFileAdd(notePath)
    await drainIngestBackfill()

    const before = dataDb.db
      .select()
      .from(noteMetadata)
      .where(eq(noteMetadata.path, 'notes/kept.md'))
      .get()!
    expect(before.propertyDefinitionNames).toEqual(['id', 'status', 'title'])

    indexDb.db.delete(noteCache).where(eq(noteCache.path, 'notes/kept.md')).run()

    // #when the path is added again
    await watcher.handleFileAdd(notePath)

    // #then the canonical row keeps what a `stat` cannot reconstruct — the
    // property names are how the note's properties reach other devices
    const after = dataDb.db.select().from(noteMetadata).where(eq(noteMetadata.id, before.id)).get()!
    expect(after.propertyDefinitionNames).toEqual(['id', 'status', 'title'])
    expect(after.createdAt).toBe(before.createdAt)
    expect(
      indexDb.db.select().from(noteCache).where(eq(noteCache.path, 'notes/kept.md')).get()?.id
    ).toBe(before.id)
  })

  it('reports an add that fails instead of dropping the row in silence', async () => {
    // #given an add that cannot finish — the canonical write throws
    const notePath = createTestNote(vault, { title: 'broken', content: 'Body' })

    const watcher = new VaultWatcher() as any
    watcher.vaultPath = vault.path
    const reportedErrors: Error[] = []
    watcher.onError = (error: Error) => reportedErrors.push(error)

    const failing = new Error('index database unavailable')
    vi.mocked(getIndexDatabase).mockImplementationOnce(() => {
      throw failing
    })

    // #when
    await watcher.handleFileAdd(notePath)

    // #then the user loses a sidebar row, so the failure has to be countable
    // rather than swallowed by a promise nobody awaits
    expect(reportedErrors).toEqual([failing])
    expect(trackMainError).toHaveBeenCalledWith('vault', 'file_add', failing)
  })

  // On macOS a file's own watcher (kqueue) names the new name of a rename at
  // once, before the folder reports the renamed file (gotchas.md).
  describe("a rename the file's own watcher names", () => {
    function readyWatcher(): any {
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      watcher.isReady = true
      return watcher
    }

    /** The raw event of `filePath`'s own watcher naming `name`. A write's identity lands a tick later. */
    async function rawEvent(watcher: any, filePath: string, name: string): Promise<void> {
      watcher.recordRawEvent(name, { watchedPath: filePath })
      await new Promise((resolve) => setImmediate(resolve))
    }

    async function indexNote(watcher: any, title: string, content: string, mtime?: Date) {
      const notePath = createTestNote(vault, { title, content })
      if (mtime) fs.utimesSync(notePath, mtime, mtime)
      await watcher.handleFileAdd(notePath)
      await drainIngestBackfill()
      const id = rowAt(`notes/${title}.md`)!.id
      return { notePath, id }
    }

    const rowAt = (relativePath: string) =>
      indexDb.db.select().from(noteCache).where(eq(noteCache.path, relativePath)).get()
    const pathOf = (id: string) =>
      indexDb.db.select().from(noteCache).where(eq(noteCache.id, id)).get()?.path

    const updatedFor = (id: string) =>
      window.webContents.send.mock.calls.some(
        ([channel, payload]) =>
          channel === NotesChannels.events.UPDATED && (payload as { id?: string })?.id === id
      )

    it('drops the late add of an unread note in a whole-second mtime, but not a same-size edit', async () => {
      const watcher = readyWatcher()
      // HFS+, FAT and some network shares keep whole seconds; the index has
      // not read the body, so the rename matches by size and mtime.
      const second = new Date('2026-01-12T00:00:00.000Z')
      const { notePath, id } = await indexNote(watcher, 'unread', 'Body', second)
      indexDb.db.update(noteCache).set({ contentHash: null }).where(eq(noteCache.id, id)).run()

      const renamed = path.join(vault.notesDir, 'renamed.md')
      fs.renameSync(notePath, renamed)
      await rawEvent(watcher, notePath, 'renamed.md')
      watcher.handleFileDelete(notePath)
      await vi.waitFor(() => expect(pathOf(id)).toBe('notes/renamed.md'))

      // The folder's late add of the file the unlink already added.
      window.webContents.send.mockClear()
      await watcher.handleFileAdd(renamed)
      expect(updatedFor(id)).toBe(false)

      // A same-size edit inside that second keeps the file's size and mtime.
      fs.writeFileSync(renamed, fs.readFileSync(renamed, 'utf8').replace('Body', 'Bodx'))
      fs.utimesSync(renamed, second, second)
      await watcher.handleFileAdd(renamed)
      expect(updatedFor(id)).toBe(true)
    })

    it('runs the change of a renamed note whose hash check fails', async () => {
      const watcher = readyWatcher()
      watcher.debouncedChange = (filePath: string) => void watcher.handleFileChange(filePath)
      const second = new Date('2026-01-12T00:00:00.000Z')
      const { notePath, id } = await indexNote(watcher, 'unread', 'Body', second)
      indexDb.db.update(noteCache).set({ contentHash: null }).where(eq(noteCache.id, id)).run()
      const renamed = path.join(vault.notesDir, 'renamed.md')
      fs.renameSync(notePath, renamed)
      await rawEvent(watcher, notePath, 'renamed.md')
      watcher.handleFileDelete(notePath)
      await vi.waitFor(() => expect(pathOf(id)).toBe('notes/renamed.md'))
      await watcher.handleFileAdd(renamed)

      fs.writeFileSync(renamed, fs.readFileSync(renamed, 'utf8').replace('Body', 'Bodx'))
      fs.utimesSync(renamed, second, second)
      window.webContents.send.mockClear()
      vi.mocked(scanMarkdownFile).mockRejectedValueOnce(
        Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      )
      await watcher.handleRawChange(renamed, fs.statSync(renamed))

      await vi.waitFor(() => expect(updatedFor(id)).toBe(true))
    })

    it('matches a write folded into the rename event by the identity at the new name', async () => {
      const watcher = readyWatcher()
      const { notePath, id } = await indexNote(watcher, 'apple', 'Apple body')
      fs.writeFileSync(notePath, fs.readFileSync(notePath, 'utf8') + '\nheard edit\n')
      await rawEvent(watcher, notePath, 'apple.md')

      // kqueue folds a second write and the rename into one event.
      fs.writeFileSync(notePath, fs.readFileSync(notePath, 'utf8') + '\nfolded edit\n')
      fs.renameSync(notePath, path.join(vault.notesDir, 'pear.md'))
      await rawEvent(watcher, notePath, 'pear.md')
      watcher.handleFileDelete(notePath)

      await vi.waitFor(() => expect(pathOf(id)).toBe('notes/pear.md'))
    })

    it('keeps the note id at the moved file when an unindexed file of its new name sits beside it', async () => {
      const watcher = readyWatcher()
      const { notePath, id } = await indexNote(watcher, 'apple', 'Apple body')
      await rawEvent(watcher, notePath, 'apple.md')
      const unindexed = path.join(vault.notesDir, 'pear.md')
      fs.writeFileSync(unindexed, '# pear\n\nother\n')
      fs.mkdirSync(path.join(vault.path, 'Other'))
      const moved = path.join(vault.path, 'Other', 'pear.md')

      // A move to another folder names its new name in the old folder too.
      fs.renameSync(notePath, moved)
      await rawEvent(watcher, notePath, 'pear.md')
      watcher.handleFileDelete(notePath)
      await vi.waitFor(() => expect(rowAt('notes/pear.md')).toBeDefined())
      await watcher.handleFileAdd(moved)

      expect(pathOf(id)).toBe('Other/pear.md')
      expect(rowAt('notes/pear.md')?.id).not.toBe(id)
    })

    it('takes a rename to another case as an ordinary rename on a disk that tells case apart', async (ctx) => {
      const watcher = readyWatcher()
      const { notePath, id } = await indexNote(watcher, 'apple', 'Apple body')
      if (fs.existsSync(path.join(vault.notesDir, 'APPLE.md'))) ctx.skip()

      fs.renameSync(notePath, path.join(vault.notesDir, 'Apple.md'))
      await rawEvent(watcher, notePath, 'Apple.md')
      watcher.handleFileDelete(notePath)

      await vi.waitFor(() => expect(pathOf(id)).toBe('notes/Apple.md'))
    })
  })

  describe('a move across the journal folder boundary', () => {
    async function indexJournal(watcher: any, name: string): Promise<string> {
      const journalPath = path.join(vault.journalDir, name)
      fs.writeFileSync(journalPath, 'Entry body\n', 'utf8')
      await watcher.handleFileAdd(journalPath)
      await drainIngestBackfill()
      const row = indexDb.db
        .select()
        .from(noteCache)
        .where(eq(noteCache.path, `journal/${name}`))
        .get()
      expect(row?.date).toBe(name.slice(0, -3))
      vi.mocked(enqueueJournalDelete).mockClear()
      vi.mocked(syncNoteCreate).mockClear()
      return row!.id
    }

    it('turns a journal moved out of its folder into a new note, deleting the journal', async () => {
      vi.useFakeTimers()
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      const journalId = await indexJournal(watcher, '2026-05-10.md')

      const oldPath = path.join(vault.journalDir, '2026-05-10.md')
      const newPath = path.join(vault.notesDir, '2026-05-10.md')
      fs.renameSync(oldPath, newPath)
      watcher.handleFileDelete(oldPath)
      await watcher.handleFileAdd(newPath)
      await vi.advanceTimersByTimeAsync(500)
      await drainIngestBackfill()

      // The journal is deleted as a journal, and the file comes back as a note
      // under a new id: one id never crosses between the two sync types.
      expect(enqueueJournalDelete).toHaveBeenCalledWith(journalId, '2026-05-10')
      const note = indexDb.db
        .select()
        .from(noteCache)
        .where(eq(noteCache.path, 'notes/2026-05-10.md'))
        .get()
      expect(note?.date).toBeNull()
      expect(note?.id).not.toBe(journalId)
      expect(syncNoteCreate).toHaveBeenCalledWith(
        note?.id,
        expect.anything(),
        [],
        expect.anything()
      )
      expect(indexDb.db.select().from(noteCache).where(eq(noteCache.id, journalId)).get()).toBe(
        undefined
      )
    })

    it('follows a journal folder renamed outside the app, keeping every entry', async () => {
      vi.useFakeTimers()
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      const journalId = await indexJournal(watcher, '2026-05-10.md')
      vi.mocked(followJournalFolder).mockImplementation((folder: string) => {
        setJournalConfig({ journalFolder: folder, journalDateFormat: 'YYYY-MM-DD' })
      })

      const diaryDir = path.join(vault.path, 'Diary')
      fs.renameSync(vault.journalDir, diaryDir)
      watcher.handleFileDelete(path.join(vault.journalDir, '2026-05-10.md'))
      await watcher.handleFileAdd(path.join(diaryDir, '2026-05-10.md'))
      await vi.advanceTimersByTimeAsync(500)

      expect(followJournalFolder).toHaveBeenCalledWith('Diary')
      const row = indexDb.db.select().from(noteCache).where(eq(noteCache.id, journalId)).get()
      expect(row?.path).toBe('Diary/2026-05-10.md')
      expect(row?.date).toBe('2026-05-10')
      expect(enqueueJournalDelete).not.toHaveBeenCalled()
    })

    it('does not follow while the configured journal folder still exists', async () => {
      vi.useFakeTimers()
      const watcher = new VaultWatcher() as any
      watcher.vaultPath = vault.path
      await indexJournal(watcher, '2026-05-10.md')

      // A copy of the folder elsewhere, then the one file moved into it: the
      // journal folder is still there, so this is one entry leaving it.
      const otherDir = path.join(vault.path, 'Other')
      fs.mkdirSync(otherDir)
      fs.renameSync(
        path.join(vault.journalDir, '2026-05-10.md'),
        path.join(otherDir, '2026-05-10.md')
      )
      watcher.handleFileDelete(path.join(vault.journalDir, '2026-05-10.md'))
      await watcher.handleFileAdd(path.join(otherDir, '2026-05-10.md'))
      await vi.advanceTimersByTimeAsync(500)

      expect(followJournalFolder).not.toHaveBeenCalled()
      expect(enqueueJournalDelete).toHaveBeenCalledTimes(1)
    })
  })

  describe('a canvas document removed outside the app (#2938)', () => {
    async function startWatching(): Promise<(event: string, ...args: unknown[]) => void> {
      const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
      const trigger = (event: string, ...args: unknown[]) => {
        for (const handler of listeners.get(event) ?? []) handler(...args)
      }
      const mockWatcher = {
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          listeners.set(event, [...(listeners.get(event) ?? []), handler])
          return mockWatcher
        }),
        once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          listeners.set(event, [...(listeners.get(event) ?? []), handler])
          return mockWatcher
        }),
        close: vi.fn().mockResolvedValue(undefined)
      }
      mockWatch.mockReturnValue(mockWatcher)
      const startPromise = startWatcher(vault.path)
      trigger('ready')
      await startPromise
      return trigger
    }

    function makeCanvas(title: string) {
      vi.mocked(requireDatabase).mockReturnValue(asClientDb(dataDb.db))
      vi.mocked(getStatus).mockReturnValue({ path: vault.path } as never)
      const canvas = createCanvas(
        asClientDb(dataDb.db),
        vault.path,
        getOrCreateVaultUuid(asClientDb(dataDb.db)),
        {
          title
        }
      )
      const row = dataDb.db.select().from(canvases).where(eq(canvases.id, canvas.id)).get()
      return { id: canvas.id, absolutePath: resolveCanvasFile(vault.path, row!.filePath!) }
    }

    afterEach(async () => {
      buildAssetServiceContext.mockReturnValue(null)
      await stopWatcher()
    })

    it('is watched, then tombstoned and queued as a canvas delete', async () => {
      const trigger = await startWatching()
      const { id, absolutePath } = makeCanvas('Board')

      const ignored = mockWatch.mock.calls[0][1].ignored as (
        filePath: string,
        stats?: { isFile: () => boolean }
      ) => boolean
      expect(ignored(absolutePath, { isFile: () => true })).toBe(false)

      fs.rmSync(absolutePath)
      trigger('unlink', absolutePath)

      await vi.waitFor(() => expect(enqueueLocalSyncDelete).toHaveBeenCalledWith('canvas', id))
      const row = dataDb.db.select().from(canvases).where(eq(canvases.id, id)).get()
      expect(row?.deletedAt).not.toBeNull()
      expect(window.webContents.send).toHaveBeenCalledWith(CanvasChannels.events.DELETED, { id })
    })

    async function waitOutRenameWindow(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 700))
    }

    function isLive(id: string): boolean {
      const row = dataDb.db.select().from(canvases).where(eq(canvases.id, id)).get()
      return row?.deletedAt === null
    }

    it('stays when iCloud evicted it to a .icloud placeholder (#3004)', async () => {
      const trigger = await startWatching()
      const { id, absolutePath } = makeCanvas('Evicted')

      fs.renameSync(
        absolutePath,
        path.join(path.dirname(absolutePath), `.${path.basename(absolutePath)}.icloud`)
      )
      trigger('unlink', absolutePath)
      await waitOutRenameWindow()

      expect(isLive(id)).toBe(true)
      expect(enqueueLocalSyncDelete).not.toHaveBeenCalledWith('canvas', id)
    })

    function canvasReads(): string[] {
      return vi
        .mocked(readCanvasVaultFileSync)
        .mock.calls.map(([vaultPath, relativePath]) => path.join(vaultPath, relativePath))
        .filter((filePath) => filePath.endsWith('.excalidraw'))
    }

    it('stays when the document only moved inside canvases/', async () => {
      const trigger = await startWatching()
      // Sorts before the moved file, so a check that reads every file reads it.
      const other = makeCanvas('Aardvark')
      const { id, absolutePath } = makeCanvas('Moved')

      const movedPath = path.join(path.dirname(absolutePath), 'Elsewhere.excalidraw')
      fs.renameSync(absolutePath, movedPath)
      vi.mocked(readCanvasVaultFileSync).mockClear()
      trigger('unlink', absolutePath)
      await waitOutRenameWindow()

      // The check ran and read only the file no live row owns.
      expect(canvasReads()).toEqual([movedPath])
      expect(canvasReads()).not.toContain(other.absolutePath)
      expect(enqueueLocalSyncDelete).not.toHaveBeenCalledWith('canvas', id)
      expect(isLive(id)).toBe(true)
    })

    it('is deleted when the document moved out of canvases/', async () => {
      const trigger = await startWatching()
      const { id, absolutePath } = makeCanvas('Moved out')

      fs.renameSync(absolutePath, path.join(vault.path, 'Moved out.excalidraw'))
      trigger('unlink', absolutePath)

      await vi.waitFor(() => expect(enqueueLocalSyncDelete).toHaveBeenCalledWith('canvas', id))
      expect(isLive(id)).toBe(false)
    })

    it('stays when a moved document cannot be parsed', async () => {
      const trigger = await startWatching()
      const { id, absolutePath } = makeCanvas('Garbled')

      const movedPath = path.join(path.dirname(absolutePath), 'Garbled copy.excalidraw')
      fs.renameSync(absolutePath, movedPath)
      fs.writeFileSync(movedPath, '{"type":"excalidraw","memry":{"id":')
      trigger('unlink', absolutePath)
      await waitOutRenameWindow()

      expect(canvasReads()).toContain(movedPath)
      expect(enqueueLocalSyncDelete).not.toHaveBeenCalledWith('canvas', id)
      expect(isLive(id)).toBe(true)
    })

    /** One image asset only this canvas uses, on disk and recorded with its server chunks. */
    function withAsset(canvasId: string) {
      const db = asClientDb(dataDb.db)
      const dereference = vi.fn(async () => ({ ok: true }))
      buildAssetServiceContext.mockReturnValue({
        db,
        vaultId: getOrCreateVaultUuid(db),
        vaultPath: vault.path,
        uploadAttachment: vi.fn(),
        downloadAttachment: vi.fn(),
        dereference,
        recordAppWrite: vi.fn(() => () => {}),
        trackEvent: vi.fn()
      })
      recordAsset(db, {
        vaultId: getOrCreateVaultUuid(db),
        canvasId,
        contentHash: `hash-${canvasId}`,
        attachmentId: 'attachment-1',
        fileId: 'file-1',
        filename: `hash-${canvasId}.png`,
        mimeType: 'image/png',
        sizeBytes: 3,
        chunkHashes: ['chunk-1'],
        createdAt: 1700000000000
      })
      const diskPath = canvasAssetDiskPath(vault.path, `hash-${canvasId}.png`)
      fs.mkdirSync(path.dirname(diskPath), { recursive: true })
      fs.writeFileSync(diskPath, 'png')
      return { db, dereference, diskPath }
    }

    it('keeps its assets on disk and on the server so a restore can re-import them', async () => {
      const trigger = await startWatching()
      const { id, absolutePath } = makeCanvas('With image')
      const { db, dereference, diskPath } = withAsset(id)

      fs.rmSync(absolutePath)
      trigger('unlink', absolutePath)

      await vi.waitFor(() => expect(enqueueLocalSyncDelete).toHaveBeenCalledWith('canvas', id))
      expect(fs.existsSync(diskPath)).toBe(true)
      expect(dereference).not.toHaveBeenCalled()
      expect(listAssetsByCanvas(db, id)).toHaveLength(1)
    })

    /** Names the asset in the document's own sidecar, which reconcile re-imports from. */
    function carryAsset(absolutePath: string, canvasId: string): void {
      const scene = JSON.parse(fs.readFileSync(absolutePath, 'utf8'))
      scene.memryAssets = [
        {
          fileId: 'file-1',
          attachmentId: 'attachment-1',
          contentHash: `hash-${canvasId}`,
          chunkHashes: ['chunk-1'],
          mimeType: 'image/png',
          sizeBytes: 3,
          filename: `hash-${canvasId}.png`
        }
      ]
      fs.writeFileSync(absolutePath, JSON.stringify(scene))
    }

    /** The one live canvas after a restore, with the asset rows reconcile gave it. */
    async function reconcileRestored(db: ReturnType<typeof asClientDb>) {
      await reconcileCanvasFiles(db, vault.path, getOrCreateVaultUuid(db))
      const live = dataDb.db.select().from(canvases).where(isNull(canvases.deletedAt)).all()
      expect(live).toHaveLength(1)
      return listAssetsByCanvas(db, live[0].id)
    }

    // An in-app delete keeps the assets, as a note delete keeps its
    // attachments: the .excalidraw goes to the Trash, and putting it back must
    // bring its images with it (#3002).
    it('an in-app delete keeps its assets so a Trash restore brings the images back', async () => {
      const { id, absolutePath } = makeCanvas('Deleted in app')
      carryAsset(absolutePath, id)
      const { db, dereference, diskPath } = withAsset(id)
      const trashed = path.join(vault.path, 'trashed.excalidraw')

      expect(await removeCanvas(id, async (abs) => fs.renameSync(abs, trashed))).toBe(true)
      expect(dereference).not.toHaveBeenCalled()
      expect(fs.existsSync(diskPath)).toBe(true)

      fs.renameSync(trashed, absolutePath)
      const restored = await reconcileRestored(db)

      expect(restored).toHaveLength(1)
      expect(restored[0].contentHash).toBe(`hash-${id}`)
      expect(fs.existsSync(diskPath)).toBe(true)
    })

    it('a canvas folder delete keeps its assets so a Trash restore brings the images back', async () => {
      const handle = vi.mocked(ipcMain.handle)
      registerCanvasFolderHandlers()
      const folderDelete = handle.mock.calls.find(
        ([channel]) => channel === CanvasFolderChannels.invoke.DELETE
      )![1]
      const db = asClientDb(dataDb.db)
      vi.mocked(requireDatabase).mockReturnValue(db)
      vi.mocked(getStatus).mockReturnValue({ path: vault.path } as never)
      const canvas = createCanvas(db, vault.path, getOrCreateVaultUuid(db), {
        title: 'Plan',
        folder: 'Work'
      })
      const row = dataDb.db.select().from(canvases).where(eq(canvases.id, canvas.id)).get()
      carryAsset(resolveCanvasFile(vault.path, row!.filePath!), canvas.id)
      const { dereference, diskPath } = withAsset(canvas.id)
      const dir = path.dirname(resolveCanvasFile(vault.path, row!.filePath!))
      const trashed = path.join(vault.path, 'trashed-Work')
      vi.mocked(shell.trashItem).mockImplementation(async (abs) => fs.renameSync(abs, trashed))

      try {
        await folderDelete({} as never, { path: 'Work' })
      } finally {
        unregisterCanvasFolderHandlers()
      }
      expect(dereference).not.toHaveBeenCalled()
      expect(fs.existsSync(diskPath)).toBe(true)

      fs.renameSync(trashed, dir)
      const restored = await reconcileRestored(db)

      expect(restored).toHaveLength(1)
      expect(restored[0].contentHash).toBe(`hash-${canvas.id}`)
    })

    // A delete applied from a peer keeps the assets too: the server chunks stay
    // referenced, so when the deleting device restores the canvas, every device
    // can still download its images (#3002).
    it('a delete applied from another device keeps its assets so a restore still downloads', async () => {
      const { id, absolutePath } = makeCanvas('Deleted on a peer')
      carryAsset(absolutePath, id)
      const scene = fs.readFileSync(absolutePath, 'utf8')
      const { db, dereference, diskPath } = withAsset(id)
      const clock = dataDb.db.select().from(canvases).where(eq(canvases.id, id)).get()!.clock
      const ctx = { db, emit: vi.fn() }

      expect(canvasHandler.applyDelete(ctx, id, { ...clock, peer: 99 })).toBe('applied')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(fs.existsSync(absolutePath)).toBe(false)
      expect(dereference).not.toHaveBeenCalled()
      expect(fs.existsSync(diskPath)).toBe(true)

      const restoredId = `${id}-restored`
      const vaultId = getOrCreateVaultUuid(db)
      const payload = {
        id: restoredId,
        vaultId,
        title: 'Deleted on a peer',
        scene,
        clock: { peer: 1 }
      }
      expect(canvasHandler.applyUpsert(ctx, restoredId, payload, { peer: 1 })).toBe('applied')
      const restored = listAssetsByCanvas(db, restoredId)
      expect(restored).toHaveLength(1)
      expect(restored[0].chunkHashes).toEqual(['chunk-1'])
      expect(fs.existsSync(diskPath)).toBe(true)
    })

    it('logs a failure in the delayed check instead of rejecting', async () => {
      const trigger = await startWatching()
      const { id, absolutePath } = makeCanvas('Failing')
      const failure = new Error('database closed')

      fs.rmSync(absolutePath)
      trigger('unlink', absolutePath)
      vi.mocked(getDatabase).mockImplementation(() => {
        throw failure
      })

      await vi.waitFor(() =>
        expect(trackMainError).toHaveBeenCalledWith('canvas', 'external_delete', failure)
      )
      vi.mocked(getDatabase).mockReturnValue(asClientDb(dataDb.db))
      expect(enqueueLocalSyncDelete).not.toHaveBeenCalledWith('canvas', id)
      expect(isLive(id)).toBe(true)
    })
  })
})
