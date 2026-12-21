import type { listen } from '@tauri-apps/api/event'
import type { HomePageUpdatedEvent, SyncItemSyncedEvent } from '../../../src/generated/bindings'
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { syncBothAndWait, waitForSyncOnline } from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'
import { type Board, SEL, selectBoard, T } from '../home/home-board'

declare global {
  interface Window {
    homeRenameEvents?: { updated: number; pullPages: number }
    mountedHomeName?: () => string | null
  }
}

async function observeRename(page: Page, id: string): Promise<void> {
  await page.evaluate(async (boardId: string) => {
    const api: typeof window.__TAURI__ & { event?: { listen: typeof listen } } = window.__TAURI__
    if (!api.event) throw new Error('Missing native event API')
    const seen = { updated: 0, pullPages: 0 }
    window.homeRenameEvents = seen
    await Promise.all([
      api.event.listen<HomePageUpdatedEvent>('home-page-updated-event', ({ payload }) => {
        if (payload.id === boardId) seen.updated++
      }),
      api.event.listen<SyncItemSyncedEvent>('sync-item-synced-event', ({ payload }) => {
        if (payload.operation !== 'pull') return
        if (payload.items.some((item) => item.type === 'home_page' && item.itemId === boardId)) {
          seen.pullPages++
        }
      })
    ])
  }, id)
}

async function expectMountedName(page: Page, name: string): Promise<void> {
  let previous: string | null = null
  await expect
    .poll(
      async () => {
        const sample = await page.evaluate(() => ({
          current: window.mountedHomeName?.() ?? null,
          events: window.homeRenameEvents
        }))
        const result = { previous, ...sample }
        previous = sample.current
        return result
      },
      { timeout: 60_000 }
    )
    .toMatchObject({ previous: name, current: name })
}

test('a peer rename reaches the same visible Home board without reopening it', async ({
  page,
  pageB,
  bootstrappedSyncPair: _pair
}) => {
  test.setTimeout(240_000)
  await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
  // First-run Home boards can differ. Select the exact board A created, not the first seed.
  const before = 'Peer draft'
  const after = 'Peer review'
  const { id } = await invoke<Board>(page, 'home_pages_create', {
    input: { name: before, widgets: [] }
  })
  await syncBothAndWait(page, pageB)
  await expect
    .poll(() => invoke<Board | null>(pageB, 'home_pages_get', { id }), { timeout: 60_000 })
    .toMatchObject({ id, name: before })
  await expect(pageB.locator(SEL.homePage)).toBeVisible(T)
  await selectBoard(pageB, id)
  await expect(pageB.locator(SEL.switcher)).toHaveText(before, T)
  await expect(pageB.locator(SEL.emptyState)).toBeVisible(T)
  await pageB.evaluate((sel: typeof SEL) => {
    const home = document.querySelector(sel.homePage)
    const title = home?.querySelector(sel.switcher)
    const board = home?.querySelector(sel.emptyState)
    const grid = home?.querySelector(sel.grid)
    if (!home || !title || !board || !grid) throw new Error('Missing Home board elements')
    window.mountedHomeName = () => {
      if (!home.isConnected || !home.contains(grid)) return null
      for (const element of [title, board]) {
        const { x, y, width, height } = element.getBoundingClientRect()
        const hit = document.elementFromPoint(x + width / 2, y + height / 2)
        if (!home.contains(element) || !hit || !element.contains(hit)) return null
      }
      return title.textContent?.trim() ?? null
    }
  }, SEL)
  await Promise.all([observeRename(page, id), observeRename(pageB, id)])
  await expectMountedName(pageB, before)

  const renamed = await invoke<Board>(page, 'home_pages_update', { input: { id, name: after } })
  expect(renamed).toMatchObject({ id, name: after })
  await expectMountedName(pageB, after)
  const [localA, remoteB] = await Promise.all([
    page.evaluate(() => window.homeRenameEvents),
    pageB.evaluate(() => window.homeRenameEvents)
  ])
  console.log('[home-rename] native observations', JSON.stringify({ localA, remoteB }))
  expect(localA?.updated).toBe(1)
  expect(remoteB?.updated).toBe(1)
})
