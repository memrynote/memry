import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { useSubtaskTreeController } from '@/hooks/use-subtask-tree-controller'
import { SubtaskTreeContext } from './subtask-tree-context'
import { MOVE_UNDER_VIRTUALIZE_THRESHOLD, MoveUnderDialog } from './move-under-dialog'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { resolvedLanguage: 'en', language: 'en' }
  })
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

function makeTask(id: string, title: string, parentId: string | null = null): Task {
  return {
    id,
    title,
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
    parentId,
    subtaskIds: [],
    createdAt: new Date(2026, 0, 1),
    completedAt: null,
    archivedAt: null
  }
}

function makeProjectTasks(count: number): Task[] {
  return Array.from({ length: count }, (_, i) =>
    makeTask(`task-${String(i).padStart(4, '0')}`, `Task ${String(i).padStart(4, '0')}`)
  )
}

interface HarnessProps {
  task: Task | null
  tasks: Task[]
  allowNested?: boolean
  onUpdateTask?: (taskId: string, updates: Partial<Task>) => void
  onClose?: () => void
}

function Harness({
  task,
  tasks,
  allowNested = true,
  onUpdateTask = vi.fn(),
  onClose = vi.fn()
}: HarnessProps): React.JSX.Element {
  const controller = useSubtaskTreeController({
    tasks,
    allowNested,
    contextIds: new Set(),
    createTask: vi.fn(),
    updateTask: onUpdateTask,
    onZoom: vi.fn(),
    openTask: vi.fn(),
    toggleComplete: vi.fn(),
    deleteTask: vi.fn()
  })

  return (
    <SubtaskTreeContext.Provider value={controller.value}>
      <MoveUnderDialog task={task} tasks={tasks} projects={[PROJECT]} onClose={onClose} />
    </SubtaskTreeContext.Provider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
})

describe('MoveUnderDialog virtualization and rendering', () => {
  it('renders inline at or below the threshold and virtualizes above it with ARIA metadata', () => {
    const smallTasks = makeProjectTasks(MOVE_UNDER_VIRTUALIZE_THRESHOLD)
    const { rerender } = render(<Harness task={smallTasks[0]} tasks={smallTasks} />)

    expect(screen.queryByTestId('move-under-virtual-list')).toBeNull()
    expect(screen.getAllByRole('option')).toHaveLength(MOVE_UNDER_VIRTUALIZE_THRESHOLD)

    const largeTasks = makeProjectTasks(500)
    rerender(<Harness task={largeTasks[0]} tasks={largeTasks} />)

    expect(screen.getByTestId('move-under-virtual-list')).toBeInTheDocument()
    const options = screen.getAllByRole('option')
    expect(options.length).toBeGreaterThan(0)
    expect(options.length).toBeLessThan(30)
    expect(options[0]).toHaveAttribute('aria-setsize', '500')
    expect(options[0]).toHaveAttribute('aria-posinset', '1')
  })

  it('scales and dynamically measures rows at 24px root font size without overlap', () => {
    const prevFontSize = document.documentElement.style.fontSize
    document.documentElement.style.fontSize = '24px'

    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.index === undefined) return 0
        return 48
      }
    })

    try {
      const tasks = makeProjectTasks(200)
      render(<Harness task={tasks[0]} tasks={tasks} />)

      const container = screen.getByTestId('move-under-virtual-list')
      const row0 = container.querySelector<HTMLElement>('[data-index="0"]')
      const row1 = container.querySelector<HTMLElement>('[data-index="1"]')
      const row2 = container.querySelector<HTMLElement>('[data-index="2"]')

      expect(row0?.style.transform).toBe('translateY(0px)')
      expect(row1?.style.transform).toBe('translateY(48px)')
      expect(row2?.style.transform).toBe('translateY(96px)')
    } finally {
      document.documentElement.style.fontSize = prevFontSize
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })
})

