import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SearchReason,
  SearchResultGroup,
  SearchResultItem,
  SearchResultMetadata
} from '@memry/contracts/search-api'
import { localDayRange } from '@/lib/local-day-range'
import { searchService } from '@/services/search-service'
import { notesService } from '@/services/notes-service'
import { pdfHighlightsService } from '@/services/pdf-highlights-service'
import { trackTelemetry } from '@/lib/telemetry'
import { CommandPalette } from './command-palette'
import { seedSearchPalette, takeSearchPaletteSeed } from './search-palette-seed'
import type * as SearchServiceModule from '@/services/search-service'

const openTab = vi.fn()
let vaultStatus = {
  isIndexing: false,
  indexBuilt: undefined as number | undefined,
  indexTotal: undefined as number | undefined
}

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { resolvedLanguage: 'en', language: 'en' }
  })
}))
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab }),
  useTabsOptional: () => ({ openTab })
}))
vi.mock('@/services/pdf-highlights-service', () => ({
  pdfHighlightsService: {
    search: vi.fn().mockResolvedValue([]),
    resolveReference: vi.fn().mockResolvedValue({ status: 'not_found' })
  }
}))
vi.mock('@/hooks/use-vault', () => ({ useVault: () => vaultStatus }))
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
    getAllWithCounts: vi.fn().mockResolvedValue({
      tags: [
        { name: 'work', count: 12, color: 'blue' },
        { name: 'workout', count: 3, color: 'green' },
        { name: 'home', count: 5, color: 'stone' }
      ]
    })
  }
}))
vi.mock('@/services/notes-service', () => ({
  notesService: { get: vi.fn(), getFile: vi.fn() }
}))
vi.mock('@/services/journal-service', () => ({ journalService: { getEntry: vi.fn() } }))
vi.mock('@/services/tasks-service', () => ({ tasksService: { get: vi.fn() } }))
vi.mock('@/services/inbox-service', () => ({ inboxService: { get: vi.fn() } }))

function hit(
  type: SearchResultItem['type'],
  id: string,
  title: string,
  metadata: SearchResultMetadata
) {
  return {
    id,
    type,
    title,
    snippet: '',
    score: 1,
    normalizedScore: 1,
    matchType: 'exact',
    modifiedAt: new Date().toISOString(),
    metadata
  } satisfies SearchResultItem
}

const noteHit = (id: string, title: string, extra: Partial<SearchResultMetadata> = {}) =>
  hit('note', id, title, {
    type: 'note',
    path: `Projects/${title}.md`,
    tags: [],
    ...extra
  } as SearchResultMetadata)

function respondWith(groups: SearchResultGroup[]): void {
  vi.mocked(searchService.query).mockResolvedValue({
    groups,
    totalCount: groups.reduce((n, g) => n + g.results.length, 0),
    queryTimeMs: 4
  })
}

const group = (items: SearchResultItem[]): SearchResultGroup => ({
  type: items[0].type,
  results: items,
  totalInGroup: items.length
})

function renderPalette(): {
  onOpenChange: ReturnType<typeof vi.fn>
  user: ReturnType<typeof userEvent.setup>
} {
  const onOpenChange = vi.fn()
  render(<CommandPalette open onOpenChange={onOpenChange} />)
  return { onOpenChange, user: userEvent.setup() }
}

const input = (): HTMLInputElement => screen.getByRole('combobox')
const selectedRow = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
const rowTitles = (): string[] =>
  screen.getAllByRole('option').map((option) => option.textContent ?? '')
const lastQuery = () => vi.mocked(searchService.query).mock.lastCall?.[0]

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
  vaultStatus = { isIndexing: false, indexBuilt: undefined, indexTotal: undefined }
  respondWith([])
  vi.mocked(searchService.getReasons).mockResolvedValue([])
  vi.mocked(searchService.addReason).mockResolvedValue({} as SearchReason)
  vi.mocked(searchService.clearReasons).mockResolvedValue({ cleared: true })
  vi.mocked(searchService.getStats).mockResolvedValue({
    totalNotes: 0,
    totalJournals: 0,
    totalTasks: 0,
    totalInboxItems: 0,
    totalIndexed: 42,
    lastIndexedAt: null
  })
  vi.mocked(notesService.get).mockResolvedValue(null)
})

