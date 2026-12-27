import { useState, useEffect, useCallback, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useCalendarRange } from '@/hooks/use-calendar-range'
import { useToday } from '@/hooks/use-today'
import { tasksService, onTaskChange, type TaskListItem } from '@/services/tasks-service'
import { doesTaskEventAffectCalendar } from '@/features/tasks/use-task-queries'
import { useTasksContext } from '@/contexts/tasks'
import { useTabActions } from '@/contexts/tabs'
import type { Priority } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { ChevronDown } from '@/lib/icons'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { localDayRange } from '@/lib/local-day-range'
import { formatDateWithCache } from '@/lib/time-format'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { useFeatureFlags } from '@/hooks/use-feature-flags'
import { useT } from '@memry/i18n/renderer'
import { DayTimeline } from '@/components/day-panel/day-timeline/day-timeline'
import { DayTaskList } from '@/components/day-panel/day-timeline/unscheduled-task-list'
import { DEFAULT_BLOCK_MINUTES } from '@/components/day-panel/day-timeline/timeline-layout'
import { droppedDuration } from '@/components/calendar/drop-time'

const log = createLogger('JournalDayPanel')

const PRIORITY_REVERSE_MAP: Record<Priority, 0 | 1 | 2 | 3 | 4> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4
}

/**
 * Runs one task write and tells the user when it did not land. A command answers a refusal
 * as `{ success: false }` and rejects on a storage failure; the row already shows the change,
 * so either outcome gets a toast.
 */
async function taskWrite(
  write: () => Promise<{ success: boolean; error?: string }>,
  fallback: string,
  context: { action: string; id: string }
): Promise<void> {
  try {
    const result = await write()
    if (result.success) return
    log.error('Task write refused', context, result.error)
    toast.error(extractErrorMessage(result.error, fallback))
  } catch (err) {
    log.error('Task write failed', context, err)
    toast.error(extractErrorMessage(err, fallback))
  }
}

interface JournalDayPanelProps {
  date: string
  className?: string
  onHoverColor?: (color: string | null) => void
}

