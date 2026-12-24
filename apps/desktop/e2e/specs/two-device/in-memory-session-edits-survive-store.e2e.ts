import { expect, signInDevice, test } from '../../fixtures/sync-auth-fixtures'
import {
  goOffline,
  readCrdtPendingCount,
  syncAndWait,
  syncBothAndWait,
  waitForCrdtQueueIdle,
  waitForSyncOffline,
  waitForSyncOnline
} from '../../harness/network-control'
import {
  createNoteWithBody,
  getNoteFileBodyById,
  openNoteByHandle
} from '../../harness/note-sync-helpers'
import { appendAtEnd, expectRestoredNote } from '../../harness/restored-note'
import { restart } from '../../harness/tauri-lifecycle'

for (const state of ['already synced', 'queued offline']) {
  test(`restored edits survive process restart exactly once when ${state}`, async ({
    app,
    page,
    testVaultPath,
    appB,
    pageB,
    vaultPathB,
    syncBootstrap
  }) => {
    test.setTimeout(300_000)
    const author = { app, page, testVaultPath }
    const peer = { app: appB, page: pageB, testVaultPath: vaultPathB }
    await signInDevice(app, page, syncBootstrap.deviceA)
    await waitForSyncOnline(page)
    const initial = 'Shared before restart.'
    const note = await createNoteWithBody(page, `Edit restart ${Date.now()}`, initial)
    await waitForCrdtQueueIdle(app)
    await syncAndWait(page)
    await restart(app)
    await expectRestoredNote(author, note, initial)
    await waitForSyncOnline(page)
    await waitForCrdtQueueIdle(app)

    if (state === 'queued offline') {
      await goOffline(app)
      await waitForSyncOffline(page)
    }
    const edit = ' Added in the restored tab.'
    const final = initial + edit
    await appendAtEnd(page, edit)
    await expect.poll(() => getNoteFileBodyById(page, note.id)).toBe(final)
    if (state === 'queued offline') {
      await expect.poll(() => readCrdtPendingCount(app)).toBeGreaterThan(0)
    } else {
      await waitForCrdtQueueIdle(app)
      await syncAndWait(page)
    }

    // B has no cached body. With A gone, only the server can supply this version.
    await restart(app, async () => {
      await signInDevice(appB, pageB, syncBootstrap.deviceB)
      await waitForSyncOnline(pageB)
      await syncAndWait(pageB, 60_000)
      const before = state === 'queued offline' ? initial : final
      await expect.poll(() => getNoteFileBodyById(pageB, note.id), { timeout: 60_000 }).toBe(before)
      await openNoteByHandle(pageB, note)
      await expectRestoredNote(peer, note, before)
    })
    await expectRestoredNote(author, note, final)
    await waitForSyncOnline(page)
    await waitForCrdtQueueIdle(app, 60_000)
    await syncBothAndWait(page, pageB, 60_000)
    await expectRestoredNote(peer, note, final)
    await expectRestoredNote(author, note, final)
  })
}
