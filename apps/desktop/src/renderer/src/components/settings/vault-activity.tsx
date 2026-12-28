import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import { useVirtualizer, type Rect, type Virtualizer } from '@tanstack/react-virtual'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useT } from '@memry/i18n/renderer'
import { VAULT_ACTIVITY_RETENTION_DAYS } from '@memry/contracts/vault-activity-api'
import {
  commands,
  type VaultActivityEntry,
  type VaultActivityFilter
} from '../../../../generated/bindings'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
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
import {
  AlertTriangle,
  FileMinus,
  FilePen,
  FilePlus,
  FileX,
  FolderSearch,
  Import,
  XCircle
} from '@/lib/icons'
import type { AppIcon } from '@/lib/icons/types'
import { getActiveLocale } from '@/lib/active-locale'
import { extractErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useImporters } from '@/hooks/use-importers'
import type { SettingsFocusTarget } from '@/contexts/settings-modal-context'
import { useVaultActivity, vaultActivityKeys } from '@/hooks/use-vault-activity'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement
} from '@/components/tasks/virtual-picker-utils'
import { COMPACT_SELECT, SettingsGroup, SettingRow } from './settings-primitives'
import { describeVaultActivity, type VaultActivityTone } from './vault-activity-describe'
import { isHour12 } from '@/lib/time-format'

export const VAULT_ACTIVITY_VIRTUALIZE_THRESHOLD = 40
export const VAULT_ACTIVITY_ITEMS_VIRTUALIZE_THRESHOLD = 40

const VAULT_ACTIVITY_ROW_HEIGHT_PX = 40
const VAULT_ACTIVITY_OVERSCAN = 6
const VAULT_ACTIVITY_INITIAL_RECT: Rect = { width: 520, height: 384 }

const VAULT_ACTIVITY_NESTED_ITEM_HEIGHT_PX = 18
const VAULT_ACTIVITY_NESTED_OVERSCAN = 5
const VAULT_ACTIVITY_NESTED_INITIAL_RECT: Rect = { width: 440, height: 192 }

const observeActivityScrollRect = createObserveScrollElementRect(VAULT_ACTIVITY_INITIAL_RECT)
const observeNestedScrollRect = createObserveScrollElementRect(VAULT_ACTIVITY_NESTED_INITIAL_RECT)

const KIND_ICONS: Record<VaultActivityEntry['kind'], AppIcon> = {
  added: FilePlus,
  removed: FileMinus,
  renamed: FilePen,
  skipped: FileX,
  failed: XCircle,
  scan: FolderSearch,
  import: Import
}

const TONE_ICON_CLASS: Record<VaultActivityTone, string> = {
  neutral: 'text-muted-foreground',
  warning: 'text-amber-600 dark:text-amber-400',
  error: 'text-destructive'
}

const TOGGLE_ITEM_CLASS =
  'h-6 rounded-[5px] border-none px-2.5 text-xs/4 font-medium text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-sm'

const QUIET_ACTION_CLASS =
  'text-xs/4 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50 disabled:hover:text-muted-foreground'

interface VaultActivitySettingsProps {
  /** `vault-activity` when Settings was opened to bring this group into view. */
  focusTarget?: SettingsFocusTarget | null
  /** Changes on every such request, so a repeat request scrolls again. */
  focusRequestId?: number
}

