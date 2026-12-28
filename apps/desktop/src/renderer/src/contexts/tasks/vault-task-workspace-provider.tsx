import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import type { DragEndEvent } from '@dnd-kit/core'
import {
  commitProjectReorder,
  resolveProjectReorderTarget
} from '@/components/sidebar/sidebar-drag-types'
import { IncidentReportProvider } from '@/components/diagnostics/incident-report-provider'
import { TabErrorBoundary } from '@/components/tabs'
import { DragProvider, type DragState } from '@/contexts/drag-context'
import { DroppedPriorityProvider } from '@/contexts/dropped-priority-context'
import { TasksProvider } from '@/contexts/tasks'
import { taskViews, type Project } from '@/data/tasks-data'
import { useTaskWorkspaceData, useTaskWorkspaceMutations } from '@/features/tasks/use-task-queries'
import { getSelectedTaskIds, setSelectedTaskIds } from '@/features/tasks/use-task-ui-store'
import { useDragHandlers, useTaskOrder } from '@/hooks'
import { useToday } from '@/hooks/use-today'
import { createLogger } from '@/lib/logger'
import { getTaskWorkspaceCounts } from '@/lib/task-utils'
import { tasksService } from '@/services/tasks-service'

const log = createLogger('VaultTaskWorkspaceProvider')

// Sidebar badge ids, hoisted so the count pass gets a stable input array.
const taskViewIds = taskViews.map((view) => view.id)

const EMPTY_VIEW_COUNTS: Record<string, number> = {}
const EMPTY_PROJECTS: Project[] = []

const TaskWorkspaceViewCountsContext = createContext<Record<string, number>>(EMPTY_VIEW_COUNTS)
const TaskWorkspaceProjectsContext = createContext<Project[]>(EMPTY_PROJECTS)

export function useTaskWorkspaceViewCounts(): Record<string, number> {
  return useContext(TaskWorkspaceViewCountsContext)
}

export function useTaskWorkspaceProjectsWithCounts(): Project[] {
  return useContext(TaskWorkspaceProjectsContext)
}

interface VaultTaskWorkspaceProviderProps {
  children: ReactNode
}

/**
 * Owns vault-level task data, counts, and DnD orchestration while keeping the
 * workspace chrome passed as `children` insulated from task selection and
 * mutation re-renders.
 */
export function VaultTaskWorkspaceProvider({
  children
}: VaultTaskWorkspaceProviderProps): React.JSX.Element {
  const {
    tasks,
    projects,
    isLoading: tasksLoading,
    error: tasksError
  } = useTaskWorkspaceData({ enabled: true })
  const {
    setProjects,
    updateTask: handleUpdateTask,
    deleteTask: handleDeleteTask
  } = useTaskWorkspaceMutations()

  // Calculate view counts and project task counts in a single pass over the
  // tasks. Both recompute on every task mutation, so re-filtering the whole list
  // once per view and once per project is the wrong shape at this level.
  const todayKey = useToday()
  const { viewCounts: rawViewCounts, projectTaskCounts } = useMemo(
    () => getTaskWorkspaceCounts(tasks, projects, taskViewIds, new Date(`${todayKey}T00:00:00`)),
    [tasks, projects, todayKey]
  )

  // Keep object identity stable when a task mutation does not change any badge count.
  const viewCountsKey = taskViewIds.map((id) => `${id}:${rawViewCounts[id] ?? 0}`).join('|')
  const viewCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {}
    for (const id of taskViewIds) {
      counts[id] = rawViewCounts[id] ?? 0
    }
    return counts
    // oxlint-disable-next-line react/exhaustive-deps -- keyed on the exact primitive count snapshot so unchanged counts keep object identity
  }, [viewCountsKey])

  // Keep array identity stable when project definitions and per-project counts are unchanged.
  const projectCountsKey = projects
    .map((project) => `${project.id}:${projectTaskCounts[project.id] ?? 0}`)
    .join('|')
  const projectsWithCounts = useMemo(
    () =>
      projects.map((project) => ({
        ...project,
        taskCount: projectTaskCounts[project.id] ?? 0
      })),
    // oxlint-disable-next-line react/exhaustive-deps -- projects identity and per-project counts fully determine the mapped list
    [projects, projectCountsKey]
  )

  const taskOrder = useTaskOrder({ persist: true })

  const { handleDragEnd: taskDragEnd, droppedPriorities } = useDragHandlers({
    tasks,
    projects,
    onUpdateTask: (...args) => void handleUpdateTask(...args),
    onDeleteTask: (...args) => void handleDeleteTask(...args),
    onReorder: taskOrder.applyOrderUpdates,
    getOrder: taskOrder.getOrder
  })

  // Combined drag-drop handler (task operations + project reordering).
  // Reads/clears selection imperatively via the store so selection changes do not
  // re-render the workspace provider or churn DragProvider props.
  const handleDragEnd = useCallback(
    (event: DragEndEvent, dragState: DragState) => {
      const { active, over } = event
      if (!over) return

      const activeData = active.data.current

      // Handle project reordering in sidebar (not handled by useDragHandlers).
      // Keyed on the explicit drag type: the old `type === undefined` test also
      // matched every other untyped sortable in the shared DndContext.
      const projectReorder = resolveProjectReorderTarget({
        activeType: activeData?.type,
        activeId: String(active.id),
        overId: String(over.id),
        projectIds: projects.map((p) => p.id)
      })
      if (projectReorder) {
        void commitProjectReorder({
          projects,
          target: projectReorder,
          setProjects,
          persist: tasksService.reorderProjects
        })
        return
      }

      // Delegate all task operations to useDragHandlers
      taskDragEnd(event, dragState)

      // Clear selection after task drag
      if (dragState.isDragging) {
        setSelectedTaskIds(new Set<string>())
      }
    },
    [projects, setProjects, taskDragEnd]
  )

  return (
    <DragProvider tasks={tasks} getSelectedIds={getSelectedTaskIds} onDragEnd={handleDragEnd}>
      <DroppedPriorityProvider value={droppedPriorities}>
        <IncidentReportProvider>
          <TabErrorBoundary
            onError={(error, errorInfo) => log.error('Critical error:', error, errorInfo)}
          >
            <TasksProvider
              tasks={tasks}
              projects={projectsWithCounts}
              projectDefinitions={projects}
              isLoading={tasksLoading}
              error={tasksError}
              getOrderedTasks={taskOrder.getOrderedTasks}
            >
              <TaskWorkspaceViewCountsContext.Provider value={viewCounts}>
                <TaskWorkspaceProjectsContext.Provider value={projectsWithCounts}>
                  {children}
                </TaskWorkspaceProjectsContext.Provider>
              </TaskWorkspaceViewCountsContext.Provider>
            </TasksProvider>
          </TabErrorBoundary>
        </IncidentReportProvider>
      </DroppedPriorityProvider>
    </DragProvider>
  )
}
