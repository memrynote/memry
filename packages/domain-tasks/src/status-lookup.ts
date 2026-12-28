import type { FilterProject } from './filtering/types.ts'
import type { StatusType, ViewProject } from './parsing/types.ts'

const STATUS_TYPE_ORDER = { todo: 0, in_progress: 1, done: 2 } satisfies Record<StatusType, number>

/**
 * Compact per-project done-status entry: `null` for none, the single status id
 * string when a project has one done status (the common case, avoiding a Set
 * allocation per project), or a `Set<string>` when a project has multiple.
 */
export type DoneStatusEntry = string | Set<string> | null
export type DoneStatusLookup = ReadonlyMap<string, DoneStatusEntry>

const EMPTY_DONE_LOOKUP: DoneStatusLookup = new Map()

/**
 * Precomputes `projectId -> done statuses` preserving `Array.prototype.find`
 * first-match semantics when duplicate project or status ids are present.
 */
export const buildDoneStatusLookup = (projects: readonly ViewProject[]): DoneStatusLookup => {
  if (projects.length === 0) return EMPTY_DONE_LOOKUP
  const doneByProject = new Map<string, DoneStatusEntry>()
  for (const project of projects) {
    if (doneByProject.has(project.id)) continue
    const statuses = project.statuses
    let entry: DoneStatusEntry = null
    for (let i = 0; i < statuses.length; i++) {
      const status = statuses[i]
      if (status.type !== 'done') continue
      let shadowed = false
      for (let j = 0; j < i; j++) {
        if (statuses[j].id === status.id) {
          shadowed = true
          break
        }
      }
      if (shadowed) continue
      if (entry === null) {
        entry = status.id
      } else if (typeof entry === 'string') {
        entry = new Set([entry, status.id])
      } else {
        entry.add(status.id)
      }
    }
    doneByProject.set(project.id, entry)
  }
  return doneByProject
}

export const isTaskDoneInLookup = (
  projectId: string,
  statusId: string,
  doneByProject: DoneStatusLookup
): boolean => {
  const entry = doneByProject.get(projectId)
  if (entry === undefined || entry === null) return false
  return typeof entry === 'string' ? entry === statusId : entry.has(statusId)
}

/**
 * Precomputes `projectId -> (statusId -> sortKey)` for status sorting,
 * preserving `Array.prototype.find` first-match semantics.
 */
export const buildStatusOrderLookup = (
  projects: readonly FilterProject[]
): Map<string, Map<string, number>> => {
  const orderByProject = new Map<string, Map<string, number>>()
  for (const project of projects) {
    if (orderByProject.has(project.id)) continue
    const statusOrder = new Map<string, number>()
    for (const status of project.statuses) {
      if (statusOrder.has(status.id)) continue
      statusOrder.set(status.id, STATUS_TYPE_ORDER[status.type] * 100 + status.order)
    }
    orderByProject.set(project.id, statusOrder)
  }
  return orderByProject
}
