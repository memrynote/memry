import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Folder, Check, Sparkles } from '@/lib/icons'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  ownsArrowKeys,
  useVirtualFocusRequest
} from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'
import type { Folder as FolderType } from '@/types'

export const FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD = 40
const FOLDER_ROW_HEIGHT_PX = 38
const FOLDER_VIRTUAL_OVERSCAN = 5
const FOLDER_VIRTUAL_INITIAL_RECT: Rect = { width: 320, height: 280 }

const observeFolderScrollRect = createObserveScrollElementRect(FOLDER_VIRTUAL_INITIAL_RECT)

// Extended folder type with AI metadata
export interface AIFolderType extends FolderType {
  aiConfidence?: number
  aiReason?: string
}

interface FolderItemProps {
  folder: AIFolderType
  isSelected: boolean
  onSelect: (folder: FolderType) => void
  ariaSetSize?: number
  ariaPosInSet?: number
}

export const FolderItem = memo(function FolderItem({
  folder,
  isSelected,
  onSelect,
  ariaSetSize,
  ariaPosInSet
}: FolderItemProps): React.JSX.Element {
  const handleClick = (): void => {
    onSelect(folder)
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect(folder)
    }
  }

  const hasAISuggestion = folder.aiConfidence !== undefined && folder.aiConfidence > 0

  const content = (
    <div
      className={cn(
        'flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer',
        'transition-all duration-[var(--duration-instant)] ease-[var(--ease-out)]',
        isSelected ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
      )}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- row of a custom rich-row listbox; native option cannot render the content
      role="option"
      aria-selected={isSelected}
      aria-setsize={ariaSetSize}
      aria-posinset={ariaPosInSet}
      data-folder-key={folder.id}
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <Folder className="size-4 shrink-0" aria-hidden="true" />
      <span className="flex-1 text-sm truncate">{folder.path || 'Notes'}</span>
      {hasAISuggestion && (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Sparkles className="size-3 text-yellow-500" aria-hidden="true" />
          <span>{Math.round(folder.aiConfidence! * 100)}%</span>
        </span>
      )}
      {isSelected && (
        <Check
          className={cn(
            'size-4 shrink-0',
            'animate-in zoom-in-75 duration-[var(--duration-fast)]',
            'motion-reduce:animate-none'
          )}
          aria-hidden="true"
        />
      )}
    </div>
  )

  if (hasAISuggestion && folder.aiReason) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>{content}</TooltipTrigger>
          <TooltipContent side="right" className="max-w-xs">
            <p className="text-sm">{folder.aiReason}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
  }

  return content
})

export function handleStaticListboxKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    ownsArrowKeys(event.target)
  ) {
    return
  }
  if (
    event.key !== 'ArrowDown' &&
    event.key !== 'ArrowUp' &&
    event.key !== 'Home' &&
    event.key !== 'End'
  ) {
    return
  }
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'))
  if (options.length === 0) return
  event.preventDefault()

  const active = document.activeElement
  const current = active instanceof HTMLElement ? options.indexOf(active) : -1
  let next: number
  if (event.key === 'Home') {
    next = 0
  } else if (event.key === 'End') {
    next = options.length - 1
  } else {
    const step = event.key === 'ArrowDown' ? 1 : -1
    next =
      current === -1
        ? step === 1
          ? 0
          : options.length - 1
        : (current + step + options.length) % options.length
  }
  options[next]?.focus()
}

interface VirtualizedFolderRowsProps {
  folders: readonly AIFolderType[]
  selectedId: string | null
  searchQuery: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
  onSelect: (folder: FolderType) => void
  footerOptionRef?: React.RefObject<HTMLDivElement | null>
  hasFooterOption?: boolean
}

