// The sticky from open to send (Step 31, #3548): typing saves a draft, Escape and clicking away
// tuck it to the edge tab, and a send lands as a task or in today's journal. Electron's
// `apps/desktop/src/renderer/src/components/sticky/sticky-capture.tsx:105-107` (Escape) and
// `:129-134` (blur), and `electron-final:src/main/stickies/send.ts:84-99` (task), `:102-104`
// (journal) and `:110` (tasks off). Electron has no spec for them.

import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import type { TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'
import { listTasks, ready, uniqueLabel } from '../tasks/task-specs'

interface AppWindow {
  label: string
  visible: boolean
  focused: boolean
  answersFlush: boolean
}

interface Draft {
  id: string
  content: string
  kind: string
}

interface Task {
  id: string
  title: string
  projectId: string
  priority: number
  dueDate: string | null
}

const MOD_KEY = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
const OPEN_ATTEMPTS = 3

async function window(app: App, label: string): Promise<AppWindow | undefined> {
  return (await invokeTest<AppWindow[]>(app, 'e2e_windows')).find((w) => w.label === label)
}

async function until(app: App, label: string, check: (w: AppWindow | undefined) => boolean) {
  const reached = await pollUntil(async () => check(await window(app, label)) || undefined, {
    timeoutMs: 30_000,
    intervalMs: 100
  })
  expect(reached).toBe(true)
}

const shown = (w: AppWindow | undefined): boolean => w?.visible === true
const away = (w: AppWindow | undefined): boolean => w?.visible !== true

/**
 * Opens the sticky as its shortcut does and leaves the driver on it, its editor focused. With
 * `keepOnScreen`, a capture-phase `blur` listener stops the page's own: on the Windows runner four
 * workers share one desktop, and another worker's app taking the foreground tucks the sticky
 * (`sticky.e2e.ts`, run 47537630564). An open that blur tucked before the guard is opened again.
 */
async function openSticky(app: App, page: Page, keepOnScreen: boolean): Promise<void> {
  for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt++) {
    await app.executor.switchToWindow('main')
    await invokeTest(app, 'e2e_open_sticky', { unfold: false, draftId: null })
    await until(app, 'sticky', (w) => w?.visible === true && w.answersFlush)
    await app.executor.switchToWindow('sticky')
    if (keepOnScreen) {
      await page.evaluate(() =>
        globalThis.addEventListener('blur', (event) => event.stopImmediatePropagation(), true)
      )
    }
    // The sticky focuses its editor once the draft loaded; a kind picked before that is lost.
    const focused = await pollUntil(
      async () =>
        (await page.evaluate(() => document.activeElement?.tagName ?? null)) === 'TEXTAREA' ||
        undefined,
      { timeoutMs: 30_000, intervalMs: 100 }
    )
    expect(focused).toBe(true)
    if (shown(await window(app, 'sticky'))) return
  }
  throw new Error(`the sticky did not stay on screen in ${OPEN_ATTEMPTS} opens`)
}

// The WebDriver sends a key without the held modifier, so a chord is a key event in the page.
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

/** Reads on main until `check` holds, then comes back to the sticky. */
async function onMain<T>(
  app: App,
  read: () => Promise<T>,
  check: (value: T) => boolean
): Promise<T> {
  await app.executor.switchToWindow('main')
  let last: T | undefined
  await pollUntil(
    async () => {
      last = await read()
      return check(last) || undefined
    },
    { timeoutMs: 30_000, intervalMs: 200 }
  )
  await app.executor.switchToWindow('sticky')
  return last as T
}

const drafts = (page: Page) => invoke<Draft[]>(page, 'sticky_list_drafts')

/** The local day `offset` days from now, `YYYY-MM-DD`, as the app dates it. */
function day(page: Page, offset: number): Promise<string> {
  return page.evaluate((days: number) => {
    const date = new Date()
    date.setDate(date.getDate() + days)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }, offset)
}

/** Types `content` as a draft of `kind` (1 note, 2 task, 3 journal) and waits for it to save. */
async function typeDraft(app: App, page: Page, kindKey: string, content: string): Promise<Draft> {
  await pressMod(page, kindKey)
  const input = page.getByLabel('Sticky text')
  await input.fill(content)
  const saved = await onMain(
    app,
    () => drafts(page),
    (list) => list.some((d) => d.content === content)
  )
  const draft = saved.find((d) => d.content === content)
  expect(draft).toBeDefined()
  return draft as Draft
}

test('typing saves a draft and Escape tucks the sticky to the edge tab', async ({ app, page }) => {
  await ready(page)
  await openSticky(app, page, true)
  const content = uniqueLabel('Sticky escape')
  await typeDraft(app, page, '1', content)
  expect(away(await window(app, 'sticky-tab'))).toBe(true)

  await page.getByLabel('Sticky text').press('Escape')

  await until(app, 'sticky', away)
  await until(app, 'sticky-tab', shown)
  await app.executor.switchToWindow('main')
  const kept = (await drafts(page)).filter((d) => d.content === content)
  expect(kept.map((d) => d.kind)).toEqual(['note'])
})

