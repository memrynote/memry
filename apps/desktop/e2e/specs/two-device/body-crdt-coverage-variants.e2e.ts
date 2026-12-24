// Port of apps/desktop/tests/e2e/body-crdt-coverage-variants.e2e.ts. Electron's
// `electronAppA`/`pageA` are `app`/`page` here. Electron's V6 read the record and the CRDT store
// through `hasNoteOnDevice`; here both come from `notes_get` (the record and the body it serves).
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { SELECTORS } from '../../harness/app-helpers'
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
  getCrdtDocBodyById,
  getCrdtDocBodyByTitle,
  getNoteFileBodyById,
  getNoteFileBodyByTitle,
  getWritebackDebugById,
  getWritebackDebugByTitle,
  type NoteHandle,
  openNoteByHandle,
  openNoteByTitle,
  readNoteBodyText
} from '../../harness/note-sync-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { closeNoteTab } from '../../harness/seeded-note'
import type { TauriApp } from '../../harness/tauri-lifecycle'

type CursorPosition = 'start' | 'end'
type ReconnectOrder = 'a-first' | 'b-first' | 'together'
type ReceiverState = 'open' | 'closed'

interface BlockEdit {
  blockIndex: number
  cursorPosition: CursorPosition
  text: string
}

// Electron polled the write-back's `lastMarkdown`. The Tauri pass's output is the file, and
// `e2e_writeback_debug_state` answers `lastMarkdown` as null (src-tauri/src/e2e/editor.rs:21), so
// the port waits for the note's pass to settle without an error and reads the file after it.
interface WritebackState {
  pending: boolean
  lastError: string | null
}

async function writebackSettled(state: Promise<WritebackState | null>): Promise<boolean> {
  const debug = await state
  return !debug?.pending && (debug?.lastError ?? null) === null
}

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

async function applyBlockEdit(page: Page, title: string, edit: BlockEdit): Promise<void> {
  await openNoteByTitle(page, title)
  await applyBlockEditToOpenNote(page, edit)
}

async function applyBlockEditToNote(page: Page, note: NoteHandle, edit: BlockEdit): Promise<void> {
  await openNoteByHandle(page, note)
  await applyBlockEditToOpenNote(page, edit)
}

async function applyBlockEditToOpenNote(page: Page, edit: BlockEdit): Promise<void> {
  const editorRoot = page.locator(SELECTORS.noteEditor).first()
  await editorRoot.waitFor({ state: 'visible', timeout: 10000 })
  await editorRoot.click()

  await page.evaluate(({ blockIndex, cursorPosition }) => {
    const editor = (window as unknown as { __memryActiveEditor?: any }).__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')

    const doc = editor.document as any[]
    const target = doc[blockIndex]
    if (!target?.id) {
      throw new Error(`Block ${blockIndex} is not available`)
    }

    editor.focus()
    editor.setTextCursorPosition(target.id, cursorPosition)
  }, edit)

  await page.evaluate((text) => {
    const editor = (window as unknown as { __memryActiveEditor?: any }).__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')

    editor.focus()
    editor.insertInlineContent([text], { updateSelection: true })
  }, edit.text)
}

async function reconnectDevices({
  app,
  appB,
  page,
  pageB,
  order
}: {
  app: TauriApp
  appB: TauriApp
  page: Page
  pageB: Page
  order: ReconnectOrder
}): Promise<void> {
  if (order === 'a-first') {
    await goOnline(app)
    await waitForSyncOnline(page)
    await goOnline(appB)
    await waitForSyncOnline(pageB)
  } else if (order === 'b-first') {
    await goOnline(appB)
    await waitForSyncOnline(pageB)
    await goOnline(app)
    await waitForSyncOnline(page)
  } else {
    await Promise.all([goOnline(app), goOnline(appB)])
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
  }

  await syncBothAndWait(page, pageB)
}

