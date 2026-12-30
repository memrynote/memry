// The Home board engine, ported from Electron's `tests/e2e/home-dashboard.e2e.ts` (Step 30c2,
// #3547): default landing, first-run seed, add, remove, resize and move widgets, layout persistence
// across a reload and a full app restart, per-board isolation, and edge cases. Every test runs
// against a fresh temp vault. The board switcher and the board manager (group B) are in
// `home-boards.e2e.ts`: in one file the spec ran 7 minutes on one worker and set the end of its
// Windows E2E shard. Widget content (Recently edited, Bookmarks, Journal) is in the `home-widget-*`
// and `home-journal-widget-*` specs.
//
// Group W is Tauri-only: the board and the tab strip use CSS `color-mix()` (`home-grid.css`,
// `board-empty-state.tsx`) and `@container` queries (`tab-bar-with-drag.tsx`,
// `regular-tab.tsx`). WebKitGTK has both from 2.42, so the ubuntu-22.04 leg reads the computed
// style the app's own classes produce: a dropped declaration reads as `transparent`, an ignored
// container query leaves the tab title showing.
import { invokeTest } from '../../harness/invoke-test'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import {
  allWidgets,
  type Board,
  boardItems,
  createAndSelectBoard,
  listBoards,
  openSwitcher,
  ready,
  reload,
  SEL,
  selectBoard,
  T,
  waitForSeed,
  type Widget
} from './home-board'

const REMOVE_LABEL = 'Remove'

/** Opens the add-widget dropdown; it closes after each pick. */
async function openWidgetGallery(page: Page): Promise<void> {
  const trigger = page.locator(SEL.addWidgetTrigger)
  await expect(trigger).toBeVisible(T)
  if (await page.locator(SEL.gallery).isVisible()) return
  await page.keyboard.press('Escape')
  await expect(page.locator(SEL.gallery))
    .toBeHidden()
    .catch(() => {})
  await trigger.click()
  await expect(page.locator(SEL.gallery)).toBeVisible(T)
}

async function addWidget(page: Page, type: string): Promise<void> {
  await openWidgetGallery(page)
  await page.locator(`${SEL.galleryItem}[data-widget-type="${type}"]`).click()
  await expect(page.locator(SEL.gallery)).toBeHidden(T)
}

const widgetsByType = (page: Page, type: string): Locator =>
  page.locator(`${SEL.grid} ${SEL.widget}[data-widget-type="${type}"]`)

async function removeWidget(page: Page, card: Locator): Promise<void> {
  await card.locator(SEL.widgetMenu).click()
  await page.getByRole('menuitem', { name: REMOVE_LABEL }).click()
}

/** Rewrites one widget of whichever board holds it. The RGL grip has no test hook. */
async function patchWidget(page: Page, widgetId: string, patch: Partial<Widget>): Promise<void> {
  const board = (await listBoards(page)).find((b) => b.widgets.some((w) => w.id === widgetId))
  if (!board) throw new Error(`no board with widget ${widgetId}`)
  const widgets = board.widgets.map((w) => (w.id === widgetId ? { ...w, ...patch } : w))
  await invoke(page, 'home_pages_update', { input: { id: board.id, widgets } })
}

async function widgetCoords(page: Page, boardId: string): Promise<Record<string, { x: unknown }>> {
  const board = (await listBoards(page)).find((b) => b.id === boardId)
  return Object.fromEntries((board?.widgets ?? []).map((w) => [w.id, { x: w.x }]))
}

test.describe('Home Dashboard — A: landing & seed', () => {
  test('A1: fresh vault lands on Home without manual navigation', async ({ page }) => {
    await ready(page)
    await expect(page.locator(SEL.homePage)).toBeVisible(T)
  })

  test('A2: default board named "Home" auto-seeded exactly once', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await expect(page.locator(SEL.switcher)).toContainText('Home', T)
    await openSwitcher(page)
    await expect(boardItems(page)).toHaveCount(1, T)
    await expect(boardItems(page).first()).toContainText('Home')
  })

  test('A3: seeded board renders the two default widgets', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(1)
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(1)
  })

  test('A4: seed runs once — reload keeps one board and two widgets', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await reload(page)
    await expect(page.locator(SEL.switcher)).toContainText('Home', T)
    await openSwitcher(page)
    await expect(boardItems(page)).toHaveCount(1, T)
    await page.keyboard.press('Escape')
    await expect(allWidgets(page)).toHaveCount(2, T)
  })

  test('A5: Home is a singleton tab — re-opening focuses the existing tab', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await expect(page.locator(SEL.homeTab)).toHaveCount(1)
    await page.locator(SEL.homeTab).first().click()
    await expect(page.locator(SEL.homeTab)).toHaveCount(1)
    await expect(page.locator(SEL.homePage)).toBeVisible()
  })
})