// Clicking away is the OS moving the focus to another window: here a second app window. Off a
// runner of its own the blur is not this test's to make.
test('clicking away tucks the sticky and keeps the draft', async ({ app, page }) => {
  test.skip(
    process.platform === 'win32',
    'four workers share one desktop: another worker holds the foreground, so the blur is not ours'
  )
  await ready(page)
  await openSticky(app, page, false)
  const content = uniqueLabel('Sticky blur')
  await typeDraft(app, page, '1', content)
  await until(app, 'sticky', (w) => w?.visible === true && w.focused)

  await invokeTest(app, 'e2e_create_secondary_window')

  await until(app, 'sticky', away)
  await until(app, 'sticky-tab', shown)
  await app.executor.switchToWindow('main')
  expect((await drafts(page)).filter((d) => d.content === content)).toHaveLength(1)
})

test('a task send parses `@tomorrow !high +Inbox` and spends the draft', async ({ app, page }) => {
  await ready(page)
  const tomorrow = await day(page, 1)
  const { projects } = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
    page,
    'tasks_project_list'
  )
  const inbox = projects.find((p) => p.isInbox)
  expect(inbox).toBeDefined()

  await openSticky(app, page, true)
  const title = uniqueLabel('Sticky task')
  await typeDraft(app, page, '2', `@tomorrow !high +Inbox ${title}\nwith oat milk`)
  await pressMod(page, 'Enter')
  await expect(page.getByText('Task added')).toBeVisible()

  const made = await onMain(
    app,
    async () => ({
      tasks: (await listTasks(page)) as unknown as Task[],
      left: await drafts(page)
    }),
    ({ tasks, left }) => tasks.some((t) => t.title === title) && left.length === 0
  )
  const task = made.tasks.find((t) => t.title === title)
  expect({
    projectId: task?.projectId,
    priority: task?.priority,
    dueDate: task?.dueDate
  }).toEqual({ projectId: inbox?.id, priority: 3, dueDate: tomorrow })
  expect(made.left).toEqual([])
})

test('a journal send adds the text to the end of today’s entry', async ({ app, page }) => {
  await ready(page)
  const today = await day(page, 0)
  const before = 'Morning pages.'
  await invoke(page, 'journal_create_entry', { input: { date: today, content: before } })

  await openSticky(app, page, true)
  const paragraph = uniqueLabel('Sticky journal')
  await typeDraft(app, page, '3', paragraph)
  await pressMod(page, 'Enter')
  await expect(page.getByText('Added to today’s journal')).toBeVisible()

  const entry = await onMain(
    app,
    () => invoke<{ content: string } | null>(page, 'journal_get_entry', { date: today }),
    (read) => read?.content.includes(paragraph) === true
  )
  const content = entry?.content ?? ''
  expect(content.indexOf(before)).toBeGreaterThanOrEqual(0)
  expect(content.indexOf(paragraph)).toBeGreaterThan(content.indexOf(before))
  await app.executor.switchToWindow('main')
  expect((await drafts(page)).some((d) => d.content === paragraph)).toBe(false)
})

// The open sticky follows the setting and offers no task (`sticky-capture.tsx:40-48`), so only a
// sticky that has not heard of it yet sends one: a features change pulled from another device is
// not announced (`settings-service.ts` `PULLED_GROUPS`). That send is the sticky's own command
// called from its page; the refusal's text is `sticky-service.ts` `REFUSAL_KEYS` (unit tested).
test('with tasks turned off the sticky offers no task and a task send is refused', async ({
  app,
  page
}) => {
  await ready(page)
  await openSticky(app, page, true)
  const content = uniqueLabel('Sticky tasks off')
  const draft = await typeDraft(app, page, '2', content)
  await expect(page.getByRole('radio', { name: /^Task/ })).toBeVisible()

  await app.executor.switchToWindow('main')
  await invoke(page, 'settings_set_group', { group: 'features', patch: { tasks: false } })
  await app.executor.switchToWindow('sticky')
  await expect(page.getByRole('radio', { name: /^Task/ })).toHaveCount(0)

  const outcome = (await app.executor.executeAsync(
    `const [input, done] = arguments;
     window.__TAURI__.core.invoke('sticky_send', { input }).then(
       () => done({ ok: true }),
       (failure) => done({ ok: false, code: failure && failure.code })
     )`,
    { draftId: draft.id, content, kind: 'task' }
  )) as { ok: boolean; code?: string }
  expect(outcome).toEqual({ ok: false, code: 'sticky_tasks_off' })

  await app.executor.switchToWindow('main')
  expect((await listTasks(page)).some((t) => t.title === content)).toBe(false)
  expect((await drafts(page)).filter((d) => d.id === draft.id)).toHaveLength(1)
})