export function VaultActivitySettings({ focusTarget, focusRequestId }: VaultActivitySettingsProps) {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState<VaultActivityFilter>('all')
  const [confirmClear, setConfirmClear] = useState(false)
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const { data, isLoading, error } = useVaultActivity(filter)
  const { importers } = useImporters()
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (focusTarget !== 'vault-activity' || !focusRequestId) return
    containerRef.current?.scrollIntoView({ block: 'start' })
  }, [focusTarget, focusRequestId])

  const importerNames = useMemo(
    () => new Map(importers.map((importer) => [importer.id, importer.name])),
    [importers]
  )
  const resolveImporterName = useCallback(
    (id: string) => importerNames.get(id) ?? id,
    [importerNames]
  )

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(getActiveLocale(), {
        dateStyle: 'medium',
        timeStyle: 'short',
        hour12: isHour12()
      }),
    []
  )

  const refetch = useCallback(
    () => queryClient.invalidateQueries({ queryKey: vaultActivityKeys.all }),
    [queryClient]
  )

  const handleRetentionChange = useCallback(
    async (value: string) => {
      try {
        await commands.vaultActivitySetRetention(Number(value))
        await refetch()
      } catch (err) {
        toast.error(extractErrorMessage(err, t('vault.activity.actionFailed')))
      }
    },
    [refetch, t]
  )

  const handleReveal = useCallback(async () => {
    try {
      await commands.vaultActivityReveal()
    } catch (err) {
      toast.error(extractErrorMessage(err, t('vault.activity.actionFailed')))
    }
  }, [t])

  const handleClear = useCallback(async () => {
    try {
      await commands.vaultActivityClear()
      setConfirmClear(false)
      setExpandedIds(new Set())
      await refetch()
    } catch (err) {
      toast.error(extractErrorMessage(err, t('vault.activity.actionFailed')))
    }
  }, [refetch, t])

  const handleToggleExpanded = useCallback((id: string, isOpen: boolean) => {
    setExpandedIds((prev) => {
      const has = prev.has(id)
      if (isOpen === has) return prev
      const next = new Set(prev)
      if (isOpen) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
  }, [])

  const entries = data?.entries ?? []
  const available = data?.available ?? true
  const isVirtualized = entries.length > VAULT_ACTIVITY_VIRTUALIZE_THRESHOLD

  let body: ReactNode
  if (error) {
    body = (
      <p className="text-xs/4 text-destructive">
        {extractErrorMessage(error, t('vault.activity.loadFailed'))}
      </p>
    )
  } else if (!available) {
    body = <p className="text-xs/4 text-muted-foreground">{t('vault.activity.unavailable')}</p>
  } else if (!isLoading && entries.length === 0) {
    body = (
      <p className="text-xs/4 text-muted-foreground">
        {filter === 'problems' ? t('vault.activity.emptyProblems') : t('vault.activity.empty')}
      </p>
    )
  } else if (isVirtualized) {
    body = (
      <VirtualizedVaultActivityList
        entries={entries}
        filter={filter}
        dateFormatter={dateFormatter}
        resolveImporterName={resolveImporterName}
        expandedIds={expandedIds}
        onToggleExpanded={handleToggleExpanded}
      />
    )
  } else {
    body = (
      <ul
        className="flex flex-col max-h-96 overflow-y-auto border-t border-border"
        data-testid="vault-activity-list"
      >
        {entries.map((entry, index) => (
          <VaultActivityRow
            key={entry.id}
            entry={entry}
            time={dateFormatter.format(new Date(entry.at))}
            resolveImporterName={resolveImporterName}
            isExpanded={expandedIds.has(entry.id)}
            isLast={index === entries.length - 1}
            onToggleExpanded={handleToggleExpanded}
          />
        ))}
      </ul>
    )
  }

  return (
    <div ref={containerRef} className="scroll-mt-6" data-testid="vault-activity">
      <SettingsGroup label={t('vault.groups.activity')}>
        <SettingRow
          label={t('vault.activity.retention.label')}
          description={t('vault.activity.description')}
        >
          <Select
            value={String(data?.retentionDays ?? 30)}
            onValueChange={(value) => void handleRetentionChange(value)}
            disabled={!available}
          >
            <SelectTrigger
              className={COMPACT_SELECT}
              aria-label={t('vault.activity.retention.label')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {VAULT_ACTIVITY_RETENTION_DAYS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {t('vault.activity.retention.days', { count: days })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <div className="flex flex-col gap-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup
              type="single"
              value={filter}
              onValueChange={(value) => {
                if (value === 'all' || value === 'problems') setFilter(value)
              }}
              className="gap-0.5 rounded-md bg-muted p-0.5"
            >
              <ToggleGroupItem value="all" className={TOGGLE_ITEM_CLASS}>
                {t('vault.activity.filter.all')}
              </ToggleGroupItem>
              <ToggleGroupItem value="problems" className={TOGGLE_ITEM_CLASS}>
                {t('vault.activity.filter.problems')}
              </ToggleGroupItem>
            </ToggleGroup>
            <div className="flex items-center gap-3">
              <button
                type="button"
                className={QUIET_ACTION_CLASS}
                disabled={!available}
                onClick={() => void handleReveal()}
              >
                {t('vault.activity.reveal')}
              </button>
              <button
                type="button"
                className={QUIET_ACTION_CLASS}
                disabled={!available || entries.length === 0}
                onClick={() => setConfirmClear(true)}
              >
                {t('vault.activity.clear')}
              </button>
            </div>
          </div>
          {body}
        </div>
      </SettingsGroup>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('vault.activity.clearTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('vault.activity.clearBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('button.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                void handleClear()
              }}
            >
              {t('vault.activity.clearConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

interface VirtualizedVaultActivityListProps {
  entries: readonly VaultActivityEntry[]
  filter: VaultActivityFilter
  dateFormatter: Intl.DateTimeFormat
  resolveImporterName: (id: string) => string
  expandedIds: ReadonlySet<string>
  onToggleExpanded: (id: string, isOpen: boolean) => void
}

function VirtualizedVaultActivityList({
  entries,
  filter,
  dateFormatter,
  resolveImporterName,
  expandedIds,
  onToggleExpanded
}: VirtualizedVaultActivityListProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const getScrollElement = useCallback(() => scrollRef.current, [])
  const rowHeightPx = useMemo(
    () => Math.round(VAULT_ACTIVITY_ROW_HEIGHT_PX * getRootFontScale()),
    []
  )
  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => entries[index]?.id ?? index, [entries])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: VAULT_ACTIVITY_OVERSCAN,
    initialRect: VAULT_ACTIVITY_INITIAL_RECT,
    observeElementRect: observeActivityScrollRect
  })

  const prevFilterRef = useRef(filter)
  useLayoutEffect(() => {
    if (prevFilterRef.current === filter) return
    prevFilterRef.current = filter
    virtualizer.scrollToOffset(0)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [filter, virtualizer])

  // Re-measure visible rows immediately after any <details> expand/collapse so
  // offsets recalculate without waiting for a ResizeObserver tick.
  useLayoutEffect(() => {
    const listEl = listRef.current
    if (!listEl) return
    for (const rowEl of listEl.children) {
      if (rowEl instanceof HTMLElement && rowEl.hasAttribute('data-index')) {
        virtualizer.measureElement(rowEl)
      }
    }
  }, [expandedIds, virtualizer])

  return (
    <div ref={scrollRef} className="max-h-96 overflow-y-auto border-t border-border">
      <ul
        ref={listRef}
        data-testid="vault-activity-list"
        data-virtualized="true"
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const entry = entries[virtualRow.index]
          if (!entry) return null
          return (
            <VaultActivityRow
              key={virtualRow.key}
              entry={entry}
              time={dateFormatter.format(new Date(entry.at))}
              resolveImporterName={resolveImporterName}
              isExpanded={expandedIds.has(entry.id)}
              isLast={virtualRow.index === entries.length - 1}
              onToggleExpanded={onToggleExpanded}
              rowRef={virtualizer.measureElement}
              dataIndex={virtualRow.index}
              ariaSetSize={entries.length}
              ariaPosInSet={virtualRow.index + 1}
              className="absolute top-0 start-0 end-0"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            />
          )
        })}
      </ul>
    </div>
  )
}

function VirtualizedNestedActivityItems({
  items
}: {
  items: readonly string[]
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const itemHeightPx = useMemo(
    () => Math.round(VAULT_ACTIVITY_NESTED_ITEM_HEIGHT_PX * getRootFontScale()),
    []
  )
  const estimateSize = useCallback(() => itemHeightPx, [itemHeightPx])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => itemHeightPx),
    [itemHeightPx]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    estimateSize,
    measureElement,
    overscan: VAULT_ACTIVITY_NESTED_OVERSCAN,
    initialRect: VAULT_ACTIVITY_NESTED_INITIAL_RECT,
    observeElementRect: observeNestedScrollRect
  })

  return (
    <div
      ref={scrollRef}
      data-testid="vault-activity-nested-virtual"
      className="mt-1 max-h-48 overflow-y-auto"
    >
      <ul
        className="relative w-full ps-4 list-disc"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualItem) => (
          <li
            key={virtualItem.key}
            data-index={virtualItem.index}
            ref={virtualizer.measureElement}
            aria-setsize={items.length}
            aria-posinset={virtualItem.index + 1}
            className="absolute top-0 start-4 end-0 pb-0.5 break-words"
            style={{ transform: `translateY(${virtualItem.start}px)` }}
          >
            {items[virtualItem.index]}
          </li>
        ))}
      </ul>
    </div>
  )
}

