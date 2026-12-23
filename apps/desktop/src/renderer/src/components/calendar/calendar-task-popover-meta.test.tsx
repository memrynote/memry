import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CalendarTaskPopoverMeta } from './calendar-task-popover-meta'
import type { Tag } from '@/components/note/tags-row'
import type { Status } from '@/data/tasks-data'
import { tagLabelColor } from '@/components/note/tags-row/tag-colors'

const NOW = new Date('2026-04-29T10:00:00')

const baseProps = {
  task: {
    dueDate: '2026-04-30',
    dueTime: '14:00',
    projectId: 'p1',
    priority: 0 as 0 | 1 | 2 | 3 | 4,
    statusId: 'todo'
  },
  tags: [] as Tag[],
  repeatSummary: null,
  description: null,
  now: NOW,
  isCompleted: false,
  onDateChange: vi.fn(),
  onTimeChange: vi.fn()
}

describe('CalendarTaskPopoverMeta', () => {
  it('renders the due pill', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} />)
    expect(screen.getByTestId('due-row')).toHaveTextContent(/Tomorrow/)
  })

  it('opens the date and time picker from the due pill of the task itself', async () => {
    const onDateChange = vi.fn()
    render(<CalendarTaskPopoverMeta {...baseProps} onDateChange={onDateChange} />)

    await userEvent.click(screen.getByTestId('due-row'))
    await userEvent.click(screen.getByRole('button', { name: /Today/ }))

    expect(onDateChange).toHaveBeenCalledWith(expect.any(Date))
  })

  it('offers only the series time on a future occurrence, shown on its own day', async () => {
    const onTimeChange = vi.fn()
    render(
      <CalendarTaskPopoverMeta
        {...baseProps}
        occurrenceDate="2026-05-07"
        onDateChange={null}
        onTimeChange={onTimeChange}
      />
    )
    expect(screen.getByTestId('due-row')).toHaveTextContent('07.05.2026')

    await userEvent.click(screen.getByTestId('due-row'))
    expect(screen.queryByRole('button', { name: /Today/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /clear time/i }))

    expect(onTimeChange).toHaveBeenCalledWith(null)
  })

  it('shows the task status as a read-only pill', () => {
    const statuses: Status[] = [
      { id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 }
    ]
    render(<CalendarTaskPopoverMeta {...baseProps} statuses={statuses} />)
    expect(screen.getByRole('img', { name: /status: to do/i })).toBeInTheDocument()
    expect(screen.getByTestId('status-row')).toHaveTextContent('To Do')
    expect(screen.queryByRole('button', { name: /status/i })).not.toBeInTheDocument()
  })

  it('hides the status pill when the project has no statuses', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} />)
    expect(screen.queryByTestId('status-row')).not.toBeInTheDocument()
  })

  it('hides recurrence when no summary', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} />)
    expect(screen.queryByTestId('recurrence-row')).not.toBeInTheDocument()
  })

  it('shows recurrence when provided', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} repeatSummary="Repeats weekly" />)
    expect(screen.getByTestId('recurrence-row')).toHaveTextContent('Repeats weekly')
  })

  it('hides priority when 0', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} />)
    expect(screen.queryByTestId('priority-row')).not.toBeInTheDocument()
  })

  it('renders priority when > 0', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} task={{ ...baseProps.task, priority: 2 }} />)
    expect(screen.getByTestId('priority-row')).toBeInTheDocument()
  })

  it('renders up to 3 tags then +N', () => {
    const tags: Tag[] = [
      { id: 'a', name: 'a', color: 'rose' },
      { id: 'b', name: 'b', color: 'sky' },
      { id: 'c', name: 'c', color: 'sage' },
      { id: 'd', name: 'd', color: 'stone' },
      { id: 'e', name: 'e', color: 'amber' }
    ]

    render(<CalendarTaskPopoverMeta {...baseProps} tags={tags} />)
    expect(screen.getByText('a')).toBeInTheDocument()
    expect(screen.getByText('b')).toBeInTheDocument()
    expect(screen.getByText('c')).toBeInTheDocument()
    expect(screen.queryByText('d')).not.toBeInTheDocument()
    expect(screen.getByText('+2')).toBeInTheDocument()
  })

  it('renders tags as colored tag chips', () => {
    render(
      <CalendarTaskPopoverMeta
        {...baseProps}
        tags={[{ id: 'focus', name: 'focus', color: 'rose' }]}
      />
    )
    expect(screen.getByText('focus')).toHaveStyle({ color: tagLabelColor('#E07888') })
  })

  it('hides description when empty', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} />)
    expect(screen.queryByTestId('description')).not.toBeInTheDocument()
  })

  it('renders description with line clamp class', () => {
    render(<CalendarTaskPopoverMeta {...baseProps} description="Some long text" />)
    expect(screen.getByTestId('description')).toHaveClass('line-clamp-3')
  })

  it('marks overdue with destructive style when past + not completed', () => {
    const props = {
      ...baseProps,
      task: { ...baseProps.task, dueDate: '2026-04-27' }
    }
    render(<CalendarTaskPopoverMeta {...props} />)
    expect(screen.getByTestId('due-row')).toHaveClass('text-destructive')
  })

  it('invokes onTagClick with the clicked tag', async () => {
    const onTagClick = vi.fn()
    const tag: Tag = { id: '#focus', name: 'focus', color: 'rose' }
    render(<CalendarTaskPopoverMeta {...baseProps} tags={[tag]} onTagClick={onTagClick} />)
    await userEvent.click(screen.getByText('focus'))
    expect(onTagClick).toHaveBeenCalledWith(tag)
  })
})
