import { DndContext } from '@dnd-kit/core'
import { Activity } from 'react'
import { toast } from 'sonner'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BookmarkDeletedEvent,
  BookmarkListView,
  SyncedItem,
  SyncItemSyncedEvent,
  VaultStatus
} from '../../../../generated/bindings'
import { BookmarksWidget } from '@/components/home/widgets/bookmarks-widget'
import { SidebarProvider } from '@/components/ui/sidebar'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { useBookmarks } from '@/hooks/use-bookmarks'
import { useVault } from '@/hooks/use-vault'
import { resetVaultStatusCache, setCachedVaultStatus } from '@/lib/vault-status-cache'
import {
  beginVaultSwitch,
  endVaultSwitch,
  holdVaultReveal,
  resetVaultSwitchState
} from '@/lib/vault-switch-state'
import { onSyncedRecords } from '@/services/sync-service'
import { SidebarBookmarkList } from './sidebar-bookmark-list'

type Handler = (event: { payload: unknown }) => void

const transport = vi.hoisted(() => ({
  invoke: vi.fn<(command: string) => Promise<unknown>>(),
  listen: vi.fn<(name: string, handler: Handler) => Promise<() => void>>()
}))

// Undo setup-dom's binding stub. Keep the generated event objects (and their shared listeners).
vi.mock('../../../../generated/bindings', async (importActual) => await importActual())
vi.mock('@tauri-apps/api/core', () => ({ invoke: transport.invoke, Channel: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: transport.listen }))
vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: vi.fn() })
}))
vi.mock('@/hooks/use-is-item-active', () => ({
  useIsItemActive: () => () => false
}))
vi.mock('@/hooks/use-open-target', () => ({
  useOpenTarget: () => ({ openInNewTab: vi.fn(), openToTheSide: vi.fn() })
}))

function list(...titles: string[]): BookmarkListView {
  return {
    bookmarks: titles.map((title, position) => ({
      id: `bmk_note_${title}`,
      itemId: title,
      itemType: 'note',
      itemExists: true,
      itemTitle: title,
      itemMeta: { path: `${title}.md` },
      createdAt: '2026-01-01T00:00:00.000Z',
      position
    })),
    total: titles.length,
    hasMore: false
  }
}

function change(title: string, itemOperation: SyncedItem['itemOperation']): SyncedItem {
  return { type: 'bookmark', itemId: `bmk_note_${title}`, itemOperation }
}

function BookmarkSidebar() {
  return (
    <SidebarProvider>
      <DndContext>
        <SidebarBookmarkList />
      </DndContext>
    </SidebarProvider>
  )
}

async function mountReader(path = '/a') {
  const workspace = (mode: 'visible' | 'hidden') => (
    <Activity mode={mode}>
      <VaultScopeProvider vaultPath={path}>
        <BookmarkSidebar />
      </VaultScopeProvider>
    </Activity>
  )
  const view = await act(async () => render(workspace('visible')))
  return {
    unmount: view.unmount,
    hide: () => view.rerender(workspace('hidden')),
    rows: () =>
      Array.from(
        view.container.querySelectorAll('[data-sidebar="menu-button"]'),
        (row) => row.textContent
      )
  }
}

