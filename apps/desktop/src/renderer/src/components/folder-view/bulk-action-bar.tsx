/**
 * Bulk Action Bar
 *
 * Floating toolbar shown when one or more notes are selected in the folder
 * table view. Mirrors the Paper "Folder View — Linear" bulk-action design:
 * count pill, Move / Copy links / Add tag / Set icon / Export, then Delete and
 * a clear (X).
 */

import { foldTag } from '@memry/shared/tag-fold'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Download, FolderInput, Link, Pin, Smile, Tag, Trash2, X } from '@/lib/icons'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import type { TagMetaMap } from '@/components/folder-view/note-card-pieces'
import type { ViewScope } from '@memry/contracts/folder-view-api'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { tagsService } from '@/services/tags-service'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { toast } from 'sonner'

const LazyEmojiPicker = lazy(async () => ({
  default: (await import('@/components/note/note-title/EmojiPicker')).EmojiPicker
}))

const log = createLogger('Component:BulkActionBar')

/**
 * Minimal shape of a selected row needed to tell notes apart from tasks and
 * inbox items. Absent `kind` means 'note' (folder scope rows carry no
 * `kind` at all — see `NoteWithProperties.kind` in the folder-view contract).
 */
export interface BulkActionRow {
  id: string
  kind?: 'note' | 'task' | 'inbox'
  /** The row's current icon, so the picker can offer Remove. */
  emoji?: string | null
  /** The row's current icon badge color. */
  iconColor?: string | null
}

interface BulkActionBarProps {
  /** Number of selected rows */
  count: number
  /** What the view is scoped to. Pin-to-tag only shows under tag scope. */
  scope?: ViewScope
  /** Selected rows, used to tell notes apart from task/inbox rows for the
   *  note-only guard on pin/delete/move. Defaults to empty (folder scope
   *  today only ever has note rows, so the guard is a no-op there). */
  selectedRows?: BulkActionRow[]
  /** Existing tag names for add-tag suggestions */
  availableTags?: string[]
  /** Per-tag icon + color (keyed by lowercased name) for suggestion glyphs */
  tagMeta?: TagMetaMap
  onMove: () => void
  onCopyLinks: () => void
  onAddTag: (tag: string) => void
  /** Apply one icon to every selected note, or remove it with `null` */
  onSetIcon: (icon: string | null) => void
  /** Apply one icon background color to every selected note, or reset with `null` */
  onSetIconColor?: (iconColor: string | null) => void
  onExport: () => void
  onDelete: () => void
  onClear: () => void
  className?: string
}

interface BarButtonProps {
  icon: typeof FolderInput
  label: string
  onClick?: () => void
  destructive?: boolean
  disabled?: boolean
}

function BarButton({
  icon: Icon,
  label,
  onClick,
  destructive,
  disabled
}: BarButtonProps): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors',
        destructive ? 'text-destructive hover:bg-destructive/10' : 'text-foreground hover:bg-muted',
        disabled && 'pointer-events-none opacity-40'
      )}
    >
      <Icon className="size-3.5 shrink-0" />
      {label}
    </button>
  )
}

function Divider(): React.JSX.Element {
  return <div className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden="true" />
}

const EMPTY_ROWS: BulkActionRow[] = []
const EMPTY_TAGS: string[] = []

