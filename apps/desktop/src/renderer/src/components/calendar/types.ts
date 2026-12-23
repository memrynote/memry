import type { CalendarEventRemindersRecord } from '@memry/contracts/calendar-api'
import type { CalendarEventColor } from '@memry/contracts/calendar-colors'

export interface CalendarEventDraft {
  title: string
  description: string
  isAllDay: boolean
  startAt: string
  endAt: string
  /** M2: Google calendar this event should be pushed to. Null = fall through to default. */
  targetCalendarId: string | null
  /** Create mode only: project to link the event to once it has an id. */
  projectId: string | null
  color: CalendarEventColor | null
  /** Event popup reminders (null = none). */
  reminders: CalendarEventRemindersRecord | null
  /**
   * The RRULE body the event repeats by, null for a single event. Left out
   * where the form offers no Repeat row: an edited occurrence of a series,
   * and canvas cards.
   */
  rrule?: string | null
}

export interface AnchorRect {
  x: number
  y: number
  width: number
  height: number
}
