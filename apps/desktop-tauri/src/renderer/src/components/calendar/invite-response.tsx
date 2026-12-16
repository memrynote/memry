import { useT } from '@memry/i18n/renderer'
import type { CalendarProjectionItem } from '@/services/calendar-service'

const LABEL_KEYS = {
  declined: 'metadata.response.declined',
  needsAction: 'metadata.response.needs-action',
  tentative: 'metadata.response.tentative'
} as const

export type InviteResponse = keyof typeof LABEL_KEYS

/**
 * The user's reply to an invite when it is one a surface marks, as Google
 * Calendar does (#7282). An accepted invite draws like any event.
 */
export function inviteResponse(item: CalendarProjectionItem): InviteResponse | null {
  const status = item.responseStatus
  return status && status !== 'accepted' ? status : null
}

/** Names the reply for screen readers, after the title it follows. */
export function InviteResponseLabel({
  response
}: {
  response: InviteResponse | null
}): React.JSX.Element | null {
  const { t } = useT('calendar')
  if (!response) return null
  return <span className="sr-only">, {t(LABEL_KEYS[response])}</span>
}
