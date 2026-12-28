import { memo, useCallback, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import type { PropertyNoteUsage, PropertyUsage } from '@memry/contracts/properties-api'
import { useT } from '@memry/i18n/renderer'
import { useTabActions } from '@/contexts/tabs'
import { useSettingsModal } from '@/contexts/settings-modal-context'
import { notesService } from '@/services/notes-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { AlertTriangle, FileText } from '@/lib/icons'
import { cn } from '@/lib/utils'

const propertyUsageKeys = {
  all: ['property-usage'] as const,
  notes: (name: string) => ['property-usage', name] as const
}

// Nothing invalidates these when a note's properties change, so every mount
// of the section reads the index again rather than show a count from before.
const READ_ON_MOUNT = 0

const VIRTUALIZE_THRESHOLD = 30
const ROW_HEIGHT_PX = 28
const VIRTUAL_OVERSCAN = 6
const VIRTUAL_INITIAL_RECT: Rect = { width: 480, height: 320 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

const PropertyNoteRow = memo(function PropertyNoteRow({
  note,
  mismatchText,
  onOpen,
  className,
  style
}: {
  note: PropertyNoteUsage
  mismatchText: string
  onOpen: (note: PropertyNoteUsage) => void
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <li className={className} style={style}>
      <button
        type="button"
        onClick={() => onOpen(note)}
        className="flex h-7 w-full items-center gap-2 rounded-md ps-5 pe-1 py-1 text-start hover:bg-muted/60"
      >
        {note.emoji ? (
          <NoteIconDisplay
            value={note.emoji}
            badge
            iconColor={note.iconColor}
            badgeClassName="size-[18px] rounded-[5px] text-[11px]"
          />
        ) : (
          <FileText className="size-3.5 shrink-0 text-muted-foreground/70" />
        )}
        <span className="min-w-0 grow truncate text-[13px]/4 text-foreground">{note.title}</span>
        {note.mismatch && (
          <span className="flex shrink-0 items-center gap-1 text-xs/4 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="size-3" aria-hidden="true" />
            {mismatchText}
          </span>
        )}
      </button>
    </li>
  )
})

function VirtualizedPropertyNotesList({
  notes,
  mismatchText,
  onOpen
}: {
  notes: readonly PropertyNoteUsage[]
  mismatchText: string
  onOpen: (note: PropertyNoteUsage) => void
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: notes.length,
    getScrollElement,
    estimateSize: () => ROW_HEIGHT_PX,
    getItemKey: (index) => notes[index]?.id ?? index,
    overscan: VIRTUAL_OVERSCAN,
    initialRect: VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect
  })

  return (
    <div ref={scrollRef} className="max-h-[320px] overflow-y-auto">
      <ul className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const note = notes[virtualRow.index]
          if (!note) return null
          return (
            <PropertyNoteRow
              key={note.id}
              note={note}
              mismatchText={mismatchText}
              onOpen={onOpen}
              className={cn('absolute top-0 start-0 end-0')}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            />
          )
        })}
      </ul>
    </div>
  )
}

/** Note counts per property name. */
export function usePropertyUsage(): Map<string, PropertyUsage> {
  const { data } = useQuery({
    queryKey: propertyUsageKeys.all,
    queryFn: () => notesService.getPropertyUsage(),
    staleTime: READ_ON_MOUNT
  })
  return useMemo(() => new Map((data ?? []).map((usage) => [usage.name, usage])), [data])
}

/**
 * The notes that use one property. A property is vault-wide, so a `rating` on
 * a book and a `rating` on a film are the same property; this list is how the
 * user sees every place it is used, and which values its type cannot show.
 */
export function PropertyNotesList({
  name,
  typeLabel
}: {
  name: string
  typeLabel: string
}): React.JSX.Element {
  const { t } = useT('settings')
  const { openTab } = useTabActions()
  const { close: closeSettings } = useSettingsModal()
  const { data, isLoading, error } = useQuery({
    queryKey: propertyUsageKeys.notes(name),
    queryFn: () => notesService.listNotesWithProperty(name),
    staleTime: READ_ON_MOUNT
  })

  const handleOpenNote = useCallback(
    (note: PropertyNoteUsage) => {
      closeSettings()
      openTab({
        type: 'note',
        title: note.title,
        icon: 'file-text',
        emoji: note.emoji,
        iconColor: note.iconColor,
        path: `/notes/${note.id}`,
        entityId: note.id,
        isPinned: false,
        isModified: false,
        isPreview: true,
        isDeleted: false
      })
    },
    [closeSettings, openTab]
  )

  if (isLoading) {
    return <p className="ps-5 py-1 text-xs/4 text-muted-foreground">{t('properties.loading')}</p>
  }
  if (error) {
    return (
      <p className="ps-5 py-1 text-xs/4 text-destructive" role="alert">
        {extractErrorMessage(error, t('properties.usage.loadFailed'))}
      </p>
    )
  }
  if (!data || data.length === 0) {
    return <p className="ps-5 py-1 text-xs/4 text-muted-foreground">{t('properties.usage.none')}</p>
  }

  const mismatchText = t('properties.usage.mismatchNote', { type: typeLabel })

  if (data.length > VIRTUALIZE_THRESHOLD) {
    return (
      <VirtualizedPropertyNotesList
        notes={data}
        mismatchText={mismatchText}
        onOpen={handleOpenNote}
      />
    )
  }

  return (
    <ul className="flex max-h-[320px] flex-col overflow-y-auto">
      {data.map((note) => (
        <PropertyNoteRow
          key={note.id}
          note={note}
          mismatchText={mismatchText}
          onOpen={handleOpenNote}
        />
      ))}
    </ul>
  )
}
