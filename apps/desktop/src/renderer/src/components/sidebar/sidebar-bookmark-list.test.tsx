import { DndContext } from '@dnd-kit/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookmarkWithItem } from '@/hooks/use-bookmarks'
import type { SidebarItem } from '@/contexts/tabs/types'
import { SidebarProvider } from '@/components/ui/sidebar'
import { BOOKMARK_VIRTUALIZE_THRESHOLD, SidebarBookmarkList } from './sidebar-bookmark-list'

const mocks = vi.hoisted(() => ({
  bookmarks: [] as BookmarkWithItem[],
  isLoading: false,
  error: null as string | null,
  removeBookmark: vi.fn<(id: string) => Promise<boolean>>(),
  reorderBookmarks: vi.fn<(ids: string[]) => Promise<boolean>>(),
  isActiveItem: vi.fn<(item: SidebarItem) => boolean>(),
  openSidebarItem: vi.fn(),
  openInNewTab: vi.fn(),
  openToTheSide: vi.fn()
}))

vi.mock('@/hooks/use-bookmarks', () => ({
  useBookmarks: () => ({
    bookmarks: mocks.bookmarks,
    isLoading: mocks.isLoading,
    error: mocks.error,
    removeBookmark: mocks.removeBookmark,
    reorderBookmarks: mocks.reorderBookmarks
  })
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({
    openSidebarItem: mocks.openSidebarItem
  })
}))

vi.mock('@/hooks/use-is-item-active', () => ({
  useIsItemActive: () => mocks.isActiveItem
}))

vi.mock('@/hooks/use-open-target', () => ({
  useOpenTarget: () => ({
    openInNewTab: mocks.openInNewTab,
    openToTheSide: mocks.openToTheSide
  })
}))

function makeBookmarks(count: number): BookmarkWithItem[] {
  return Array.from({ length: count }, (_, index) => {
    const padded = String(index).padStart(3, '0')
    return {
      id: `bmk-${padded}`,
      itemType: 'note',
      itemId: `note-${padded}`,
      position: index,
      createdAt: `2026-01-01T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`,
      itemTitle: `Bookmark ${padded}`,
      itemExists: true,
      itemMeta: { path: `notes/bookmark-${padded}.md` }
    }
  })
}

function renderList(props: React.ComponentProps<typeof SidebarBookmarkList> = {}) {
  return render(
    <SidebarProvider>
      <DndContext>
        <SidebarBookmarkList {...props} />
      </DndContext>
    </SidebarProvider>
  )
}

