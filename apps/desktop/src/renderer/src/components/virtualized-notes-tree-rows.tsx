/**
 * Memoized row components and hoisted context-menu content for VirtualizedNotesTree.
 *
 * Rows intentionally mount NO Radix `<ContextMenu>` — a single tree-level
 * `<ContextMenu>` resolves the right-clicked or keyboard-targeted row via
 * `data-row-id` and `data-row-kind`.
 *
 * @module components/virtualized-notes-tree-rows
 */

import { memo, useCallback } from 'react'
import { LayoutGrid } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { NoteListItem } from '@/hooks/use-notes-query'
import type {
  FolderVirtualItem,
  NoteVirtualItem,
  TreeVirtualItem
} from '@/lib/virtualized-tree-utils'
import { FolderIconButton } from '@/components/folder-icon-button'
import { IconPickerButton } from '@/components/icon-picker-button'
import { extractFolderFromPath, getDisplayName, getFileIcon } from '@/components/notes-tree-utils'
import { FILE_DROP_FOLDER_ATTR } from '@/hooks/use-file-drop'
import {
  TreeSelectionMenuItems,
  type TreeSelectionActions
} from '@/components/sidebar/tree-selection-menu-items'
import { PairedFolderMenuItems, PairedNoteIcon } from '@/components/sidebar/paired-note-row'
import { FolderContextMenuItems } from '@/components/notes-tree-folder-menu'
import { NoteContextMenuItems, type NoteMenuActions } from '@/components/notes-tree-note-menu'
import { noteTabData, folderTabData } from '@/lib/sidebar-tab-data'
import type { OpenTargetTab } from '@/hooks/use-open-target'
import type { DropPosition } from '@/lib/tree-drop-position'
import { handleInlineRenameBlur, stopInlineRenameKeyPropagation } from '@/lib/inline-rename-focus'

/** Same inline rename input styling the non-virtualized tree uses. */
const RENAME_INPUT_CLASS =
  'flex-1 h-5 px-1 text-sm bg-background border border-input rounded focus:outline-none'

const NOTE_ICON_SPACER = <div className="h-4 w-4" />

/**
 * Focus and select the inline rename input once it has been laid out. A folder
 * created from the sidebar drops straight into rename mode, so the input has to
 * be typable without a click. Module-level for a stable callback-ref identity.
 */
function focusRenameInput(el: HTMLInputElement | null): void {
  if (!el) return
  requestAnimationFrame(() => {
    el.focus()
    el.select()
  })
}

// ============================================================================
// FolderRow
// ============================================================================

export interface FolderRowProps {
  item: FolderVirtualItem
  isSelected: boolean
  /** Non-zero only on the last selected row of a multi-selection. */
  selectionBadgeCount: number
  isDragging: boolean
  isDropTarget: boolean
  /** True while an external file drag is aimed at this row's folder. */
  isFileDropTarget: boolean
  dropPosition: DropPosition | null
  draggable: boolean
  isBeingRenamed: boolean
  folderRenameValue?: string
  onFolderRenameValueChange?: (value: string) => void
  onFolderRenameSubmit?: (folderPath: string) => void
  onFolderRenameCancel?: () => void
  isFolderRenaming?: boolean
  isIconPickerOpen: boolean
  hasFolderColorHandler: boolean
  hasNoteColorHandler: boolean
  renameAriaLabel: string
  openFolderViewAriaLabel: string
  onToggleExpand: (folderId: string) => void
  onSetSubtreeExpanded: (folderPath: string, expanded: boolean) => void
  onSelect: (folderId: string, event: React.MouseEvent) => void
  onOpenFolderView: (folderPath: string, icon?: string | null, iconColor?: string | null) => void
  onOpenNote: (note: NoteListItem) => void
  onOpenInBackgroundTab: (tab: OpenTargetTab) => void
  onSetFolderIcon: (folderPath: string, icon: string | null) => void
  onSetFolderIconColor: (folderPath: string, iconColor: string | null) => void
  onSetNoteIcon: (noteId: string, icon: string | null) => void
  onSetNoteIconColor: (noteId: string, iconColor: string | null) => void
  onIconPickerOpenChange: (folderPath: string | null) => void
  onDragStart: (e: React.DragEvent, itemId: string) => void
  onDragEnd: () => void
  onDragOver: (e: React.DragEvent, itemId: string, canDropInside: boolean) => void
  onDragLeave: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
}

