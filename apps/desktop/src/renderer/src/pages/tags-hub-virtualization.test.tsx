import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DragEndEvent } from '@dnd-kit/core'
import type * as CoreModule from '@dnd-kit/core'
import { TagsHubPage } from './tags-hub'
import { TagChipGrid, packTagRows } from '@/components/tags-hub/virtualized-tag-chips'
import type { HubCategory, HubTag } from '@/hooks/use-tag-categories'

function makeTag(name: string, count = 1, sortOrder = 0): HubTag {
  return { tag: name, color: 'blue', icon: null, count, sortOrder }
}

function makeLargeHub(
  categoryCount: number,
  tagsPerCategory: number
): {
  categories: HubCategory[]
  uncategorized: HubTag[]
} {
  const categories: HubCategory[] = Array.from({ length: categoryCount }, (_, catIndex) => ({
    id: `cat-${catIndex}`,
    name: `Category ${catIndex}`,
    sortOrder: catIndex,
    tags: Array.from({ length: tagsPerCategory }, (_tag, tagIndex) =>
      makeTag(`cat-${catIndex}-tag-${tagIndex}`, tagIndex + 1, tagIndex)
    )
  }))
  const uncategorized = Array.from({ length: 150 }, (_, index) =>
    makeTag(`uncat-tag-${index}`, index + 1, index)
  )
  return { categories, uncategorized }
}

const mocks = vi.hoisted(() => ({
  useTagCategories: vi.fn(),
  useTagSchemas: vi.fn(() => ({ data: undefined, isLoading: false })),
  openSidebarItem: vi.fn(),
  dispatch: vi.fn(),
  getTab: vi.fn(),
  onDragEnd: null as null | ((event: DragEndEvent) => void)
}))

vi.mock('@dnd-kit/core', async () => {
  const actual = await vi.importActual<typeof CoreModule>('@dnd-kit/core')
  return {
    ...actual,
    DndContext: (props: {
      onDragEnd?: (event: DragEndEvent) => void
      children?: ReactNode
    }): ReactNode => {
      mocks.onDragEnd = props.onDragEnd ?? null
      return props.children
    },
    DragOverlay: (): ReactNode => null
  }
})

vi.mock('@/hooks/use-tag-categories', () => ({
  useTagCategories: mocks.useTagCategories
}))

vi.mock('@/features/tag-fields/use-tag-schemas', () => ({
  useTagSchemas: mocks.useTagSchemas,
  useResolvedTag: () => null,
  resolveTag: () => null,
  tagHasFields: () => false,
  useEditTagSchema: () => vi.fn()
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: mocks.openSidebarItem })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabActionsOptional: () => ({ dispatch: mocks.dispatch, getTab: mocks.getTab })
}))

vi.mock('@/contexts/tabs/tab-identity', () => ({
  useTabIdentity: () => ({ tabId: 'tab-1', groupId: 'group-1', entityId: undefined })
}))

function setHubData(
  categories: HubCategory[],
  uncategorized: HubTag[],
  reorder = vi.fn().mockResolvedValue(undefined)
) {
  const value = {
    categories,
    uncategorized,
    isLoading: false,
    error: null as string | null,
    createCategory: vi.fn(),
    renameCategory: vi.fn(),
    deleteCategory: vi.fn(),
    createTag: vi.fn(),
    reorder
  }
  mocks.useTagCategories.mockReturnValue(value)
  return value
}

