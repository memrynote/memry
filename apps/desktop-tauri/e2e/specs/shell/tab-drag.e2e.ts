// Tabs dragged with dnd-kit: a reorder inside one strip, a move into another pane's strip, and a
// drop on a pane's edge that splits it (#3547 "dnd-surfaces": the tab strip and split edges).
// Electron has the same code (apps/desktop/src/renderer/src/components/tabs/tab-drag-provider.tsx:30,38)
// and no tab-drag e2e. The drags go through `PointerDrag`, as in app-rail-order: the WebDriver
// pointer reaches WKWebView with `buttons` 0, so a PointerSensor never activates from it.
//
// The edge zones a tab drag uses are `SplitDropZones` (dnd-kit droppables over the pane's
// content). `native-drop-zones` is the same layout for a sidebar row's native drag, a tree
// surface, so this spec does not touch it.
import { SELECTORS, setOpenPagesInNewTab, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { createNote, vaultOpen } from '../../harness/notes'
import { PointerDrag, type Point } from '../../harness/pointer-drag'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'
import { restart } from '../../harness/tauri-lifecycle'

/** Each case starts on a ready app where a page click opens its own tab (the default, #1644). */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await appReady(page)
    await waitForAppReady(page)
    await setOpenPagesInNewTab(page, true)
    await use(page)
  }
})

const KEY_PREFIX = 'memry_tab_state:'

interface StoredTab {
  entityId?: string
}

interface StoredTabState {
  tabGroups: Record<string, { tabs: StoredTab[] }>
}

interface OpenedNote {
  id: string
  title: string
}

const panes = (page: Page): Locator => page.locator(SELECTORS.tabPane)
const tabNamed = (page: Page, title: string): Locator =>
  page.locator(SELECTORS.tab).filter({ hasText: title }).first()

/** Creates and opens three notes, each in its own tab, in the order A, B, C. */
async function openThreeNotes(page: Page): Promise<OpenedNote[]> {
  await vaultOpen(page)
  const suffix = Math.random().toString(36).slice(2, 8)
  const opened: OpenedNote[] = []
  for (const name of ['A', 'B', 'C']) {
    const title = `Drag ${name} ${suffix}`
    const note = await createNote(page, { title, content: 'Body.' })
    await openNoteByHandle(page, { id: note.id, title, emoji: null })
    opened.push({ id: note.id, title })
  }
  return opened
}

/** The ids of the panes on screen, in document order. */
function paneIds(page: Page): Promise<string[]> {
  return page.evaluate(
    (selector: string) =>
      Array.from(document.querySelectorAll(selector)).map(
        (node) => node.getAttribute('data-pane-id') ?? ''
      ),
    SELECTORS.tabPane
  )
}

/**
 * Which of `titles` each tab of a pane's strip shows, in strip order. Tabs the case did not open
 * (the start page) are left out, so the result is the order of the case's own tabs.
 */
function stripTitles(page: Page, paneId: string, titles: string[]): Promise<string[]> {
  return page.evaluate(
    ({ pane, tab, wanted }: { pane: string; tab: string; wanted: string[] }) =>
      Array.from(document.querySelectorAll(`${pane} ${tab}`))
        .map((node) => wanted.find((title) => node.textContent?.includes(title)) ?? '')
        .filter((title) => title !== ''),
    {
      pane: `${SELECTORS.tabPane}[data-pane-id="${paneId}"]`,
      tab: SELECTORS.tab,
      wanted: titles
    }
  )
}

/** The note ids of every stored tab group, in stored order, for every vault-scoped tab state. */
function storedNoteOrders(page: Page, noteIds: string[]): Promise<string[][]> {
  return page.evaluate(
    ({ prefix, ids }: { prefix: string; ids: string[] }) => {
      const orders: string[][] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key?.startsWith(prefix)) continue
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the renderer's PersistedTabState, read back from its own store
        const state = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<StoredTabState>
        for (const group of Object.values(state.tabGroups ?? {})) {
          const order = group.tabs
            .map((tab) => tab.entityId ?? '')
            .filter((entityId) => ids.includes(entityId))
          if (order.length > 0) orders.push(order)
        }
      }
      return orders
    },
    { prefix: KEY_PREFIX, ids: noteIds }
  )
}

