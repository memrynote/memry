import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'

import { cn } from '@/lib/utils'
import { CheckMark } from '@/components/ui/check-mark'
import { FilterSearchHeader } from '@/components/ui/filter-search-header'
import type { Task } from '@/data/task-model'
import type { TaskNoteIndex } from '@/lib/task-note-index'
import { buildTaskLocationOptions, type TaskLocationOption } from '@/lib/task-location-options'
import { useNoteFoldersQuery } from '@/hooks/use-notes-query'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  useSearchScrollReset,
  useVirtualFocusRequest,
  useVirtualRowKeyboardNav
} from '@/components/tasks/virtual-picker-utils'
import { BackButton } from './priority-panel'
import { useT } from '@memry/i18n/renderer'

export const LOCATION_PANEL_VIRTUALIZE_THRESHOLD = 30
const LOCATION_ROW_HEIGHT_PX = 28
const LOCATION_ROW_CONTEXT_HEIGHT_PX = 42
const LOCATION_LIST_PADDING_PX = 4
const LOCATION_VIRTUAL_OVERSCAN = 4
const LOCATION_VIRTUAL_INITIAL_RECT: Rect = { width: 272, height: 360 }

const observeLocationScrollRect = createObserveScrollElementRect(LOCATION_VIRTUAL_INITIAL_RECT)

interface FolderAppearance {
  icon: string
  iconColor: string | null
}

interface LocationPanelProps {
  searchQuery: string
  onSearchChange: (query: string) => void
  selectedFolderPaths: string[]
  selectedNoteIds: string[]
  onToggleFolder: (folderPath: string) => void
  onToggleNote: (noteId: string) => void
  onGoBack: () => void
  tasks: Task[]
  /** `undefined` while the note list loads. */
  noteIndex: TaskNoteIndex | undefined
}

export const LocationIcon = ({ size = 14 }: { size?: number }): React.JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 14 14"
    fill="none"
    className="shrink-0 text-muted-foreground"
  >
    <path
      d="M1.75 4V10.5A1.25 1.25 0 0 0 3 11.75h8A1.25 1.25 0 0 0 12.25 10.5V5.25A1.25 1.25 0 0 0 11 4H7L5.75 2.25H3A1.25 1.25 0 0 0 1.75 3.5z"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />
  </svg>
)

const NoteIcon = (): React.JSX.Element => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 14 14"
    fill="none"
    className="shrink-0 text-muted-foreground"
  >
    <path
      d="M3.5 1.75h4.5l2.5 2.5v8h-7z M8 1.75v2.5h2.5"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />
  </svg>
)

const locationRowKey = (option: TaskLocationOption): string => `${option.kind}:${option.value}`

interface LocationRowButtonProps {
  option: TaskLocationOption
  rowKey: string
  isSearching: boolean
  checked: boolean
  noteIndex: TaskNoteIndex | undefined
  folderIcons: ReadonlyMap<string, FolderAppearance>
  onToggleFolder: (folderPath: string) => void
  onToggleNote: (noteId: string) => void
  virtualized?: boolean
}

