import { vi } from 'vitest'
import { commands, events } from '../../src/generated/bindings'
import { settingsService } from '@/services/settings-service'

function mockListener<T>(event: {
  listen: (
    handler: (event: { event: string; id: number; payload: T }) => void
  ) => Promise<() => void>
}) {
  const subscribe = vi.fn<(callback: (payload: T) => void) => () => void>().mockReturnValue(vi.fn())
  vi.spyOn(event, 'listen').mockImplementation(async (handler) =>
    subscribe((payload: T) => handler({ event: 'journal', id: 1, payload }))
  )
  return subscribe
}

export function mockJournalCommands() {
  return {
    getEntry: vi.spyOn(commands, 'journalGetEntry').mockResolvedValue(null),
    createEntry: vi.spyOn(commands, 'journalCreateEntry'),
    updateEntry: vi.spyOn(commands, 'journalUpdateEntry'),
    deleteEntry: vi.spyOn(commands, 'journalDeleteEntry'),
    getHeatmap: vi.spyOn(commands, 'journalGetHeatmap'),
    getMonthEntries: vi.spyOn(commands, 'journalGetMonthEntries'),
    getYearStats: vi.spyOn(commands, 'journalGetYearStats'),
    getDayContext: vi.spyOn(commands, 'journalGetDayContext'),
    getJournalSettings: vi.spyOn(settingsService, 'getJournalSettings').mockResolvedValue({
      defaultTemplate: null,
      weekdayTemplates: {},
      showSchedule: true,
      showTasks: true,
      showAIConnections: true,
      showStatsFooter: true,
      showOnThisDay: true,
      allYearsView: false
    }),
    onJournalEntryCreated: mockListener(events.journalEntryCreatedEvent),
    onJournalEntryUpdated: mockListener(events.journalEntryUpdatedEvent),
    onJournalEntryDeleted: mockListener(events.journalEntryDeletedEvent),
    onJournalExternalChange: mockListener(events.journalExternalChangeEvent),
    onJournalEventsDropped: mockListener(events.journalEventsDroppedEvent)
  }
}
