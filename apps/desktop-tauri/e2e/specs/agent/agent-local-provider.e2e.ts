// Agent chat on the local backend (Step 28, #3545) against a fake OpenAI-compatible server
// (`fake-local-provider.ts`): a message typed while a turn runs waits in the queue and goes out
// when the turn ends, Stop drops the provider request and leaves the conversation usable, and a
// turn cut off at the step limit offers Continue. Setup follows Electron's local case in
// apps/desktop/tests/e2e/agent-chat-create-task.e2e.ts:102-127 (provider settings, the model
// picked under Local, composer and Enter) and its helpers in
// apps/desktop/tests/e2e/utils/agent-chat-helpers.ts:7-58.
import { ensureDayPanelOpen, waitForAppReady, waitForVaultReady } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import {
  FAKE_LOCAL_MODEL,
  HANDOFF_REPLY,
  type FakeLocalProvider,
  startFakeLocalProvider
} from './fake-local-provider'

const AGENT_TIMEOUT_MS = process.env.CI ? 60_000 : 20_000
/** `STEP_LIMIT` of `crates/memry-desktop/src/ai/local_agent/mod.rs`. */
const STEP_LIMIT = 24

function agentChat(page: Page): Locator {
  return page.getByRole('region', { name: 'Agent chat' })
}

function composer(page: Page): Locator {
  return page.getByTestId('agent-composer-input')
}

async function openAgentChat(page: Page): Promise<void> {
  await ensureDayPanelOpen(page)
  const agentTab = page.getByRole('tab', { name: 'Agent', exact: true })
  const enableButton = page.getByRole('button', { name: 'Enable Agent chat' })
  await expect
    .poll(
      async () => {
        await agentTab.click().catch(() => {})
        return (
          (await enableButton.isVisible().catch(() => false)) ||
          (await agentChat(page)
            .isVisible()
            .catch(() => false))
        )
      },
      { timeout: AGENT_TIMEOUT_MS }
    )
    .toBe(true)
  if (await enableButton.isVisible().catch(() => false)) await enableButton.click()
  await expect(agentChat(page)).toBeVisible()
}

/** Points the local provider at the fake server, opens the chat and picks its model. */
async function openLocalChat(page: Page, local: FakeLocalProvider): Promise<void> {
  // Both dismiss the first-run tour, whose overlay and star card take the clicks.
  await waitForAppReady(page)
  await waitForVaultReady(page)
  await invoke(page, 'agent_set_local_provider_settings', {
    input: {
      preset: 'custom',
      baseUrl: local.baseUrl,
      model: FAKE_LOCAL_MODEL,
      allowNonLoopback: false
    }
  })
  await openAgentChat(page)
  await page.getByTestId('agent-model-trigger').click()
  await page.getByTestId('agent-model-submenu-trigger').click()
  await page.getByRole('textbox', { name: /search models/i }).fill(FAKE_LOCAL_MODEL)
  await page.getByRole('menuitem', { name: FAKE_LOCAL_MODEL }).first().click()
  await expect(composer(page)).toBeEnabled()
}

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text)
  await composer(page).press('Enter')
}

const stopButton = (page: Page) =>
  agentChat(page).getByRole('button', { name: 'Stop', exact: true })

test.describe('Agent chat on the local provider', () => {
  let local: FakeLocalProvider | null = null

  test.afterEach(async () => {
    await local?.close()
    local = null
  })

  for (let run = 1; run <= 12; run += 1)
    test(`queues a message behind a running turn, and Stop drops the provider request #${run}`, async ({
      page
    }) => {
      test.slow()
      local = await startFakeLocalProvider()
      const server = local
      await openLocalChat(page, server)
      const chat = agentChat(page)

      await send(page, 'HOLD first')
      await expect.poll(() => server.isHeld('first'), { timeout: AGENT_TIMEOUT_MS }).toBe(true)
      await expect(chat.getByText('Holding first.')).toBeVisible({ timeout: AGENT_TIMEOUT_MS })
      await expect(stopButton(page)).toBeVisible()

      await send(page, 'Queued second')
      const queue = page.getByRole('region', { name: 'Queued messages' })
      await expect(queue.getByText('Queued second')).toBeVisible()
      expect(server.steps.map((step) => step.text)).not.toContain('Queued second')

      server.release('first')
      await expect(chat.getByText('Reply to: Queued second')).toBeVisible({
        timeout: AGENT_TIMEOUT_MS
      })
      await expect(queue).toBeHidden()
      expect(server.steps.map((step) => step.text)).toEqual(['HOLD first', 'Queued second'])

      await send(page, 'HOLD third')
      await expect.poll(() => server.isHeld('third'), { timeout: AGENT_TIMEOUT_MS }).toBe(true)
      await expect(chat.getByText('Holding third.')).toBeVisible({ timeout: AGENT_TIMEOUT_MS })
      await stopButton(page).click()
      await expect.poll(() => server.wasDropped('third'), { timeout: AGENT_TIMEOUT_MS }).toBe(true)
      await expect(stopButton(page)).toBeHidden()

      await send(page, 'After stop')
      await expect(chat.getByText('Reply to: After stop')).toBeVisible({
        timeout: AGENT_TIMEOUT_MS
      })
    })

  test('stops at the step limit with a handoff and continues on Continue', async ({ page }) => {
    test.slow()
    local = await startFakeLocalProvider()
    const server = local
    await openLocalChat(page, server)
    const chat = agentChat(page)

    await send(page, 'LOOP')
    await expect(chat.getByText(HANDOFF_REPLY)).toBeVisible({ timeout: AGENT_TIMEOUT_MS })
    await expect(chat.getByText('Stopped at the step limit.')).toBeVisible()

    const loop = server.steps.filter((step) => step.text === 'LOOP')
    expect(loop).toHaveLength(STEP_LIMIT)
    expect(loop.slice(0, -1).every((step) => step.hasTools && !step.handoff)).toBe(true)
    expect(loop.at(-1)).toMatchObject({
      hasTools: false,
      handoff: true,
      toolResults: STEP_LIMIT - 1
    })

    await chat.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(chat.getByText('Reply to: Continue')).toBeVisible({ timeout: AGENT_TIMEOUT_MS })
    expect(server.steps.at(-1)).toMatchObject({ text: 'Continue', hasTools: true })
  })
})