export function BulkActionBar({
  count,
  scope,
  selectedRows = EMPTY_ROWS,
  availableTags = EMPTY_TAGS,
  tagMeta,
  onMove,
  onCopyLinks,
  onAddTag,
  onSetIcon,
  onSetIconColor,
  onExport,
  onDelete,
  onClear,
  className
}: BulkActionBarProps): React.JSX.Element {
  const { t } = useT('notes')
  const [isPinning, setIsPinning] = useState(false)
  const [isIconPickerOpen, setIsIconPickerOpen] = useState(false)

  // Only note rows can be pinned, deleted, or moved — task/inbox rows carry
  // no tag pin concept and aren't valid delete/move targets from here.
  const noteRowIds = useMemo(
    () => selectedRows.filter((row) => (row.kind ?? 'note') === 'note').map((row) => row.id),
    [selectedRows]
  )
  const hasNonNoteRow = noteRowIds.length < selectedRows.length
  const firstIconRow = selectedRows.find((row) => (row.kind ?? 'note') === 'note' && !!row.emoji)
  const selectionHasIcon = Boolean(firstIconRow)

  const handlePinSelected = async (): Promise<void> => {
    if (scope?.kind !== 'tag' || noteRowIds.length === 0) return
    const tag = scope.tag
    setIsPinning(true)
    try {
      const results = await Promise.all(
        noteRowIds.map((noteId) => tagsService.pinNoteToTag({ noteId, tag }))
      )
      const failed = results.find((result) => !result.success)
      if (failed) {
        throw new Error(failed.error ?? t('tagView.pin.failed'))
      }
      toast.success(t('tagView.pin.success', { count: noteRowIds.length }))
      onClear()
    } catch (err) {
      log.error('Failed to pin note(s) to tag', err)
      toast.error(extractErrorMessage(err, t('tagView.pin.failed')))
    } finally {
      setIsPinning(false)
    }
  }

  return (
    <div
      role="toolbar"
      aria-label={t('bulkActions.toolbarAria')}
      className={cn(
        'flex h-11 shrink-0 items-center gap-0.5 rounded-xl border border-border bg-popover ps-1.5 pe-2 text-xs shadow-lg',
        'animate-in fade-in slide-in-from-bottom-2 duration-150',
        className
      )}
    >
      <div className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--tint)]/10 px-2.5">
        <span className="font-bold tabular-nums text-[var(--tint)]">{count}</span>
        <span className="font-medium text-[var(--tint)]">{t('bulkActions.selected')}</span>
      </div>

      <Divider />

      <BarButton
        icon={FolderInput}
        label={t('bulkActions.move')}
        onClick={onMove}
        disabled={hasNonNoteRow}
      />
      <BarButton icon={Link} label={t('bulkActions.copyLinks')} onClick={onCopyLinks} />
      <AddTagButton
        label={t('bulkActions.addTag')}
        placeholder={t('bulkActions.tagNamePlaceholder')}
        availableTags={availableTags}
        tagMeta={tagMeta}
        onAddTag={onAddTag}
      />
      <Popover open={isIconPickerOpen} onOpenChange={setIsIconPickerOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={noteRowIds.length === 0}
            className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40"
          >
            <Smile className="size-3.5 shrink-0" />
            {t('bulkActions.setIcon')}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="center"
          side="top"
          sideOffset={8}
          className="w-auto border-0 bg-transparent p-0 shadow-none"
        >
          <Suspense fallback={null}>
            <LazyEmojiPicker
              isOpen
              embedded
              onClose={() => setIsIconPickerOpen(false)}
              onSelect={(icon) => onSetIcon(icon)}
              onRemove={() => onSetIcon(null)}
              hasEmoji={selectionHasIcon}
              allowColor={Boolean(onSetIconColor)}
              currentIcon={firstIconRow?.emoji ?? null}
              iconColor={firstIconRow?.iconColor ?? null}
              onColorChange={onSetIconColor}
            />
          </Suspense>
        </PopoverContent>
      </Popover>
      <BarButton icon={Download} label={t('bulkActions.export')} onClick={onExport} />

      {scope?.kind === 'tag' && (
        <BarButton
          icon={Pin}
          label={t('tagView.pin.action', { count: noteRowIds.length })}
          onClick={() => void handlePinSelected()}
          disabled={isPinning || noteRowIds.length === 0}
        />
      )}

      <Divider />

      <BarButton
        icon={Trash2}
        label={t('bulkActions.delete')}
        onClick={onDelete}
        destructive
        disabled={hasNonNoteRow}
      />

      <button
        type="button"
        onClick={onClear}
        aria-label={t('bulkActions.clearAria')}
        className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <X className="size-4" strokeWidth={2} />
      </button>
    </div>
  )
}

interface AddTagButtonProps {
  label: string
  placeholder: string
  availableTags: string[]
  tagMeta?: TagMetaMap
  onAddTag: (tag: string) => void
}

function AddTagButton({
  label,
  placeholder,
  availableTags,
  tagMeta,
  onAddTag
}: AddTagButtonProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')

  const suggestions = useMemo(() => {
    const query = value.trim().toLowerCase().replace(/^#/, '')
    if (!query) return availableTags.slice(0, 6)
    return availableTags.filter((tag) => tag.toLowerCase().includes(query)).slice(0, 6)
  }, [value, availableTags])

  const apply = (tag: string): void => {
    const clean = tag.trim().replace(/^#/, '')
    if (!clean) return
    onAddTag(clean)
    setValue('')
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-foreground transition-colors hover:bg-muted"
        >
          <Tag className="size-3.5 shrink-0" />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-56 p-1.5">
        <Input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- focus moves here only after an explicit user action opens this editor/dialog/search field
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              apply(value)
            }
          }}
          placeholder={placeholder}
          className="h-8 text-xs"
        />
        {suggestions.length > 0 && (
          <div className="mt-1 max-h-40 overflow-y-auto">
            {suggestions.map((tag) => {
              const icon = tagMeta?.get(foldTag(tag))?.icon
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => apply(tag)}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-xs text-foreground transition-colors hover:bg-muted"
                >
                  {icon ? (
                    <NoteIconDisplay
                      value={icon}
                      className="size-3.5 shrink-0 text-center text-[13px] leading-none"
                    />
                  ) : (
                    <Tag className="size-3 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{tag}</span>
                </button>
              )
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export default BulkActionBar
