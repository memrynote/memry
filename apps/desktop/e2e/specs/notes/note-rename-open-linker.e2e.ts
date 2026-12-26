// A rename repairs `[[Old]]` in a note that is open and being typed in (#1711, Electron
// `rewriteInboundWikiLinks`, `electron-final:src/main/vault/rename-link-rewrite.ts:93`, which feeds
// the rewrite into the open document, `landSourceRewrite`). `graph/graph-links.e2e.ts` renames
// through `notes_rename` with no editor open; here the linking note A sits in the left pane with
// typing it has not saved yet, and B is renamed from its own title field in the right pane. A
// linker whose document is ahead of its file at the rename (`crates/memry-desktop-kernel/src/notes/
// link_rewrite.rs`, the turn's `Precondition::HeldOver`) must still end with the new link, in its
// editor and in its file, and its next save must not write the old link back over it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { createNote, getNote, NOTE_EDITOR, NOTE_TITLE, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { waitForWritebackToSettle, writebackDebug } from '../../harness/seeded-note'
import { typeInEditor } from '../../harness/editor'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

/** Under the write-back's 500 ms debounce, which every edit starts again: A stays unsaved. */
const PULSE_MS = 150

const chip = (scope: string, target: string): string =>
  `${scope} [data-wiki-link][data-target="${target}"]`

/**
 * The pane whose open note carries `title` in its title field. A split remounts both panes'
 * editors, so the title field fills a moment after the pane appears: waited for.
 */
async function paneOf(page: Page, title: string): Promise<string> {
  const id = await pollUntil(() =>
    page.evaluate(
      ([pane, field, wanted]: [string, string, string]) =>
        Array.from(document.querySelectorAll(pane))
          .find((node) => node.querySelector<HTMLTextAreaElement>(field)?.value === wanted)
          ?.getAttribute('data-pane-id') ?? undefined,
      [SELECTORS.tabPane, NOTE_TITLE, title]
    )
  )
  if (!id) throw new Error(`no pane shows the note "${title}"`)
  return `${SELECTORS.tabPane}[data-pane-id="${id}"]`
}

/**
 * Makes A's tab the active one and puts the caret at the end of its last block. The active editor
 * is published once the remounted editor registers, and until then `__memryActiveEditor` is
 * absent or the other pane's: waited for until it holds `marker`, a line only A has.
 */
async function caretAtEnd(page: Page, title: string, marker: string): Promise<void> {
  await page.locator(SELECTORS.tab).filter({ hasText: title }).first().click()
  await expect(page.locator(await paneOf(page, title))).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate((wanted: string) => {
        type Block = { content?: Array<{ text?: string }> | string }
        const editor = (window as unknown as { __memryActiveEditor?: { document: Block[] } })
          .__memryActiveEditor
        return (editor?.document ?? []).some(
          (block) =>
            Array.isArray(block.content) &&
            block.content.some((part) => part.text?.includes(wanted))
        )
      }, marker)
    )
    .toBe(true)
  await page.evaluate(() => {
    const editor = (
      window as unknown as {
        __memryActiveEditor?: {
          document: Array<{ id: string }>
          setTextCursorPosition(id: string, where: 'end'): void
          focus(): void
        }
      }
    ).__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')
    editor.setTextCursorPosition(editor.document[editor.document.length - 1].id, 'end')
    editor.focus()
  })
}

/**
 * Keeps editing the active editor's last block, one `.` every {@link PULSE_MS}, from the page's
 * own timer, so the edits go on while the driver works in another pane.
 */
function startPulse(page: Page, ms: number): Promise<void> {
  return page.evaluate((every: number) => {
    type Editor = {
      document: Array<{ id: string }>
      getBlock(id: string): { content?: Array<{ text?: string }> | string } | undefined
      updateBlock(id: string, update: { content: string }): void
    }
    const editor = (window as unknown as { __memryActiveEditor?: Editor }).__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')
    const id = editor.document[editor.document.length - 1].id
    const pulse = { count: 0, failure: null as string | null, timer: 0 }
    pulse.timer = window.setInterval(() => {
      try {
        const content = editor.getBlock(id)?.content
        const text = Array.isArray(content) ? content.map((part) => part.text ?? '').join('') : ''
        editor.updateBlock(id, { content: `${text}.` })
        pulse.count++
      } catch (error) {
        pulse.failure = String(error)
        window.clearInterval(pulse.timer)
      }
    }, every)
    ;(window as unknown as { __e2eRenamePulse?: typeof pulse }).__e2eRenamePulse = pulse
  }, ms)
}

/** Stops the pulse; how many edits it made and why it stopped early, if it did. */
const stopPulse = (page: Page) =>
  page.evaluate(() => {
    const pulse = (
      window as unknown as {
        __e2eRenamePulse?: { count: number; failure: string | null; timer: number }
      }
    ).__e2eRenamePulse
    if (!pulse) return { count: 0, failure: 'no pulse ran' }
    window.clearInterval(pulse.timer)
    return { count: pulse.count, failure: pulse.failure }
  })

