// Port of apps/desktop/tests/e2e/sync-wake-coalesce.e2e.ts (#2290). Electron read its numbers
// from main-process hooks; this port reads the same quantities without touching the sync engine:
// - wakes: the `changes_available` frames that reach A's socket, read off the proxy's tunnel
//   (Electron counted the socket's `changes_available` messages);
// - pulls: A's supervisor passes that pulled (`e2e_sync_completed_pulls`; Electron wrapped
//   `engine.pull`);
// - socket connected: A's tunnel is open with a 101 answer (Electron's `ws.connected`);
// - B's pause is the real `sync_pause`. Electron pushed the queued rows with `pushBatchSize`
//   set per call (bulk at 100 rows, then the burst at 1). Here B queues both under the pause and
//   one wave on resume sends the bulk at the core's own `PUSH_BATCH_SIZE`, 100, then the burst in
//   small requests: 500 answers to B's first burst request walk its batch ceiling down §5.6's
//   ladder to one row, and clean pushes raise it back (`memry-core/src/sync/push/ceiling.rs`,
//   Electron's `push-coordinator.ts:400,689-698`). The spec checks B's requests match that split.
import { expect, test as base } from '../../fixtures/sync-auth-fixtures'
import { invokeTest } from '../../harness/invoke-test'
import { readSyncStatus, triggerSync, waitForSyncOnline } from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'
import { startSyncProxy, type SyncProxy } from '../../harness/sync-proxy'
import { createTask, createTaskProject } from '../../harness/tasks'
import { invoke } from '../../harness/vault-commands'

const SYNC_TIMEOUT = 60_000
const BULK_TASKS = 150
const BURST_TASKS = 10
// Long enough for any trailing pull the burst queued to finish and be counted.
const SETTLE_MS = 3_000
// `memry-core/src/sync/push.rs` `PUSH_BATCH_SIZE`, Electron's BULK_ROWS_PER_REQUEST.
const PUSH_BATCH_SIZE = 100
// `memry-core/src/sync/push.rs` `PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES`.
const PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES = 3

/**
 * B's requests for `rows` burst rows sent after the bulk, under §5.6's ceiling
 * (`memry-core/src/sync/push/ceiling.rs`): each 500 halves the batch from the size sent until it
 * is one row (20 -> 10 -> 5 -> 2 -> 1), then every three answered full-size pushes double it.
 */
function burstLadder(rows: number): { halvings: number; requests: number } {
  let size = Math.min(rows, PUSH_BATCH_SIZE)
  let halvings = 0
  for (; size > 1; halvings++) size = Math.floor(size / 2)
  let requests = 0
  let clean = 0
  for (let left = rows; left > 0; requests++) {
    const sent = Math.min(size, left)
    left -= sent
    if (sent < size || ++clean < PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES) continue
    clean = 0
    size = Math.min(size * 2, PUSH_BATCH_SIZE)
  }
  return { halvings, requests }
}

const test = base.extend<{ syncProxy: SyncProxy; syncServerUrl: string | null }>({
  syncProxy: async ({ syncBootstrap }, use) => {
    const proxy = await startSyncProxy(syncBootstrap.serverUrl, { forwardWebSocket: true })
    try {
      await use(proxy)
    } finally {
      await proxy.close()
    }
  },

  syncServerUrl: async ({ syncProxy }, use) => {
    await use(syncProxy.url)
  }
})

async function deviceId(page: Page): Promise<string> {
  const id = (await invoke<{ deviceId: string | null }>(page, 'account_get_info')).deviceId
  if (!id) throw new Error('the device has no id')
  return id
}

async function setPaused(page: Page, paused: boolean): Promise<void> {
  const result = await invoke<{ success: boolean }>(page, paused ? 'sync_pause' : 'sync_resume', {
    input: { surface: 'popover' }
  })
  if (!result.success) throw new Error(`${paused ? 'sync_pause' : 'sync_resume'} failed`)
}

interface QueueSize {
  pending: number
  failed: number
}

// `sync_get_status`'s `pendingCount` is the outbox depth the last pass saw, so it reads 0 while
// the rows queue under a pause; the queue size reads the outbox itself.
const queueSize = (page: Page): Promise<QueueSize> => invoke<QueueSize>(page, 'sync_get_queue_size')

async function waitForQueueEmpty(page: Page): Promise<void> {
  await expect
    .poll(async () => (await queueSize(page)).pending, {
      timeout: SYNC_TIMEOUT,
      intervals: [250, 1_000]
    })
    .toBe(0)
}

async function createTasks(
  page: Page,
  projectId: string,
  prefix: string,
  count: number
): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push(await createTask(page, projectId, `${prefix} ${i}`))
  return ids
}

async function presentTaskIds(page: Page, ids: string[]): Promise<string[]> {
  const found = await page.evaluate(
    (taskIds: string[]) =>
      Promise.all(
        taskIds.map(async (id) =>
          (await window.__TAURI__.core.invoke('tasks_get', { id })) ? id : null
        )
      ),
    ids
  )
  return found.filter((id): id is string => id !== null)
}

