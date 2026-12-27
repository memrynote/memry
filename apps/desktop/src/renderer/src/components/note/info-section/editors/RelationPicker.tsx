import { useState } from 'react'
import { cn } from '@/lib/utils'
import { getCachedDateTimeFormat } from '@/lib/time-format'
import { formatRelationUri, type RelationKind } from '@memry/contracts/relation-uri'
import { FileText, CheckSquare, Calendar, PenTool, BookOpen, type AppIcon } from '@/lib/icons'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { FilterSearchHeader } from '@/components/ui/filter-search-header'
import { Picker } from '@/components/ui/picker'
import { useT } from '@memry/i18n/renderer'
import { ObjectRelationPicker } from '@/features/tag-fields/object-relation-picker'
import { useRelationSearch, type RelationSearchResult } from './use-relation-search'

const GROUP_ICONS: Record<RelationKind, AppIcon> = {
  note: FileText,
  task: CheckSquare,
  event: Calendar,
  'external-event': Calendar,
  canvas: PenTool,
  journal: BookOpen
}

interface RelationPickerProps {
  /** Called with a `memry://<kind>/<id>` URI when a result is picked. */
  onSelect: (uri: string) => void
  targetTag?: string | null
  selected?: readonly string[]
}

/**
 * Search content for the relation property picker: a search input plus
 * results grouped into Notes & Files / Tasks / Events / Canvases / Journal. Meant to be mounted
 * inside a Radix Popover by the caller (see RelationEditor's "+" trigger) —
 * this component owns no open/close state of its own, matching how
 * EmojiPicker is dropped into TagIconChip's PopoverContent.
 */
export function RelationPicker({
  onSelect,
  targetTag,
  selected
}: RelationPickerProps): React.JSX.Element {
  if (targetTag) {
    return <ObjectRelationPicker targetTag={targetTag} selected={selected} onSelect={onSelect} />
  }
  return <AnyRelationPicker onSelect={onSelect} />
}

const RELATION_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  year: 'numeric'
}
const RELATION_DATE_KEY = 'day=numeric&month=short&year=numeric'

function AnyRelationPicker({ onSelect }: { onSelect: (uri: string) => void }): React.JSX.Element {
  const { t, i18n } = useT('notes')
  const [query, setQuery] = useState('')
  const dateFormat = getCachedDateTimeFormat(
    i18n.language,
    RELATION_DATE_OPTIONS,
    RELATION_DATE_KEY
  )
  const { notes, tasks, events, canvases, journals, loading } = useRelationSearch(query)

  const trimmed = query.trim()
  const hasResults =
    notes.length > 0 ||
    tasks.length > 0 ||
    events.length > 0 ||
    canvases.length > 0 ||
    journals.length > 0

  const renderGroup = (
    kind: RelationKind,
    heading: string,
    items: RelationSearchResult[]
  ): React.JSX.Element | null => {
    if (items.length === 0) return null
    const Icon = GROUP_ICONS[kind]
    return (
      <Picker.Section label={heading.toUpperCase()}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props, jsx-a11y/prefer-tag-over-role -- required aria state is managed by the owning widget; ARIA widget pattern; native tag would change styling or behavior
            role="option"
            onClick={() => onSelect(formatRelationUri(item.kind ?? kind, item.id))}
            className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-start transition-colors hover:bg-accent focus:outline-none focus-visible:bg-accent"
          >
            {item.icon ? (
              <NoteIconDisplay
                value={item.icon}
                badge
                iconColor={item.iconColor}
                badgeClassName="size-[18px] rounded-[5px] text-[11px]"
              />
            ) : (
              <Icon
                className={cn(
                  'size-3.5 shrink-0 text-muted-foreground',
                  item.unwritten && 'opacity-60'
                )}
                aria-hidden
              />
            )}
            <span
              className={cn(
                'truncate',
                item.unwritten &&
                  'text-muted-foreground underline decoration-dashed underline-offset-4'
              )}
            >
              {item.title}
            </span>
            {item.unwritten && (
              <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                {t('properties.relation.unwrittenDay')}
              </span>
            )}
            {item.startAt && (
              <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                {dateFormat.format(new Date(item.startAt))}
              </span>
            )}
          </button>
        ))}
      </Picker.Section>
    )
  }

  return (
    <div className="flex w-72 flex-col text-[13px] leading-4 [font-synthesis:none]">
      <FilterSearchHeader
        value={query}
        onChange={setQuery}
        placeholder={t('properties.relation.searchPlaceholder')}
      />
      <Picker.List className="max-h-64 overflow-y-auto">
        {renderGroup('note', t('properties.relation.groupNotes'), notes)}
        {renderGroup('task', t('properties.relation.groupTasks'), tasks)}
        {renderGroup('event', t('properties.relation.groupEvents'), events)}
        {renderGroup('canvas', t('properties.relation.groupCanvases'), canvases)}
        {renderGroup('journal', t('properties.relation.groupJournals'), journals)}
        {trimmed !== '' && !hasResults && !loading && (
          <Picker.Empty message={t('properties.relation.empty')} />
        )}
      </Picker.List>
    </div>
  )
}
