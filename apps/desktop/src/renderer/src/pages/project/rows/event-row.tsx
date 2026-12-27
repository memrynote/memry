import { memo, useMemo } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Calendar } from '@/lib/icons'
import type { ProjectLinkedEvent } from '@memry/contracts/tasks-api'
import { HubRow, HUB_ROW_TITLE } from './hub-row'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { getCachedDateTimeFormat, isHour12, type ClockFormat } from '@/lib/time-format'

const SHORT_MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const SHORT_MONTH_DAY_KEY = 'day=numeric&month=short'

const TIME_12_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true
}
const TIME_12_KEY = 'hour=numeric&hour12=true&minute=2-digit'

const TIME_24_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: false
}
const TIME_24_KEY = 'hour=numeric&hour12=false&minute=2-digit'

export function formatEventWhen(
  startAt: string,
  isAllDay: boolean,
  language: string,
  clockFormat: ClockFormat
): string {
  const start = new Date(startAt)
  const date = getCachedDateTimeFormat(
    language,
    SHORT_MONTH_DAY_OPTIONS,
    SHORT_MONTH_DAY_KEY
  ).format(start)
  if (isAllDay) return date
  const hour12 = isHour12(clockFormat)
  const time = getCachedDateTimeFormat(
    language,
    hour12 ? TIME_12_OPTIONS : TIME_24_OPTIONS,
    hour12 ? TIME_12_KEY : TIME_24_KEY
  ).format(start)
  return `${date} · ${time}`
}

interface EventRowProps {
  event: ProjectLinkedEvent
  /** Receives the whole event — the caller needs `startAt` to focus the day. */
  onOpen: (event: ProjectLinkedEvent) => void
  /** Lifted clock format so lists avoid a per-row `useGeneralSettings` subscription. */
  clockFormat?: ClockFormat
  ariaSetSize?: number
  ariaPosInSet?: number
  rowKey?: string
}

interface ResolvedEventRowProps extends EventRowProps {
  clockFormat: ClockFormat
}

const EventRowInner = memo(function EventRowInner({
  event,
  onOpen,
  clockFormat,
  ariaSetSize,
  ariaPosInSet,
  rowKey
}: ResolvedEventRowProps): React.JSX.Element {
  const { t, i18n } = useT('tasks')

  const when = useMemo(
    () => formatEventWhen(event.startAt, event.isAllDay, i18n.language, clockFormat),
    [event.startAt, event.isAllDay, i18n.language, clockFormat]
  )

  return (
    <HubRow
      ariaSetSize={ariaSetSize}
      ariaPosInSet={ariaPosInSet}
      rowKey={rowKey}
      leading={<Calendar className="size-4 text-muted-foreground" aria-hidden="true" />}
      onOpen={() => onOpen(event)}
      openLabel={t('projectHub.rows.openEvent', { title: event.title })}
      trailing={<span>{when}</span>}
    >
      <span className={HUB_ROW_TITLE}>{event.title}</span>
    </HubRow>
  )
})

function SettingsConnectedEventRow(props: EventRowProps): React.JSX.Element {
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  return <EventRowInner {...props} clockFormat={clockFormat} />
}

export const EventRow = memo(function EventRow(props: EventRowProps): React.JSX.Element {
  if (props.clockFormat !== undefined) {
    return <EventRowInner {...props} clockFormat={props.clockFormat} />
  }
  return <SettingsConnectedEventRow {...props} />
})