export function VirtualizedFolderRows({
  folders,
  selectedId,
  searchQuery,
  scrollRef,
  resetScrollOnMount,
  onSelect,
  footerOptionRef,
  hasFooterOption = false
}: VirtualizedFolderRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const lastAppliedFocusSeqRef = useRef(0)
  const [scrollMargin, setScrollMargin] = useState(0)
  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(searchQuery)

  const measureScrollMargin = useCallback(() => {
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return
    const scrollerRect = scroller.getBoundingClientRect()
    if (scrollerRect.height > 0) {
      const containerRect = container.getBoundingClientRect()
      const margin = Math.max(
        0,
        Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - margin) >= 1 ? margin : prev))
    }
  }, [scrollRef])

  useLayoutEffect(() => {
    measureScrollMargin()
  }, [measureScrollMargin, searchQuery, folders.length])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    observer.observe(container)
    observer.observe(scroller)
    for (const child of scroller.children) {
      observer.observe(child)
    }
    if (container.parentElement) observer.observe(container.parentElement)
    return () => observer.disconnect()
  }, [scrollRef, measureScrollMargin])

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const indexById = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < folders.length; i++) {
      map.set(folders[i].id, i)
    }
    return map
  }, [folders])

  const selectedIndex = selectedId !== null ? (indexById.get(selectedId) ?? -1) : -1
  const focusedIndex = focusRequest.key !== null ? (indexById.get(focusRequest.key) ?? -1) : -1

  const rowHeightPx = useMemo(() => Math.round(FOLDER_ROW_HEIGHT_PX * getRootFontScale()), [])
  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => folders[index]?.id ?? index, [folders])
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
      if (selectedIndex >= 0 && selectedIndex < folders.length) {
        extras.push(selectedIndex)
      }
      if (focusedIndex >= 0 && focusedIndex < folders.length && focusedIndex !== selectedIndex) {
        extras.push(focusedIndex)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [selectedIndex, focusedIndex, folders.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: folders.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: FOLDER_VIRTUAL_OVERSCAN,
    scrollMargin,
    rangeExtractor,
    initialRect: FOLDER_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeFolderScrollRect
  })

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  useLayoutEffect(() => {
    if (focusRequest.seq === 0 || !focusRequest.key) {
      lastAppliedFocusSeqRef.current = 0
      return
    }
    if (lastAppliedFocusSeqRef.current === focusRequest.seq) return
    const container = containerRef.current
    if (!container) return
    const options = container.querySelectorAll<HTMLElement>('[role="option"][data-folder-key]')
    for (const option of options) {
      if (option.getAttribute('data-folder-key') === focusRequest.key) {
        lastAppliedFocusSeqRef.current = focusRequest.seq
        option.focus()
        return
      }
    }
  }, [focusRequest, folders])

  const navRef = useRef({
    folders,
    indexById,
    searchQuery,
    virtualizer,
    hasFooterOption,
    footerOptionRef
  })
  useLayoutEffect(() => {
    navRef.current = {
      folders,
      indexById,
      searchQuery,
      virtualizer,
      hasFooterOption,
      footerOptionRef
    }
  })

  useEffect(() => {
    const listboxEl = containerRef.current?.closest<HTMLElement>('[role="listbox"]')
    if (!listboxEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key === 'Process' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return
      }
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return
      }
      if (ownsArrowKeys(event.target)) return

      const {
        folders: items,
        indexById: idMap,
        searchQuery: currentQuery,
        virtualizer: v,
        hasFooterOption: hasFooter,
        footerOptionRef: footerRef
      } = navRef.current
      if (items.length === 0) return

      event.preventDefault()

      const active = document.activeElement
      const footerEl = hasFooter ? (footerRef?.current ?? null) : null
      const onFooter = footerEl !== null && active === footerEl

      if (onFooter) {
        if (event.key === 'End') return
        const targetIndex = event.key === 'ArrowUp' ? items.length - 1 : 0
        const targetFolder = items[targetIndex]
        if (!targetFolder) return
        if (targetIndex === 0) {
          v.scrollToIndex(0, { align: 'start' })
        } else {
          v.scrollToIndex(targetIndex, { align: 'auto' })
        }
        setFocusRequest((prev) => ({
          query: currentQuery,
          key: targetFolder.id,
          seq: prev.seq + 1
        }))
        return
      }

      const activeRowEl =
        active instanceof HTMLElement ? active.closest<HTMLElement>('[data-folder-key]') : null
      const activeKey = activeRowEl ? activeRowEl.getAttribute('data-folder-key') : null
      const currentPos = activeKey ? (idMap.get(activeKey) ?? -1) : -1

      if (event.key === 'End' && footerEl) {
        v.scrollToIndex(items.length - 1, { align: 'end' })
        footerEl.focus()
        return
      }
      if (event.key === 'ArrowDown' && currentPos === items.length - 1 && footerEl) {
        v.scrollToIndex(items.length - 1, { align: 'end' })
        footerEl.focus()
        return
      }
      if (event.key === 'ArrowUp' && currentPos === 0 && footerEl) {
        v.scrollToIndex(items.length - 1, { align: 'end' })
        footerEl.focus()
        return
      }

      let nextPos: number
      if (event.key === 'Home') {
        nextPos = 0
      } else if (event.key === 'End') {
        nextPos = items.length - 1
      } else {
        const step = event.key === 'ArrowDown' ? 1 : -1
        nextPos =
          currentPos === -1
            ? step === 1
              ? 0
              : items.length - 1
            : (currentPos + step + items.length) % items.length
      }

      const targetFolder = items[nextPos]
      if (!targetFolder) return

      if (nextPos === 0) {
        v.scrollToIndex(0, { align: 'start' })
      } else {
        v.scrollToIndex(nextPos, { align: 'auto' })
      }
      setFocusRequest((prev) => ({ query: currentQuery, key: targetFolder.id, seq: prev.seq + 1 }))
    }

    listboxEl.addEventListener('keydown', handleKeyDown, true)
    return () => listboxEl.removeEventListener('keydown', handleKeyDown, true)
  }, [setFocusRequest])

  const totalCount = folders.length + (hasFooterOption ? 1 : 0)

  return (
    <div
      ref={containerRef}
      data-testid="folder-selector-virtual"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const folder = folders[virtualRow.index]
        if (!folder) return null
        const isLast = virtualRow.index === folders.length - 1
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className={cn('absolute top-0 start-0 end-0', !isLast && 'pb-0.5')}
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <FolderItem
              folder={folder}
              isSelected={selectedId === folder.id}
              onSelect={onSelect}
              ariaSetSize={totalCount}
              ariaPosInSet={virtualRow.index + 1}
            />
          </div>
        )
      })}
    </div>
  )
}
