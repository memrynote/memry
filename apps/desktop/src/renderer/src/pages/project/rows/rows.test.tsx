import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TaskRow } from './task-row'
import { NoteRow } from './note-row'
import { FileRow } from './file-row'
import { EventRow, formatEventWhen } from './event-row'
import { formatRelative } from '../use-relative-time'
import type { Project } from '@/data/tasks-data'
import type { Task } from '@/data/task-model'
import type {
  ProjectLinkedEvent,
  ProjectLinkedFile,
  ProjectLinkedNote
} from '@memry/contracts/tasks-api'

// TaskTagsBadge resolves tag definitions through react-query; the rows here
// render outside a QueryClientProvider.
vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({ tags: [{ tag: 'sync', count: 1, color: 'cyan', icon: null }] })
}))

const project: Project = {
  id: 'p1',
  name: 'Hub',
  description: '',
  icon: 'folder',
  color: '#6366f1',
  statuses: [
    { id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
    { id: 'done', name: 'Done', color: '#10b981', type: 'done', order: 1 }
  ],
  isDefault: false,
  isArchived: false,
  createdAt: new Date('2026-03-02T00:00:00.000Z'),
  taskCount: 0
}

const task: Task = {
  id: 't1',
  title: 'Review sync conflict edge cases',
  description: '',
  projectId: 'p1',
  statusId: 'todo',
  priority: 'high',
  dueDate: new Date(Date.now() - 3 * 86_400_000),
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  tags: ['sync'],
  parentId: null,
  subtaskIds: [],
  createdAt: new Date('2026-03-02T00:00:00.000Z'),
  completedAt: null,
  archivedAt: null
}

const noop = (): void => {}

describe('TaskRow', () => {
  it('opens the task when the body is clicked', async () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <TaskRow
          task={task}
          project={project}
          onOpen={onOpen}
          onStatusChange={noop}
          onPriorityChange={noop}
        />
      </ul>
    )

    await userEvent.click(screen.getByRole('button', { name: /open task/i }))
    expect(onOpen).toHaveBeenCalledWith('t1')
  })

  it('does not open the task when the status control is clicked', async () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <TaskRow
          task={task}
          project={project}
          onOpen={onOpen}
          onStatusChange={noop}
          onPriorityChange={noop}
        />
      </ul>
    )

    await userEvent.click(screen.getByRole('button', { name: /^Status:/ }))
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('marks an overdue task with the destructive tone and shows its tag', () => {
    render(
      <ul>
        <TaskRow
          task={task}
          project={project}
          onOpen={noop}
          onStatusChange={noop}
          onPriorityChange={noop}
        />
      </ul>
    )

    expect(screen.getByText('sync')).toBeInTheDocument()
    expect(screen.getByText('3d late')).toHaveClass('text-destructive')
  })

  it('strikes through a task in a done status', () => {
    render(
      <ul>
        <TaskRow
          task={{ ...task, statusId: 'done' }}
          project={project}
          onOpen={noop}
          onStatusChange={noop}
          onPriorityChange={noop}
        />
      </ul>
    )

    expect(screen.getByText(task.title)).toHaveClass('line-through')
  })
})

describe('NoteRow', () => {
  const note: ProjectLinkedNote = {
    id: 'n1',
    title: 'Sync architecture decisions',
    emoji: null,
    // `useNowMinute` truncates now to the minute, so a timestamp exactly 2h old
    // reads as 119-and-a-bit minutes and floors to "1h". The extra minute keeps
    // the label off that boundary.
    modifiedAt: new Date(Date.now() - (2 * 3_600_000 + 60_000)).toISOString(),
    pinned: false
  }

  it('opens the note from the body and shows a relative time', async () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <NoteRow note={note} onOpen={onOpen} onIconChange={noop} />
      </ul>
    )

    expect(screen.getByText('2h')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /open note/i }))
    expect(onOpen).toHaveBeenCalledWith('n1')
  })

  it('renders an unpin control only when onUnpin is supplied', () => {
    const { rerender } = render(
      <ul>
        <NoteRow note={note} onOpen={noop} onIconChange={noop} />
      </ul>
    )
    expect(
      screen.queryByRole('button', { name: /remove .* from the overview/i })
    ).not.toBeInTheDocument()

    rerender(
      <ul>
        <NoteRow note={note} onOpen={noop} onIconChange={noop} onUnpin={noop} />
      </ul>
    )
    expect(screen.getByRole('button', { name: /remove .* from the overview/i })).toBeInTheDocument()
  })

  it('does not open the note when the icon picker is clicked', async () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <NoteRow note={note} onOpen={onOpen} onIconChange={noop} />
      </ul>
    )

    await userEvent.click(screen.getByRole('button', { name: /set icon for/i }))
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('renders the note icon badge with its saved iconColor', () => {
    const { container } = render(
      <ul>
        <NoteRow
          note={{ ...note, emoji: '🚀', iconColor: 'teal' }}
          onOpen={noop}
          onIconChange={noop}
          onColorChange={noop}
        />
      </ul>
    )

    const badge = container.querySelector('[data-icon-badge]')
    expect(badge).toBeInTheDocument()
    expect(badge).toHaveAttribute('data-icon-color', 'teal')
  })
})

