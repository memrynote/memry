import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@tests/utils/render'
import { InboxListView } from './inbox-list-view'
import type * as ReactQueryModule from '@tanstack/react-query'
import type { ReminderPanelEntry } from '@/lib/reminder-panel'

// Opening a fired reminder row marks its inbox item viewed. A failed write must be
// logged with the item id and must not stop the target tab from opening.

const mocks = vi.hoisted(() => ({
  markViewed: vi.fn(),
  openTab: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn()
}))

const firedReminder: ReminderPanelEntry = {
  kind: 'reminder-target',
  key: 'task:task-7:1',
  timeMs: 1,
  time: new Date(1),
  nav: { targetType: 'task', targetId: 'task-7', targetTitle: 'Pay rent', projectId: 'p-1' },
  inboxItemId: 'inbox-reminder-1'
}

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: mocks.logError,
    warn: mocks.logWarn,
    info: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactQueryModule>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: mocks.openTab }),
  useTabActions: () => ({ openTab: mocks.openTab }),
  useTabActionsOptional: () => null
}))

vi.mock('@/hooks/use-inbox', () => ({
  inboxKeys: { lists: () => ['inbox', 'list'] },
  useInboxList: () => ({ items: [], isLoading: false, error: null, refetch: vi.fn() }),
  useInboxItem: () => ({ item: null, isLoading: false }),
  useArchiveInboxItem: () => ({ mutateAsync: vi.fn() }),
  useBulkArchiveInboxItems: () => ({ mutateAsync: vi.fn() }),
  useFileInboxItem: () => ({ mutateAsync: vi.fn() }),
  useInboxStats: () => ({ stats: { processedToday: 0, processedThisWeek: 0, currentStreak: 0 } })
}))

vi.mock('@/services/inbox-service', () => ({
  inboxService: { markViewed: mocks.markViewed }
}))

// The list and detail panel are not rendered in the reminders view; stub their heavy imports.
vi.mock('@/components/list-view', () => ({ ListView: () => null }))
vi.mock('@/components/inbox-detail', () => ({ InboxDetailPanel: () => null }))

vi.mock('@/hooks/use-inbox-reminders-panel', () => ({
  useInboxRemindersPanel: () => ({ upcoming: [], past: [], upcomingCount: 0, isLoading: false })
}))

vi.mock('@/components/inbox/inbox-reminders-list', () => ({
  InboxRemindersList: ({ onOpen }: { onOpen: (entry: ReminderPanelEntry) => void }) => (
    <button type="button" onClick={() => onOpen(firedReminder)}>
      Open fired reminder
    </button>
  )
}))

function openFiredReminder(): void {
  renderWithProviders(<InboxListView selectedTypes={new Set()} showSnoozedItems />)
  fireEvent.click(screen.getByRole('button', { name: 'Open fired reminder' }))
}

const taskTab = expect.objectContaining({
  type: 'tasks',
  viewState: expect.objectContaining({ openTaskId: 'task-7' })
})

describe('InboxListView fired reminder open', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('opens the target and logs the item id when markViewed rejects', async () => {
    const failure = new Error('inboxMarkViewed failed')
    mocks.markViewed.mockRejectedValue(failure)

    openFiredReminder()

    expect(mocks.markViewed).toHaveBeenCalledWith('inbox-reminder-1')
    expect(mocks.openTab).toHaveBeenCalledWith(taskTab)
    await waitFor(() =>
      expect(mocks.logWarn).toHaveBeenCalledWith(
        expect.stringContaining('inbox-reminder-1'),
        failure
      )
    )
  })

  it('opens the target and logs the item id and error when markViewed answers success:false', async () => {
    mocks.markViewed.mockResolvedValue({ success: false, error: 'item not found' })

    openFiredReminder()

    expect(mocks.openTab).toHaveBeenCalledWith(taskTab)
    await waitFor(() =>
      expect(mocks.logWarn).toHaveBeenCalledWith(
        expect.stringMatching(/inbox-reminder-1.*item not found/)
      )
    )
  })
})
