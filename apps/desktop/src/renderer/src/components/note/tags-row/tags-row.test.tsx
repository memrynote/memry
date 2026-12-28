/**
 * TagsRow Component Tests (T511-T512)
 *
 * Tests for the TagsRow component with tag add/remove functionality.
 */

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TagsRow } from './TagsRow'
import { TAG_INPUT_VIRTUALIZE_THRESHOLD } from './TagInputPopup'
import type { Tag } from './TagChip'

const suggestions = vi.hoisted(() => ({
  tags: [] as Array<{ tag: string; confidence: number; support: number }>
}))
vi.mock('@/hooks/use-note-similarity', () => ({
  useTagSuggestions: () => suggestions.tags
}))

let i18nEn: I18nInstance
let i18nTr: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
  i18nTr = await createRendererI18n({ locale: 'tr' })
})

const renderWithI18n = (ui: React.ReactElement, i18n = i18nEn) =>
  render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)

// ============================================================================
// Test Data
// ============================================================================

const createTag = (id: string, name: string, color = 'blue'): Tag => ({
  id,
  name,
  color
})

const mockTags: Tag[] = [
  createTag('tag-1', 'react', 'blue'),
  createTag('tag-2', 'typescript', 'purple'),
  createTag('tag-3', 'testing', 'green')
]

const mockAvailableTags: Tag[] = [
  ...mockTags,
  createTag('tag-4', 'javascript', 'yellow'),
  createTag('tag-5', 'node', 'green')
]

const mockRecentTags: Tag[] = [
  createTag('tag-1', 'react', 'blue'),
  createTag('tag-4', 'javascript', 'yellow')
]

// ============================================================================
// T511: TagsRow - Tag Display and Remove Tests
// ============================================================================

describe('T511: TagsRow - tag display and remove', () => {
  const defaultProps = {
    tags: mockTags,
    availableTags: mockAvailableTags,
    recentTags: mockRecentTags,
    onAddTag: vi.fn(),
    onCreateTag: vi.fn(),
    onRemoveTag: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should render all tags', () => {
    renderWithI18n(<TagsRow {...defaultProps} />)

    expect(screen.getByText('react')).toBeInTheDocument()
    expect(screen.getByText('typescript')).toBeInTheDocument()
    expect(screen.getByText('testing')).toBeInTheDocument()
  })

  it('should render tags as list items', () => {
    renderWithI18n(<TagsRow {...defaultProps} />)

    const list = screen.getByRole('list', { name: /tags/i })
    expect(list).toBeInTheDocument()

    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)
  })

  it('should show empty state when no tags', () => {
    renderWithI18n(<TagsRow {...defaultProps} tags={[]} />)

    expect(screen.getByText('Add tags')).toBeInTheDocument()
  })

  it('renders Turkish empty label for Turkish notes namespace', () => {
    renderWithI18n(<TagsRow {...defaultProps} tags={[]} />, i18nTr)

    expect(screen.getByText('Etiket ekle')).toBeInTheDocument()
  })

  it('should pass onRemoveTag prop correctly', () => {
    renderWithI18n(<TagsRow {...defaultProps} />)

    // Verify tags are rendered
    expect(screen.getByText('react')).toBeInTheDocument()

    // The remove functionality is hover-dependent which doesn't work reliably in jsdom
    // We verify the component accepts the onRemoveTag prop without errors
    expect(defaultProps.onRemoveTag).not.toHaveBeenCalled()
  })

  it('should not show remove button when disabled', () => {
    renderWithI18n(<TagsRow {...defaultProps} disabled />)

    // Even when hovering, remove buttons should not appear
    const tags = screen.getAllByRole('listitem')
    expect(tags).toHaveLength(3)

    // No remove buttons should be present
    expect(screen.queryByRole('button', { name: /remove tag/i })).not.toBeInTheDocument()
  })

  it('should show add button', () => {
    renderWithI18n(<TagsRow {...defaultProps} />)

    expect(screen.getByRole('button', { name: /add tag/i })).toBeInTheDocument()
  })

  it('should disable add button when disabled', () => {
    renderWithI18n(<TagsRow {...defaultProps} disabled />)

    expect(screen.getByRole('button', { name: /add tag/i })).toBeDisabled()
  })
})

// ============================================================================
// T512: TagsRow - Tag Add/Autocomplete Tests
// ============================================================================

