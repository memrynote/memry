import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { markRecordsPulled, resetSyncDecision } from '@memry/sync-client/sync-eligibility'
import { createTestDataDb, type TestDatabaseResult } from '@tests/utils/test-db'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  vaultPath: '/vault' as string | null,
  folders: [] as { path: string; icon: string | null }[],
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn()
}))

vi.mock('../database', () => ({ getDatabase: () => mocks.db }))
vi.mock('../vault/note-snapshots', async () => await import('../vault/notes'))
vi.mock('../vault/notes-versions', async () => await import('../vault/notes'))
vi.mock('../vault/notes-crud', async () => await import('../vault/notes'))
vi.mock('../vault/notes-io', async () => await import('../vault/notes'))
vi.mock('../vault/notes', () => ({ getFolders: async () => mocks.folders }))
vi.mock('../store', () => ({ getCurrentVaultPath: () => mocks.vaultPath }))
vi.mock('../sync/local-mutations', () => ({
  enqueueLocalSyncCreate: mocks.enqueueLocalSyncCreate,
  enqueueLocalSyncUpdate: mocks.enqueueLocalSyncUpdate,
  enqueueLocalSyncDelete: mocks.enqueueLocalSyncDelete
}))

import {
  backfillFolderConfigs,
  syncFolderConfigCreate,
  syncFolderConfigDiscovered,
  syncFolderConfigDelete,
  syncFolderConfigRename,
  syncFolderConfigSet
} from './folder-config-effects'

let testDb: TestDatabaseResult

function paths(): string[] {
  return testDb.db
    .select({ path: folderConfigs.path })
    .from(folderConfigs)
    .all()
    .map((r) => r.path)
}

beforeEach(() => {
  testDb = createTestDataDb()
  mocks.db = testDb.db
  mocks.vaultPath = '/vault'
  mocks.folders = []
  mocks.enqueueLocalSyncCreate.mockClear()
  mocks.enqueueLocalSyncUpdate.mockClear()
  mocks.enqueueLocalSyncDelete.mockClear()
})

afterEach(() => {
  resetSyncDecision()
  testDb.close()
})

describe('syncFolderConfigCreate', () => {
  it('writes a row and queues a create so an empty folder reaches other devices', () => {
    syncFolderConfigCreate('Projects')

    expect(paths()).toEqual(['Projects'])
    expect(mocks.enqueueLocalSyncCreate).toHaveBeenCalledWith('folder_config', 'Projects')
  })

  it('ignores the vault root', () => {
    syncFolderConfigCreate('')

    expect(paths()).toEqual([])
    expect(mocks.enqueueLocalSyncCreate).not.toHaveBeenCalled()
  })
})

describe('syncFolderConfigSet', () => {
  it('clears iconColor when icon is cleared via undefined or null without an explicit iconColor', () => {
    syncFolderConfigSet('Projects', '📁', 'amber')
    expect(
      testDb.db.select().from(folderConfigs).where(eq(folderConfigs.path, 'Projects')).get()
    ).toMatchObject({ icon: '📁', iconColor: 'amber' })

    syncFolderConfigSet('Projects', undefined)
    expect(
      testDb.db.select().from(folderConfigs).where(eq(folderConfigs.path, 'Projects')).get()
    ).toMatchObject({ icon: null, iconColor: null })

    syncFolderConfigSet('Projects', '🚀', 'teal')
    syncFolderConfigSet('Projects', '🔥')
    expect(
      testDb.db.select().from(folderConfigs).where(eq(folderConfigs.path, 'Projects')).get()
    ).toMatchObject({ icon: '🔥', iconColor: 'teal' })

    syncFolderConfigSet('Projects', null)
    expect(
      testDb.db.select().from(folderConfigs).where(eq(folderConfigs.path, 'Projects')).get()
    ).toMatchObject({ icon: null, iconColor: null })
  })
})

describe('syncFolderConfigDelete', () => {
  it('tombstones descendants too, so they cannot re-create the folder', () => {
    syncFolderConfigCreate('Projects')
    syncFolderConfigCreate('Projects/2026')
    syncFolderConfigCreate('Projects other')

    syncFolderConfigDelete('Projects')

    expect(paths()).toEqual(['Projects other'])
    const deleted = mocks.enqueueLocalSyncDelete.mock.calls.map((c) => c[1])
    expect(deleted.toSorted((a, b) => a.localeCompare(b))).toEqual(['Projects', 'Projects/2026'])
  })
})

describe('syncFolderConfigRename', () => {
  it('re-keys the whole subtree', () => {
    syncFolderConfigCreate('Projects')
    syncFolderConfigCreate('Projects/2026/Q1')

    syncFolderConfigRename('Projects', 'Work')

    expect(paths().toSorted()).toEqual(['Work', 'Work/2026/Q1'])
  })

  it('keeps the icon and iconColor when the watcher already recorded the moved folder', () => {
    syncFolderConfigCreate('Projects')
    testDb.db.update(folderConfigs).set({ icon: 'star', iconColor: 'amber' }).run()
    syncFolderConfigCreate('Work')

    syncFolderConfigRename('Projects', 'Work')

    const rows = testDb.db.select().from(folderConfigs).all()
    expect(rows.map((r) => [r.path, r.icon, r.iconColor])).toEqual([['Work', 'star', 'amber']])
  })
})

describe('a folder found on disk', () => {
  // A fresh device's pull writes notes into folders whose rows the server
  // holds. Pushed as creates, they merged with the remote rows and every one
  // was pushed back (#5255).
  it('before the first pull, gets a clock-less row and queues nothing', async () => {
    mocks.folders = [{ path: 'Projects', icon: null }]

    syncFolderConfigDiscovered('Work')
    expect(await backfillFolderConfigs()).toBe(1)

    expect(paths().toSorted()).toEqual(['Projects', 'Work'])
    expect(
      testDb.db
        .select()
        .from(folderConfigs)
        .all()
        .map((r) => r.clock)
    ).toEqual([null, null])
    expect(mocks.enqueueLocalSyncCreate).not.toHaveBeenCalled()
  })

  it('after the first pull, is queued at once', () => {
    markRecordsPulled()

    syncFolderConfigDiscovered('Work')

    expect(mocks.enqueueLocalSyncCreate).toHaveBeenCalledWith('folder_config', 'Work')
  })

  it('made in the app before the first pull is queued at once', () => {
    syncFolderConfigCreate('Work')

    expect(mocks.enqueueLocalSyncCreate).toHaveBeenCalledWith('folder_config', 'Work')
  })
})

describe('backfillFolderConfigs', () => {
  it('queues folders that exist on disk but have no row, and is a no-op after', async () => {
    markRecordsPulled()
    mocks.folders = [
      { path: 'Projects', icon: null },
      { path: 'Projects/2026', icon: null }
    ]

    expect(await backfillFolderConfigs()).toBe(2)
    expect(paths().toSorted()).toEqual(['Projects', 'Projects/2026'])

    mocks.enqueueLocalSyncCreate.mockClear()
    expect(await backfillFolderConfigs()).toBe(0)
    expect(mocks.enqueueLocalSyncCreate).not.toHaveBeenCalled()
  })

  it('does nothing when no vault is open', async () => {
    mocks.vaultPath = null
    mocks.folders = [{ path: 'Projects', icon: null }]

    expect(await backfillFolderConfigs()).toBe(0)
    expect(paths()).toEqual([])
  })
})
