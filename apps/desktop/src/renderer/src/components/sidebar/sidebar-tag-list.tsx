import * as React from 'react'
import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import { Search, X, ChevronRight, ChevronDown, Tags } from '@/lib/icons'

import { cn } from '@/lib/utils'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import {
  handleInlineRenameBlur,
  isF2RenameEvent,
  stopInlineRenameKeyPropagation
} from '@/lib/inline-rename-focus'
import { renameTagWithProgress, toastTagRenamed } from '@/features/tag-fields/rename-toasts'
import { TagRenameDialog } from '@/components/sidebar/tag-rename-dialog'
import { TagTreeItem } from '@/components/sidebar/sidebar-tag-tree-item'
import { useNoteTagsQuery } from '@/hooks/use-notes-query'
import { useSidebarNavigation } from '@/hooks/use-sidebar-navigation'
import { useToggleTagOnActiveTagTab } from '@/hooks/use-tag-and-tags'
import { useTagCategories, type HubTag } from '@/hooks/use-tag-categories'
import { buildTagTree, type TagTreeNode } from '@/lib/tag-tree'
import { Button } from '@/components/ui/button'
import { useT } from '@memry/i18n/renderer'
import { SIDEBAR_SORT_DEFAULTS, type SidebarSortMode } from '@memry/contracts/sidebar-sort'
import { useSidebarSortMode } from '@/hooks/use-sidebar-sort-mode'
import { SidebarSortPicker } from '@/components/sidebar/sidebar-sort-picker'
import { useSidebarSortLabels } from '@/components/sidebar/use-sidebar-sort-labels'

type TagSortOption = 'manual' | 'count-desc' | 'count-asc' | 'alpha-asc' | 'alpha-desc'

const log = createLogger('Component:SidebarTagList')

function focusRenameInput(el: HTMLInputElement | null): void {
  if (!el) return
  requestAnimationFrame(() => {
    el.focus()
    el.select()
  })
}

const SORT_STORAGE_KEY = 'sidebar-tags-sort'
const EXPANDED_STORAGE_KEY = 'sidebar-tags-expanded'

// Category headings share the tag-tree's expanded-state Set, prefixed so a
// category id can never collide with a `/`-tree tag path.
const CATEGORY_KEY_PREFIX = 'category:'
const UNCATEGORIZED_GROUP_ID = 'uncategorized'

const SORT_OPTIONS: ReadonlyArray<{ value: TagSortOption; label: string }> = [
  { value: 'manual', label: 'Manual' },
  { value: 'count-desc', label: 'Most used' },
  { value: 'count-asc', label: 'Least used' },
  { value: 'alpha-asc', label: 'A → Z' },
  { value: 'alpha-desc', label: 'Z → A' }
] as const

/**
 * The per-device localStorage preference this section used before sort modes
 * became a synced, cross-surface setting. Read once to carry a user's existing
 * choice forward; the key is deliberately NOT deleted, so downgrading to an
 * older build still finds it.
 */
const LEGACY_MODE_BY_OPTION: Record<TagSortOption, SidebarSortMode> = {
  manual: 'manual',
  'count-desc': 'count-desc',
  'count-asc': 'count-asc',
  'alpha-asc': 'name-asc',
  'alpha-desc': 'name-desc'
}

function loadSortPreference(): TagSortOption {
  try {
    const saved = localStorage.getItem(SORT_STORAGE_KEY)
    if (saved && SORT_OPTIONS.some((o) => o.value === saved)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- saved was just checked against SORT_OPTIONS values, which are TagSortOption
      return saved as TagSortOption
    }
  } catch {
    /* ignore */
  }
  return 'manual'
}

function loadExpandedState(): Set<string> {
  try {
    const saved = localStorage.getItem(EXPANDED_STORAGE_KEY)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse of a persisted value; a wrong shape is caught by the surrounding try/catch or the consumer
    if (saved) return new Set(JSON.parse(saved) as string[])
  } catch {
    /* ignore */
  }
  return new Set()
}