function LocationRowButton({
  option,
  rowKey,
  isSearching,
  checked,
  noteIndex,
  folderIcons,
  onToggleFolder,
  onToggleNote,
  virtualized = false
}: LocationRowButtonProps): React.JSX.Element {
  const noteInfo = option.kind === 'note' ? noteIndex?.get(option.value) : undefined
  const folderAppearance = option.kind === 'folder' ? folderIcons.get(option.value) : undefined
  const customIcon = option.kind === 'note' ? noteInfo?.icon : folderAppearance?.icon
  const customIconColor = option.kind === 'note' ? noteInfo?.iconColor : folderAppearance?.iconColor

  return (
    <button
      type="button"
      onClick={() =>
        option.kind === 'folder' ? onToggleFolder(option.value) : onToggleNote(option.value)
      }
      aria-pressed={checked}
      data-location-key={virtualized ? rowKey : undefined}
      title={option.context ? `${option.context}/${option.label}` : option.label}
      style={{ paddingInlineStart: 8 + option.depth * 12 }}
      className={cn(
        'flex items-center rounded-[5px] py-1.5 pe-2 gap-2 transition-colors',
        virtualized && 'w-full',
        checked ? 'bg-accent' : 'hover:bg-accent'
      )}
    >
      {customIcon ? (
        <NoteIconDisplay
          value={customIcon}
          badge
          iconColor={customIconColor}
          badgeClassName="size-[18px] rounded-[5px] text-[11px]"
        />
      ) : option.kind === 'note' ? (
        <NoteIcon />
      ) : (
        <LocationIcon size={12} />
      )}
      <span className="flex min-w-0 flex-col items-start">
        <span
          className={cn(
            'max-w-full truncate text-[13px] leading-4',
            checked ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {option.label}
        </span>
        {isSearching && option.context && (
          <span className="max-w-full truncate text-[11px] text-text-tertiary leading-3.5">
            {option.context}
          </span>
        )}
      </span>
      <span
        className={cn(
          'ms-auto text-[11px] leading-3.5 tabular-nums',
          checked ? 'text-text-secondary' : 'text-text-tertiary'
        )}
      >
        {option.count}
      </span>
      {checked && <CheckMark className="text-foreground" />}
    </button>
  )
}

interface VirtualizedLocationRowsProps {
  options: readonly TaskLocationOption[]
  searchQuery: string
  isSearching: boolean
  selectedFolderSet: ReadonlySet<string>
  selectedNoteSet: ReadonlySet<string>
  noteIndex: TaskNoteIndex | undefined
  folderIcons: ReadonlyMap<string, FolderAppearance>
  onToggleFolder: (folderPath: string) => void
  onToggleNote: (noteId: string) => void
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
}

function VirtualizedLocationRows({
  options,
  searchQuery,
  isSearching,
  selectedFolderSet,
  selectedNoteSet,
  noteIndex,
  folderIcons,
  onToggleFolder,
  onToggleNote,
  scrollRef,
  resetScrollOnMount
}: VirtualizedLocationRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const { rowKeys, keyIndexMap } = useMemo(() => {
    const keys: string[] = []
    const byKey = new Map<string, number>()
    for (let i = 0; i < options.length; i++) {
      const key = locationRowKey(options[i])
      keys.push(key)
      byKey.set(key, i)
    }
    return { rowKeys: keys, keyIndexMap: byKey }
  }, [options])

  const { rowHeightPx, contextRowHeightPx, listPaddingPx } = useMemo(() => {
    const scale = getRootFontScale()
    return {
      rowHeightPx: Math.round(LOCATION_ROW_HEIGHT_PX * scale),
      contextRowHeightPx: Math.round(LOCATION_ROW_CONTEXT_HEIGHT_PX * scale),
      listPaddingPx: Math.round(LOCATION_LIST_PADDING_PX * scale)
    }
  }, [])

  const estimateRowHeight = useCallback(
    (index: number) => {
      const option = options[index]
      return isSearching && option?.context ? contextRowHeightPx : rowHeightPx
    },
    [options, isSearching, contextRowHeightPx, rowHeightPx]
  )
  const getItemKey = useCallback((index: number) => rowKeys[index] ?? index, [rowKeys])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, estimateRowHeight),
    [estimateRowHeight]
  )

  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(searchQuery)
  const focusedRowIndex = focusRequest.key ? (keyIndexMap.get(focusRequest.key) ?? -1) : -1

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (
        focusedRowIndex < 0 ||
        focusedRowIndex >= options.length ||
        base.includes(focusedRowIndex)
      ) {
        return base
      }
      return [...base, focusedRowIndex].toSorted((a, b) => a - b)
    },
    [focusedRowIndex, options.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: options.length,
    getScrollElement,
    estimateSize: estimateRowHeight,
    getItemKey,
    measureElement,
    overscan: LOCATION_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin: listPaddingPx,
    scrollPaddingStart: listPaddingPx,
    scrollPaddingEnd: listPaddingPx,
    initialRect: LOCATION_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeLocationScrollRect
  })

  useVirtualRowKeyboardNav({
    containerRef,
    scrollRef,
    rowKeys,
    keyIndexMap,
    dataKeyAttr: 'data-location-key',
    searchQuery,
    virtualizer,
    focusRequest,
    setFocusRequest
  })

  const prevIsSearchingRef = useRef(isSearching)
  useLayoutEffect(() => {
    if (prevIsSearchingRef.current === isSearching) return
    prevIsSearchingRef.current = isSearching
    virtualizer.measure()
  }, [isSearching, virtualizer])

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  return (
    <div
      ref={containerRef}
      data-testid="location-panel-virtual"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const option = options[virtualRow.index]
        if (!option) return null
        const rowKey = rowKeys[virtualRow.index]
        const checked =
          option.kind === 'folder'
            ? selectedFolderSet.has(option.value)
            : selectedNoteSet.has(option.value)
        return (
          <div
            key={rowKey}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <LocationRowButton
              option={option}
              rowKey={rowKey}
              isSearching={isSearching}
              checked={checked}
              noteIndex={noteIndex}
              folderIcons={folderIcons}
              onToggleFolder={onToggleFolder}
              onToggleNote={onToggleNote}
              virtualized
            />
          </div>
        )
      })}
    </div>
  )
}

