import type { ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createRendererI18n } from '@memry/i18n/renderer'
import type { TaskListItem } from '@/services/tasks-service'
import type { Status } from '@/data/tasks-data'
import { DayTaskList } from './unscheduled-task-list'

const STATUSES: Status[] = [
  { id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
  { id: 'in-progress', name: 'In Progress', color: '#3b82f6', type: 'in_progress', order: 1 },
  { id: 'done', name: 'Done', color: '#10b981', type: 'done', order: 2 }
]

const PRIORITIES = [0, 1, 2, 3, 4] as const

function makeTask(index: number, overrides: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: `task-${index}`,
    projectId: 'project-1',
    statusId: 'todo',
    parentId: null,
    title: `Task ${index}`,
    description: null,
    priority: PRIORITIES[index % PRIORITIES.length],
    position: index,
    dueDate: '2026-05-10',
    dueTime: null,
    startDate: null,
    repeatConfig: null,
    repeatFrom: null,
    sourceNoteId: null,
    completedAt: null,
    archivedAt: null,
    subtaskCount: 0,
    completedSubtaskCount: 0,
    createdAt: '2026-05-01T00:00:00.000Z',
    modifiedAt: '2026-05-01T00:00:00.000Z',
    ...overrides
  }
}

interface FiberLike {
  type: unknown
  child: FiberLike | null
  sibling: FiberLike | null
}

function countPopoverFibers(container: HTMLElement): number {
  const fiberKey = Object.keys(container).find((k) => k.startsWith('__reactContainer$'))
  if (!fiberKey) return 0
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- inspecting React's internal fiber root in a unit regression test to assert 0 closed Radix Popover fibers
  const root = (container as unknown as Record<string, FiberLike>)[fiberKey]
  let count = 0
  const stack: (FiberLike | null)[] = [root]
  while (stack.length > 0) {
    const fiber = stack.pop()
    if (!fiber) continue
    const t = fiber.type
    let name: string | undefined
    if (typeof t === 'function') {
      const fn = t as { displayName?: string; name?: string }
      name = fn.displayName || fn.name
    } else if (t && typeof t === 'object') {
      const obj = t as {
        displayName?: string
        render?: { displayName?: string; name?: string }
        type?: { displayName?: string; name?: string }
      }
      name =
        obj.displayName ||
        obj.render?.displayName ||
        obj.render?.name ||
        obj.type?.displayName ||
        obj.type?.name
    }
    if (name && /^(Popper|PopperProvider|PopperAnchor|Popover|Presence)$/.test(name)) {
      count++
    }
    if (fiber.child) stack.push(fiber.child)
    if (fiber.sibling) stack.push(fiber.sibling)
  }
  return count
}

let i18nInstance: I18nInstance

function renderWithI18n(ui: ReactElement) {
  return render(<I18nextProvider i18n={i18nInstance}>{ui}</I18nextProvider>)
}

beforeAll(async () => {
  i18nInstance = await createRendererI18n({ locale: 'en' })
})

