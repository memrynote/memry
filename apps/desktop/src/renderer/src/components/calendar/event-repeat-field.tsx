import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { CustomRepeatDialog } from '@/components/tasks/custom-repeat-dialog'
import { RepeatPicker } from '@/components/tasks/repeat-picker'
import { describeRecurrence } from '@/lib/calendar-event-text'
import { repeatConfigToRrule, rruleToRepeatConfig } from '@/lib/event-repeat-rule'
import type { RepeatConfig } from '@/data/task-model'

interface EventRepeatFieldProps {
  rrule: string | null
  /** The draft's start (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`), which presets name days from. */
  startAt: string
  isAllDay: boolean
  onChange: (rrule: string | null) => void
  disabled?: boolean
}

function startDate(startAt: string): Date | null {
  const [y, m, d] = startAt.slice(0, 10).split('-').map(Number)
  return y && m && d ? new Date(y, m - 1, d) : null
}

/**
 * The event form's Repeat row (#7731), with the task pickers' options. A rule
 * those pickers cannot show is named in words and kept as it is until another
 * repeat is picked.
 */
export function EventRepeatField({
  rrule,
  startAt,
  isAllDay,
  onChange,
  disabled
}: EventRepeatFieldProps): React.JSX.Element {
  const { t, i18n } = useT('calendar')
  const [customOpen, setCustomOpen] = useState(false)
  const config = rrule ? rruleToRepeatConfig(rrule) : null
  const summary =
    rrule && !config
      ? (() => {
          const { key, count, days } = describeRecurrence(rrule, i18n.language)
          return t(`subscribedEvent.recurrence.${key}`, { count, days })
        })()
      : undefined
  const dueDate = startDate(startAt)
  const pick = (next: RepeatConfig | null): void =>
    onChange(next ? repeatConfigToRrule(next, isAllDay) : null)

  return (
    <div className="flex flex-col gap-1">
      <RepeatPicker
        value={config}
        label={summary}
        showIcon={false}
        dueDate={dueDate}
        onChange={pick}
        onOpenCustomDialog={() => setCustomOpen(true)}
        disabled={disabled}
        className="h-7 -ms-1.5 w-auto border-0 bg-transparent px-1.5 text-[13px] shadow-none hover:bg-accent"
      />
      <CustomRepeatDialog
        isOpen={customOpen}
        onClose={() => setCustomOpen(false)}
        onSave={pick}
        initialConfig={config}
        dueDate={dueDate}
      />
    </div>
  )
}
