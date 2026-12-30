import {
  elementScroll,
  observeElementRect,
  type Rect,
  type VirtualItem,
  type Virtualizer
} from '@tanstack/react-virtual'
import type { TimelineGroup, TimelineRow } from './timeline-model'
import type { AnchorRect } from './types'

/** Matches `h-10` on `TimelineGroupHeader`. */
export const TIMELINE_GROUP_HEADER_HEIGHT = 40
export const TIMELINE_ROW_HEIGHT = 32
export const TIMELINE_OVERSCAN = 8
/** Fallback viewport height used before layout settles or in non-layout DOMs (jsdom). */
export const TIMELINE_FALLBACK_VIEWPORT_HEIGHT = 800
export const TIMELINE_INITIAL_RECT: Rect = {
  width: 0,
  height: TIMELINE_FALLBACK_VIEWPORT_HEIGHT
}

export type TimelineVirtualItem =
  | {
      kind: 'group-header'
      key: string
      groupKey: string
      group: TimelineGroup
      collapsed: boolean
    }
  | {
      kind: 'row'
      key: string
      groupKey: string
      group: TimelineGroup
      row: TimelineRow
    }

export interface TimelineVirtualModel {
  items: TimelineVirtualItem[]
  visibleRows: TimelineRow[]
  rowVirtualIndex: Map<string, number>
  rowIndexByKey: Map<string, number>
  taskRowCount: number
  eventRowCount: number
}

export interface VirtualGroupEntry {
  item: TimelineVirtualItem
  /** 1-based WAI-ARIA `aria-rowindex` in the full virtualized grid. */
  rowIndex: number
}

export interface VirtualGroupRun {
  group: TimelineGroup
  items: VirtualGroupEntry[]
}

export function buildTimelineVirtualModel(
  groups: readonly TimelineGroup[],
  collapsed: ReadonlySet<string>,
  foldedParents: ReadonlySet<string>
): TimelineVirtualModel {
  const items: TimelineVirtualItem[] = []
  const visibleRows: TimelineRow[] = []
  const rowVirtualIndex = new Map<string, number>()
  const rowIndexByKey = new Map<string, number>()
  let taskRowCount = 0
  let eventRowCount = 0

  for (const group of groups) {
    if (group.key === 'events') eventRowCount = group.rows.length
    for (const row of group.rows) {
      if (row.type === 'task') taskRowCount += 1
    }

    const isCollapsed = collapsed.has(group.key)
    if (group.heading.kind !== 'all') {
      items.push({
        kind: 'group-header',
        key: `header:${group.key}`,
        groupKey: group.key,
        group,
        collapsed: isCollapsed
      })
    }

    if (isCollapsed) continue

    for (const row of group.rows) {
      if (row.type === 'task' && row.depth === 1 && foldedParents.has(row.task.parentId ?? '')) {
        continue
      }
      rowVirtualIndex.set(row.key, items.length)
      rowIndexByKey.set(row.key, visibleRows.length)
      visibleRows.push(row)
      items.push({
        kind: 'row',
        key: row.key,
        groupKey: group.key,
        group,
        row
      })
    }
  }

  return {
    items,
    visibleRows,
    rowVirtualIndex,
    rowIndexByKey,
    taskRowCount,
    eventRowCount
  }
}

export function estimateTimelineItemSize(item: TimelineVirtualItem | undefined): number {
  return item?.kind === 'group-header' ? TIMELINE_GROUP_HEADER_HEIGHT : TIMELINE_ROW_HEIGHT
}

export function groupVirtualSlice(
  virtualItems: readonly VirtualItem[],
  flatItems: readonly TimelineVirtualItem[]
): VirtualGroupRun[] {
  const runs: VirtualGroupRun[] = []
  for (const vItem of virtualItems) {
    const item = flatItems[vItem.index]
    if (!item) continue
    const entry: VirtualGroupEntry = { item, rowIndex: vItem.index + 1 }
    const last = runs[runs.length - 1]
    if (last && last.group.key === item.groupKey) {
      last.items.push(entry)
    } else {
      runs.push({ group: item.group, items: [entry] })
    }
  }
  return runs
}

