import { useCallback, useRef, useState } from 'react'
import type { CalendarEventOccurrenceScope } from '@memry/contracts/calendar-api'
import { EventScopeDialog, type EventScopeRequest } from './event-scope-dialog'

/**
 * Ask which occurrences of a repeating event an action reaches. `ask` resolves
 * with the scope, or null when the dialog is dismissed.
 */
export function useEventScope(): {
  ask: (request: EventScopeRequest) => Promise<CalendarEventOccurrenceScope | null>
  dialog: React.JSX.Element
} {
  const [request, setRequest] = useState<EventScopeRequest | null>(null)
  const resolveRef = useRef<((scope: CalendarEventOccurrenceScope | null) => void) | null>(null)

  const ask = useCallback((next: EventScopeRequest) => {
    resolveRef.current?.(null)
    setRequest(next)
    return new Promise<CalendarEventOccurrenceScope | null>((resolve) => {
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
