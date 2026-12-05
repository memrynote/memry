// Port of apps/desktop/tests/e2e/attachment-file-note-embed.e2e.ts (#2812): an embedded vault file
// that is a file note of its own, across two devices. Device A has `sources/photo.png`, indexed
// as a file note, and a note that embeds it. The bytes reach the server once, with the file note,
// and device B ends with one copy at `sources/photo.png`. Electron's `window.api` calls are the
// commands its renderer port invokes (`notes_create`, `notes_update`, `sync_trigger`), and its
// `note_metadata` reads are `data.db` reads (`harness/attachment-sync.ts`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, signInDevice, test } from '../../fixtures/sync-auth-fixtures'
import {
  POLL_INTERVALS,
  attachmentReferences,
  notesAtPath,
  pathOfNote,
  readOrNull,
  serverChunks,
  syncNow,
  uniquePng,
  uploadQueue
} from '../../harness/attachment-sync'
import { goOffline, goOnline } from '../../harness/network-control'
import { createNote } from '../../harness/notes'
import { invoke } from '../../harness/vault-commands'

test.describe('Embedded file note', () => {
  // TODO(#3517): OWNER-BINARY-FILE-NOTES unskips this when embedded file notes sync.
  test.skip('uploads once and lands once on a second device', async ({
    app,
    appB,
    page,
    pageB,
    testVaultPath,
    vaultPathB,
    syncBootstrap
  }) => {
    test.setTimeout(420_000)

    const png = uniquePng()
    await signInDevice(app, page, syncBootstrap.deviceA)
    // Added while A runs, so the watcher indexes it and queues its upload.
    mkdirSync(join(testVaultPath, 'sources'), { recursive: true })
    writeFileSync(join(testVaultPath, 'sources', 'photo.png'), png)
    // A indexes the image as a file note.
    await expect
      .poll(async () => (await notesAtPath(app, 'sources/photo.png')).length, {
        timeout: 60_000,
        intervals: POLL_INTERVALS
      })
      .toBe(1)

    // The file note uploads.
    await expect
      .poll(
        async () => {
          await syncNow(page)
          return serverChunks(syncBootstrap)
        },
        { timeout: 120_000, intervals: POLL_INTERVALS }
      )
      .toBeGreaterThan(0)
    const chunksAfterFileNote = await serverChunks(syncBootstrap)

    const created = await createNote(page, { title: 'trip', content: 'body' })
    await invoke(page, 'notes_update', {
      input: { id: created.id, content: '![p](sources/photo.png)\n' }
    })
    const noteId = created.id

    const bodyOnB = async (): Promise<string | null> => {
      await syncNow(page)
      await syncNow(pageB)
      const path = await pathOfNote(appB, noteId)
      return path ? readOrNull(join(vaultPathB, path)) : null
    }
    await signInDevice(appB, pageB, syncBootstrap.deviceB)
    // The embedding note reaches B.
    await expect
      .poll(bodyOnB, { timeout: 120_000, intervals: POLL_INTERVALS })
      .toContain('sources/photo.png')
    // The file note lands on B at its own path.
    await expect
      .poll(() => existsSync(join(vaultPathB, 'sources', 'photo.png')), {
        timeout: 120_000,
        intervals: POLL_INTERVALS
      })
      .toBe(true)

    await goOffline(app)
    await goOnline(app)
    // A's outbox settles.
    await expect
      .poll(() => uploadQueue(app), { timeout: 60_000, intervals: POLL_INTERVALS })
      .toEqual([])
    await syncNow(page)
    await syncNow(pageB)

    // The note holds no copy.
    expect(await attachmentReferences(app, noteId)).toEqual([])
    // The embed uploaded nothing.
    expect(await serverChunks(syncBootstrap)).toBe(chunksAfterFileNote)
    expect(existsSync(join(vaultPathB, 'attachments', noteId, 'photo.png'))).toBe(false)
    expect(readFileSync(join(vaultPathB, 'sources', 'photo.png')).equals(png)).toBe(true)
  })
})