test.describe('Home Dashboard — C: add widget', () => {
  test('C1: gallery lists one item per registered widget type', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await openWidgetGallery(page)
    await expect(page.locator(SEL.gallery)).toBeVisible()
    await expect(
      page.locator(`${SEL.galleryItem}[data-widget-type="recently-edited"]`)
    ).toHaveCount(1)
    await expect(page.locator(`${SEL.galleryItem}[data-widget-type="bookmarks"]`)).toHaveCount(1)
  })

  test('C2: clicking a gallery item adds a widget of that type', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await addWidget(page, 'bookmarks')
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(2, T)
  })

  test('C3: adding the same type twice yields two cards (instances allowed)', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await addWidget(page, 'recently-edited')
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(2, T)
    await addWidget(page, 'recently-edited')
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(3, T)
  })

  test('C4: an added widget persists across reload', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await addWidget(page, 'bookmarks')
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(2, T)
    await reload(page)
    await expect(page.locator(SEL.grid)).toBeVisible(T)
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(2, T)
  })
})

test.describe('Home Dashboard — D: widget frame controls', () => {
  test('D1: remove deletes the card and persists across reload', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const bookmarks = widgetsByType(page, 'bookmarks')
    await expect(bookmarks).toHaveCount(1)
    const removedId = await bookmarks.first().getAttribute('data-widget-id')

    await removeWidget(page, bookmarks.first())
    await expect(bookmarks).toHaveCount(0, T)
    await expect(allWidgets(page)).toHaveCount(1, T)

    await reload(page)
    await expect(page.locator(`${SEL.widget}[data-widget-id="${removedId}"]`)).toHaveCount(0)
    await expect(allWidgets(page)).toHaveCount(1, T)
  })

  test('D2: resize updates the derived size tier and persists across reload', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const recent = widgetsByType(page, 'recently-edited').first()
    const widgetId = (await recent.getAttribute('data-widget-id'))!
    await expect(recent).toHaveAttribute('data-widget-size', 'M')

    await patchWidget(page, widgetId, { h: 2 })
    await reload(page)
    const card = page.locator(`${SEL.widget}[data-widget-id="${widgetId}"]`)
    await expect(card).toHaveAttribute('data-widget-size', 'S', T)
  })

  test('D3: size tier is derived from the grid span (S/M/L by height)', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const widgetId = (await widgetsByType(page, 'recently-edited')
      .first()
      .getAttribute('data-widget-id'))!
    const card = page.locator(`${SEL.widget}[data-widget-id="${widgetId}"]`)

    // sizeTier: h <= 2 is S, h <= 4 is M, else L.
    for (const [h, tier] of [
      [2, 'S'],
      [4, 'M'],
      [6, 'L']
    ] as const) {
      await patchWidget(page, widgetId, { h })
      await reload(page)
      await expect(card).toHaveAttribute('data-widget-size', tier, T)
    }
  })

  test('D4: a moved widget keeps its grid position across reload', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const cards = allWidgets(page)
    await expect(cards).toHaveCount(2)
    const boardId = (await listBoards(page))[0].id
    const movedId = (await cards.first().getAttribute('data-widget-id'))!

    // RGL compacts y vertically, so only the column is stable.
    await patchWidget(page, movedId, { x: 4, y: 8 })
    await reload(page)
    await expect(cards).toHaveCount(2, T)
    await expect.poll(async () => (await widgetCoords(page, boardId))[movedId]?.x, T).toBe(4)
  })
})

/** Adds a second recently-edited widget and shrinks bookmarks to the S tier; answers its id. */
async function composeLayout(page: Page): Promise<string> {
  await addWidget(page, 'recently-edited')
  await expect(widgetsByType(page, 'recently-edited')).toHaveCount(2, T)
  const bookmarkId = (await widgetsByType(page, 'bookmarks')
    .first()
    .getAttribute('data-widget-id'))!
  await patchWidget(page, bookmarkId, { h: 2 })
  await reload(page)
  await expect(page.locator(`${SEL.widget}[data-widget-id="${bookmarkId}"]`)).toHaveAttribute(
    'data-widget-size',
    'S',
    T
  )
  return bookmarkId
}

