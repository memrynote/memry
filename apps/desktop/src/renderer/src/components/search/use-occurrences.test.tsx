import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchResultItem } from '@memry/contracts/search-api'
import { notesService } from '@/services/notes-service'
import { useOccurrences } from './use-occurrences'

vi.mock('@/services/notes-service', () => ({
  notesService: {
    get: vi.fn()
  }
}))

vi.mock('@/services/journal-service', () => ({
  journalService: {
    getEntry: vi.fn()
  }
}))

function makeNoteItem(id: string, modifiedAt: string): SearchResultItem {
  return {
    id,
    type: 'note',
    title: `Note ${id}`,
    snippet: '',
    score: 1,
    normalizedScore: 1,
    matchType: 'exact',
    modifiedAt,
    metadata: {
      type: 'note',
      path: `Notes/${id}.md`,
      tags: []
    }
  }
}

describe('useOccurrences', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reuses cached markdown bodies across query refinements and reloads when modifiedAt changes', async () => {
    vi.mocked(notesService.get).mockResolvedValue({
      content: 'First line\n\nQuantum mechanics and quantum computing.\n\nLast line'
    } as Awaited<ReturnType<typeof notesService.get>>)

    const itemV1 = makeNoteItem('n1', '2026-06-01T10:00:00.000Z')
    const { result, rerender } = renderHook(
      ({ items, query }: { items: SearchResultItem[]; query: string }) =>
        useOccurrences(items, query),
      { initialProps: { items: [itemV1], query: 'quant' } }
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(notesService.get).toHaveBeenCalledTimes(1)
    expect(result.current.get('result:note:n1')?.hits).toHaveLength(2)

    // Refining the query with the same modifiedAt computes occurrences synchronously without re-reading IPC.
    rerender({ items: [itemV1], query: 'quantum computing' })
    expect(notesService.get).toHaveBeenCalledTimes(1)
    expect(result.current.get('result:note:n1')?.hits).toHaveLength(1)

    // Updating modifiedAt invalidates the body cache entry and reloads the note.
    vi.mocked(notesService.get).mockResolvedValueOnce({
      content: 'Updated note without that phrase.'
    } as Awaited<ReturnType<typeof notesService.get>>)
    const itemV2 = makeNoteItem('n1', '2026-06-01T10:05:00.000Z')
    rerender({ items: [itemV2], query: 'quantum computing' })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(notesService.get).toHaveBeenCalledTimes(2)
    expect(result.current.get('result:note:n1')).toBeUndefined()
  })

  it('does not cache transient body-read failures so subsequent queries can retry', async () => {
    vi.mocked(notesService.get).mockRejectedValueOnce(new Error('temporary read error'))

    const item = makeNoteItem('n2', '2026-06-01T10:00:00.000Z')
    const { result, rerender } = renderHook(
      ({ items, query }: { items: SearchResultItem[]; query: string }) =>
        useOccurrences(items, query),
      { initialProps: { items: [item], query: 'quant' } }
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(notesService.get).toHaveBeenCalledTimes(1)
    expect(result.current.get('result:note:n2')).toBeUndefined()

    vi.mocked(notesService.get).mockResolvedValueOnce({
      content: 'Recovered quantum body.'
    } as Awaited<ReturnType<typeof notesService.get>>)

    rerender({ items: [item], query: 'quantum' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(notesService.get).toHaveBeenCalledTimes(2)
    expect(result.current.get('result:note:n2')?.hits).toHaveLength(1)
  })
})
