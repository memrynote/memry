// A body typed into a note and left by a tab switch inside the editor's 1 s save debounce is
// saved once, and stays saved when that note's tab closes and the app quits. `notes.e2e.ts` proves
// the same for a title; Electron's `notes.e2e.ts` T534 typed a body and asserted nothing. Every
// step checks note A's file and `notes_get` hold the typed text exactly once (no paragraph written
// twice), and that note B, open in the other tab, keeps its own body.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS, setOpenPagesInNewTab } from '../../harness/app-helpers'
import { isAlive } from '../../harness/app-process'
import { noteBody, typeInEditor } from '../../harness/editor'
import { sendTest } from '../../harness/invoke-test'
import {
  NOTE_EDITOR,
  type NoteView,
  createNote,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { pollUntil } from '../../harness/wait'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const tabNamed = (page: Page, title: string) =>
  page.locator(`${SELECTORS.tab}:has-text("${title}")`).first()

const fileText = (vault: string, note: NoteView): string =>
  existsSync(join(vault, note.path))
    ? readFileSync(join(vault, note.path), 'utf8').replace(/\u00a0/g, ' ')
    : ''

const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1

test('a body typed and left by a tab switch is saved once, through the close and the quit', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  await setOpenPagesInNewTab(page, true)
  const otherBody = `Other note stays as written ${stamp()}`
  const other = await createNote(page, {
    title: `Tab Switch Other ${stamp()}`,
    content: otherBody,
    folder: 'notes'
  })
  const note = await createNote(page, { title: `Tab Switch Body ${stamp()}`, folder: 'notes' })
  await openFromSidebar(page, other)
  await openFromSidebar(page, note)
  await expect(tabNamed(page, note.title)).toHaveAttribute('aria-selected', 'true')
  await expect(tabNamed(page, other.title)).toHaveAttribute('aria-selected', 'false')

  const typed = `Typed then left by a tab switch ${stamp()}`
  const tabId = await page.locator(SELECTORS.activeTab).first().getAttribute('data-tab-id')
  await page.locator(`[data-tab-content="${tabId}"] ${NOTE_EDITOR}`).first().click()
  await typeInEditor(page, typed)
  // Straight to the other tab, inside the save debounce of the last keystroke.
  await tabNamed(page, other.title).click()
  await expect(tabNamed(page, other.title)).toHaveAttribute('aria-selected', 'true')

  const savedOnce = async (): Promise<void> => {
    expect(
      await pollUntil(() => occurrences(fileText(testVaultPath, note), typed) === 1, {
        timeoutMs: 10_000
      })
    ).toBe(true)
    await expect.poll(() => noteBody(page, note.id)).toBe(typed)
    await expect.poll(() => noteBody(page, other.id)).toBe(otherBody)
    const otherFile = fileText(testVaultPath, other)
    expect(occurrences(otherFile, otherBody)).toBe(1)
    expect(otherFile).not.toContain(typed)
  }
  await savedOnce()

  // The tab's close button, shown while the tab is hovered; the other tab stays active.
  const tab = tabNamed(page, note.title)
  await tab.hover()
  await tab.locator(`button[aria-label="Close: ${note.title}"]`).click()
  await expect(page.locator(`${SELECTORS.tab}:has-text("${note.title}")`)).toHaveCount(0)
  await savedOnce()

  await sendTest(app, 'e2e_request_quit')
  expect(await pollUntil(() => !isAlive(app.pid), { timeoutMs: 15_000, intervalMs: 50 })).toBe(true)
  expect(occurrences(fileText(testVaultPath, note), typed)).toBe(1)
  expect(occurrences(fileText(testVaultPath, other), otherBody)).toBe(1)
  expect(fileText(testVaultPath, other)).not.toContain(typed)

  await restart(app)
  await vaultOpen(page)
  await savedOnce()
})
