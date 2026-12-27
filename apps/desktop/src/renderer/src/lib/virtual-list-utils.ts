import type { Task } from '@/data/task-model'
import type { Project, Status, SortField, SortDirection } from '@/data/tasks-data'
import { groupTasksByStatus, type TaskGroupByStatus } from '@/lib/task-utils'
import { buildSubtasksMap, getTopLevelTasks, getSubtasks, hasSubtasks } from '@/lib/subtask-utils'
import { groupTasksForSort } from '@/lib/task-grouping'
import type { TaskNoteIndex } from '@/lib/task-note-index'

// ============================================================================
// VIRTUAL ITEM TYPES
// ============================================================================

export type VirtualItemType = 'status-header' | 'group-header' | 'task' | 'parent-task'

interface VirtualItemBase {
  id: string
  type: VirtualItemType
}

export interface StatusHeaderItem extends VirtualItemBase {
  type: 'status-header'
  status: Status
  count: number
  sectionId?: string
  sectionTaskIds?: string[]
  columnId?: string
}

export interface GroupHeaderItem extends VirtualItemBase {
  type: 'group-header'
  groupKey: string
  label: string
  count: number
  sortField: SortField
  color?: string
  variant?: 'overdue' | 'default'
  isCollapsed?: boolean
  sectionId?: string
  sectionTaskIds?: string[]
  columnId?: string
}

export interface TaskItem extends VirtualItemBase {
  type: 'task'
  task: Task
  project: Project
  sectionId: string
  sectionTaskIds?: string[]
  columnId?: string
}

export interface ParentTaskItem extends VirtualItemBase {
  type: 'parent-task'
  task: Task
  project: Project
  subtasks: Task[]
  sectionId: string
  sectionTaskIds?: string[]
  columnId?: string
}

export type VirtualItem = StatusHeaderItem | GroupHeaderItem | TaskItem | ParentTaskItem

// ============================================================================
// HEIGHT CONSTANTS
// ============================================================================

export const ITEM_HEIGHTS = {
  'status-header': 48,
  'group-header': 33,
  task: 31,
  'parent-task-collapsed': 31,
  'subtask-row': 28
} as const

export const estimateItemHeight = (
  item: VirtualItem,
  expandedIds: Set<string>,
  _allTasks?: Task[]
): number => {
  switch (item.type) {
    case 'status-header':
      return ITEM_HEIGHTS['status-header']

    case 'group-header':
      return ITEM_HEIGHTS['group-header']

    case 'task':
      return ITEM_HEIGHTS.task

    case 'parent-task': {
      if (!expandedIds.has(item.task.id)) {
        return ITEM_HEIGHTS['parent-task-collapsed']
      }
      return (
        ITEM_HEIGHTS['parent-task-collapsed'] + item.subtasks.length * ITEM_HEIGHTS['subtask-row']
      )
    }

    default:
      return 50
  }
}

// ============================================================================
// FLATTENING UTILITIES - FLAT LIST (All Tasks / Today Views)
// ============================================================================

/**
 * The tasks that start a row. A tree list starts rows at the top level and
 * nests the rest; a date view (F2) makes every task it lists a row.
 */
const rowTasks = (tasks: Task[], everyTaskIsARow: boolean): Task[] =>
  everyTaskIsARow ? tasks : getTopLevelTasks(tasks)

/**
 * A date view's subtasks that are rows themselves are left out of `allTasks`,
 * so a row there is a parent only while it still nests something.
 */
const isParentRow = (task: Task, subtasks: Task[], everyTaskIsARow: boolean): boolean =>
  everyTaskIsARow ? subtasks.length > 0 : hasSubtasks(task)

export const flattenTasksFlat = (
  tasks: Task[],
  projects: Project[],
  allTasks: Task[],
  getOrderedTasks?: (sectionId: string, tasks: Task[]) => Task[],
  everyTaskIsARow = false,
  subtasksByParent?: ReadonlyMap<string, Task[]>
): VirtualItem[] => {
  const items: VirtualItem[] = []
  const raw = rowTasks(tasks, everyTaskIsARow)
  const topLevelTasks = getOrderedTasks ? getOrderedTasks('flat', raw) : raw
  const projectMap = new Map(projects.map((p) => [p.id, p]))
  const subtasksMap = subtasksByParent ?? buildSubtasksMap(allTasks)

  topLevelTasks.forEach((task) => {
    const project = projectMap.get(task.projectId)
    if (!project) return

    const subtasks = getSubtasks(task.id, allTasks, subtasksMap)
    if (isParentRow(task, subtasks, everyTaskIsARow)) {
      items.push({
        id: `parent-task-${task.id}`,
        type: 'parent-task',
        task,
        project,
        subtasks,
        sectionId: 'flat'
      })
    } else {
      items.push({
        id: `task-${task.id}`,
        type: 'task',
        task,
        project,
        sectionId: 'flat'
      })
    }
  })

  return items
}

