/**
 * InboxList Components
 *
 * Reusable list components for inbox items with multi-selection support,
 * collapsible time-based sections, and editorial styling.
 * Matches the design pattern from template-selector.
 */

import {
  memo,
  useState,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  createContext,
  useContext
} from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { useT } from '@memry/i18n/renderer'
import { ChevronRight, Pencil } from '@/lib/icons'
import type { ReminderMetadata } from '@memry/contracts/inbox-api'
import { Checkbox } from '@/components/ui/checkbox'
import { Pill } from '@/components/ui/pill'
import { QuickActions } from '@/components/quick-actions'
import { InlineQuickFile } from '@/components/inline-quick-file'
import { QuickFileDropdown, getFilteredFolders } from '@/components/quick-file-dropdown'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { metadataAs } from '@/components/inbox-detail/item-metadata'
import { InboxRowNameInput } from './inbox-row-name-input'
import { TypeIcon, TranscriptionStatus, ItemThumbnail } from './inbox-list-primitives'
import { isF2RenameEvent } from '@/lib/inline-rename-focus'
import {
  formatDuration,
  formatCompactRelativeTime,
  extractDomain,
  type TimePeriod
} from '@/lib/inbox-utils'
import { cn } from '@/lib/utils'
import {
  type DisplayDensity,
  DENSITY_CONFIG,
  type DensityConfig
} from '@/hooks/use-display-density'
import type { InboxItemListItem, InboxItemType, Folder } from '@/types'
import { canRenameInboxItem, formatShortMonthDay, getInboxItemPreview } from './inbox-list-utils'

type InboxItem = InboxItemListItem

// Grace period after the Snooze dropdown closes so Radix can finish its exit
// animation before QuickActions unmounts on an unhovered row.
const SNOOZE_EXIT_GRACE_MS = 200

// ============================================================================
// Context for selection and focus state
// ============================================================================

interface InboxListContextValue {
  selectedIds: Set<string>
  focusedId: string | null
  isInBulkMode: boolean
  density: DisplayDensity
  densityConfig: DensityConfig
  prefersReducedMotion: boolean
  onSelect: (id: string, shiftKey: boolean) => void
  onFocus: (id: string) => void
}

const InboxListContext = createContext<InboxListContextValue | null>(null)

function useInboxList(): InboxListContextValue {
  const context = useContext(InboxListContext)
  if (!context) {
    throw new Error('InboxListItem must be used within an InboxListSection')
  }
  return context
}

// ============================================================================
// InboxListSection - Collapsible section with header (like SelectableListSection)
// ============================================================================

export interface InboxListSectionProps {
  /** Section title (e.g., "Today", "Yesterday") */
  title: string
  /** Optional icon before title */
  icon?: React.ReactNode
  /** Number of items (shown as count badge) */
  count?: number
  /** If true, section can be collapsed */
  collapsible?: boolean
  /** Default collapsed state (only if collapsible) */
  defaultCollapsed?: boolean
  /** Controlled collapsed state (overrides internal state when provided) */
  collapsed?: boolean
  /** Callback when controlled collapsed state toggles */
  onToggleCollapse?: () => void
  /** Currently selected item IDs */
  selectedIds: Set<string>
  /** Currently focused item ID */
  focusedId: string | null
  /** Display density preference */
  density?: DisplayDensity
  /** Callback when an item is selected (with shift key support) */
  onSelect: (id: string, shiftKey: boolean) => void
  /** Callback when an item is focused */
  onFocus: (id: string) => void
  /** Section content (InboxListItem components) */
  children: React.ReactNode
  /** Additional class names */
  className?: string
}

