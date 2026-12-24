import { useDndMonitor } from '@dnd-kit/core'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import {
  isTaskOccurrence,
  occurrencePatchFromDrop,
  occurrencePatchFromGrid,
  previousOccurrenceSchedule,
  type OccurrenceSchedulePatch
} from './task-occurrence-schedule'
import { useUndoTracker } from '@/hooks/use-undo'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { tasksService } from '@/services/tasks-service'
import type { CalendarProjectionItem } from '@/services/calendar-service'

const log = createLogger('TaskOccurrenceSchedule')

/**
 * Writes a drag or resize of a future task occurrence to the series task. The
 * occurrence's `sourceId` is the series task id, and the patch carries no
 * `dueDate`, so the series keeps its own date and only its time and duration move.
 */
function useScheduleOccurrence(): (
  item: CalendarProjectionItem,
  patch: OccurrenceSchedulePatch
) => Promise<boolean> {
  const queryClient = useQueryClient()
  const { registerUndo } = useUndoTracker()
  const { t } = useT('calendar')

  const write = useCallback(
    async (taskId: string, patch: OccurrenceSchedulePatch): Promise<boolean> => {
      const fallback = t('taskOccurrence.errors.couldNotSchedule')
      try {
        const result = await tasksService.update({ id: taskId, ...patch })
        if (!result.success) {
          toast.error(result.error ?? fallback)
          return false
        }
        await queryClient.invalidateQueries({ queryKey: ['calendar', 'range'] })
        return true
      } catch (err) {
        const message = extractErrorMessage(err, fallback)
        log.error('Failed to reschedule task occurrence', { taskId, error: message })
        toast.error(message)
        return false
      }
    },
    [queryClient, t]
  )

  const scheduleOccurrence = useCallback(
    async (item: CalendarProjectionItem, patch: OccurrenceSchedulePatch): Promise<boolean> => {
      const previous = previousOccurrenceSchedule(item)
      const landed = await write(item.sourceId, patch)
      if (landed) {
        registerUndo(t('taskOccurrence.undo'), () => void write(item.sourceId, previous))
      }
      return landed
    },
    [write, registerUndo, t]
  )

  return scheduleOccurrence
}

type MoveEvent = (
  item: CalendarProjectionItem,
  startAt: string,
  endAt: string
) => void | Promise<void>

/**
 * Routes the calendar's drags of future task occurrences to the series task and
 * leaves every other item to `onMoveEvent`:
 * - a move or resize on the time grid comes back as the returned handler;
 * - a chip dropped on a date cell is resolved here. Its drag data is a
 *   `calendar-task-occurrence`, not one of drag-context's task types, so the real
 *   task reschedule (which would move the series' date) never sees it.
 * Requires a surrounding DndContext.
 */
export function useTaskOccurrenceMoves(onMoveEvent: MoveEvent): MoveEvent {
  const scheduleOccurrence = useScheduleOccurrence()

  useDndMonitor({
    onDragEnd: (event) => {
      const data = event.active.data.current
      if (data?.type !== 'calendar-task-occurrence') return
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- dnd-kit active.data.current is any; occurrence chips register a CalendarProjectionItem
      const item = data.calendarItem as CalendarProjectionItem
      const overData = event.over?.data.current
      if (!isTaskOccurrence(item) || overData?.type !== 'date') return
      const patch = occurrencePatchFromDrop(item, overData, event)
      if (patch) void scheduleOccurrence(item, patch)
    }
  })

  return useCallback(
    async (item, startAt, endAt) => {
      if (!isTaskOccurrence(item)) return onMoveEvent(item, startAt, endAt)
      await scheduleOccurrence(item, occurrencePatchFromGrid(item, startAt, endAt))
    },
    [onMoveEvent, scheduleOccurrence]
  )
}
