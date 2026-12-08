// Agent chat steps for the Tauri specs: the port of Electron's
// apps/desktop/tests/e2e/utils/agent-chat-helpers.ts over the pw-compat adapter, with the
// `window.api.agent.*` and `window.api.tasks.*` calls as the `agent_*` and `tasks_*` commands.
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { IS_CI } from './budgets'
import { ensureDayPanelOpen } from './app-helpers'
import { HarnessError } from './errors'
import { DIAGNOSTICS_DIR } from './page-diagnostics'
import { expect } from './pw-compat/expect'
import type { Locator } from './pw-compat/locator'
import type { Page } from './pw-compat/page'
import { invoke } from './vault-commands'

// The pane is a `<section aria-label>`; pw-compat gives `section` no implicit `region` role, so
// Electron's `getByRole('region', { name: 'Agent chat' })` is this selector here.
const AGENT_CHAT = 'section[aria-label="Agent chat"]'
const AGENT_CHAT_OPEN_TIMEOUT_MS = IS_CI ? 60_000 : 30_000
export const AGENT_TASK_CREATE_TIMEOUT_MS = IS_CI ? 60_000 : 20_000

const STUB_CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), '../fixtures')

/**
 * Puts the stub `claude` and `codex` CLIs of `e2e/fixtures` first on the PATH of every app this
 * worker spawns. The app finds and runs an agent CLI on its own process PATH, which it inherits
 * from the harness (`spawnApp`); a control file `extraEnv` reaches only `LaunchEnv`. Windows
 * finds the `.cmd` shims beside the scripts, as on an npm install.
 */
export function useStubClis(): void {
  const current = process.env.PATH ?? ''
  if (current.split(delimiter).includes(STUB_CLI_DIR)) return
  process.env.PATH = `${STUB_CLI_DIR}${delimiter}${current}`
}

export async function openAgentChat(page: Page): Promise<void> {
  await ensureDayPanelOpen(page)

  const agentTab = page.getByRole('tab', { name: 'Agent', exact: true })
  const enableButton = page.getByRole('button', { name: 'Enable Agent chat' })
  const agentChat = page.locator(AGENT_CHAT)
  await expect
    .poll(
      async () => {
        await agentTab.click().catch(() => {})
        return (
          (await enableButton.isVisible().catch(() => false)) ||
          (await agentChat.isVisible().catch(() => false))
        )
      },
      { timeout: AGENT_CHAT_OPEN_TIMEOUT_MS }
    )
    .toBe(true)

  if (await enableButton.isVisible().catch(() => false)) {
    await enableButton.click()
  }
  await expect(agentChat).toBeVisible()
}

export function getAgentComposer(page: Page): Locator {
  return page.getByTestId('agent-composer-input')
}

/** What holds the keyboard focus: its test id, else its tag and class. */
function focusedElement(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement
    if (!el) return 'none'
    return (
      el.getAttribute('data-testid') ?? `${el.tagName.toLowerCase()}.${el.className.slice(0, 80)}`
    )
  })
}

/**
 * Focuses the composer as a user does, with a click, and waits until it holds the keyboard focus:
 * a WebDriver key goes to the focused element, so a key sent before then lands elsewhere.
 */
export async function focusAgentComposer(page: Page): Promise<void> {
  await getAgentComposer(page).click()
  await expect.poll(() => focusedElement(page)).toBe('agent-composer-input')
}

/**
 * Records every keydown and beforeinput the page gets from now on: the key or input type, its
 * target's test id or tag, and whether a listener prevented it. Read with {@link keyTrace}.
 */
export async function traceComposerKeys(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __memryE2eKeys?: string[] }
    const log: string[] = []
    w.__memryE2eKeys = log
    const record = (event: Event, what: string): void => {
      const target = event.target instanceof Element ? event.target : null
      const name = target?.getAttribute('data-testid') ?? target?.tagName.toLowerCase() ?? 'none'
      // After every other listener has run, so `defaultPrevented` is final.
      setTimeout(() => log.push(`${what}@${name}${event.defaultPrevented ? '!prevented' : ''}`), 0)
    }
    window.addEventListener('keydown', (event) => record(event, event.key), { capture: true })
    window.addEventListener('beforeinput', (event) => record(event, event.inputType), {
      capture: true
    })
  })
}

