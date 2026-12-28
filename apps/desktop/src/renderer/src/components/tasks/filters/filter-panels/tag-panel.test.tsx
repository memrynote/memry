import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

import { TAG_PANEL_VIRTUALIZE_THRESHOLD, TagPanel } from './tag-panel'
import type { Task } from '@/data/task-model'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

const mockTags = vi.fn(() => [
  { tag: 'MIT', color: 'rose', count: 0, icon: null },
  { tag: 'work', color: '', count: 0, icon: null }
])

// The definitions store the display case ('MIT'), while tasks may carry a
// differently-cased tag ('mit') — this is what the case-insensitive lookups
// below exercise. Field is `tag`, not `name`.
vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({
    tags: mockTags()
  })
}))

const tasks: Task[] = [
  { tags: ['mit'] } as Task,
  { tags: ['mit', 'work'] } as Task,
  { tags: ['other'] } as Task
]

const renderPanel = (
  overrides: Partial<{
    searchQuery: string
    selectedTags: string[]
    onToggleTag: (tag: string) => void
    tasks: Task[]
  }> = {}
) => {
  const onToggleTag = overrides.onToggleTag ?? vi.fn()
  return {
    onToggleTag,
    ...render(
      <TagPanel
        searchQuery={overrides.searchQuery ?? ''}
        onSearchChange={vi.fn()}
        selectedTags={overrides.selectedTags ?? []}
        onToggleTag={onToggleTag}
        onClose={vi.fn()}
        onGoBack={vi.fn()}
        tasks={overrides.tasks ?? tasks}
      />
    )
  }
}

