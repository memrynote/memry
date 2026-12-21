import type { listen } from '@tauri-apps/api/event'
import type {
  BookmarkCreatedEvent,
  BookmarkDeletedEvent,
  BookmarksReorderedEvent,
  BookmarkView,
  SyncItemSyncedEvent
} from '../../../src/generated/bindings'
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { syncBothAndWait, waitForSyncOnline } from '../../harness/network-control'
import { createNote, expandSection, getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'

interface Observations {
  created: string[]
  reordered: string[][]
  deleted: string[]
  pulls: SyncItemSyncedEvent['items'][]
}

declare global {
  interface Window {
    bookmarkEvents?: Observations
    mountedBookmarks?: () => string[] | null
  }
}

async function observe(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const api: typeof window.__TAURI__ & { event?: { listen: typeof listen } } = window.__TAURI__
    if (!api.event) throw new Error('Missing native event API')
    const seen: Observations = { created: [], reordered: [], deleted: [], pulls: [] }
    window.bookmarkEvents = seen
    await Promise.all([
      api.event.listen<BookmarkCreatedEvent>('bookmark-created-event', ({ payload }) => {
        seen.created.push(payload.bookmark.id)
      }),
      api.event.listen<BookmarksReorderedEvent>('bookmarks-reordered-event', ({ payload }) => {
        seen.reordered.push(payload.bookmarkIds)
      }),
      api.event.listen<BookmarkDeletedEvent>('bookmark-deleted-event', ({ payload }) => {
        seen.deleted.push(payload.id)
      }),
      api.event.listen<SyncItemSyncedEvent>('sync-item-synced-event', ({ payload }) => {
        if (payload.operation !== 'pull') return
        const bookmarks = payload.items.filter((item) => item.type === 'bookmark')
        if (bookmarks.length) seen.pulls.push(bookmarks)
      })
    ])
  })
}

async function observations(page: Page): Promise<Observations> {
  return page.evaluate(() => {
    if (!window.bookmarkEvents) throw new Error('Lost bookmark event observer')
    return window.bookmarkEvents
  })
}

async function expectRows(page: Page, titles: string[]): Promise<void> {
  let previous: string[] | null = null
  await expect
    .poll(
      async () => {
        const current = await page.evaluate(() => window.mountedBookmarks?.() ?? null)
        const samples = [previous, current]
        previous = current
        return samples
      },
      { timeout: 60_000 }
    )
    .toEqual([titles, titles])
}

test('peer bookmark add, reorder and delete update the mounted manual sidebar', async ({
  page,
  pageB,
  bootstrappedSyncPair: _pair
}) => {
  test.setTimeout(300_000)
  await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
  const keep = await createNote(page, { title: 'Peer Zulu' })
  const next = await createNote(page, { title: 'Peer Alpha' })
  await syncBothAndWait(page, pageB)
  for (const { id, title } of [keep, next]) {
    await expect.poll(() => getNote(pageB, id), { timeout: 60_000 }).toMatchObject({ id, title })
  }

  const add = (itemId: string) =>
    invoke<BookmarkView>(page, 'bookmarks_create', { input: { itemType: 'note', itemId } })
  const anchor = await add(keep.id)
  await syncBothAndWait(page, pageB)
  await expandSection(pageB, 'bookmarks')
  const buttons =
    '#section-content-bookmarks [data-sidebar="menu-item"] [data-sidebar="menu-button"]'
  await expect(pageB.locator(buttons)).toHaveText(keep.title, { timeout: 60_000 })
  await pageB.evaluate((selector: string) => {
    const original = document.querySelector(selector)
    const list = original?.closest('[data-sidebar="menu-item"]')?.parentElement
    if (!original || !list) throw new Error('Missing initial bookmark')
    window.mountedBookmarks = () => {
      if (!list.isConnected || !list.contains(original)) return null
      if (!document.querySelector('#section-header-bookmarks[aria-expanded="true"]')) return null
      const sort = document.querySelector('[data-testid="sidebar-sort-bookmarks"]')
      if (sort?.getAttribute('data-sort-mode') !== 'manual') return null
      const rows = [...document.querySelectorAll(selector)]
      for (const row of rows) {
        const { x, y, width, height } = row.getBoundingClientRect()
        const hit = document.elementFromPoint(x + width / 2, y + height / 2)
        if (!list.contains(row) || !hit || !row.contains(hit)) return null
      }
      return rows.map((row) => row.textContent?.trim() ?? '')
    }
  }, buttons)
  await expectRows(pageB, [keep.title])
  await Promise.all([observe(page), observe(pageB)])

  // From this point B only observes. Wait for each distinct order before the next write.
  const added = await add(next.id)
  await expectRows(pageB, [keep.title, next.title])
  const bookmarkIds = [added.id, anchor.id]
  await invoke(page, 'bookmarks_reorder', { bookmarkIds })
  await expectRows(pageB, [next.title, keep.title])
  await invoke(page, 'bookmarks_delete', { id: added.id })
  await expectRows(pageB, [keep.title])

  const [local, remote] = await Promise.all([observations(page), observations(pageB)])
  const counts = (seen: Observations) => ({
    created: seen.created.filter((id) => id === added.id).length,
    reordered: seen.reordered.filter(
      (ids) => ids.length === 2 && ids[0] === added.id && ids[1] === anchor.id
    ).length,
    deleted: seen.deleted.filter((id) => id === added.id).length
  })
  const report = {
    localA: counts(local),
    remoteB: counts(remote),
    bookmarkPullPagesB: remote.pulls.map((items) =>
      items.map(({ itemId, itemOperation }) => ({
        row: itemId === added.id ? 'added' : itemId === anchor.id ? 'anchor' : 'other',
        itemOperation
      }))
    )
  }
  console.log('[bookmarks] native observations', JSON.stringify(report))
  expect(report.localA).toEqual({ created: 1, reordered: 1, deleted: 1 })
  expect(report.remoteB).toEqual({ created: 1, reordered: 1, deleted: 1 })
})