export const FolderRow = memo(function FolderRow({
  item,
  isSelected,
  selectionBadgeCount,
  isDragging,
  isDropTarget,
  isFileDropTarget,
  dropPosition,
  draggable,
  isBeingRenamed,
  folderRenameValue,
  onFolderRenameValueChange,
  onFolderRenameSubmit,
  onFolderRenameCancel,
  isFolderRenaming,
  isIconPickerOpen,
  hasFolderColorHandler,
  hasNoteColorHandler,
  renameAriaLabel,
  openFolderViewAriaLabel,
  onToggleExpand,
  onSetSubtreeExpanded,
  onSelect,
  onOpenFolderView,
  onOpenNote,
  onOpenInBackgroundTab,
  onSetFolderIcon,
  onSetFolderIconColor,
  onSetNoteIcon,
  onSetNoteIconColor,
  onIconPickerOpenChange,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop
}: FolderRowProps): React.JSX.Element {
  // A paired note makes this row a page: a click opens the note, and only the
  // chevron opens the folder.
  const pairedNote = item.folder.note

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (isBeingRenamed) return
      if (e.altKey) {
        onSetSubtreeExpanded(item.folder.path, !item.isExpanded)
      } else if (!pairedNote) {
        onToggleExpand(item.id)
      }
      onSelect(item.id, e)
    },
    [
      isBeingRenamed,
      item.id,
      item.folder.path,
      item.isExpanded,
      pairedNote,
      onSelect,
      onToggleExpand,
      onSetSubtreeExpanded
    ]
  )

  // Middle-click opens the folder view (or paired note) in a background tab.
  const handleMiddleClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 1 || isBeingRenamed) return
      e.preventDefault()
      onOpenInBackgroundTab(
        pairedNote
          ? noteTabData(pairedNote)
          : folderTabData(item.folder.path, item.folder.icon, item.folder.iconColor)
      )
    },
    [
      isBeingRenamed,
      item.folder.path,
      item.folder.icon,
      item.folder.iconColor,
      pairedNote,
      onOpenInBackgroundTab
    ]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && pairedNote) {
        e.preventDefault()
        onOpenNote(pairedNote)
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onToggleExpand(item.id)
      }
    },
    [item.id, pairedNote, onOpenNote, onToggleExpand]
  )

  const handleOpenFolderViewClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onOpenFolderView(item.folder.path, item.folder.icon, item.folder.iconColor)
    },
    [item.folder.path, item.folder.icon, item.folder.iconColor, onOpenFolderView]
  )

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      onDragStart(e, item.id)
    },
    [item.id, onDragStart]
  )

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      // `true` regardless of `item.hasChildren` — an empty folder is still a
      // folder, and reading emptiness here is what made a newly created one
      // refuse every drop until it had a child.
      onDragOver(e, item.id, true)
    },
    [item.id, onDragOver]
  )

  return (
    <div
      role="treeitem"
      aria-expanded={item.isExpanded}
      aria-selected={isSelected}
      aria-level={item.level + 1}
      aria-setsize={item.setSize}
      aria-posinset={item.posInSet}
      data-row-id={item.id}
      data-row-kind="folder"
      tabIndex={0}
      draggable={draggable}
      {...{ [FILE_DROP_FOLDER_ATTR]: item.folder.path }}
      className={cn(
        'group/folder relative flex items-center gap-1 px-2 py-1 cursor-pointer rounded-sm transition-colors min-w-0',
        'hover:bg-muted focus-visible:outline-none',
        isSelected && 'bg-sidebar-accent text-sidebar-accent-foreground',
        isDragging && 'opacity-50',
        draggable && 'cursor-default'
      )}
      style={{ paddingInlineStart: `${item.level * 16 + 8}px` }}
      onClick={handleClick}
      onMouseDown={handleMiddleClick}
      onKeyDown={handleKeyDown}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      onDragOver={handleDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {isDropTarget && dropPosition === 'before' && (
        <div
          className="absolute start-2 end-2 -top-0.5 h-0.5 rounded-full bg-primary"
          aria-hidden="true"
        />
      )}

      {isDropTarget && dropPosition === 'after' && (
        <div
          className="absolute start-2 end-2 -bottom-0.5 h-0.5 rounded-full bg-primary"
          aria-hidden="true"
        />
      )}

      {isDropTarget && dropPosition === 'inside' && (
        <div
          className="absolute inset-0 rounded-md border-2 border-primary border-dashed bg-primary/10"
          aria-hidden="true"
        />
      )}

      {isFileDropTarget && (
        <div
          className="absolute inset-0 rounded-md border-2 border-primary border-dashed bg-primary/10"
          aria-hidden="true"
        />
      )}

      {pairedNote ? (
        <PairedNoteIcon
          note={pairedNote}
          isExpanded={item.isExpanded}
          hasChildren={item.hasChildren}
          onToggleExpand={() => onToggleExpand(item.id)}
          onIconChange={(icon) => onSetNoteIcon(pairedNote.id, icon)}
          onColorChange={
            hasNoteColorHandler ? (color) => onSetNoteIconColor(pairedNote.id, color) : undefined
          }
          pickerOpen={isIconPickerOpen}
          onPickerOpenChange={(open) => onIconPickerOpenChange(open ? item.folder.path : null)}
        />
      ) : (
        <FolderIconButton
          icon={item.folder.icon ?? null}
          iconColor={item.folder.iconColor ?? null}
          isExpanded={item.isExpanded}
          hasChildren={item.hasChildren}
          onIconChange={(icon) => onSetFolderIcon(item.folder.path, icon)}
          onColorChange={
            hasFolderColorHandler
              ? (color) => onSetFolderIconColor(item.folder.path, color)
              : undefined
          }
          onToggleExpand={() => onToggleExpand(item.id)}
          pickerOpen={isIconPickerOpen}
          onPickerOpenChange={(open) => onIconPickerOpenChange(open ? item.folder.path : null)}
        />
      )}

      {isBeingRenamed ? (
        <input
          ref={focusRenameInput}
          type="text"
          aria-label={renameAriaLabel}
          value={folderRenameValue ?? ''}
          onChange={(e) => onFolderRenameValueChange?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onFolderRenameSubmit?.(item.folder.path)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onFolderRenameCancel?.()
            }
            stopInlineRenameKeyPropagation(e)
          }}
          onBlur={(e) => handleInlineRenameBlur(e, () => onFolderRenameSubmit?.(item.folder.path))}
          onClick={(e) => e.stopPropagation()}
          disabled={isFolderRenaming}
          className={RENAME_INPUT_CLASS}
        />
      ) : (
        <>
          <span className="sidebar-label-fade text-sm flex-1">{item.folder.name}</span>

          {selectionBadgeCount > 0 && (
            <span className="text-xs bg-primary text-primary-foreground px-1.5 py-0.5 rounded-full">
              {selectionBadgeCount}
            </span>
          )}

          {/* Open-folder-view action. Revealed by focus as well as hover (WCAG 2.4.7). */}
          <div className="flex items-center opacity-0 group-hover/folder:opacity-100 group-focus-within/folder:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={handleOpenFolderViewClick}
              className="p-1 cursor-pointer rounded hover:bg-accent/80 transition-colors"
              aria-label={openFolderViewAriaLabel}
            >
              <LayoutGrid className="h-3.5 w-3.5 text-muted-foreground hover:text-foreground" />
            </button>
          </div>
        </>
      )}
    </div>
  )
})

