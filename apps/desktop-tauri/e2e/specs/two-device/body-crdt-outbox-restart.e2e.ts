// Port of apps/desktop/tests/e2e/body-crdt-outbox-restart.e2e.ts (#2298). Electron's
// `restartSyncRuntimeForTests` is `e2e_restart_sync_runtime` (HOOKS.md): it closes the vault and
// opens it again as a launch does, so nothing in memory survives.
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { invokeTest } from '../../harness/invoke-test'
import {
  goOffline,
  goOnline,
  readCrdtPendingCount,
  syncBothAndWait,
  waitForCrdtQueueIdle,
  waitForSyncOffline,
  waitForSyncOnline
} from '../../harness/network-control'
import {
  appendToNoteBody,
  createNoteWithBody,
  expectNoteBody,
  getCrdtDocBodyByTitle,
  getNoteFileBodyByTitle,
  openNoteByTitle
} from '../../harness/note-sync-helpers'

// #2298: CRDT body updates ride sync_queue as note_body rows. Two quick edits
// queued before a flush must both reach the peer, including across a sync
// runtime restart that happens before the flush.
test.describe('Body CRDT durable outbox', () => {
  test('two quick edits queued before a restart both reach the other device', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `Outbox Restart ${Date.now()}`
    const initialBody = 'shared note from A'
    const firstEdit = 'first quick edit'
    const secondEdit = 'second quick edit'
    const expectedBody = `${initialBody}\n\n${firstEdit}\n\n${secondEdit}`

    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    await createNoteWithBody(page, title, initialBody)
    await syncBothAndWait(page, pageB)
    await openNoteByTitle(pageB, title)
    await expectNoteBody(pageB, initialBody)

    // Offline pauses the outbox, so both edits stay queued and unflushed.
    await goOffline(app)
    await waitForSyncOffline(page)
    await openNoteByTitle(page, title)
    await appendToNoteBody(page, firstEdit)
    await appendToNoteBody(page, secondEdit)
    await expectNoteBody(page, expectedBody)
    await expect.poll(() => readCrdtPendingCount(app)).toBeGreaterThan(0)

    // The restart discards everything in memory; the rows are all that is left.
    await invokeTest(app, 'e2e_restart_sync_runtime')
    // Electron's restarted runtime read the network afresh. Here reachability outlives the vault
    // session, so A goes online after the restart; online before it would flush the rows first.
    await goOnline(app)
    await waitForSyncOnline(page)
    await waitForCrdtQueueIdle(app)

    await syncBothAndWait(page, pageB)
    await expect.poll(() => getCrdtDocBodyByTitle(pageB, appB, title)).toBe(expectedBody)
    await expect.poll(() => getNoteFileBodyByTitle(pageB, title)).toBe(expectedBody)
  })
})
