import { ipcMain } from 'electron'
import { CalendarChannels } from '@memry/contracts/ipc-channels'
import {
  DeleteCalendarEventOccurrenceSchema,
  GetEventRepeatSupportSchema,
  UpdateCalendarEventOccurrenceSchema,
  type CalendarDeleteResponse,
  type CalendarEventMutationResponse,
  type CalendarEventRepeatSupport
} from '@memry/contracts/calendar-api'
import { mapCalendarEvent } from '../calendar/calendar-event-record'
import { deleteEventOccurrence, updateEventOccurrence } from '../calendar/event-series'
import { getEventRepeatSupport } from '../calendar/event-repeat-support'
import { getMainI18n } from '../lib/main-i18n'
import { trackMainEvent } from '../telemetry/track'
import { trackCalendar } from './calendar-telemetry'
import { createValidatedHandler, withDb } from './validate'

/** #7731: edits and deletes that reach one, later, or all occurrences of a repeating event. */
export function registerCalendarEventSeriesHandlers(): void {
  ipcMain.handle(
    CalendarChannels.invoke.UPDATE_EVENT_OCCURRENCE,
    createValidatedHandler(
      UpdateCalendarEventOccurrenceSchema,
      withDb((db, input): CalendarEventMutationResponse => {
        const event = updateEventOccurrence(db, input)
        if (!event) {
          return {
            success: false,
            event: null,
            error: getMainI18n().t('errors:calendar.eventNotFound')
          }
        }
        trackCalendar('calendar_event_updated', `updated_${input.scope}`)
        return { success: true, event: mapCalendarEvent(event) }
      }, 'errors:calendar.updateEventFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.DELETE_EVENT_OCCURRENCE,
    createValidatedHandler(
      DeleteCalendarEventOccurrenceSchema,
      withDb((db, input): CalendarDeleteResponse => {
        if (!deleteEventOccurrence(db, input)) {
          return { success: false, error: getMainI18n().t('errors:calendar.eventNotFound') }
        }
        trackMainEvent('calendar_event_deleted', {
          surface: 'calendar',
          action: `deleted_${input.scope}`,
          source: 'calendar_page',
          result: 'success'
        })
        return { success: true }
      }, 'errors:calendar.deleteEventFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.GET_EVENT_REPEAT_SUPPORT,
    createValidatedHandler(
      GetEventRepeatSupportSchema,
      withDb(
        (db, input): CalendarEventRepeatSupport => getEventRepeatSupport(db, input),
        'errors:calendar.getRepeatSupportFailed'
      )
    )
  )
}

export function unregisterCalendarEventSeriesHandlers(): void {
  ipcMain.removeHandler(CalendarChannels.invoke.UPDATE_EVENT_OCCURRENCE)
  ipcMain.removeHandler(CalendarChannels.invoke.DELETE_EVENT_OCCURRENCE)
  ipcMain.removeHandler(CalendarChannels.invoke.GET_EVENT_REPEAT_SUPPORT)
}