// ============================================================================
// NoteRow
// ============================================================================

export interface NoteRowProps {
  item: NoteVirtualItem
  isSelected: boolean
  /** Non-zero only on the last selected row of a multi-selection. */
  selectionBadgeCount: number
  isDragging: boolean
  isDropTarget: boolean
  dropPosition: DropPosition | null
  draggable: boolean
  isBeingRenamed: boolean
  renameValue?: string
  onRenameValueChange?: (noteId: string, value: string) => void
  onRenameSubmit?: (noteId: string, originalPath: string) => void
  onRenameCancel?: (noteId: string) => void
  isRenaming?: boolean
  isIconPickerOpen: boolean
  hasNoteColorHandler: boolean
  renameAriaLabel: string
  setIconAriaLabel: string
  onSelect: (noteId: string, event: React.MouseEvent) => void
  onDoubleClick: (note: NoteListItem) => void
  onOpenInBackgroundTab: (tab: OpenTargetTab) => void
  onSetNoteIcon: (noteId: string, icon: string | null) => void
  onSetNoteIconColor: (noteId: string, iconColor: string | null) => void
  onIconPickerOpenChange: (noteId: string | null) => void
  onDragStart: (e: React.DragEvent, itemId: string) => void
  onDragEnd: () => void
  onDragOver: (e: React.DragEvent, itemId: string, canDropInside: boolean) => void
  onDragLeave: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
}

