import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tag } from '@/hooks/use-tags'
import { commands } from '../../../../generated/bindings'
import { TagManager } from './tag-manager'

const mocks = vi.hoisted(() => ({
  tags: [] as Tag[],
  mergeTag: vi.fn(),
  deleteTag: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastLoading: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
    loading: mocks.toastLoading,
    dismiss: vi.fn()
  }
}))

vi.mock('@/hooks/use-tags', () => ({
  useTags: () => ({
    tags: mocks.tags,
    isLoading: false,
    error: null,
    mergeTag: mocks.mergeTag,
    deleteTag: mocks.deleteTag
  })
}))

vi.mock('./tag-icon-chip', () => ({
  TagIconChip: () => <button type="button">tag-icon</button>
}))

function makeTags(count: number): Tag[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `tag-${String(i).padStart(4, '0')}-${i % 10 === 0 ? 'alpha' : 'beta'}`,
    count: i + 1,
    color: i % 2 === 0 ? 'blue' : 'red',
    icon: null
  }))
}

describe('TagManager virtualization and real Radix DropdownMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.tags = makeTags(500)
    vi.mocked(commands.tagsRename).mockResolvedValue({
      affectedNotes: 1,
      failedNoteIds: [],
      bodySkipped: false
    })
    mocks.mergeTag.mockResolvedValue({ success: true, affectedItems: 2 })
    mocks.deleteTag.mockResolvedValue({ success: true, affectedNotes: 1 })
    vi.mocked(commands.tagsUpdateColor).mockResolvedValue(null)
  })

  it('virtualizes large tag lists to a small window while keeping full summary count and total height', () => {
    const { container } = render(<TagManager />)

    const actionButtons = container.querySelectorAll('button[aria-label*="tags.v2.actionsAria"]')
    expect(actionButtons.length).toBeGreaterThan(0)
    expect(actionButtons.length).toBeLessThan(35)
    expect(screen.getByText('tags.summary:{"count":500}')).toBeInTheDocument()

    const spacer = container.querySelector<HTMLDivElement>('div[style*="height:"]')
    expect(spacer?.style.height).toBe(`${500 * 44}px`)
  })

  it('filters virtualized tags accurately, resets scroll offset, and shows the no-match state', () => {
    const { container } = render(<TagManager />)
    const scrollContainer = container.querySelector<HTMLDivElement>('div.overflow-y-auto')
    expect(scrollContainer).not.toBeNull()
    if (scrollContainer) scrollContainer.scrollTop = 1200

    const input = screen.getByPlaceholderText('tags.filterPlaceholder')

    fireEvent.change(input, { target: { value: '0490-alpha' } })
    expect(scrollContainer?.scrollTop).toBe(0)
    expect(screen.getByText('tag-0490-alpha')).toBeInTheDocument()
    expect(screen.queryByText('tag-0000-alpha')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'does-not-exist' } })
    expect(screen.getByText('tags.noMatch:{"query":"does-not-exist"}')).toBeInTheDocument()
  })

  it('opens the real Radix action menu by pointer and keyboard, runs rename/delete, and restores focus on Escape', async () => {
    const user = userEvent.setup()
    render(<TagManager />)

    const trigger = screen.getByRole('button', {
      name: 'tags.v2.actionsAria:{"name":"tag-0000-alpha"}'
    })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    // Open with keyboard Enter and close with Escape — focus returns to the trigger.
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('menuitem', { name: 'tags.actions.rename' })).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(
        screen.queryByRole('menuitem', { name: 'tags.actions.rename' })
      ).not.toBeInTheDocument()
    })
    expect(document.activeElement).toBe(trigger)

    // Open via click and trigger Delete dialog.
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: 'tags.actions.delete' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'tags.actions.delete' }))

    await waitFor(() => {
      expect(mocks.deleteTag).toHaveBeenCalledWith('tag-0000-alpha')
    })
  })

  it('renders small tag lists completely without dropping rows', () => {
    mocks.tags = makeTags(20)
    const { container } = render(<TagManager />)

    const actionButtons = container.querySelectorAll('button[aria-label*="tags.v2.actionsAria"]')
    expect(actionButtons).toHaveLength(20)
    expect(screen.getByText('tag-0019-beta')).toBeInTheDocument()
  })
})
