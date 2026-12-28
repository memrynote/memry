import React, { useRef, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { DisplayDensity } from '@/hooks/use-display-density'
import type { InboxItemListItem, InboxItemType } from '@/types'
import { ListView, VIRTUALIZE_THRESHOLD } from './list-view'

const mocks = vi.hoisted(() => ({
  retryTranscription: vi.fn(),
  updateInboxItem: vi.fn(),
  getFolders: vi.fn(),
  generalSettingsCalls: 0
}))

vi.mock('@/hooks/use-inbox', () => ({
  useRetryTranscription: () => ({ mutate: mocks.retryTranscription }),
  useUpdateInboxItem: () => ({ mutate: mocks.updateInboxItem })
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getFolders: (...args: unknown[]) => mocks.getFolders(...args)
  }
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => {
    mocks.generalSettingsCalls += 1
    return { settings: { clockFormat: '12h' } }
  }
}))

const TYPES: InboxItemType[] = ['link', 'note', 'image', 'voice', 'clip', 'pdf', 'social', 'video']

function makeInboxItems(count: number, opts: { withPreview?: boolean } = {}): InboxItemListItem[] {
  const now = Date.now()
  return Array.from({ length: count }, (_, i) => {
    const type = TYPES[i % TYPES.length]
    const offsetHours = i < Math.ceil(count * 0.3) ? 1 : i < Math.ceil(count * 0.6) ? 28 : 96 + i
    return {
      id: `item-${i}`,
      type,
      title: `Item ${i} (${type})`,
      content: opts.withPreview
        ? `Preview text line for item ${i} with **markdown** content`
        : null,
      createdAt: new Date(now - offsetHours * 3_600_000 - i * 1000),
      sourceUrl:
        type === 'link' || type === 'social' || type === 'clip'
          ? `https://example.com/item/${i}`
          : null,
      thumbnailUrl: null,
      tags: [],
      isStale: false,
      processingStatus: 'complete',
      transcription: type === 'voice' ? `Voice transcript ${i}` : null,
      transcriptionStatus: type === 'voice' ? 'complete' : null,
      duration: type === 'voice' ? 95 : undefined,
      pageCount: type === 'pdf' ? 12 : undefined
    }
  })
}

function setScrollerGeometry(el: HTMLElement, width: number, height: number, scrollHeight: number) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: height })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  el.getBoundingClientRect = (): DOMRect => ({
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({})
  })
}

