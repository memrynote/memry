import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DatePickerContent } from '@/components/tasks/date-picker-content'
import { AlertTriangle, Calendar } from '@/lib/icons'
import { cn } from '@/lib/utils'

export const PILL_CLASS =
  'inline-flex h-[26px] items-center gap-1.5 rounded-md border border-border px-2 text-xs text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0'

interface CalendarTaskDuePillProps {
  label: string
  isOverdue: boolean
  date: Date
  time: string | null
  /**
   * Null for a future occurrence of a repeating task: its date comes from the
   * series, so only the series' time can change there (#7731).
   */
  onDateChange: ((date: Date | null) => void) | null
  onTimeChange: (time: string | null) => void
}

/** The popover's due pill, which opens the tasks date and time picker. */
export function CalendarTaskDuePill({
  label,
  isOverdue,
  date,
  time,
  onDateChange,
  onTimeChange
}: CalendarTaskDuePillProps): React.JSX.Element {
  const { t } = useT('calendar')
  const [open, setOpen] = useState(false)
  const timeOnly = onDateChange === null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="due-row"
          aria-label={
            timeOnly
              ? t('task-popover.change-series-time', { due: label })
              : t('task-popover.change-due', { due: label })
          }
          className={cn(
            PILL_CLASS,
            'tabular-nums transition-colors hover:bg-accent focus:outline-none',
            'focus-visible:ring-1 focus-visible:ring-(--tint-ring)',
            isOverdue && 'border-destructive/40 text-destructive'
          )}
        >
          {isOverdue ? <AlertTriangle /> : <Calendar className="text-muted-foreground" />}
          <span>{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-auto p-0 overflow-clip flex flex-col max-h-(--radix-popover-content-available-height)"
        align="start"
        sideOffset={6}
      >
        {timeOnly && (
          <p className="max-w-56 px-3 pt-2.5 pb-1 text-[11px] leading-4 text-muted-foreground">
            {t('task-popover.series-time-hint')}
          </p>
        )}
        <DatePickerContent
          selected={date}
          onSelect={(next) => {
            onDateChange?.(next)
            setOpen(false)
          }}
          showRemoveDate={!timeOnly}
          time={time}
          onTimeChange={onTimeChange}
          timeOnly={timeOnly}
        />
      </PopoverContent>
    </Popover>
  )
}
