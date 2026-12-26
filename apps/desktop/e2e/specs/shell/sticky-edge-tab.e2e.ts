// The sticky's edge tab (Step 31, #3548): a tab on the screen edge stands for the drafts while
// the sticky is away (`electron-final:src/main/stickies/edge-tab.ts`).

import { invokeTest } from '../../harness/invoke-test'
import type { TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { pollUntil, readMainLog } from '../../harness/wait'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

interface AppWindow {
  label: string
  visible: boolean
  x: number
  width: number
  height: number
}

interface Draft {
  id: string
}

const dockKeepsApp = process.platform === 'darwin'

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

const shown = (w: AppWindow | undefined): boolean => w?.visible === true
const away = (w: AppWindow | undefined): boolean => w?.visible !== true

test('a draft shows the tab, the open sticky hides it and a tuck brings it back', async ({
  app
}) => {
  expect(await window(app, 'sticky-tab')).toBeUndefined()
  const draft = await saveDraft(app, 'Buy oat milk\nand bread')
  await until(app, 'sticky-tab', shown)
  const collapsed = await window(app, 'sticky-tab')
  expect([collapsed?.width, collapsed?.height]).toEqual([44, 84])

  await invokeApp(app, 'sticky_unfold', { draftId: draft.id })
  await until(app, 'sticky', shown)
  await until(app, 'sticky-tab', away)

  await invokeApp(app, 'sticky_tuck')
  await until(app, 'sticky', away)
  await until(app, 'sticky-tab', shown)
})

test('hovering fans the draft list out and leaving folds it', async ({ app }) => {
  await saveDraft(app, 'First')
  await saveDraft(app, 'Second')
  await until(app, 'sticky-tab', shown)

  await invokeApp(app, 'sticky_peek', { open: true })
  await until(app, 'sticky-tab', (w) => w?.width === 300 && w.height === 64 + 2 * 52)
  await invokeApp(app, 'sticky_peek', { open: false })
  await until(app, 'sticky-tab', (w) => w?.width === 44 && w.height === 84)
})

// Main holds the peek and the page draws it: on macOS only the window hears the pointer, since
// WebKit runs no hover handler in a window that is not key (#7403). Peeked again until the list
// shows, since a peek before the page subscribed is lost.
test('a peek main starts fans the list out in the tab page and folds it', async ({ app, page }) => {
  await saveDraft(app, 'First')
  await until(app, 'sticky-tab', shown)
  const windows = app.executor as unknown as WindowSwitcher
  const listed = async (): Promise<boolean> => {
    await windows.switchToWindow('sticky-tab')
    const rows = await page.getByText('First', { exact: true }).count()
    await windows.switchToWindow('main')
    return rows > 0
  }

  const drawn = await pollUntil(
    async () => {
      await invokeApp(app, 'sticky_peek', { open: false })
      await invokeApp(app, 'sticky_peek', { open: true })
      return pollUntil(listed, { timeoutMs: 2_000 })
    },
    { timeoutMs: 30_000, intervalMs: 250 }
  )
  expect(drawn).toBe(true)

  await invokeApp(app, 'sticky_peek', { open: false })
  const folded = await pollUntil(async () => !(await listed()), {
    timeoutMs: 30_000,
    intervalMs: 100
  })
  expect(folded).toBe(true)
})

// The tab's page hears drafts-changed only when its capability is enabled (tauri.conf.json).
test('the shown tab counts a draft saved after it appeared', async ({ app }) => {
  const windows = app.executor as unknown as WindowSwitcher
  const count = async (expected: string): Promise<void> => {
    await windows.switchToWindow('sticky-tab')
    const reached = await pollUntil(
      async () =>
        (await app.executor.executeAsync(
          `const done = arguments[arguments.length - 1]
           done(document.querySelector('button span')?.textContent ?? null)`
        )) === expected || undefined,
      { timeoutMs: 30_000, intervalMs: 100 }
    )
    await windows.switchToWindow('main')
    expect(reached).toBe(true)
  }
  await saveDraft(app, 'First')
  await until(app, 'sticky-tab', shown)
  await count('1')

  await saveDraft(app, 'Second')
  await count('2')
})

// Hovering the tab fans the list out; React reads a mouseover as the pointer entering. Sent again
// until the window has grown, since a hover before the page mounted is lost.
async function peekOpen(app: App): Promise<void> {
  const windows = app.executor as unknown as WindowSwitcher
  const grown = await pollUntil(
    async () => {
      await windows.switchToWindow('sticky-tab')
      await app.executor.execute(
        `document.querySelector('button')?.dispatchEvent(
           new MouseEvent('mouseover', { bubbles: true, relatedTarget: null }))`
      )
      await windows.switchToWindow('main')
      return (await window(app, 'sticky-tab'))?.width === 300 || undefined
    },
    { timeoutMs: 30_000, intervalMs: 250 }
  )
  expect(grown).toBe(true)
}

// A row of the peeked list unfolds the sticky on its own draft, not the newest one
// (`sticky-edge-tab.tsx:86`; Electron's `sticky-edge-tab.tsx:85`).
test('clicking a draft in the peeked list unfolds the sticky on that draft', async ({
  app,
  page
}) => {
  await saveDraft(app, 'First\nfrom the morning')
  await saveDraft(app, 'Second')
  await until(app, 'sticky-tab', shown)
  await peekOpen(app)

  const windows = app.executor as unknown as WindowSwitcher
  await windows.switchToWindow('sticky-tab')
  await page.getByText('First', { exact: true }).click()
  await windows.switchToWindow('main')

  await until(app, 'sticky', shown)
  await until(app, 'sticky-tab', away)
  await windows.switchToWindow('sticky')
  await expect
    .poll(() => page.getByLabel('Sticky text').inputValue())
    .toBe('First\nfrom the morning')
})

// `sticky.tuckEdge` puts the tab on the work area's right or left edge (`edge-tab.ts:54-55`), and
// a shown tab moves on the save (departure of #5075).
test('the tab sits on the right edge and moves to the left one with tuckEdge left', async ({
  app
}) => {
  await saveDraft(app, 'On the edge')
  await until(app, 'sticky-tab', shown)
  const area = (await app.executor.execute(
    `return { left: screen.availLeft, right: screen.availLeft + screen.availWidth }`
  )) as { left: number; right: number }
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 2
  await until(app, 'sticky-tab', (w) => w !== undefined && near(w.x + w.width, area.right))

  await invokeApp(app, 'settings_set_group', { group: 'sticky', patch: { tuckEdge: 'left' } })

  await until(app, 'sticky-tab', (w) => w?.visible === true && near(w.x, area.left))
})

test('deleting the last draft hides the tab', async ({ app }) => {
  const draft = await saveDraft(app, 'Only one')
  await until(app, 'sticky-tab', shown)
  await invokeApp(app, 'sticky_delete_draft', { id: draft.id })
  await until(app, 'sticky-tab', away)
})

// The tab is a window: off macOS, left open it would keep the app running with no app window
// (`closeEdgeTabWithLastAppWindow`, `edge-tab.ts:160-165`).
test('closing main with the tab shown quits the app', async ({ app }) => {
  test.skip(dockKeepsApp, 'macOS keeps the app in the Dock')
  await saveDraft(app, 'Keep me')
  await until(app, 'sticky-tab', shown)
  await (app.executor as unknown as WindowSwitcher).switchToWindow('main')

  await invokeTest(app, 'e2e_close_window', { label: 'main' }).catch(() => undefined)

  const code = await Promise.race([
    app.exited,
    new Promise<'alive'>((resolve) => setTimeout(() => resolve('alive'), 15_000))
  ])
  expect(code).toBe(0)
  expect(readMainLog(app.dirs.logDir)).toContain('cleanup complete')
})
