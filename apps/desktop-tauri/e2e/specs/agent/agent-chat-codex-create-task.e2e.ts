// A Codex turn creates a task through the approval gate (Electron's
// apps/desktop/tests/e2e/agent-chat-codex-create-task.e2e.ts:62-96). The stub `codex` of
// `e2e/fixtures` (`codex.cmd` on Windows) calls `vault_create_task` on the app's MCP server with
// the turn's grant, so the task lands only once the card is approved.
import {
  AGENT_TASK_CREATE_TIMEOUT_MS,
  approveAgentToolCall,
  enableManualAgentToolApproval,
  getAgentComposer,
  hasTaskTitled,
  openAgentChat,
  selectAgentModel,
  useStubClis
} from '../../harness/agent-chat'
import {
  createNote,
  navigateTo,
  showAllTasksScope,
  waitForAppReady,
  waitForVaultReady
} from '../../harness/app-helpers'
import { test, expect } from '../../harness/test'

useStubClis()

test.describe('Agent chat Codex create-task flow', () => {
  test('creates a task through the Codex approval gate from an active note', async ({ page }) => {
    await waitForAppReady(page)
    await waitForVaultReady(page)
    await createNote(page, 'Agent source note', 'Remember to buy milk after work.')
    await enableManualAgentToolApproval(page)

    await openAgentChat(page)
    // `gpt-5` narrows the list to Codex's own models, so the first row left is a Codex one.
    await selectAgentModel(page, 'gpt-5', /^GPT-5/i)

    const composer = getAgentComposer(page)
    await expect(composer).toBeEnabled()
    await composer.fill('Create a task from the current note')
    await composer.press('Enter')

    await approveAgentToolCall(page, /Creating task.*Awaiting approval/i)

    await expect
      .poll(() => hasTaskTitled(page, 'Buy milk'), { timeout: AGENT_TASK_CREATE_TIMEOUT_MS })
      .toBe(true)

    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await expect(page.getByRole('button', { name: 'Task: Buy milk' })).toBeVisible()
  })
})