describe('CommandPalette open state', () => {
  const reasons: SearchReason[] = [
    {
      id: 'r1',
      itemId: 'task-1',
      itemType: 'task',
      itemTitle: 'Renew passport',
      itemIcon: null,
      searchQuery: 'passport',
      visitedAt: '2026-03-12T10:00:00.000Z'
    },
    {
      id: 'r2',
      itemId: 'note-1',
      itemType: 'note',
      itemTitle: 'Turkey trip',
      itemIcon: 'custom:1l4E1zFoOCBC_x6h',
      searchQuery: 'turkey',
      visitedAt: '2026-03-12T10:00:00.000Z'
    }
  ]

  it('lists the recent trail with the query that found each item, and opens one by keyboard', async () => {
    vi.mocked(searchService.getReasons).mockResolvedValue(reasons)
    const { user, onOpenChange } = renderPalette()

    expect(await screen.findByText('Renew passport')).toBeInTheDocument()
    expect(screen.getByText(/fromQuery.*passport/)).toBeInTheDocument()
    // #2564: a custom note icon renders as an image, never as its raw reference.
    expect(document.body.textContent).not.toContain('custom:')
    expect(selectedRow()).toHaveTextContent('Renew passport')

    await user.keyboard('{ArrowDown}{Enter}')

    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'note-1' })
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('reports how many items are searchable on this device', async () => {
    renderPalette()
    expect(await screen.findByText(/status\.items.*"count":42/)).toBeInTheDocument()
  })
})

describe('CommandPalette opened by a key typed after ⌘K', () => {
  it('starts with that character in the query, once', async () => {
    seedSearchPalette('a')
    renderPalette()

    expect(input()).toHaveValue('a')
    await waitFor(() => expect(lastQuery()?.text).toBe('a'))
    expect(takeSearchPaletteSeed()).toBeNull()
  })

  it('opens the filter menu for a typed "/", as typing it does', async () => {
    seedSearchPalette('/')
    renderPalette()

    expect(input()).toHaveValue('/')
    await waitFor(() => expect(selectedRow()).toHaveTextContent('searchPalette.types.'))
  })
})

