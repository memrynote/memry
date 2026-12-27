import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { InboxArchivedView } from './inbox-archived-view'

const mocks = vi.hoisted(() => ({
  archivedState: {
    items: [] as any[],
    hasMore: false,
    isLoading: false,
    isLoadingMore: false,
    loadMore: vi.fn()
  },
  detailState: {
    item: null as any,
    isLoading: false
  },
  unarchive: {
    mutate: vi.fn(),
    isPending: false,
    variables: null as string | null
  },
  deletePermanent: {
    mutate: vi.fn(),
    isPending: false,
    variables: null as string | null
  }
}))

vi.mock('@/hooks/use-inbox', () => ({
  useInboxArchived: vi.fn(() => mocks.archivedState),
  useInboxItem: vi.fn(() => mocks.detailState),
  useUnarchiveInboxItem: vi.fn(() => mocks.unarchive),
  useDeletePermanentInboxItem: vi.fn(() => mocks.deletePermanent)
}))

vi.mock('@/components/inbox', () => ({
  InboxListSection: ({
    title,
    count,
    children
  }: {
    title: string
    count: number
    children: React.ReactNode
  }) => (
    <section aria-label={title}>
      <h2>
        {title} {count}
      </h2>
      {children}
    </section>
  ),
  ListTypeIcon: ({ type }: { type: string }) => <span data-testid={`type-${type}`} />
}))

vi.mock('@/components/inbox-detail', () => ({
  InboxDetailPanel: ({
    isOpen,
    item,
    onClose,
    onRestore,
    onDelete
  }: {
    isOpen: boolean
    item: { id: string; title: string } | null
    onClose: () => void
    onRestore: (id: string) => void
    onDelete: (id: string) => void
  }) =>
    isOpen ? (
      <aside aria-label="detail panel">
        <span>{item?.title}</span>
        <button type="button" onClick={onClose}>
          close detail
        </button>
        <button type="button" onClick={() => item && onRestore(item.id)}>
          restore detail
        </button>
        <button type="button" onClick={() => item && onDelete(item.id)}>
          delete detail
        </button>
      </aside>
    ) : null
}))

const makeItem = (id: string, title: string, overrides: Record<string, unknown> = {}) => ({
  id,
  type: 'link',
  title,
  content: null,
  rawContent: null,
  sourceUrl: 'https://example.com/article',
  createdAt: new Date('2026-05-01T10:00:00.000Z'),
  archivedAt: new Date('2026-05-10T10:00:00.000Z'),
  status: 'archived',
  viewedAt: null,
  snoozedUntil: null,
  metadata: null,
  attachments: [],
  ...overrides
})

