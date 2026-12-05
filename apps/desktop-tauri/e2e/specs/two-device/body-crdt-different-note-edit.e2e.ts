// Port of apps/desktop/tests/e2e/body-crdt-different-note-edit.e2e.ts. Electron's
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
  getNoteFileBodyByTitle,
  openNoteByTitle
} from '../../harness/note-sync-helpers'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp } from '../../harness/tauri-lifecycle'

async function seedSharedNotes({
  page,
  pageB,
  titleA,
  titleB,
  bodyA,
  bodyB
}: {
  page: Page
  pageB: Page
  titleA: string
  titleB: string
  bodyA: string
  bodyB: string
}): Promise<void> {
  await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])

  await createNoteWithBody(page, titleA, bodyA)
  await syncBothAndWait(page, pageB)

  await createNoteWithBody(pageB, titleB, bodyB)
  await syncBothAndWait(page, pageB)

  await assertNoteOnBothDevices(page, pageB, titleA, bodyA)
  await assertNoteOnBothDevices(page, pageB, titleB, bodyB)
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

async function assertNoteOnBothDevices(
  page: Page,
  pageB: Page,
  title: string,
  expectedBody: string
): Promise<void> {
  await expect.poll(() => getNoteFileBodyByTitle(page, title)).toBe(expectedBody)
  await expect.poll(() => getNoteFileBodyByTitle(pageB, title)).toBe(expectedBody)

  await openNoteByTitle(page, title)
  await expectNoteBody(page, expectedBody)

  await openNoteByTitle(pageB, title)
  await expectNoteBody(pageB, expectedBody)
}

async function runDifferentNoteEditCase({
  app,
  appB,
  page,
  pageB,
  titleA,
  titleB,
  initialBodyA,
  initialBodyB,
  editTextA,
  editTextB,
  offlineBeforeEditA,
  offlineBeforeEditB
}: {
  app: TauriApp
  appB: TauriApp
  page: Page
  pageB: Page
  titleA: string
  titleB: string
  initialBodyA: string
  initialBodyB: string
  editTextA: string
  editTextB: string
  offlineBeforeEditA: boolean
  offlineBeforeEditB: boolean
}): Promise<void> {
  const expectedBodyA = `${initialBodyA}\n\n${editTextA}`
  const expectedBodyB = `${initialBodyB}\n\n${editTextB}`

  await seedSharedNotes({
    page,
    pageB,
    titleA,
    titleB,
    bodyA: initialBodyA,
    bodyB: initialBodyB
  })

  if (offlineBeforeEditA) {
    await goOffline(app)
    await waitForSyncOffline(page)
  } else {
    await waitForSyncOnline(page)
  }

  if (offlineBeforeEditB) {
    await goOffline(appB)
    await waitForSyncOffline(pageB)
  } else {
    await waitForSyncOnline(pageB)
  }

  await Promise.all([
    appendBodyAndPersist({
      page,
      title: titleA,
      editText: editTextA,
      expectedBody: expectedBodyA
    }),
    appendBodyAndPersist({
      page: pageB,
      title: titleB,
      editText: editTextB,
      expectedBody: expectedBodyB
    })
  ])

  const liveEditors: Promise<number>[] = []
  if (!offlineBeforeEditA) {
    liveEditors.push(waitForCrdtQueueIdle(app))
  }
  if (!offlineBeforeEditB) {
    liveEditors.push(waitForCrdtQueueIdle(appB))
  }
  await Promise.all(liveEditors)

  if (offlineBeforeEditA) {
    await goOnline(app)
    await waitForSyncOnline(page)
  }

  if (offlineBeforeEditB) {
    await goOnline(appB)
    await waitForSyncOnline(pageB)
  }

  await syncBothAndWait(page, pageB)

  await assertNoteOnBothDevices(page, pageB, titleA, expectedBodyA)
  await assertNoteOnBothDevices(page, pageB, titleB, expectedBodyB)
}

test.describe('Body CRDT different-note edit propagation', () => {
  test('D1: A offline edits noteA while B offline edits noteB, then both devices converge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runDifferentNoteEditCase({
      app,
      appB,
      page,
      pageB,
      titleA: `D1 Note A ${Date.now()}`,
      titleB: `D1 Note B ${Date.now()}`,
      initialBodyA: 'shared noteA body',
      initialBodyB: 'shared noteB body',
      editTextA: 'offline edit from A on noteA',
      editTextB: 'offline edit from B on noteB',
      offlineBeforeEditA: true,
      offlineBeforeEditB: true
    })
  })

  // TODO(#3534): unskip when OWNER-MAC-SYNCED-NOTE-BLANK and #7106 land
  test.skip('D2: A online edits noteA while B offline edits noteB, then both devices converge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runDifferentNoteEditCase({
      app,
      appB,
      page,
      pageB,
      titleA: `D2 Note A ${Date.now()}`,
      titleB: `D2 Note B ${Date.now()}`,
      initialBodyA: 'shared noteA body',
      initialBodyB: 'shared noteB body',
      editTextA: 'online edit from A on noteA',
      editTextB: 'offline edit from B on noteB',
      offlineBeforeEditA: false,
      offlineBeforeEditB: true
    })
  })

  // TODO(#3534): unskip when OWNER-MAC-SYNCED-NOTE-BLANK and #7106 land
  test.skip('D3: A offline edits noteA while B online edits noteB, then both devices converge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runDifferentNoteEditCase({
      app,
      appB,
      page,
      pageB,
      titleA: `D3 Note A ${Date.now()}`,
      titleB: `D3 Note B ${Date.now()}`,
      initialBodyA: 'shared noteA body',
      initialBodyB: 'shared noteB body',
      editTextA: 'offline edit from A on noteA',
      editTextB: 'online edit from B on noteB',
      offlineBeforeEditA: true,
      offlineBeforeEditB: false
    })
  })

  // TODO(#3534): unskip when OWNER-MAC-SYNCED-NOTE-BLANK and #7106 land
  test.skip('D4: A online and B online edit different notes concurrently, then both devices converge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await runDifferentNoteEditCase({
      app,
      appB,
      page,
      pageB,
      titleA: `D4 Note A ${Date.now()}`,
      titleB: `D4 Note B ${Date.now()}`,
      initialBodyA: 'shared noteA body',
      initialBodyB: 'shared noteB body',
      editTextA: 'online edit from A on noteA',
      editTextB: 'online edit from B on noteB',
      offlineBeforeEditA: false,
      offlineBeforeEditB: false
    })
  })
})
