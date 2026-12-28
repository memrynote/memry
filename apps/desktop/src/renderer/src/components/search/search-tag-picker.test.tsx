import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Command } from 'cmdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TagWithCount } from '@memry/contracts/tags-api'
import type * as SearchServiceModule from '@/services/search-service'
import { tagsService } from '@/services/tags-service'
import { searchService } from '@/services/search-service'
import { notesService } from '@/services/notes-service'
import { CommandPalette } from './command-palette'
import {
  SEARCH_TAG_VIRTUALIZE_THRESHOLD,
  SearchTagPicker,
  matchingTags,
  tagValue
} from './search-tag-picker'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { resolvedLanguage: 'en', language: 'en' }
  })
}))
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: vi.fn() }),
  useTabActions: () => ({ openTab: vi.fn() })
}))
vi.mock('@/hooks/use-vault', () => ({
  useVault: () => ({ isIndexing: false, indexBuilt: undefined, indexTotal: undefined })
}))
vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))
vi.mock('@/services/search-service', async (importActual) => ({
  ...(await importActual<typeof SearchServiceModule>()),
  searchService: {
    query: vi.fn(),
    getReasons: vi.fn(),
    addReason: vi.fn(),
    clearReasons: vi.fn(),
    getStats: vi.fn()
  }
}))
vi.mock('@/services/tags-service', () => ({
  tagsService: {
    getAllWithCounts: vi.fn()
  }
}))
vi.mock('@/services/notes-service', () => ({ notesService: { get: vi.fn() } }))
vi.mock('@/services/journal-service', () => ({ journalService: { getEntry: vi.fn() } }))
vi.mock('@/services/tasks-service', () => ({ tasksService: { get: vi.fn() } }))
vi.mock('@/services/inbox-service', () => ({ inboxService: { get: vi.fn() } }))

function makeTags(count: number): TagWithCount[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `tag_${String(i).padStart(4, '0')}`,
    count: count - i,
    color: 'blue'
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
  vi.mocked(searchService.query).mockResolvedValue({ groups: [], totalCount: 0, queryTimeMs: 1 })
  vi.mocked(searchService.getReasons).mockResolvedValue([])
  vi.mocked(searchService.getStats).mockResolvedValue({
    totalNotes: 0,
    totalJournals: 0,
    totalTasks: 0,
    totalInboxItems: 0,
    totalIndexed: 0,
    lastIndexedAt: null
  })
  vi.mocked(notesService.get).mockResolvedValue(null)
})

describe('matchingTags', () => {
  it('excludes active tags, ranks prefix matches and higher counts first, and does not truncate past 50', () => {
    const tags: TagWithCount[] = [
      { name: 'deep-work', count: 50, color: 'blue' },
      { name: 'work', count: 10, color: 'blue' },
      { name: 'workflow', count: 25, color: 'blue' },
      { name: 'already-active', count: 100, color: 'blue' },
      ...makeTags(120)
    ]

    const allMatches = matchingTags(tags, '', ['already-active'])
    expect(allMatches).toHaveLength(123)
    expect(allMatches.some((tag) => tag.name === 'already-active')).toBe(false)

    const queryMatches = matchingTags(tags, 'work', [])
    expect(queryMatches.map((tag) => tag.name)).toEqual(['workflow', 'work', 'deep-work'])
  })
})

