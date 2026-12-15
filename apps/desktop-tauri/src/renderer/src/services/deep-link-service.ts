import { commands, events } from '../../../generated/bindings'
import { createLogger } from '../lib/logger'
import { subscribeToEvent } from './tauri-event'

const log = createLogger('DeepLink')

/** The link main holds for a page that was not listening yet (`deep_link_take_pending_link`). */
async function takePendingLink(): Promise<string | null> {
  try {
    return await commands.deepLinkTakePendingLink()
  } catch (error) {
    log.warn('could not take the pending link', error)
    return null
  }
}

/**
 * A `memry://` link to a note, task, canvas, journal day or calendar event that arrived from
 * outside the app (`DeepLinkOpenRequestedEvent`). Main sends one only while a vault is open. A
 * cold-start link arrives at first paint, before this listener exists (it mounts once the vault
 * has loaded), so main holds the last link until a page takes it: once the listener is live, and
 * on every event, which clears it so a later mount does not open it again.
 */
export function onDeepLinkOpenRequested(callback: (url: string) => void): () => void {
  let active = true
  const openPending = async (): Promise<void> => {
    const url = await takePendingLink()
    if (active && url) callback(url)
  }
  const stop = subscribeToEvent(
    events.deepLinkOpenRequestedEvent,
    (event) => {
      callback(event.url)
      void takePendingLink()
    },
    () => void openPending()
  )
  return () => {
    active = false
    stop()
  }
}