describe('FileRow', () => {
  const file: ProjectLinkedFile = {
    id: 'f1',
    title: 'sync-flow-diagram.png',
    fileType: 'image',
    mimeType: 'image/png',
    fileSize: 1_258_291,
    modifiedAt: '2026-03-13T10:00:00.000Z'
  }

  it('shows the size chip and opens the file', async () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <FileRow file={file} onOpen={onOpen} />
      </ul>
    )

    expect(screen.getByText('1.2 MB')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /open file/i }))
    expect(onOpen).toHaveBeenCalledWith('f1')
  })

  it('omits the size chip when the size is unknown', () => {
    render(
      <ul>
        <FileRow file={{ ...file, fileSize: null }} onOpen={noop} />
      </ul>
    )
    expect(screen.queryByText(/\s(?:MB|KB|B)$/)).not.toBeInTheDocument()
  })
})

describe('EventRow', () => {
  const event: ProjectLinkedEvent = {
    id: 'e1',
    title: 'Sync architecture review',
    startAt: '2026-08-08T14:00:00.000Z',
    endAt: null,
    isAllDay: false
  }

  it('passes the whole event to onOpen so the caller can focus the day', async () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <EventRow event={event} onOpen={onOpen} />
      </ul>
    )

    await userEvent.click(screen.getByRole('button', { name: /open event/i }))
    expect(onOpen).toHaveBeenCalledWith(event)
  })

  it('omits the time for an all-day event', () => {
    const { container } = render(
      <ul>
        <EventRow event={{ ...event, isAllDay: true }} onOpen={noop} clockFormat="12h" />
      </ul>
    )
    expect(container.textContent).not.toContain('·')
  })

  it('matches uncached Intl.DateTimeFormat output across locales and clock formats while caching formatters', () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return new OriginalDateTimeFormat(...args)
    })

    try {
      const startAt = '2026-08-08T14:35:00.000Z'
      const startDate = new Date(startAt)
      const oldDate = new Date('2026-01-15T10:00:00.000Z')
      const nowMs = new Date('2026-08-08T12:00:00.000Z').getTime()

      for (const locale of ['en-US', 'tr-TR', 'de-DE', 'ja-JP'] as const) {
        const expectedDate = new OriginalDateTimeFormat(locale, {
          month: 'short',
          day: 'numeric'
        }).format(startDate)
        const expectedTime12 = new OriginalDateTimeFormat(locale, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        }).format(startDate)
        const expectedTime24 = new OriginalDateTimeFormat(locale, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: false
        }).format(startDate)
        const expectedOldRel = new OriginalDateTimeFormat(locale, {
          month: 'short',
          day: 'numeric'
        }).format(oldDate)

        // Warmup for this locale
        expect(formatEventWhen(startAt, true, locale, '12h')).toBe(expectedDate)
        expect(formatEventWhen(startAt, false, locale, '12h')).toBe(
          `${expectedDate} · ${expectedTime12}`
        )
        expect(formatEventWhen(startAt, false, locale, '24h')).toBe(
          `${expectedDate} · ${expectedTime24}`
        )
        expect(formatRelative(oldDate, locale, nowMs)).toBe(expectedOldRel)

        const callsAfterWarmup = spy.mock.calls.length
        for (let i = 0; i < 50; i++) {
          expect(formatEventWhen(startAt, false, locale, '12h')).toBe(
            `${expectedDate} · ${expectedTime12}`
          )
          expect(formatEventWhen(startAt, false, locale, '24h')).toBe(
            `${expectedDate} · ${expectedTime24}`
          )
          expect(formatRelative(oldDate, locale, nowMs)).toBe(expectedOldRel)
        }
        expect(spy.mock.calls.length).toBe(callsAfterWarmup)
      }
    } finally {
      spy.mockRestore()
    }
  })
})

describe('shared useNowMinute subscription in NoteRow', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shares a single minute interval across multiple recent rows and updates them on tick', () => {
    vi.useFakeTimers()
    const baseTime = new Date('2026-06-15T12:00:00.000Z').getTime()
    vi.setSystemTime(baseTime)
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')

    const freshNotes: ProjectLinkedNote[] = Array.from({ length: 10 }, (_, i) => ({
      id: `fresh-${i}`,
      title: `Fresh ${i}`,
      emoji: null,
      modifiedAt: new Date(baseTime - 5 * 60_000).toISOString(),
      pinned: false
    }))

    render(
      <ul>
        {freshNotes.map((n) => (
          <NoteRow key={n.id} note={n} onOpen={noop} onIconChange={noop} />
        ))}
      </ul>
    )

    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('5m')).toHaveLength(10)

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(screen.getAllByText('6m')).toHaveLength(10)
  })

  it('skips subscribing notes older than 7 days to the minute clock', () => {
    vi.useFakeTimers()
    const baseTime = new Date('2026-06-15T12:00:00.000Z').getTime()
    vi.setSystemTime(baseTime)
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')

    const oldNotes: ProjectLinkedNote[] = Array.from({ length: 10 }, (_, i) => ({
      id: `old-${i}`,
      title: `Old ${i}`,
      emoji: null,
      modifiedAt: new Date(baseTime - 15 * 86_400_000).toISOString(),
      pinned: false
    }))

    render(
      <ul>
        {oldNotes.map((n) => (
          <NoteRow key={n.id} note={n} onOpen={noop} onIconChange={noop} />
        ))}
      </ul>
    )

    expect(setIntervalSpy).not.toHaveBeenCalled()
  })
})