// ============================================================================
// FLATTENING UTILITIES - BY STATUS (Project View)
// ============================================================================

export const flattenTasksByStatus = (
  tasks: Task[],
  project: Project,
  _expandedIds: Set<string>,
  allTasks: Task[],
  preserveOrder: boolean = false,
  getOrderedTasks?: (sectionId: string, tasks: Task[]) => Task[],
  subtasksByParent?: ReadonlyMap<string, Task[]>
): VirtualItem[] => {
  const items: VirtualItem[] = []
  const topLevelTasks = getTopLevelTasks(tasks)
  const groupedTasks = groupTasksByStatus(topLevelTasks, project.statuses, preserveOrder)
  const subtasksMap = subtasksByParent ?? buildSubtasksMap(allTasks)

  groupedTasks.forEach((group: TaskGroupByStatus) => {
    const orderedGroupTasks = getOrderedTasks
      ? getOrderedTasks(group.status.id, group.tasks)
      : group.tasks

    items.push({
      id: `status-header-${group.status.id}`,
      type: 'status-header',
      status: group.status,
      count: orderedGroupTasks.length
    })

    orderedGroupTasks.forEach((task) => {
      const taskHasSubtasks = hasSubtasks(task)

      if (taskHasSubtasks) {
        const subtasks = getSubtasks(task.id, allTasks, subtasksMap)
        items.push({
          id: `parent-task-${task.id}`,
          type: 'parent-task',
          task,
          project,
          subtasks,
          sectionId: group.status.id
        })
      } else {
        items.push({
          id: `task-${task.id}`,
          type: 'task',
          task,
          project,
          sectionId: group.status.id
        })
      }
    })
  })

  return items
}

// ============================================================================
// FLATTENING UTILITIES - GROUPED BY SORT FIELD (All Tasks with grouping)
// ============================================================================

export const flattenTasksGrouped = (
  tasks: Task[],
  projects: Project[],
  allTasks: Task[],
  sortField: SortField,
  sortDirection: SortDirection,
  collapsedGroups?: Set<string>,
  getOrderedTasks?: (sectionId: string, tasks: Task[]) => Task[],
  /** Only the `folder` and `note` grouping modes read this. */
  noteIndex?: TaskNoteIndex,
  everyTaskIsARow = false,
  subtasksByParent?: ReadonlyMap<string, Task[]>
): VirtualItem[] => {
  const rows = rowTasks(tasks, everyTaskIsARow)
  const groups = groupTasksForSort(rows, sortField, sortDirection, projects, noteIndex)

  if (groups.length === 0) {
    return flattenTasksFlat(
      tasks,
      projects,
      allTasks,
      getOrderedTasks,
      everyTaskIsARow,
      subtasksByParent
    )
  }

  const items: VirtualItem[] = []
  const projectMap = new Map(projects.map((p) => [p.id, p]))
  const subtasksMap = subtasksByParent ?? buildSubtasksMap(allTasks)

  groups.forEach((group) => {
    const isCollapsed = collapsedGroups?.has(group.key) ?? false

    items.push({
      id: `group-header-${group.key}`,
      type: 'group-header',
      groupKey: group.key,
      label: group.label,
      count: group.tasks.length,
      sortField,
      color: group.color,
      variant: group.variant,
      isCollapsed
    })

    if (isCollapsed) return

    const raw = rowTasks(group.tasks, everyTaskIsARow)
    const topLevelTasks = getOrderedTasks ? getOrderedTasks(group.key, raw) : raw

    topLevelTasks.forEach((task) => {
      const project = projectMap.get(task.projectId)
      if (!project) return

      const subtasks = getSubtasks(task.id, allTasks, subtasksMap)
      if (isParentRow(task, subtasks, everyTaskIsARow)) {
        items.push({
          id: `parent-task-${task.id}`,
          type: 'parent-task',
          task,
          project,
          subtasks,
          sectionId: group.key
        })
      } else {
        items.push({
          id: `task-${task.id}`,
          type: 'task',
          task,
          project,
          sectionId: group.key
        })
      }
    })
  })

  return items
}

// ============================================================================
// HELPER UTILITIES
// ============================================================================

export const getTaskIdsFromVirtualItems = (items: VirtualItem[]): string[] => {
  return items
    .filter(
      (item): item is TaskItem | ParentTaskItem =>
        item.type === 'task' || item.type === 'parent-task'
    )
    .map((item) => item.task.id)
}
