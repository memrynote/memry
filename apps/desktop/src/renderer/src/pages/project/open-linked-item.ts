import { buildMemryHref, tabFromMemryHref, type OpenableTab } from '@/lib/memry-links'
import { toLocalDateKey } from '@/components/calendar/date-utils'
import type { ProjectLinkedEvent } from '@memry/contracts/tasks-api'

/**
 * Open a linked calendar event the way clicking it in the Calendar would:
 * the Calendar tab, scrolled to the event's day, with its detail open.
 *
 * Delegates to the shared `memry://` grammar rather than re-deriving the
 * viewState keys the Calendar page consumes.
 *
 * The focus day is the local day the Calendar shows the event on, not the
 * UTC date in `startAt` (an event at 00:00 in UTC+3 is still yesterday in
 * UTC). A missing or unparseable start opens nothing.
 */
export function openLinkedEvent(
  event: ProjectLinkedEvent,
  openTab: (tab: OpenableTab) => void,
  now: number
): void {
  const href = buildMemryHref({
    kind: 'calendar_event',
    id: event.id,
    date: localFocusDate(event.startAt)
  })
  const tab = href ? tabFromMemryHref(href, { title: event.title, now }) : null
  if (tab) openTab(tab)
}

function localFocusDate(startAt: string): string | null {
  if (!startAt || Number.isNaN(new Date(startAt).getTime())) return null
  return toLocalDateKey(startAt)
}
