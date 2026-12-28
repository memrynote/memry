/**
 * Tab Bar with Drag Support
 * Tab bar container with drag-to-reorder functionality
 * Uses parent DndContext from SplitViewContainer for cross-panel dragging
 */

import { memo, useRef, useState, useLayoutEffect, useCallback, useSyncExternalStore } from 'react'
import { AnimatePresence, LazyMotion, domAnimation, m, useReducedMotionConfig } from 'motion/react'
import { useDndContext } from '@dnd-kit/core'
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable'
import { ChevronLeft, ChevronRight, LayoutAlignRightIcon } from '@/lib/icons'
import { useDayPanel } from '@/contexts/day-panel-context'
import { useTabGroup } from '@/contexts/tabs'
import type { Tab, TabGroup } from '@/contexts/tabs/types'
import { SortableTab } from './sortable-tab'
import { PinnedTab } from './pinned-tab'
import { TabBarAction } from './tab-bar-action'
import { NewTabMenu } from './new-tab-menu'
import { TabBarContextMenu } from './tab-bar-context-menu'
import { TabContextMenu } from './tab-context-menu'
import { cn } from '@/lib/utils'
import { scrollBehavior } from '@/lib/scroll-behavior'
import { useT } from '@memry/i18n/renderer'

const REDUCED_TRANSITION = { duration: 0 } as const
const TAB_ENTER_TRANSITION = { duration: 0.16, ease: 'easeOut' as const }
const TAB_EXIT_TRANSITION = { duration: 0.13, ease: 'easeIn' as const }

const PINNED_INITIAL = { width: 0, opacity: 0 } as const
const PINNED_ANIMATE = { width: 36, opacity: 1, transition: TAB_ENTER_TRANSITION } as const
const PINNED_ANIMATE_REDUCED = { width: 36, opacity: 1, transition: REDUCED_TRANSITION } as const
const PINNED_EXIT = { width: 0, opacity: 0, transition: TAB_EXIT_TRANSITION } as const
const PINNED_EXIT_REDUCED = { width: 0, opacity: 0, transition: REDUCED_TRANSITION } as const

const REGULAR_INITIAL = { maxWidth: 0, minWidth: '0px', opacity: 0 } as const
const REGULAR_ANIMATE = {
  maxWidth: 240,
  minWidth: '52px',
  opacity: 1,
  transition: TAB_ENTER_TRANSITION
} as const
const REGULAR_ANIMATE_REDUCED = {
  maxWidth: 240,
  minWidth: '52px',
  opacity: 1,
  transition: REDUCED_TRANSITION
} as const
const REGULAR_EXIT = {
  maxWidth: 0,
  minWidth: '0px',
  opacity: 0,
  transition: TAB_EXIT_TRANSITION
} as const
const REGULAR_EXIT_REDUCED = {
  maxWidth: 0,
  minWidth: '0px',
  opacity: 0,
  transition: REDUCED_TRANSITION
} as const

function areTabsVisuallyEqual(prevTab: Tab, nextTab: Tab): boolean {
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
}

interface ActiveTabStore {
  getActiveTabId: () => string | null
  setActiveTabId: (nextId: string | null) => void
  subscribeTab: (tabId: string, listener: () => void) => () => void
}

/**
 * Per-tab-bar active-tab store notifying only the two tabs whose active state
 * flipped (previous active and newly active). Keeps `<AnimatePresence>` and
 * `<SortableContext>` out of the active-tab-switch render path so switching
 * tabs does not re-render N motion PresenceChild wrappers.
 */
function createActiveTabStore(initialActiveTabId: string | null): ActiveTabStore {
  let activeTabId = initialActiveTabId
  const listenersByTab = new Map<string, Set<() => void>>()

  const notifyTab = (tabId: string | null): void => {
    if (!tabId) return
    const listeners = listenersByTab.get(tabId)
    if (!listeners) return
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    getActiveTabId: () => activeTabId,
    setActiveTabId: (nextId: string | null) => {
      if (nextId === activeTabId) return
      const prevId = activeTabId
      activeTabId = nextId
      notifyTab(prevId)
      notifyTab(nextId)
    },
    subscribeTab: (tabId: string, listener: () => void) => {
      let listeners = listenersByTab.get(tabId)
      if (!listeners) {
        listeners = new Set()
        listenersByTab.set(tabId, listeners)
      }
      listeners.add(listener)
      return () => {
        const current = listenersByTab.get(tabId)
        if (!current) return
        current.delete(listener)
        if (current.size === 0) {
          listenersByTab.delete(tabId)
        }
      }
    }
  }
}

