import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq, isNotNull } from 'drizzle-orm'
import {
  createTestDataDb,
  createTestIndexDb,
  asClientDb,
  asSyncDb,
  type TestDatabaseResult
} from '@tests/utils/test-db'
import { tasks } from '@memry/db-schema/schema/tasks'
import { projects } from '@memry/db-schema/schema/projects'
import { inboxItems } from '@memry/db-schema/schema/inbox'
import { templates } from '@memry/db-schema/schema/templates'
import { homePages } from '@memry/db-schema/schema/home-pages'
import { bookmarks } from '@memry/db-schema/schema/bookmarks'
import { savedFilters, settings } from '@memry/db-schema/schema/settings'
import { tagDefinitions } from '@memry/db-schema/schema/tag-definitions'
import { noteCache, propertyDefinitions } from '@memry/db-schema/schema/notes-cache'
import { canvases } from '@memry/db-schema/schema/canvas'
import { canvasFolders } from '@memry/db-schema/schema/canvas-folder'
import { canvasFolderSyncId } from '@memry/contracts/canvas-folder-types'
import { reminders } from '@memry/db-schema/schema/reminders'
import { noteMetadata } from '@memry/db-schema/data-schema'
import { syncPendingDeletes } from '@memry/db-schema/schema/sync-pending-deletes'
import { syncState } from '@memry/db-schema/schema/sync-state'
import { syncDevices } from '@memry/db-schema/schema/sync-devices'
import type { VectorClock } from '@memry/contracts/sync-api'
import { SyncQueueManager } from '@memry/sync-client/queue'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { tagCategories } from '@memry/db-schema/schema/tag-categories'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { agentConversations } from '@memry/db-schema/schema/agent-conversations'
import { agentMessages } from '@memry/db-schema/schema/agent-messages'
import { calendarSourceHandler } from '@memry/sync-client/item-handlers/calendar-source-handler'
import type { ApplyContext, DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { projectHandler } from './item-handlers/project-handler'
import { recordTombstoneClock } from '@memry/sync-client/tombstone-clocks'
import { SYNC_STATE_KEYS } from './engine/sync-context'

vi.mock('../database/client', () => ({
  getIndexDatabase: vi.fn()
}))
const logWarn = vi.hoisted(() => vi.fn())
vi.mock('../lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: logWarn, error: vi.fn(), debug: vi.fn() })
}))

const serverRef = (type: string, id: string) => ({
  id,
  type,
  version: 1,
  modifiedAt: 1000,
  size: 50
})

const TEST_PROJECT = {
  id: 'proj-1',
  name: 'Test Project',
  color: '#000',
  position: 0,
  isInbox: false
}

