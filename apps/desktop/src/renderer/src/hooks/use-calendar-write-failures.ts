/**
 * Says so when a calendar provider refused a change for good, such as a write
 * to a Google calendar the account can only read (#7367). The change stays in
 * MemryNote only, so a silent failure would leave the two calendars apart.
 */

import { useEffect } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'

/** Listens for refused calendar writes. Should be used once at the app level. */
export function useCalendarWriteFailures(): void {
  const { t } = useT('calendar')

  useEffect(
    () =>
      window.api.onCalendarWriteFailed((event) => {
        toast.error(t('phaseI.errors.writeNotSynced'), {
          id: `calendar-write-failed:${event.sourceType}:${event.sourceId}`,
          description: event.message
        })
      }),
    [t]
  )
}
