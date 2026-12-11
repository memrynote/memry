// Bulk export from the folder view stops at the first cancelled save (#3551, A8). The bulk bar's
// Export asks one save dialog per selected row, in selection order, and a cancel ends the run:
// Electron `apps/desktop/src/renderer/src/pages/folder-view.tsx:949-953` (matched the English
// error text), Tauri `pages/folder-view.tsx:957-961` (matches `code === 'cancelled'`). Three rows
// are selected and the save dialogs answer [first.html, cancel, third.html]: the first row is
// written, nothing else is, and no toast shows. A second run, whose second dialog is a cancel,
// takes the answer the first run left queued, so the third dialog of the first run was never asked.
// The save dialogs are answered from the e2e dialog queue; an empty answer is a cancel.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openFolderView, tableRow } from '../../harness/folder-view'
import { invokeTest } from '../../harness/invoke-test'
import { createNote, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { unique } from '../../harness/tags'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'

const heading = (title: string): string => `<h1 class="note-title">${title}</h1>`

const pushSave = (app: TauriApp, paths: string[]) =>
  invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths })

const clickBulkExport = (page: Page) =>
  page
    .getByRole('toolbar', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Export', exact: true })
    .click()

test('a cancelled save stops the bulk export: one file, no toast, the next dialog never asked', async ({
  app,
  page
}) => {
  await vaultOpen(page)
  const id = unique()
  const folder = `BulkExport${id}`
  const titles = [`Bulk export A ${id}`, `Bulk export B ${id}`, `Bulk export C ${id}`]
  for (const title of titles) {
    await createNote(page, { title, folder, content: `Body of ${title}.` })
  }

  await openFolderView(page, folder)
  // The row box shows only on hover or during a selection; WKWebView sets no `:hover` for a
  // WebDriver pointer, so it is clicked through its transparency. Selection order is export order.
  for (const title of titles) {
    await expect(tableRow(page, title)).toBeVisible({ timeout: 20_000 })
    const box = tableRow(page, title).getByRole('checkbox', { name: 'Select note' })
    await box.click({ force: true })
    await expect(box).toBeChecked()
  }

  const dir = mkdtempSync(join(tmpdir(), 'memry-bulk-export-'))
  try {
    const first = join(dir, 'first.html')
    const third = join(dir, 'third.html')
    await pushSave(app, [first])
    await pushSave(app, [])
    await pushSave(app, [third])
    await clickBulkExport(page)

    await expect
      .poll(() => (existsSync(first) ? readFileSync(first, 'utf8') : ''), { timeout: 15_000 })
      .toContain(heading(titles[0]))
    // A toast the run showed would be up by now.
    await page.waitForTimeout(1_000)
    expect(readdirSync(dir)).toEqual(['first.html'])
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: /export/i })).toHaveCount(0)
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0)

    // Run two: its first dialog takes `third.html` only if run one never asked for it, and its
    // second dialog cancels. Had run one gone on, `third.html` would hold the third row.
    await pushSave(app, [])
    await clickBulkExport(page)
    await expect
      .poll(() => (existsSync(third) ? readFileSync(third, 'utf8') : ''), { timeout: 15_000 })
      .toContain(heading(titles[0]))
    const written = readFileSync(third, 'utf8')
    expect(written).not.toContain(heading(titles[1]))
    expect(written).not.toContain(heading(titles[2]))
    expect(readdirSync(dir).toSorted()).toEqual(['first.html', 'third.html'])
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
