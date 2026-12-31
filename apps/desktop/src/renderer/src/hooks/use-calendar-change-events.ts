import { useEffect } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { onCalendarChanged } from '@/services/calendar-service'
import { onSettingsChanged } from '@/services/settings-service'
import { onSyncedRecords } from '@/services/sync-service'
import { onProjectChange, onTaskChange } from '@/services/tasks-service'
import { onNoteDeleted, onNoteUpdated } from '@/services/notes-service'
import { doesTaskEventAffectCalendar } from '@/features/tasks/use-task-queries'
import { calendarRangeKeys } from './use-calendar-range'

/**
 * App-level cache invalidation for calendar views. Mounted ranges refetch on a change;
 * inactive tabs refetch when reopened because the listener outlives each tab.
 */
export function useCalendarChangeEvents(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    let taskInvalidationPending = false

    const invalidateRanges = (): void => {
      invalidateAfterChange(calendarRangeKeys.all())
    }
    const invalidateTasks = (): void => {
      invalidateAfterChange(['journal-day-panel'])
      invalidateRanges()
    }
    const scheduleTaskRangeInvalidation = (): void => {
      if (taskInvalidationPending) return
      taskInvalidationPending = true
      queueMicrotask(() => {
        taskInvalidationPending = false
        invalidateTasks()
      })
    }
    const invalidateAfterChange = (queryKey: QueryKey): void => {
      // Invalidation alone reuses a pending first read, which can cache a pre-change snapshot.
      void queryClient.cancelQueries({ queryKey })
      void queryClient.invalidateQueries({ queryKey })
    }

    const unsubscribeCalendar = onCalendarChanged((event) => {
      // Calendar filters derive the selected feeds from the source list, not the range.
      if (event.entityType === 'calendar_source') {
        invalidateAfterChange(['calendar', 'sources'])
      }
      invalidateAfterChange(calendarRangeKeys.all())
    })

    // Electron's item handlers sent `calendar:changed` for every applied calendar record;
    // main here sends only the pulled page. A page sent before the listener went live
    // names nobody, so the ranges are read again once it is.
    const unsubscribeSynced = onSyncedRecords(
      [
        'calendar_event',
        'calendar_source',
        'calendar_binding',
        'calendar_external_event',
        'project',
        'note',
        'task'
      ],
      (items) => {
        if (items.some((item) => item.type === 'task')) invalidateTasks()
        else invalidateRanges()
      },
      () => {
        // Listener readiness is not a write. Reuse an in-flight first read.
        void queryClient.invalidateQueries({ queryKey: calendarRangeKeys.all() })
        void queryClient.invalidateQueries({ queryKey: ['journal-day-panel'] })
      }
    )

    const unsubscribeProjects = onProjectChange(['updated', 'deleted'], invalidateRanges)
    const unsubscribeDeletedNotes = onNoteDeleted(invalidateRanges)
    const unsubscribeNotes = onNoteUpdated(({ changes }) => {
      if ('tags' in changes) invalidateRanges()
    })

    // Tasks project onto the calendar, a repeating one with its later due dates.
    // Skip calendar invalidation when the changed task has no due/start date before or after.
    const unsubscribeTasks = onTaskChange(
      ['created', 'updated', 'deleted', 'completed', 'moved'],
      (change, id) => {
        if (!doesTaskEventAffectCalendar(queryClient, change, id)) return
        if (id === undefined) {
          invalidateTasks()
          return
        }
        scheduleTaskRangeInvalidation()
      }
    )

    // Calendar settings (e.g. "show notes on calendar") change what the projection
    // returns for a range, so they invalidate the same keys.
    const unsubscribeSettings = onSettingsChanged((event) => {
      if (event.key === 'calendar') invalidateRanges()
    })

    return () => {
      unsubscribeCalendar()
      unsubscribeSynced()
      unsubscribeProjects()
      unsubscribeNotes()
      unsubscribeDeletedNotes()
      unsubscribeTasks()
      unsubscribeSettings()
    }
  }, [queryClient])
}
