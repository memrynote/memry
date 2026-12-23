import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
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

async function selectNotesForBulkExport(page: Page) {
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
  return titles
}

test('reports a failed write and still exports the remaining selected notes', async ({
  app,
  page
}) => {
  const [firstTitle, , thirdTitle] = await selectNotesForBulkExport(page)
  const dir = mkdtempSync(join(tmpdir(), 'memry-bulk-export-'))
  try {
    const first = join(dir, 'first.html')
    const blocked = join(dir, 'blocked.html')
    const third = join(dir, 'third.html')
    mkdirSync(blocked) // A directory cannot be overwritten by the HTML writer.
    await pushSave(app, [first])
    await pushSave(app, [blocked])
    await pushSave(app, [third])
    await clickBulkExport(page)

    await expect
      .poll(() => (existsSync(third) ? readFileSync(third, 'utf8') : ''), { timeout: 15_000 })
      .toContain(heading(thirdTitle))
    expect(readFileSync(first, 'utf8')).toContain(heading(firstTitle))
    expect(readdirSync(blocked)).toEqual([])
    await expect(
      page.locator('[data-sonner-toast][data-type="error"]').filter({ hasText: 'Export failed' })
    ).toBeVisible()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a cancelled save stops the bulk export: one file, no toast, the next dialog never asked', async ({
  app,
  page
}) => {
  const titles = await selectNotesForBulkExport(page)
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