async function mountList({
  firstRead,
  registration = Promise.resolve()
}: { firstRead?: Promise<void>; registration?: Promise<void> } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let committed = list('Atlas', 'Birch')
  const live = new Set<Handler>()
  const local = new Map<string, Handler>()
  transport.listen.mockImplementation(async (name, handler) => {
    if (name !== 'sync-item-synced-event') {
      local.set(name, handler)
      return () => local.delete(name)
    }
    await registration
    live.add(handler)
    return () => live.delete(handler)
  })
  transport.invoke.mockImplementation(async (command) => {
    if (command !== 'bookmarks_list') throw new Error(`Unexpected command: ${command}`)
    const snapshot = committed
    const delay = firstRead
    firstRead = undefined
    await delay
    return snapshot
  })

  // A sibling subscription shares the page's one native listener, even while it is pending.
  const stop = onSyncedRecords(['task'], vi.fn())
  const reader = await mountReader().finally(stop)

  return {
    ...reader,
    live,
    select(path: string, next: BookmarkListView) {
      committed = next
      setCachedVaultStatus({ path, isOpen: true, isIndexing: false, indexProgress: 0, error: null })
    },
    async deleted(next: BookmarkListView, payload: BookmarkDeletedEvent) {
      committed = next
      await act(async () => local.get('bookmark-deleted-event')?.({ payload }))
    },
    async pull(next: BookmarkListView, ...items: SyncedItem[]) {
      committed = next
      await act(async () => {
        const payload: SyncItemSyncedEvent = { operation: 'pull', items }
        for (const handler of live) handler({ payload })
        await vi.advanceTimersByTimeAsync(150)
      })
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  resetVaultStatusCache()
  act(() => resetVaultSwitchState())
})

describe('mounted sidebar bookmarks after a pull', () => {
  it('shows an added note, a position-only reorder and a deletion without reopening', async () => {
    const { rows, pull, live } = await mountList()
    expect(live.size).toBe(1)
    expect(rows()).toEqual(['Atlas', 'Birch'])

    await pull(list('Atlas', 'Birch', 'Cedar'), change('Cedar', 'create'))
    expect(rows()).toEqual(['Atlas', 'Birch', 'Cedar'])

    await pull(
      list('Cedar', 'Birch', 'Atlas'),
      change('Cedar', 'update'),
      change('Atlas', 'update')
    )
    expect(rows()).toEqual(['Cedar', 'Birch', 'Atlas'])

    await pull(list('Cedar', 'Birch'), change('Atlas', 'delete'))
    expect(rows()).toEqual(['Cedar', 'Birch'])
  })

  it('keeps the pulled rows when the stale initial list answers last', async () => {
    const first = Promise.withResolvers<void>()
    const { rows, pull, live } = await mountList({ firstRead: first.promise })
    expect(live.size).toBe(1)
    expect(transport.invoke).toHaveBeenCalledWith('bookmarks_list', expect.anything())

    await pull(list('Birch', 'Atlas'), change('Birch', 'update'), change('Atlas', 'update'))
    expect(rows()).toEqual(['Birch', 'Atlas'])

    await act(async () => first.resolve())
    expect(rows()).toEqual(['Birch', 'Atlas'])
  })

  it('catches up on a pull committed before the first native listener is ready, without another event', async () => {
    const ready = Promise.withResolvers<void>()
    const { rows, pull, live } = await mountList({ registration: ready.promise })
    expect(rows()).toEqual(['Atlas', 'Birch'])
    expect(live.size).toBe(0)

    await pull(list('Atlas'), change('Birch', 'delete'))
    expect(rows()).toEqual(['Atlas', 'Birch'])

    await act(async () => {
      ready.resolve()
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(live.size).toBe(1)
    expect(rows()).toEqual(['Atlas'])
  })

  it('keeps both readers current and stops delivering when each leaves', async () => {
    const first = await mountList()
    const second = await mountReader()
    expect(first.live.size).toBe(1)

    await first.pull(list('Atlas'), change('Birch', 'delete'))
    expect(first.rows()).toEqual(['Atlas'])
    expect(second.rows()).toEqual(['Atlas'])

    first.unmount()
    await first.pull(list('Atlas', 'Cedar'), change('Cedar', 'create'))
    expect(second.rows()).toEqual(['Atlas', 'Cedar'])
    await act(async () => second.unmount())
    expect(first.live.size).toBe(0)
  })

  it('does not read again when registration finishes after unmount', async () => {
    const ready = Promise.withResolvers<void>()
    const { rows, unmount, live } = await mountList({ registration: ready.promise })
    expect(rows()).toEqual(['Atlas', 'Birch'])
    unmount()
    transport.invoke.mockClear()
    await act(async () => ready.resolve())
    expect(live.size).toBe(0)
    expect(transport.invoke).not.toHaveBeenCalled()
  })

  it('does not resurrect a locally deleted row when an earlier pull read finishes', async () => {
    const { rows, pull, deleted } = await mountList()
    const stale = Promise.withResolvers<BookmarkListView>()
    transport.invoke.mockReturnValueOnce(stale.promise)
    await pull(list('Atlas', 'Birch', 'Cedar'), change('Cedar', 'create'))
    await deleted(list('Atlas', 'Cedar'), {
      id: 'bmk_note_Birch',
      itemId: 'Birch',
      itemType: 'note'
    })
    await act(async () => stale.resolve(list('Atlas', 'Birch', 'Cedar')))
    expect(rows()).toEqual(['Atlas', 'Cedar'])
  })

  it('ignores a stale failure but reports a current failure and recovers on the next pull', async () => {
    const first = Promise.withResolvers<void>()
    const { rows, pull } = await mountList({ firstRead: first.promise })
    await pull(list('Atlas'), change('Birch', 'delete'))
    await act(async () => first.reject(new Error('Old read failed')))
    expect(rows()).toEqual(['Atlas'])

    transport.invoke.mockRejectedValueOnce(new Error('List unavailable'))
    await pull(list('Cedar', 'Atlas'), change('Cedar', 'create'))
    expect(screen.getByText('Failed to load bookmarks')).toBeVisible()
    await pull(list('Cedar'), change('Atlas', 'delete'))
    expect(rows()).toEqual(['Cedar'])
  })

  it('loads the incoming sidebar and follows pulls after a fast switch under a reveal hold', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const listeners = new Map<string, Set<Handler>>()
    transport.listen.mockImplementation(async (name, handler) => {
      const handlers = listeners.get(name) ?? new Set<Handler>()
      listeners.set(name, handlers)
      handlers.add(handler)
      return () => handlers.delete(handler)
    })
    let status: VaultStatus = {
      path: '/a',
      revision: 1,
      isOpen: true,
      isIndexing: false,
      indexProgress: 0,
      error: null
    }
    let committed = list('Atlas')
    transport.invoke.mockImplementation(async (command) => {
      if (command === 'vault_get_status') return status
      if (command === 'vault_get_config') return {}
      if (command === 'bookmarks_list') return committed
      if (command === 'vault_switch') {
        status = { ...status, path: '/b', revision: 2 }
        committed = list('Birch')
        for (const notify of listeners.get('vault-status-changed-event') ?? []) {
          notify({ payload: status })
        }
        return { success: true, vault: { path: '/b', name: 'B' } }
      }
      throw new Error(`Unexpected command: ${command}`)
    })

    function Pager() {
      const { switchVault, vaultPath } = useVault()
      return <button onClick={() => void switchVault('/b')}>{vaultPath}</button>
    }

    function Stack() {
      const { vaultPath } = useVault()
      if (!vaultPath) return null
      return (
        <>
          {(vaultPath === '/a' ? ['/a'] : ['/a', '/b']).map((path) => (
            <Activity key={path} mode={path === vaultPath ? 'visible' : 'hidden'}>
              <VaultScopeProvider vaultPath={path}>
                <Pager />
                <BookmarkSidebar />
              </VaultScopeProvider>
            </Activity>
          ))}
        </>
      )
    }

    const view = await act(async () => render(<Stack />))
    expect(screen.getByText('Atlas')).toBeVisible()
    const release = holdVaultReveal()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '/a' }))
    })
    expect(screen.getByText('Atlas')).toBeVisible()
    transport.invoke.mockClear()
    await act(async () => release())
    expect(screen.getByText('/b')).toBeVisible()
    expect(transport.invoke).toHaveBeenCalledWith('bookmarks_list', expect.anything())
    expect(screen.getByText('Birch')).toBeVisible()

    committed = list('Cedar', 'Birch')
    await act(async () => {
      const payload: SyncItemSyncedEvent = { operation: 'pull', items: [change('Cedar', 'create')] }
      for (const notify of listeners.get('sync-item-synced-event') ?? []) notify({ payload })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(screen.getByText('Cedar')).toBeVisible()
    expect(screen.getByText('Atlas')).not.toBeVisible()
    view.unmount()
  })

  it('reads the picker vault after a successful switch and leaves the previous list frozen', async () => {
    const first = await mountList()
    act(() => beginVaultSwitch({ path: '/b', name: 'B' }, 'next'))
    act(() => endVaultSwitch(true))
    first.hide()
    const previous = await mountReader('/b')
    expect(previous.rows()).toEqual(['Atlas', 'Birch'])
    transport.invoke.mockClear()
    const stale = Promise.withResolvers<BookmarkListView>()
    transport.invoke.mockReturnValueOnce(stale.promise)
    await first.pull(list('Atlas'), change('Birch', 'delete'))

    expect(transport.invoke).toHaveBeenCalledWith('bookmarks_list', expect.anything())

    // Folder selection updates the open status without starting another pager switch.
    first.select('/c', list('Cedar'))
    previous.hide()
    transport.invoke.mockClear()
    const current = await mountReader('/c')
    expect(transport.invoke).toHaveBeenCalledWith('bookmarks_list', expect.anything())
    expect(screen.getByText('Cedar')).toBeVisible()
    expect(current.rows()).toEqual(['Cedar'])

    await first.pull(list('Dune', 'Cedar'), change('Dune', 'create'))
    await act(async () => stale.resolve(list('Atlas')))
    expect(current.rows()).toEqual(['Dune', 'Cedar'])
    expect(previous.rows()).toEqual(['Atlas', 'Birch'])
  })

  it('reports one reorder refusal during a pull without hiding the incoming rows', async () => {
    const feedback = vi.spyOn(toast, 'error')
    const { rows, pull } = await mountList()
    await act(async () => render(<BookmarksWidget config={{}} size="M" />))

    // Give the keyboard sensor two adjacent drop targets in jsdom.
    const targets = document.querySelectorAll<HTMLElement>('[data-sidebar="menu-item"]')
    targets.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, index * 25, 160, 25))
    })
    const reply = Promise.withResolvers<null>()
    transport.invoke.mockReturnValueOnce(reply.promise)
    fireEvent.keyDown(targets[0], { code: 'Space' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    fireEvent.keyDown(targets[0], { code: 'ArrowDown' })
    fireEvent.keyDown(targets[0], { code: 'Space' })
    expect(transport.invoke).toHaveBeenLastCalledWith('bookmarks_reorder', {
      bookmarkIds: ['bmk_note_Birch', 'bmk_note_Atlas']
    })

    const read = Promise.withResolvers<BookmarkListView>()
    transport.invoke.mockReturnValueOnce(read.promise)
    const incoming = list('Cedar', 'Atlas', 'Birch')
    await pull(incoming, change('Cedar', 'create'))
    expect(rows()).toEqual(['Atlas', 'Birch'])
    expect(screen.getByText('Cedar')).toBeVisible()

    await act(async () => reply.reject(new Error('Reorder refused')))
    await act(async () => read.resolve(incoming))
    expect(rows()).toEqual(['Cedar', 'Atlas', 'Birch'])
    expect(screen.getAllByTestId('bookmark-item').map((row) => row.dataset.itemId)).toEqual([
      'Cedar',
      'Atlas',
      'Birch'
    ])
    expect(feedback).toHaveBeenCalledExactlyOnceWith('Reorder refused')
  })

  it('keeps a restored bookmark in the sidebar and widget when the delete reply arrives', async () => {
    const { rows, deleted, pull } = await mountList()
    await act(async () => render(<BookmarksWidget config={{}} size="M" />))
    const widgetRows = () => screen.getAllByTestId('bookmark-item').map((row) => row.dataset.itemId)
    expect(widgetRows()).toEqual(['Atlas', 'Birch'])

    const reply = Promise.withResolvers<null>()
    transport.invoke.mockReturnValueOnce(reply.promise)
    fireEvent.pointerDown(screen.getAllByText('More options')[1], { button: 0, ctrlKey: false })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(transport.invoke).toHaveBeenCalledWith('bookmarks_delete', { id: 'bmk_note_Birch' })
    await deleted(list('Atlas'), { id: 'bmk_note_Birch', itemId: 'Birch', itemType: 'note' })
    expect(rows()).toEqual(['Atlas'])
    expect(widgetRows()).toEqual(['Atlas'])

    await pull(list('Birch', 'Atlas'), change('Birch', 'create'))
    expect(rows()).toEqual(['Birch', 'Atlas'])
    await act(async () => reply.resolve(null))
    expect(widgetRows()).toEqual(['Birch', 'Atlas'])
    expect(rows()).toEqual(['Birch', 'Atlas'])
  })

  it.each([
    { success: true, messages: [] },
    { success: false, messages: ['Reorder refused'] }
  ])(
    'keeps pulled rows and reports late reorder failures separately (success: $success)',
    async ({ success, messages }) => {
      const feedback = vi.spyOn(toast, 'error')
      const { pull } = await mountList()
      const { result } = await act(async () => renderHook(() => useBookmarks()))
      const titles = () => result.current.bookmarks.map((row) => row.itemTitle)
      expect(titles()).toEqual(['Atlas', 'Birch'])

      const reply = Promise.withResolvers<null>()
      transport.invoke.mockReturnValueOnce(reply.promise)
      const { reorder } = await act(async () => ({
        reorder: result.current.reorderBookmarks(['bmk_note_Birch', 'bmk_note_Atlas'])
      }))
      expect(transport.invoke).toHaveBeenLastCalledWith('bookmarks_reorder', expect.anything())
      await pull(list('Cedar', 'Atlas', 'Birch'), change('Cedar', 'create'))
      expect(titles()).toEqual(['Cedar', 'Atlas', 'Birch'])

      await act(async () => {
        if (success) reply.resolve(null)
        else reply.reject(new Error('Reorder refused'))
        expect(await reorder).toBe(success)
      })
      expect(titles()).toEqual(['Cedar', 'Atlas', 'Birch'])
      expect(result.current.error).toBeNull()
      expect(feedback.mock.calls.map(([message]) => message)).toEqual(messages)
    }
  )

  it('keeps the outgoing vault intact while the next vault awaits reveal', async () => {
    const { rows, pull } = await mountList()
    const stale = Promise.withResolvers<BookmarkListView>()
    transport.invoke.mockReturnValueOnce(stale.promise)
    await pull(list('Atlas'), change('Birch', 'delete'))
    act(() => beginVaultSwitch({ path: '/b', name: 'B' }, 'next'))
    await act(async () => stale.resolve(list('Other vault')))
    expect(rows()).toEqual(['Atlas', 'Birch'])

    act(() => endVaultSwitch(true))
    await pull(list('Other vault'), change('Other vault', 'create'))
    expect(rows()).toEqual(['Atlas', 'Birch'])
  })
})
