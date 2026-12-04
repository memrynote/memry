// Saved filter events reach the renderer, ported from Electron's `saved-filters-events.e2e.ts`
// (Step 21, #3538). CRUD itself is covered by `tasks-kanban.e2e.ts`; this covers the event
// fan-out to the renderer's `onSavedFilterCreated/Updated/Deleted`, which subscribe through the
// generated `events.savedFilter*Event` bindings. The e2e build exposes them as
// `window.__memryE2eSavedFilterEvents` (renderer `main.tsx`), where Electron's spec used
// `window.api.onSavedFilter*`.
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test } from './task-specs'

interface SavedFilterView {
  id: string
  name: string
}

interface Seen {
  created: Array<{ savedFilter: SavedFilterView }>
  updated: Array<{ id: string; savedFilter: SavedFilterView }>
  deleted: Array<{ id: string }>
}

type Subscribe<T> = (callback: (event: T) => void, onListening: () => void) => () => void

interface EventWindow {
  __savedFilterEvents?: Seen
  __savedFilterUnlisten?: Array<() => void>
  __memryE2eSavedFilterEvents: {
    onSavedFilterCreated: Subscribe<Seen['created'][number]>
    onSavedFilterUpdated: Subscribe<Seen['updated'][number]>
    onSavedFilterDeleted: Subscribe<Seen['deleted'][number]>
  }
}

/**
 * Subscribes the page through the renderer's own subscription helpers and resolves once all three
 * listeners are live: a Tauri listener misses events sent before main answers its `listen` call,
 * where Electron's `ipcRenderer.on` was live at once.
 */
async function subscribe(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const target = window as unknown as EventWindow
    const seen: Seen = { created: [], updated: [], deleted: [] }
    target.__savedFilterEvents = seen
    const api = target.__memryE2eSavedFilterEvents
    const live = (on: (onListening: () => void) => () => void): Promise<() => void> =>
      new Promise((resolve) => {
        const off = on(() => resolve(off))
      })
    target.__savedFilterUnlisten = await Promise.all([
      live((onLive) => api.onSavedFilterCreated((event) => seen.created.push(event), onLive)),
      live((onLive) => api.onSavedFilterUpdated((event) => seen.updated.push(event), onLive)),
      live((onLive) => api.onSavedFilterDeleted((event) => seen.deleted.push(event), onLive))
    ])
  })
}

const seen = (page: Page): Promise<Seen> =>
  page.evaluate(() => (window as unknown as EventWindow).__savedFilterEvents!)

test.describe('Saved filter IPC events E2E', () => {
  test('create/update/delete emit their events to renderer subscribers', async ({ page }) => {
    await ready(page)

    const filterName = `Events ${Date.now()}`
    await subscribe(page)

    const created = await invoke<{
      success: boolean
      savedFilter: SavedFilterView | null
      error?: string | null
    }>(page, 'saved_filters_create', {
      input: {
        name: filterName,
        config: {
          filters: {
            search: '',
            projectIds: [],
            priorities: [],
            dueDate: { type: 'any', customStart: null, customEnd: null },
            tags: [],
            statusIds: [],
            completion: 'all',
            repeatType: 'all',
            hasTime: 'all'
          },
          sort: { field: 'priority', direction: 'desc' },
          starred: false
        }
      }
    })
    if (!created.success || !created.savedFilter) {
      throw new Error(created.error ?? 'create failed')
    }
    const id = created.savedFilter.id

    await invoke(page, 'saved_filters_update', { input: { id, name: `${filterName} Updated` } })
    await invoke(page, 'saved_filters_delete', { id })

    // Electron waited 150 ms after each call; the delete is the last event, so wait for it.
    await expect
      .poll(async () => (await seen(page)).deleted.map((event) => event.id), { timeout: 10_000 })
      .toContain(id)
    const result = await seen(page)
    await page.evaluate(() => {
      for (const off of (window as unknown as EventWindow).__savedFilterUnlisten ?? []) off()
    })

    // created event carries the new filter
    expect(result.created.map((event) => event.savedFilter.name)).toContain(filterName)

    // updated event carries the id and new name
    expect(
      result.updated.some(
        (event) => event.id === id && event.savedFilter.name === `${filterName} Updated`
      )
    ).toBe(true)

    // deleted event carries the id
    expect(result.deleted.some((event) => event.id === id)).toBe(true)
  })
})