describe('MoveUnderDialog search, Top level, and disabled items', () => {
  it('filters by title, shows ancestor path while searching, hides Top level, and resets scroll', async () => {
    const user = userEvent.setup()
    const tasks = makeProjectTasks(200)
    const nested = makeTask('nested-target', 'Unique Rocket Target', 'task-0005')
    tasks[5] = { ...tasks[5], subtaskIds: [nested.id] }
    tasks.push(nested)
    const moving = makeTask('moving-sub', 'Moving Subtask', 'task-0001')
    tasks[1] = { ...tasks[1], subtaskIds: [moving.id] }
    tasks.push(moving)

    render(<Harness task={moving} tasks={tasks} />)
    expect(screen.getByTestId('move-under-virtual-list')).toBeInTheDocument()
    expect(screen.getByText(/subtaskTree\.moveUnder\.topLevel/)).toBeInTheDocument()

    const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
    act(() => {
      cmdkList.scrollTop = 2000
      fireEvent.scroll(cmdkList)
    })

    const input = screen.getByRole('combobox')
    await user.type(input, 'rocket')

    expect(screen.queryByTestId('move-under-virtual-list')).toBeNull()
    expect(screen.queryByText(/subtaskTree\.moveUnder\.topLevel/)).toBeNull()
    expect(screen.getByText('Unique Rocket Target')).toBeInTheDocument()
    expect(screen.getByText('Task 0005')).toBeInTheDocument()
    expect(cmdkList.scrollTop).toBe(0)

    await user.clear(input)
    await user.type(input, 'no-such-task-xyz')
    expect(screen.getByText('subtaskTree.moveUnder.empty')).toBeInTheDocument()

    await user.clear(input)
    await screen.findByTestId('move-under-virtual-list')
    expect(cmdkList.scrollTop).toBe(0)
  })

  it('selects Top level via click, keyboard Enter, and Cmd+Enter', async () => {
    const user = userEvent.setup()
    const tasks = makeProjectTasks(100)
    const child = makeTask('child-1', 'Child One', 'task-0000')
    tasks[0] = { ...tasks[0], subtaskIds: [child.id] }
    tasks.push(child)

    const onUpdateTask = vi.fn()
    const onClose = vi.fn()
    render(<Harness task={child} tasks={tasks} onUpdateTask={onUpdateTask} onClose={onClose} />)

    // Top level is index 0 and auto-selected for a subtask.
    await user.keyboard('{Enter}')
    expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith('child-1', { parentId: null })
    expect(onClose).toHaveBeenCalledOnce()

    onUpdateTask.mockClear()
    onClose.mockClear()
    await user.keyboard('{Meta>}{Enter}{/Meta}')
    expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith('child-1', { parentId: null })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('skips disabled self/branch items including when the first 26 rows are all disabled', async () => {
    const user = userEvent.setup()
    const tasks: Task[] = []
    const root = makeTask('root-0', 'Root Self')
    const descendantIds: string[] = []
    for (let i = 1; i <= 25; i++) {
      const id = `desc-${String(i).padStart(2, '0')}`
      descendantIds.push(id)
      tasks.push(makeTask(id, `Descendant ${i}`, root.id))
    }
    tasks.unshift({ ...root, subtaskIds: descendantIds })
    for (let i = 0; i < 60; i++) {
      tasks.push(makeTask(`valid-${String(i).padStart(2, '0')}`, `Valid Target ${i}`))
    }

    const onUpdateTask = vi.fn()
    const onClose = vi.fn()
    render(<Harness task={tasks[0]} tasks={tasks} onUpdateTask={onUpdateTask} onClose={onClose} />)

    expect(screen.getByTestId('move-under-virtual-list')).toBeInTheDocument()
    const selected = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')

    // Index 0..25 are disabled; index 26 ("Valid Target 0") must be auto-selected.
    expect(selected()).toHaveTextContent('Valid Target 0')
    expect(selected()).toHaveAttribute('aria-disabled', 'false')

    await user.keyboard('{ArrowDown}')
    expect(selected()).toHaveTextContent('Valid Target 1')

    // ArrowUp clamps at the first enabled item (index 26), never landing on disabled rows.
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(selected()).toHaveTextContent('Valid Target 0')

    await user.keyboard('{Enter}')
    expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith('root-0', { parentId: 'valid-00' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('disables subtasks when allowNested is false and does nothing when all places are disabled', async () => {
    const user = userEvent.setup()
    const tasks = makeProjectTasks(60)
    const child = makeTask('child-of-0', 'Child of 0', 'task-0000')
    tasks[0] = { ...tasks[0], subtaskIds: [child.id] }
    tasks.splice(1, 0, child)

    const onUpdateTask = vi.fn()
    render(
      <Harness task={tasks[0]} tasks={tasks} allowNested={false} onUpdateTask={onUpdateTask} />
    )

    // task-0000 has a child and allowNested=false, so EVERY target is disabled.
    const options = screen.getAllByRole('option')
    expect(options.every((el) => el.getAttribute('aria-disabled') === 'true')).toBe(true)

    await user.keyboard('{ArrowDown}{End}{Home}{Enter}')
    expect(onUpdateTask).not.toHaveBeenCalled()
  })
})

describe('MoveUnderDialog keyboard navigation past viewport (>20 items)', () => {
  it('scrolls the active row fully into view on ArrowDown past viewport and keeps aria-activedescendant synced', async () => {
    const user = userEvent.setup()
    const tasks = makeProjectTasks(200)
    const onUpdateTask = vi.fn()
    const onClose = vi.fn()

    render(<Harness task={tasks[0]} tasks={tasks} onUpdateTask={onUpdateTask} onClose={onClose} />)

    const combobox = screen.getByRole('combobox')
    const cmdkList = document.querySelector<HTMLElement>('[cmdk-list]')!
    const virtualContainer = screen.getByTestId('move-under-virtual-list')

    const rowHeight = 32
    const viewportHeight = 360
    const containerOffset = 6 // p-1.5 top padding

    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origScrollTo = HTMLElement.prototype.scrollTo
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this === cmdkList) {
        return new DOMRect(0, 0, 576, viewportHeight)
      }
      if (this === virtualContainer) {
        return new DOMRect(0, containerOffset - cmdkList.scrollTop, 576, 200 * rowHeight)
      }
      if (this.dataset.index !== undefined) {
        return new DOMRect(0, 0, 576, rowHeight)
      }
      return origGetRect.call(this)
    }
    HTMLElement.prototype.scrollTo = function (
      this: HTMLElement,
      optionsOrX?: ScrollToOptions | number,
      y?: number
    ): void {
      if (typeof optionsOrX === 'number') {
        this.scrollTop = y ?? 0
      } else if (optionsOrX && typeof optionsOrX.top === 'number') {
        this.scrollTop = optionsOrX.top
      }
      fireEvent.scroll(this)
    }

    try {
      Object.defineProperty(cmdkList, 'clientHeight', { configurable: true, value: viewportHeight })
      Object.defineProperty(cmdkList, 'scrollHeight', {
        configurable: true,
        value: containerOffset + 200 * rowHeight + 6
      })

      // task-0000 is index 0 (self, disabled); index 1 (Task 0001) starts selected.
      // Step 24 times -> index 25 (Task 0025), well past the 360px (~11-row) viewport.
      for (let i = 0; i < 24; i++) {
        await user.keyboard('{ArrowDown}')
      }

      const active = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
      expect(active).toHaveTextContent('Task 0025')
      expect(active?.id).toBeTruthy()
      expect(combobox).toHaveAttribute('aria-activedescendant', active?.id)

      // Bottom edge of row 25 + 6px bottom padding must be inside the scrolled viewport.
      expect(cmdkList.scrollTop + viewportHeight).toBeGreaterThanOrEqual(
        containerOffset + (25 + 1) * rowHeight + 6
      )

      // Jump to End (Task 0199), back to Home (Task 0001), back to End again, then select with Enter.
      await user.keyboard('{End}')
      const endItem = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
      expect(endItem).toHaveTextContent('Task 0199')
      expect(combobox).toHaveAttribute('aria-activedescendant', endItem?.id)

      await user.keyboard('{Home}')
      expect(
        document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')
      ).toHaveTextContent('Task 0001')

      await user.keyboard('{End}{Enter}')
      await waitFor(() =>
        expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith('task-0000', {
          parentId: 'task-0199'
        })
      )
      expect(onClose).toHaveBeenCalledOnce()
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })
})