/** The events {@link traceComposerKeys} saw, the focus and the composer's editable state. */
export async function keyTrace(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const w = window as unknown as { __memryE2eKeys?: string[] }
      const composer = document.querySelector('[data-testid="agent-composer-input"]')
      const active = document.activeElement
      return [
        `events: ${(w.__memryE2eKeys ?? []).join(' ') || 'none'}`,
        `focus: ${active?.getAttribute('data-testid') ?? active?.tagName.toLowerCase() ?? 'none'}`,
        `hasFocus: ${document.hasFocus()}`,
        `composer contenteditable: ${composer?.getAttribute('contenteditable') ?? 'missing'}`
      ].join('; ')
    })
    .catch((error: unknown) => `key trace failed: ${String(error)}`)
}

/** Types `text` into the composer and sends it with Enter, which clears the composer. */
export async function sendAgentPrompt(page: Page, text: string): Promise<void> {
  const composer = getAgentComposer(page)
  await expect(composer).toBeEnabled()
  await composer.fill(text)
  await focusAgentComposer(page)
  await traceComposerKeys(page)
  await page.keyboard.press('Enter')
  await expect(composer)
    .toHaveText('')
    .catch(async (error: unknown) => {
      throw new HarnessError(
        `${error instanceof Error ? error.message : String(error)}\n${await keyTrace(page)}`
      )
    })
}

/** Picks a model from the composer's settings menu, narrowed by the model search box. */
export async function selectAgentModel(
  page: Page,
  query: string,
  name: RegExp | string
): Promise<void> {
  await page.getByTestId('agent-model-trigger').click()
  await page.getByTestId('agent-model-submenu-trigger').click()
  await page.getByRole('textbox', { name: /search models/i }).fill(query)
  await page.getByRole('menuitem', { name }).first().click()
}

export async function enableManualAgentToolApproval(page: Page): Promise<void> {
  await invoke(page, 'agent_set_preferences', { input: { toolApprovalMode: 'ask' } })
}

export async function approveAgentToolCall(page: Page, toolName: string | RegExp): Promise<void> {
  const agentChat = page.locator(AGENT_CHAT)
  // The individual call (`agent-tool-call`), not a group summary row with the same label. Its
  // text is the label and the sr-only status, as its accessible name is.
  const toolCall = agentChat.getByTestId('agent-tool-call').filter({ hasText: toolName })
  await expect(toolCall)
    .toBeVisible({ timeout: 20_000 })
    .catch(async (error: unknown) => {
      // The pane's text is the stub turn's, never vault content.
      const shot = join(DIAGNOSTICS_DIR, `agent-tool-call-${Date.now()}.png`)
      await page.screenshot({ path: shot }).catch(() => {})
      const text = await agentChat.textContent().catch(() => null)
      throw new HarnessError(
        `${error instanceof Error ? error.message : String(error)}\nagent chat: ${text?.slice(0, 800)}\nscreenshot: ${shot}`
      )
    })
  // A call awaiting approval opens itself, so a blind click would fold the decision row away.
  if ((await toolCall.getAttribute('aria-expanded')) !== 'true') await toolCall.click()
  // "Allow once" on a plain argument card ("Apply once" for updates); "Apply" on a write with a
  // change preview, disabled until the preview has loaded, which `click` waits out.
  await agentChat.getByRole('button', { name: /^(Allow once|Apply once|Apply)$/ }).click()
}

/** Whether a task titled `title` exists, through `tasks_list` as `window.api.tasks.list`. */
export async function hasTaskTitled(page: Page, title: string): Promise<boolean> {
  const result = await invoke<{ tasks: Array<{ title: string }> }>(page, 'tasks_list', {
    input: { limit: 100 }
  })
  return result.tasks.some((task) => task.title === title)
}
