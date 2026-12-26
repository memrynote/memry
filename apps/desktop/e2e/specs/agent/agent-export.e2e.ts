// The agent exports a note to PDF and to HTML through the approval card and native save dialog
// (#3551, #7292): the card names the note and asks every time (no standing approval, no
// auto-accept; `crates/memry-desktop/src/agent/runtime/gate.rs` `asks_every_time`), clicking
// Apply opens the save dialog (answered from the e2e dialog queue), cancelling writes nothing,
// and a call carrying the retired `outputPath` is rejected at validation before any card opens.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  AGENT_TURN_TIMEOUT_MS,
  agentChat,
  awaitingCall,
  expectWritten,
  grantVaultTrust,
  openAgentChat,
  runTurn,
  setToolApprovalMode,
  useScriptedAgent
} from '../../harness/agent-script'
import { waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect, test } from '../../harness/test'

const script = useScriptedAgent()

type Operation = 'notes.exportPdf' | 'notes.exportHtml'

const exportCall = (operation: Operation, input: Record<string, unknown>) => ({
  tool: 'vault_desktop_write',
  args: { operation, args: [input] }
})

function cardButton(page: Page, name: string) {
  return agentChat(page).getByRole('button', { name, exact: true })
}

async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

test.describe('Agent note export', () => {
  test('a PDF and an HTML export ask every time and write where the save dialog chooses', async ({
    app,
    page
  }) => {
    await ready(page)
    const title = `Agent export ${Date.now()}`
    const note = await createNote(page, {
      title,
      content: 'Ship the agent export.\n',
      folder: 'notes'
    })
    // Trust and auto-accept cover every other write; an export still asks.
    await grantVaultTrust(page, ['vault_desktop_write'])
    await setToolApprovalMode(page, 'always_accept')
    await openAgentChat(page)
    const out = mkdtempSync(join(tmpdir(), 'memry-e2e-agent-export-'))
    try {
      for (const [label, operation, input, file] of [
        ['pdf', 'notes.exportPdf', { noteId: note.id, pageSize: 'A4' }, 'plan.pdf'],
        ['html', 'notes.exportHtml', { noteId: note.id }, 'plan.html']
      ] as const) {
        const written = join(out, file)
        await runTurn(page, script, label, [exportCall(operation, input)])
        await expect(awaitingCall(page)).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
        await expect(agentChat(page)).toContainText(`The agent wants to update ${title}`)
        await expect(cardButton(page, 'Apply')).toBeEnabled()
        await expect(cardButton(page, 'Always allow')).toHaveCount(0)
        expect(existsSync(written)).toBe(false)

        await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [written] })
        await cardButton(page, 'Apply').click()
        await expectWritten(page, label, 'vault_desktop_write')
        const bytes = readFileSync(written)
        if (operation === 'notes.exportPdf') {
          expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-')
        } else {
          expect(bytes.toString('utf8')).toContain(title)
        }
      }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  test('cancelling the save dialog writes nothing for PDF or HTML', async ({ app, page }) => {
    await ready(page)
    const title = `Agent export cancel ${Date.now()}`
    const note = await createNote(page, {
      title,
      content: 'Cancelled export.\n',
      folder: 'notes'
    })
    await setToolApprovalMode(page, 'ask')
    await openAgentChat(page)
    const out = mkdtempSync(join(tmpdir(), 'memry-e2e-agent-export-cancel-'))
    try {
      for (const [label, operation] of [
        ['cancel-pdf', 'notes.exportPdf'],
        ['cancel-html', 'notes.exportHtml']
      ] as const) {
        await runTurn(page, script, label, [exportCall(operation, { noteId: note.id })])
        await expect(awaitingCall(page)).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
        await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [] })
        await cardButton(page, 'Apply').click()
        await expectWritten(page, label, 'vault_desktop_write')
        expect(readdirSync(out)).toEqual([])
      }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  test('a caller-supplied outputPath is refused before approval and writes nothing', async ({
    page
  }) => {
    await ready(page)
    const note = await createNote(page, {
      title: `Agent export refused ${Date.now()}`,
      content: 'Stay put.\n',
      folder: 'notes'
    })
    await setToolApprovalMode(page, 'ask')
    await openAgentChat(page)
    const out = mkdtempSync(join(tmpdir(), 'memry-e2e-agent-export-refused-'))
    try {
      for (const [label, operation, file] of [
        ['refused-pdf', 'notes.exportPdf', 'planted.pdf'],
        ['refused-html', 'notes.exportHtml', 'planted.html']
      ] as const) {
        const target = join(out, file)
        await runTurn(page, script, label, [
          exportCall(operation, { noteId: note.id, outputPath: target })
        ])
        await expect(agentChat(page)).toContainText(
          new RegExp(`${label} vault_desktop_write: .*outputPath`),
          { timeout: AGENT_TURN_TIMEOUT_MS }
        )
        await expect(awaitingCall(page)).toHaveCount(0)
        expect(existsSync(target)).toBe(false)
      }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})