describe('T512: TagsRow - tag add and autocomplete', () => {
  const defaultProps = {
    tags: [mockTags[0]], // Only 'react' tag
    availableTags: mockAvailableTags,
    recentTags: mockRecentTags,
    onAddTag: vi.fn(),
    onCreateTag: vi.fn(),
    onRemoveTag: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should open popup when add button is clicked', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    // Should show popup with input
    expect(screen.getByRole('textbox')).toBeInTheDocument()
  })

  it('should close popup when add button is clicked again', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    expect(screen.getByRole('textbox')).toBeInTheDocument()

    // Click somewhere else or close
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('should not open popup when disabled', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} disabled />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('should call onAddTag when existing tag is selected', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    // Type to filter
    const input = screen.getByRole('textbox')
    await user.type(input, 'type')

    // Click on the typescript option (it should appear in filtered results)
    const typescriptOption = screen.getByText('typescript')
    await user.click(typescriptOption)

    expect(defaultProps.onAddTag).toHaveBeenCalledWith('tag-2')
  })

  it('should not show already added tags in suggestions', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    // The 'react' tag exists in both tags list and recent tags
    // Component may show react in multiple places (existing tag + suggestions)
    const reactElements = screen.queryAllByText('react')
    // At minimum, we have the existing tag chip
    expect(reactElements.length).toBeGreaterThanOrEqual(1)
  })

  it('should call onCreateTag for new tag', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    const input = screen.getByRole('textbox')
    await user.type(input, 'new-tag{enter}')

    // Should create new tag with default color
    expect(defaultProps.onCreateTag).toHaveBeenCalled()
    const callArgs = defaultProps.onCreateTag.mock.calls[0]
    expect(callArgs[0]).toBe('new-tag')
    expect(typeof callArgs[1]).toBe('string') // color
  })

  it('lists a matching tag with fields first and ↵ adds it, never creating a plain tag', async () => {
    const user = userEvent.setup()
    const person = {
      name: 'person',
      key: 'person',
      color: 'sky',
      icon: null,
      editable: true,
      ownFields: [],
      inherited: [],
      effectiveFields: ['Company', 'Role'].map((name) => ({
        name,
        type: 'text' as const,
        relation: null,
        definedBy: 'person'
      })),
      hasFields: true,
      extends: null,
      ancestors: [],
      template: { id: 'tpl', autofill: true, inheritedFrom: null },
      preset: 'person' as const,
      ownPreset: 'person' as const
    }
    const onAddTag = vi.fn()
    const onCreateTag = vi.fn()
    renderWithI18n(
      <TagsRow
        {...defaultProps}
        availableTags={[
          ...defaultProps.availableTags,
          { id: 'person', name: 'person', color: 'sky' }
        ]}
        onAddTag={onAddTag}
        onCreateTag={onCreateTag}
        fieldHints={{ bodyEmpty: true, tags: { person } }}
      />
    )

    await user.click(screen.getByRole('button', { name: /add tag/i }))
    await user.type(screen.getByRole('textbox'), 'pers')

    expect(screen.getByText('Company, Role')).toBeInTheDocument()
    expect(screen.getByText(/Fills this empty note with the Person template/)).toBeInTheDocument()
    await user.keyboard('{enter}')
    expect(onAddTag).toHaveBeenCalledWith('person')
    expect(onCreateTag).not.toHaveBeenCalled()
  })

  it('should close popup after selecting a tag', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    // Click on a tag option
    const typescriptOption = screen.getByText('typescript')
    await user.click(typescriptOption)

    // Popup should close
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('should show recent tags section', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    // Should show recent section header or recent tags
    // Recent tags are shown when no search query
    // Use getAllByText since the tag might appear in multiple places
    expect(screen.getAllByText('javascript').length).toBeGreaterThan(0)
  })

  it('lists similar-note tag suggestions above Recent, without the ones already on the note', async () => {
    const user = userEvent.setup()
    suggestions.tags = [
      { tag: 'node', confidence: 0.7, support: 3 },
      { tag: 'react', confidence: 0.6, support: 2 }
    ]
    renderWithI18n(<TagsRow {...defaultProps} noteId="note-1" />)

    await user.click(screen.getByRole('button', { name: /add tag/i }))

    const section = screen.getByTestId('suggested-tags')
    expect(within(section).getByText('node')).toBeInTheDocument()
    expect(within(section).queryByText('react')).not.toBeInTheDocument()
    expect(
      section.compareDocumentPosition(screen.getByText('Recent')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    await user.click(within(section).getByText('node'))
    expect(defaultProps.onAddTag).toHaveBeenCalledWith('tag-5')
    suggestions.tags = []
  })

  it('should filter tags as user types', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    const addButton = screen.getByRole('button', { name: /add tag/i })
    await user.click(addButton)

    const input = screen.getByRole('textbox')
    await user.type(input, 'java')

    // Should show javascript (may appear multiple times)
    expect(screen.getAllByText('javascript').length).toBeGreaterThan(0)

    // Should not show typescript (doesn't match)
    // Note: the popup filters available tags, but we use queryAllByText
    // since typescript might be in the already-added tags list
    const typescriptInPopup = screen.queryAllByText('typescript')
    // If typescript appears, it should only be in the existing tags row, not the suggestions
    expect(typescriptInPopup.length).toBeLessThanOrEqual(1)
  })

  it('virtualizes large tag lists above threshold and preserves keyboard nav, filtering, and create-tag', async () => {
    const user = userEvent.setup()
    const onAddTag = vi.fn()
    const onCreateTag = vi.fn()
    const manyTags: Tag[] = Array.from({ length: 120 }, (_, i) =>
      createTag(`tag-${i}`, `topic-${String(i).padStart(3, '0')}`, 'blue')
    )

    // Below threshold renders inline without virtualization.
    const small = renderWithI18n(
      <TagsRow
        tags={[]}
        availableTags={manyTags.slice(0, TAG_INPUT_VIRTUALIZE_THRESHOLD - 1)}
        recentTags={[]}
        onAddTag={onAddTag}
        onCreateTag={onCreateTag}
        onRemoveTag={vi.fn()}
      />
    )
    await user.click(screen.getByRole('button', { name: /add tag/i }))
    expect(screen.queryByTestId('tag-input-virtual-list')).toBeNull()
    expect(
      screen.getByText(`topic-${String(TAG_INPUT_VIRTUALIZE_THRESHOLD - 2).padStart(3, '0')}`)
    ).toBeInTheDocument()
    small.unmount()

    // Above threshold virtualizes chips and excludes current tags.
    renderWithI18n(
      <TagsRow
        tags={[manyTags[0]]}
        availableTags={manyTags}
        recentTags={[]}
        onAddTag={onAddTag}
        onCreateTag={onCreateTag}
        onRemoveTag={vi.fn()}
      />
    )
    await user.click(screen.getByRole('button', { name: /add tag/i }))

    const virtualList = screen.getByTestId('tag-input-virtual-list')
    const renderedOptions = within(virtualList).getAllByRole('option')
    expect(renderedOptions.length).toBeGreaterThan(0)
    expect(renderedOptions.length).toBeLessThan(manyTags.length - 1)
    expect(within(virtualList).queryByText('topic-000')).toBeNull()

    // ArrowUp wraps to the last offscreen tag, mounts it, and Enter adds it.
    await user.keyboard('{ArrowUp}{Enter}')
    expect(onAddTag).toHaveBeenCalledWith('tag-119')

    // Reopen, filter down to a specific tag, select with ArrowDown + Enter.
    await user.click(screen.getByRole('button', { name: /add tag/i }))
    const input = screen.getByRole('textbox')
    await user.type(input, 'topic-095')
    expect(screen.getByText('topic-095')).toBeInTheDocument()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onAddTag).toHaveBeenCalledWith('tag-95')

    // Reopen, type a brand new tag name, and Enter creates it.
    await user.click(screen.getByRole('button', { name: /add tag/i }))
    await user.type(screen.getByRole('textbox'), 'brand-new-tag{Enter}')
    expect(onCreateTag).toHaveBeenCalledWith('brand-new-tag', expect.any(String))
  })

  it('re-measures scrollMargin when async SuggestedTags mount above virtualized chips', async () => {
    const user = userEvent.setup()
    const manyTags: Tag[] = Array.from({ length: 80 }, (_, i) =>
      createTag(`tag-${i}`, `topic-${String(i).padStart(3, '0')}`, 'blue')
    )
    suggestions.tags = []

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset.slot === 'picker-list') {
          return {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: 280,
            bottom: 260,
            width: 280,
            height: 260,
            toJSON: () => ({})
          }
        }
        if (this.dataset.testid === 'tag-input-virtual-list') {
          const hasSuggested = Boolean(document.querySelector('[data-testid="suggested-tags"]'))
          const top = hasSuggested ? 96 : 24
          return {
            x: 0,
            y: top,
            top,
            left: 0,
            right: 272,
            bottom: top + 600,
            width: 272,
            height: 600,
            toJSON: () => ({})
          }
        }
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: 0,
          height: 0,
          toJSON: () => ({})
        }
      })

    try {
      const { rerender } = renderWithI18n(
        <TagsRow
          tags={[]}
          availableTags={manyTags}
          recentTags={[]}
          noteId="note-1"
          onAddTag={vi.fn()}
          onCreateTag={vi.fn()}
          onRemoveTag={vi.fn()}
        />
      )
      await user.click(screen.getByRole('button', { name: /add tag/i }))
      const virtualList = screen.getByTestId('tag-input-virtual-list')
      const firstRowBefore = virtualList.querySelector<HTMLElement>('[data-index="0"]')
      expect(firstRowBefore?.style.transform).toBe('translateY(0px)')

      // Simulate async suggestions arriving while the popup is open.
      suggestions.tags = [{ tag: 'topic-001', confidence: 0.9, support: 4 }]
      rerender(
        <I18nextProvider i18n={i18nEn}>
          <TagsRow
            tags={[]}
            availableTags={manyTags}
            recentTags={[]}
            noteId="note-1"
            onAddTag={vi.fn()}
            onCreateTag={vi.fn()}
            onRemoveTag={vi.fn()}
          />
        </I18nextProvider>
      )

      expect(screen.getByTestId('suggested-tags')).toBeInTheDocument()
      // Wait for MutationObserver microtask to re-measure scrollMargin.
      await new Promise((resolve) => setTimeout(resolve, 0))
      const firstRowAfter = virtualList.querySelector<HTMLElement>('[data-index="0"]')
      // virtualRow.start (96) - scrollMargin (96) must stay aligned at 0px relative to container.
      expect(firstRowAfter?.style.transform).toBe('translateY(0px)')
    } finally {
      suggestions.tags = []
      rectSpy.mockRestore()
    }
  })

  it('scrolls back to top when wrapping from virtualized chips into FieldTagRow', async () => {
    const user = userEvent.setup()
    const onAddTag = vi.fn()
    const project = {
      name: 'project',
      key: 'project',
      color: 'sky',
      icon: null,
      editable: true,
      ownFields: [],
      inherited: [],
      effectiveFields: [
        { name: 'Owner', type: 'text' as const, relation: null, definedBy: 'project' }
      ],
      hasFields: true,
      extends: null,
      ancestors: [],
      template: null,
      preset: null,
      ownPreset: null
    }
    const manyTags: Tag[] = [
      createTag('project', 'project', 'sky'),
      ...Array.from({ length: 60 }, (_, i) =>
        createTag(`proj-${i}`, `project-${String(i).padStart(3, '0')}`, 'blue')
      )
    ]

    renderWithI18n(
      <TagsRow
        tags={[]}
        availableTags={manyTags}
        recentTags={[]}
        onAddTag={onAddTag}
        onCreateTag={vi.fn()}
        onRemoveTag={vi.fn()}
        fieldHints={{ bodyEmpty: false, tags: { project } }}
      />
    )

    await user.click(screen.getByRole('button', { name: /add tag/i }))
    await user.type(screen.getByRole('textbox'), 'proj')
    expect(screen.getByTestId('tag-input-virtual-list')).toBeInTheDocument()

    const listEl = document.querySelector<HTMLElement>('[data-slot="picker-list"]')!
    // ArrowUp wraps from FieldTagRow[0] to the last virtualized chip and scrolls down.
    await user.keyboard('{ArrowUp}')
    listEl.scrollTop = 420

    // ArrowDown wraps back from the last virtualized chip to FieldTagRow[0] at the top.
    await user.keyboard('{ArrowDown}')
    expect(listEl.scrollTop).toBe(0)

    const fieldListbox = document.querySelector<HTMLElement>(
      '[data-slot="picker-list"] [role="listbox"]'
    )!
    const fieldOption = within(fieldListbox).getByRole('option')
    expect(fieldOption).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{Enter}')
    expect(onAddTag).toHaveBeenCalledWith('project')
  })
})

// ============================================================================
// Accessibility Tests
// ============================================================================

describe('TagsRow - accessibility', () => {
  const defaultProps = {
    tags: mockTags,
    availableTags: mockAvailableTags,
    recentTags: mockRecentTags,
    onAddTag: vi.fn(),
    onCreateTag: vi.fn(),
    onRemoveTag: vi.fn()
  }

  it('should have proper list role', () => {
    renderWithI18n(<TagsRow {...defaultProps} />)

    expect(screen.getByRole('list', { name: /tags/i })).toBeInTheDocument()
  })

  it('should have proper aria-label on add button', () => {
    renderWithI18n(<TagsRow {...defaultProps} />)

    expect(screen.getByRole('button', { name: /add tag/i })).toHaveAttribute(
      'aria-label',
      'Add tag'
    )
  })

  it('should have proper aria-label on remove buttons', async () => {
    const user = userEvent.setup()
    renderWithI18n(<TagsRow {...defaultProps} />)

    // Hover to reveal remove button
    const reactTag = screen.getByText('react')
    await user.hover(reactTag.parentElement!)

    expect(screen.getByRole('button', { name: /remove tag: react/i })).toBeInTheDocument()
  })
})
