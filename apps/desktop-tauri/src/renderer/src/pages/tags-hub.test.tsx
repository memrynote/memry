import type { ReactNode } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  MeasuringStrategy,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import { MotionConfig } from 'motion/react'
import { TagsHubPage } from './tags-hub'
import type * as CoreModule from '@dnd-kit/core'

const mockUseTagCategories = vi.hoisted(() =>
  vi.fn(() => ({
    categories: [] as Array<{
      id: string
      name: string
      sortOrder: number
      tags: Array<{
        tag: string
        color: string
        icon: string | null
        count: number
        sortOrder: number
      }>
    }>,
    uncategorized: [] as Array<{
      tag: string
      color: string
      icon: string | null
      count: number
      sortOrder: number
    }>,
    isLoading: false,
    error: null as string | null,
    createCategory: vi.fn(),
    renameCategory: vi.fn(),
    deleteCategory: vi.fn(),
    createTag: vi.fn(),
    reorder: vi.fn()
  }))
)

const mockOpenSidebarItem = vi.fn()

// `handleDragEnd` (the page's drag-end handler) is only reachable through the
// `onDragEnd` prop the page passes to dnd-kit's `DndContext` — there's no
// other way to invoke it without a real pointer drag. Keep everything else
// in the module real (sensors, `useDroppable`/`useSortable`'s internals via
// `@dnd-kit/sortable`, which imports from this same mocked module) so
// `CategoryBlock`/`TagChipItem` still render normally; only swap `DndContext`
// for a stub that captures the callback and renders its children unwrapped
// (dnd-kit's hooks fall back to their documented no-op default context when
// used outside a real `DndContext`, so this doesn't break the render).
const dndMocks = vi.hoisted(() => ({
  onDragStart: null as null | ((event: DragStartEvent) => void),
  onDragMove: null as null | ((event: DragMoveEvent) => void),
  onDragOver: null as null | ((event: DragOverEvent) => void),
  onDragEnd: null as null | ((event: DragEndEvent) => void),
  measuring: null as null | { droppable?: { strategy?: unknown } },
  dropAnimation: undefined as unknown
}))

vi.mock('@dnd-kit/core', async () => {
  const actual = await vi.importActual<typeof CoreModule>('@dnd-kit/core')
  return {
    ...actual,
    DndContext: (props: {
      onDragStart?: (event: DragStartEvent) => void
      onDragMove?: (event: DragMoveEvent) => void
      onDragOver?: (event: DragOverEvent) => void
      onDragEnd?: (event: DragEndEvent) => void
      measuring?: { droppable?: { strategy?: unknown } }
      children?: ReactNode
    }): ReactNode => {
      dndMocks.onDragStart = props.onDragStart ?? null
      dndMocks.onDragMove = props.onDragMove ?? null
      dndMocks.onDragOver = props.onDragOver ?? null
      dndMocks.onDragEnd = props.onDragEnd ?? null
      dndMocks.measuring = props.measuring ?? null
      return props.children
    },
    // The overlay portals to the body and would duplicate every chip in the
    // queries below; the ghost's own rendering is covered by
    // `tag-chip-item.test.tsx`.
    DragOverlay: (props: { dropAnimation?: unknown }): ReactNode => {
      dndMocks.dropAnimation = props.dropAnimation
      return null
    }
  }
})

/** Chips carry `title="<tag> (<count>)"`, which nothing else on the page does. */
const chipTitles = (): string[] =>
  screen.getAllByTitle(/\(\d+\)$/).map((el) => el.getAttribute('title') ?? '')

vi.mock('@/features/tag-fields/use-tag-schemas', () => ({
  useTagSchemas: () => ({ data: undefined, isLoading: false }),
  useResolvedTag: () => null,
  resolveTag: () => null,
  tagHasFields: () => false,
  useEditTagSchema: () => vi.fn()
}))

vi.mock('@/hooks/use-tag-categories', () => ({
  useTagCategories: mockUseTagCategories
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({
    openSidebarItem: mockOpenSidebarItem
  })
}))

