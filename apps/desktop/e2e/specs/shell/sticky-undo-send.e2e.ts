// The sticky's Undo after a send (`undoSend`, `sticky-capture.tsx:149`; Electron's
// `apps/desktop/src/renderer/src/components/sticky/sticky-capture.tsx:148`, no Electron spec).
// `sticky_undo_send` takes the note or task back and answers the draft it restores; the sticky
// adopts that draft. An undo that dropped the draft, or kept the target, loses or doubles the text.

import { invokeTest } from '../../harness/invoke-test'
import { listedNotes } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'
import { listTasks, ready, uniqueLabel } from '../tasks/task-specs'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

interface AppWindow {
  label: string
  visible: boolean
}

interface Draft {
  id: string
  content: string
  kind: string
}

// `sticky.placeholders` of the inbox locale: the editor of each kind.
const PLACEHOLDERS = { note: 'Jot it down…', task: 'Call Ana @tomorrow #home !high' } as const
type Kind = keyof typeof PLACEHOLDERS

const MOD_KEY = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }

function switcher(app: App): WindowSwitcher {
  return app.executor
}

async function openSticky(app: App): Promise<void> {
  await invokeTest(app, 'e2e_open_sticky', { unfold: false, draftId: null })
  const shown = await pollUntil(
    async () =>
      (await invokeTest<AppWindow[]>(app, 'e2e_windows')).some(
        (w) => w.label === 'sticky' && w.visible
      ) || undefined,
    { timeoutMs: 30_000, intervalMs: 100 }
  )
  expect(shown).toBe(true)
}

// The sticky listens on its window. The WebDriver sends a key without the held modifier, so the
// chord is a key event in the page (as `quick-capture.e2e.ts` does).
async function pressMod(page: Page, key: string): Promise<void> {
  await page.evaluate(
    ([k, modifier]: [string, Record<string, boolean>]) => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...modifier })
      )
    },
    [key, MOD_KEY]
  )
}

const drafts = (page: Page) => invoke<Draft[]>(page, 'sticky_list_drafts')

// What a send of `content` made: a note in the Sticky folder, or a task (in the Inbox project).
async function targets(page: Page, kind: Kind, content: string): Promise<number> {
  if (kind === 'note') {
    return (await listedNotes(page)).filter((n) => n.title === content).length
  }
  return (await listTasks(page)).filter((t) => t.title === content).length
}

// Reads on main until `check` holds, then comes back to the sticky.
async function onMain<T>(
  app: App,
  page: Page,
  read: () => Promise<T>,
  check: (value: T) => boolean
): Promise<T> {
  await switcher(app).switchToWindow('main')
  let last: T | undefined
  await pollUntil(
    async () => {
      last = await read()
      return check(last) || undefined
    },
    { timeoutMs: 20_000, intervalMs: 200 }
  )
  await switcher(app).switchToWindow('sticky')
  return last as T
}

async function sendUndoResend(app: App, page: Page, kind: Kind): Promise<void> {
  await ready(page)
  await openSticky(app)
  await switcher(app).switchToWindow('sticky')
  // The sticky focuses its editor once the draft loaded; a kind picked before that is lost.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName ?? null))
    .toBe('TEXTAREA')
  await pressMod(page, kind === 'note' ? '1' : '2')
  const input = page.getByPlaceholder(PLACEHOLDERS[kind])
  await expect(input).toBeVisible()

  const content = uniqueLabel(`Sticky undo ${kind}`)
  await input.fill(content)
  const saved = await onMain(
    app,
    page,
    () => drafts(page),
    (list) => list.some((d) => d.content === content && d.kind === kind)
  )
  expect(saved.filter((d) => d.content === content)).toHaveLength(1)

  // Send without closing: the sticky shows what it made, with Undo.
  await input.focus()
  await pressMod(page, 'Enter')
  const undo = page.getByRole('button', { name: /^Undo/ })
  await expect(undo).toBeVisible()
  await undo.click()

  // The sticky edits the text again.
  await expect.poll(() => input.inputValue()).toBe(content)

  // The target is gone and the text is a draft again.
  const after = await onMain(
    app,
    page,
    async () => ({ made: await targets(page, kind, content), list: await drafts(page) }),
    ({ made, list }) => made === 0 && list.some((d) => d.content === content)
  )
  expect(after.made).toBe(0)
  expect(after.list.filter((d) => d.content === content && d.kind === kind)).toHaveLength(1)

  // Sending again makes exactly one target and spends the draft.
  await input.focus()
  await pressMod(page, 'Enter')
  await expect(page.getByRole('button', { name: /^Undo/ })).toBeVisible()
  const resent = await onMain(
    app,
    page,
    async () => ({ made: await targets(page, kind, content), list: await drafts(page) }),
    ({ made, list }) => made > 0 && !list.some((d) => d.content === content)
  )
  expect(resent.made).toBe(1)
  expect(resent.list.some((d) => d.content === content)).toBe(false)
}

test('undoing a note send brings the text back as a draft and a resend makes one note', async ({
  app,
  page
}) => {
  await sendUndoResend(app, page, 'note')
})

test('undoing a task send to the Inbox brings the text back and a resend makes one task', async ({
  app,
  page
}) => {
  await sendUndoResend(app, page, 'task')
})
