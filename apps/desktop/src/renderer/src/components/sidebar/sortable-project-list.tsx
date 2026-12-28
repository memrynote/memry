import { useCallback, useMemo, useRef, useState } from 'react'
import { useDndContext } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import { PROJECT_SORT_DRAG_TYPE } from './sidebar-drag-types'
import { ProjectContextMenuBody, SortableProjectItem } from './sortable-project-item'
import { ProjectsEmptyState } from './projects-empty-state'
import { ProjectsSkeleton } from './projects-skeleton'
import type { Project } from '@/data/tasks-data'

export const PROJECT_VIRTUALIZE_THRESHOLD = 40
const PROJECT_ROW_HEIGHT_PX = 29
const PROJECT_VIRTUAL_OVERSCAN = 6
const PROJECT_VIRTUAL_INITIAL_RECT: Rect = { width: 220, height: 320 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(PROJECT_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') !== null
}

function findProjectRowTarget(
  target: EventTarget | null
): { projectId: string; element: HTMLElement; focusTarget: HTMLElement } | null {
  if (!(target instanceof Element)) return null
  const rowEl = target.closest('[data-project-id]')
  if (!(rowEl instanceof HTMLElement)) return null
  const projectId = rowEl.getAttribute('data-project-id')
  if (!projectId) return null
  const buttonEl = rowEl.querySelector<HTMLElement>('[data-sidebar="menu-button"]')
  return { projectId, element: rowEl, focusTarget: buttonEl ?? rowEl }
}

interface VirtualizedProjectRowsProps {
  projects: readonly Project[]
  activeProjectId: string | null
  activeDragId: string | null
  pinnedContextProjectId: string | null
  renamingProjectId: string | null
  reorderDisabled: boolean
  onProjectClick: (projectId: string, e: React.MouseEvent) => void
  onProjectEdit: (project: Project) => void
  onProjectRename?: (projectId: string, name: string) => Promise<void> | void
  onProjectArchive: (project: Project) => void
  onProjectDelete: (projectId: string) => void
  onStartRename: (projectId: string) => void
  onEndRename: (projectId: string) => void
}

function VirtualizedProjectRows({
  projects,
  activeProjectId,
  activeDragId,
  pinnedContextProjectId,
  renamingProjectId,
  reorderDisabled,
  onProjectClick,
  onProjectEdit,
  onProjectRename,
  onProjectArchive,
  onProjectDelete,
  onStartRename,
  onEndRename
}: VirtualizedProjectRowsProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])

  // Keep actively dragged, context-menu-targeted, and inline-renaming rows
  // mounted even while the virtual scroll window moves past them.
  const pinnedIndices = useMemo(() => {
    const ids = new Set<string>()
    if (activeDragId !== null) ids.add(activeDragId)
    if (pinnedContextProjectId !== null) ids.add(pinnedContextProjectId)
    if (renamingProjectId !== null) ids.add(renamingProjectId)
    if (ids.size === 0) return []
    const pinned: number[] = []
    for (let i = 0; i < projects.length; i++) {
      if (ids.has(projects[i].id)) {
        pinned.push(i)
        if (pinned.length === ids.size) break
      }
    }
    return pinned
  }, [projects, activeDragId, pinnedContextProjectId, renamingProjectId])

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set(base)
      for (const idx of pinnedIndices) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [pinnedIndices]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: projects.length,
    getScrollElement,
    estimateSize: () => PROJECT_ROW_HEIGHT_PX,
    getItemKey: (index) => projects[index]?.id ?? index,
    overscan: PROJECT_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: PROJECT_VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect,
    measureElement: (element, entry, instance) => {
      const measured = defaultMeasureElement(element, entry, instance)
      return measured > 0 ? measured : PROJECT_ROW_HEIGHT_PX
    }
  })

  return (
    <div
      ref={scrollRef}
      data-testid="project-list-virtual-scroll"
      className="max-h-[40vh] overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer; SortableProjectItem renders <li>
        role="list"
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const project = projects[virtualRow.index]
          if (!project) return null
          return (
            <div
              key={project.id}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized row wrapper owns listitem because useSortable sets role="button" on the inner <li>
              role="listitem"
              aria-setsize={projects.length}
              aria-posinset={virtualRow.index + 1}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className={cn('absolute top-0 start-0 end-0', activeDragId === project.id && 'z-10')}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <SortableProjectItem
                project={project}
                isActive={activeProjectId === project.id}
                onClick={onProjectClick}
                onEdit={onProjectEdit}
                onRename={onProjectRename}
                onArchive={onProjectArchive}
                onDelete={onProjectDelete}
                reorderDisabled={reorderDisabled}
                hoistedContextMenu
                isContextMenuOpen={pinnedContextProjectId === project.id}
                isRenaming={renamingProjectId === project.id}
                onStartRename={onStartRename}
                onEndRename={onEndRename}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface SortableProjectListProps {
  projects: Project[]
  activeProjectId: string | null
  isLoading?: boolean
  onProjectClick: (projectId: string) => void
  onProjectEdit: (project: Project) => void
  onProjectRename?: (projectId: string, name: string) => Promise<void> | void
  onProjectArchive: (project: Project) => void
  onProjectDelete: (projectId: string) => void
  onProjectsReorder: (projects: Project[]) => void
  onCreateProject: () => void
  /** Drag-to-reorder is only meaningful in the manual sort mode. */
  reorderDisabled?: boolean
}

/**
 * A sortable list of projects in the sidebar.
 * Supports drag-to-reorder with persistence, threshold-gated virtualization for
 * large project lists, and a single hoisted Radix ContextMenu across all rows.
 *
 * NOTE: This component does not create its own DndContext.
 * It relies on the parent DragProvider's DndContext for drag-drop functionality.
 * This allows tasks to be dropped onto project items to move them between projects.
 */
export const SortableProjectList = ({
  projects,
  activeProjectId,
  isLoading = false,
  onProjectClick,
  onProjectEdit,
  onProjectRename,
  onProjectArchive,
  onProjectDelete,
  onProjectsReorder: _onProjectsReorder,
  onCreateProject,
  reorderDisabled = false
}: SortableProjectListProps): React.JSX.Element => {
  const { active } = useDndContext()
  const activeDragId =
    active?.data?.current?.type === PROJECT_SORT_DRAG_TYPE ? String(active.id) : null

  const [contextProjectId, setContextProjectId] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [suppressedWhileOpen, setSuppressedWhileOpen] = useState(false)
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null)
  const keyboardContextTargetRef = useRef<string | null>(null)
  const lastContextFocusRef = useRef<HTMLElement | null>(null)
  const suppressCloseFocusRestoreRef = useRef(false)

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects]
  )
  const sortableItemIds = useMemo(() => projects.map((project) => project.id), [projects])

  if (renamingProjectId !== null && !projectsById.has(renamingProjectId)) {
    setRenamingProjectId(null)
  }

  const activeContextProject = contextProjectId
    ? (projectsById.get(contextProjectId) ?? null)
    : null
  const hasMenuTarget = activeContextProject !== null

  // Radix ContextMenu.Root is uncontrolled: if the targeted project disappears
  // while the menu is open, unmount ContextMenuContent (releasing DismissableLayer
  // and body pointer-events) and suppress re-showing until the next contextmenu event.
  if (menuOpen && !hasMenuTarget) {
    setMenuOpen(false)
    setContextProjectId(null)
    setSuppressedWhileOpen(true)
  }
  const canRenderMenuContent = !suppressedWhileOpen && hasMenuTarget
  const pinnedContextProjectId = menuOpen && hasMenuTarget ? contextProjectId : null

  const handleProjectClick = useCallback(
    (projectId: string, e: React.MouseEvent) => {
      e.preventDefault()
      onProjectClick(projectId)
    },
    [onProjectClick]
  )

  const handleStartRename = useCallback((projectId: string) => {
    setRenamingProjectId(projectId)
  }, [])

  const handleEndRename = useCallback((projectId: string) => {
    setRenamingProjectId((current) => (current === projectId ? null : current))
  }, [])

  // Capture phase stops right-click inside inline rename <input> BEFORE Radix's
  // bubble trigger runs — without calling preventDefault(), preserving native
  // browser Cut/Copy/Paste.
  const handleContextMenuCapture = useCallback((e: React.MouseEvent) => {
    if (isEditableElement(e.target)) {
      e.stopPropagation()
    }
  }, [])

  const handleTriggerContextMenu = useCallback((e: React.MouseEvent) => {
    const keyboardTargetId = keyboardContextTargetRef.current
    if (keyboardTargetId) {
      setContextProjectId(keyboardTargetId)
      setSuppressedWhileOpen(false)
      setMenuOpen(true)
      return
    }

    const rowTarget = findProjectRowTarget(e.target)
    if (rowTarget) {
      lastContextFocusRef.current = rowTarget.focusTarget
      setContextProjectId(rowTarget.projectId)
      setSuppressedWhileOpen(false)
      setMenuOpen(true)
      return
    }

    // Empty whitespace (right-click OR macOS Ctrl+Click): never open a stale row menu.
    e.preventDefault()
  }, [])

  // Shift+F10 or ContextMenu key: route through the hoisted Radix trigger using
  // an explicit ref rather than `e.button !== 2` (which misfires on macOS Ctrl+Click).
  const handleListKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isEditableElement(e.target)) return
    const isContextMenuKey =
      (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    if (!isContextMenuKey) return

    const rowTarget = findProjectRowTarget(e.target) ?? findProjectRowTarget(document.activeElement)
    if (!rowTarget) return

    e.preventDefault()
    const rect = rowTarget.element.getBoundingClientRect()
    const clientX = Math.round(rect.left + Math.min(rect.width / 2, 120))
    const clientY = Math.round(rect.top + rect.height / 2)
    lastContextFocusRef.current = rowTarget.focusTarget
    setContextProjectId(rowTarget.projectId)
    keyboardContextTargetRef.current = rowTarget.projectId
    try {
      rowTarget.element.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY
        })
      )
    } finally {
      keyboardContextTargetRef.current = null
    }
  }, [])

  const handleMenuOpenChange = useCallback((open: boolean) => {
    setMenuOpen(open)
    if (!open) {
      setSuppressedWhileOpen(false)
    }
  }, [])

  const handleMenuCloseAutoFocus = useCallback(() => {
    if (suppressCloseFocusRestoreRef.current) {
      suppressCloseFocusRestoreRef.current = false
      lastContextFocusRef.current = null
      return
    }
    const target = lastContextFocusRef.current
    lastContextFocusRef.current = null
    if (
      target &&
      target.isConnected &&
      (!document.activeElement || document.activeElement === document.body)
    ) {
      target.focus({ preventScroll: true })
    }
  }, [])

  const handleMenuRename = useCallback(() => {
    if (!activeContextProject) return
    suppressCloseFocusRestoreRef.current = true
    setRenamingProjectId(activeContextProject.id)
  }, [activeContextProject])

  const handleMenuEdit = useCallback(
    (project: Project) => {
      suppressCloseFocusRestoreRef.current = true
      onProjectEdit(project)
    },
    [onProjectEdit]
  )

  if (isLoading) {
    return <ProjectsSkeleton count={3} />
  }

  if (projects.length === 0) {
    return <ProjectsEmptyState onCreateProject={onCreateProject} />
  }

  const isVirtualized = projects.length > PROJECT_VIRTUALIZE_THRESHOLD

  return (
    <ContextMenu onOpenChange={handleMenuOpenChange}>
      <ContextMenuTrigger asChild onContextMenu={handleTriggerContextMenu}>
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- delegates Shift+F10/ContextMenu key and rename-input contextmenu capture for focusable row children */}
        <div onContextMenuCapture={handleContextMenuCapture} onKeyDown={handleListKeyDown}>
          <SortableContext items={sortableItemIds} strategy={verticalListSortingStrategy}>
            {isVirtualized ? (
              <VirtualizedProjectRows
                projects={projects}
                activeProjectId={activeProjectId}
                activeDragId={activeDragId}
                pinnedContextProjectId={pinnedContextProjectId}
                renamingProjectId={renamingProjectId}
                reorderDisabled={reorderDisabled}
                onProjectClick={handleProjectClick}
                onProjectEdit={onProjectEdit}
                onProjectRename={onProjectRename}
                onProjectArchive={onProjectArchive}
                onProjectDelete={onProjectDelete}
                onStartRename={handleStartRename}
                onEndRename={handleEndRename}
              />
            ) : (
              projects.map((project) => (
                <SortableProjectItem
                  key={project.id}
                  project={project}
                  isActive={activeProjectId === project.id}
                  onClick={handleProjectClick}
                  onEdit={onProjectEdit}
                  onRename={onProjectRename}
                  onArchive={onProjectArchive}
                  onDelete={onProjectDelete}
                  reorderDisabled={reorderDisabled}
                  hoistedContextMenu
                  isContextMenuOpen={pinnedContextProjectId === project.id}
                  isRenaming={renamingProjectId === project.id}
                  onStartRename={handleStartRename}
                  onEndRename={handleEndRename}
                />
              ))
            )}
          </SortableContext>
        </div>
      </ContextMenuTrigger>

      {canRenderMenuContent && activeContextProject && (
        <ContextMenuContent className="w-48" onCloseAutoFocus={handleMenuCloseAutoFocus}>
          <ProjectContextMenuBody
            project={activeContextProject}
            onRename={onProjectRename ? handleMenuRename : undefined}
            onEdit={handleMenuEdit}
          />
        </ContextMenuContent>
      )}
    </ContextMenu>
  )
}

export default SortableProjectList