describe('DayTaskList virtualization and lazy popovers', () => {
  it('mounts O(visible) rows and zero closed Radix Popover subtrees for large task lists', () => {
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === 'day-panel-task-list-scroll' ? 360 : 32
      }
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return 280
      }
    })

    try {
      const tasks = Array.from({ length: 200 }, (_, i) => makeTask(i))
      const { container } = renderWithI18n(
        <DayTaskList
          date="2026-05-10"
          title="Unscheduled"
          tasks={tasks}
          statusesFor={() => STATUSES}
          schedulable
          handlers={{
            onStatusChange: vi.fn(),
            onPriorityChange: vi.fn(),
            onNavigate: vi.fn()
          }}
          onUnscheduleTask={vi.fn()}
        />
      )

      const mountedRows = container.querySelectorAll('[data-testid="day-panel-task"]')
      expect(mountedRows.length).toBeGreaterThan(0)
      expect(mountedRows.length).toBeLessThan(25)
      expect(screen.getByTestId('day-panel-task-list-scroll')).toBeInTheDocument()
      expect(container.querySelectorAll('*').length).toBeLessThan(400)
      expect(document.querySelectorAll('[data-slot="picker-content"]').length).toBe(0)
      expect(countPopoverFibers(container)).toBe(0)
    } finally {
      if (origOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight)
      }
      if (origOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth)
      }
    }
  })

  it('keeps small lists inline with zero closed Radix Popover subtrees', () => {
    const tasks = Array.from({ length: 5 }, (_, i) => makeTask(i))
    const { container } = renderWithI18n(
      <DayTaskList
        date="2026-05-10"
        title="Unscheduled"
        tasks={tasks}
        statusesFor={() => STATUSES}
        schedulable
        handlers={{
          onStatusChange: vi.fn(),
          onPriorityChange: vi.fn(),
          onNavigate: vi.fn()
        }}
        onUnscheduleTask={vi.fn()}
      />
    )

    expect(container.querySelectorAll('[data-testid="day-panel-task"]')).toHaveLength(5)
    expect(screen.queryByTestId('day-panel-task-list-scroll')).not.toBeInTheDocument()
    expect(countPopoverFibers(container)).toBe(0)
  })

  it('lazily mounts status and priority popovers on click, applies changes, and unmounts on close', () => {
    const onStatusChange = vi.fn()
    const onPriorityChange = vi.fn()
    const onNavigate = vi.fn()
    const tasks = [makeTask(0, { statusId: 'todo', priority: 0 })]

    const { container } = renderWithI18n(
      <DayTaskList
        date="2026-05-10"
        title="Unscheduled"
        tasks={tasks}
        statusesFor={() => STATUSES}
        schedulable
        handlers={{ onStatusChange, onPriorityChange, onNavigate }}
        onUnscheduleTask={vi.fn()}
      />
    )

    expect(countPopoverFibers(container)).toBe(0)

    const statusTrigger = screen.getByRole('button', {
      name: 'Status: To Do. Click to change.'
    })
    fireEvent.click(statusTrigger)
    expect(countPopoverFibers(container)).toBeGreaterThan(0)
    expect(onNavigate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('option', { name: 'In Progress' }))
    expect(onStatusChange).toHaveBeenCalledWith('task-0', 'in-progress')
    expect(countPopoverFibers(container)).toBe(0)
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Status: To Do. Click to change.' })
    )

    const priorityTrigger = screen.getByRole('button', {
      name: 'Priority: No Priority. Click to change.'
    })
    fireEvent.click(priorityTrigger)
    expect(countPopoverFibers(container)).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('option', { name: /High/ }))
    expect(onPriorityChange).toHaveBeenCalledWith('task-0', 'high')
    expect(countPopoverFibers(container)).toBe(0)
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Priority: No Priority. Click to change.' })
    )
  })

  it('does not steal focus back to the trigger when dismissed by an outside pointerdown', async () => {
    const tasks = [makeTask(0, { statusId: 'todo', priority: 0 })]

    const { container } = renderWithI18n(
      <div>
        <button type="button">Outside target</button>
        <DayTaskList
          date="2026-05-10"
          title="Unscheduled"
          tasks={tasks}
          statusesFor={() => STATUSES}
          schedulable
          handlers={{
            onStatusChange: vi.fn(),
            onPriorityChange: vi.fn(),
            onNavigate: vi.fn()
          }}
          onUnscheduleTask={vi.fn()}
        />
      </div>
    )

    const outsideButton = screen.getByRole('button', { name: 'Outside target' })

    const statusTrigger = screen.getByRole('button', {
      name: 'Status: To Do. Click to change.'
    })
    fireEvent.click(statusTrigger)
    expect(document.querySelector('[data-slot="picker-content"]')).not.toBeNull()
    // Radix DismissableLayer attaches its document pointerdown listener in a 0ms timer.
    await new Promise((resolve) => setTimeout(resolve, 0))

    fireEvent.pointerDown(outsideButton)
    expect(document.querySelector('[data-slot="picker-content"]')).toBeNull()
    expect(countPopoverFibers(container)).toBe(0)
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Status: To Do. Click to change.' })
    )

    const priorityTrigger = screen.getByRole('button', {
      name: 'Priority: No Priority. Click to change.'
    })
    fireEvent.click(priorityTrigger)
    expect(document.querySelector('[data-slot="picker-content"]')).not.toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 0))

    fireEvent.pointerDown(outsideButton)
    expect(document.querySelector('[data-slot="picker-content"]')).toBeNull()
    expect(countPopoverFibers(container)).toBe(0)
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Priority: No Priority. Click to change.' })
    )
  })

  it('resets the virtualized scroll container when switching to a different date', () => {
    const tasks = Array.from({ length: 30 }, (_, i) => makeTask(i))
    const handlers = {
      onStatusChange: vi.fn(),
      onPriorityChange: vi.fn(),
      onNavigate: vi.fn()
    }
    const { rerender } = renderWithI18n(
      <DayTaskList
        date="2026-05-10"
        title="Unscheduled"
        tasks={tasks}
        statusesFor={() => STATUSES}
        schedulable
        handlers={handlers}
        onUnscheduleTask={vi.fn()}
      />
    )

    const scrollerBefore = screen.getByTestId('day-panel-task-list-scroll')
    scrollerBefore.scrollTop = 240

    rerender(
      <I18nextProvider i18n={i18nInstance}>
        <DayTaskList
          date="2026-05-11"
          title="Unscheduled"
          tasks={tasks}
          statusesFor={() => STATUSES}
          schedulable
          handlers={handlers}
          onUnscheduleTask={vi.fn()}
        />
      </I18nextProvider>
    )

    const scrollerAfter = screen.getByTestId('day-panel-task-list-scroll')
    expect(scrollerAfter).not.toBe(scrollerBefore)
    expect(scrollerAfter.scrollTop).toBe(0)
  })

  it('restores focus to the trigger when closing an open popover with Escape', () => {
    const tasks = [makeTask(0, { statusId: 'todo', priority: 0 })]

    const { container } = renderWithI18n(
      <DayTaskList
        date="2026-05-10"
        title="Unscheduled"
        tasks={tasks}
        statusesFor={() => STATUSES}
        schedulable
        handlers={{
          onStatusChange: vi.fn(),
          onPriorityChange: vi.fn(),
          onNavigate: vi.fn()
        }}
        onUnscheduleTask={vi.fn()}
      />
    )

    const statusTrigger = screen.getByRole('button', {
      name: 'Status: To Do. Click to change.'
    })
    fireEvent.click(statusTrigger)
    const content = document.querySelector('[data-slot="picker-content"]')
    expect(content).not.toBeNull()

    fireEvent.keyDown(content!, { key: 'Escape' })
    expect(document.querySelector('[data-slot="picker-content"]')).toBeNull()
    expect(countPopoverFibers(container)).toBe(0)
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Status: To Do. Click to change.' })
    )
  })
})