export function InboxListSection({
  title,
  icon,
  count,
  collapsible = false,
  defaultCollapsed = false,
  collapsed,
  onToggleCollapse,
  selectedIds,
  focusedId,
  density = 'comfortable',
  onSelect,
  onFocus,
  children,
  className
}: InboxListSectionProps) {
  const [uncontrolledCollapsed, setUncontrolledCollapsed] = useState(defaultCollapsed)
  const isCollapsed = collapsed ?? uncontrolledCollapsed
  const isInBulkMode = selectedIds.size > 0
  const densityConfig = DENSITY_CONFIG[density]
  const prefersReducedMotion = useReducedMotion() ?? false

  const handleToggle = (): void => {
    if (!collapsible) return
    if (onToggleCollapse) {
      onToggleCollapse()
      return
    }
    setUncontrolledCollapsed((prev) => !prev)
  }

  const contextValue = useMemo(
    () => ({
      selectedIds,
      focusedId,
      isInBulkMode,
      density,
      densityConfig,
      prefersReducedMotion,
      onSelect,
      onFocus
    }),
    [
      selectedIds,
      focusedId,
      isInBulkMode,
      density,
      densityConfig,
      prefersReducedMotion,
      onSelect,
      onFocus
    ]
  )

  return (
    <InboxListContext.Provider value={contextValue}>
      <motion.section
        layout="position"
        transition={
          prefersReducedMotion ? { duration: 0 } : { type: 'spring', bounce: 0, duration: 0.35 }
        }
        className={className}
        aria-labelledby={`section-${title.toLowerCase().replace(/\s/g, '-')}`}
      >
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={collapsible ? !isCollapsed : undefined}
          className={cn(
            'flex items-center gap-1.5 w-full text-start py-2 px-2',
            collapsible && 'cursor-pointer group'
          )}
          disabled={!collapsible}
          id={`section-${title.toLowerCase().replace(/\s/g, '-')}`}
        >
          {collapsible && (
            <ChevronRight
              className={cn(
                'w-2.5 h-2.5 text-muted-foreground/40 transition-transform duration-200',
                !isCollapsed && 'rotate-90'
              )}
            />
          )}
          {icon && <span>{icon}</span>}
          <span
            className={cn(
              'text-xs font-semibold tracking-[0.02em] text-muted-foreground',
              'transition-colors'
            )}
          >
            {title}
          </span>
          {count !== undefined && (
            <span className="text-[11px] leading-[14px] text-muted-foreground/50 tabular-nums">
              {count}
            </span>
          )}
        </button>

        {!isCollapsed && <div className="space-y-px">{children}</div>}
      </motion.section>
    </InboxListContext.Provider>
  )
}

// ============================================================================
// InboxListItem - Selectable row with checkbox (like SelectableListItem but multi-select)
// ============================================================================

export interface InboxListItemProps {
  /** The inbox item */
  item: InboxItem
  /** Time period for timestamp formatting */
  period: TimePeriod
  /** Explicit selection state (bypasses InboxListContext fan-out when provided with isFocused/onSelect/onFocus) */
  isSelected?: boolean
  /** Explicit focus state */
  isFocused?: boolean
  /** Explicit bulk mode flag */
  isInBulkMode?: boolean
  /** Explicit display density */
  density?: DisplayDensity
  /** Lifted reduced-motion preference so rows avoid per-row matchMedia subscriptions */
  prefersReducedMotion?: boolean
  /** Explicit select callback */
  onSelect?: (id: string, shiftKey: boolean) => void
  /** Explicit focus callback */
  onFocus?: (id: string) => void
  /** When true, the parent owns a single hoisted Radix ContextMenu for the list */
  useHoistedContextMenu?: boolean
  /** Whether the hoisted context menu is currently open for this row */
  isContextMenuOpen?: boolean
  /** Controlled inline-rename state when the parent owns a hoisted ContextMenu */
  isRenaming?: boolean
  /** Request starting inline rename on this row (e.g. F2) */
  onStartRename?: (id: string) => void
  /** Cancel inline rename on this row */
  onCancelRename?: () => void
  /** Notify parent when this row's Snooze dropdown or custom dialog opens/closes */
  onSnoozeOpenChange?: (id: string, open: boolean) => void
  /** Total item count for virtualized ARIA list semantics */
  ariaSetSize?: number
  /** 1-based position in the full list for virtualized ARIA list semantics */
  ariaPosInSet?: number
  /** Whether the item is exiting (animating out) */
  isExiting?: boolean
  /** Whether Quick-File is active on this item */
  isQuickFileActive?: boolean
  /** Quick-File query string */
  quickFileQuery?: string
  /** Quick-File highlighted index */
  quickFileHighlightedIndex?: number
  /** Available folders for Quick-File */
  folders?: Folder[]
  /** Callbacks */
  onPreview: (id: string) => void
  onArchive: (id: string) => void
  onSnooze?: (id: string, snoozeUntil: string) => void
  onQuickFileQueryChange?: (query: string) => void
  onQuickFileSubmit?: () => void
  onQuickFileCancel?: () => void
  onQuickFileArrowDown?: () => void
  onQuickFileArrowUp?: () => void
  onQuickFileFolderSelect?: (folder: Folder) => void
  onRetryTranscription?: (id: string) => void
  /** Rename the item's title from the row's context menu */
  onRename?: (id: string, title: string) => void
  /** Additional class names */
  className?: string
}

