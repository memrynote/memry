/**
 * One production roll of a `task-completion-spawn.json` row, read back in the
 * shape of the row's `expected`. The verifier runs it in a child `node` under
 * the row's zone, so it imports only `.ts` paths that bare `node` resolves.
 */
import type { TasksCommandRepository } from '../../../domain-tasks/src/commands-types.ts'
import { rollRepeatingSeries } from '../../../domain-tasks/src/repeat-completion.ts'
import type { Status, Task } from '../../../domain-tasks/src/types.ts'

type LinkKey = 'tags' | 'linkedNoteIds' | 'linkedCanvasIds'

const LINK_KEYS: LinkKey[] = ['tags', 'linkedNoteIds', 'linkedCanvasIds']

export function rollRow(
  statuses: Status[],
  copiedFields: string[],
  before: Task,
  completedAt: string
): { closedRepeatConfig: unknown; next: unknown } {
  const tasks = new Map<string, Task>([[before.id, structuredClone(before)]])
  const links = new Map<string, Record<LinkKey, string[]>>([
    [
      before.id,
      {
        tags: before.tags ?? [],
        linkedNoteIds: before.linkedNoteIds ?? [],
        linkedCanvasIds: before.linkedCanvasIds ?? []
      }
    ]
  ])
  const setLinks = (id: string, key: LinkKey, ids: string[]) => {
    const current = links.get(id)
    if (current) links.set(id, { ...current, [key]: ids })
  }
  const used: Partial<TasksCommandRepository> = {
    listStatuses: () => statuses,
    getNextTaskPosition: () => 0,
    updateTask: (id, updates) => {
      const task = tasks.get(id)
      if (!task) return undefined
      const next = { ...task, ...updates }
      tasks.set(id, next)
      return next
    },
    createTask: (input) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fake echoes the insert payload as the stored Task, as domain-tasks' createCommandRepository does
      const task = input as Task
      tasks.set(task.id, task)
      links.set(task.id, { tags: [], linkedNoteIds: [], linkedCanvasIds: [] })
      return task
    },
    getTaskTags: (id) => links.get(id)?.tags ?? [],
    getTaskNoteIds: (id) => links.get(id)?.linkedNoteIds ?? [],
    getTaskCanvasIds: (id) => links.get(id)?.linkedCanvasIds ?? [],
    setTaskTags: (id, ids) => setLinks(id, 'tags', ids),
    setTaskNotes: (id, ids) => setLinks(id, 'linkedNoteIds', ids),
    setTaskCanvases: (id, ids) => setLinks(id, 'linkedCanvasIds', ids)
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- rollRepeatingSeries calls only the methods above; a new call throws on undefined and fails the verifier
  const repository = used as TasksCommandRepository
  const result = rollRepeatingSeries(repository, () => `next-${before.id}`, before, completedAt)
  const next = result.nextOccurrence ? tasks.get(result.nextOccurrence.id) : undefined
  const nextLinks = next && links.get(next.id)
  const stored = new Map<string, unknown>(Object.entries(next ?? {}))
  return {
    closedRepeatConfig: tasks.get(before.id)?.repeatConfig ?? null,
    next: result.nextOccurrence && {
      dueDate: result.nextOccurrence.dueDate,
      statusId: next?.statusId,
      completedCount: next?.repeatConfig?.completedCount ?? null,
      repeatConfig: next?.repeatConfig,
      sourceNoteId: next?.sourceNoteId ?? null,
      copied: Object.fromEntries(
        copiedFields.map((key) => {
          const linkKey = LINK_KEYS.find((k) => k === key)
          const value = linkKey ? nextLinks?.[linkKey] : stored.get(key)
          return [key, value ?? null]
        })
      )
    }
  }
}
