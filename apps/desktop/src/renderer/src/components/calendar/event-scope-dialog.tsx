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
  const selected = scopes.includes(picked) ? picked : scopes[0]
  const isDelete = request?.action === 'delete'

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
          {scopes.map((scope) => (
            <label
              key={scope}
              htmlFor={`${idPrefix}-${scope}`}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm',
                'transition-colors hover:bg-accent'
              )}
            >
              <RadioGroupItem id={`${idPrefix}-${scope}`} value={scope} />
              {t(`event-scope.${scope}`)}
            </label>
          ))}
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
