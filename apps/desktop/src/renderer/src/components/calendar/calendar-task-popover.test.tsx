import { commands } from '../../../../generated/bindings'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  repeatConfig: null as { frequency: string; interval: number; endType: string } | null,
  repeatFrom: null,
  sourceNoteId: null as string | null,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-04-01T00:00:00Z',
  modifiedAt: '2026-04-01T00:00:00Z',
  tags: [] as string[]
}
let mockSubtasks: Array<{ id: string; title: string; completedAt: string | null }> = []

vi.mock('@/hooks/use-task', () => ({
  useTask: (id: string | null) => ({
    data: id === 't1' ? mockTask : null,
    isLoading: false
  })
}))
vi.mock('@/hooks/use-subtasks', () => ({
  useSubtasks: () => ({ data: mockSubtasks, isLoading: false })
}))
vi.mock('@/hooks/use-project', () => ({
  useProject: () => ({ data: { id: 'p1', name: 'memrynote' } })
}))
vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({ tags: [{ tag: 'focus', color: 'rose' }] })
}))
vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: () => ({
    projects: [
      {
        id: 'p1',
        name: 'memrynote',
        statuses: [
          { id: 'p-todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
          {
            id: 'p-progress',
            name: 'In Progress',
            color: '#3b82f6',
            type: 'in_progress',
            order: 1
          },
          { id: 'p-done', name: 'Done', color: '#10b981', type: 'done', order: 2 }
        ]
      }
    ]
  })
}))

const openTabMock = vi.fn()
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: openTabMock }),
  useTabActions: () => ({ openTab: openTabMock })
}))

const openSidebarItemMock = vi.fn()
vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: openSidebarItemMock })
}))

const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

import { CalendarTaskPopover } from './calendar-task-popover'

const completeMock = vi.mocked(commands.tasksComplete)
const uncompleteMock = vi.mocked(commands.tasksUncomplete)
const updateMock = vi.mocked(commands.tasksUpdate)

const baseAnchor = { x: 100, y: 100, width: 80, height: 22 }

