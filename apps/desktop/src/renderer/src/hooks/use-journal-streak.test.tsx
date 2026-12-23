import type React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockGetStreak } = vi.hoisted(() => ({ mockGetStreak: vi.fn() }))

vi.mock('@/services/journal-service', () => ({
  journalService: { getStreak: mockGetStreak },
  onJournalEntryCreated: () => () => {},
  onJournalEntryUpdated: () => () => {},
  onJournalEntryDeleted: () => () => {}
}))

// Lets the fetch promise settle and react-query deliver its batched update.
async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
  })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useJournalStreak', () => {
  it('recomputes the streak when the local day rolls over', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 7, 12, 23, 59, 0, 0))
    mockGetStreak
      .mockResolvedValueOnce({ currentStreak: 4, longestStreak: 9, lastEntryDate: '2026-08-12' })
      .mockResolvedValueOnce({ currentStreak: 0, longestStreak: 9, lastEntryDate: '2026-08-12' })

    // useToday keeps module-level day state, so load it after the clock is set.
    vi.resetModules()
    const { useJournalStreak } = await import('./use-journal-streak')
    function Probe(): React.JSX.Element {
      const { streak } = useJournalStreak()
      return <span data-testid="streak">{streak?.currentStreak ?? '-'}</span>
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>
    )
    await flush()
    expect(screen.getByTestId('streak').textContent).toBe('4')
    expect(mockGetStreak).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    await flush()
    expect(mockGetStreak).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('streak').textContent).toBe('0')
  })
})
