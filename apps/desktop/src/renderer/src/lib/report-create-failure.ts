import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'

const log = createLogger('NewNote')

/**
 * A failed "new note" is logged and shown as a toast, whether the create threw or answered
 * `{ success: false, error }`. The sidebar's "New note" and the folder and tag views' "New note"
 * report through here.
 */
export function reportCreateFailure(error: unknown): void {
  log.error('Failed to create note:', error)
  toast.error(
    extractErrorMessage(
      error,
      getI18n().getFixedT(null, 'common')('phaseI.errors.failedToCreateNote')
    )
  )
}