describe('CalendarTaskPopover', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-04-29T10:00:00'))
    completeMock.mockResolvedValue({ success: true, task: null, nextOccurrence: null })
    uncompleteMock.mockResolvedValue({ success: true, task: null })
    updateMock.mockResolvedValue({ success: true, task: null })
  })

  afterEach(() => {
    vi.useRealTimers()
    openTabMock.mockClear()
    openSidebarItemMock.mockClear()
    mockTask.sourceNoteId = null
    mockTask.repeatConfig = null
    mockTask.tags = []
    mockSubtasks = []
  })

  it('renders title and due', () => {
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)
    expect(screen.getByText('Hello')).toBeInTheDocument()
    expect(screen.getByTestId('due-row')).toHaveTextContent(/Tomorrow/)
    expect(screen.getByRole('img', { name: /status: to do/i })).toBeInTheDocument()
    expect(screen.getByText('Task · memrynote')).toBeInTheDocument()
  })

  it('picks a done status from the header, completes the task, and offers undo', async () => {
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Status: To Do. Click to change.' }))
    await userEvent.click(await screen.findByText('Done'))

    await waitFor(() => expect(toastMock).toHaveBeenCalled())
    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1', statusId: 'p-done' })
    )
    expect(completeMock).not.toHaveBeenCalled()
    const [, options] = toastMock.mock.calls.at(-1) as [string, { action: { onClick: () => void } }]
    options.action.onClick()
    expect(uncompleteMock).toHaveBeenCalledWith('t1')
  })

  it('completes with Ctrl+Enter and opens the task with Enter', async () => {
    const onDismiss = vi.fn()
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={onDismiss} />)
    const card = screen.getByTestId('calendar-task-popover')

    fireEvent.keyDown(card, { key: 'Enter' })
    expect(openTabMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'tasks' }))

    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true })
    expect(completeMock).toHaveBeenCalledWith({ id: 't1' })
  })

  it('keeps the status icon read-only', async () => {
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)
    await userEvent.click(screen.getByRole('img', { name: /status: to do/i }))
    expect(screen.queryByRole('option', { name: /in progress/i })).not.toBeInTheDocument()
    expect(updateMock).not.toHaveBeenCalled()
    expect(completeMock).not.toHaveBeenCalled()
  })

  it('Open task opens the tasks tab filtered to the task project on the All tab', async () => {
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /^open task$/i }))
    expect(openTabMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tasks',
        viewState: {
          openTaskId: 't1',
          selectedProjectId: 'p1',
          activeInternalTab: 'all',
          activeTab: 'all'
        }
      })
    )
  })

  it('Pick date & time opens the tasks tab filtered to the task project on the All tab', async () => {
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /pick date.*time/i }))
    expect(openTabMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tasks',
        viewState: {
          openTaskId: 't1',
          selectedProjectId: 'p1',
          activeInternalTab: 'all',
          activeTab: 'all'
        }
      })
    )
  })

  it('Escape calls onDismiss', async () => {
    const onDismiss = vi.fn()
    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={onDismiss} />)
    await userEvent.keyboard('{Escape}')
    expect(onDismiss).toHaveBeenCalled()
  })

  it('clicking a tag drills the sidebar and keeps the popover open', async () => {
    mockTask.tags = ['#focus']
    try {
      const onDismiss = vi.fn()
      render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={onDismiss} />)
      await userEvent.click(screen.getByText('focus'))
      expect(openSidebarItemMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'tag', entityId: 'focus', color: 'rose' })
      )
      expect(onDismiss).not.toHaveBeenCalled()
    } finally {
      mockTask.tags = []
    }
  })

  it('toggles subtasks and reschedules or clears due dates', async () => {
    const onDismiss = vi.fn()
    mockSubtasks = [
      { id: 'sub-1', title: 'Draft outline', completedAt: null },
      { id: 'sub-2', title: 'Send review', completedAt: '2026-04-29T12:00:00Z' }
    ]

    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={onDismiss} />)

    const subtaskList = within(screen.getByRole('list'))
    await userEvent.click(subtaskList.getByLabelText(/mark done/i))
    expect(completeMock).toHaveBeenCalledWith({ id: 'sub-1' })

    await userEvent.click(subtaskList.getByLabelText(/mark not done/i))
    expect(uncompleteMock).toHaveBeenCalledWith('sub-2')

    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    await waitFor(() => expect(onDismiss).toHaveBeenCalled())
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }))

    await userEvent.click(screen.getByRole('button', { name: /more actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /remove due date/i }))
    expect(updateMock).toHaveBeenCalledWith({ id: 't1', dueDate: null, dueTime: null })
  })

  it('logs failed task actions without dismissing the popover', async () => {
    const onDismiss = vi.fn()
    mockSubtasks = [{ id: 'sub-1', title: 'Draft outline', completedAt: null }]
    completeMock.mockRejectedValueOnce(new Error('nope'))
    updateMock.mockRejectedValueOnce(new Error('nope'))

    render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={onDismiss} />)

    await userEvent.click(within(screen.getByRole('list')).getByLabelText(/mark done/i))
    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    await Promise.resolve()

    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('opens source notes and ignores missing task data', async () => {
    const onDismiss = vi.fn()
    mockTask.sourceNoteId = 'note-1'
    vi.mocked(commands.notesGet).mockResolvedValueOnce({
      created: 0,
      modified: 0,
      tags: [],
      headerTags: [],
      aliases: [],
      frontmatter: {},
      emoji: null,
      iconColor: null,
      localOnly: false,
      wordCount: 0,
      properties: {},
      sizeClass: 'note',
      largeFile: null,
      contentOmitted: false,
      content: '',
      id: 'note-1',
      title: 'Source note',
      path: '/source.md'
    })

    const { rerender } = render(
      <CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={onDismiss} />
    )

    await userEvent.click(screen.getByRole('button', { name: /more actions/i }))
    await userEvent.click(screen.getByRole('menuitem', { name: /source note/i }))
    await waitFor(() =>
      expect(openTabMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'note',
          title: 'Source note',
          entityId: 'note-1'
        })
      )
    )
    expect(onDismiss).toHaveBeenCalled()

    rerender(<CalendarTaskPopover taskId="missing" anchorRect={baseAnchor} onDismiss={vi.fn()} />)
    expect(screen.queryByTestId('calendar-task-popover')).not.toBeInTheDocument()
  })

  it('covers repeat summary variants', () => {
    for (const frequency of ['daily', 'weekly', 'monthly', 'yearly'] as const) {
      mockTask.repeatConfig = { frequency, interval: 1, endType: 'never' }
      const { unmount } = render(
        <CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />
      )
      expect(screen.getByTestId('calendar-task-popover')).toBeInTheDocument()
      unmount()
    }
  })

  describe('due picker', () => {
    const pickerPanel = (): HTMLElement => {
      const panel = document.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]')
      if (!panel) throw new Error('due picker is not open')
      return panel
    }
    const openPicker = async (name: RegExp) => {
      await userEvent.click(screen.getByRole('button', { name }))
      return await screen.findByLabelText('Time')
    }

    it('edits date and time of the task row', async () => {
      render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)

      const timeInput = await openPicker(/change due date and time/i)
      expect(within(pickerPanel()).getByRole('button', { name: 'Next month' })).toBeInTheDocument()
      fireEvent.change(timeInput, { target: { value: '16:30' } })
      await waitFor(() => expect(updateMock).toHaveBeenCalledWith({ id: 't1', dueTime: '16:30' }))

      await userEvent.click(screen.getByRole('button', { name: 'Clear time' }))
      await waitFor(() => expect(updateMock).toHaveBeenCalledWith({ id: 't1', dueTime: null }))

      await userEvent.click(within(pickerPanel()).getByText(/next week/i))
      await waitFor(() =>
        expect(updateMock).toHaveBeenCalledWith({ id: 't1', dueDate: '2026-05-04' })
      )
    })

    it('shows a failed due change instead of swallowing it', async () => {
      updateMock.mockResolvedValueOnce({ success: false, task: null, error: 'Task is locked' })
      render(<CalendarTaskPopover taskId="t1" anchorRect={baseAnchor} onDismiss={vi.fn()} />)

      fireEvent.change(await openPicker(/change due date and time/i), {
        target: { value: '16:30' }
      })
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Task is locked'))
    })

    it('edits only the series time on a future occurrence', async () => {
      render(
        <CalendarTaskPopover
          taskId="t1"
          occurrenceDate="2026-05-07"
          anchorRect={baseAnchor}
          onDismiss={vi.fn()}
        />
      )
      expect(screen.getByTestId('due-row')).toHaveTextContent(/07\.05\.2026|5\/7\/2026|May 7/)

      const timeInput = await openPicker(/change time/i)
      expect(screen.getByText(/applies to every repeat/i)).toBeInTheDocument()
      // No date controls: the occurrence's day belongs to the series.
      const panel = within(pickerPanel())
      expect(panel.queryByText(/next week/i)).not.toBeInTheDocument()
      expect(panel.queryByRole('button', { name: 'Next month' })).not.toBeInTheDocument()

      fireEvent.change(timeInput, { target: { value: '08:15' } })
      await waitFor(() => expect(updateMock).toHaveBeenCalledWith({ id: 't1', dueTime: '08:15' }))

      await userEvent.click(screen.getByRole('button', { name: 'Clear time' }))
      await waitFor(() => expect(updateMock).toHaveBeenCalledWith({ id: 't1', dueTime: null }))
      for (const [input] of updateMock.mock.calls) expect(input).not.toHaveProperty('dueDate')
    })
  })
})
