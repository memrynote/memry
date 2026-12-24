// A cancelled save in the Export dialog stays silent in a non-English locale (#3551, A8). With
// the app in Türkçe the shell's cancel answer carries the translated `system:dialog.exportCancelled`
// ("Dışa aktarma iptal edildi"). Electron told a cancel by the English string
// (`apps/desktop/src/renderer/src/components/note/export-dialog.tsx:147`), so every other locale
// showed "Export failed" with that text; Tauri tells it by `code === 'cancelled'`
// (`components/note/export-dialog.tsx:147`, departure recorded for #4998). The cancel shows no
// toast and leaves the dialog open, and the same dialog then exports with its Turkish success toast.
// The save dialog is answered from the e2e dialog queue; an empty answer is a cancel.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { chooseLanguage, openGeneralSettings } from '../../harness/i18n'
import { invokeTest } from '../../harness/invoke-test'
import { createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import { unique } from '../../harness/tags'
import { test, expect } from '../../harness/test'

// `packages/i18n/src/locales/tr`: notes `editor.toolbar.moreActions`, `editor.toolbar.export`,
// `exportDialog.title`, `exportDialog.export`, `phaseI.toasts.noteExportedSuccessfully`,
// `exportDialog.toast.failed`; system `dialog.exportCancelled`.
const TR = {
  moreActions: 'Daha fazla işlem',
  export: 'Dışa aktar',
  title: 'Notu dışa aktar',
  success: 'Not başarıyla dışa aktarıldı',
  failed: 'Dışa aktarılamadı',
  cancelled: 'Dışa aktarma iptal edildi'
}

test('in Türkçe a cancelled Export save shows no toast and the dialog still exports', async ({
  app,
  page
}) => {
  await vaultOpen(page)
  const title = `Export locale ${unique()}`
  const note = await createNote(page, {
    title,
    content: 'Dışa aktarılan paragraf.',
    folder: 'notes'
  })
  await openFromSidebar(page, note)

  await openGeneralSettings(app, page)
  await chooseLanguage(page, 'Türkçe')
  await expect(page.getByText('Dil', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-view')).toHaveCount(0)

  await page.getByRole('button', { name: TR.moreActions }).click()
  await page.getByRole('option', { name: TR.export, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(TR.title, { exact: true })).toBeVisible()

  const dir = mkdtempSync(join(tmpdir(), 'memry-export-locale-'))
  try {
    const html = dialog.locator('#format-html')
    const exportButton = dialog.getByRole('button', { name: TR.export, exact: true })
    const exportToasts = page
      .locator('[data-sonner-toast]')
      .filter({ hasText: new RegExp(`${TR.success}|${TR.failed}|${TR.cancelled}`) })
    const errorToasts = page.locator('[data-sonner-toast][data-type="error"]')
    await dialog.locator('label[for="format-html"]').click()
    await expect(html).toHaveAttribute('data-state', 'checked')

    // Cancel the save dialog: nothing written, no toast, the dialog stays open and usable.
    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [] })
    await exportButton.click()
    await expect(exportButton).toBeEnabled()
    // A toast the cancel showed would be up by now.
    await page.waitForTimeout(1_000)
    expect(readdirSync(dir)).toEqual([])
    await expect(exportToasts).toHaveCount(0)
    await expect(errorToasts).toHaveCount(0)
    await expect(page.getByText(TR.cancelled)).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(html).toHaveAttribute('data-state', 'checked')

    // The same dialog then exports, and its success toast is the Turkish one.
    const out = join(dir, 'tr.html')
    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [out] })
    await exportButton.click()
    const success = page.locator('[data-sonner-toast]').filter({ hasText: TR.success })
    await expect(success).toHaveCount(1, { timeout: 15_000 })
    await expect(success).toContainText(out)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(readFileSync(out, 'utf8')).toContain(`<h1 class="note-title">${title}</h1>`)
    await expect(errorToasts).toHaveCount(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
