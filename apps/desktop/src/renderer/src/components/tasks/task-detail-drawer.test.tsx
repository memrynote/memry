import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { i18n as I18nInstance } from 'i18next'
import type { ReactElement, ReactNode } from 'react'
import { MotionConfig } from 'motion/react'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TaskDetailDrawer, type TaskDetailDrawerProps } from './task-detail-drawer'
import type { Task, Priority, RepeatConfig } from '@/data/task-model'
import type { Project, Status } from '@/data/tasks-data'

import { getNoteListItem, notesService } from '@/services/notes-service'
import { canvasService } from '@/services/canvas-service'
import { searchService } from '@/services/search-service'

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

const canvasSummary = (id: string, title: string | null, icon: string | null = null) => ({
  id,
  title,
  icon,
  folder: null,
  createdAt: 0,
  updatedAt: 0
})

const noteSearchGroup = (id: string, title: string) => ({
  groups: [
    {
      type: 'note',
      totalInGroup: 1,
      results: [
        {
          id,
          type: 'note',
          title,
          snippet: '',
          score: 1,
          normalizedScore: 1,
          matchType: 'title',
          modifiedAt: '2026-01-01T00:00:00.000Z',
          metadata: { type: 'note', path: `${id}.md`, tags: [], emoji: null }
        }
      ]
    }
  ],
  totalCount: 1,
  queryTimeMs: 1
})

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => ({ isOpen: false, width: 320 })
}))

vi.mock('@/components/tasks/task-reminder-button', () => ({
  TaskReminderButton: () => null
}))

// BlockNote can't mount in jsdom; stub the description editor with a textarea.
vi.mock('@/components/tasks/task-description-editor', () => ({
  TaskDescriptionEditor: ({
    initialContent,
    onContentChange,
    placeholder
  }: {
    initialContent: string | null
    onContentChange?: (markdown: string) => void
    placeholder?: string
  }) => (
    <textarea
      placeholder={placeholder}
      defaultValue={initialContent ?? ''}
      onChange={(event) => onContentChange?.(event.target.value)}
    />
  )
}))

// TagAutocomplete fetches its own tag data (useAllTags/useTags).
// The drawer only cares that it wires tags/onTagsChange through
// to the drawer's update handler, so stub it here — its own behavior is
// covered by tag-autocomplete.test.tsx.
vi.mock('@/components/filing/tag-autocomplete', () => ({
  TagAutocomplete: ({
    tags,
    onTagsChange,
    variant
  }: {
    tags: string[]
    onTagsChange: (tags: string[]) => void
    variant?: string
  }) => (
    <div data-variant={variant}>
      <span data-testid="tag-autocomplete-tags">{tags.join(',')}</span>
      <button type="button" onClick={() => onTagsChange([...tags, 'new-tag'])}>
        Add tags
      </button>
    </div>
  )
}))

vi.mock('@/features/tag-fields/tasks/TaskFieldGroup', () => ({ TaskFieldGroups: () => null }))

let i18nEn: I18nInstance

function renderWithI18n(ui: ReactElement) {
  // The drawer's Activity section reads through react-query, so the tree needs
  // a client. Retries off so a failed IPC stub surfaces immediately instead of
  // being retried past the test's timeout.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } }
  })
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18nEn}>{children}</I18nextProvider>
    </QueryClientProvider>
  )
  return render(ui, { wrapper: Wrapper })
}

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

const statuses: Status[] = [
  { id: 'todo', name: 'To Do', color: '#6B7280', type: 'todo', order: 0 },
  { id: 'in-progress', name: 'In Progress', color: '#F59E0B', type: 'in_progress', order: 1 },
  { id: 'done', name: 'Done', color: '#10B981', type: 'done', order: 2 }
]

const project: Project = {
  id: 'project-1',
  name: 'Test Project',
  color: '#6366F1',
  statuses,
  isArchived: false,
  description: '',
  icon: 'folder',
  isDefault: false,
  createdAt: new Date(2026, 0, 1),
  taskCount: 0
}

const createTask = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1',
  title: 'Test Task',
  description: '',
  projectId: 'project-1',
  statusId: 'todo',
  priority: 'medium',
  dueDate: new Date('2026-04-15'),
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  tags: [],
  parentId: null,
  subtaskIds: [],
  createdAt: new Date('2026-01-01'),
  completedAt: null,
  archivedAt: null,
  ...overrides
})

