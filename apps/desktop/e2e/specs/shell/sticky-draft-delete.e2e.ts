// Deleting a sticky draft (#3517). Mod+Backspace in the sticky (`sticky-capture.tsx:85`, the
// `discard` of `use-sticky-draft.ts:190`) and emptying its text (`use-sticky-draft.ts:92`) are the
// two paths that throw unsent sticky text away; both end in `sticky_delete_draft`. Electron has the
// same paths (`apps/desktop/src/renderer/src/components/sticky/use-sticky-draft.ts:91,169`) and no
// spec for them. Each test keeps a second draft and checks it survives with its text, in the
// draft store and in the edge tab's list; the delete test reads both back after a restart.

import type { Page } from '../../harness/pw-compat/page'
import { invokeTest } from '../../harness/invoke-test'
import { restart, type TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { pollUntil } from '../../harness/wait'

interface AppWindow {
  label: string
  visible: boolean
  answersFlush: boolean
}

interface Draft {
  id: string
  content: string
}

/** What the edge tab's page shows: its count and the first line of each peeked draft, sorted. */
interface TabView {
  count: string | null
  rows: string[]
}

const MOD_KEY = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
const KEEP = 'Call the plumber\nabout the sink'
const DROP = 'Buy oat milk'

async function window(app: App, label: string): Promise<AppWindow | undefined> {
  const windows = await invokeTest<AppWindow[]>(app, 'e2e_windows')
  return windows.find((w) => w.label === label)
}

async function until(app: App, label: string, check: (w: AppWindow | undefined) => boolean) {
  const reached = await pollUntil(async () => check(await window(app, label)) || undefined, {
    timeoutMs: 30_000,
    intervalMs: 100
  })
  expect(reached).toBe(true)
}

// A product command, called from the main window's page as the renderer calls it.
async function invokeApp<T = null>(
  app: App,
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const outcome = (await app.executor.executeAsync(
    `const [name, args, done] = arguments;
     window.__TAURI__.core.invoke(name, args).then(
       (value) => done({ ok: true, value: value === undefined ? null : value }),
       (failure) => done({ ok: false, failure: String(failure) })
     )`,
    name,
    args
  )) as { ok: boolean; value?: T; failure?: string }
  if (!outcome.ok) throw new Error(`${name} failed: ${outcome.failure}`)
  return outcome.value as T
}

async function saveDraft(app: App, content: string): Promise<Draft> {
  return invokeApp<Draft>(app, 'sticky_save_draft', { input: { id: null, content, kind: 'note' } })
}

async function storedDrafts(app: App): Promise<Array<Pick<Draft, 'id' | 'content'>>> {
  const drafts = await invokeApp<Draft[]>(app, 'sticky_list_drafts')
  return drafts.map(({ id, content }) => ({ id, content }))
}

const shown = (w: AppWindow | undefined): boolean => w?.visible === true
const away = (w: AppWindow | undefined): boolean => w?.visible !== true

/** Unfolds the sticky on `draft` and waits for its editor to hold the draft's text. */
async function unfoldOn(app: App, page: Page, draft: Draft): Promise<void> {
  await invokeApp(app, 'sticky_unfold', { draftId: draft.id })
  await until(app, 'sticky', (w) => w?.visible === true && w.answersFlush)
  await app.executor.switchToWindow('sticky')
  await expect.poll(() => page.getByLabel('Sticky text').inputValue()).toBe(draft.content)
}

/** Tucks the sticky from main and waits for the edge tab to take its place. */
async function tuck(app: App): Promise<void> {
  await app.executor.switchToWindow('main')
  await invokeApp(app, 'sticky_tuck')
  await until(app, 'sticky', away)
  await until(app, 'sticky-tab', shown)
}

// Hovering the tab (a mouseover React reads as the pointer entering) fans out its draft list. The
// list renders after the hover, so callers poll.
async function tabView(app: App, page: Page): Promise<TabView> {
  await app.executor.switchToWindow('sticky-tab')
  try {
    const view = await page.evaluate(() => {
      document
        .querySelector('button')
        ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: null }))
      return {
        count: document.querySelector('button span')?.textContent ?? null,
        rows: Array.from(
          document.querySelectorAll('li span:first-child'),
          (s) => s.textContent ?? ''
        )
      }
    })
    return { count: view.count, rows: view.rows.toSorted() }
  } finally {
    await app.executor.switchToWindow('main')
  }
}

async function expectTab(app: App, page: Page, expected: TabView): Promise<void> {
  await expect.poll(() => tabView(app, page), { timeout: 30_000 }).toEqual(expected)
}

test('deleting the unfolded draft keeps the other one, also after a restart', async ({
  app,
  page
}) => {
  const drop = await saveDraft(app, DROP)
  const keep = await saveDraft(app, KEEP)
  await until(app, 'sticky-tab', shown)
  await expectTab(app, page, { count: '2', rows: [DROP, 'Call the plumber'].toSorted() })

  await unfoldOn(app, page, drop)
  await page.evaluate((modifier) => {
    ;(document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Backspace',
        code: 'Backspace',
        bubbles: true,
        cancelable: true,
        ...modifier
      })
    )
  }, MOD_KEY)
  await expect(page.getByText('Draft deleted')).toBeVisible()
  await expect.poll(() => page.getByLabel('Sticky text').inputValue()).toBe('')

  await app.executor.switchToWindow('main')
  await expect
    .poll(() => storedDrafts(app), { timeout: 30_000 })
    .toEqual([{ id: keep.id, content: KEEP }])
  await tuck(app)
  await expectTab(app, page, { count: '1', rows: ['Call the plumber'] })

  await restart(app)
  expect(await storedDrafts(app)).toEqual([{ id: keep.id, content: KEEP }])
  await until(app, 'sticky-tab', shown)
  await expectTab(app, page, { count: '1', rows: ['Call the plumber'] })
})

// Emptying the text is not the delete command, but the draft it held goes too: an empty sticky
// leaves nothing behind. The other draft stays.
test('emptying the unfolded draft removes only that draft', async ({ app, page }) => {
  const drop = await saveDraft(app, DROP)
  const keep = await saveDraft(app, KEEP)
  await until(app, 'sticky-tab', shown)

  await unfoldOn(app, page, drop)
  await page.getByLabel('Sticky text').fill('')
  await expect.poll(() => page.getByLabel('Sticky text').inputValue()).toBe('')
  await expect(page.getByText('Draft deleted')).toHaveCount(0)

  await app.executor.switchToWindow('main')
  await expect
    .poll(() => storedDrafts(app), { timeout: 30_000 })
    .toEqual([{ id: keep.id, content: KEEP }])
  await tuck(app)
  await expectTab(app, page, { count: '1', rows: ['Call the plumber'] })
})