function useIsTabActiveInStrip(store: ActiveTabStore, tabId: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribeTab(tabId, onStoreChange),
    [store, tabId]
  )
  const getSnapshot = useCallback(() => store.getActiveTabId() === tabId, [store, tabId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function areTabListsVisuallyEqual(prev: Tab[], next: Tab[]): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    if (!areTabsVisuallyEqual(prev[i], next[i])) return false
  }
  return true
}

interface TabPartition {
  sourceGroup: TabGroup | null
  pinnedTabs: Tab[]
  regularTabs: Tab[]
  regularTabIds: string[]
}

function partitionGroupTabs(group: TabGroup | null): TabPartition {
  const pinnedTabs: Tab[] = []
  const regularTabs: Tab[] = []
  const regularTabIds: string[] = []
  if (group) {
    for (const tab of group.tabs) {
      if (tab.isPinned) {
        pinnedTabs.push(tab)
      } else {
        regularTabs.push(tab)
        regularTabIds.push(tab.id)
      }
    }
  }
  return { sourceGroup: group, pinnedTabs, regularTabs, regularTabIds }
}

function stabilizeTabPartition(prev: TabPartition, group: TabGroup | null): TabPartition {
  const next = partitionGroupTabs(group)
  const pinnedTabs = areTabListsVisuallyEqual(prev.pinnedTabs, next.pinnedTabs)
    ? prev.pinnedTabs
    : next.pinnedTabs
  const regularTabs = areTabListsVisuallyEqual(prev.regularTabs, next.regularTabs)
    ? prev.regularTabs
    : next.regularTabs
  const regularTabIds =
    prev.regularTabIds.length === next.regularTabIds.length &&
    next.regularTabIds.every((id, i) => prev.regularTabIds[i] === id)
      ? prev.regularTabIds
      : next.regularTabIds
  return { sourceGroup: group, pinnedTabs, regularTabs, regularTabIds }
}

interface PinnedTabItemProps {
  tab: Tab
  groupId: string
  activeTabStore: ActiveTabStore
  prefersReducedMotion: boolean
}

const PinnedTabItem = memo(
  function PinnedTabItem({
    tab,
    groupId,
    activeTabStore,
    prefersReducedMotion
  }: PinnedTabItemProps): React.JSX.Element {
    const isActive = useIsTabActiveInStrip(activeTabStore, tab.id)
    return (
      <m.div
        className="overflow-hidden"
        initial={PINNED_INITIAL}
        animate={prefersReducedMotion ? PINNED_ANIMATE_REDUCED : PINNED_ANIMATE}
        exit={prefersReducedMotion ? PINNED_EXIT_REDUCED : PINNED_EXIT}
      >
        <TabContextMenu tab={tab} groupId={groupId}>
          <PinnedTab tab={tab} groupId={groupId} isActive={isActive} />
        </TabContextMenu>
      </m.div>
    )
  },
  (prev, next) =>
    prev.groupId === next.groupId &&
    prev.activeTabStore === next.activeTabStore &&
    prev.prefersReducedMotion === next.prefersReducedMotion &&
    areTabsVisuallyEqual(prev.tab, next.tab)
)

const PinnedTabStrip = memo(function PinnedTabStrip({
  pinnedTabs,
  groupId,
  activeTabStore,
  prefersReducedMotion
}: {
  pinnedTabs: Tab[]
  groupId: string
  activeTabStore: ActiveTabStore
  prefersReducedMotion: boolean
}): React.JSX.Element {
  return (
    <AnimatePresence initial={false}>
      {pinnedTabs.map((tab) => (
        <PinnedTabItem
          key={tab.id}
          tab={tab}
          groupId={groupId}
          activeTabStore={activeTabStore}
          prefersReducedMotion={prefersReducedMotion}
        />
      ))}
    </AnimatePresence>
  )
})

interface RegularTabItemProps {
  tab: Tab
  groupId: string
  activeTabStore: ActiveTabStore
  prefersReducedMotion: boolean
  onRevealTab: (tabId: string) => void
}

