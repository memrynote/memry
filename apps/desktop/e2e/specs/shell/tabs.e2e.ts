// Tab navigation, tab lifecycle, split view and the tab hover preview. Ported from Electron's
// `tabs.e2e.ts` (#3547 30h).
//
// Electron's cases skipped or passed silently when a sidebar item, a close button or a menu was
// not found. Here every case drives a control that exists and asserts its outcome. Three Tauri
// facts shape the port:
// - The tab context menu is a native menu, which WebDriver cannot click: a case queues its answer
//   with `e2e_set_next_context_menu_selection` and reads the items with
//   `e2e_last_context_menu_items`.
// - A WebDriver pointer move reaches WKWebView as mouse events, so a Radix hover card (pointer
//   events) never opens from `hover()`; `pointerHover` sends the pointer events in the page.
// - The app rail's page buttons are icon-only (`rail-<page>`): Electron's `aside span:text(...)`
//   matched the old text sidebar.
import {
  SELECTORS,
  SHORTCUTS,
  setOpenPagesInNewTab,
  waitForAppReady
} from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import { createNote, openFromSidebar } from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

/** Each case starts on a ready app, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await appReady(page)
    await waitForAppReady(page)
    // Electron's cases count on a page click opening its own tab (the default, #1644).
    await setOpenPagesInNewTab(page, true)
    await use(page)
  }
})

type RailPage = 'inbox' | 'tasks' | 'journal' | 'graph'

const TITLES: Record<RailPage, string> = {
  inbox: 'Inbox',
  tasks: 'Tasks',
  journal: 'Journal',
  graph: 'Graph'
}

const tabs = (page: Page) => page.locator(SELECTORS.tab)
const activeTab = (page: Page) => page.locator(SELECTORS.activeTab).first()
const tabNamed = (page: Page, title: string) =>
  page.locator(`${SELECTORS.tab}:has-text("${title}")`).first()
const railButton = (page: Page, name: RailPage) => page.locator(`[data-testid="rail-${name}"]`)
// Electron looked for `[data-slot="hover-card-content"]`, which neither app's hover card sets, so
// its cases passed without a card. The card is the popper that holds the tab's preview.
const POPPER = '[data-radix-popper-content-wrapper]'
const hoverCard = (page: Page, title: string) => page.locator(POPPER).filter({ hasText: title })

/** Poppers on screen other than tooltips: a hover card is one. */
const openCards = (page: Page) =>
  page.evaluate(
    (selector: string) =>
      Array.from(document.querySelectorAll(selector)).filter(
        (el) => !el.querySelector('[role="tooltip"]')
      ).length,
    POPPER
  )

/** Opens a page from the app rail and waits for its tab to be the active one. */
async function openPage(page: Page, name: RailPage): Promise<void> {
  await railButton(page, name).click()
  await expect(activeTab(page)).toContainText(TITLES[name], { timeout: 10_000 })
}

/** Closes a tab with its close button, which the tab shows while hovered. */
async function closeTab(page: Page, title: string): Promise<void> {
  const tab = tabNamed(page, title)
  await tab.hover()
  await tab.locator(`button[aria-label="Close: ${title}"]`).click()
}

/** Moves the focus off any field: app chords stand down while one has it. */
async function blur(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
}

/** Right-clicks `tab`; the native menu answers `selection` (`null` dismisses it). */
async function tabMenu(app: TauriApp, tab: Locator, selection: string | null): Promise<void> {
  await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection })
  await tab.click({ button: 'right' })
}

/** Opens Inbox and Tasks, then splits Tasks to the right through the tab menu. */
async function splitTasksRight(app: TauriApp, page: Page): Promise<void> {
  await openPage(page, 'inbox')
  await openPage(page, 'tasks')
  await tabMenu(app, activeTab(page), 'split-right')
  await expect(page.locator(SELECTORS.tabPane)).toHaveCount(2)
}

/** Presses ⌘K then ⌘`second`, the app's chord shape. */
async function chord(page: Page, second: string): Promise<void> {
  await blur(page)
  await page.keyboard.press(`${MOD}+k`)
  await page.keyboard.press(`${MOD}+${second}`)
}

/**
 * Sends the pointer events a real pointer entering `target` sends. React derives
 * `onPointerEnter` from `pointerover`, and the hover card opens on it.
 */
