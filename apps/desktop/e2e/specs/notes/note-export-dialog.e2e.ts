// The note Export dialog driven as a user drives it (#3517): Export from the note's "More
// actions" menu, HTML picked, "Include metadata" ticked. A cancelled save writes nothing, shows
// no toast and leaves the dialog open and usable; the next save writes the title, body, tags and
// dates, and its success toast names the file. Reopened, the dialog is back to PDF with metadata
// ticked, and an HTML export with metadata unticked leaves the header's tags and dates out.
// Electron: `components/note/export-dialog.tsx:100-170`, `main/lib/export-utils.ts:555-580`.
// The save dialog is answered from the e2e dialog queue; an empty answer is a cancel.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { invokeTest } from '../../harness/invoke-test'
import { chooseFromNoteMenu, createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const SUCCESS = 'Note exported successfully'

/** The note page's Export item opens the dialog. */
async function openExportDialog(page: Page) {
  await chooseFromNoteMenu(page, 'Export')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Export Note', { exact: true })).toBeVisible()
  return dialog
}

/** `formatDate` of the export header: `May 4, 2026`. */
const DATE = String.raw`[A-Z][a-z]+ \d{1,2}, \d{4}`

test('the Export dialog exports HTML with metadata, and a cancelled save writes nothing', async ({
  app,
  page
}) => {
  await vaultOpen(page)
  const title = `Export dialog ${stamp()}`
  const note = await createNote(page, {
    title,
    content: 'The exported body paragraph.',
    tags: ['export-alpha', 'export-beta'],
    folder: 'notes'
  })
  await openFromSidebar(page, note)

  const dir = mkdtempSync(join(tmpdir(), 'memry-export-dialog-'))
  try {
    let dialog = await openExportDialog(page)
    const html = dialog.locator('#format-html')
    const metadata = dialog.locator('#include-metadata')
    const exportButton = dialog.getByRole('button', { name: 'Export', exact: true })
    const successToasts = page.locator('[data-sonner-toast]').filter({ hasText: SUCCESS })
    const errorToasts = page.locator('[data-sonner-toast][data-type="error"]')

    // PDF is picked first, as in Electron; the user switches to HTML.
    await expect(dialog.locator('#format-pdf')).toHaveAttribute('data-state', 'checked')
    await dialog.locator('label[for="format-html"]').click()
    await expect(html).toHaveAttribute('data-state', 'checked')
    // The page size belongs to PDF only.
    await expect(dialog.locator('#page-size')).toHaveCount(0)
    await expect(metadata).toBeChecked()

    // Cancel the save dialog: nothing written, no toast, the dialog stays open and usable.
    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [] })
    await exportButton.click()
    await expect(exportButton).toBeEnabled()
    // A toast the cancel showed would be up by now.
    await page.waitForTimeout(1_000)
    expect(readdirSync(dir)).toEqual([])
    await expect(successToasts).toHaveCount(0)
    await expect(errorToasts).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(html).toHaveAttribute('data-state', 'checked')
    await expect(metadata).toBeChecked()

    // The same dialog then exports.
    const out = join(dir, 'with-metadata.html')
    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [out] })
    await exportButton.click()
    await expect(successToasts).toHaveCount(1, { timeout: 15_000 })
    await expect(successToasts).toContainText(out)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const written = readFileSync(out, 'utf8')
    expect(written).toContain(`<h1 class="note-title">${title}</h1>`)
    expect(written).toContain('<p>The exported body paragraph.</p>')
    expect(written).toContain('<span class="tag">#export-alpha</span>')
    expect(written).toContain('<span class="tag">#export-beta</span>')
    expect(written).toMatch(new RegExp(`<strong>Created:</strong> ${DATE}`))
    expect(written).toMatch(new RegExp(`<strong>Modified:</strong> ${DATE}`))

    // Reopened, the dialog is reset; unticking metadata leaves the tags and dates out.
    dialog = await openExportDialog(page)
    await expect(dialog.locator('#format-pdf')).toHaveAttribute('data-state', 'checked')
    await expect(dialog.locator('#include-metadata')).toBeChecked()
    await dialog.locator('label[for="format-html"]').click()
    await dialog.locator('#include-metadata').click()
    await expect(dialog.locator('#include-metadata')).not.toBeChecked()
    const bare = join(dir, 'without-metadata.html')
    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [bare] })
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    expect(existsSync(bare)).toBe(true)
    const plain = readFileSync(bare, 'utf8')
    expect(plain).toContain(`<h1 class="note-title">${title}</h1>`)
    expect(plain).toContain('<p>The exported body paragraph.</p>')
    expect(plain).not.toContain('class="note-meta"')
    expect(plain).not.toContain('#export-alpha')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