const RegularTabItem = memo(
  function RegularTabItem({
    tab,
    groupId,
    activeTabStore,
    prefersReducedMotion,
    onRevealTab
  }: RegularTabItemProps): React.JSX.Element {
    const isActive = useIsTabActiveInStrip(activeTabStore, tab.id)
    const handleAnimationComplete = useCallback(() => {
      onRevealTab(tab.id)
    }, [onRevealTab, tab.id])

    return (
      <m.div
        className="no-drag @container flex-[1_1_var(--tab-w-max)] overflow-hidden"
        // minWidth needs explicit px strings: motion's px value map covers
        // maxWidth but not minWidth, so a bare 52 is written unitless,
        // rejected by CSS, and the tab is left with min-width 0 — it then
        // compresses forever instead of stopping at icon-only and scrolling.
        // Under reduced motion the tab mounts at full size: motion finishes a
        // 0s animation without tracking it, so onAnimationComplete fires before
        // the tab grows and the reveal below never sees it clipped.
        initial={prefersReducedMotion ? false : REGULAR_INITIAL}
        animate={prefersReducedMotion ? REGULAR_ANIMATE_REDUCED : REGULAR_ANIMATE}
        exit={prefersReducedMotion ? REGULAR_EXIT_REDUCED : REGULAR_EXIT}
        onAnimationComplete={handleAnimationComplete}
      >
        <SortableTab tab={tab} groupId={groupId} isActive={isActive} />
      </m.div>
    )
  },
  (prev, next) =>
    prev.groupId === next.groupId &&
    prev.activeTabStore === next.activeTabStore &&
    prev.prefersReducedMotion === next.prefersReducedMotion &&
    prev.onRevealTab === next.onRevealTab &&
    areTabsVisuallyEqual(prev.tab, next.tab)
)

const RegularTabStrip = memo(function RegularTabStrip({
  regularTabs,
  regularTabIds,
  groupId,
  activeTabStore,
  prefersReducedMotion,
  onRevealTab
}: {
  regularTabs: Tab[]
  regularTabIds: string[]
  groupId: string
  activeTabStore: ActiveTabStore
  prefersReducedMotion: boolean
  onRevealTab: (tabId: string) => void
}): React.JSX.Element {
  return (
    <SortableContext items={regularTabIds} strategy={horizontalListSortingStrategy}>
      {/* The motion wrapper is the strip's flex item and the @container the
        tab's compression tiers query against (moved off SortableTab).
        Width animates through the min/max clamps so the flex share
        sweeps open on enter and shut on exit while neighbours reflow. */}
      <AnimatePresence initial={false}>
        {regularTabs.map((tab) => (
          <RegularTabItem
            key={tab.id}
            tab={tab}
            groupId={groupId}
            activeTabStore={activeTabStore}
            prefersReducedMotion={prefersReducedMotion}
            onRevealTab={onRevealTab}
          />
        ))}
      </AnimatePresence>
    </SortableContext>
  )
})

interface TabBarWithDragProps {
  /** ID of the tab group to display */
  groupId: string
  /** Whether this tab bar should reserve space for the fixed day panel */
  reserveDayPanelSpace?: boolean
  /** Whether this tab bar is the top-right one that shows the day-panel toggle */
  showDayPanelToggle?: boolean
  /** Whether this is the top-start tab bar that hosts the window controls while the sidebar is collapsed */
  reserveWindowControls?: boolean
  /** Whether this tab bar touches the window top; it sits in the title row while the sidebar is collapsed (main.css) */
  inTitleRow?: boolean
  /** Additional CSS classes */
  className?: string
}

/** Vertical wheel scrolls the strip horizontally, like Chrome */
const handleWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
  e.currentTarget.scrollLeft += e.deltaY
}

/**
 * Is the tab already fully inside the strip's visible area?
 * The chevron gutters are inline padding on the strip, so they are subtracted —
 * a tab sitting under a chevron does not count as visible. Physical sides are
 * used because that is what the rects report in both LTR and RTL.
 */
const isTabFullyVisible = (strip: HTMLElement, tabEl: Element): boolean => {
  const stripRect = strip.getBoundingClientRect()
  const tabRect = tabEl.getBoundingClientRect()
  const style = getComputedStyle(strip)
  const visibleLeft = stripRect.left + (parseFloat(style.paddingLeft) || 0)
  const visibleRight = stripRect.right - (parseFloat(style.paddingRight) || 0)
  return tabRect.left >= visibleLeft - 1 && tabRect.right <= visibleRight + 1
}