export function LocationPanel({
  searchQuery,
  onSearchChange,
  selectedFolderPaths,
  selectedNoteIds,
  onToggleFolder,
  onToggleNote,
  onGoBack,
  tasks,
  noteIndex
}: LocationPanelProps): React.JSX.Element {
  const { t } = useT('tasks')
  const scrollRef = useRef<HTMLDivElement>(null)

  const allOptions = useMemo(
    () =>
      noteIndex
        ? buildTaskLocationOptions(
            tasks,
            noteIndex,
            { folderPaths: selectedFolderPaths, noteIds: selectedNoteIds },
            ''
          )
        : [],
    [tasks, noteIndex, selectedFolderPaths, selectedNoteIds]
  )

  const options = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase()
    if (!needle) return allOptions
    return allOptions
      .filter((row) => row.label.toLowerCase().includes(needle))
      .map((row) => ({ ...row, depth: 0 }))
  }, [allOptions, searchQuery])

  const isSearching = searchQuery.trim() !== ''

  const selectedFolderSet = useMemo(() => new Set(selectedFolderPaths), [selectedFolderPaths])
  const selectedNoteSet = useMemo(() => new Set(selectedNoteIds), [selectedNoteIds])

  // The icons the sidebar tree shows. Same query and cache entry as the tree.
  const { folders } = useNoteFoldersQuery()
  const folderIcons = useMemo(
    () =>
      new Map(
        folders.flatMap((folder) =>
          folder.icon
            ? [[folder.path, { icon: folder.icon, iconColor: folder.iconColor ?? null }] as const]
            : []
        )
      ),
    [folders]
  )

  const isVirtualized = options.length >= LOCATION_PANEL_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, searchQuery, isVirtualized)

  return (
    <>
      <div className="flex items-center py-2 px-3 gap-1.5 border-b border-border">
        <BackButton onClick={onGoBack} />
        <LocationIcon />
        <span className="text-[13px] text-foreground font-medium leading-4">
          {t('phaseF.componentsTasksFiltersFilterPanelsLocationPanel.location')}
        </span>
      </div>
      <FilterSearchHeader
        value={searchQuery}
        onChange={onSearchChange}
        placeholder={t('phaseF.componentsTasksFiltersFilterPanelsLocationPanel.search')}
        className="py-1.5"
      />
      {/* Scrolls on its own so the header and search stay put in a large vault. */}
      <div
        ref={scrollRef}
        className="flex max-h-[min(360px,calc(100vh-220px))] flex-col overflow-y-auto overflow-x-hidden p-1"
      >
        {noteIndex && options.length === 0 && (
          <span className="px-2 py-1.5 text-[12px] text-text-tertiary leading-4">
            {t('phaseF.componentsTasksFiltersFilterPanelsLocationPanel.empty')}
          </span>
        )}
        {isVirtualized ? (
          <VirtualizedLocationRows
            options={options}
            searchQuery={searchQuery}
            isSearching={isSearching}
            selectedFolderSet={selectedFolderSet}
            selectedNoteSet={selectedNoteSet}
            noteIndex={noteIndex}
            folderIcons={folderIcons}
            onToggleFolder={onToggleFolder}
            onToggleNote={onToggleNote}
            scrollRef={scrollRef}
            resetScrollOnMount={resetScrollOnMount}
          />
        ) : (
          options.map((option) => {
            const rowKey = locationRowKey(option)
            const checked =
              option.kind === 'folder'
                ? selectedFolderSet.has(option.value)
                : selectedNoteSet.has(option.value)
            return (
              <LocationRowButton
                key={rowKey}
                option={option}
                rowKey={rowKey}
                isSearching={isSearching}
                checked={checked}
                noteIndex={noteIndex}
                folderIcons={folderIcons}
                onToggleFolder={onToggleFolder}
                onToggleNote={onToggleNote}
              />
            )
          })
        )}
      </div>
    </>
  )
}