export function JournalDayPanel({ date, className, onHoverColor }: JournalDayPanelProps) {
  const { t, i18n } = useT('journal')
  const { t: tErrors } = useT('errors')
  const { isEnabled } = useFeatureFlags()
  const [isCollapsed, setIsCollapsed] = useState(false)
  const { projects, tasks: workspaceTasks } = useTasksContext()
  const { openTab } = useTabActions()
  const queryClient = useQueryClient()
  const { settings } = useGeneralSettings()
  const clockFormat = settings.clockFormat
  const scheduleRange = useMemo(() => localDayRange(date), [date])
  const scheduleQuery = useCalendarRange(scheduleRange)

  const projectMap = useMemo(() => {
    const map = new Map<string, Project>()
    for (const p of projects) map.set(p.id, p)
    return map
  }, [projects])

  const today = useToday()

  const isToday = date === today

  useEffect(() => {
    onHoverColor?.(null)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- hover colour resets whenever the schedule items change
  }, [scheduleQuery.items, onHoverColor])

  const { data: tasks = [] } = useQuery({
    queryKey: ['journal-day-panel', 'tasks', date],
    queryFn: async (): Promise<TaskListItem[]> => {
      try {
        const result = await tasksService.list({
          dueAfter: date,
          dueBefore: date,
          includeCompleted: true,
          sortBy: 'priority',
          sortOrder: 'desc'
        })
        return result.tasks
      } catch (err) {
        log.error('Failed to fetch tasks for date', date, err)
        return []
      }
    },
    enabled: isEnabled('tasks')
  })

  const { data: overdueCount = 0 } = useQuery({
    queryKey: ['journal-day-panel', 'overdue-count'],
    queryFn: async (): Promise<number> => {
      try {
        const stats = await tasksService.getStats()
        return stats.overdue
      } catch (err) {
        log.error('Failed to fetch overdue count', err)
        return 0
      }
    },
    enabled: isToday && isEnabled('tasks')
  })

  useEffect(() => {
    const refresh = (change?: Parameters<Parameters<typeof onTaskChange>[1]>[0], id?: string) => {
      if (!doesTaskEventAffectCalendar(queryClient, change, id)) return
      void queryClient.invalidateQueries({ queryKey: ['journal-day-panel', 'tasks', date] })
      if (isToday) {
        void queryClient.invalidateQueries({ queryKey: ['journal-day-panel', 'overdue-count'] })
      }
    }
    return onTaskChange(['created', 'updated', 'deleted', 'completed'], refresh)
  }, [date, isToday, queryClient])

  const handleToggleComplete = useCallback(
    (id: string, isCompleted: boolean) =>
      isCompleted
        ? taskWrite(() => tasksService.uncomplete(id), tErrors('task.uncompleteFailed'), {
            action: 'uncomplete',
            id
          })
        : taskWrite(() => tasksService.complete({ id }), tErrors('task.completeFailed'), {
            action: 'complete',
            id
          }),
    [tErrors]
  )

  const handleStatusChange = useCallback(
    (id: string, statusId: string) =>
      taskWrite(() => tasksService.update({ id, statusId }), tErrors('task.updateFailed'), {
        action: 'status',
        id
      }),
    [tErrors]
  )

  const handlePriorityChange = useCallback(
    (id: string, priority: Priority) =>
      taskWrite(
        () => tasksService.update({ id, priority: PRIORITY_REVERSE_MAP[priority] }),
        tErrors('task.updateFailed'),
        { action: 'priority', id }
      ),
    [tErrors]
  )

  const handleNavigateToOverdue = useCallback(() => {
    openTab({
      type: 'tasks',
      title: t('section.tasks'),
      icon: 'list-checks',
      path: '/tasks',
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
  }, [openTab, t])

  const handleNavigateToTask = useCallback(
    (taskId: string, projectId: string) => {
      openTab({
        type: 'tasks',
        title: t('section.tasks'),
        icon: 'list-checks',
        path: '/tasks',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          openTaskId: taskId,
          selectedProjectId: projectId
        }
      })
    },
    [openTab, t]
  )

  const handleOpenTimelineTask = useCallback(
    (taskId: string) => {
      const projectId = workspaceTasks.find((task) => task.id === taskId)?.projectId ?? ''
      handleNavigateToTask(taskId, projectId)
    },
    [workspaceTasks, handleNavigateToTask]
  )

  const handleCompleteTimelineTask = useCallback(
    (taskId: string) => void handleToggleComplete(taskId, false),
    [handleToggleComplete]
  )

  const handleResizeTask = useCallback(
    (id: string, durationMinutes: number) =>
      taskWrite(() => tasksService.update({ id, durationMinutes }), tErrors('task.updateFailed'), {
        action: 'resize',
        id
      }),
    [tErrors]
  )

  const handleScheduleTask = useCallback(
    (id: string, dueTime: string | null) =>
      taskWrite(
        async () => {
          const task = await tasksService.get(id)
          if (!task) {
            log.warn('Dropped task not found', id)
            return { success: true }
          }
          const durationMinutes = droppedDuration(task.dueTime, dueTime, DEFAULT_BLOCK_MINUTES)
          return tasksService.update({
            id,
            dueDate: date,
            dueTime,
            ...(durationMinutes ? { durationMinutes } : {})
          })
        },
        tErrors('task.updateFailed'),
        { action: 'schedule', id }
      ),
    [date, tErrors]
  )

  const showTimeline = isEnabled('calendar')
  const showTasks = isEnabled('tasks')
  const listedTasks = showTimeline
    ? tasks.filter((task) => !task.dueTime && !task.completedAt)
    : tasks
  const statusesFor = useCallback(
    (projectId: string) => projectMap.get(projectId)?.statuses ?? [],
    [projectMap]
  )
  const taskRowHandlers = useMemo(
    () => ({
      onStatusChange: (id: string, statusId: string) => void handleStatusChange(id, statusId),
      onPriorityChange: (id: string, priority: Priority) => void handlePriorityChange(id, priority),
      onNavigate: handleNavigateToTask
    }),
    [handleStatusChange, handlePriorityChange, handleNavigateToTask]
  )
  const handleUnscheduleTask = useCallback(
    (id: string) => void handleScheduleTask(id, null),
    [handleScheduleTask]
  )

  if (!showTimeline && !(showTasks && tasks.length > 0)) return null

  return (
    <div className={cn('[font-synthesis:none] flex flex-col gap-2.5 antialiased', className)}>
      <button
        type="button"
        className="flex items-center justify-between w-full"
        onClick={() => setIsCollapsed((v) => !v)}
      >
        <span className="tracking-[0.06em] uppercase inline-block text-muted-foreground font-semibold shrink-0 text-[11px]">
          {isToday ? t('date.relative.today') : formatShortDate(date, i18n.language)}
        </span>
        <ChevronDown
          className={cn(
            'size-4 text-foreground/70 shrink-0 transition-transform duration-200 motion-reduce:transition-none',
            !isCollapsed && 'rotate-180'
          )}
        />
      </button>

      {!isCollapsed && (
        <>
          {showTimeline && (
            <DayTimeline
              date={date}
              items={scheduleQuery.items}
              includeTasks={showTasks}
              clockFormat={clockFormat}
              onCompleteTask={handleCompleteTimelineTask}
              onOpenTask={handleOpenTimelineTask}
              onResizeTask={(...args) => void handleResizeTask(...args)}
              onScheduleTask={(...args) => void handleScheduleTask(...args)}
              onHoverColor={onHoverColor}
            />
          )}

          {showTasks && (
            <DayTaskList
              date={date}
              title={showTimeline ? t('dayTimeline.unscheduled') : t('section.tasks')}
              tasks={listedTasks}
              statusesFor={statusesFor}
              schedulable={showTimeline}
              headerAccessory={
                overdueCount > 0 &&
                isToday && (
                  <button
                    type="button"
                    onClick={handleNavigateToOverdue}
                    className="flex items-center gap-1 rounded-full bg-destructive/10 px-1.5 py-0.5 transition-colors hover:bg-destructive/15 cursor-pointer"
                  >
                    <span className="size-1 shrink-0 rounded-full bg-destructive" />
                    <span className="text-[10px] font-medium text-destructive">
                      {t('count.overdue', { count: overdueCount })}
                    </span>
                  </button>
                )
              }
              handlers={taskRowHandlers}
              onUnscheduleTask={handleUnscheduleTask}
            />
          )}
        </>
      )}
    </div>
  )
}

const SHORT_DATE_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const SHORT_DATE_KEY = 'day=numeric&month=short'

function formatShortDate(iso: string, locale: string): string {
  const d = new Date(iso + 'T00:00:00')
  return formatDateWithCache(d, locale, SHORT_DATE_OPTIONS, SHORT_DATE_KEY)
}
