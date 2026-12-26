import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { journalService } from '@/services/journal-service'
import { useJournalStreak } from './use-journal-streak'

function Streak() {
  const { streak } = useJournalStreak()
  return <output>{streak?.currentStreak ?? 'Loading'}</output>
}

async function flushQuery() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
  })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['midnight timer', 'focus after sleep'])('updates the streak on %s', async (trigger) => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 7, 12, 23, 59, 59, 0))
  const midnight = new Date(2026, 7, 13).getTime()
  vi.spyOn(journalService, 'getStreak').mockImplementation(() =>
    Promise.resolve({
      currentStreak: Date.now() < midnight ? 4 : 0,
      longestStreak: 9,
      lastEntryDate: '2026-08-11'
    })
  )

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Streak />
    </QueryClientProvider>
  )
  await flushQuery()
  expect(screen.getByRole('status')).toHaveTextContent('4')

  await act(async () => {
    if (trigger === 'midnight timer') {
      await vi.advanceTimersByTimeAsync(1000)
    } else {
      vi.setSystemTime(new Date(2026, 7, 13, 8))
      window.dispatchEvent(new Event('focus'))
    }
  })
  await flushQuery()
  expect(screen.getByRole('status')).toHaveTextContent('0')
})
