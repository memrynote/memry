import { memo, useCallback, useContext, useMemo } from 'react'
import { useT } from '@memry/i18n/renderer'
import { calendarColorChipVars } from '@/lib/calendar-colors'
import { eventTypeChipVars } from '@/lib/event-type-colors'
import { createLogger } from '@/lib/logger'
import { formatTimeOfDay } from '@/lib/time-format'
import type { ClockFormat } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import { windowApi } from '@/services/window-service'
import { ImportedTagsContext } from './calendar-scope'
import { CalendarTaskStatus } from './calendar-task-status'
import { formatDurationShort, itemDurationMinutes } from './chip-duration'
import { InviteResponseLabel, inviteResponse } from './invite-response'
import type { AnchorRect } from './types'

const log = createLogger('CalendarItemChip')

/** Shortest timed item that gets a second line for its time and duration. */
const BLOCK_MIN_MINUTES = 45
/** Longest timed item whose title still keeps to a single line. */
const SINGLE_LINE_TITLE_MAX_MINUTES = 90

interface CalendarItemChipProps {
  item: CalendarProjectionItem
  clockFormat?: ClockFormat
  isSelected?: boolean
  /**
   * `block` is a timed chip in a day/week column: tall enough items stack the
   * time and duration under the title. `inline` (month cells, all-day rows,
   * span bars) keeps everything on one line.
   */
  layout?: 'inline' | 'block'
  /** Clock used to fade events that have already ended. Defaults to the current time. */
  now?: Date
  onClick?: (item: CalendarProjectionItem, rect: AnchorRect) => void
  onDeleteItem?: (item: CalendarProjectionItem) => void
  onAddToProject?: (eventId: string) => void
}

function canDeleteEvent(item: CalendarProjectionItem): boolean {
  return item.sourceType === 'event' && item.editability.canDelete
}

function canAddEventToProject(item: CalendarProjectionItem): boolean {
  return item.sourceType === 'event'
}

function hasEnded(item: CalendarProjectionItem, now: Date): boolean {
  // Only timed events fade. A past-due task still needs doing, and all-day
  // items are stored at UTC midnight, so "ended" would drift by the offset.
  if (item.isAllDay) return false
  if (item.sourceType !== 'event' && item.sourceType !== 'external_event') return false
  const end = new Date(item.endAt ?? item.startAt).getTime()
  return Number.isFinite(end) && end <= now.getTime()
}

/** Keeps pointer and key events on the checkbox from starting a chip drag. */
function stopDragStart(event: React.SyntheticEvent): void {
  event.stopPropagation()
}