async function assertMergedNoteOnBothDevices(
  app: TauriApp,
  appB: TauriApp,
  page: Page,
  pageB: Page,
  title: string,
  expectedBodies: string[]
): Promise<void> {
  let finalBody = ''
  await expect
    .poll(async () => {
      const body = await readNoteBodyText(page)
      if (!expectedBodies.includes(body)) {
        return false
      }
      finalBody = body
      return true
    })
    .toBe(true)

  await expect.poll(() => readNoteBodyText(page)).toBe(finalBody)
  await expect.poll(() => readNoteBodyText(pageB)).toBe(finalBody)
  await expect.poll(() => getCrdtDocBodyByTitle(page, app, title)).toBe(finalBody)
  await expect.poll(() => getCrdtDocBodyByTitle(pageB, appB, title)).toBe(finalBody)
  await expect.poll(() => writebackSettled(getWritebackDebugByTitle(page, app, title))).toBe(true)
  await expect.poll(() => writebackSettled(getWritebackDebugByTitle(pageB, appB, title))).toBe(true)
  await expect.poll(() => getNoteFileBodyByTitle(page, title)).toBe(finalBody)
  await expect.poll(() => getNoteFileBodyByTitle(pageB, title)).toBe(finalBody)
}

async function assertMergedOpenNoteOnBothDevicesByDeviceIds(
  app: TauriApp,
  appB: TauriApp,
  page: Page,
  pageB: Page,
  noteIdA: string,
  noteIdB: string,
  expectedBodies: string[]
): Promise<void> {
  let finalBody = ''
  await expect
    .poll(async () => {
      const body = await readNoteBodyText(page)
      if (!expectedBodies.includes(body)) {
        return false
      }
      finalBody = body
      return true
    })
    .toBe(true)

  await expect.poll(() => readNoteBodyText(page)).toBe(finalBody)
  await expect.poll(() => readNoteBodyText(pageB)).toBe(finalBody)
  await expect.poll(() => getCrdtDocBodyById(app, noteIdA)).toBe(finalBody)
  await expect.poll(() => getCrdtDocBodyById(appB, noteIdB)).toBe(finalBody)
  await expect.poll(() => writebackSettled(getWritebackDebugById(app, noteIdA))).toBe(true)
  await expect.poll(() => writebackSettled(getWritebackDebugById(appB, noteIdB))).toBe(true)
  await expect.poll(() => getNoteFileBodyById(page, noteIdA)).toBe(finalBody)
  await expect.poll(() => getNoteFileBodyById(pageB, noteIdB)).toBe(finalBody)
}

async function waitForClosedDeviceNoteConvergence(
  page: Page,
  title: string,
  expectedBodies: string[]
): Promise<void> {
  await expect
    .poll(async () => {
      const body = await getNoteFileBodyByTitle(page, title)
      return Boolean(body && expectedBodies.includes(body))
    })
    .toBe(true)
}

