import { commands } from '../../../../generated/bindings'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@tests/utils/render'

const mocks = vi.hoisted(() => ({ quick: vi.fn() }))

vi.mock('@/services/search-service', () => ({
  searchService: { quick: (...args: unknown[]) => mocks.quick(...args) }
}))

import { LinkInput } from './link-input'

const noteHit = (id: string, title: string, emoji: string | null) => ({
  id,
  type: 'note',
  title,
  metadata: { type: 'note', path: `${title}.md`, tags: [], emoji }
})

const VAULT_HITS = [
  noteHit('note-1', 'Project Alpha', 'A'),
  noteHit('note-2', 'Project Beta', null),
  noteHit('note-3', 'Other', null),
  { id: 'task-1', type: 'task', title: 'Project task', metadata: { type: 'task' } }
]

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string, params?: Record<string, unknown>) => params?.title ?? key })
}))

vi.mock('@/lib/render-note-icon', () => ({
  NoteIconDisplay: ({ value }: { value: string }) => <span data-testid="note-icon">{value}</span>
}))

function renderInput(props: Partial<React.ComponentProps<typeof LinkInput>> = {}) {
  const queryClient = createTestQueryClient()
  const onLinkedNotesChange = vi.fn()
  render(
    <QueryClientProvider client={queryClient}>
      <LinkInput linkedNotes={[]} onLinkedNotesChange={onLinkedNotesChange} {...props} />
    </QueryClientProvider>
  )
  return { onLinkedNotesChange }
}

