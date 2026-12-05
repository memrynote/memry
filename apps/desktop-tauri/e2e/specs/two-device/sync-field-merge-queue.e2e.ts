// Port of apps/desktop/tests/e2e/sync-field-merge-queue.e2e.ts, case for case, over the
// `tasks_*` and `notes_*` commands. Electron opened Settings > Account through
// `window.api.quickCapture`, which this port lacks, so the spec clicks Settings and Account as
// billing-entitlement.e2e.ts does. Electron's notes writes answer `{ success }`; these commands
// reject on failure, so a resolved call is the success the Electron spec asserted. The harness
// `expect` has no `expect.any`, so the server tombstone check reads `deleted_at` as a number flag.
import type { Page } from '../../harness/pw-compat/page'
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import {
  goOffline,
  goOnline,
  readSyncStatus,
  triggerSync,
  waitForPendingCount,
  waitForSyncOffline,
  waitForSyncOnline
} from '../../harness/network-control'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import { invoke } from '../../harness/vault-commands'

const SYNC_TIMEOUT = 60_000
const CONVERGENCE_TIMEOUT = 120_000
const POLL = { timeout: CONVERGENCE_TIMEOUT, intervals: [500, 2_000, 5_000] }

interface ProjectView {
  id: string
  name: string
  description: string | null
  color: string
  icon: string | null
}

interface Mutation {
  success: boolean
  error?: string | null
  project?: { id: string } | null
  task?: { id: string } | null
}

interface ProjectFields {
  name?: string
  description?: string
  color?: string
  icon?: string
}

function getProjectById(page: Page, id: string): Promise<ProjectView | null> {
  return invoke<ProjectView | null>(page, 'tasks_project_get', { id })
}

function getNoteById(page: Page, id: string): Promise<{ id: string; title: string } | null> {
  return invoke<{ id: string; title: string } | null>(page, 'notes_get', { id })
}

async function updateProject(page: Page, id: string, fields: ProjectFields): Promise<void> {
  const result = await invoke<Mutation>(page, 'tasks_project_update', { input: { id, ...fields } })
  if (!result.success) throw new Error(result.error ?? 'project update failed')
}

/** The server's row for the note, with `deleted_at` reduced to whether it holds a number. */
async function readServerNoteTombstone(
  syncBootstrap: SharedSyncBootstrap,
  noteId: string
): Promise<{ operation: string; deletedAtIsNumber: boolean } | null> {
  const db = await syncBootstrap.server.getD1()
  const row = await db
    .prepare(
      `SELECT operation, deleted_at
       FROM sync_items
       WHERE item_type = 'note' AND item_id = ?`
    )
    .bind(noteId)
    .first<{ operation: string; deleted_at: number | null }>()
  return row && { operation: row.operation, deletedAtIsNumber: typeof row.deleted_at === 'number' }
}

async function triggerSyncOrThrow(page: Page): Promise<void> {
  const result = await triggerSync(page)
  if (!result.success) {
    throw new Error(result.error || `Sync trigger refused: ${result.reason ?? 'unknown'}`)
  }
}

async function triggerSyncRound(pageA: Page, pageB: Page): Promise<void> {
  await triggerSyncOrThrow(pageA)
  await triggerSyncOrThrow(pageB)
  await triggerSyncOrThrow(pageA)
}

async function expectProjectOnBothDevices(
  pageA: Page,
  pageB: Page,
  id: string,
  expected: Record<string, unknown>
): Promise<void> {
  await expect
    .poll(async () => {
      await triggerSyncRound(pageA, pageB)
      return {
        pageA: await getProjectById(pageA, id),
        pageB: await getProjectById(pageB, id)
      }
    }, POLL)
    .toMatchObject({ pageA: expected, pageB: expected })
}

