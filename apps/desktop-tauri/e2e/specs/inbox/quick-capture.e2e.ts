// Electron's `quick-capture.e2e.ts` (Step 27, #3544). `triggerQuickCaptureShortcutForE2E` is
// `e2e_fire_global_capture`, the handler a press of the shortcut runs, and the window it opens is
// the WebDriver window `quick-capture`. `getQuickCaptureShortcutRegistrationForE2E` is
// `e2e_global_shortcut_state`, which reports the shortcut held but not that the fallback was tried.
import { invokeTest } from '../../harness/invoke-test'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'
import { ready, uniqueLabel } from '../tasks/task-specs'
import type { InboxItem } from './inbox-specs'

const MOD_KEY = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
const PLACEHOLDER = 'Capture anything...'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

interface ShortcutState {
  configured: string | null
  fallback: boolean
  presses: number
}

interface AppWindow {
  label: string
  visible: boolean
  focused: boolean
}

/** Waits for the quick capture window to show; a timeout names the states it went through. */
async function waitForQuickCapture(app: TauriApp): Promise<void> {
  const states: string[] = []
  const shown = await pollUntil(
    async () => {
      const windows = await invokeTest<AppWindow[]>(app, 'e2e_windows')
      const window = windows.find((candidate) => candidate.label === 'quick-capture')
      const state = window ? `visible=${window.visible},focused=${window.focused}` : 'absent'
      if (states.at(-1) !== state) states.push(state)
      return window?.visible === true
    },
    { timeoutMs: 30_000 }
  )
  if (!shown) throw new Error(`quick capture never showed; its states: ${states.join(' > ')}`)
}

test.describe('Quick Capture E2E', () => {
  test('opens the global-shortcut window and submits text to Inbox', async ({ app, page }) => {
    await ready(page)

    // Electron's `shortcut: 'CommandOrControl+Shift+Space'`: with no configured binding, the
    // fallback is the shortcut. Its `fallbackAttempted` is the skipped case below.
    await expect
      .poll(
        async () => (await invokeTest<ShortcutState>(app, 'e2e_global_shortcut_state')).configured
      )
      .toBeNull()

    await invokeTest(app, 'e2e_fire_global_capture')
    await waitForQuickCapture(app)
    const windows = app.executor as unknown as WindowSwitcher
    await windows.switchToWindow('quick-capture')
    await expect(page.getByPlaceholder(PLACEHOLDER)).toBeVisible()
    // The window fills the input from the clipboard, then focuses it: a fill before that is lost.
    await expect
      .poll(() =>
        page.evaluate(
          (placeholder) => document.activeElement?.getAttribute('placeholder') === placeholder,
          PLACEHOLDER
        )
      )
      .toBe(true)

    const content = uniqueLabel('Quick Capture Inbox')
    await page.getByPlaceholder(PLACEHOLDER).fill(content)
    // Electron presses Mod+Enter. The WebDriver sends Enter without the held
    // modifier, so the chord is a key event in the page (as `keyboard-shortcuts.e2e.ts` does).
    await page.evaluate((modifier) => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
          ...modifier
        })
      )
    }, MOD_KEY)

    // The window answers the capture before it closes: its input gives way to the success view.
    // Until then the input says what the window holds, for a capture that never answers.
    let held = ''
    const answered = await pollUntil(
      async () => {
        try {
          const input = await page.evaluate((placeholder) => {
            const box = document.querySelector<HTMLTextAreaElement>(
              `textarea[placeholder="${placeholder}"]`
            )
            return box ? `${box.value} | ${document.body.innerText.slice(0, 300)}` : null
          }, PLACEHOLDER)
          if (input === null) return true
          held = input
          return false
        } catch {
          return true // the window has closed
        }
      },
      { timeoutMs: 20_000 }
    )
    if (!answered) throw new Error(`quick capture never answered the capture; it holds: ${held}`)

    // The main window reads the Inbox.
    await windows.switchToWindow('main')
    await expect
      .poll(
        async () => {
          const result = await invoke<{ items: InboxItem[] }>(page, 'inbox_list', {
            input: { limit: 20 }
          })
          return result.items.some(
            (item) => item.title.includes(content) || item.content?.includes(content)
          )
        },
        { timeout: 20_000 }
      )
      .toBe(true)
  })

  // Electron polls `fallbackAttempted: true`. `e2e_global_shortcut_state` answers only whether the
  // fallback is held, which another app of a parallel run can take on a shared desktop.
  test.skip('the fallback shortcut registration is attempted (needs fallbackAttempted in e2e_global_shortcut_state)', () => {})
})
