import { memo, useCallback, useRef, useState } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { useDndContext, useDroppable } from '@dnd-kit/core'
import { PROJECT_SORT_DRAG_TYPE } from './sidebar-drag-types'
import { CSS } from '@dnd-kit/utilities'
import { toast } from 'sonner'
import { Pencil, Settings } from '@/lib/icons'
import { cn } from '@/lib/utils'
import {
  handleInlineRenameBlur,
  isF2RenameEvent,
  stopInlineRenameKeyPropagation
} from '@/lib/inline-rename-focus'
import {
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem
} from '@/components/ui/sidebar'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { OpenTargetMenuItems } from '@/components/sidebar/open-target-menu-items'
import { createTabFromSidebarItem } from '@/contexts/tabs/helpers'
import { useOpenTarget } from '@/hooks/use-open-target'
import { useOptionalDragContext } from '@/contexts/drag-context'
import { MEMRY_NOTE_DRAG_MIME } from '@/lib/drag-mime'
import { extractErrorMessage } from '@/lib/ipc-error'
import { linkSidebarItemToProject } from '@/lib/link-sidebar-item-to-project'
import { notesService } from '@/services/notes-service'
import { tasksService } from '@/services/tasks-service'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import type { Project } from '@/data/tasks-data'
import { useT } from '@memry/i18n/renderer'

function buildProjectTab(project: Pick<Project, 'id' | 'name'>) {
  return createTabFromSidebarItem({
    type: 'project',
    title: project.name,
    icon: 'folder',
    path: `/project/${project.id}`,
    entityId: project.id
  })
}

export interface ProjectContextMenuBodyProps {
  project: Project
  onRename?: () => void
  onEdit: (project: Project) => void
}

/**
 * Built lazily inside Radix `<ContextMenuContent>` so closed menus pay zero cost
 * and both hoisted (`SortableProjectList`) and standalone (`SortableProjectItem`)
 * context menus share the exact same items.
 */
export function ProjectContextMenuBody({
  project,
  onRename,
  onEdit
}: ProjectContextMenuBodyProps): React.JSX.Element {
  const { t: tPhaseF } = useT('notes')
  const projectTab = buildProjectTab(project)

  return (
    <>
      <OpenTargetMenuItems tab={projectTab} />
      <ContextMenuSeparator />
      {onRename && (
        <ContextMenuItem onClick={onRename}>
          <Pencil className="me-2 h-4 w-4" />
          {tPhaseF('tree.actions.rename')}
        </ContextMenuItem>
      )}
      <ContextMenuItem onClick={() => onEdit(project)}>
        <Settings className="me-2 h-4 w-4" />
        {tPhaseF('phaseF.componentsSidebarSortableProjectItem.settings')}
      </ContextMenuItem>
    </>
  )
}

export interface SortableProjectItemProps {
  project: Project
  isActive: boolean
  onClick: (projectId: string, e: React.MouseEvent) => void
  onEdit: (project: Project) => void
  onRename?: (projectId: string, name: string) => Promise<void> | void
  onArchive: (project: Project) => void
  onDelete: (projectId: string) => void
  /** Reordering only applies in the manual sort mode; a sorted list is not draggable. */
  reorderDisabled?: boolean
  /**
   * True when `SortableProjectList` hosts a single shared `<ContextMenu>` above
   * the list, so each row renders zero per-item Radix context menus.
   */
  hoistedContextMenu?: boolean
  /** True only for the single row whose hoisted context menu is currently open. */
  isContextMenuOpen?: boolean
  /** Controlled inline-rename state when managed by `SortableProjectList`. */
  isRenaming?: boolean
  onStartRename?: (projectId: string) => void
  onEndRename?: (projectId: string) => void
}

/**
 * A draggable project item for the sidebar.
 * Supports drag-to-reorder with visual feedback and acts as a drop zone for
 * tasks and sidebar notes/files to move or link them to this project.
 */
