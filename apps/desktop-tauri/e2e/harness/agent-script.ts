// Agent chat driven by the scripted Claude CLI of `e2e/fixtures/agent-script`: each turn calls
// the vault tools a spec lists, so a spec decides what the agent writes and the app decides what
// asks. The helpers follow Electron's `tests/e2e/utils/agent-chat-helpers.ts`.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ensureDayPanelOpen } from './app-helpers'
import { HarnessError } from './errors'
import { expect } from './pw-compat/expect'
import type { Locator } from './pw-compat/locator'
import type { Page } from './pw-compat/page'
import { invoke } from './vault-commands'

const SCRIPT_CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/agent-script')
/** Uploaded by CI with the junit files (`e2e-results-*`), as `page-diagnostics.ts` does. */
const DIAGNOSTICS_DIR = fileURLToPath(
  new URL('../../test-results/e2e/diagnostics', import.meta.url)
)
const AGENT_CHAT_OPEN_TIMEOUT_MS = process.env.CI ? 60_000 : 30_000
/** A turn spawns the CLI, which waits out the MCP server's start on a cold app. */
export const AGENT_TURN_TIMEOUT_MS = process.env.CI ? 90_000 : 30_000

export interface ScriptedCall {
  tool: string
  args: Record<string, unknown>
}

/** Writes the calls of the next turn, reported under `label`. */
export type AgentScript = (label: string, calls: ScriptedCall[]) => void

/**
 * Puts the scripted CLI first on the PATH the app is spawned with, and returns the writer of the
 * next turn's calls. Call it at the top of a spec file: WebdriverIO runs each file in its own
 * worker, and the app inherits this worker's environment (`harness/app-process.ts`), which the
 * CLI then inherits from the app.
 */
export function useScriptedAgent(): AgentScript {
  const file = join(mkdtempSync(join(tmpdir(), 'memry-e2e-agent-script-')), 'turn.json')
  writeFileSync(file, JSON.stringify({ label: 'idle', calls: [] }))
  process.env.PATH = `${SCRIPT_CLI_DIR}${delimiter}${process.env.PATH ?? ''}`
  process.env.MEMRY_E2E_AGENT_SCRIPT = file
  return (label, calls) => writeFileSync(file, JSON.stringify({ label, calls }))
}

export type ToolApprovalMode = 'ask' | 'always_accept'

export async function setToolApprovalMode(page: Page, mode: ToolApprovalMode): Promise<void> {
  await invoke(page, 'agent_set_preferences', { input: { toolApprovalMode: mode } })
}

/** The vault's standing approvals, as Settings lists them. */
export async function vaultTrustList(page: Page): Promise<string[]> {
  return (await invoke<{ tools: string[] }>(page, 'agent_get_tool_grants')).tools
}

export async function grantVaultTrust(page: Page, tools: string[]): Promise<void> {
  await invoke(page, 'agent_edit_trust_list', { request: { add: tools, scope: 'vault' } })
}

export function agentChat(page: Page): Locator {
  return page.locator('section[aria-label="Agent chat"]')
}

/** Electron's `openAgentChat`: the Agent tab of the day panel, past the one-time disclosure. */
export async function openAgentChat(page: Page): Promise<void> {
  await ensureDayPanelOpen(page)
  const agentTab = page.getByRole('tab', { name: 'Agent', exact: true })
  const enable = page.getByRole('button', { name: 'Enable Agent chat' })
  const composer = page.getByTestId('agent-composer-input')
  let clickError = ''
  await expect
    .poll(
      async () => {
        await agentTab.click().catch((error: unknown) => {
          clickError = String(error)
        })
        return (
          (await enable.isVisible().catch(() => false)) ||
          (await composer.isVisible().catch(() => false))
        )
      },
      { timeout: AGENT_CHAT_OPEN_TIMEOUT_MS }
    )
    .toBe(true)
    .catch(async (error: unknown) => {
      throw new HarnessError(
        `the agent chat did not open: ${String(error)}; last tab click: ${clickError}; ` +
          (await chatDiagnostics(page)),
        { cause: error }
      )
    })
  if (await enable.isVisible().catch(() => false)) await enable.click()
  await expect(composer).toBeVisible({ timeout: AGENT_CHAT_OPEN_TIMEOUT_MS })
}

/** The tabs and the right sidebar's text and a screenshot, for a chat that never opened. */
async function chatDiagnostics(page: Page): Promise<string> {
  const shot = join(DIAGNOSTICS_DIR, `agent-chat-${Date.now()}.png`)
  const screenshot = await page.screenshot({ path: shot }).then(
    () => shot,
    (error: unknown) => `screenshot failed: ${String(error)}`
  )
  const state = await page
    .evaluate(() => ({
      tabs: [...document.querySelectorAll('[role="tab"]')].map(
        (tab) =>
          `${tab.getAttribute('aria-label') ?? tab.textContent}:${tab.getAttribute('aria-selected')}`
      ),
      sidebar: (
        document.querySelector('[data-slot="day-panel-inner"]')?.textContent ?? '<no day panel>'
      ).slice(0, 400)
    }))
    .catch((error: unknown) => `state failed: ${String(error)}`)
  return `${JSON.stringify(state)}; screenshot ${screenshot}`
}

/** Starts a turn that runs `calls`; the CLI reports their outcomes under `label`. */
export async function runTurn(
  page: Page,
  script: AgentScript,
  label: string,
  calls: ScriptedCall[]
): Promise<void> {
  script(label, calls)
  const composer = page.getByTestId('agent-composer-input')
  await composer.fill(`Run ${label}`)
  await composer.press('Enter')
  await expect(agentChat(page)).toContainText(`Running ${label}.`, {
    timeout: AGENT_TURN_TIMEOUT_MS
  })
}

/** Waits for the CLI to report the call of `tool` in turn `label` as written. */
export async function expectWritten(page: Page, label: string, tool: string): Promise<void> {
  await expect(agentChat(page)).toContainText(`${label} ${tool}: ok`, {
    timeout: AGENT_TURN_TIMEOUT_MS
  })
}

/** Waits for the CLI to report the call of `tool` in turn `label` as denied by the user. */
export async function expectDenied(page: Page, label: string, tool: string): Promise<void> {
  await expect(agentChat(page)).toContainText(
    new RegExp(`${label} ${tool}: .*User denied request`),
    { timeout: AGENT_TURN_TIMEOUT_MS }
  )
}

/** The tool row of a call that waits on the user. */
export function awaitingCall(page: Page): Locator {
  return agentChat(page).getByTestId('agent-tool-call').filter({ hasText: 'Awaiting approval' })
}

/** The conversation menu's "New conversation", folded into "More agent actions" on Windows. */
export async function newConversation(page: Page): Promise<void> {
  const direct = page.getByRole('button', { name: 'New conversation', exact: true })
  if (await direct.isVisible().catch(() => false)) {
    await direct.click()
  } else {
    await page.getByRole('button', { name: 'More agent actions' }).click()
    await page.getByRole('menuitem', { name: 'New conversation' }).click()
  }
  await expect(agentChat(page)).not.toContainText('Running ')
}
