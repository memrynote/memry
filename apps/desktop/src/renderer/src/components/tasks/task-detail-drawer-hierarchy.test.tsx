import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { i18n as I18nInstance } from 'i18next'
import type { ReactElement, ReactNode } from 'react'
import { MotionConfig } from 'motion/react'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TaskDetailDrawer, type TaskDetailDrawerProps } from './task-detail-drawer'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'

vi.mock('@/services/notes-service', () => ({
  getNoteListItem: vi.fn().mockResolvedValue(null),
  notesService: {
    get: vi.fn().mockResolvedValue(null),
    getFile: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue({ notes: [] })
  }
}))

vi.mock('@/services/canvas-service', () => ({
  canvasService: {
    list: vi.fn().mockResolvedValue({ canvases: [] })
  }
}))

vi.mock('@/services/search-service', () => ({
  searchService: {
    query: vi.fn().mockResolvedValue({ groups: [], totalCount: 0, queryTimeMs: 0 })
  }
}))

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => ({ isOpen: false, width: 320 })
}))

vi.mock('@/components/tasks/task-reminder-button', () => ({
  TaskReminderButton: () => null
}))

vi.mock('@/components/tasks/task-description-editor', () => ({
  TaskDescriptionEditor: () => <textarea aria-label="description" />
}))

vi.mock('@/components/filing/tag-autocomplete', () => ({
  TagAutocomplete: () => null
}))

const PROJECT: Project = {
  id: 'proj-1',
  name: 'Alpha',
  description: '',
  icon: 'folder',
  color: '#3b82f6',
  statuses: [
    { id: 'todo', name: 'To Do', color: '#888', type: 'todo', order: 0 },
    { id: 'done', name: 'Done', color: '#22c55e', type: 'done', order: 1 }
  ],
  isDefault: false,
  isArchived: false,
  createdAt: new Date(2026, 0, 1),
  taskCount: 0
}

function makeTask(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    description: '',
    projectId: PROJECT.id,
    statusId: 'todo',
    priority: 'none',
    dueDate: null,
    dueTime: null,
    isRepeating: false,
    repeatConfig: null,
    repeatFrom: null,
    linkedNoteIds: [],
    sourceNoteId: null,
    tags: [],
    parentId: null,
    subtaskIds: [],
    createdAt: new Date(2026, 0, 1),
    completedAt: null,
    archivedAt: null,
    ...overrides
  }
}

let i18nInstance: I18nInstance

beforeAll(async () => {
  i18nInstance = await createRendererI18n({ locale: 'en' })
})

beforeEach(() => {
  vi.clearAllMocks()
})

function renderDrawer(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18nInstance}>
        <MotionConfig reducedMotion="user">{children}</MotionConfig>
      </I18nextProvider>
    </QueryClientProvider>
  )
  return render(ui, { wrapper: Wrapper })
}

