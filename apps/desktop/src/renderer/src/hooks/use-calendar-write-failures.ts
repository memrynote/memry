/**
 * Says so when a calendar provider refused a change for good, such as a write
 * to a Google calendar the account can only read (#7367). Google keeps its own
 * copy, so a silent failure would leave the user believing the change landed.
 */

import { useEffect } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import { onCalendarWriteFailed } from '@/services/calendar-service'

/** Listens for refused calendar writes. Should be used once at the app level. */
export function useCalendarWriteFailures(): void {
  const { t } = useT('calendar')

  useEffect(
    () =>
      onCalendarWriteFailed((event) => {
        toast.error(t('phaseI.errors.writeNotSynced'), {
          id: `calendar-write-failed:${event.sourceType}:${event.sourceId}`,
          description: event.message
        })
      }),
    [t]
  )
}