function StatefulListHarness({
  items,
  density = 'compact',
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  onPreview = vi.fn(),
  onArchive = vi.fn(),
  onSnooze = vi.fn(),
  onQuickFile = vi.fn(),
  onFocusedItemChange
}: {
  items: InboxItemListItem[]
  density?: DisplayDensity
  hasMore?: boolean
  isLoadingMore?: boolean
  onLoadMore?: () => void
  onPreview?: (id: string) => void
  onArchive?: (id: string) => void
  onSnooze?: (id: string, until: string) => void
  onQuickFile?: (id: string, folderId: string) => void
  onFocusedItemChange?: (id: string | null) => void
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [focusedId, setFocusedId] = useState<string | null>(items[0]?.id ?? null)

  return (
    <TooltipProvider>
      <div
        ref={scrollRef}
        data-inbox-scroll
        data-testid="inbox-scroll-container"
        style={{ height: 600, width: 800, overflowY: 'auto' }}
      >
        <ListView
          items={items}
          selectedItemIds={selectedIds}
          density={density}
          onPreview={onPreview}
          onArchive={onArchive}
          onSnooze={onSnooze}
          onQuickFile={onQuickFile}
          onSelectionChange={setSelectedIds}
          focusedItemId={focusedId}
          onFocusedItemChange={(id) => {
            setFocusedId(id)
            onFocusedItemChange?.(id)
          }}
          getScrollElement={() => scrollRef.current}
          hasMore={hasMore}
          isLoadingMore={isLoadingMore}
          onLoadMore={onLoadMore}
        />
      </div>
    </TooltipProvider>
  )
}

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

describe('ListView real-component virtualization, lazy actions, and hoisted menu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.generalSettingsCalls = 0
    mocks.getFolders.mockResolvedValue([
      { path: 'Work', icon: null, iconColor: null },
      { path: 'Reading', icon: null, iconColor: null }
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps small lists non-virtualized and virtualizes 250 and 1,000 items with flat DOM counts', () => {
    const small = renderWithQuery(<StatefulListHarness items={makeInboxItems(10)} />)
    expect(small.container.querySelectorAll('[data-item-id]').length).toBe(10)
    expect(small.container.querySelectorAll('[role="group"]').length).toBe(0)
    expect(mocks.generalSettingsCalls).toBe(0)
    small.unmount()

    const { container, rerender } = renderWithQuery(
      <StatefulListHarness items={makeInboxItems(250)} />
    )
    const rendered250 = container.querySelectorAll('[data-item-id]').length
    const dom250 = container.querySelectorAll('*').length
    expect(rendered250).toBeGreaterThan(0)
    expect(rendered250).toBeLessThan(VIRTUALIZE_THRESHOLD)
    expect(container.querySelectorAll('[role="group"]').length).toBe(0)
    expect(mocks.generalSettingsCalls).toBe(0)

    rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <StatefulListHarness items={makeInboxItems(1000)} />
      </QueryClientProvider>
    )
    const rendered1000 = container.querySelectorAll('[data-item-id]').length
    const dom1000 = container.querySelectorAll('*').length
    expect(rendered1000).toBeGreaterThan(0)
    expect(rendered1000).toBeLessThan(VIRTUALIZE_THRESHOLD)
    expect(Math.abs(dom1000 - dom250)).toBeLessThan(40)
  })

  it('defers QuickActions and SnoozePicker until hover or focus and keeps Snooze open on mouse leave', async () => {
    const user = userEvent.setup()
    const onArchive = vi.fn()
    const onSnooze = vi.fn()
    const items = makeInboxItems(12)

    const { container } = renderWithQuery(
      <StatefulListHarness items={items} onArchive={onArchive} onSnooze={onSnooze} />
    )

    // Unhovered rows mount zero QuickActions or SnoozePickers.
    expect(container.querySelectorAll('[role="group"]').length).toBe(0)
    expect(mocks.generalSettingsCalls).toBe(0)

    const firstRow = container.querySelector('[data-item-id="item-0"]') as HTMLElement
    expect(firstRow).not.toBeNull()

    // Hover mounts QuickActions for only the hovered row.
    fireEvent.mouseEnter(firstRow)
    expect(container.querySelectorAll('[role="group"]').length).toBe(1)
    // SnoozePicker is still closed, so useGeneralSettings() has still not run.
    expect(mocks.generalSettingsCalls).toBe(0)

    // Archive click works on the lazily mounted action button.
    const archiveBtn = screen.getByRole('button', { name: /archive/i })
    await user.click(archiveBtn)
    expect(onArchive).toHaveBeenCalledWith('item-0')

    // Opening Snooze mounts presets (invoking useGeneralSettings) and stays alive on mouseLeave.
    const snoozeBtn = screen.getByRole('button', { name: /snooze/i })
    await user.click(snoozeBtn)
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument())
    expect(mocks.generalSettingsCalls).toBeGreaterThan(0)

    // Moving the pointer off the row into the portal menu must not unmount SnoozePicker.
    fireEvent.mouseLeave(firstRow)
    expect(screen.getByRole('menu')).toBeInTheDocument()

    // Selecting a preset invokes onSnooze.
    const presetItems = screen.getAllByRole('menuitem')
    await user.click(presetItems[1])
    expect(onSnooze).toHaveBeenCalledWith('item-0', expect.any(String))

    // Keyboard focus on a row also mounts QuickActions for keyboard users.
    const secondRow = container.querySelector('[data-item-id="item-1"]') as HTMLElement
    fireEvent.focus(secondRow)
    expect(secondRow.querySelector('[role="group"]')).not.toBeNull()
    fireEvent.blur(secondRow, { relatedTarget: document.body })
    expect(secondRow.querySelector('[role="group"]')).toBeNull()
  })

  it('measures dynamic virtualized row heights so 12px-24px scaled fonts never overlap', () => {
    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    let simulatedRowHeight = 72
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.index !== undefined ? simulatedRowHeight : 0
      }
    })

    try {
      const { container } = renderWithQuery(
        <StatefulListHarness
          items={makeInboxItems(80, { withPreview: true })}
          density="comfortable"
        />
      )

      const slot0 = container.querySelector<HTMLElement>('li[data-index="0"]')
      const slot1 = container.querySelector<HTMLElement>('li[data-index="1"]')
      const slot2 = container.querySelector<HTMLElement>('li[data-index="2"]')

      expect(slot0).not.toBeNull()
      expect(slot1).not.toBeNull()
      expect(slot2).not.toBeNull()
      expect(slot0?.style.transform).toBe('translateY(0px)')
      expect(slot1?.style.transform).toBe('translateY(72px)')
      expect(slot2?.style.transform).toBe('translateY(144px)')

      // Re-mount at compact 12px scaled height (32px) and verify non-overlapping positions.
      simulatedRowHeight = 32
      const compact = renderWithQuery(
        <StatefulListHarness items={makeInboxItems(80)} density="compact" />
      )
      const cSlot1 = compact.container.querySelector<HTMLElement>('li[data-index="1"]')
      const cSlot2 = compact.container.querySelector<HTMLElement>('li[data-index="2"]')
      expect(cSlot1?.style.transform).toBe('translateY(32px)')
      expect(cSlot2?.style.transform).toBe('translateY(64px)')
      compact.unmount()
    } finally {
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('exposes accurate aria-setsize/aria-posinset and updates them when collapsing sections', async () => {
    const user = userEvent.setup()
    const { container } = renderWithQuery(<StatefulListHarness items={makeInboxItems(60)} />)

    const listItems = screen.getAllByRole('listitem')
    expect(listItems.length).toBeGreaterThan(0)
    expect(listItems[0]).toHaveAttribute('aria-setsize', '60')
    expect(listItems[0]).toHaveAttribute('aria-posinset', '1')
    expect(listItems[1]).toHaveAttribute('aria-setsize', '60')
    expect(listItems[1]).toHaveAttribute('aria-posinset', '2')

    // Collapse the first section ("Today" holds 18 of 60 items -> 42 remain visible).
    const firstHeader = container.querySelector('button[aria-expanded="true"]') as HTMLButtonElement
    expect(firstHeader).not.toBeNull()
    await user.click(firstHeader)
    expect(firstHeader).toHaveAttribute('aria-expanded', 'false')

    const updatedItems = screen.getAllByRole('listitem')
    expect(updatedItems[0]).toHaveAttribute('aria-setsize', '42')
    expect(updatedItems[0]).toHaveAttribute('aria-posinset', '1')
  })

  it('handles hoisted context menu gating, F2 rename, and safe outside click for special item IDs', async () => {
    const user = userEvent.setup()
    const specialItems: InboxItemListItem[] = [
      {
        ...makeInboxItems(1)[0],
        id: 'item-"special"]',
        type: 'link',
        title: 'Renameable link'
      },
      {
        ...makeInboxItems(1)[0],
        id: 'note-1',
        type: 'note',
        title: 'Unrenameable note'
      },
      {
        ...makeInboxItems(1)[0],
        id: 'reminder-1',
        type: 'reminder',
        title: 'Unrenameable reminder'
      }
    ]

    const { container } = renderWithQuery(<StatefulListHarness items={specialItems} />)

    // Right-clicking empty container, note row, or reminder row does not open the hoisted menu.
    fireEvent.contextMenu(screen.getByRole('list'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    const noteRow = container.querySelector('[data-item-id="note-1"]') as HTMLElement
    fireEvent.contextMenu(noteRow)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    const reminderRow = container.querySelector('[data-item-id="reminder-1"]') as HTMLElement
    fireEvent.contextMenu(reminderRow)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    // Right-clicking a renameable row opens the single hoisted ContextMenu and starts rename.
    const linkRow = screen.getByRole('listitem', { name: /Renameable link/ })
    fireEvent.contextMenu(linkRow)
    const renameMenuItem = await screen.findByRole('menuitem', { name: /rename/i })
    await user.click(renameMenuItem)

    const menuRenameInput = await screen.findByRole('textbox', { name: /rename/i })
    await user.clear(menuRenameInput)
    await user.type(menuRenameInput, 'Renamed from menu{Enter}')
    expect(mocks.updateInboxItem).toHaveBeenCalledWith({
      id: 'item-"special"]',
      title: 'Renamed from menu'
    })

    // F2 inline rename also works through the controlled rename path.
    fireEvent.keyDown(linkRow, { key: 'F2' })
    const renameInput = screen.getByRole('textbox', { name: /rename/i })
    await user.clear(renameInput)
    await user.type(renameInput, 'Updated link title{Enter}')
    expect(mocks.updateInboxItem).toHaveBeenCalledWith({
      id: 'item-"special"]',
      title: 'Updated link title'
    })

    // Quick-File on an item with quotes/brackets in its ID dismisses cleanly on outside mousedown.
    await user.keyboard('f')
    expect(screen.getByRole('textbox', { name: /folder/i })).toBeInTheDocument()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('textbox', { name: /folder/i })).not.toBeInTheDocument()
  })

  it('triggers onLoadMore on scroll near bottom and suppresses duplicate calls while loading', () => {
    const onLoadMore = vi.fn()
    const items = makeInboxItems(60)
    const { rerender } = renderWithQuery(
      <StatefulListHarness items={items} hasMore isLoadingMore={false} onLoadMore={onLoadMore} />
    )

    const scroller = screen.getByTestId('inbox-scroll-container')
    setScrollerGeometry(scroller, 800, 600, 2400)
    expect(onLoadMore).not.toHaveBeenCalled()

    act(() => {
      scroller.scrollTop = 1600
      fireEvent.scroll(scroller)
    })
    expect(onLoadMore).toHaveBeenCalledTimes(1)

    onLoadMore.mockClear()
    rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <StatefulListHarness items={items} hasMore isLoadingMore onLoadMore={onLoadMore} />
      </QueryClientProvider>
    )
    act(() => {
      scroller.scrollTop = 1750
      fireEvent.scroll(scroller)
    })
    expect(onLoadMore).not.toHaveBeenCalled()
  })

  it('does not hijack modifier shortcuts and supports virtualized keyboard nav + empty/single states', () => {
    const empty = renderWithQuery(<StatefulListHarness items={[]} />)
    expect(screen.getByRole('list')).toBeInTheDocument()
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    empty.unmount()

    const onFocusedItemChange = vi.fn()
    renderWithQuery(
      <StatefulListHarness items={makeInboxItems(60)} onFocusedItemChange={onFocusedItemChange} />
    )

    for (const chord of [
      { key: 'j', metaKey: true },
      { key: 'k', ctrlKey: true },
      { key: 'ArrowDown', metaKey: true },
      { key: 'f', metaKey: true }
    ]) {
      const event = new KeyboardEvent('keydown', { ...chord, bubbles: true, cancelable: true })
      document.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(onFocusedItemChange).toHaveBeenLastCalledWith('item-1')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(onFocusedItemChange).toHaveBeenLastCalledWith('item-59')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(onFocusedItemChange).toHaveBeenLastCalledWith('item-0')
  })

  it('subtracts scrollMargin when the virtualized list is offset below the floating toolbar', () => {
    const offsetTopDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        return this.tagName === 'UL' ? 46 : 0
      }
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.index !== undefined ? 36 : 0
      }
    })

    try {
      const { container } = renderWithQuery(
        <StatefulListHarness items={makeInboxItems(60)} density="compact" />
      )

      const slot0 = container.querySelector<HTMLElement>('li[data-index="0"]')
      const slot1 = container.querySelector<HTMLElement>('li[data-index="1"]')
      expect(slot0).not.toBeNull()
      expect(slot1).not.toBeNull()
      expect(slot0?.style.transform).toBe('translateY(0px)')
      expect(slot1?.style.transform).toBe('translateY(36px)')
    } finally {
      if (offsetTopDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTopDesc)
      }
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('triggers onLoadMore immediately for short non-virtualized lists when scrollHeight <= clientHeight', () => {
    const onLoadMore = vi.fn()
    const items = makeInboxItems(4)
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-inbox-scroll') ? 600 : 0
      }
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-inbox-scroll') ? 180 : 0
      }
    })

    try {
      const { rerender } = renderWithQuery(
        <StatefulListHarness items={items} hasMore isLoadingMore={false} onLoadMore={onLoadMore} />
      )
      expect(onLoadMore).toHaveBeenCalledTimes(1)

      onLoadMore.mockClear()
      rerender(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <StatefulListHarness items={items} hasMore isLoadingMore onLoadMore={onLoadMore} />
        </QueryClientProvider>
      )
      expect(onLoadMore).not.toHaveBeenCalled()
    } finally {
      if (clientHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      }
      if (scrollHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      }
    }
  })

  it('syncs DOM focus on ArrowDown so F2 renames the newly focused row, respects Space on nested controls, and restores virtualized focus on End', async () => {
    const user = userEvent.setup()
    const onPreview = vi.fn()
    const items = [
      { ...makeInboxItems(1)[0], id: 'item-0', type: 'link' as const, title: 'Row zero' },
      { ...makeInboxItems(1)[0], id: 'item-1', type: 'image' as const, title: 'Row one' },
      { ...makeInboxItems(1)[0], id: 'item-2', type: 'pdf' as const, title: 'Row two' }
    ]

    const { container, unmount } = renderWithQuery(
      <StatefulListHarness items={items} onPreview={onPreview} />
    )

    const row0 = container.querySelector<HTMLElement>('[data-item-id="item-0"]')!
    act(() => {
      row0.focus()
    })
    expect(document.activeElement).toBe(row0)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    const row1 = container.querySelector<HTMLElement>('[data-item-id="item-1"]')!
    expect(document.activeElement).toBe(row1)

    fireEvent.keyDown(row1, { key: 'F2' })
    const renameInput = screen.getByRole('textbox', { name: /rename/i })
    await user.clear(renameInput)
    await user.type(renameInput, 'Renamed row one{Enter}')
    expect(mocks.updateInboxItem).toHaveBeenCalledWith({
      id: 'item-1',
      title: 'Renamed row one'
    })

    const checkbox = row1.querySelector<HTMLElement>('[role="checkbox"]')!
    act(() => {
      checkbox.focus()
    })
    const spaceOnCheckbox = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true
    })
    checkbox.dispatchEvent(spaceOnCheckbox)
    expect(onPreview).not.toHaveBeenCalled()
    unmount()

    const virtualItems = makeInboxItems(60)
    const view = renderWithQuery(<StatefulListHarness items={virtualItems} />)
    const scroller = screen.getByTestId('inbox-scroll-container')
    setScrollerGeometry(scroller, 800, 600, 2400)
    const scrollToSpy = vi.fn((arg: ScrollToOptions | number, y?: number) => {
      const nextTop = typeof arg === 'number' ? (y ?? arg) : (arg?.top ?? 0)
      scroller.scrollTop = nextTop
      scroller.dispatchEvent(new Event('scroll'))
    })
    scroller.scrollTo = scrollToSpy as typeof scroller.scrollTo

    const firstVirtualRow = view.container.querySelector<HTMLElement>('[data-item-id="item-0"]')!
    act(() => {
      firstVirtualRow.focus()
    })
    expect(document.activeElement).toBe(firstVirtualRow)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })

    expect(scrollToSpy).toHaveBeenCalled()
    const lastVirtualRow = view.container.querySelector<HTMLElement>('[data-item-id="item-59"]')
    expect(lastVirtualRow).not.toBeNull()
    expect(document.activeElement).toBe(lastVirtualRow)
    view.unmount()
  })
})
