import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pencil, Archive, Trash2, MoreHorizontal } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ProjectPicker } from '@/components/tasks/project-picker'
import { cn } from '@/lib/utils'
import type { Project } from '@/data/tasks-data'
import type { Task } from '@/data/task-model'
import { useT } from '@memry/i18n/renderer'

interface ProjectSelectorProps {
  tasks: Task[]
  projects: Project[]
  selectedProjectId: string | null
  onProjectSelect: (projectId: string) => void
  onProjectEdit?: (project: Project) => void
  onProjectArchive?: (project: Project) => void
  onProjectDelete?: (projectId: string) => void
  className?: string
}

interface ActionsMenuAnchor {
  left: number
  top: number
  width: number
  height: number
}

interface ActionsMenuState {
  projectId: string
  anchor: ActionsMenuAnchor
}

const EMPTY_DONE_STATUSES: ReadonlySet<string> = new Set()

/**
 * Counts top-level, non-archived, incomplete tasks per active project in a
 * single O(P + T) pass. Archived projects are excluded; tasks whose statusId
 * does not match a `type === 'done'` status on their project count as incomplete.
 */
export function computeProjectTaskCounts(
  activeProjects: readonly Project[],
  tasks: readonly Task[]
): Record<string, number> {
  const counts: Record<string, number> = {}
  const doneStatusesByProject = new Map<string, ReadonlySet<string>>()

  for (const project of activeProjects) {
    if (project.isArchived || doneStatusesByProject.has(project.id)) continue
    counts[project.id] = 0
    let doneIds: Set<string> | null = null
    for (const status of project.statuses) {
      if (status.type === 'done') {
        doneIds ??= new Set()
        doneIds.add(status.id)
      }
    }
    doneStatusesByProject.set(project.id, doneIds ?? EMPTY_DONE_STATUSES)
  }

  for (const task of tasks) {
    // Archived tasks are in no list, so they must not be in a badge either.
    if (task.parentId || task.archivedAt) continue
    const doneIds = doneStatusesByProject.get(task.projectId)
    if (!doneIds) continue
    if (task.statusId != null && doneIds.has(task.statusId)) continue
    counts[task.projectId] += 1
  }

  return counts
}

interface ProjectActionsTriggerProps {
  project: Project
  isOpen: boolean
  label: string
  onOpen: (project: Project, triggerEl: HTMLElement) => void
}

// Picker rows are <button>s, so this is a span with button semantics rather than
// a nested <button>. Keeps Arrow-key navigation walking rows and avoids invalid HTML.
function ProjectActionsTrigger({
  project,
  isOpen,
  label,
  onOpen
}: ProjectActionsTriggerProps): React.JSX.Element {
  return (
    <span
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would nest a button inside Picker.Item's button
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={isOpen}
      onClick={(e) => {
        e.stopPropagation()
        onOpen(project, e.currentTarget)
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return
        e.preventDefault()
        e.stopPropagation()
        onOpen(project, e.currentTarget)
      }}
      className={cn(
        buttonVariants({ variant: 'ghost', size: 'icon' }),
        'size-6 transition-opacity focus-visible:opacity-100',
        isOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
      )}
    >
      <MoreHorizontal className="size-3.5" />
    </span>
  )
}

