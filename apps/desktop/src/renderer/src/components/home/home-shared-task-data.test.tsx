import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TasksProvider } from '@/contexts/tasks'
import { HomeHeader } from './home-header'
import { TasksWidget } from './widgets/tasks-widget'
import { TasksHeaderCount } from './widgets/tasks-header'
import { tasksService } from '@/services/tasks-service'
import { onSyncedRecords } from '@/services/sync-service'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'

vi.mock('@/hooks/use-calendar-range', () => ({
  useCalendarRange: () => ({ items: [], isLoading: false, error: null })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { clockFormat: '24h' } })
}))

vi.mock('@/hooks/use-reminders', () => ({
  useNextTaskReminders: () => new Map<string, string>()
}))

vi.mock('@/hooks/use-task-filters', () => ({
  useSavedFilters: () => ({ savedFilters: [] })
}))

vi.mock('@/hooks/use-task-note-index', () => ({
  useTaskNoteIndex: () => undefined
}))

vi.mock('@/components/tasks/task-detail-host', () => ({
  openTaskInTasksTab: vi.fn(),
  useOpenTaskDetail: () => vi.fn()
}))

vi.mock('@/contexts/tabs/context', () => ({
  useTabActions: () => ({ openTab: vi.fn() })
}))

vi.mock('@/services/sync-service', () => ({
  onSyncStatusChanged: vi.fn(() => () => {}),
  onSyncedRecords: vi.fn(() => () => {})
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: {
    listProjects: vi.fn(),
    listStatuses: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    complete: vi.fn(),
    uncomplete: vi.fn(),
    archive: vi.fn(),
    unarchive: vi.fn(),
    delete: vi.fn(),
    createProject: vi.fn(),
    updateProject: vi.fn(),
    deleteProject: vi.fn()
  },
  onTaskChange: vi.fn(() => () => {}),
  onProjectChange: vi.fn(() => () => {})
}))

const project: Project = {
  id: 'p1',
  name: 'Inbox',
  description: '',
  icon: 'folder',
  color: '#6366f1',
  statuses: [{ id: 'todo', name: 'To Do', color: '#888', type: 'todo', order: 0 }],
  isDefault: true,
  isArchived: false,
  createdAt: new Date('2026-05-01T00:00:00.000Z'),
  taskCount: 1
}

const task: Task = {
  id: 't1',
  title: 'Shared task',
  description: '',
  projectId: 'p1',
  statusId: 'todo',
  priority: 'none',
  dueDate: new Date(),
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  tags: [],
  parentId: null,
  subtaskIds: [],
  createdAt: new Date('2026-05-01T00:00:00.000Z'),
  completedAt: null,
  archivedAt: null
}

describe('Home task consumers share TasksProvider without duplicate fetches', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('triggers zero task or project IPC calls and zero sync subscriptions on Home mount', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={queryClient}>
        <TasksProvider tasks={[task]} projects={[project]}>
          <HomeHeader
            boards={[]}
            activeBoardId={null}
            onSelectBoard={() => {}}
            onCreateBoard={() => {}}
            onDeleteBoard={() => {}}
            onManageBoards={() => {}}
            showAddWidget={false}
            galleryOpen={false}
            onGalleryOpenChange={() => {}}
            onAddWidget={() => {}}
          />
          <TasksHeaderCount config={{ dateRange: 'all' }} size="M" />
          <TasksWidget config={{ dateRange: 'all' }} size="M" />
        </TasksProvider>
      </QueryClientProvider>
    )

    expect(screen.getByText('Shared task')).toBeInTheDocument()
    expect(tasksService.list).not.toHaveBeenCalled()
    expect(tasksService.listProjects).not.toHaveBeenCalled()
    expect(tasksService.listStatuses).not.toHaveBeenCalled()
    expect(onSyncedRecords).not.toHaveBeenCalled()
  })
})
