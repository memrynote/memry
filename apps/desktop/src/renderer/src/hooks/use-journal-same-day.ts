import { useQuery } from '@tanstack/react-query'
import type { SameDayEntry } from '@memry/contracts/journal-api'
import { journalService } from '@/services/journal-service'
import { journalKeys, ENTRY_STALE_TIME, ENTRY_GC_TIME } from './journal-query-keys'

export interface UseSameDayEntriesResult {
  entries: SameDayEntry[]
  error: Error | null
}

/**
 * Entries from other years shown as the same day as `date`, newest first.
 * `useJournalChangeEvents` invalidates it when one of those days changes.
 *
 * The list starts as an empty one that is already stale, not as no data. react-query joins an
 * invalidation to a read in flight only while the query holds no data, so with no data a day
 * written after the first read began would never show.
 */
export function useSameDayEntries(date: string): UseSameDayEntriesResult {
  const { data, error } = useQuery({
    queryKey: journalKeys.sameDayForDate(date),
    queryFn: () => journalService.getSameDayEntries(date),
    initialData: [],
    initialDataUpdatedAt: 0,
    staleTime: ENTRY_STALE_TIME,
    gcTime: ENTRY_GC_TIME
  })

  return { entries: data, error }
}
