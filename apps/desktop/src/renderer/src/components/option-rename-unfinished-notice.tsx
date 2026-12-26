import { useEffect } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'

import { events } from '../../../generated/bindings'
import { subscribeToEvent } from '@/services/tauri-event'

/**
 * Tell the user when a renamed select, multi-select or status option left
 * notes holding the old label (#3517): main rewrites them in the background
 * after Settings' rename returned, and gives up on a note it cannot write
 * (a frontmatter that does not parse, or one kept too many runs). The toast
 * names the option and counts the notes, so the user can set them by hand.
 * Mounted next to the app: the run outlives the Settings dialog.
 */
const TOAST_MS = 15000

export function OptionRenameUnfinishedNotice(): null {
  const { t } = useT('errors')

  useEffect(
    () =>
      subscribeToEvent(events.propertyOptionRenameUnfinishedEvent, (event) => {
        toast.error(
          t('property.optionRenameUnfinished', {
            count: event.notes,
            property: event.property,
            from: event.from,
            to: event.to
          }),
          {
            id: `option-rename-unfinished:${event.property}:${event.from}:${event.to}`,
            duration: TOAST_MS
          }
        )
      }),
    [t]
  )

  return null
}
