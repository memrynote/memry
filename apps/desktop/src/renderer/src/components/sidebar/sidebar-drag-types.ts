import { arrayMove } from '@dnd-kit/sortable'
import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'

const log = createLogger('SidebarProjectReorder')

/**
 * Drag payload types for the sidebar's dnd-kit sortables.
 *
 * The sidebar shares one DndContext with the tasks board, so "what is being
 * dragged" has to be stated rather than inferred. Before these existed the
 * project reorder keyed on `data.type === undefined`, which matched every
 * untyped sortable — including bookmarks — and mis-routed their drops.
 */
export const PROJECT_SORT_DRAG_TYPE = 'project-sort' as const
export const BOOKMARK_SORT_DRAG_TYPE = 'bookmark-sort' as const

export interface ProjectReorderTarget {
  from: number
  to: number
}

/**
 * Resolves a finished drag into a project reorder, or null if it is not one.
 *
 * Kept pure and separate because this is exactly where the reorder was broken:
 * a project row registers a sortable (`<id>`) AND a task drop target
 * (`project-<id>`), and dnd-kit may resolve `over` to either. Matching only the
 * bare id silently produced "no reorder", and the drop then fell through to the
 * task-move path, which reported moving zero tasks.
 */
export function resolveProjectReorderTarget(input: {
  activeType: unknown
  activeId: string
  overId: string
  projectIds: readonly string[]
}): ProjectReorderTarget | null {
  if (input.activeType !== PROJECT_SORT_DRAG_TYPE) return null
  if (input.activeId === input.overId) return null

  const from = input.projectIds.indexOf(input.activeId)

  // Direct match first. A project id may itself begin with "project-", so
  // stripping the drop-target prefix unconditionally would mangle it into an id
  // that matches nothing.
  const direct = input.projectIds.indexOf(input.overId)
  const to =
    direct !== -1 ? direct : input.projectIds.indexOf(input.overId.replace(/^project-/, ''))

  if (from === -1 || to === -1 || from === to) return null

  return { from, to }
}

/**
 * Shows a finished project reorder and persists it. A refused or failed write
 * puts the previous order back and says so: the sidebar must not show an order
 * the database does not hold, which then snapped back on the next reload.
 */
export async function commitProjectReorder<P extends { id: string }>(input: {
  projects: readonly P[]
  target: ProjectReorderTarget
  setProjects: (updater: P[] | ((current: P[]) => P[])) => void
  persist: (
    projectIds: string[],
    positions: number[]
  ) => Promise<{ success: boolean; error?: string }>
}): Promise<void> {
  const previousIds = input.projects.map((project) => project.id)
  const reordered = arrayMove([...input.projects], input.target.from, input.target.to)
  const reorderedIds = reordered.map((project) => project.id)
  input.setProjects(reordered)

  let failure: unknown
  try {
    const result = await input.persist(
      reorderedIds,
      reorderedIds.map((_, index) => index)
    )
    if (result.success) return
    failure = result.error
  } catch (error) {
    failure = error
  }

  log.warn('Project reorder was not saved; restoring the previous order', {
    projectIds: reorderedIds,
    error: failure
  })
  // Re-rank whatever the list holds now, so a project created meanwhile stays.
  const rank = new Map(previousIds.map((id, index) => [id, index]))
  const rankOf = (project: P): number => rank.get(project.id) ?? previousIds.length
  input.setProjects((current) => current.toSorted((a, b) => rankOf(a) - rankOf(b)))
  toast.error(extractErrorMessage(failure, getI18n().t('errors:project.reorderFailed')))
}