async function triggerSyncOrThrow(page: Page): Promise<void> {
  const result = await triggerSync(page)
  if (!result.success) throw new Error(result.error || `Sync trigger failed: ${result.reason}`)
}

test.describe('Sync wake coalescing (#2290)', () => {
  test('a burst of peer pushes costs fewer pulls than wakes and still delivers every row', async ({
    app,
    page,
    pageB,
    syncProxy,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(240_000)
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    const [deviceA, deviceB] = await Promise.all([deviceId(page), deviceId(pageB)])

    const projectId = await createTaskProject(pageB, `Wake coalesce ${Date.now()}`)
    await expect
      .poll(
        async () => {
          await triggerSyncOrThrow(pageB)
          await triggerSyncOrThrow(page)
          return invoke<unknown>(page, 'tasks_project_get', { id: projectId })
        },
        { timeout: SYNC_TIMEOUT, intervals: [500, 2_000] }
      )
      .toBeTruthy()

    // The probe starts here: counts below are differences from these marks.
    const wakesOnA = (): number =>
      syncProxy.socketFrames.filter(
        (frame) => frame.deviceId === deviceA && frame.type === 'changes_available'
      ).length
    const pullsOnA = (): Promise<number> => invokeTest<number>(app, 'e2e_sync_completed_pulls')
    const wakeMark = wakesOnA()
    const pullMark = await pullsOnA()

    // The wakes only reach A over its realtime socket. Without it this test
    // would measure the periodic pull, so wait for the socket and say why if
    // it never comes up.
    const socket = (): { connected: boolean; connectionGeneration: number } => ({
      connected: syncProxy.openSockets(deviceA) > 0,
      connectionGeneration: syncProxy
        .requests({ pathPrefix: '/sync/ws' })
        .filter((entry) => entry.deviceId === deviceA).length
    })
    await expect
      .poll(() => socket().connected, { timeout: SYNC_TIMEOUT, intervals: [250, 1_000] })
      .toBe(true)
      .catch(async (error: unknown) => {
        const status = await readSyncStatus(page)
        throw new Error(
          `A's sync socket never connected: ${JSON.stringify({ socket: socket(), status })}`,
          { cause: error }
        )
      })

    // B stays paused while it queues rows, so no push debounce decides how
    // they split into requests. The bulk goes up in normal-size requests and
    // keeps A pulling; the burst follows in requests of a few rows, one wake each.
    await setPaused(pageB, true)
    const bulkIds = await createTasks(pageB, projectId, 'Bulk', BULK_TASKS)
    const bulkRows = (await queueSize(pageB)).pending
    const burstIds = await createTasks(pageB, projectId, 'Burst', BURST_TASKS)
    const burstRows = (await queueSize(pageB)).pending - bulkRows
    // One wave sends the bulk in PUSH_BATCH_SIZE requests, then the burst: the first burst
    // request and its halved retries get a 500 until the ceiling is one row.
    const bulkRequests = Math.ceil(bulkRows / PUSH_BATCH_SIZE)
    const burst = burstLadder(burstRows)
    const isPush = (method: string, pathname: string): boolean =>
      method === 'POST' && pathname === '/sync/push'
    let pushesSeen = 0
    const pushMark = syncProxy.records.length
    syncProxy.injectFault({
      match: (method, pathname) => isPush(method, pathname) && ++pushesSeen > bulkRequests,
      deviceId: deviceB,
      status: 500,
      maxHits: burst.halvings
    })
    await setPaused(pageB, false)
    await waitForQueueEmpty(pageB)
    syncProxy.clearFaults()
    const delivered = syncProxy.records
      .slice(pushMark)
      .filter(
        (entry) =>
          entry.deviceId === deviceB && isPush(entry.method, entry.path) && !entry.overridden
      ).length
    // The setup's own check of Electron's `pushQueuedSyncRowsForTests` contract: the bulk in
    // full-size requests, then the burst in small ones (a task create queues more than one row).
    if (delivered !== bulkRequests + burst.requests) {
      throw new Error(
        `B pushed ${bulkRows} bulk + ${burstRows} burst rows in ${delivered} requests, ` +
          `not ${bulkRequests} + ${burst.requests}`
      )
    }
    const peerIds = [...bulkIds, ...burstIds]

    // No manual sync on A: the wakes alone must deliver every row.
    await expect
      .poll(async () => (await presentTaskIds(page, peerIds)).length, {
        timeout: SYNC_TIMEOUT,
        intervals: [250, 500, 1_000]
      })
      .toBe(peerIds.length)
    await page.waitForTimeout(SETTLE_MS)

    const wakes = wakesOnA() - wakeMark
    const pulls = (await pullsOnA()) - pullMark
    const onA = await presentTaskIds(page, peerIds)
    console.log(
      `[wake-coalesce] B pushed ${BULK_TASKS} bulk + ${BURST_TASKS} burst tasks; ` +
        `A wakes=${wakes} pulls=${pulls}; tasks on A=${onA.length}/${peerIds.length}; ` +
        `A socket generation=${socket().connectionGeneration}`
    )

    expect(wakes).toBeGreaterThanOrEqual(burst.requests)
    expect(pulls).toBeGreaterThanOrEqual(1)
    expect(pulls).toBeLessThan(wakes)
  })
})