describe('CommandPalette opening results', () => {
  const cases: Array<{
    name: string
    item: SearchResultItem
    tab: Record<string, unknown>
  }> = [
    {
      name: 'a note in the editor',
      item: noteHit('note-1', 'Roadmap'),
      tab: { type: 'note', path: '/note/note-1', entityId: 'note-1' }
    },
    {
      // #800: a filed binary must never reach the markdown editor.
      name: 'a filed PDF in the file viewer',
      item: noteHit('file-1', 'Roadmap scan', { fileType: 'pdf' }),
      tab: { type: 'file', path: '/file/file-1' }
    },
    {
      name: 'a journal entry on its day',
      item: hit('journal', 'j1', 'Roadmap thoughts', {
        type: 'journal',
        date: '2026-06-10',
        path: 'journal/2026-06-10.md',
        tags: []
      }),
      // The journal page reads its day from `viewState.date`; without it the tab shows today.
      tab: {
        type: 'journal',
        path: '/journal/2026-06-10',
        viewState: { date: '2026-06-10' }
      }
    },
    {
      // The tasks page reads `openTaskId`; archived hits used to land on an empty overview.
      name: 'a task in its drawer',
      item: hit('task', 'task-1', 'Roadmap review', {
        type: 'task',
        projectId: 'p1',
        projectName: 'Launch',
        projectColor: '#8b5cf6',
        statusId: null,
        statusName: 'Todo',
        dueDate: null,
        priority: 3,
        completedAt: null
      }),
      tab: {
        type: 'tasks',
        viewState: expect.objectContaining({ openTaskId: 'task-1', projectId: 'p1' })
      }
    },
    {
      name: 'an inbox item highlighted in the inbox',
      item: hit('inbox', 'in-1', 'Roadmap article', {
        type: 'inbox',
        itemType: 'link',
        sourceUrl: 'https://linear.app/now',
        sourceTitle: null,
        filedAt: null
      }),
      tab: { type: 'inbox', viewState: { highlightItemId: 'in-1' } }
    }
  ]

  it.each(cases)('opens $name', async ({ item, tab }) => {
    respondWith([group([item])])
    const { user } = renderPalette()

    await user.type(input(), 'road')
    await waitFor(() => expect(selectedRow()).toHaveTextContent(item.title))
    await user.keyboard('{Enter}')

    expect(openTab).toHaveBeenCalledWith(expect.objectContaining(tab))
    expect(trackTelemetry).toHaveBeenCalledWith('search_result_opened', {
      surface: 'search',
      action: 'opened',
      objectType: item.type
    })
    await waitFor(() =>
      expect(searchService.addReason).toHaveBeenCalledWith(
        expect.objectContaining({ itemId: item.id, searchQuery: 'road' })
      )
    )
  })

  it('collapses a long group and reveals the rest on request', async () => {
    respondWith([group(Array.from({ length: 7 }, (_, i) => noteHit(`n${i}`, `Note ${i}`)))])
    const { user } = renderPalette()

    await user.type(input(), 'note')
    await waitFor(() => expect(rowTitles()).toContain('Note 0Projects'))
    expect(rowTitles()).not.toContain('Note 5Projects')

    await user.click(screen.getByRole('option', { name: /showMore.*"count":2/ }))

    expect(rowTitles()).toContain('Note 6Projects')
  })

  it('previews the selected note with the lines that matched', async () => {
    respondWith([group([noteHit('note-1', 'Roadmap')])])
    vi.mocked(notesService.get).mockResolvedValue({
      content: '# Plan\nThree bets for the quarter.\n\nThe public roadmap ships with 0.9.'
    } as Awaited<ReturnType<typeof notesService.get>>)
    const { user } = renderPalette()

    await user.type(input(), 'roadmap')

    const matches = (await screen.findByText('searchPalette.matches')).closest('section')!
    expect(notesService.get).toHaveBeenCalledWith('note-1')
    expect(within(matches).getByText(/ships with 0\.9/)).toBeInTheDocument()
    expect(within(matches).queryByText(/Three bets/)).not.toBeInTheDocument()
  })

  it('moves between sections with Tab', async () => {
    respondWith([
      group([noteHit('n1', 'Roadmap note')]),
      group([
        hit('inbox', 'in-1', 'Roadmap link', {
          type: 'inbox',
          itemType: 'link',
          sourceUrl: null,
          sourceTitle: null,
          filedAt: null
        })
      ])
    ])
    const { user } = renderPalette()

    await user.type(input(), 'road')
    await waitFor(() => expect(selectedRow()).toHaveTextContent('Roadmap note'))
    await user.keyboard('{Tab}')

    expect(selectedRow()).toHaveTextContent('Roadmap link')
  })
})

