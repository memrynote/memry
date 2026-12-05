// Port of apps/desktop/tests/e2e/update-notice-focus.e2e.ts. A downloaded update is the loudest
// thing the quiet update flow does: the settings gear gets a badge and nothing else moves, so a
// template being written keeps its tab, its focus and its characters.
import { appReady } from '../../harness/app-ready'
import { SELECTORS } from '../../harness/app-helpers'
import { typeInEditor } from '../../harness/editor'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

test.use({ extraEnv: { MEMRY_TEST_UPDATER: 'scripted' } })

async function persistedBody(page: Page, name: string): Promise<string | null> {
  const listed = await invoke<Array<{ id: string; name: string }>>(page, 'templates_list')
  const match = listed.find((template) => template.name === name)
  if (!match) return null
  const template = await invoke<{ content: string } | null>(page, 'templates_get', {
    id: match.id
  })
  return template?.content ?? null
}

test('a surfaced release does not steal focus from, or discard, a template being written', async ({
  app,
  page
}) => {
  await appReady(page)
  await invoke(page, 'updater_set_auto_download', { enabled: true })
  // The startup check runs as the window shows; scripting before it ended would hand it the step.
  await expect
    .poll(async () => {
      const state = await invoke<{ lastCheckedAt: number | null; status: string }>(
        page,
        'updater_get_state'
      )
      return state.lastCheckedAt !== null && state.status !== 'checking'
    })
    .toBe(true)
  await invokeTest(app, 'e2e_updater_script', {
    steps: [
      {
        kind: 'available',
        version: '2026.1101.1',
        notesHtml: '<h2>Fixes</h2><p>Release v2026-11-01</p>'
      }
    ]
  })

  const templateName = `Weekly Review ${Date.now()}`
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  // Settings › Editor holds the Templates section.
  await page.getByRole('button', { name: 'Editor', exact: true }).click()
  await page.getByRole('button', { name: 'New template', exact: true }).click()

  // The title field only commits on blur, so Enter is what sets the name and enables Create.
  await page.getByPlaceholder('Template name').fill(templateName)
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Create Template', exact: true }).click()

  const editor = page.locator(SELECTORS.noteEditor).first()
  await editor.waitFor({ state: 'visible', timeout: 10_000 })
  await editor.click()
  // Key actions put no text into a contenteditable; the browser's insertText does.
  await typeInEditor(page, 'Wins and blockers')

  const tabsBefore = await page.locator(SELECTORS.tab).count()

  // Surface the release straight after typing, while the body is still inside the editor's
  // markdown debounce and the template's save debounce; auto download takes it to `downloaded`.
  await invoke(page, 'updater_check_for_updates')

  // The release surfaces as a badge on the footer-dock gear; nothing here opens its popover.
  await expect(page.getByRole('button', { name: /Update ready/ })).toBeVisible({ timeout: 20_000 })

  // The announcement stays in the sidebar: no tab opened, nothing took focus.
  expect(await page.locator(SELECTORS.tab).count()).toBe(tabsBefore)
  await expect(page.locator(SELECTORS.activeTab)).toHaveAttribute('aria-label', templateName)
  await expect(editor).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await expect
    .poll(() => persistedBody(page, templateName), { timeout: 10_000 })
    .toContain('Wins and blockers')
})
