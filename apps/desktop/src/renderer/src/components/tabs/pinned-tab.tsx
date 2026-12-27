/**
 * Pinned Tab Component
 * Compact icon-only tab for pinned items
 */

import { memo, useCallback } from 'react'
import type { Tab } from '@/contexts/tabs/types'
import { useTabActions } from '@/contexts/tabs'
import { TabIcon } from './tab-icon'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useT } from '@memry/i18n/renderer'

interface PinnedTabProps {
  /** Tab data */
  tab: Tab
  /** Group ID this tab belongs to */
  groupId: string
  /** Whether this is the active tab */
  isActive: boolean
  /** Additional CSS classes */
  className?: string
}

/**
 * Pinned tab component - compact icon-only display
 */
const PinnedTabComponent = ({
  tab,
  groupId,
  isActive,
  className
}: PinnedTabProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('common')
  const { setActiveTab, closeTab } = useTabActions()

  const handleClick = useCallback((): void => {
    setActiveTab(tab.id, groupId)
  }, [setActiveTab, tab.id, groupId])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      if (e.key === 'Enter' && e.target === e.currentTarget) setActiveTab(tab.id, groupId)
    },
    [setActiveTab, tab.id, groupId]
  )

  const handleMouseDown = useCallback(
    (e: React.MouseEvent): void => {
      // Middle-click to close (even pinned tabs)
      if (e.button === 1) {
        e.preventDefault()
        closeTab(tab.id, groupId)
      }
    },
    [closeTab, tab.id, groupId]
  )

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={cn(
            'relative flex items-center justify-center',
            'w-9 h-9 pt-0.5 cursor-pointer',
            'select-none',
            'border-e border-e-border/40',
            'border-b-2',
            'transition-colors duration-150 ease-out',

            isActive
              ? ['bg-background', 'border-b-sidebar-terracotta']
              : ['bg-transparent', 'border-b-transparent', 'hover:bg-foreground/[0.03]'],

            className
          )}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          onMouseDown={handleMouseDown}
          role="tab"
          aria-selected={isActive}
          tabIndex={isActive ? 0 : -1}
          data-tab-id={tab.id}
          data-group-id={groupId}
          data-pinned="true"
        >
          {/* Icon with smooth color transition */}
          <TabIcon
            type={tab.type}
            icon={tab.icon}
            emoji={tab.emoji}
            iconColor={tab.iconColor}
            entityId={tab.entityId}
            className={cn(
              'w-4 h-4 transition-colors duration-150',
              isActive ? 'text-foreground' : 'text-text-tertiary hover:text-text-secondary'
            )}
          />

          {/* Modified indicator with pulse animation */}
          {tab.isModified && (
            <div
              className={cn(
                'absolute top-1 end-1',
                'w-1.5 h-1.5 rounded-full',
                'bg-tint',
                'animate-pulse'
              )}
              aria-label={tPhaseF('phaseF.componentsTabsPinnedTab.unsavedChanges')}
            />
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        className="text-xs px-2.5 py-1.5 font-medium bg-primary text-primary-foreground border-0"
      >
        <div className="flex items-center gap-1.5">
          <span>{tab.title}</span>
          {tab.isModified && (
            <span className="text-muted-foreground">
              ({tPhaseF('phaseF.componentsTabsPinnedTab.unsaved')}
            </span>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

export const PinnedTab = memo(PinnedTabComponent, (prevProps, nextProps) => {
  if (prevProps.groupId !== nextProps.groupId) return false
  if (prevProps.isActive !== nextProps.isActive) return false
  if (prevProps.className !== nextProps.className) return false

  const prevTab = prevProps.tab
  const nextTab = nextProps.tab
  if (prevTab === nextTab) return true
  return (
    prevTab.id === nextTab.id &&
    prevTab.title === nextTab.title &&
    prevTab.type === nextTab.type &&
    prevTab.entityId === nextTab.entityId &&
    prevTab.icon === nextTab.icon &&
    prevTab.emoji === nextTab.emoji &&
    prevTab.iconColor === nextTab.iconColor &&
    prevTab.isModified === nextTab.isModified &&
    prevTab.isPinned === nextTab.isPinned &&
    prevTab.isDeleted === nextTab.isDeleted
  )
})

export default PinnedTab
