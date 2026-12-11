// The agent exports a note to PDF and to HTML through the approval card (Step 34, #3551).
// Electron's agent reaches the same exports through `vault_desktop_write`
// (`apps/desktop/src/main/agent/mcp/tools/handles-adapter.ts:669`), which calls the renderer's
// `notes.exportPdf` / `notes.exportHtml` and writes the `outputPath` it is given
// (`apps/desktop/src/main/ipc/notes-handlers.ts:1008,1096`). Tauri-only (#3551, #7292): the card
// names the note and the file it creates, it asks every time (no standing approval, no auto-accept;
// `crates/memry-desktop/src/agent/runtime/gate.rs` `asks_every_time`), and a target inside the
// vault, an existing file or a `..` path is refused with nothing written
// (`crates/memry-desktop/src/agent/tools/desktop_export.rs` `export_request`).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

import {
  AGENT_TURN_TIMEOUT_MS,
  agentChat,
  awaitingCall,
  expectDenied,
  expectWritten,
  grantVaultTrust,
  openAgentChat,
  runTurn,
  setToolApprovalMode,
  useScriptedAgent
} from '../../harness/agent-script'
import { waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect, test } from '../../harness/test'
import { vaultStatus } from '../../harness/vault-commands'

const script = useScriptedAgent()

type Operation = 'notes.exportPdf' | 'notes.exportHtml'

const exportCall = (operation: Operation, noteId: string, outputPath: string) => ({
  tool: 'vault_desktop_write',
  args: { operation, args: [{ noteId, outputPath }] }
})

function cardButton(page: Page, name: string) {
  return agentChat(page).getByRole('button', { name, exact: true })
}

async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

/**
 * A temp folder reached through a link: `outputPath` names `<base>/link/<file>`, and the export
 * writes `<real base>/real/<file>`. The canonical path appears nowhere in the call's arguments,
 * so a card that shows it shows the export's own target. A junction needs no privilege on Windows;
 * elsewhere the type is ignored.
 */
function linkedOutDir(): { base: string; asked: string; real: string } {
  const base = mkdtempSync(join(tmpdir(), 'memry-e2e-agent-export-'))
  mkdirSync(join(base, 'real'))
  symlinkSync(join(base, 'real'), join(base, 'link'), 'junction')
  return { base, asked: join(base, 'link'), real: realpathSync.native(join(base, 'real')) }
}

test.describe('Agent note export', () => {
  test('a PDF and an HTML export ask every time and write the file after Apply', async ({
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
    const out = linkedOutDir()
    try {
      for (const [label, operation, file] of [
        ['pdf', 'notes.exportPdf', 'plan.pdf'],
        ['html', 'notes.exportHtml', 'plan.html']
      ] as const) {
        const written = join(out.real, file)
        await runTurn(page, script, label, [exportCall(operation, note.id, join(out.asked, file))])
        const card = awaitingCall(page)
        await expect(card).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
        await expect(card).toContainText(`The agent wants to update ${title}`)
        await expect(card).toContainText(written)
        await expect(cardButton(page, 'Apply')).toBeEnabled()
        await expect(cardButton(page, 'Always allow')).toHaveCount(0)
        expect(existsSync(written)).toBe(false)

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
      rmSync(out.base, { recursive: true, force: true })
    }
  })

  test('a target in the vault, an existing file or a .. path is refused', async ({ page }) => {
    await ready(page)
    const note = await createNote(page, {
      title: `Agent export refused ${Date.now()}`,
      content: 'Stay put.\n',
      folder: 'notes'
    })
    const vault = (await vaultStatus(page)).path
    if (!vault) throw new Error('vault not open')
    await setToolApprovalMode(page, 'ask')
    await openAgentChat(page)
    const out = mkdtempSync(join(tmpdir(), 'memry-e2e-agent-export-'))
    const existing = join(out, 'existing.html')
    writeFileSync(existing, 'keep')
    // Joined by hand: `join` would fold the `..` away.
    const dotted = [out, 'sub', '..', 'escape.html'].join(sep)
    try {
      for (const [label, target, why] of [
        ['in-vault', join(vault, 'agent-export.html'), 'never writes into a vault'],
        ['existing', existing, 'never replaces a file'],
        ['dotdot', dotted, 'with no . or .. in it']
      ] as const) {
        await runTurn(page, script, label, [exportCall('notes.exportHtml', note.id, target)])
        const card = awaitingCall(page)
        await expect(card).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
        await expect(card).toContainText(why)
        await expect(cardButton(page, 'Apply')).toBeDisabled()
        await expect(cardButton(page, 'Always allow')).toHaveCount(0)
        await cardButton(page, 'Reject').click()
        await expectDenied(page, label, 'vault_desktop_write')
      }
      expect(existsSync(join(vault, 'agent-export.html'))).toBe(false)
      expect(readFileSync(existing, 'utf8')).toBe('keep')
      expect(existsSync(join(out, 'escape.html'))).toBe(false)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})
