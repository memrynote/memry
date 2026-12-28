import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { NoteLinksChangedEvent, UnlinkedMention } from '@memry/contracts/notes-api'
import { UNLINKED_MENTIONS_INITIAL_COUNT, UnlinkedMentionsSection } from './UnlinkedMentionsSection'

const service = vi.hoisted(() => ({
  getUnlinkedMentions: vi.fn(),
  linkMention: vi.fn()
}))
const linksChanged = vi.hoisted(() => new Set<(event: NoteLinksChangedEvent) => void>())

vi.mock('@/services/notes-service', () => ({
  notesService: service,
  onNoteUpdated: () => () => {},
  onNoteCreated: () => () => {},
  onNoteDeleted: () => () => {},
  onNoteLinksChanged: (callback: (event: NoteLinksChangedEvent) => void) => {
    linksChanged.add(callback)
    return () => linksChanged.delete(callback)
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      key.endsWith('.linkAria') ? `Link ${values?.text}` : (key.split('.').at(-1) ?? key)
  })
}))

describe('UnlinkedMentionsSection', () => {
  it('lists mentions once opened and links the chosen one', async () => {
    service.getUnlinkedMentions.mockResolvedValue([
      {
        sourceId: 'src',
        sourcePath: 'Standup.md',
        sourceTitle: 'Standup',
        sourceJournalDate: null,
        sourceTags: [],
        contexts: [
          { snippet: 'the project plan today', linkStart: 4, linkEnd: 16 },
          { snippet: 'and the roadmap', linkStart: 8, linkEnd: 15 }
        ]
      }
    ])
    service.linkMention.mockResolvedValue({ linked: true })
    const onOpen = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UnlinkedMentionsSection noteId="target" onOpen={onOpen} />
      </QueryClientProvider>
    )

    expect(service.getUnlinkedMentions).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'title' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Link roadmap' }))
    await waitFor(() =>
      expect(service.linkMention).toHaveBeenCalledWith({
        sourceId: 'src',
        targetId: 'target',
        ordinal: 1
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Standup' }))
    expect(onOpen).toHaveBeenCalledWith('src', 'Standup')
  })
  it('reads again once the index committed links that reach the note', async () => {
    service.getUnlinkedMentions.mockReset().mockResolvedValue([])
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UnlinkedMentionsSection noteId="target" onOpen={vi.fn()} />
      </QueryClientProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'title' }))
    await waitFor(() => expect(service.getUnlinkedMentions).toHaveBeenCalledTimes(1))

    // Links between other notes leave this list as it is.
    for (const send of linksChanged) send({ sourceIds: ['a'], targetIds: ['other'] })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(service.getUnlinkedMentions).toHaveBeenCalledTimes(1)
    // A source that gained or lost a link to this note joins or leaves it.
    for (const send of linksChanged) send({ sourceIds: ['src'], targetIds: ['target'] })

    await waitFor(() => expect(service.getUnlinkedMentions).toHaveBeenCalledTimes(2))
    expect(service.getUnlinkedMentions).toHaveBeenLastCalledWith('target')
  })

  it('paginates large mention lists with Show more, preserves total count, and resets on note change', async () => {
    const makeMentions = (prefix: string, count: number): UnlinkedMention[] =>
      Array.from({ length: count }, (_, i) => ({
        sourceId: `${prefix}-${i}`,
        sourcePath: `${prefix}-${i}.md`,
        sourceTitle: `${prefix} Note ${i}`,
        sourceJournalDate: null,
        sourceTags: [],
        contexts: [
          { snippet: `mention of target in ${prefix} ${i}`, linkStart: 11, linkEnd: 17 },
          { snippet: `second target ref in ${prefix} ${i}`, linkStart: 7, linkEnd: 13 }
        ]
      }))

    service.getUnlinkedMentions.mockImplementation(async (id: string) =>
      id === 'target-a' ? makeMentions('Alpha', 25) : makeMentions('Beta', 25)
    )
    service.linkMention.mockResolvedValue({ linked: true })

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <UnlinkedMentionsSection noteId="target-a" onOpen={vi.fn()} />
      </QueryClientProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'title' }))
    await screen.findByRole('button', { name: 'Alpha Note 0' })

    // Initially mounts only UNLINKED_MENTIONS_INITIAL_COUNT (10) sources.
    expect(screen.getAllByRole('group')).toHaveLength(UNLINKED_MENTIONS_INITIAL_COUNT)
    expect(screen.queryByRole('button', { name: 'Alpha Note 10' })).toBeNull()

    // Clicking "Show more" reveals the next 10 sources.
    fireEvent.click(screen.getByRole('button', { name: 'showMore' }))
    expect(screen.getAllByRole('group')).toHaveLength(UNLINKED_MENTIONS_INITIAL_COUNT * 2)
    expect(screen.getByRole('button', { name: 'Alpha Note 15' })).toBeInTheDocument()

    // Clicking Link on a newly revealed source works.
    const groups = screen.getAllByRole('group')
    const linkButtons = groups[12].querySelectorAll('button')
    fireEvent.click(linkButtons[1])
    await waitFor(() =>
      expect(service.linkMention).toHaveBeenCalledWith({
        sourceId: 'Alpha-12',
        targetId: 'target-a',
        ordinal: 0
      })
    )

    // Clicking "Show more" again reveals all 25 and hides the button.
    fireEvent.click(screen.getByRole('button', { name: 'showMore' }))
    expect(screen.getAllByRole('group')).toHaveLength(25)
    expect(screen.queryByRole('button', { name: 'showMore' })).toBeNull()

    // Switching notes resets pagination back to UNLINKED_MENTIONS_INITIAL_COUNT.
    rerender(
      <QueryClientProvider client={client}>
        <UnlinkedMentionsSection noteId="target-b" onOpen={vi.fn()} />
      </QueryClientProvider>
    )
    await screen.findByRole('button', { name: 'Beta Note 0' })
    expect(screen.getAllByRole('group')).toHaveLength(UNLINKED_MENTIONS_INITIAL_COUNT)
    expect(screen.getByRole('button', { name: 'showMore' })).toBeInTheDocument()

    // Returning to target-a must not resurrect the previous 25-item expansion.
    rerender(
      <QueryClientProvider client={client}>
        <UnlinkedMentionsSection noteId="target-a" onOpen={vi.fn()} />
      </QueryClientProvider>
    )
    await screen.findByRole('button', { name: 'Alpha Note 0' })
    expect(screen.getAllByRole('group')).toHaveLength(UNLINKED_MENTIONS_INITIAL_COUNT)
    expect(screen.getByRole('button', { name: 'showMore' })).toBeInTheDocument()
  })
})
