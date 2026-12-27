import { memo } from 'react'
import { useT } from '@memry/i18n/renderer'
import { FileText, X } from '@/lib/icons'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { IconPickerButton } from '@/components/icon-picker-button'
import type { ProjectLinkedNote } from '@memry/contracts/tasks-api'
import { HubRow, HUB_ROW_TITLE } from './hub-row'
import { useRelativeTime } from '../use-relative-time'

interface NoteRowProps {
  note: ProjectLinkedNote
  onOpen: (noteId: string) => void
  onIconChange: (noteId: string, icon: string | null) => void
  onColorChange?: (noteId: string, iconColor: string | null) => void
  /** Supplied only in the overview rail, where a pinned note can be unpinned. */
  onUnpin?: (noteId: string) => void
  ariaSetSize?: number
  ariaPosInSet?: number
  rowKey?: string
}

export const NoteRow = memo(function NoteRow({
  note,
  onOpen,
  onIconChange,
  onColorChange,
  onUnpin,
  ariaSetSize,
  ariaPosInSet,
  rowKey
}: NoteRowProps): React.JSX.Element {
  const { t, i18n } = useT('tasks')
  const relative = useRelativeTime(note.modifiedAt, i18n.language)
  const noteIconColor = note.iconColor ?? null

  return (
    <HubRow
      ariaSetSize={ariaSetSize}
      ariaPosInSet={ariaPosInSet}
      rowKey={rowKey}
      leading={
        <IconPickerButton
          hasIcon={!!note.emoji}
          onIconChange={(icon) => onIconChange(note.id, icon)}
          allowColor={Boolean(onColorChange)}
          currentIcon={note.emoji}
          iconColor={noteIconColor}
          onColorChange={onColorChange ? (color) => onColorChange(note.id, color) : undefined}
          ariaLabel={t('projectHub.rows.setNoteIcon', { title: note.title })}
        >
          {note.emoji ? (
            <NoteIconDisplay
              value={note.emoji}
              badge
              iconColor={noteIconColor}
              badgeClassName="size-[18px] rounded-[5px] text-[11px]"
            />
          ) : (
            <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
        </IconPickerButton>
      }
      onOpen={() => onOpen(note.id)}
      openLabel={t('projectHub.rows.openNote', { title: note.title })}
      trailing={
        <>
          <span className="min-w-9 shrink-0 whitespace-nowrap text-end tabular-nums">
            {relative}
          </span>
          {onUnpin ? (
            <button
              type="button"
              onClick={() => onUnpin(note.id)}
              aria-label={t('projectHub.rail.unpinNote', { title: note.title })}
              className="rounded-sm p-1 opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </>
      }
    >
      <span className={HUB_ROW_TITLE}>{note.title}</span>
    </HubRow>
  )
})