function saveExpandedState(expanded: Set<string>): void {
  try {
    localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify([...expanded]))
  } catch {
    /* ignore */
  }
}

// =============================================================================
// Grouping — one `/`-tree per category, plus an Uncategorized tree
// =============================================================================

interface TagGroup {
  id: string
  name: string
  nodes: TagTreeNode[]
}

function compareTreeNodes(
  sortBy: SidebarSortMode,
  order: Map<string, number>
): (a: TagTreeNode, b: TagTreeNode) => number {
  return (a, b) => {
    switch (sortBy) {
      case 'count-desc':
        return b.totalCount - a.totalCount
      case 'count-asc':
        return a.totalCount - b.totalCount
      case 'name-asc':
        return a.name.localeCompare(b.name)
      case 'name-desc':
        return b.name.localeCompare(a.name)
      // 'manual', and any mode this surface does not offer.
      default: {
        const orderA = order.get(a.fullPath) ?? Number.MAX_SAFE_INTEGER
        const orderB = order.get(b.fullPath) ?? Number.MAX_SAFE_INTEGER
        return orderA - orderB
      }
    }
  }
}

function sortTreeNodes(
  nodes: TagTreeNode[],
  compare: (a: TagTreeNode, b: TagTreeNode) => number
): TagTreeNode[] {
  return [...nodes]
    .toSorted(compare)
    .map((node) => ({ ...node, children: sortTreeNodes(node.children, compare) }))
}

// Builds one group's `/`-tree from its own tags only, so nested tags
// ("work/project") still nest inside their category rather than flattening.
// `order` (for the 'manual' sort) is keyed by fullPath from this group's own
// tags — already sorted by the backend's sortOrder — so a tag's position in
// that pre-sorted list becomes its manual rank; a virtual path segment that
// isn't itself a tag (e.g. "work" when only "work/project" exists) has no
// rank and sorts after every real entry in the group.
function buildGroupNodes(
  groupTags: HubTag[],
  searchQuery: string,
  sortBy: SidebarSortMode
): TagTreeNode[] {
  const filtered = groupTags
    .filter((t) => t.count > 0)
    .filter((t) => !searchQuery || t.tag.toLowerCase().includes(searchQuery.toLowerCase()))

  const order = new Map(filtered.map((t, index) => [t.tag, index]))
  const built = buildTagTree(
    filtered.map((t) => ({ tag: t.tag, count: t.count, color: t.color, icon: t.icon }))
  )

  return sortTreeNodes(built, compareTreeNodes(sortBy, order))
}

// =============================================================================
// SidebarTagList
// =============================================================================

interface SidebarTagListProps {
  maxVisible?: number
  className?: string
  onActionsReady?: (actions: React.ReactNode) => void
}

