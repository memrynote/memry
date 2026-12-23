// Port of apps/desktop/tests/e2e/body-crdt-debt-restart.e2e.ts (#2297 part b). Electron's
// `electronAppA`/`pageA` are `app`/`page` here. Hook mapping (HOOKS.md "Body debts"):
// `rateLimitCrdtBodyPullsForTests` is the proxy fault `crdtBodyPullRateLimit(deviceIdB)`,
// `getCrdtBodyDebtsForTests` is `e2e_crdt_body_debts`, `getSyncStateValueForTests` reads `meta`
// through `e2e_debug_query`, and `restartSyncRuntimeForTests` is `e2e_restart_sync_runtime`.
//
// Electron's rate limit lasted until the restart, so its restarted engine paid the debt at once.
// Here the fault stays on across the restart: the debt must outlive the restart while the pulls
// are still refused, and is paid once the fault clears. Core keeps no `reason`, `generation` or
// `lastFailedAt`, so the spec asserts on the note id and `failures` (a 429 counts none).
import { expect, test } from '../../fixtures/sync-proxy-fixtures'
import { invokeTest } from '../../harness/invoke-test'
import { navigateTo } from '../../harness/app-helpers'
import {
  goOffline,
  goOnline,
  syncAndWait,
  syncBothAndWait,
  waitForCrdtQueueIdle,
  waitForPendingCount,
  waitForSyncIdle,
  waitForSyncOffline,
  waitForSyncOnline
} from '../../harness/network-control'
import {
  appendToNoteBody,
  createNoteWithBody,
  expectNoteBody,
  getNoteFileBodyById,
  normalizeBodyText,
  openNoteByHandle,
  waitForNoteById
} from '../../harness/note-sync-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { crdtBodyPullRateLimit } from '../../harness/sync-proxy'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

const TIMEOUT = 60_000

interface DebtRow {
  noteId: string
  failures: number
  waitPasses: number
}

async function debts(app: TauriApp): Promise<DebtRow[]> {
  return invokeTest<DebtRow[]>(app, 'e2e_crdt_body_debts')
}

async function metaValue(app: TauriApp, key: string): Promise<string | null> {
  const rows = await invokeTest<{ value: string }[]>(app, 'e2e_debug_query', {
    sql: `SELECT value FROM meta WHERE key = '${key}'`
  })
  return rows[0]?.value ?? null
}

async function deviceId(page: Page): Promise<string> {
  const id = (await invoke<{ deviceId: string | null }>(page, 'account_get_info')).deviceId
  if (!id) throw new Error('device has no id')
  return id
}

