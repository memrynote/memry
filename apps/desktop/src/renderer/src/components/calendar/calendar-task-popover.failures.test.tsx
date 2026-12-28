import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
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
  sourceNoteId: 'note-1',
  completedAt: null as string | null,
  archivedAt: null,
  createdAt: '2026-04-01T00:00:00Z',
  modifiedAt: '2026-04-01T00:00:00Z',
  tags: [] as string[]
}

vi.mock('@/hooks/use-task', () => ({
  useTask: (id: string | null) => ({ data: id === 't1' ? mockTask : null, isLoading: false })
}))
vi.mock('@/hooks/use-subtasks', () => ({ useSubtasks: () => ({ data: [], isLoading: false }) }))
vi.mock('@/hooks/use-project', () => ({
  useProject: () => ({ data: { id: 'p1', name: 'memrynote' } })
}))
vi.mock('@/hooks/use-notes-query', () => ({ useNoteTagsQuery: () => ({ tags: [] }) }))
vi.mock('@/contexts/tasks', () => ({ useTasksOptional: () => ({ projects: [] }) }))
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: vi.fn() }),
  useTabActions: () => ({ openTab: vi.fn() })
}))
vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: vi.fn() })
}))

const tasksServiceMock = vi.hoisted(() => ({ complete: vi.fn(), uncomplete: vi.fn() }))
vi.mock('@/services/tasks-service', () => ({ tasksService: tasksServiceMock }))
const notesServiceMock = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/services/notes-service', () => ({ notesService: notesServiceMock }))

const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

import { CalendarTaskPopover } from './calendar-task-popover'

const anchor = { x: 100, y: 100, width: 80, height: 22 }

function renderPopover(): { onDismiss: ReturnType<typeof vi.fn> } {
  const onDismiss = vi.fn()
  render(<CalendarTaskPopover taskId="t1" anchorRect={anchor} onDismiss={onDismiss} />)
  return { onDismiss }
}

describe('CalendarTaskPopover thrown undo and open-note', () => {
  beforeEach(() => {
    tasksServiceMock.complete.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    tasksServiceMock.complete.mockReset()
    tasksServiceMock.uncomplete.mockReset()
    notesServiceMock.get.mockReset()
    toastMock.mockClear()
    toastMock.error.mockClear()
  })

  it('names the failed save when Undo after Complete throws', async () => {
    tasksServiceMock.uncomplete.mockRejectedValue(new Error())
    renderPopover()

    await userEvent.click(screen.getByRole('button', { name: /complete/i }))
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('Task completed', expect.anything()))
    const options = toastMock.mock.calls[0][1] as { action: { onClick: () => void } }
    options.action.onClick()

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Could not save task'))
    expect(tasksServiceMock.uncomplete).toHaveBeenCalledWith('t1')
  })

  it('keeps the popover open and names the failure when opening the source note throws', async () => {
    notesServiceMock.get.mockRejectedValue(new Error('vault locked'))
    const { onDismiss } = renderPopover()

    await userEvent.click(screen.getByRole('button', { name: /more actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /source note/i }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('vault locked'))
    expect(notesServiceMock.get).toHaveBeenCalledWith('note-1')
    expect(onDismiss).not.toHaveBeenCalled()
  })
})
