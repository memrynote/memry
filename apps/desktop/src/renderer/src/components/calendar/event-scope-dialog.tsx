import { useId, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import type { CalendarEventOccurrenceScope } from '@memry/contracts/calendar-api'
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/utils'

export type EventScopeAction = 'edit' | 'delete'

export interface EventScopeRequest {
  action: EventScopeAction
  /** False when the edit changes how the event repeats, which one occurrence cannot take. */
  allowThis: boolean
  /** The provider that gets the series when it cannot take an edit of one occurrence. */
  thisBlockedBy?: string | null
}

interface EventScopeDialogProps {
  request: EventScopeRequest | null
  onChoose: (scope: CalendarEventOccurrenceScope | null) => void
}

const SCOPES: readonly CalendarEventOccurrenceScope[] = ['this', 'following', 'all']

/** Which occurrences of a repeating event an edit, move or delete reaches (#7731). */
export function EventScopeDialog({ request, onChoose }: EventScopeDialogProps): React.JSX.Element {
  const { t } = useT('calendar')
  const { t: tCommon } = useT('common')
  const idPrefix = useId()
  const [picked, setPicked] = useState<CalendarEventOccurrenceScope>('this')
  const scopes = SCOPES.filter((scope) => scope !== 'this' || request?.allowThis !== false)
  const blockedBy = request?.thisBlockedBy ?? null
  const enabled = scopes.filter((scope) => scope !== 'this' || !blockedBy)
  const selected = enabled.includes(picked) ? picked : enabled[0]
  const isDelete = request?.action === 'delete'
  const providerName =
    blockedBy === 'google'
      ? t('providers.google.name')
      : blockedBy === 'caldav'
        ? t('providers.caldav.name')
        : blockedBy

  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && onChoose(null)}>
      <AlertDialogContent className="max-w-sm" data-testid="event-scope-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {isDelete ? t('event-scope.delete-title') : t('event-scope.edit-title')}
          </AlertDialogTitle>
          <AlertDialogDescription className="sr-only">
            {t('event-scope.description')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <RadioGroup
          value={selected}
          onValueChange={(value) => {
            const scope = SCOPES.find((candidate) => candidate === value)
            if (scope) setPicked(scope)
          }}
          className="gap-1 py-1"
        >
          {scopes.map((scope) => {
            const disabled = !enabled.includes(scope)
            return (
              <label
                key={scope}
                htmlFor={`${idPrefix}-${scope}`}
                className={cn(
                  'flex items-start gap-3 rounded-md px-2 py-2 text-sm transition-colors',
                  disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-accent'
                )}
              >
                <RadioGroupItem
                  id={`${idPrefix}-${scope}`}
                  value={scope}
                  disabled={disabled}
                  aria-labelledby={`${idPrefix}-${scope}-name`}
                  aria-describedby={disabled ? `${idPrefix}-${scope}-why` : undefined}
                  className="mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span
                    id={`${idPrefix}-${scope}-name`}
                    className={cn(disabled && 'text-muted-foreground')}
                  >
                    {t(`event-scope.${scope}`)}
                  </span>
                  {disabled && (
                    <span
                      id={`${idPrefix}-${scope}-why`}
                      data-testid="event-scope-this-unavailable"
                      className="text-xs text-muted-foreground"
                    >
                      {t('event-scope.this-unavailable', { provider: providerName })}
                    </span>
                  )}
                </span>
              </label>
            )
          })}
        </RadioGroup>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => onChoose(null)}>
            {tCommon('button.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="event-scope-confirm"
            onClick={() => {
              setPicked('this')
              onChoose(selected)
            }}
            className={cn(
              isDelete && 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
            )}
          >
            {isDelete ? tCommon('button.delete') : t('event-scope.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
