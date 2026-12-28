import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { useTaskWorkspaceData, useTaskWorkspaceMutations } from '@/features/tasks/use-task-queries'
import type { TaskSubtasks } from '@/services/tasks-service'

interface TasksContextValue {
  tasks: Task[]
  projects: Project[]
  isLoading: boolean
  error: Error | null
  setTasks: (tasks: Task[] | ((prev: Task[]) => Task[])) => void
  setProjects: (projects: Project[] | ((prev: Project[]) => Project[])) => void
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

export interface TasksProjectsContextValue {
  projects: Project[]
  addProject: (project: Project) => Promise<void>
  updateProject: (projectId: string, updates: Partial<Project>) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
}

interface TasksProviderProps {
  children: ReactNode
  tasks: Task[]
  projects: Project[]
  /**
   * Raw project definitions without per-task count derivations. When supplied,
   * consumers that only resolve project metadata (such as `TaskPrefetchProvider`)
   * do not re-render when a task toggle changes a project's `taskCount`.
   */
  projectDefinitions?: Project[]
  isLoading?: boolean
  error?: Error | null
  getOrderedTasks?: (sectionId: string, tasks: Task[]) => Task[]
}

const TasksContext = createContext<TasksContextValue | null>(null)
const TasksProjectsContext = createContext<TasksProjectsContextValue | null>(null)
const TasksProjectDefinitionsContext = createContext<Project[] | null>(null)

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
 * Project list and project CRUD without subscribing to the `tasks` array.
 * Keeps project-only consumers (such as the sidebar) from re-rendering on
 * task mutations that do not change project metadata or counts.
 */
export const useTaskProjectsOptional = (): TasksProjectsContextValue | null => {
  return useContext(TasksProjectsContext)
}

/**
 * Raw project definitions (id, name, isDefault, isArchived, statuses) without
 * per-task count derivations, so metadata-only consumers do not re-render when
 * a task toggle updates `taskCount`.
 */
export const useTaskProjectDefinitionsOptional = (): Project[] | null => {
  return useContext(TasksProjectDefinitionsContext)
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
  projectDefinitions,
  isLoading = false,
  error = null,
  getOrderedTasks
}: TasksProviderProps): React.JSX.Element => {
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
      setTasks,
      setProjects,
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

  const projectsValue = useMemo<TasksProjectsContextValue>(
    () => ({
      projects,
      addProject,
      updateProject,
      deleteProject
    }),
    [projects, addProject, updateProject, deleteProject]
  )

  const resolvedProjectDefinitions = projectDefinitions ?? projects

  return (
    <TasksProjectDefinitionsContext.Provider value={resolvedProjectDefinitions}>
      <TasksProjectsContext.Provider value={projectsValue}>
        <TasksContext.Provider value={value}>{children}</TasksContext.Provider>
      </TasksProjectsContext.Provider>
    </TasksProjectDefinitionsContext.Provider>
  )
}

export default TasksProvider