describe('checkManifestIntegrity', () => {
  let testDb: TestDatabaseResult
  let testIndexDb: TestDatabaseResult
  let queue: SyncQueueManager

  beforeEach(async () => {
    vi.resetModules()
    testDb = createTestDataDb()
    testIndexDb = createTestIndexDb()
    queue = new SyncQueueManager(asClientDb(testDb.db))
    testDb.db.insert(projects).values(TEST_PROJECT).run()

    const { getIndexDatabase } = await import('../database/client')
    vi.mocked(getIndexDatabase).mockReturnValue(testIndexDb.db)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    testDb.close()
    testIndexDb.close()
  })

  describe('#given local item missing from server manifest #when check runs', () => {
    it('#then re-enqueues the missing item', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(tasks)
        .values({
          id: 'task-1',
          projectId: 'proj-1',
          title: 'Synced Task',
          priority: 0,
          position: 0,
          clock
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      const [item] = queue.dequeue(1)
      expect(item).toBeDefined()
      expect(item.itemId).toBe('task-1')
      expect(item.type).toBe('task')
      expect(item.operation).toBe('create')
    })
  })

  describe('#given all local items present on server #when check runs', () => {
    it('#then does not re-enqueue anything', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(tasks)
        .values({
          id: 'task-1',
          projectId: 'proj-1',
          title: 'Synced',
          priority: 0,
          position: 0,
          clock
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-1', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(queue.getPendingCount()).toBe(0)
    })
  })

  describe('#given a paginated server manifest #when check runs', () => {
    it('#then walks every page and diffs against the union', async () => {
      // #given — two locally synced tasks the server reports across two pages
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(tasks)
        .values([
          { id: 'task-1', projectId: 'proj-1', title: 'A', priority: 0, position: 0, clock },
          { id: 'task-2', projectId: 'proj-1', title: 'B', priority: 0, position: 1, clock }
        ])
        .run()

      const serverTime = Math.floor(Date.now() / 1000)
      const getServerSpy = vi
        .spyOn(await import('./http-client'), 'getFromServer')
        .mockResolvedValueOnce({
          items: [{ id: 'task-1', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
          serverTime,
          nextCursor: 41
        })
        .mockResolvedValueOnce({
          items: [{ id: 'task-2', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
          serverTime
        })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — both pages fetched, second one resuming at the server's cursor
      expect(getServerSpy).toHaveBeenCalledTimes(2)
      expect(getServerSpy.mock.calls[0][0]).toBe('/sync/manifest?limit=1000&cursor=0')
      expect(getServerSpy.mock.calls[1][0]).toBe('/sync/manifest?limit=1000&cursor=41')

      // #then — the diff ran over the UNION: task-2 (page 2 only) must NOT be
      // re-enqueued as locally-missing-from-server, and nothing is server-only
      expect(queue.getPendingCount()).toBe(0)
      expect(result.serverOnly).toEqual([])
      expect(result.performed).toBe(true)
    })

    it('#then a ref repeated across pages neither loops nor double-counts', async () => {
      // #given — the server re-serves task-1 on page 2 (its row was updated
      // between pages, so its cursor moved past the boundary) and the item is
      // NOT held locally
      const serverTime = Math.floor(Date.now() / 1000)
      vi.spyOn(await import('./http-client'), 'getFromServer')
        .mockResolvedValueOnce({
          items: [{ id: 'task-1', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
          serverTime,
          nextCursor: 10
        })
        .mockResolvedValueOnce({
          items: [{ id: 'task-1', type: 'task', version: 2, modifiedAt: 1001, size: 50 }],
          serverTime
        })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — one missing item, not two
      expect(result.serverOnly).toEqual([{ id: 'task-1', type: 'task' }])
    })

    it('#then the warning counts the missing items by type, which a shipped log keeps', async () => {
      // #3391: a bare count left the same 17 missing items unnamed for weeks,
      // because shipped logs redact ids. The redacted line keeps this object.
      logWarn.mockClear()
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [
          serverRef('task', 'task-a'),
          serverRef('task', 'task-b'),
          serverRef('reminder', 'r-a')
        ],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(logWarn).toHaveBeenCalledWith(
        'Server has items not found locally, pulling them by id',
        {
          count: 3,
          byType: { task: 2, reminder: 1 }
        }
      )
    })

    it('#then a cursor that fails to advance stops the walk instead of spinning', async () => {
      // #given — a malformed server echoing the same cursor forever
      const serverTime = Math.floor(Date.now() / 1000)
      const getServerSpy = vi
        .spyOn(await import('./http-client'), 'getFromServer')
        .mockResolvedValue({
          items: [],
          serverTime,
          nextCursor: 0
        })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — exactly one request; the pages gathered so far are the manifest
      expect(getServerSpy).toHaveBeenCalledTimes(1)
      expect(result.performed).toBe(true)
    })
  })

  describe('#given no access token #when check runs', () => {
    it('#then returns early without network call', async () => {
      const getServerSpy = vi.spyOn(await import('./http-client'), 'getFromServer')

      const { checkManifestIntegrity } = await import('./manifest-check')

      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => null,
        isOnline: () => true
      })

      expect(getServerSpy).not.toHaveBeenCalled()
    })

    it('#then reports the skip as no-token, eligible one window from now', async () => {
      // #2310
      vi.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000)
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => null,
        isOnline: () => true
      })

      expect(result.performed).toBe(false)
      expect(result.skipped).toEqual({
        reason: 'no-token',
        nextEligibleAt: 1_000_000_000_000 + 30 * 60 * 1000
      })
    })
  })

  describe('#given the manifest fetch fails #when check runs', () => {
    it('#then reports the skip as error', async () => {
      // #2310. Imported after resetModules so withRetry sees the same class and
      // throws the 4xx at once instead of backing off.
      const { SyncServerError } = await import('@memry/sync-client/http-errors')
      vi.spyOn(await import('./http-client'), 'getFromServer').mockRejectedValue(
        new SyncServerError('bad request', 400)
      )
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(result.performed).toBe(false)
      expect(result.skipped?.reason).toBe('error')
    })
  })

  describe('#given rate limit not elapsed #when check runs twice', () => {
    it('#then second call returns early', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(tasks)
        .values({ id: 'task-1', projectId: 'proj-1', title: 'T', priority: 0, position: 0, clock })
        .run()

      const getServerSpy = vi
        .spyOn(await import('./http-client'), 'getFromServer')
        .mockResolvedValue({
          items: [{ id: 'task-1', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
          serverTime: Math.floor(Date.now() / 1000)
        })

      const { checkManifestIntegrity } = await import('./manifest-check')

      const deps = {
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      }

      // #when — first call succeeds
      const first = await checkManifestIntegrity(deps)
      expect(getServerSpy).toHaveBeenCalledTimes(1)

      // second call within rate limit window
      getServerSpy.mockClear()
      await checkManifestIntegrity({ ...deps, lastCheckAt: first.checkedAt })

      // #then — no second network call
      expect(getServerSpy).not.toHaveBeenCalled()
    })

    it('#then the throttled result says so and when the next check is due', async () => {
      // #2310: a throttled no-op must be distinguishable from a clean diff.
      const getServerSpy = vi.spyOn(await import('./http-client'), 'getFromServer')
      const { checkManifestIntegrity } = await import('./manifest-check')
      const lastCheckAt = Date.now() - 5 * 60 * 1000

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true,
        lastCheckAt
      })

      expect(getServerSpy).not.toHaveBeenCalled()
      expect(result.performed).toBe(false)
      expect(result.skipped).toEqual({
        reason: 'throttled',
        nextEligibleAt: lastCheckAt + 30 * 60 * 1000
      })
    })
  })

  describe('#given inbox item with clock #when check runs', () => {
    it('#then includes inbox in local syncable items', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(inboxItems)
        .values({ id: 'inbox-1', title: 'Synced Inbox', type: 'note', clock })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — inbox item re-enqueued
      const items = queue.dequeue(10)
      const inboxQueueItem = items.find((i) => i.itemId === 'inbox-1')
      expect(inboxQueueItem).toBeDefined()
      expect(inboxQueueItem!.type).toBe('inbox')
    })
  })

  describe('#given clocked and unclocked templates #when check runs', () => {
    it('#then re-enqueues only the clocked template', async () => {
      // #given — an unclocked row belongs to seedUnclocked, not manifest repair
      testDb.db
        .insert(templates)
        .values([
          { id: 'tpl-synced', name: 'Synced', clock: { 'device-A': 1 } as VectorClock },
          { id: 'tpl-local', name: 'Local Only' }
        ])
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      const items = queue.dequeue(10)
      const queued = items.find((i) => i.itemId === 'tpl-synced')
      expect(queued).toBeDefined()
      expect(queued!.type).toBe('template')
      expect(items.find((i) => i.itemId === 'tpl-local')).toBeUndefined()
    })
  })

  describe('#given clocked and unclocked home boards #when check runs', () => {
    it('#then re-enqueues only the clocked board, with the full row as the payload', async () => {
      // #given — an unclocked row belongs to seedUnclocked, not manifest repair
      testDb.db
        .insert(homePages)
        .values([
          { id: 'board-synced', name: 'Synced', clock: { 'device-A': 1 } as VectorClock },
          { id: 'board-local', name: 'Local Only' }
        ])
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — buildRefPayload must have a `home_page` arm; the default returns ''
      const items = queue.dequeue(10)
      const queued = items.find((i) => i.itemId === 'board-synced')
      expect(queued).toBeDefined()
      expect(queued!.type).toBe('home_page')
      const [row] = testDb.db.select().from(homePages).where(eq(homePages.id, 'board-synced')).all()
      expect(queued!.payload).toBe(JSON.stringify(row))
      expect(items.find((i) => i.itemId === 'board-local')).toBeUndefined()
    })
  })

  describe('#given project with clock on server #when check runs', () => {
    it('#then recognizes project as local and does not count it server-only', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db.update(projects).set({ clock }).run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'proj-1', type: 'project', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(result.serverOnly).toEqual([])
    })
  })

  describe('#given note with clock in index db #when check runs', () => {
    it('#then recognizes note as local and does not count it server-only', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testIndexDb.db
        .insert(noteCache)
        .values({
          id: 'note-1',
          path: 'notes/test.md',
          title: 'Test Note',
          clock,
          createdAt: new Date().toISOString(),
          modifiedAt: new Date().toISOString()
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'note-1', type: 'note', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(result.serverOnly).toEqual([])
    })
  })

  describe('#given note with clock only in data db #when check runs', () => {
    it('#then recognizes note as local and does not count it server-only', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(noteMetadata)
        .values({
          id: 'note-1',
          path: 'notes/test.md',
          title: 'Test Note',
          clock,
          createdAt: '2026-05-15T08:00:00.000Z',
          modifiedAt: '2026-05-15T08:01:00.000Z'
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'note-1', type: 'note', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(result.serverOnly).toEqual([])
    })
  })

  describe('#given journal with clock in index db #when check runs', () => {
    it('#then recognizes journal as local and does not count it server-only', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testIndexDb.db
        .insert(noteCache)
        .values({
          id: 'journal-1',
          path: 'journals/2026-02-18.md',
          title: '2026-02-18',
          date: '2026-02-18',
          clock,
          createdAt: new Date().toISOString(),
          modifiedAt: new Date().toISOString()
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'journal-1', type: 'journal', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(result.serverOnly).toEqual([])
    })
  })

  describe('#given tag_definition with clock on server #when check runs', () => {
    it('#then recognizes tag as local and does not count it server-only', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db.insert(tagDefinitions).values({ name: 'important', color: '#ff0000', clock }).run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [
          { id: 'important', type: 'tag_definition', version: 1, modifiedAt: 1000, size: 50 }
        ],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(result.serverOnly).toEqual([])
    })
  })

  // #5390, protocol 08 §8.10 rule 2: a pack-phase row the manifest dropped and
  // the by-id pull did not resolve. The server accepts a create over a marker
  // for a recreatable type, so re-uploading it would reverse a delete.
  describe('#given a tag the record-pack rerun kept unresolved #when check runs', () => {
    const unresolvedSet = () =>
      testDb.db
        .select({ value: syncState.value })
        .from(syncState)
        .where(eq(syncState.key, 'recordPacksUnresolved'))
        .get()?.value

    const check = async (items: Array<ReturnType<typeof serverRef>>) => {
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({ items })
      const { checkManifestIntegrity } = await import('./manifest-check')
      return checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })
    }

    beforeEach(() => {
      const clock: VectorClock = { 'device-B': 1 }
      testDb.db.insert(tagDefinitions).values({ name: 'reading', color: 'blue', clock }).run()
      testDb.db.insert(tagDefinitions).values({ name: 'mine', color: 'blue', clock }).run()
      testDb.db
        .insert(syncState)
        .values({
          key: 'recordPacksUnresolved',
          value: JSON.stringify(['tag_definition:reading']),
          updatedAt: new Date()
        })
        .run()
    })

    it('#then never re-enqueues it as a create, and keeps it unresolved', async () => {
      await check([])

      expect(queue.dequeue(10).map((item) => item.itemId)).toEqual(['mine'])
      expect(unresolvedSet()).toBe(JSON.stringify(['tag_definition:reading']))
    })

    it('#then re-enqueues it once this device edited it, since its own write is what went missing', async () => {
      testDb.db
        .insert(syncDevices)
        .values({
          id: 'device-A',
          name: 'This device',
          platform: 'darwin',
          appVersion: '1.0.0',
          linkedAt: new Date(),
          isCurrentDevice: true,
          signingPublicKey: 'pk'
        } as never)
        .run()
      testDb.db
        .update(tagDefinitions)
        .set({ clock: { 'device-B': 1, 'device-A': 1 } })
        .where(eq(tagDefinitions.name, 'reading'))
        .run()

      await check([])

      expect(queue.dequeue(10).map((item) => item.itemId)).toEqual(['reading', 'mine'])
    })

    it('#then retires it once the server lists it again', async () => {
      await check([serverRef('tag_definition', 'reading'), serverRef('tag_definition', 'mine')])

      expect(queue.dequeue(10)).toEqual([])
      expect(unresolvedSet()).toBeUndefined()
    })
  })

  describe('#given a triggered reminder missing from server manifest #when check runs', () => {
    it('#then re-enqueues it with status normalized to pending (triggered is device-local)', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(reminders)
        .values({
          id: 'rem-1',
          targetType: 'note',
          targetId: 'note-1',
          remindAt: '2026-05-15T08:00:00.000Z',
          status: 'triggered',
          triggeredAt: '2026-05-15T08:00:01.000Z',
          clock
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — re-enqueued as create, but with status normalized and
      // triggeredAt stripped, matching reminder-sync.ts/reminder-handler.ts
      const items = queue.dequeue(10)
      const reminderItem = items.find((i) => i.itemId === 'rem-1')
      expect(reminderItem).toBeDefined()
      expect(reminderItem!.type).toBe('reminder')
      const payload = JSON.parse(reminderItem!.payload)
      expect(payload.status).toBe('pending')
      expect(payload).not.toHaveProperty('triggeredAt')
    })
  })

  function insertCanvas(id: string, deletedAt: number | null): void {
    testDb.db
      .insert(canvases)
      .values({
        id,
        vaultId: 'vault-1',
        title: 'C',
        snapshotCiphertext: 'ciphertext',
        vectorClock: {},
        createdAt: 1,
        updatedAt: 1,
        deletedAt,
        lastSyncedAt: null,
        clock: { 'device-A': 1 }
      })
      .run()
  }

  describe('#given a synced canvas present on server #when check runs', () => {
    it('#then recognizes canvas as local and does not count it server-only', async () => {
      insertCanvas('canvas-1', null)

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'canvas-1', type: 'canvas', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(result.serverOnly).toEqual([])
      expect(queue.getPendingCount()).toBe(0)
    })
  })

  describe('#given a synced canvas missing from server #when check runs', () => {
    it('#then re-enqueues it as a create', async () => {
      insertCanvas('canvas-live', null)

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      const items = queue.dequeue(10)
      const canvasItem = items.find((i) => i.itemId === 'canvas-live')
      expect(canvasItem).toBeDefined()
      expect(canvasItem!.type).toBe('canvas')
      expect(canvasItem!.operation).toBe('create')
    })
  })

  describe('#given a TOMBSTONED canvas missing from server #when check runs (D2)', () => {
    it('#then does NOT re-enqueue it (no fleet-wide resurrection)', async () => {
      insertCanvas('canvas-del', Date.now())

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      const items = queue.dequeue(10)
      expect(items.find((i) => i.itemId === 'canvas-del')).toBeUndefined()
    })
  })

  function insertCanvasFolder(folderPath: string, deletedAt: number | null): void {
    testDb.db
      .insert(canvasFolders)
      .values({
        id: canvasFolderSyncId(folderPath),
        vaultId: 'vault-1',
        path: folderPath,
        icon: null,
        createdAt: 1,
        updatedAt: 1,
        deletedAt,
        clock: { 'device-A': 1 }
      })
      .run()
  }

  describe('#given a TOMBSTONED canvas folder missing from server #when check runs', () => {
    it('#then does NOT re-enqueue it (no fleet-wide resurrection)', async () => {
      // Same rule as the canvas block: the server manifest omits soft-deleted
      // items, so listing a tombstone here reads as `!serverRef` and re-enqueues
      // it as a `create`, NULLing the server's deleted_at and bringing the folder
      // (and its whole subtree) back on every device within 30 minutes.
      insertCanvasFolder('Deleted', Date.now())

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      const items = queue.dequeue(10)
      expect(items.find((i) => i.type === 'canvas_folder')).toBeUndefined()
    })
  })

  describe('#given a LIVE canvas folder missing from server #when check runs', () => {
    it('#then re-enqueues it as a create', async () => {
      insertCanvasFolder('Work', null)

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      const items = queue.dequeue(10)
      const folderItem = items.find((i) => i.type === 'canvas_folder')
      expect(folderItem).toBeDefined()
      expect(folderItem!.itemId).toBe(canvasFolderSyncId('Work'))
      expect(folderItem!.operation).toBe('create')
    })
  })

  describe('#given synced_settings exists locally and on server #when check runs', () => {
    it('#then recognizes settings as local and does not count it server-only', async () => {
      // #given
      testDb.db.insert(settings).values({ key: 'synced_settings', value: '{}' }).run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [
          { id: 'synced_settings', type: 'settings', version: 1, modifiedAt: 1000, size: 50 }
        ],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(result.serverOnly).toEqual([])
    })
  })

  /** One row of every syncable type, plus the manifest that matches it. */
  function seedOneOfEverySyncedType(): Array<{ id: string; type: string }> {
    const clock: VectorClock = { 'device-A': 1 }
    const timestamp = '2026-05-15T08:00:00.000Z'

    testDb.db.update(projects).set({ clock }).run()
    testDb.db
      .insert(tasks)
      .values({ id: 'task-1', projectId: 'proj-1', title: 'T', priority: 0, position: 0, clock })
      .run()
    testDb.db.insert(inboxItems).values({ id: 'inbox-1', title: 'I', type: 'note', clock }).run()
    testDb.db
      .insert(savedFilters)
      .values({ id: 'filter-1', name: 'F', config: { query: 'x' }, clock })
      .run()
    testDb.db.insert(templates).values({ id: 'tpl-1', name: 'Tpl', clock }).run()
    testDb.db
      .insert(bookmarks)
      .values({ id: 'bm-1', itemType: 'note', itemId: 'note-1', clock })
      .run()
    testDb.db
      .insert(reminders)
      .values({
        id: 'rem-1',
        targetType: 'note',
        targetId: 'note-1',
        remindAt: timestamp,
        status: 'triggered',
        triggeredAt: '2026-05-15T08:00:01.000Z',
        clock
      })
      .run()
    insertCanvas('canvas-1', null)
    testDb.db.insert(tagDefinitions).values({ name: 'important', color: '#ff0000', clock }).run()
    testDb.db
      .insert(propertyDefinitions)
      .values({
        name: 'Stage',
        type: 'select',
        options: JSON.stringify([{ value: 'Idea', color: 'sky' }]),
        clock
      })
      .run()
    testDb.db.insert(settings).values({ key: 'synced_settings', value: '{}' }).run()
    testDb.db
      .insert(noteMetadata)
      .values([
        {
          id: 'note-1',
          path: 'notes/a.md',
          title: 'A',
          createdAt: timestamp,
          modifiedAt: timestamp
        },
        {
          id: 'journal-1',
          path: 'journals/2026-02-18.md',
          title: '2026-02-18',
          journalDate: '2026-02-18',
          createdAt: timestamp,
          modifiedAt: timestamp
        }
      ])
      .run()
    testIndexDb.db
      .insert(noteCache)
      .values({
        id: 'note-1',
        path: 'notes/a.md',
        title: 'A',
        clock,
        createdAt: timestamp,
        modifiedAt: timestamp
      })
      .run()
    testIndexDb.db
      .insert(noteCache)
      .values({
        id: 'journal-1',
        path: 'journals/2026-02-18.md',
        title: '2026-02-18',
        date: '2026-02-18',
        clock,
        createdAt: timestamp,
        modifiedAt: timestamp
      })
      .run()

    return [
      { id: 'task-1', type: 'task' },
      { id: 'proj-1', type: 'project' },
      { id: 'inbox-1', type: 'inbox' },
      { id: 'filter-1', type: 'filter' },
      { id: 'tpl-1', type: 'template' },
      { id: 'bm-1', type: 'bookmark' },
      { id: 'rem-1', type: 'reminder' },
      { id: 'canvas-1', type: 'canvas' },
      { id: 'important', type: 'tag_definition' },
      { id: 'Stage', type: 'property_definition' },
      { id: 'synced_settings', type: 'settings' },
      { id: 'note-1', type: 'note' },
      { id: 'journal-1', type: 'journal' }
    ]
  }

  describe('#given a clean vault where every local item is on the server #when check runs', () => {
    it('#then materializes no row payloads at all', async () => {
      // #given — one row of every syncable type, all present on the server
      const manifestItems = seedOneOfEverySyncedType()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: manifestItems.map((i) => ({ ...i, version: 1, modifiedAt: 1000, size: 50 })),
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when — every row stringify on this path would be wasted work
      const stringifySpy = vi.spyOn(JSON, 'stringify')
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })
      const rowStringifies = stringifySpy.mock.calls.filter(
        ([value]) => typeof value === 'object' && value !== null
      )
      stringifySpy.mockRestore()

      // #then
      expect(rowStringifies).toEqual([])
      expect(result.serverOnly).toEqual([])
      expect(queue.getPendingCount()).toBe(0)
    })
  })

  describe('#given every local item missing from the server #when check runs', () => {
    it('#then the re-enqueued payloads are byte-identical to a full-table pass', async () => {
      // #given
      seedOneOfEverySyncedType()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')
      const { toOutboundReminderPayload } = await import('@memry/sync-client/reminder-outbound')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — expectations come from the eager full-table selects the old
      // implementation used, so any drift in serialized shape or key order
      // (which the server would read as a changed item) fails here.
      const queued = new Map(queue.dequeue(50).map((i) => [`${i.type}:${i.itemId}`, i.payload]))
      const [taskRow] = testDb.db.select().from(tasks).where(isNotNull(tasks.clock)).all()
      const [projectRow] = testDb.db.select().from(projects).where(isNotNull(projects.clock)).all()
      const [inboxRow] = testDb.db
        .select()
        .from(inboxItems)
        .where(isNotNull(inboxItems.clock))
        .all()
      const [filterRow] = testDb.db
        .select()
        .from(savedFilters)
        .where(isNotNull(savedFilters.clock))
        .all()
      const [templateRow] = testDb.db
        .select()
        .from(templates)
        .where(isNotNull(templates.clock))
        .all()
      const [bookmarkRow] = testDb.db
        .select()
        .from(bookmarks)
        .where(isNotNull(bookmarks.clock))
        .all()
      const [reminderRow] = testDb.db
        .select()
        .from(reminders)
        .where(isNotNull(reminders.clock))
        .all()
      const [canvasRow] = testDb.db.select().from(canvases).where(isNotNull(canvases.clock)).all()
      const [tagRow] = testDb.db
        .select()
        .from(tagDefinitions)
        .where(isNotNull(tagDefinitions.clock))
        .all()
      const [propertyRow] = testDb.db
        .select()
        .from(propertyDefinitions)
        .where(isNotNull(propertyDefinitions.clock))
        .all()
      const [settingsRow] = testDb.db.select().from(settings).all()

      expect(queued.get('task:task-1')).toBe(JSON.stringify(taskRow))
      expect(queued.get('project:proj-1')).toBe(JSON.stringify(projectRow))
      expect(queued.get('inbox:inbox-1')).toBe(JSON.stringify(inboxRow))
      expect(queued.get('filter:filter-1')).toBe(JSON.stringify(filterRow))
      expect(queued.get('template:tpl-1')).toBe(JSON.stringify(templateRow))
      expect(queued.get('bookmark:bm-1')).toBe(JSON.stringify(bookmarkRow))
      expect(queued.get('reminder:rem-1')).toBe(
        JSON.stringify(toOutboundReminderPayload(reminderRow))
      )
      expect(queued.get('canvas:canvas-1')).toBe(
        JSON.stringify({
          id: canvasRow.id,
          vaultId: canvasRow.vaultId,
          title: canvasRow.title,
          clock: canvasRow.clock,
          deletedAt: null
        })
      )
      expect(queued.get('tag_definition:important')).toBe(JSON.stringify(tagRow))
      // When the server manifest has lost a definition this path is what
      // re-uploads it, so a different key order here reads to the server as a
      // changed item and churns the whole set on the next pass.
      expect(queued.get('property_definition:Stage')).toBe(JSON.stringify(propertyRow))
      expect(queued.get('settings:synced_settings')).toBe(JSON.stringify(settingsRow))
      expect(queued.get('note:note-1')).toBe('')
      expect(queued.get('journal:journal-1')).toBe('')
    })
  })
  describe('#given an item deleted locally but still held by the server', () => {
    function tombstone(type: string, itemId: string): void {
      testDb.db
        .insert(syncPendingDeletes)
        .values({
          type,
          itemId,
          payload: JSON.stringify({ id: itemId, clock: {} }),
          createdAt: new Date()
        })
        .run()
    }

    it('#then does not count it server-only, so no pull replays it back', async () => {
      // #given — the user deleted task-1; the row is gone locally and the
      // delete has not reached the server yet, so the manifest still lists it
      tombstone('task', 'task-1')

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-1', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — a server-only count here resets LAST_CURSOR to '0' and replays
      // the whole server history through applyUpsert, re-inserting the task
      expect(result.serverOnly).toEqual([])

      // #then — and the tombstone stays: the server still holds the item
      expect(testDb.db.select().from(syncPendingDeletes).all()).toHaveLength(1)
    })

    it('#then never re-uploads a tombstoned id whose local ref lingers', async () => {
      // #given — a note deleted locally whose index-DB cache row is still
      // present. Without the guard the manifest sees a local ref the server
      // does not list and re-enqueues it as a `create`.
      tombstone('note', 'note-1')
      testIndexDb.db
        .insert(noteCache)
        .values({
          id: 'note-1',
          path: 'note-1.md',
          title: 'Gone',
          createdAt: '2026-08-01T00:00:00Z',
          modifiedAt: '2026-08-02T00:00:00Z',
          clock: { 'device-A': 2 }
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(queue.getPendingCount()).toBe(0)
    })

    it('#then retires the tombstone once the server no longer lists the id', async () => {
      // #given — the delete landed: the server manifest omits soft-deleted rows
      tombstone('task', 'task-1')
      tombstone('task', 'task-2')

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-2', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then — task-1 is confirmed gone server-side and stops blocking a
      // future re-create of that id; task-2 is still owed and stays
      const remaining = testDb.db.select().from(syncPendingDeletes).all()
      expect(remaining.map((r) => r.itemId)).toEqual(['task-2'])
    })
  })

  // #2302: the manifest diff never deletes because something is absent. A local
  // row the server does not list is re-uploaded (a server marker then refuses
  // it per item, and the next pull applies the tombstone under §5.8); a lost
  // blob held in the ledger never counts as server-only.
  describe('#given local notes the server manifest omits because they are deleted', () => {
    it('#then re-uploads only the one re-created past its tombstone', async () => {
      // #given
      const tombstone: VectorClock = { 'device-deleter': 2 }
      const insertNote = (id: string, clock: VectorClock): void => {
        testDb.db
          .insert(noteMetadata)
          .values({ id, path: `${id}.md`, title: id, clock, createdAt: 'x', modifiedAt: 'x' })
          .run()
      }
      insertNote('note-concurrent', { 'device-A': 1 })
      recordTombstoneClock(asSyncDb(testDb.db), 'note', 'note-concurrent', tombstone)
      insertNote('note-recreated', { 'device-deleter': 2, 'device-A': 1 })
      recordTombstoneClock(asSyncDb(testDb.db), 'note', 'note-recreated', tombstone)
      testIndexDb.db
        .insert(noteCache)
        .values({
          id: 'note-gone',
          path: 'note-gone.md',
          title: 'Gone',
          clock: { 'device-A': 1 },
          createdAt: 'x',
          modifiedAt: 'x'
        })
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(queue.dequeue(10).map((item) => `${item.type}:${item.itemId}`)).toEqual([
        'note:note-recreated'
      ])
    })
  })

  // #2520: the note/journal repair payload is '' and the push rebuilds it from
  // the data-DB row. A row that rebuild refuses left '' on the wire: no clock,
  // dropped as "requires clock metadata", and queued again every pass.
  describe('#given an index-listed note the push cannot rebuild #when check runs', () => {
    it('#then queues no create for a local-only note or a journal row without its date', async () => {
      // #given
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(noteMetadata)
        .values([
          {
            id: 'note-local-only',
            path: 'notes/private.md',
            title: 'Private',
            clock,
            localOnly: true,
            createdAt: 'x',
            modifiedAt: 'x'
          },
          // No clock in the data DB, so only the index lists it, as a journal
          {
            id: 'journal-undated',
            path: 'journals/2026-02-18.md',
            title: '2026-02-18',
            createdAt: 'x',
            modifiedAt: 'x'
          }
        ])
        .run()
      testIndexDb.db
        .insert(noteCache)
        .values([
          {
            id: 'note-local-only',
            path: 'notes/private.md',
            title: 'Private',
            clock,
            createdAt: 'x',
            modifiedAt: 'x'
          },
          {
            id: 'journal-undated',
            path: 'journals/2026-02-18.md',
            title: '2026-02-18',
            date: '2026-02-18',
            clock,
            createdAt: 'x',
            modifiedAt: 'x'
          }
        ])
        .run()

      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })

      const { checkManifestIntegrity } = await import('./manifest-check')

      // #when
      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      // #then
      expect(queue.getPendingCount()).toBe(0)
      expect(result.serverOnly).toEqual([])
    })
  })

  describe('#2302 absence never deletes', () => {
    const seedTask = (id: string) =>
      testDb.db
        .insert(tasks)
        .values({ id, projectId: 'proj-1', title: id, priority: 0, position: 0, clock: { d: 1 } })
        .run()
    // A key change arms it; only a check that re-uploaded may settle it.
    const armBodyRepublish = () =>
      testDb.db
        .insert(syncState)
        .values({ key: SYNC_STATE_KEYS.BODY_REPUBLISH_PENDING, value: '1', updatedAt: new Date() })
        .run()
    const bodyRepublishArmed = () =>
      testDb.db
        .select()
        .from(syncState)
        .where(eq(syncState.key, SYNC_STATE_KEYS.BODY_REPUBLISH_PENDING))
        .get() !== undefined

    it('#then a synced local row absent from the manifest is re-enqueued and kept, never deleted', async () => {
      seedTask('task-purged-on-server')
      armBodyRepublish()
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(
        testDb.db.select().from(tasks).where(eq(tasks.id, 'task-purged-on-server')).get()
      ).toBeDefined()
      expect(queue.dequeue(1)[0]).toMatchObject({
        itemId: 'task-purged-on-server',
        operation: 'create'
      })
      expect(bodyRepublishArmed()).toBe(false)
    })

    // #2302 review (A-F3, B-6): no re-upload when this run's pull did not deliver.
    it('#then reuploadLocalOnly false skips the re-upload but still diffs server-only items', async () => {
      seedTask('task-local-only')
      armBodyRepublish()
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-server-only', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true,
        reuploadLocalOnly: false
      })

      expect(queue.getPendingCount()).toBe(0)
      expect(result).toMatchObject({
        performed: true,
        serverOnly: [{ id: 'task-server-only', type: 'task' }]
      })
      expect(
        testDb.db.select().from(tasks).where(eq(tasks.id, 'task-local-only')).get()
      ).toBeDefined()
      expect(bodyRepublishArmed()).toBe(true)
    })

    it('#then a partial manifest (stalled cursor) deletes nothing', async () => {
      seedTask('task-a')
      seedTask('task-b')
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-a', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000),
        nextCursor: 0
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(
        testDb.db
          .select()
          .from(tasks)
          .all()
          .map((row) => row.id)
          .toSorted()
      ).toEqual(['task-a', 'task-b'])
    })

    // #2301 review r2 A-L2/B-2
    it('#then a pending_intent ledger entry is not server-only, so no fetch loop', async () => {
      const { SchemaInvalidLedger } = await import('./engine/schema-invalid-ledger')
      const state = new Map<string, string>()
      const ledger = new SchemaInvalidLedger(
        {
          getStateValue: (key: string) => state.get(key),
          setStateValue: (key: string, value: string) => state.set(key, value)
        } as unknown as ConstructorParameters<typeof SchemaInvalidLedger>[0],
        () => '1.0.0'
      )
      ledger.record([{ id: 'task-waiting', type: 'task' }], 'pending_intent')
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-waiting', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true,
        isQuarantined: (itemId, itemType) => ledger.has(itemType, itemId)
      })

      expect(result).toMatchObject({ performed: true, serverOnly: [] })
    })

    it('#then a blob_missing ledger entry is not server-only, so no fetch loop', async () => {
      const { SchemaInvalidLedger } = await import('./engine/schema-invalid-ledger')
      const state = new Map<string, string>()
      const ledger = new SchemaInvalidLedger(
        {
          getStateValue: (key: string) => state.get(key),
          setStateValue: (key: string, value: string) => state.set(key, value)
        } as unknown as ConstructorParameters<typeof SchemaInvalidLedger>[0],
        () => '1.0.0'
      )
      ledger.record([{ id: 'task-lost', type: 'task' }], 'blob_missing')
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [{ id: 'task-lost', type: 'task', version: 1, modifiedAt: 1000, size: 50 }],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true,
        // Wired exactly as engine.ts wires it.
        isQuarantined: (itemId, itemType) => ledger.has(itemType, itemId)
      })

      expect(result).toMatchObject({ performed: true, serverOnly: [] })
    })
  })

  describe('#given server rows of calendar, folder, tag category and agent types', () => {
    it('#then rows held locally with clocks are not server-only and are not re-uploaded', async () => {
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(calendarSources)
        .values({
          id: 'src-1',
          provider: 'google',
          kind: 'calendar',
          remoteId: 'primary',
          title: 'Work',
          clock
        })
        .run()
      testDb.db
        .insert(calendarEvents)
        .values({ id: 'evt-1', title: 'Standup', startAt: '2026-05-01T09:00:00.000Z', clock })
        .run()
      testDb.db
        .insert(calendarBindings)
        .values({
          id: 'bind-1',
          sourceType: 'event',
          sourceId: 'evt-1',
          provider: 'google',
          remoteCalendarId: 'primary',
          remoteEventId: 'remote-evt-1',
          ownershipMode: 'memry_managed',
          writebackMode: 'broad',
          clock
        })
        .run()
      testDb.db
        .insert(calendarExternalEvents)
        .values({
          id: 'ext-1',
          sourceId: 'src-1',
          remoteEventId: 'remote-ext-1',
          title: 'Lunch',
          startAt: '2026-05-01T12:00:00.000Z',
          clock
        })
        .run()
      testDb.db.insert(tagCategories).values({ id: 'cat-1', name: 'Areas', clock }).run()
      testDb.db.insert(folderConfigs).values({ path: 'Projects', icon: 'folder', clock }).run()
      testDb.db
        .insert(agentConversations)
        .values({
          id: 'conv-1',
          vaultId: 'vault-1',
          titleCiphertext: 'x',
          backend: 'codex',
          vectorClock: clock,
          fieldClocks: {},
          createdAt: 1,
          updatedAt: 1
        })
        .run()
      testDb.db
        .insert(agentMessages)
        .values({
          id: 'msg-1',
          conversationId: 'conv-1',
          role: 'user',
          contentCiphertext: 'x',
          attachmentsCiphertext: 'x',
          status: 'complete',
          vectorClock: clock,
          createdAt: 1,
          updatedAt: 1
        })
        .run()
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [
          serverRef('calendar_source', 'src-1'),
          serverRef('calendar_event', 'evt-1'),
          serverRef('calendar_binding', 'bind-1'),
          serverRef('calendar_external_event', 'ext-1'),
          serverRef('tag_category', 'cat-1'),
          serverRef('folder_config', 'Projects'),
          serverRef('agent_conversation', 'conv-1'),
          serverRef('agent_message', 'msg-1')
        ],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(result).toMatchObject({ performed: true, serverOnly: [] })
      expect(queue.getPendingCount()).toBe(0)
    })

    it('#then a calendar event missing locally still counts as server-only', async () => {
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [serverRef('calendar_event', 'evt-missing')],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(result).toMatchObject({
        performed: true,
        serverOnly: [{ id: 'evt-missing', type: 'calendar_event' }]
      })
    })

    it('#then a type this build cannot enumerate is never counted server-only', async () => {
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [serverRef('whiteboard', 'wb-1')],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(result).toMatchObject({ performed: true, serverOnly: [] })
    })
  })

  describe('#given ids this device declined on apply #when check runs', () => {
    const ctx = (): ApplyContext => ({ db: testDb.db as unknown as DrizzleDb, emit: vi.fn() })

    it('#then a calendar source natural-key duplicate and an inbox alias are not server-only', async () => {
      const clock: VectorClock = { 'device-A': 1 }
      testDb.db
        .insert(projects)
        .values({
          id: 'local-inbox',
          name: 'Inbox',
          color: '#000',
          position: 1,
          isInbox: true,
          clock
        })
        .run()
      calendarSourceHandler.applyUpsert(
        ctx(),
        'J-ORU2rryGIPtE4XM8Cp6',
        { provider: 'memry', kind: 'calendar', remoteId: 'local-default', title: 'Local' },
        clock
      )
      calendarSourceHandler.applyUpsert(
        ctx(),
        'g_5wMhgKcYyOhRoh6Cm6X',
        { provider: 'memry', kind: 'calendar', remoteId: 'local-default', title: 'Local' },
        { 'device-B': 1 }
      )
      projectHandler.applyUpsert(
        ctx(),
        'uWYGrsxGL6FVKU08nlnmx',
        { name: 'Inbox', isInbox: true },
        { 'device-B': 1 }
      )
      vi.spyOn(await import('./http-client'), 'getFromServer').mockResolvedValue({
        items: [
          serverRef('project', 'local-inbox'),
          serverRef('project', 'uWYGrsxGL6FVKU08nlnmx'),
          serverRef('calendar_source', 'J-ORU2rryGIPtE4XM8Cp6'),
          serverRef('calendar_source', 'g_5wMhgKcYyOhRoh6Cm6X')
        ],
        serverTime: Math.floor(Date.now() / 1000)
      })
      const { checkManifestIntegrity } = await import('./manifest-check')

      const result = await checkManifestIntegrity({
        db: asSyncDb(testDb.db),
        queue,
        getAccessToken: async () => 'test-token',
        isOnline: () => true
      })

      expect(result).toMatchObject({ performed: true, serverOnly: [] })
    })
  })
})
