// Live language switch, RTL document attributes, the native menu rebuilt in the new language and
// the toast surface after a switch. Ported from Electron's `i18n.e2e.ts` (#3517) with its
// assertions. Electron sent `settings:openSection` from main; here `e2e_emit` sends the
// `settings-open-section-event` the Rust shell sends, and `e2e_menu_tree` reads the native menu
// that Electron read through `Menu.getApplicationMenu()`.
import { waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { test, expect } from '../../harness/empty-vault'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp } from '../../harness/tauri-lifecycle'

interface MenuNode {
  label: string
}

async function openGeneralSettings(
  app: TauriApp,
  page: Page,
  expectedLanguageLabel = 'Language'
): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)

  const languageLabel = page.getByText(expectedLanguageLabel, { exact: true })
  // As Electron did: ask again until the section shows, since the first request can land before
  // the shell's listener mounts.
  await expect
    .poll(
      async () => {
        await invokeTest(app, 'e2e_emit', {
          event: 'settings-open-section-event',
          payload: { section: 'general' }
        })
        return languageLabel.isVisible().catch(() => false)
      },
      { timeout: 15_000 }
    )
    .toBe(true)
  await expect(languageLabel).toBeVisible()
}

// Radix Select focuses the selected option once the list is placed, and a scroll button that
// mounts later scrolls the focused option back into view. A click aimed at an option further down
// (Türkçe) landed on what that scroll moved under the pointer: CI switched to Ελληνικά. The
// option is focused and chosen with Enter, which does not depend on where the list scrolled.
async function chooseLanguage(page: Page, nativeName: string): Promise<void> {
  await page.locator('#language-select').click()
  await expect(page.locator('[role="option"][data-state="checked"]')).toBeFocused()
  const option = page.getByRole('option', { name: nativeName })
  await option.focus()
  await expect(option).toBeFocused()
  await page.keyboard.press('Enter')
}

test.describe('i18n', () => {
  test('switches language live', async ({ app, page }) => {
    await openGeneralSettings(app, page)

    await chooseLanguage(page, 'Türkçe')

    await expect(page.getByText('Dil', { exact: true })).toBeVisible()
    await expect(page.getByText(/Dil .* olarak değiştirildi/)).toBeVisible()
  })

  test('applies RTL document attributes for Arabic', async ({ app, page }) => {
    await openGeneralSettings(app, page)

    await chooseLanguage(page, 'العربية')

    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
    await expect(page.getByText('اللغة', { exact: true })).toBeVisible()

    const labelBox = await page.getByText('اللغة', { exact: true }).boundingBox()
    const triggerBox = await page.locator('#language-select').boundingBox()

    expect(labelBox).not.toBeNull()
    expect(triggerBox).not.toBeNull()

    const separatedHorizontally =
      triggerBox!.x + triggerBox!.width <= labelBox!.x ||
      labelBox!.x + labelBox!.width <= triggerBox!.x
    expect(separatedHorizontally).toBe(true)
  })

  test('rebuilds native menu in new language', async ({ app, page }) => {
    await openGeneralSettings(app, page)

    await chooseLanguage(page, 'Türkçe')
    await expect(page.getByText('Dil', { exact: true })).toBeVisible()

    // The Rust shell rebuilds the menu on the locale change it hears; poll for the rebuild.
    await expect
      .poll(async () =>
        (await invokeTest<MenuNode[]>(app, 'e2e_menu_tree')).map((item) => item.label)
      )
      .toContain('Dosya')
  })

  test('flips a migrated common-namespace string after switching', async ({ app, page }) => {
    await openGeneralSettings(app, page)

    await chooseLanguage(page, 'Türkçe')
    await expect(page.getByText('Dil', { exact: true })).toBeVisible()

    // Leave Settings (Escape) and check a string in the app shell.
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-view')).toHaveCount(0)

    // WindowControls' search button uses aria-label={t('action.search')} from common.json.
    // Turkish maps to "Ara".
    await expect(page.getByRole('button', { name: 'Ara', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0)
  })

  // Electron read `system:notification.reminder.note` ("Note reminder") and
  // `system:dialog.exportPdf.title` ("Export as PDF") through the `translateInMain` hook.
  test.skip('main-process system namespace renders in English by default (needs the e2e_translate_in_main command)', async () => {})

  test('toasts surface renders post locale switch (Phase G burn-down)', async ({ app, page }) => {
    // Every migrated toast string shares the Sonner surface and the i18next runtime; the
    // language-change confirmation toast goes through the same path.
    await openGeneralSettings(app, page)

    await chooseLanguage(page, 'Türkçe')

    const sonnerToast = page.locator('[data-sonner-toast]').first()
    await expect(sonnerToast).toBeVisible({ timeout: 3000 })
    await expect(page.getByText(/Dil .* olarak değiştirildi/)).toBeVisible()
  })
})
