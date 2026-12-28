/**
 * VirtualizedNotesTree Component
 *
 * A virtualized version of the notes tree for performance with 100+ notes.
 * Uses @tanstack/react-virtual for efficient rendering of only visible items.
 * Supports drag-drop reordering, multi-selection, bulk operations, and a
 * single hoisted tree-level context menu.
 *
 * @module components/virtualized-notes-tree
 */

import {
  useRef,
  useCallback,
  useMemo,
  useState,
  useEffect,
  useLayoutEffect,
  useImperativeHandle
} from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { cn } from '@/lib/utils'
import type { NoteListItem } from '@/hooks/use-notes-query'
import {
  flattenTree,
  SIDEBAR_SECTION_HEADER_HEIGHT,
  TREE_ROW_HEIGHT,
  withPinnedIndex
} from '@/lib/virtualized-tree-utils'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  collectFolderSubtreeIds,
  collectPairedNotes,
  treeRowIdForNote,
  setFoldersExpanded
} from '@/components/notes-tree-utils'
import type { NoteMenuActions } from '@/components/notes-tree-note-menu'
import { noteTabData, folderTabData } from '@/lib/sidebar-tab-data'
import { useOpenPage, type OpenTargetTab } from '@/hooks/use-open-target'
import { useTabActions } from '@/contexts/tabs'
import type { DropPosition } from '@/lib/tree-drop-position'
import { isTreeNavKey, resolveTreeNavIntent, type TreeNavRow } from '@/lib/tree-keyboard-nav'
import { useT } from '@memry/i18n/renderer'
import { isF2RenameEvent } from '@/lib/inline-rename-focus'
import {
  FolderRow,
  NoteRow,
  VirtualizedNotesTreeMenuBody
} from '@/components/virtualized-notes-tree-rows'
import {
  collectMissingAncestors,
  findRowElementById,
  isEditableElement,
  useExternalScrollMargin,
  useVirtualizedNotesTreeDnd,
  useVirtualizedNotesTreeMenu,
  type MoveOperation,
  type VirtualizedNotesTreeProps,
  type VirtualizedTreeActions
} from '@/components/use-virtualized-notes-tree-interactions'

// ============================================================================
// Types
// ============================================================================

export type { DropPosition, MoveOperation, VirtualizedTreeActions }

type PendingReveal = {
  id: string
  requiredAncestors: string[]
}

function isFolder(itemId: string): boolean {
  return itemId.startsWith('folder-')
}

function areAncestorsExpanded(expanded: Set<string>, ancestors: string[]): boolean {
  for (let i = 0; i < ancestors.length; i++) {
    if (!expanded.has(ancestors[i])) return false
  }
  return true
}

// ============================================================================
// Main Component
// ============================================================================

