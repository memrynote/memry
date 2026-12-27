/**
 * ListView Component
 *
 * List-based display for inbox items with editorial styling,
 * warm amber accents, and multi-selection support.
 * Uses InboxListSection and InboxListItem components, hoisting one shared
 * ContextMenu and virtualizing lists above VIRTUALIZE_THRESHOLD.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useReducedMotion } from 'motion/react'
import { useT } from '@memry/i18n/renderer'
import { Loader2, Pencil } from '@/lib/icons'

import { InboxListSection, InboxListItem } from '@/components/inbox'
import {
  canManageInboxDomFocus,
  canRenameInboxItem,
  focusInboxItemElement
} from '@/components/inbox/inbox-list-utils'
import { getFilteredFolders } from '@/components/quick-file-dropdown'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { groupItemsByTimePeriod, type TimePeriod } from '@/lib/inbox-utils'
import { useRetryTranscription, useUpdateInboxItem } from '@/hooks/use-inbox'
import { isInputFocused } from '@/hooks/use-keyboard-shortcuts'
import { type DisplayDensity, DENSITY_CONFIG } from '@/hooks/use-display-density'
import type { InboxItemListItem, Folder } from '@/types'
import { notesService } from '@/services/notes-service'
import { VirtualizedInboxList, type InboxVirtualRow } from './list-view-virtual'
import { handleListViewKeyDown } from './list-view-keyboard'

type InboxItem = InboxItemListItem

export const VIRTUALIZE_THRESHOLD = 40

interface ListViewProps {
  items: InboxItem[]
  selectedItemIds: Set<string>
  exitingItemIds?: Set<string>
  density?: DisplayDensity
  onPreview: (id: string) => void
  onArchive: (id: string) => void
  onSnooze?: (id: string, snoozeUntil: string) => void
  onQuickFile: (itemId: string, folderId: string) => void
  onSelectionChange: (selectedIds: Set<string>) => void
  focusedItemId?: string | null
  onFocusedItemChange?: (id: string | null) => void
  isPreviewOpen?: boolean
  /** Scroll container getter for virtualization and infinite pagination */
  getScrollElement?: () => HTMLElement | null
  hasMore?: boolean
  isLoadingMore?: boolean
  onLoadMore?: () => void
}

const EMPTY_ITEM_IDS: Set<string> = new Set()
const EMPTY_FOLDERS: Folder[] = []

