/**
 * Interaction hooks (guarded 60fps drag-and-drop and hoisted Radix ContextMenu)
 * for VirtualizedNotesTree.
 *
 * @module components/use-virtualized-notes-tree-interactions
 */

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import { MEMRY_NOTE_DRAG_MIME, setTabDragData } from '@/lib/drag-mime'
import { CANVAS_ITEM_DRAG_MIME, canvasDragPayload } from '@/pages/canvas/canvas-cards'
import type { NoteListItem } from '@/hooks/use-notes-query'
import type { TreeStructure, TreeVirtualItem } from '@/lib/virtualized-tree-utils'
import type { TreeSelectionActions } from '@/components/sidebar/tree-selection-menu-items'
import { noteTabData } from '@/lib/sidebar-tab-data'
import { resolveDropPosition, type DropPosition } from '@/lib/tree-drop-position'

export type MoveOperation = {
  draggedId: string
  targetId: string
  position: DropPosition
}

export interface VirtualizedTreeActions {
  /**
   * Expand every folder on a note's path and scroll the row into view. The
   * plain tree gets this from `RevealHandler` + `scrollIntoView`; here the row
   * may not be mounted at all, so the virtualizer has to do the scrolling.
   */
  revealNote: (noteId: string) => void
}

export interface VirtualizedNotesTreeProps {
  /** The open folders. The caller owns them, so they outlive this tree. */
  expandedIds: Set<string>
  onExpandedIdsChange: Dispatch<SetStateAction<Set<string>>>
  /** Ref to expose the reveal action to the parent */
  actionsRef?: React.RefObject<VirtualizedTreeActions | null>
  /** Tree structure with folders and notes */
  tree: TreeStructure
  /** Currently selected note/folder IDs */
  selectedIds: string[]
  /** Callback when selection changes */
  onSelectionChange: (ids: string[]) => void
  /** Callback when items are moved via drag-drop */
  onMove?: (operation: MoveOperation) => void
  /** Callback for bulk delete */
  onBulkDelete?: () => void
  /** Context-menu actions for a row that is part of a multi-selection */
  selectionActions: TreeSelectionActions
  /** Callback when a note should be renamed */
  onRenameNote?: (note: NoteListItem) => void
  /** Callback when a template should be applied to a note */
  onApplyTemplateToNote?: (note: NoteListItem) => void
  onSaveNoteAsTemplate?: (note: NoteListItem) => void
  onNewNoteFromNote?: (note: NoteListItem) => void
  /** Callback when a note should be deleted */
  onDeleteNote?: (note: NoteListItem) => void
  /** Callback when opening a note externally */
  onOpenExternal?: (note: NoteListItem) => void
  /** Callback when revealing a note in Finder */
  onRevealInFinder?: (note: NoteListItem) => void
  /** Callback when a folder should be deleted */
  onDeleteFolder?: (folderPath: string) => void
  /** Callback when revealing a folder itself in the OS file manager */
  onRevealFolderInFinder?: (folderPath: string) => void
  /** Callback when creating a note in a folder */
  onCreateNote?: (folderPath: string) => void
  /** Callback when creating a subfolder */
  onCreateFolder?: (folderPath: string) => void
  /** Callback when renaming a folder */
  onRenameFolder?: (folderPath: string) => void
  /** Folder path whose row currently shows the inline rename input, if any */
  renamingFolderPath?: string | null
  /** Current text in the folder rename input */
  folderRenameValue?: string
  /** Callback when the folder rename input's text changes */
  onFolderRenameValueChange?: (value: string) => void
  /** Callback when a folder rename is committed */
  onFolderRenameSubmit?: (folderPath: string) => void
  /** Callback when a folder rename is abandoned */
  onFolderRenameCancel?: () => void
  /** Whether a folder rename is in flight */
  isFolderRenaming?: boolean
  /** Note ID whose row currently shows the inline rename input, if any */
  renamingNoteId?: string | null
  /** Current text in the note rename input */
  renameValue?: string
  /** Callback when the note rename input's text changes */
  onRenameValueChange?: (noteId: string, value: string) => void
  /** Callback when a note rename is committed */
  onRenameSubmit?: (noteId: string, originalPath: string) => void
  /** Callback when a note rename is abandoned */
  onRenameCancel?: (noteId: string) => void
  /** Whether a note rename is in flight */
  isRenaming?: boolean
  /** Callback when setting folder template */
  onSetFolderTemplate?: (folderPath: string) => void
  /** Callback when clearing folder template */
  onClearFolderTemplate?: (folderPath: string) => void
  /** Map of folder paths to template names */
  folderTemplateNames?: Map<string, string>
  /** Called when a folder's context menu opens to lazily hydrate its template name. */
  onFolderMenuOpen?: (folderPath: string) => void
  /** Callback when setting folder icon */
  onSetFolderIcon?: (folderPath: string, icon: string | null) => void
  /** Callback when setting folder icon color */
  onSetFolderIconColor?: (folderPath: string, iconColor: string | null) => void
  /** Callback when setting a note's icon (emoji) */
  onSetNoteIcon?: (noteId: string, icon: string | null) => void
  /** Callback when setting a note's icon color */
  onSetNoteIconColor?: (noteId: string, iconColor: string | null) => void
  /** Map of note IDs to notes for quick lookup */
  noteMap: Map<string, NoteListItem>
  /** Whether drag operations are disabled */
  isDragDisabled?: boolean
  /**
   * Vault-relative folder an in-flight external file drag is aimed at, or null
   * when no file is being dragged. Only drives the highlight — the drop itself
   * reads the destination straight off the DOM.
   */
  fileDropFolder?: string | null
  /** Custom class name */
  className?: string
  /** Optional scroll container for virtualized rendering */
  scrollContainerRef?: React.RefObject<HTMLElement>
}