interface VaultActivityRowProps {
  entry: VaultActivityEntry
  time: string
  resolveImporterName: (id: string) => string
  isExpanded: boolean
  isLast: boolean
  onToggleExpanded: (id: string, isOpen: boolean) => void
  rowRef?: (el: HTMLLIElement | null) => void
  dataIndex?: number
  ariaSetSize?: number
  ariaPosInSet?: number
  className?: string
  style?: CSSProperties
}

const VaultActivityRow = memo(function VaultActivityRow({
  entry,
  time,
  resolveImporterName,
  isExpanded,
  isLast,
  onToggleExpanded,
  rowRef,
  dataIndex,
  ariaSetSize,
  ariaPosInSet,
  className,
  style
}: VaultActivityRowProps) {
  const { t } = useT('settings')
  const description = describeVaultActivity(entry, t, resolveImporterName)
  const Icon =
    description.tone === 'warning' && entry.kind === 'scan' ? AlertTriangle : KIND_ICONS[entry.kind]
  const items = entry.items ?? []
  const virtualizeItems = items.length > VAULT_ACTIVITY_ITEMS_VIRTUALIZE_THRESHOLD

  return (
    <li
      ref={rowRef}
      data-index={dataIndex}
      aria-setsize={ariaSetSize}
      aria-posinset={ariaPosInSet}
      style={style}
      className={cn(
        'flex items-start gap-2.5 py-2',
        !isLast && 'border-b border-border',
        className
      )}
    >
      <Icon
        className={cn('w-4 h-4 mt-px shrink-0', TONE_ICON_CLASS[description.tone])}
        aria-hidden="true"
      />
      <div className="flex flex-col gap-0.5 min-w-0 flex-1">
        <span className="text-[13px]/4 text-foreground break-words">{description.title}</span>
        {description.detail && (
          <span className="text-xs/4 text-muted-foreground break-words">{description.detail}</span>
        )}
        {items.length > 0 && (
          <details
            open={isExpanded}
            onToggle={(event) => onToggleExpanded(entry.id, event.currentTarget.open)}
            className="text-xs/4 text-muted-foreground"
          >
            <summary className="cursor-pointer select-none">
              {t('vault.activity.showItems', { count: items.length })}
            </summary>
            {virtualizeItems ? (
              isExpanded ? (
                <VirtualizedNestedActivityItems items={items} />
              ) : null
            ) : (
              <ul className="mt-1 flex flex-col gap-0.5 ps-4 list-disc">
                {items.map((item, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- positional list without stable ids; items are never reordered
                  <li key={index} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
      </div>
      <time
        dateTime={entry.at}
        className="text-xs/4 text-muted-foreground tabular-nums shrink-0 text-end"
      >
        {time}
      </time>
    </li>
  )
})
