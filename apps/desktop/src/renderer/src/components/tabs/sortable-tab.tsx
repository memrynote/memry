/**
 * Sortable Tab Component
 * Wrapper that enables drag-to-reorder functionality for tabs
 */

import { memo } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Tab } from '@/contexts/tabs/types'
import { RegularTab } from './regular-tab'
import { TabContextMenu } from './tab-context-menu'
import { TabHoverPreview } from './tab-hover-preview'
import { cn } from '@/lib/utils'

interface SortableTabProps {
  /** Tab data */
  tab: Tab
  /** Group ID this tab belongs to */
  groupId: string
  /** Whether this is the active tab */
  isActive: boolean
}

const SortableTabComponent = ({ tab, groupId, isActive }: SortableTabProps): React.JSX.Element => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver } =
    useSortable({
      id: tab.id,
      data: {
        type: 'tab',
        tab,
        groupId
      }
    })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition || 'transform 150ms cubic-bezier(0.25, 1, 0.5, 1)',
    opacity: isDragging ? 0.4 : 1,
    zIndex: isDragging ? 1000 : 'auto'
  }

  return (
    <TabContextMenu
      tab={tab}
      groupId={groupId}
      // The strip's flex-item/@container role moved up to the enter/exit motion
      // wrapper in TabBarWithDrag, which now owns this tab's width.
      className="w-full min-w-0"
    >
      <div
        ref={setNodeRef}
        style={style}
        className={cn(
          'relative w-full min-w-0',
          // Smooth opacity transition when dragging
          'transition-opacity duration-150 ease-out',
          // Enhanced drop indicator with glow effect
          isOver && [
            'before:absolute before:-start-0.5 before:top-2 before:bottom-2',
            'before:w-0.5 before:bg-sidebar-terracotta before:rounded-full'
          ]
        )}
        {...attributes}
        {...listeners}
      >
        <TabHoverPreview tab={tab} disabled={isDragging}>
          <RegularTab
            tab={tab}
            groupId={groupId}
            isActive={isActive}
            className={cn(
              isDragging && 'opacity-40 scale-[0.98]',
              'transition-all duration-150 ease-out'
            )}
          />
        </TabHoverPreview>
      </div>
    </TabContextMenu>
  )
}

export const SortableTab = memo(SortableTabComponent, (prevProps, nextProps) => {
  if (prevProps.groupId !== nextProps.groupId) return false
  if (prevProps.isActive !== nextProps.isActive) return false

  const prevTab = prevProps.tab
  const nextTab = nextProps.tab
  if (prevTab === nextTab) return true
  return (
    prevTab.id === nextTab.id &&
    prevTab.title === nextTab.title &&
    prevTab.type === nextTab.type &&
    prevTab.path === nextTab.path &&
    prevTab.entityId === nextTab.entityId &&
    prevTab.icon === nextTab.icon &&
    prevTab.emoji === nextTab.emoji &&
    prevTab.iconColor === nextTab.iconColor &&
    prevTab.isPreview === nextTab.isPreview &&
    prevTab.isModified === nextTab.isModified &&
    prevTab.isPinned === nextTab.isPinned &&
    prevTab.isDeleted === nextTab.isDeleted
  )
})

export default SortableTab