/**
 * Wraps TanStack Virtual's rect observer with a non-zero fallback height so
 * initial paint and jsdom tests mount the first viewport window instead of
 * collapsing to 0 rows when `offsetHeight` is 0.
 */
export function observeTimelineRect(
  instance: Virtualizer<HTMLDivElement, Element>,
  cb: (rect: Rect) => void
): (() => void) | undefined {
  return observeElementRect(instance, (rect) => {
    cb(rect.height > 0 ? rect : { width: rect.width, height: TIMELINE_FALLBACK_VIEWPORT_HEIGHT })
  })
}

export function rowDomId(key: string): string {
  return `timeline-row-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

export function isInteractiveTarget(target: EventTarget, root: Element): boolean {
  if (!(target instanceof Element) || target === root) return false
  return target.closest('button, input, textarea, select, [contenteditable="true"]') !== null
}

export function resolveTimelineRowRect(
  rowKey: string,
  scroller: HTMLDivElement | null,
  rtl: boolean,
  listWidth: number,
  axisHeight: number
): AnchorRect {
  const id = rowDomId(rowKey)
  const barSelector =
    '[data-testid="timeline-task-bar"], [data-testid="timeline-task-milestone"], [data-testid="timeline-event-bar"]'
  const bar = document.getElementById(id)?.querySelector(barSelector)?.getBoundingClientRect()
  // Sticky labels and the time axis cover part of the scroll viewport.
  const getClipBounds = (track: boolean) => {
    const bounds = scroller?.getBoundingClientRect()
    if (!bounds) return undefined
    bounds.y += axisHeight
    bounds.height -= axisHeight
    if (track) {
      if (!rtl) bounds.x += listWidth
      bounds.width -= listWidth
    }
    return bounds
  }
  const track = getClipBounds(true)
  const barVisible = Boolean(bar && track && bar.right > track.left && bar.left < track.right)
  const selector = barVisible ? barSelector : '[role="gridcell"]'
  const getElement = () => document.getElementById(id)?.querySelector(selector) ?? null
  const target = getElement()
  if (target) {
    const rect = target.getBoundingClientRect()
    return {
      getElement,
      getClipBounds: () => getClipBounds(barVisible),
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height
    }
  }
  if (!scroller) return { x: 0, y: 0, width: 0, height: 0 }
  const rect = scroller.getBoundingClientRect()
  const width = Math.min(listWidth, rect.width || listWidth)
  const x = rtl ? rect.right - width : rect.left
  return { x, y: rect.top + axisHeight, width, height: TIMELINE_ROW_HEIGHT }
}

export function groupLabel(group: TimelineGroup, t: (key: string) => string): string {
  switch (group.heading.kind) {
    case 'project':
      return group.heading.name
    case 'events':
      return t('timeline.events')
    case 'status':
      return t(`timeline.status.${group.heading.status}`)
    case 'priority':
      return t(`timeline.priority.${group.heading.priority}`)
    default:
      return t('timeline.tasks-column')
  }
}

export function getInlineScroll(el: HTMLElement, rtl: boolean): number {
  return rtl ? -el.scrollLeft : el.scrollLeft
}

export function setInlineScroll(el: HTMLElement, x: number, rtl: boolean): void {
  el.scrollLeft = rtl ? -x : x
}

export function scrollTimelineElement(
  offset: number,
  options: { adjustments?: number; behavior?: ScrollBehavior },
  instance: Virtualizer<HTMLDivElement, Element>
): void {
  const el = instance.scrollElement
  if (!el) return
  if (typeof el.scrollTo === 'function') {
    elementScroll(offset, options, instance)
    return
  }
  const nextTop = offset + (options.adjustments ?? 0)
  if (el.scrollTop !== nextTop) {
    el.scrollTop = nextTop
    el.dispatchEvent(new Event('scroll'))
  }
}
