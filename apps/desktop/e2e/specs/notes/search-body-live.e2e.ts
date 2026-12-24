// Search finds a word that is only in a note's body, and keeps up with what happens to the note
// after it was indexed (#3540). Electron's `notes.e2e.ts:375` ("find note by content") and `:386`
// ("by tag") asserted nothing (`expect(true)`), and `search-command-palette.e2e.ts` searches by
// title only. Each step goes through its real seam: the editor's write-back, an outside edit of
// the file and the note's delete each reach the search index, with no reindex asked for.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import { createNote, getNote, NOTE_EDITOR, openFromSidebar, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

interface Found {
  groups: Array<{ results: Array<{ id: string }> }>
}

const unique = (): string => Math.random().toString(36).slice(2, 8)

/** The ids of the notes `search_query` lists for `text`, narrowed to `tags` when given. */
async function foundNoteIds(page: Page, text: string, tags?: string[]): Promise<string[]> {
  const found = await invoke<Found>(page, 'search_query', {
    input: { text, types: ['note'], limit: 10, ...(tags ? { tags } : {}) }
  })
  return found.groups.flatMap((group) => group.results).map((item) => item.id)
}

test('a word only in the body is found, follows typing and an outside edit, and goes with the delete', async ({
  app,
  page,
  testVaultPath
}) => {
  await appReady(page)
  await vaultOpen(page)
  const bodyWord = `zorblax${unique()}`
  const typedWord = `quexnor${unique()}`
  // The title shares no token with either word.
  const title = `Body Only ${unique()}`
  const note = await createNote(page, {
    title,
    content: `The ${bodyWord} sits in the body only.`,
    folder: 'notes'
  })

  await expect.poll(() => foundNoteIds(page, bodyWord), { timeout: 20_000 }).toContain(note.id)

  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
  await page.keyboard.press(`${MOD}+k`)
  const input = page.locator('[cmdk-input]')
  await expect(input).toBeVisible()
  await input.fill(bodyWord)
  await expect(page.locator('[cmdk-root]').getByText(title, { exact: true }).first()).toBeVisible({
    timeout: 20_000
  })
  await page.keyboard.press('Escape')
  await expect(input).toHaveCount(0)

  // A word typed into the open note is found once the editor wrote it back.
  await openFromSidebar(page, note)
  const editor = page.locator(NOTE_EDITOR).first()
  await expect(editor).toContainText(bodyWord)
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(` ${typedWord}`)
  const file = join(testVaultPath, note.path)
  await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 20_000 }).toContain(typedWord)
  await expect.poll(() => foundNoteIds(page, typedWord), { timeout: 20_000 }).toContain(note.id)

  // Nothing of the editor's own is left to write, so the outside edit below stays as written.
  await expect
    .poll(async () => {
      const debug = await invokeTest<{ pending: boolean } | null>(
        app,
        'e2e_writeback_debug_state',
        { noteId: note.id }
      )
      return debug?.pending ?? false
    })
    .toBe(false)
  // An outside edit takes the body word out and keeps the typed one.
  writeFileSync(file, readFileSync(file, 'utf8').replace(bodyWord, 'nothing'))
  await expect.poll(async () => (await getNote(page, note.id))?.content).not.toContain(bodyWord)
  await expect
    .poll(
      async () => ({
        bodyWord: (await foundNoteIds(page, bodyWord)).includes(note.id),
        typedWord: (await foundNoteIds(page, typedWord)).includes(note.id)
      }),
      { timeout: 20_000 }
    )
    .toEqual({ bodyWord: false, typedWord: true })

  await invoke(page, 'notes_delete', { id: note.id, permanent: null })
  await expect.poll(() => foundNoteIds(page, typedWord), { timeout: 20_000 }).not.toContain(note.id)
})

test('a tag filter with a body word lists only the tagged note', async ({ page }) => {
  await appReady(page)
  await vaultOpen(page)
  const word = `glimmet${unique()}`
  const tag = `e2ebody${unique()}`
  const tagged = await createNote(page, {
    title: `Tagged Body ${unique()}`,
    content: `Both notes hold ${word}.`,
    tags: [tag]
  })
  const untagged = await createNote(page, {
    title: `Untagged Body ${unique()}`,
    content: `Both notes hold ${word}.`
  })

  await expect
    .poll(async () => (await foundNoteIds(page, word)).toSorted(), { timeout: 20_000 })
    .toEqual([tagged.id, untagged.id].toSorted())
  expect(await foundNoteIds(page, word, [tag])).toEqual([tagged.id])
})
