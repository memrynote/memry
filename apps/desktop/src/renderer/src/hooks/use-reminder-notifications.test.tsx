import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, renderHook } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { ReminderWithTarget } from '@/services/reminder-service'
import type {
  CalendarEventAlertClickedEvent,
  CalendarEventAlertDueEvent
} from '@memry/contracts/calendar-api'
import { useReminderNotifications } from './use-reminder-notifications'

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn(), dismiss: vi.fn() })
)
const openTab = vi.hoisted(() => vi.fn())
const dismissMutate = vi.hoisted(() => vi.fn())
const snoozeMutate = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({ toast }))
vi.mock('@/contexts/tabs', () => ({ useTabs: () => ({ openTab }) }))
vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, args?: { date?: string; minutes?: number }) => {
      if (key === 'reminder.due') return `Due ${args?.date}`
      if (key === 'alert.startsInMinutes') return `Starts in ${args?.minutes} min`
      return key
    }
  })
}))
vi.mock('@/hooks/use-reminders', () => ({
  useDismissReminder: () => ({ mutate: dismissMutate }),
  useSnoozeReminder: () => ({ mutate: snoozeMutate })
}))
vi.mock('@/lib/format-task-due', () => ({
  formatTaskDue: ({ dueDate, dueTime }: { dueDate: string; dueTime?: string }) => ({
    label: `${dueDate} ${dueTime}`,
    isOverdue: false
  })
}))

const reminder: ReminderWithTarget = {
  id: 'rem_1',
  targetType: 'task',
  targetId: 'task-1',
  remindAt: '2026-12-08T09:00:00.000Z',
  anchorId: null,
  highlightText: null,
  highlightStart: null,
  highlightEnd: null,
  title: 'Heads up',
  note: null,
  status: 'pending',
  triggeredAt: null,
  dismissedAt: null,
  snoozedUntil: null,
  createdAt: '2026-12-01T08:00:00.000Z',
  modifiedAt: '2026-12-01T08:00:00.000Z',
  targetTitle: 'Pay rent',
  targetExists: true,
  projectId: 'p1',
  targetDueDate: '2026-12-08',
  targetDueTime: '14:00',
  projectName: 'Home'
}

let onDue: (event: { reminders: ReminderWithTarget[]; count: number }) => void = () => undefined
let onCalendarAlertDue: (event: CalendarEventAlertDueEvent) => void = () => undefined
let onCalendarAlertClicked: (event: CalendarEventAlertClickedEvent) => void = () => undefined

const dismissEventAlert = vi.fn().mockResolvedValue({ success: true })
const snoozeEventAlert = vi.fn().mockResolvedValue({ success: true })

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(window, {
    api: {
      onReminderDue: (callback: typeof onDue) => {
        onDue = callback
        return () => undefined
      },
      onReminderClicked: () => () => undefined,
      onCalendarEventAlertDue: (callback: typeof onCalendarAlertDue) => {
        onCalendarAlertDue = callback
        return () => undefined
      },
      onCalendarEventAlertClicked: (callback: typeof onCalendarAlertClicked) => {
        onCalendarAlertClicked = callback
        return () => undefined
      },
      calendar: {
        dismissEventAlert,
        snoozeEventAlert
      }
    }
  })
})

describe('useReminderNotifications', () => {
  it('names the task and says when it is due and in which project (#7200)', () => {
    renderHook(() => useReminderNotifications())

    onDue({ reminders: [reminder], count: 1 })

    expect(toast).toHaveBeenCalledWith(
      'Pay rent',
      expect.objectContaining({ description: 'Due 2026-12-08 14:00 · Home · Heads up' })
    )
  })

  it('offers View, Snooze 15m, and Dismiss actions on reminder toasts', () => {
    renderHook(() => useReminderNotifications())
    onDue({ reminders: [reminder], count: 1 })

    const actionNode = (toast.mock.calls[0][1] as { action: ReactElement }).action
    render(actionNode)

    fireEvent.click(screen.getByText('toast.reminderSnooze15m'))
    expect(snoozeMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rem_1', snoozeUntil: expect.any(String) })
    )

    fireEvent.click(screen.getByText('toast.reminderDismiss'))
    expect(dismissMutate).toHaveBeenCalledWith('rem_1')
  })

  it('shows calendar event alert toast with View, Snooze 5m, and Dismiss actions', () => {
    const startAt = new Date(Date.now() + 15 * 60_000).toISOString()
    renderHook(() => useReminderNotifications())

    onCalendarAlertDue({
      count: 1,
      alerts: [
        {
          alertKey: 'cal_alert:event:evt-1:2026-06-01T10:00:00.000Z:15',
          sourceType: 'event',
          eventId: 'evt-1',
          title: 'Design sync',
          startAt,
          endAt: null,
          isAllDay: false,
          location: 'Zoom',
          minutesBefore: 15
        }
      ]
    })

    expect(toast).toHaveBeenCalledWith(
      'Design sync',
      expect.objectContaining({ description: 'Starts in 15 min · Zoom' })
    )

    const actionNode = (toast.mock.calls[0][1] as { action: ReactElement }).action
    render(actionNode)

    fireEvent.click(screen.getByText('toast.reminderSnooze5m'))
    expect(snoozeEventAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        alertKey: 'cal_alert:event:evt-1:2026-06-01T10:00:00.000Z:15',
        snoozeUntil: expect.any(String)
      })
    )

    fireEvent.click(screen.getByText('toast.reminderDismiss'))
    expect(dismissEventAlert).toHaveBeenCalledWith({
      alertKey: 'cal_alert:event:evt-1:2026-06-01T10:00:00.000Z:15'
    })
  })

  it('navigates to Calendar tab focused on the event when calendar alert notification is clicked', () => {
    renderHook(() => useReminderNotifications())

    onCalendarAlertClicked({
      alert: {
        alertKey: 'cal_alert:event:evt-42:2026-06-15T10:00:00.000Z:10',
        sourceType: 'event',
        eventId: 'evt-42',
        title: 'Roadmap review',
        startAt: '2026-06-15T10:00:00.000Z',
        endAt: '2026-06-15T11:00:00.000Z',
        isAllDay: false,
        location: null,
        minutesBefore: 10
      }
    })

    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'calendar',
        path: '/calendar',
        viewState: expect.objectContaining({
          focusCalendarEventId: 'evt-42',
          focusDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          focusedAt: expect.any(Number)
        })
      })
    )
  })
})
