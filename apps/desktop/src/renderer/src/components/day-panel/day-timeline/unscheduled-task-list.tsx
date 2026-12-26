import { memo, useCallback, useRef, type ReactNode } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { cn } from '@/lib/utils'
import { useCalendarDateDroppable } from '@/components/calendar/use-calendar-date-droppable'
import { InlineStatusPopover } from '@/components/tasks/inline-status-popover'
import { InlinePriorityPopover } from '@/components/tasks/inline-priority-popover'
import { SubtaskProgressIndicator } from '@/components/tasks/subtask-progress-indicator'
import { useNativeTaskDrop } from './use-native-task-drop'
import type { TaskListItem } from '@/services/tasks-service'
import type { Priority } from '@/data/task-model'
import type { Status } from '@/data/tasks-data'

const PRIORITY_NUM_TO_KEY: Record<number, Priority> = {
  0: 'none',
  1: 'low',
  2: 'medium',
  3: 'high',
  4: 'urgent'
}

const COMPLETED_COLOR = '#7B9E87'
const VIRTUALIZE_THRESHOLD = 20
const ROW_ESTIMATE_PX = 32
const ROW_WITH_SUBTASKS_ESTIMATE_PX = 48
const VIRTUAL_LIST_MAX_HEIGHT_PX = 360
const VIRTUAL_LIST_INITIAL_RECT = { width: 280, height: VIRTUAL_LIST_MAX_HEIGHT_PX }

export interface TaskRowHandlers {
  /** A status pick: main completes or reopens when it crosses done. */
  onStatusChange: (id: string, statusId: string) => void
  onPriorityChange: (id: string, priority: Priority) => void
  onNavigate: (taskId: string, projectId: string) => void
}

interface TaskRowProps extends TaskRowHandlers {
  task: TaskListItem
  statuses: Status[]
  draggable: boolean
}

const TaskRow = memo(function TaskRow({
  task,
  statuses,
  draggable,
  onStatusChange,
  onPriorityChange,
  onNavigate
}: TaskRowProps): React.JSX.Element {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `day-panel-task:${task.id}`,
    data: { type: 'calendar-task', sourceType: 'calendar', taskId: task.id },
    disabled: !draggable
  })
  const isCompleted = !!task.completedAt
  const priority = PRIORITY_NUM_TO_KEY[task.priority] ?? 'none'
  const statusColor = isCompleted
    ? COMPLETED_COLOR
    : (statuses.find((s) => s.id === task.statusId)?.color ?? '#A0A0A8')

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- dnd-kit attributes/listeners spread above supply the role and keyboard handlers
    <div
      ref={setNodeRef}
      data-testid="day-panel-task"
      data-task-id={task.id}
      {...(draggable ? attributes : {})}
      {...(draggable ? listeners : {})}
      className={cn(
        'flex flex-col gap-0.5 py-[5px] -mx-1.5 px-1.5 rounded-md transition-colors hover:bg-accent/60 cursor-pointer',
        draggable && 'touch-none',
        isDragging && 'opacity-40'
      )}
      onClick={() => onNavigate(task.id, task.projectId)}
    >
      <div className="flex items-center gap-2 w-full">
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- dnd-kit attributes/listeners spread above supply the role and keyboard handlers */}
        <div onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <InlineStatusPopover
            statusId={task.statusId ?? ''}
            statuses={statuses}
            isCompleted={isCompleted}
            onStatusChange={(sid) => onStatusChange(task.id, sid)}
          />
        </div>
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- dnd-kit attributes/listeners spread above supply the role and keyboard handlers */}
        <div onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <InlinePriorityPopover
            priority={priority}
            onPriorityChange={(p) => onPriorityChange(task.id, p)}
          />
        </div>
        <span
          className={cn(
            'text-[13px] font-medium truncate min-w-0 text-start',
            isCompleted
              ? 'text-muted-foreground/60 line-through [text-underline-position:from-font]'
              : 'text-foreground/90'
          )}
        >
          {task.title}
        </span>
      </div>

      {(task.subtaskCount ?? 0) > 0 && (
        <div className="ps-[52px]">
          <SubtaskProgressIndicator
            completed={task.completedSubtaskCount ?? 0}
            total={task.subtaskCount ?? 0}
            accentColor={statusColor}
          />
        </div>
      )}
    </div>
  )
})

