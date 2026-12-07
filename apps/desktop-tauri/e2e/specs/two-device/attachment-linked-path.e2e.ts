// Port of apps/desktop/tests/e2e/attachment-linked-path.e2e.ts (#2755): attachments a note links
// outside its own folder, across two devices.
//
// Device A embeds two vault files from `sources/`. Device B starts fresh: the first file must land
// at the path the body links, not in the note's attachments folder. B already holds the second
// file at its linked path, the way a vault also kept in iCloud would, so the download stays in the
// note's folder and B's own copy must be tied to the attachment already on the server instead of
// being uploaded a second time. Electron's `window.api` calls are the commands its renderer port
// invokes (`notes_create`, `notes_update`, `sync_trigger`), and its `note_metadata` reads are
// `data.db` reads (`harness/attachment-sync.ts`).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, signInDevice, test } from '../../fixtures/sync-auth-fixtures'
import {
  POLL_INTERVALS,
  attachmentReferences,
  pathOfNote,
  readOrNull,
  recordedFile,
  serverChunks,
  syncNow,
  uploadQueue
} from '../../harness/attachment-sync'
import { goOffline, goOnline, waitForSyncOffline } from '../../harness/network-control'
import { createNote } from '../../harness/notes'
import { invoke } from '../../harness/vault-commands'

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

test.describe('Attachments linked outside the note folder', () => {
  test('land at the linked path on a fresh device and are not uploaded twice', async ({
    app,
    appB,
    page,
    pageB,
    testVaultPath,
    vaultPathB,
    syncBootstrap
  }) => {
    test.setTimeout(420_000)

    const linkedBytes = `linked ${Date.now()} ${'a'.repeat(64)}`
    const sharedBytes = `shared ${Date.now()} ${'b'.repeat(64)}`
    mkdirSync(join(testVaultPath, 'sources'), { recursive: true })
    writeFileSync(join(testVaultPath, 'sources', 'linked.txt'), linkedBytes)
    writeFileSync(join(testVaultPath, 'sources', 'shared.txt'), sharedBytes)

    await signInDevice(app, page, syncBootstrap.deviceA)
    const created = await createNote(page, { title: 'linked sources', content: 'body' })
    await invoke(page, 'notes_update', {
      input: { id: created.id, content: '![linked](sources/linked.txt)\n' }
    })
    const noteId = created.id

    await expect
      .poll(() => attachmentReferences(app, noteId), {
        timeout: 60_000,
        intervals: POLL_INTERVALS
      })
      .toHaveLength(1)
    await syncNow(page)

    await signInDevice(appB, pageB, syncBootstrap.deviceB)
    const ownFolderB = join(vaultPathB, 'attachments', noteId)
    // The linked file lands at the path the body links.
    await expect
      .poll(
        async () => {
          await syncNow(pageB)
          return {
            linkedPath: readOrNull(join(vaultPathB, 'sources', 'linked.txt')),
            noteFolder: readOrNull(join(ownFolderB, 'linked.txt'))
          }
        },
        { timeout: 120_000, intervals: POLL_INTERVALS }
      )
      .toEqual({ linkedPath: linkedBytes, noteFolder: null })

    // B must hold the second file before it learns of the attachment. Online, B can pull A's
    // reference and land the download at the still-free linked path before the file below is
    // written, and the note folder then stays empty. Offline, nothing reaches B until it is.
    await goOffline(appB)
    await waitForSyncOffline(pageB)
    await invoke(page, 'notes_update', {
      input: {
        id: noteId,
        content: '![linked](sources/linked.txt)\n\n![shared](sources/shared.txt)\n'
      }
    })
    await expect
      .poll(() => attachmentReferences(app, noteId), {
        timeout: 60_000,
        intervals: POLL_INTERVALS
      })
      .toHaveLength(2)
    const uploadedIds = (await attachmentReferences(app, noteId)).toSorted(compareStrings)
    const chunksAfterA = await serverChunks(syncBootstrap)

    writeFileSync(join(vaultPathB, 'sources', 'shared.txt'), sharedBytes)
    await goOnline(appB)
    // A taken linked path keeps the download in the note folder.
    await expect
      .poll(
        async () => {
          await syncNow(page)
          await syncNow(pageB)
          return readOrNull(join(ownFolderB, 'shared.txt'))
        },
        { timeout: 120_000, intervals: POLL_INTERVALS }
      )
      .toBe(sharedBytes)
    expect(readOrNull(join(vaultPathB, 'sources', 'shared.txt'))).toBe(sharedBytes)

    const bodyOnB = async (): Promise<string | null> => {
      await syncNow(pageB)
      const path = await pathOfNote(appB, noteId)
      return path ? readOrNull(join(vaultPathB, path)) : null
    }
    // The second embed reaches B.
    await expect
      .poll(bodyOnB, { timeout: 120_000, intervals: POLL_INTERVALS })
      .toContain('sources/shared.txt')

    await goOffline(appB)
    await goOnline(appB)
    // B records its own copy.
    await expect
      .poll(() => recordedFile(appB, noteId, 'sources/shared.txt'), {
        timeout: 120_000,
        intervals: POLL_INTERVALS
      })
      .toHaveLength(1)
    // B's outbox settles.
    await expect
      .poll(() => uploadQueue(appB), { timeout: 60_000, intervals: POLL_INTERVALS })
      .toEqual([])

    // B uploaded nothing.
    expect(await serverChunks(syncBootstrap)).toBe(chunksAfterA)
    expect(uploadedIds).toContain((await recordedFile(appB, noteId, 'sources/shared.txt'))[0].id)
    expect((await attachmentReferences(appB, noteId)).toSorted(compareStrings)).toEqual(uploadedIds)
  })
})