describe('LinkInput', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.quick.mockReset().mockImplementation(async (text: string) => ({
      results: VAULT_HITS.filter((hit) => hit.title.toLowerCase().includes(text.toLowerCase())),
      queryTimeMs: 0
    }))
  })

  it('finds a note outside the 50 most recently modified, and offers no duplicate create', async () => {
    // The recent-notes list is full of unrelated notes; only the vault-wide
    // search knows the old note.
    vi.mocked(commands.notesList).mockResolvedValue({
      notes: Array.from({ length: 50 }, (_, i) => ({
        created: 0,
        modified: 0,
        tags: [],
        emoji: null,
        iconColor: null,
        localOnly: false,
        wordCount: null,
        path: `Recent ${i}.md`,
        id: `recent-${i}`,
        title: `Recent ${i}`
      })),
      total: 51,
      hasMore: true
    })
    mocks.quick.mockResolvedValue({
      results: [noteHit('old-plan', 'Old Plan', null)],
      queryTimeMs: 0
    })
    const { onLinkedNotesChange } = renderInput()
    const input = screen.getByLabelText('detail.searchNotesAria')

    fireEvent.change(input, { target: { value: 'old plan' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    await screen.findByRole('option', { name: /Old Plan/ })
    expect(mocks.quick).toHaveBeenCalledWith('old plan')
    expect(screen.queryByTestId('link-input-create-note')).not.toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onLinkedNotesChange).toHaveBeenCalledWith([
      { id: 'old-plan', title: 'Old Plan', type: 'note', emoji: null }
    ])
  })

  it('searches notes, filters linked matches, selects with keyboard and mouse, and removes links', async () => {
    const { onLinkedNotesChange } = renderInput({
      linkedNotes: [{ id: 'note-1', title: 'Project Alpha', type: 'note', emoji: 'A' }]
    })

    expect(screen.getByText('Project Alpha')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Project Alpha'))
    expect(onLinkedNotesChange).toHaveBeenCalledWith([])

    const input = screen.getByLabelText('detail.searchNotesAria')
    fireEvent.change(input, { target: { value: 'Project' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Project Beta/ })).toBeInTheDocument()
    })
    expect(screen.queryByRole('option', { name: /Project Alpha/ })).not.toBeInTheDocument()
    // Only note hits are linkable; a task matching the query is not offered.
    expect(screen.queryByRole('option', { name: /Project task/ })).not.toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onLinkedNotesChange).toHaveBeenLastCalledWith([
      { id: 'note-1', title: 'Project Alpha', type: 'note', emoji: 'A' },
      { id: 'note-2', title: 'Project Beta', type: 'note', emoji: null }
    ])

    fireEvent.change(input, { target: { value: 'Project' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await screen.findByRole('option', { name: /Project Beta/ })
    fireEvent.mouseEnter(screen.getByRole('option', { name: /Project Beta/ }))
    fireEvent.click(screen.getByRole('option', { name: /Project Beta/ }))
    expect(onLinkedNotesChange).toHaveBeenLastCalledWith([
      { id: 'note-1', title: 'Project Alpha', type: 'note', emoji: 'A' },
      { id: 'note-2', title: 'Project Beta', type: 'note', emoji: null }
    ])
  })

  it('handles loading, empty, escape, tab selection, and outside dismissal paths', async () => {
    const { onLinkedNotesChange } = renderInput()
    const input = screen.getByLabelText('detail.searchNotesAria')

    fireEvent.change(input, { target: { value: 'Project' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await screen.findByRole('option', { name: /Project Alpha/ })

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onLinkedNotesChange).toHaveBeenCalledWith([
      { id: 'note-1', title: 'Project Alpha', type: 'note', emoji: 'A' }
    ])

    fireEvent.change(input, { target: { value: 'ZZ' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    // A query that matches nothing is exactly when creating is what the user
    // meant, so the create row takes the place of the old empty message (#807).
    await waitFor(() => {
      expect(screen.getByTestId('link-input-create-note')).toBeInTheDocument()
    })

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    fireEvent.focus(input)
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
  })

  it('stages a new note without creating it, and keeps Enter on a real match (#807)', async () => {
    const { onLinkedNotesChange } = renderInput()
    const input = screen.getByLabelText('detail.searchNotesAria')

    fireEvent.change(input, { target: { value: 'Trip notes' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await waitFor(() => {
      expect(screen.getByTestId('link-input-create-note')).toBeInTheDocument()
    })

    fireEvent.keyDown(input, { key: 'Enter' })
    // Nothing is written here — the note is created when the item is filed.
    expect(onLinkedNotesChange).toHaveBeenCalledWith([
      { id: 'pending:Trip notes', title: 'Trip notes', type: 'note', isPending: true }
    ])
    expect(commands.notesCreate).not.toHaveBeenCalled()

    onLinkedNotesChange.mockClear()
    fireEvent.change(input, { target: { value: 'Project' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Project Alpha/ })).toBeInTheDocument()
    })

    // Create sits last, so Enter still links the top match.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onLinkedNotesChange).toHaveBeenCalledWith([
      { id: 'note-1', title: 'Project Alpha', type: 'note', emoji: 'A' }
    ])
  })

  it('offers no create row, and Enter stages nothing, until the typed title has been searched', async () => {
    const { onLinkedNotesChange } = renderInput()
    const input = screen.getByLabelText('detail.searchNotesAria')

    // Inside the debounce the search has not run, so an existing note's title must not be
    // offered for creation: a click there was lost when the row turned into the spinner, and
    // Enter staged a duplicate of the note.
    fireEvent.change(input, { target: { value: 'Project Alpha' } })
    expect(screen.queryByTestId('link-input-create-note')).not.toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onLinkedNotesChange).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(200)
    })
    await screen.findByRole('option', { name: /Project Alpha/ })
    expect(screen.queryByTestId('link-input-create-note')).not.toBeInTheDocument()
  })

  it('does not offer to create a note whose title already exists (#807)', async () => {
    renderInput()
    const input = screen.getByLabelText('detail.searchNotesAria')

    fireEvent.change(input, { target: { value: 'Project Alpha' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Project Alpha/ })).toBeInTheDocument()
    })
    expect(screen.queryByTestId('link-input-create-note')).not.toBeInTheDocument()
  })
})
