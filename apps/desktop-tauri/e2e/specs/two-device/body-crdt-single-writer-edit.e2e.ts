// Port of apps/desktop/tests/e2e/body-crdt-single-writer-edit.e2e.ts. Electron's
// `electronAppA`/`pageA` are `app`/`page` here.
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import {
  goOffline,
  goOnline,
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
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp } from '../../harness/tauri-lifecycle'

async function seedSharedNote({
  page,
  pageB,
  creatorPage,
  title,
  body
}: {
  page: Page
  pageB: Page
  creatorPage: Page
  title: string
  body: string
}): Promise<void> {
  await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])

  await createNoteWithBody(creatorPage, title, body)
  await syncBothAndWait(page, pageB)

  await openNoteByTitle(page, title)
  await expectNoteBody(page, body)

  await openNoteByTitle(pageB, title)
  await expectNoteBody(pageB, body)
}

async function appendBodyAndPersist({
  page,
  title,
  editText,
  expectedBody
}: {
  page: Page
  title: string
  editText: string
  expectedBody: string
}): Promise<void> {
  await openNoteByTitle(page, title)
  await appendToNoteBody(page, editText)
  await expectNoteBody(page, expectedBody)
  await expect.poll(() => getNoteFileBodyByTitle(page, title)).toBe(expectedBody)
}

async function runOfflineEditorEditCase({
  page,
  pageB,
  creatorPage,
  editorPage,
  receiverPage,
  offlineApp,
  title,
  initialBody,
  editText
}: {
  page: Page
  pageB: Page
  creatorPage: Page
  editorPage: Page
  receiverPage: Page
  offlineApp: TauriApp
  title: string
  initialBody: string
  editText: string
}): Promise<void> {
  const expectedBody = `${initialBody}\n\n${editText}`

  await seedSharedNote({ page, pageB, creatorPage, title, body: initialBody })

  await goOffline(offlineApp)
  await waitForSyncOffline(editorPage)

  await appendBodyAndPersist({ page: editorPage, title, editText, expectedBody })

  await goOnline(offlineApp)
  await waitForSyncOnline(editorPage)

  await syncBothAndWait(page, pageB)

  await openNoteByTitle(receiverPage, title)
  await expectNoteBody(receiverPage, expectedBody)
}

async function runOfflineReceiverEditCase({
  page,
  pageB,
  creatorPage,
  editorPage,
  receiverPage,
  editorApp,
  receiverApp,
  offlineApp,
  title,
  initialBody,
  editText
}: {
  page: Page
  pageB: Page
  creatorPage: Page
  editorPage: Page
  receiverPage: Page
  editorApp: TauriApp
  receiverApp: TauriApp
  offlineApp: TauriApp
  title: string
  initialBody: string
  editText: string
}): Promise<void> {
  const expectedBody = `${initialBody}\n\n${editText}`

  await seedSharedNote({ page, pageB, creatorPage, title, body: initialBody })

  await goOffline(offlineApp)
  await waitForSyncOffline(receiverPage)

  await appendBodyAndPersist({ page: editorPage, title, editText, expectedBody })
  await waitForCrdtQueueIdle(editorApp)

  await goOnline(offlineApp)
  await waitForSyncOnline(receiverPage)

  await syncBothAndWait(page, pageB)

  await expect
    .poll(() => getCrdtDocBodyByTitle(receiverPage, receiverApp, title))
    .toBe(expectedBody)
  await expect.poll(() => getNoteFileBodyByTitle(receiverPage, title)).toBe(expectedBody)
  await openNoteByTitle(receiverPage, title)
  await expectNoteBody(receiverPage, expectedBody)
}

test.describe('Body CRDT single-writer edit propagation', () => {
  test('E1: A offline edits an A-created shared note, then B receives the body change', async ({
    app,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `E1 Offline Own Edit ${Date.now()}`
    const initialBody = 'shared note from A'
    const editText = 'offline edit from A'

    await runOfflineEditorEditCase({
      page,
      pageB,
      creatorPage: page,
      editorPage: page,
      receiverPage: pageB,
      offlineApp: app,
      title,
      initialBody,
      editText
    })
  })

  test('E2: B offline edits a B-created shared note, then A receives the body change', async ({
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `E2 Offline Own Edit ${Date.now()}`
    const initialBody = 'shared note from B'
    const editText = 'offline edit from B'

    await runOfflineEditorEditCase({
      page,
      pageB,
      creatorPage: pageB,
      editorPage: pageB,
      receiverPage: page,
      offlineApp: appB,
      title,
      initialBody,
      editText
    })
  })

  test('E3: A offline edits a B-created shared note, then B receives the body change', async ({
    app,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `E3 Offline Peer Edit ${Date.now()}`
    const initialBody = 'shared note from B'
    const editText = 'offline edit from A on B note'

    await runOfflineEditorEditCase({
      page,
      pageB,
      creatorPage: pageB,
      editorPage: page,
      receiverPage: pageB,
      offlineApp: app,
      title,
      initialBody,
      editText
    })
  })

  test('E4: B offline edits an A-created shared note, then A receives the body change', async ({
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `E4 Offline Peer Edit ${Date.now()}`
    const initialBody = 'shared note from A'
    const editText = 'offline edit from B on A note'

    await runOfflineEditorEditCase({
      page,
      pageB,
      creatorPage: page,
      editorPage: pageB,
      receiverPage: page,
      offlineApp: appB,
      title,
      initialBody,
      editText
    })
  })

  // TODO(#3534): unskip when OWNER-MAC-SYNCED-NOTE-BLANK and #7106 land
  test.skip('E5: A online edits a shared note while B is offline, then B receives the body change', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `E5 Receiver Offline ${Date.now()}`
    const initialBody = 'shared note from A'
    const editText = 'online edit from A while B offline'

    await runOfflineReceiverEditCase({
      page,
      pageB,
      creatorPage: page,
      editorPage: page,
      receiverPage: pageB,
      editorApp: app,
      receiverApp: appB,
      offlineApp: appB,
      title,
      initialBody,
      editText
    })
  })

  // TODO(#3534): unskip when OWNER-MAC-SYNCED-NOTE-BLANK and #7106 land
  test.skip('E6: B online edits a shared note while A is offline, then A receives the body change', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `E6 Receiver Offline ${Date.now()}`
    const initialBody = 'shared note from B'
    const editText = 'online edit from B while A offline'

    await runOfflineReceiverEditCase({
      page,
      pageB,
      creatorPage: pageB,
      editorPage: pageB,
      receiverPage: page,
      editorApp: appB,
      receiverApp: app,
      offlineApp: app,
      title,
      initialBody,
      editText
    })
  })
})
