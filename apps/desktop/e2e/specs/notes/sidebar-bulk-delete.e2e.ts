// Deleting a multi-selection in the Collections tree (`handleBulkDelete`, Delete key, confirm).
// The selection holds two notes, a folder `Plans` and its subfolder `Plans/Quarter`. The notes go
// one by one, then only the outermost selected folder: `Quarter` goes with `Plans`. Electron
// deletes every selected folder in turn (`apps/desktop/src/renderer/src/hooks/
// use-note-tree-actions.ts:804-817`), so `Quarter`, already gone with `Plans`, fails with an error
// toast and the tasks are kept. Then the selection is cleared, and a restart lists none of them.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  expandCollections,
  getNoteByPath,
  NOTE_TITLE,
  treeRow,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart } from '../../harness/tauri-lifecycle'
import { pollUntil } from '../../harness/wait'

const NOTES = ['notes/alpha-bulk.md', 'notes/beta-bulk.md']
const PLANS = 'notes/Plans'
const QUARTER = 'notes/Plans/Quarter'

function seed(vault: string): void {
  const write = (rel: string, title: string) => {
    const file = join(vault, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `---\ntitle: ${title}\n---\n\nfiller\n`)
  }
  write(NOTES[0], 'Alpha bulk')
  write(NOTES[1], 'Beta bulk')
  write(`${PLANS}/plans-note.md`, 'Plans note')
  write(`${QUARTER}/quarter-note.md`, 'Quarter note')
}

/** The id of the note at `path`, once the vault lists it. */
async function idOf(page: Page, path: string): Promise<string> {
  // `getNoteByPath` answers null until the index lists the note, and pollUntil stops only on
  // undefined or false.
  const note = await pollUntil(async () => (await getNoteByPath(page, path)) ?? undefined, {
    timeoutMs: 30_000
  })
  if (!note) throw new Error(`${path} is not listed`)
  return note.id
}

/** Opens the Collections section and expands `folders`, outermost first. */
async function expand(page: Page, folders: string[]): Promise<void> {
  await expandCollections(page)
  for (const folder of folders) {
    const node = treeRow(page, `folder-${folder}`)
    await expect(node).toBeVisible({ timeout: 30_000 })
    const open = async () => {
      if (await node.getByRole('button', { name: 'Collapse folder' }).isVisible()) return true
      const toggle = node.getByRole('button', { name: 'Expand folder' })
      if (await toggle.isVisible()) await toggle.click()
      return false
    }
    expect(await pollUntil(open, { timeoutMs: 15_000, intervalMs: 300 })).toBe(true)
  }
}

test('a bulk delete removes the notes and the outermost folder, then clears the selection', async ({
  app,
  page,
  testVaultPath
}) => {
  seed(testVaultPath)
  await vaultOpen(page)
  await page.reload()
  await vaultOpen(page)
  const noteIds = [await idOf(page, NOTES[0]), await idOf(page, NOTES[1])]
  const keptId = await idOf(page, 'notes/getting-started.md')
  await expand(page, ['notes', PLANS])

  const rowIds = [...noteIds, `folder-${QUARTER}`, `folder-${PLANS}`]
  for (const id of rowIds) {
    const row = treeRow(page, id)
    await expect(row).toBeVisible({ timeout: 30_000 })
    // Expanding a folder through its chevron selects it (the click bubbles to the row), so the
    // selection starts with a plain click on the first note.
    await row.click(id === noteIds[0] ? {} : { modifiers: ['ControlOrMeta'] })
    // A selection of one note opens it. Its editor mounting must not take the focus the next
    // clicks and the Delete key need. The title is the file name; frontmatter `title` is a plain
    // property (Electron's frontmatter.ts extractTitleFromPath).
    if (id === noteIds[0]) {
      await expect(page.locator(NOTE_TITLE).first()).toHaveValue('alpha-bulk', { timeout: 15_000 })
    }
  }
  const lastRow = treeRow(page, `folder-${PLANS}`)
  await lastRow.focus()
  await expect(lastRow).toBeFocused()
  await page.keyboard.press('Delete')

  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Delete 4 Items')
  await dialog.getByRole('button', { name: 'Delete 4', exact: true }).click()
  // A folder delete that fails keeps the dialog open on it.
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0)

  for (const rel of [...NOTES, PLANS]) expect(existsSync(join(testVaultPath, rel))).toBe(false)
  for (const id of rowIds) await expect(treeRow(page, id)).toHaveCount(0, { timeout: 15_000 })

  // A selection that kept the deleted rows would open the dialog again on Delete.
  await treeRow(page, keptId).focus()
  await page.keyboard.press('Delete')
  await page.waitForTimeout(1000)
  await expect(dialog).toHaveCount(0)

  await restart(app)
  await vaultOpen(page)
  await expand(page, ['notes'])
  await expect(treeRow(page, keptId)).toBeVisible({ timeout: 30_000 })
  for (const id of rowIds) await expect(treeRow(page, id)).toHaveCount(0)
  for (const rel of NOTES) expect(await getNoteByPath(page, rel)).toBeNull()
})
