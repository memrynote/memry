import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import { Download, Plus } from '@/lib/icons'

import { cn } from '@/lib/utils'
import { StatusIcon } from '@/components/tasks/status-icon'
import { PriorityBars, PriorityStar } from '@/components/tasks/task-icons'
import { useSubtaskTree } from '@/components/tasks/subtask-tree/subtask-tree-context'
import { TaskContextMenuPopover } from '@/components/tasks/subtask-tree/task-row-menu'
import { useDragContext } from '@/contexts/drag-context'
import { priorityConfig, type Priority, type Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { buildSubtasksMap } from '@/lib/subtask-utils'
import { SortableKanbanCard } from './kanban-card'
import { KanbanEmptyColumn } from './kanban-empty-column'
import type { KanbanColumnDef } from './kanban-columns'
import { useT } from '@memry/i18n/renderer'

interface KanbanColumnProps {
  column: KanbanColumnDef
  tasks: Task[]
  allTasks: Task[]
  subtasksByParent?: ReadonlyMap<string, Task[]>
  projects: Project[]
  focusedTaskId?: string | null
  selectedTaskId?: string | null
  isSelectionMode?: boolean
  selectedIds?: Set<string>
  onTaskClick?: (taskId: string) => void
  onToggleComplete?: (taskId: string) => void
  onToggleSelect?: (taskId: string) => void
  onQuickAdd?: (title: string, columnId: string) => void
  showProjectBadge?: boolean
}

const MAX_VISIBLE_DONE = 5
const VIRTUALIZE_THRESHOLD = 20
const CARD_ESTIMATE_PX = 84
const VIRTUAL_COLUMN_INITIAL_RECT = { width: 256, height: 600 }

const DropPlaceholder = (): React.JSX.Element => {
  const { t: tPhaseF } = useT('tasks')
  return (
    <div className="flex flex-col items-center justify-center rounded-md py-8 px-4 gap-1.5 bg-primary/[0.03] border-[1.5px] border-dashed border-primary/40">
      <Download size={20} className="text-primary/50" />
      <span className="text-[12px] text-primary/60 leading-4">
        {tPhaseF('phaseF.componentsTasksKanbanKanbanColumn.dropHere')}
      </span>
      <span className="text-[11px] text-center text-primary/35 leading-3.5">
        {tPhaseF('phaseF.componentsTasksKanbanKanbanColumn.releaseToMoveTaskToThisColumn')}
      </span>
    </div>
  )
}

const KanbanGhostCard = ({ title }: { title: string }): React.JSX.Element => (
  <div
    className="opacity-40 rounded-md py-2 px-2.5 bg-primary/[0.03] border-[1.5px] border-dashed border-primary/30 pointer-events-none"
    aria-hidden="true"
  >
    <span className="text-[12px] text-muted-foreground leading-4 line-clamp-2">{title}</span>
  </div>
)

interface VirtualizedKanbanCardListProps {
  columnId: string
  visibleTasks: Task[]
  taskIds: string[]
  allTasks: Task[]
  subtasksByParent?: ReadonlyMap<string, Task[]>
  projectMap: ReadonlyMap<string, Project>
  isDoneColumn: boolean
  selectedTaskId?: string | null
  selectedIds?: Set<string>
  focusedTaskId?: string | null
  isSelectionMode: boolean
  showProjectBadge?: boolean
  activeDragIndex: number
  crossColumnOverIndex: number
  draggedGhostTitle: string
  isOver: boolean
  isCrossColumnTarget: boolean
  onTaskClick?: (taskId: string) => void
  onToggleComplete?: (taskId: string) => void
  onToggleSelect?: (taskId: string) => void
  onOpenContextMenu?: (
    task: Task,
    point: { x: number; y: number },
    opener: HTMLElement | null
  ) => void
}

const VirtualizedKanbanCardList = ({
  columnId,
  visibleTasks,
  taskIds,
  allTasks,
  subtasksByParent,
  projectMap,
  isDoneColumn,
  selectedTaskId,
  selectedIds,
  focusedTaskId,
  isSelectionMode,
  showProjectBadge,
  activeDragIndex,
  crossColumnOverIndex,
  draggedGhostTitle,
  isOver,
  isCrossColumnTarget,
  onTaskClick,
  onToggleComplete,
  onToggleSelect,
  onOpenContextMenu
}: VirtualizedKanbanCardListProps): React.JSX.Element => {
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const pinnedIndices = useMemo(() => {
    const indices: number[] = []
    if (activeDragIndex !== -1) indices.push(activeDragIndex)
    if (crossColumnOverIndex !== -1 && crossColumnOverIndex !== activeDragIndex) {
      indices.push(crossColumnOverIndex)
    }
    return indices
  }, [activeDragIndex, crossColumnOverIndex])

  const rangeExtractor = useCallback(
    (range: Range): number[] => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set(base)
      for (const idx of pinnedIndices) {
        if (idx >= 0 && idx < visibleTasks.length) merged.add(idx)
      }
      return [...merged].toSorted((a, b) => a - b)
    },
    [pinnedIndices, visibleTasks.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: visibleTasks.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CARD_ESTIMATE_PX,
    getItemKey: (index) => visibleTasks[index]?.id ?? index,
    overscan: 5,
    initialRect: VIRTUAL_COLUMN_INITIAL_RECT,
    rangeExtractor
  })

  const focusedIndex = useMemo(
    () => (focusedTaskId ? visibleTasks.findIndex((t) => t.id === focusedTaskId) : -1),
    [focusedTaskId, visibleTasks]
  )

  useEffect(() => {
    if (focusedIndex !== -1) {
      // `scrollRef` never leaves this component; the lint rule mistakes the
      // virtualizer's `getScrollElement` closure for passing a ref to a parent.
      // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-ref-to-parent
      virtualizer.scrollToIndex(focusedIndex, { align: 'auto' })
    }
  }, [focusedIndex, virtualizer])

  return (
    <div
      ref={scrollRef}
      data-testid={`kanban-column-scroll-${columnId}`}
      className="flex-1 min-h-[40px] overflow-y-auto overscroll-contain"
    >
      <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const task = visibleTasks[virtualRow.index]
          if (!task) return null
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 start-0 end-0 pb-1.5"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              {virtualRow.index === crossColumnOverIndex && (
                <div className="mb-1.5">
                  <KanbanGhostCard title={draggedGhostTitle} />
                </div>
              )}
              <SortableKanbanCard
                task={task}
                columnId={columnId}
                sectionTaskIds={taskIds}
                project={projectMap.get(task.projectId)}
                allTasks={allTasks}
                subtasksByParent={subtasksByParent}
                isDone={isDoneColumn || task.completedAt !== null}
                isSelected={selectedTaskId === task.id || selectedIds?.has(task.id)}
                isFocused={focusedTaskId === task.id}
                isSelectionMode={isSelectionMode}
                showProjectBadge={showProjectBadge}
                onClick={() => onTaskClick?.(task.id)}
                onToggleComplete={() => onToggleComplete?.(task.id)}
                onToggleSelect={() => onToggleSelect?.(task.id)}
                onOpenContextMenu={onOpenContextMenu}
              />
            </div>
          )
        })}
      </div>
      {isOver && !isCrossColumnTarget && (
        <div className="pt-1">
          <DropPlaceholder />
        </div>
      )}
    </div>
  )
}

