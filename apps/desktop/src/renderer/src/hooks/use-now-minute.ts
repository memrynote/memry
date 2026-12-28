import { useCallback, useSyncExternalStore } from 'react'

/**
 * The wall clock, coarsened to the minute and shared by every subscriber.
 *
 * Relative labels ("2h ago") need the current time, which is external mutable
 * state — reading it during render is impure, and deriving it in an effect is
 * just render-state in disguise. `useSyncExternalStore` is the sanctioned way
 * to read a source like this, and rounding to the minute keeps the snapshot
 * stable so it does not re-render on every tick.
 *
 * One interval serves all rows rather than one per row.
 */
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
const noopUnsubscribe = (): void => {}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  if (timer === null) {
    timer = setInterval(() => {
      for (const listener of listeners) listener()
    }, 60_000)
  }
  return () => {
    listeners.delete(onChange)
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

const getMinuteSnapshot = (): number => Math.floor(Date.now() / 60_000)

/**
 * Current wall clock rounded down to the minute.
 *
 * Pass `untilMs` when a label becomes static after a deadline (e.g. a 7-day
 * relative timestamp switching to an absolute date): rows already past
 * `untilMs` skip subscribing entirely, and live rows detach once they cross it.
 * Pass `null` to read the snapshot without subscribing.
 */
export function useNowMinute(untilMs?: number | null): number {
  const subscribeScoped = useCallback(
    (onChange: () => void): (() => void) => {
      if (untilMs === undefined) return subscribe(onChange)
      if (untilMs === null || getMinuteSnapshot() * 60_000 >= untilMs) {
        return noopUnsubscribe
      }
      let active = true
      let unsub = noopUnsubscribe
      const onTick = (): void => {
        if (!active) return
        onChange()
        if (getMinuteSnapshot() * 60_000 >= untilMs) {
          active = false
          unsub()
        }
      }
      unsub = subscribe(onTick)
      return () => {
        if (!active) return
        active = false
        unsub()
      }
    },
    [untilMs]
  )

  return useSyncExternalStore(subscribeScoped, getMinuteSnapshot, getMinuteSnapshot) * 60_000
}