async function centerOf(target: Locator): Promise<Point> {
  const box = await target.boundingBox()
  if (!box) throw new Error('centerOf: target has no box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Presses on `from`, moves past the 8px activation distance along the way to `to`, then glides to
 * `to` and drops. Starting on the tab's centre keeps the dragged rect centred on the pointer, so
 * closest-centre collision picks the tab under the drop point.
 */
async function dragTo(page: Page, from: Point, to: Point): Promise<void> {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.hypot(dx, dy) || 1
  const drag = await PointerDrag.press(page, from)
  await drag.glide({ x: from.x + (dx / length) * 12, y: from.y + (dy / length) * 12 }, 5)
  await drag.glide(to, 15)
  await drag.release()
}

test.describe('Tab drag', () => {
  test('a tab dragged before the first one keeps its place after a relaunch', async ({
    app,
    page
  }) => {
    test.slow()
    const [a, b, c] = await openThreeNotes(page)
    const titles = [a.title, b.title, c.title]
    const [pane] = await paneIds(page)
    expect(await stripTitles(page, pane, titles)).toEqual(titles)

    await dragTo(
      page,
      await centerOf(tabNamed(page, c.title)),
      await centerOf(tabNamed(page, a.title))
    )

    const moved = [c.title, a.title, b.title]
    await expect
      .poll(async () => (await stripTitles(page, pane, titles)).join(' | '), { timeout: 20_000 })
      .toBe(moved.join(' | '))
    const movedIds = [c.id, a.id, b.id]
    await expect
      .poll(async () => JSON.stringify(await storedNoteOrders(page, movedIds)), { timeout: 20_000 })
      .toBe(JSON.stringify([movedIds]))

    await restart(app)
    // Read before any UI call, so nothing this case does writes the state it checks.
    expect(await storedNoteOrders(page, movedIds)).toEqual([movedIds])

    await vaultOpen(page)
    await expect
      .poll(
        async () => {
          const [restored] = await paneIds(page)
          return restored ? (await stripTitles(page, restored, titles)).join(' | ') : ''
        },
        { timeout: 30_000 }
      )
      .toBe(moved.join(' | '))
  })

  test('a tab dragged onto the other pane lands at the end of its strip', async ({ app, page }) => {
    const [a, b, c] = await openThreeNotes(page)
    const titles = [a.title, b.title, c.title]

    // Split through the tab menu, as tabs.e2e.ts does: C moves into a new pane on the right.
    await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection: 'split-right' })
    await tabNamed(page, c.title).click({ button: 'right' })
    await expect(panes(page)).toHaveCount(2)
    const [left, right] = await paneIds(page)
    await expect.poll(() => stripTitles(page, right, titles)).toEqual([c.title])
    await expect.poll(() => stripTitles(page, left, titles)).toEqual([a.title, b.title])

    await dragTo(
      page,
      await centerOf(tabNamed(page, a.title)),
      await centerOf(tabNamed(page, c.title))
    )

    await expect
      .poll(async () => (await stripTitles(page, right, titles)).join(' | '), { timeout: 20_000 })
      .toBe([c.title, a.title].join(' | '))
    // The strip keeps a leaving tab on screen until its exit animation ends.
    await expect.poll(() => stripTitles(page, left, titles)).toEqual([b.title])
    await expect(panes(page)).toHaveCount(2)
    await expect(tabNamed(page, a.title)).toHaveAttribute('data-group-id', right)
  })

  test('a tab dropped on the right edge of its pane splits it into a new pane', async ({
    page
  }) => {
    const [a, b, c] = await openThreeNotes(page)
    const titles = [a.title, b.title, c.title]
    await expect(panes(page)).toHaveCount(1)
    const [original] = await paneIds(page)

    // The edge zones cover the pane's content: the right one is its last quarter, full height.
    const contentBox = await page
      .locator(`${SELECTORS.tabPane}[data-pane-id="${original}"] ${SELECTORS.tabContent}`)
      .first()
      .boundingBox()
    if (!contentBox) throw new Error('the pane shows no tab content')
    const rightEdge = {
      x: contentBox.x + contentBox.width * 0.9,
      y: contentBox.y + contentBox.height / 2
    }

    await dragTo(page, await centerOf(tabNamed(page, c.title)), rightEdge)

    await expect(panes(page)).toHaveCount(2, { timeout: 20_000 })
    const after = await paneIds(page)
    const added = after.find((id) => id !== original)
    if (!added) throw new Error(`no new pane: ${JSON.stringify(after)}`)
    await expect.poll(() => stripTitles(page, added, titles)).toEqual([c.title])
    await expect.poll(() => stripTitles(page, original, titles)).toEqual([a.title, b.title])

    const originalBox = await panes(page).nth(after.indexOf(original)).boundingBox()
    const addedBox = await panes(page).nth(after.indexOf(added)).boundingBox()
    if (!originalBox || !addedBox) throw new Error('a pane has no box')
    // A right-edge drop puts the new pane after the original, side by side.
    expect(addedBox.x).toBeGreaterThan(originalBox.x)
    expect(Math.abs(addedBox.y - originalBox.y)).toBeLessThan(2)
  })
})