test.describe('Home Dashboard — E: layout persistence', () => {
  test('E1: composed layout (add/resize/reorder/remove) restored after reload', async ({
    page
  }) => {
    await ready(page)
    await waitForSeed(page)
    const bookmarkId = await composeLayout(page)

    const recentId = (await widgetsByType(page, 'recently-edited')
      .first()
      .getAttribute('data-widget-id'))!
    await patchWidget(page, recentId, { x: 4, y: 10 })
    const boardId = (await listBoards(page))[0].id

    await reload(page)
    await expect(allWidgets(page)).toHaveCount(3, T)
    await expect(page.locator(`${SEL.widget}[data-widget-id="${bookmarkId}"]`)).toHaveAttribute(
      'data-widget-size',
      'S',
      T
    )
    await expect.poll(async () => (await widgetCoords(page, boardId))[recentId]?.x, T).toBe(4)
  })

  test('E2: composed layout restored after full app restart (from data.db)', async ({
    app,
    page
  }) => {
    await ready(page)
    await waitForSeed(page)
    await composeLayout(page)

    const boardsBefore = await listBoards(page)
    expect(boardsBefore).toHaveLength(1)
    const shape = (b: Board) => b.widgets.map((w) => ({ type: w.type, w: w.w, h: w.h }))
    const widgetsBefore = shape(boardsBefore[0])

    // Electron relaunched with a new userData dir. `restart` keeps the webview profile, so
    // clear localStorage first: the layout must come from data.db.
    await page.evaluate(() => localStorage.clear())
    await restart(app)
    await ready(page)
    await expect(page.locator(SEL.homePage)).toBeVisible(T)
    await expect(allWidgets(page)).toHaveCount(3, T)

    const boardsAfter = await listBoards(page)
    expect(boardsAfter).toHaveLength(1)
    expect(shape(boardsAfter[0])).toEqual(widgetsBefore)
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(2, T)
    const bookmarks = widgetsByType(page, 'bookmarks')
    await expect(bookmarks).toHaveCount(1)
    await expect(bookmarks.first()).toHaveAttribute('data-widget-size', 'S')
  })

  test('E3: per-board isolation — each board keeps its own layout', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const home = (await listBoards(page)).find((b) => b.name === 'Home')!

    const board = await createAndSelectBoard(page)
    await expect(allWidgets(page)).toHaveCount(0, T)
    await addWidget(page, 'bookmarks')
    await expect(allWidgets(page)).toHaveCount(1, T)
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(1)

    await selectBoard(page, home.id)
    await expect(page.locator(SEL.switcher)).toContainText('Home', T)
    await expect(allWidgets(page)).toHaveCount(2, T)
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(1)
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(1)

    await selectBoard(page, board.id)
    await expect(page.locator(SEL.switcher)).toContainText(board.name, T)
    await expect(allWidgets(page)).toHaveCount(1, T)
    await expect(widgetsByType(page, 'bookmarks')).toHaveCount(1)
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(0)
  })
})

test.describe('Home Dashboard — H: edge cases', () => {
  test('H1: unknown widget type is skipped without crashing the board', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const board = (await listBoards(page))[0]
    const known = board.widgets.find((w) => w.type === 'recently-edited')
    expect(known).toBeTruthy()

    await invoke(page, 'home_pages_update', {
      input: {
        id: board.id,
        widgets: [
          { id: 'broken-1', type: 'does-not-exist', x: 0, y: 0, w: 4, h: 4, config: {} },
          known
        ]
      }
    })
    await reload(page)
    await expect(page.locator(SEL.homePage)).toBeVisible(T)

    const broken = page.locator(`${SEL.widget}[data-widget-id="broken-1"]`)
    await expect(broken).toHaveCount(1, T)
    await expect(broken.locator('[data-testid="widget-unknown"]')).toHaveCount(1)
    await expect(widgetsByType(page, 'recently-edited')).toHaveCount(1, T)
    await expect(allWidgets(page)).toHaveCount(2, T)
  })

  test('H2: an empty board renders an empty grid with a usable gallery', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await createAndSelectBoard(page)
    const grid = page.locator(SEL.grid)
    await expect(grid).toHaveCount(1)
    await expect(allWidgets(page)).toHaveCount(0, T)
    expect(await grid.evaluate((element: Element) => element.clientHeight)).toBe(0)
    await addWidget(page, 'bookmarks')
    await expect(allWidgets(page)).toHaveCount(1, T)
    await expect(grid).toBeVisible(T)
  })

  test('H3: rapid reloads after seed never create more than one Home board', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    for (let i = 0; i < 3; i += 1) {
      await reload(page)
      await expect(page.locator(SEL.homePage)).toBeVisible(T)
    }
    await expect(allWidgets(page).first()).toBeVisible(T)
    const boards = await listBoards(page)
    expect(boards.filter((b) => b.name === 'Home')).toHaveLength(1)
  })
})

