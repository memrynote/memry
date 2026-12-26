// Port of apps/desktop/tests/e2e/sync-socket-items.e2e.ts (#2300). Electron routed only B through
// the recording proxy. The Tauri harness hands both instances one `syncServerUrl`, so both go
// through it: the spec keeps B's requests by the bearer `device_id` claim the proxy records, and
// the fault severs B's pulls only (`FaultRule.deviceId`), as Electron's B-only proxy did.
import { expect, test as base } from '../../fixtures/sync-auth-fixtures'
import {
  triggerSync,
  waitForPendingCount,
  waitForSyncIdle,
  waitForSyncOnline
} from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'
import { startSyncProxy, type SyncProxy } from '../../harness/sync-proxy'
import { createTask, createTaskProject, taskTitle, updateTaskTitle } from '../../harness/tasks'
import { invoke } from '../../harness/vault-commands'

const SYNC_TIMEOUT = 60_000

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

async function triggerSyncOrThrow(page: Page): Promise<void> {
  const result = await triggerSync(page)
  if (!result.success) throw new Error(result.error || `Sync trigger failed: ${result.reason}`)
}

const isPullTransport = (method: string, pathname: string): boolean =>
  (method === 'GET' && pathname === '/sync/changes') ||
  (method === 'POST' && pathname === '/sync/pull')

test.describe('Sync socket items (#2300)', () => {
  test('a peer edit applies from the socket frame with no HTTP pull delivering it', async ({
    page,
    pageB,
    syncProxy,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(240_000)
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    const deviceB = (await invoke<{ deviceId: string | null }>(pageB, 'account_get_info')).deviceId
    if (!deviceB) throw new Error('B has no device id')
    const recordsB = (): SyncProxy['records'] =>
      syncProxy.records.filter((entry) => entry.deviceId === deviceB)

    const projectId = await createTaskProject(page, `Socket items ${Date.now()}`)
    const taskId = await createTask(page, projectId, 'Before edit')
    await expect
      .poll(
        async () => {
          await triggerSyncOrThrow(page)
          await triggerSyncOrThrow(pageB)
          return taskTitle(pageB, taskId)
        },
        { timeout: SYNC_TIMEOUT, intervals: [500, 2_000] }
      )
      .toBe('Before edit')

    await triggerSyncOrThrow(pageB)
    await waitForSyncIdle(pageB, SYNC_TIMEOUT)
    expect(recordsB().filter((entry) => entry.path.startsWith('/sync/ws')).length).toBeGreaterThan(
      0
    )

    // From here no HTTP pull of B's can deliver anything.
    syncProxy.injectFault({
      match: isPullTransport,
      deviceId: deviceB,
      afterBytes: 0,
      maxHits: 1_000
    })
    const mark = recordsB().length
    await updateTaskTitle(page, taskId, 'Edited on A')
    await waitForPendingCount(page, 0, SYNC_TIMEOUT)

    await expect
      .poll(() => taskTitle(pageB, taskId), { timeout: SYNC_TIMEOUT, intervals: [250, 1_000] })
      .toBe('Edited on A')

    const sinceEdit = recordsB().slice(mark)
    const pullAttempts = sinceEdit.filter((entry) => isPullTransport(entry.method, entry.path))
    // Status 0 is a request still waiting on its (to be severed) response.
    const deliveredPulls = pullAttempts.filter((entry) => entry.status !== 0 && !entry.severed)
    console.log(
      `[socket-items] B after A's edit: pull attempts=${pullAttempts.length} ` +
        `delivered=${deliveredPulls.length}`
    )

    // The wake pull still ran (it always does); none of its responses arrived.
    expect(pullAttempts.length).toBeGreaterThan(0)
    expect(deliveredPulls).toHaveLength(0)
    syncProxy.clearFaults()
  })
})
