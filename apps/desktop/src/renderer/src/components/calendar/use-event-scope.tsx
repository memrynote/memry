import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getI18n } from 'react-i18next'
import type { CalendarEventOccurrenceScope } from '@memry/contracts/calendar-api'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { calendarService } from '@/services/calendar-service'
import { EventScopeDialog, type EventScopeRequest } from './event-scope-dialog'

const log = createLogger('EventScope')

export interface EventScopeQuestion extends Omit<EventScopeRequest, 'thisBlockedBy'> {
  seriesId: string
}

/**
 * Ask which occurrences of a repeating event an action reaches. `ask` resolves
 * with the scope, or null when the dialog is dismissed. An edit first asks
 * main whether the series can take an edit of one occurrence.
 */
export function useEventScope(): {
  ask: (question: EventScopeQuestion) => Promise<CalendarEventOccurrenceScope | null>
  dialog: React.JSX.Element
} {
  const [request, setRequest] = useState<EventScopeRequest | null>(null)
  const resolveRef = useRef<((scope: CalendarEventOccurrenceScope | null) => void) | null>(null)

  const ask = useCallback(async ({ seriesId, ...question }: EventScopeQuestion) => {
    let thisBlockedBy: string | null = null
    if (question.action === 'edit' && question.allowThis) {
      try {
        thisBlockedBy = (await calendarService.getEventSeriesScopes({ seriesId })).editThisBlockedBy
      } catch (err) {
        log.error('Failed to read the scopes of a repeating event', { seriesId, err })
        const tErrors = getI18n().getFixedT(null, 'errors')
        toast.error(extractErrorMessage(err, tErrors('calendar.getSeriesScopesFailed')))
        return null
      }
    }
    resolveRef.current?.(null)
    setRequest({ ...question, thisBlockedBy })
    return await new Promise<CalendarEventOccurrenceScope | null>((resolve) => {
      resolveRef.current = resolve
    })
  }, [])

  const choose = (scope: CalendarEventOccurrenceScope | null): void => {
    resolveRef.current?.(scope)
    resolveRef.current = null
    setRequest(null)
  }

  return { ask, dialog: <EventScopeDialog request={request} onChoose={choose} /> }
}
