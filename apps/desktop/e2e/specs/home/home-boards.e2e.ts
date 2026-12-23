// The Home board switcher and board manager (group B of Electron's `tests/e2e/home-dashboard.e2e.ts`,
// Step 30c2, #3547): select and create boards, rename, reorder and delete them in the manager, and
// the active board across a reload. Every test runs against a fresh temp vault. The board and its
// widgets are in `home-dashboard.e2e.ts`.
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import {
  allWidgets,
  type Board,
  boardItems,
  createAndSelectBoard,
  createBoard,
  listBoards,
  openSwitcher,
  ready,
  reload,
  SEL,
  selectBoard,
  T,
  waitForSeed
} from './home-board'

const ACTIVE_KEY = 'memry-home-active-board'

const byPosition = (boards: Board[]): Board[] =>
  boards.toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0))

async function openBoardManager(page: Page): Promise<void> {
  await openSwitcher(page)
  await page.locator(SEL.manageBoards).click()
  await expect(page.locator(SEL.manager)).toBeVisible(T)
  await expect(page.locator(SEL.managerRow).first()).toBeVisible(T)
}

async function closeBoardManager(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.locator(SEL.manager)).toBeHidden(T)
}

const boardIdsInOrder = async (page: Page): Promise<string[]> =>
  byPosition(await listBoards(page)).map((b) => b.id)

const managerHandle = (page: Page, boardId: string): Locator =>
  page.locator(`${SEL.managerRow}[data-board-id="${boardId}"] ${SEL.managerDrag}`).first()

/** Two boards with the manager open; returns their ids in the saved order. */
async function openManagerWithTwoBoards(page: Page): Promise<string[]> {
  await ready(page)
  await waitForSeed(page)
  await createBoard(page)
  await expect.poll(async () => (await listBoards(page)).length, T).toBe(2)
  const before = await boardIdsInOrder(page)
  await openBoardManager(page)
  return before
}

/** dnd-kit moves the row the dragged one passes once it has measured the drag over that row. */
const waitForRowShift = (page: Page, boardId: string): Promise<void> =>
  expect
    .poll(
      () =>
        page
          .locator(`${SEL.managerRow}[data-board-id="${boardId}"]`)
          .evaluate((row: HTMLElement) => row.style.transform),
      T
    )
    .toMatch(/translate3d\(\S+, [1-9]/)

/** The two boards trade places, in `data.db` and still after a reload. */
async function expectBoardsSwapped(page: Page, before: string[]): Promise<void> {
  const swapped = [before[1], before[0]].join(',')
  await expect.poll(async () => (await boardIdsInOrder(page)).join(','), T).toBe(swapped)

  await closeBoardManager(page)
  await reload(page)
  expect((await boardIdsInOrder(page)).join(',')).toBe(swapped)
}

/**
 * One pointer event on a handle, as a mouse makes it. WKWebView's WebDriver sends no `pointermove`
 * (HOOKS.md, Porting a spec), so a drag is dispatched in the page, as
 * `specs/editor/table-cell-image.e2e.ts` does for its grip.
 */
const pointerAt = (
  handle: Locator,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  x: number,
  y: number
): Promise<void> =>
  handle.evaluate(
    (el: HTMLElement, p: { type: string; x: number; y: number }) => {
      el.dispatchEvent(
        new PointerEvent(p.type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          buttons: p.type === 'pointerup' ? 0 : 1,
          clientX: p.x,
          clientY: p.y
        })
      )
    },
    { type, x, y }
  )

const activeBoardId = (page: Page): Promise<string | null> =>
  page.evaluate((key: string) => localStorage.getItem(key), ACTIVE_KEY)