beforeEach(() => {
  mocks.bookmarks = []
  mocks.isLoading = false
  mocks.error = null
  mocks.removeBookmark.mockReset().mockResolvedValue(true)
  mocks.reorderBookmarks.mockReset().mockResolvedValue(true)
  mocks.isActiveItem.mockReset().mockReturnValue(false)
  mocks.openSidebarItem.mockReset()
  mocks.openInNewTab.mockReset()
  mocks.openToTheSide.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SidebarBookmarkList virtualization and lazy menus', () => {
  it('omits the nested scroll container at or below the virtualization threshold', () => {
    mocks.bookmarks = makeBookmarks(10)
    renderList({ maxVisible: 6 })

    expect(screen.queryByTestId('bookmark-list-virtual-scroll')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Bookmark \d{3}$/)).toHaveLength(6)

    fireEvent.click(screen.getByRole('button', { name: '+4 more' }))

    expect(screen.queryByTestId('bookmark-list-virtual-scroll')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Bookmark \d{3}$/)).toHaveLength(10)

    const row = screen.getByText('Bookmark 000').closest('[data-sidebar="menu-item"]')
    expect(row?.parentElement?.className ?? '').not.toContain('overflow-y-auto')
    expect(row?.parentElement?.className ?? '').not.toContain('max-h-[40vh]')
    expect(row?.parentElement?.className ?? '').not.toContain('scrollbar-gutter')

    fireEvent.click(screen.getByText('Bookmark 002'))
    expect(mocks.openSidebarItem).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'note-002', title: 'Bookmark 002' })
    )

    fireEvent.mouseDown(screen.getByText('Bookmark 003'), { button: 1 })
    expect(mocks.openInNewTab).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'note-003', title: 'Bookmark 003' }),
      { background: true }
    )

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.getAllByText(/^Bookmark \d{3}$/)).toHaveLength(6)
  })

  it('virtualizes expanded lists above threshold and keeps Show less outside the scroll box', () => {
    mocks.bookmarks = makeBookmarks(250)
    renderList({ maxVisible: 6 })

    // Collapsed list has 6 rows: no virtual scroll container.
    expect(screen.queryByTestId('bookmark-list-virtual-scroll')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Bookmark \d{3}$/)).toHaveLength(6)

    fireEvent.click(screen.getByRole('button', { name: '+244 more' }))

    const virtualScroll = screen.getByTestId('bookmark-list-virtual-scroll')
    expect(virtualScroll.className).toContain('max-h-[40vh]')
    expect(virtualScroll.className).toContain('overflow-y-auto')
    expect(virtualScroll.className).toContain('[scrollbar-gutter:stable]')

    const mountedRows = virtualScroll.querySelectorAll('[data-sidebar="menu-item"]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(BOOKMARK_VIRTUALIZE_THRESHOLD)
    expect(screen.getByText('Bookmark 000')).toBeInTheDocument()

    // Logical RTL positioning and ARIA list semantics on virtualized row wrappers.
    const virtualList = virtualScroll.querySelector<HTMLElement>('[role="list"]')
    expect(virtualList).not.toBeNull()
    const wrapper0 = virtualScroll.querySelector<HTMLElement>('[data-index="0"]')
    const wrapper1 = virtualScroll.querySelector<HTMLElement>('[data-index="1"]')
    expect(wrapper0).toHaveAttribute('role', 'listitem')
    expect(wrapper0).toHaveAttribute('aria-setsize', '250')
    expect(wrapper0).toHaveAttribute('aria-posinset', '1')
    expect(wrapper1).toHaveAttribute('aria-setsize', '250')
    expect(wrapper1).toHaveAttribute('aria-posinset', '2')
    expect(wrapper0?.className).toContain('start-0')
    expect(wrapper0?.className).toContain('end-0')
    expect(wrapper0?.className).not.toContain('left-0')
    expect(wrapper0?.className).not.toContain('right-0')

    // Show less remains outside the scrollable list so users can collapse without scrolling.
    const showLessButton = screen.getByRole('button', { name: 'Show less' })
    expect(virtualScroll.contains(showLessButton)).toBe(false)

    fireEvent.click(showLessButton)
    expect(screen.queryByTestId('bookmark-list-virtual-scroll')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Bookmark \d{3}$/)).toHaveLength(6)
  })

  it.each([
    { label: '12px root font', rowHeight: 22 },
    { label: '24px root font', rowHeight: 43 }
  ])('measures dynamic virtualized row heights so $label never overlaps', ({ rowHeight }) => {
    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.index !== undefined ? rowHeight : 0
      }
    })

    try {
      mocks.bookmarks = makeBookmarks(80)
      renderList({ maxVisible: 6 })
      fireEvent.click(screen.getByRole('button', { name: '+74 more' }))

      const virtualScroll = screen.getByTestId('bookmark-list-virtual-scroll')
      const row0 = virtualScroll.querySelector<HTMLElement>('[data-index="0"]')
      const row1 = virtualScroll.querySelector<HTMLElement>('[data-index="1"]')
      const row2 = virtualScroll.querySelector<HTMLElement>('[data-index="2"]')

      expect(row0?.style.transform).toBe('translateY(0px)')
      expect(row1?.style.transform).toBe(`translateY(${rowHeight}px)`)
      expect(row2?.style.transform).toBe(`translateY(${rowHeight * 2}px)`)
    } finally {
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('builds context and dropdown menus lazily and executes their actions on virtualized rows', async () => {
    mocks.bookmarks = makeBookmarks(120)
    renderList({ maxVisible: 6 })
    fireEvent.click(screen.getByRole('button', { name: '+114 more' }))

    // Neither menu content is mounted while closed.
    expect(screen.queryByRole('menuitem', { name: /open in new tab/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /remove/i })).not.toBeInTheDocument()

    // Context menu mounts lazily on right-click.
    fireEvent.contextMenu(screen.getByText('Bookmark 000'))
    const contextMenu = await screen.findByRole('menu')
    fireEvent.click(within(contextMenu).getByRole('menuitem', { name: /open to the side/i }))
    expect(mocks.openToTheSide).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'note-000', title: 'Bookmark 000' })
    )
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    // Actions dropdown mounts lazily and removes the bookmark.
    const firstRow = screen.getByText('Bookmark 000').closest('[data-sidebar="menu-item"]')
    const moreButton = within(firstRow as HTMLElement).getByRole('button', {
      name: /more options/i
    })
    fireEvent.pointerDown(moreButton, { button: 0, ctrlKey: false })
    const dropdownMenu = await screen.findByRole('menu')
    expect(
      within(dropdownMenu).getByRole('menuitem', { name: /open in new tab/i })
    ).toBeInTheDocument()
    fireEvent.click(within(dropdownMenu).getByRole('menuitem', { name: /remove/i }))
    expect(mocks.removeBookmark).toHaveBeenCalledWith('bmk-000')
  })

  it('pins the active overlay row during virtual scroll and cleans up when closed or removed', async () => {
    mocks.bookmarks = makeBookmarks(120)
    const { rerender } = renderList({ maxVisible: 6 })
    fireEvent.click(screen.getByRole('button', { name: '+114 more' }))

    const virtualScroll = screen.getByTestId('bookmark-list-virtual-scroll')
    const firstRow = screen.getByText('Bookmark 000').closest('[data-sidebar="menu-item"]')
    const moreButton = within(firstRow as HTMLElement).getByRole('button', {
      name: /more options/i
    })

    // Open dropdown menu on row 0, then scroll far down the virtualized list.
    fireEvent.pointerDown(moreButton, { button: 0, ctrlKey: false })
    const menu = await screen.findByRole('menu')

    Object.defineProperty(virtualScroll, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 2500
    })
    fireEvent.scroll(virtualScroll)

    // Row 0 stays pinned while its menu is open even though scrolled far past it.
    expect(screen.getByText('Bookmark 000')).toBeInTheDocument()
    expect(virtualScroll.querySelector('[data-index="0"]')).not.toBeNull()

    // Deleting row 0 while its menu is open unmounts it cleanly without leaving stale pin state.
    mocks.bookmarks = mocks.bookmarks.slice(1)
    rerender(
      <SidebarProvider>
        <DndContext>
          <SidebarBookmarkList maxVisible={6} />
        </DndContext>
      </SidebarProvider>
    )
    expect(screen.queryByText('Bookmark 000')).not.toBeInTheDocument()

    // Dismissing any remaining overlay and scrolling back to top renders normally.
    fireEvent.keyDown(menu, { key: 'Escape' })
    Object.defineProperty(virtualScroll, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0
    })
    fireEvent.scroll(virtualScroll)
    expect(screen.getByText('Bookmark 001')).toBeInTheDocument()
  })

  it('preserves keyboard drag-to-reorder across a virtualized manual list and disables it in non-manual sort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mocks.bookmarks = makeBookmarks(80)
    const { rerender } = renderList({ maxVisible: 6, sortMode: 'manual' })
    fireEvent.click(screen.getByRole('button', { name: '+74 more' }))

    const virtualScroll = screen.getByTestId('bookmark-list-virtual-scroll')
    const mountedTargets = virtualScroll.querySelectorAll<HTMLElement>('[data-sidebar="menu-item"]')
    mountedTargets.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, index * 29, 200, 29))
    })

    fireEvent.keyDown(mountedTargets[0], { code: 'Space' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    fireEvent.keyDown(mountedTargets[0], { code: 'ArrowDown' })
    fireEvent.keyDown(mountedTargets[0], { code: 'Space' })

    expect(mocks.reorderBookmarks).toHaveBeenCalledTimes(1)
    const reorderedIds = mocks.reorderBookmarks.mock.calls[0][0]
    expect(reorderedIds).toHaveLength(80)
    expect(reorderedIds.slice(0, 3)).toEqual(['bmk-001', 'bmk-000', 'bmk-002'])

    // Switching to non-manual sort disables drag-to-reorder.
    mocks.reorderBookmarks.mockClear()
    rerender(
      <SidebarProvider>
        <DndContext>
          <SidebarBookmarkList maxVisible={6} sortMode="name-asc" />
        </DndContext>
      </SidebarProvider>
    )

    const disabledTargets = virtualScroll.querySelectorAll<HTMLElement>(
      '[data-sidebar="menu-item"]'
    )
    fireEvent.keyDown(disabledTargets[0], { code: 'Space' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    fireEvent.keyDown(disabledTargets[0], { code: 'ArrowDown' })
    fireEvent.keyDown(disabledTargets[0], { code: 'Space' })
    expect(mocks.reorderBookmarks).not.toHaveBeenCalled()
  })

  it('updates row active state when the active tab changes under a stable isActiveItem callback', () => {
    let activeEntityId = 'note-000'
    mocks.isActiveItem.mockImplementation((item: { entityId?: string }) => {
      return item.entityId === activeEntityId
    })
    mocks.bookmarks = makeBookmarks(80)
    const { rerender } = renderList({ maxVisible: 6 })
    fireEvent.click(screen.getByRole('button', { name: '+74 more' }))

    const row0Button = screen.getByText('Bookmark 000').closest('[data-sidebar="menu-button"]')
    const row1Button = screen.getByText('Bookmark 001').closest('[data-sidebar="menu-button"]')
    expect(row0Button).toHaveAttribute('data-active', 'true')
    expect(row1Button).toHaveAttribute('data-active', 'false')

    activeEntityId = 'note-001'
    rerender(
      <SidebarProvider>
        <DndContext>
          <SidebarBookmarkList maxVisible={6} />
        </DndContext>
      </SidebarProvider>
    )

    expect(row0Button).toHaveAttribute('data-active', 'false')
    expect(row1Button).toHaveAttribute('data-active', 'true')
  })

  it('switches from flat to virtualized at the exact threshold boundary (40 flat vs 41 virtualized)', () => {
    mocks.bookmarks = makeBookmarks(BOOKMARK_VIRTUALIZE_THRESHOLD)
    const { rerender } = renderList({ maxVisible: 6 })
    fireEvent.click(
      screen.getByRole('button', { name: `+${BOOKMARK_VIRTUALIZE_THRESHOLD - 6} more` })
    )

    expect(screen.queryByTestId('bookmark-list-virtual-scroll')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Bookmark \d{3}$/)).toHaveLength(BOOKMARK_VIRTUALIZE_THRESHOLD)

    mocks.bookmarks = makeBookmarks(BOOKMARK_VIRTUALIZE_THRESHOLD + 1)
    rerender(
      <SidebarProvider>
        <DndContext>
          <SidebarBookmarkList maxVisible={6} />
        </DndContext>
      </SidebarProvider>
    )

    const virtualScroll = screen.getByTestId('bookmark-list-virtual-scroll')
    expect(virtualScroll).toBeInTheDocument()
    const wrapper0 = virtualScroll.querySelector<HTMLElement>('[data-index="0"]')
    expect(wrapper0).toHaveAttribute('aria-setsize', String(BOOKMARK_VIRTUALIZE_THRESHOLD + 1))
    expect(wrapper0).toHaveAttribute('aria-posinset', '1')
  })

  it('pins the actively dragged virtualized row and clears the pin on Escape drag cancel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mocks.bookmarks = makeBookmarks(80)
    renderList({ maxVisible: 6, sortMode: 'manual' })
    fireEvent.click(screen.getByRole('button', { name: '+74 more' }))

    const virtualScroll = screen.getByTestId('bookmark-list-virtual-scroll')
    const mountedTargets = virtualScroll.querySelectorAll<HTMLElement>('[data-sidebar="menu-item"]')
    mountedTargets.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, index * 29, 200, 29))
    })

    // Start keyboard drag on row 0: its virtual wrapper is pinned and raised with z-10.
    fireEvent.keyDown(mountedTargets[0], { code: 'Space' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(virtualScroll.querySelector<HTMLElement>('[data-index="0"]')?.className).toContain(
      'z-10'
    )

    // Cancelling drag with Escape clears the pin without reordering.
    fireEvent.keyDown(mountedTargets[0], { code: 'Escape' })
    expect(mocks.reorderBookmarks).not.toHaveBeenCalled()
    expect(virtualScroll.querySelector<HTMLElement>('[data-index="0"]')?.className).not.toContain(
      'z-10'
    )
  })
})
