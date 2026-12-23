import * as React from 'react'
import { ChevronRight, ChevronDown, Pencil } from '@/lib/icons'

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
import { useOpenTarget } from '@/hooks/use-open-target'
import { createTabFromSidebarItem } from '@/contexts/tabs/helpers'
import { useT } from '@memry/i18n/renderer'

export interface TagTreeItemProps {
  node: TagTreeNode
  expanded: Set<string>
  onToggle: (fullPath: string) => void
  onTagClick: (tag: string, color: string, additive: boolean) => void
  onRenameTag: (tag: string) => void
}

export function TagTreeItem({
  node,
  expanded,
  onToggle,
  onTagClick,
  onRenameTag
}: TagTreeItemProps): React.JSX.Element {
  const { t } = useT('common')
  const { t: tNotes } = useT('notes')
  const [menuOpen, setMenuOpen] = React.useState(false)
  const hasChildren = node.children.length > 0
  const isExpanded = expanded.has(node.fullPath)
  const colors = getTagColors(node.color ?? '', node.fullPath)

  // The tag pill shrink-wraps its label, so the fade mask must only apply when
  // the name is actually clipped — otherwise short names fade with room to spare.
  const labelRef = React.useRef<HTMLSpanElement>(null)
  const [isLabelTruncated, setIsLabelTruncated] = React.useState(false)

  React.useLayoutEffect(() => {
    const el = labelRef.current
    if (!el) return undefined
    const measure = (): void => setIsLabelTruncated(el.scrollWidth > el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- node.name/inputs re-measure or re-render the external action slot
  }, [node.name])

  const handleChevronClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onToggle(node.fullPath)
  }

  // Ctrl (Windows/Linux) or Cmd (macOS) toggles this tag in the active tag
  // page's AND filter instead of navigating. A plain click is untouched.
  const handleTagClick = (e: React.MouseEvent) => {
    e.preventDefault()
    onTagClick(node.fullPath, node.color ?? '', e.metaKey || e.ctrlKey)
  }

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!menuOpen && !node.isVirtual && isF2RenameEvent(e)) {
      e.preventDefault()
      onRenameTag(node.fullPath)
    }
  }

  // Middle-click opens the tag in a background tab — the row's "Open in New
  // Tab" as a gesture (mousedown: middle never produces `click`).
  const { openInNewTab } = useOpenTarget()
  const handleTagMiddleClick = (e: React.MouseEvent): void => {
    if (e.button !== 1) return
    e.preventDefault()
    openInNewTab(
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
    <>
      <div
        className="flex items-center group rounded-md transition-colors hover:bg-muted"
        style={{ paddingInlineStart: `${node.depth * 14 + 8}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={handleChevronClick}
            className="shrink-0 size-4 flex items-center justify-center rounded-sm hover:bg-foreground/5 transition-colors"
            aria-label={isExpanded ? t('action.collapse') : t('action.expand')}
          >
            {isExpanded ? (
              <ChevronDown className="size-2.5 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-2.5 text-muted-foreground" />
            )}
          </button>
        ) : (
          <span className="shrink-0 size-4" />
        )}

        <ContextMenu onOpenChange={setMenuOpen}>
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
              <span
                ref={labelRef}
                className={cn('min-w-0 truncate', isLabelTruncated && 'sidebar-label-fade-mask')}
              >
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
            <ContextMenuSeparator />
            {!node.isVirtual && (
              <ContextMenuItem onSelect={() => onRenameTag(node.fullPath)}>
                <Pencil className="me-2 h-4 w-4" />
                {tNotes('tree.actions.rename')}
              </ContextMenuItem>
            )}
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

      {hasChildren && isExpanded && (
        <div className="flex flex-col gap-0.5">
          {node.children.map((child) => (
            <TagTreeItem
              key={child.fullPath}
              node={child}
              expanded={expanded}
              onToggle={onToggle}
              onTagClick={onTagClick}
              onRenameTag={onRenameTag}
            />
          ))}
        </div>
      )}
    </>
  )
}