/**
 * A new tab enters at width 0 and grows, so the scroll that follows its
 * activation lands while it is still a sliver; at full width it sits past the
 * end edge. Called once its enter animation finishes to settle it into view.
 */
const revealTabIfClipped = (strip: HTMLElement | null, tabId: string): void => {
  const tabEl = strip?.querySelector(`[data-tab-id="${CSS.escape(tabId)}"]`)
  if (!strip || !tabEl || isTabFullyVisible(strip, tabEl)) return
  tabEl.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: scrollBehavior() })
}

/**
 * Tab bar with drag-to-reorder support and context menu
 * DndContext is provided by SplitViewContainer for cross-panel support
 */
export const TabBarWithDrag = ({
  groupId,
  reserveDayPanelSpace = true,
  showDayPanelToggle = true,
  reserveWindowControls = true,
  inTitleRow = true,
  className
}: TabBarWithDragProps): React.JSX.Element | null => {
  const { t: tPhaseF } = useT('common')
  const group = useTabGroup(groupId)

  // Tab enter/exit animation (#1368 deleted the never-wired variants; this is
  // the wired version). Kept fast so the strip never feels laggy, and skipped
  // entirely under reduced motion: the OS query or the app's Reduce motion
  // setting, which app-managers.tsx passes to <MotionConfig reducedMotion>.
  const prefersReducedMotion = Boolean(useReducedMotionConfig())
  const {
    toggle: toggleDayPanel,
    isOpen: isDayPanelOpen,
    isResizing: isDayPanelResizing,
    getWidth: getDayPanelWidth,
    subscribeWidth: subscribeDayPanelWidth
  } = useDayPanel()
  const shouldReserveDayPanelSpace = reserveDayPanelSpace && isDayPanelOpen
  const tabBarRef = useRef<HTMLDivElement>(null)
  const hasGroup = Boolean(group)

  useLayoutEffect(() => {
    if (!hasGroup) return undefined
    const el = tabBarRef.current
    if (!el) return undefined
    if (!shouldReserveDayPanelSpace) {
      el.style.marginInlineEnd = '0px'
      return undefined
    }
    const sync = (width: number): void => {
      el.style.marginInlineEnd = `${width}px`
    }
    sync(getDayPanelWidth())
    return subscribeDayPanelWidth(sync)
  }, [hasGroup, shouldReserveDayPanelSpace, getDayPanelWidth, subscribeDayPanelWidth])
  // Only the top-right tab bar shows the day-panel toggle (and reserves room for it).
  // It owns the window's top-end corner while the panel is closed, so it also
  // clears the Windows caption buttons (--caption-reserve-end, 0 elsewhere).
  const showDayPanelToggleButton = !isDayPanelOpen && showDayPanelToggle

  // Scroll state — "start"/"end" are logical, so the math holds in RTL where
  // scrollLeft counts down from 0
  const scrollRef = useRef<HTMLDivElement>(null)
  const [canScrollToStart, setCanScrollToStart] = useState(false)
  const [canScrollToEnd, setCanScrollToEnd] = useState(false)
  const isOverflowing = canScrollToStart || canScrollToEnd

  // A tab being dragged owns the scroll position — dnd-kit runs its own autoscroll
  const { active: activeDragItem } = useDndContext()

  // Check scroll state - must be before early return (rules of hooks)
  const checkScroll = useCallback(() => {
    if (!scrollRef.current) return
    const { scrollLeft, scrollWidth, clientWidth } = scrollRef.current
    const offset = Math.abs(scrollLeft)
    setCanScrollToStart(offset > 1)
    setCanScrollToEnd(offset + clientWidth < scrollWidth - 1)
  }, [])

  // Single-pass partition for pinned and regular tabs. Retains the previous
  // array references when only activeTabId / lastAccessedAt changed so memoized
  // strips skip re-rendering `<AnimatePresence>` and `<SortableContext>` across N tabs.
  const [partition, setPartition] = useState<TabPartition>(() => partitionGroupTabs(group))
  const resolvedPartition =
    partition.sourceGroup === group ? partition : stabilizeTabPartition(partition, group)
  if (partition.sourceGroup !== group) {
    setPartition(resolvedPartition)
  }
  const { pinnedTabs, regularTabs, regularTabIds } = resolvedPartition

  const regularTabsLength = regularTabs.length
  const activeTabId = group?.activeTabId ?? null

  const [activeTabStore] = useState(() => createActiveTabStore(activeTabId))
  useLayoutEffect(() => {
    activeTabStore.setActiveTabId(activeTabId)
  }, [activeTabStore, activeTabId])

  const activeTabIdRef = useRef(activeTabId)
  const activeDragItemRef = useRef(activeDragItem)
  useLayoutEffect(() => {
    activeTabIdRef.current = activeTabId
    activeDragItemRef.current = activeDragItem
  }, [activeTabId, activeDragItem])

  const handleRevealTab = useCallback((tabId: string) => {
    if (tabId === activeTabIdRef.current && !activeDragItemRef.current) {
      revealTabIfClipped(scrollRef.current, tabId)
    }
  }, [])

  // Set up scroll listener - must be before early return (rules of hooks)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined

    checkScroll()
    el.addEventListener('scroll', checkScroll, { passive: true })

    const resizeObserver = new ResizeObserver(checkScroll)
    resizeObserver.observe(el)

    return () => {
      el.removeEventListener('scroll', checkScroll)
      resizeObserver.disconnect()
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- length/scroll flags re-run the measurement and keep-visible logic (see comment)
  }, [checkScroll, regularTabsLength])

  // Keep the active tab visible — without this the strip stays pinned at the start
  // and a newly opened (or newly activated) tab sits past the end edge.
  // Re-runs on the chevron gutters too: they widen the scroll content one render
  // after the scroll fires, which would push the tab back out of view. Those
  // follow-up runs used to fire a second and third smooth scrollIntoView for the
  // same activation, restarting the animation mid-flight; they now only re-scroll
  // when the resized gutters actually pushed the tab out of the strip.
  const scrolledTabIdRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!activeTabId || activeDragItem) return
    const strip = scrollRef.current
    const tabEl = strip?.querySelector(`[data-tab-id="${CSS.escape(activeTabId)}"]`)
    if (!strip || !tabEl) return
    if (scrolledTabIdRef.current === activeTabId && isTabFullyVisible(strip, tabEl)) return
    scrolledTabIdRef.current = activeTabId
    // scrollIntoView is not implemented in jsdom
    tabEl.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: scrollBehavior() })
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- length/scroll flags re-run the measurement and keep-visible logic (see comment)
  }, [activeTabId, regularTabsLength, activeDragItem, canScrollToStart, canScrollToEnd])

  // If group doesn't exist, don't render (after all hooks)
  if (!group) return null

  // Scroll handlers — scrollLeft runs negative in RTL, so flip the delta with the direction
  const scrollByLogical = (distance: number): void => {
    const el = scrollRef.current
    if (!el) return
    const sign = getComputedStyle(el).direction === 'rtl' ? -1 : 1
    el.scrollBy({ left: distance * sign, behavior: scrollBehavior() })
  }

  const scrollToStart = (): void => scrollByLogical(-200)
  const scrollToEnd = (): void => scrollByLogical(200)

  return (
    // Same LazyMotion bundle the sidebar tree loads — `m.` components need the
    // feature set in context, and the two surfaces share the one chunk.
    <LazyMotion features={domAnimation}>
      <TabBarContextMenu groupId={groupId}>
        <div
          ref={tabBarRef}
          className={cn(
            'drag-region flex items-end shrink-0',
            'bg-transparent',
            'relative',
            'border-b border-border',
            isDayPanelResizing
              ? 'transition-[padding-inline-start] duration-200 ease-linear'
              : 'transition-[padding-inline-start,margin-inline-end] duration-200 ease-linear',
            className
          )}
          style={{
            marginInlineEnd: shouldReserveDayPanelSpace ? `${getDayPanelWidth()}px` : 0,
            paddingInlineEnd: showDayPanelToggleButton ? 'var(--caption-reserve-end)' : undefined
          }}
          role="tablist"
          aria-label={tPhaseF('phaseF.componentsTabsTabBarWithDrag.openTabs')}
          aria-orientation="horizontal"
          data-group-id={groupId}
          data-reserve-window-controls={reserveWindowControls || undefined}
          data-title-row={inTitleRow || undefined}
        >
          {/* Pinned tabs section (not in sortable context) */}
          {pinnedTabs.length > 0 && (
            <>
              <div className="no-drag flex items-end px-1.5 gap-0.5 pb-0">
                <PinnedTabStrip
                  pinnedTabs={pinnedTabs}
                  groupId={groupId}
                  activeTabStore={activeTabStore}
                  prefersReducedMotion={prefersReducedMotion}
                />
              </div>

              {/* Divider */}
              <div className="w-px h-5 bg-border mx-1 mb-2" />
            </>
          )}

          {/* Scroll to start button */}
          {canScrollToStart && (
            <button
              type="button"
              onClick={scrollToStart}
              className={cn(
                'no-drag',
                'flex items-center justify-center w-7 h-[calc(100%-4px)]',
                'bg-gradient-to-r from-muted/95 via-muted/70 to-transparent',
                'hover:from-surface-active/95',
                'transition-all duration-150 ease-out z-20',
                'absolute start-0 bottom-px'
              )}
              aria-label={tPhaseF('phaseF.componentsTabsTabBarWithDrag.scrollTabsLeft')}
            >
              <ChevronLeft className="w-3.5 h-3.5 text-text-tertiary hover:text-foreground transition-colors rtl:rotate-180" />
            </button>
          )}

          {/* Regular tabs section (sortable) — tabs are direct flex children so they
            share the strip evenly and overflow it once they hit their min width */}
          <div
            ref={scrollRef}
            onWheel={handleWheel}
            data-testid="tab-strip"
            className={cn(
              'flex-1 flex items-end gap-0.5 px-1 pb-0 overflow-x-auto',
              // Wheel scrolling assigns scrollLeft directly, which the CSS property
              // animates — so that one still needs the CSS-side gate.
              'scroll-smooth motion-reduce:scroll-auto',
              'scrollbar-none [&::-webkit-scrollbar]:hidden',
              '[-ms-overflow-style:none] [scrollbar-width:none]',
              // Title row: the first tab starts flush with the surface divider below it.
              inTitleRow && 'ps-0',
              canScrollToStart && 'ps-7',
              canScrollToEnd && 'pe-7'
            )}
          >
            <RegularTabStrip
              regularTabs={regularTabs}
              regularTabIds={regularTabIds}
              groupId={groupId}
              activeTabStore={activeTabStore}
              prefersReducedMotion={prefersReducedMotion}
              onRevealTab={handleRevealTab}
            />

            {/* New tab — inline after last tab, Chrome-style. Once the strip overflows
              it is pinned outside the scroller instead, so it stays reachable. */}
            {!isOverflowing && (
              <div className="no-drag flex items-center shrink-0 px-1 self-center">
                <NewTabMenu groupId={groupId} />
              </div>
            )}
          </div>

          {/* Scroll to end button */}
          {canScrollToEnd && (
            <button
              type="button"
              onClick={scrollToEnd}
              className={cn(
                'no-drag',
                'flex items-center justify-center w-7 h-[calc(100%-4px)]',
                'bg-gradient-to-l from-muted/95 via-muted/70 to-transparent',
                'hover:from-surface-active/95',
                'transition-all duration-150 ease-out z-20',
                'absolute bottom-px'
              )}
              // Clears the pinned new-tab button (36px), plus the day-panel toggle (48px)
              // and the caption buttons: absolute offsets ignore the bar's padding.
              style={{
                insetInlineEnd: showDayPanelToggleButton
                  ? 'calc(84px + var(--caption-reserve-end))'
                  : '36px'
              }}
              aria-label={tPhaseF('phaseF.componentsTabsTabBarWithDrag.scrollTabsRight')}
            >
              <ChevronRight className="w-3.5 h-3.5 text-text-tertiary hover:text-foreground transition-colors rtl:rotate-180" />
            </button>
          )}

          {/* New tab — pinned past the scroller while the strip overflows */}
          {isOverflowing && (
            <div className="no-drag flex items-center shrink-0 px-1 self-center">
              <NewTabMenu groupId={groupId} />
            </div>
          )}

          {/* Tab actions */}
          {showDayPanelToggleButton && (
            <div className="no-drag ms-auto flex items-center gap-1 self-center pe-[13px] ps-2">
              <TabBarAction
                icon={<LayoutAlignRightIcon className="w-4 h-4 transition-colors duration-150" />}
                tooltip={tPhaseF('phaseF.componentsTabsTabBarWithDrag.dayPanel')}
                onClick={toggleDayPanel}
              />
            </div>
          )}
        </div>
      </TabBarContextMenu>
    </LazyMotion>
  )
}

export default TabBarWithDrag
