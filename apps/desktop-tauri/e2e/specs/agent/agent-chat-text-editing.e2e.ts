// Select all, copy, cut and paste in the agent composer (Electron's
// apps/desktop/tests/e2e/agent-chat-text-editing.e2e.ts:45-75). Select all is the Mod+A key, which
// the composer's editor binds. A WebDriver key is synthetic and runs no native edit command, so
// copy and cut run the webview's `copy` and `cut` commands (what the Edit menu's Copy and Cut
// and the composer's context menu run), and paste runs the webview's own paste command
// (`e2e_webview_paste`). The OS clipboard is read and written with `e2e_clipboard_*`.
import {
  focusAgentComposer,
  getAgentComposer,
  keyTrace,
  openAgentChat,
  traceComposerKeys
} from '../../harness/agent-chat'
import { HarnessError } from '../../harness/errors'
import { waitForAppReady, waitForVaultReady } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import { withOsClipboard } from '../../harness/os-clipboard'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

/** Runs the webview's `copy` or `cut` command on the focused composer. */
async function editCommand(page: Page, command: 'copy' | 'cut'): Promise<void> {
  const ran = await page.evaluate(
    // oxlint-disable-next-line typescript/no-deprecated -- execCommand is the only way to run the webview's own copy and cut from script
    (name: string) => document.execCommand(name),
    command
  )
  expect(ran).toBe(true)
}

test.describe('Agent chat prompt native text editing', () => {
  test('supports select all, copy, cut, and paste in the composer', async ({ app, page }) => {
    await waitForAppReady(page)
    await waitForVaultReady(page)

    await openAgentChat(page)

    const composer = getAgentComposer(page)
    await expect(composer).toBeEnabled()

    await composer.fill('first prompt')
    await focusAgentComposer(page)
    await traceComposerKeys(page)
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.type('replacement prompt')
    await expect(composer)
      .toHaveText('replacement prompt')
      .catch(async (error: unknown) => {
        throw new HarnessError(
          `${error instanceof Error ? error.message : String(error)}\n${await keyTrace(page)}`
        )
      })

    await withOsClipboard(async () => {
      await page.keyboard.press(`${MOD}+a`)
      await editCommand(page, 'copy')
      await expect
        .poll(() => invokeTest<string | null>(app, 'e2e_clipboard_read'))
        .toBe('replacement prompt')

      await editCommand(page, 'cut')
      await expect(composer).toHaveText('')

      await invokeTest(app, 'e2e_clipboard_write', { text: 'pasted prompt' })
      await invokeTest(app, 'e2e_webview_paste')
      await expect(composer).toHaveText('pasted prompt')
    })
  })
})
