import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import type { CalendarEventRemindersRecord } from '@memry/contracts/calendar-api'
import { CALENDAR_EVENT_REMINDER_PRESET_MINUTES } from '@memry/contracts/settings-schemas'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Plus, X } from '@/lib/icons'
import { cn } from '@/lib/utils'

const MAX_EVENT_REMINDERS = 5
const PRESET_SET = new Set<number>(CALENDAR_EVENT_REMINDER_PRESET_MINUTES)

interface EventRemindersFieldProps {
  value: CalendarEventRemindersRecord | null
  onChange: (next: CalendarEventRemindersRecord | null) => void
  disabled?: boolean
}

function formatMinutesLabel(minutes: number, t: ReturnType<typeof useT>['t']): string {
  if (PRESET_SET.has(minutes)) {
    return t(`form.reminderPreset.${minutes}`)
  }
  if (minutes >= 1440 && minutes % 1440 === 0) {
    return t('form.reminderCustomDays', { days: Math.round(minutes / 1440) })
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    return t('form.reminderCustomHours', { hours: Math.round(minutes / 60) })
  }
  return t('form.reminderCustomMinutes', { minutes })
}

export function EventRemindersField({
  value,
  onChange,
  disabled
}: EventRemindersFieldProps): React.JSX.Element {
  const { t } = useT('calendar')
  const [open, setOpen] = useState(false)

  const allOverrides = value?.overrides ?? []
  const popupOverrides = allOverrides.filter((item) => item.method === 'popup')
  const nonPopupOverrides = allOverrides.filter((item) => item.method !== 'popup')
  const selectedMinutes = new Set(popupOverrides.map((item) => item.minutes))
  const availablePresets = CALENDAR_EVENT_REMINDER_PRESET_MINUTES.filter(
    (minutes) => !selectedMinutes.has(minutes)
  )
  const canAddMore = allOverrides.length < MAX_EVENT_REMINDERS && availablePresets.length > 0

  function handleAddPreset(minutes: number): void {
    if (selectedMinutes.has(minutes) || allOverrides.length >= MAX_EVENT_REMINDERS) return
    const nextOverrides = [...allOverrides, { method: 'popup' as const, minutes }].toSorted(
      (a, b) => a.minutes - b.minutes
    )
    onChange({ useDefault: false, overrides: nextOverrides })
    setOpen(false)
  }

  function handleRemoveMinutes(minutes: number): void {
    const nextPopup = popupOverrides.filter((item) => item.minutes !== minutes)
    const nextOverrides = [...nonPopupOverrides, ...nextPopup]
    if (nextOverrides.length === 0) {
      onChange(null)
      return
    }
    onChange({ useDefault: false, overrides: nextOverrides })
  }

  function handleClearDefault(): void {
    onChange(null)
  }

  const showUseDefaultPill = Boolean(value?.useDefault && popupOverrides.length === 0)

  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="event-reminders-field">
      {showUseDefaultPill && (
        <span className="inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs text-foreground">
          <span>{t('metadata.default-reminders')}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={handleClearDefault}
            aria-label={t('form.remindersRemove', { label: t('metadata.default-reminders') })}
            className="inline-flex size-3.5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none"
          >
            <X className="size-2.5" />
          </button>
        </span>
      )}

      {popupOverrides.map((override) => {
        const label = formatMinutesLabel(override.minutes, t)
        return (
          <span
            key={override.minutes}
            data-testid={`event-reminder-pill-${override.minutes}`}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs text-foreground"
          >
            <span>{label}</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleRemoveMinutes(override.minutes)}
              aria-label={t('form.remindersRemove', { label })}
              className="inline-flex size-3.5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none"
            >
              <X className="size-2.5" />
            </button>
          </span>
        )
      })}

      {canAddMore && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              data-testid="event-reminders-add"
              aria-label={
                popupOverrides.length === 0 && !showUseDefaultPill
                  ? t('form.reminders')
                  : t('form.remindersAdd')
              }
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-[5px] px-1.5 text-[13px] text-muted-foreground',
                'transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                'disabled:pointer-events-none disabled:opacity-50',
                popupOverrides.length === 0 && !showUseDefaultPill && '-ms-1.5'
              )}
            >
              {popupOverrides.length === 0 && !showUseDefaultPill ? (
                <span>{t('form.remindersNone')}</span>
              ) : (
                <>
                  <Plus className="size-3" />
                  <span className="text-xs">{t('form.remindersAdd')}</span>
                </>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={6}
            className="w-48 p-1"
            data-testid="event-reminders-popover"
          >
            <div className="flex flex-col">
              {availablePresets.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  data-testid={`event-reminder-option-${minutes}`}
                  onClick={() => handleAddPreset(minutes)}
                  className="flex w-full items-center rounded-[5px] px-2 py-1.5 text-start text-[13px] text-foreground transition-colors hover:bg-accent focus:outline-none focus-visible:bg-accent"
                >
                  {formatMinutesLabel(minutes, t)}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