describe('TagsHubPage scaling and virtualization', () => {
  beforeEach(() => {
    mocks.useTagSchemas.mockClear()
    mocks.openSidebarItem.mockClear()
    mocks.dispatch.mockClear()
    mocks.getTab.mockReset()
    mocks.getTab.mockReturnValue({ id: 'tab-1', viewState: undefined })
    mocks.onDragEnd = null
  })

  it('skips useSortable chip attributes and drag handles while search filtering is active', async () => {
    setHubData(
      [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [makeTag('meetings', 3, 0), makeTag('standup', 2, 1)]
        }
      ],
      [makeTag('misc', 1, 0)]
    )

    const { container } = render(<TagsHubPage />)

    expect(container.querySelectorAll('[aria-roledescription="sortable"]').length).toBeGreaterThan(
      0
    )
    expect(screen.getAllByRole('button', { name: /drag to reorder category/i })).toHaveLength(1)

    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'work')

    expect(container.querySelectorAll('[aria-roledescription="sortable"]')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /drag to reorder category/i })).toBeNull()

    await userEvent.click(screen.getByTitle('meetings (3)'))
    expect(mocks.openSidebarItem).toHaveBeenCalledWith({
      type: 'tag',
      title: 'meetings',
      path: '/tags/meetings',
      entityId: 'meetings'
    })
  })

  it('subscribes to useTagSchemas at page scope instead of once per tag chip', () => {
    const tags = Array.from({ length: 40 }, (_, i) => makeTag(`tag-${i}`, i + 1, i))
    setHubData([{ id: 'cat-1', name: 'Work', sortOrder: 0, tags }], [])

    render(<TagsHubPage />)

    expect(screen.getAllByTitle(/\(\d+\)$/)).toHaveLength(40)
    // Page-level subscription + PresetOfferStrip at most; never 40+ per-chip calls.
    expect(mocks.useTagSchemas.mock.calls.length).toBeLessThan(10)
  })

  it('does not dispatch SAVE_TAB_STATE synchronously on every search keystroke and flushes on unmount', async () => {
    setHubData([{ id: 'cat-1', name: 'Work', sortOrder: 0, tags: [makeTag('meetings', 3)] }], [])

    const { unmount } = render(<TagsHubPage />)
    mocks.dispatch.mockClear()

    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'meet')
    expect(mocks.dispatch).not.toHaveBeenCalled()

    unmount()
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'SAVE_TAB_STATE',
      payload: { tabId: 'tab-1', groupId: 'group-1', viewState: { tagsHubQuery: 'meet' } }
    })
  })

  it('virtualizes large category hubs while preserving drag-and-drop and deep search discovery', async () => {
    const { categories, uncategorized } = makeLargeHub(25, 34) // 1,000 tags total
    const { reorder } = setHubData(categories, uncategorized)

    render(<TagsHubPage />)

    // Only visible category sections should mount chips (well below all 1,000 tags).
    const initialChips = screen.getAllByTitle(/\(\d+\)$/)
    expect(initialChips.length).toBeGreaterThan(0)
    expect(initialChips.length).toBeLessThan(400)

    // Drag-and-drop reorder still commits normally on the virtualized categories view.
    await act(async () => {
      mocks.onDragEnd?.({
        active: {
          id: 'cat-0-tag-0',
          data: { current: { type: 'tag', tag: 'cat-0-tag-0', categoryId: 'cat-0' } }
        },
        over: {
          id: 'cat-1-tag-0',
          data: { current: { type: 'tag', tag: 'cat-1-tag-0', categoryId: 'cat-1' } }
        }
      } as unknown as DragEndEvent)
    })
    expect(reorder).toHaveBeenCalledTimes(1)

    // Searching finds a tag from the last off-screen category immediately.
    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'cat-24-tag-33')
    expect(screen.getByTitle('cat-24-tag-33 (34)')).toBeInTheDocument()
  })

  it('virtualizes the A–Z view for large tag sets while keeping the full count and search', async () => {
    const { categories, uncategorized } = makeLargeHub(25, 34) // 1,000 tags total
    setHubData(categories, uncategorized)

    render(<TagsHubPage />)
    await userEvent.click(screen.getByRole('radio', { name: /a–z/i }))

    expect(screen.getByText('All tags')).toBeInTheDocument()
    expect(screen.getByText('1000')).toBeInTheDocument()

    const mountedChips = screen.getAllByTitle(/\(\d+\)$/)
    expect(mountedChips.length).toBeGreaterThan(0)
    expect(mountedChips.length).toBeLessThan(450)

    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'uncat-tag-149')
    expect(screen.getByTitle('uncat-tag-149 (150)')).toBeInTheDocument()
  })

  it('packTagRows preserves exact tag set and order across varied widths', () => {
    const tags = Array.from({ length: 120 }, (_, i) =>
      makeTag(i % 7 === 0 ? `nested/category/long-tag-name-${i}` : `t-${i}`, i * 10, i)
    )
    for (const width of [240, 480, 960, 1440]) {
      const rows = packTagRows(tags, width)
      const flattened = rows.flat().map((t) => t.tag)
      expect(flattened).toEqual(tags.map((t) => t.tag))
    }
  })

  it('cancels a pending search debounce timer when an external persistedQuery change arrives', async () => {
    vi.useFakeTimers()
    try {
      setHubData([{ id: 'cat-1', name: 'Work', sortOrder: 0, tags: [makeTag('meetings', 3)] }], [])
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { rerender } = render(<TagsHubPage />)
      mocks.dispatch.mockClear()

      const input = screen.getByRole('textbox', { name: /search/i })
      await user.type(input, 'stale')
      expect(input).toHaveValue('stale')
      expect(mocks.dispatch).not.toHaveBeenCalled()

      // Simulate an external tab view-state update arriving before the 200ms debounce fires.
      mocks.getTab.mockReturnValue({ id: 'tab-1', viewState: { tagsHubQuery: 'external' } })
      rerender(<TagsHubPage />)
      expect(input).toHaveValue('external')

      await act(async () => {
        vi.advanceTimersByTime(400)
      })

      expect(input).toHaveValue('external')
      expect(mocks.dispatch).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-measures scrollMargin when layoutOffset shifts or viewport sibling content resizes', () => {
    const observed = new Set<Element>()
    const observers: Array<{ cb: ResizeObserverCallback; instance: ResizeObserver }> = []
    const origResizeObserver = globalThis.ResizeObserver
    class MockResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observers.push({ cb, instance: this })
      }
      observe(target: Element): void {
        observed.add(target)
      }
      unobserve(target: Element): void {
        observed.delete(target)
      }
      disconnect(): void {
        observed.clear()
      }
    }
    globalThis.ResizeObserver = MockResizeObserver

    try {
      const viewport = document.createElement('div')
      const viewportContent = document.createElement('div')
      viewport.appendChild(viewportContent)
      Object.defineProperty(viewport, 'clientWidth', { value: 960, configurable: true })
      Object.defineProperty(viewport, 'clientHeight', { value: 400, configurable: true })
      const makeRect = (top: number, height: number): DOMRect => ({
        top,
        bottom: top + height,
        left: 0,
        right: 960,
        width: 960,
        height,
        x: 0,
        y: top,
        toJSON: () => ({})
      })
      viewport.getBoundingClientRect = () => makeRect(0, 400)

      let currentTop = 100
      const tags = Array.from({ length: 150 }, (_, i) => makeTag(`t-${i}`, i + 1, i))
      const getScrollElement = () => viewport

      const { container, rerender } = render(
        <TagChipGrid
          tags={tags}
          categoryId="cat-1"
          sortable={false}
          onTagOpen={vi.fn()}
          hasFieldsLabel="Has fields"
          getScrollElement={getScrollElement}
          layoutOffset={100}
        />,
        { container: viewportContent }
      )

      const gridRoot = container.firstElementChild as HTMLElement
      gridRoot.getBoundingClientRect = () => makeRect(currentTop, 600)

      // Trigger layoutOffset update (parent virtual section moved down to 320px).
      currentTop = 320
      rerender(
        <TagChipGrid
          tags={tags}
          categoryId="cat-1"
          sortable={false}
          onTagOpen={vi.fn()}
          hasFieldsLabel="Has fields"
          getScrollElement={getScrollElement}
          layoutOffset={320}
        />
      )

      // Viewport content wrapper must be observed so sibling height changes above trigger re-measure.
      expect(observed.has(viewportContent)).toBe(true)

      // Simulate sibling resize above shifting gridRoot down to 900px (beyond 400px viewport).
      currentTop = 900
      act(() => {
        for (const entry of observers) entry.cb([], entry.instance)
      })
      const renderedAfterShift = container.querySelectorAll('button[title]').length
      // With scrollMargin=900 and scrollTop=0 (viewport 0..400), only overscan rows remain mounted.
      expect(renderedAfterShift).toBeLessThan(80)
    } finally {
      globalThis.ResizeObserver = origResizeObserver
    }
  })
})
