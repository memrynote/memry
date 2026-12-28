import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import type { ProjectLinkedEvent, ProjectLinkedNote } from '@memry/contracts/tasks-api'

export type AllRowType = 'note' | 'task' | 'event'

/** The status words a note or event row shows. A task row shows its own status control. */
export type AllRowStatus = 'active' | 'done' | 'upcoming' | 'past'

export interface AllRow {
  key: string
  type: AllRowType
  /** Id of the note, task or event. Notes and tasks share a namespace in `key`, not here. */
  id: string
  title: string
  emoji: string | null
  /** Set on a task nested under a note. */
  parentNoteId: string | null
  start: Date | null
  due: Date | null
  /** Notes and events only. */
  status: AllRowStatus | null
  isDone: boolean
  task: Task | null
  note: ProjectLinkedNote | null
  /** Only on a note that carries tasks. */
  taskSummary: { open: number; total: number } | null
  event: ProjectLinkedEvent | null
}

export type AllSortKey = 'title' | 'due'
export interface AllSort {
  key: AllSortKey
  dir: 'asc' | 'desc'
}

export interface AllRowsInput {
  project: Project
  /** The project's own tasks. */
  projectTasks: readonly Task[]
  /** Every task, so tasks written in or linked to a project note come along. */
  allTasks: readonly Task[]
  notes: readonly ProjectLinkedNote[]
  events: readonly ProjectLinkedEvent[]
  now: Date
  showDone: boolean
}

const startOfDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate())

/** Whole local days from `now` to `due`. Negative once the day has passed. */
export const daysLeft = (due: Date, now: Date): number =>
  Math.round((startOfDay(due).getTime() - startOfDay(now).getTime()) / 86_400_000)

const byDue = (a: AllRow, b: AllRow): number => {
  if (a.due && b.due) return a.due.getTime() - b.due.getTime()
  if (a.due) return -1
  if (b.due) return 1
  return a.title.localeCompare(b.title)
}

function findLinkedNoteId(
  task: Task,
  noteById: ReadonlyMap<string, ProjectLinkedNote>
): string | null {
  if (task.sourceNoteId && noteById.has(task.sourceNoteId)) return task.sourceNoteId
  for (const id of task.linkedNoteIds) {
    if (id && noteById.has(id)) return id
  }
  return null
}

/**
 * The rows of a project's All tab: its notes with the tasks written in or linked
 * to them nested underneath, the tasks that belong to no note, and its events.
 *
 * A task linked to several notes nests under the first (its source note, then its
 * links) so the table never lists it twice. Open items only unless `showDone`.
 * A note has no dates of its own, so its start and due come from its open tasks.
 */
export function buildAllRows(input: AllRowsInput): AllRow[] {
  const { project, notes, events, now, showDone } = input
  const noteById = new Map<string, ProjectLinkedNote>()
  for (const note of notes) noteById.set(note.id, note)

  const doneStatusIds = new Set<string>()
  for (const status of project.statuses) {
    if (status.type === 'done') doneStatusIds.add(status.id)
  }

  const tasksById = new Map<string, Task>()
  for (const task of input.projectTasks) tasksById.set(task.id, task)
  for (const task of input.allTasks) {
    if (tasksById.has(task.id)) continue
    if (findLinkedNoteId(task, noteById) !== null) tasksById.set(task.id, task)
  }

  const tasksByNote = new Map<string, AllRow[]>()
  const orphanTasks: AllRow[] = []
  for (const task of tasksById.values()) {
    if (task.parentId !== null || task.archivedAt) continue
    const parentId = findLinkedNoteId(task, noteById)
    const row: AllRow = {
      key: `task:${task.id}`,
      type: 'task',
      id: task.id,
      title: task.title,
      emoji: null,
      parentNoteId: parentId,
      start: task.startDate ?? null,
      due: task.dueDate,
      status: null,
      isDone: Boolean(task.completedAt) || doneStatusIds.has(task.statusId),
      task,
      note: null,
      taskSummary: null,
      event: null
    }
    if (parentId !== null) {
      const bucket = tasksByNote.get(parentId)
      if (bucket) bucket.push(row)
      else tasksByNote.set(parentId, [row])
    } else {
      orphanTasks.push(row)
    }
  }

  const top: Array<{ row: AllRow; children: AllRow[] }> = []

  for (const note of notes) {
    const rawChildren = tasksByNote.get(note.id)
    const children = rawChildren ? rawChildren.toSorted(byDue) : []
    let openCount = 0
    for (const child of children) {
      if (!child.isDone) openCount++
    }
    const useOpenOnly = openCount > 0
    let start: Date | null = null
    let due: Date | null = null
    for (const child of children) {
      if (useOpenOnly && child.isDone) continue
      const candidateStart = child.start ?? child.due
      if (candidateStart && (!start || candidateStart < start)) start = candidateStart
      if (child.due && (!due || child.due > due)) due = child.due
    }
    const isDone = children.length > 0 && openCount === 0
    if (!showDone && isDone) continue
    const row: AllRow = {
      key: `note:${note.id}`,
      type: 'note',
      id: note.id,
      title: note.title,
      emoji: note.emoji,
      parentNoteId: null,
      start,
      due,
      status: children.length === 0 ? null : isDone ? 'done' : 'active',
      isDone,
      task: null,
      note,
      taskSummary: children.length ? { open: openCount, total: children.length } : null,
      event: null
    }
    top.push({ row, children })
  }

  for (const row of orphanTasks) {
    if (showDone || !row.isDone) top.push({ row, children: [] })
  }

  for (const event of events) {
    const start = new Date(event.startAt)
    const end = event.endAt ? new Date(event.endAt) : start
    const isDone = end < now
    if (!showDone && isDone) continue
    top.push({
      row: {
        key: `event:${event.id}`,
        type: 'event',
        id: event.id,
        title: event.title,
        emoji: null,
        parentNoteId: null,
        start,
        due: end,
        status: isDone ? 'past' : 'upcoming',
        isDone,
        task: null,
        note: null,
        taskSummary: null,
        event
      },
      children: []
    })
  }

  top.sort((a, b) => byDue(a.row, b.row))

  const result: AllRow[] = []
  for (const entry of top) {
    result.push(entry.row)
    for (const child of entry.children) {
      if (showDone || !child.isDone) result.push(child)
    }
  }
  return result
}

/** Flat sort. A row without a due date stays last in both directions. */
export function sortAllRows(rows: readonly AllRow[], sort: AllSort): AllRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  return rows.toSorted((a, b) => {
    if (sort.key === 'title') return sign * a.title.localeCompare(b.title)
    if (!a.due) return b.due ? 1 : 0
    if (!b.due) return -1
    return sign * (a.due.getTime() - b.due.getTime())
  })
}
