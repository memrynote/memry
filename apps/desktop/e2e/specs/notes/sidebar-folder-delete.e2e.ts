// Deleting a folder from the Collections tree's row menu (`use-note-tree-actions.ts`
// `handleDeleteFolderClick` and `handleDeleteConfirm`, Electron
// `apps/desktop/src/renderer/src/hooks/use-note-tree-actions.ts:732,805`). The confirm asks
// `notes_check_folder_delete` first, then `notes_delete_folder` sends the folder and everything in
// it to the OS trash and deletes its notes' records (`memry-desktop-kernel/src/notes/folder_delete.rs`).
// The journal folder is refused (`folder_holds_journal`): the refusal is a toast, and the folder
// and its day files stay. Electron has no e2e for the folder delete.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  type NoteView,
  createNote,
  expandCollections,
  getNote,
  listedIds,
  openFromSidebar,
  treeRow,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

/** The fixture vault's one day, `journal/2025-01-01.md`. */
const FIXTURE_DAY = '2025-01-01'
const FIXTURE_LINE = 'This is a test journal entry for E2E testing purposes.'

/** What `NoteErrorState` shows: a note page that failed its read. */
const NOTE_ERROR = 'Failed to load note'

const folderRow = (page: Page, path: string) => treeRow(page, `folder-${path}`)

/** Right-click on the folder's row, Delete, and the confirm dialog's Delete. */
async function deleteFromTree(page: Page, path: string): Promise<void> {
  const row = folderRow(page, path)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Delete Folder')
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
}

/** A deleted note's tab is closed or struck through (`regular-tab.tsx`), never an error page. */
async function expectNoBrokenTab(page: Page, title: string): Promise<void> {
  const tab = page.getByRole('tab', { name: title })
  await expect
    .poll(
      async () =>
        (await tab.count()) === 0 ||
        (await tab.evaluate((el: HTMLElement) => el.querySelector('.line-through') !== null)),
      { timeout: 15_000 }
    )
    .toBe(true)
  await expect(page.getByText(NOTE_ERROR, { exact: true })).toHaveCount(0)
}

async function expectNotesGone(page: Page, notes: NoteView[]): Promise<void> {
  for (const note of notes) {
    expect(await getNote(page, note.id)).toBeNull()
    await expect(treeRow(page, note.id)).toHaveCount(0)
  }
  const listed = await listedIds(page)
  expect(notes.filter((note) => listed.includes(note.id))).toEqual([])
}

test('a folder deleted from the tree leaves the disk and the tree with its notes, past a restart', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  mkdirSync(join(testVaultPath, 'Projects', 'Sub'), { recursive: true })
  const outer = await createNote(page, {
    title: 'Folder Delete Outer',
    folder: 'Projects',
    content: 'outer body'
  })
  const inner = await createNote(page, {
    title: 'Folder Delete Inner',
    folder: 'Projects/Sub',
    content: 'inner body'
  })
  expect(existsSync(join(testVaultPath, outer.path))).toBe(true)
  expect(existsSync(join(testVaultPath, inner.path))).toBe(true)

  await openFromSidebar(page, inner)
  await expect(page.getByRole('tab', { name: inner.title })).toHaveCount(1)
  await expect(folderRow(page, 'Projects/Sub')).toBeVisible()

  await deleteFromTree(page, 'Projects')
  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 15_000 })

  await expect.poll(() => existsSync(join(testVaultPath, 'Projects'))).toBe(false)
  await expect(folderRow(page, 'Projects')).toHaveCount(0, { timeout: 15_000 })
  await expect(folderRow(page, 'Projects/Sub')).toHaveCount(0)
  await expect.poll(async () => (await getNote(page, inner.id)) === null).toBe(true)
  await expectNotesGone(page, [outer, inner])
  await expectNoBrokenTab(page, inner.title)

  await restart(app)
  await vaultOpen(page)
  await expandCollections(page)
  expect(existsSync(join(testVaultPath, 'Projects'))).toBe(false)
  await expect(folderRow(page, 'notes')).toBeVisible({ timeout: 30_000 })
  await expect(folderRow(page, 'Projects')).toHaveCount(0)
  await expectNotesGone(page, [outer, inner])
  await expectNoBrokenTab(page, inner.title)
})

test('the journal folder is refused with a toast, and it keeps its days past a restart', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  // The tree shows the journal folder only when Settings > Journal says so.
  await invoke(page, 'vault_update_config', { config: { journalShowInSidebar: true } })
  await page.reload()
  await vaultOpen(page)
  await expandCollections(page)

  const day = join(testVaultPath, 'journal', `${FIXTURE_DAY}.md`)
  expect(readFileSync(day, 'utf8')).toContain(FIXTURE_LINE)

  await deleteFromTree(page, 'journal')
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Failed to delete folder' })
  ).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('alertdialog')).toHaveCount(0)

  await expect(folderRow(page, 'journal')).toBeVisible()
  expect(readFileSync(day, 'utf8')).toContain(FIXTURE_LINE)
  const entry = await invoke<{ content: string } | null>(page, 'journal_get_entry', {
    date: FIXTURE_DAY
  })
  expect(entry?.content).toContain(FIXTURE_LINE)

  await restart(app)
  await vaultOpen(page)
  await expandCollections(page)
  await expect(folderRow(page, 'journal')).toBeVisible({ timeout: 30_000 })
  expect(readFileSync(day, 'utf8')).toContain(FIXTURE_LINE)
  const after = await invoke<{ content: string } | null>(page, 'journal_get_entry', {
    date: FIXTURE_DAY
  })
  expect(after?.content).toContain(FIXTURE_LINE)
})
