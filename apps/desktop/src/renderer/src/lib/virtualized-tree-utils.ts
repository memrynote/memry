/**
 * Virtualized Tree Utilities
 *
 * Utilities for flattening a hierarchical tree structure into a flat list
 * suitable for virtualization, while maintaining proper indentation levels
 * and expand/collapse state.
 *
 * @module lib/virtualized-tree-utils
 */

import type { NoteListItem } from '@/hooks/use-notes-query'

// ============================================================================
// Types
// ============================================================================

/**
 * Folder node in the tree structure
 */
export interface FolderNode {
  name: string
  path: string
  icon?: string | null
  iconColor?: string | null
  children: FolderNode[]
  notes: NoteListItem[]
  /**
   * The sibling note `<path>.md` the sidebar shows as this folder's own page
   * (see `pairFolderNotes`). Set only on the tree the sidebar draws; the files
   * on disk stay a separate note and folder.
   */
  note?: NoteListItem
}

/**
 * Tree structure with root folders and root notes
 */
export interface TreeStructure {
  folders: FolderNode[]
  rootNotes: NoteListItem[]
  /**
   * Every level lists its notes before its subfolders (`sidebar.notesFirst`).
   * Absent is folders first, the order the tree has always had.
   */
  notesFirst?: boolean
  /**
   * Manual sort only: the levels (parent path, `''` for the vault root) the
   * user ordered with folders and notes interleaved, and the positions that
   * order them. Every other level keeps the two groups.
   */
  mixedOrder?: { levels: ReadonlySet<string>; positions: Record<string, number> }
}

/** One child of a folder (or of the vault root) in display order. */
export type FolderEntry =
  | { type: 'folder'; folder: FolderNode }
  | { type: 'note'; note: NoteListItem }

export function folderEntryPath(entry: FolderEntry): string {
  return entry.type === 'folder' ? entry.folder.path : entry.note.path
}

/**
 * A level's folders and notes merged into the order the tree draws them.
 *
 * The one place the folders-vs-notes order is decided: both sidebar trees
 * render from this, keyboard navigation walks what they render, and the last
 * entry is the level's last row whichever group it came from. Each group keeps
 * the order the sort mode gave it. A level in `tree.mixedOrder` is then sorted
 * as one list by position; the sort is stable, so items with no position stay
 * at the end in their grouped order.
 */
export function orderFolderEntries(
  tree: TreeStructure,
  parentPath: string,
  folders: FolderNode[],
  notes: NoteListItem[]
): FolderEntry[] {
  const grouped: FolderEntry[] = []

  if (tree.notesFirst) {
    for (let i = 0; i < notes.length; i++) {
      grouped.push({ type: 'note', note: notes[i] })
    }
    for (let i = 0; i < folders.length; i++) {
      grouped.push({ type: 'folder', folder: folders[i] })
    }
  } else {
    for (let i = 0; i < folders.length; i++) {
      grouped.push({ type: 'folder', folder: folders[i] })
    }
    for (let i = 0; i < notes.length; i++) {
      grouped.push({ type: 'note', note: notes[i] })
    }
  }

  const mixed = tree.mixedOrder
  if (!mixed?.levels.has(parentPath)) return grouped
  const at = (entry: FolderEntry): number =>
    mixed.positions[folderEntryPath(entry)] ?? Number.MAX_SAFE_INTEGER
  return grouped.toSorted((a, b) => at(a) - at(b))
}

/**
 * Base type for flattened tree items
 */
interface BaseVirtualItem {
  id: string
  level: number
  isLast: boolean
  /** Total sibling items at this item's level (1-indexed ARIA `aria-setsize`). */
  setSize: number
  /** 1-indexed position among siblings at this level (ARIA `aria-posinset`). */
  posInSet: number
}

/**
 * Flattened folder item
 */
export interface FolderVirtualItem extends BaseVirtualItem {
  type: 'folder'
  folder: FolderNode
  hasChildren: boolean
  isExpanded: boolean
}

/**
 * Flattened note item
 */
export interface NoteVirtualItem extends BaseVirtualItem {
  type: 'note'
  note: NoteListItem
}

/**
 * Union type for all virtual items
 */
export type TreeVirtualItem = FolderVirtualItem | NoteVirtualItem

// ============================================================================
// Constants
// ============================================================================

/** Height of a single tree row in pixels */
export const TREE_ROW_HEIGHT = 28

/**
 * Height of a sidebar section header (`SidebarSection`, `h-6`). The header
 * sticks to the top of the sidebar's scroll area, so anything scrolling a tree
 * row into view has to leave this much room above it.
 */
export const SIDEBAR_SECTION_HEADER_HEIGHT = 24

/** Virtualization threshold - only virtualize when item count exceeds this */
export const VIRTUALIZATION_THRESHOLD = 100

// ============================================================================
// Utility Functions
// ============================================================================

function countFolder(folder: FolderNode): number {
  let folderCount = 1 // The folder itself
  folderCount += folder.notes.length
  for (const child of folder.children) {
    folderCount += countFolder(child)
  }
  return folderCount
}

/**
 * Count total items in a tree structure (folders + notes)
 */
export function countTreeItems(tree: TreeStructure): number {
  let count = tree.rootNotes.length

  for (const folder of tree.folders) {
    count += countFolder(folder)
  }

  return count
}

/**
 * Flatten a tree structure into a list of virtual items for rendering.
 * Only includes items that are visible (i.e., their parent folders are expanded).
 *
 * @param tree - The tree structure to flatten
 * @param expandedIds - Set of expanded folder IDs (format: "folder-path/to/folder")
 * @returns Flattened list of visible items
 */