describe('InboxArchivedView', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.archivedState.items = []
    mocks.archivedState.hasMore = false
    mocks.archivedState.isLoading = false
    mocks.archivedState.isLoadingMore = false
    mocks.archivedState.loadMore = vi.fn()
    mocks.detailState.item = null
    mocks.detailState.isLoading = false
    mocks.unarchive.mutate = vi.fn()
    mocks.unarchive.isPending = false
    mocks.unarchive.variables = null
    mocks.deletePermanent.mutate = vi.fn()
    mocks.deletePermanent.isPending = false
    mocks.deletePermanent.variables = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders loading and empty archived states', () => {
    mocks.archivedState.isLoading = true
    const { rerender } = render(<InboxArchivedView />)
    expect(document.querySelector('.animate-spin')).toBeInTheDocument()

    mocks.archivedState.isLoading = false
    rerender(<InboxArchivedView />)
    expect(screen.getByText(/archived/i)).toBeInTheDocument()

    rerender(<InboxArchivedView searchQuery="missing" />)
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(screen.getByText(/matching archived/i)).toBeInTheDocument()
  })

  it('groups archived items, opens detail, restores, deletes, and toggles preview', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    mocks.archivedState.items = [
      makeItem('older', 'Older item', { archivedAt: new Date('2026-04-01T10:00:00.000Z') }),
      makeItem('newer', 'Newer item', { archivedAt: new Date('2026-05-10T10:00:00.000Z') })
    ]
    mocks.detailState.item = makeItem('newer', 'Loaded detail')

    render(<InboxArchivedView searchQuery="new" />)
    act(() => {
      vi.advanceTimersByTime(250)
    })

    const listItems = screen.getAllByRole('listitem')
    expect(within(listItems[0]).getByText('Newer item')).toBeInTheDocument()
    expect(within(listItems[0]).getByText('example.com')).toBeInTheDocument()

    await user.click(listItems[0])
    expect(screen.getByLabelText('detail panel')).toHaveTextContent('Loaded detail')
    await user.click(listItems[0])
    expect(screen.queryByLabelText('detail panel')).not.toBeInTheDocument()
    await user.click(listItems[0])

    await user.click(within(listItems[0]).getByRole('button', { name: /restore to inbox/i }))
    expect(mocks.unarchive.mutate).toHaveBeenCalledWith('newer')
    expect(screen.queryByLabelText('detail panel')).not.toBeInTheDocument()

    await user.click(listItems[1])
    await user.click(within(listItems[1]).getByRole('button', { name: /delete permanently/i }))
    expect(mocks.deletePermanent.mutate).toHaveBeenCalledWith('older')
  })

  it('loads more when the sentinel intersects', () => {
    let observerCallback: IntersectionObserverCallback | undefined
    const observe = vi.fn()
    const unobserve = vi.fn()
    vi.spyOn(globalThis, 'IntersectionObserver').mockImplementation(
      function TestIntersectionObserver(callback: IntersectionObserverCallback) {
        observerCallback = callback
        return { observe, unobserve, disconnect: vi.fn() } as unknown as IntersectionObserver
      }
    )
    mocks.archivedState.items = [makeItem('one', 'One')]
    mocks.archivedState.hasMore = true

    const { unmount } = render(<InboxArchivedView />)

    expect(observe).toHaveBeenCalled()
    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      )
    })
    expect(mocks.archivedState.loadMore).toHaveBeenCalledTimes(1)

    unmount()
    expect(unobserve).toHaveBeenCalled()
  })

  it('virtualizes 550 and 2,000 archived items with bounded DOM nodes while keeping actions and section collapse working', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const makeBatch = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        makeItem(`item-${i}`, `Archived item ${i}`, {
          archivedAt: new Date(Date.UTC(2026, 4, 10, 12, 0, 0) - i * 60_000)
        })
      )

    mocks.archivedState.items = makeBatch(550)
    const { rerender, container } = render(<InboxArchivedView />)

    const rendered550 = container.querySelectorAll('[data-item-id]').length
    expect(rendered550).toBeGreaterThan(0)
    expect(rendered550).toBeLessThan(50)
    const dom550 = container.querySelectorAll('*').length

    mocks.archivedState.items = makeBatch(2000)
    rerender(<InboxArchivedView />)

    const rendered2000 = container.querySelectorAll('[data-item-id]').length
    const dom2000 = container.querySelectorAll('*').length
    expect(rendered2000).toBeGreaterThan(0)
    expect(rendered2000).toBeLessThan(50)
    // DOM stays flat when growing from 550 -> 2,000 items.
    expect(Math.abs(dom2000 - dom550)).toBeLessThan(30)

    const scroller = container.querySelector('[data-inbox-scroll]')
    expect(scroller?.getAttribute('data-archived-loaded-count')).toBe('2000')

    // Restore and delete actions work on virtualized rows.
    const firstRow = screen.getAllByRole('listitem')[0]
    await user.click(within(firstRow).getByRole('button', { name: /restore to inbox/i }))
    expect(mocks.unarchive.mutate).toHaveBeenCalledWith('item-0')

    await user.click(within(firstRow).getByRole('button', { name: /delete permanently/i }))
    expect(mocks.deletePermanent.mutate).toHaveBeenCalledWith('item-0')

    // Collapsing a section hides its rows from the virtual list.
    const sectionBtn = container.querySelector('button[aria-expanded="true"]')
    expect(sectionBtn).toBeTruthy()
    await user.click(sectionBtn!)
    expect(sectionBtn?.getAttribute('aria-expanded')).toBe('false')
  })

  it('does not hijack modifier shortcuts, interactive button Enter/Space, or collapsed focused items', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    mocks.archivedState.items = [
      makeItem('item-1', 'First archived'),
      makeItem('item-2', 'Second archived')
    ]
    mocks.detailState.item = makeItem('item-1', 'First archived detail')

    const { container } = render(<InboxArchivedView />)

    // Modifier shortcuts (Cmd+K, Ctrl+K, Cmd+J, Cmd+ArrowDown) must pass through unprevented.
    for (const init of [
      { key: 'k', metaKey: true },
      { key: 'k', ctrlKey: true },
      { key: 'j', metaKey: true },
      { key: 'ArrowDown', metaKey: true }
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
      document.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }

    // Focus first item via plain ArrowDown.
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      )
    })

    // Enter/Space fired while focused on an interactive button must not open preview.
    const restoreBtn = within(screen.getAllByRole('listitem')[0]).getByRole('button', {
      name: /restore to inbox/i
    })
    restoreBtn.focus()
    const enterOnBtn = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    restoreBtn.dispatchEvent(enterOnBtn)
    expect(enterOnBtn.defaultPrevented).toBe(false)
    expect(screen.queryByLabelText('detail panel')).not.toBeInTheDocument()

    // Collapse the section so the focused item is no longer visible (currentPos < 0).
    const sectionBtn = container.querySelector('button[aria-expanded="true"]')!
    await user.click(sectionBtn)
    expect(sectionBtn.getAttribute('aria-expanded')).toBe('false')

    const enterHidden = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    document.dispatchEvent(enterHidden)
    expect(enterHidden.defaultPrevented).toBe(false)
    expect(screen.queryByLabelText('detail panel')).not.toBeInTheDocument()
  })
})
