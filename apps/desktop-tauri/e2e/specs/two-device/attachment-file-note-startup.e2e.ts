// Port of apps/desktop/tests/e2e/attachment-file-note-startup.e2e.ts (#2965): a file note indexed
// at startup, across two devices. The image is in device A's vault before A launches, so the
// watcher never sees it add. The backfill queues it under the file note's own id, and device B
// gets it at `sources/photo.png`. Electron's `note_metadata` reads are `data.db` reads
// (`harness/attachment-sync.ts`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, signInDevice, test as base } from '../../fixtures/sync-auth-fixtures'
import { POLL_INTERVALS, notesAtPath, syncNow, uniquePng } from '../../harness/attachment-sync'
import { goOffline, goOnline } from '../../harness/network-control'

const png = uniquePng()

// `app` depends on `testVaultPath`, so the file is on disk before A launches.
const test = base.extend<{ testVaultPath: string }>({
  testVaultPath: async ({ testVaultPath }, use) => {
    mkdirSync(join(testVaultPath, 'sources'), { recursive: true })
    writeFileSync(join(testVaultPath, 'sources', 'photo.png'), png)
    await use(testVaultPath)
  }
})

test.describe('File note indexed at startup', () => {
  // TODO(#3517): OWNER-BINARY-FILE-NOTES unskips this when file notes indexed at startup sync.
  test.skip('uploads its own bytes and lands on a second device', async ({
    app,
    appB,
    page,
    pageB,
    vaultPathB,
    syncBootstrap
  }) => {
    test.setTimeout(420_000)

    await signInDevice(app, page, syncBootstrap.deviceA)
    // A indexes the image at startup.
    await expect
      .poll(async () => (await notesAtPath(app, 'sources/photo.png')).length, {
        timeout: 60_000,
        intervals: POLL_INTERVALS
      })
      .toBe(1)
    // A reconnect runs the upload re-drive now instead of at its five-minute tick.
    await goOffline(app)
    await goOnline(app)
    // The file note uploads under its own id.
    await expect
      .poll(
        async () => {
          await syncNow(page)
          const rows = await notesAtPath(app, 'sources/photo.png')
          return rows[0]?.attachmentId ?? null
        },
        { timeout: 180_000, intervals: POLL_INTERVALS }
      )
      .not.toBeNull()

    await signInDevice(appB, pageB, syncBootstrap.deviceB)
    const onB = join(vaultPathB, 'sources', 'photo.png')
    // The file note lands on B at its own path.
    await expect
      .poll(
        async () => {
          await syncNow(page)
          await syncNow(pageB)
          return existsSync(onB)
        },
        { timeout: 180_000, intervals: POLL_INTERVALS }
      )
      .toBe(true)
    await expect
      .poll(() => readFileSync(onB).equals(png), { timeout: 30_000, intervals: POLL_INTERVALS })
      .toBe(true)
  })
})