export function flattenTree(tree: TreeStructure, expandedIds: Set<string>): TreeVirtualItem[] {
  const items: TreeVirtualItem[] = []
  const mixedLevels = tree.mixedOrder?.levels
  const notesFirst = Boolean(tree.notesFirst)

  /**
   * Recursively process a folder and its contents
   */
  function processFolder(
    folder: FolderNode,
    level: number,
    isLast: boolean,
    setSize: number,
    posInSet: number
  ): void {
    const folderId = `folder-${folder.path}`
    const hasChildren = folder.children.length > 0 || folder.notes.length > 0
    const isExpanded = expandedIds.has(folderId)

    items.push({
      id: folderId,
      type: 'folder',
      folder,
      level,
      isLast,
      setSize,
      posInSet,
      hasChildren,
      isExpanded
    })

    if (isExpanded && hasChildren) {
      processLevel(folder.path, folder.children, folder.notes, level + 1)
    }
  }

  function processLevel(
    parentPath: string,
    folders: FolderNode[],
    notes: NoteListItem[],
    level: number
  ): void {
    const setSize = folders.length + notes.length
    if (setSize === 0) return

    if (mixedLevels?.has(parentPath)) {
      const entries = orderFolderEntries(tree, parentPath, folders, notes)
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const isLast = i === entries.length - 1
        const posInSet = i + 1
        if (entry.type === 'folder') {
          processFolder(entry.folder, level, isLast, setSize, posInSet)
        } else {
          items.push({
            id: entry.note.id,
            type: 'note',
            note: entry.note,
            level,
            isLast,
            setSize,
            posInSet
          })
        }
      }
      return
    }

    if (notesFirst) {
      const lastNoteIndex = notes.length - 1
      const noFolders = folders.length === 0
      for (let i = 0; i < notes.length; i++) {
        const note = notes[i]
        items.push({
          id: note.id,
          type: 'note',
          note,
          level,
          isLast: noFolders && i === lastNoteIndex,
          setSize,
          posInSet: i + 1
        })
      }
      const lastFolderIndex = folders.length - 1
      for (let i = 0; i < folders.length; i++) {
        processFolder(folders[i], level, i === lastFolderIndex, setSize, notes.length + i + 1)
      }
    } else {
      const lastFolderIndex = folders.length - 1
      const noNotes = notes.length === 0
      for (let i = 0; i < folders.length; i++) {
        processFolder(folders[i], level, noNotes && i === lastFolderIndex, setSize, i + 1)
      }
      const lastNoteIndex = notes.length - 1
      for (let i = 0; i < notes.length; i++) {
        const note = notes[i]
        items.push({
          id: note.id,
          type: 'note',
          note,
          level,
          isLast: i === lastNoteIndex,
          setSize,
          posInSet: folders.length + i + 1
        })
      }
    }
  }

  processLevel('', tree.folders, tree.rootNotes, 0)

  return items
}

/**
 * Get the parent folder ID for a given item
 */
export function getParentFolderId(item: TreeVirtualItem): string | null {
  if (item.type === 'folder') {
    const parentPath = item.folder.path.split('/').slice(0, -1).join('/')
    return parentPath ? `folder-${parentPath}` : null
  } else {
    // For notes, extract folder from path
    const pathParts = item.note.path.split('/')
    pathParts.pop() // Remove filename

    // Handle "notes/folder/file.md" format
    if (pathParts.length > 1 && pathParts[0] === 'notes') {
      const folderPath = pathParts.slice(1).join('/')
      return folderPath ? `folder-${folderPath}` : null
    }

    return null
  }
}

/**
 * Estimate the height of the virtualized list
 */
export function estimateTreeHeight(itemCount: number): number {
  return itemCount * TREE_ROW_HEIGHT
}

/**
 * Check if virtualization should be enabled based on item count
 */
export function shouldVirtualize(tree: TreeStructure): boolean {
  return countTreeItems(tree) >= VIRTUALIZATION_THRESHOLD
}

/**
 * First row index that must move down to open the drop gap, or null when the
 * drag opens no space.
 *
 * Both sidebar trees animate a "make room" gap while a row is dragged between
 * two others. An `inside` drop moves an item into a folder and opens nothing;
 * a drop `before` a row pushes that row down, `after` pushes the one below it.
 */
export function dropGapStartIndex(
  dropTargetId: string | null,
  dropPosition: 'before' | 'after' | 'inside' | null,
  indexOf: (id: string) => number
): number | null {
  if (!dropTargetId) return null
  if (dropPosition !== 'before' && dropPosition !== 'after') return null

  const index = indexOf(dropTargetId)
  if (index === -1) return null

  return dropPosition === 'before' ? index : index + 1
}

/**
 * The virtual window plus the row that must stay mounted, in ascending order.
 *
 * The sidebar icon picker is a popover rendered inside its row, so a row the
 * virtualizer drops takes the open panel with it and the picker looks like it
 * closed itself mid-pick (#1986). Feeding this through the virtualizer's
 * `rangeExtractor` keeps that one row rendered wherever the list is scrolled.
 */
export function withPinnedIndex(indexes: number[], pinnedIndex: number): number[] {
  if (pinnedIndex < 0 || indexes.includes(pinnedIndex)) return indexes
  return [...indexes, pinnedIndex].toSorted((a, b) => a - b)
}
