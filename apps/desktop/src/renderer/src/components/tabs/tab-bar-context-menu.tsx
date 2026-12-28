/**
 * Tab Bar Context Menu
 * Right-click context menu for empty tab bar area
 */

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTabActions } from '@/contexts/tabs'
import { useT } from '@memry/i18n/renderer'

interface TabBarContextMenuProps {
  /** Group ID for this tab bar */
  groupId: string
  /** Children to wrap */
  children: React.ReactNode
}

/**
 * Context menu for tab bar empty area (new tab, close all, etc.)
 */
export const TabBarContextMenu = ({
  groupId,
  children
}: TabBarContextMenuProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('common')
  const { openTab, closeAllTabs } = useTabActions()

  // Handlers
  const handleNewTab = (): void => {
    openTab(
      {
        type: 'inbox',
        title: 'Inbox',
        icon: 'inbox',
        path: '/inbox',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      },
      { groupId }
    )
  }

  const handleCloseAll = (): void => {
    closeAllTabs(groupId)
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onClick={handleNewTab}>
          New Tab
          <ContextMenuShortcut>⌘T</ContextMenuShortcut>
        </ContextMenuItem>

        <ContextMenuSeparator />

        <ContextMenuItem onClick={handleCloseAll}>
          {tPhaseF('phaseF.componentsTabsTabBarContextMenu.closeAllTabs')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export default TabBarContextMenu
