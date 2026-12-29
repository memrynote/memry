import React, { forwardRef } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { TFunction } from 'i18next'
import { useT } from '@memry/i18n/renderer'
import { CornerDownRight, Link2 } from '@/lib/icons'

import { cn } from '@/lib/utils'
import { useDragContext } from '@/contexts/drag-context'
import { RepeatIndicator } from '@/components/tasks/repeat-indicator'
import { SubtaskProgressIndicator } from '@/components/tasks/subtask-progress-indicator'
import { priorityConfig, type Priority, type Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { formatDueDate } from '@/lib/task-utils'
import { getSubtasks } from '@/lib/subtask-utils'
import { TaskRowMenu } from '@/components/tasks/subtask-tree/task-row-menu'

interface KanbanCardProps {
  task: Task
  project?: Project
  allTasks: Task[]
  subtasksByParent?: ReadonlyMap<string, Task[]>
  columnId?: string
  sectionTaskIds?: string[]
  isSelected?: boolean
  isFocused?: boolean
  isDone?: boolean
  isSelectionMode?: boolean
  showProjectBadge?: boolean
  onClick?: () => void
  onToggleComplete?: () => void
  onToggleSelect?: () => void
  /** When provided, the column owns a single hoisted context menu instead of wrapping every card. */
  onOpenContextMenu?: (
    task: Task,
    point: { x: number; y: number },
    opener: HTMLElement | null
  ) => void
}

interface KanbanCardContentProps extends KanbanCardProps {
  isDragging?: boolean
  style?: React.CSSProperties
  // oxlint-disable-next-line typescript/no-explicit-any
  attributes?: any
  // oxlint-disable-next-line typescript/no-explicit-any
  listeners?: any
  setNodeRef?: (node: HTMLElement | null) => void
}

export const KanbanCardContent = forwardRef<HTMLDivElement, KanbanCardContentProps>(
  (
    {
      task,
      project,
      allTasks,
      subtasksByParent,
      isSelected = false,
      isFocused = false,
      isDone = false,
      isDragging = false,
      isSelectionMode = false,
      showProjectBadge = true,
      onClick,
      onToggleComplete,
      onToggleSelect,
      onOpenContextMenu,
      style,
      attributes,
      listeners,
      setNodeRef
    },
    ref
  ) => {
    const { t } = useT('inbox')
    const { dragState } = useDragContext()
    const isJustDropped = dragState.lastDroppedId === task.id

    const subtasks = getSubtasks(task.id, allTasks, subtasksByParent)
    const completedSubtasks = subtasks.filter((s) => s.completedAt !== null)
    const hasSubtasks = subtasks.length > 0
    // The next step, so a card says what is left without being opened.
    const nextSubtask = isDone ? undefined : subtasks.find((s) => s.completedAt === null)
    const hasLinkedNotes = task.linkedNoteIds.length > 0

    const dueDateInfo = task.dueDate ? formatDueDate(task.dueDate, task.dueTime) : null
    const isOverdue = dueDateInfo?.status === 'overdue'

    const handleClick = (e: React.MouseEvent): void => {
      if (isSelectionMode && onToggleSelect) {
        e.stopPropagation()
        onToggleSelect()
        return
      }
      onClick?.()
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
      if (onOpenContextMenu && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
        e.preventDefault()
        e.stopPropagation()
        const rect = e.currentTarget.getBoundingClientRect()
        const isRtl = getComputedStyle(e.currentTarget).direction === 'rtl'
        onOpenContextMenu(
          task,
          { x: isRtl ? rect.right - 8 : rect.left + 8, y: rect.top + 8 },
          e.currentTarget
        )
        return
      }
      if (typeof listeners?.onKeyDown === 'function') {
        listeners.onKeyDown(e)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        onClick?.()
      } else if (e.key === ' ') {
        e.preventDefault()
        if (isSelectionMode && onToggleSelect) {
          onToggleSelect()
        } else {
          onToggleComplete?.()
        }
      }
    }

    const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
      if (!onOpenContextMenu) return
      e.preventDefault()
      e.stopPropagation()
      onOpenContextMenu(task, { x: e.clientX, y: e.clientY }, e.currentTarget)
    }

    return (
      <div
        ref={(node) => {
          if (typeof ref === 'function') ref(node)
          else if (ref) ref.current = node
          setNodeRef?.(node)
        }}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
        role="button"
        tabIndex={0}
        // oxlint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-selected conveys selection state of the card
        aria-selected={isSelected}
        aria-label={task.title}
        onClick={handleClick}
        onContextMenu={onOpenContextMenu ? handleContextMenu : undefined}
        style={style}
        className={cn(
          'group flex cursor-grab rounded-md overflow-clip transition-all duration-150',
          isDragging && 'border-[1.5px] border-dashed border-primary/30 bg-primary/[0.03]',
          !isDragging && 'border border-solid',
          !isDragging &&
            !isDone &&
            'bg-card border-border hover:bg-accent/30 hover:shadow-[var(--shadow-card)]',
          !isDragging && isDone && 'bg-muted/40 border-border/50',
          isSelected &&
            !isDragging &&
            'ring-1 ring-inset ring-primary/50 border-primary bg-primary/5',
          isFocused &&
            !isDragging &&
            !isSelected &&
            'ring-1 ring-inset ring-primary/40 border-primary/40',
          'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground',
          isJustDropped && 'animate-drop-flash'
        )}
        {...attributes}
        {...listeners}
        onKeyDown={handleKeyDown}
      >
        {/* Content area */}
        <div className={cn('flex flex-1 flex-col gap-1 p-3 min-w-0', isDragging && 'invisible')}>
          {/* Title row */}
          <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
            <span
              className={cn(
                'min-w-0 grow basis-36 text-[13px] font-medium line-clamp-2',
                isDone ? 'text-muted-foreground line-through' : 'text-foreground/90'
              )}
            >
              {task.title}
            </span>
            <div className="flex shrink-0 items-center gap-2 pt-0.5 empty:hidden">
              {hasSubtasks && (
                <SubtaskProgressIndicator
                  completed={completedSubtasks.length}
                  total={subtasks.length}
                />
              )}

              {/* Linked notes */}
              {hasLinkedNotes && (
                <span className="inline-flex items-center gap-0.5 text-muted-foreground text-[11px]">
                  <Link2 className="w-3 h-3" />
                  {task.linkedNoteIds.length}
                </span>
              )}
            </div>
          </div>

          {nextSubtask && (
            <div
              className="flex min-w-0 items-center gap-1 ps-1 text-[11px] text-text-secondary"
              data-testid="kanban-next-subtask"
            >
              <CornerDownRight className="size-3 shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="truncate">{nextSubtask.title}</span>
            </div>
          )}

          {/* Metadata row */}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
            {/* Priority badge (skip for 'none' and done tasks) */}
            {task.priority !== 'none' && !isDone && <PriorityPill priority={task.priority} />}

            {/* Overdue badge */}
            {isOverdue && !isDone && (
              <span className="inline-flex items-center rounded-sm px-[7px] py-0.5 text-[11px] font-medium bg-task-due-overdue/[0.08] text-task-due-overdue">
                {dueDateInfo?.label}
              </span>
            )}

            {/* Due date */}
            {dueDateInfo && !isOverdue && !isDone && (
              <span className="text-muted-foreground text-[11px]">{dueDateInfo.label}</span>
            )}

            {/* Repeat indicator */}
            {task.isRepeating && task.repeatConfig && (
              <RepeatIndicator config={task.repeatConfig} size="sm" />
            )}

            {/* Project badge */}
            {project && showProjectBadge && (
              <span className="inline-flex items-center gap-1 text-muted-foreground text-[11px]">
                <span
                  className="w-[6px] h-[6px] rounded-full shrink-0"
                  style={{ backgroundColor: project.color }}
                />
                <span className="truncate max-w-32">{project.name}</span>
              </span>
            )}

            {/* Completion time for done cards */}
            {isDone && task.completedAt && (
              <span className="ms-auto text-muted-foreground text-[11px]">
                {formatCompletionTime(task.completedAt, t)}
              </span>
            )}
          </div>
        </div>
      </div>
    )
  }
)

