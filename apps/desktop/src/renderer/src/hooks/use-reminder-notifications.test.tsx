import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, renderHook, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { useReminderNotifications } from './use-reminder-notifications'

const commands = vi.hoisted(() => ({
  reminderGet: vi.fn(),
  calendarDismissEventAlert: vi.fn().mockResolvedValue(null),
  calendarSnoozeEventAlert: vi.fn().mockResolvedValue(null)
}))
type Handler = (event: { payload: unknown }) => void
const handlers = vi.hoisted(() => new Map<string, Handler>())
const events = vi.hoisted(() => {
  const event = (name: string) => ({
    listen: vi.fn((handler: Handler) => {
      handlers.set(name, handler)
      return Promise.resolve(() => {
        if (handlers.get(name) === handler) handlers.delete(name)
      })
    })
  })
  return {
    reminderDueEvent: event('due'),
    reminderClickedEvent: event('clicked'),
    calendarEventAlertDueEvent: event('calendar-alert-due'),
    calendarEventAlertClickedEvent: event('calendar-alert-clicked')
  }
})
vi.mock('../../../generated/bindings', () => ({ commands, events }))

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn(), dismiss: vi.fn() })
)
vi.mock('sonner', () => ({ toast }))
const openTab = vi.hoisted(() => vi.fn())
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab }),
  useTabActions: () => ({ openTab })
}))
vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, args?: { date?: string; minutes?: number }) => {
      if (key === 'reminder.due') return `Due ${args?.date}`
      if (key === 'alert.startsInMinutes') return `Starts in ${args?.minutes} min`
      return key
    }
  })
}))
vi.mock('@/lib/format-task-due', () => ({
  formatTaskDue: ({ dueDate, dueTime }: { dueDate: string; dueTime?: string }) => ({
    label: `${dueDate} ${dueTime}`,
    isOverdue: false
  })
}))
const snoozeMutate = vi.hoisted(() => vi.fn())
// A new mutation object on every render, as TanStack's `useMutation` returns.
vi.mock('@/hooks/use-reminders', () => ({
  useDismissReminder: () => ({ mutate: vi.fn() }),
  useSnoozeReminder: () => ({ mutate: snoozeMutate })
}))

const view = {
  id: 'rem_1',
  targetType: 'journal',
  targetId: '2026-03-20',
  remindAt: '2026-03-20T09:00:00.000Z',
  anchorId: null,
  highlightText: null,
  highlightStart: null,
  highlightEnd: null,
  title: 'Call back',
  note: null,
  status: 'triggered',
  triggeredAt: '2026-03-20T09:00:01.000Z',
  dismissedAt: null,
  snoozedUntil: null,
  createdAt: '2026-03-20T08:00:00.000Z',
  modifiedAt: '2026-03-20T08:00:00.000Z',
  targetTitle: '2026-03-20',
  targetExists: true,
  highlightExists: null
}

beforeEach(() => {
  handlers.clear()
  vi.clearAllMocks()
})

describe('useReminderNotifications', () => {
  it('shows the toast of a due reminder whose read-back finishes after a re-render', async () => {
    let answer: (value: typeof view) => void = () => undefined
    commands.reminderGet.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { rerender } = renderHook(() => useReminderNotifications())
    await waitFor(() => expect(handlers.has('due')).toBe(true))

    handlers.get('due')?.({
      payload: {
        reminders: [{ id: 'rem_1', targetType: 'journal', targetId: '2026-03-20' }],
        count: 1
      }
    })
    rerender()
    answer(view)

    // The target's name leads; the reminder's own title moves to the description (#7200).
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        '2026-03-20',
        expect.objectContaining({ description: 'Call back' })
      )
    )
  })

  it('names the task and says when it is due and in which project (#7200)', async () => {
    commands.reminderGet.mockResolvedValue({
      ...view,
      id: 'rem_2',
      targetType: 'task',
      targetId: 'task-1',
      title: 'Heads up',
      targetTitle: 'Pay rent',
      projectId: 'p1',
      targetDueDate: '2026-12-08',
      targetDueTime: '14:00',
      projectName: 'Home'
    })
    renderHook(() => useReminderNotifications())
    await waitFor(() => expect(handlers.has('due')).toBe(true))

    handlers.get('due')?.({
      payload: { reminders: [{ id: 'rem_2', targetType: 'task', targetId: 'task-1' }], count: 1 }
    })

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Pay rent',
        expect.objectContaining({ description: 'Due 2026-12-08 14:00 · Home · Heads up' })
      )
    )
  })

  it('offers quick 15m snooze on reminder toast', async () => {
    commands.reminderGet.mockResolvedValue(view)
    renderHook(() => useReminderNotifications())
    await waitFor(() => expect(handlers.has('due')).toBe(true))

    handlers.get('due')?.({
      payload: {
        reminders: [{ id: 'rem_1', targetType: 'journal', targetId: '2026-03-20' }],
        count: 1
      }
    })

    await waitFor(() => expect(toast).toHaveBeenCalled())
    const opts = toast.mock.calls[0][1] as {
      id?: string
      cancel?: { label: string; onClick: () => void }
    }
    expect(opts.id).toBe('reminder-rem_1')
    expect(opts.cancel?.label).toBe('toast.reminderSnooze15m')
    opts.cancel?.onClick()
    expect(snoozeMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rem_1', snoozeUntil: expect.any(String) })
    )
  })

  it('shows calendar event alert toast with View, Snooze, and Dismiss actions and navigates on click', async () => {
    const user = userEvent.setup()
    renderHook(() => useReminderNotifications())
    await waitFor(() =>
      expect(handlers.has('calendar-alert-due') && handlers.has('calendar-alert-clicked')).toBe(
        true
      )
    )

    handlers.get('calendar-alert-due')?.({
      payload: {
        alerts: [
          {
            alertKey: 'event:ev-1:2026-03-20T10:00:00.000Z:15',
            sourceType: 'event',
            eventId: 'ev-1',
            title: 'Design review',
            startAt: '2026-03-20T10:00:00.000Z',
            endAt: '2026-03-20T11:00:00.000Z',
            isAllDay: false,
            location: 'Room 4',
            minutesBefore: 15,
            isRepeat: false
          }
        ]
      }
    })

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Design review',
        expect.objectContaining({ id: 'calendar-alert-event:ev-1:2026-03-20T10:00:00.000Z:15' })
      )
    )

    const opts = toast.mock.calls[0][1] as {
      description: ReactNode
      action: { label: string; onClick: () => void }
    }
    opts.action.onClick()
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'calendar',
        viewState: expect.objectContaining({ focusCalendarEventId: 'ev-1' })
      })
    )

    const { getByRole } = render(<>{opts.description}</>)
    await user.click(getByRole('button', { name: 'alert.snooze' }))
    expect(commands.calendarSnoozeEventAlert).toHaveBeenCalledWith(
      'event:ev-1:2026-03-20T10:00:00.000Z:15',
      expect.any(Number)
    )

    await user.click(getByRole('button', { name: 'alert.dismiss' }))
    expect(commands.calendarDismissEventAlert).toHaveBeenCalledWith(
      'event:ev-1:2026-03-20T10:00:00.000Z:15'
    )

    openTab.mockClear()
    handlers.get('calendar-alert-clicked')?.({
      payload: {
        alertKey: 'event:ev-2:2026-03-20T12:00:00.000Z:5',
        sourceType: 'event',
        eventId: 'ev-2',
        startAt: '2026-03-20T12:00:00.000Z'
      }
    })
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'calendar',
        viewState: expect.objectContaining({ focusCalendarEventId: 'ev-2' })
      })
    )
  })
})
