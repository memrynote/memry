import * as React from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { ChevronDown, ChevronRight, Pencil } from '@/lib/icons'

import { cn } from '@/lib/utils'
import { isF2RenameEvent } from '@/lib/inline-rename-focus'
import { getTagColors, tagLabelColor } from '@/components/note/tags-row/tag-colors'
import type { TagTreeNode } from '@/lib/tag-tree'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { BookmarkMenuItem } from '@/components/sidebar/bookmark-menu-item'
import { OpenTargetMenuItems } from '@/components/sidebar/open-target-menu-items'
import { createTabFromSidebarItem } from '@/contexts/tabs/helpers'
import type { OpenTargetTab } from '@/hooks/use-open-target'

export const TAG_VIRTUALIZE_THRESHOLD = 40
const TAG_ROW_HEIGHT_PX = 24
const TAG_VIRTUAL_OVERSCAN = 6
const TAG_VIRTUAL_INITIAL_RECT: Rect = { width: 220, height: 320 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(TAG_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

export interface TagTreeItemLabels {
  expand: string
  collapse: string
  rename: string
}

export interface FlatTagRow {
  node: TagTreeNode
  isExpanded: boolean
}

export function flattenVisibleTagNodes(
  nodes: readonly TagTreeNode[],
  expanded: ReadonlySet<string>,
  out: FlatTagRow[] = []
): FlatTagRow[] {
  for (const node of nodes) {
    const isExpanded = node.children.length > 0 && expanded.has(node.fullPath)
    out.push({ node, isExpanded })
    if (isExpanded) {
      flattenVisibleTagNodes(node.children, expanded, out)
    }
  }
  return out
}

export function updateLabelOverflowMask(el: HTMLSpanElement): void {
  el.classList.toggle('sidebar-label-fade-mask', el.scrollWidth > el.clientWidth)
}

interface TagTreeItemProps {
  node: TagTreeNode
  isExpanded: boolean
  labels: TagTreeItemLabels
  registerLabel: (el: HTMLSpanElement) => () => void
  onToggle: (fullPath: string) => void
  onTagClick: (tag: string, color: string, additive: boolean) => void
  onRenameTag: (tag: string) => void
  onOpenInNewTab: (tab: OpenTargetTab, options?: { background?: boolean }) => void
  onMenuOpenChange?: (fullPath: string, open: boolean) => void
}

export const TagTreeItem = React.memo(function TagTreeItem({
  node,
  isExpanded,
  labels,
  registerLabel,
  onToggle,
  onTagClick,
  onRenameTag,
  onOpenInNewTab,
  onMenuOpenChange
}: TagTreeItemProps): React.JSX.Element {
  const [menuOpen, setMenuOpen] = React.useState(false)
  const menuOpenRef = React.useRef(false)
  const onMenuOpenChangeRef = React.useRef(onMenuOpenChange)
  React.useEffect(() => {
    onMenuOpenChangeRef.current = onMenuOpenChange
  }, [onMenuOpenChange])

  // Clear pinned row state if a virtualized row unmounts while its menu is open.
  React.useEffect(() => {
    const path = node.fullPath
    return () => {
      if (menuOpenRef.current) {
        menuOpenRef.current = false
        onMenuOpenChangeRef.current?.(path, false)
      }
    }
  }, [node.fullPath])

  const hasChildren = node.children.length > 0
  const colors = getTagColors(node.color ?? '', node.fullPath)

  // The tag pill shrink-wraps its label, so the fade mask must only apply when
  // the name is actually clipped — otherwise short names fade with room to spare.
  // Measuring on mount/layout-affecting prop changes and sharing one container
  // ResizeObserver at the list root avoids per-row observers and state re-renders.
  const labelRef = React.useRef<HTMLSpanElement>(null)

  React.useLayoutEffect(() => {
    const el = labelRef.current
    if (!el) return undefined
    updateLabelOverflowMask(el)
    return registerLabel(el)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- name, icon, and depth change available label width and re-measure overflow
  }, [node.name, node.icon, node.depth, registerLabel])

  const handleMenuOpenChange = (open: boolean): void => {
    menuOpenRef.current = open
    setMenuOpen(open)
    onMenuOpenChange?.(node.fullPath, open)
  }

  const handleChevronClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    onToggle(node.fullPath)
  }

  // Ctrl (Windows/Linux) or Cmd (macOS) toggles this tag in the active tag
  // page's AND filter instead of navigating. A plain click is untouched.
  const handleTagClick = (e: React.MouseEvent): void => {
    e.preventDefault()
    onTagClick(node.fullPath, node.color ?? '', e.metaKey || e.ctrlKey)
  }

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (menuOpen || node.isVirtual || !isF2RenameEvent(e)) return
    e.preventDefault()
    onRenameTag(node.fullPath)
  }

  // Middle-click opens the tag in a background tab — the row's "Open in New
  // Tab" as a gesture (mousedown: middle never produces `click`).
  const handleTagMiddleClick = (e: React.MouseEvent): void => {
    if (e.button !== 1) return
    e.preventDefault()
    onOpenInNewTab(
      createTabFromSidebarItem({
        type: 'tag',
        title: node.name,
        path: '/tags/' + node.fullPath,
        entityId: node.fullPath,
        color: node.color ?? ''
      }),
      { background: true }
    )
  }

  return (
    <div
      className="flex items-center group rounded-md transition-colors hover:bg-muted"
      style={{ paddingInlineStart: `${node.depth * 14 + 8}px` }}
    >
      {hasChildren ? (
        <button
          type="button"
          onClick={handleChevronClick}
          className="shrink-0 size-4 flex items-center justify-center rounded-sm hover:bg-foreground/5 transition-colors"
          aria-label={isExpanded ? labels.collapse : labels.expand}
        >
          {isExpanded ? (
            <ChevronDown className="size-2.5 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-2.5 text-muted-foreground rtl:rotate-180" />
          )}
        </button>
      ) : (
        <span className="shrink-0 size-4" />
      )}

      <ContextMenu onOpenChange={handleMenuOpenChange}>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            onClick={handleTagClick}
            onMouseDown={handleTagMiddleClick}
            onKeyDown={handleTagKeyDown}
            title={`${node.fullPath} (${node.totalCount})`}
            className={cn(
              'flex items-center gap-1.5 rounded-sm py-0.5 px-1.5 text-[11px] font-medium leading-3.5 min-w-0',
              node.isVirtual && 'opacity-60'
            )}
            style={
              colors
                ? { backgroundColor: `${colors.text}1A`, color: tagLabelColor(colors.text) }
                : { backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }
            }
          >
            {node.icon ? (
              <NoteIconDisplay
                value={node.icon}
                className="size-3 shrink-0 text-[11px] leading-none"
              />
            ) : (
              <span
                className="size-1.5 rounded-full shrink-0"
                style={
                  colors
                    ? { backgroundColor: colors.text }
                    : { backgroundColor: 'var(--muted-foreground)' }
                }
              />
            )}
            <span ref={labelRef} className="min-w-0 truncate">
              {node.name}
            </span>
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <OpenTargetMenuItems
            tab={createTabFromSidebarItem({
              type: 'tag',
              title: node.name,
              path: '/tags/' + node.fullPath,
              entityId: node.fullPath,
              color: node.color ?? ''
            })}
          />
          {!node.isVirtual && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => onRenameTag(node.fullPath)}>
                <Pencil className="me-2 h-4 w-4" />
                {labels.rename}
              </ContextMenuItem>
            </>
          )}
          <ContextMenuSeparator />
          <BookmarkMenuItem itemType="tag" itemId={node.fullPath} />
        </ContextMenuContent>
      </ContextMenu>

      {/* The note count is information, not chrome, and 10px is small text
          under WCAG AA. `--muted-foreground` at 40% was 1.95:1 on the row's
          hover background; the sidebar heading token holds 5.06:1 there. */}
      <span className="ms-auto pe-2.5 text-[10px] text-sidebar-section-heading tabular-nums opacity-0 group-hover:opacity-100 transition-opacity">
        {node.totalCount}
      </span>
    </div>
  )
})

