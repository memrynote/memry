import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { ReminderWithTarget } from '@/services/reminder-service'
import { useReminderNotifications } from './use-reminder-notifications'

const toast = vi.hoisted(() => Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/contexts/tabs', () => ({ useTabs: () => ({ openTab: vi.fn() }) }))
vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, args?: { date?: string }) =>
      key === 'reminder.due' ? `Due ${args?.date}` : key
  })
}))
vi.mock('@/hooks/use-reminders', () => ({ useDismissReminder: () => ({ mutate: vi.fn() }) }))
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

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(window, {
    api: {
      onReminderDue: (callback: typeof onDue) => {
        onDue = callback
        return () => undefined
      },
      onReminderClicked: () => () => undefined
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
})