async function runOfflineOfflineMergeCase({
  app,
  appB,
  page,
  pageB,
  creatorPage,
  title,
  initialBody,
  editA,
  editB,
  expectedBodies,
  reconnectOrder,
  closedBeforeReconnect
}: {
  app: TauriApp
  appB: TauriApp
  page: Page
  pageB: Page
  creatorPage: Page
  title: string
  initialBody: string
  editA: BlockEdit
  editB: BlockEdit
  expectedBodies: string[]
  reconnectOrder: ReconnectOrder
  closedBeforeReconnect?: 'a' | 'b'
}): Promise<void> {
  await seedSharedNote({ page, pageB, creatorPage, title, body: initialBody })

  await Promise.all([goOffline(app), goOffline(appB)])
  await Promise.all([waitForSyncOffline(page), waitForSyncOffline(pageB)])

  await Promise.all([applyBlockEdit(page, title, editA), applyBlockEdit(pageB, title, editB)])

  if (closedBeforeReconnect === 'a') {
    await closeNoteTab(page, title)
  }
  if (closedBeforeReconnect === 'b') {
    await closeNoteTab(pageB, title)
  }

  await reconnectDevices({ app, appB, page, pageB, order: reconnectOrder })

  if (closedBeforeReconnect === 'a') {
    await waitForClosedDeviceNoteConvergence(page, title, expectedBodies)
    await openNoteByTitle(page, title)
  }
  if (closedBeforeReconnect === 'b') {
    await waitForClosedDeviceNoteConvergence(pageB, title, expectedBodies)
    await openNoteByTitle(pageB, title)
  }
  if (closedBeforeReconnect) {
    // Reopened tabs can briefly render the pre-merge body until the next manual sync lands.
    await syncBothAndWait(page, pageB)
  }

  await assertMergedNoteOnBothDevices(app, appB, page, pageB, title, expectedBodies)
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

async function runReceiverStateSingleWriterCase({
  app,
  appB,
  page,
  pageB,
  creatorPage,
  editorPage,
  receiverPage,
  editorApp,
  receiverApp,
  title,
  initialBody,
  editText,
  receiverState
}: {
  app: TauriApp
  appB: TauriApp
  page: Page
  pageB: Page
  creatorPage: Page
  editorPage: Page
  receiverPage: Page
  editorApp: TauriApp
  receiverApp: TauriApp
  title: string
  initialBody: string
  editText: string
  receiverState: ReceiverState
}): Promise<void> {
  const expectedBody = `${initialBody}\n\n${editText}`

  await seedSharedNote({ page, pageB, creatorPage, title, body: initialBody })

  if (receiverState === 'closed') {
    await closeNoteTab(receiverPage, title)
  }

  await goOffline(receiverApp)
  await waitForSyncOffline(receiverPage)

  await appendBodyAndPersist({ page: editorPage, title, editText, expectedBody })
  await waitForCrdtQueueIdle(editorApp)

  await goOnline(receiverApp)
  await waitForSyncOnline(receiverPage)
  await syncBothAndWait(page, pageB)

  await expect.poll(() => getNoteFileBodyByTitle(receiverPage, title)).toBe(expectedBody)

  if (receiverState === 'closed') {
    await openNoteByTitle(receiverPage, title)
  }

  await expectNoteBody(receiverPage, expectedBody)
  await expect
    .poll(() => getCrdtDocBodyByTitle(receiverPage, receiverApp, title))
    .toBe(expectedBody)
  await assertMergedNoteOnBothDevices(app, appB, page, pageB, title, [expectedBody])
}

test.describe('Body CRDT coverage variants', () => {
  const offlineOfflineScenarios = [
    {
      name: 'different blocks',
      initialBody: 'shared top block\n\nshared bottom block',
      editA: { blockIndex: 0, cursorPosition: 'end', text: ' from A' } satisfies BlockEdit,
      editB: { blockIndex: 2, cursorPosition: 'end', text: ' from B' } satisfies BlockEdit,
      expectedBodies: ['shared top block from A\n\nshared bottom block from B'],
      creator: 'A' as const
    },
    {
      name: 'same block different insertion points',
      initialBody: 'shared merge block',
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' } satisfies BlockEdit,
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' } satisfies BlockEdit,
      expectedBodies: ['A shared merge block B'],
      creator: 'A' as const
    },
    {
      name: 'same exact cursor position',
      initialBody: 'shared merge block',
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' } satisfies BlockEdit,
      editB: { blockIndex: 0, cursorPosition: 'start', text: 'B ' } satisfies BlockEdit,
      expectedBodies: ['A B shared merge block', 'B A shared merge block'],
      creator: 'A' as const
    }
  ]

  for (const reconnectOrder of ['a-first', 'b-first', 'together'] as const) {
    for (const scenario of offlineOfflineScenarios) {
      test(`V${reconnectOrder === 'a-first' ? '1' : reconnectOrder === 'b-first' ? '2' : '3'}: ${scenario.name} converges when reconnect order is ${reconnectOrder}`, async ({
        app,
        appB,
        page,
        pageB,
        bootstrappedSyncPair: _bootstrappedSyncPair
      }) => {
        const title = `V${reconnectOrder}-${scenario.name}-${Date.now()}`

        await runOfflineOfflineMergeCase({
          app,
          appB,
          page,
          pageB,
          creatorPage: scenario.creator === 'A' ? page : pageB,
          title,
          initialBody: scenario.initialBody,
          editA: scenario.editA,
          editB: scenario.editB,
          expectedBodies: scenario.expectedBodies,
          reconnectOrder
        })
      })
    }
  }

  test('V4: receiver-open variants converge for representative single-writer and merge cases', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const singleWriterTitle = `V4 Receiver Open Single Writer ${Date.now()}`
    await runReceiverStateSingleWriterCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      editorPage: page,
      receiverPage: pageB,
      editorApp: app,
      receiverApp: appB,
      title: singleWriterTitle,
      initialBody: 'shared note from A',
      editText: 'online edit from A while B offline',
      receiverState: 'open'
    })

    const mergeTitle = `V4 Receiver Open Merge ${Date.now()}`
    await runOfflineOfflineMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title: mergeTitle,
      initialBody: 'shared receiver-open merge block',
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: ['A shared receiver-open merge block B'],
      reconnectOrder: 'together'
    })
  })

  test('V5: receiver-closed variants converge after the note is reopened', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const singleWriterTitle = `V5 Receiver Closed Single Writer ${Date.now()}`
    await runReceiverStateSingleWriterCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      editorPage: page,
      receiverPage: pageB,
      editorApp: app,
      receiverApp: appB,
      title: singleWriterTitle,
      initialBody: 'shared note from A',
      editText: 'online edit from A while B offline',
      receiverState: 'closed'
    })

    const mergeTitle = `V5 Receiver Closed Merge ${Date.now()}`
    await runOfflineOfflineMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title: mergeTitle,
      initialBody: 'shared receiver-closed merge block',
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: ['A shared receiver-closed merge block B'],
      reconnectOrder: 'together',
      closedBeforeReconnect: 'b'
    })
  })

  test('V6: both devices create one note offline, sync, then preserve 4 cross-edits across 2 notes', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.slow()
    // Electron skipped V6 on CI for its parallel-push cursor race
    // (apps/desktop/tests/e2e/body-crdt-coverage-variants.e2e.ts:521-524). The Tauri pull does
    // not lose a concurrently pushed item (`sync-cursor-skip.e2e.ts`), so V6 runs everywhere.

    const prefix = `V6 Two Notes Four Edits ${Date.now()}`
    const titleA = `${prefix} NoteA`
    const titleB = `${prefix} NoteB`

    await Promise.all([goOffline(app), goOffline(appB)])
    await Promise.all([waitForSyncOffline(page), waitForSyncOffline(pageB)])

    const noteA = await createNoteWithBody(page, titleA, 'noteA shared merge block')
    const noteB = await createNoteWithBody(pageB, titleB, 'noteB shared merge block')

    await reconnectDevices({
      app,
      appB,
      page,
      pageB,
      order: 'together'
    })

    // Convergence path, CI-hardened:
    //   (a) syncBothAndWait triggers record-side pull/push, but returns as soon
    //       as sync-engine state is idle — the note-body outbox can still have
    //       queued body updates because it flushes on its own 1s window.
    //   (b) waitForCrdtQueueIdle drains that queue on each device, guaranteeing
    //       snapshots actually reached the server (or were fetched from it).
    //   (c) Each poll cycle nudges sync (so A's auto-sync-timer delay on CI
    //       can't leave it stuck waiting for the next tick) and re-drains the
    //       queues before probing state.
    await expect
      .poll(
        async () => {
          await syncBothAndWait(page, pageB, 30_000)
          await Promise.all([waitForCrdtQueueIdle(app, 10_000), waitForCrdtQueueIdle(appB, 10_000)])
          const [noteBOnA, noteAOnB] = await Promise.all([
            getNoteFileBodyById(page, noteB.id),
            getNoteFileBodyById(pageB, noteA.id)
          ])
          return { noteBOnA, noteAOnB }
        },
        { timeout: 180_000, intervals: [500, 2_000, 5_000] }
      )
      .toEqual({ noteBOnA: 'noteB shared merge block', noteAOnB: 'noteA shared merge block' })

    const noteAOnA = noteA
    const noteBOnA = noteB
    const noteAOnB = noteA
    const noteBOnB = noteB

    await Promise.all([
      applyBlockEditToNote(page, noteBOnA, {
        blockIndex: 0,
        cursorPosition: 'start',
        text: 'A '
      }),
      applyBlockEditToNote(pageB, noteBOnB, {
        blockIndex: 0,
        cursorPosition: 'end',
        text: ' B'
      })
    ])
    await Promise.all([waitForCrdtQueueIdle(app), waitForCrdtQueueIdle(appB)])
    await syncBothAndWait(page, pageB)
    await assertMergedOpenNoteOnBothDevicesByDeviceIds(
      app,
      appB,
      page,
      pageB,
      noteBOnA.id,
      noteBOnB.id,
      ['A noteB shared merge block B']
    )

    await Promise.all([
      applyBlockEditToNote(page, noteAOnA, {
        blockIndex: 0,
        cursorPosition: 'end',
        text: ' A'
      }),
      applyBlockEditToNote(pageB, noteAOnB, {
        blockIndex: 0,
        cursorPosition: 'start',
        text: 'B '
      })
    ])
    await Promise.all([waitForCrdtQueueIdle(app), waitForCrdtQueueIdle(appB)])
    await syncBothAndWait(page, pageB)
    await assertMergedOpenNoteOnBothDevicesByDeviceIds(
      app,
      appB,
      page,
      pageB,
      noteAOnA.id,
      noteAOnB.id,
      ['B noteA shared merge block A']
    )
  })
})