async function pointerHover(target: Locator): Promise<void> {
  await target.evaluate((el: Element) => {
    for (const type of ['pointerover', 'pointerenter', 'pointermove']) {
      el.dispatchEvent(
        new PointerEvent(type, {
          bubbles: type !== 'pointerenter',
          composed: true,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true
        })
      )
    }
  })
}

/** Sends the pointer events of a pointer leaving `target` for the page body. */
async function pointerLeave(target: Locator): Promise<void> {
  await target.evaluate((el: Element) => {
    for (const type of ['pointerout', 'pointerleave']) {
      el.dispatchEvent(
        new PointerEvent(type, {
          bubbles: type !== 'pointerleave',
          composed: true,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          relatedTarget: document.body
        })
      )
    }
  })
}

/** Seeds a note and opens it from the sidebar, so its tab is the active one. */
async function openNoteTab(page: Page, title: string, content: string): Promise<Locator> {
  const note = await createNote(page, { title, content })
  await openFromSidebar(page, note)
  const tab = tabNamed(page, title)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  return tab
}

test.describe('Tab System', () => {
  test.describe('Tab Bar', () => {
    test('should render tab bar with at least one tab on launch', async ({ page }) => {
      await expect(page.locator(SELECTORS.tabBar).first()).toBeVisible()
      expect(await tabs(page).count()).toBeGreaterThanOrEqual(1)
    })

    test('should show an active tab on launch', async ({ page }) => {
      await expect(activeTab(page)).toBeVisible()
    })

    test('should keep the active tab visible once the strip overflows', async ({ page }) => {
      const tabBar = page.locator(SELECTORS.tabBar).first()
      await expect(tabBar).toBeVisible()
      const strip = page.locator('[data-testid="tab-strip"]').first()
      // Past a tab's minimum width, not a hairline: overflow of a pixel or two lives in the end
      // padding, where the last tab is still fully visible and nothing needs to scroll.
      const isOverflowing = () =>
        strip.evaluate((el: HTMLElement) => el.scrollWidth > el.clientWidth + 40)

      // Open tabs until they are compressed to their minimum width and the strip overflows.
      for (let i = 0; i < 40 && !(await isOverflowing()); i++) {
        const before = await tabs(page).count()
        await blur(page)
        await page.keyboard.press(SHORTCUTS.newNote)
        await expect.poll(() => tabs(page).count(), { timeout: 10_000 }).toBe(before + 1)
      }
      expect(await isOverflowing()).toBe(true)

      await expect
        .poll(() => strip.evaluate((el: HTMLElement) => Math.abs(el.scrollLeft)))
        .toBeGreaterThan(0)

      // The newly activated tab sits inside the visible strip, not past its end. The strip
      // scrolls it in smoothly, so this waits for the scroll to land, as Electron's 600 ms did.
      const activeInsideBar = async (): Promise<string> => {
        const barBox = await tabBar.boundingBox()
        const activeBox = await tabBar.locator('[role="tab"][aria-selected="true"]').boundingBox()
        if (!activeBox || !barBox) return 'no bounding box'
        const start = activeBox.x >= barBox.x - 1
        const end = activeBox.x + activeBox.width <= barBox.x + barBox.width + 1
        if (start && end) return 'inside'
        const reduced = await page.evaluate(
          () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
        )
        return `tab ${activeBox.x}..${activeBox.x + activeBox.width}, bar ${barBox.x}..${barBox.x + barBox.width}, reduced motion ${reduced}`
      }
      await expect.poll(activeInsideBar, { timeout: 10_000 }).toBe('inside')
    })

    test('should render sidebar trigger inside tab bar', async ({ page }) => {
      const tabBar = page.locator(SELECTORS.tabBar).first()
      await expect(tabBar).toBeVisible()
      await expect(tabBar.locator('button').first()).toBeVisible()
    })
  })

  test.describe('Navigation', () => {
    test('should open Inbox tab from sidebar', async ({ page }) => {
      await openPage(page, 'tasks')
      await openPage(page, 'inbox')
    })

    test('should open Tasks tab from sidebar', async ({ page }) => {
      await openPage(page, 'tasks')
    })

    test('should open Journal tab from sidebar', async ({ page }) => {
      await openPage(page, 'journal')
    })

    test('should switch between tabs by clicking them', async ({ page }) => {
      await openPage(page, 'inbox')
      await openPage(page, 'tasks')
      expect(await tabs(page).count()).toBeGreaterThanOrEqual(2)

      const inbox = tabNamed(page, 'Inbox')
      await inbox.click()
      await expect(inbox).toHaveAttribute('aria-selected', 'true')
      await expect(tabNamed(page, 'Tasks')).toHaveAttribute('aria-selected', 'false')
    })

    test('should not duplicate singleton tabs when re-clicked from sidebar', async ({ page }) => {
      await openPage(page, 'inbox')
      const countBefore = await tabs(page).count()

      await openPage(page, 'inbox')
      expect(await tabs(page).count()).toBe(countBefore)
    })
  })

  test.describe('Tab Lifecycle', () => {
    test('should close a tab via close button', async ({ page }) => {
      await openPage(page, 'inbox')
      await openPage(page, 'tasks')
      const countBefore = await tabs(page).count()
      expect(countBefore).toBeGreaterThanOrEqual(2)

      await closeTab(page, 'Tasks')
      await expect(tabs(page)).toHaveCount(countBefore - 1)
      await expect(page.locator(`${SELECTORS.tab}:has-text("Tasks")`)).toHaveCount(0)
    })

    test('should activate adjacent tab after closing active tab', async ({ page }) => {
      await openPage(page, 'inbox')
      await openPage(page, 'tasks')

      await closeTab(page, 'Tasks')
      await expect(page.locator(`${SELECTORS.tab}:has-text("Tasks")`)).toHaveCount(0)
      await expect(activeTab(page)).toBeVisible()
    })

    test('should always keep at least one tab open', async ({ page }) => {
      await openPage(page, 'inbox')
      await openPage(page, 'tasks')
      await openPage(page, 'journal')

      // Close the last tab until one is left, then close that one too.
      for (let count = await tabs(page).count(); count > 0; count--) {
        const last = tabs(page).last()
        const title = (await last.getAttribute('aria-label')) ?? ''
        await closeTab(page, title)
        if (count > 1) await expect(tabs(page)).toHaveCount(count - 1)
      }
      await expect.poll(() => tabs(page).count()).toBeGreaterThan(0)
      await expect(activeTab(page)).toBeVisible()
    })

    test('should open note tab when creating a new note', async ({ page }) => {
      const countBefore = await tabs(page).count()
      await blur(page)
      await page.keyboard.press(SHORTCUTS.newNote)

      await expect(page.locator(SELECTORS.noteTitle).first()).toBeVisible({ timeout: 10_000 })
      expect(await tabs(page).count()).toBeGreaterThanOrEqual(countBefore)
    })
  })

  test.describe('Keyboard Shortcuts', () => {
    // Electron pressed Cmd/Ctrl+Shift+], which no command binds, and checked only that a tab was
    // active. The shipped next-tab binding (`tabs.nextTab`) is Ctrl+Tab on every platform. The
    // macOS WebDriver sends Control as a separate key with `ctrlKey` false on the Tab keydown, so
    // the chord is sent as a key event in the page (as `keyboard-shortcuts.e2e.ts` does).
    test('should navigate to next tab with Ctrl/Cmd+Tab', async ({ page }) => {
      await openPage(page, 'inbox')
      await openPage(page, 'tasks')
      const before = await activeTab(page).getAttribute('data-tab-id')

      await blur(page)
      const taken = await page.evaluate(() => {
        const event = new KeyboardEvent('keydown', {
          key: 'Tab',
          code: 'Tab',
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
        document.body.dispatchEvent(event)
        return event.defaultPrevented
      })
      expect(taken).toBe(true)
      await expect.poll(() => activeTab(page).getAttribute('data-tab-id')).not.toBe(before)
    })

    test('should close active tab with Ctrl/Cmd+W', async ({ page }) => {
      await openPage(page, 'inbox')
      await openPage(page, 'tasks')
      const countBefore = await tabs(page).count()
      expect(countBefore).toBeGreaterThanOrEqual(2)

      await blur(page)
      await page.keyboard.press(`${MOD}+w`)
      await expect(tabs(page)).toHaveCount(countBefore - 1)
    })
  })

  test.describe('Context Menu', () => {
    test('should show context menu on right-click', async ({ app, page }) => {
      await tabMenu(app, tabs(page).first(), null)

      const shown = async (): Promise<string[]> =>
        (await invokeTest<{ id: string }[]>(app, 'e2e_last_context_menu_items')).map(
          (item) => item.id
        )
      await expect.poll(async () => (await shown()).length).toBeGreaterThan(0)
      for (const id of ['close', 'close-others', 'pin', 'split-right']) {
        expect(await shown()).toContain(id)
      }
      // A dismissed menu changes nothing.
      await expect(activeTab(page)).toBeVisible()
    })
  })
})

test.describe('Split View', () => {
  test('should render a single pane by default', async ({ page }) => {
    await expect(page.locator(SELECTORS.splitViewContainer).first()).toBeVisible()
    await expect(page.locator(SELECTORS.tabPane)).toHaveCount(1)
  })

  test('should show tab content inside the pane', async ({ page }) => {
    const tabPane = page.locator(SELECTORS.tabPane).first()
    await expect(tabPane).toBeVisible()
    await expect(tabPane.locator('[role="tablist"]').first()).toBeVisible()
    expect(await tabPane.locator(SELECTORS.tabContent).count()).toBeGreaterThan(0)
  })

  test('should have no split panes in single-pane mode', async ({ page }) => {
    await expect(page.locator(SELECTORS.splitPane)).toHaveCount(0)
  })
})

test.describe('Tab Content Integration', () => {
  test('should display Inbox content when Inbox tab is active', async ({ page }) => {
    await openPage(page, 'tasks')
    await openPage(page, 'inbox')
    const id = await activeTab(page).getAttribute('data-tab-id')
    await expect(
      page.locator(`[data-tab-content="${id}"] [data-inbox-scroll]`).first()
    ).toBeVisible()
  })

  // Settings is a workspace view over the panes, not a tab (see `openSettingsView`): it opens on
  // Cmd/Ctrl+, and the tabs are back with an active one once it closes.
  test('should display Settings when Settings tab is opened', async ({ page }) => {
    await blur(page)
    await page.keyboard.press(`${MOD}+,`)
    await expect(page.getByTestId('settings-view')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-view')).toHaveCount(0)
    await expect(activeTab(page)).toBeVisible()
  })

  test('should switch content when switching tabs', async ({ page }) => {
    await openPage(page, 'inbox')
    await openPage(page, 'tasks')
    const tasksContent = await page.locator(SELECTORS.tabContent).first().textContent()

    await tabNamed(page, 'Inbox').click()
    await expect(activeTab(page)).toContainText('Inbox')
    await expect
      .poll(() => page.locator(SELECTORS.tabContent).first().textContent())
      .not.toBe(tasksContent)
  })
})

test.describe('Session Persistence', () => {
  test('should have a tab on fresh launch (default Inbox)', async ({ page }) => {
    expect(await tabs(page).count()).toBeGreaterThanOrEqual(1)
    expect((await activeTab(page).textContent())?.trim()).toBeTruthy()
  })

  // #3547: a graceful quit and a relaunch on the same app-data dir bring back the panes, their
  // tabs and the active tab. Electron's spec has no relaunch case; `tab-session-restore` covers a
  // single note tab and the quit kinds.
  test('should restore split panes and their tabs after a graceful quit and relaunch', async ({
    app,
    page
  }) => {
    const panes = page.locator(SELECTORS.tabPane)
    const paneTab = (pane: Locator, title: string) =>
      pane.locator(`${SELECTORS.tab}:has-text("${title}")`)
    const activePaneTab = () =>
      page.locator(`${SELECTORS.tabPane}[data-pane-active="true"] ${SELECTORS.activeTab}`)

    await openPage(page, 'journal')
    await splitTasksRight(app, page)
    await expect(activePaneTab()).toHaveCount(1)
    await expect(activePaneTab()).toContainText('Tasks')

    await restart(app)
    await appReady(page)
    await waitForAppReady(page)

    await expect(panes).toHaveCount(2, { timeout: 30_000 })
    for (const title of ['Journal', 'Inbox']) {
      await expect(paneTab(panes.nth(0), title)).toHaveCount(1)
    }
    await expect(paneTab(panes.nth(0), 'Tasks')).toHaveCount(0)
    await expect(paneTab(panes.nth(1), 'Tasks')).toHaveCount(1)
    await expect(activePaneTab()).toContainText('Tasks')
  })
})

test.describe('Edge Cases', () => {
  test('should handle rapid tab switching without crash', async ({ page }) => {
    for (const name of ['inbox', 'tasks', 'journal', 'inbox', 'tasks'] as const) {
      await openPage(page, name)
    }
    expect(await tabs(page).count()).toBeGreaterThanOrEqual(1)
    await expect(activeTab(page)).toContainText('Tasks')
  })

  test('should handle opening and closing many tabs', async ({ page }) => {
    await openPage(page, 'inbox')
    await openPage(page, 'tasks')
    await openPage(page, 'journal')
    const peakCount = await tabs(page).count()

    await closeTab(page, 'Journal')
    await expect(tabs(page)).toHaveCount(peakCount - 1)
    await closeTab(page, 'Tasks')
    await expect(tabs(page)).toHaveCount(peakCount - 2)
    await expect(activeTab(page)).toBeVisible()
  })

  test('should not crash when clicking sidebar items rapidly', async ({ page }) => {
    // No wait between clicks: a stress of the open path.
    for (const name of ['inbox', 'tasks', 'journal', 'inbox', 'graph', 'tasks'] as const) {
      await railButton(page, name).click()
    }
    await expect(page.locator(SELECTORS.splitViewContainer).first()).toBeVisible()
    await expect(activeTab(page)).toContainText('Tasks')
  })
})

// ⌘K outside a field waits for a chord key before it opens search (VS Code's model). Electron
// opened search at once, so these chords never ran there (#5955).
test.describe('Chord Shortcuts', () => {
  test('toggle-maximize chord collapses then restores sibling panes', async ({ app, page }) => {
    await splitTasksRight(app, page)

    await chord(page, 'm')
    await expect(page.locator(SELECTORS.tabPane)).toHaveCount(1)

    await chord(page, 'm')
    await expect(page.locator(SELECTORS.tabPane)).toHaveCount(2)
  })

  test('reset-splits chord restores even ratios', async ({ app, page }) => {
    await splitTasksRight(app, page)
    const panes = page.locator(SELECTORS.tabPane)
    const widths = () =>
      panes.evaluateAll((els: Element[]) => els.map((el) => el.getBoundingClientRect().width))
    const skew = async (): Promise<number> => {
      const [a, b] = await widths()
      return Math.abs(a - b) / Math.max(a, b)
    }

    // A split opens even, so the reset only shows once the divider has moved (the handle takes
    // mouse events, which WebDriver sends).
    const handle = await page.getByRole('separator', { name: 'Resize panes' }).first().boundingBox()
    if (!handle) throw new Error('the split has no resize handle')
    const x = handle.x + handle.width / 2
    const y = handle.y + handle.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 150, y)
    await page.mouse.up()
    await expect.poll(skew).toBeGreaterThan(0.15)

    await chord(page, '=')
    await expect(panes).toHaveCount(2)

    await expect.poll(async () => (await skew()) < 0.15).toBe(true)
  })
})

test.describe('Tab Hover Preview', () => {
  test('should show preview card when hovering a note tab', async ({ page }) => {
    const title = `Preview Test ${Date.now()}`
    const tab = await openNoteTab(page, title, 'Some preview content for testing the hover card.')

    await pointerHover(tab)
    await expect(hoverCard(page, title)).toBeVisible()
  })

  test('should NOT show preview card when hovering a singleton tab', async ({ page }) => {
    await openPage(page, 'tasks')
    await openPage(page, 'inbox')

    const inbox = tabNamed(page, 'Inbox')
    // A singleton tab sits in no hover trigger at all, so nothing can open a card for it.
    expect(
      await inbox.evaluate((el: Element) => el.closest('[data-tab-hover-trigger]') !== null)
    ).toBe(false)
    await pointerHover(inbox)
    // Past the card's 400 ms open delay.
    await page.waitForTimeout(800)
    expect(await openCards(page)).toBe(0)
  })

  test('should show snippet in preview card if note has content', async ({ page }) => {
    const title = `Snippet Test ${Date.now()}`
    const snippet = 'This is the first paragraph that should appear in the preview snippet.'
    const tab = await openNoteTab(page, title, snippet)

    await pointerHover(tab)
    await expect(hoverCard(page, title).getByTestId('tab-preview-snippet')).toContainText(
      'This is the first paragraph'
    )
  })

  test('should dismiss preview when mouse moves away', async ({ page }) => {
    const title = `Dismiss Test ${Date.now()}`
    const tab = await openNoteTab(page, title, 'Content for dismiss test.')
    await pointerHover(tab)
    await expect(hoverCard(page, title)).toBeVisible()

    await pointerLeave(tab)
    await expect(hoverCard(page, title)).toHaveCount(0)
  })
})
