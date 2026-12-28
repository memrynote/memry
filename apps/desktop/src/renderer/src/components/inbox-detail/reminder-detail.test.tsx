import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'

import { ReminderDetail } from './reminder-detail'
import { setActiveLocale } from '@/lib/active-locale'

const mocks = vi.hoisted(() => ({
  t: vi.fn((key: string) => key),
  openTab: vi.fn(),
  markViewed: vi.fn(() => Promise.resolve()),
  archive: vi.fn(() => Promise.resolve({ success: true })),
  snooze: vi.fn((): Promise<{ success: boolean; error?: string }> =>
    Promise.resolve({ success: true })
  ),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  invalidateQueries: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: mocks.t })
}))

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, info: vi.fn(), error: mocks.toastError }
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: mocks.openTab }),
  useTabActions: () => ({ openTab: mocks.openTab })
}))

vi.mock('@/services/inbox-service', () => ({
  inboxService: {
    markViewed: mocks.markViewed,
    snooze: mocks.snooze,
    archive: mocks.archive,
    undoArchive: vi.fn(() => Promise.resolve({ success: true }))
  }
}))

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries })
}))

vi.mock('@/hooks/use-inbox', () => ({
  inboxKeys: { lists: () => ['inbox', 'lists'], stats: () => ['inbox', 'stats'] }
}))

vi.mock('@/components/snooze/snooze-picker', () => ({
  SnoozePicker: () => null
}))

vi.mock('@/components/snooze/snooze-presets', () => ({
  inOneHour: () => new Date('2026-05-10T01:00:00.000Z'),
  tomorrow: () => new Date('2026-05-11T09:00:00.000Z'),
  nextWeek: () => new Date('2026-05-17T09:00:00.000Z')
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), debug: vi.fn(), warn: vi.fn() })
}))

const taskItem = {
  id: 'inbox_rem_1',
  type: 'reminder' as const,
  title: 'Ship release',
  content: null,
  viewedAt: null,
  metadata: {
    reminderId: 'rem-1',
    targetType: 'task' as const,
    targetId: 'task-9',
    targetTitle: 'Ship release',
    projectId: 'proj-2',
    remindAt: '2026-05-10T09:00:00.000Z'
  }
}

describe('ReminderDetail task navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('opens the Tasks tab with the task drawer when a task reminder source is clicked', () => {
    render(<ReminderDetail item={taskItem as never} />)

    // The title also heads the panel; the source is the row that navigates.
    fireEvent.click(screen.getByRole('button', { name: /Ship release/ }))

    expect(mocks.markViewed).toHaveBeenCalledWith('inbox_rem_1')
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tasks',
        path: '/tasks',
        viewState: expect.objectContaining({
          openTaskId: 'task-9',
          selectedProjectId: 'proj-2'
        })
      })
    )
  })

  it('renders a real middot separator, not a literal "&middot;" entity', () => {
    const { container } = render(<ReminderDetail item={taskItem as never} />)

    expect(container.textContent).toContain('·')
    expect(container.textContent).not.toContain('middot')
  })

  it('archives the reminder and toasts "Archived" when the Archive button is clicked', async () => {
    render(<ReminderDetail item={taskItem as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'reminder.archive' }))

    await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith('inbox_rem_1'))
    expect(mocks.markViewed).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining('Archived'),
      expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })
    )
  })
})

const journalItem = (targetId: string) => ({
  id: 'inbox_rem_2',
  type: 'reminder' as const,
  title: 'Journal prompt',
  content: null,
  viewedAt: null,
  metadata: {
    reminderId: 'rem-2',
    targetType: 'journal' as const,
    targetId,
    targetTitle: targetId,
    remindAt: '2026-05-10T09:00:00.000Z'
  }
})

describe('ReminderDetail journal navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("opens the reminder's own journal date, not today (#2071)", () => {
    render(<ReminderDetail item={journalItem('2026-05-10') as never} />)

    fireEvent.click(
      screen.getByText('reminder.journalTitle').closest('button') as HTMLButtonElement
    )

    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'journal',
        path: '/journal',
        viewState: { date: '2026-05-10' }
      })
    )
  })

  it('opens nothing and reports when the stored journal date is unusable', () => {
    render(<ReminderDetail item={journalItem('2026-02-31') as never} />)

    fireEvent.click(
      screen.getByText('reminder.journalTitle').closest('button') as HTMLButtonElement
    )

    expect(mocks.openTab).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('reminder.dataUnavailable')
  })
})

describe('ReminderDetail snooze', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('snoozes to the preset time and refreshes the inbox', async () => {
    render(<ReminderDetail item={taskItem as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'reminder.presetTomorrow' }))

    await waitFor(() => expect(mocks.invalidateQueries).toHaveBeenCalled())
    expect(mocks.snooze).toHaveBeenCalledWith({
      itemId: 'inbox_rem_1',
      snoozeUntil: '2026-05-11T09:00:00.000Z'
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('toasts the refusal and leaves the inbox as is when the snooze is refused', async () => {
    mocks.snooze.mockResolvedValueOnce({ success: false, error: 'Item not found' })
    render(<ReminderDetail item={taskItem as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'reminder.presetTomorrow' }))

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Item not found'))
    expect(mocks.invalidateQueries).not.toHaveBeenCalled()
  })

  it('toasts the generic failure when a refusal carries no reason', async () => {
    mocks.snooze.mockResolvedValueOnce({ success: false })
    render(<ReminderDetail item={taskItem as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'reminder.presetInOneHour' }))

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('toast.failedSnooze'))
    expect(mocks.invalidateQueries).not.toHaveBeenCalled()
  })

  it('toasts the failure when the snooze throws', async () => {
    mocks.snooze.mockRejectedValueOnce(new Error('ipc down'))
    render(<ReminderDetail item={taskItem as never} />)

    fireEvent.click(screen.getByRole('button', { name: 'reminder.presetNextWeek' }))

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('ipc down'))
    expect(mocks.invalidateQueries).not.toHaveBeenCalled()
  })
})

describe('ReminderDetail dates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    setActiveLocale(FALLBACK_LOCALE)
  })

  it('formats the trigger time in the app language, not the OS locale', () => {
    setActiveLocale('tr')
    const decemberItem = {
      ...taskItem,
      metadata: { ...taskItem.metadata, remindAt: '2026-12-10T09:00:00.000Z' }
    }
    const { container } = render(<ReminderDetail item={decemberItem as never} />)

    expect(container.textContent).toContain('Ara')
    expect(container.textContent).not.toContain('Dec')
  })

  it('formats the journal source date in the app language, not the OS locale', () => {
    setActiveLocale('tr')
    render(<ReminderDetail item={journalItem('2026-12-10') as never} />)

    expect(mocks.t).toHaveBeenCalledWith('reminder.journalTitle', {
      date: expect.stringContaining('Ara')
    })
    expect(mocks.t).not.toHaveBeenCalledWith('reminder.journalTitle', {
      date: expect.stringContaining('Dec')
    })
  })
})