const ListView = ({
  items,
  selectedItemIds,
  exitingItemIds = EMPTY_ITEM_IDS,
  density = 'comfortable',
  onPreview,
  onArchive,
  onSnooze,
  onQuickFile,
  onSelectionChange,
  focusedItemId: controlledFocusedItemId,
  onFocusedItemChange,
  isPreviewOpen = false,
  getScrollElement: getScrollElementProp,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore
}: ListViewProps): React.JSX.Element => {
  const { t } = useT('inbox')
  const containerRef = useRef<HTMLUListElement>(null)
  const scrollToRowRef = useRef<((rowIndex: number) => void) | null>(null)
  const prefersReducedMotion = useReducedMotion() ?? false
  const densityConfig = DENSITY_CONFIG[density]

  const [collapsedPeriods, setCollapsedPeriods] = useState<Set<TimePeriod>>(() => new Set())
  const [contextMenuItemId, setContextMenuItemId] = useState<string | null>(null)
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false)
  const [renamingItemId, setRenamingItemId] = useState<string | null>(null)
  const [activeSnoozeItemId, setActiveSnoozeItemId] = useState<string | null>(null)

  const togglePeriod = useCallback((period: TimePeriod): void => {
    setCollapsedPeriods((prev) => {
      const next = new Set(prev)
      if (next.has(period)) next.delete(period)
      else next.add(period)
      return next
    })
  }, [])

  const groupedItems = useMemo(() => groupItemsByTimePeriod(items), [items])

  const retryTranscription = useRetryTranscription()
  const retryTranscriptionRef = useRef(retryTranscription)
  useEffect(() => {
    retryTranscriptionRef.current = retryTranscription
  }, [retryTranscription])

  const handleRetryTranscription = useCallback((itemId: string) => {
    retryTranscriptionRef.current.mutate(itemId)
  }, [])

  const updateItem = useUpdateInboxItem()
  const updateItemRef = useRef(updateItem)
  useEffect(() => {
    updateItemRef.current = updateItem
  }, [updateItem])

  const handleRename = useCallback((itemId: string, title: string) => {
    updateItemRef.current.mutate({ id: itemId, title })
  }, [])

  const { flatItems, visibleItems, itemIndexById, itemById, virtualRows, virtualRowIndexByItemId } =
    useMemo(() => {
      const flat: InboxItem[] = []
      const visible: InboxItem[] = []
      const indexById = new Map<string, number>()
      const byId = new Map<string, InboxItem>()
      const rows: InboxVirtualRow[] = []
      const rowIndexById = new Map<string, number>()

      for (const group of groupedItems) {
        const title =
          group.period === 'TODAY'
            ? t('list.section.today')
            : group.period === 'YESTERDAY'
              ? t('list.section.yesterday')
              : t('list.section.older')
        const isCollapsed = collapsedPeriods.has(group.period)
        rows.push({
          kind: 'header',
          period: group.period,
          title,
          count: group.items.length,
          isCollapsed
        })

        for (const item of group.items) {
          flat.push(item)
          byId.set(item.id, item)
          if (!isCollapsed) {
            const itemIndex = visible.length
            visible.push(item)
            indexById.set(item.id, itemIndex)
            rowIndexById.set(item.id, rows.length)
            rows.push({
              kind: 'item',
              item,
              period: group.period,
              itemIndex
            })
          }
        }
      }

      return {
        flatItems: flat,
        visibleItems: visible,
        itemIndexById: indexById,
        itemById: byId,
        virtualRows: rows,
        virtualRowIndexByItemId: rowIndexById
      }
    }, [groupedItems, collapsedPeriods, t])

  const isVirtualized = flatItems.length > VIRTUALIZE_THRESHOLD

  const resolveScrollElement = useCallback((): HTMLElement | null => {
    if (getScrollElementProp) return getScrollElementProp()
    const listEl = containerRef.current
    if (!listEl) return null
    const scroller = listEl.closest('[data-inbox-scroll]')
    if (scroller instanceof HTMLElement) return scroller
    return listEl.parentElement
  }, [getScrollElementProp])

  // Track last selected item for shift-click range selection
  const lastSelectedIdRef = useRef<string | null>(null)

  // Fetch real folders from vault for quick-file feature
  const { data: vaultFolders = EMPTY_FOLDERS } = useQuery({
    queryKey: ['vault', 'folders'],
    queryFn: async () => {
      const folderInfos = await notesService.getFolders()
      const folders: Folder[] = [{ id: '', name: 'Notes (root)', path: '' }]
      for (const fi of folderInfos) {
        if (fi.path) {
          folders.push({
            id: fi.path,
            name: fi.path.split('/').pop() || fi.path,
            path: fi.path,
            parent: fi.path.includes('/') ? fi.path.split('/').slice(0, -1).join('/') : undefined
          })
        }
      }
      return folders
    }
  })

  // Track only the user-requested focus and derive the visible focus from current items
  const [requestedFocusedItemIdState, setRequestedFocusedItemIdState] = useState<string | null>(
    null
  )
  const requestedFocusedItemId =
    controlledFocusedItemId !== undefined ? controlledFocusedItemId : requestedFocusedItemIdState
  const focusedItemId =
    requestedFocusedItemId !== null && itemIndexById.has(requestedFocusedItemId)
      ? requestedFocusedItemId
      : (visibleItems[0]?.id ?? null)

  const setFocusedItemId = useCallback(
    (id: string | null): void => {
      if (controlledFocusedItemId === undefined) {
        setRequestedFocusedItemIdState(id)
      }
      onFocusedItemChange?.(id)
    },
    [controlledFocusedItemId, onFocusedItemChange]
  )

  const [quickFileItemId, setQuickFileItemId] = useState<string | null>(null)
  const [quickFileQuery, setQuickFileQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(0)

  const isInBulkMode = selectedItemIds.size > 0

  const filteredFolders = useMemo(
    () => (quickFileItemId ? getFilteredFolders(vaultFolders, quickFileQuery, 5) : EMPTY_FOLDERS),
    [quickFileItemId, vaultFolders, quickFileQuery]
  )

  // Ref-backed callbacks keep every row prop referentially stable across focus,
  // selection, and quick-file updates so React.memo skips unchanged rows.
  const selectedItemIdsRef = useRef(selectedItemIds)
  const visibleItemsRef = useRef(visibleItems)
  const itemIndexByIdRef = useRef(itemIndexById)
  const quickFileItemIdRef = useRef(quickFileItemId)
  const onSelectionChangeRef = useRef(onSelectionChange)
  const setFocusedItemIdRef = useRef(setFocusedItemId)
  const onPreviewRef = useRef(onPreview)
  const onArchiveRef = useRef(onArchive)
  const onSnoozeRef = useRef(onSnooze)
  const onQuickFileRef = useRef(onQuickFile)

  useEffect(() => {
    selectedItemIdsRef.current = selectedItemIds
    visibleItemsRef.current = visibleItems
    itemIndexByIdRef.current = itemIndexById
    quickFileItemIdRef.current = quickFileItemId
    onSelectionChangeRef.current = onSelectionChange
    setFocusedItemIdRef.current = setFocusedItemId
    onPreviewRef.current = onPreview
    onArchiveRef.current = onArchive
    onSnoozeRef.current = onSnooze
    onQuickFileRef.current = onQuickFile
  })

  const handlePreviewStable = useCallback((id: string): void => {
    onPreviewRef.current(id)
  }, [])

  const handleArchiveStable = useCallback((id: string): void => {
    onArchiveRef.current(id)
  }, [])

  const hasSnooze = Boolean(onSnooze)
  const handleSnoozeStable = useCallback((id: string, snoozeUntil: string): void => {
    onSnoozeRef.current?.(id, snoozeUntil)
  }, [])
  const rowOnSnooze = hasSnooze ? handleSnoozeStable : undefined

  const handleSelectionToggle = useCallback((id: string, shiftKey: boolean): void => {
    const newSelection = new Set(selectedItemIdsRef.current)
    const currentItems = visibleItemsRef.current
    const indexMap = itemIndexByIdRef.current

    if (shiftKey && lastSelectedIdRef.current) {
      const lastIndex = indexMap.get(lastSelectedIdRef.current) ?? -1
      const currentIndex = indexMap.get(id) ?? -1

      if (lastIndex !== -1 && currentIndex !== -1) {
        const start = Math.min(lastIndex, currentIndex)
        const end = Math.max(lastIndex, currentIndex)

        for (let i = start; i <= end; i++) {
          newSelection.add(currentItems[i].id)
        }
      }
    } else if (newSelection.has(id)) {
      newSelection.delete(id)
    } else {
      newSelection.add(id)
    }

    lastSelectedIdRef.current = id
    onSelectionChangeRef.current(newSelection)
  }, [])

  const handleQuickFileFolderSelect = useCallback((folder: Folder): void => {
    const activeId = quickFileItemIdRef.current
    if (!activeId) return

    onQuickFileRef.current(activeId, folder.id)

    const currentItems = visibleItemsRef.current
    const currentIndex = itemIndexByIdRef.current.get(activeId) ?? -1
    const nextItem = currentItems[currentIndex + 1] || currentItems[currentIndex - 1]
    if (nextItem) {
      setFocusedItemIdRef.current(nextItem.id)
    }

    setQuickFileItemId(null)
    setQuickFileQuery('')
  }, [])

  const pendingFocusItemIdRef = useRef<string | null>(null)
  const pendingFocusRafRef = useRef<number | null>(null)
  const cancelPendingFocus = useCallback((): void => {
    pendingFocusItemIdRef.current = null
    if (pendingFocusRafRef.current !== null) {
      cancelAnimationFrame(pendingFocusRafRef.current)
      pendingFocusRafRef.current = null
    }
  }, [])
  useEffect(() => cancelPendingFocus, [cancelPendingFocus])

  // Restore DOM focus as soon as a virtualized target row commits after scrolling into view.
  useEffect(() => {
    const pendingId = pendingFocusItemIdRef.current
    if (!pendingId) return
    if (isInputFocused() || !canManageInboxDomFocus(containerRef.current)) {
      cancelPendingFocus()
      return
    }
    if (focusInboxItemElement(containerRef.current, pendingId)) {
      cancelPendingFocus()
    }
  })

  // Cancel any pending keyboard focus restoration once the user scrolls or clicks manually.
  useEffect(() => {
    const el = resolveScrollElement()
    if (!el) return undefined
    el.addEventListener('wheel', cancelPendingFocus, { passive: true })
    el.addEventListener('pointerdown', cancelPendingFocus, { passive: true })
    return () => {
      el.removeEventListener('wheel', cancelPendingFocus)
      el.removeEventListener('pointerdown', cancelPendingFocus)
    }
  }, [resolveScrollElement, cancelPendingFocus])

  const moveFocusToItem = useCallback(
    (nextId: string): void => {
      cancelPendingFocus()
      setFocusedItemId(nextId)
      const rowIndex = virtualRowIndexByItemId.get(nextId)
      if (rowIndex !== undefined) {
        scrollToRowRef.current?.(rowIndex)
      }
      if (!canManageInboxDomFocus(containerRef.current)) return
      if (focusInboxItemElement(containerRef.current, nextId)) return
      // Off-screen virtualized row: wait for scrollToIndex to mount it (covered by both rAF and commit effect).
      pendingFocusItemIdRef.current = nextId
      pendingFocusRafRef.current = requestAnimationFrame(() => {
        pendingFocusRafRef.current = null
        const pendingId = pendingFocusItemIdRef.current
        if (!pendingId || isInputFocused() || !canManageInboxDomFocus(containerRef.current)) {
          pendingFocusItemIdRef.current = null
          return
        }
        if (focusInboxItemElement(containerRef.current, pendingId)) {
          pendingFocusItemIdRef.current = null
        }
      })
    },
    [cancelPendingFocus, setFocusedItemId, virtualRowIndexByItemId]
  )

  const handleKeyDown = (e: KeyboardEvent): void => {
    handleListViewKeyDown(e, {
      isPreviewOpen,
      isInBulkMode,
      focusedItemId,
      quickFileItemId,
      visibleItems,
      itemIndexById,
      filteredFolders,
      onPreview,
      onSelectionChange,
      onSelectionToggle: handleSelectionToggle,
      onMoveFocus: moveFocusToItem,
      onQuickFileFolderSelect: handleQuickFileFolderSelect,
      onOpenQuickFile: (itemId) => {
        setQuickFileItemId(itemId)
        setQuickFileQuery('')
        setHighlightedIndex(0)
      },
      onCloseQuickFile: () => {
        setQuickFileItemId(null)
        setQuickFileQuery('')
      }
    })
  }

  // Bind the document keydown listener once and read the latest handler from a
  // ref so ArrowDown/selection changes never churn document event listeners.
  const handleKeyDownRef = useRef(handleKeyDown)
  useEffect(() => {
    handleKeyDownRef.current = handleKeyDown
  })

  useEffect(() => {
    const listener = (e: KeyboardEvent): void => handleKeyDownRef.current(e)
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [])

  // Click outside to cancel Quick-File (avoid selector interpolation for CodeQL safety)
  useEffect(() => {
    if (!quickFileItemId) return undefined

    const handleClickOutside = (e: MouseEvent): void => {
      if (!containerRef.current) return
      const target = e.target
      const clickedItemId =
        target instanceof Element
          ? target.closest('[data-item-id]')?.getAttribute('data-item-id')
          : null
      if (clickedItemId !== quickFileItemId) {
        setQuickFileItemId(null)
        setQuickFileQuery('')
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [quickFileItemId])

  // Non-virtualized pagination support (small pages or filtered/collapsed lists with hasMore: true)
  const loadedItemCount = items.length
  useEffect(() => {
    if (isVirtualized || !hasMore || isLoadingMore || !onLoadMore) return undefined
    const el = resolveScrollElement()
    if (!el) return undefined

    let requested = false
    const maybeLoadMore = (): void => {
      if (requested || el.clientHeight <= 0) return
      if (loadedItemCount === 0 || el.scrollTop + el.clientHeight >= el.scrollHeight - 300) {
        requested = true
        onLoadMore()
      }
    }

    maybeLoadMore()
    el.addEventListener('scroll', maybeLoadMore, { passive: true })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(maybeLoadMore)
      observer.observe(el)
      if (containerRef.current) observer.observe(containerRef.current)
    }
    return () => {
      el.removeEventListener('scroll', maybeLoadMore)
      observer?.disconnect()
    }
  }, [isVirtualized, hasMore, isLoadingMore, onLoadMore, resolveScrollElement, loadedItemCount])

  // Quick-File handlers (ref-backed so they stay stable across keystrokes)
  const filteredFoldersRef = useRef(filteredFolders)
  const highlightedIndexRef = useRef(highlightedIndex)
  useEffect(() => {
    filteredFoldersRef.current = filteredFolders
    highlightedIndexRef.current = highlightedIndex
  })

  const handleQuickFileQueryChange = useCallback((query: string): void => {
    setQuickFileQuery(query)
    setHighlightedIndex(0)
  }, [])

  const handleQuickFileSubmit = useCallback((): void => {
    const activeId = quickFileItemIdRef.current
    const folder = filteredFoldersRef.current[highlightedIndexRef.current]
    if (!activeId || !folder) return

    onQuickFileRef.current(activeId, folder.id)

    const currentItems = visibleItemsRef.current
    const currentIndex = itemIndexByIdRef.current.get(activeId) ?? -1
    const nextItem = currentItems[currentIndex + 1] || currentItems[currentIndex - 1]
    if (nextItem) {
      setFocusedItemIdRef.current(nextItem.id)
    }

    setQuickFileItemId(null)
    setQuickFileQuery('')
  }, [])

  const handleQuickFileCancel = useCallback((): void => {
    setQuickFileItemId(null)
    setQuickFileQuery('')
  }, [])

  const handleQuickFileArrowDown = useCallback((): void => {
    const len = filteredFoldersRef.current.length
    if (len > 0) {
      setHighlightedIndex((prev) => (prev < len - 1 ? prev + 1 : prev))
    }
  }, [])

  const handleQuickFileArrowUp = useCallback((): void => {
    const len = filteredFoldersRef.current.length
    if (len > 0) {
      setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : prev))
    }
  }, [])

  const handleItemFocus = useCallback((id: string): void => {
    setFocusedItemIdRef.current(id)
    if (quickFileItemIdRef.current && quickFileItemIdRef.current !== id) {
      setQuickFileItemId(null)
      setQuickFileQuery('')
    }
  }, [])

  const handleStartRename = useCallback((id: string): void => {
    setRenamingItemId(id)
  }, [])

  const handleCancelRename = useCallback((): void => {
    setRenamingItemId(null)
  }, [])

  const handleSnoozeOpenChange = useCallback((id: string, open: boolean): void => {
    setActiveSnoozeItemId((prev) => {
      if (open) return id
      return prev === id ? null : prev
    })
  }, [])

  const handleListContextMenu = useCallback(
    (e: React.MouseEvent): void => {
      const target = e.target
      const itemId =
        target instanceof Element
          ? target.closest('[data-item-id]')?.getAttribute('data-item-id')
          : null
      if (!itemId) {
        e.preventDefault()
        return
      }
      const item = itemById.get(itemId)
      if (!item || !canRenameInboxItem(item)) {
        e.preventDefault()
        return
      }
      setContextMenuItemId(itemId)
    },
    [itemById]
  )

  const contextMenuTarget = contextMenuItemId ? itemById.get(contextMenuItemId) : undefined
  const canRenameContextTarget = Boolean(contextMenuTarget && canRenameInboxItem(contextMenuTarget))

  const handleContextRename = useCallback((): void => {
    if (!contextMenuItemId) return
    const target = itemById.get(contextMenuItemId)
    if (target && canRenameInboxItem(target)) {
      setRenamingItemId(contextMenuItemId)
    }
  }, [contextMenuItemId, itemById])

  const openContextMenuItemId = isContextMenuOpen ? contextMenuItemId : null
  const activeRenamingItemId =
    renamingItemId !== null && itemIndexById.has(renamingItemId) ? renamingItemId : null

  const listBody = isVirtualized ? (
    <VirtualizedInboxList
      containerRef={containerRef}
      getScrollElement={resolveScrollElement}
      virtualRows={virtualRows}
      visibleItemCount={visibleItems.length}
      density={density}
      prefersReducedMotion={prefersReducedMotion}
      selectedItemIds={selectedItemIds}
      focusedItemId={focusedItemId}
      exitingItemIds={exitingItemIds}
      isInBulkMode={isInBulkMode}
      quickFileItemId={quickFileItemId}
      quickFileQuery={quickFileQuery}
      highlightedIndex={highlightedIndex}
      vaultFolders={vaultFolders}
      renamingItemId={activeRenamingItemId}
      activeSnoozeItemId={activeSnoozeItemId}
      openContextMenuItemId={openContextMenuItemId}
      ariaLabel={t('list.ariaLabel')}
      hasMore={hasMore}
      isLoadingMore={isLoadingMore}
      onLoadMore={onLoadMore}
      onTogglePeriod={togglePeriod}
      onSelect={handleSelectionToggle}
      onFocus={handleItemFocus}
      onPreview={handlePreviewStable}
      onArchive={handleArchiveStable}
      onSnooze={rowOnSnooze}
      onQuickFileQueryChange={handleQuickFileQueryChange}
      onQuickFileSubmit={handleQuickFileSubmit}
      onQuickFileCancel={handleQuickFileCancel}
      onQuickFileArrowDown={handleQuickFileArrowDown}
      onQuickFileArrowUp={handleQuickFileArrowUp}
      onQuickFileFolderSelect={handleQuickFileFolderSelect}
      onRetryTranscription={handleRetryTranscription}
      onRename={handleRename}
      onStartRename={handleStartRename}
      onCancelRename={handleCancelRename}
      onSnoozeOpenChange={handleSnoozeOpenChange}
      scrollToRowRef={scrollToRowRef}
    />
  ) : (
    <>
      <ul
        ref={containerRef}
        className={densityConfig.sectionSpacing}
        aria-label={t('list.ariaLabel')}
      >
        {groupedItems.map((group) => {
          const sectionTitle =
            group.period === 'TODAY'
              ? t('list.section.today')
              : group.period === 'YESTERDAY'
                ? t('list.section.yesterday')
                : t('list.section.older')
          const isCollapsed = collapsedPeriods.has(group.period)

          return (
            <InboxListSection
              key={group.period}
              title={sectionTitle}
              count={group.items.length}
              collapsible
              collapsed={isCollapsed}
              onToggleCollapse={() => togglePeriod(group.period)}
              selectedIds={selectedItemIds}
              focusedId={focusedItemId}
              density={density}
              onSelect={handleSelectionToggle}
              onFocus={handleItemFocus}
            >
              {group.items.map((item) => {
                const isQuickFileActive = quickFileItemId === item.id
                const visibleIndex = itemIndexById.get(item.id)
                return (
                  <InboxListItem
                    key={item.id}
                    item={item}
                    period={group.period}
                    isSelected={selectedItemIds.has(item.id)}
                    isFocused={focusedItemId === item.id}
                    isInBulkMode={isInBulkMode}
                    density={density}
                    prefersReducedMotion={prefersReducedMotion}
                    onSelect={handleSelectionToggle}
                    onFocus={handleItemFocus}
                    useHoistedContextMenu
                    isContextMenuOpen={openContextMenuItemId === item.id}
                    isRenaming={activeRenamingItemId === item.id}
                    onStartRename={handleStartRename}
                    onCancelRename={handleCancelRename}
                    onSnoozeOpenChange={handleSnoozeOpenChange}
                    ariaSetSize={visibleIndex !== undefined ? visibleItems.length : undefined}
                    ariaPosInSet={visibleIndex !== undefined ? visibleIndex + 1 : undefined}
                    isExiting={exitingItemIds.has(item.id)}
                    isQuickFileActive={isQuickFileActive}
                    quickFileQuery={isQuickFileActive ? quickFileQuery : ''}
                    quickFileHighlightedIndex={isQuickFileActive ? highlightedIndex : 0}
                    folders={isQuickFileActive ? vaultFolders : EMPTY_FOLDERS}
                    onPreview={handlePreviewStable}
                    onArchive={handleArchiveStable}
                    onSnooze={rowOnSnooze}
                    onQuickFileQueryChange={handleQuickFileQueryChange}
                    onQuickFileSubmit={handleQuickFileSubmit}
                    onQuickFileCancel={handleQuickFileCancel}
                    onQuickFileArrowDown={handleQuickFileArrowDown}
                    onQuickFileArrowUp={handleQuickFileArrowUp}
                    onQuickFileFolderSelect={handleQuickFileFolderSelect}
                    onRetryTranscription={handleRetryTranscription}
                    onRename={handleRename}
                  />
                )
              })}
            </InboxListSection>
          )
        })}
      </ul>

      {hasMore && isLoadingMore && (
        <div className="py-4 flex justify-center">
          <Loader2 className="size-5 text-muted-foreground/40 animate-spin" />
        </div>
      )}
    </>
  )

  return (
    <ContextMenu onOpenChange={setIsContextMenuOpen}>
      <ContextMenuTrigger asChild onContextMenu={handleListContextMenu}>
        <div>{listBody}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={!canRenameContextTarget} onSelect={handleContextRename}>
          <Pencil className="me-2 h-4 w-4" />
          {t('list.rename')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export { ListView, type ListViewProps }
