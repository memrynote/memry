/**
 * Tab Context Menu
 * Native OS context menu for individual tabs
 */

import type { Tab } from '@/contexts/tabs/types'
import { useTabActions } from '@/contexts/tabs'
import { duplicateTab, toggleTabPin } from '@/contexts/tabs/tab-ops'
import { windowApi } from '@/services/window-service'
import { createLogger } from '@/lib/logger'
import { memo, useRef } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'

const log = createLogger('Component:TabContextMenu')

interface TabContextMenuProps {
  /** Tab data */
  tab: Tab
  /** Group ID this tab belongs to */
  groupId: string
  /** Children to wrap */
  children: React.ReactNode
  /** Additional CSS classes for the wrapper element */
  className?: string
}

/**
 * Context menu wrapper that shows a native OS context menu on secondary click
 */
const TabContextMenuComponent = ({
  tab,
  groupId,
  children,
  className
}: TabContextMenuProps): React.JSX.Element => {
  const {
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    dispatch,
    getTabGroupSnapshot
  } = useTabActions()
  const { t } = useT('common')
  const { t: tNotes } = useT('notes')
  const isMenuOpenRef = useRef(false)

  const openContextMenu = async (): Promise<void> => {
    const group = getTabGroupSnapshot(groupId)
    const tabs = group?.tabs ?? []
    const tabIndex = tabs.findIndex((candidate) => candidate.id === tab.id)
    const initialTab = tabIndex !== -1 ? tabs[tabIndex] : tab
    const menuIsPinned = initialTab.isPinned
    const hasOtherTabs = tabs.length > 1
    const hasTabsToRight = tabIndex !== -1 && tabIndex < tabs.length - 1

    const menuItems = [
      { id: 'close', label: t('tabs.contextMenu.close'), accelerator: 'CmdOrCtrl+W' },
      { id: 'close-others', label: t('tabs.contextMenu.closeOthers'), disabled: !hasOtherTabs },
      { id: 'close-right', label: t('tabs.contextMenu.closeToRight'), disabled: !hasTabsToRight },
      { id: 'close-all', label: t('tabs.contextMenu.closeAll') },
      { id: 'sep1', label: '', type: 'separator' as const },
      { id: 'pin', label: menuIsPinned ? t('tabs.unpin') : t('tabs.pin') },
      { id: 'duplicate', label: t('tabs.contextMenu.duplicate') },
      { id: 'sep2', label: '', type: 'separator' as const },
      { id: 'split-right', label: t('tabs.contextMenu.splitRight'), accelerator: 'CmdOrCtrl+\\' },
      { id: 'split-down', label: t('tabs.contextMenu.splitDown') },
      { id: 'sep3', label: '', type: 'separator' as const },
      { id: 'copy-path', label: t('tabs.contextMenu.copyPath') },
      { id: 'reveal', label: t('tabs.contextMenu.revealInSidebar') }
    ]

    const selectedId = await windowApi.showContextMenu(menuItems)
    if (!selectedId) return

    const latestGroup = getTabGroupSnapshot(groupId)
    const latestTab = latestGroup?.tabs.find((candidate) => candidate.id === tab.id)
    if (!latestTab) {
      return
    }

    switch (selectedId) {
      case 'close':
        closeTab(latestTab.id, groupId)
        break
      case 'close-others':
        closeOtherTabs(latestTab.id, groupId)
        break
      case 'close-right':
        closeTabsToRight(latestTab.id, groupId)
        break
      case 'close-all':
        closeAllTabs(groupId)
        break
      case 'pin':
        if (latestTab.isPinned === menuIsPinned) {
          toggleTabPin(dispatch, latestTab, groupId)
        }
        break
      case 'duplicate':
        duplicateTab(dispatch, latestTab, groupId)
        break
      case 'split-right':
        dispatch({
          type: 'MOVE_TAB_TO_NEW_SPLIT',
          payload: { tabId: latestTab.id, fromGroupId: groupId, direction: 'right' }
        })
        break
      case 'split-down':
        dispatch({
          type: 'MOVE_TAB_TO_NEW_SPLIT',
          payload: { tabId: latestTab.id, fromGroupId: groupId, direction: 'down' }
        })
        break
      case 'copy-path':
        try {
          await navigator.clipboard.writeText(latestTab.path)
          toast.success(tNotes('page.toast.pathCopied'))
        } catch (err) {
          log.error('Failed to copy tab path', { tabId: latestTab.id }, err)
          toast.error(tNotes('page.toast.copyPathFailed'))
        }
        break
      case 'reveal':
        window.dispatchEvent(
          new CustomEvent('reveal-in-sidebar', {
            detail: { path: latestTab.path, entityId: latestTab.entityId }
          })
        )
        break
      default:
        break
    }
  }

  const triggerContextMenu = (): void => {
    if (isMenuOpenRef.current) return
    isMenuOpenRef.current = true
    void openContextMenu().finally(() => {
      isMenuOpenRef.current = false
    })
  }

  const handleContextMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    triggerContextMenu()
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      e.preventDefault()
      e.stopPropagation()
      triggerContextMenu()
    }
  }

  return (
    <div
      role="presentation"
      className={className}
      onContextMenu={handleContextMenu}
      onKeyDown={handleKeyDown}
    >
      {children}
    </div>
  )
}

export const TabContextMenu = memo(TabContextMenuComponent)

export default TabContextMenu
