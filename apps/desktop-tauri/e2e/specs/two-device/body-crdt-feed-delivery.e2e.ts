// Port of apps/desktop/tests/e2e/body-crdt-feed-delivery.e2e.ts (#2297 P3.3 part a). Electron's
// `electronAppA`/`pageA` are `app`/`page` here; `pullSyncForTests` is `e2e_pull_sync`.
//
// Electron's `disableCrdtBodyPullsForTests` switched off B's other body paths in its engine (the
// `crdt_updated` pull, the pull after a record page, the reconnect pulls and the vault sweeps).
// Every one of them reads a CRDT body route, so here the proxy refuses them instead:
// `crdtBodyPullRateLimit(deviceIdB)` answers 429 to every CRDT body read of B (HOOKS.md "Body
// debts"), and no hook in the sync engine is needed. `e2e_pull_sync` runs a whole pass (Tauri has
// no pull-only pass); with those reads refused, the `noteBodies` array of GET /sync/changes is
// still the only carrier left for A's edits.
import { expect, test } from '../../fixtures/sync-proxy-fixtures'
import { navigateTo } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import {
  syncAndWait,
  syncBothAndWait,
  waitForCrdtQueueIdle,
  waitForPendingCount,
  waitForSyncOnline
} from '../../harness/network-control'
import {
  appendToNoteBody,
  createNoteWithBody,
  expectNoteBody,
  getCrdtDocBodyById,
  getNoteFileBodyById,
  normalizeBodyText,
  openNoteByTitle
} from '../../harness/note-sync-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { crdtBodyPullRateLimit } from '../../harness/sync-proxy'
import { invoke } from '../../harness/vault-commands'

const FEED_TIMEOUT = 60_000

function todayLocalIso(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`
}

async function journalEntry(
  page: Page,
  date: string
): Promise<{ id: string; content: string } | null> {
  return invoke<{ id: string; content: string } | null>(page, 'journal_get_entry', { date })
}

async function typeIntoJournal(page: Page, text: string): Promise<void> {
  await navigateTo(page, 'journal')
  await appendToNoteBody(page, text)
}

async function deviceId(page: Page): Promise<string> {
  const id = (await invoke<{ deviceId: string | null }>(page, 'account_get_info')).deviceId
  if (!id) throw new Error('device has no id')
  return id
}

test.describe('Body CRDT delivery through the change feed (#2297)', () => {
  test('a note body edit and a journal body edit reach B with its CRDT pulls switched off', async ({
    app,
    appB,
    page,
    pageB,
    syncProxy,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(300_000)
    const title = `Feed Delivery ${Date.now()}`
    const initialBody = 'note body from A'
    const noteEdit = 'note edit through the feed'
    const expectedNoteBody = `${initialBody}\n\n${noteEdit}`
    const date = todayLocalIso()
    const journalLine = `journal line from A ${Date.now()}`
    const journalEdit = 'journal edit through the feed'

    // Seed both devices with every body path on.
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    const note = await createNoteWithBody(page, title, initialBody)
    await typeIntoJournal(page, journalLine)
    await expect
      .poll(async () => (await journalEntry(page, date))?.content ?? '')
      .toContain(journalLine)
    const journalId = (await journalEntry(page, date))!.id
    // TODO(#7126): drop this Sync Now nudge. The day's first line queues its rows with no push
    // request, so they would wait for the ~30 s tick (Electron pushes each enqueued row after
    // 300 ms, `runtime.ts:899`). Sync Now sends them.
    await syncAndWait(page)
    await waitForCrdtQueueIdle(app)
    await syncBothAndWait(page, pageB)
    await openNoteByTitle(pageB, title)
    await expectNoteBody(pageB, initialBody)
    await expect
      .poll(async () => (await journalEntry(pageB, date))?.content ?? '', {
        timeout: FEED_TIMEOUT
      })
      .toContain(journalLine)
    expect((await journalEntry(pageB, date))!.id).toBe(journalId)

    // From here the change feed is B's only body path. B pulled A's note above, so its cursor
    // is past 0 and its pulls declare note_body (07 §7.17.5).
    syncProxy.injectFault(crdtBodyPullRateLimit(await deviceId(pageB)))

    await openNoteByTitle(page, title)
    await appendToNoteBody(page, noteEdit)
    await expectNoteBody(page, expectedNoteBody)
    await typeIntoJournal(page, journalEdit)
    await expect
      .poll(async () => (await journalEntry(page, date))?.content ?? '')
      .toContain(journalEdit)
    await waitForCrdtQueueIdle(app)
    await waitForPendingCount(page, 0, FEED_TIMEOUT)

    await expect
      .poll(
        async () => {
          await invokeTest<boolean>(appB, 'e2e_pull_sync')
          return getCrdtDocBodyById(appB, note.id)
        },
        { timeout: FEED_TIMEOUT, intervals: [1_000, 2_000] }
      )
      .toBe(normalizeBodyText(expectedNoteBody))
    await expect
      .poll(() => getNoteFileBodyById(pageB, note.id), { timeout: FEED_TIMEOUT })
      .toBe(normalizeBodyText(expectedNoteBody))
    await expectNoteBody(pageB, expectedNoteBody)

    await expect
      .poll(
        async () => {
          await invokeTest<boolean>(appB, 'e2e_pull_sync')
          return (await journalEntry(pageB, date))?.content ?? ''
        },
        { timeout: FEED_TIMEOUT, intervals: [1_000, 2_000] }
      )
      .toContain(journalEdit)
  })
})
