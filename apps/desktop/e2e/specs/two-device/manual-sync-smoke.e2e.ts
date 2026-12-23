// Port of apps/desktop/tests/e2e/manual-sync-smoke.e2e.ts. Electron's pageA is `page` here.
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { syncAndWait, waitForSyncOnline } from '../../harness/network-control'
import {
  createNoteWithBody,
  expectNoteBody,
  openNoteByTitle
} from '../../harness/note-sync-helpers'

test.describe('Manual sync smoke', () => {
  test('A creates online, both trigger sync, B reaches idle and opens the note', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `H5 Sync Smoke ${Date.now()}`
    const body = 'manual sync line 1\n\nmanual sync line 2'

    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])

    await createNoteWithBody(page, title, body)

    // Run the sender sync before the receiver pull to avoid the manual-sync race
    // where B can go idle before A's new note record has been pushed.
    const statusA = await syncAndWait(page)
    const statusB = await syncAndWait(pageB)

    expect(statusA.pendingCount).toBe(0)
    expect(statusB.pendingCount).toBe(0)

    await openNoteByTitle(pageB, title)
    await expectNoteBody(pageB, body)
  })
})