export const SortableProjectItem = memo(function SortableProjectItem({
  project,
  isActive,
  onClick,
  onEdit,
  onRename,
  onArchive: _onArchive,
  onDelete: _onDelete,
  reorderDisabled = false,
  hoistedContextMenu = false,
  isContextMenuOpen = false,
  isRenaming: controlledRenaming,
  onStartRename,
  onEndRename
}: SortableProjectItemProps): React.JSX.Element {
  const { t: tPhaseF } = useT('notes')
  const { t: tTasks } = useT('tasks')

  const [localContextMenuOpen, setLocalContextMenuOpen] = useState(false)
  const [localRenaming, setLocalRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const isRenaming = controlledRenaming !== undefined ? controlledRenaming : localRenaming
  const contextMenuOpen = hoistedContextMenu ? isContextMenuOpen : localContextMenuOpen

  if (!isRenaming && renameDraft !== null) {
    setRenameDraft(null)
  }

  const renameValue = renameDraft ?? project.name

  const renameInputRef = useCallback((el: HTMLInputElement | null) => {
    if (!el) return
    submittingRef.current = false
    requestAnimationFrame(() => {
      el.focus()
      el.select()
    })
  }, [])

  const finishRename = useCallback((): void => {
    setRenameDraft(null)
    if (controlledRenaming === undefined) {
      setLocalRenaming(false)
    } else {
      onEndRename?.(project.id)
    }
  }, [controlledRenaming, onEndRename, project.id])

  const startRename = useCallback((): void => {
    if (!onRename) return
    submittingRef.current = false
    setRenameDraft(project.name)
    if (controlledRenaming === undefined) {
      setLocalRenaming(true)
    } else {
      onStartRename?.(project.id)
    }
  }, [controlledRenaming, onRename, onStartRename, project.id, project.name])

  const cancelRename = (): void => {
    submittingRef.current = true
    finishRename()
    requestAnimationFrame(() => {
      buttonRef.current?.focus()
    })
  }

  const commitRename = async (): Promise<void> => {
    if (submittingRef.current || !onRename) return
    submittingRef.current = true
    const trimmed = renameValue.trim()
    if (!trimmed || trimmed === project.name) {
      finishRename()
      return
    }
    setIsSubmitting(true)
    try {
      await onRename(project.id, trimmed)
    } finally {
      setIsSubmitting(false)
      finishRename()
    }
  }

  const dragContext = useOptionalDragContext()
  const isTaskDragging = dragContext?.dragState.isDragging ?? false

  // Sortable for reordering projects
  const {
    attributes,
    listeners,
    setNodeRef: setSortableRef,
    transform,
    transition,
    isDragging: isSortableDragging
  } = useSortable({
    id: project.id,
    disabled: reorderDisabled || isRenaming,
    // Named so a drag can be identified as "a project being reordered" rather
    // than inferred from the absence of a type, which every other untyped
    // sortable in the app would also match.
    data: { type: PROJECT_SORT_DRAG_TYPE, projectId: project.id }
  })

  // While a project is being dragged to reorder, the row must NOT advertise
  // itself as a task drop target: dnd-kit would resolve `over` to this
  // droppable's `project-<id>`, the reorder never sees a project id to drop
  // next to, and the drop falls through to "0 tasks moved".
  const { active } = useDndContext()
  const isReorderingAProject = active?.data?.current?.type === PROJECT_SORT_DRAG_TYPE

  // Droppable for receiving tasks
  const { setNodeRef: setDroppableRef, isOver } = useDroppable({
    id: `project-${project.id}`,
    disabled: isReorderingAProject,
    data: {
      type: 'project',
      projectId: project.id,
      project
    }
  })

  // dnd-kit stops reporting `isOver` for a disabled droppable, but the drop-here
  // affordance is guarded explicitly too: a project being dragged to reorder
  // must never look like it is about to swallow tasks.
  const showTaskDropTarget = isOver && !isReorderingAProject

  const setRefs = useCallback(
    (node: HTMLLIElement | null): void => {
      setSortableRef(node)
      setDroppableRef(node)
    },
    [setSortableRef, setDroppableRef]
  )

  const style =
    transform || transition
      ? {
          transform: CSS.Transform.toString(transform),
          transition
        }
      : undefined

  // Show as drop zone when a task is being dragged (not a project)
  const showAsDropZone = isTaskDragging && !isSortableDragging && !isReorderingAProject

  // Native HTML5 drop target for sidebar notes/files dragged from the notes tree
  const [isNoteDragOver, setIsNoteDragOver] = useState(false)

  const handleNoteDragOver = useCallback((e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(MEMRY_NOTE_DRAG_MIME)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setIsNoteDragOver(true)
  }, [])

  const handleNoteDragLeave = useCallback((): void => {
    setIsNoteDragOver(false)
  }, [])

  const handleNoteDrop = useCallback(
    (e: React.DragEvent): void => {
      if (!e.dataTransfer.types.includes(MEMRY_NOTE_DRAG_MIME)) return
      e.preventDefault()
      setIsNoteDragOver(false)
      void (async () => {
        try {
          const linked = await linkSidebarItemToProject(e.dataTransfer, project.id, {
            getFile: (id) => notesService.getFile(id),
            link: (input) => tasksService.linkProjectItem(input)
          })
          if (linked) toast.success(tTasks('addToProject.toastSuccess', { name: project.name }))
        } catch (error) {
          trackRendererError('project_link_drop', error)
          toast.error(extractErrorMessage(error, tTasks('addToProject.toastError')))
        }
      })()
    },
    [project.id, project.name, tTasks]
  )

  // The same tab the context menu's "Open in New Tab" builds — middle-click is
  // that command as a gesture, opening in the background (mousedown: middle
  // never produces `click`).
  const { openInNewTab } = useOpenTarget()

  const handleButtonClick = useCallback(
    (e: React.MouseEvent): void => {
      onClick(project.id, e)
    },
    [onClick, project.id]
  )

  const handleMiddleClick = useCallback(
    (e: React.MouseEvent): void => {
      if (e.button !== 1) return
      e.preventDefault()
      openInNewTab(buildProjectTab(project), { background: true })
    },
    [openInNewTab, project]
  )

  const handleEditClick = useCallback(
    (e: React.MouseEvent): void => {
      e.stopPropagation()
      onEdit(project)
    },
    [onEdit, project]
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLLIElement>): void => {
    if (!contextMenuOpen && !isRenaming && onRename && isF2RenameEvent(e)) {
      e.preventDefault()
      startRename()
      return
    }
    if (!isRenaming) {
      listeners?.onKeyDown?.(e)
    }
  }

  const rowBody = isRenaming ? (
    <div className="flex h-7 w-full items-center gap-1.5 rounded-[5px] py-0 ps-1 pe-2">
      <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
        <span className="size-4" />
        <span className="flex size-5 items-center justify-center">
          <span className="size-2.5 rounded-full" style={{ backgroundColor: project.color }} />
        </span>
      </span>
      <input
        ref={renameInputRef}
        type="text"
        aria-label={tPhaseF('tree.actions.rename')}
        value={renameValue}
        onChange={(e) => setRenameDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commitRename()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            cancelRename()
          }
          stopInlineRenameKeyPropagation(e)
        }}
        onBlur={(e) => handleInlineRenameBlur(e, () => void commitRename())}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        disabled={isSubmitting}
        className="flex-1 min-w-0 h-5 px-1 text-[13px] bg-background border border-input rounded focus:outline-none"
      />
    </div>
  ) : (
    <SidebarMenuButton
      ref={buttonRef}
      tooltip={project.name}
      isActive={isActive}
      onClick={handleButtonClick}
      onMouseDown={handleMiddleClick}
      className="h-7 gap-1.5 rounded-[5px] py-0 ps-1"
    >
      {/* Leading block mirrors the tree: expander slot + icon slot */}
      <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
        <span className="size-4" />
        <span className="flex size-5 items-center justify-center">
          <span className="size-2.5 rounded-full" style={{ backgroundColor: project.color }} />
        </span>
      </span>
      {/* flex-1 keeps the fade mask over the row's trailing space, so short names stay crisp */}
      <span className="sidebar-label-fade flex-1 text-[13px] leading-4 font-medium">
        {project.name}
      </span>
    </SidebarMenuButton>
  )

  return (
    <SidebarMenuItem
      ref={setRefs}
      data-project-id={project.id}
      style={style}
      onDragOver={handleNoteDragOver}
      onDragLeave={handleNoteDragLeave}
      onDrop={handleNoteDrop}
      className={cn(
        // Matches the notes tree row rhythm: 4px inset + 1px gutter between rows
        'group/project relative ms-1 pb-px transition-all duration-150',
        isSortableDragging && 'opacity-50 z-50',
        // Drop zone visual feedback
        showAsDropZone && 'border border-dotted border-muted-foreground/40 rounded-md',
        showTaskDropTarget && 'bg-primary/10 ring-2 ring-primary rounded-md shadow-sm',
        isNoteDragOver && 'bg-primary/10 ring-2 ring-primary rounded-md shadow-sm'
      )}
      {...attributes}
      {...(isRenaming ? {} : listeners)}
      onKeyDown={handleKeyDown}
    >
      {/* Drop indicator when hovering */}
      {showTaskDropTarget && (
        <span className="absolute end-2 top-1/2 -translate-y-1/2 text-xs text-primary font-medium z-10">
          {tPhaseF('phaseF.componentsSidebarSortableProjectItem.dropHere')}
        </span>
      )}

      {/* Geometry mirrors TreeNodeTrigger so projects read as one list with the notes tree */}
      {hoistedContextMenu ? (
        rowBody
      ) : (
        <ContextMenu onOpenChange={setLocalContextMenuOpen}>
          <ContextMenuTrigger asChild>{rowBody}</ContextMenuTrigger>
          <ContextMenuContent className="w-48">
            <ProjectContextMenuBody
              project={project}
              onRename={onRename ? startRename : undefined}
              onEdit={onEdit}
            />
          </ContextMenuContent>
        </ContextMenu>
      )}

      {/* Task count badge - hide when showing drop indicator or renaming */}
      {!showTaskDropTarget && !isRenaming && (
        <SidebarMenuBadge className={cn('top-1', !isActive && 'group-hover/project:hidden')}>
          {project.taskCount > 0 ? project.taskCount : ''}
        </SidebarMenuBadge>
      )}

      {/* Edit project button - hide when drop zone active or renaming */}
      {!showAsDropZone && !isRenaming && (
        <SidebarMenuAction
          showOnHover
          className={cn(
            'top-1',
            !isActive && 'opacity-0 group-hover/project:opacity-100',
            isActive && 'hidden'
          )}
          onClick={handleEditClick}
        >
          <Settings className="size-4 text-muted-foreground" />
          <span className="sr-only">
            {tPhaseF('phaseF.componentsSidebarSortableProjectItem.editProject')}
          </span>
        </SidebarMenuAction>
      )}
    </SidebarMenuItem>
  )
})

export default SortableProjectItem