describe('SearchTagPicker virtualization and accessibility', () => {
  it('renders inline at or below the threshold and virtualizes above it with ARIA setsize/posinset', () => {
    const onPick = vi.fn()
    const { rerender } = render(
      <Command shouldFilter={false} value={tagValue('tag_0000')}>
        <Command.List>
          <SearchTagPicker
            tags={makeTags(SEARCH_TAG_VIRTUALIZE_THRESHOLD)}
            menuQuery=""
            onPick={onPick}
          />
        </Command.List>
      </Command>
    )

    expect(screen.queryByTestId('search-tag-picker-virtual')).toBeNull()
    expect(screen.getAllByRole('option')).toHaveLength(SEARCH_TAG_VIRTUALIZE_THRESHOLD)

    const largeTags = makeTags(1000)
    rerender(
      <Command shouldFilter={false} value={tagValue('tag_0000')}>
        <Command.List>
          <SearchTagPicker tags={largeTags} menuQuery="" onPick={onPick} />
        </Command.List>
      </Command>
    )

    expect(screen.getByTestId('search-tag-picker-virtual')).toBeInTheDocument()
    const options = screen.getAllByRole('option')
    expect(options.length).toBeGreaterThan(0)
    expect(options.length).toBeLessThan(30)
    expect(options[0]).toHaveAttribute('aria-setsize', '1000')
    expect(options[0]).toHaveAttribute('aria-posinset', '1')
  })

  it('scales and dynamically measures rows at 24px root font size without overlapping offsets', () => {
    const prevFontSize = document.documentElement.style.fontSize
    document.documentElement.style.fontSize = '24px'

    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.index === undefined) return 0
        return 51
      }
    })

    try {
      render(
        <Command shouldFilter={false} value={tagValue('tag_0000')}>
          <Command.List>
            <SearchTagPicker tags={makeTags(200)} menuQuery="" onPick={vi.fn()} />
          </Command.List>
        </Command>
      )

      const container = screen.getByTestId('search-tag-picker-virtual')
      const row0 = container.querySelector<HTMLElement>('[data-index="0"]')
      const row1 = container.querySelector<HTMLElement>('[data-index="1"]')
      const row2 = container.querySelector<HTMLElement>('[data-index="2"]')

      expect(row0?.style.transform).toBe('translateY(0px)')
      expect(row1?.style.transform).toBe('translateY(51px)')
      expect(row2?.style.transform).toBe('translateY(102px)')
    } finally {
      document.documentElement.style.fontSize = prevFontSize
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('preserves scroll offset via initialOffset when crossing the virtualization threshold', () => {
    const { rerender } = render(
      <Command shouldFilter={false} value={tagValue('tag_0000')}>
        <Command.List data-testid="tag-list">
          <SearchTagPicker tags={makeTags(35)} menuQuery="" onPick={vi.fn()} />
        </Command.List>
      </Command>
    )

    const list = screen.getByTestId('tag-list')
    list.scrollTop = 340

    rerender(
      <Command shouldFilter={false} value={tagValue('tag_0000')}>
        <Command.List data-testid="tag-list">
          <SearchTagPicker tags={makeTags(200)} menuQuery="" onPick={vi.fn()} />
        </Command.List>
      </Command>
    )

    const container = screen.getByTestId('search-tag-picker-virtual')
    const indices = Array.from(container.querySelectorAll<HTMLElement>('[data-index]')).map((el) =>
      Number(el.dataset.index)
    )
    expect(indices).toContain(10)
    expect(indices).not.toContain(1)
  })
})