export const ProjectSelector = ({
  tasks,
  projects,
  selectedProjectId,
  onProjectSelect,
  onProjectEdit,
  onProjectArchive,
  onProjectDelete,
  className
}: ProjectSelectorProps): React.JSX.Element => {
  const { t: tTasks } = useT('tasks')
  const { t: tCommon } = useT('common')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [menuState, setMenuState] = useState<ActionsMenuState | null>(null)
  const closingFromActionRef = useRef(false)
  const returnFocusToRef = useRef<HTMLElement | null>(null)
  const menuOpenRef = useRef(false)

  const activeProjects = useMemo(() => projects.filter((p) => !p.isArchived), [projects])

  const selectedProject = useMemo(
    () => activeProjects.find((p) => p.id === selectedProjectId) ?? null,
    [activeProjects, selectedProjectId]
  )

  const projectTaskCounts = useMemo(
    () => computeProjectTaskCounts(activeProjects, tasks),
    [activeProjects, tasks]
  )

  // Clear open menu state if the targeted project disappears (deleted or archived
  // while the menu is open) or the parent picker closes, so the single hoisted
  // Radix DropdownMenu flips open=false cleanly and releases body pointer-events.
  const menuProject = useMemo(
    () =>
      pickerOpen && menuState
        ? (activeProjects.find((p) => p.id === menuState.projectId) ?? null)
        : null,
    [pickerOpen, menuState, activeProjects]
  )
  if (menuState !== null && menuProject === null) {
    setMenuState(null)
  }

  useLayoutEffect(() => {
    menuOpenRef.current = menuProject !== null
  }, [menuProject])

  const handlePickerOpenChange = useCallback((nextOpen: boolean) => {
    // The hoisted DropdownMenu portals outside Picker.Content, so focusing the
    // menu fires Popover's onFocusOutside. Keep the picker open while the row
    // actions menu is active; menu actions close both explicitly.
    if (!nextOpen && menuOpenRef.current) return
    setPickerOpen(nextOpen)
    if (!nextOpen) {
      menuOpenRef.current = false
      setMenuState(null)
    }
  }, [])

  const handleOpenActions = useCallback((project: Project, triggerEl: HTMLElement) => {
    closingFromActionRef.current = false
    returnFocusToRef.current = triggerEl
    menuOpenRef.current = true
    const rect = triggerEl.getBoundingClientRect()
    setMenuState({
      projectId: project.id,
      anchor: {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      }
    })
  }, [])

  const handleMenuOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) {
      menuOpenRef.current = false
      setMenuState(null)
    }
  }, [])

  const moreLabel = tCommon('phaseF.componentsNavProjects.more')

  const renderItemActions = useCallback(
    (project: Project) => (
      <ProjectActionsTrigger
        project={project}
        isOpen={menuProject?.id === project.id}
        label={moreLabel}
        onOpen={handleOpenActions}
      />
    ),
    [menuProject?.id, moreLabel, handleOpenActions]
  )

  return (
    <div className={cn('flex items-center gap-1.5', className)}>
      <ProjectPicker
        value={selectedProjectId}
        onChange={(id) => {
          if (id) onProjectSelect(id)
        }}
        projects={projects}
        open={pickerOpen}
        onOpenChange={handlePickerOpenChange}
        showCounts
        taskCountByProject={projectTaskCounts}
        renderItemActions={renderItemActions}
        contentWidth={280}
        className="min-w-[180px] max-w-[280px]"
      />

      <DropdownMenu open={menuProject !== null} onOpenChange={handleMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden="true"
            className="fixed pointer-events-none"
            style={
              menuState
                ? {
                    left: menuState.anchor.left,
                    top: menuState.anchor.top,
                    width: menuState.anchor.width,
                    height: menuState.anchor.height
                  }
                : { left: 0, top: 0, width: 0, height: 0 }
            }
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label={moreLabel}
          aria-labelledby={undefined}
          className="w-48"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const wasAction = closingFromActionRef.current
            const returnFocusTo = returnFocusToRef.current
            closingFromActionRef.current = false
            returnFocusToRef.current = null
            if (!wasAction && returnFocusTo?.isConnected) {
              returnFocusTo.focus()
            }
          }}
        >
          <DropdownMenuItem
            onClick={() => {
              if (!menuProject) return
              closingFromActionRef.current = true
              menuOpenRef.current = false
              onProjectEdit?.(menuProject)
              setMenuState(null)
              setPickerOpen(false)
            }}
          >
            <Pencil className="me-2 size-4" />

            {tTasks('phaseF.componentsTasksProjectsProjectSelector.editProject')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              if (!menuProject) return
              closingFromActionRef.current = true
              menuOpenRef.current = false
              onProjectArchive?.(menuProject)
              setMenuState(null)
              setPickerOpen(false)
            }}
          >
            <Archive className="me-2 size-4" />

            {tTasks('phaseF.componentsTasksProjectsProjectSelector.archiveProject')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              if (!menuProject) return
              closingFromActionRef.current = true
              menuOpenRef.current = false
              onProjectDelete?.(menuProject.id)
              setMenuState(null)
              setPickerOpen(false)
            }}
            className="text-destructive focus:text-destructive"
          >
            <Trash2 className="me-2 size-4" />

            {tTasks('phaseF.componentsTasksProjectsProjectSelector.deleteProject')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {selectedProject && (
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={tTasks('phaseF.componentsTasksProjectsProjectSelector.editProject')}
          onClick={() => onProjectEdit?.(selectedProject)}
        >
          <Pencil className="size-3.5" />
        </Button>
      )}
    </div>
  )
}
