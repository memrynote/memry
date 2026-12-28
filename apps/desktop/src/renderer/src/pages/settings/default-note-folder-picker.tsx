import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { Picker, usePickerContext, usePickerSearch } from '@/components/ui/picker'
import { COMPACT_SELECT } from '@/components/settings/settings-primitives'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  useSearchScrollReset,
  useVirtualFocusRequest,
  useVirtualRowKeyboardNav
} from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'

export const DEFAULT_FOLDER_VIRTUALIZE_THRESHOLD = 40
const DEFAULT_FOLDER_ROW_HEIGHT_PX = 28
const DEFAULT_FOLDER_VIRTUAL_OVERSCAN = 5
const DEFAULT_FOLDER_LIST_PADDING_PX = 4
const DEFAULT_FOLDER_INITIAL_RECT: Rect = { width: 264, height: 240 }

// Picker values must be non-empty strings, so the vault root uses a sentinel.
const ROOT_FOLDER_VALUE = '__root__'

const observeDefaultFolderScrollRect = createObserveScrollElementRect(DEFAULT_FOLDER_INITIAL_RECT)

interface FolderPickerOption {
  value: string
  label: string
}

const FOLDER_SEARCH_FIELDS: (keyof FolderPickerOption)[] = ['label']

interface VirtualizedDefaultFolderRowsProps {
  options: readonly FolderPickerOption[]
  selectedValue: string
  searchQuery: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
}

function VirtualizedDefaultFolderRows({
  options,
  selectedValue,
  searchQuery,
  scrollRef,
  resetScrollOnMount
}: VirtualizedDefaultFolderRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const didInitialScrollRef = useRef(false)
  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(searchQuery)

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const { rowKeys, keyIndexMap } = useMemo(() => {
    const keys: string[] = []
    const map = new Map<string, number>()
    for (let i = 0; i < options.length; i++) {
      const key = options[i].value
      keys.push(key)
      map.set(key, i)
    }
    return { rowKeys: keys, keyIndexMap: map }
  }, [options])

  const selectedIndex = keyIndexMap.get(selectedValue) ?? -1
  const focusedIndex = focusRequest.key !== null ? (keyIndexMap.get(focusRequest.key) ?? -1) : -1

  const { rowHeightPx, listPaddingPx } = useMemo(() => {
    const scale = getRootFontScale()
    return {
      rowHeightPx: Math.round(DEFAULT_FOLDER_ROW_HEIGHT_PX * scale),
      listPaddingPx: Math.round(DEFAULT_FOLDER_LIST_PADDING_PX * scale)
    }
  }, [])

  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => options[index]?.value ?? index, [options])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      if (selectedIndex >= 0 && selectedIndex < options.length) {
        extras.push(selectedIndex)
      }
      if (focusedIndex >= 0 && focusedIndex < options.length && focusedIndex !== selectedIndex) {
        extras.push(focusedIndex)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [selectedIndex, focusedIndex, options.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: options.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: DEFAULT_FOLDER_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin: listPaddingPx,
    scrollPaddingEnd: listPaddingPx,
    initialRect: DEFAULT_FOLDER_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeDefaultFolderScrollRect
  })

  useLayoutEffect(() => {
    if (didInitialScrollRef.current) return
    didInitialScrollRef.current = true
    if (searchQuery !== '' || selectedIndex <= 6) return
    if ((scrollRef.current?.scrollTop ?? 0) > 0) return
    virtualizer.scrollToIndex(selectedIndex, { align: 'center' })
  }, [searchQuery, selectedIndex, scrollRef, virtualizer])

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  useVirtualRowKeyboardNav({
    containerRef,
    scrollRef,
    rowKeys,
    keyIndexMap,
    dataKeyAttr: 'data-folder-value',
    searchQuery,
    virtualizer,
    focusRequest,
    setFocusRequest
  })

  return (
    <div
      ref={containerRef}
      data-testid="default-folder-picker-virtual"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const option = options[virtualRow.index]
        if (!option) return null
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <Picker.Item
              value={option.value}
              label={option.label}
              title={option.label}
              indicator="check"
              className="w-full font-mono text-xs/4 [&>span>span]:max-w-full [&>span>span]:truncate"
              aria-setsize={options.length}
              aria-posinset={virtualRow.index + 1}
              data-folder-value={option.value}
            />
          </div>
        )
      })}
    </div>
  )
}

function DefaultNoteFolderPickerList({
  options,
  selectedValue
}: {
  options: FolderPickerOption[]
  selectedValue: string
}): React.JSX.Element {
  const { t } = useT('settings')
  const { searchQuery } = usePickerContext()
  const scrollRef = useRef<HTMLDivElement>(null)

  const filtered = usePickerSearch(options, FOLDER_SEARCH_FIELDS, searchQuery)
  const isVirtualized = filtered.length > DEFAULT_FOLDER_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, searchQuery, isVirtualized)

  if (filtered.length === 0) {
    return <Picker.Empty message={t('shortcuts.folderNotes.noFolders')} />
  }

  return (
    <Picker.List ref={scrollRef} className="max-h-60 overflow-y-auto">
      {isVirtualized ? (
        <VirtualizedDefaultFolderRows
          options={filtered}
          selectedValue={selectedValue}
          searchQuery={searchQuery}
          scrollRef={scrollRef}
          resetScrollOnMount={resetScrollOnMount}
        />
      ) : (
        filtered.map((option) => (
          <Picker.Item
            key={option.value}
            value={option.value}
            label={option.label}
            title={option.label}
            indicator="check"
            className="w-full font-mono text-xs/4 [&>span>span]:max-w-full [&>span>span]:truncate"
            data-folder-value={option.value}
          />
        ))
      )}
    </Picker.List>
  )
}

export interface DefaultNoteFolderPickerProps {
  value: string
  folders: readonly { path: string }[]
  disabled?: boolean
  onSelect: (folderPath: string) => void
}

export function DefaultNoteFolderPicker({
  value,
  folders,
  disabled = false,
  onSelect
}: DefaultNoteFolderPickerProps): React.JSX.Element {
  const { t } = useT('settings')
  const rootLabel = t('general.fileCreation.defaultNoteFolder.root')
  const selectedValue = value || ROOT_FOLDER_VALUE
  const selectedLabel = value ? `/${value}` : rootLabel

  const options = useMemo<FolderPickerOption[]>(() => {
    const hasCurrent = !value || folders.some((folder) => folder.path === value)
    const items: FolderPickerOption[] = [{ value: ROOT_FOLDER_VALUE, label: rootLabel }]
    if (!hasCurrent) {
      items.push({ value, label: `/${value}` })
    }
    for (const folder of folders) {
      items.push({ value: folder.path, label: `/${folder.path}` })
    }
    return items
  }, [folders, rootLabel, value])

  const handleValueChange = useCallback(
    (nextValue: string) => {
      onSelect(nextValue === ROOT_FOLDER_VALUE ? '' : nextValue)
    },
    [onSelect]
  )

  return (
    <Picker modal value={selectedValue} onValueChange={handleValueChange}>
      <Picker.Trigger
        variant="button"
        chevron
        disabled={disabled}
        aria-label={t('general.fileCreation.defaultNoteFolder.label')}
        className={cn(COMPACT_SELECT, 'max-w-56 font-mono')}
      >
        <span className="truncate">{selectedLabel}</span>
      </Picker.Trigger>
      <Picker.Content width={264} align="end">
        <Picker.Search placeholder={t('shortcuts.folderNotes.searchFolders')} />
        <DefaultNoteFolderPickerList options={options} selectedValue={selectedValue} />
      </Picker.Content>
    </Picker>
  )
}