/** `[major, minor]` of a `x.y.z` version string. */
const majorMinor = (version: string): [number, number] => {
  const [major, minor] = version.split('.').map(Number)
  return [major, minor]
}

test.describe('Home Dashboard — W: engine CSS (Tauri)', () => {
  test('W1: the linked WebKitGTK is 2.42 or newer on Linux', async ({ app }) => {
    const version = await invokeTest<string | null>(app, 'e2e_webkitgtk_version')
    console.log(`home-dashboard on ${process.platform}, WebKitGTK ${version ?? '-'}`)
    if (process.platform !== 'linux') {
      expect(version).toBeNull()
      return
    }
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    const [major, minor] = majorMinor(version!)
    expect(major * 1000 + minor).toBeGreaterThanOrEqual(2 * 1000 + 42)
  })

  test('W2: color-mix() paints the empty-board badge at 12% of the tint', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await createAndSelectBoard(page)
    const badge = page.locator(`${SEL.emptyState} > [aria-hidden="true"]`)
    await expect(badge).toBeVisible(T)

    // `bg-[color-mix(in_srgb,var(--tint)_12%,transparent)]`: Tailwind ships the mix inside
    // `@supports (color: color-mix(...))` over an opaque `var(--tint)` fallback, so an engine
    // without color-mix() paints the badge at alpha 1.
    const background = await page.evaluate(
      (sel: string) => getComputedStyle(document.querySelector(sel)!).backgroundColor,
      `${SEL.emptyState} > [aria-hidden="true"]`
    )
    console.log(`empty-board badge background: ${background}`)
    // `rgba(r, g, b, a)` or `color(srgb r g b / a)`; `rgb(...)` and no `/` have alpha 1.
    const match = /^rgba\(.*,\s*([\d.]+)\)$/.exec(background) ?? /\/\s*([\d.]+)\)$/.exec(background)
    const alpha = match ? Number(match[1]) : 1
    expect(alpha).toBeGreaterThan(0.1)
    expect(alpha).toBeLessThan(0.14)
  })

  test('W3: an @container query hides the Home tab title below 76px', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const tab = page.locator(SEL.homeTab)
    await expect(tab).toHaveCount(1)

    // The tab's wrapper is the `@container`; the title carries `@max-[76px]:hidden`.
    const read = () =>
      page.evaluate((sel: string) => {
        const tabEl = document.querySelector(sel)!
        const title = tabEl.querySelector('span.truncate')!
        return {
          containerType: getComputedStyle(tabEl.closest('[class~="@container"]')!).containerType,
          titleDisplay: getComputedStyle(title).display
        }
      }, SEL.homeTab)
    const squeeze = (width: string | null) =>
      page.evaluate(
        ([sel, w]: [string, string | null]) => {
          const wrapper = document
            .querySelector(sel)!
            .closest<HTMLElement>('[class~="@container"]')!
          if (w === null) {
            wrapper.style.removeProperty('width')
            wrapper.style.removeProperty('flex')
          } else {
            wrapper.style.setProperty('flex', 'none', 'important')
            wrapper.style.setProperty('width', w, 'important')
          }
        },
        [SEL.homeTab, width]
      )

    const wide = await read()
    expect(wide.containerType).toBe('inline-size')
    expect(wide.titleDisplay).not.toBe('none')

    await squeeze('60px')
    await expect.poll(async () => (await read()).titleDisplay, T).toBe('none')
    await squeeze(null)
    await expect.poll(async () => (await read()).titleDisplay, T).not.toBe('none')
  })
})
