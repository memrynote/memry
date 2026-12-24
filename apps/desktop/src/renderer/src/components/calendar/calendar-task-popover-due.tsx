import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Calendar, AlertTriangle } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { parseDateKey } from '@/lib/task-utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DatePickerContent } from '@/components/tasks/date-picker-content'

export interface CalendarTaskDuePillProps {
  /** Local day the pill shows, 'YYYY-MM-DD': the task's due date, or the occurrence's day. */
  dueDate: string
  dueTime: string | null
  label: string
  isOverdue: boolean
  /** A future occurrence: the day belongs to the series, so only the time is editable. */
  timeOnly: boolean
  pillClassName: string
  onDateChange: (date: Date) => void
  /** `null` clears the time, which makes the task all-day. */
  onTimeChange: (time: string | null) => void
}

/**
 * The due pill as a date + time picker, the same `DatePickerContent` the task
 * drawer uses. On a repeating task's future occurrence the picker shows the
 * time row alone, and the time it writes belongs to the whole series.
 */
export function CalendarTaskDuePill({
  dueDate,
  dueTime,
  label,
  isOverdue,
  timeOnly,
  pillClassName,
  onDateChange,
  onTimeChange
}: CalendarTaskDuePillProps): React.JSX.Element {
  const { t } = useT('calendar')
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="due-row"
          aria-label={t(timeOnly ? 'taskOccurrence.changeTime' : 'taskOccurrence.changeDateTime', {
            when: label
          })}
          className={cn(
            pillClassName,
            'cursor-pointer tabular-nums transition-colors hover:bg-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-(--tint-ring)',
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
        <DatePickerContent
          selected={parseDateKey(dueDate)}
          onSelect={(date) => {
            if (!date) return
            onDateChange(date)
            setOpen(false)
          }}
          showRemoveDate={false}
          time={dueTime}
          onTimeChange={onTimeChange}
          timeOnly={timeOnly}
        />
        {timeOnly && (
          <p className="px-3 pb-2 text-[11px] text-muted-foreground">
            {t('taskOccurrence.timeOnlyHint')}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