KanbanCardContent.displayName = 'KanbanCardContent'

const PriorityPill = ({ priority }: { priority: Priority }): React.JSX.Element | null => {
  const config = priorityConfig[priority]
  if (!config.color || !config.label) return null

  return (
    <span
      className="inline-flex items-center rounded-sm px-[7px] py-0.5 text-[11px] font-medium"
      style={{ backgroundColor: config.bgColor ?? undefined, color: config.color }}
    >
      {config.label}
    </span>
  )
}

const formatCompletionTime = (date: Date, t: TFunction<'inbox'>): string => {
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  if (diffMins < 1) return t('insights.now')
  if (diffMins < 60) return t('insights.timeAgoMinutes', { count: diffMins })
  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return t('insights.timeAgoHours', { count: diffHours })
  const diffDays = Math.floor(diffHours / 24)
  return t('insights.timeAgoDays', { count: diffDays })
}

export const SortableKanbanCard = (props: KanbanCardProps): React.JSX.Element => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.task.id,
    data: {
      type: 'task',
      task: props.task,
      sourceType: 'kanban',
      columnId: props.columnId,
      sectionId: props.columnId,
      sectionTaskIds: props.sectionTaskIds
    }
  })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition
  }

  const card = (
    <KanbanCardContent
      {...props}
      isDragging={isDragging}
      style={style}
      attributes={attributes}
      listeners={listeners}
      setNodeRef={setNodeRef}
    />
  )

  if (props.onOpenContextMenu) return card

  return (
    <TaskRowMenu task={props.task} canDraft={false}>
      {card}
    </TaskRowMenu>
  )
}

export default SortableKanbanCard
