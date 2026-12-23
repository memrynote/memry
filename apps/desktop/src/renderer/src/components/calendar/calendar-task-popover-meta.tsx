import { Repeat } from '@/lib/icons'
import { formatTaskDue } from '@/lib/format-task-due'
import { TagChip, type Tag } from '@/components/note/tags-row'
import { PriorityIcon } from '@/components/tasks/task-icons'
import { StatusIcon } from '@/components/tasks/status-icon'
import { priorityConfig, type Priority } from '@/data/task-model'
import type { Status } from '@/data/tasks-data'
import { TaskDescriptionPreview } from '@/components/tasks/task-description-preview'
import { CalendarTaskDuePill, PILL_CLASS } from './calendar-task-due-pill'
import { parseLocalDate } from './date-utils'

export interface CalendarTaskPopoverMetaTask {
  dueDate: string | null
  dueTime: string | null
  endAt?: string | null
  isAllDay?: boolean
  priority: 0 | 1 | 2 | 3 | 4
  statusId?: string | null
}

export interface CalendarTaskPopoverMetaProps {
  task: CalendarTaskPopoverMetaTask
  statuses?: Status[]
  tags: Tag[]
  repeatSummary: string | null
  description: string | null
  now?: Date
  isCompleted: boolean
  onTagClick?: (tag: Tag) => void
  /** Set when the popover opened on a future occurrence of a repeating task (`YYYY-MM-DD`). */
  occurrenceDate?: string | null
  /** Null on an occurrence, whose date comes from the series. */
  onDateChange: ((date: Date | null) => void) | null
  onTimeChange: (time: string | null) => void
}

const MAX_VISIBLE_TAGS = 3
const PRIORITY_BY_NUMBER: readonly Priority[] = ['none', 'low', 'medium', 'high', 'urgent']

const NO_STATUSES: Status[] = []

/**
 * The task's properties as quiet pills under the title: when, how often,
 * status, priority, tags. Indented to the title so the checkbox stays alone in
 * its lane.
 */
export function CalendarTaskPopoverMeta({
  task,
  statuses = NO_STATUSES,
  tags,
  repeatSummary,
  description,
  now,
  isCompleted,
  onTagClick,
  occurrenceDate,
  onDateChange,
  onTimeChange
}: CalendarTaskPopoverMetaProps): React.JSX.Element | null {
  const dueDate = occurrenceDate ?? task.dueDate
  if (!dueDate) return null

  const due = formatTaskDue({
    dueDate,
    dueTime: task.dueTime,
    endAt: task.endAt,
    completedAt: isCompleted ? '1' : null,
    now
  })
  const visibleTags = tags.slice(0, MAX_VISIBLE_TAGS)
  const overflowCount = Math.max(0, tags.length - MAX_VISIBLE_TAGS)
  const priorityKey = PRIORITY_BY_NUMBER[task.priority] ?? 'none'
  const priorityCfg = priorityConfig[priorityKey]
  const status = statuses.find((candidate) => candidate.id === task.statusId)
  const statusType = isCompleted ? 'done' : (status?.type ?? 'todo')

  return (
    <div className="flex flex-col gap-2.5 pb-3.5 ps-[42px] pe-3.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <CalendarTaskDuePill
          label={due.label}
          isOverdue={due.isOverdue}
          date={parseLocalDate(dueDate.slice(0, 10))}
          time={task.dueTime}
          onDateChange={onDateChange}
          onTimeChange={onTimeChange}
        />

        {repeatSummary && (
          <span data-testid="recurrence-row" className={PILL_CLASS}>
            <Repeat className="text-muted-foreground" />
            <span>{repeatSummary}</span>
          </span>
        )}

        {status && (
          <span data-testid="status-row" className={PILL_CLASS}>
            {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- decorative colored span with an accessible name; <img> needs a src and would change the rendering */}
            <span role="img" aria-label={`Status: ${status.name}`} className="inline-flex">
              <StatusIcon type={statusType} color={status.color || '#6B7280'} size="sm" />
            </span>
            <span>{status.name}</span>
          </span>
        )}

        {task.priority > 0 && (
          <span data-testid="priority-row" className={PILL_CLASS}>
            <PriorityIcon priority={priorityKey} />
            <span>{priorityCfg.label ?? priorityKey}</span>
          </span>
        )}

        {visibleTags.map((tag) => (
          <TagChip
            key={tag.id}
            tag={tag}
            onClick={onTagClick ? () => onTagClick(tag) : undefined}
          />
        ))}
        {overflowCount > 0 && (
          <span className="px-1 text-[11px] font-medium text-muted-foreground">
            +{overflowCount}
          </span>
        )}
      </div>

      {description && (
        <TaskDescriptionPreview
          data-testid="description"
          markdown={description}
          className="line-clamp-3 text-muted-foreground"
        />
      )}
    </div>
  )
}