/**
 * Folder node IDs above `notePath` that are not yet in `expanded`.
 * Node ids match `flattenTree` (`folder-<vault-relative path>`).
 */
export function collectMissingAncestors(expanded: Set<string>, notePath: string): string[] {
  const parts = notePath.split('/')
  parts.pop()
  if (parts.length === 0) return []

  const missing: string[] = []
  let currentPath = ''
  for (const part of parts) {
    currentPath = currentPath ? `${currentPath}/${part}` : part
    const folderId = `folder-${currentPath}`
    if (!expanded.has(folderId)) {
      missing.push(folderId)
    }
  }
  return missing
}

export function useExternalScrollMargin(
  scrollContainerRef: React.RefObject<HTMLElement> | undefined,
  parentRef: React.RefObject<HTMLDivElement | null>
): number {
  const [scrollMargin, setScrollMargin] = useState(0)

  useLayoutEffect(() => {
    if (!scrollContainerRef?.current || !parentRef.current) {
      setScrollMargin(0)
      return undefined
    }

    const scrollElement = scrollContainerRef.current
    let rafId: number | null = null

    const updateScrollMargin = () => {
      if (!parentRef.current) return
      const scrollRect = scrollElement.getBoundingClientRect()
      const listRect = parentRef.current.getBoundingClientRect()
      const offset = listRect.top - scrollRect.top + scrollElement.scrollTop
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }
      rafId = requestAnimationFrame(() => {
        setScrollMargin(offset)
        rafId = null
      })
    }

    updateScrollMargin()

    const resizeObserver = new ResizeObserver(updateScrollMargin)
    resizeObserver.observe(scrollElement)
    resizeObserver.observe(parentRef.current)

    return () => {
      resizeObserver.disconnect()
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }
    }
  }, [scrollContainerRef, parentRef])

  return scrollMargin
}

export type DragState = {
  draggedId: string | null
  dropTargetId: string | null
  dropPosition: DropPosition | null
}

export type ContextMenuTarget = {
  id: string
  kind: 'folder' | 'note'
}

function isFolder(itemId: string): boolean {
  return itemId.startsWith('folder-')
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') !== null
}

