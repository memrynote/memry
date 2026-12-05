import { HarnessError } from './errors'
import { pollUntil } from './wait'

const MINUTE_MS = 60_000

/** Milliseconds from `now` to the next local midnight. */
export function msLeftInDay(now: Date): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  return midnight.getTime() - now.getTime()
}

/**
 * Holds a case until its local day has more than `roomMs` left, so what it seeds on today stays
 * on today for the whole case. With less left it polls the clock until the next local midnight
 * has passed, after handing the wait's budget to `extendTimeout` (the hook's own timeout).
 */
export async function waitForRoomInDay(
  roomMs: number,
  extendTimeout: (ms: number) => void,
  { now = () => new Date(), intervalMs = 1_000 }: { now?: () => Date; intervalMs?: number } = {}
): Promise<void> {
  const left = msLeftInDay(now())
  if (left > roomMs) return
  extendTimeout(left + 2 * MINUTE_MS)
  const turned = await pollUntil(() => msLeftInDay(now()) > roomMs, {
    timeoutMs: left + MINUTE_MS,
    intervalMs
  })
  if (!turned) throw new HarnessError(`the local day did not turn within ${left + MINUTE_MS} ms`)
}
