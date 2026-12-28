import React from 'react'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DndCore from '@dnd-kit/core'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import {
  VaultTaskWorkspaceProvider,
  useTaskWorkspaceProjectsWithCounts,
  useTaskWorkspaceViewCounts
} from './vault-task-workspace-provider'
import {
  useTaskProjectDefinitionsOptional,
  useTaskProjectsOptional,
  useTasksContext
} from '@/contexts/tasks'
import { getSelectedTaskIds, setSelectedTaskIds } from '@/features/tasks/use-task-ui-store'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import type { DragState } from '@/contexts/drag-context'

const harness = vi.hoisted(() => ({
  tasks: [] as Task[],
  projects: [] as Project[],
  taskDragEnd: vi.fn(),
  mutations: {
    setTasks: vi.fn(),
    setProjects: vi.fn(),
    addTask: vi.fn(),
    updateTask: vi.fn(),
    deleteTask: vi.fn(),
    addProject: vi.fn(),
    updateProject: vi.fn(),
    deleteProject: vi.fn()
  },
  lastDndProps: null as null | {
    onDragStart?: (event: DragStartEvent) => void
    onDragEnd?: (event: DragEndEvent) => void
  },
  lastDragStartState: null as null | DragState
}))

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof DndCore>()
  return {
    ...actual,
    DndContext: ({
      children,
      onDragStart,
      onDragEnd
    }: {
      children: React.ReactNode
      onDragStart?: (event: DragStartEvent) => void
      onDragEnd?: (event: DragEndEvent) => void
    }) => {
      harness.lastDndProps = { onDragStart, onDragEnd }
      return <>{children}</>
    }
  }
})

vi.mock('@/features/tasks/use-task-queries', () => ({
  useTaskWorkspaceData: () => ({
    tasks: harness.tasks,
    projects: harness.projects,
    isLoading: false,
    error: null
  }),
  useTaskWorkspaceMutations: () => harness.mutations
}))

vi.mock('@/hooks', () => ({
  useTaskOrder: () => ({
    applyOrderUpdates: vi.fn(),
    getOrder: vi.fn(),
    getOrderedTasks: vi.fn((_sectionId: string, list: Task[]) => list)
  }),
  useDragHandlers: () => ({
    handleDragEnd: harness.taskDragEnd,
    droppedPriorities: new Map()
  })
}))

vi.mock('@/hooks/use-today', () => ({
  useToday: () => '2026-04-15'
}))