test('renaming a note from its title repairs the link in an open, unsaved linking note', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const target = await createNote(page, {
    title: `Rename Target ${stamp()}`,
    content: 'Target body.\n'
  })
  const linker = await createNote(page, {
    title: `Rename Linker ${stamp()}`,
    content: `Links to [[${target.title}]] here.\n\nDraft\n`
  })
  const renamed = `Renamed Target ${stamp()}`
  const linkerFile = join(testVaultPath, linker.path)

  // The rename repairs the files the link index names, so the link is indexed first.
  await expect
    .poll(
      async () =>
        (
          await invoke<{ incoming: { sourceId: string }[] }>(page, 'notes_get_links', {
            id: target.id
          })
        ).incoming.some((link) => link.sourceId === linker.id),
      { timeout: 20_000 }
    )
    .toBe(true)

  // A on the left, B split to the right: both editors stay mounted.
  await openNoteByHandle(page, { id: linker.id, title: linker.title })
  await openNoteByHandle(page, { id: target.id, title: target.title })
  await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection: 'split-right' })
  await page.locator(SELECTORS.activeTab).first().click({ button: 'right' })
  await expect(page.locator(SELECTORS.tabPane)).toHaveCount(2)
  await caretAtEnd(page, linker.title, 'Links to')
  const linkerPane = await paneOf(page, linker.title)
  const targetPane = await paneOf(page, target.title)
  await expect(page.locator(chip(linkerPane, target.title))).toBeVisible({ timeout: 15_000 })

  await typeInEditor(page, '-typedbefore')
  await startPulse(page, PULSE_MS)
  let pulse: { count: number; failure: string | null } = { count: 0, failure: null }
  try {
    const title = page.locator(`${targetPane} ${NOTE_TITLE}`)
    await title.fill(renamed)
    // A's typing is in its document and not in its file when the rename starts.
    expect((await writebackDebug(app, linker.id))?.pending).toBe(true)
    expect(readFileSync(linkerFile, 'utf8')).not.toContain('typedbefore')
    await title.press('Enter')

    // A's open editor shows the link by its new name, while the typing goes on.
    await expect
      .poll(
        async () => ({
          renamed: await page.locator(chip(linkerPane, renamed)).count(),
          old: await page.locator(chip(linkerPane, target.title)).count()
        }),
        { timeout: 20_000 }
      )
      .toEqual({ renamed: 1, old: 0 })
  } finally {
    pulse = await stopPulse(page)
  }
  expect(pulse.failure).toBeNull()
  expect(pulse.count).toBeGreaterThan(0)
  expect((await getNote(page, target.id))?.title).toBe(renamed)

  // The file follows the document: the new link, no old one, and the typing. An edit that lands
  // while the editor applies the rewrite is held, so the pulses are counted by pattern.
  const typed = /Draft-typedbefore\.+/
  const settled = (await writebackDebug(app, linker.id))?.performedCount ?? 0
  await waitForWritebackToSettle(app, linker.id, settled)
  await expect
    .poll(() => {
      const text = readFileSync(linkerFile, 'utf8')
      return {
        renamed: text.includes(`[[${renamed}]]`),
        old: text.includes(`[[${target.title}]]`),
        typed: typed.test(text)
      }
    })
    .toEqual({ renamed: true, old: false, typed: true })

  // A's next save writes its document again: the old link does not come back.
  const before = (await writebackDebug(app, linker.id))?.performedCount ?? 0
  await caretAtEnd(page, linker.title, 'Links to')
  await typeInEditor(page, '-typedafter')
  await waitForWritebackToSettle(app, linker.id, before)
  const saved = readFileSync(linkerFile, 'utf8')
  expect({
    renamed: saved.includes(`[[${renamed}]]`),
    old: saved.includes(`[[${target.title}]]`),
    typed: /Draft-typedbefore\.+-typedafter/.test(saved)
  }).toEqual({ renamed: true, old: false, typed: true })

  await restart(app)
  await vaultOpen(page)
  const reopened = (await getNote(page, linker.id))?.content ?? ''
  const file = readFileSync(linkerFile, 'utf8')
  expect({
    target: (await getNote(page, target.id))?.title,
    renamed: [reopened, file].map((text) => text.includes(`[[${renamed}]]`)),
    old: [reopened, file].map((text) => text.includes(`[[${target.title}]]`)),
    typed: [reopened, file].map((text) => /Draft-typedbefore\.+-typedafter/.test(text))
  }).toEqual({
    target: renamed,
    renamed: [true, true],
    old: [false, false],
    typed: [true, true]
  })
  await openNoteByHandle(page, { id: linker.id, title: linker.title })
  const pane = await paneOf(page, linker.title)
  await expect(page.locator(chip(pane, renamed))).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(chip(pane, target.title))).toHaveCount(0)
  await expect(page.locator(`${pane} ${NOTE_EDITOR}`)).toContainText('typedafter')
})
