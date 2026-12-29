import { useRef, useState } from 'react'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useReducedMotionConfig } from 'motion/react'
import { useT } from '@memry/i18n/renderer'
import { cn } from '@/lib/utils'
import { ChevronRight, GripVertical, Plus } from '@/lib/icons'
import type { SubtaskProgress } from '@/lib/subtask-utils'
import type { Task } from '@/data/task-model'
import type { Status } from '@/data/tasks-data'
import { StatusIcon } from './status-icon'
import { DRAWER_ADD_ROW, DRAWER_ROW, DrawerSection, DrawerSectionHeading } from './drawer-section'

interface TaskSubissuesSectionProps {
  subtasks: Task[]
  statuses: Status[]
  onToggleComplete?: (taskId: string) => void
  /** Absent: the list is read-only and an empty list says so in words. */
  onAddSubtask?: (title: string) => void
  /** Each subtask's own direct-subtask progress, shown on rows that have some. */
  progressById?: ReadonlyMap<string, SubtaskProgress>
  /**
   * Opens a subtask in the drawer, so the drawer drills down one level at a
   * time. Present: the status icon completes and the title opens. Absent: the
   * whole row completes, as before.
   */
  onOpenSubtask?: (taskId: string) => void
  onReorder?: (ids: string[]) => void
  onDraggingChange?: (dragging: boolean) => void
}

function SortableSubissue({
  sub,
  children
}: {
  sub: Task
  children: React.ReactNode
}): React.JSX.Element {
  const { t } = useT('tasks')
  const reducedMotion = useReducedMotionConfig()
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: sub.id, transition: reducedMotion ? null : undefined })
  const label = t('phaseF.componentsTasksStatusEditor.dragToReorder')
  return (
    <div
      ref={setNodeRef}
      data-testid="drawer-subtask-row"
      className={cn(DRAWER_ROW, 'group pe-1', isDragging && 'relative z-10 bg-surface-active')}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {children}
      <button
        ref={setActivatorNodeRef}
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`${label}: ${sub.title}`}
        title={label}
        className={cn(
          'flex size-6 shrink-0 touch-none cursor-grab items-center justify-center rounded text-text-tertiary hover:text-text-primary active:cursor-grabbing',
          !isDragging && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
        )}
      >
        <GripVertical className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}

/**
 * The drawer's sub-issue list. Progress sits in the heading (count + bar);
 * adding happens in place on the last row, and Enter keeps the input open so
 * several sub-issues can be typed in a row.
 */