interface ResolvedInboxListItemProps extends InboxListItemProps {
  isSelected: boolean
  isFocused: boolean
  isInBulkMode: boolean
  density: DisplayDensity
  prefersReducedMotion: boolean
  onSelect: (id: string, shiftKey: boolean) => void
  onFocus: (id: string) => void
}

const EMPTY_FOLDERS: Folder[] = []

const InboxListItemRow = memo(function InboxListItemRow({
  item,
  period: _period,
  isSelected,
  isFocused,
  isInBulkMode,
  density,
  prefersReducedMotion,
  onSelect,
  onFocus,
  useHoistedContextMenu = false,
  isContextMenuOpen: hoistedContextMenuOpen = false,
  isRenaming: controlledRenaming,
  onStartRename,
  onCancelRename,
  onSnoozeOpenChange,
  ariaSetSize,
  ariaPosInSet,
  isExiting = false,
  isQuickFileActive = false,
  quickFileQuery = '',
  quickFileHighlightedIndex = 0,
  folders = EMPTY_FOLDERS,
  onPreview,
  onArchive,
  onSnooze,
  onQuickFileQueryChange,
  onQuickFileSubmit,
  onQuickFileCancel,
  onQuickFileArrowDown,
  onQuickFileArrowUp,
  onQuickFileFolderSelect,
  onRetryTranscription: _onRetryTranscription,
  onRename,
  className
}: ResolvedInboxListItemProps): React.JSX.Element {
  const { t } = useT('inbox')
  const densityConfig = DENSITY_CONFIG[density]

  // Decided once on mount: a row whose capture is moments old arrives from the
  // capture bar's direction with a brief wash, instead of just appearing.
  const [isFreshCapture] = useState(() => {
    const createdAt = item.createdAt instanceof Date ? item.createdAt : new Date(item.createdAt)
    return Date.now() - createdAt.getTime() < 3000
  })
  const [uncontrolledRenaming, setUncontrolledRenaming] = useState(false)
  const [localContextMenuOpen, setLocalContextMenuOpen] = useState(false)
  const [isHovered, setIsHovered] = useState(false)
  const [isFocusWithin, setIsFocusWithin] = useState(false)
  const [isSnoozeOpen, setIsSnoozeOpen] = useState(false)
  const [snoozeGraceActive, setSnoozeGraceActive] = useState(false)
  const snoozeGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const snoozeOpenRef = useRef(false)
  const onSnoozeOpenChangeRef = useRef(onSnoozeOpenChange)
  const itemIdRef = useRef(item.id)

  useEffect(() => {
    onSnoozeOpenChangeRef.current = onSnoozeOpenChange
    itemIdRef.current = item.id
  }, [onSnoozeOpenChange, item.id])

  useEffect(() => {
    return () => {
      if (snoozeGraceTimerRef.current !== null) {
        clearTimeout(snoozeGraceTimerRef.current)
        snoozeGraceTimerRef.current = null
      }
      if (snoozeOpenRef.current) {
        snoozeOpenRef.current = false
        onSnoozeOpenChangeRef.current?.(itemIdRef.current, false)
      }
    }
  }, [])

  const isRenaming = controlledRenaming ?? uncontrolledRenaming
  const contextMenuOpen = useHoistedContextMenu ? hoistedContextMenuOpen : localContextMenuOpen

  const startRename = useCallback((): void => {
    if (controlledRenaming !== undefined) {
      onStartRename?.(item.id)
    } else {
      setUncontrolledRenaming(true)
    }
  }, [controlledRenaming, onStartRename, item.id])

  const stopRename = useCallback((): void => {
    if (controlledRenaming !== undefined) {
      onCancelRename?.()
    } else {
      setUncontrolledRenaming(false)
    }
  }, [controlledRenaming, onCancelRename])

  const handleSnoozeOpenChange = useCallback((open: boolean): void => {
    if (snoozeGraceTimerRef.current !== null) {
      clearTimeout(snoozeGraceTimerRef.current)
      snoozeGraceTimerRef.current = null
    }
    setIsSnoozeOpen(open)
    if (open) {
      snoozeOpenRef.current = true
      setSnoozeGraceActive(false)
      onSnoozeOpenChangeRef.current?.(itemIdRef.current, true)
    } else {
      setSnoozeGraceActive(true)
      snoozeGraceTimerRef.current = setTimeout(() => {
        snoozeGraceTimerRef.current = null
        setSnoozeGraceActive(false)
        if (snoozeOpenRef.current) {
          snoozeOpenRef.current = false
          onSnoozeOpenChangeRef.current?.(itemIdRef.current, false)
        }
      }, SNOOZE_EXIT_GRACE_MS)
    }
  }, [])

  const filteredFolders = isQuickFileActive
    ? getFilteredFolders(folders, quickFileQuery, 5)
    : EMPTY_FOLDERS

  // For reminder items, show the target title from metadata
  const reminderMetadata =
    item.type === 'reminder' ? metadataAs<ReminderMetadata>(item.metadata) : null
  const isReminderViewed = item.type === 'reminder' && !!item.viewedAt

  const rawDisplayTitle =
    item.type === 'reminder' && reminderMetadata?.targetTitle
      ? reminderMetadata.targetTitle
      : item.title
  const displayTitle = rawDisplayTitle || t('list.untitledItem')
  const typeLabel = t(`type.${item.type}`)

  // Comfortable density shows a second muted line of preview text (when present).
  const previewText = density === 'comfortable' ? getInboxItemPreview(item) : null
  const showPreview = previewText !== null

  const canRename = !!onRename && canRenameInboxItem(item)
  const shouldMountQuickActions =
    !isInBulkMode && (isHovered || isFocusWithin || isSnoozeOpen || snoozeGraceActive)

  const handleClick = (): void => {
    if (isRenaming) return
    onFocus(item.id)
    onPreview(item.id)
  }

  const handleCheckboxClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    onSelect(item.id, e.shiftKey)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!canRename || isRenaming || isQuickFileActive || contextMenuOpen) return
    if (!isF2RenameEvent(e)) return
    e.preventDefault()
    startRename()
  }

  const handleMouseEnter = (): void => {
    setIsHovered(true)
  }

  const handleMouseLeave = (): void => {
    setIsHovered(false)
  }

  const handleRowFocus = (): void => {
    setIsFocusWithin(true)
  }

  const handleRowBlur = (e: React.FocusEvent<HTMLDivElement>): void => {
    const next = e.relatedTarget
    if (!(next instanceof Node) || !e.currentTarget.contains(next)) {
      setIsFocusWithin(false)
    }
  }

  const rowProps = {
    className: cn(
      'group relative w-full',
      isFreshCapture && 'fresh-capture-wash',
      'flex items-center',
      'gap-2.5',
      densityConfig.itemPadding,
      densityConfig.itemRadius,
      'transition-[background-color,opacity] duration-150 ease-out',
      'cursor-pointer',
      isExiting && 'item-removing',
      'hover:bg-muted active:bg-muted/70',
      isSelected && [
        'bg-[var(--user-accent-color)]/[0.04]',
        'hover:bg-[var(--user-accent-color)]/[0.06]',
        'ring-1 ring-inset ring-[var(--user-accent-color)]/25'
      ],
      !isSelected &&
        isFocused && ['bg-muted', 'ring-1 ring-inset ring-[var(--user-accent-color)]/40'],
      item.isStale && 'opacity-60',
      className
    ),
    role: 'listitem' as const,
    tabIndex: isFocused ? 0 : -1,
    'aria-label': t('list.itemAria', { type: typeLabel, title: displayTitle }),
    'aria-selected': isSelected,
    'aria-setsize': ariaSetSize,
    'aria-posinset': ariaPosInSet,
    onClick: handleClick,
    onKeyDown: handleKeyDown,
    onMouseEnter: handleMouseEnter,
    onMouseLeave: handleMouseLeave,
    onFocus: handleRowFocus,
    onBlur: handleRowBlur,
    'data-item-id': item.id
  }

  const rowContent = (
    <>
      {/* Checkbox */}
      <div
        className={cn(
          'flex-shrink-0 transition-opacity duration-150',
          isSelected || isInBulkMode || isFocused
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        )}
      >
        <Checkbox
          id={`inbox-item-${item.id}`}
          checked={isSelected}
          onCheckedChange={() => {}}
          className={cn(
            'border-muted-foreground/30',
            'data-[state=checked]:bg-amber-600 data-[state=checked]:border-amber-600',
            'dark:data-[state=checked]:bg-amber-500 dark:data-[state=checked]:border-amber-500',
            'transition-colors',
            densityConfig.checkboxSize
          )}
          aria-label={t('list.selectItem', { title: displayTitle })}
          onClick={handleCheckboxClick}
        />
      </div>

      {/* Type icon — bare, colored per type */}
      <div className="flex-shrink-0">
        <TypeIcon type={item.type} transcriptionStatus={item.transcriptionStatus} />
      </div>

      {isQuickFileActive && onQuickFileFolderSelect ? (
        <>
          <span
            className={cn(
              densityConfig.titleSize,
              'text-foreground/90 truncate max-w-[40%] shrink-0 font-medium'
            )}
          >
            {displayTitle}
          </span>
          <InlineQuickFile
            query={quickFileQuery}
            onQueryChange={onQuickFileQueryChange || (() => {})}
            onSubmit={onQuickFileSubmit || (() => {})}
            onCancel={onQuickFileCancel || (() => {})}
            onArrowDown={onQuickFileArrowDown || (() => {})}
            onArrowUp={onQuickFileArrowUp || (() => {})}
            filteredFolders={filteredFolders}
            onFolderSelect={onQuickFileFolderSelect}
          />
          <QuickFileDropdown
            folders={folders}
            query={quickFileQuery}
            highlightedIndex={quickFileHighlightedIndex}
            onSelect={onQuickFileFolderSelect}
          />
        </>
      ) : (
        <div className="flex flex-col grow min-w-0 gap-0.5">
          {/* Row 1: title, pills, and the metadata/actions slot */}
          <div className="flex items-center gap-2 min-w-0">
            {/* Title — single line, truncated; swaps to an input while renaming */}
            {isRenaming ? (
              <div className="grow shrink min-w-0">
                <InboxRowNameInput
                  initialValue={item.title}
                  ariaLabel={t('list.renameLabel')}
                  onSubmit={(next) => {
                    stopRename()
                    onRename?.(item.id, next)
                  }}
                  onCancel={stopRename}
                />
              </div>
            ) : (
              <span
                className={cn(
                  'grow shrink min-w-0 truncate font-medium',
                  densityConfig.titleSize,
                  isReminderViewed
                    ? 'text-muted-foreground/60'
                    : item.snoozedUntil
                      ? 'text-muted-foreground'
                      : 'text-foreground/90'
                )}
              >
                {displayTitle}
              </span>
            )}

            {/* Voice duration pill — hidden on hover when actions show */}
            {item.type === 'voice' && item.duration != null && (
              <div
                className={cn(
                  'shrink-0',
                  !isInBulkMode && (isSnoozeOpen ? 'opacity-0' : 'group-hover:opacity-0')
                )}
              >
                <Pill variant="bordered" color="amber">
                  {formatDuration(item.duration)}
                </Pill>
              </div>
            )}

            {/* PDF page count pill */}
            {item.type === 'pdf' && item.pageCount != null && (
              <Pill variant="bordered" color="red">
                {t('list.pageCount', { count: item.pageCount })}
              </Pill>
            )}

            {/* Snooze pill */}
            {item.snoozedUntil && (
              <Pill variant="filled" color="gray">
                {t('list.snoozedUntilShort', {
                  date: formatShortMonthDay(item.snoozedUntil)
                })}
              </Pill>
            )}

            {/* Right slot: metadata swaps to actions on hover */}
            <div className="relative shrink-0 flex items-center">
              {/* Metadata — visible by default, hidden on hover or while snooze picker is open */}
              <div
                className={cn(
                  'flex items-center gap-2',
                  !isInBulkMode &&
                    (isSnoozeOpen
                      ? 'opacity-0'
                      : 'group-hover:opacity-0 group-focus-within:opacity-0')
                )}
              >
                {item.sourceUrl &&
                  (item.type === 'link' || item.type === 'social' || item.type === 'clip') && (
                    <span
                      className={cn('shrink-0', densityConfig.metaSize, 'text-muted-foreground/60')}
                    >
                      {extractDomain(item.sourceUrl)}
                    </span>
                  )}
                <span
                  className={cn(
                    'shrink-0 w-9 text-end tabular-nums',
                    densityConfig.metaSize,
                    item.isStale ? 'text-amber-600 dark:text-amber-500' : 'text-muted-foreground/60'
                  )}
                >
                  {formatCompactRelativeTime(
                    item.createdAt instanceof Date ? item.createdAt : new Date(item.createdAt)
                  )}
                </span>
              </div>

              {/* Actions — mounted lazily on hover/focus/open */}
              {shouldMountQuickActions && (
                <div
                  className={cn(
                    'absolute inset-0 flex items-center justify-end',
                    isSnoozeOpen
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                  )}
                >
                  <QuickActions
                    itemId={item.id}
                    onArchive={onArchive}
                    onSnooze={onSnooze}
                    onSnoozeOpenChange={handleSnoozeOpenChange}
                    variant="row"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Row 2: comfortable-only preview line */}
          {showPreview && (
            <span className="line-clamp-2 pe-1 text-[13px] leading-snug text-muted-foreground">
              {previewText}
            </span>
          )}
        </div>
      )}
    </>
  )

  const row = isFreshCapture ? (
    <motion.div
      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        prefersReducedMotion ? { duration: 0 } : { type: 'spring', bounce: 0, duration: 0.35 }
      }
      {...rowProps}
    >
      {rowContent}
    </motion.div>
  ) : (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/role-supports-aria-props -- row is a div inside the grouped section container; selection state is exposed to AT here
    <div {...rowProps}>{rowContent}</div>
  )

  if (!canRename || useHoistedContextMenu) return row

  return (
    <ContextMenu onOpenChange={setLocalContextMenuOpen}>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={startRename}>
          <Pencil className="me-2 h-4 w-4" />
          {t('list.rename')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

function ContextConnectedInboxListItem(props: InboxListItemProps): React.JSX.Element {
  const ctx = useInboxList()
  return (
    <InboxListItemRow
      {...props}
      isSelected={props.isSelected ?? ctx.selectedIds.has(props.item.id)}
      isFocused={props.isFocused ?? ctx.focusedId === props.item.id}
      isInBulkMode={props.isInBulkMode ?? ctx.isInBulkMode}
      density={props.density ?? ctx.density}
      prefersReducedMotion={props.prefersReducedMotion ?? ctx.prefersReducedMotion}
      onSelect={props.onSelect ?? ctx.onSelect}
      onFocus={props.onFocus ?? ctx.onFocus}
    />
  )
}

export const InboxListItem = memo(function InboxListItem(
  props: InboxListItemProps
): React.JSX.Element {
  if (
    props.isSelected !== undefined &&
    props.isFocused !== undefined &&
    props.onSelect !== undefined &&
    props.onFocus !== undefined
  ) {
    return (
      <InboxListItemRow
        {...props}
        isSelected={props.isSelected}
        isFocused={props.isFocused}
        isInBulkMode={props.isInBulkMode ?? false}
        density={props.density ?? 'comfortable'}
        prefersReducedMotion={props.prefersReducedMotion ?? false}
        onSelect={props.onSelect}
        onFocus={props.onFocus}
      />
    )
  }

  return <ContextConnectedInboxListItem {...props} />
})

// ============================================================================
// Export everything
// ============================================================================

export { TypeIcon, TranscriptionStatus, ItemThumbnail }
export type { InboxItemType }
