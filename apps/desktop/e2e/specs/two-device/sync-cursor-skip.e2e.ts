// Port of apps/desktop/tests/e2e/sync-cursor-skip.e2e.ts (#2283): A pushes while B's range is
// still unpulled on A, and A must still get every B task. Electron dropped A's socket with
// `disconnectSyncSocketForTests` so no `changes_available` wake pulled B's rows before A pushed.
// Here both instances go through the recording proxy without `forwardWebSocket`, which destroys
// every `/sync/ws` upgrade (`harness/sync-proxy.ts`), so neither device ever holds a socket: the
// same case with no hook. Electron's `lastCursor` is the `record` row of the vault's
// `sync_cursors` (`memry-core/src/sync/store.rs` `RECORD_CURSOR_SCOPE`).
import { expect, test } from '../../fixtures/sync-proxy-fixtures'
import { invokeTest } from '../../harness/invoke-test'
import { triggerSync, waitForSyncOnline } from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { createTask, createTaskProject } from '../../harness/tasks'
import { invoke } from '../../harness/vault-commands'

const SYNC_TIMEOUT = 60_000
const PEER_TASKS = 6

async function recordCursor(app: TauriApp): Promise<string | null> {
  const rows = await invokeTest<{ cursor: string | null }[]>(app, 'e2e_debug_query', {
    sql: "SELECT cursor FROM sync_cursors WHERE scope = 'record'"
  })
  return rows[0]?.cursor ?? null
}

// `sync_get_status`'s `pendingCount` is the outbox depth the last pass saw, so it can read 0
// before the pass that pushes a new row starts; the queue size reads the outbox itself.
async function waitForQueueEmpty(page: Page): Promise<void> {
  await expect
    .poll(async () => (await invoke<{ pending: number }>(page, 'sync_get_queue_size')).pending, {
      timeout: SYNC_TIMEOUT,
      intervals: [250, 1_000]
    })
    .toBe(0)
}

async function presentTaskIds(page: Page, ids: string[]): Promise<string[]> {
  const found = await Promise.all(
    ids.map(async (id) => ((await invoke<unknown>(page, 'tasks_get', { id })) ? id : null))
  )
  return found.filter((id): id is string => id !== null)
}

async function triggerSyncOrThrow(page: Page): Promise<void> {
  const result = await triggerSync(page)
  if (!result.success) throw new Error(result.error || `Sync trigger failed: ${result.reason}`)
}

test.describe('Sync cursor skip (#2283)', () => {
  test('a peer range unpulled when this device pushes still reaches it', async ({
    app,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(240_000)
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])

    const projectId = await createTaskProject(page, `Cursor skip ${Date.now()}`)
    await expect
      .poll(
        async () => {
          await triggerSyncOrThrow(page)
          await triggerSyncOrThrow(pageB)
          return invoke<unknown>(pageB, 'tasks_project_get', { id: projectId })
        },
        { timeout: SYNC_TIMEOUT, intervals: [500, 2_000] }
      )
      .toBeTruthy()

    const cursorBefore = await recordCursor(app)

    const peerIds: string[] = []
    for (let i = 0; i < PEER_TASKS; i++) {
      peerIds.push(await createTask(pageB, projectId, `From B ${i}`))
    }
    await waitForQueueEmpty(pageB)

    const ownId = await createTask(page, projectId, 'From A')
    await waitForQueueEmpty(page)
    const cursorAfterPush = await recordCursor(app)

    await triggerSyncOrThrow(page)
    const cursorAfterPull = await recordCursor(app)
    const onA = await presentTaskIds(page, [...peerIds, ownId])
    const onB = await presentTaskIds(pageB, [...peerIds, ownId])

    console.log(
      `[cursor-skip] A record cursor before=${cursorBefore} afterOwnPush=${cursorAfterPush} ` +
        `afterPull=${cursorAfterPull}; tasks on A=${onA.length}/${PEER_TASKS + 1} ` +
        `on B=${onB.length}/${PEER_TASKS + 1}`
    )

    expect(onA.toSorted()).toEqual([...peerIds, ownId].toSorted())
  })
})
