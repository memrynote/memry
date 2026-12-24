// The General settings section and its language picker, as a user switches the app's language
// (`specs/shell/i18n.e2e.ts`, `specs/notes/note-export-dialog-locale.e2e.ts`).
import { waitForAppReady } from './app-helpers'
import { appReady } from './app-ready'
import { invokeTest } from './invoke-test'
import { expect } from './pw-compat/expect'
import type { Page } from './pw-compat/page'
import type { TauriApp } from './tauri-lifecycle'

/** Opens Settings on General and waits for the label `expectedLanguageLabel` to show. */
export async function openGeneralSettings(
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
export async function chooseLanguage(page: Page, nativeName: string): Promise<void> {
  await page.locator('#language-select').click()
  await expect(page.locator('[role="option"][data-state="checked"]')).toBeFocused()
  const option = page.getByRole('option', { name: nativeName })
  await option.focus()
  await expect(option).toBeFocused()
  await page.keyboard.press('Enter')
}