describe('CommandPalette "#" tag picker with 1,000 tags', () => {
  it('navigates the full 1,000-tag list with ArrowUp/ArrowDown/Home/End and selects with Enter', async () => {
    vi.mocked(tagsService.getAllWithCounts).mockResolvedValue({ tags: makeTags(1000) })
    const user = userEvent.setup()
    render(<CommandPalette open onOpenChange={vi.fn()} />)

    const combobox = screen.getByRole('combobox')
    await user.type(combobox, '#')
    await screen.findByTestId('search-tag-picker-virtual')

    expect(screen.getAllByRole('option').length).toBeLessThan(30)
    const selected = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
    expect(selected()).toHaveTextContent('#tag_0000')

    // ArrowDown steps to the second item.
    await user.keyboard('{ArrowDown}')
    expect(selected()).toHaveTextContent('#tag_0001')

    // ArrowUp back to index 0, then wrap to the true last tag (index 999), not overscan end.
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(selected()).toHaveTextContent('#tag_0999')
    expect(selected()).toHaveAttribute('aria-posinset', '1000')
    expect(selected()).toHaveAttribute('aria-setsize', '1000')

    // Home jumps to first, End jumps to last, Enter picks it as a filter chip.
    await user.keyboard('{Home}')
    expect(selected()).toHaveTextContent('#tag_0000')
    await user.keyboard('{End}{Enter}')

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /removeFilter.*tag_0999/ })).toBeInTheDocument()
    )
  })

  it('resets scrollTop and active selection when narrowing from 1,000 tags to 5 and widening back', async () => {
    vi.mocked(tagsService.getAllWithCounts).mockResolvedValue({ tags: makeTags(1000) })
    const user = userEvent.setup()
    render(<CommandPalette open onOpenChange={vi.fn()} />)

    const combobox = screen.getByRole('combobox')
    await user.type(combobox, '#')
    await screen.findByTestId('search-tag-picker-virtual')

    const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
    act(() => {
      cmdkList.scrollTop = 10000
      fireEvent.scroll(cmdkList)
    })

    // Narrow to 10 tags ("tag_0990" .. "tag_0999") -> drops below threshold to inline.
    await user.type(combobox, 'tag_099')
    expect(screen.queryByTestId('search-tag-picker-virtual')).toBeNull()
    expect(screen.getAllByRole('option')).toHaveLength(10)
    expect(cmdkList.scrollTop).toBe(0)
    expect(
      document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
    ).toHaveTextContent('#tag_0990')

    // Narrow to 0 -> empty state, then widen back to 1,000 -> virtualized at top.
    await user.type(combobox, 'zzz')
    expect(screen.getByText('searchPalette.noTags')).toBeInTheDocument()

    await user.clear(combobox)
    await user.type(combobox, '#')
    await screen.findByTestId('search-tag-picker-virtual')
    expect(cmdkList.scrollTop).toBe(0)
    expect(
      document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
    ).toHaveTextContent('#tag_0000')
  })

  it('backs out of virtualized "#" tag picker on Escape without closing the palette', async () => {
    vi.mocked(tagsService.getAllWithCounts).mockResolvedValue({ tags: makeTags(1000) })
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    render(<CommandPalette open onOpenChange={onOpenChange} />)

    await user.type(screen.getByRole('combobox'), '#')
    await screen.findByTestId('search-tag-picker-virtual')

    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByTestId('search-tag-picker-virtual')).toBeNull()
  })

  it('keeps ArrowDown-selected tags below the fold fully visible via scrollMargin and scrollPaddingEnd', async () => {
    vi.mocked(tagsService.getAllWithCounts).mockResolvedValue({ tags: makeTags(1000) })
    const user = userEvent.setup()

    const viewportHeight = 340
    const containerOffset = 34 // 6px Command.List top padding + 28px SearchGroupHeading
    const rowHeight = 34
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origScrollTo = HTMLElement.prototype.scrollTo

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.hasAttribute('cmdk-list')) {
        return {
          top: 100,
          bottom: 100 + viewportHeight,
          left: 0,
          right: 600,
          width: 600,
          height: viewportHeight,
          x: 0,
          y: 100,
          toJSON: () => {}
        }
      }
      if (this.dataset.testid === 'search-tag-picker-virtual') {
        const scroller = this.closest<HTMLElement>('[cmdk-list]')
        const top = 100 + containerOffset - (scroller?.scrollTop ?? 0)
        return {
          top,
          bottom: top + 1000 * rowHeight,
          left: 0,
          right: 600,
          width: 600,
          height: 1000 * rowHeight,
          x: 0,
          y: top,
          toJSON: () => {}
        }
      }
      return origGetRect.call(this)
    }

    HTMLElement.prototype.scrollTo = function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number
    ): void {
      const nextTop = typeof options === 'number' ? (y ?? 0) : (options?.top ?? this.scrollTop)
      this.scrollTop = Math.max(0, nextTop)
    }

    try {
      render(<CommandPalette open onOpenChange={vi.fn()} />)

      const combobox = screen.getByRole('combobox')
      await user.type(combobox, '#')
      await screen.findByTestId('search-tag-picker-virtual')
      const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
      Object.defineProperty(cmdkList, 'clientHeight', { configurable: true, value: viewportHeight })
      Object.defineProperty(cmdkList, 'scrollHeight', {
        configurable: true,
        value: containerOffset + 1000 * rowHeight + 6
      })

      // Step past the 340px viewport fold to index 14 (rows 13..count-2 were 0px visible without scrollMargin).
      for (let i = 0; i < 14; i++) {
        await user.keyboard('{ArrowDown}')
      }

      const active = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
      expect(active).toHaveTextContent('#tag_0014')
      // Verify bottom edge of row 14 (plus 6px bottom padding) is inside the scrolled viewport.
      expect(cmdkList.scrollTop + viewportHeight).toBeGreaterThanOrEqual(
        containerOffset + (14 + 1) * rowHeight + 6
      )
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })

  it('keeps combobox aria-activedescendant synced to the mounted active item on ArrowDown, End, and hover -> ArrowUp', async () => {
    vi.mocked(tagsService.getAllWithCounts).mockResolvedValue({ tags: makeTags(1000) })
    const user = userEvent.setup()
    render(<CommandPalette open onOpenChange={vi.fn()} />)

    const combobox = screen.getByRole('combobox')
    await user.type(combobox, '#')
    await screen.findByTestId('search-tag-picker-virtual')

    const expectActiveDescendantSynced = (expectedText: string): HTMLElement => {
      const active = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
      expect(active).not.toBeNull()
      expect(active).toHaveTextContent(expectedText)
      expect(active?.id).toBeTruthy()
      expect(combobox).toHaveAttribute('aria-activedescendant', active?.id)
      return active!
    }

    await user.keyboard('{ArrowDown}')
    expectActiveDescendantSynced('#tag_0001')

    await user.keyboard('{End}')
    expectActiveDescendantSynced('#tag_0999')

    await user.keyboard('{Home}')
    expectActiveDescendantSynced('#tag_0000')

    // Hover item #3, then ArrowUp to item #2 -> aria-activedescendant updates cleanly.
    const item3 = screen.getByRole('option', { name: /#tag_0003/ })
    fireEvent.pointerMove(item3)
    expectActiveDescendantSynced('#tag_0003')

    await user.keyboard('{ArrowUp}')
    expectActiveDescendantSynced('#tag_0002')
  })

  it('supports repeated return to a previously pinned index in uncontrolled Command mode', () => {
    render(
      <Command shouldFilter={false}>
        <Command.Input aria-label="tags" />
        <Command.List>
          <SearchTagPicker tags={makeTags(200)} menuQuery="" onPick={vi.fn()} />
        </Command.List>
      </Command>
    )

    const combobox = screen.getByRole('combobox')
    fireEvent.keyDown(combobox, { key: 'End' })
    const firstEnd = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
    expect(firstEnd).toHaveTextContent('#tag_0199')
    expect(combobox).toHaveAttribute('aria-activedescendant', firstEnd?.id)

    fireEvent.keyDown(combobox, { key: 'Home' })
    expect(
      document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
    ).toHaveTextContent('#tag_0000')

    // Returning to index 199 again must still fire selection despite matching prior index.
    fireEvent.keyDown(combobox, { key: 'End' })
    const secondEnd = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
    expect(secondEnd).toHaveTextContent('#tag_0199')
    expect(combobox).toHaveAttribute('aria-activedescendant', secondEnd?.id)
  })

  it('resets virtualizer initialOffset to 0 when widening from inline to virtualized via query clear', async () => {
    vi.mocked(tagsService.getAllWithCounts).mockResolvedValue({ tags: makeTags(1000) })
    const user = userEvent.setup()
    render(<CommandPalette open onOpenChange={vi.fn()} />)

    const combobox = screen.getByRole('combobox')
    await user.type(combobox, '#tag_099')
    expect(screen.queryByTestId('search-tag-picker-virtual')).toBeNull()

    const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
    cmdkList.scrollTop = 180

    // Widen in-place inside "#" mode (Backspace removes "tag_099", leaving "#") -> crosses <=40 -> >40.
    await user.keyboard(
      '{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}'
    )

    const virtualContainer = await screen.findByTestId('search-tag-picker-virtual')
    expect(cmdkList.scrollTop).toBe(0)
    const row0 = virtualContainer.querySelector<HTMLElement>('[data-index="0"]')
    expect(row0).not.toBeNull()
    expect(row0?.style.transform).toBe('translateY(0px)')

    // Also verify leaving "#" while scrolled and re-entering "#" starts at scrollTop 0.
    cmdkList.scrollTop = 240
    await user.clear(combobox)
    await user.type(combobox, '#')
    await screen.findByTestId('search-tag-picker-virtual')
    expect(cmdkList.scrollTop).toBe(0)
  })
})
