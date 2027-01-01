import { useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useT } from '@memry/i18n/renderer'
import { calendarColorHex } from '@memry/contracts/calendar-colors'

import { X } from '@/lib/icons'

import { useAnchoredPopoverPosition } from './popover-position'
import { CalendarEventForm } from './calendar-event-form'
import { CalendarEventNotes } from './calendar-event-notes'
import { CALENDAR_CARD_CLASS, CARD_ICON_BUTTON_CLASS, CalendarCardHeader } from './calendar-card'
import type { AnchorRect, CalendarEventDraft } from './types'
import type {
  CalendarEventAttendeeRecord as CalendarAttendee,
  CalendarEventConferenceDataRecord as CalendarConferenceData,
  CalendarEventRemindersRecord as CalendarReminders,
  CalendarEventVisibility as CalendarVisibility
} from '@memry/contracts/calendar-api'

export interface CalendarEventReadOnlyMetadata {
  attendees: CalendarAttendee[] | null
  reminders: CalendarReminders | null
  visibility: CalendarVisibility | null
  conferenceData: CalendarConferenceData | null
}

interface CalendarEventPopoverProps {
  anchorRect: AnchorRect
  mode: 'create' | 'edit'
  /** Saved event id; absent/null while the popover is drafting a new, unsaved event. */
  eventId?: string | null
  draft: CalendarEventDraft
  isSaving: boolean
  onDraftChange: (next: CalendarEventDraft) => void
  onSave: () => void | Promise<void>
  onDismiss: () => void
  /** M5: read-only rich metadata (attendees/reminders/visibility/Meet link) shown below the form. */
  readOnlyMetadata?: CalendarEventReadOnlyMetadata
  /** Opens a note linked to the saved event. */
  onOpenNote: (noteId: string) => void
}

const EVENT_POPOVER_WIDTH = 320

// Compare what would be saved, not the history of edits (e.g. tagsChanged).
function draftKey({
  tags,
  tagsChanged: _changed,
  reminders,
  recurrenceRule,
  ...fields
}: CalendarEventDraft): string {
  return JSON.stringify({
    ...fields,
    title: fields.title.trim(),
    description: fields.description.trim(),
    recurrenceRule: recurrenceRule ?? null,
    tags: tags?.toSorted() ?? [],
    useDefault: reminders?.useDefault ?? false,
    overrides:
      reminders?.overrides.map(({ method, minutes }) => `${method}:${minutes}`).toSorted() ?? []
  })
}

/**
 * A save of a repeating event's occurrence asks for its scope in an alert dialog, and custom
 * repeat opens a dialog; interacting with either is not a click away from the editor, which
 * keeps the draft if the user cancels.
 */
const isNestedOverlayInteraction = (target: HTMLElement | null): boolean =>
  Boolean(
    target?.closest(
      '[data-radix-popper-content-wrapper], [role="alertdialog"], [role="dialog"], dialog'
    )
  ) || document.querySelector('[role="alertdialog"]') !== null

export function CalendarEventPopover({
  anchorRect,
  mode,
  eventId,
  draft,
  isSaving,
  onDraftChange,
  onSave,
  onDismiss,
  readOnlyMetadata,
  onOpenNote
}: CalendarEventPopoverProps): React.JSX.Element {
  const { t } = useT('calendar')

  const [initialDraft] = useState(() => draftKey(draft))
  const [confirming, setConfirming] = useState(false)
  const dirty = draftKey(draft) !== initialDraft

  function requestDismiss(): void {
    if (isSaving) return
    if (dirty) setConfirming(true)
    else onDismiss()
  }

  const position = useAnchoredPopoverPosition(anchorRect, {
    width: EVENT_POPOVER_WIDTH,
    estimatedHeight: 420
  })
  const title = mode === 'create' ? t('form.create-calendar-event') : t('form.edit-calendar-event')
  const dotColor = draft.color ? calendarColorHex(draft.color) : 'var(--cal-indigo-rail)'

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) requestDismiss()
      }}
      modal={false}
    >
      <DialogPrimitive.Portal>
        {/* Keep a click away from also opening another event over the pending draft. */}
        <div aria-hidden hidden={!dirty && !isSaving} className="fixed inset-0 z-50" />
        <DialogPrimitive.Content
          data-testid="event-edit-popover"
          aria-label={title}
          onOpenAutoFocus={(e) => {
            // The form focuses the title input itself on mount.
            e.preventDefault()
          }}
          onPointerDownOutside={(e) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; handler only runs for element targets
            const target = e.target as HTMLElement | null
            if (isNestedOverlayInteraction(target)) {
              e.preventDefault()
            }
          }}
          onInteractOutside={(e) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; handler only runs for element targets
            const target = e.target as HTMLElement | null
            if (isNestedOverlayInteraction(target)) {
              e.preventDefault()
            }
          }}
          className={CALENDAR_CARD_CLASS}
          ref={position.ref}
          // oxlint-disable-next-line react/refs -- position.ref is a callback ref from usePopoverPosition, not a ref object read during render
          style={position.style}
        >
          {position.arrow}
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {t('form.event-editor-description')}
          </DialogPrimitive.Description>

          <CalendarCardHeader
            dotStyle={{ backgroundColor: dotColor }}
            label={mode === 'create' ? t('time.new-event') : t('event-card.kind')}
            actions={
              <>
                <output className="truncate text-xs text-foreground">
                  {dirty && !isSaving && t('form.unsaved-changes')}
                </output>
                <DialogPrimitive.Close
                  disabled={isSaving}
                  className={CARD_ICON_BUTTON_CLASS}
                  aria-label={t('event-card.close')}
                  title={t('event-card.close')}
                >
                  <X className="size-3.5" />
                </DialogPrimitive.Close>
              </>
            }
          />

          <CalendarEventForm
            mode={mode}
            eventId={eventId}
            draft={draft}
            isSaving={isSaving}
            onDraftChange={onDraftChange}
            onSave={onSave}
            onDismiss={requestDismiss}
            dismissConfirmation={
              confirming
                ? {
                    onKeepEditing: () => setConfirming(false),
                    onDiscard: onDismiss
                  }
                : undefined
            }
            readOnlyMetadata={readOnlyMetadata}
          />

          {mode === 'edit' && eventId && (
            <CalendarEventNotes
              target={{ sourceType: 'event', sourceId: eventId, title: draft.title }}
              onOpenNote={onOpenNote}
            />
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export default CalendarEventPopover
