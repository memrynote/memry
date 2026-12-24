// In-page review of an agent's note edit: `vault_update_note` on an open note always asks, and
// the note page draws the change with Accept, Edit and Reject instead of the agent pane's card.
// Electron has no e2e spec for it; the behaviour is Electron's: the gate never trusts an in-page
// review tool (`electron-final:src/main/agent/runtime/permission-gate.ts:56-61`), the page's bar
// offers Reject, Edit and Accept or Accept edits
// (`apps/desktop/src/renderer/src/components/note/agent-review/agent-review-surface.tsx:177-197`),
// and the decision is deny, allow, or edit_allow with the draft as the body
// (`apps/desktop/src/renderer/src/components/note/agent-review/use-agent-body-review.ts:218-245`).
import {
  AGENT_TURN_TIMEOUT_MS,
  agentChat,
  expectDenied,
  expectWritten,
  openAgentChat,
  runTurn,
  setToolApprovalMode,
  useScriptedAgent
} from '../../harness/agent-script'
import { waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { type NoteView, createNote, getNote, openFromSidebar } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect, test } from '../../harness/test'

const script = useScriptedAgent()

const ORIGINAL = 'The original line.'
const PROPOSED = 'The agent line.'
const EDITED = 'The line I wrote.'

/** A note open in the editor and the agent's replace of its body, waiting for review. */
async function proposeEdit(page: Page): Promise<NoteView> {
  await appReady(page)
  await waitForAppReady(page)
  await setToolApprovalMode(page, 'ask')
  const note = await createNote(page, { title: 'Agent review note', content: ORIGINAL })
  await openFromSidebar(page, note)
  await openAgentChat(page)
  await excludeCurrentNote(page)
  await runTurn(page, script, 'review', [
    {
      tool: 'vault_update_note',
      args: { id: note.id, mode: 'replace', content_markdown: PROPOSED }
    }
  ])
  const surface = reviewSurface(page)
  await expect(surface).toBeVisible({ timeout: AGENT_TURN_TIMEOUT_MS })
  // The page draws a word diff of the line (`assets/base.css` `.memry-agent-diff` marks).
  await expect(surface.locator(diffMark('add'))).toHaveText('agent')
  await expect(surface.locator(diffMark('del'))).toHaveText('original')
  // The note is mounted, so the pane only points at it: no decision is offered there.
  await expect(agentChat(page)).toContainText('Waiting for your review in')
  await expect(agentChat(page).getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
  return note
}

/**
 * Turns off "Include current note": with it on, the open note rides along as an attachment, and
 * `agent_send_turn` still refuses attachments (`src-tauri/src/commands/agent_chat.rs`, #3545).
 */
async function excludeCurrentNote(page: Page): Promise<void> {
  await page.getByTestId('agent-model-trigger').click()
  const item = page.getByRole('menuitem', { name: /Include current note/ })
  await item.click()
  await expect(item.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  await item.press('Escape')
  await expect(item).toHaveCount(0)
}

function diffMark(kind: 'add' | 'del'): string {
  return `[data-style-type="backgroundColor"][data-value="memry-diff-${kind}"]`
}

function reviewSurface(page: Page) {
  return page.getByTestId('agent-review-surface')
}

function reviewButton(page: Page, name: string) {
  return reviewSurface(page).getByRole('button', { name, exact: true })
}

async function noteBody(page: Page, id: string): Promise<string> {
  return ((await getNote(page, id))?.content ?? '').trim()
}

test.describe('Agent in-page review', () => {
  test('accept writes the proposed body', async ({ page }) => {
    const note = await proposeEdit(page)
    expect(await noteBody(page, note.id)).toBe(ORIGINAL)

    await reviewButton(page, 'Accept').click()

    await expectWritten(page, 'review', 'vault_update_note')
    await expect.poll(() => noteBody(page, note.id)).toBe(PROPOSED)
    await expect(reviewSurface(page)).toHaveCount(0)
  })

  test('edit then accept writes the edited draft, not the proposal', async ({ page }) => {
    const note = await proposeEdit(page)

    await reviewButton(page, 'Edit').click()
    const draft = reviewSurface(page).locator('[contenteditable="true"]')
    await expect(draft).toBeVisible()
    await draft.fill(EDITED)
    // The draft lives in the page until Accept: the note keeps its body meanwhile.
    expect(await noteBody(page, note.id)).toBe(ORIGINAL)

    await reviewButton(page, 'Accept edits').click()

    await expectWritten(page, 'review', 'vault_update_note')
    await expect.poll(() => noteBody(page, note.id)).toBe(EDITED)
    await expect(reviewSurface(page)).toHaveCount(0)
  })

  test('reject denies the call and leaves the note unchanged', async ({ page }) => {
    const note = await proposeEdit(page)

    await reviewButton(page, 'Reject').click()

    await expectDenied(page, 'review', 'vault_update_note')
    await expect(reviewSurface(page)).toHaveCount(0)
    expect(await noteBody(page, note.id)).toBe(ORIGINAL)
  })
})