function VirtualizedDayTaskRows({
  tasks,
  statusesFor,
  schedulable,
  handlers
}: {
  tasks: TaskListItem[]
  statusesFor: (projectId: string) => Status[]
  schedulable: boolean
  handlers: TaskRowHandlers
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: tasks.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      (tasks[index]?.subtaskCount ?? 0) > 0 ? ROW_WITH_SUBTASKS_ESTIMATE_PX : ROW_ESTIMATE_PX,
    getItemKey: (index) => tasks[index]?.id ?? index,
    overscan: 4,
    initialRect: VIRTUAL_LIST_INITIAL_RECT
  })

  return (
    <div
      ref={scrollRef}
      data-testid="day-panel-task-list-scroll"
      className="max-h-[360px] overflow-y-auto overscroll-contain -ms-1.5 -me-1.5"
    >
      <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const task = tasks[virtualRow.index]
          if (!task) return null
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 start-0 end-0 ps-1.5 pe-1.5 pb-1.5"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <TaskRow
                task={task}
                statuses={statusesFor(task.projectId)}
                draggable={schedulable}
                {...handlers}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

/**
 * The day's tasks below the timeline. With the timeline on, these are the
 * open tasks with no time, the list is a drop target that clears a block's
 * time, and each row drags onto a slot.
 */
export function DayTaskList({
  date,
  title,
  tasks,
  statusesFor,
  schedulable,
  headerAccessory,
  handlers,
  onUnscheduleTask
}: {
  date: string
  title: string
  tasks: TaskListItem[]
  statusesFor: (projectId: string) => Status[]
  schedulable: boolean
  headerAccessory?: ReactNode
  handlers: TaskRowHandlers
  onUnscheduleTask: (taskId: string) => void
}): React.JSX.Element | null {
  const { t } = useT('journal')
  const { setNodeRef, isOver } = useCalendarDateDroppable({
    date,
    timeBehavior: 'clear',
    scope: 'day-panel-unscheduled'
  })
  const nativeRef = useRef<HTMLDivElement | null>(null)
  const { isOver: isNativeOver } = useNativeTaskDrop(nativeRef, { onDrop: onUnscheduleTask })
  const setListRef = useCallback(
    (node: HTMLDivElement | null) => {
      nativeRef.current = node
      setNodeRef(node)
    },
    [setNodeRef]
  )
  if (!schedulable && tasks.length === 0) return null

  return (
    <div
      ref={schedulable ? setListRef : undefined}
      data-testid="day-panel-task-list"
      className={cn(
        'flex flex-col gap-1.5 rounded-md pt-1 transition-colors',
        (isOver || isNativeOver) && 'bg-tint/10 outline-1 outline-dashed outline-tint'
      )}
    >
      <div className="flex items-center justify-between">
        <span className="tracking-[0.06em] uppercase inline-block text-muted-foreground font-semibold text-[11px]">
          {title}
        </span>
        {headerAccessory}
      </div>
      {tasks.length > VIRTUALIZE_THRESHOLD ? (
        <VirtualizedDayTaskRows
          key={date}
          tasks={tasks}
          statusesFor={statusesFor}
          schedulable={schedulable}
          handlers={handlers}
        />
      ) : (
        tasks.map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            statuses={statusesFor(task.projectId)}
            draggable={schedulable}
            {...handlers}
          />
        ))
      )}
      {schedulable && tasks.length === 0 && (
        <p className="py-1 text-[12px] text-muted-foreground">
          {t('dayTimeline.unscheduledEmpty')}
        </p>
      )}
    </div>
  )
}