describe('TagsHubPage', () => {
  // Turns off dnd-kit's continuous droppable re-measuring during a drag. This
  // narrows the reflow feedback below but cannot close it: dnd-kit still
  // re-measures every droppable when the preview re-mounts the chip.
  it('stops continuous droppable re-measuring while dragging', () => {
    render(<TagsHubPage />)
    expect(dndMocks.measuring?.droppable?.strategy).toBe(MeasuringStrategy.BeforeDragging)
  })

  // Settings > Appearance > Reduce motion = On reaches the page only through
  // app-managers.tsx's MotionConfig; the OS preference (matchMedia) stays off.
  it('drops the ghost without the fly-back animation when the app setting reduces motion', () => {
    render(
      <MotionConfig reducedMotion="always">
        <TagsHubPage />
      </MotionConfig>
    )
    expect(window.matchMedia('(prefers-reduced-motion)').matches).toBe(false)
    expect(dndMocks.dropAnimation).toBeNull()
  })

  it('keeps the fly-back animation when neither the setting nor the OS reduces motion', () => {
    render(
      <MotionConfig reducedMotion="user">
        <TagsHubPage />
      </MotionConfig>
    )
    expect(dndMocks.dropAnimation).toMatchObject({ duration: 180 })
  })

  // Regression for React #185 ("Maximum update depth exceeded") on the tag hub,
  // seen right after users create a category and drag a tag into it. Moving
  // the chip into the new, empty category reflows the page, dnd-kit
  // re-measures, and the pointer that has not moved now reads as over the
  // category the chip just left. Previewing that flip moves the chip back,
  // which reflows again, with no pointer input in between.
  it('ignores an over change the preview itself caused until the pointer moves again', async () => {
    mockUseTagCategories.mockReturnValue({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'standup', color: 'blue', icon: null, count: 2, sortOrder: 1 }
          ]
        },
        { id: 'cat-2', name: 'New', sortOrder: 1, tags: [] }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder: vi.fn().mockResolvedValue(undefined)
    })

    render(<TagsHubPage />)

    const active = {
      id: 'meetings',
      data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
    }
    const overNew = {
      id: 'tag-container-cat-2',
      data: { current: { type: 'tag-container', categoryId: 'cat-2' } }
    }
    const overWork = {
      id: 'tag-container-cat-1',
      data: { current: { type: 'tag-container', categoryId: 'cat-1' } }
    }
    const workChips = (): string[] =>
      Array.from(
        screen.getByText('Work').closest('section')?.querySelectorAll('[title]') ?? []
      ).map((el) => el.getAttribute('title') ?? '')

    await act(async () => {
      dndMocks.onDragStart?.({ active } as unknown as DragStartEvent)
    })
    await act(async () => {
      dndMocks.onDragOver?.({
        active,
        over: overNew,
        delta: { x: 0, y: 40 }
      } as unknown as DragOverEvent)
    })
    expect(workChips()).toEqual(['standup (2)'])

    // Same drag offset: the pointer did not move, only the layout did.
    await act(async () => {
      dndMocks.onDragOver?.({
        active,
        over: overWork,
        delta: { x: 0, y: 40 }
      } as unknown as DragOverEvent)
    })
    expect(workChips()).toEqual(['standup (2)'])

    // The pointer moves and is still over Work: now the move is the user's.
    await act(async () => {
      dndMocks.onDragMove?.({
        active,
        over: overWork,
        delta: { x: 0, y: 41 }
      } as unknown as DragMoveEvent)
    })
    expect(workChips()).toEqual(['standup (2)', 'meetings (3)'])
  })

  it('renders the create affordances', () => {
    render(<TagsHubPage />)
    expect(screen.getByRole('button', { name: /new category/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /new tag/i })).toBeInTheDocument()
  })

  it('renders category blocks and the uncategorized block, opening a tag tab on click', async () => {
    mockUseTagCategories.mockReturnValueOnce({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [{ tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 }]
        }
      ],
      uncategorized: [{ tag: 'misc', color: 'stone', icon: null, count: 1, sortOrder: 0 }],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder: vi.fn()
    })

    render(<TagsHubPage />)

    expect(screen.getByText('Work')).toBeInTheDocument()
    expect(screen.getByText('Uncategorized')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /meetings/ }))

    expect(mockOpenSidebarItem).toHaveBeenCalledWith({
      type: 'tag',
      title: 'meetings',
      path: '/tags/meetings',
      entityId: 'meetings'
    })
  })

  it('wires a real category block rename/delete to the hook, leaving Uncategorized with neither', async () => {
    const renameCategory = vi.fn()
    const deleteCategory = vi.fn()
    mockUseTagCategories.mockReturnValueOnce({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [{ tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 }]
        }
      ],
      uncategorized: [{ tag: 'misc', color: 'stone', icon: null, count: 1, sortOrder: 0 }],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory,
      deleteCategory,
      createTag: vi.fn(),
      reorder: vi.fn()
    })

    render(<TagsHubPage />)

    // Rename/delete live behind a per-category `⋯` menu, and only the real
    // category ("Work") should have one — confirms the Uncategorized block
    // below it renders no menu at all.
    expect(screen.getAllByRole('button', { name: /category options/i })).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: /category options/i }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /rename category/i }))
    // `getByRole('textbox')` alone is now ambiguous — the page's search
    // input is also a textbox — so target the rename input by its
    // prefilled value instead.
    const input = screen.getByDisplayValue('Work')
    await userEvent.clear(input)
    await userEvent.type(input, 'Job{Enter}')
    expect(renameCategory).toHaveBeenCalledWith('cat-1', 'Job')

    await userEvent.click(screen.getByRole('button', { name: /category options/i }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /delete category/i }))
    await userEvent.click(screen.getByRole('button', { name: /^delete$/i }))
    expect(deleteCategory).toHaveBeenCalledWith('cat-1')
  })

  it('reorders a dragged tag into its dropped category at the resolved index', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    mockUseTagCategories.mockReturnValueOnce({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'standup', color: 'blue', icon: null, count: 2, sortOrder: 1 }
          ]
        },
        {
          id: 'cat-2',
          name: 'Personal',
          sortOrder: 1,
          tags: [{ tag: 'personal', color: 'green', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)

    // "meetings" (cat-1) dropped on the "personal" chip (cat-2, index 0) —
    // dnd-kit's real shape for a tag-over-tag drop (see TagChipItem's
    // `useSortable` data).
    await act(async () => {
      dndMocks.onDragEnd?.({
        active: {
          id: 'meetings',
          data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
        },
        over: {
          id: 'personal',
          data: { current: { type: 'tag', tag: 'personal', categoryId: 'cat-2' } }
        }
      } as DragEndEvent)
    })

    expect(reorder).toHaveBeenCalledWith({
      tags: [
        { tag: 'standup', categoryId: 'cat-1', sortOrder: 0 },
        { tag: 'meetings', categoryId: 'cat-2', sortOrder: 0 },
        { tag: 'personal', categoryId: 'cat-2', sortOrder: 1 }
      ]
    })
  })

  it('previews the dragged tag inside its target category before the drop', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    // `mockReturnValue`, not `...Once`: each drag event drives setState, so
    // the page re-renders and re-calls the hook several times per drag.
    mockUseTagCategories.mockReturnValue({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'standup', color: 'blue', icon: null, count: 2, sortOrder: 1 }
          ]
        },
        {
          id: 'cat-2',
          name: 'Personal',
          sortOrder: 1,
          tags: [{ tag: 'personal', color: 'green', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)

    expect(chipTitles()).toEqual(['meetings (3)', 'standup (2)', 'personal (1)'])

    const active = {
      id: 'meetings',
      data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
    }
    const over = {
      id: 'personal',
      data: { current: { type: 'tag', tag: 'personal', categoryId: 'cat-2' } }
    }

    await act(async () => {
      dndMocks.onDragStart?.({ active } as unknown as DragStartEvent)
    })
    await act(async () => {
      dndMocks.onDragOver?.({ active, over, delta: { x: 0, y: 40 } } as unknown as DragOverEvent)
    })

    // The chip has left Work and now sits ahead of "personal" in Personal —
    // this is the feedback the hub was missing entirely, and it happens
    // before the pointer is released.
    expect(chipTitles()).toEqual(['standup (2)', 'meetings (3)', 'personal (1)'])
    expect(reorder).not.toHaveBeenCalled()
  })

  it('commits a previewed tag drag against the pre-drag order, not the preview', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    mockUseTagCategories.mockReturnValue({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'standup', color: 'blue', icon: null, count: 2, sortOrder: 1 }
          ]
        },
        {
          id: 'cat-2',
          name: 'Personal',
          sortOrder: 1,
          tags: [{ tag: 'personal', color: 'green', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)

    const active = {
      id: 'meetings',
      data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
    }
    const over = {
      id: 'personal',
      data: { current: { type: 'tag', tag: 'personal', categoryId: 'cat-2' } }
    }

    await act(async () => {
      dndMocks.onDragStart?.({ active } as unknown as DragStartEvent)
    })
    await act(async () => {
      dndMocks.onDragOver?.({ active, over, delta: { x: 0, y: 40 } } as unknown as DragOverEvent)
    })
    // Released without moving further. The preview has already put "meetings"
    // where "personal" used to be, so the chip now under the pointer is
    // "meetings" itself — that, not the original hover target, is what dnd-kit
    // reports as `over` at drop time.
    await act(async () => {
      dndMocks.onDragEnd?.({
        active,
        over: {
          id: 'meetings',
          data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-2' } }
        }
      } as unknown as DragEndEvent)
    })

    // Feeding the preview into the ordering arithmetic instead of the
    // drag-start snapshot would ask "move meetings to where meetings already
    // is" and persist nothing at all.
    expect(reorder).toHaveBeenCalledWith({
      tags: [
        { tag: 'standup', categoryId: 'cat-1', sortOrder: 0 },
        { tag: 'meetings', categoryId: 'cat-2', sortOrder: 0 },
        { tag: 'personal', categoryId: 'cat-2', sortOrder: 1 }
      ]
    })
  })

  it('drops a previewed tag below the chip it was released over', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    mockUseTagCategories.mockReturnValue({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'standup', color: 'blue', icon: null, count: 2, sortOrder: 1 }
          ]
        },
        {
          id: 'cat-2',
          name: 'Personal',
          sortOrder: 1,
          tags: [{ tag: 'personal', color: 'green', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)

    const active = {
      id: 'meetings',
      data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
    }
    const overPersonal = {
      id: 'personal',
      data: { current: { type: 'tag', tag: 'personal', categoryId: 'cat-2' } }
    }

    await act(async () => {
      dndMocks.onDragStart?.({ active } as unknown as DragStartEvent)
    })
    await act(async () => {
      dndMocks.onDragOver?.({
        active,
        over: overPersonal,
        delta: { x: 0, y: 40 }
      } as unknown as DragOverEvent)
    })
    // The pointer carried on past "personal" before release, so `over` is
    // "personal" — which now sits *behind* the previewed chip. Position within
    // a category is settled here rather than in the preview, which is what
    // makes above-versus-below expressible at all.
    await act(async () => {
      dndMocks.onDragEnd?.({ active, over: overPersonal } as unknown as DragEndEvent)
    })

    // "personal" keeps cat-2/0, and `moveTag` only emits rows whose category
    // or sort order actually changed, so it is absent by design.
    expect(reorder).toHaveBeenCalledWith({
      tags: [
        { tag: 'standup', categoryId: 'cat-1', sortOrder: 0 },
        { tag: 'meetings', categoryId: 'cat-2', sortOrder: 1 }
      ]
    })
  })

  it('reorders categories when a category block is dragged past another', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    mockUseTagCategories.mockReturnValueOnce({
      categories: [
        { id: 'cat-1', name: 'Work', sortOrder: 0, tags: [] },
        { id: 'cat-2', name: 'Personal', sortOrder: 1, tags: [] },
        { id: 'cat-3', name: 'Ideas', sortOrder: 2, tags: [] }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)

    // "Work" (index 0) dragged past "Ideas" (index 2) — dnd-kit's real shape
    // for a category-over-category drop (see CategoryBlock's `useSortable`
    // data).
    await act(async () => {
      dndMocks.onDragEnd?.({
        active: { id: 'cat-1', data: { current: { type: 'category', categoryId: 'cat-1' } } },
        over: { id: 'cat-3', data: { current: { type: 'category', categoryId: 'cat-3' } } }
      } as DragEndEvent)
    })

    expect(reorder).toHaveBeenCalledWith({
      categories: [
        { id: 'cat-2', sortOrder: 0 },
        { id: 'cat-3', sortOrder: 1 },
        { id: 'cat-1', sortOrder: 2 }
      ]
    })
  })

  it('filters categories and tags by the search query, showing all tags of a matching category', async () => {
    // `mockReturnValue` (not `...Once`): typing drives `setQuery` on the
    // page itself, so each keystroke re-renders `TagsHubPage` and re-calls
    // the hook — a one-time value would be consumed by the first keystroke,
    // leaving later renders with the mock's empty default.
    mockUseTagCategories.mockReturnValue({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'okr', color: 'blue', icon: null, count: 1, sortOrder: 1 }
          ]
        },
        {
          id: 'cat-2',
          name: 'Books',
          sortOrder: 1,
          tags: [{ tag: 'general', color: 'stone', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [{ tag: 'idea', color: 'green', icon: null, count: 1, sortOrder: 0 }],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder: vi.fn()
    })

    render(<TagsHubPage />)

    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'work')

    expect(screen.getByText('Work')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /meetings/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /okr/ })).toBeInTheDocument()
    expect(screen.queryByText('Books')).not.toBeInTheDocument()
    expect(screen.queryByText('Uncategorized')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /idea/ })).not.toBeInTheDocument()
  })

  it('clears the search query on Escape', async () => {
    mockUseTagCategories.mockReturnValue({
      categories: [
        { id: 'cat-1', name: 'Work', sortOrder: 0, tags: [] },
        { id: 'cat-2', name: 'Books', sortOrder: 1, tags: [] }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder: vi.fn()
    })

    render(<TagsHubPage />)

    const input = screen.getByRole('textbox', { name: /search/i })
    await userEvent.type(input, 'work')
    expect(screen.queryByText('Books')).not.toBeInTheDocument()

    await userEvent.type(input, '{Escape}')
    expect(input).toHaveValue('')
    expect(screen.getByText('Books')).toBeInTheDocument()
  })

  it('shows the search-empty state when nothing matches', async () => {
    mockUseTagCategories.mockReturnValue({
      categories: [{ id: 'cat-1', name: 'Work', sortOrder: 0, tags: [] }],
      uncategorized: [{ tag: 'idea', color: 'green', icon: null, count: 1, sortOrder: 0 }],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder: vi.fn()
    })

    render(<TagsHubPage />)

    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'nonexistent')

    expect(screen.queryByText('Work')).not.toBeInTheDocument()
    expect(screen.getByText(/no categories or tags match/i)).toBeInTheDocument()
  })

  it('never fires reorder() from a drag end event while a search query is active', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    mockUseTagCategories.mockReturnValueOnce({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [
            { tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 },
            { tag: 'standup', color: 'blue', icon: null, count: 2, sortOrder: 1 }
          ]
        },
        {
          id: 'cat-2',
          name: 'Personal',
          sortOrder: 1,
          tags: [{ tag: 'personal', color: 'green', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)

    await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'work')

    // Same drag-end payload the unfiltered "reorders a dragged tag" test
    // uses — proves the query-active guard, not the mocked DndContext's
    // `sensors` prop (which this harness ignores entirely), is what stops
    // `reorder()` from firing.
    await act(async () => {
      dndMocks.onDragEnd?.({
        active: {
          id: 'meetings',
          data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
        },
        over: {
          id: 'personal',
          data: { current: { type: 'tag', tag: 'personal', categoryId: 'cat-2' } }
        }
      } as DragEndEvent)
    })

    expect(reorder).not.toHaveBeenCalled()
  })

  it('never fires reorder() from a drag end event while the A–Z view is shown', async () => {
    const reorder = vi.fn().mockResolvedValue(undefined)
    mockUseTagCategories.mockReturnValue({
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          sortOrder: 0,
          tags: [{ tag: 'meetings', color: 'blue', icon: null, count: 3, sortOrder: 0 }]
        },
        {
          id: 'cat-2',
          name: 'Personal',
          sortOrder: 1,
          tags: [{ tag: 'personal', color: 'green', icon: null, count: 1, sortOrder: 0 }]
        }
      ],
      uncategorized: [],
      isLoading: false,
      error: null,
      createCategory: vi.fn(),
      renameCategory: vi.fn(),
      deleteCategory: vi.fn(),
      createTag: vi.fn(),
      reorder
    })

    render(<TagsHubPage />)
    await userEvent.click(screen.getByRole('radio', { name: /a–z/i }))

    await act(async () => {
      dndMocks.onDragEnd?.({
        active: {
          id: 'meetings',
          data: { current: { type: 'tag', tag: 'meetings', categoryId: 'cat-1' } }
        },
        over: {
          id: 'personal',
          data: { current: { type: 'tag', tag: 'personal', categoryId: 'cat-2' } }
        }
      } as DragEndEvent)
    })

    expect(reorder).not.toHaveBeenCalled()
  })
})
