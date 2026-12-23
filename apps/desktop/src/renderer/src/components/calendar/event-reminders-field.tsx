import type { CalendarEventRemindersRecord } from '@memry/contracts/calendar-api'
import { CALENDAR_EVENT_REMINDER_PRESET_MINUTES } from '@memry/contracts/settings-schemas'
import { useT } from '@memry/i18n/renderer'
import { Plus, X } from '@/lib/icons'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

const NO_REMINDER_VALUE = 'none'
const MAX_POPUP_REMINDERS = 5

type CalendarTranslate = (key: string, params?: Record<string, unknown>) => string

export function formatEventReminderOffset(minutes: number, t: CalendarTranslate): string {
  if (minutes === 0) return t('form.reminder-at-start')
  if (minutes % 1440 === 0) return t('form.reminder-days-before', { days: minutes / 1440 })
  if (minutes % 60 === 0) return t('form.reminder-hours-before', { hours: minutes / 60 })
  return t('form.reminder-minutes-before', { minutes })
}

export function defaultRemindersFromSetting(
  defaultMinutes: number | null | undefined
): CalendarEventRemindersRecord | null {
  if (typeof defaultMinutes !== 'number' || !Number.isFinite(defaultMinutes)) return null
  return {
    useDefault: false,
    overrides: [{ method: 'popup', minutes: defaultMinutes }]
  }
}

interface EventRemindersFieldProps {
  value: CalendarEventRemindersRecord | null
  onChange: (next: CalendarEventRemindersRecord | null) => void
  disabled?: boolean
}

export function EventRemindersField({
  value,
  onChange,
  disabled
}: EventRemindersFieldProps): React.JSX.Element {
  const { t } = useT('calendar')
  const allOverrides = value?.overrides ?? []
  const popupMinutes = allOverrides
    .filter((entry) => entry.method === 'popup')
    .map((entry) => entry.minutes)
  const preservedNonPopup = allOverrides.filter((entry) => entry.method !== 'popup')

  function commitPopups(nextMinutes: number[]): void {
    const nextOverrides = [
      ...preservedNonPopup,
      ...nextMinutes.map((minutes) => ({ method: 'popup' as const, minutes }))
    ]
    if (nextOverrides.length === 0) {
      onChange(null)
      return
    }
    onChange({ useDefault: false, overrides: nextOverrides })
  }

  function handleSelectFirst(selected: string): void {
    if (selected === NO_REMINDER_VALUE) {
      commitPopups([])
      return
    }
    const minutes = Number(selected)
    if (Number.isInteger(minutes) && minutes >= 0) {
      commitPopups([minutes])
    }
  }

  function handleUpdateAt(index: number, selected: string): void {
    if (selected === NO_REMINDER_VALUE) {
      commitPopups(popupMinutes.filter((_, i) => i !== index))
      return
    }
    const minutes = Number(selected)
    if (!Number.isInteger(minutes) || minutes < 0) return
    const next = [...popupMinutes]
    next[index] = minutes
    commitPopups(next)
  }

  function handleRemoveAt(index: number): void {
    commitPopups(popupMinutes.filter((_, i) => i !== index))
  }

  function handleAdd(): void {
    const existing = new Set(popupMinutes)
    const candidate = [15, 30, 10, 5, 60, 0, 1440].find((minutes) => !existing.has(minutes)) ?? 15
    commitPopups([...popupMinutes, candidate])
  }

  const triggerClass = cn(
    'h-7 -ms-1.5 border-0 bg-transparent px-1.5 text-[13px] shadow-none hover:bg-accent'
  )

  if (popupMinutes.length === 0) {
    return (
      <div className="flex items-center" data-testid="event-reminders-field">
        <span className="sr-only">{t('form.reminders')}</span>
        <Select value={NO_REMINDER_VALUE} onValueChange={handleSelectFirst} disabled={disabled}>
          <SelectTrigger
            data-testid="event-reminder-select-0"
            aria-label={t('form.reminders')}
            className={triggerClass}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            <SelectItem value={NO_REMINDER_VALUE}>{t('form.no-reminder')}</SelectItem>
            {CALENDAR_EVENT_REMINDER_PRESET_MINUTES.map((minutes) => (
              <SelectItem key={minutes} value={String(minutes)}>
                {formatEventReminderOffset(minutes, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1" data-testid="event-reminders-field">
      <span className="sr-only">{t('form.reminders')}</span>
      {popupMinutes.map((minutes, index) => {
        const hasCustom = CALENDAR_EVENT_REMINDER_PRESET_MINUTES.every(
          (preset) => preset !== minutes
        )
        const options = hasCustom
          ? [...CALENDAR_EVENT_REMINDER_PRESET_MINUTES, minutes].toSorted((a, b) => a - b)
          : [...CALENDAR_EVENT_REMINDER_PRESET_MINUTES]

        return (
          // oxlint-disable-next-line react/no-array-index-key -- positional editor list; values can be edited in place
          <div key={index} className="flex items-center gap-1">
            <Select
              value={String(minutes)}
              onValueChange={(val) => handleUpdateAt(index, val)}
              disabled={disabled}
            >
              <SelectTrigger
                data-testid={`event-reminder-select-${index}`}
                aria-label={t('form.reminders')}
                className={triggerClass}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {options.map((opt) => (
                  <SelectItem key={opt} value={String(opt)}>
                    {formatEventReminderOffset(opt, t)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button
              type="button"
              data-testid={`event-reminder-remove-${index}`}
              aria-label={t('form.remove-reminder')}
              disabled={disabled}
              onClick={() => handleRemoveAt(index)}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )
      })}

      {popupMinutes.length < MAX_POPUP_REMINDERS && (
        <button
          type="button"
          data-testid="event-reminder-add"
          disabled={disabled}
          onClick={handleAdd}
          className="inline-flex h-6 w-fit items-center gap-1 rounded-[5px] px-1.5 -ms-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        >
          <Plus className="size-3" />
          <span>{t('form.add-reminder')}</span>
        </button>
      )}
    </div>
  )
}
