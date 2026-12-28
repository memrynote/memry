import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PropertyNoteUsage } from '@memry/contracts/properties-api'
import { PropertyNotesList } from './property-notes-list'
import { notesService } from '@/services/notes-service'

const openTab = vi.fn()
const closeSettings = vi.fn()

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab }),
  useTabActions: () => ({ openTab })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ close: closeSettings })
}))

vi.mock('@/services/notes-service', () => ({
  notesService: {
    getPropertyUsage: vi.fn().mockResolvedValue([]),
    listNotesWithProperty: vi.fn()
  }
}))

function makeNotes(count: number): PropertyNoteUsage[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `note-${i}`,
    title: `Property Note ${i}`,
    path: `Folder/Property Note ${i}.md`,
    emoji: i % 3 === 0 ? '📘' : null,
    iconColor: i % 3 === 0 ? 'blue' : null,
    mismatch: i === 1
  }))
}

function renderWithSeededNotes(name: string, notes: PropertyNoteUsage[], typeLabel = 'Number') {
  vi.mocked(notesService.listNotesWithProperty).mockResolvedValue(notes)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } }
  })
  queryClient.setQueryData(['property-usage', name], notes)
  return render(
    <QueryClientProvider client={queryClient}>
      <PropertyNotesList name={name} typeLabel={typeLabel} />
    </QueryClientProvider>
  )
}

describe('PropertyNotesList', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders loading, error, and empty states', async () => {
    vi.mocked(notesService.listNotesWithProperty).mockReturnValueOnce(new Promise(() => {}))
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const loading = render(
      <QueryClientProvider client={qc1}>
        <PropertyNotesList name="rating" typeLabel="Number" />
      </QueryClientProvider>
    )
    expect(screen.getByText('properties.loading')).toBeInTheDocument()
    loading.unmount()

    vi.mocked(notesService.listNotesWithProperty).mockRejectedValueOnce(new Error('db offline'))
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const errored = render(
      <QueryClientProvider client={qc2}>
        <PropertyNotesList name="rating" typeLabel="Number" />
      </QueryClientProvider>
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('db offline')
    errored.unmount()

    renderWithSeededNotes('rating', [])
    expect(screen.getByText('properties.usage.none')).toBeInTheDocument()
  })

  it('renders all rows for small lists without virtualization', () => {
    const notes = makeNotes(12)
    const { container } = renderWithSeededNotes('rating', notes)

    expect(container.querySelectorAll('li')).toHaveLength(12)
    expect(screen.getByText('Property Note 0')).toBeInTheDocument()
    expect(screen.getByText('Property Note 11')).toBeInTheDocument()
  })

  it('virtualizes large lists while preserving total height, mismatch badge, and click-to-open', () => {
    const notes = makeNotes(1000)
    const { container } = renderWithSeededNotes('rating', notes)

    const items = container.querySelectorAll('li')
    expect(items.length).toBeGreaterThan(0)
    expect(items.length).toBeLessThan(40)

    const list = container.querySelector('ul')
    expect(list?.style.height).toBe(`${1000 * 28}px`)

    const mismatchRow = screen.getByText('Property Note 1').closest('button') as HTMLButtonElement
    expect(mismatchRow).toHaveTextContent('properties.usage.mismatchNote:{"type":"Number"}')

    fireEvent.click(screen.getByText('Property Note 0'))
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'note',
        entityId: 'note-0',
        title: 'Property Note 0',
        emoji: '📘',
        iconColor: 'blue',
        path: '/notes/note-0'
      })
    )
  })
})