export function SidebarTagList({
  maxVisible = 8,
  className,
  onActionsReady
}: SidebarTagListProps): React.JSX.Element {
  const { t: tPhaseF } = useT('notes')
  const { t } = useT('common')
  const { openSidebarItem } = useSidebarNavigation()
  const toggleTagOnActiveTagTab = useToggleTagOnActiveTagTab()
  const { tags, isLoading: isLoadingTags, error } = useNoteTagsQuery()
  const {
    categories,
    uncategorized,
    isLoading: isLoadingCategories,
    renameCategory
  } = useTagCategories()
  const isLoading = isLoadingTags || isLoadingCategories
  const [renamingTag, setRenamingTag] = React.useState<string | null>(null)
  const [renamingCategoryId, setRenamingCategoryId] = React.useState<string | null>(null)
  const [categoryRenameValue, setCategoryRenameValue] = React.useState('')
  const [isRenamingCategory, setIsRenamingCategory] = React.useState(false)
  const categorySubmittingRef = React.useRef(false)
  const [showAllByGroup, setShowAllByGroup] = React.useState<Record<string, boolean>>({})
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [searchQuery, setSearchQuery] = React.useState('')
  const { mode: sortBy, setMode: setSortMode, isLoaded: isSortLoaded } = useSidebarSortMode('tags')
  const sortLabels = useSidebarSortLabels()

  // One-time carry-over of the old per-device preference. Only when the synced
  // value is still the default: a mode already chosen on another device must
  // win over whatever this device happened to have in localStorage.
  React.useEffect(() => {
    if (!isSortLoaded) return
    if (sortBy !== SIDEBAR_SORT_DEFAULTS.tags) return
    const legacy = LEGACY_MODE_BY_OPTION[loadSortPreference()]
    if (legacy === SIDEBAR_SORT_DEFAULTS.tags) return
    void setSortMode(legacy)
  }, [isSortLoaded, sortBy, setSortMode])
  const [expanded, setExpanded] = React.useState<Set<string>>(loadExpandedState)
  const searchInputRef = React.useRef<HTMLInputElement>(null)

  const handleSortChange = React.useCallback(
    (value: string): void => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the control only offers members of this union, so its string value is always one of them
      void setSortMode(value as SidebarSortMode)
    },
    [setSortMode]
  )

  const toggleSearch = React.useCallback((): void => {
    setSearchOpen((prev) => {
      if (prev) setSearchQuery('')
      return !prev
    })
  }, [])

  React.useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus()
    }
    return () => {}
  }, [searchOpen])

  const currentSortLabel = SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? 'Sort'

  // Push the actions JSX up to the parent. Wrapped in queueMicrotask so the
  // parent state update happens asynchronously — keeps the
  // no-pass-{data,live-state}-to-parent rules happy without changing observable
  // behavior beyond a single microtask of latency.
  React.useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      onActionsReady?.(
        <>
          <Button
            variant="ghost"
            size="icon"
            className="h-5 w-5"
            onClick={() =>
              openSidebarItem({
                type: 'tags',
                title: tPhaseF('tags.hubTitle'),
                path: '/tags',
                icon: 'tag'
              })
            }
            aria-label={tPhaseF('tags.openHub')}
          >
            <Tags className="h-3 w-3" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className={cn('h-5 w-5', searchOpen && 'text-foreground')}
            onClick={toggleSearch}
            aria-label={searchOpen ? 'Close search' : 'Search tags'}
          >
            {searchOpen ? <X className="h-3 w-3" /> : <Search className="h-3 w-3" />}
          </Button>

          <SidebarSortPicker
            surface="tags"
            mode={sortBy}
            onModeChange={(next) => handleSortChange(next)}
            labels={sortLabels.labels}
            // `common`, not the `notes` namespace tPhaseF is bound to — the
            // section labels live alongside the sort strings.
            triggerLabel={sortLabels.triggerLabel(t('phaseF.componentsAppSidebar.tags'), sortBy)}
          />
        </>
      )
    })
    return () => {
      cancelled = true
    }
  }, [
    searchOpen,
    sortBy,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- node.name/inputs re-measure or re-render the external action slot
    currentSortLabel,
    toggleSearch,
    onActionsReady,
    openSidebarItem,
    tPhaseF,
    handleSortChange,
    sortLabels,
    t
  ])

  const handleToggle = React.useCallback((fullPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(fullPath)) {
        next.delete(fullPath)
      } else {
        next.add(fullPath)
      }
      saveExpandedState(next)
      return next
    })
  }, [])

  const handleTagClick = React.useCallback(
    (tagName: string, tagColor: string, additive: boolean) => {
      // Ctrl/Cmd-click narrows the tag page that is already open rather than
      // navigating. With no tag page in front, there is nothing to narrow, so
      // it falls through to a plain open — the tag still has to be reachable.
      if (additive && toggleTagOnActiveTagTab(tagName)) return
      openSidebarItem({
        type: 'tag',
        title: tagName,
        path: '/tags/' + tagName,
        entityId: tagName,
        color: tagColor
      })
    },
    [openSidebarItem, toggleTagOnActiveTagTab]
  )

  const groups = React.useMemo<TagGroup[]>(() => {
    const result: TagGroup[] = []

    for (const category of categories) {
      const nodes = buildGroupNodes(category.tags, searchQuery, sortBy)
      if (nodes.length > 0) {
        result.push({ id: category.id, name: category.name, nodes })
      }
    }

    const uncategorizedNodes = buildGroupNodes(uncategorized, searchQuery, sortBy)
    if (uncategorizedNodes.length > 0) {
      result.push({
        id: UNCATEGORIZED_GROUP_ID,
        name: tPhaseF('phaseF.componentsSidebarSidebarTagList.Uncategorized'),
        nodes: uncategorizedNodes
      })
    }

    return result
  }, [categories, uncategorized, searchQuery, sortBy, tPhaseF])

  const toggleShowAllForGroup = React.useCallback((groupId: string): void => {
    setShowAllByGroup((prev) => ({ ...prev, [groupId]: !prev[groupId] }))
  }, [])

  const handleTagRenameSubmit = React.useCallback(
    async (newName: string) => {
      if (renamingTag === null) return
      const tSettings = getI18n().getFixedT(null, 'settings')
      try {
        const result = await renameTagWithProgress(renamingTag, newName)
        if (!result.success) {
          throw new Error(result.error ?? tSettings('tags.toasts.renameFailed'))
        }
        toastTagRenamed(result, renamingTag, newName)
      } catch (err) {
        log.error('Failed to rename tag', err)
        const message = extractErrorMessage(err, tSettings('tags.toasts.renameFailed'))
        toast.error(message)
        throw err instanceof Error ? err : new Error(message)
      }
    },
    [renamingTag]
  )

  const startCategoryRename = (group: TagGroup): void => {
    categorySubmittingRef.current = false
    setRenamingCategoryId(group.id)
    setCategoryRenameValue(group.name)
  }

  const cancelCategoryRename = (): void => {
    if (categorySubmittingRef.current) return
    categorySubmittingRef.current = true
    setRenamingCategoryId(null)
    setCategoryRenameValue('')
  }

  const commitCategoryRename = async (group: TagGroup): Promise<void> => {
    if (categorySubmittingRef.current) return
    categorySubmittingRef.current = true
    const trimmed = categoryRenameValue.trim()
    if (!trimmed || trimmed === group.name) {
      setRenamingCategoryId(null)
      setCategoryRenameValue('')
      return
    }
    setIsRenamingCategory(true)
    try {
      await renameCategory(group.id, trimmed)
    } finally {
      setIsRenamingCategory(false)
      setRenamingCategoryId(null)
      setCategoryRenameValue('')
    }
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      setSearchOpen(false)
      setSearchQuery('')
    }
  }

  if (isLoading) {
    return (
      <div className={cn('px-2 py-1.5', className)}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <div className="size-3 rounded-full bg-muted animate-pulse" />
          <span>{tPhaseF('phaseF.componentsSidebarSidebarTagList.loadingTags')}</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className={cn('px-2 py-1.5', className)}>
        <span className="text-xs text-destructive">
          {tPhaseF('phaseF.componentsSidebarSidebarTagList.failedToLoadTags')}
        </span>
      </div>
    )
  }

  const allTags = tags.filter((tag) => tag.count > 0)

  if (allTags.length === 0) {
    return (
      <div className={cn('px-2 py-1.5', className)}>
        <span className="text-xs text-muted-foreground">
          {tPhaseF('phaseF.componentsSidebarSidebarTagList.noTagsYet')}
        </span>
      </div>
    )
  }

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      {searchOpen && (
        <div className="px-2">
          <input
            ref={searchInputRef}
            type="text"
            aria-label={tPhaseF('phaseF.componentsSidebarSidebarTagList.filterTags')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder={tPhaseF('phaseF.componentsSidebarSidebarTagList.filterTags')}
            className="w-full h-6 px-2 text-[11px] rounded-md border bg-transparent placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
      )}

      <div className="flex flex-col gap-1">
        {groups.length === 0 && searchQuery ? (
          <span className="text-[11px] text-muted-foreground px-2">
            {tPhaseF('phaseF.componentsSidebarSidebarTagList.noMatchingTags')}
          </span>
        ) : (
          groups.map((group) => {
            const isGroupExpanded = !expanded.has(`${CATEGORY_KEY_PREFIX}${group.id}`)
            const showAllForGroup = showAllByGroup[group.id] ?? false
            const visibleNodes = showAllForGroup ? group.nodes : group.nodes.slice(0, maxVisible)
            const hasMoreInGroup = group.nodes.length > maxVisible

            return (
              <div key={group.id} className="flex flex-col gap-0.5">
                {/* A category heading, so it takes the same token as every
                    other sidebar section heading. `--muted-foreground` at 70%
                    was 3.62:1 (paper) and 2.85:1 (white) at 10px, under the
                    4.5:1 AA floor for small text. The colour no longer changes
                    on hover — `bg-muted` carries the affordance, and the token
                    clears AA on that surface too. */}
                {renamingCategoryId === group.id ? (
                  <div className="flex items-center gap-1 px-2 py-0.5">
                    {isGroupExpanded ? (
                      <ChevronDown className="size-2.5 shrink-0 text-sidebar-section-heading" />
                    ) : (
                      <ChevronRight className="size-2.5 shrink-0 text-sidebar-section-heading" />
                    )}
                    <input
                      ref={focusRenameInput}
                      type="text"
                      aria-label={tPhaseF('tagsHub.category.rename')}
                      value={categoryRenameValue}
                      onChange={(e) => setCategoryRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void commitCategoryRename(group)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelCategoryRename()
                        }
                        stopInlineRenameKeyPropagation(e)
                      }}
                      onBlur={(e) =>
                        handleInlineRenameBlur(e, () => void commitCategoryRename(group))
                      }
                      onClick={(e) => e.stopPropagation()}
                      disabled={isRenamingCategory}
                      className="flex-1 h-5 min-w-0 px-1 text-[11px] bg-background border border-input rounded focus:outline-none"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleToggle(`${CATEGORY_KEY_PREFIX}${group.id}`)}
                    onKeyDown={(e) => {
                      if (group.id !== UNCATEGORIZED_GROUP_ID && isF2RenameEvent(e)) {
                        e.preventDefault()
                        startCategoryRename(group)
                      }
                    }}
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide text-sidebar-section-heading hover:bg-muted transition-colors"
                    aria-label={isGroupExpanded ? t('action.collapse') : t('action.expand')}
                  >
                    {isGroupExpanded ? (
                      <ChevronDown className="size-2.5 shrink-0" />
                    ) : (
                      <ChevronRight className="size-2.5 shrink-0" />
                    )}
                    <span className="truncate">{group.name}</span>
                  </button>
                )}

                {isGroupExpanded && (
                  <div data-testid={`tag-group-${group.id}`} className="flex flex-col gap-0.5">
                    {visibleNodes.map((node) => (
                      <TagTreeItem
                        key={node.fullPath}
                        node={node}
                        expanded={expanded}
                        onToggle={handleToggle}
                        onTagClick={handleTagClick}
                        onRenameTag={setRenamingTag}
                      />
                    ))}

                    {hasMoreInGroup && !searchQuery && (
                      <button
                        type="button"
                        onClick={() => toggleShowAllForGroup(group.id)}
                        // 11px is small text under WCAG AA. `--sidebar-muted`
                        // was 1.87:1 on the paper sidebar and hovering made it
                        // 3.18:1 — still under 4.5:1. This is a control rather
                        // than a heading, so unlike the section headings it
                        // keeps a hover colour: `--sidebar-primary` raises the
                        // ratio (15.2:1 paper) instead of lowering it.
                        className="rounded-sm py-0.5 px-2 ms-6 text-[11px] font-medium leading-3.5 text-sidebar-section-heading hover:text-sidebar-primary transition-colors text-start"
                      >
                        {showAllForGroup
                          ? t('action.showLess')
                          : t('action.showMore', { count: group.nodes.length - maxVisible })}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {renamingTag !== null && (
        <TagRenameDialog
          tag={renamingTag}
          open
          onOpenChange={(open) => {
            if (!open) setRenamingTag(null)
          }}
          onSubmit={handleTagRenameSubmit}
        />
      )}
    </div>
  )
}

export default SidebarTagList