export const NoteRow = memo(function NoteRow({
  item,
  isSelected,
  selectionBadgeCount,
  isDragging,
  isDropTarget,
  dropPosition,
  draggable,
  isBeingRenamed,
  renameValue,
  onRenameValueChange,
  onRenameSubmit,
  onRenameCancel,
  isRenaming,
  isIconPickerOpen,
  hasNoteColorHandler,
  renameAriaLabel,
  setIconAriaLabel,
  onSelect,
  onDoubleClick,
  onOpenInBackgroundTab,
  onSetNoteIcon,
  onSetNoteIconColor,
  onIconPickerOpenChange,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop
}: NoteRowProps): React.JSX.Element {
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (isBeingRenamed) return
      onSelect(item.id, e)
    },
    [isBeingRenamed, item.id, onSelect]
  )

  const handleMiddleClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 1 || isBeingRenamed) return
      e.preventDefault()
      onOpenInBackgroundTab(noteTabData(item.note))
    },
    [isBeingRenamed, item.note, onOpenInBackgroundTab]
  )

  const handleDoubleClick = useCallback(() => {
    if (isBeingRenamed) return
    onDoubleClick(item.note)
  }, [isBeingRenamed, item.note, onDoubleClick])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        onDoubleClick(item.note)
      }
    },
    [item.note, onDoubleClick]
  )

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      onDragStart(e, item.id)
    },
    [item.id, onDragStart]
  )

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      onDragOver(e, item.id, false)
    },
    [item.id, onDragOver]
  )

  return (
    <div
      role="treeitem"
      aria-selected={isSelected}
      aria-level={item.level + 1}
      aria-setsize={item.setSize}
      aria-posinset={item.posInSet}
      data-row-id={item.id}
      data-row-kind="note"
      tabIndex={0}
      draggable={draggable}
      // A file dropped on a note belongs in the folder that note lives in.
      {...{ [FILE_DROP_FOLDER_ATTR]: extractFolderFromPath(item.note.path) }}
      className={cn(
        'group/note relative flex items-center gap-1 px-2 py-1 cursor-pointer rounded-sm transition-colors',
        'hover:bg-muted focus-visible:outline-none',
        isSelected && 'bg-sidebar-accent text-sidebar-accent-foreground',
        isDragging && 'opacity-50',
        draggable && 'cursor-default'
      )}
      style={{ paddingInlineStart: `${item.level * 16 + 8}px` }}
      onClick={handleClick}
      onMouseDown={handleMiddleClick}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      onDragOver={handleDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {isDropTarget && dropPosition === 'before' && (
        <div
          className="absolute start-2 end-2 -top-0.5 h-0.5 rounded-full bg-primary"
          aria-hidden="true"
        />
      )}

      {isDropTarget && dropPosition === 'after' && (
        <div
          className="absolute start-2 end-2 -bottom-0.5 h-0.5 rounded-full bg-primary"
          aria-hidden="true"
        />
      )}

      {item.note.journalDate ? (
        <div className="shrink-0 flex items-center gap-0.5">
          {NOTE_ICON_SPACER}
          <span className="flex h-5 w-5 items-center justify-center text-base leading-none">
            {getFileIcon(item.note)}
          </span>
        </div>
      ) : (
        <IconPickerButton
          leading={NOTE_ICON_SPACER}
          hasIcon={!!item.note.emoji}
          onIconChange={(icon) => onSetNoteIcon(item.note.id, icon)}
          allowColor={hasNoteColorHandler}
          currentIcon={item.note.emoji}
          iconColor={item.note.iconColor}
          onColorChange={
            hasNoteColorHandler ? (color) => onSetNoteIconColor(item.note.id, color) : undefined
          }
          ariaLabel={setIconAriaLabel}
          pickerOpen={isIconPickerOpen}
          onPickerOpenChange={(open) => onIconPickerOpenChange(open ? item.note.id : null)}
        >
          {getFileIcon(item.note)}
        </IconPickerButton>
      )}

      {isBeingRenamed ? (
        <input
          ref={focusRenameInput}
          type="text"
          aria-label={renameAriaLabel}
          value={renameValue ?? ''}
          onChange={(e) => onRenameValueChange?.(item.note.id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onRenameSubmit?.(item.note.id, item.note.path)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onRenameCancel?.(item.note.id)
            }
            stopInlineRenameKeyPropagation(e)
          }}
          onBlur={(e) =>
            handleInlineRenameBlur(e, () => onRenameSubmit?.(item.note.id, item.note.path))
          }
          onClick={(e) => e.stopPropagation()}
          disabled={isRenaming}
          className={RENAME_INPUT_CLASS}
        />
      ) : (
        <>
          <span className="sidebar-label-fade text-sm flex-1">
            {getDisplayName(item.note.path)}
          </span>

          {selectionBadgeCount > 0 && (
            <span className="text-xs bg-primary text-primary-foreground px-1.5 py-0.5 rounded-full">
              {selectionBadgeCount}
            </span>
          )}
        </>
      )}
    </div>
  )
})

