// Filing a capture as a link into notes (#3517), the real form of Electron's T547 "link item to
// existing note" and T558 "link instead of converting" (`tests/e2e/inbox.e2e.ts:266`,
// `tests/e2e/integration.e2e.ts:158`), which assert nothing. The user opens a capture, picks
// notes under "Link to note" and files it. Electron's `linkToNotes` (`inbox/filing.ts:1456`)
// makes the capture its own note, the target of the link line (`filing.ts:1528`), and adds
// `- [[title]] - first line *(date)*` under each target's `## Inbox Captures` heading, or under a
// new one at the end (`filing.ts:1541`); Tauri's is `services/inbox_items/link.rs`. The target is
// edited in place: no copy of it and no file other than the capture's note is made.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { navigateTo } from '../../harness/app-helpers'
import { openInboxItem } from '../../harness/inbox'
import { createNote, getNoteByPath, listedNotes, vaultOpen } from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const HEADING = /^## Inbox Captures$/gm

interface Capture {
  id: string
  title: string
  content: string
}

/** A text capture, made as the capture bar makes it. */
async function capture(page: Page, title: string, content: string): Promise<Capture> {
  const response = await invoke<{ success: boolean; item: { id: string } | null }>(
    page,
    'inbox_capture_text',
    { input: { title, content, source: 'inline' } }
  )
  expect(response.success).toBe(true)
  return { id: response.item?.id ?? '', title, content }
}

/** The line a link filing puts under the heading; the date is the device's local day. */
function lineOf({ title, content }: Capture): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    `^- \\[\\[${escape(title)}\\]\\] - ${escape(content)} \\*\\(\\d{4}-\\d{2}-\\d{2}\\)\\*$`,
    'm'
  )
}

/** Every markdown file of the vault outside its dot folders, vault-relative. */
function noteFiles(vault: string): string[] {
  return readdirSync(vault, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.md') && !path.split(/[\\/]/).some((p) => p.startsWith('.')))
    .map((path) => path.replaceAll('\\', '/'))
}

const row = (page: Page, item: Capture) => page.locator(`[data-item-id="${item.id}"]`)
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })

/** Opens the capture's detail panel from its inbox row. */
async function openCapture(page: Page, item: Capture): Promise<Locator> {
  const panel = await openInboxItem(page, item.id)
  await expect(panel.getByText('Link to note', { exact: true })).toBeVisible()
  return panel
}

/** Searches the panel's note picker for `query` and picks the note titled `title`. */
async function linkNote(panel: Locator, query: string, title: string): Promise<void> {
  await panel.getByLabel('Search notes to link or create').fill(query)
  await panel.getByRole('option', { name: title, exact: true }).click({ timeout: 15_000 })
  await expect(panel.getByRole('listitem').filter({ hasText: title })).toHaveCount(1)
}

/** Files the open capture with the folder the panel picked and the notes linked in it. */
async function file(panel: Locator): Promise<void> {
  // The folder picker's trigger is named "File to: <folder>"; the footer button "File to <folder>".
  await panel.getByRole('button', { name: /^File to [^:]/ }).click()
}

const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')

test('a capture linked to a note lands under its Inbox Captures heading, once per capture', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const target = await createNote(page, { title: 'Target', content: 'Plans for the launch.' })
  const first = await capture(page, 'Call Ada', 'Call Ada about the launch date')
  const second = await capture(page, 'Book venue', 'Book the venue for Friday')
  const before = noteFiles(testVaultPath)
  await navigateTo(page, 'inbox')

  const panel = await openCapture(page, first)
  await linkNote(panel, 'Targ', 'Target')
  await file(panel)

  await expect(toast(page, 'Linked to note')).toBeVisible({ timeout: 15_000 })
  await expect(row(page, first)).toHaveCount(0)
  await expect
    .poll(() => read(testVaultPath, target.path), { timeout: 15_000 })
    .toMatch(lineOf(first))
  const linked = read(testVaultPath, target.path)
  expect(linked).toContain('Plans for the launch.')
  expect(linked.match(HEADING)).toHaveLength(1)
  // The capture's own note is the one file made: the link's target, not a copy of Target.
  const made = noteFiles(testVaultPath).filter((path) => !before.includes(path))
  expect(made).toHaveLength(1)
  expect((await getNoteByPath(page, made[0]))?.title).toBe(first.title)
  expect((await listedNotes(page)).filter((note) => note.title === 'Target')).toHaveLength(1)

  const again = await openCapture(page, second)
  await linkNote(again, 'Targ', 'Target')
  await file(again)

  await expect(row(page, second)).toHaveCount(0)
  await expect
    .poll(() => read(testVaultPath, target.path), { timeout: 15_000 })
    .toMatch(lineOf(second))
  const both = read(testVaultPath, target.path)
  expect(both.match(HEADING)).toHaveLength(1)
  const heading = both.search(HEADING)
  expect(both.search(lineOf(first))).toBeGreaterThan(heading)
  expect(both.search(lineOf(second))).toBeGreaterThan(heading)
  expect(noteFiles(testVaultPath).filter((path) => !before.includes(path))).toHaveLength(2)
})

test('a capture linked to two notes adds its line to both', async ({ page, testVaultPath }) => {
  await vaultOpen(page)
  const alpha = await createNote(page, { title: 'Alpha Plan', content: 'Alpha body.' })
  const beta = await createNote(page, { title: 'Beta Plan', content: 'Beta body.' })
  const item = await capture(page, 'Shared idea', 'Reuse the onboarding checklist')
  await navigateTo(page, 'inbox')

  const panel = await openCapture(page, item)
  await linkNote(panel, 'Alpha', 'Alpha Plan')
  await linkNote(panel, 'Beta', 'Beta Plan')
  await file(panel)

  await expect(toast(page, 'Linked to 2 notes')).toBeVisible({ timeout: 15_000 })
  await expect(row(page, item)).toHaveCount(0)
  for (const target of [alpha, beta]) {
    await expect
      .poll(() => read(testVaultPath, target.path), { timeout: 15_000 })
      .toMatch(lineOf(item))
    expect(read(testVaultPath, target.path).match(HEADING)).toHaveLength(1)
  }
})

test('"Create" in the note picker makes the note at filing and links the capture to it', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const item = await capture(page, 'Draft agenda', 'Draft the agenda for Monday')
  await navigateTo(page, 'inbox')

  const panel = await openCapture(page, item)
  await panel.getByLabel('Search notes to link or create').fill('Weekly Sync')
  const create = panel.getByTestId('link-input-create-note')
  await expect(create).toHaveText('Create "Weekly Sync"', { timeout: 15_000 })
  await create.click()
  await expect(panel.getByRole('listitem').filter({ hasText: 'Weekly Sync' })).toHaveCount(1)
  // Staged only: the note is made by the filing, so a picker left unfiled leaves no file.
  expect((await listedNotes(page)).some((note) => note.title === 'Weekly Sync')).toBe(false)
  await file(panel)

  await expect(toast(page, 'Linked to note')).toBeVisible({ timeout: 15_000 })
  await expect(row(page, item)).toHaveCount(0)
  const named = async () => (await listedNotes(page)).filter((note) => note.title === 'Weekly Sync')
  await expect.poll(named, { timeout: 15_000 }).toHaveLength(1)
  const [made] = await named()
  await expect.poll(() => read(testVaultPath, made.path), { timeout: 15_000 }).toMatch(lineOf(item))
  expect(read(testVaultPath, made.path).match(HEADING)).toHaveLength(1)
})
