/**
 * The calendar for the block menu's "Move to journal day", anchored on the
 * block being moved. Same choices as iOS
 * (`apps/ios/Memry/Features/Notes/MoveToJournalSheet.swift`):
 * - Today, Tomorrow and Next week (today + 7) move at once, leaving out the
 *   day the block already lives on;
 * - the calendar starts on the day after the journal day being edited, or on
 *   today from a note, and its pick is moved with the Move button, which is
 *   off for the day the block is already on.
 *
 * @module note/content-area/move-to-journal-popover
 */

import { useMemo, useState, type RefObject } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { DatePickerCalendar } from '@/components/tasks/date-picker-calendar'
import { useWeekStartsOn } from '@/hooks/use-calendar-preferences'
import { getActiveLocale } from '@/lib/active-locale'
import { addDays, formatDateToISO, getTodayString, parseISODate } from '@/lib/journal-utils'

export interface MoveToJournalPopoverProps {
  /** The moved block's element; the popover opens beside it. */
  anchor: RefObject<Element | null>
  /** The journal day being edited (`YYYY-MM-DD`); absent in a note. */
  currentJournalDate?: string
  onPick: (date: string) => void
  onClose: () => void
}

const shiftDay = (date: string, days: number): string =>
  formatDateToISO(addDays(parseISODate(date), days))

/** "Tue, Dec 2" in the app's language; also the move toast's day. */
export function journalDayLabel(date: string): string {
  return new Intl.DateTimeFormat(getActiveLocale(), {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  }).format(parseISODate(date))
}

export function MoveToJournalPopover({
  anchor,
  currentJournalDate,
  onPick,
  onClose
}: MoveToJournalPopoverProps) {
  const { t } = useT('notes')
  const weekStartsOn = useWeekStartsOn()
  const [today] = useState(getTodayString)
  const [draft, setDraft] = useState(() =>
    currentJournalDate ? shiftDay(currentJournalDate, 1) : today
  )
  const isSameDay = draft === currentJournalDate

  const quickPicks = useMemo(
    () =>
      [
        { id: 'today', date: today },
        { id: 'tomorrow', date: shiftDay(today, 1) },
        { id: 'nextWeek', date: shiftDay(today, 7) }
      ].filter((pick) => pick.date !== currentJournalDate),
    [today, currentJournalDate]
  )

  const pick = (date: string): void => {
    onPick(date)
    onClose()
  }

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      {/* oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an Element measures like the HTMLElement Radix types the ref as; it reads only getBoundingClientRect */}
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        side="bottom"
        align="start"
        className="w-auto p-0"
        data-test="move-to-journal-popover"
        aria-label={t('editor.blockMenu.moveToJournal.title')}
      >
        <p className="px-3 pt-3 pb-1 text-[12px] font-medium text-foreground">
          {t('editor.blockMenu.moveToJournal.title')}
        </p>
        {quickPicks.length > 0 && (
          <div className="flex flex-col border-b border-border p-1">
            {quickPicks.map((quick) => (
              <button
                key={quick.id}
                type="button"
                data-test={`move-to-journal-quick-${quick.id}`}
                onClick={() => pick(quick.date)}
                className="flex items-center gap-2 rounded-[5px] px-2 py-1.5 text-start transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none motion-reduce:transition-none"
              >
                <span className="text-[12px] leading-4 text-text-secondary">
                  {t(`editor.blockMenu.moveToJournal.${quick.id}`)}
                </span>
                <span className="ms-auto text-[11px] leading-3.5 text-text-tertiary">
                  {journalDayLabel(quick.date)}
                </span>
              </button>
            ))}
          </div>
        )}
        <fieldset
          className="m-0 border-0 p-0"
          aria-label={t('editor.blockMenu.moveToJournal.calendarLabel')}
        >
          <DatePickerCalendar
            selected={parseISODate(draft)}
            onSelect={(date) => date && setDraft(formatDateToISO(date))}
            weekStartsOn={weekStartsOn}
            className="px-3"
          />
        </fieldset>
        <div className="flex items-center gap-2 border-t border-border p-2">
          {isSameDay && (
            <span className="text-[11px] text-text-secondary" data-test="move-to-journal-same-day">
              {t('editor.blockMenu.moveToJournal.alreadyHere')}
            </span>
          )}
          <Button
            size="sm"
            className="ms-auto"
            disabled={isSameDay}
            data-test="move-to-journal-confirm"
            onClick={() => pick(draft)}
          >
            {t('editor.blockMenu.moveToJournal.confirm')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