const project2: Project = {
  id: 'project-2',
  name: 'Work',
  color: '#EF4444',
  statuses: [
    { id: 'w-todo', name: 'Backlog', color: '#6B7280', type: 'todo', order: 0 },
    { id: 'w-done', name: 'Shipped', color: '#10B981', type: 'done', order: 1 }
  ],
  isArchived: false,
  description: '',
  icon: 'folder',
  isDefault: false,
  createdAt: new Date(2026, 0, 1),
  taskCount: 0
}

const defaultProps: TaskDetailDrawerProps = {
  task: createTask(),
  isOpen: true,
  onClose: vi.fn(),
  tasks: [],
  projects: [project, project2],
  onToggleComplete: vi.fn(),
  onUpdateTask: vi.fn(),
  onAddSubtask: vi.fn()
}

describe('TaskDetailDrawer — editable properties', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the task drawer at the default 266px width', () => {
    renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

    const drawer = screen.getByRole('complementary')
    expect(drawer).toHaveStyle({ width: '266px' })
    expect(drawer.firstElementChild).toHaveStyle({ width: '266px' })
  })

  it('fades in without sliding when the app reduces motion', () => {
    // #given the app's Reduce motion setting, which reaches components as this MotionConfig
    renderWithI18n(
      <MotionConfig reducedMotion="always">
        <TaskDetailDrawer {...defaultProps} />
      </MotionConfig>
    )

    // #then the drawer starts where it ends: no sideways offset to slide in from
    expect(screen.getByRole('complementary').style.transform).toBe('')
  })

  it('offers Open in Tasks only where the host provides it', () => {
    const { rerender } = renderWithI18n(<TaskDetailDrawer {...defaultProps} />)
    expect(screen.queryByRole('button', { name: 'Open in Tasks' })).not.toBeInTheDocument()

    const onOpenInTasks = vi.fn()
    rerender(<TaskDetailDrawer {...defaultProps} onOpenInTasks={onOpenInTasks} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open in Tasks' }))
    expect(onOpenInTasks).toHaveBeenCalledTimes(1)
  })

  describe('status editing', () => {
    it('renders InteractiveStatusBadge with current status', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const statusBtn = screen.getByRole('button', { name: /status:.*click to change/i })
      expect(statusBtn).toBeInTheDocument()
    })

    it('calls onUpdateTask with new statusId when status changed', async () => {
      const user = userEvent.setup()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const statusBtn = screen.getByRole('button', { name: /status:.*click to change/i })
      await user.click(statusBtn)

      const inProgressOption = screen.getByText('In Progress')
      await user.click(inProgressOption)

      expect(defaultProps.onUpdateTask).toHaveBeenCalledWith('task-1', {
        statusId: 'in-progress'
      })
    })
  })

  describe('priority editing', () => {
    it('renders InteractivePriorityBadge with current priority', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const priorityBtn = screen.getByRole('button', { name: /priority:.*click to change/i })
      expect(priorityBtn).toBeInTheDocument()
    })

    it('renders priority badge even when priority is none', () => {
      renderWithI18n(
        <TaskDetailDrawer {...defaultProps} task={createTask({ priority: 'none' as Priority })} />
      )

      const priorityBtn = screen.getByRole('button', { name: /priority:.*click to change/i })
      expect(priorityBtn).toBeInTheDocument()
    })

    it('calls onUpdateTask with new priority when changed', async () => {
      const user = userEvent.setup()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const priorityBtn = screen.getByRole('button', { name: /priority:.*click to change/i })
      await user.click(priorityBtn)

      const highOption = screen.getByText('High')
      await user.click(highOption)

      expect(defaultProps.onUpdateTask).toHaveBeenCalledWith('task-1', {
        priority: 'high'
      })
    })
  })

  describe('tag editing', () => {
    it('renders TagAutocomplete with the task current tags', () => {
      renderWithI18n(
        <TaskDetailDrawer {...defaultProps} task={createTask({ tags: ['work', 'urgent'] })} />
      )

      expect(screen.getByTestId('tag-autocomplete-tags')).toHaveTextContent('work,urgent')
    })

    it('calls onUpdateTask with new tags when tags changed', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          onUpdateTask={onUpdateTask}
          task={createTask({ tags: ['work'] })}
        />
      )

      await user.click(screen.getByRole('button', { name: 'Add tags' }))

      expect(onUpdateTask).toHaveBeenCalledWith('task-1', { tags: ['work', 'new-tag'] })
      // Tags sit in the property rail, not as their own labelled section.
      expect(screen.getByTestId('tag-autocomplete-tags').parentElement).toHaveAttribute(
        'data-variant',
        'row'
      )
    })
  })

  it('sets a start date through the date picker', async () => {
    renderWithI18n(<TaskDetailDrawer {...defaultProps} />)
    await userEvent.click(screen.getByRole('button', { name: /start:.*click to change/i }))
    await userEvent.click(screen.getByRole('button', { name: /^Tomorrow/ }))
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    tomorrow.setHours(0, 0, 0, 0)
    expect(defaultProps.onUpdateTask).toHaveBeenCalledWith('task-1', { startDate: tomorrow })
  })

  describe('due date editing', () => {
    it('renders InteractiveDueDateBadge with current date', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const dueDateBtn = screen.getByRole('button', { name: /^due .*\. change due date$/i })
      expect(dueDateBtn).toBeInTheDocument()
    })

    it('renders due date badge even when no due date set', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} task={createTask({ dueDate: null })} />)

      const dueDateBtn = screen.getByRole('button', { name: /^due .*\. change due date$/i })
      expect(dueDateBtn).toBeInTheDocument()
    })
  })

  // The badges only ever render an absolute date, so "Apr 15" alone never says
  // whether that is tomorrow or next month (#1861).
  describe('relative date hints', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 3, 13, 10, 0))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('shows how far away the due date is', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      expect(screen.getByText('in 2 days')).toBeInTheDocument()
    })

    it('shows how late an overdue task is', () => {
      renderWithI18n(
        <TaskDetailDrawer {...defaultProps} task={createTask({ dueDate: new Date(2026, 3, 10) })} />
      )

      expect(screen.getByText('3 days overdue')).toBeInTheDocument()
    })

    it('reads a past start date as elapsed rather than overdue', () => {
      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask({ dueDate: null, startDate: new Date(2026, 3, 10) })}
        />
      )

      expect(screen.getByText('3 days ago')).toBeInTheDocument()
      expect(screen.queryByText('3 days overdue')).not.toBeInTheDocument()
    })

    it('drops both hints once the task is completed', () => {
      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask({
            startDate: new Date(2026, 3, 10),
            completedAt: new Date(2026, 3, 12)
          })}
        />
      )

      expect(screen.queryByText('in 2 days')).not.toBeInTheDocument()
      expect(screen.queryByText('3 days ago')).not.toBeInTheDocument()
    })

    it('says nothing when there is no date at all', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} task={createTask({ dueDate: null })} />)

      expect(screen.queryByText(/^in \d/)).not.toBeInTheDocument()
      expect(screen.queryByText(/overdue$/)).not.toBeInTheDocument()
    })

    // No label column: the date text itself says which date it is.
    it('names each date in its trigger text, and the date kind when empty', () => {
      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask({ dueDate: null, startDate: new Date(2026, 3, 10) })}
        />
      )

      expect(screen.getByText(/^Starts /)).toBeInTheDocument()
      expect(screen.getByText('Due Date')).toBeInTheDocument()
    })
  })

  describe('title editing', () => {
    it('renders editable input with task title', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const titleInput = screen.getByPlaceholderText('Task name')
      expect(titleInput).toBeInTheDocument()
      expect(titleInput).toHaveValue('Test Task')
    })

    it('calls onUpdateTask with title update on typing', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onUpdateTask={onUpdateTask} />)

      const titleInput = screen.getByPlaceholderText('Task name')
      await user.type(titleInput, 'X')

      expect(onUpdateTask).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({ title: expect.any(String) })
      )
    })

    it('drops a blank title edit rather than sending it to tasks:update', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onUpdateTask={onUpdateTask} />)

      const titleInput = screen.getByPlaceholderText('Task name')
      await user.clear(titleInput)

      expect(onUpdateTask).not.toHaveBeenCalled()
    })
  })

  describe('description editing', () => {
    it('renders textarea even when description is empty', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} task={createTask({ description: '' })} />)

      const textarea = screen.getByPlaceholderText('Add a description…')
      expect(textarea).toBeInTheDocument()
      expect(textarea).toHaveValue('')
    })

    it('renders textarea with existing description', () => {
      renderWithI18n(
        <TaskDetailDrawer {...defaultProps} task={createTask({ description: 'Some notes here' })} />
      )

      const textarea = screen.getByPlaceholderText('Add a description…')
      expect(textarea).toHaveValue('Some notes here')
    })

    it('calls onUpdateTask with description update on typing', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onUpdateTask={onUpdateTask} />)

      const textarea = screen.getByPlaceholderText('Add a description…')
      await user.type(textarea, 'H')

      // Persistence is debounced, so wait for the update to flush.
      await waitFor(() =>
        expect(onUpdateTask).toHaveBeenCalledWith(
          'task-1',
          expect.objectContaining({ description: expect.any(String) })
        )
      )
    })
  })

  describe('project editing', () => {
    it('renders interactive project badge in properties grid', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const projectBtn = screen.getByRole('button', { name: /project:.*click to change/i })
      expect(projectBtn).toBeInTheDocument()
    })

    it('shows project name and color indicator', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const projectBtn = screen.getByRole('button', { name: /project:.*click to change/i })
      expect(projectBtn).toBeInTheDocument()
      expect(screen.getByText('Test Project')).toBeInTheDocument()
    })

    it('calls onUpdateTask with new projectId when project changed', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onUpdateTask={onUpdateTask} />)

      const projectBtn = screen.getByRole('button', { name: /project:.*click to change/i })
      await user.click(projectBtn)

      const workOption = screen.getByText('Work')
      await user.click(workOption)

      expect(onUpdateTask).toHaveBeenCalledWith('task-1', { projectId: 'project-2' })
    })

    it('names the project row via its tooltip instead of a visible label', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      expect(screen.getByTitle('Project')).toBeInTheDocument()
      expect(screen.queryByText('Project')).not.toBeInTheDocument()
    })
  })

  describe('repeat row', () => {
    it('shows an Add repeat row for a non-repeating task', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      expect(screen.getByTitle('Repeat')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /add repeat/i })).toBeInTheDocument()
    })

    it('renders repeat info for repeating task', () => {
      const repeatConfig: RepeatConfig = {
        frequency: 'weekly',
        interval: 1,
        daysOfWeek: [1],
        endType: 'never',
        completedCount: 2,
        createdAt: new Date('2026-01-01')
      }
      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask({ isRepeating: true, repeatConfig })}
        />
      )

      const trigger = screen.getByRole('button', { name: /^repeat:/i })
      expect(screen.queryByRole('button', { name: /stop repeating/i })).not.toBeInTheDocument()

      // Edit and Stop live behind the rule, not as standing buttons.
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
      expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument()
      expect(screen.getByRole('menuitem', { name: 'Stop repeating' })).toBeInTheDocument()
    })

    it('sits in the property rail, before sub-issues', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      const repeatRow = screen.getByTitle('Repeat')
      const subIssuesHeading = screen.getByText('Sub-issues')

      const result = repeatRow.compareDocumentPosition(subIssuesHeading)
      const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING
      expect(result & FOLLOWING).toBe(FOLLOWING)
    })
  })

  describe('delete task', () => {
    it('renders delete button when onDeleteTask is provided', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onDeleteTask={vi.fn()} />)

      const deleteBtn = screen.getByRole('button', { name: /delete task/i })
      expect(deleteBtn).toBeInTheDocument()
    })

    it('does not render delete button when onDeleteTask is not provided', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} />)

      expect(screen.queryByRole('button', { name: /delete task/i })).not.toBeInTheDocument()
    })

    it('shows confirmation dialog when delete button clicked', async () => {
      const user = userEvent.setup()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onDeleteTask={vi.fn()} />)

      await user.click(screen.getByRole('button', { name: /delete task/i }))

      expect(screen.getByText('Delete task?')).toBeInTheDocument()
      expect(
        screen.getByText('“Test Task” will be permanently deleted. This action cannot be undone.')
      ).toBeInTheDocument()
    })

    it('calls onDeleteTask with task id when deletion confirmed', async () => {
      const user = userEvent.setup()
      const onDeleteTask = vi.fn()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onDeleteTask={onDeleteTask} />)

      await user.click(screen.getByRole('button', { name: /delete task/i }))
      await user.click(screen.getByRole('button', { name: /^delete task$/i }))

      expect(onDeleteTask).toHaveBeenCalledWith('task-1')
    })

    it('does not call onDeleteTask when cancel is clicked', async () => {
      const user = userEvent.setup()
      const onDeleteTask = vi.fn()
      renderWithI18n(<TaskDetailDrawer {...defaultProps} onDeleteTask={onDeleteTask} />)

      await user.click(screen.getByRole('button', { name: /delete task/i }))
      await user.click(screen.getByRole('button', { name: /cancel/i }))

      expect(onDeleteTask).not.toHaveBeenCalled()
    })
  })

  describe('linked notes', () => {
    const mockNoteItem = {
      id: 'note-1',
      title: 'My Note',
      emoji: '📝',
      iconColor: null,
      path: 'note-1.md',
      created: new Date(),
      modified: new Date(),
      tags: [],
      wordCount: 0,
      fileType: 'markdown' as const
    } satisfies NonNullable<Awaited<ReturnType<typeof getNoteListItem>>>

    it('shows emoji instead of NoteIcon when note has emoji', async () => {
      vi.mocked(getNoteListItem).mockResolvedValueOnce(mockNoteItem)

      renderWithI18n(
        <TaskDetailDrawer {...defaultProps} task={createTask({ linkedNoteIds: ['note-1'] })} />
      )

      const emoji = await screen.findByText('📝')
      expect(emoji).toBeInTheDocument()
      expect(notesService.get).not.toHaveBeenCalled()
    })

    it('labels note links as related items', () => {
      renderWithI18n(<TaskDetailDrawer {...defaultProps} task={createTask()} />)

      expect(screen.getByText('Related')).toBeInTheDocument()
      // Empty reads as the add row itself, not a separate empty-state line.
      expect(screen.getByRole('button', { name: 'Add related item' })).toBeInTheDocument()
      expect(screen.queryByText('Linked Notes')).not.toBeInTheDocument()
    })

    it('shows remove button on hover and removes note when clicked', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      vi.mocked(getNoteListItem).mockResolvedValueOnce(mockNoteItem)

      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          onUpdateTask={onUpdateTask}
          task={createTask({ linkedNoteIds: ['note-1'] })}
        />
      )

      await screen.findByText('My Note')

      const removeBtn = screen.getByRole('button', { name: /remove related item/i })
      await user.click(removeBtn)

      expect(onUpdateTask).toHaveBeenCalledWith('task-1', { linkedNoteIds: [] })
    })

    it('calls onNoteClick when linked note row is clicked', async () => {
      const user = userEvent.setup()
      const onNoteClick = vi.fn()
      vi.mocked(getNoteListItem).mockResolvedValueOnce(mockNoteItem)

      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          onNoteClick={onNoteClick}
          task={createTask({ linkedNoteIds: ['note-1'] })}
        />
      )

      const noteRow = await screen.findByRole('button', { name: /remove related item/i })
      const row = noteRow.closest('[role="button"]')!
      await user.click(row)

      expect(onNoteClick).toHaveBeenCalledWith('note-1')
    })

    it('searches notes, links a selected note, removes fallback-note rows, and supports keyboard open', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      const onNoteClick = vi.fn()
      vi.mocked(getNoteListItem).mockRejectedValueOnce(new Error('missing note'))
      vi.mocked(notesService.list).mockResolvedValue({
        notes: [
          { id: 'note-2', title: 'Second Note', emoji: null },
          { id: 'note-3', title: 'Third Note', emoji: 'T' }
        ]
      } as never)
      vi.mocked(searchService.query).mockResolvedValue(
        noteSearchGroup('note-3', 'Third Note') as never
      )

      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask({ linkedNoteIds: ['note-1'] })}
          onUpdateTask={onUpdateTask}
          onNoteClick={onNoteClick}
        />
      )

      await screen.findByText('Loading…')
      fireEvent.keyDown(screen.getByText('Loading…').closest('[role="button"]')!, { key: 'Enter' })
      expect(onNoteClick).toHaveBeenCalledWith('note-1')

      await user.click(screen.getByRole('button', { name: /add related item/i }))
      await screen.findByPlaceholderText('Search related…')
      await user.type(screen.getByPlaceholderText('Search related…'), 'third')
      await user.click(await screen.findByText('Third Note'))

      expect(onUpdateTask).toHaveBeenCalledWith('task-1', {
        linkedNoteIds: ['note-1', 'note-3']
      })
    })

    it('lists notes and canvases together in the related picker', async () => {
      const user = userEvent.setup()
      vi.mocked(notesService.list).mockResolvedValue({
        notes: [{ id: 'note-2', title: 'Second Note', emoji: null }]
      } as never)
      vi.mocked(canvasService.list).mockResolvedValue({
        canvases: [canvasSummary('canvas-1', 'Sprint Canvas')]
      } as never)

      renderWithI18n(<TaskDetailDrawer {...defaultProps} task={createTask()} />)

      await user.click(screen.getByRole('button', { name: /add related item/i }))

      expect(await screen.findByText('Second Note')).toBeInTheDocument()
      expect(await screen.findByText('Sprint Canvas')).toBeInTheDocument()
    })

    it('links a canvas from the picker and opens the canvas when its row is clicked', async () => {
      const user = userEvent.setup()
      const onUpdateTask = vi.fn()
      const onCanvasClick = vi.fn()
      vi.mocked(canvasService.list).mockResolvedValue({
        canvases: [canvasSummary('canvas-1', 'Sprint Canvas')]
      } as never)

      const { rerender } = renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask()}
          onUpdateTask={onUpdateTask}
          onCanvasClick={onCanvasClick}
        />
      )

      await user.click(screen.getByRole('button', { name: /add related item/i }))
      await user.click(await screen.findByText('Sprint Canvas'))

      expect(onUpdateTask).toHaveBeenCalledWith('task-1', { linkedCanvasIds: ['canvas-1'] })

      rerender(
        <TaskDetailDrawer
          {...defaultProps}
          task={createTask({ linkedCanvasIds: ['canvas-1'] })}
          onUpdateTask={onUpdateTask}
          onCanvasClick={onCanvasClick}
        />
      )

      const canvasRow = (await screen.findByText('Sprint Canvas')).closest('[role="button"]')!
      await user.click(canvasRow)

      expect(onCanvasClick).toHaveBeenCalledWith('canvas-1', 'Sprint Canvas')
    })
  })

  describe('subtasks and keyboard dismissal', () => {
    it('adds subtasks, toggles existing subtasks, and handles Escape states', async () => {
      const user = userEvent.setup()
      const onAddSubtask = vi.fn()
      const onToggleComplete = vi.fn()
      const onClose = vi.fn()
      vi.mocked(notesService.list).mockResolvedValueOnce({ notes: [] } as never)
      const parentTask = createTask({ subtaskIds: ['sub-1'] })
      const subtask = createTask({
        id: 'sub-1',
        title: 'Existing subtask',
        statusId: 'done',
        completedAt: new Date('2026-05-10')
      })

      renderWithI18n(
        <TaskDetailDrawer
          {...defaultProps}
          onAddSubtask={onAddSubtask}
          onToggleComplete={onToggleComplete}
          onClose={onClose}
          tasks={[parentTask, subtask]}
          task={parentTask}
        />
      )

      await user.click(screen.getByText('Existing subtask'))
      expect(onToggleComplete).toHaveBeenCalledWith('sub-1')

      await user.click(screen.getByRole('button', { name: /add sub-issue/i }))
      const subtaskInput = screen.getByPlaceholderText('Add sub-issue…')
      await user.type(subtaskInput, 'New subtask{enter}')
      expect(onAddSubtask).toHaveBeenCalledWith('task-1', 'New subtask')

      await user.click(screen.getByRole('button', { name: /add related item/i }))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByPlaceholderText('Search related…')).not.toBeInTheDocument()

      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onClose).toHaveBeenCalled()
    })

    it('Escape in the sub-issue input cancels the add without closing the drawer', async () => {
      const user = userEvent.setup()
      const onClose = vi.fn()
      renderWithI18n(
        <TaskDetailDrawer {...defaultProps} onAddSubtask={vi.fn()} onClose={onClose} />
      )

      await user.click(screen.getByRole('button', { name: /add sub-issue/i }))
      await user.type(screen.getByPlaceholderText('Add sub-issue…'), 'draft{Escape}')

      expect(screen.queryByPlaceholderText('Add sub-issue…')).not.toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })
  })
})
