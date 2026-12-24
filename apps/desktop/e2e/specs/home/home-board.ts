// What the Home board specs share: the board's selectors, the first-run seed, the board switcher,
// and the boards as `data.db` holds them. `home-dashboard.e2e.ts` covers the board and its widgets,
// `home-boards.e2e.ts` the switcher and the board manager.
import { dismissFirstRunOnboarding } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

export const SEL = {
  homePage: '[data-testid="home-page"]',
  switcher: '[data-testid="home-layout-switcher"]',
  boardItem: '[data-testid="home-layout-item"]',
  newBoard: '[data-testid="home-layout-new"]',
  grid: '.home-grid',
  gallery: '[data-testid="widget-gallery"]',
  galleryItem: '[data-testid="widget-gallery-item"]',
  addWidgetTrigger: '[data-testid="add-widget-trigger"]',
  widget: '[data-testid="widget"]',
  widgetMenu: '[data-testid="widget-menu"]',
  homeTab: '[data-testid="nav-home"]',
  manageBoards: '[data-testid="home-layout-manage"]',
  manager: '[data-testid="board-manager"]',
  managerRow: '[data-testid="board-manager-row"]',
  managerDrag: '[data-testid="board-manager-drag"]',
  managerRename: '[data-testid="board-manager-rename"]',
  managerNameInput: '[data-testid="board-manager-name-input"]',
  managerDelete: '[data-testid="board-manager-delete"]',
  emptyState: '[data-testid="board-empty-state"]'
}

export const T = { timeout: 20_000 }

export interface Widget {
  id: string
  type: string
  x: number | null
  y: number | null
  w: number | null
  h: number | null
  config: Record<string, unknown>
}

export interface Board {
  id: string
  name: string
  position: number | null
  widgets: Widget[]
}

export async function ready(page: Page): Promise<void> {
  await appReady(page)
  await dismissFirstRunOnboarding(page)
}

export async function reload(page: Page): Promise<void> {
  await page.reload()
  await ready(page)
}

/** The first-run seed has made the default "Home" board and its two widgets. */
export async function waitForSeed(page: Page): Promise<void> {
  await expect(page.locator(SEL.homePage)).toBeVisible(T)
  await expect(page.locator(`${SEL.grid} ${SEL.widget}`)).toHaveCount(2, T)
}

export const allWidgets = (page: Page): Locator => page.locator(`${SEL.grid} ${SEL.widget}`)

/** The boards as `data.db` holds them, read through the renderer's command. */
export const listBoards = (page: Page): Promise<Board[]> => invoke<Board[]>(page, 'home_pages_list')

export const boardItems = (page: Page): Locator => page.locator(SEL.boardItem)

/** Opens the switcher from a closed state; Radix animates the menu in and out. */
export async function openSwitcher(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(boardItems(page))
    .toHaveCount(0)
    .catch(() => {})
  await page.locator(SEL.switcher).click()
  await expect(boardItems(page).first()).toBeVisible(T)
}

export async function createBoard(page: Page): Promise<void> {
  await openSwitcher(page)
  await page.locator(SEL.newBoard).click()
  await expect(boardItems(page).first()).toBeHidden(T)
}

export async function selectBoard(page: Page, boardId: string): Promise<void> {
  await openSwitcher(page)
  const item = page.locator(`${SEL.boardItem}[data-board-id="${boardId}"]`)
  await item.scrollIntoViewIfNeeded()
  await item.click()
  await expect(boardItems(page).first()).toBeHidden(T)
}

/** Creates a second board, switches to it, and returns it. */
export async function createAndSelectBoard(page: Page): Promise<Board> {
  await createBoard(page)
  await expect.poll(async () => (await listBoards(page)).length, T).toBe(2)
  const board = (await listBoards(page)).find((b) => b.name !== 'Home')!
  await selectBoard(page, board.id)
  await expect(page.locator(SEL.switcher)).toContainText(board.name, T)
  return board
}
