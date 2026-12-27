import { createLogger } from '../lib/logger'

const log = createLogger('TauriEvent')

/** The `onListening` callbacks whose `listen` call was rejected, for `subscribeToEvents` to count. */
const failedListens = new WeakSet<() => void>()

/** The `onListening` callbacks that joined a shared listener that was already live. */
const alreadyLiveListens = new WeakSet<() => void>()

interface ListenableEvent<T> {
  listen: (handler: (event: { payload: T }) => void) => Promise<() => void>
}

/** One Tauri listener of an event, shared by every subscriber the page has to it at once. */
interface SharedListener {
  callbacks: Set<(payload: unknown) => void>
  registered: Promise<() => void>
  /** True once `event.listen` has resolved; later subscribers joining this listener had no startup gap. */
  live: boolean
}

/**
 * The live listener of each event object. Each `listen` and each unlisten is an IPC round trip,
 * and a note switch remounts dozens of subscribers to events other parts of the page already
 * listen to (#7595): they join that listener instead. The listener goes when its last subscriber
 * does.
 */
const shared = new WeakMap<object, SharedListener>()

function join<T>(event: ListenableEvent<T>, callback: (payload: T) => void): SharedListener {
  let listener = shared.get(event)
  if (!listener) {
    const callbacks = new Set<(payload: unknown) => void>()
    const created: SharedListener = {
      callbacks,
      live: false,
      registered: event.listen((received) => {
        for (const deliver of Array.from(callbacks)) {
          // A subscriber that throws keeps the others' delivery, as its own listener did.
          try {
            deliver(received.payload)
          } catch (error) {
            queueMicrotask(() => {
              throw error
            })
          }
        }
      })
    }
    created.registered.then(
      () => {
        created.live = true
      },
      () => {
        // A failed `listen` leaves no listener: the next subscriber asks again.
        if (shared.get(event) === created) shared.delete(event)
      }
    )
    shared.set(event, created)
    listener = created
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the listener of `event` delivers `event`'s payload type
  listener.callbacks.add(callback as (payload: unknown) => void)
  return listener
}

function leave<T>(
  event: ListenableEvent<T>,
  listener: SharedListener,
  callback: (payload: T) => void
): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the callback `join` added
  listener.callbacks.delete(callback as (payload: unknown) => void)
  if (listener.callbacks.size > 0 || shared.get(event) !== listener) return
  shared.delete(event)
  void listener.registered.then((unlisten) => unlisten()).catch(() => undefined)
}

/**
 * A Tauri event as the renderer subscribes to it: a synchronous unsubscribe. `onListening` runs
 * once main delivers the event to this page, and also when `listen` fails: a page that cannot
 * listen has no other way to see what changed, so it reads again either way. Pass
 * `onListenFailed` when the operation must not start without a confirmed listener.
 */
export function subscribeToEvent<T>(
  event: ListenableEvent<T>,
  callback: (payload: T) => void,
  onListening?: () => void,
  onListenFailed?: () => void
): () => void {
  let active = true
  const deliver = (payload: T): void => {
    if (active) callback(payload)
  }
  const listener = join(event, deliver)
  const wasLive = listener.live
  listener.registered.then(
    () => {
      if (!active) return
      if (wasLive && onListening) alreadyLiveListens.add(onListening)
      onListening?.()
    },
    (error: unknown) => {
      log.warn('event subscription failed', error)
      if (!active) return
      if (onListenFailed) {
        onListenFailed()
      } else if (onListening) {
        failedListens.add(onListening)
        onListening()
      }
    }
  )
  return () => {
    if (!active) return
    active = false
    leave(event, listener, deliver)
  }
}

export interface SubscribeToEventsInfo {
  /**
   * True when every subscription in the group joined a shared listener that was already live
   * before `subscribeToEvents` ran (and none failed). In that case no event could have been
   * missed between the caller's initial query and listener attachment.
   */
  alreadyLive: boolean
}

/**
 * Subscribes a group of events and runs `onListening` once every one of them reaches this page.
 * A Tauri listener goes live only when main answers its `listen` call, and an event main sends
 * before then reaches nobody (Electron's `ipcRenderer.on` was live at once). A page that read
 * what these events change before they went live reads it again in `onListening` (#4270).
 * A `listen` that fails counts as done, so one broken event does not keep the re-read from the
 * others; the group logs how many failed.
 */
export function subscribeToEvents(
  subscriptions: ReadonlyArray<(onListening: () => void) => () => void>,
  onListening: (info: SubscribeToEventsInfo) => void
): () => void {
  let waiting = subscriptions.length
  let failed = 0
  let allAlreadyLive = subscriptions.length > 0
  const stops = subscriptions.map((subscribe) => {
    const done = () => {
      if (failedListens.has(done)) failed += 1
      if (!alreadyLiveListens.has(done)) allAlreadyLive = false
      waiting -= 1
      if (waiting > 0) return
      if (failed > 0) {
        log.warn(`${failed} of ${subscriptions.length} event listeners failed to go live`)
      }
      onListening({ alreadyLive: allAlreadyLive && failed === 0 })
    }
    return subscribe(done)
  })
  return () => {
    for (const stop of stops) stop()
  }
}
