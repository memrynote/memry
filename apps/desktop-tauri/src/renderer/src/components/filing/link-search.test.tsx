import { commands } from '../../../../generated/bindings'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LinkSearch } from './link-search'
import type { LinkedNote } from '@/types'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: { title?: string }) =>
      params?.title === undefined ? (key.split('.').at(-1) ?? key) : `${key}:${params.title}`
  })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

const linkedNotes: LinkedNote[] = [{ id: 'linked-folder', title: 'Projects', type: 'folder' }]

function note(id: string, title: string) {
  return {
    id,
    title,
    path: title + '.md',
    created: 0,
    modified: 0,
    tags: [],
    emoji: null,
    iconColor: null,
    localOnly: false,
    wordCount: null
  }
}

describe('LinkSearch', () => {
  beforeEach(() => {
    vi.mocked(commands.notesList).mockResolvedValue({ notes: [], total: 0, hasMore: false })
  })

  it('searches notes, keyboard-selects a result, and removes existing links', async () => {
    const onLinkedNotesChange = vi.fn()
    vi.mocked(commands.notesList).mockResolvedValue({
      notes: [
        note('linked-folder', 'Projects'),
        note('note-1', 'Roadmap'),
        note('note-2', 'Roadmap appendix')
      ],
      total: 3,
      hasMore: false
    })

    render(<LinkSearch linkedNotes={linkedNotes} onLinkedNotesChange={onLinkedNotesChange} />)

    expect(screen.getByText('Projects')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'detail.removeLinkTo:Projects' }))
    expect(onLinkedNotesChange).toHaveBeenCalledWith([])

    const input = screen.getByLabelText('searchNotesToLink2')
    fireEvent.change(input, { target: { value: 'road' } })

    expect(await screen.findByText('Roadmap')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onLinkedNotesChange).toHaveBeenLastCalledWith([
      ...linkedNotes,
      { id: 'note-2', title: 'Roadmap appendix', type: 'note' }
    ])
    expect(input).toHaveValue('')
  })

  it('reveals the remove-link button when it takes keyboard focus', () => {
    render(<LinkSearch linkedNotes={linkedNotes} onLinkedNotesChange={vi.fn()} />)

    const remove = screen.getByRole('button', { name: 'detail.removeLinkTo:Projects' })
    remove.focus()

    expect(remove).toHaveFocus()
    expect(remove).toHaveClass('opacity-0', 'focus-visible:opacity-100', 'focus-visible:ring-2')
  })

  it('shows loading, empty, error, click-select, and outside-close states', async () => {
    const onLinkedNotesChange = vi.fn()
    let resolveSearch: (value: Awaited<ReturnType<typeof commands.notesList>>) => void = () => {}
    vi.mocked(commands.notesList).mockReturnValue(
      new Promise((resolve) => {
        resolveSearch = resolve
      })
    )

    render(<LinkSearch linkedNotes={[]} onLinkedNotesChange={onLinkedNotesChange} />)

    const input = screen.getByLabelText('searchNotesToLink2')
    expect(screen.getByText('noLinksAdded')).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'memo' } })
    expect(await screen.findByText('searching')).toBeInTheDocument()

    resolveSearch({
      notes: [note('note-3', 'Memo capture')],
      total: 1,
      hasMore: false
    })
    expect(await screen.findByText('Memo capture')).toBeInTheDocument()

    fireEvent.mouseDown(document.body)
    await waitFor(() => {
      expect(screen.queryByText('Memo capture')).not.toBeInTheDocument()
    })

    fireEvent.focus(input)
    expect(await screen.findByText('Memo capture')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveAttribute('aria-expanded', 'false')

    fireEvent.focus(input)
    expect(await screen.findByText('Memo capture')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Memo capture'))
    expect(onLinkedNotesChange).toHaveBeenCalledWith([
      { id: 'note-3', title: 'Memo capture', type: 'note' }
    ])

    vi.mocked(commands.notesList).mockResolvedValue({ notes: [], total: 0, hasMore: false })
    fireEvent.change(input, { target: { value: 'missing' } })
    expect(await screen.findByText('noNotesFound')).toBeInTheDocument()

    vi.mocked(commands.notesList).mockRejectedValue(new Error('search failed'))
    fireEvent.change(input, { target: { value: 'broken' } })
    await waitFor(() => {
      expect(screen.getByText('noNotesFound')).toBeInTheDocument()
    })
  })
})
