// Standing approvals of agent writes. "Always allow" has two scopes: this chat (dies with the
// conversation) and this vault (outlives it, listed in Settings); a delete is never trusted.
// Electron has no e2e spec for it; the behaviour is Electron's: the card's menu offers both
// scopes and says deletes always ask, and a delete card has no menu
// (`apps/desktop/src/renderer/src/agent-chat/messages/approval-actions.tsx:86-131`,
// `tool-call-message.tsx:36,279`); `allow_always` records the tool on the conversation or the
// vault (`electron-final:src/main/agent/runtime/runtime.ts:216-219`); the gate skips the card for
// a trusted tool and never for a delete (`electron-final:src/main/agent/runtime/permission-gate.ts:49-68`).
// Tauri-only, per Kaan (#3545): a delete asks in auto-accept mode too (#5143), and a canvas
// element edit with `delete: true` and a card removal are deletes (Kaan, 7 Dec, #7274 and #7281;
// `crates/memry-desktop/src/agent/runtime/gate.rs`).
import {
  AGENT_TURN_TIMEOUT_MS,
  agentChat,
  awaitingCall,
  expectDenied,
  expectWritten,
  grantVaultTrust,
  newConversation,
  openAgentChat,
  runTurn,
  setToolApprovalMode,
  useScriptedAgent,
  vaultTrustList
} from '../../harness/agent-script'
import { waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { setSpatialCanvasFlag } from '../../harness/canvas'
import type { Page } from '../../harness/pw-compat/page'
import { createTask, createTaskProject, taskTitle } from '../../harness/tasks'
import { expect, test } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const script = useScriptedAgent()

async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

async function taskTitles(page: Page): Promise<string[]> {
  const result = await invoke<{ tasks: { title: string }[] }>(page, 'tasks_list', { input: {} })
  return result.tasks.map((task) => task.title)
}

const createTaskCall = (title: string) => ({ tool: 'vault_create_task', args: { title } })

function cardButton(page: Page, name: string) {
  return agentChat(page).getByRole('button', { name, exact: true })
}

/** Answers the waiting card with "Always allow" at `scope`. */
async function allowAlways(page: Page, scope: 'this chat' | 'this vault'): Promise<void> {
  await expect(awaitingCall(page)).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
  await cardButton(page, 'Always allow').click()
  await expect(page.getByRole('menuitem', { name: /Deletes always ask/ })).toBeVisible()
  await page.getByRole('menuitem', { name: new RegExp(`Always allow in ${scope}`) }).click()
}

/** A delete card: waiting, previewed as a delete, and with no standing approval on offer. */
async function expectDeleteCard(page: Page): Promise<void> {
  await expect(awaitingCall(page)).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
  await expect(agentChat(page)).toContainText('The agent wants to delete')
  await expect(cardButton(page, 'Apply')).toBeEnabled()
  await expect(cardButton(page, 'Always allow')).toHaveCount(0)
}

test.describe('Agent always-allow scopes', () => {
  test('always allow in this chat covers later calls in that chat only', async ({ page }) => {
    await ready(page)
    await setToolApprovalMode(page, 'ask')
    await openAgentChat(page)

    await runTurn(page, script, 'chat-1', [createTaskCall('Chat trust one')])
    await allowAlways(page, 'this chat')
    await expectWritten(page, 'chat-1', 'vault_create_task')

    // Nobody answers a card in this turn, so its write lands only if nothing asked.
    await runTurn(page, script, 'chat-2', [createTaskCall('Chat trust two')])
    await expectWritten(page, 'chat-2', 'vault_create_task')
    expect(await vaultTrustList(page)).not.toContain('vault_create_task')

    await newConversation(page)
    await runTurn(page, script, 'chat-3', [createTaskCall('Chat trust three')])
    await expect(awaitingCall(page)).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
    await cardButton(page, 'Reject').click()
    await expectDenied(page, 'chat-3', 'vault_create_task')

    const titles = await taskTitles(page)
    expect(titles).toContain('Chat trust one')
    expect(titles).toContain('Chat trust two')
    expect(titles).not.toContain('Chat trust three')
  })

  test('always allow in this vault outlives the chat', async ({ page }) => {
    await ready(page)
    await setToolApprovalMode(page, 'ask')
    await openAgentChat(page)

    await runTurn(page, script, 'vault-1', [createTaskCall('Vault trust one')])
    await allowAlways(page, 'this vault')
    await expectWritten(page, 'vault-1', 'vault_create_task')
    await expect.poll(() => vaultTrustList(page)).toContain('vault_create_task')

    await newConversation(page)
    await runTurn(page, script, 'vault-2', [createTaskCall('Vault trust two')])
    await expectWritten(page, 'vault-2', 'vault_create_task')

    const titles = await taskTitles(page)
    expect(titles).toContain('Vault trust one')
    expect(titles).toContain('Vault trust two')
  })
})

test.describe('Agent deletes always ask', () => {
  test('a task delete asks when trusted, and in auto-accept mode', async ({ page }) => {
    await ready(page)
    const project = await createTaskProject(page, 'Agent trust')
    const taskId = await createTask(page, project, 'Keep me unless approved')
    // A standing approval of a delete, as an old grant or a hand-edited config could hold.
    await grantVaultTrust(page, ['vault_delete_task'])
    await setToolApprovalMode(page, 'ask')
    await openAgentChat(page)

    const deleteCall = { tool: 'vault_delete_task', args: { id: taskId } }
    await runTurn(page, script, 'delete-1', [deleteCall])
    await expectDeleteCard(page)
    await cardButton(page, 'Reject').click()
    await expectDenied(page, 'delete-1', 'vault_delete_task')
    expect(await taskTitle(page, taskId)).toBe('Keep me unless approved')

    await setToolApprovalMode(page, 'always_accept')
    await runTurn(page, script, 'delete-2', [deleteCall])
    await expectDeleteCard(page)
    await cardButton(page, 'Apply').click()
    await expectWritten(page, 'delete-2', 'vault_delete_task')
    await expect.poll(() => taskTitle(page, taskId)).toBeNull()
  })

  test('a canvas element delete and a card removal ask even when trusted', async ({ page }) => {
    await ready(page)
    await setSpatialCanvasFlag(page, true)
    const canvas = await invoke<{ id: string }>(page, 'canvas_create', {
      input: { title: 'Agent trust canvas' }
    })
    await grantVaultTrust(page, ['vault_edit_canvas_elements', 'vault_remove_canvas_item'])
    await setToolApprovalMode(page, 'always_accept')
    await openAgentChat(page)

    await runTurn(page, script, 'canvas-1', [
      {
        tool: 'vault_edit_canvas_elements',
        args: { canvas_id: canvas.id, edits: [{ elementId: 'agent-card', delete: true }] }
      }
    ])
    await expectDeleteCard(page)
    await cardButton(page, 'Reject').click()
    await expectDenied(page, 'canvas-1', 'vault_edit_canvas_elements')

    await runTurn(page, script, 'canvas-2', [
      {
        tool: 'vault_remove_canvas_item',
        args: { canvas_id: canvas.id, entity_type: 'note', entity_id: 'agent-card' }
      }
    ])
    await expectDeleteCard(page)
    await cardButton(page, 'Reject').click()
    await expectDenied(page, 'canvas-2', 'vault_remove_canvas_item')
  })
})
