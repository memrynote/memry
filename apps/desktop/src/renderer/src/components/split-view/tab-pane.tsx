import { useLayoutEffect, useRef } from 'react'
import { useTabActions, useTabGroup } from '@/contexts/tabs'
import { useDayPanel } from '@/contexts/day-panel-context'
import { TabBarWithDrag } from '@/components/tabs'
import { TabContent } from './tab-content'
import { EmptyPaneState } from './empty-pane-state'
import { cn } from '@/lib/utils'

interface TabPaneProps {
  groupId: string
  isActive: boolean
  className?: string
}

export const TabPane = ({
  groupId,
  isActive,
  className
}: TabPaneProps): React.JSX.Element | null => {
  const { dispatch } = useTabActions()
  const group = useTabGroup(groupId)
  const {
    isOpen: isDayPanelOpen,
    isResizing: dayPanelResizing,
    getWidth: getDayPanelWidth,
    subscribeWidth: subscribeDayPanelWidth
  } = useDayPanel()
  const contentRef = useRef<HTMLDivElement>(null)
  const hasGroup = Boolean(group)

  useLayoutEffect(() => {
    if (!hasGroup) return undefined
    const el = contentRef.current
    if (!el) return undefined
    if (!isDayPanelOpen) {
      el.style.marginInlineEnd = '0px'
      return undefined
    }
    const sync = (width: number): void => {
      el.style.marginInlineEnd = `${width}px`
    }
    sync(getDayPanelWidth())
    return subscribeDayPanelWidth(sync)
  }, [hasGroup, isDayPanelOpen, getDayPanelWidth, subscribeDayPanelWidth])

  if (!group) return null

  const activeTab = group.tabs.find((t) => t.id === group.activeTabId)

  const handleFocus = (): void => {
    if (!isActive) {
      dispatch({ type: 'SET_ACTIVE_GROUP', payload: { groupId } })
    }
  }

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer-only wrapper; keyboard access is provided by the focusable children
    <div
      className={cn('flex flex-col h-full w-full', className)}
      onClick={handleFocus}
      data-testid="tab-pane"
      data-pane-id={groupId}
      data-pane-active={isActive}
    >
      <TabBarWithDrag groupId={groupId} />

      <div
        ref={contentRef}
        className={cn(
          'flex-1 overflow-hidden',
          !dayPanelResizing && 'transition-[margin] duration-200 ease-linear'
        )}
        style={{ marginInlineEnd: isDayPanelOpen ? `${getDayPanelWidth()}px` : 0 }}
      >
        {activeTab ? (
          <TabContent tab={activeTab} groupId={groupId} />
        ) : (
          <EmptyPaneState groupId={groupId} />
        )}
      </div>
    </div>
  )
}

export default TabPane
