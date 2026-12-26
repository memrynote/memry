import { useEffect } from 'react'
import { commands, events } from '../../../generated/bindings'
import { flushAllPendingSaves, hasPendingSaves } from '@/lib/save-registry'
import { createLogger } from '@/lib/logger'
import { subscribeToEvent } from '@/services/tauri-event'

const log = createLogger('FlushOnQuit')

export function useFlushOnQuit(): void {
  useEffect(() => {
    const unsubscribe = subscribeToEvent(
      events.flushRequestedEvent,
      ({ requestId }) => {
        log.info('flush requested by main process')
        void flushAllPendingSaves()
          .then(
            (failed) => failed !== 0,
            (error: unknown) => {
              log.error('flush failed', error)
              return true
            }
          )
          .then((registryFailed) => commands.flushDone(requestId, registryFailed))
          .then(() => log.info('flush complete, main notified'))
          .catch((error: unknown) => log.warn('could not notify main of the flush', error))
      },
      // Main asks a page only once it listens: a request sent while it loaded went nowhere.
      () => {
        commands
          .flushReady()
          .catch((error: unknown) =>
            log.error('could not tell main this page listens; a quit will not flush it', error)
          )
      }
    )

    const handleBeforeUnload = (): void => {
      if (hasPendingSaves()) {
        log.info('beforeunload: flushing pending saves')
        void flushAllPendingSaves()
      }
    }

    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      unsubscribe()
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [])
}
