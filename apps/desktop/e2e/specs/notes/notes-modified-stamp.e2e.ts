// A note's identity and dates, ported from the cases Electron's `notes.e2e.ts` left empty: T533
// "should generate unique ID for new notes" (:97, asserted `true`) and T534 "should update modified
// timestamp on edit" (:160, collected mtimes and asserted nothing). Electron keeps the id and the
// dates out of the file (`notes-crud.ts:345`, "User keys only — no Memry keys in the file";
// `frontmatter.ts:94`, in-memory defaults never written back), so the id is read through
// `notes_get` and `notes_list`, the dates through `notes_get`, and the file is checked for the
// bytes and mtime an edit, a restart and an open leave behind.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SHORTCUTS } from '../../harness/app-helpers'
import {
  NOTE_EDITOR,
  NOTE_TITLE,
  type NoteView,
  createNote,
  getNote,
  listedNotes,
  newNote,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { passOverDocument, readWithMtime } from '../../harness/seeded-note'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

/** A frontmatter line that names the note's identity or dates, which Electron never writes. */
const MEMRY_KEY_LINE = /^(id|created|modified):/m

interface Dates {
  created: number
  modified: number
}

/** `notes_get`'s dates, in epoch milliseconds (`NoteView` in `src/generated/bindings.ts`). */
async function datesOf(page: Page, id: string): Promise<Dates> {
  const note = await invoke<Dates | null>(page, 'notes_get', { id })
  if (!note) throw new Error(`notes_get found no note ${id}`)
  return { created: note.created, modified: note.modified }
}

/** Cmd-N, then a typed title and body, as a user makes a note. */
async function makeNoteFromUi(page: Page, known: string[], body: string): Promise<NoteView> {
  // Focus leaves the previous note's editor first, so Cmd-N reaches the app's shortcut.
  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
  await page.keyboard.press(SHORTCUTS.newNote)
  const title = page.locator(NOTE_TITLE).first()
  await expect(title).toBeFocused()
  const { id } = await newNote(page, known, (note) => note.title === 'New note')

  const name = `Unique ${stamp()}`
  await title.fill(name)
  await title.press('Enter')
  await expect.poll(async () => (await getNote(page, id))?.title).toBe(name)

  await page.locator(NOTE_EDITOR).first().click()
  await page.keyboard.insertText(body)
  await expect.poll(async () => (await getNote(page, id))?.content.trim()).toBe(body)
  return (await getNote(page, id)) as NoteView
}

interface Edited {
  note: NoteView
  file: string
  /** `notes_get` and the file before the edit. */
  before: Dates & { mtimeMs: number }
  /** `notes_get` and the file once the edit is saved and no write-back pass is due. */
  after: { modified: number; bytes: string; mtimeMs: number }
}

/** A note made through the API, opened, and edited by typing into its editor. */
async function editOpenNote(app: TauriApp, page: Page, vault: string): Promise<Edited> {
  const note = await createNote(page, {
    title: `Stamped ${stamp()}`,
    content: 'Written first',
    folder: 'notes'
  })
  const file = join(vault, note.path)
  await openFromSidebar(page, note)
  const editor = page.locator(NOTE_EDITOR).first()
  await expect(editor).toContainText('Written first')
  const before = { ...(await datesOf(page, note.id)), mtimeMs: readWithMtime(file).mtimeMs }

  const marker = `typed-${stamp()}`
  await editor.click()
  await page.keyboard.insertText(` ${marker}`)
  await expect.poll(() => readFileSync(file, 'utf8').includes(marker)).toBe(true)
  await expect
    .poll(async () => (await datesOf(page, note.id)).modified)
    .toBeGreaterThan(before.modified)
  // One more pass over the document, waited for, so nothing is still due to write the file.
  await passOverDocument(app, note.id)

  // Two reads a second apart that agree: the index has caught up with the app's own write.
  const read = async () => ({
    modified: (await datesOf(page, note.id)).modified,
    ...readWithMtime(file)
  })
  let after = await read()
  await expect
    .poll(
      async () => {
        const next = await read()
        const settled = JSON.stringify(next) === JSON.stringify(after)
        after = next
        return settled
      },
      { timeout: 20_000, intervals: [1000] }
    )
    .toBe(true)
  return { note, file, before, after }
}

test('two notes made with Cmd-N get distinct ids and no id in their files', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const first = await makeNoteFromUi(page, [], 'First body')
  const second = await makeNoteFromUi(page, [first.id], 'Second body')

  expect(second.id).not.toBe(first.id)
  expect((await getNote(page, first.id))?.title).toBe(first.title)
  expect((await getNote(page, second.id))?.title).toBe(second.title)

  const listed = await listedNotes(page)
  expect(listed.filter((note) => note.id === first.id).map((note) => note.path)).toEqual([
    first.path
  ])
  expect(listed.filter((note) => note.id === second.id).map((note) => note.path)).toEqual([
    second.path
  ])

  for (const [note, body] of [
    [first, 'First body'],
    [second, 'Second body']
  ] as const) {
    const file = join(testVaultPath, note.path)
    await expect.poll(() => readFileSync(file, 'utf8')).toContain(body)
    expect(readFileSync(file, 'utf8')).not.toMatch(MEMRY_KEY_LINE)
  }
})

test('an edit typed into the open note moves modified forward and keeps created', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const { note, before, after } = await editOpenNote(app, page, testVaultPath)

  expect(after.modified).toBeGreaterThan(before.modified)
  expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs)
  expect((await datesOf(page, note.id)).created).toBe(before.created)
  expect(after.bytes).not.toMatch(MEMRY_KEY_LINE)
})

test('a note re-opened after a restart keeps its dates and its file', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const { note, file, before, after } = await editOpenNote(app, page, testVaultPath)

  await restart(app)
  await vaultOpen(page)
  const kept = { created: before.created, modified: after.modified }
  expect(await datesOf(page, note.id)).toEqual(kept)
  // The quit had nothing left to write.
  expect(readWithMtime(file)).toEqual({ bytes: after.bytes, mtimeMs: after.mtimeMs })

  await openFromSidebar(page, note)
  await expect(page.locator(NOTE_EDITOR).first()).toContainText('Written first')
  await passOverDocument(app, note.id)

  expect(await datesOf(page, note.id)).toEqual(kept)
  expect(readWithMtime(file)).toEqual({ bytes: after.bytes, mtimeMs: after.mtimeMs })
})