async function expectProjectDescriptionConverges(
  pageA: Page,
  pageB: Page,
  id: string,
  acceptedDescriptions: string[]
): Promise<void> {
  await expect
    .poll(async () => {
      await triggerSyncRound(pageA, pageB)
      const pageADescription = (await getProjectById(pageA, id))?.description ?? null
      const pageBDescription = (await getProjectById(pageB, id))?.description ?? null
      return {
        pageADescription,
        pageBDescription,
        converged: pageADescription === pageBDescription,
        accepted: acceptedDescriptions.includes(pageADescription ?? '')
      }
    }, POLL)
    .toMatchObject({ converged: true, accepted: true })
}

/** Settings > Account, where the sync status line reads "Offline" while the device is offline. */
async function openAccountSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await expect(page.getByTestId('settings-view')).toBeVisible()
}

test.describe('Sync field merge and queue retry E2E', () => {
  // TODO(#3517): OWNER-OFFLINE-PENDING-COUNT unskips this when the offline pending count is fixed.
  test.skip('merges offline project fields and flushes queued task work after reconnect', async ({
    app,
    appB,
    page: pageA,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(240_000)
    await Promise.all([waitForSyncOnline(pageA), waitForSyncOnline(pageB)])

    const created = await invoke<Mutation>(pageA, 'tasks_project_create', {
      input: {
        name: `Merge Project ${Date.now()}`,
        description: 'Initial project description',
        color: '#3b82f6',
        icon: 'FolderKanban',
        statuses: [
          { name: 'Backlog', color: '#6b7280', type: 'todo', order: 0 },
          { name: 'Done', color: '#10b981', type: 'done', order: 1 }
        ]
      }
    })
    if (!created.success || !created.project) {
      throw new Error(created.error ?? 'project create failed')
    }
    const projectId = created.project.id

    await expectProjectOnBothDevices(pageA, pageB, projectId, {
      description: 'Initial project description'
    })

    await goOffline(app, appB)
    await Promise.all([waitForSyncOffline(pageA), waitForSyncOffline(pageB)])
    await openAccountSettings(pageA)
    await expect(pageA.getByText(/^Offline/).first()).toBeVisible()

    await updateProject(pageA, projectId, {
      name: 'Project name from A',
      description: 'Project description from A'
    })
    await updateProject(pageB, projectId, { color: '#f97316', icon: 'Rocket' })

    await expect.poll(async () => (await readSyncStatus(pageA)).pendingCount > 0).toBe(true)
    await expect.poll(async () => (await readSyncStatus(pageB)).pendingCount > 0).toBe(true)

    await goOnline(app, appB)
    // Reconnecting aborts a sync already running and only then clears the offline
    // status, so a Sync Now before that point is cancelled by the reconnect.
    await Promise.all([waitForSyncOnline(pageA), waitForSyncOnline(pageB)])

    await expectProjectOnBothDevices(pageA, pageB, projectId, {
      name: 'Project name from A',
      description: 'Project description from A',
      color: '#f97316',
      icon: 'Rocket'
    })

    await waitForPendingCount(pageA, 0, SYNC_TIMEOUT)
    await waitForPendingCount(pageB, 0, SYNC_TIMEOUT)

    await goOffline(app, appB)
    await Promise.all([waitForSyncOffline(pageA), waitForSyncOffline(pageB)])

    await updateProject(pageA, projectId, { description: 'Same field from A' })
    await updateProject(pageB, projectId, { description: 'Same field from B' })

    await expect.poll(async () => (await readSyncStatus(pageA)).pendingCount > 0).toBe(true)
    await expect.poll(async () => (await readSyncStatus(pageB)).pendingCount > 0).toBe(true)

    await goOnline(app, appB)
    // Reconnecting aborts a sync already running and only then clears the offline
    // status, so a Sync Now before that point is cancelled by the reconnect.
    await Promise.all([waitForSyncOnline(pageA), waitForSyncOnline(pageB)])

    await expectProjectDescriptionConverges(pageA, pageB, projectId, [
      'Same field from A',
      'Same field from B'
    ])

    await waitForPendingCount(pageA, 0, SYNC_TIMEOUT)
    await waitForPendingCount(pageB, 0, SYNC_TIMEOUT)

    await goOffline(app)
    await waitForSyncOffline(pageA)

    const queuedTitle = `Queued retry task ${Date.now()}`
    const queued = await invoke<Mutation>(pageA, 'tasks_create', {
      input: { projectId, title: queuedTitle, description: 'created while offline' }
    })
    if (!queued.success || !queued.task) {
      throw new Error(queued.error ?? 'queued task create failed')
    }

    await expect.poll(async () => (await readSyncStatus(pageA)).pendingCount > 0).toBe(true)

    await goOnline(app)
    // Reconnecting aborts a sync already running and only then clears the offline
    // status, so a Sync Now before that point is cancelled by the reconnect.
    await waitForSyncOnline(pageA)

    await expect
      .poll(async () => {
        await triggerSyncRound(pageA, pageB)
        const result = await invoke<{ tasks: { title: string }[] }>(pageB, 'tasks_list', {
          input: {
            projectId,
            includeCompleted: true,
            includeArchived: true,
            search: queuedTitle,
            limit: 20
          }
        })
        return result.tasks.map((task) => task.title)
      }, POLL)
      .toContain(queuedTitle)

    await waitForPendingCount(pageA, 0, SYNC_TIMEOUT)
  })

  // TODO(#3517): OWNER-OFFLINE-PENDING-COUNT unskips this when the offline pending count is fixed.
  test.skip('tombstones a deleted note and keeps the tombstone over an offline device update', async ({
    appB,
    page: pageA,
    pageB,
    syncBootstrap,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(240_000)
    await Promise.all([waitForSyncOnline(pageA), waitForSyncOnline(pageB)])

    const originalTitle = `Deleted Note ${Date.now()}`
    const staleTitle = `${originalTitle} Stale Rename`
    const note = await invoke<{ id: string; title: string }>(pageA, 'notes_create', {
      input: {
        title: originalTitle,
        content: 'Body that proves this note was created before the tombstone.'
      }
    })
    const seed = { noteId: note.id, title: note.title }

    await expect
      .poll(async () => {
        await triggerSyncRound(pageA, pageB)
        return getNoteById(pageB, seed.noteId)
      }, POLL)
      .toMatchObject({ title: seed.title })

    await goOffline(appB)
    await waitForSyncOffline(pageB)

    await invoke(pageA, 'notes_delete', { id: seed.noteId, permanent: null })
    await triggerSyncOrThrow(pageA)

    await expect
      .poll(async () => {
        await triggerSyncOrThrow(pageA)
        return readServerNoteTombstone(syncBootstrap, seed.noteId)
      }, POLL)
      .toMatchObject({ operation: 'delete', deletedAtIsNumber: true })

    await invoke(pageB, 'notes_rename', { id: seed.noteId, newTitle: staleTitle })
    await expect.poll(async () => (await readSyncStatus(pageB)).pendingCount > 0).toBe(true)

    await goOnline(appB)
    // Reconnecting aborts a sync already running and only then clears the offline
    // status, so a Sync Now before that point is cancelled by the reconnect.
    await waitForSyncOnline(pageB)
    await expect
      .poll(async () => {
        await triggerSyncOrThrow(pageB)
        return readServerNoteTombstone(syncBootstrap, seed.noteId)
      }, POLL)
      .toMatchObject({ operation: 'delete', deletedAtIsNumber: true })

    // Delete wins: a writer that never saw the tombstone cannot resurrect the id
    // (`shouldRejectResurrection`, apps/sync-server/src/services/sync.ts), so the
    // deleting device stays deleted and the stale rename never comes back.
    //
    // Device B must converge too (#2198): its push is refused forever with
    // SYNC_DELETE_WINS, so a client that kept the locally-renamed note would
    // hold a ghost copy of an item deleted everywhere else.
    await expect
      .poll(async () => {
        await triggerSyncRound(pageA, pageB)
        return (await getNoteById(pageA, seed.noteId))?.id ?? null
      }, POLL)
      .toBeNull()

    await expect
      .poll(async () => {
        await triggerSyncRound(pageA, pageB)
        return (await getNoteById(pageB, seed.noteId))?.id ?? null
      }, POLL)
      .toBeNull()
  })
})