export function findTreeRowTarget(
  target: EventTarget | null
): (ContextMenuTarget & { element: HTMLElement }) | null {
  if (!(target instanceof Element)) return null
  const el = target.closest('[data-row-id][data-row-kind]')
  if (!(el instanceof HTMLElement)) return null
  const id = el.getAttribute('data-row-id')
  const kind = el.getAttribute('data-row-kind')
  if (!id || (kind !== 'folder' && kind !== 'note')) return null
  return { id, kind, element: el }
}

export function findRowElementById(
  container: HTMLElement | null,
  rowId: string
): HTMLElement | null {
  if (!container) return null
  for (const el of container.querySelectorAll('[data-row-id]')) {
    if (el.getAttribute('data-row-id') === rowId && el instanceof HTMLElement) {
      return el
    }
  }
  return null
}

// ============================================================================
// Guarded 60fps Drag-and-Drop Hook
// ============================================================================

interface UseVirtualizedNotesTreeDndParams {
  isDragDisabled: boolean
  noteMap: Map<string, NoteListItem>
  pairedNotes: Map<string, NoteListItem>
  onMove?: (operation: MoveOperation) => void
}

export function useVirtualizedNotesTreeDnd({
  isDragDisabled,
  noteMap,
  pairedNotes,
  onMove
}: UseVirtualizedNotesTreeDndParams) {
  const [dragState, setDragStateInternal] = useState<DragState>({
    draggedId: null,
    dropTargetId: null,
    dropPosition: null
  })
  // The `drop` event is dispatched straight after the last `dragover`, and on
  // Windows the native drag runs in a nested OS message loop — React has no
  // guarantee of having committed that `dragover`'s state by then (#2206).
  // The ref is written synchronously, and identical dragover updates short-circuit
  // so hovering the same row/band at 60fps produces zero React re-renders.
  const dragStateRef = useRef<DragState>(dragState)
  const onMoveRef = useRef(onMove)
  useLayoutEffect(() => {
    onMoveRef.current = onMove
  })

  const setDragState = useCallback((next: Partial<DragState>) => {
    const prev = dragStateRef.current
    const draggedId = next.draggedId !== undefined ? next.draggedId : prev.draggedId
    const dropTargetId = next.dropTargetId !== undefined ? next.dropTargetId : prev.dropTargetId
    const dropPosition = next.dropPosition !== undefined ? next.dropPosition : prev.dropPosition
    if (
      prev.draggedId === draggedId &&
      prev.dropTargetId === dropTargetId &&
      prev.dropPosition === dropPosition
    ) {
      return
    }
    const merged: DragState = { draggedId, dropTargetId, dropPosition }
    dragStateRef.current = merged
    setDragStateInternal(merged)
  }, [])

  const handleDragStart = useCallback(
    (e: React.DragEvent, itemId: string) => {
      if (isDragDisabled) return

      e.dataTransfer.effectAllowed = 'copyMove'
      e.dataTransfer.setData('text/plain', itemId)
      const noteId = isFolder(itemId) ? pairedNotes.get(itemId.slice('folder-'.length))?.id : itemId
      if (noteId) {
        e.dataTransfer.setData(MEMRY_NOTE_DRAG_MIME, noteId)
        e.dataTransfer.setData(CANVAS_ITEM_DRAG_MIME, canvasDragPayload('note', noteId))
        const note = noteMap.get(noteId)
        if (note) setTabDragData(e.dataTransfer, noteTabData(note))
      }
      setDragState({ draggedId: itemId })
    },
    [isDragDisabled, setDragState, noteMap, pairedNotes]
  )

  const handleDragEnd = useCallback(() => {
    setDragState({ draggedId: null, dropTargetId: null, dropPosition: null })
  }, [setDragState])

  const handleDragOver = useCallback(
    (e: React.DragEvent, itemId: string, canDropInside: boolean) => {
      if (e.dataTransfer.types.includes('Files')) return
      if (isDragDisabled || dragStateRef.current.draggedId === itemId) return

      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'

      const rect = e.currentTarget.getBoundingClientRect()
      const position = resolveDropPosition(e.clientY - rect.top, rect.height, canDropInside)

      if (
        dragStateRef.current.dropTargetId === itemId &&
        dragStateRef.current.dropPosition === position
      ) {
        return
      }

      setDragState({
        dropTargetId: itemId,
        dropPosition: position
      })
    },
    [isDragDisabled, setDragState]
  )

  const handleDragLeave = useCallback(
    (e: React.DragEvent) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- drag event relatedTarget is an element or null; used with .contains
      const relatedTarget = e.relatedTarget as HTMLElement
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- currentTarget is the element the handler is attached to
      const currentTarget = e.currentTarget as HTMLElement
      if (!currentTarget.contains(relatedTarget)) {
        setDragState({
          dropTargetId: null,
          dropPosition: null
        })
      }
    },
    [setDragState]
  )

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()

      const { draggedId, dropTargetId, dropPosition } = dragStateRef.current
      const resolvedDraggedId =
        draggedId ||
        e.dataTransfer.getData(MEMRY_NOTE_DRAG_MIME) ||
        e.dataTransfer.getData('text/plain') ||
        null

      if (resolvedDraggedId && dropTargetId && dropPosition && onMoveRef.current) {
        onMoveRef.current({
          draggedId: resolvedDraggedId,
          targetId: dropTargetId,
          position: dropPosition
        })
      }

      setDragState({ draggedId: null, dropTargetId: null, dropPosition: null })
    },
    [setDragState]
  )

  return {
    dragState,
    handleDragStart,
    handleDragEnd,
    handleDragOver,
    handleDragLeave,
    handleDrop
  }
}