vi.mock('@/components/diagnostics/incident-report-provider', () => ({
  IncidentReportProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

vi.mock('@/components/tabs', () => ({
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

const makeTask = (overrides: Partial<Task> & { id: string }): Task => ({
  title: overrides.id,
  description: '',
  projectId: 'project-1',
  statusId: 'todo',
  priority: 'none',
  dueDate: null,
  dueTime: null,
  startDate: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  tags: [],
  linkedNoteIds: [],
  sourceNoteId: null,
  parentId: null,
  subtaskIds: [],
  createdAt: new Date(1),
  completedAt: null,
  archivedAt: null,
  ...overrides
})

const makeProjects = (): Project[] => [
  {
    id: 'project-1',
    name: 'Inbox',
    description: '',
    icon: 'inbox',
    color: '#6366f1',
    statuses: [
      { id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
      { id: 'done', name: 'Done', color: '#22c55e', type: 'done', order: 1 }
    ],
    isDefault: true,
    isArchived: false,
    createdAt: new Date(1),
    taskCount: 0
  }
]

describe('VaultTaskWorkspaceProvider isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    harness.lastDndProps = null
    harness.lastDragStartState = null
    harness.projects = makeProjects()
    harness.tasks = [
      makeTask({ id: 'task-1', title: 'One' }),
      makeTask({ id: 'task-2', title: 'Two' })
    ]
    setSelectedTaskIds(new Set())
  })

  it('keeps workspace children insulated on selection and count-preserving task edits, and passes live selection to DnD', () => {
    const onAppContentRender = vi.fn()
    const onAppSidebarRender = vi.fn()
    const onProjectsOnlyRender = vi.fn()
    const onProjectDefsRender = vi.fn()
    const onTasksConsumerRender = vi.fn()

    const AppContentProbe = React.memo(function AppContentProbe() {
      onAppContentRender()
      return <div data-testid="app-content-probe" />
    })

    const AppSidebarProbe = React.memo(function AppSidebarProbe() {
      const viewCounts = useTaskWorkspaceViewCounts()
      const projectsCtx = useTaskProjectsOptional()
      onAppSidebarRender()
      return (
        <aside
          data-testid="app-sidebar-probe"
          data-all={viewCounts.all}
          data-project-count={projectsCtx?.projects[0]?.taskCount ?? -1}
        />
      )
    })

    const ProjectsOnlyProbe = React.memo(function ProjectsOnlyProbe() {
      const projects = useTaskWorkspaceProjectsWithCounts()
      onProjectsOnlyRender()
      return <div data-testid="projects-only-probe" data-count={projects[0]?.taskCount ?? -1} />
    })

    const ProjectDefsProbe = React.memo(function ProjectDefsProbe() {
      const defs = useTaskProjectDefinitionsOptional()
      onProjectDefsRender()
      return <div data-testid="project-defs-probe" data-len={defs?.length ?? 0} />
    })

    const TasksConsumerProbe = React.memo(function TasksConsumerProbe() {
      const { tasks } = useTasksContext()
      onTasksConsumerRender()
      return <div data-testid="tasks-consumer-probe" data-first-title={tasks[0]?.title ?? ''} />
    })

    const stableChildren = (
      <>
        <AppSidebarProbe />
        <AppContentProbe />
        <ProjectsOnlyProbe />
        <ProjectDefsProbe />
        <TasksConsumerProbe />
      </>
    )

    const queryClient = new QueryClient()
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <VaultTaskWorkspaceProvider>{stableChildren}</VaultTaskWorkspaceProvider>
      </QueryClientProvider>
    )

    expect(onAppContentRender).toHaveBeenCalledTimes(1)
    expect(onAppSidebarRender).toHaveBeenCalledTimes(1)
    expect(onProjectsOnlyRender).toHaveBeenCalledTimes(1)
    expect(onProjectDefsRender).toHaveBeenCalledTimes(1)
    expect(onTasksConsumerRender).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('app-sidebar-probe')).toHaveAttribute('data-all', '2')
    expect(screen.getByTestId('app-sidebar-probe')).toHaveAttribute('data-project-count', '2')

    // 1) Task selection updates must not re-render ANY workspace child or task data consumer.
    act(() => {
      setSelectedTaskIds(new Set(['task-1', 'task-2']))
    })
    expect(onAppContentRender).toHaveBeenCalledTimes(1)
    expect(onAppSidebarRender).toHaveBeenCalledTimes(1)
    expect(onProjectsOnlyRender).toHaveBeenCalledTimes(1)
    expect(onProjectDefsRender).toHaveBeenCalledTimes(1)
    expect(onTasksConsumerRender).toHaveBeenCalledTimes(1)

    // 2) Task edit that does not alter badge counts updates TasksContext consumers only.
    harness.tasks = [
      makeTask({ id: 'task-1', title: 'Renamed' }),
      makeTask({ id: 'task-2', title: 'Two' })
    ]
    rerender(
      <QueryClientProvider client={queryClient}>
        <VaultTaskWorkspaceProvider>{stableChildren}</VaultTaskWorkspaceProvider>
      </QueryClientProvider>
    )
    expect(screen.getByTestId('tasks-consumer-probe')).toHaveAttribute(
      'data-first-title',
      'Renamed'
    )
    expect(onAppContentRender).toHaveBeenCalledTimes(1)
    expect(onAppSidebarRender).toHaveBeenCalledTimes(1)
    expect(onProjectsOnlyRender).toHaveBeenCalledTimes(1)
    expect(onProjectDefsRender).toHaveBeenCalledTimes(1)
    expect(onTasksConsumerRender).toHaveBeenCalledTimes(2)

    // 3) Completing a task updates counts for sidebar/projects while AppContent still does 0 renders.
    harness.tasks = [
      makeTask({ id: 'task-1', title: 'Renamed', statusId: 'done', completedAt: new Date(2) }),
      makeTask({ id: 'task-2', title: 'Two' })
    ]
    rerender(
      <QueryClientProvider client={queryClient}>
        <VaultTaskWorkspaceProvider>{stableChildren}</VaultTaskWorkspaceProvider>
      </QueryClientProvider>
    )
    expect(screen.getByTestId('app-sidebar-probe')).toHaveAttribute('data-all', '1')
    expect(screen.getByTestId('app-sidebar-probe')).toHaveAttribute('data-project-count', '1')
    expect(onAppContentRender).toHaveBeenCalledTimes(1)
    expect(onAppSidebarRender).toHaveBeenCalledTimes(2)
    expect(onProjectsOnlyRender).toHaveBeenCalledTimes(2)
    expect(onProjectDefsRender).toHaveBeenCalledTimes(1)

    // 4) DnD drag-start reads the latest selectedTaskIds imperatively (multi-drag) and drag-end clears it.
    act(() => {
      harness.lastDndProps?.onDragStart?.({
        active: {
          id: 'task-1',
          data: { current: { type: 'task' } },
          rect: { current: { initial: { width: 200 }, translated: null } }
        }
      } as unknown as DragStartEvent)
    })

    act(() => {
      harness.lastDndProps?.onDragEnd?.({
        active: { id: 'task-1', data: { current: { type: 'task' } } },
        over: { id: 'today', data: { current: { type: 'section' } } }
      } as unknown as DragEndEvent)
    })

    expect(harness.taskDragEnd).toHaveBeenCalledTimes(1)
    const [, receivedDragState] = harness.taskDragEnd.mock.calls[0] as [unknown, DragState]
    expect(receivedDragState.activeIds).toEqual(['task-1', 'task-2'])
    expect(getSelectedTaskIds().size).toBe(0)
    expect(onAppContentRender).toHaveBeenCalledTimes(1)
  })
})
