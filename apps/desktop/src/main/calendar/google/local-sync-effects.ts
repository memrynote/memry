import type { CalendarWriteFailedEvent } from '@memry/contracts/calendar-api'
import { toErrorCode } from '@memry/contracts/telemetry-api'
import { CalendarChannels } from '@memry/contracts/ipc-channels'
import { requireDatabase } from '../../database'
import { createLogger } from '../../lib/logger'
import { broadcastToAllWindows } from '../../lib/window-broadcast'
import { trackMainError } from '../../telemetry/diagnostics'
import { shouldEmitThrottled } from '../../telemetry/throttle'
import type { CalendarSyncTarget } from '../types'
import { syncLocalSourceToProvider } from '../provider/write-dispatch'

const log = createLogger('Calendar:GoogleLocalEffects')

// This catch is the only error sink for the local→provider push path; throttle
// per failure mode (validate.ts pattern) since every local mutation retries it.
const PUSH_ERROR_THROTTLE_MS = 60_000

/**
 * The provider refused the write for a reason no retry changes: an HTTP 4xx
 * other than a timeout or a rate limit, such as Google's 403 for a calendar
 * the account can only read (#7367). A network failure, a limit or a 5xx is
 * not reported to the user: the next change pushes the item again.
 */
function isRefusedWrite(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('status' in error)) return false
  const { status } = error
  return (
    typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429
  )
}

/**
 * Reconcile one local change with the calendar provider that owns it. The
 * name predates other writers; the push now goes to exactly the provider the
 * write route picks (#2372), which is Google for every install that only has
 * Google.
 */
export function scheduleGoogleCalendarSourceSync(target: CalendarSyncTarget): void {
  void (async () => {
    try {
      await syncLocalSourceToProvider(requireDatabase(), target)
    } catch (error) {
      if (error instanceof Error && error.message === 'Database not initialized') {
        return
      }

      log.warn('failed to reconcile local source with its calendar provider', {
        target,
        error
      })
      if (
        shouldEmitThrottled(`calendar:google_push:${toErrorCode(error)}`, PUSH_ERROR_THROTTLE_MS)
      ) {
        trackMainError('calendar', 'google_push', error)
      }
      // The edit stays in MemryNote while the provider keeps its own copy, so
      // the user has to hear about it (#7367).
      if (isRefusedWrite(error) && error instanceof Error) {
        broadcastToAllWindows(CalendarChannels.events.WRITE_FAILED, {
          sourceType: target.sourceType,
          sourceId: target.sourceId,
          message: error.message
        } satisfies CalendarWriteFailedEvent)
      }
    }
  })()
}
