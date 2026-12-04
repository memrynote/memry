import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockTask = {
  id: 't1',
  title: 'Hello',
  description: null,
  projectId: 'p1',
  statusId: 'p-todo',
  parentId: null,
  priority: 0 as const,
  position: 0,
  dueDate: '2026-04-30',
  dueTime: '14:00',
  startDate: null,
  repeatConfig: null,
  repeatFrom: null,
  sourceNoteId: null,
  completedAt: null as string | null,
  archivedAt: null,
  createdAt: '2026-04-01T00:00:00Z',
  modifiedAt: '2026-04-01T00:00:00Z',
  tags: [] as string[]
}
let mockSubtasks: Array<{ id: string; title: string; completedAt: string | null }> = []

vi.mock('@/hooks/use-task', () => ({
  useTask: (id: string | null) => ({ data: id === 't1' ? mockTask : null, isLoading: false })
}))
vi.mock('@/hooks/use-subtasks', () => ({
  useSubtasks: () => ({ data: mockSubtasks, isLoading: false })
}))
vi.mock('@/hooks/use-project', () => ({
  useProject: () => ({ data: { id: 'p1', name: 'memrynote' } })
}))
vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({ tags: [] })
}))
vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: () => ({
    projects: [
      {
        id: 'p1',
        name: 'memrynote',
        statuses: [
          { id: 'p-todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
          { id: 'p-done', name: 'Done', color: '#10b981', type: 'done', order: 1 }
        ]
      }
    ]
  })
}))
vi.mock('@/contexts/tabs', () => ({ useTabs: () => ({ openTab: vi.fn() }) }))
vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: vi.fn() })
}))

const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

import { CalendarTaskPopover } from './calendar-task-popover'

const completeMock = vi.fn()
const updateMock = vi.fn()

const anchor = { x: 100, y: 100, width: 80, height: 22 }

function renderPopover(): { onDismiss: ReturnType<typeof vi.fn> } {
  const onDismiss = vi.fn()
  render(<CalendarTaskPopover taskId="t1" anchorRect={anchor} onDismiss={onDismiss} />)
  return { onDismiss }
}

describe('CalendarTaskPopover rejected writes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-04-29T10:00:00'))
    Object.defineProperty(window, 'api', {
      value: {
        tasks: { complete: completeMock, update: updateMock },
        notes: { get: vi.fn().mockResolvedValue(null) }
      },
      writable: true
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    completeMock.mockReset()
    updateMock.mockReset()
    toastMock.mockClear()
    toastMock.error.mockClear()
    mockSubtasks = []
  })

  it('names the failed save when a subtask toggle throws', async () => {
    mockSubtasks = [{ id: 'sub-1', title: 'Draft outline', completedAt: null }]
    completeMock.mockRejectedValue(new Error())
    renderPopover()

    await userEvent.click(within(screen.getByRole('list')).getByLabelText(/mark done/i))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Could not save task'))
  })

  it('keeps the popover open and names the failed reschedule when it throws', async () => {
    updateMock.mockRejectedValue(new Error())
    const { onDismiss } = renderPopover()

    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Could not reschedule task'))
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('keeps the popover open and names the failed due-date removal when it throws', async () => {
    updateMock.mockRejectedValue(new Error())
    const { onDismiss } = renderPopover()

    await userEvent.click(screen.getByRole('button', { name: /more actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /remove due date/i }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Could not remove due date'))
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('shows the thrown message when the failure carries one', async () => {
    updateMock.mockRejectedValue(new Error('disk full'))
    renderPopover()

    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('disk full'))
  })
})