export function VirtualizedNotesTree({
  actionsRef,
  tree,
  selectedIds,
  onSelectionChange,
  onMove,
  onBulkDelete,
  selectionActions,
  onRenameNote,
  onApplyTemplateToNote,
  onSaveNoteAsTemplate,
  onNewNoteFromNote,
  onDeleteNote,
  onOpenExternal,
  onRevealInFinder,
  onDeleteFolder,
  onRevealFolderInFinder,
  onCreateNote,
  onCreateFolder,
  onRenameFolder,
  renamingFolderPath = null,
  folderRenameValue,
  onFolderRenameValueChange,
  onFolderRenameSubmit,
  onFolderRenameCancel,
  isFolderRenaming,
  renamingNoteId = null,
  renameValue,
  onRenameValueChange,
  onRenameSubmit,
  onRenameCancel,
  isRenaming,
  onSetFolderTemplate,
  onClearFolderTemplate,
  folderTemplateNames,
  onFolderMenuOpen,
  onSetFolderIcon,
  onSetFolderIconColor,
  onSetNoteIcon,
  onSetNoteIconColor,
  noteMap,
  isDragDisabled = false,
  fileDropFolder = null,
  className,
  scrollContainerRef,
  expandedIds,
  onExpandedIdsChange: setExpandedIds
}: VirtualizedNotesTreeProps) {
  const { t } = useT('notes')
  // Same preference the non-virtualized tree honours through useNoteTreeActions'
  // openPage — this tree opens tabs itself, so it has to read it too (#1644).
  const { openPage } = useOpenPage()
  // Read only the stable action handle so rows never subscribe to tab-state updates.
  const { openTab } = useTabActions()
  const parentRef = useRef<HTMLDivElement>(null)
  const scrollMargin = useExternalScrollMargin(scrollContainerRef, parentRef)
  const usesExternalScroll = !!scrollContainerRef

  // Icon picker state
  const [iconPickerFolderPath, setIconPickerFolderPath] = useState<string | null>(null)
  const [iconPickerNoteId, setIconPickerNoteId] = useState<string | null>(null)

  // Anchor for shift-click range selection
  const [anchorId, setAnchorId] = useState<string | null>(null)

  // Flatten tree based on expanded state and index once for O(1) lookups.
  const flatItems = useMemo(() => flattenTree(tree, expandedIds), [tree, expandedIds])
  const flatIndexById = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < flatItems.length; i++) {
      map.set(flatItems[i].id, i)
    }
    return map
  }, [flatItems])

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const pairedNotes = useMemo(() => collectPairedNotes(tree), [tree])

  // Latest-value ref so memoized row callbacks stay referentially stable across
  // selection, scroll, and parent re-renders.
  const latestRef = useRef({
    selectedIds,
    selectedIdSet,
    flatItems,
    flatIndexById,
    anchorId,
    expandedIds,
    onSelectionChange,
    onSetFolderIcon,
    onSetFolderIconColor,
    onSetNoteIcon,
    onSetNoteIconColor
  })
  useLayoutEffect(() => {
    latestRef.current = {
      selectedIds,
      selectedIdSet,
      flatItems,
      flatIndexById,
      anchorId,
      expandedIds,
      onSelectionChange,
      onSetFolderIcon,
      onSetFolderIconColor,
      onSetNoteIcon,
      onSetNoteIconColor
    }
  })

  // Keep the row whose icon picker is open mounted wherever the scroll goes (#1986).
  const pinnedRowIndex = useMemo(() => {
    const pinnedId = iconPickerFolderPath ? `folder-${iconPickerFolderPath}` : iconPickerNoteId
    if (!pinnedId) return -1
    return flatIndexById.get(pinnedId) ?? -1
  }, [flatIndexById, iconPickerFolderPath, iconPickerNoteId])

  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      return withPinnedIndex(defaultRangeExtractor(range), pinnedRowIndex)
    },
    [pinnedRowIndex]
  )

  const virtualizer = useVirtualizer({
    count: flatItems.length,
    getScrollElement: () => scrollContainerRef?.current ?? parentRef.current,
    estimateSize: () => TREE_ROW_HEIGHT,
    overscan: 10,
    scrollMargin: usesExternalScroll ? scrollMargin : 0,
    scrollPaddingStart: usesExternalScroll ? SIDEBAR_SECTION_HEADER_HEIGHT : 0,
    rangeExtractor
  })

  // Pending scroll target when `revealRow` has to expand collapsed ancestors first.
  const pendingRevealRef = useRef<PendingReveal | null>(null)
  const revealRafRef = useRef<number | null>(null)
  const virtualizerRef = useRef(virtualizer)
  useLayoutEffect(() => {
    virtualizerRef.current = virtualizer
  })

  const scheduleScrollToIndex = useCallback((index: number) => {
    if (revealRafRef.current !== null) {
      cancelAnimationFrame(revealRafRef.current)
    }
    revealRafRef.current = requestAnimationFrame(() => {
      revealRafRef.current = null
      virtualizerRef.current.scrollToIndex(index, { align: 'center' })
    })
  }, [])

  useEffect(() => {
    return () => {
      if (revealRafRef.current !== null) {
        cancelAnimationFrame(revealRafRef.current)
        revealRafRef.current = null
      }
    }
  }, [])

  // Consume pending reveal once React has re-flattened with the expanded ancestors.
  /* oxlint-disable react-you-might-not-need-an-effect/no-pass-live-state-to-parent, react-you-might-not-need-an-effect/no-pass-ref-to-parent, react-you-might-not-need-an-effect/no-pass-data-to-parent -- genuine external sync: imperatively scrolls the virtualizer once expanded ancestors have flattened into flatIndexById */
  useEffect(() => {
    const pending = pendingRevealRef.current
    if (!pending || !areAncestorsExpanded(expandedIds, pending.requiredAncestors)) return
    const targetId = pending.id
    pendingRevealRef.current = null
    const index = flatIndexById.get(targetId)
    if (index !== undefined) {
      scheduleScrollToIndex(index)
    }
  }, [expandedIds, flatIndexById, scheduleScrollToIndex])
  /* oxlint-enable react-you-might-not-need-an-effect/no-pass-live-state-to-parent, react-you-might-not-need-an-effect/no-pass-ref-to-parent, react-you-might-not-need-an-effect/no-pass-data-to-parent */

  /**
   * Open every folder above `path` and scroll that row into view without
   * synchronously double-flattening the tree.
   */
  const revealRow = useCallback(
    (itemId: string, path: string) => {
      const missing = collectMissingAncestors(latestRef.current.expandedIds, path)
      if (missing.length === 0) {
        pendingRevealRef.current = null
        const index = latestRef.current.flatIndexById.get(itemId)
        if (index !== undefined) {
          scheduleScrollToIndex(index)
        }
        return
      }

      pendingRevealRef.current = { id: itemId, requiredAncestors: missing }
      setExpandedIds((prev) => setFoldersExpanded(prev, missing, true))
    },
    [setExpandedIds, scheduleScrollToIndex]
  )

  // Scroll newly entered inline-rename rows into view so the input mounts.
  const revealedRenameIdRef = useRef<string | null>(null)

  useEffect(() => {
    const renamingId = renamingFolderPath ? `folder-${renamingFolderPath}` : renamingNoteId
    if (!renamingId) {
      revealedRenameIdRef.current = null
      return
    }
    if (revealedRenameIdRef.current === renamingId) return

    const path = renamingFolderPath ?? (renamingNoteId ? noteMap.get(renamingNoteId)?.path : null)
    if (!path) return

    revealedRenameIdRef.current = renamingId
    /* oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-live-state-to-parent, react-you-might-not-need-an-effect/no-pass-ref-to-parent, react-you-might-not-need-an-effect/no-derived-state -- genuine external sync: scrolling the virtualizer is an imperative side effect on a DOM scroll container, not state derivable during render, and rename mode is entered from the parent's action hook rather than from an event this component sees */
    revealRow(renamingId, path)
  }, [renamingFolderPath, renamingNoteId, noteMap, revealRow])

  useImperativeHandle(
    actionsRef,
    () => ({
      revealNote: (noteId: string) => {
        const note = noteMap.get(noteId)
        if (!note) return
        revealRow(treeRowIdForNote(pairedNotes, noteId), note.path)
      }
    }),
    [noteMap, pairedNotes, revealRow]
  )

  const handleToggleExpand = useCallback(
    (folderId: string) => {
      setExpandedIds((prev) => {
        const next = new Set(prev)
        if (next.has(folderId)) {
          next.delete(folderId)
        } else {
          next.add(folderId)
        }
        return next
      })
    },
    [setExpandedIds]
  )

  const handleSetSubtreeExpanded = useCallback(
    (folderPath: string, expanded: boolean) => {
      const ids = collectFolderSubtreeIds(tree, folderPath)
      setExpandedIds((prev) => setFoldersExpanded(prev, ids, expanded))
    },
    [tree, setExpandedIds]
  )

  // Stable selection handler using O(1) Set and index map lookups.
  const handleSelect = useCallback(
    (itemId: string, event: React.MouseEvent) => {
      const {
        selectedIds: currentSelectedIds,
        selectedIdSet: currentSelectedSet,
        flatItems: currentFlatItems,
        flatIndexById: currentIndexById,
        anchorId: currentAnchorId,
        onSelectionChange: emitSelection
      } = latestRef.current

      if (event.metaKey || event.ctrlKey) {
        const newSelection = currentSelectedSet.has(itemId)
          ? currentSelectedIds.filter((id) => id !== itemId)
          : [...currentSelectedIds, itemId]
        emitSelection(newSelection)
        setAnchorId(itemId)
      } else if (event.shiftKey && currentAnchorId) {
        const anchorIndex = currentIndexById.get(currentAnchorId)
        const currentIndex = currentIndexById.get(itemId)

        if (anchorIndex !== undefined && currentIndex !== undefined) {
          const start = Math.min(anchorIndex, currentIndex)
          const end = Math.max(anchorIndex, currentIndex)
          const rangeIds: string[] = []
          for (let i = start; i <= end; i++) {
            rangeIds.push(currentFlatItems[i].id)
          }
          emitSelection(rangeIds)
        } else {
          emitSelection([itemId])
          setAnchorId(itemId)
        }
      } else {
        emitSelection([itemId])
        setAnchorId(itemId)

        if (!isFolder(itemId)) {
          const note = noteMap.get(itemId)
          if (note) {
            openPage(noteTabData(note))
          }
        }
      }
    },
    [noteMap, openPage]
  )

  const handleNoteDoubleClick = useCallback(
    (note: NoteListItem) => {
      openPage(noteTabData(note))
    },
    [openPage]
  )

  const handleOpenFolderView = useCallback(
    (folderPath: string, icon?: string | null, iconColor?: string | null) => {
      openPage(folderTabData(folderPath, icon, iconColor))
    },
    [openPage]
  )

  const handleOpenInBackgroundTab = useCallback(
    (tab: OpenTargetTab) => {
      openTab(tab, { forceNew: true, background: true })
    },
    [openTab]
  )

  // Stable icon callbacks so inline parent closures never bust React.memo on rows.
  const handleSetFolderIcon = useCallback((folderPath: string, icon: string | null) => {
    latestRef.current.onSetFolderIcon?.(folderPath, icon)
  }, [])

  const handleSetFolderIconColor = useCallback((folderPath: string, iconColor: string | null) => {
    latestRef.current.onSetFolderIconColor?.(folderPath, iconColor)
  }, [])

  const handleSetNoteIcon = useCallback((noteId: string, icon: string | null) => {
    latestRef.current.onSetNoteIcon?.(noteId, icon)
  }, [])

  const handleSetNoteIconColor = useCallback((noteId: string, iconColor: string | null) => {
    latestRef.current.onSetNoteIconColor?.(noteId, iconColor)
  }, [])

  const dnd = useVirtualizedNotesTreeDnd({
    isDragDisabled,
    noteMap,
    pairedNotes,
    onMove
  })

  const menu = useVirtualizedNotesTreeMenu({
    parentRef,
    flatItems,
    flatIndexById,
    selectedIds,
    onFolderMenuOpen
  })

  const navRows = useMemo<TreeNavRow[]>(
    () =>
      flatItems.map((item) => ({
        id: item.id,
        level: item.level,
        isExpandable: item.type === 'folder',
        isExpanded: item.type === 'folder' && item.isExpanded
      })),
    [flatItems]
  )

  const focusRow = useCallback(
    (nodeId: string, index: number) => {
      const find = (): HTMLElement | null => findRowElementById(parentRef.current, nodeId)
      const mounted = find()
      if (mounted) {
        mounted.focus()
        return
      }
      virtualizer.scrollToIndex(index, { align: 'auto' })
      requestAnimationFrame(() => find()?.focus())
    },
    [virtualizer]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isEditableElement(e.target)) return

      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        menu.openKeyboardContextMenu(e)
        return
      }

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- event target is an element inside the tree
      const target = e.target as HTMLElement | null

      if (isF2RenameEvent(e)) {
        if (
          renamingNoteId ||
          renamingFolderPath ||
          iconPickerNoteId ||
          iconPickerFolderPath ||
          selectedIds.length > 1
        ) {
          return
        }
        const fromRow = target?.closest?.('[data-tree-node-id]')?.getAttribute('data-tree-node-id')
        const nodeId = fromRow ?? (selectedIds.length === 1 ? selectedIds[0] : null)
        if (nodeId?.startsWith('folder-')) {
          e.preventDefault()
          onRenameFolder?.(nodeId.slice('folder-'.length))
        } else if (nodeId) {
          const note = noteMap.get(nodeId)
          if (note) {
            e.preventDefault()
            onRenameNote?.(note)
          }
        }
        return
      }

      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedIds.length > 0 &&
        !renamingNoteId &&
        !renamingFolderPath
      ) {
        e.preventDefault()
        onBulkDelete?.()
        return
      }

      if (!isTreeNavKey(e.key) || e.metaKey || e.ctrlKey || e.altKey) return

      const fromRow = target?.closest?.('[data-tree-node-id]')?.getAttribute('data-tree-node-id')
      const currentId = fromRow ?? selectedIds[selectedIds.length - 1] ?? null

      const intent = resolveTreeNavIntent(
        navRows,
        currentId,
        e.key,
        getComputedStyle(e.currentTarget).direction === 'rtl' ? 'rtl' : 'ltr'
      )
      if (!intent) return

      e.preventDefault()

      if (intent.type === 'expand' || intent.type === 'collapse') {
        handleToggleExpand(intent.id)
        return
      }

      onSelectionChange([intent.id])
      setAnchorId(intent.id)
      focusRow(intent.id, intent.index)
    },
    [
      menu,
      selectedIds,
      onBulkDelete,
      navRows,
      handleToggleExpand,
      onSelectionChange,
      focusRow,
      renamingNoteId,
      renamingFolderPath,
      iconPickerNoteId,
      iconPickerFolderPath,
      noteMap,
      onRenameFolder,
      onRenameNote
    ]
  )

  const noteMenuActions = useMemo<NoteMenuActions>(
    () => ({
      onApplyTemplate: (note) => onApplyTemplateToNote?.(note),
      onSaveAsTemplate: (note) => onSaveNoteAsTemplate?.(note),
      onNewNoteFromNote: (note) => onNewNoteFromNote?.(note),
      onRemoveIcon: (note) => handleSetNoteIcon(note.id, null),
      onOpenExternal: (note) => onOpenExternal?.(note),
      onRevealInFinder: (note) => onRevealInFinder?.(note)
    }),
    [
      onApplyTemplateToNote,
      onSaveNoteAsTemplate,
      onNewNoteFromNote,
      handleSetNoteIcon,
      onOpenExternal,
      onRevealInFinder
    ]
  )

  const { suppressNextCloseFocusRestore } = menu
  const handleMenuRenameFolder = useCallback(
    (folderPath: string) => {
      suppressNextCloseFocusRestore()
      onRenameFolder?.(folderPath)
    },
    [suppressNextCloseFocusRestore, onRenameFolder]
  )
  const handleMenuRenameNote = useCallback(
    (note: NoteListItem) => {
      suppressNextCloseFocusRestore()
      onRenameNote?.(note)
    },
    [suppressNextCloseFocusRestore, onRenameNote]
  )
  const handleMenuOpenFolderIconPicker = useCallback(
    (folderPath: string) => {
      suppressNextCloseFocusRestore()
      setIconPickerFolderPath(folderPath)
    },
    [suppressNextCloseFocusRestore]
  )
  const handleMenuOpenNoteIconPicker = useCallback(
    (note: NoteListItem) => {
      suppressNextCloseFocusRestore()
      setIconPickerNoteId(note.id)
    },
    [suppressNextCloseFocusRestore]
  )
  const handleMenuRemoveFolderIcon = useCallback(
    (folderPath: string) => handleSetFolderIcon(folderPath, null),
    [handleSetFolderIcon]
  )

  const virtualItems = virtualizer.getVirtualItems()
  const draggable = !isDragDisabled
  const selectedCount = selectedIds.length
  const lastSelectedId = selectedCount > 0 ? selectedIds[selectedCount - 1] : null
  const hasFolderColorHandler = Boolean(onSetFolderIconColor)
  const hasNoteColorHandler = Boolean(onSetNoteIconColor)
  const renameAriaLabel = t('tree.actions.rename')
  const openFolderViewAriaLabel = t('tree.aria.openFolderView')
  const setIconAriaLabel = t('tree.actions.setIcon')
  const showMenuBulkActions =
    menu.activeContextItem !== null &&
    selectedCount > 1 &&
    selectedIdSet.has(menu.activeContextItem.id)

  return (
    <ContextMenu onOpenChange={menu.handleMenuOpenChange}>
      <ContextMenuTrigger asChild onContextMenu={menu.handleTriggerContextMenu}>
        <div
          ref={parentRef}
          role="tree"
          aria-label={t('tree.aria.tree')}
          tabIndex={0}
          className={cn(
            'focus:outline-none',
            usesExternalScroll ? 'overflow-visible' : 'h-full overflow-auto',
            className
          )}
          onKeyDown={handleKeyDown}
          onContextMenuCapture={menu.handleTreeContextMenuCapture}
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative'
            }}
          >
            {virtualItems.map((virtualRow) => {
              const item = flatItems[virtualRow.index]
              const isSelected = selectedIdSet.has(item.id)
              const selectionBadgeCount =
                isSelected && selectedCount > 1 && item.id === lastSelectedId ? selectedCount : 0
              const isDragging = dnd.dragState.draggedId === item.id
              const isDropTarget = dnd.dragState.dropTargetId === item.id

              return (
                <div
                  key={item.id}
                  data-tree-node-id={item.id}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start - (usesExternalScroll ? scrollMargin : 0)}px)`
                  }}
                >
                  {item.type === 'folder' ? (
                    <FolderRow
                      item={item}
                      isSelected={isSelected}
                      selectionBadgeCount={selectionBadgeCount}
                      isDragging={isDragging}
                      isDropTarget={isDropTarget}
                      isFileDropTarget={fileDropFolder === item.folder.path}
                      dropPosition={isDropTarget ? dnd.dragState.dropPosition : null}
                      draggable={draggable}
                      isBeingRenamed={renamingFolderPath === item.folder.path}
                      folderRenameValue={
                        renamingFolderPath === item.folder.path ? folderRenameValue : undefined
                      }
                      onFolderRenameValueChange={
                        renamingFolderPath === item.folder.path
                          ? onFolderRenameValueChange
                          : undefined
                      }
                      onFolderRenameSubmit={
                        renamingFolderPath === item.folder.path ? onFolderRenameSubmit : undefined
                      }
                      onFolderRenameCancel={
                        renamingFolderPath === item.folder.path ? onFolderRenameCancel : undefined
                      }
                      isFolderRenaming={
                        renamingFolderPath === item.folder.path ? isFolderRenaming : false
                      }
                      isIconPickerOpen={iconPickerFolderPath === item.folder.path}
                      hasFolderColorHandler={hasFolderColorHandler}
                      hasNoteColorHandler={hasNoteColorHandler}
                      renameAriaLabel={renameAriaLabel}
                      openFolderViewAriaLabel={openFolderViewAriaLabel}
                      onToggleExpand={handleToggleExpand}
                      onSetSubtreeExpanded={handleSetSubtreeExpanded}
                      onSelect={handleSelect}
                      onOpenFolderView={handleOpenFolderView}
                      onOpenNote={handleNoteDoubleClick}
                      onOpenInBackgroundTab={handleOpenInBackgroundTab}
                      onSetFolderIcon={handleSetFolderIcon}
                      onSetFolderIconColor={handleSetFolderIconColor}
                      onSetNoteIcon={handleSetNoteIcon}
                      onSetNoteIconColor={handleSetNoteIconColor}
                      onIconPickerOpenChange={setIconPickerFolderPath}
                      onDragStart={dnd.handleDragStart}
                      onDragEnd={dnd.handleDragEnd}
                      onDragOver={dnd.handleDragOver}
                      onDragLeave={dnd.handleDragLeave}
                      onDrop={dnd.handleDrop}
                    />
                  ) : (
                    <NoteRow
                      item={item}
                      isSelected={isSelected}
                      selectionBadgeCount={selectionBadgeCount}
                      isDragging={isDragging}
                      isDropTarget={isDropTarget}
                      dropPosition={isDropTarget ? dnd.dragState.dropPosition : null}
                      draggable={draggable}
                      isBeingRenamed={renamingNoteId === item.note.id}
                      renameValue={renamingNoteId === item.note.id ? renameValue : undefined}
                      onRenameValueChange={
                        renamingNoteId === item.note.id ? onRenameValueChange : undefined
                      }
                      onRenameSubmit={renamingNoteId === item.note.id ? onRenameSubmit : undefined}
                      onRenameCancel={renamingNoteId === item.note.id ? onRenameCancel : undefined}
                      isRenaming={renamingNoteId === item.note.id ? isRenaming : false}
                      isIconPickerOpen={iconPickerNoteId === item.note.id}
                      hasNoteColorHandler={hasNoteColorHandler}
                      renameAriaLabel={renameAriaLabel}
                      setIconAriaLabel={setIconAriaLabel}
                      onSelect={handleSelect}
                      onDoubleClick={handleNoteDoubleClick}
                      onOpenInBackgroundTab={handleOpenInBackgroundTab}
                      onSetNoteIcon={handleSetNoteIcon}
                      onSetNoteIconColor={handleSetNoteIconColor}
                      onIconPickerOpenChange={setIconPickerNoteId}
                      onDragStart={dnd.handleDragStart}
                      onDragEnd={dnd.handleDragEnd}
                      onDragOver={dnd.handleDragOver}
                      onDragLeave={dnd.handleDragLeave}
                      onDrop={dnd.handleDrop}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </ContextMenuTrigger>

      {menu.canRenderMenuContent && menu.activeContextItem && (
        <ContextMenuContent onCloseAutoFocus={menu.handleMenuCloseAutoFocus}>
          <VirtualizedNotesTreeMenuBody
            item={menu.activeContextItem}
            showBulkActions={showMenuBulkActions}
            selectedCount={selectedCount}
            selectionActions={selectionActions}
            folderTemplateName={
              menu.activeContextItem.type === 'folder'
                ? folderTemplateNames?.get(menu.activeContextItem.folder.path)
                : undefined
            }
            noteMenuActions={noteMenuActions}
            onCreateNote={onCreateNote}
            onCreateFolder={onCreateFolder}
            onSetSubtreeExpanded={handleSetSubtreeExpanded}
            onSetFolderTemplate={onSetFolderTemplate}
            onClearFolderTemplate={onClearFolderTemplate}
            onOpenFolderIconPicker={handleMenuOpenFolderIconPicker}
            onRemoveFolderIcon={handleMenuRemoveFolderIcon}
            onRevealFolderInFinder={onRevealFolderInFinder}
            onRenameFolder={handleMenuRenameFolder}
            onDeleteFolder={onDeleteFolder}
            onRenameNote={handleMenuRenameNote}
            onOpenNoteIconPicker={handleMenuOpenNoteIconPicker}
            onDeleteNote={onDeleteNote}
          />
        </ContextMenuContent>
      )}
    </ContextMenu>
  )
}

export default VirtualizedNotesTree
