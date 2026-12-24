import type React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SameDayEntry } from '@memry/contracts/journal-api'
import { APP_QUERY_DEFAULT_OPTIONS } from '@/lib/query-client-options'
import { useJournalChangeEvents } from './use-journal-change-events'
import { useSameDayEntries } from './use-journal-same-day'

type JournalListener = (event: { date: string }) => void

const { mockGetSameDay, created } = vi.hoisted(() => ({
  mockGetSameDay: vi.fn(),
  created: new Set<JournalListener>()
}))

vi.mock('@/services/journal-service', () => ({
  journalService: { getSameDayEntries: mockGetSameDay },
  onJournalEntryCreated: (callback: JournalListener) => {
    created.add(callback)
    return () => created.delete(callback)
  },
  onJournalEntryUpdated: () => () => undefined,
  onJournalEntryDeleted: () => () => undefined,
  onJournalExternalChange: () => () => undefined,
  onJournalEventsDropped: () => () => undefined
}))

vi.mock('@/services/vault-service', () => ({ onVaultIndexProgress: () => () => undefined }))

const TODAY = '2026-12-13'

const entry = (date: string): SameDayEntry => ({
  id: `j${date}`,
  date,
  preview: date,
  content: date,
  wordCount: 1
})

/** The app mounts the change listener once, above whichever page shows the list. */
function OtherYears(): React.JSX.Element {
  useJournalChangeEvents()
  const { entries } = useSameDayEntries(TODAY)
  return <p data-testid="years">{entries.map((e) => e.date).join(',')}</p>
}

describe('the same day in other years', () => {
  beforeEach(() => {
    created.clear()
    mockGetSameDay.mockReset()
  })

  it('reads the day written while its first read was still in flight', async () => {
    const reads: Array<(entries: SameDayEntry[]) => void> = []
    mockGetSameDay.mockImplementation(
      () => new Promise<SameDayEntry[]>((resolve) => reads.push(resolve))
    )
    const client = new QueryClient({ defaultOptions: APP_QUERY_DEFAULT_OPTIONS })
    render(
      <QueryClientProvider client={client}>
        <OtherYears />
      </QueryClientProvider>
    )
    expect(reads).toHaveLength(1)

    // Another year's day lands after the first read began, so that read cannot show it.
    act(() => {
      for (const listener of created) listener({ date: '2025-12-13' })
    })
    await act(async () => {
      reads[0]([])
    })

    expect(reads).toHaveLength(2)
    await act(async () => {
      reads[1]([entry('2025-12-13')])
    })
    await waitFor(() => expect(screen.getByTestId('years')).toHaveTextContent('2025-12-13'))
  })
})
