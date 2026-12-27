import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import type { TaskSelectionType } from '@/App'
import { useTaskWorkspaceData, useTaskWorkspaceMutations } from '@/features/tasks/use-task-queries'
import { useTaskUiStore } from '@/features/tasks/use-task-ui-store'
import type { TaskSubtasks } from '@/services/tasks-service'

interface TasksContextValue {
  tasks: Task[]
  projects: Project[]
  isLoading: boolean
  error: Error | null
  taskSelectedId: string
  taskSelectedType: TaskSelectionType
  selectedTaskIds: Set<string>
  setTasks: (tasks: Task[] | ((prev: Task[]) => Task[])) => void
  setProjects: (projects: Project[] | ((prev: Project[]) => Project[])) => void
  setSelection: (id: string, type: TaskSelectionType) => void
  setSelectedTaskIds: (ids: Set<string>) => void
  /** Resolves with the stored task id, or null when the create failed. */
  addTask: (task: Task) => Promise<string | null>
  updateTask: (taskId: string, updates: Partial<Task>) => Promise<void>
  /** `'promote'` keeps the direct subtasks, moved up. Resolves false when the write failed. */
  deleteTask: (taskId: string, subtasks?: TaskSubtasks) => Promise<boolean>
  addProject: (project: Project) => Promise<void>
  updateProject: (projectId: string, updates: Partial<Project>) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  getOrderedTasks?: (sectionId: string, tasks: Task[]) => Task[]
}

interface TasksProviderProps {
  children: ReactNode
  tasks: Task[]
  projects: Project[]
  isLoading?: boolean
  error?: Error | null
  getOrderedTasks?: (sectionId: string, tasks: Task[]) => Task[]
}

const TasksContext = createContext<TasksContextValue | null>(null)

export const useTasksContext = (): TasksContextValue => {
  const context = useContext(TasksContext)
  if (!context) {
    throw new Error('useTasksContext must be used within a TasksProvider')
  }
  return context
}

export const useTasksOptional = (): TasksContextValue | null => {
  return useContext(TasksContext)
}

/**
 * Reads the shared vault task workspace from `TasksProvider` without mounting a
 * duplicate `useTaskWorkspaceData` query/subscription. Falls back to the query
 * hook only when rendered outside `TasksProvider` (e.g. isolated tests).
 */
export function useSharedTaskWorkspaceData(): {
  tasks: Task[]
  projects: Project[]
  isLoading: boolean
  error: Error | null
} {
  const context = useContext(TasksContext)
  const fallback = useTaskWorkspaceData({ enabled: context === null })
  if (context) {
    return {
      tasks: context.tasks,
      projects: context.projects,
      isLoading: context.isLoading,
      error: context.error
    }
  }
  return {
    tasks: fallback.tasks,
    projects: fallback.projects,
    isLoading: fallback.isLoading,
    error: fallback.error
  }
}

export const TasksProvider = ({
  children,
  tasks,
  projects,
  isLoading = false,
  error = null,
  getOrderedTasks
}: TasksProviderProps): React.JSX.Element => {
  const uiStore = useTaskUiStore()
  const {
    setTasks,
    setProjects,
    addTask,
    updateTask,
    deleteTask,
    addProject,
    updateProject,
    deleteProject
  } = useTaskWorkspaceMutations()

  const value = useMemo<TasksContextValue>(
    () => ({
      tasks,
      projects,
      isLoading,
      error,
      taskSelectedId: uiStore.taskSelectedId,
      taskSelectedType: uiStore.taskSelectedType,
      selectedTaskIds: uiStore.selectedTaskIds,
      setTasks,
      setProjects,
      setSelection: uiStore.setSelection,
      setSelectedTaskIds: uiStore.setSelectedTaskIds,
      addTask,
      updateTask,
      deleteTask,
      addProject,
      updateProject,
      deleteProject,
      getOrderedTasks
    }),
    [
      tasks,
      projects,
      isLoading,
      error,
      uiStore.taskSelectedId,
      uiStore.taskSelectedType,
      uiStore.selectedTaskIds,
      uiStore.setSelection,
      uiStore.setSelectedTaskIds,
      setTasks,
      setProjects,
      addTask,
      updateTask,
      deleteTask,
      addProject,
      updateProject,
      deleteProject,
      getOrderedTasks
    ]
  )

  return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>
}

export default TasksProvider
