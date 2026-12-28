/**
 * Folder picker popover for Inbox Detail FilingSection.
 * Threshold-gates `@tanstack/react-virtual` virtualization when vault folder
 * counts grow large, with search scroll reset and keyboard navigation.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Folder, Sparkles, Loader2, Check, Search, Plus } from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  ownsArrowKeys,
  useSearchScrollReset
} from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'
import type { Folder as FolderType } from '@/types'

export const FILING_FOLDER_VIRTUALIZE_THRESHOLD = 30
const FILING_FOLDER_ROW_HEIGHT_PX = 28
const FILING_FOLDER_VIRTUAL_OVERSCAN = 5
const FILING_FOLDER_INITIAL_RECT: Rect = { width: 260, height: 224 }

const observeFilingScrollRect = createObserveScrollElementRect(FILING_FOLDER_INITIAL_RECT)

export type SuggestedFolder = FolderType & { aiConfidence?: number; aiReason?: string }

interface FilingFolderPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  displayFolder: SuggestedFolder | null
  displayPath: string
  folderParent: string | null
  folderLeaf: string
  isLoadingAISuggestions: boolean
  hasAISuggestions: boolean
  folderSearch: string
  onFolderSearchChange: (search: string) => void
  suggestedFolders: readonly SuggestedFolder[]
  filteredFolders: readonly FolderType[]
  selectedFolder: FolderType | null
  canCreateFolder: boolean
  trimmedSearch: string
  isCreatingFolder: boolean
  onCreateFolder: () => Promise<void>
  onFolderSelect: (folder: FolderType) => void
}

interface FilingFolderRowProps {
  folder: FolderType
  isSelected: boolean
  isActive: boolean
  onSelect: (folder: FolderType) => void
}

function FilingFolderRow({
  folder,
  isSelected,
  isActive,
  onSelect
}: FilingFolderRowProps): React.JSX.Element {
  return (
    <button
      type="button"
      data-filing-folder-active={isActive ? 'true' : undefined}
      onClick={() => onSelect(folder)}
      className={cn(
        'flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-sm py-1.5 px-3 mx-1 text-start transition-colors',
        isActive
          ? 'bg-foreground/[0.06]'
          : isSelected
            ? 'bg-foreground/[0.03]'
            : 'hover:bg-foreground/[0.03]'
      )}
    >
      {folder.icon ? (
        <NoteIconDisplay
          value={folder.icon}
          badge
          iconColor={folder.iconColor}
          badgeClassName="size-[18px] rounded-[5px] text-[11px]"
        />
      ) : (
        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="grow text-[13px] leading-4 text-foreground truncate">
        {folder.path ? folder.path.replace(/\//g, ' / ') : folder.name}
      </span>
      {isSelected && <Check className="size-3 shrink-0 text-muted-foreground" />}
    </button>
  )
}

interface VirtualizedFilingFoldersProps {
  folders: readonly FolderType[]
  selectedFolderId: string | undefined
  activeFolderIndex: number
  navScrollSeq: number
  searchQuery: string
  suggestedCount: number
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
  onSelect: (folder: FolderType) => void
}

function VirtualizedFilingFolders({
  folders,
  selectedFolderId,
  activeFolderIndex,
  navScrollSeq,
  searchQuery,
  suggestedCount,
  scrollRef,
  resetScrollOnMount,
  onSelect
}: VirtualizedFilingFoldersProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)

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
  }, [measureScrollMargin, searchQuery, suggestedCount, folders.length])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    observer.observe(container)
    observer.observe(scroller)
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild)
    if (container.parentElement) observer.observe(container.parentElement)
    return () => observer.disconnect()
  }, [scrollRef, measureScrollMargin])

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const selectedFolderIndex = useMemo(() => {
    if (selectedFolderId === undefined) return -1
    return folders.findIndex((folder) => folder.id === selectedFolderId)
  }, [folders, selectedFolderId])

  const rowHeightPx = useMemo(
    () => Math.round(FILING_FOLDER_ROW_HEIGHT_PX * getRootFontScale()),
    []
  )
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
      if (activeFolderIndex >= 0 && activeFolderIndex < folders.length) {
        extras.push(activeFolderIndex)
      }
      if (
        selectedFolderIndex >= 0 &&
        selectedFolderIndex < folders.length &&
        selectedFolderIndex !== activeFolderIndex
      ) {
        extras.push(selectedFolderIndex)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [activeFolderIndex, selectedFolderIndex, folders.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: folders.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: FILING_FOLDER_VIRTUAL_OVERSCAN,
    scrollMargin,
    rangeExtractor,
    initialRect: FILING_FOLDER_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeFilingScrollRect
  })

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  const prevNavSeqRef = useRef(navScrollSeq)
  useLayoutEffect(() => {
    if (prevNavSeqRef.current === navScrollSeq) return
    prevNavSeqRef.current = navScrollSeq
    if (activeFolderIndex >= 0 && activeFolderIndex < folders.length) {
      virtualizer.scrollToIndex(activeFolderIndex, { align: 'auto' })
    } else if (activeFolderIndex === -1 && scrollRef.current) {
      virtualizer.scrollToOffset(0)
    }
  }, [navScrollSeq, activeFolderIndex, folders.length, virtualizer, scrollRef])

  return (
    <div
      ref={containerRef}
      data-testid="filing-folder-picker-virtual"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const folder = folders[virtualRow.index]
        if (!folder) return null

        return (
          <div
            key={folder.id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
          >
            <FilingFolderRow
              folder={folder}
              isSelected={selectedFolderId === folder.id}
              isActive={activeFolderIndex === virtualRow.index}
              onSelect={onSelect}
            />
          </div>
        )
      })}
    </div>
  )
}

export function FilingFolderPicker({
  open,
  onOpenChange,
  displayFolder,
  displayPath,
  folderParent,
  folderLeaf,
  isLoadingAISuggestions,
  hasAISuggestions,
  folderSearch,
  onFolderSearchChange,
  suggestedFolders,
  filteredFolders,
  selectedFolder,
  canCreateFolder,
  trimmedSearch,
  isCreatingFolder,
  onCreateFolder,
  onFolderSelect
}: FilingFolderPickerProps): React.JSX.Element {
  const { t } = useT('inbox')
  const scrollRef = useRef<HTMLDivElement>(null)
  const navResetKey = `${open ? '1' : '0'}:${folderSearch}`
  const [activeNav, setActiveNav] = useState({ key: navResetKey, index: -1 })
  if (activeNav.key !== navResetKey) {
    setActiveNav({ key: navResetKey, index: -1 })
  }
  const [navScrollSeq, setNavScrollSeq] = useState(0)

  const visibleSuggested = useMemo(
    () => (folderSearch.trim() ? [] : suggestedFolders),
    [folderSearch, suggestedFolders]
  )
  const totalNavItems = visibleSuggested.length + filteredFolders.length + (canCreateFolder ? 1 : 0)
  const activeIndex =
    activeNav.key === navResetKey && activeNav.index >= 0 && activeNav.index < totalNavItems
      ? activeNav.index
      : -1

  const isVirtualized = filteredFolders.length >= FILING_FOLDER_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, folderSearch, isVirtualized)

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      onOpenChange(nextOpen)
      if (!nextOpen) {
        onFolderSearchChange('')
        setActiveNav({ key: '0:', index: -1 })
      }
    },
    [onOpenChange, onFolderSearchChange]
  )

  const handleSearchChange = useCallback(
    (nextValue: string) => {
      onFolderSearchChange(nextValue)
      setActiveNav({ key: `${open ? '1' : '0'}:${nextValue}`, index: -1 })
    },
    [onFolderSearchChange, open]
  )

  const handleSelectFolder = useCallback(
    (folder: FolderType) => {
      onFolderSelect(folder)
      handleOpenChange(false)
    },
    [onFolderSelect, handleOpenChange]
  )

  const activeFolderIndex =
    activeIndex >= visibleSuggested.length &&
    activeIndex < visibleSuggested.length + filteredFolders.length
      ? activeIndex - visibleSuggested.length
      : -1

  // Scroll active non-virtualized or suggested item into view
  const prevNonVirtNavSeqRef = useRef(navScrollSeq)
  useLayoutEffect(() => {
    if (prevNonVirtNavSeqRef.current === navScrollSeq) return
    prevNonVirtNavSeqRef.current = navScrollSeq
    if (activeIndex < 0) return
    if (activeIndex < visibleSuggested.length) {
      if (scrollRef.current && activeIndex === 0) scrollRef.current.scrollTop = 0
      const el = scrollRef.current?.querySelector<HTMLElement>('[data-filing-folder-active="true"]')
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
      return
    }
    if (!isVirtualized) {
      const el = scrollRef.current?.querySelector<HTMLElement>('[data-filing-folder-active="true"]')
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
    }
  }, [navScrollSeq, activeIndex, visibleSuggested.length, isVirtualized])

  const handlePopoverKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.key === 'Process') return
      const hasModifier = e.altKey || e.ctrlKey || e.metaKey

      if (!hasModifier && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (totalNavItems === 0) return
        e.preventDefault()
        setActiveNav((prev) => {
          const current =
            prev.key === navResetKey && prev.index >= 0 && prev.index < totalNavItems
              ? prev.index
              : -1
          const next =
            e.key === 'ArrowDown'
              ? current < 0
                ? 0
                : (current + 1) % totalNavItems
              : current < 0
                ? totalNavItems - 1
                : (current - 1 + totalNavItems) % totalNavItems
          return { key: navResetKey, index: next }
        })
        setNavScrollSeq((seq) => seq + 1)
        return
      }

      if (!hasModifier && (e.key === 'Home' || e.key === 'End') && !ownsArrowKeys(e.target)) {
        if (totalNavItems === 0) return
        e.preventDefault()
        setActiveNav({ key: navResetKey, index: e.key === 'Home' ? 0 : totalNavItems - 1 })
        setNavScrollSeq((seq) => seq + 1)
        return
      }

      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        const createIndex = visibleSuggested.length + filteredFolders.length
        if (canCreateFolder && (activeIndex === -1 || activeIndex === createIndex)) {
          e.preventDefault()
          void onCreateFolder()
          return
        }
        if (activeIndex >= 0 && activeIndex < visibleSuggested.length) {
          e.preventDefault()
          handleSelectFolder(visibleSuggested[activeIndex])
          return
        }
        if (activeFolderIndex >= 0 && activeFolderIndex < filteredFolders.length) {
          e.preventDefault()
          handleSelectFolder(filteredFolders[activeFolderIndex])
        }
      }
    },
    [
      navResetKey,
      totalNavItems,
      visibleSuggested,
      filteredFolders,
      canCreateFolder,
      activeIndex,
      activeFolderIndex,
      onCreateFolder,
      handleSelectFolder
    ]
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t('detail.fileTo')}
          aria-label={`${t('detail.fileTo')}: ${displayPath}`}
          className="flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-start text-[13px] leading-[18px] transition-colors hover:bg-surface-active/60 focus-visible:bg-surface-active/60 focus-visible:outline-none data-[state=open]:bg-surface-active/60"
        >
          {displayFolder?.icon ? (
            <NoteIconDisplay
              value={displayFolder.icon}
              badge
              iconColor={displayFolder.iconColor}
              badgeClassName="size-[18px] rounded-[5px] text-[11px]"
            />
          ) : (
            <Folder className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
          )}
          <span className="flex min-w-0 flex-1 items-baseline gap-1">
            {folderParent && (
              <span className="min-w-0 truncate text-text-tertiary">{folderParent} /</span>
            )}
            <span className="shrink-0 truncate font-medium text-text-primary">{folderLeaf}</span>
          </span>
          {isLoadingAISuggestions ? (
            <Loader2
              className="size-3 shrink-0 animate-spin text-text-tertiary"
              aria-hidden="true"
            />
          ) : hasAISuggestions ? (
            <Sparkles className="size-3 shrink-0 text-[var(--tint)]" aria-label={t('detail.ai')} />
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        onKeyDown={handlePopoverKeyDown}
        className="w-[var(--radix-popover-trigger-width)] p-0 rounded-md bg-[var(--popover)] border-border shadow-[0_8px_24px_rgba(0,0,0,0.25)]"
        align="start"
        sideOffset={4}
      >
        {/* Search */}
        <div className="flex items-center py-2 px-3 gap-2 border-b border-border/40">
          <Search className="size-3.5 text-muted-foreground/40 shrink-0" />
          <Input
            placeholder={t('detail.searchOrCreateFolder')}
            value={folderSearch}
            onChange={(e) => handleSearchChange(e.target.value)}
            className="h-5 p-0 border-0 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-muted-foreground/30 focus-visible:border-transparent focus-visible:ring-0 shadow-none"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- focus moves here only after an explicit user action opens this editor/dialog/search field
            autoFocus
          />
        </div>

        <div ref={scrollRef} className="max-h-56 overflow-y-auto">
          {/* Suggested */}
          {visibleSuggested.length > 0 && (
            <div className="flex flex-col py-1">
              <span className="text-[11px] leading-4 text-text-tertiary px-3 py-1">
                {t('detail.suggested')}
              </span>
              {visibleSuggested.map((folder, index) => {
                const isSelected = selectedFolder?.id === folder.id
                const isActive = activeIndex === index
                return (
                  <button
                    type="button"
                    key={folder.id || 'root-suggested'}
                    data-filing-folder-active={isActive ? 'true' : undefined}
                    onClick={() => handleSelectFolder(folder)}
                    className={cn(
                      'flex items-center gap-2 rounded-sm py-1.5 px-3 mx-1 text-start transition-colors',
                      isActive
                        ? 'bg-[var(--tint)]/[0.1]'
                        : isSelected
                          ? 'bg-[var(--tint)]/[0.05]'
                          : 'hover:bg-foreground/[0.03]'
                    )}
                  >
                    {folder.icon ? (
                      <NoteIconDisplay
                        value={folder.icon}
                        badge
                        iconColor={folder.iconColor}
                        badgeClassName="size-[18px] rounded-[5px] text-[11px]"
                      />
                    ) : (
                      <Folder className="size-3.5 shrink-0 text-[var(--tint)]" />
                    )}
                    <span className="text-[13px] leading-4 text-foreground truncate grow">
                      {folder.path ? folder.path.replace(/\//g, ' / ') : t('detail.notesRoot')}
                    </span>
                    {isSelected && <Check className="size-3 shrink-0 text-[var(--tint)]" />}
                  </button>
                )
              })}
            </div>
          )}

          {/* All folders */}
          <div
            className={cn(
              'flex flex-col py-1',
              visibleSuggested.length > 0 && 'border-t border-border/40'
            )}
          >
            {canCreateFolder && (
              <button
                type="button"
                data-filing-folder-active={
                  activeIndex === visibleSuggested.length + filteredFolders.length
                    ? 'true'
                    : undefined
                }
                onClick={() => void onCreateFolder()}
                disabled={isCreatingFolder}
                className={cn(
                  'flex items-center gap-2 py-1.5 px-3 mx-1 text-start transition-colors hover:bg-[var(--tint)]/[0.06] rounded-sm disabled:opacity-50',
                  activeIndex === visibleSuggested.length + filteredFolders.length &&
                    'bg-[var(--tint)]/[0.08]'
                )}
              >
                {isCreatingFolder ? (
                  <Loader2 className="size-3.5 shrink-0 text-[var(--tint)] animate-spin" />
                ) : (
                  <Plus className="size-3.5 shrink-0 text-[var(--tint)]" />
                )}
                <span className="text-[13px] leading-4 text-[var(--tint)]">
                  {t('detail.createFolder', { name: trimmedSearch })}
                </span>
              </button>
            )}
            {filteredFolders.length === 0 && !canCreateFolder ? (
              <p className="text-xs text-muted-foreground text-center py-3">
                {t('empty.noFolders')}
              </p>
            ) : filteredFolders.length === 0 ? null : isVirtualized ? (
              <VirtualizedFilingFolders
                folders={filteredFolders}
                selectedFolderId={selectedFolder?.id}
                activeFolderIndex={activeFolderIndex}
                navScrollSeq={navScrollSeq}
                searchQuery={folderSearch}
                suggestedCount={visibleSuggested.length}
                scrollRef={scrollRef}
                resetScrollOnMount={resetScrollOnMount}
                onSelect={handleSelectFolder}
              />
            ) : (
              filteredFolders.map((folder, index) => (
                <FilingFolderRow
                  key={folder.id}
                  folder={folder}
                  isSelected={selectedFolder?.id === folder.id}
                  isActive={activeFolderIndex === index}
                  onSelect={handleSelectFolder}
                />
              ))
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
