import React from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TabContent } from './tab-content'
import { TasksProvider } from '@/contexts/tasks'
import { setSelectedTaskIds } from '@/features/tasks/use-task-ui-store'
import type { Tab } from '@/contexts/tabs/types'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'

const counters = vi.hoisted(() => ({
  onNoteRender: vi.fn(),
  onTasksRender: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabActions: () => ({ dispatch: vi.fn(), closeTab: vi.fn() })
}))

vi.mock('@/components/diagnostics/incident-report-provider', () => ({
  useReportIncident: () => vi.fn()
}))

vi.mock('@/components/tasks/task-detail-host', () => ({
  TaskDetailHost: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

vi.mock('@/pages/note', () => ({
  NotePage: React.memo(({ noteId }: { noteId?: string }) => {
    counters.onNoteRender()
    return <div data-testid="note-page-stub" data-note-id={noteId} />
  })
}))

vi.mock('@/pages/tasks', () => ({
  TasksPage: ({
    tasks,
    selectedTaskIds
  }: {
    tasks: Task[]
    selectedTaskIds?: Set<string>
  }): React.JSX.Element => {
    counters.onTasksRender(tasks.length, [...(selectedTaskIds ?? [])])
    return (
      <div
        data-testid="tasks-page-stub"
        data-task-count={tasks.length}
        data-selected={[...(selectedTaskIds ?? [])].join(',')}
      />
    )
  }
}))

const makeTab = (overrides: Partial<Tab> & Pick<Tab, 'id' | 'type'>): Tab => ({
  title: overrides.id,
  icon: 'file-text',
  path: `/${overrides.id}`,
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: 1,
  lastAccessedAt: 1,
  ...overrides
})

const makeTask = (id: string, title: string): Task => ({
  id,
  title,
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
  archivedAt: null
})

const projects: Project[] = [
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
    taskCount: 1
  }
]

describe('TabContent task context isolation', () => {
  const noteTab = makeTab({ id: 'tab-note', type: 'note', entityId: 'note-1' })
  const tasksTab = makeTab({ id: 'tab-tasks', type: 'tasks', title: 'Tasks' })

  beforeEach(() => {
    counters.onNoteRender.mockClear()
    counters.onTasksRender.mockClear()
    setSelectedTaskIds(new Set())
  })

  it('does not re-render non-Tasks TabContent on task selection or task mutation while Tasks tabs update', async () => {
    const queryClient = new QueryClient()
    const initialTasks = [makeTask('task-1', 'First task')]
    const stableTabs = (
      <>
        <TabContent tab={noteTab} groupId="group-1" />
        <TabContent tab={tasksTab} groupId="group-2" />
      </>
    )

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <TasksProvider tasks={initialTasks} projects={projects}>
          {stableTabs}
        </TasksProvider>
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('note-page-stub')).toBeInTheDocument()
      expect(screen.getByTestId('tasks-page-stub')).toHaveAttribute('data-task-count', '1')
    })

    const noteRendersAfterMount = counters.onNoteRender.mock.calls.length
    const tasksRendersAfterMount = counters.onTasksRender.mock.calls.length

    act(() => {
      setSelectedTaskIds(new Set(['task-1']))
    })

    expect(screen.getByTestId('tasks-page-stub')).toHaveAttribute('data-selected', 'task-1')
    expect(counters.onTasksRender.mock.calls.length).toBeGreaterThan(tasksRendersAfterMount)
    expect(counters.onNoteRender.mock.calls.length).toBe(noteRendersAfterMount)

    const tasksRendersAfterSelect = counters.onTasksRender.mock.calls.length
    const updatedTasks = [...initialTasks, makeTask('task-2', 'Second task')]

    rerender(
      <QueryClientProvider client={queryClient}>
        <TasksProvider tasks={updatedTasks} projects={projects}>
          {stableTabs}
        </TasksProvider>
      </QueryClientProvider>
    )

    expect(screen.getByTestId('tasks-page-stub')).toHaveAttribute('data-task-count', '2')
    expect(counters.onTasksRender.mock.calls.length).toBeGreaterThan(tasksRendersAfterSelect)
    expect(counters.onNoteRender.mock.calls.length).toBe(noteRendersAfterMount)
  })
})
