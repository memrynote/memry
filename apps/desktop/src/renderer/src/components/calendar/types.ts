import type { CalendarEventColor } from '@memry/contracts/calendar-colors'
import type { CalendarEventRemindersRecord } from '@memry/contracts/calendar-api'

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
  tags?: string[]
  tagsChanged?: boolean
  color: CalendarEventColor | null
  /** The RRULE body a repeating event carries (#7731); absent or null for a single event. */
  recurrenceRule?: string | null
  /** Event reminder configuration (popup overrides or default); absent or null = none. */
  reminders?: CalendarEventRemindersRecord | null
}

export interface AnchorRect {
  /** Grid cells can unmount and return as the calendar virtualizes columns. */
  view?: Element | null
  getElement?: () => Element | null
  getClipBounds?: () => DOMRect | undefined
  x: number
  y: number
  width: number
  height: number
}
