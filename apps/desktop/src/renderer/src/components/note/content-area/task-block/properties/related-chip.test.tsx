import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { resetRendererCaches } from '@/lib/renderer-cache-registry'
import {
  commands,
  type CanvasSummaryView,
  type NoteListItemView
} from '../../../../../../../generated/bindings'
import { RelatedChip } from './related-chip'

vi.mock('@/components/tasks/use-related-item-search', () => ({
  useRelatedItemSearch: () => ({ notes: [], canvases: [] })
}))

const makeNoteListItem = (id: string, title: string): NoteListItemView => ({
  id,
  path: `${id}.md`,
  title,
  created: 0,
  modified: 0,
  tags: [],
  wordCount: null,
  emoji: null,
  iconColor: null,
  localOnly: false,
  fileType: 'markdown'
})

const makeCanvas = (id: string, title: string): CanvasSummaryView => ({
  id,
  title,
  icon: null,
  iconColor: null,
  folder: null,
  ownerNoteId: null,
  createdAt: 0,
  updatedAt: 0
})

describe('RelatedChip IPC gating and cache reuse', () => {
  beforeEach(() => {
    resetRendererCaches()
    vi.clearAllMocks()
    vi.mocked(commands.notesGetListItem).mockImplementation(async (id) =>
      makeNoteListItem(id, `Title for ${id}`)
    )
    vi.mocked(commands.canvasList).mockResolvedValue({
      canvases: [makeCanvas('canvas-shared', 'Shared Canvas')]
    })
  })

  afterEach(() => {
    resetRendererCaches()
    vi.clearAllMocks()
  })

  it('fires 0 IPCs for 50 closed RelatedChips while rendering exact counts, then resolves on demand and shares cache', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    function NoteWithFiftyTaskBlocks(): React.JSX.Element {
      const [openIndex, setOpenIndex] = useState<number | null>(null)
      return (
        <div>
          {Array.from({ length: 50 }, (_, i) => (
            <div key={i} data-testid={`block-${i}`}>
              <RelatedChip
                linkedNoteIds={['host-note', 'note-a', 'note-b']}
                linkedCanvasIds={['canvas-shared']}
                hostNoteId="host-note"
                projectColor="#6366f1"
                onChange={vi.fn()}
                onOpenItem={vi.fn()}
                open={openIndex === i ? 'related' : null}
                onOpenChange={(_id, next) => setOpenIndex(next ? i : null)}
              />
            </div>
          ))}
        </div>
      )
    }

    render(
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath="/vault-a">
          <NoteWithFiftyTaskBlocks />
        </VaultScopeProvider>
      </QueryClientProvider>
    )

    // Every closed chip renders its exact count (excluding hostNoteId: 2 notes + 1 canvas = 3).
    const chips = screen.getAllByRole('button', { name: 'Related items: 3' })
    expect(chips).toHaveLength(50)
    expect(chips[0]).toHaveTextContent('3')

    // Zero IPCs fired on note open when all 50 chips are closed.
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(commands.notesGetListItem).not.toHaveBeenCalled()
    expect(commands.notesGet).not.toHaveBeenCalled()
    expect(commands.notesGetFile).not.toHaveBeenCalled()
    expect(commands.canvasList).not.toHaveBeenCalled()

    // Opening chip #0 resolves its 2 linked notes + shared canvas list on demand.
    fireEvent.click(chips[0])
    const dialog0 = await screen.findByRole('dialog')
    await waitFor(() => {
      expect(within(dialog0).getByText('Title for note-a')).toBeInTheDocument()
      expect(within(dialog0).getByText('Title for note-b')).toBeInTheDocument()
      expect(within(dialog0).getByText('Shared Canvas')).toBeInTheDocument()
    })
    expect(within(dialog0).queryByText('Title for host-note')).not.toBeInTheDocument()
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)
    expect(commands.canvasList).toHaveBeenCalledTimes(1)
    expect(commands.notesGet).not.toHaveBeenCalled()
    expect(commands.notesGetFile).not.toHaveBeenCalled()

    // Opening chip #1 (sharing the same notes and canvas) hits the shared cache with 0 extra IPCs.
    fireEvent.click(chips[1])
    const dialog1 = await screen.findByRole('dialog')
    await waitFor(() => {
      expect(within(dialog1).getByText('Title for note-a')).toBeInTheDocument()
      expect(within(dialog1).getByText('Shared Canvas')).toBeInTheDocument()
    })
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)
    expect(commands.canvasList).toHaveBeenCalledTimes(1)
  })
})