describe('TaskDetailDrawer hierarchy memoization, ancestors, and cycle safety', () => {
  it('switches across tasks with accurate ancestors, ordered subtasks, and grandchild progress', () => {
    const grandA = makeTask({
      id: 'grand-a',
      title: 'Grandchild Done',
      parentId: 'child-1',
      statusId: 'done',
      completedAt: new Date(2026, 0, 2)
    })
    const grandB = makeTask({
      id: 'grand-b',
      title: 'Grandchild Open',
      parentId: 'child-1'
    })
    const child1 = makeTask({
      id: 'child-1',
      title: 'Child One',
      parentId: 'root-1',
      subtaskIds: ['grand-b', 'grand-a', 'missing-sub']
    })
    const child2 = makeTask({
      id: 'child-2',
      title: 'Child Two',
      parentId: 'root-1'
    })
    const root1 = makeTask({
      id: 'root-1',
      title: 'Root One',
      subtaskIds: ['child-2', 'child-1']
    })
    const tasks = [root1, child1, child2, grandA, grandB]

    const baseProps: Omit<TaskDetailDrawerProps, 'task'> = {
      isOpen: true,
      onClose: vi.fn(),
      tasks,
      projects: [PROJECT],
      onOpenTask: vi.fn()
    }

    const { rerender } = renderDrawer(<TaskDetailDrawer {...baseProps} task={root1} />)

    // Root has no ancestor crumbs, and renders subtasks in subtaskIds order (Child Two, then Child One).
    expect(screen.queryByTestId('task-path-crumbs')).toBeNull()
    const rootSubtaskTexts = screen.getAllByText(/Child (One|Two)/).map((node) => node.textContent)
    expect(rootSubtaskTexts).toEqual(['Child Two', 'Child One'])

    // Switch to child-1 (depth 1): crumbs show Alpha > Root One; subtasks show Grandchild Open then Grandchild Done.
    rerender(<TaskDetailDrawer {...baseProps} task={child1} />)
    const crumbs1 = screen.getByTestId('task-path-crumbs')
    expect(within(crumbs1).getByText('Alpha')).toBeInTheDocument()
    expect(within(crumbs1).getByRole('button', { name: 'Root One' })).toBeInTheDocument()
    expect(screen.getAllByText(/Grandchild (Open|Done)/).map((node) => node.textContent)).toEqual([
      'Grandchild Open',
      'Grandchild Done'
    ])

    // Switch to grand-a (depth 2): middle ancestor is folded into "…" with full tooltip, direct parent is Child One.
    rerender(<TaskDetailDrawer {...baseProps} task={grandA} />)
    const crumbs2 = screen.getByTestId('task-path-crumbs')
    expect(within(crumbs2).getByTitle('Root One')).toHaveTextContent('…')
    expect(within(crumbs2).getByRole('button', { name: 'Child One' })).toBeInTheDocument()

    // Switch back to root-1 via keyed remount (as tasks.tsx does) -> still accurate from WeakMap cache.
    rerender(<TaskDetailDrawer key="remount-root" {...baseProps} task={root1} />)
    expect(screen.queryByTestId('task-path-crumbs')).toBeNull()
    expect(screen.getAllByText(/Child (One|Two)/).map((node) => node.textContent)).toEqual([
      'Child Two',
      'Child One'
    ])
  })

  it('guards against self-loops, multi-node parent cycles, and missing parent IDs without hanging', () => {
    const selfLoop = makeTask({ id: 'self', title: 'Self Loop', parentId: 'self' })
    const cycA = makeTask({ id: 'cyc-a', title: 'Cycle A', parentId: 'cyc-c' })
    const cycB = makeTask({ id: 'cyc-b', title: 'Cycle B', parentId: 'cyc-a' })
    const cycC = makeTask({ id: 'cyc-c', title: 'Cycle C', parentId: 'cyc-b' })
    const orphan = makeTask({ id: 'orphan', title: 'Orphan', parentId: 'does-not-exist' })
    const tasks = [selfLoop, cycA, cycB, cycC, orphan]

    const baseProps: Omit<TaskDetailDrawerProps, 'task'> = {
      isOpen: true,
      onClose: vi.fn(),
      tasks,
      projects: [PROJECT],
      onOpenTask: vi.fn()
    }

    const { rerender } = renderDrawer(<TaskDetailDrawer {...baseProps} task={selfLoop} />)
    expect(screen.queryByTestId('task-path-crumbs')).toBeNull()

    rerender(<TaskDetailDrawer {...baseProps} task={cycA} />)
    const crumbs = screen.getByTestId('task-path-crumbs')
    // Walks cyc-c -> cyc-b then stops before repeating cyc-a; direct parent is Cycle C, folded is Cycle B.
    expect(within(crumbs).getByRole('button', { name: 'Cycle C' })).toBeInTheDocument()
    expect(within(crumbs).getByTitle('Cycle B')).toHaveTextContent('…')
    expect(within(crumbs).queryByRole('button', { name: 'Cycle A' })).toBeNull()

    rerender(<TaskDetailDrawer {...baseProps} task={orphan} />)
    expect(screen.queryByTestId('task-path-crumbs')).toBeNull()
  })
})
