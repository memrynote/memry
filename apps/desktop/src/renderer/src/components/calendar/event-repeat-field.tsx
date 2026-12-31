import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'

import { CustomRepeatDialog } from '@/components/tasks/custom-repeat-dialog'
import { EVENT_FIELD_TRIGGER_CLASS } from './calendar-card'
import { RepeatPicker } from '@/components/tasks/repeat-picker'
import { describeRecurrence } from '@/lib/calendar-event-text'
import { repeatConfigToRrule, rruleToRepeatConfig } from '@/lib/event-repeat-rrule'

interface EventRepeatFieldProps {
  /** The event's RRULE body, or null for a single event. */
  value: string | null
  onChange: (next: string | null) => void
  /** The first start's day, which the presets name ("every Tuesday"). */
  startDate: Date | null
  isAllDay: boolean
  disabled?: boolean
}

/**
 * The event form's Repeat row (#7731): the tasks' repeat picker and custom dialog over the
 * event's RRULE. A rule the picker cannot say (one from Google with BYSETPOS) shows as a
 * summary and stays as it is until a new repeat is picked. A series on a Google or CalDAV
 * calendar goes out with its rule.
 */
export function EventRepeatField({
  value,
  onChange,
  startDate,
  isAllDay,
  disabled
}: EventRepeatFieldProps): React.JSX.Element {
  const { t, i18n } = useT('calendar')
  const [customOpen, setCustomOpen] = useState(false)
  const config = value ? rruleToRepeatConfig(value) : null
  const custom = value !== null && config === null
  const summary = custom
    ? (() => {
        const recurrence = describeRecurrence(value, i18n.language)
        return t(`subscribedEvent.recurrence.${recurrence.key}`, {
          count: recurrence.count,
          days: recurrence.days
        })
      })()
    : null

  return (
    <div className="flex flex-col gap-1" data-testid="event-repeat-field">
      <span className="sr-only">{t('series.repeat')}</span>
      {summary && (
        <p className="text-[13px] text-foreground" data-testid="event-repeat-summary">
          {summary}
          <span className="block text-xs text-muted-foreground">{t('series.customRule')}</span>
        </p>
      )}
      <RepeatPicker
        value={config}
        dueDate={startDate}
        onChange={(next) => onChange(next ? repeatConfigToRrule(next, isAllDay) : null)}
        onOpenCustomDialog={() => setCustomOpen(true)}
        disabled={disabled}
        showTriggerIcon={false}
        className={EVENT_FIELD_TRIGGER_CLASS}
      />
      <CustomRepeatDialog
        isOpen={customOpen}
        onClose={() => setCustomOpen(false)}
        onSave={(next) => {
          onChange(repeatConfigToRrule(next, isAllDay))
          setCustomOpen(false)
        }}
        initialConfig={config}
        dueDate={startDate}
      />
    </div>
  )
}