describe('TagPanel', () => {
  beforeEach(() => {
    mockTags.mockReturnValue([
      { tag: 'MIT', color: 'rose', count: 0, icon: null },
      { tag: 'work', color: '', count: 0, icon: null }
    ])
  })

  it('counts tags from tasks case-insensitively, keyed by the definition display name', () => {
    renderPanel()
    // 'MIT' definition should show count 2 (from lowercase 'mit' tasks),
    // proving the count lookup lowercases both sides.
    expect(screen.getByText('MIT')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('work')).toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  it('toggles a tag using the definition display case, not the task-stored case', () => {
    const { onToggleTag } = renderPanel()
    fireEvent.click(screen.getByText('MIT'))
    expect(onToggleTag).toHaveBeenCalledWith('MIT')
  })

  it('shows a tag as selected when selectedTags has a different case', () => {
    renderPanel({ selectedTags: ['mit'] })
    // CheckMark renders inside the option button for the checked tag.
    const option = screen.getByText('MIT').closest('button')
    expect(option?.querySelector('[class*="shrink-0"] svg, svg')).toBeTruthy()
  })

  it('does not show a checkmark for an unselected tag', () => {
    renderPanel({ selectedTags: [] })
    const option = screen.getByText('work').closest('button')
    // No CheckMark svg should render for an unchecked option.
    const svgs = option?.querySelectorAll('svg') ?? []
    expect(svgs.length).toBe(0)
  })

  it('filters the tag list by search query', () => {
    renderPanel({ searchQuery: 'wo' })
    expect(screen.getByText('work')).toBeInTheDocument()
    expect(screen.queryByText('MIT')).not.toBeInTheDocument()
  })

  it('virtualizes at and above threshold with case-folded selection, keyboard nav, scroll reset, and logical RTL positioning', async () => {
    const manyTagDefs = Array.from({ length: 120 }, (_, idx) => ({
      tag: idx === 0 ? 'AlphaTag' : `Tag-${String(idx).padStart(3, '0')}`,
      color: 'rose',
      count: 0,
      icon: null
    }))
    mockTags.mockReturnValue(manyTagDefs)
    const manyTasks: Task[] = [{ tags: ['alphatag'] } as Task]
    const onToggleTag = vi.fn()

    const { rerender } = render(
      <TagPanel
        searchQuery=""
        onSearchChange={vi.fn()}
        selectedTags={['ALPHATAG']}
        onToggleTag={onToggleTag}
        onClose={vi.fn()}
        onGoBack={vi.fn()}
        tasks={manyTasks}
      />
    )

    const virtualEl = screen.getByTestId('tag-panel-virtual')
    expect(virtualEl).toBeInTheDocument()

    // DOM count is bounded well below 120 rows
    const rowButtons = virtualEl.querySelectorAll('button[data-tag-key]')
    expect(rowButtons.length).toBeGreaterThan(0)
    expect(rowButtons.length).toBeLessThan(TAG_PANEL_VIRTUALIZE_THRESHOLD + 15)

    // Logical RTL positioning classes on virtual wrapper
    const firstWrapper = virtualEl.firstElementChild as HTMLElement
    expect(firstWrapper.className).toContain('start-0')
    expect(firstWrapper.className).toContain('end-0')

    // Case-folded selection & count parity on virtualized row
    const alphaBtn = screen.getByText('AlphaTag').closest('button')!
    expect(alphaBtn).toHaveAttribute('aria-pressed', 'true')
    expect(alphaBtn).toHaveAttribute('data-tag-key', 'AlphaTag')
    expect(alphaBtn.textContent).toContain('1')

    // Keyboard wraparound from first tag to last tag (Tag-119)
    const scrollContainer = virtualEl.parentElement!
    alphaBtn.focus()
    fireEvent.keyDown(scrollContainer, { key: 'ArrowUp' })
    await waitFor(() => {
      const lastBtn = screen.getByText('Tag-119').closest('button')!
      expect(lastBtn).toHaveFocus()
      expect(lastBtn).toHaveAttribute('data-tag-key', 'Tag-119')
    })

    // Narrow search query resets scrollTop and drops below virtualization threshold
    scrollContainer.scrollTop = 500
    rerender(
      <TagPanel
        searchQuery="Alpha"
        onSearchChange={vi.fn()}
        selectedTags={['ALPHATAG']}
        onToggleTag={onToggleTag}
        onClose={vi.fn()}
        onGoBack={vi.fn()}
        tasks={manyTasks}
      />
    )
    expect(screen.queryByTestId('tag-panel-virtual')).not.toBeInTheDocument()
    expect(scrollContainer.scrollTop).toBe(0)
    expect(screen.getByText('AlphaTag')).toBeInTheDocument()
  })

  it('unpins a keyboard-focused distant tag when searchQuery changes while staying virtualized', async () => {
    const manyTagDefs = Array.from({ length: 120 }, (_, idx) => ({
      tag: `Tag-${String(idx).padStart(3, '0')}`,
      color: 'rose',
      count: 0,
      icon: null
    }))
    mockTags.mockReturnValue(manyTagDefs)

    const { rerender } = render(
      <TagPanel
        searchQuery=""
        onSearchChange={vi.fn()}
        selectedTags={[]}
        onToggleTag={vi.fn()}
        onClose={vi.fn()}
        onGoBack={vi.fn()}
        tasks={[]}
      />
    )

    const virtualEl = screen.getByTestId('tag-panel-virtual')
    const scrollContainer = virtualEl.parentElement!
    const firstBtn = screen.getByText('Tag-000').closest('button')!
    firstBtn.focus()

    fireEvent.keyDown(scrollContainer, { key: 'End' })
    await waitFor(() => expect(screen.getByText('Tag-119').closest('button')).toHaveFocus())

    // Filter stays virtualized (120 matching 'Tag-') and must immediately unpin Tag-119.
    rerender(
      <TagPanel
        searchQuery="Tag-"
        onSearchChange={vi.fn()}
        selectedTags={[]}
        onToggleTag={vi.fn()}
        onClose={vi.fn()}
        onGoBack={vi.fn()}
        tasks={[]}
      />
    )
    expect(screen.getByTestId('tag-panel-virtual')).toBeInTheDocument()
    expect(screen.queryByText('Tag-119')).not.toBeInTheDocument()
  })
})
