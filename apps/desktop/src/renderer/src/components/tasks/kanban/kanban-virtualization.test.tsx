import { useMemo } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import {
  SubtaskTreeContext,
  type SubtaskTreeValue
} from '@/components/tasks/subtask-tree/subtask-tree-context'
import { buildSubtasksMap } from '@/lib/subtask-utils'
import { KanbanColumn } from './kanban-column'
import type { KanbanColumnDef } from './kanban-columns'

const mocks = vi.hoisted(() => ({
  sortableOnKeyDown: vi.fn(),
  dragState: {
    isDragging: false,
    activeId: null as string | null,
    overId: null as string | null,
    sourceContainerId: null as string | null,
    draggedTasks: [] as Task[],
    lastDroppedId: null as string | null
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: { title?: string; count?: number }) =>
      values?.title !== undefined ? `${key}|${values.title}|${values.count}` : key
  })
}))

vi.mock('@dnd-kit/core', () => ({
  useDroppable: vi.fn(() => ({
    setNodeRef: vi.fn(),
    isOver: false
  }))
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  verticalListSortingStrategy: {},
  useSortable: vi.fn(() => ({
    attributes: {},
    listeners: { onKeyDown: mocks.sortableOnKeyDown },
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false
  }))
}))

vi.mock('@/contexts/drag-context', () => ({
  useDragContext: () => ({
    dragState: mocks.dragState,
    setDragState: vi.fn(),
    resetDragState: vi.fn(),
    isMultiDrag: false,
    dragCount: 0
  })
}))

const project: Project = {
  id: 'project-1',
  name: 'Alpha',
  description: '',
  icon: 'folder',
  color: '#3b82f6',
  statuses: [
    { id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
    { id: 'done', name: 'Done', color: '#10b981', type: 'done', order: 1 }
  ],
  isDefault: true,
  isArchived: false,
  createdAt: new Date('2026-05-01T00:00:00.000Z'),
  taskCount: 200
}

const column: KanbanColumnDef = {
  id: 'todo',
  title: 'To Do',
  statusType: 'todo',
  color: '#6b7280',
  project
}

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    projectId: 'project-1',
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
    createdAt: new Date('2026-05-01T00:00:00.000Z'),
    completedAt: null,
    archivedAt: null,
    ...overrides
  }
}

describe('KanbanColumn virtualization and hoisted context menu', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 256,
      height: 600,
      top: 0,
      left: 0,
      bottom: 600,
      right: 256,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 84
    })
    mocks.sortableOnKeyDown.mockClear()
    mocks.dragState = {
      isDragging: false,
      activeId: null,
      overId: null,
      sourceContainerId: null,
      draggedTasks: [],
      lastDroppedId: null
    }
  })

  it('virtualizes large columns so only the visible slice + overscan is mounted', () => {
    const tasks = Array.from({ length: 200 }, (_, i) => makeTask(`t-${i}`))
    const subtask = makeTask('sub-0', { parentId: 't-0', title: 'Next step' })
    tasks[0] = { ...tasks[0], subtaskIds: ['sub-0'] }
    const allTasks = [...tasks, subtask]
    const subtasksByParent = buildSubtasksMap(allTasks)

    render(
      <KanbanColumn
        column={column}
        tasks={tasks}
        allTasks={allTasks}
        subtasksByParent={subtasksByParent}
        projects={[project]}
      />
    )

    expect(
      screen.getByRole('region', { name: 'kanban.columnRegion|To Do|200' })
    ).toBeInTheDocument()
    const mountedCards = screen.getAllByRole('button', { name: /^Task t-/ })
    expect(mountedCards.length).toBeGreaterThan(0)
    expect(mountedCards.length).toBeLessThan(30)
    expect(screen.getByText('Next step')).toBeInTheDocument()
    expect(screen.getByText('0/1')).toBeInTheDocument()
  })

  it('keeps an active dragged card mounted even when its index is outside the initial viewport', () => {
    const tasks = Array.from({ length: 200 }, (_, i) => makeTask(`t-${i}`))
    mocks.sortableOnKeyDown.mockClear()
    mocks.dragState = {
      isDragging: true,
      activeId: 't-180',
      overId: 't-2',
      sourceContainerId: 'todo',
      draggedTasks: [tasks[180]],
      lastDroppedId: null
    }

    render(
      <KanbanColumn
        column={column}
        tasks={tasks}
        allTasks={tasks}
        subtasksByParent={new Map()}
        projects={[project]}
      />
    )

    expect(screen.getByRole('button', { name: 'Task t-180' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Task t-150' })).not.toBeInTheDocument()
  })

  it('mounts zero context menus at rest and opens the shared menu on right-click and Shift+F10', async () => {
    const tasks = Array.from({ length: 50 }, (_, i) => makeTask(`t-${i}`))
    const toggleComplete = vi.fn()
    const openTask = vi.fn()
    function ColumnWithTree(): React.JSX.Element {
      const tree = useMemo<SubtaskTreeValue>(
        () => ({
          allowNested: true,
          contextIds: new Set<string>(),
          draftParentId: null,
          openDraft: vi.fn(),
          closeDraft: vi.fn(),
          canAddUnder: () => false,
          addSubtask: vi.fn(),
          canMoveUnder: () => false,
          moveUnder: vi.fn(),
          openMoveUnder: vi.fn(),
          zoomInto: vi.fn(),
          parentOf: () => null,
          openTask,
          toggleComplete,
          deleteTask: vi.fn()
        }),
        []
      )
      return (
        <SubtaskTreeContext.Provider value={tree}>
          <KanbanColumn
            column={column}
            tasks={tasks}
            allTasks={tasks}
            subtasksByParent={new Map()}
            projects={[project]}
          />
        </SubtaskTreeContext.Provider>
      )
    }

    render(<ColumnWithTree />)

    expect(screen.queryByTestId('task-context-menu')).not.toBeInTheDocument()

    const firstCard = screen.getByRole('button', { name: 'Task t-0' })
    fireEvent.contextMenu(firstCard, { clientX: 120, clientY: 180 })
    expect(screen.getByTestId('task-context-menu')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: /subtaskTree\.menu\.complete/ }))
    expect(toggleComplete).toHaveBeenCalledWith('t-0')

    const secondCard = screen.getByRole('button', { name: 'Task t-1' })
    secondCard.focus()
    fireEvent.keyDown(secondCard, { key: 'F10', shiftKey: true })
    expect(screen.getByTestId('task-context-menu')).toBeInTheDocument()
    // Shift+F10 must be intercepted before @dnd-kit KeyboardSensor's listeners.onKeyDown
    expect(mocks.sortableOnKeyDown).not.toHaveBeenCalled()

    // Escape closes the menu and restores focus to the card that opened it
    fireEvent.keyDown(screen.getByTestId('task-context-menu'), { key: 'Escape' })
    await waitFor(() => expect(secondCard).toHaveFocus())
    await waitFor(() => expect(screen.queryByTestId('task-context-menu')).not.toBeInTheDocument())

    // Non-menu keys still forward to @dnd-kit's listeners.onKeyDown
    fireEvent.keyDown(secondCard, { key: 'ArrowDown' })
    expect(mocks.sortableOnKeyDown).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(secondCard, { key: 'ContextMenu' })
    expect(screen.getByTestId('task-context-menu')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: /subtaskTree\.menu\.open/ }))
    expect(openTask).toHaveBeenCalledWith('t-1')
  })
})
