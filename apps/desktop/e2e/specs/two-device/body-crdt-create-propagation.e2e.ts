// Port of apps/desktop/tests/e2e/body-crdt-create-propagation.e2e.ts. Electron's
// `electronAppA`/`pageA` are `app`/`page` here. Electron's `waitForNoteReplicated` read the
// record and the CRDT store through `hasNoteOnDevice`; here the record is `notes_get` and the
// body is the open doc (`e2e_get_crdt_doc_body`), which the receiver has open by then.
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import {
  goOffline,
  goOnline,
  syncBothAndWait,
  waitForSyncOffline,
  waitForSyncOnline
} from '../../harness/network-control'
import {
  createNoteWithBody,
  expectNoteBody,
  findNoteHandle,
  getCrdtDocBodyById,
  getNoteFileBodyById,
  getNoteFileBodyByTitle,
  normalizeBodyText,
  openNoteByHandle,
  openNoteByTitle
} from '../../harness/note-sync-helpers'
import { getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp } from '../../harness/tauri-lifecycle'

const REPLICATION_TIMEOUT = 60_000

async function noteExists(page: Page, title: string): Promise<boolean> {
  return (await findNoteHandle(page, null, title)) !== null
}

async function waitForNoteReplicated(
  app: TauriApp,
  page: Page,
  noteId: string,
  body: string
): Promise<void> {
  await expect
    .poll(
      async () => ({
        recordPresent: (await getNote(page, noteId)) !== null,
        crdtBody: await getCrdtDocBodyById(app, noteId)
      }),
      { timeout: REPLICATION_TIMEOUT }
    )
    .toEqual({ recordPresent: true, crdtBody: normalizeBodyText(body) })
}

async function runOfflineCreatePropagationCase({
  offlineApp,
  creatorPage,
  receiverPage,
  title,
  body
}: {
  offlineApp: TauriApp
  creatorPage: Page
  receiverPage: Page
  title: string
  body: string
}): Promise<void> {
  await Promise.all([waitForSyncOnline(creatorPage), waitForSyncOnline(receiverPage)])

  await goOffline(offlineApp)
  await waitForSyncOffline(creatorPage)

  await createNoteWithBody(creatorPage, title, body)

  expect(await noteExists(creatorPage, title)).toBe(true)
  expect(await noteExists(receiverPage, title)).toBe(false)

  await goOnline(offlineApp)
  await waitForSyncOnline(creatorPage)

  await syncBothAndWait(creatorPage, receiverPage)

  await expect.poll(() => getNoteFileBodyByTitle(receiverPage, title)).toBe(body)

  await openNoteByTitle(receiverPage, title)
  await expectNoteBody(receiverPage, body)
}

async function runReceiverOfflineCreatePropagationCase({
  offlineApp,
  creatorPage,
  receiverPage,
  title,
  body
}: {
  offlineApp: TauriApp
  creatorPage: Page
  receiverPage: Page
  title: string
  body: string
}): Promise<void> {
  await Promise.all([waitForSyncOnline(creatorPage), waitForSyncOnline(receiverPage)])

  await goOffline(offlineApp)
  await waitForSyncOffline(receiverPage)

  const created = await createNoteWithBody(creatorPage, title, body)

  expect(await noteExists(creatorPage, title)).toBe(true)
  expect(await noteExists(receiverPage, title)).toBe(false)

  await goOnline(offlineApp)
  await waitForSyncOnline(receiverPage)

  await syncBothAndWait(creatorPage, receiverPage)

  await openNoteByHandle(receiverPage, created)
  await expectNoteBody(receiverPage, body)

  await waitForNoteReplicated(offlineApp, receiverPage, created.id, body)
  // The file is written by a debounced write-back after the editor shows the body.
  await expect.poll(() => getNoteFileBodyById(receiverPage, created.id)).toBe(body)
}

test.describe('Body CRDT create propagation', () => {
  test('C1: A offline creates a note, then A reconnects and B receives the exact body', async ({
    app,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runOfflineCreatePropagationCase({
      offlineApp: app,
      creatorPage: page,
      receiverPage: pageB,
      title: `C1 Offline Create ${Date.now()}`,
      body: 'device A offline line 1\n\ndevice A offline line 2'
    })
  })

  test('C2: B offline creates a note, then B reconnects and A receives the exact body', async ({
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runOfflineCreatePropagationCase({
      offlineApp: appB,
      creatorPage: pageB,
      receiverPage: page,
      title: `C2 Offline Create ${Date.now()}`,
      body: 'device B offline line 1\n\ndevice B offline line 2'
    })
  })

  test('C3: A online creates a note while B is offline, then B reconnects and receives the exact body', async ({
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runReceiverOfflineCreatePropagationCase({
      offlineApp: appB,
      creatorPage: page,
      receiverPage: pageB,
      title: `C3 Online Create ${Date.now()}`,
      body: 'device A online line 1\n\ndevice A online line 2'
    })
  })

  test('C4: B online creates a note while A is offline, then A reconnects and receives the exact body', async ({
    app,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runReceiverOfflineCreatePropagationCase({
      offlineApp: app,
      creatorPage: pageB,
      receiverPage: page,
      title: `C4 Online Create ${Date.now()}`,
      body: 'device B online line 1\n\ndevice B online line 2'
    })
  })
})
