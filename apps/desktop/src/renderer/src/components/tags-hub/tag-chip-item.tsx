import * as React from 'react'
import { memo, useCallback } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { getTagColors, tagLabelColor } from '@/components/note/tags-row/tag-colors'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { cn } from '@/lib/utils'
import { List } from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'
import { tagHasFields, useTagSchemas } from '@/features/tag-fields/use-tag-schemas'
import type { HubTag } from '@/hooks/use-tag-categories'

export interface TagChipContentProps {
  tag: HubTag
  className?: string
  /**
   * When provided by a parent list, skips per-chip `useTagSchemas()` and `useT()`
   * subscriptions so large vaults do not mount 1,000+ query observers.
   */
  hasFields?: boolean
  /** Pre-translated `tagFields.hub.hasFields` label paired with `hasFields`. */
  hasFieldsLabel?: string
}

interface TagChipVisualProps {
  tag: HubTag
  className?: string
  hasFields: boolean
  hasFieldsLabel?: string
}

const TagChipVisual = memo(function TagChipVisual({
  tag,
  className,
  hasFields,
  hasFieldsLabel
}: TagChipVisualProps): React.JSX.Element {
  const colors = getTagColors(tag.color, tag.tag)

  return (
    <span
      style={{ backgroundColor: `${colors.text}1F`, color: tagLabelColor(colors.text) }}
      className={cn(
        'flex h-7 min-w-0 items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] font-medium leading-4',
        className
      )}
    >
      {tag.icon ? (
        <NoteIconDisplay value={tag.icon} className="size-3.5 shrink-0 text-xs leading-none" />
      ) : (
        <span aria-hidden className="shrink-0 opacity-60">
          #
        </span>
      )}
      <span className="min-w-0 truncate">{tag.tag}</span>
      {hasFields ? (
        <List
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role kept: the semantic tag (output/progress/fieldset/etc.) brings default styling/semantics that would change the layout
          role="img"
          aria-label={hasFieldsLabel}
          className="size-3 shrink-0 opacity-70"
        />
      ) : null}
      <span className="text-[11px] tabular-nums text-foreground/80">{tag.count}</span>
    </span>
  )
})

function TagChipContentWithSchema({
  tag,
  className
}: {
  tag: HubTag
  className?: string
}): React.JSX.Element {
  const { t } = useT('notes')
  const hasFields = tagHasFields(useTagSchemas().data, tag.tag)
  return (
    <TagChipVisual
      tag={tag}
      className={className}
      hasFields={hasFields}
      hasFieldsLabel={hasFields ? t('tagFields.hub.hasFields') : undefined}
    />
  )
}

/**
 * The chip's visuals, carrying no dnd-kit hooks of their own. `TagChipItem`
 * wraps this for the page; `DragOverlay` renders it directly, so the ghost
 * under the cursor is the chip itself rather than a lookalike that can drift
 * out of sync. Same split as `KanbanCardContent` / `KanbanDragOverlay`.
 *
 * Keeps the sidebar's color model (`sidebar-tag-list.tsx`: `getTagColors`
 * driving both fill and text) but carries the hub's own chip geometry —
 * taller, softer corners, and a leading `#` in place of the sidebar's dot,
 * so a wrapping field of chips reads as tags rather than as status pills.
 * Always shows the full tag name (never just the leaf segment) and always
 * shows the item count.
 */
export function TagChipContent({
  tag,
  className,
  hasFields,
  hasFieldsLabel
}: TagChipContentProps): React.JSX.Element {
  if (hasFields !== undefined) {
    return (
      <TagChipVisual
        tag={tag}
        className={className}
        hasFields={hasFields}
        hasFieldsLabel={hasFieldsLabel}
      />
    )
  }
  return <TagChipContentWithSchema tag={tag} className={className} />
}

export interface TagChipButtonProps {
  tag: HubTag
  onOpen: (tag: string) => void
  hasFields?: boolean
  hasFieldsLabel?: string
}

/**
 * Non-sortable tag chip button used in A-Z view and while search filtering is
 * active, avoiding `@dnd-kit/sortable` hook subscriptions when drag-and-drop
 * reordering is disabled.
 */
export const TagChipButton = memo(function TagChipButton({
  tag,
  onOpen,
  hasFields,
  hasFieldsLabel
}: TagChipButtonProps): React.JSX.Element {
  const handleClick = useCallback(() => {
    onOpen(tag.tag)
  }, [onOpen, tag.tag])

  return (
    <button
      type="button"
      onClick={handleClick}
      title={`${tag.tag} (${tag.count})`}
      className="flex min-w-0 rounded-[7px] focus-visible:ring-2 focus-visible:ring-foreground"
    >
      <TagChipContent tag={tag} hasFields={hasFields} hasFieldsLabel={hasFieldsLabel} />
    </button>
  )
})

export interface TagChipItemProps {
  tag: HubTag
  /** The category this chip currently belongs to (null = uncategorized). */
  categoryId: string | null
  onOpen: (tag: string) => void
  hasFields?: boolean
  hasFieldsLabel?: string
}

/**
 * One tag chip in the tag hub, as a dnd-kit sortable item: the whole chip is
 * both the click target (open the tag) and the drag handle, the same pattern
 * as `kanban-card.tsx` — a short pointer press opens it, a 5px+ drag moves
 * it (see the PointerSensor `distance` activation constraint configured on
 * the page). Keyboard drag uses Space/arrow/Space rather than Enter/Space so
 * focusing a chip and pressing Enter still opens it (see the page's
 * `KeyboardSensor` `keyboardCodes` override).
 *
 * While a drag is in flight the page has already previewed this chip into
 * the bucket it is hovering, so this node is the placeholder sitting at the
 * destination. It recedes rather than disappearing, which is what gives the
 * drag its "slot opened here" reading — the opaque copy under the cursor is
 * the `DragOverlay`.
 */
export const TagChipItem = memo(function TagChipItem({
  tag,
  categoryId,
  onOpen,
  hasFields,
  hasFieldsLabel
}: TagChipItemProps): React.JSX.Element {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tag.tag,
    data: { type: 'tag' as const, tag: tag.tag, categoryId }
  })

  const handleClick = useCallback(() => {
    onOpen(tag.tag)
  }, [onOpen, tag.tag])

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition
  }

  return (
    <button
      ref={setNodeRef}
      style={style}
      type="button"
      onClick={handleClick}
      title={`${tag.tag} (${tag.count})`}
      className={cn(
        'flex min-w-0 cursor-grab rounded-[7px] active:cursor-grabbing',
        isDragging && 'opacity-40'
      )}
      {...attributes}
      {...listeners}
    >
      <TagChipContent tag={tag} hasFields={hasFields} hasFieldsLabel={hasFieldsLabel} />
    </button>
  )
})

export default TagChipItem
