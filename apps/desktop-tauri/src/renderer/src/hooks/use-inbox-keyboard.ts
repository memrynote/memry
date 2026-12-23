import { useEffect, useRef } from 'react'
import type { InboxItemListItem } from '@/lib/inbox-client'
import { toast } from 'sonner'
import { isInputFocused } from '@/hooks/use-keyboard-shortcuts'
import { getI18n } from 'react-i18next'

export interface UseInboxKeyboardOptions {
  enabled: boolean
  isDetailPanelOpen: boolean
  /** A bulk file panel, tag popover, snooze menu or archive confirmation is open. */
  isBulkOverlayOpen: boolean
  isInBulkMode: boolean
  focusedItemId: string | null
  items: InboxItemListItem[]
  onRefresh: () => void
  onArchiveFocusedItem: (itemId: string, nextItemId: string | null) => void
  onOpenBulkFile: () => void
  onOpenBulkTag: () => void
  onOpenBulkSnooze: () => void
  onOpenBulkArchiveDialog: () => void
  onOpenSourceUrl: (url: string) => void
}

export function useInboxKeyboard(options: UseInboxKeyboardOptions): void {
  const {
    enabled,
    isDetailPanelOpen,
    isBulkOverlayOpen,
    isInBulkMode,
    focusedItemId,
    items,
    onRefresh,
    onArchiveFocusedItem,
    onOpenBulkFile,
    onOpenBulkTag,
    onOpenBulkSnooze,
    onOpenBulkArchiveDialog,
    onOpenSourceUrl
  } = options

  // The bulk action bar's F/T/S/E hints.
  const bulkActions: Record<string, () => void> = {
    f: onOpenBulkFile,
    t: onOpenBulkTag,
    s: onOpenBulkSnooze,
    e: onOpenBulkArchiveDialog
  }

  const handleGlobalKeyDown = (e: KeyboardEvent): void => {
    if (isDetailPanelOpen || isBulkOverlayOpen) return

    if (isInputFocused()) return

    const bulkAction = isInBulkMode ? bulkActions[e.key.toLowerCase()] : undefined
    if (bulkAction && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      bulkAction()
      return
    }

    if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      onRefresh()
      toast.success(getI18n().getFixedT(null, 'inbox')('phaseI.toasts.inboxRefreshed'))
      return
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (isInBulkMode) {
        e.preventDefault()
        onOpenBulkArchiveDialog()
        return
      }

      if (focusedItemId && !isDetailPanelOpen) {
        e.preventDefault()
        const focusedItem = items.find((i) => i.id === focusedItemId)
        if (focusedItem) {
          const currentIndex = items.findIndex((i) => i.id === focusedItemId)
          const nextItem = items[currentIndex + 1] || items[currentIndex - 1]
          onArchiveFocusedItem(focusedItemId, nextItem?.id ?? null)
        }
      }
      return
    }

    if (e.key.toLowerCase() === 'o' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (focusedItemId) {
        const focusedItem = items.find((i) => i.id === focusedItemId)
        if (focusedItem?.sourceUrl) {
          e.preventDefault()
          onOpenSourceUrl(focusedItem.sourceUrl)
        }
      }
      return
    }
  }

  // `items` gets a new identity on every refetch/optimistic update, and the
  // panel/focus flags change constantly. Read the handler from a ref so the
  // window listener binds once instead of rebinding on every one of those.
  const handleGlobalKeyDownRef = useRef(handleGlobalKeyDown)
  useEffect(() => {
    handleGlobalKeyDownRef.current = handleGlobalKeyDown
  })

  useEffect(() => {
    if (!enabled) return undefined

    const listener = (e: KeyboardEvent): void => handleGlobalKeyDownRef.current(e)

    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [enabled])
}