test.describe('Home Dashboard — B: board switcher & multi-board', () => {
  test('B1: one menu item per board, ordered by position', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await createBoard(page)
    await expect.poll(async () => (await listBoards(page)).length, T).toBe(2)

    const ordered = byPosition(await listBoards(page))
    await openSwitcher(page)
    await expect(boardItems(page)).toHaveCount(2, T)
    const itemIds = await page.evaluate(
      (sel: string) =>
        Array.from(document.querySelectorAll(sel)).map((n) => n.getAttribute('data-board-id')),
      SEL.boardItem
    )
    expect(itemIds).toEqual(ordered.map((b) => b.id))
  })

  test('B2: creating a board increases the board count by one', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const before = (await listBoards(page)).length
    await createBoard(page)
    await expect.poll(async () => (await listBoards(page)).length, T).toBe(before + 1)
  })

  test('B3: a new board is empty (zero widgets)', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await createAndSelectBoard(page)
    await expect(allWidgets(page)).toHaveCount(0, T)
  })

  test('B4: selecting a different board swaps the grid to its widgets', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const home = (await listBoards(page)).find((b) => b.name === 'Home')!
    await createAndSelectBoard(page)
    await expect(allWidgets(page)).toHaveCount(0, T)

    await selectBoard(page, home.id)
    await expect(page.locator(SEL.switcher)).toContainText('Home', T)
    await expect(allWidgets(page)).toHaveCount(2, T)
  })

  test('B5: active board persists across reload', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    const board = await createAndSelectBoard(page)

    await reload(page)
    await expect(page.locator(SEL.switcher)).toContainText(board.name, T)
    expect(await activeBoardId(page)).toBe(board.id)
    await expect(allWidgets(page)).toHaveCount(0, T)
  })

  test('B6: active-board fallback — cleared localStorage activates first board', async ({
    page
  }) => {
    await ready(page)
    await waitForSeed(page)
    await createAndSelectBoard(page)

    await page.evaluate((key: string) => localStorage.removeItem(key), ACTIVE_KEY)
    await reload(page)

    const first = byPosition(await listBoards(page))[0]
    await expect(page.locator(SEL.switcher)).toContainText(first.name, T)
  })

  test('B7: renaming a board from the manager persists and re-labels the switcher', async ({
    page
  }) => {
    await ready(page)
    await waitForSeed(page)
    const [board] = await listBoards(page)
    await openBoardManager(page)

    await page
      .locator(`${SEL.managerRow}[data-board-id="${board.id}"] ${SEL.managerRename}`)
      .click()

    // A Radix menu gives focus back to its trigger ~150 ms after it unmounts, which would blur
    // the field and commit the unchanged name: the field must keep focus past that.
    const input = page.locator(SEL.managerNameInput)
    await expect(input).toBeFocused(T)
    await page.waitForTimeout(600)
    await expect(input).toBeVisible()
    await expect(input).toBeFocused()

    await input.fill('Planning')
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => (await listBoards(page)).find((b) => b.id === board.id)?.name, T)
      .toBe('Planning')

    await closeBoardManager(page)
    await expect(page.locator(SEL.switcher)).toContainText('Planning', T)
    await reload(page)
    await expect(page.locator(SEL.switcher)).toContainText('Planning', T)
  })

  test('B8: moving a row in the manager reorders the boards', async ({ page }) => {
    const before = await openManagerWithTwoBoards(page)

    // dnd-kit's keyboard sensor (Enter, ArrowUp, Enter) on the row's handle runs the same
    // `onReorder` as a pointer drag (B8b). Its Space key arrives with an empty `code` on
    // WKWebView's WebDriver, which dnd-kit does not read as Space.
    const handle = managerHandle(page, before[1])
    await handle.focus()
    await page.keyboard.press('Enter')
    await expect(handle).toHaveAttribute('aria-pressed', 'true', T)
    await page.keyboard.press('ArrowUp')
    await waitForRowShift(page, before[0])
    await page.keyboard.press('Enter')

    await expectBoardsSwapped(page, before)
  })

  test('B8b: dragging a row handle with the pointer reorders the boards', async ({ page }) => {
    const before = await openManagerWithTwoBoards(page)

    // `PointerSensor` starts the drag after 6 px of movement, then dnd-kit measures the rows and
    // finds the one the pointer is over after the next move: each step waits for the state the
    // previous one sets, as a hand's pace would.
    const handle = managerHandle(page, before[1])
    const from = await handle.boundingBox()
    const target = await managerHandle(page, before[0]).boundingBox()
    if (!from || !target) throw new Error('the manager rows have no box')
    const x = from.x + from.width / 2
    const y = from.y + from.height / 2
    const over = y + (target.y - from.y)

    await pointerAt(handle, 'pointerdown', x, y)
    await pointerAt(handle, 'pointermove', x, y - 8)
    await expect(handle).toHaveAttribute('aria-pressed', 'true', T)
    await pointerAt(handle, 'pointermove', x, over)
    await waitForRowShift(page, before[0])
    await pointerAt(handle, 'pointerup', x, over)

    await expectBoardsSwapped(page, before)
  })

  test('B9: deleting a board from the manager removes it', async ({ page }) => {
    await ready(page)
    await waitForSeed(page)
    await createBoard(page)
    await expect.poll(async () => (await listBoards(page)).length, T).toBe(2)

    const doomed = (await listBoards(page)).find((b) => b.name !== 'Home')!
    await openBoardManager(page)
    await page
      .locator(`${SEL.managerRow}[data-board-id="${doomed.id}"] ${SEL.managerDelete}`)
      .click()

    await expect
      .poll(async () => (await listBoards(page)).map((b) => b.id), T)
      .not.toContain(doomed.id)
    // The last board cannot be deleted.
    await expect(page.locator(SEL.managerRow)).toHaveCount(1, T)
    await expect(page.locator(SEL.managerDelete)).toBeDisabled(T)
  })
})