export const TaskSubissuesSection = ({
  subtasks,
  statuses,
  onToggleComplete,
  onAddSubtask,
  progressById,
  onOpenSubtask,
  onReorder,
  onDraggingChange
}: TaskSubissuesSectionProps): React.JSX.Element => {
  const { t } = useT('tasks')
  const [isAdding, setIsAdding] = useState(false)
  const [title, setTitle] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const sortable = onReorder && onOpenSubtask && subtasks.length > 1
  const ids = subtasks.map((sub) => sub.id)
  const handleDragEnd = ({ active, over }: DragEndEvent): void => {
    onDraggingChange?.(false)
    if (!over || active.id === over.id) return
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from !== -1 && to !== -1) onReorder?.(arrayMove(ids, from, to))
  }

  const completed = subtasks.filter((s) => s.completedAt !== null).length
  const doneStatus = statuses.find((s) => s.type === 'done')

  const stopAdding = (): void => {
    setIsAdding(false)
    setTitle('')
  }

  return (
    <DrawerSection>
      <DrawerSectionHeading
        count={subtasks.length > 0 ? `${completed}/${subtasks.length}` : undefined}
        trailing={
          subtasks.length > 0 && (
            <div className="h-[3px] w-12 overflow-hidden rounded-full bg-border" aria-hidden="true">
              <div
                className="h-full rounded-full bg-task-complete transition-[width] duration-300"
                style={{ width: `${(completed / subtasks.length) * 100}%` }}
              />
            </div>
          )
        }
      >
        {t('drawer.subIssues')}
      </DrawerSectionHeading>

      <DndContext
        sensors={sensors}
        collisionDetection={(args) =>
          args.pointerCoordinates ? pointerWithin(args) : closestCenter(args)
        }
        modifiers={[restrictToVerticalAxis]}
        onDragStart={() => onDraggingChange?.(true)}
        onDragCancel={() => onDraggingChange?.(false)}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {subtasks.map((sub) => {
            const isDone = sub.completedAt !== null
            const status = statuses.find((s) => s.id === sub.statusId)
            const type = isDone ? 'done' : (status?.type ?? 'todo')
            const color = isDone
              ? (doneStatus?.color ?? status?.color ?? 'var(--text-tertiary)')
              : (status?.color ?? 'var(--text-tertiary)')

            const titleNode = (
              <span
                className={cn(
                  'min-w-0 truncate',
                  isDone
                    ? 'text-text-tertiary line-through decoration-1 [text-underline-position:from-font]'
                    : 'text-text-primary'
                )}
              >
                {sub.title}
              </span>
            )

            if (!onOpenSubtask) {
              return (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => onToggleComplete?.(sub.id)}
                  className={DRAWER_ROW}
                >
                  <StatusIcon type={type} color={color} className="size-3.5" />
                  {titleNode}
                </button>
              )
            }

            const progress = progressById?.get(sub.id)
            const contents = (
              <>
                <button
                  type="button"
                  onClick={() => onToggleComplete?.(sub.id)}
                  className="flex shrink-0 rounded-full"
                  aria-label={t('subtaskTree.toggleComplete', { title: sub.title })}
                >
                  <StatusIcon type={type} color={color} className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onOpenSubtask(sub.id)}
                  className="flex min-w-0 grow items-center gap-2 text-start"
                >
                  {titleNode}
                  {progress && progress.total > 0 && (
                    <span className="ms-auto flex shrink-0 items-center gap-1 text-[11px] text-text-tertiary tabular-nums">
                      {progress.completed}/{progress.total}
                      <ChevronRight className="size-3 rtl:rotate-180" aria-hidden="true" />
                    </span>
                  )}
                </button>
              </>
            )
            return sortable ? (
              <SortableSubissue key={sub.id} sub={sub}>
                {contents}
              </SortableSubissue>
            ) : (
              <div key={sub.id} className={cn(DRAWER_ROW, 'pe-1')} data-testid="drawer-subtask-row">
                {contents}
              </div>
            )
          })}
        </SortableContext>
      </DndContext>

      {onAddSubtask &&
        (isAdding ? (
          <div className={cn(DRAWER_ROW, 'bg-surface-active/60')}>
            <StatusIcon type="todo" color="var(--text-tertiary)" className="size-3.5" />
            <input
              ref={inputRef}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && title.trim()) {
                  onAddSubtask(title.trim())
                  setTitle('')
                }
                if (e.key === 'Escape') {
                  // Keep the drawer's document-level Escape (close drawer)
                  // from firing on the same press.
                  e.stopPropagation()
                  stopAdding()
                }
              }}
              onBlur={() => {
                if (!title.trim()) stopAdding()
              }}
              placeholder={t('drawer.subIssuePlaceholder')}
              aria-label={t('drawer.subIssuePlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setIsAdding(true)
              requestAnimationFrame(() => inputRef.current?.focus())
            }}
            className={DRAWER_ADD_ROW}
          >
            <Plus className="size-3.5 shrink-0" aria-hidden="true" />
            {t('drawer.addSubIssue')}
          </button>
        ))}

      {!onAddSubtask && subtasks.length === 0 && (
        <span className="px-2 text-[12px] leading-7 text-text-tertiary">
          {t('drawer.noSubIssues')}
        </span>
      )}
    </DrawerSection>
  )
}
