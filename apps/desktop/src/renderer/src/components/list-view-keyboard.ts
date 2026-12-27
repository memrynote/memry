import { isInteractiveSpaceTarget } from '@/components/inbox/inbox-list-utils'
import { isInputFocused } from '@/hooks/use-keyboard-shortcuts'
import type { Folder, InboxItemListItem } from '@/types'

export interface ListViewKeyDownContext {
  isPreviewOpen: boolean
  isInBulkMode: boolean
  focusedItemId: string | null
  quickFileItemId: string | null
  visibleItems: InboxItemListItem[]
  itemIndexById: Map<string, number>
  filteredFolders: Folder[]
  onPreview: (id: string) => void
  onSelectionChange: (selectedIds: Set<string>) => void
  onSelectionToggle: (id: string, shiftKey: boolean) => void
  onMoveFocus: (nextId: string) => void
  onQuickFileFolderSelect: (folder: Folder) => void
  onOpenQuickFile: (itemId: string) => void
  onCloseQuickFile: () => void
}

export function handleListViewKeyDown(e: KeyboardEvent, ctx: ListViewKeyDownContext): void {
  if (ctx.isPreviewOpen || isInputFocused()) {
    return
  }

  if (e.key === 'a' || e.key === 'A') {
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault()
      ctx.onSelectionChange(new Set(ctx.visibleItems.map((i) => i.id)))
    }
    return
  }

  // Do not hijack system/app modifier chords (Cmd+K, Cmd+J, Cmd+ArrowDown, etc.).
  if (e.metaKey || e.ctrlKey || e.altKey) {
    return
  }

  const currentIndex =
    ctx.focusedItemId !== null ? (ctx.itemIndexById.get(ctx.focusedItemId) ?? -1) : -1

  switch (e.key) {
    case ' ':
      if (isInteractiveSpaceTarget(e.target)) return
      e.preventDefault()
      if (ctx.focusedItemId && !ctx.quickFileItemId) {
        ctx.onPreview(ctx.focusedItemId)
      }
      break

    case 'x':
    case 'X':
      if (ctx.focusedItemId) {
        e.preventDefault()
        ctx.onSelectionToggle(ctx.focusedItemId, e.shiftKey)
      }
      break

    case 'ArrowDown':
    case 'j':
      e.preventDefault()
      if (ctx.quickFileItemId) return
      if (currentIndex < ctx.visibleItems.length - 1) {
        const nextId = ctx.visibleItems[currentIndex + 1].id
        ctx.onMoveFocus(nextId)
        if (e.shiftKey && ctx.isInBulkMode) {
          ctx.onSelectionToggle(nextId, false)
        }
      }
      break

    case 'ArrowUp':
    case 'k':
      e.preventDefault()
      if (ctx.quickFileItemId) return
      if (currentIndex > 0) {
        const prevId = ctx.visibleItems[currentIndex - 1].id
        ctx.onMoveFocus(prevId)
        if (e.shiftKey && ctx.isInBulkMode) {
          ctx.onSelectionToggle(prevId, false)
        }
      }
      break

    case 'Home':
      e.preventDefault()
      if (ctx.quickFileItemId) return
      if (ctx.visibleItems.length > 0) {
        ctx.onMoveFocus(ctx.visibleItems[0].id)
      }
      break

    case 'End':
      e.preventDefault()
      if (ctx.quickFileItemId) return
      if (ctx.visibleItems.length > 0) {
        ctx.onMoveFocus(ctx.visibleItems[ctx.visibleItems.length - 1].id)
      }
      break

    case 'PageDown':
      e.preventDefault()
      if (ctx.quickFileItemId) return
      if (ctx.visibleItems.length > 0) {
        const targetIndex = Math.min(currentIndex + 10, ctx.visibleItems.length - 1)
        ctx.onMoveFocus(ctx.visibleItems[targetIndex].id)
      }
      break

    case 'PageUp':
      e.preventDefault()
      if (ctx.quickFileItemId) return
      if (ctx.visibleItems.length > 0) {
        const targetIndex = Math.max(currentIndex - 10, 0)
        ctx.onMoveFocus(ctx.visibleItems[targetIndex].id)
      }
      break

    // Delete/Backspace and O belong to the page's useInboxKeyboard, which
    // knows bulk mode; handling them here too acted twice per press.
    case '1':
    case '2':
    case '3':
    case '4':
    case '5':
      if (ctx.quickFileItemId && ctx.filteredFolders.length > 0) {
        const index = parseInt(e.key, 10) - 1
        if (index < ctx.filteredFolders.length) {
          e.preventDefault()
          ctx.onQuickFileFolderSelect(ctx.filteredFolders[index])
        }
      }
      break

    case '.':
    case 'f':
    case 'F':
      if (ctx.focusedItemId && !ctx.quickFileItemId && !ctx.isInBulkMode) {
        e.preventDefault()
        ctx.onOpenQuickFile(ctx.focusedItemId)
      }
      break

    case 'Enter':
      // Preview is opened on click, Enter does nothing special now
      break

    case 'Escape':
      if (ctx.quickFileItemId) {
        e.preventDefault()
        ctx.onCloseQuickFile()
      } else if (ctx.isInBulkMode) {
        e.preventDefault()
        ctx.onSelectionChange(new Set())
      }
      break
  }
}
