// Port of apps/desktop/tests/e2e/note-sync-helpers.e2e.ts. Electron's pageA is `page` here, and
// the sync-fixtures `page`/`pageB` fixtures already wait for each instance's vault to open, the
// job Electron's `waitForVaultReady` calls did.
import { test } from '../../fixtures/sync-fixtures'
import {
  createNoteWithBody,
  expectNoteBody,
  openNoteByTitle
} from '../../harness/note-sync-helpers'

test.describe('Note sync helpers smoke', () => {
  test('can create, reopen, and read exact note body on both devices', async ({ page, pageB }) => {
    const now = Date.now()
    const noteA = {
      title: `H4 Device A ${now}`,
      body: 'alpha line 1\n\nalpha line 2'
    }
    const noteB = {
      title: `H4 Device B ${now}`,
      body: 'beta line 1\n\nbeta line 2'
    }

    await createNoteWithBody(page, noteA.title, noteA.body)
    await createNoteWithBody(pageB, noteB.title, noteB.body)

    await openNoteByTitle(page, noteA.title)
    await openNoteByTitle(pageB, noteB.title)

    await expectNoteBody(page, noteA.body)
    await expectNoteBody(pageB, noteB.body)
  })
})