// ============================================================================
// Hoisted Tree-Level Context Menu Hook
// ============================================================================

interface UseVirtualizedNotesTreeMenuParams {
  parentRef: React.RefObject<HTMLDivElement | null>
  flatItems: TreeVirtualItem[]
  flatIndexById: Map<string, number>
  selectedIds: string[]
  onFolderMenuOpen?: (folderPath: string) => void
}

export function useVirtualizedNotesTreeMenu({
  parentRef,
  flatItems,
  flatIndexById,
  selectedIds,
  onFolderMenuOpen
}: UseVirtualizedNotesTreeMenuParams) {
  const [contextTarget, setContextTarget] = useState<ContextMenuTarget | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [suppressedWhileOpen, setSuppressedWhileOpen] = useState(false)
  const contextTargetRef = useRef<ContextMenuTarget | null>(null)
  const keyboardContextTargetRef = useRef<ContextMenuTarget | null>(null)
  const lastContextMenuFocusRef = useRef<HTMLElement | null>(null)
  const suppressCloseFocusRestoreRef = useRef(false)
  const onFolderMenuOpenRef = useRef(onFolderMenuOpen)

  useLayoutEffect(() => {
    onFolderMenuOpenRef.current = onFolderMenuOpen
  })

  // Capture phase stops right-click inside inline rename <input> BEFORE Radix's
  // bubble trigger runs — without calling preventDefault(), preserving native
  // browser Cut/Copy/Paste.
  const handleTreeContextMenuCapture = useCallback((e: React.MouseEvent) => {
    if (isEditableElement(e.target)) {
      e.stopPropagation()
    }
  }, [])

  const handleTriggerContextMenu = useCallback((e: React.MouseEvent) => {
    const keyboardTarget = keyboardContextTargetRef.current
    if (keyboardTarget) {
      contextTargetRef.current = keyboardTarget
      setContextTarget(keyboardTarget)
      setSuppressedWhileOpen(false)
      setMenuOpen(true)
      return
    }

    const rowTarget = findTreeRowTarget(e.target)
    if (rowTarget) {
      // Claim focus so arrow navigation works immediately after dismissing the menu.
      rowTarget.element.focus()
      lastContextMenuFocusRef.current = rowTarget.element
      const target: ContextMenuTarget = { id: rowTarget.id, kind: rowTarget.kind }
      contextTargetRef.current = target
      setContextTarget(target)
      setSuppressedWhileOpen(false)
      setMenuOpen(true)
      return
    }

    // Empty whitespace (right-click OR macOS Ctrl+Click): never open a stale row menu.
    e.preventDefault()
  }, [])

  const handleMenuOpenChange = useCallback((open: boolean) => {
    setMenuOpen(open)
    if (open) {
      const target = contextTargetRef.current
      if (target?.kind === 'folder') {
        onFolderMenuOpenRef.current?.(target.id.slice('folder-'.length))
      }
    } else {
      setSuppressedWhileOpen(false)
    }
  }, [])

  const handleMenuCloseAutoFocus = useCallback(() => {
    if (suppressCloseFocusRestoreRef.current) {
      suppressCloseFocusRestoreRef.current = false
      lastContextMenuFocusRef.current = null
      return
    }
    const target = lastContextMenuFocusRef.current
    lastContextMenuFocusRef.current = null
    if (
      target &&
      target.isConnected &&
      (!document.activeElement || document.activeElement === document.body)
    ) {
      target.focus({ preventScroll: true })
    }
  }, [])

  const suppressNextCloseFocusRestore = useCallback(() => {
    suppressCloseFocusRestoreRef.current = true
  }, [])

  // Shift+F10 or ContextMenu key: route through the hoisted Radix trigger using
  // an explicit ref rather than `e.button !== 2` (which misfires on macOS Ctrl+Click).
  const openKeyboardContextMenu = useCallback(
    (e: React.KeyboardEvent): boolean => {
      const fromTarget = findTreeRowTarget(e.target)
      let resolved: ContextMenuTarget | null = fromTarget
        ? { id: fromTarget.id, kind: fromTarget.kind }
        : null
      if (!resolved && selectedIds.length > 0) {
        const fallbackId = selectedIds[selectedIds.length - 1]
        const idx = flatIndexById.get(fallbackId)
        if (idx !== undefined) {
          const item = flatItems[idx]
          resolved = { id: item.id, kind: item.type }
        }
      }
      if (!resolved) return false
      e.preventDefault()
      const rowEl = findRowElementById(parentRef.current, resolved.id)
      const anchor = rowEl ?? parentRef.current
      if (!anchor) return false
      const rect = anchor.getBoundingClientRect()
      const clientX = Math.round(rect.left + Math.min(rect.width / 2, 120))
      const clientY = Math.round(rect.top + rect.height / 2)
      lastContextMenuFocusRef.current =
        rowEl ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : parentRef.current)
      contextTargetRef.current = resolved
      setContextTarget(resolved)
      keyboardContextTargetRef.current = resolved
      try {
        anchor.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY
          })
        )
      } finally {
        keyboardContextTargetRef.current = null
      }
      return true
    },
    [parentRef, selectedIds, flatIndexById, flatItems]
  )

  const activeContextItem = useMemo(() => {
    if (!contextTarget) return null
    const index = flatIndexById.get(contextTarget.id)
    if (index === undefined) return null
    const item = flatItems[index]
    return item.type === contextTarget.kind ? item : null
  }, [contextTarget, flatIndexById, flatItems])

  const hasMenuTarget = activeContextItem !== null

  // Radix ContextMenu.Root is uncontrolled: if the targeted row disappears while
  // the menu is open, unmount ContextMenuContent (releasing DismissableLayer and
  // body pointer-events) and suppress re-showing until the next contextmenu event.
  if (menuOpen && !hasMenuTarget) {
    setMenuOpen(false)
    setSuppressedWhileOpen(true)
  }
  const canRenderMenuContent = !suppressedWhileOpen && hasMenuTarget

  return {
    activeContextItem,
    canRenderMenuContent,
    handleTreeContextMenuCapture,
    handleTriggerContextMenu,
    handleMenuOpenChange,
    handleMenuCloseAutoFocus,
    suppressNextCloseFocusRestore,
    openKeyboardContextMenu
  }
}
