// Port of apps/desktop/tests/e2e/body-crdt-same-note-merge.e2e.ts. Electron's
// `electronAppA`/`pageA` are `app`/`page` here.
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
  createNoteWithBody,
  expectNoteBody,
  getCrdtDocBodyByTitle,
  getNoteFileBodyByTitle,
  getWritebackDebugByTitle,
  openNoteByTitle,
  readNoteBodyText
} from '../../harness/note-sync-helpers'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp } from '../../harness/tauri-lifecycle'

type CursorPosition = 'start' | 'end'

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

  // Electron typed the text with the keyboard. A WebDriver key action goes to the focused window,
  // and A's and B's edits run at once, so the port inserts at the caret the way
  // body-crdt-coverage-variants does.
  await page.evaluate((text) => {
    const editor = (window as unknown as { __memryActiveEditor?: any }).__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')

    editor.focus()
    editor.insertInlineContent([text], { updateSelection: true })
  }, edit.text)
}

async function assertMergedNoteOnBothDevices(
  app: TauriApp,
  appB: TauriApp,
  page: Page,
  pageB: Page,
  title: string,
  expectedBodies: string[]
): Promise<void> {
  await openNoteByTitle(page, title)
  await openNoteByTitle(pageB, title)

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

async function runSameNoteMergeCase({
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
  expectedLocalBodyA,
  expectedLocalBodyB,
  offlineBeforeEditA,
  offlineBeforeEditB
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
  expectedLocalBodyA?: string
  expectedLocalBodyB?: string
  offlineBeforeEditA: boolean
  offlineBeforeEditB: boolean
}): Promise<void> {
  await seedSharedNote({ page, pageB, creatorPage, title, body: initialBody })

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

  await Promise.all([applyBlockEdit(page, title, editA), applyBlockEdit(pageB, title, editB)])

  if (expectedLocalBodyA) {
    await expect.poll(() => readNoteBodyText(page)).toBe(expectedLocalBodyA)
    await expect.poll(() => getNoteFileBodyByTitle(page, title)).toBe(expectedLocalBodyA)
  }

  if (expectedLocalBodyB) {
    await expect.poll(() => readNoteBodyText(pageB)).toBe(expectedLocalBodyB)
    await expect.poll(() => getNoteFileBodyByTitle(pageB, title)).toBe(expectedLocalBodyB)
  }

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
  await assertMergedNoteOnBothDevices(app, appB, page, pageB, title, expectedBodies)
}

test.describe('Body CRDT same-note merge propagation', () => {
  test('M1: A offline and B offline edit different blocks on the same note, then both devices preserve both edits', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M1 Same Note Different Blocks ${Date.now()}`
    const initialBody = 'shared top block\n\nshared bottom block'
    const expectedBody = 'shared top block from A\n\nshared bottom block from B'
    const expectedLocalBodyA = 'shared top block from A\n\nshared bottom block'
    const expectedLocalBodyB = 'shared top block\n\nshared bottom block from B'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'end', text: ' from A' },
      editB: { blockIndex: 2, cursorPosition: 'end', text: ' from B' },
      expectedBodies: [expectedBody],
      expectedLocalBodyA,
      expectedLocalBodyB,
      offlineBeforeEditA: true,
      offlineBeforeEditB: true
    })
  })

  test('M2: A offline and B offline edit the same block at different insertion points, then both devices preserve the merge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M2 Same Block Different Positions ${Date.now()}`
    const initialBody = 'shared merge block'
    const expectedBody = 'A shared merge block B'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: [expectedBody],
      offlineBeforeEditA: true,
      offlineBeforeEditB: true
    })
  })

  test('M3: A offline and B offline insert at the same cursor position, then both devices converge on one deterministic merged body', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M3 Same Position Insert ${Date.now()}`
    const initialBody = 'shared merge block'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'start', text: 'B ' },
      expectedBodies: ['A B shared merge block', 'B A shared merge block'],
      offlineBeforeEditA: true,
      offlineBeforeEditB: true
    })
  })

  test('M4: A online and B offline edit the same note concurrently, then both devices preserve the merge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M4 A Online B Offline ${Date.now()}`
    const initialBody = 'shared live merge block'
    const expectedBody = 'A shared live merge block B'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: [expectedBody],
      offlineBeforeEditA: false,
      offlineBeforeEditB: true
    })
  })

  test('M5: A offline and B online edit the same note concurrently, then both devices preserve the merge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M5 A Offline B Online ${Date.now()}`
    const initialBody = 'shared live merge block'
    const expectedBody = 'A shared live merge block B'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: [expectedBody],
      offlineBeforeEditA: true,
      offlineBeforeEditB: false
    })
  })

  test('M6: A online and B online edit the same note concurrently, then both devices preserve the merge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M6 Both Online ${Date.now()}`
    const initialBody = 'shared live merge block'
    const expectedBody = 'A shared live merge block B'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: [expectedBody],
      offlineBeforeEditA: false,
      offlineBeforeEditB: false
    })
  })

  test('M7: A edits noteB while B also edits noteB, then both devices preserve the merge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M7 NoteB Cross Edit ${Date.now()}`
    const initialBody = 'noteB shared merge block'
    const expectedBody = 'A noteB shared merge block B'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: pageB,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'start', text: 'A ' },
      editB: { blockIndex: 0, cursorPosition: 'end', text: ' B' },
      expectedBodies: [expectedBody],
      offlineBeforeEditA: true,
      offlineBeforeEditB: true
    })
  })

  test('M8: B edits noteA while A also edits noteA, then both devices preserve the merge', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const title = `M8 NoteA Cross Edit ${Date.now()}`
    const initialBody = 'noteA shared merge block'
    const expectedBody = 'B noteA shared merge block A'

    await runSameNoteMergeCase({
      app,
      appB,
      page,
      pageB,
      creatorPage: page,
      title,
      initialBody,
      editA: { blockIndex: 0, cursorPosition: 'end', text: ' A' },
      editB: { blockIndex: 0, cursorPosition: 'start', text: 'B ' },
      expectedBodies: [expectedBody],
      offlineBeforeEditA: true,
      offlineBeforeEditB: true
    })
  })
})