describe('CommandPalette filters', () => {
  it('opens the filter menu on "/" and turns a pick into a chip the query honors', async () => {
    const { user } = renderPalette()

    await user.type(input(), '/task')
    await waitFor(() => expect(selectedRow()).toHaveTextContent('searchPalette.types.task'))
    await user.keyboard('{Enter}{Backspace}')
    await user.type(input(), 'design')

    await waitFor(() =>
      expect(lastQuery()).toEqual(expect.objectContaining({ text: 'design', types: ['task'] }))
    )
    expect(screen.getByRole('button', { name: /removeFilter/ })).toBeInTheDocument()
  })

  it('removes the last chip with Backspace on an empty query', async () => {
    const { user } = renderPalette()

    await user.keyboard('{Control>}3{/Control}')
    expect(screen.getByRole('button', { name: /removeFilter/ })).toBeInTheDocument()

    await user.click(input())
    await user.keyboard('{Backspace}')

    expect(screen.queryByRole('button', { name: /removeFilter/ })).not.toBeInTheDocument()
  })

  // The presets used to name the UTC date and cover the UTC day, so in a westerly zone "Today"
  // meant tomorrow and excluded the whole local evening (#1954).
  it('scopes the Today preset to the local day', async () => {
    const { user } = renderPalette()

    await user.type(input(), '/today')
    await waitFor(() => expect(selectedRow()).toHaveTextContent('searchPalette.dates.today'))
    await user.keyboard('{Enter}{Backspace}')
    await user.type(input(), 'x')

    const now = new Date()
    const { startAt, endAt } = localDayRange(
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    )
    await waitFor(() =>
      expect(lastQuery()?.dateRange).toEqual({
        from: startAt,
        to: new Date(Date.parse(endAt) - 1).toISOString()
      })
    )
  })

  it('adds a tag from the "#" picker', async () => {
    const { user } = renderPalette()

    await user.type(input(), '#wo')
    const picker = await screen.findByRole('option', { name: /workout/ })
    expect(screen.queryByRole('option', { name: /home/ })).not.toBeInTheDocument()
    expect(selectedRow()).toHaveTextContent('#work12')

    await user.keyboard('{Enter}')
    await user.type(input(), 'plan')

    expect(picker).not.toBeInTheDocument()
    await waitFor(() =>
      expect(lastQuery()).toEqual(expect.objectContaining({ text: 'plan', tags: ['work'] }))
    )
  })

  it('backs out of a menu with Escape before closing the palette', async () => {
    const { user, onOpenChange } = renderPalette()

    await user.type(input(), '/')
    await screen.findByText('searchPalette.filterType')
    await user.keyboard('{Escape}')

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(input()).toHaveValue('')

    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('offers to drop the type scope when a scoped search finds nothing', async () => {
    const { user } = renderPalette()

    await user.keyboard('{Control>}2{/Control}')
    await user.type(input(), 'okr')
    const empty = await screen.findByText(/empty\.scoped/)
    expect(empty.textContent).toContain('okr')

    await user.keyboard('{Enter}')

    await waitFor(() => expect(lastQuery()).toEqual(expect.objectContaining({ types: [] })))
  })
})

describe('CommandPalette index status (#1832)', () => {
  it('shows nothing while the index is current', () => {
    renderPalette()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('announces the build with counts while indexing', () => {
    vaultStatus = { isIndexing: true, indexBuilt: 120, indexTotal: 400 }
    renderPalette()
    expect(screen.getByRole('status').textContent).toMatch(/status\.indexing .*"done":120/)
  })

  it('falls back to the countless variant before the first beat arrives', () => {
    vaultStatus = { isIndexing: true, indexBuilt: undefined, indexTotal: undefined }
    renderPalette()
    expect(
      within(screen.getByRole('status')).getByText('searchPalette.status.indexingUnknown')
    ).toBeInTheDocument()
  })
})

describe('CommandPalette telemetry', () => {
  it('tracks the open once and search intent on the first keystroke only', async () => {
    const { user } = renderPalette()

    await user.type(input(), 'ab')

    const names = vi.mocked(trackTelemetry).mock.calls.map(([name]) => name)
    expect(names.filter((n) => n === 'command_palette_opened')).toHaveLength(1)
    expect(names.filter((n) => n === 'search_opened')).toHaveLength(1)
  })
})

describe('CommandPalette matches inside a note', () => {
  const body = [
    'Kedi bir.',
    'iki kedi',
    'kedi üç',
    'dört kedi',
    'kedi beş',
    'altı kedi',
    'kedi yedi'
  ]
  const mockBody = (content: string): void => {
    vi.mocked(notesService.get).mockResolvedValue({ content } as Awaited<
      ReturnType<typeof notesService.get>
    >)
  }

  // An occurrence row's accessible name drops the space around its marked word.
  const findRow = (text: string): Promise<HTMLElement> =>
    waitFor(() => {
      const row = screen.getAllByRole('option').find((o) => o.textContent?.startsWith(text))
      if (!row) throw new Error(`no row starting with ${text}`)
      return row
    })

  it('lists the occurrences under their note and opens the note on the picked one', async () => {
    respondWith([group([noteHit('note-1', 'Cats')])])
    mockBody(body.join('\n\n'))
    const { user } = renderPalette()

    await user.type(input(), 'kedi')
    const second = await findRow('iki kedi')

    await user.click(second)

    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/note/note-1',
        viewState: { findRequest: { query: 'kedi', index: 1 } }
      })
    )
  })

  it('shows the first five occurrences, then the rest on request', async () => {
    respondWith([group([noteHit('note-1', 'Cats')])])
    mockBody(body.join('\n\n'))
    const { user } = renderPalette()

    await user.type(input(), 'kedi')
    await findRow('iki kedi')
    expect(rowTitles().some((title) => title.startsWith('kedi yedi'))).toBe(false)

    await user.click(screen.getByRole('option', { name: /matchesMore.*"count":2/ }))

    expect(rowTitles().some((title) => title.startsWith('kedi yedi'))).toBe(true)
  })

  it('opens a note with no phrase occurrence at the top, as before', async () => {
    respondWith([group([noteHit('note-1', 'Cats')])])
    mockBody('kedi ve köpek ayrı satırlarda.\n\nküçük kedi.')
    const { user } = renderPalette()

    await user.type(input(), 'kedi köpek')
    await waitFor(() => expect(notesService.get).toHaveBeenCalled())
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await user.click(screen.getByRole('option', { name: /Cats/ }))

    expect(openTab).toHaveBeenCalledWith(
      expect.not.objectContaining({ viewState: expect.anything() })
    )
  })
})

describe('CommandPalette PDF highlights global search (C6, #8042)', () => {
  it('surfaces matching PDF highlights and jumps directly to the passage on selection', async () => {
    respondWith([])
    vi.mocked(pdfHighlightsService.search).mockResolvedValue([
      {
        id: 'hl-search-1',
        kind: 'text',
        color: 'blue',
        sourceKind: 'file_note',
        sourceId: 'pdf-9',
        ownerNoteId: null,
        sourceFilename: 'Distributed Systems.pdf',
        page: 21,
        quote: 'Consensus requires quorum overlap.',
        comment: 'Compare with Raft',
        score: 0.95
      }
    ])
    vi.mocked(pdfHighlightsService.resolveReference).mockResolvedValue({
      status: 'active',
      privacy: 'syncable',
      highlight: {
        id: 'hl-search-1',
        kind: 'text',
        color: 'blue',
        sourceKind: 'file_note',
        sourceId: 'pdf-9',
        ownerNoteId: null,
        sourceHash: 'h9',
        sourceFilename: 'Distributed Systems.pdf',
        page: 21,
        rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.04 }],
        quote: 'Consensus requires quorum overlap.',
        prefix: null,
        suffix: null,
        comment: 'Compare with Raft',
        commentUpdatedAt: 1748772000000,
        deletedAt: null,
        anchorState: 'anchored',
        createdAt: 1748772000000,
        modifiedAt: 1748772000000
      }
    })
    vi.mocked(notesService.getFile).mockResolvedValue({
      id: 'pdf-9',
      title: 'Distributed Systems.pdf'
    } as never)

    const { user } = renderPalette()
    await user.type(input(), 'quorum')

    const option = await screen.findByTestId('search-pdf-highlight-item')
    expect(option.textContent).toContain('Consensus requires quorum overlap.')
    await user.click(option)

    await waitFor(() => {
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'file',
          entityId: 'pdf-9',
          path: '/file/pdf-9',
          viewState: expect.objectContaining({
            filePdfPage: { entityId: 'pdf-9', value: 21 },
            filePdfFocusHighlightId: { entityId: 'pdf-9', value: 'hl-search-1' },
            filePdfFocusToken: { entityId: 'pdf-9', value: expect.any(Number) }
          })
        }),
        expect.anything()
      )
    })
  })
})
