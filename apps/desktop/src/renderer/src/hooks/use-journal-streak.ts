import { useQuery } from '@tanstack/react-query'
import type { JournalStreak } from '../../../preload/index.d'
import { journalService } from '@/services/journal-service'
import { journalKeys, ENTRY_STALE_TIME, ENTRY_GC_TIME } from './journal-query-keys'
import { useJournalChangeInvalidation } from './use-journal-invalidation'
import { useToday } from './use-today'

export interface UseJournalStreakResult {
  streak: JournalStreak | undefined
  isLoading: boolean
}

export function useJournalStreak(): UseJournalStreakResult {
  // The streak counts back from the local day, so a new day is a new query.
  const today = useToday()
  const { data, isLoading } = useQuery({
    queryKey: [...journalKeys.streak(), today],
    queryFn: () => journalService.getStreak(),
    staleTime: ENTRY_STALE_TIME,
    gcTime: ENTRY_GC_TIME
  })

  // Any journal change can shift the streak.
  useJournalChangeInvalidation(journalKeys.streak(), () => true)

  return { streak: data, isLoading }
}