// ============================================================================
// Hoisted Context Menu Body
// ============================================================================

export interface VirtualizedNotesTreeMenuBodyProps {
  item: TreeVirtualItem
  showBulkActions: boolean
  selectedCount: number
  selectionActions: TreeSelectionActions
  folderTemplateName?: string
  noteMenuActions: NoteMenuActions
  onCreateNote?: (folderPath: string) => void
  onCreateFolder?: (folderPath: string) => void
  onSetSubtreeExpanded: (folderPath: string, expanded: boolean) => void
  onSetFolderTemplate?: (folderPath: string) => void
  onClearFolderTemplate?: (folderPath: string) => void
  onOpenFolderIconPicker: (folderPath: string) => void
  onRemoveFolderIcon: (folderPath: string) => void
  onRevealFolderInFinder?: (folderPath: string) => void
  onRenameFolder: (folderPath: string) => void
  onDeleteFolder?: (folderPath: string) => void
  onRenameNote: (note: NoteListItem) => void
  onOpenNoteIconPicker: (note: NoteListItem) => void
  onDeleteNote?: (note: NoteListItem) => void
}

export function VirtualizedNotesTreeMenuBody({
  item,
  showBulkActions,
  selectedCount,
  selectionActions,
  folderTemplateName,
  noteMenuActions,
  onCreateNote,
  onCreateFolder,
  onSetSubtreeExpanded,
  onSetFolderTemplate,
  onClearFolderTemplate,
  onOpenFolderIconPicker,
  onRemoveFolderIcon,
  onRevealFolderInFinder,
  onRenameFolder,
  onDeleteFolder,
  onRenameNote,
  onOpenNoteIconPicker,
  onDeleteNote
}: VirtualizedNotesTreeMenuBodyProps): React.JSX.Element {
  if (showBulkActions) {
    return <TreeSelectionMenuItems count={selectedCount} actions={selectionActions} />
  }

  if (item.type === 'folder') {
    const pairedNote = item.folder.note
    if (pairedNote) {
      return (
        <NoteContextMenuItems
          note={pairedNote}
          {...noteMenuActions}
          onRename={() => onRenameFolder(item.folder.path)}
          onSetIcon={() => onOpenFolderIconPicker(item.folder.path)}
          onDelete={() => onDeleteFolder?.(item.folder.path)}
          folderItems={
            <PairedFolderMenuItems
              folder={item.folder}
              onCreateNote={(path) => onCreateNote?.(path)}
              onCreateFolder={(path) => onCreateFolder?.(path)}
              onSetSubtreeExpanded={onSetSubtreeExpanded}
            />
          }
        />
      )
    }

    return (
      <FolderContextMenuItems
        folder={item.folder}
        templateName={folderTemplateName}
        onCreateNote={(path) => onCreateNote?.(path)}
        onCreateSubfolder={(path) => onCreateFolder?.(path)}
        onSetSubtreeExpanded={onSetSubtreeExpanded}
        onSetTemplate={(path) => onSetFolderTemplate?.(path)}
        onClearTemplate={(path) => onClearFolderTemplate?.(path)}
        onSetIcon={onOpenFolderIconPicker}
        onRemoveIcon={onRemoveFolderIcon}
        onRevealInFinder={(path) => onRevealFolderInFinder?.(path)}
        onRename={onRenameFolder}
        onDelete={(path) => onDeleteFolder?.(path)}
      />
    )
  }

  return (
    <NoteContextMenuItems
      note={item.note}
      {...noteMenuActions}
      onRename={onRenameNote}
      onSetIcon={onOpenNoteIconPicker}
      onDelete={(note) => onDeleteNote?.(note)}
    />
  )
}