test.describe('Body CRDT durable debts (#2297)', () => {
  test('a record debt the CRDT batch never paid is paid after the runtime restarts', async ({
    app,
    appB,
    page,
    pageB,
    syncProxy,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(300_000)
    const title = `Debt Restart ${Date.now()}`
    const renamed = `${title} renamed`
    const initialBody = 'note body from A'
    const edit = 'edit B owes after the record page'
    const expectedBody = normalizeBodyText(`${initialBody}\n\n${edit}`)

    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    const note = await createNoteWithBody(page, title, initialBody)
    await waitForCrdtQueueIdle(app)
    await syncBothAndWait(page, pageB)
    await expect
      .poll(() => getNoteFileBodyById(pageB, note.id), { timeout: TIMEOUT })
      .toBe(normalizeBodyText(initialBody))

    // The one-time legacy pull must be done on B, or B's next pass would owe every held body
    // anyway and pay this one without the record's debt.
    await expect
      .poll(
        async () => {
          await syncAndWait(pageB)
          return metaValue(appB, 'sync.note_body_legacy_pull')
        },
        { timeout: TIMEOUT, intervals: [2_000, 5_000] }
      )
      .toBe('done')
    await expect
      .poll(async () => (await debts(appB)).map((row) => row.noteId), { timeout: TIMEOUT })
      .not.toContain(note.id)

    // B never opens the note, so neither an editor nor a cached doc pulls it.
    await navigateTo(pageB, 'journal')
    syncProxy.injectFault(crdtBodyPullRateLimit(await deviceId(pageB)))
    await goOffline(appB)
    await waitForSyncOffline(pageB)

    // A edits the body and renames the note: B's next page carries the record, so the feed
    // leaves that note's bodies to the record's CRDT batch.
    await openNoteByHandle(page, note)
    await appendToNoteBody(page, edit)
    await expectNoteBody(page, `${initialBody}\n\n${edit}`)
    await waitForCrdtQueueIdle(app)
    await invoke(page, 'notes_rename', { id: note.id, newTitle: renamed })
    await waitForPendingCount(page, 0, TIMEOUT)
    // Electron closed the note on A and let its 30 s snapshot window pass while B was offline,
    // so no late broadcast reaches B's engine; the port keeps that wait.
    await navigateTo(page, 'journal')
    await page.waitForTimeout(40_000)
    await waitForCrdtQueueIdle(app)

    await goOnline(appB)
    await waitForSyncOnline(pageB)
    await waitForNoteById(pageB, note.id, renamed)
    await waitForSyncIdle(pageB, TIMEOUT)
    // The page committed and the batch paid nothing: B's file is stale, and the record's debt
    // stands.
    expect(await getNoteFileBodyById(pageB, note.id)).toBe(normalizeBodyText(initialBody))
    const debtRow = async (): Promise<DebtRow | undefined> =>
      (await debts(appB)).find((row) => row.noteId === note.id)
    expect(await debtRow()).toMatchObject({ noteId: note.id })
    expect(await debts(appB)).toHaveLength(1)
    // A later rate-limited batch retries the row and counts no failure: a 429 is not evidence.
    // B owes only this note, so new fault hits are its retries (Electron polled for a new debt
    // generation, `body-crdt-debt-restart.e2e.ts:149-158`).
    const retriesBefore = syncProxy.faultHits()
    await expect
      .poll(
        async () => {
          await syncAndWait(pageB, TIMEOUT)
          return syncProxy.faultHits()
        },
        { timeout: TIMEOUT, intervals: [2_000, 5_000] }
      )
      .toBeGreaterThan(retriesBefore)
    expect(await debtRow()).toMatchObject({ noteId: note.id, failures: 0 })

    // The restart drops everything in memory. The pulls are still refused, so only the durable
    // row can still name the note: the restarted runtime must retry it from that row.
    const restartBefore = syncProxy.faultHits()
    await invokeTest(appB, 'e2e_restart_sync_runtime')
    await expect
      .poll(
        async () => {
          // A new supervisor reports `lastSyncAt` only once its first pass ends.
          const status = await invoke<{ status: string; lastSyncAt?: number }>(
            pageB,
            'sync_get_status'
          )
          return status.status === 'idle' && status.lastSyncAt !== undefined
        },
        { timeout: TIMEOUT }
      )
      .toBe(true)
    await expect
      .poll(
        async () => {
          await syncAndWait(pageB, TIMEOUT)
          return syncProxy.faultHits()
        },
        { timeout: TIMEOUT, intervals: [2_000, 5_000] }
      )
      .toBeGreaterThan(restartBefore)
    expect(await debtRow()).toMatchObject({ noteId: note.id, failures: 0 })
    expect(await getNoteFileBodyById(pageB, note.id)).toBe(normalizeBodyText(initialBody))

    syncProxy.clearFaults()
    await expect
      .poll(
        async () => {
          await syncAndWait(pageB, TIMEOUT)
          return getNoteFileBodyById(pageB, note.id)
        },
        { timeout: TIMEOUT, intervals: [2_000, 5_000] }
      )
      .toBe(expectedBody)
    await expect.poll(() => debts(appB), { timeout: TIMEOUT }).toEqual([])
  })
})
