import { useEffect, useCallback } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { DayContext, DayTask } from '@memry/contracts/journal-api'
import { journalService } from '@/services/journal-service'
import {
  onTaskCompleted,
  onTaskCreated,
  onTaskDeleted,
  onTaskUpdated
} from '@/services/tasks-service'
import { journalKeys, ENTRY_STALE_TIME, ENTRY_GC_TIME } from './journal-query-keys'

export interface UseDayContextResult {
  data: DayContext | null
  tasks: DayTask[]
  events: DayContext['events']
  overdueCount: number
  isLoading: boolean
  error: string | null
  reload: () => Promise<void>
}

export function useDayContext(date: string): UseDayContextResult {
  const queryClient = useQueryClient()

  const {
    data,
    isLoading,
    error: queryError,
    refetch
  } = useQuery({
    queryKey: journalKeys.dayContextForDate(date),
    queryFn: () => journalService.getDayContext(date),
    staleTime: ENTRY_STALE_TIME,
    gcTime: ENTRY_GC_TIME
  })

  useEffect(() => {
    const queryKey = journalKeys.dayContextForDate(date)
    // Task events carry only the new task, so a task leaving the day is found in the cached
    // list, and any task due before the day may change `overdueCount`.
    const touchesDay = (task: { id: string; dueDate: string | null }): boolean =>
      task.dueDate === date ||
      (task.dueDate !== null && task.dueDate < date) ||
      (queryClient.getQueryData<DayContext>(queryKey)?.tasks.some(({ id }) => id === task.id) ??
        false)

    const unsubscribeTaskUpdated = onTaskUpdated((event) => {
      if (touchesDay(event.task)) {
        void queryClient.invalidateQueries({ queryKey })
      }
    })

    const unsubscribeTaskCreated = onTaskCreated((event) => {
      if (touchesDay(event.task)) {
        void queryClient.invalidateQueries({ queryKey })
      }
    })

    const unsubscribeTaskDeleted = onTaskDeleted(() => {
      void queryClient.invalidateQueries({ queryKey })
    })

    const unsubscribeTaskCompleted = onTaskCompleted((event) => {
      if (touchesDay(event.task)) {
        void queryClient.invalidateQueries({ queryKey })
      }
    })

    return () => {
      unsubscribeTaskUpdated()
      unsubscribeTaskCreated()
      unsubscribeTaskDeleted()
      unsubscribeTaskCompleted()
    }
  }, [date, queryClient])

  const reload = useCallback(async () => {
    await refetch()
  }, [refetch])

  return {
    data: data ?? null,
    tasks: data?.tasks ?? [],
    events: data?.events ?? [],
    overdueCount: data?.overdueCount ?? 0,
    isLoading,
    error: queryError ? extractErrorMessage(queryError) : null,
    reload
  }
}