interface SidebarTagGroupRowsProps {
  rows: readonly FlatTagRow[]
  labels: TagTreeItemLabels
  registerLabel: (el: HTMLSpanElement) => () => void
  onToggle: (fullPath: string) => void
  onTagClick: (tag: string, color: string, additive: boolean) => void
  onRenameTag: (tag: string) => void
  onOpenInNewTab: (tab: OpenTargetTab, options?: { background?: boolean }) => void
}

function VirtualizedTagGroupRows({
  rows,
  labels,
  registerLabel,
  onToggle,
  onTagClick,
  onRenameTag,
  onOpenInNewTab
}: SidebarTagGroupRowsProps): React.JSX.Element {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [openMenuPath, setOpenMenuPath] = React.useState<string | null>(null)
  const getScrollElement = React.useCallback(() => scrollRef.current, [])

  const handleMenuOpenChange = React.useCallback((fullPath: string, open: boolean) => {
    setOpenMenuPath((current) => {
      if (open) return fullPath
      return current === fullPath ? null : current
    })
  }, [])

  const pinnedIndex = React.useMemo(() => {
    if (openMenuPath === null) return -1
    return rows.findIndex((row) => row.node.fullPath === openMenuPath)
  }, [rows, openMenuPath])

  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndex === -1 || base.includes(pinnedIndex)) return base
      return [...base, pinnedIndex].toSorted((a, b) => a - b)
    },
    [pinnedIndex]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: () => TAG_ROW_HEIGHT_PX,
    getItemKey: (index) => rows[index]?.node.fullPath ?? index,
    overscan: TAG_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: TAG_VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect,
    measureElement: (element, entry, instance) => {
      const measured = defaultMeasureElement(element, entry, instance)
      return measured > 0 ? measured : TAG_ROW_HEIGHT_PX
    }
  })

  return (
    <div
      ref={scrollRef}
      data-testid="tag-group-virtual-scroll"
      className="max-h-[40vh] overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
    >
      <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const item = rows[virtualRow.index]
          if (!item) return null
          return (
            <div
              key={item.node.fullPath}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 start-0 end-0 pb-0.5"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <TagTreeItem
                node={item.node}
                isExpanded={item.isExpanded}
                labels={labels}
                registerLabel={registerLabel}
                onToggle={onToggle}
                onTagClick={onTagClick}
                onRenameTag={onRenameTag}
                onOpenInNewTab={onOpenInNewTab}
                onMenuOpenChange={handleMenuOpenChange}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function SidebarTagGroupRows(props: SidebarTagGroupRowsProps): React.JSX.Element {
  if (props.rows.length > TAG_VIRTUALIZE_THRESHOLD) {
    return <VirtualizedTagGroupRows {...props} />
  }

  return (
    <>
      {props.rows.map(({ node, isExpanded }) => (
        <TagTreeItem
          key={node.fullPath}
          node={node}
          isExpanded={isExpanded}
          labels={props.labels}
          registerLabel={props.registerLabel}
          onToggle={props.onToggle}
          onTagClick={props.onTagClick}
          onRenameTag={props.onRenameTag}
          onOpenInNewTab={props.onOpenInNewTab}
        />
      ))}
    </>
  )
}