export const KanbanColumn = ({
  column,
  tasks,
  allTasks,
  subtasksByParent,
  projects,
  focusedTaskId,
  selectedTaskId,
  isSelectionMode = false,
  selectedIds,
  onTaskClick,
  onToggleComplete,
  onToggleSelect,
  onQuickAdd,
  showProjectBadge
}: KanbanColumnProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('tasks')
  const [showAllDone, setShowAllDone] = useState(false)
  const [isAddingTask, setIsAddingTask] = useState(false)
  const [newTaskTitle, setNewTaskTitle] = useState('')
  const [contextMenu, setContextMenu] = useState<{
    task: Task
    x: number
    y: number
    opener: HTMLElement | null
    seq: number
  } | null>(null)
  const contextMenuSeqRef = useRef(0)

  const tree = useSubtaskTree()
  const { dragState } = useDragContext()

  const isDoneColumn = column.statusType === 'done'
  const isDragging = dragState.isDragging
  const hiddenCount =
    isDoneColumn && !showAllDone ? Math.max(0, tasks.length - MAX_VISIBLE_DONE) : 0
  const visibleTasks = isDoneColumn && !showAllDone ? tasks.slice(0, MAX_VISIBLE_DONE) : tasks
  const taskIds = useMemo(() => visibleTasks.map((t) => t.id), [visibleTasks])

  const effectiveSubtasksByParent = useMemo(() => {
    if (subtasksByParent) return subtasksByParent
    if (!allTasks.some((t) => Array.isArray(t.subtaskIds) && t.subtaskIds.length > 0)) {
      return undefined
    }
    return buildSubtasksMap(allTasks)
  }, [subtasksByParent, allTasks])

  const handleOpenContextMenu = useCallback(
    (task: Task, point: { x: number; y: number }, opener: HTMLElement | null) => {
      contextMenuSeqRef.current += 1
      setContextMenu({ task, x: point.x, y: point.y, opener, seq: contextMenuSeqRef.current })
    },
    []
  )
  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null)
  }, [])
  const onOpenContextMenu = tree ? handleOpenContextMenu : undefined

  const activeDragIndex = useMemo(() => {
    if (!dragState.isDragging || !dragState.activeId) return -1
    return visibleTasks.findIndex((t) => t.id === dragState.activeId)
  }, [dragState.isDragging, dragState.activeId, visibleTasks])

  const { setNodeRef, isOver } = useDroppable({
    id: `column-${column.id}`,
    data: {
      type: 'column',
      columnId: column.id,
      sectionId: column.id,
      sectionTaskIds: taskIds,
      column: { title: column.title },
      project: column.project
    }
  })

  const crossColumnOverIndex = useMemo(() => {
    if (!dragState.isDragging || !dragState.overId) return -1
    if (dragState.sourceContainerId === column.id) return -1
    return visibleTasks.findIndex((t) => t.id === dragState.overId)
  }, [dragState.isDragging, dragState.overId, dragState.sourceContainerId, column.id, visibleTasks])

  const isCrossColumnTarget = crossColumnOverIndex !== -1
  const shouldHighlight = isOver || isCrossColumnTarget

  const projectMap = useMemo(() => {
    const map = new Map<string, Project>()
    projects.forEach((p) => map.set(p.id, p))
    return map
  }, [projects])

  const handleAddSubmit = (): void => {
    const title = newTaskTitle.trim()
    if (title && onQuickAdd) {
      onQuickAdd(title, column.id)
    }
    setNewTaskTitle('')
    setIsAddingTask(false)
  }

  const handleAddKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleAddSubmit()
    } else if (e.key === 'Escape') {
      setNewTaskTitle('')
      setIsAddingTask(false)
    }
  }

  return (
    <section
      className="flex flex-col w-[272px] shrink-0 gap-1.5 max-h-full min-h-0"
      aria-label={tPhaseF('kanban.columnRegion', { title: column.title, count: tasks.length })}
    >
      {/* Column header — outside the bordered card area */}
      <div className="flex items-center gap-2.5 py-1.5 px-2">
        {column.id.startsWith('priority-') ? (
          column.id === 'priority-urgent' ? (
            <PriorityStar color={priorityConfig.urgent.color!} />
          ) : (
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- priority columns are built with id `priority-<Priority>`, so the suffix is a Priority
            <PriorityBars priority={column.id.replace('priority-', '') as Priority} />
          )
        ) : column.statusType === 'custom' ? (
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: column.color || 'var(--muted-foreground)' }}
          />
        ) : (
          <StatusIcon type={column.statusType} color={column.color ?? 'var(--muted-foreground)'} />
        )}
        <span
          className={cn(
            'text-[13px] font-medium truncate',
            shouldHighlight ? 'text-foreground/90' : 'text-foreground/60'
          )}
        >
          {column.title}
        </span>
        <span className="text-[13px]/4 font-medium text-text-tertiary tabular-nums">
          {tasks.length}
        </span>
        <div className="flex-1" />
        {!isDoneColumn && onQuickAdd && !isDragging && (
          <button
            type="button"
            onClick={() => setIsAddingTask(true)}
            className="p-0.5 rounded text-text-tertiary hover:text-foreground hover:bg-accent/50 transition-colors"
            aria-label={`Add task to ${column.title}`}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Card list — bordered container for tasks only */}
      <div
        ref={setNodeRef}
        className={cn(
          'flex flex-col min-h-0 rounded-md border p-2 gap-1.5 transition-all duration-150',
          shouldHighlight
            ? 'bg-primary/[0.03] border-[1.5px] border-primary/20'
            : 'bg-sidebar border-border'
        )}
      >
        <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
          {visibleTasks.length > VIRTUALIZE_THRESHOLD ? (
            <VirtualizedKanbanCardList
              columnId={column.id}
              visibleTasks={visibleTasks}
              taskIds={taskIds}
              allTasks={allTasks}
              subtasksByParent={effectiveSubtasksByParent}
              projectMap={projectMap}
              isDoneColumn={isDoneColumn}
              selectedTaskId={selectedTaskId}
              selectedIds={selectedIds}
              focusedTaskId={focusedTaskId}
              isSelectionMode={isSelectionMode}
              showProjectBadge={showProjectBadge}
              activeDragIndex={activeDragIndex}
              crossColumnOverIndex={crossColumnOverIndex}
              draggedGhostTitle={dragState.draggedTasks[0]?.title ?? ''}
              isOver={isOver}
              isCrossColumnTarget={isCrossColumnTarget}
              onTaskClick={onTaskClick}
              onToggleComplete={onToggleComplete}
              onToggleSelect={onToggleSelect}
              onOpenContextMenu={onOpenContextMenu}
            />
          ) : (
            <div className="flex flex-col gap-1.5 min-h-[40px] overflow-y-auto overscroll-contain">
              {visibleTasks.length === 0 && !isAddingTask && !isOver && (
                <KanbanEmptyColumn
                  variant={isDoneColumn ? 'done' : 'default'}
                  isDropTarget={false}
                />
              )}

              {visibleTasks.length === 0 && !isAddingTask && isOver && <DropPlaceholder />}

              {visibleTasks.map((task, index) => (
                <React.Fragment key={task.id}>
                  {index === crossColumnOverIndex && (
                    <KanbanGhostCard title={dragState.draggedTasks[0]?.title ?? ''} />
                  )}
                  <SortableKanbanCard
                    task={task}
                    columnId={column.id}
                    sectionTaskIds={taskIds}
                    project={projectMap.get(task.projectId)}
                    allTasks={allTasks}
                    subtasksByParent={effectiveSubtasksByParent}
                    isDone={isDoneColumn || task.completedAt !== null}
                    isSelected={selectedTaskId === task.id || selectedIds?.has(task.id)}
                    isFocused={focusedTaskId === task.id}
                    isSelectionMode={isSelectionMode}
                    showProjectBadge={showProjectBadge}
                    onClick={() => onTaskClick?.(task.id)}
                    onToggleComplete={() => onToggleComplete?.(task.id)}
                    onToggleSelect={() => onToggleSelect?.(task.id)}
                    onOpenContextMenu={onOpenContextMenu}
                  />
                </React.Fragment>
              ))}

              {visibleTasks.length > 0 && isOver && !isCrossColumnTarget && <DropPlaceholder />}
            </div>
          )}
        </SortableContext>

        {contextMenu && (
          <TaskContextMenuPopover
            key={`${contextMenu.task.id}-${contextMenu.seq}`}
            task={contextMenu.task}
            x={contextMenu.x}
            y={contextMenu.y}
            canDraft={false}
            returnFocusTo={contextMenu.opener}
            onClose={handleCloseContextMenu}
          />
        )}

        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setShowAllDone(true)}
            className="mt-1 py-1.5 text-[11px] text-text-tertiary hover:text-foreground transition-colors text-center"
          >
            {hiddenCount} {tPhaseF('phaseF.componentsTasksKanbanKanbanColumn.moreCompleted')}
          </button>
        )}

        {showAllDone && isDoneColumn && tasks.length > MAX_VISIBLE_DONE && (
          <button
            type="button"
            onClick={() => setShowAllDone(false)}
            className="mt-0.5 py-1 text-[11px] text-text-tertiary hover:text-foreground transition-colors text-center"
          >
            {tPhaseF('phaseF.componentsTasksKanbanKanbanColumn.showFewer')}
          </button>
        )}

        {isAddingTask && (
          <div className="mt-0.5">
            <input
              type="text"
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              onKeyDown={handleAddKeyDown}
              onBlur={handleAddSubmit}
              placeholder={tPhaseF('phaseF.componentsTasksKanbanKanbanColumn.taskTitle')}
              aria-label={tPhaseF('phaseF.componentsTasksKanbanKanbanColumn.taskTitle')}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate focus on mount for a dialog, popover, or inline editor
              autoFocus
              className="w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-text-tertiary outline-none"
            />
          </div>
        )}
      </div>
    </section>
  )
}
