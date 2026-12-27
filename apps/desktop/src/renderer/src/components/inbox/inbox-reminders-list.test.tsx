import { render, screen, fireEvent } from '@testing-library/react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { InboxItemListItem } from '@memry/contracts/inbox-api'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'

import { InboxRemindersList } from './inbox-reminders-list'
import type { ReminderPanelEntry } from '@/lib/reminder-panel'
import { setActiveLocale } from '@/lib/active-locale'
import { getClockFormatPref, setClockFormatPref } from '@/lib/time-format'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

function snoozedItem(over: Partial<InboxItemListItem> = {}): InboxItemListItem {
  return {
    id: 'i1',
    type: 'link',
    title: 'tweet draft',
    content: null,
    createdAt: new Date('2026-06-10T00:00:00.000Z'),
    thumbnailUrl: null,
    sourceUrl: null,
    tags: [],
    isStale: false,
    processingStatus: 'complete',
    ...over
  }
}

const upcomingTask: ReminderPanelEntry = {
  kind: 'reminder-target',
  key: 'r-task',
  timeMs: Date.parse('2026-06-20T09:00:00.000Z'),
  time: new Date('2026-06-20T09:00:00.000Z'),
  nav: { targetType: 'task', targetId: 'task-1', targetTitle: 'Ship release notes' }
}

const upcomingSnoozed: ReminderPanelEntry = {
  kind: 'inbox-item',
  key: 'i-snooze',
  timeMs: Date.parse('2026-06-14T09:00:00.000Z'),
  time: new Date('2026-06-14T09:00:00.000Z'),
  item: snoozedItem()
}

const pastNote: ReminderPanelEntry = {
  kind: 'reminder-target',
  key: 'p-note',
  timeMs: Date.parse('2026-06-10T09:00:00.000Z'),
  time: new Date('2026-06-10T09:00:00.000Z'),
  nav: { targetType: 'note', targetId: 'note-1', targetTitle: 'Q3 planning' },
  inboxItemId: 'fired-1'
}

describe('InboxRemindersList', () => {
  const originalClock = getClockFormatPref()

  afterEach(() => {
    setActiveLocale(FALLBACK_LOCALE)
    setClockFormatPref(originalClock)
    vi.restoreAllMocks()
  })

  it('renders upcoming entries with their titles', () => {
    render(
      <InboxRemindersList
        panel={{ upcoming: [upcomingTask, upcomingSnoozed], past: [] }}
        onOpen={vi.fn()}
      />
    )
    expect(screen.getByText('Ship release notes')).toBeInTheDocument()
    expect(screen.getByText('tweet draft')).toBeInTheDocument()
  })

  it('calls onOpen with the clicked entry', () => {
    const onOpen = vi.fn()
    render(<InboxRemindersList panel={{ upcoming: [upcomingTask], past: [] }} onOpen={onOpen} />)
    fireEvent.click(screen.getByText('Ship release notes'))
    expect(onOpen).toHaveBeenCalledWith(upcomingTask)
  })

  it('renders the past section when there are past entries', () => {
    render(
      <InboxRemindersList panel={{ upcoming: [upcomingTask], past: [pastNote] }} onOpen={vi.fn()} />
    )
    expect(screen.getByText('Q3 planning')).toBeInTheDocument()
    expect(screen.getByText('reminder.panelPast')).toBeInTheDocument()
  })

  it('shows the empty message and no past section when both groups are empty', () => {
    render(<InboxRemindersList panel={{ upcoming: [], past: [] }} onOpen={vi.fn()} />)
    expect(screen.getByText('reminder.panelEmpty')).toBeInTheDocument()
    expect(screen.queryByText('reminder.panelPast')).not.toBeInTheDocument()
  })

  it('formats upcoming times in the app language, not the OS locale', () => {
    setActiveLocale('tr')
    render(<InboxRemindersList panel={{ upcoming: [upcomingTask], past: [] }} onOpen={vi.fn()} />)
    const row = screen.getByText('Ship release notes').closest('button') as HTMLButtonElement
    expect(row.textContent).toContain('Haz')
    expect(row.textContent).not.toContain('Jun')
  })

  it('matches 12h/24h uncached output, survives invalid dates, and reuses cached Intl across rows', () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return new OriginalDateTimeFormat(...args)
    })

    const date = new Date(2026, 6, 20, 15, 45)
    const manyEntries: ReminderPanelEntry[] = Array.from({ length: 50 }, (_, i) => ({
      kind: 'reminder-target',
      key: `r-${i}`,
      timeMs: date.getTime() + i * 60_000,
      time: new Date(date.getTime() + i * 60_000),
      nav: { targetType: 'task', targetId: `t-${i}`, targetTitle: `Task ${i}` }
    }))

    setActiveLocale('en')
    setClockFormatPref('24h')
    const { rerender } = render(
      <InboxRemindersList panel={{ upcoming: manyEntries, past: [] }} onOpen={vi.fn()} />
    )
    const expected24 = date.toLocaleDateString('en', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: false
    })
    expect(screen.getByText('Task 0').closest('button')?.textContent).toContain(expected24)

    const callsAfterWarmup = spy.mock.calls.length
    rerender(<InboxRemindersList panel={{ upcoming: manyEntries, past: [] }} onOpen={vi.fn()} />)
    expect(spy.mock.calls.length).toBe(callsAfterWarmup)

    // Invalid date degrades cleanly to 'Invalid Date' instead of throwing
    const invalidEntry: ReminderPanelEntry = {
      kind: 'reminder-target',
      key: 'r-invalid',
      timeMs: Number.NaN,
      time: new Date(Number.NaN),
      nav: { targetType: 'task', targetId: 't-invalid', targetTitle: 'Broken reminder' }
    }
    rerender(<InboxRemindersList panel={{ upcoming: [invalidEntry], past: [] }} onOpen={vi.fn()} />)
    expect(screen.getByText('Broken reminder').closest('button')?.textContent).toContain(
      'Invalid Date'
    )
  })
})
