import { useCallback, useRef, useState } from 'react'

import type { CalendarSeriesScope } from '@/services/calendar-service'

import {
  EventSeriesScopeDialog,
  type EventSeriesAction,
  type ThisUnavailable
} from './event-series-scope-dialog'

interface Pending {
  action: EventSeriesAction
  thisUnavailable: ThisUnavailable | null
}

export interface ScopeOptions {
  /** Why "This event" is off for this change, if it is. */
  thisUnavailable?: ThisUnavailable | null
}

/**
 * Asks which occurrences of a repeating event a change reaches (#7731): `askScope` opens the
 * scope dialog and resolves with the pick, or `null` when the user cancels. Render
 * `scopeDialog` once.
 */
export function useEventSeriesScope(): {
  askScope: (
    action: EventSeriesAction,
    options?: ScopeOptions
  ) => Promise<CalendarSeriesScope | null>
  scopeDialog: React.JSX.Element
} {
  const [pending, setPending] = useState<Pending | null>(null)
  const resolveRef = useRef<((scope: CalendarSeriesScope | null) => void) | null>(null)

  const settle = useCallback((scope: CalendarSeriesScope | null) => {
    resolveRef.current?.(scope)
    resolveRef.current = null
    setPending(null)
  }, [])

  const askScope = useCallback((action: EventSeriesAction, options?: ScopeOptions) => {
    // A second request supersedes an unanswered one.
    resolveRef.current?.(null)
    return new Promise<CalendarSeriesScope | null>((resolve) => {
      resolveRef.current = resolve
      setPending({ action, thisUnavailable: options?.thisUnavailable ?? null })
    })
  }, [])

  const scopeDialog = (
    <EventSeriesScopeDialog
      // A fresh dialog per request starts on its first scope.
      key={pending ? `${pending.action}-${pending.thisUnavailable}` : 'closed'}
      open={pending !== null}
      action={pending?.action ?? 'edit'}
      thisUnavailable={pending?.thisUnavailable ?? null}
      onCancel={() => settle(null)}
      onConfirm={settle}
    />
  )

  return { askScope, scopeDialog }
}
