import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import type { CalendarSeriesScope } from '@/services/calendar-service'
import { cn } from '@/lib/utils'

export type EventSeriesAction = 'edit' | 'move' | 'delete'

/**
 * Why "This event" is off: the edit changes the repeat itself, which one occurrence cannot
 * carry, or the series is on a Google or CalDAV calendar, where one occurrence cannot change
 * on its own.
 */
export type ThisUnavailable = 'repeatChanged' | 'provider' | 'privateTags'

interface EventSeriesScopeDialogProps {
  open: boolean
  action: EventSeriesAction
  thisUnavailable?: ThisUnavailable | null
  onCancel: () => void
  onConfirm: (scope: CalendarSeriesScope) => void
}

const SCOPES: CalendarSeriesScope[] = ['this', 'following', 'all']

/**
 * "This event" / "This and following events" / "All events" for an edit, move or delete of
 * one occurrence of a repeating event (#7731).
 */
export function EventSeriesScopeDialog({
  open,
  action,
  thisUnavailable = null,
  onCancel,
  onConfirm
}: EventSeriesScopeDialogProps): React.JSX.Element {
  const { t } = useT('calendar')
  const { t: tCommon } = useT('common')
  const seriesOnly = thisUnavailable === 'privateTags'
  const enabled = (scope: CalendarSeriesScope) =>
    seriesOnly ? scope === 'all' : scope !== 'this' || thisUnavailable === null
  const [picked, setPicked] = useState<CalendarSeriesScope>('this')
  const selected = enabled(picked) ? picked : seriesOnly ? 'all' : 'following'
  const title = t(`series.scope.${action}Title`)

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <AlertDialogContent data-testid="event-series-scope-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              action === 'delete'
                ? 'series.scope.deleteDescription'
                : 'series.scope.editDescription'
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a radio group of styled labels; fieldset would change layout */}
        <div role="radiogroup" aria-label={title} className="flex flex-col gap-2 py-2">
          {SCOPES.map((scope) => (
            // oxlint-disable-next-line jsx-a11y/label-has-associated-control -- label wraps its radio input
            <label
              key={scope}
              data-testid={`event-series-scope-${scope}`}
              className={cn(
                'flex items-center gap-3 rounded-sm border px-3 py-2 text-sm transition-colors',
                !enabled(scope)
                  ? 'cursor-not-allowed border-border text-muted-foreground opacity-60'
                  : selected === scope
                    ? 'cursor-pointer border-primary bg-primary/5'
                    : 'cursor-pointer border-border hover:bg-accent/50'
              )}
            >
              <input
                type="radio"
                name="eventSeriesScope"
                checked={selected === scope}
                disabled={!enabled(scope)}
                aria-describedby={
                  !enabled(scope) ? 'event-series-scope-this-unavailable' : undefined
                }
                onChange={() => setPicked(scope)}
                className="size-4 accent-primary"
              />
              {t(`series.scope.${scope}`)}
            </label>
          ))}
        </div>
        {thisUnavailable && (
          <p
            id="event-series-scope-this-unavailable"
            data-testid="event-series-scope-this-unavailable"
            className="text-xs text-muted-foreground"
          >
            {t(`series.scope.thisUnavailable.${thisUnavailable}`)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>{tCommon('button.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="event-series-scope-confirm"
            onClick={() => onConfirm(selected)}
            className={cn(
              action === 'delete' &&
                'bg-destructive text-destructive-foreground hover:bg-destructive/90'
            )}
          >
            {action === 'delete' ? tCommon('button.delete') : tCommon('button.save')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