export const CalendarItemChip = memo(function CalendarItemChip({
  item,
  clockFormat = '12h',
  isSelected: isSourceSelected = false,
  layout = 'inline',
  now,
  onClick,
  onDeleteItem,
  onAddToProject
}: CalendarItemChipProps): React.JSX.Element {
  const { t } = useT('calendar')
  // Selection follows the source task, so a repeating task's previews would
  // all light up; only the editable task itself shows as selected (#6760).
  const isSelected = isSourceSelected && !item.isOccurrence
  const isDone = item.task?.isCompleted ?? false
  const showTags = useContext(ImportedTagsContext)
  const taggable = item.sourceType === 'external_event' && showTags !== null
  const tagLabel = t('scope.tags')
  const deleteLabel = t('delete-dialog.context-menu-delete-label')
  const addToProjectLabel = t('delete-dialog.context-menu-add-to-project')
  const deletable = Boolean(onDeleteItem) && canDeleteEvent(item)
  const addableToProject = Boolean(onAddToProject) && canAddEventToProject(item)
  const interactive = Boolean(onClick) || deletable
  const showStatus = interactive && item.sourceType === 'task' && item.task !== undefined
  const isOutline = item.visualType === 'note_date'
  const displayColor = item.displayColor ?? undefined
  const response = inviteResponse(item)
  const isDeclined = response === 'declined'

  const durationMinutes = itemDurationMinutes(item)
  const isBlock =
    layout === 'block' &&
    !item.isAllDay &&
    durationMinutes !== null &&
    durationMinutes >= BLOCK_MIN_MINUTES
  const startLabel = item.isAllDay
    ? t('time.all-day')
    : formatTimeOfDay(new Date(item.startAt), clockFormat)
  const metaLabel = useMemo(() => {
    if (!isBlock || !item.endAt || durationMinutes === null) return startLabel
    const endLabel = formatTimeOfDay(new Date(item.endAt), clockFormat)
    return `${startLabel} – ${endLabel} · ${formatDurationShort(durationMinutes, t)}`
  }, [isBlock, item.endAt, durationMinutes, startLabel, clockFormat, t])

  const faded =
    item.isTriggered ||
    item.isOccurrence ||
    isDone ||
    isDeclined ||
    // oxlint-disable-next-line react/purity -- now prop defaults to the wall clock on each render so ended items fade on time
    (!isSelected && hasEnded(item, now ?? new Date()))
  const chipVars = useMemo(
    () => (displayColor ? calendarColorChipVars(displayColor) : eventTypeChipVars(item.visualType)),
    [displayColor, item.visualType]
  )

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!deletable && !addableToProject && !taggable) return
      const anchorRect = e.currentTarget.getBoundingClientRect()
      e.preventDefault()

      const menuItems = [
        ...(taggable ? [{ id: 'tags', label: tagLabel }] : []),
        ...(addableToProject ? [{ id: 'add-to-project', label: addToProjectLabel }] : []),
        ...(deletable ? [{ id: 'delete', label: deleteLabel, accelerator: 'Backspace' }] : [])
      ]

      void windowApi
        .showContextMenu(menuItems)
        .then((selectedId) => {
          if (selectedId === 'tags' && taggable) {
            showTags({ item, anchorRect })
          } else if (selectedId === 'delete' && onDeleteItem) {
            onDeleteItem(item)
          } else if (selectedId === 'add-to-project' && onAddToProject) {
            onAddToProject(item.sourceId)
          }
        })
        .catch((err: unknown) => {
          log.error(`context menu failed for ${item.sourceType} ${item.sourceId}`, err)
        })
    },
    [
      item,
      taggable,
      showTags,
      tagLabel,
      onDeleteItem,
      deletable,
      deleteLabel,
      onAddToProject,
      addableToProject,
      addToProjectLabel
    ]
  )

  const title = (
    <span
      className={cn(
        'min-w-0 text-xs font-semibold leading-4',
        isBlock && durationMinutes !== null && durationMinutes > SINGLE_LINE_TITLE_MAX_MINUTES
          ? 'line-clamp-2'
          : 'truncate',
        !isBlock && 'flex-1',
        isDone && 'text-muted-foreground line-through',
        isDeclined && 'line-through'
      )}
    >
      {item.title}
      <InviteResponseLabel response={response} />
    </span>
  )
  const meta = (
    <span
      className={cn(
        'shrink-0 truncate text-[11px] font-medium leading-[14px] tabular-nums',
        isSelected ? 'text-(--chip-solid-ink) opacity-90' : 'text-(--chip-meta)',
        isDone && 'text-muted-foreground',
        // On one line the title wins: the start time only shows once the chip
        // itself is wide enough to carry both without truncating the title.
        !isBlock && 'hidden @min-[10rem]/chip:inline'
      )}
    >
      {metaLabel}
    </span>
  )
  const content = isBlock ? (
    <span className="flex min-w-0 flex-col gap-px">
      {title}
      {meta}
    </span>
  ) : (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      {title}
      {meta}
    </span>
  )

  const faceClass = cn(
    'flex min-w-0 flex-1 text-start outline-none',
    isBlock ? 'items-start py-[3px]' : 'items-center',
    showStatus ? 'ps-1.5' : 'ps-[11px]',
    'pe-1.5 @min-[10rem]/chip:pe-2'
  )

  return (
    <div
      className={cn(
        '@container/chip relative flex h-full min-h-[20px] w-full min-w-0 overflow-hidden rounded-[6px]',
        isSelected
          ? 'bg-(--chip-solid) text-(--chip-solid-ink) shadow-sm'
          : 'bg-(--chip-surface) text-(--cal-ink)',
        isOutline && !isSelected && 'border border-dashed border-(--chip-rail)/50 bg-transparent',
        response && !isSelected && 'border border-(--chip-rail)/60 bg-transparent',
        response === 'tentative' &&
          !isSelected &&
          'bg-[image:repeating-linear-gradient(-45deg,var(--chip-surface)_0_4px,transparent_4px_8px)]',
        interactive &&
          !isSelected &&
          'transition-[background-color,transform] duration-100 ease-out hover:bg-[color-mix(in_srgb,var(--chip-rail)_12%,var(--chip-surface))] active:scale-[0.98]',
        isOutline &&
          interactive &&
          !isSelected &&
          'hover:bg-[color-mix(in_srgb,var(--chip-rail)_8%,transparent)]',
        interactive && 'has-focus-visible:ring-2 has-focus-visible:ring-(--tint-ring)',
        faded && 'opacity-60'
      )}
      style={chipVars}
      onContextMenu={deletable || addableToProject || taggable ? handleContextMenu : undefined}
      data-visual-type={item.visualType}
      data-calendar-projection={item.projectionId}
      data-event-color={displayColor}
      data-selected={isSelected ? 'true' : undefined}
      data-triggered={item.isTriggered ? 'true' : undefined}
      data-response={response ?? undefined}
      data-ended={faded && !item.isTriggered ? 'true' : undefined}
    >
      <span
        aria-hidden
        data-chip-rail
        className={cn(
          'pointer-events-none absolute inset-y-[3px] start-[3px] w-[3px] rounded-full',
          isSelected
            ? 'bg-[color-mix(in_srgb,var(--chip-solid-ink)_55%,transparent)]'
            : 'bg-(--chip-rail)'
        )}
      />
      {showStatus && item.task && (
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- stops drag start from the status checkbox inside; not itself a control
        <span
          data-testid="calendar-chip-status"
          className={cn(
            'flex shrink-0 ps-[11px]',
            isBlock ? 'items-start pt-[3px]' : 'items-center'
          )}
          onPointerDown={stopDragStart}
          onMouseDown={stopDragStart}
          onKeyDown={stopDragStart}
        >
          <CalendarTaskStatus
            taskId={item.sourceId}
            projectId={item.task.projectId}
            statusId={item.task.statusId}
            isCompleted={isDone}
            size="sm"
          />
        </span>
      )}
      {interactive ? (
        <button
          type="button"
          className={cn(faceClass, 'cursor-pointer')}
          onClick={(event) => {
            const root = event.currentTarget.closest('[data-visual-type]') ?? event.currentTarget
            const rect = root.getBoundingClientRect()
            const view = root.closest('[data-testid="calendar-view"]')
            const day = root.closest('[data-date]')?.getAttribute('data-date')
            onClick?.(item, {
              view,
              getElement: () => {
                if (root.isConnected) return root
                const column = day ? `[data-date="${day}"] ` : ''
                const chip = view?.querySelector(
                  `${column}[data-calendar-projection="${CSS.escape(item.projectionId)}"]`
                )
                // Promotion replaces the external projection with the selected native event.
                if (!chip && item.sourceType === 'external_event') {
                  return (
                    view?.querySelector(
                      `${column}[data-calendar-projection][data-selected="true"]`
                    ) ?? null
                  )
                }
                return chip ?? null
              },
              x: rect.left,
              y: rect.top,
              width: rect.width,
              height: rect.height
            })
          }}
        >
          {content}
        </button>
      ) : (
        <div className={faceClass}>{content}</div>
      )}
    </div>
  )
})

export default CalendarItemChip
